"""Streaming task-activity processor (Assessment 05).

Reads a CSV row-by-row with a generator — the whole file is never loaded
into memory — validates each row, and aggregates productivity metrics in
a single pass. Bad rows are counted and reported, not silently dropped.
"""
from __future__ import annotations

import csv
import json
from collections import Counter
from datetime import date
from pathlib import Path
from typing import Any, Iterable, Iterator

REQUIRED_COLUMNS = {"id", "title", "status"}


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
    for row in rows:
        if not row.get("id") or not row.get("title") or not row.get("status"):
            errors += 1
            continue
        total += 1
        status = row["status"]
        by_status[status] += 1
        if row.get("assignee"):
            assignee_counts[row["assignee"]] += 1
        due = _parse_date(row.get("due_date", ""))
        if due and due < ref and status != "done":
            overdue += 1
    done = by_status.get("done", 0)
    return {
        "total_tasks": total,
        "done_tasks": done,
        "overdue_tasks": overdue,
        "invalid_rows": errors,
        "completion_rate": round(done / total, 4) if total else 0.0,
        "by_status": dict(by_status),
        "by_assignee": dict(assignee_counts),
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
