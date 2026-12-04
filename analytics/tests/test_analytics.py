import os
os.environ["SERVICE_API_KEY"] = "test-service-key"

from fastapi.testclient import TestClient
from app.main import app

client = TestClient(app)
HEADERS = {"X-Service-Key": "test-service-key"}

def payload():
    return {
        "reference_date": "2026-12-03",
        "tasks": [
            {"id": "1", "title": "A", "status": "done", "assignee": "alice", "due_date": "2026-12-01", "created_at": "2026-11-20", "completed_at": "2026-11-28"},
            {"id": "2", "title": "B", "status": "in_progress", "assignee": "alice", "due_date": "2026-12-20", "created_at": "2026-12-01"},
            {"id": "3", "title": "C", "status": "todo", "assignee": "bob", "due_date": "2026-11-01", "created_at": "2026-10-20"},
        ],
    }

def test_health():
    assert client.get("/health").status_code == 200

def test_project_health():
    r = client.post("/api/v1/analytics/project-health", json=payload(), headers=HEADERS)
    assert r.status_code == 200, r.text
    d = r.json()["data"]
    assert d["total_tasks"] == 3 and d["done_tasks"] == 1 and d["overdue_tasks"] == 1

def test_workload():
    r = client.post("/api/v1/analytics/workload", json=payload(), headers=HEADERS)
    assert r.status_code == 200
    assert r.json()["data"]["by_assignee"]["alice"]["total"] == 2

def test_cycle_time():
    r = client.post("/api/v1/analytics/cycle-time", json=payload(), headers=HEADERS)
    assert r.status_code == 200
    assert r.json()["data"]["count"] == 1
    assert r.json()["data"]["average_days"] == 8

def test_requires_service_key():
    assert client.post("/api/v1/analytics/project-health", json=payload()).status_code == 401
    assert client.post("/api/v1/analytics/project-health", json=payload(), headers={"X-Service-Key": "wrong"}).status_code == 401

def test_validation_rejects_bad_status():
    bad = payload()
    bad["tasks"][0]["status"] = "flying"
    r = client.post("/api/v1/analytics/project-health", json=bad, headers=HEADERS)
    assert r.status_code == 422
