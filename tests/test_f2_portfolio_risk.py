"""F2: portfolio-level risk limits across every running bot.

The arithmetic is pinned on plain rows (``build_snapshot`` / ``evaluate`` are pure); the
I/O seam (``check_order``) on a fake Supabase that answers the two reads it makes; the
routes through the real app with only identity and the service client replaced.
"""

from __future__ import annotations

import asyncio
from typing import Any, Dict, List

import pytest

from backend_app.backend import portfolio_risk as PR
from backend_app.core.dependencies import get_current_user

TODAY = "2026-12-15"


def fill(dep, symbol, side, qty, price, at=f"{TODAY}T10:00:00+00:00"):
    return {"deployment_id": dep, "symbol": symbol, "decision": side, "filled": qty,
            "average_price": price, "executed_at": at}


# ---------------------------------------------------------------------------
# The book
# ---------------------------------------------------------------------------


class TestSnapshot:
    def test_positions_from_several_bots_add_up(self):
        snap = PR.build_snapshot(
            [fill("d1", "BTC/USDT", "BUY", 0.01, 60000), fill("d2", "BTC/USDC", "BUY", 0.02, 60000),
             fill("d3", "ETH/USDT", "BUY", 1, 3000)],
            {"BTC/USDT": 60000, "BTC/USDC": 60000, "ETH/USDT": 3000}, today=TODAY,
        )
        assert snap.exposure_usd == pytest.approx(600 + 1200 + 3000)
        # Concentration is by BASE asset, across quote currencies and bots.
        assert snap.exposure_by_asset == {"BTC": pytest.approx(1800), "ETH": pytest.approx(3000)}
        assert snap.open_loss_usd == 0

    def test_open_loss_is_marked_to_the_latest_price(self):
        snap = PR.build_snapshot([fill("d1", "ETH/USDT", "BUY", 2, 3000)], {"ETH/USDT": 2900}, today=TODAY)
        assert snap.open_loss_usd == pytest.approx(200)
        assert snap.mark_sources == {"ETH/USDT": "live"}

    def test_gains_do_not_offset_other_positions_losses(self):
        snap = PR.build_snapshot(
            [fill("d1", "ETH/USDT", "BUY", 1, 3000), fill("d2", "SOL/USDT", "BUY", 10, 100)],
            {"ETH/USDT": 3300, "SOL/USDT": 90}, today=TODAY,
        )
        assert snap.open_loss_usd == pytest.approx(100)

    def test_a_missing_mark_falls_back_to_the_last_fill_and_says_so(self):
        snap = PR.build_snapshot([fill("d1", "ADA/USDT", "BUY", 100, 0.5)], {}, today=TODAY)
        assert snap.mark_sources == {"ADA/USDT": "last_fill"}
        assert snap.positions["ADA/USDT"]["mark"] == 0.5

    def test_exits_realise_at_average_cost_and_only_today_counts(self):
        rows = [
            fill("d1", "SOL/USDT", "BUY", 10, 100, at="2026-12-14T01:00:00+00:00"),
            fill("d1", "SOL/USDT", "BUY", 10, 120, at="2026-12-14T02:00:00+00:00"),
            fill("d1", "SOL/USDT", "SELL", 5, 90, at="2026-12-14T03:00:00+00:00"),  # yesterday
            fill("d1", "SOL/USDT", "SELL", 5, 100, at=f"{TODAY}T03:00:00+00:00"),
        ]
        snap = PR.build_snapshot(rows, {"SOL/USDT": 110}, today=TODAY)
        # avg cost 110; today's exit lost (100-110)*5 = 50; yesterday's -100 is not today.
        assert snap.realized_loss_today_usd == pytest.approx(50)
        assert snap.positions["SOL/USDT"]["quantity"] == pytest.approx(10)
        assert snap.exposure_usd == pytest.approx(1100)

    def test_a_sell_never_goes_below_what_the_bot_held(self):
        snap = PR.build_snapshot(
            [fill("d1", "BTC/USDT", "BUY", 1, 100), fill("d1", "BTC/USDT", "SELL", 3, 90)], {}, today=TODAY
        )
        assert snap.positions == {}
        assert snap.realized_loss_today_usd == pytest.approx(10)

    def test_bots_are_kept_apart_for_cost_basis(self):
        snap = PR.build_snapshot(
            [fill("d1", "BTC/USDT", "BUY", 1, 100), fill("d2", "BTC/USDT", "SELL", 1, 90)], {}, today=TODAY
        )
        # d2 never bought, so its sell closes nothing of d1's.
        assert snap.positions["BTC/USDT"]["quantity"] == 1
        assert snap.realized_loss_today_usd == 0

    def test_unreadable_rows_are_skipped(self):
        snap = PR.build_snapshot([fill("d1", "BTC/USDT", "BUY", None, 100), fill("d1", "", "BUY", 1, 1)], {})
        assert snap.positions == {}


