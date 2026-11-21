"""BT-504-01 -- a long backtest is started asynchronously and its FULL result collected.

The synchronous ``.../backtests/execute`` route is cut at the ALB's 60 s idle timeout, so a
long window showed the trader a 504 for a run that went on to finish. ``.../backtests/start``
already answered 202 with the row id, but the page could not use it: the saved row lacks the
win rate, drawdown and configuration disclosure the result view shows. The start route now
keeps the run's full payload (owner-keyed, one hour), and ``.../backtests/{id}/result``
returns it -- 202 while running, the saved row when the payload has expired.
"""
from __future__ import annotations

import asyncio
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from backend_app.core.dependencies import get_current_user
from backend_app.main import app
from backend_app.routers import strategy_operations as so

OWNER = "66666666-6666-4666-8666-666666666666"
OTHER = "77777777-7777-4777-8777-777777777777"
SID, BID = "s-1", "b-1"


class _Redis:
    def __init__(self):
        self.data = {}

    async def set(self, key, value, ex=None, **_k):
        self.data[key] = value

    async def get(self, key):
        return self.data.get(key)


class _Service:
    def __init__(self, rows):
        self.rows = rows

    async def get_backtest(self, user, backtest_id):
        row = self.rows.get(backtest_id)
        return row if row and row["user_id"] == user["id"] else None


@pytest.fixture
def env():
    redis = _Redis()
    rows = {}
    with patch("backend_app.core.cache.redis_manager.redis_manager", redis), \
         patch.object(so, "get_backtest_service", AsyncMock(return_value=_Service(rows))):
        yield redis, rows
    app.dependency_overrides.clear()


def _get(user_id, sid=SID, bid=BID):
    app.dependency_overrides[get_current_user] = lambda: {"id": user_id, "role": "authenticated"}
    return TestClient(app, raise_server_exceptions=False).get(
        f"/api/strategy-operations/strategies/{sid}/backtests/{bid}/result")


def test_the_full_payload_is_returned_to_its_owner(env):
    payload = {"backtest_id": BID, "strategy_id": SID, "status": "completed",
               "results": {"win_rate_pct": 55.0, "max_drawdown_pct": 3.2},
               "configuration": {"applied": {}, "not_applied": ["spread"]}}
    asyncio.run(so._keep_backtest_result(OWNER, BID, payload))
    resp = _get(OWNER)
    assert resp.status_code == 200 and resp.json() == payload


def test_another_tenant_cannot_collect_it(env):
    asyncio.run(so._keep_backtest_result(OWNER, BID, {"backtest_id": BID, "strategy_id": SID}))
    assert _get(OTHER).status_code == 404


def test_a_running_row_answers_202(env):
    _redis, rows = env
    rows[BID] = {"id": BID, "user_id": OWNER, "strategy_id": SID, "status": "running"}
    resp = _get(OWNER)
    assert resp.status_code == 202 and resp.json()["status"] == "running"


def test_an_expired_payload_falls_back_to_the_saved_row(env):
    _redis, rows = env
    rows[BID] = {"id": BID, "user_id": OWNER, "strategy_id": SID, "status": "completed"}
    resp = _get(OWNER)
    assert resp.status_code == 200
    assert resp.json()["status"] == "completed" and resp.json()["saved_row"]["id"] == BID


def test_a_result_is_not_served_under_another_strategy(env):
    asyncio.run(so._keep_backtest_result(OWNER, BID, {"backtest_id": BID, "strategy_id": SID}))
    assert _get(OWNER, sid="s-other").status_code == 404


def test_keeping_a_result_never_raises():
    class _Down:
        async def set(self, *a, **k):
            raise ConnectionError("redis down")
    with patch("backend_app.core.cache.redis_manager.redis_manager", _Down()):
        asyncio.run(so._keep_backtest_result(OWNER, BID, {"x": 1}))


def test_start_keeps_the_runs_full_payload(env):
    redis, _rows = env
    from backend_app.core.subscription_dependencies import check_backtest_quota

    async def _fake_execute(*, strategy_id, body, user, on_record_created=None):
        on_record_created(BID)
        await asyncio.sleep(0)
        return {"backtest_id": BID, "strategy_id": strategy_id, "status": "completed",
                "results": {"win_rate_pct": 60.0}}

    app.dependency_overrides[get_current_user] = lambda: {"id": OWNER, "role": "authenticated"}
    app.dependency_overrides[check_backtest_quota] = lambda: True
    with patch.object(so, "_execute_version_backtest", _fake_execute):
        client = TestClient(app, raise_server_exceptions=False)
        resp = client.post(f"/api/strategy-operations/strategies/{SID}/backtests/start",
                           json={"start_date": "2026-08-01", "end_date": "2026-08-15"})
        assert resp.status_code == 202, resp.text
        for _ in range(50):
            if redis.data:
                break
            asyncio.run(asyncio.sleep(0.01))
    assert so._backtest_result_key(OWNER, BID) in redis.data
    assert _get(OWNER).json()["results"]["win_rate_pct"] == 60.0
