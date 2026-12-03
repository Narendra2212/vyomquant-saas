"""READY-STORM-01: a shared-dependency outage must not make ECS replace every API task.

2026-11-30 15:00Z onward: the Supabase database ran out of connections, every task's
`/health/ready` went 503, the ALB marked all targets unhealthy and ECS replaced them every
10-15 minutes; each replacement reconnected to the exhausted database. The rule pinned
here: a shared dependency (database, Redis) that this process has already reached is
REPORTED when it later goes down (DEGRADED, HTTP 200), not gating; a process that has
never reached it still answers 503 (INF-01's misconfiguration case).
"""

from __future__ import annotations

import asyncio

import pytest

from backend_app.core import readiness as R


@pytest.fixture(autouse=True)
def _fresh_memory():
    R._SEEN_UP.clear()
    yield
    R._SEEN_UP.clear()


def _patch(monkeypatch, db_state, redis_state="UP", db_detail="x"):
    async def db():
        return R.DependencyReport("database", db_state, True, db_detail)

    async def redis():
        return R.DependencyReport("redis", redis_state, True, "x")

    async def optional():
        return R.DependencyReport("telemetry", R.UP, False, "x")

    async def vault():
        return R.DependencyReport("credential_vault_keys", R.UP, False, "x")

    monkeypatch.setattr(R, "probe_database", db)
    monkeypatch.setattr(R, "probe_redis", redis)
    monkeypatch.setattr(R, "probe_telemetry", optional)
    monkeypatch.setattr(R, "probe_credential_vault_keys", vault)


def _eval():
    return asyncio.run(R.evaluate_readiness())


def test_a_process_that_never_reached_the_database_is_not_ready(monkeypatch):
    _patch(monkeypatch, R.DOWN)
    report = _eval()
    assert report.http_status == 503
    assert report.blocking == ("database",)
    assert report.to_dict()["status"] == "NOT_READY"


def test_a_database_outage_after_it_was_up_keeps_the_task_in_rotation(monkeypatch):
    _patch(monkeypatch, R.UP)
    assert _eval().to_dict()["status"] == "READY"

    _patch(monkeypatch, R.DOWN)
    report = _eval()
    body = report.to_dict()
    assert report.http_status == 200, "a shared outage must not take the whole fleet out"
    assert body["status"] == "DEGRADED"
    assert body["degraded"] == ["database"]
    # The outage stays visible: the dependency's own state is still DOWN.
    assert body["dependencies"]["database"]["state"] == R.DOWN
    assert body["dependencies"]["database"]["held_in_rotation"] is True

    _patch(monkeypatch, R.UP)
    assert _eval().to_dict()["status"] == "READY"


def test_redis_is_held_the_same_way(monkeypatch):
    _patch(monkeypatch, R.UP, R.UP)
    _eval()
    _patch(monkeypatch, R.UP, R.UNKNOWN)
    report = _eval()
    assert report.http_status == 200 and report.degraded == ("redis",)


def test_a_non_shared_required_failure_still_blocks(monkeypatch):
    _patch(monkeypatch, R.UP)
    _eval()

    async def broken():
        return R.DependencyReport("unknown", R.UNKNOWN, True, "probe exploded")

    monkeypatch.setattr(R, "probe_telemetry", broken)
    report = _eval()
    assert report.http_status == 503 and report.blocking == ("unknown",)


def test_optional_dependencies_are_never_marked_held():
    R._SEEN_UP.add("telemetry")
    out = R._apply_shared_outage_hold([R.DependencyReport("telemetry", R.DOWN, False)])
    assert out[0].held_in_rotation is False


# ── READY-STORM-02: a task that STARTED during the outage ──────────────────────


@pytest.mark.parametrize("detail", [
    "probe exceeded 3.0s",
    "OperationalError: FATAL: sorry, too many clients already",
    "OperationalError: FATAL: remaining connection slots are reserved for roles with the SUPERUSER attribute",
    "OperationalError: (ECHECKOUTTIMEOUT) unable to check out connection from the pool after 15000ms",
    "OperationalError: Failed to connect to database: authentication did not complete within 15000ms",
    "OperationalError: FATAL: the database system is starting up",
])
def test_an_outage_shaped_failure_is_held_even_if_never_seen_up(monkeypatch, detail):
    _patch(monkeypatch, R.DOWN, db_detail=detail)
    report = _eval()
    assert report.http_status == 200, detail
    assert report.to_dict()["status"] == "DEGRADED"


@pytest.mark.parametrize("detail", [
    "OperationalError: FATAL: password authentication failed for user \"postgres\"",
    "OperationalError: could not translate host name \"db.example\" to address",
    "ArgumentError: Could not parse SQLAlchemy URL",
])
def test_a_misconfiguration_still_fails_readiness(monkeypatch, detail):
    _patch(monkeypatch, R.DOWN, db_detail=detail)
    report = _eval()
    assert report.http_status == 503, detail
    assert report.blocking == ("database",)