# ---------------------------------------------------------------------------
# The decision
# ---------------------------------------------------------------------------


def snap_with(exposure=0.0, by_asset=None, open_loss=0.0, realized=0.0):
    s = PR.PortfolioSnapshot()
    s.exposure_usd = exposure
    s.exposure_by_asset = dict(by_asset or {})
    s.open_loss_usd = open_loss
    s.realized_loss_today_usd = realized
    return s


class TestEvaluate:
    def test_no_limits_means_no_refusal(self):
        d = PR.evaluate(PR.PortfolioLimits(), snap_with(10**9), symbol="BTC/USDT", notional_usd=10**9, reduce_only=False)
        assert d.allowed

    def test_total_exposure(self):
        limits = PR.PortfolioLimits(max_total_exposure_usd=1000)
        assert PR.evaluate(limits, snap_with(900), symbol="ETH/USDT", notional_usd=100, reduce_only=False).allowed
        d = PR.evaluate(limits, snap_with(900), symbol="ETH/USDT", notional_usd=100.01, reduce_only=False)
        assert not d.allowed and d.code == PR.REJECT_TOTAL_EXPOSURE
        assert "$1,000.01" in d.message

    def test_daily_loss_includes_open_and_realised(self):
        limits = PR.PortfolioLimits(max_daily_loss_usd=100)
        assert PR.evaluate(limits, snap_with(open_loss=60, realized=39), symbol="X/USDT", notional_usd=1, reduce_only=False).allowed
        d = PR.evaluate(limits, snap_with(open_loss=60, realized=40), symbol="X/USDT", notional_usd=1, reduce_only=False)
        assert d.code == PR.REJECT_DAILY_LOSS

    def test_concentration_is_a_share_of_the_exposure_limit(self):
        limits = PR.PortfolioLimits(max_total_exposure_usd=1000, max_asset_concentration_pct=40)
        s = snap_with(500, {"BTC": 300, "ETH": 200})
        assert PR.evaluate(limits, s, symbol="BTC/USDC", notional_usd=100, reduce_only=False).allowed
        d = PR.evaluate(limits, s, symbol="BTC/USDC", notional_usd=101, reduce_only=False)
        assert d.code == PR.REJECT_CONCENTRATION and "BTC" in d.message
        assert PR.evaluate(limits, s, symbol="ETH/USDT", notional_usd=200, reduce_only=False).allowed

    def test_reduce_only_is_never_refused(self):
        limits = PR.PortfolioLimits(max_total_exposure_usd=1, max_daily_loss_usd=1)
        assert PR.evaluate(limits, snap_with(10**6, open_loss=10**6), symbol="X/USDT", notional_usd=10**6, reduce_only=True).allowed

    def test_limits_from_a_row(self):
        l = PR.PortfolioLimits.from_row({"max_total_exposure_usd": "5000", "max_daily_loss_usd": 0,
                                          "max_asset_concentration_pct": 250})
        assert l.max_total_exposure_usd == 5000 and l.max_daily_loss_usd is None
        assert l.max_asset_concentration_pct == 100


