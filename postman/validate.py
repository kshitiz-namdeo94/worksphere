#!/usr/bin/env python3
"""Validate the WorkSphere Postman collection against the real API.

Checks, all read-only:
  1. Both Postman JSON files parse.
  2. Every request in the collection maps to a real route in
     backend/src/routes/*.ts (mounted as in backend/src/app.ts) or to the
     FastAPI analytics service (analytics/app/main.py).
  3. Every route in the code is covered by at least one collection request.
  4. Every request maps to a path in openapi/openapi.yaml or
     openapi/analytics.yaml (the FastAPI direct requests live in the
     analytics spec; gaps are reported separately).

Usage: python3 postman/validate.py
Exit code 0 when every collection request has a matching route and every
route is covered; exit code 1 otherwise. Spec gaps are reported but do
not fail the run (the spec is a separate deliverable).
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
COLLECTION = ROOT / "postman" / "worksphere.postman_collection.json"
ENVIRONMENT = ROOT / "postman" / "worksphere.postman_environment.json"
SPEC = ROOT / "openapi" / "openapi.yaml"
ANALYTICS_SPEC = ROOT / "openapi" / "analytics.yaml"
ROUTES_DIR = ROOT / "backend" / "src" / "routes"
APP = ROOT / "backend" / "src" / "app.ts"
ANALYTICS_MAIN = ROOT / "analytics" / "app" / "main.py"

# Router factory -> mount prefix, from backend/src/app.ts.
MOUNTS = {
    "authRoutes": "/api/v1/auth",
    "orgRoutes": "/api/v1/organizations",
    "analyticsRoutes": "/api/v1/organizations",
    "jobRoutes": "/api/v1/organizations",
    "webhookRoutes": "/api/v1/organizations",
    "inboundWebhookRoutes": "/api/v1/webhooks",
    "projectRoutes": "/api/v1",
    "billingRoutes": "/api/v1/organizations",
}
# Route files -> the factory they export.
FILES = {
    "auth.ts": "authRoutes",
    "organizations.ts": "orgRoutes",
    "analytics.ts": "analyticsRoutes",
    "jobs.ts": "jobRoutes",
    "webhooks.ts": "webhookRoutes",
    "projects.ts": "projectRoutes",
    "billing.ts": "billingRoutes",
}

# Inbound webhook router is mounted under /api/v1/webhooks and its routes
# are defined in webhooks.ts alongside the outbound ones; the file uses
# r.post('/incoming', ...) for the inbound route.
INBOUND_FILE = "webhooks.ts"


def iter_requests(item, folder=""):
    for entry in item:
        if "item" in entry:
            yield from iter_requests(entry["item"], entry["name"])
        else:
            yield folder, entry


def collection_requests():
    data = json.loads(COLLECTION.read_text())
    out = []
    for folder, entry in iter_requests(data["item"]):
        method = entry["request"]["method"]
        url = entry["request"]["url"]
        raw = url["raw"] if isinstance(url, dict) else url
        out.append((folder, entry["name"], method, raw))
    return out


def normalize_collection_url(raw):
    """Expand Postman variables to path templates, e.g. {{org_id}} -> {orgId}."""
    url = raw
    url = url.replace("{{base_url}}", "").replace("{{analytics_url}}", "")
    url = url.replace("{{api_v1}}", "/api/v1")
    url = re.sub(r"\{\{(\w+)\}\}", r"{\1}", url)
    url = url.split("?")[0]
    return url


def _routes_in_text(text, prefix):
    routes = set()
    for m in re.finditer(r"""r\.(get|post|patch|put|delete)\(\s*['"`]([^'"`]+)['"`]""", text):
        method, path = m.group(1).upper(), m.group(2)
        if "${" in path:  # analytics.ts dynamic kind loop
            kinds = re.findall(r"'([a-z-]+)'", re.search(
                r"KINDS[^=]*=\s*\[([^\]]+)\]", text).group(1))
            for kind in kinds:
                full = prefix + path.replace("${kind}", kind)
                routes.add((method, re.sub(r":(\w+)", r"{\1}", full)))
            continue
        full = prefix if path == "/" else prefix + path
        full = re.sub(r":(\w+)", r"{\1}", full)
        routes.add((method, full))
    return routes


def routes_from_code():
    """(method, path-template) pairs parsed from the route files."""
    routes = set()
    for fname, factory in FILES.items():
        text = (ROUTES_DIR / fname).read_text()
        prefix = MOUNTS[factory]
        # webhooks.ts exports two routers: webhookRoutes (outbound, mounted
        # under /api/v1/organizations) and inboundWebhookRoutes (mounted
        # under /api/v1/webhooks). Split on the second factory.
        parts = [(prefix, text)]
        if fname == "webhooks.ts":
            head, _, tail = text.partition("export function inboundWebhookRoutes")
            parts = [(MOUNTS["webhookRoutes"], head),
                     (MOUNTS["inboundWebhookRoutes"], tail)]
        for part_prefix, part_text in parts:
            routes |= _routes_in_text(part_text, part_prefix)
    # app.ts: Stripe webhook is a direct app.post, not a router route.
    app_text = APP.read_text()
    for m in re.finditer(r"""app\.(get|post|patch|put|delete)\(\s*'([^']+)'""", app_text):
        routes.add((m.group(1).upper(), m.group(2)))
    # FastAPI analytics service (analytics/app/main.py).
    main = ANALYTICS_MAIN.read_text()
    for m in re.finditer(r"""@app\.(get|post|patch|put|delete)\("([^"]+)"[,)]""", main):
        method, path = m.group(1).upper(), m.group(2)
        if path.startswith("/api/v1/analytics/"):
            routes.add((method, path))
    # Only API routes belong in the collection: drop infra endpoints such
    # as /health and /ready (no auth, not part of the documented API).
    return {(m, p) for (m, p) in routes if p.startswith("/api/v1")}


def spec_paths():
    # Both specs: the Node API (openapi.yaml, paths relative to /api/v1)
    # and the FastAPI service (analytics.yaml, full /api/v1/analytics/*
    # paths). The caller strips the /api/v1 prefix, so the analytics
    # entries are stored under their stripped form too.
    paths = {}
    for spec_file in (SPEC, ANALYTICS_SPEC):
        text = spec_file.read_text()
        current = None
        for line in text.splitlines():
            m = re.match(r"  (/[^ :]+):\s*$", line)
            if m:
                current = m.group(1)
                paths.setdefault(current, set())
                # The analytics spec uses full /api/v1/... paths while the
                # caller strips that prefix; store the stripped form too.
                if current.startswith("/api/v1"):
                    paths.setdefault(current[7:], set())
                    current = current[7:]
                continue
            m = re.match(r"    (get|post|patch|put|delete):\s*$", line)
            if m and current:
                paths[current].add(m.group(1).upper())
    return paths


def main():
    errors = []
    # 1. JSON parses.
    json.loads(COLLECTION.read_text())
    json.loads(ENVIRONMENT.read_text())
    print("JSON parse: OK (collection + environment)")

    code_routes = routes_from_code()
    spec = spec_paths()

    # Map collection variable names to spec/code placeholder names for comparison.
    var_to_param = {
        "org_id": "orgId", "project_id": "projectId", "task_id": "taskId",
        "attachment_id": "attachmentId", "webhook_id": "webhookId",
        "job_id": "jobId",
    }

    requests = collection_requests()
    print(f"Collection requests: {len(requests)}")
    covered = set()
    spec_gaps = []
    for folder, name, method, raw in requests:
        url = normalize_collection_url(raw)
        for var, param in var_to_param.items():
            url = url.replace("{%s}" % var, "{%s}" % param)
        key = (method, url)
        if key in code_routes:
            covered.add(key)
        else:
            errors.append(f"NO ROUTE: [{folder}] {name} {method} {url}")
        # Spec check (informational). Spec paths are relative to the
        # server URL http://localhost:4000/api/v1, so strip that prefix.
        spec_path = url[7:] if url.startswith("/api/v1") else url
        spec_methods = spec.get(spec_path)
        if spec_methods is None or method not in spec_methods:
            spec_gaps.append(f"  [{folder}] {name} {method} {url} "
                             "(real route, missing from openapi.yaml)")

    missing_coverage = sorted(code_routes - covered)
    for method, path in missing_coverage:
        errors.append(f"NO COLLECTION REQUEST: {method} {path}")

    print(f"Routes found in code: {len(code_routes)}")
    print(f"Routes covered by the collection: {len(covered)}")
    if spec_gaps:
        print(f"Spec gaps (in code + collection, not in openapi.yaml): {len(spec_gaps)}")
        print("\n".join(spec_gaps))
    if errors:
        print(f"\nERRORS ({len(errors)}):")
        print("\n".join(errors))
        return 1
    print("All collection requests map to real routes; all routes are covered.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
