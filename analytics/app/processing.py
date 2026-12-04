"""Streaming task-activity processor (Assessment 05).

Reads a CSV row-by-row with a generator — the whole file is never loaded
into memory — validates each row, and aggregates productivity metrics in
a single pass. Bad rows are counted and reported, not silently dropped.

CLI usage (run from the analytics/ directory so the `app` package resolves):

    python -m app.processing <input.csv> <output.json|csv> [--reference-date YYYY-MM-DD]

Example:

    python -m app.processing tests/fixtures/sample.csv report.json --reference-date 2026-12-03
"""
from __future__ import annotations

import argparse
import csv
import json
import sys
from collections import Counter
from datetime import date
from pathlib import Path
from typing import Any, Iterable, Iterator

REQUIRED_COLUMNS = {"id", "title", "status"}
KNOWN_STATUSES = {"todo", "in_progress", "in_review", "done", "blocked"}


def read_csv_rows(path: str | Path) -> Iterator[dict[str, str]]:
    """Yield one validated row at a time. Raises ValueError on a bad header."""
    with open(path, newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        if reader.fieldnames is None or not REQUIRED_COLUMNS.issubset(set(reader.fieldnames)):
            raise ValueError(f"CSV must contain columns: {sorted(REQUIRED_COLUMNS)}")
        for row in reader:
            yield {k: (v or "").strip() for k, v in row.items() if k is not None}


def _parse_date(value: str) -> date | None:
    try:
        return date.fromisoformat(value) if value else None
    except ValueError:
        return None


def compute_metrics(rows: Iterable[dict[str, Any]], reference_date: date | None = None) -> dict[str, Any]:
    """Aggregate metrics in one streaming pass over `rows`."""
    ref = reference_date or date.today()
    total = 0
    by_status: Counter[str] = Counter()
    overdue = 0
    errors = 0
    assignee_counts: Counter[str] = Counter()
    assignee_done: Counter[str] = Counter()
    overdue_list: list[dict[str, str]] = []
    for row in rows:
        if not row.get("id") or not row.get("title") or not row.get("status"):
            errors += 1
            continue
        status = row["status"]
        if status not in KNOWN_STATUSES:
            errors += 1
            continue
        total += 1
        by_status[status] += 1
        assignee = row.get("assignee") or ""
        if assignee:
            assignee_counts[assignee] += 1
            if status == "done":
                assignee_done[assignee] += 1
        due = _parse_date(row.get("due_date", ""))
        if due and due < ref and status != "done":
            overdue += 1
            overdue_list.append({
                "id": row["id"],
                "title": row["title"],
                "assignee": assignee,
                "due_date": row.get("due_date", ""),
            })
    done = by_status.get("done", 0)
    by_assignee_detail = {
        name: {
            "total": count,
            "done": assignee_done.get(name, 0),
            "completion_rate": round(assignee_done.get(name, 0) / count, 4) if count else 0.0,
        }
        for name, count in assignee_counts.items()
    }
    return {
        "total_tasks": total,
        "done_tasks": done,
        "overdue_tasks": overdue,
        "invalid_rows": errors,
        "completion_rate": round(done / total, 4) if total else 0.0,
        "by_status": dict(by_status),
        "by_assignee": dict(assignee_counts),
        "by_assignee_detail": by_assignee_detail,
        "overdue_tasks_list": overdue_list,
    }


def process_file(input_path: str | Path, output_path: str | Path, fmt: str = "json", reference_date: date | None = None) -> dict[str, Any]:
    """Stream input CSV -> compute metrics -> write a JSON or CSV report. Returns the metrics."""
    metrics = compute_metrics(read_csv_rows(input_path), reference_date)
    output_path = Path(output_path)
    if fmt == "json":
        output_path.write_text(json.dumps(metrics, indent=2), encoding="utf-8")
    elif fmt == "csv":
        with open(output_path, "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(["metric", "value"])
            for key, value in metrics.items():
                w.writerow([key, json.dumps(value) if isinstance(value, dict) else value])
    else:
        raise ValueError("fmt must be 'json' or 'csv'")
    return metrics


def main(argv: list[str] | None = None) -> int:
    """CLI entry point.

    Usage (from the analytics/ directory):

        python -m app.processing <input.csv> <output.json|csv> [--reference-date YYYY-MM-DD]
    """
    parser = argparse.ArgumentParser(description="Stream a task CSV and write a metrics report.")
    parser.add_argument("input_csv", help="Input CSV file with columns id,title,status[,assignee,due_date,...]")
    parser.add_argument("output", help="Output report path; format is chosen from the extension (.json or .csv)")
    parser.add_argument("--reference-date", type=date.fromisoformat, default=None,
                        help="Reference date for overdue checks, YYYY-MM-DD (default: today)")
    args = parser.parse_args(argv)

    suffix = Path(args.output).suffix.lower()
    fmt = {".json": "json", ".csv": "csv"}.get(suffix)
    if fmt is None:
        parser.error("output must end in .json or .csv")
    try:
        metrics = process_file(args.input_csv, args.output, fmt=fmt, reference_date=args.reference_date)
    except (ValueError, OSError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    print(
        f"Wrote {args.output} ({fmt}): "
        f"{metrics['total_tasks']} tasks, {metrics['done_tasks']} done, "
        f"{metrics['overdue_tasks']} overdue, {metrics['invalid_rows']} invalid rows, "
        f"completion rate {metrics['completion_rate']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
