from datetime import date
from pathlib import Path
import pytest
from app.processing import compute_metrics, process_file, read_csv_rows

FIXTURE = Path(__file__).parent / "fixtures" / "sample.csv"

def test_streaming_reader_is_a_generator():
    rows = read_csv_rows(FIXTURE)
    assert iter(rows) is rows  # generator, not a loaded list
    assert len(list(rows)) == 5

def test_compute_metrics():
    m = compute_metrics(read_csv_rows(FIXTURE), reference_date=date(2026, 12, 3))
    assert m["total_tasks"] == 5
    assert m["done_tasks"] == 2
    assert m["overdue_tasks"] == 1  # only the 2026-11-01 todo task
    assert m["completion_rate"] == 0.4
    assert m["by_status"]["done"] == 2

def test_process_file_json_and_csv(tmp_path):
    out_json = tmp_path / "report.json"
    m = process_file(FIXTURE, out_json, fmt="json", reference_date=date(2026, 12, 3))
    assert m["total_tasks"] == 5 and out_json.exists()
    out_csv = tmp_path / "report.csv"
    process_file(FIXTURE, out_csv, fmt="csv", reference_date=date(2026, 12, 3))
    assert "total_tasks" in out_csv.read_text()

def test_bad_header_raises(tmp_path):
    bad = tmp_path / "bad.csv"
    bad.write_text("foo,bar\n1,2\n")
    with pytest.raises(ValueError):
        list(read_csv_rows(bad))

def test_by_assignee_detail():
    m = compute_metrics(read_csv_rows(FIXTURE), reference_date=date(2026, 12, 3))
    assert m["by_assignee"] == {"alice": 3, "bob": 2}  # existing counts key unchanged
    assert m["by_assignee_detail"]["alice"] == {"total": 3, "done": 1, "completion_rate": 0.3333}
    assert m["by_assignee_detail"]["bob"] == {"total": 2, "done": 1, "completion_rate": 0.5}

def test_overdue_tasks_list():
    m = compute_metrics(read_csv_rows(FIXTURE), reference_date=date(2026, 12, 3))
    assert m["overdue_tasks"] == 1
    assert m["overdue_tasks_list"] == [
        {"id": "5", "title": "Old overdue task", "assignee": "alice", "due_date": "2026-11-01"}
    ]

def test_unknown_status_counts_as_invalid(tmp_path):
    bad = tmp_path / "unknown.csv"
    bad.write_text(
        "id,title,status,assignee,due_date\n"
        "1,Good task,todo,alice,2026-12-20\n"
        "2,Mystery task,flying,bob,2026-11-01\n"
    )
    m = compute_metrics(read_csv_rows(bad), reference_date=date(2026, 12, 3))
    assert m["total_tasks"] == 1
    assert m["invalid_rows"] == 1
    assert "flying" not in m["by_status"]
    assert m["by_assignee"] == {"alice": 1}  # unknown-status row not counted anywhere
    assert m["overdue_tasks"] == 0  # the overdue "flying" row is not a task

def test_benchmark_small_file_streams_incrementally(tmp_path):
    from app.benchmark import generate_csv, run_benchmark
    import time

    csv_path = tmp_path / "big.csv"
    generate_csv(csv_path, 10_000)
    # Generator yields the first row without consuming the rest.
    rows = read_csv_rows(csv_path)
    assert iter(rows) is rows
    first = next(rows)
    assert first["id"] == "1" and first["title"] == "Task 1"
    # Full streaming pass over 10k rows completes quickly.
    start = time.perf_counter()
    result = run_benchmark(rows=10_000, reference_date=date(2026, 12, 3))
    elapsed = time.perf_counter() - start
    assert result["total_tasks"] == 10_000
    assert result["invalid_rows"] == 0
    assert result["rows_per_second"] > 1_000
    assert elapsed < 10