# ---------------------------------------------------------------------------
# check_order: the reads, and failing closed
# ---------------------------------------------------------------------------


class _Q:
    def __init__(self, db, table):
        self.db, self.table, self.filters = db, table, []

    def select(self, *_a):
        return self

    def eq(self, col, val):
        self.filters.append(("eq", col, val))
        return self

    def in_(self, col, vals):
        self.filters.append(("in", col, list(vals)))
        return self

    def gt(self, col, val):
        self.filters.append(("gt", col, val))
        return self

    def limit(self, _n):
        return self

    def upsert(self, row, on_conflict=None):
        self.db.upserts.append((self.table, row))
        return self

    def execute(self):
        self.db.queries.append((self.table, self.filters))
        if self.table in self.db.broken:
            raise RuntimeError(f"relation \"public.{self.table}\" does not exist 42P01")

        class R:
            data = self.db.rows.get(self.table, [])

        return R()


class FakeSB:
    def __init__(self, rows=None, broken=()):
        self.rows = rows or {}
        self.broken = set(broken)
        self.queries: List[Any] = []
        self.upserts: List[Any] = []

    def table(self, name):
        return _Q(self, name)


@pytest.fixture(autouse=True)
def no_redis(monkeypatch):
    async def none_marks(_symbols):
        return {}

    monkeypatch.setattr(PR, "read_marks", none_marks)


def run(coro):
    return asyncio.run(coro)


class TestCheckOrder:
    def test_no_limits_row_reads_nothing_else(self):
        sb = FakeSB({"portfolio_risk_limits": []})
        d = run(PR.check_order("u1", paper=True, symbol="BTC/USDT", quantity=1, price=1, reduce_only=False, sb=sb))
        assert d.allowed and [t for t, _ in sb.queries] == ["portfolio_risk_limits"]

    def test_the_book_is_one_environment_of_running_deployments(self):
        sb = FakeSB({
            "portfolio_risk_limits": [{"max_total_exposure_usd": 1000}],
            "strategy_deployments": [{"id": "d1"}, {"id": "d2"}],
            "signals": [fill("d1", "BTC/USDT", "BUY", 0.01, 60000), fill("d2", "ETH/USDT", "BUY", 0.1, 3000)],
        })
        d = run(PR.check_order("u1", paper=False, symbol="SOL/USDT", quantity=1.01, price=100, reduce_only=False, sb=sb))
        assert d.code == PR.REJECT_TOTAL_EXPOSURE  # 600 + 300 + 101 > 1000
        deps = dict((t, f) for t, f in sb.queries)["strategy_deployments"]
        assert ("eq", "environment", "live") in deps and ("eq", "user_id", "u1") in deps
        assert ("in", "status", list(PR.ACTIVE_DEPLOYMENT_STATUSES)) in deps
        sig = dict((t, f) for t, f in sb.queries)["signals"]
        assert ("eq", "environment", "LIVE") in sig and ("in", "deployment_id", ["d1", "d2"]) in sig

    def test_the_orders_own_price_marks_its_symbol(self):
        sb = FakeSB({
            "portfolio_risk_limits": [{"max_daily_loss_usd": 50}],
            "strategy_deployments": [{"id": "d1"}],
            "signals": [fill("d1", "ETH/USDT", "BUY", 1, 3000)],
        })
        d = run(PR.check_order("u1", paper=True, symbol="ETH/USDT", quantity=0.01, price=2940, reduce_only=False, sb=sb))
        assert d.code == PR.REJECT_DAILY_LOSS  # open loss 60 >= 50

    def test_limits_set_but_book_unreadable_refuses(self):
        sb = FakeSB({"portfolio_risk_limits": [{"max_total_exposure_usd": 1000}]}, broken={"strategy_deployments"})
        d = run(PR.check_order("u1", paper=True, symbol="BTC/USDT", quantity=1, price=1, reduce_only=False, sb=sb))
        assert not d.allowed and d.code == PR.REJECT_UNREADABLE

    def test_table_not_provisioned_is_no_limit(self):
        sb = FakeSB(broken={"portfolio_risk_limits"})
        assert run(PR.check_order("u1", paper=True, symbol="BTC/USDT", quantity=1, price=1, reduce_only=False, sb=sb)).allowed

    def test_reduce_only_makes_no_read(self):
        sb = FakeSB({"portfolio_risk_limits": [{"max_total_exposure_usd": 1}]})
        assert run(PR.check_order("u1", paper=True, symbol="BTC/USDT", quantity=1, price=1, reduce_only=True, sb=sb)).allowed
        assert sb.queries == []


