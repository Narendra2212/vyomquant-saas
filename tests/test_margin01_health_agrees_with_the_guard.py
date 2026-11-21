"""MARGIN-01 -- margin-health and account-health report the capital the guard is counting.

Found in the launch audit: with one open paper position the capital-utilisation guard reported
80.14 % used, while ``/api/risk/margin-health`` said 100 % free (it measured ``locked_balance``,
which a filled paper position does not hold) and ``/api/risk/account-health`` said exposure 0.0
(no telemetry series yet). The two panels now read the guard's own figure.
"""
from __future__ import annotations

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from backend_app.routers import risk

USER = {"id": "55555555-5555-4555-8555-555555555555", "access_token": "t"}
ACCOUNT = {"available_balance": "1000.00", "locked_balance": "0", "total_equity": "1000.00"}


class _Paper:
    def __init__(self, util):
        self.util = util

    def get_or_create_account(self, uid, access_token=None):
        return dict(ACCOUNT)

    def get_capital_utilization_pct(self, uid, access_token=None):
        return self.util


def _margin(util):
    with patch("backend_app.backend.paper_trading_service.get_paper_trading_service",
               lambda: _Paper(util)):
        return asyncio.run(risk.get_margin_health(user=USER))


def test_margin_health_reports_the_guards_utilisation():
    out = _margin(0.8014)
    assert out["margin_ratio"] == 80.14 and out["free_margin"] == 19.86


def test_when_utilisation_cannot_be_measured_the_balance_ratio_is_the_fallback():
    out = _margin(None)
    assert out["margin_ratio"] == 0.0 and out["free_margin"] == 100.0


def test_account_health_without_telemetry_reports_the_paper_exposure():
    telemetry = SimpleNamespace(execute_query=AsyncMock(return_value={"dataset": []}))
    with patch("backend_app.backend.paper_trading_service.get_paper_trading_service",
               lambda: _Paper(0.8014)), \
         patch("backend_app.core.state.app_state", SimpleNamespace(telemetry=telemetry)):
        out = asyncio.run(risk.account_health(user=USER))
    assert out["total_exposure"] == 801.4


def test_account_health_with_telemetry_is_unchanged():
    telemetry = SimpleNamespace(execute_query=AsyncMock(return_value={
        "columns": [{"name": "current_drawdown_pct"}, {"name": "daily_pnl_pct"},
                    {"name": "total_exposure"}],
        "dataset": [[1.5, -0.2, 250.0]]}))
    with patch("backend_app.core.state.app_state", SimpleNamespace(telemetry=telemetry)):
        out = asyncio.run(risk.account_health(user=USER))
    assert out == {"current_drawdown_pct": 1.5, "daily_pnl_pct": -0.2, "total_exposure": 250.0}
