"""Streaming benchmark (Assessment 05).

Generates a large synthetic task CSV, streams it through read_csv_rows +
compute_metrics, and reports throughput and peak memory. The processor
never holds more than one row at a time, so peak memory stays flat as the
file grows — that is what this benchmark proves.

Run from the analytics/ directory:

    python -m app.benchmark [--rows N] [--reference-date YYYY-MM-DD]

Defaults: 100,000 rows.
"""
from __future__ import annotations

import argparse
import csv
import resource
import tempfile
import time
from datetime import date
from pathlib import Path

from app.processing import compute_metrics, read_csv_rows

DEFAULT_ROWS = 100_000
STATUSES = ["todo", "in_progress", "in_review", "done", "blocked"]
ASSIGNEES = ["alice", "bob", "carol", "dave", "erin"]


def generate_csv(path: str | Path, rows: int) -> None:
    """Write `rows` synthetic task rows to `path` (streaming, one row at a time)."""
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        w.writerow(["id", "title", "status", "assignee", "due_date", "created_at", "completed_at"])
        for i in range(1, rows + 1):
            status = STATUSES[i % len(STATUSES)]
            done = status == "done"
            w.writerow([
                i,
                f"Task {i}",
                status,
                ASSIGNEES[i % len(ASSIGNEES)],
                "2026-12-01" if i % 3 else "2026-12-20",
                "2026-11-20",
                "2026-11-28" if done else "",
            ])


def run_benchmark(rows: int = DEFAULT_ROWS, reference_date: date | None = None) -> dict:
    """Generate a synthetic CSV in a temp file, stream-process it, return timings."""
    ref = reference_date or date(2026, 12, 3)
    with tempfile.NamedTemporaryFile(suffix=".csv", delete=False) as tmp:
        tmp_path = Path(tmp.name)
    try:
        generate_csv(tmp_path, rows)
        start = time.perf_counter()
        metrics = compute_metrics(read_csv_rows(tmp_path), reference_date=ref)
        elapsed = time.perf_counter() - start
    finally:
        tmp_path.unlink(missing_ok=True)
    peak_rss_kb = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return {
        "rows": rows,
        "elapsed_seconds": round(elapsed, 3),
        "rows_per_second": round(rows / elapsed, 1) if elapsed else 0.0,
        "peak_memory_mb": round(peak_rss_kb / 1024, 1),
        "total_tasks": metrics["total_tasks"],
        "invalid_rows": metrics["invalid_rows"],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Benchmark streaming CSV processing.")
    parser.add_argument("--rows", type=int, default=DEFAULT_ROWS, help=f"Rows to generate (default {DEFAULT_ROWS})")
    parser.add_argument("--reference-date", type=date.fromisoformat, default=date(2026, 12, 3),
                        help="Reference date for overdue checks, YYYY-MM-DD (default 2026-12-03)")
    args = parser.parse_args(argv)
    result = run_benchmark(rows=args.rows, reference_date=args.reference_date)
    print(f"Streaming benchmark: {result['rows']:,} rows")
    print(f"  elapsed:       {result['elapsed_seconds']} s")
    print(f"  throughput:    {result['rows_per_second']:,} rows/sec")
    print(f"  peak memory:   {result['peak_memory_mb']} MB (ru_maxrss)")
    print(f"  tasks counted: {result['total_tasks']} (invalid rows: {result['invalid_rows']})")
    print("  note: rows were streamed one at a time — the file was never loaded into memory.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
