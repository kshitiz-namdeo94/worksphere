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
