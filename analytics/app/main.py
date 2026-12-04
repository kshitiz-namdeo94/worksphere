"""FastAPI analytics service (Assessment 06).

Independently deployable. Receives task data as input, returns computed
metrics — it never owns authoritative business data. Service-to-service
auth: X-Service-Key header, checked against SERVICE_API_KEY at request time.
"""
from __future__ import annotations

import os
import statistics
from datetime import date
from typing import Optional

from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

app = FastAPI(title="WorkSphere Analytics", version="0.1.0")


def require_service_key(x_service_key: str | None = Header(default=None, alias="X-Service-Key")) -> None:
    expected = os.environ.get("SERVICE_API_KEY", "")
    if not expected:
        raise HTTPException(status_code=503, detail="SERVICE_API_KEY is not configured")
    if x_service_key != expected:
        raise HTTPException(status_code=401, detail="Invalid service key")


class TaskInput(BaseModel):
    id: str
    title: str
    status: str = Field(pattern="^(todo|in_progress|in_review|done|blocked)$")
    assignee: Optional[str] = None
    due_date: Optional[date] = None
    created_at: Optional[date] = None
    completed_at: Optional[date] = None


class AnalyticsRequest(BaseModel):
    tasks: list[TaskInput] = Field(default_factory=list)
    reference_date: date = Field(default_factory=date.today)


@app.get("/health")
def health() -> dict:
    return {"success": True, "data": {"status": "ok"}}


@app.get("/ready")
def ready() -> dict:
    return {"success": True, "data": {"status": "ready", "service_key_configured": bool(os.environ.get("SERVICE_API_KEY"))}}


@app.post("/api/v1/analytics/project-health", dependencies=[Depends(require_service_key)])
def project_health(req: AnalyticsRequest) -> dict:
    total = len(req.tasks)
    done = sum(1 for t in req.tasks if t.status == "done")
    overdue = sum(1 for t in req.tasks if t.due_date and t.due_date < req.reference_date and t.status != "done")
    rate = round(done / total, 4) if total else 0.0
    overdue_rate = round(overdue / total, 4) if total else 0.0
    health = "healthy" if overdue_rate < 0.1 and rate >= 0.5 else "at-risk" if overdue_rate < 0.3 else "critical"
    return {"success": True, "data": {"total_tasks": total, "done_tasks": done, "overdue_tasks": overdue, "completion_rate": rate, "overdue_rate": overdue_rate, "health": health}}


@app.post("/api/v1/analytics/workload", dependencies=[Depends(require_service_key)])
def workload(req: AnalyticsRequest) -> dict:
    by_assignee: dict[str, dict] = {}
    for t in req.tasks:
        key = t.assignee or "unassigned"
        entry = by_assignee.setdefault(key, {"total": 0, "done": 0, "in_progress": 0, "overdue": 0})
        entry["total"] += 1
        if t.status == "done":
            entry["done"] += 1
        if t.status == "in_progress":
            entry["in_progress"] += 1
        if t.due_date and t.due_date < req.reference_date and t.status != "done":
            entry["overdue"] += 1
    return {"success": True, "data": {"by_assignee": by_assignee}}


@app.post("/api/v1/analytics/delivery", dependencies=[Depends(require_service_key)])
def delivery(req: AnalyticsRequest) -> dict:
    total = len(req.tasks)
    completed = [t for t in req.tasks if t.status == "done"]
    on_time = sum(1 for t in completed if t.completed_at and t.due_date and t.completed_at <= t.due_date)
    late = sum(1 for t in completed if t.completed_at and t.due_date and t.completed_at > t.due_date)
    completed_count = len(completed)
    on_time_rate = round(on_time / completed_count, 4) if completed_count else 0.0
    ref = req.reference_date
    throughput_7 = sum(1 for t in completed if t.completed_at and 0 <= (ref - t.completed_at).days <= 7)
    throughput_28 = sum(1 for t in completed if t.completed_at and 0 <= (ref - t.completed_at).days <= 28)
    cycle_days = [
        (t.completed_at - t.created_at).days
        for t in completed
        if t.completed_at and t.created_at
    ]
    if cycle_days:
        average_days: float | None = round(statistics.mean(cycle_days), 2)
        median_days: float | None = statistics.median(cycle_days)
    else:
        average_days = None
        median_days = None
    return {"success": True, "data": {
        "total": total,
        "completed": completed_count,
        "on_time": on_time,
        "late": late,
        "on_time_rate": on_time_rate,
        "throughput": {"last_7_days": throughput_7, "last_28_days": throughput_28},
        "average_days": average_days,
        "median_days": median_days,
    }}


@app.post("/api/v1/analytics/cycle-time", dependencies=[Depends(require_service_key)])
def cycle_time(req: AnalyticsRequest) -> dict:
    days = [(t.completed_at - t.created_at).days for t in req.tasks if t.completed_at and t.created_at and t.status == "done"]
    if not days:
        return {"success": True, "data": {"count": 0, "average_days": None, "median_days": None}}
    return {"success": True, "data": {"count": len(days), "average_days": round(statistics.mean(days), 2), "median_days": statistics.median(days)}}
