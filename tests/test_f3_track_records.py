"""F3: verified track records and the leaderboard.

The arithmetic is pinned on plain rows (``build_record`` is pure); the selection rules
(every deployment counts, environments never mix, only published listings) on a fake
Supabase; the routes through the real app.
"""

from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone
from typing import Any, List

import pytest

from backend_app.backend import track_records as TR
from backend_app.core.dependencies import get_current_user

T0 = datetime(2026, 9, 1, tzinfo=timezone.utc)


def f(dep, side, qty, price, day, symbol="BTC/USDT"):
    return {"deployment_id": dep, "symbol": symbol, "decision": side, "filled": qty,
            "average_price": price, "executed_at": (T0 + timedelta(days=day)).isoformat()}


class TestBuildRecord:
    def test_round_trips_return_and_win_rate(self):
        rec = TR.build_record([
            f("d1", "BUY", 1, 100, 0), f("d1", "SELL", 1, 110, 1),
            f("d1", "BUY", 1, 100, 2), f("d1", "SELL", 1, 95, 3),
        ])
        assert rec.closed_trades == 2 and rec.winning_trades == 1
        assert rec.realized_pnl_usd == pytest.approx(5)
        assert rec.capital_usd == pytest.approx(100)
        assert rec.return_pct == 5.0
        assert rec.win_rate_pct == 50.0

    def test_capital_is_the_peak_held_at_once_across_deployments(self):
        rec = TR.build_record([f("d1", "BUY", 1, 100, 0), f("d2", "BUY", 2, 100, 0),
                               f("d1", "SELL", 1, 100, 1), f("d2", "SELL", 2, 100, 1)])
        assert rec.capital_usd == pytest.approx(300)

    def test_drawdown_is_from_the_running_peak(self):
        rec = TR.build_record([
            f("d1", "BUY", 1, 100, 0), f("d1", "SELL", 1, 120, 1),   # equity 120
            f("d1", "BUY", 1, 100, 2), f("d1", "SELL", 1, 70, 3),    # equity 90
        ])
        assert rec.max_drawdown_pct == pytest.approx(25.0)

    def test_open_positions_cost_but_do_not_count_as_pnl(self):
        rec = TR.build_record([f("d1", "BUY", 2, 50, 0)])
        assert rec.realized_pnl_usd == 0 and rec.open_cost_usd == pytest.approx(100)
        assert rec.closed_trades == 0 and rec.win_rate_pct is None

    def test_an_exit_of_nothing_is_ignored(self):
        rec = TR.build_record([f("d2", "SELL", 1, 100, 0)])
        assert rec.closed_trades == 0 and rec.return_pct is None

    def test_months_running_uses_now_while_running(self):
        rows = [f("d1", "BUY", 1, 100, 0), f("d1", "SELL", 1, 100, 10)]
        stopped = TR.build_record(rows)
        running = TR.build_record(rows, running=True, now=T0 + timedelta(days=91))
        assert stopped.days_running == pytest.approx(10)
        assert running.months_running == pytest.approx(3.0, abs=0.05)

    def test_ranking_needs_enough_trades_and_time(self):
        rows = []
        for i in range(TR.MIN_CLOSED_TRADES):
            rows += [f("d1", "BUY", 1, 100, i * 4), f("d1", "SELL", 1, 101, i * 4 + 1)]
        assert TR.build_record(rows).ranked is True
        assert TR.build_record(rows[:-2]).ranked is False
        short = [dict(r, executed_at=(T0 + timedelta(hours=i)).isoformat()) for i, r in enumerate(rows)]
        assert TR.build_record(short).ranked is False

    def test_the_curve_is_cumulative_daily_and_bounded(self):
        rows = []
        for i in range(300):
            rows += [f("d1", "BUY", 1, 100, i), f("d1", "SELL", 1, 101, i)]
        rec = TR.build_record(rows)
        assert len(rec.curve) <= TR.MAX_CURVE_POINTS
        assert rec.curve[-1][1] == pytest.approx(300)

    def test_unreadable_rows_are_skipped(self):
        rec = TR.build_record([{"decision": "BUY", "filled": "x"}, f("d1", "HOLD", 1, 1, 0)])
        assert rec.fills == 0


class TestClassify:
    def test_environments(self):
        keys = {"binance": True, "bybit": False, "okx": None}
        assert TR.classify({"environment": "paper"}, keys) == "paper"
        assert TR.classify({"environment": "live", "exchange_id": "binance"}, keys) == "testnet"
        assert TR.classify({"environment": "live", "exchange_id": "bybit"}, keys) == "live"
        assert TR.classify({"environment": "live", "exchange_id": "okx"}, keys) == "unconfirmed"
        assert TR.classify({"environment": "live", "exchange_id": "kraken"}, keys) == "unconfirmed"


# ---------------------------------------------------------------------------
# Fake Supabase
# ---------------------------------------------------------------------------