def test_the_bot_runs_the_portfolio_check_before_the_per_strategy_one():
    import inspect as _inspect

    from backend_app.backend import master_executor

    src = _inspect.getsource(master_executor)
    portfolio_at = src.index("await check_portfolio_order(")
    strategy_at = src.index("await self.risk_manager.validate_trade_request(")
    assert portfolio_at < strategy_at
    assert "RiskVerdict.REJECT_PORTFOLIO_LIMIT" in src


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@pytest.fixture
def client(monkeypatch):
    from fastapi.testclient import TestClient

    from backend_app.main import app
    from backend_app.routers import risk as risk_router

    sb = FakeSB({"portfolio_risk_limits": [], "strategy_deployments": [], "signals": []})

    async def svc():
        return sb

    monkeypatch.setattr(risk_router, "_portfolio_service_client", svc)
    app.dependency_overrides[get_current_user] = lambda: {"id": "u-f2"}
    try:
        c = TestClient(app, raise_server_exceptions=False)
        c.sb = sb
        yield c
    finally:
        app.dependency_overrides.clear()


class TestRoutes:
    def test_get_limits_when_none_set(self, client):
        res = client.get("/api/risk/portfolio-limits")
        assert res.status_code == 200
        assert res.json() == {"available": True, "limits": {
            "max_total_exposure_usd": None, "max_daily_loss_usd": None, "max_asset_concentration_pct": None}}

    def test_get_limits_before_the_migration(self, client):
        client.sb.broken.add("portfolio_risk_limits")
        assert client.get("/api/risk/portfolio-limits").json() == {"available": False, "limits": None}

    def test_put_writes_the_whole_set_for_the_caller(self, client):
        res = client.put("/api/risk/portfolio-limits", json={
            "max_total_exposure_usd": 5000, "max_daily_loss_usd": 250, "max_asset_concentration_pct": 40})
        assert res.status_code == 200
        table, row = client.sb.upserts[0]
        assert table == "portfolio_risk_limits" and row["user_id"] == "u-f2"
        assert row["max_asset_concentration_pct"] == 40

    def test_put_refuses_concentration_without_exposure(self, client):
        res = client.put("/api/risk/portfolio-limits", json={"max_asset_concentration_pct": 40})
        assert res.status_code == 422
        assert client.sb.upserts == []

    @pytest.mark.parametrize("body", [{"max_total_exposure_usd": 0}, {"max_daily_loss_usd": -5},
                                      {"max_asset_concentration_pct": 101}])
    def test_put_refuses_out_of_range(self, client, body):
        assert client.put("/api/risk/portfolio-limits", json=body).status_code == 422

    def test_put_before_the_migration_says_so(self, client):
        client.sb.broken.add("portfolio_risk_limits")
        res = client.put("/api/risk/portfolio-limits", json={"max_daily_loss_usd": 100})
        assert res.status_code == 503
        assert res.json()["detail"]["error"] == "PORTFOLIO_LIMITS_NOT_PROVISIONED"

    def test_portfolio_book(self, client):
        client.sb.rows["strategy_deployments"] = [{"id": "d1"}]
        client.sb.rows["signals"] = [fill("d1", "BTC/USDT", "BUY", 0.01, 60000)]
        body = client.get("/api/risk/portfolio").json()
        assert body["paper"]["exposure_usd"] == 600
        assert body["live"]["exposure_by_asset"] == {"BTC": 600}
