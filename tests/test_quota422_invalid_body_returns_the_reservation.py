"""QUOTA-422-01 -- a request refused for an invalid body must not spend metered quota.

FastAPI resolves a route's dependencies BEFORE it validates the request body. The metered
guards (``check_backtest_quota`` and friends) reserve a unit inside that dependency, so a
malformed body used to come back 422 with the unit already gone: a user could burn their
monthly backtests without running one. The guard now records its reservation on the request
and ``main.validation_exception_handler`` returns it.
"""
from __future__ import annotations

from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from backend_app.core import subscription_dependencies as sd
from backend_app.core.dependencies import get_current_user, get_request_supabase
from backend_app.main import app

USER = "44444444-4444-4444-8444-444444444444"
PATH = "/api/strategies/11111111-1111-4111-8111-111111111111/backtests"


@pytest.fixture
def ledger():
    reserve = AsyncMock(return_value=(True, 1, 10))
    release = AsyncMock(return_value=0)
    app.dependency_overrides[get_current_user] = lambda: {
        "id": USER, "email": "q422@example.invalid", "role": "authenticated"}
    app.dependency_overrides[get_request_supabase] = lambda: object()
    with patch.object(sd.usage_ledger, "reserve", reserve), \
         patch.object(sd.usage_ledger, "release", release), \
         patch.object(sd, "get_plan_context", AsyncMock(return_value=_ctx())), \
         patch.object(sd.SubscriptionEngine, "get_effective_quotas",
                      lambda *a, **k: {"backtests": 10}), \
         patch.object(sd.SubscriptionEngine, "is_unlimited", lambda limit: False):
        try:
            yield reserve, release
        finally:
            app.dependency_overrides.clear()


def _ctx():
    class _C:
        plan = "starter"
        overrides = {}
    return _C()


def test_a_malformed_body_gives_the_reserved_backtest_back(ledger):
    reserve, release = ledger
    resp = TestClient(app, raise_server_exceptions=False).post(
        PATH, json={"initial_capital": "not-a-number"})
    assert resp.status_code == 422, resp.text
    reserve.assert_awaited_once()
    release.assert_awaited_once()
    # The unit released is exactly the one reserved -- same resource, same idempotency key.
    assert release.await_args.args[0] == reserve.await_args.args[0] == "backtests"
    assert release.await_args.kwargs["idempotency_key"] == reserve.await_args.kwargs["idempotency_key"]


@pytest.mark.asyncio
async def test_release_never_raises_and_empties_the_list():
    class _State:
        quota_reservations = [{"resource": "backtests", "user_id": USER, "key": "k"}]

    class _Req:
        state = _State()

    with patch.object(sd.usage_ledger, "release", AsyncMock(side_effect=RuntimeError("redis down"))):
        assert await sd.release_unstarted_reservations(_Req()) == 0
    assert _Req.state.quota_reservations == []


@pytest.mark.asyncio
async def test_a_request_with_no_reservation_releases_nothing():
    class _Req:
        state = object()
    with patch.object(sd.usage_ledger, "release", AsyncMock()) as rel:
        assert await sd.release_unstarted_reservations(_Req()) == 0
    rel.assert_not_awaited()