class _Q:
    def __init__(self, db, table):
        self.db, self.table, self.filters = db, table, []

    def select(self, *_a, **_k):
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

    def execute(self):
        self.db.queries.append((self.table, self.filters))
        if self.table in self.db.broken:
            raise RuntimeError("boom")
        rows = self.db.rows.get(self.table, [])
        for op, col, val in self.filters:
            if op == "eq":
                rows = [r for r in rows if r.get(col, val) == val]
            elif op == "in":
                rows = [r for r in rows if r.get(col) in val or col not in r]

        class R:
            data = rows

        return R()


class FakeSB:
    def __init__(self, rows=None, broken=()):
        self.rows = rows or {}
        self.broken = set(broken)
        self.queries: List[Any] = []

    def table(self, name):
        return _Q(self, name)


LIB = "11111111-1111-4111-8111-111111111111"


def world(trades=TR.MIN_CLOSED_TRADES, moderation="approved"):
    fills = []
    for i in range(trades):
        fills += [f("dp", "BUY", 1, 100, i * 4), f("dp", "SELL", 1, 102, i * 4 + 1)]
    fills += [f("dl", "BUY", 1, 100, 0), f("dl", "SELL", 1, 50, 1)]   # a losing testnet run
    return FakeSB({
        "library_strategies": [{"id": LIB, "name": "Trend", "author_id": "a1", "source_strategy_id": "s1",
                                "is_active": True, "moderation_status": moderation, "price": 10}],
        "strategy_deployments": [
            {"id": "dp", "user_id": "a1", "strategy_id": "s1", "environment": "paper", "status": "stopped"},
            {"id": "dl", "user_id": "a1", "strategy_id": "s1", "environment": "live", "exchange_id": "binance",
             "status": "running"},
        ],
        "exchange_keys": [{"user_id": "a1", "exchange_id": "binance", "sandbox": True}],
        "signals": fills,
    })


@pytest.fixture(autouse=True)
def fresh_cache():
    TR.clear_cache()
    yield
    TR.clear_cache()


def run(coro):
    return asyncio.run(coro)


class TestListingRecord:
    def test_each_environment_is_separate(self):
        body = run(TR.listing_record(world(), LIB))
        assert body["records"]["paper"]["closed_trades"] == TR.MIN_CLOSED_TRADES
        assert body["records"]["testnet"]["realized_pnl_usd"] == -50
        assert body["records"]["testnet"]["running"] is True
        assert body["records"]["live"]["fills"] == 0
        assert "author_id" not in body["listing"]

    def test_only_published_listings_have_a_record(self):
        assert run(TR.listing_record(world(moderation="pending"), LIB)) is None

    def test_every_deployment_of_the_strategy_counts(self):
        sb = world()
        run(TR.listing_record(sb, LIB))
        deps = [f for t, f in sb.queries if t == "strategy_deployments"][0]
        assert ("eq", "user_id", "a1") in deps and ("eq", "strategy_id", "s1") in deps
        assert not any(c == "status" for _, c, _ in deps)  # stopped (losing) runs are not dropped


class TestLeaderboard:
    def test_ranked_listing_appears(self):
        rows = run(TR.leaderboard(world(), "paper"))
        assert [r["rank"] for r in rows] == [1]
        assert rows[0]["record"]["return_pct"] == 20.0 and "curve" not in rows[0]["record"]

    def test_unranked_records_are_left_off(self):
        assert run(TR.leaderboard(world(), "testnet")) == []
        TR.clear_cache()
        assert run(TR.leaderboard(world(trades=3), "paper")) == []

    def test_unknown_environment(self):
        with pytest.raises(ValueError):
            run(TR.leaderboard(world(), "mainnet"))


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@pytest.fixture
def client(monkeypatch):
    from fastapi.testclient import TestClient

    from backend_app.main import app
    from backend_app.routers import track_records as router_mod

    holder = {"sb": world()}

    async def svc():
        return holder["sb"]

    monkeypatch.setattr(router_mod, "_service_client", svc)
    app.dependency_overrides[get_current_user] = lambda: {"id": "viewer"}
    try:
        c = TestClient(app, raise_server_exceptions=False)
        c.holder = holder
        yield c
    finally:
        app.dependency_overrides.clear()


class TestRoutes:
    def test_leaderboard(self, client):
        res = client.get("/api/track-records/leaderboard?environment=paper")
        assert res.status_code == 200
        body = res.json()
        assert body["environment"] == "paper" and len(body["items"]) == 1
        assert body["min_closed_trades"] == TR.MIN_CLOSED_TRADES

    def test_leaderboard_rejects_unknown_environment(self, client):
        assert client.get("/api/track-records/leaderboard?environment=mainnet").status_code == 422

    def test_listing_record(self, client):
        res = client.get(f"/api/track-records/library/{LIB}")
        assert res.status_code == 200 and set(res.json()["records"]) >= {"paper", "testnet", "live"}

    def test_unknown_listing(self, client):
        assert client.get("/api/track-records/library/22222222-2222-4222-8222-222222222222").status_code == 404

    def test_bad_id(self, client):
        assert client.get("/api/track-records/library/not-a-uuid").status_code == 422

    def test_store_failure_is_a_503_not_an_empty_board(self, client):
        client.holder["sb"] = FakeSB(broken={"library_strategies"})
        res = client.get("/api/track-records/leaderboard")
        assert res.status_code == 503
