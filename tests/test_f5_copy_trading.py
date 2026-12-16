"""F5: copy trading from marketplace strategies.

What is pinned:
* the feature flag: off means every route but /status is a 404 and the seller's fan-out
  is a no-op;
* a copy strategy is a valid builder strategy that never signals by itself, distinct from
  a TradingView one;
* the seller's fill becomes a FRACTION (of equity for a buy, of position for a sell), and
  the follower's own bot sizes its own order from it, capped by the follower's max entry %
  and multiplier - through the same order path as every bot order;
* only testnet/live fills are copied, only to active follows of the same seller and symbol,
  only to running deployments, and a subscription follow is re-checked on every signal;
* the fan-out can never raise into the seller's trade;
* profit share is charged only above a high-water mark and is test-mode only;
* follows: disclosure, no self-copy, seller opt-in, pricing offered, strategy ownership,
  symbol running, transitions.
"""

from __future__ import annotations

import asyncio
import inspect
import time
import uuid
from decimal import Decimal
from typing import Any, Dict, List

import pytest

from backend_app.backend import copy_trading as CT
from backend_app.backend import tradingview as TV
from backend_app.core.dependencies import get_admin_user, get_current_user
from backend_app.routers.strategies import _compile_payload


def run(coro):
    return asyncio.run(coro)


def _stored(payload):
    cols = _compile_payload(payload).canonical_columns
    return (cols() if callable(cols) else cols)["graph_json"]


@pytest.fixture(autouse=True)
def _fresh_caches():
    CT.clear_caches()
    yield
    CT.clear_caches()


@pytest.fixture
def flag_on(monkeypatch):
    monkeypatch.setenv("COPY_TRADING_ENABLED", "true")


# ---------------------------------------------------------------------------
# Flag and strategy
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("value,expected", [("", False), ("0", False), ("false", False), ("true", True), ("1", True), ("YES", True)])
def test_the_flag(monkeypatch, value, expected):
    monkeypatch.setenv("COPY_TRADING_ENABLED", value)
    assert CT.enabled() is expected


def test_the_flag_is_off_by_default(monkeypatch):
    monkeypatch.delenv("COPY_TRADING_ENABLED", raising=False)
    assert CT.enabled() is False


class TestStrategy:
    def test_it_saves_as_a_valid_strategy_and_is_recognised(self):
        payload = CT.build_strategy_payload(symbol="eth-usdt", timeframe="5m", name=None, max_entry_pct=15)
        assert _compile_payload(payload).validation_state == "VALID"
        stored = _stored(payload)
        assert CT.is_copy_graph(stored)
        assert not TV.is_tradingview_graph(stored)
        assert TV.entry_percent(stored, CT.ENTRY_TAG) == Decimal("15")
        assert TV.graph_symbol(stored) == "ETH/USDT"

    def test_a_tradingview_strategy_is_not_a_copy_strategy(self):
        tv = _stored(TV.build_strategy_payload(symbol="BTC/USDT", timeframe="1m", name=None, entry_pct=10))
        assert not CT.is_copy_graph(tv) and TV.is_tradingview_graph(tv)

    def test_bad_inputs_are_copy_errors(self):
        with pytest.raises(CT.CopyError):
            CT.build_strategy_payload(symbol="BTC/USDT", timeframe="2m", name=None, max_entry_pct=10)
        with pytest.raises(CT.CopyError):
            CT.build_strategy_payload(symbol="BTC/USDT", timeframe="1m", name=None, max_entry_pct=0)


# ---------------------------------------------------------------------------
# Sizing
# ---------------------------------------------------------------------------


class TestFractions:
    def test_a_buy_is_its_share_of_the_sellers_equity(self):
        assert CT.leader_fraction(side="buy", filled_qty=0.1, price=50_000, equity=20_000, previous_position=0) == (
            "BUY", Decimal("0.25"))

    def test_a_sell_is_its_share_of_the_sellers_position(self):
        assert CT.leader_fraction(side="sell", filled_qty=0.5, price=1, equity=1, previous_position=2) == ("SELL", Decimal("0.25"))

    def test_fractions_are_capped_at_one(self):
        assert CT.leader_fraction(side="buy", filled_qty=10, price=10, equity=50, previous_position=0)[1] == 1
        assert CT.leader_fraction(side="sell", filled_qty=3, price=1, equity=1, previous_position=2)[1] == 1

    @pytest.mark.parametrize("kwargs", [
        {"side": "buy", "filled_qty": 0, "price": 1, "equity": 1, "previous_position": 0},
        {"side": "buy", "filled_qty": 1, "price": 1, "equity": 0, "previous_position": 0},
        {"side": "sell", "filled_qty": 1, "price": 1, "equity": 1, "previous_position": 0},
        {"side": "buy", "filled_qty": "nan?", "price": 1, "equity": 1, "previous_position": 0},
    ])
    def test_nothing_copyable(self, kwargs):
        assert CT.leader_fraction(**kwargs) is None

    def test_the_multiplier_scales_entries_but_never_exits(self):
        assert CT.follower_fraction("BUY", Decimal("0.1"), 2) == Decimal("0.2")
        assert CT.follower_fraction("BUY", Decimal("0.4"), 5) == 1
        assert CT.follower_fraction("SELL", Decimal("0.5"), 3) == Decimal("0.5")
        assert CT.follower_fraction("BUY", Decimal("0.1"), 50) == Decimal("0.1")  # out of range -> 1x


class FakeRedis:
    def __init__(self):
        self.lists: Dict[str, List[str]] = {}

    async def rpush(self, key, value):
        self.lists.setdefault(key, []).append(value)

    async def ltrim(self, key, start, end):
        self.lists[key] = self.lists.get(key, [])[start:]

    async def expire(self, key, ttl):
        return True

    async def llen(self, key):
        return len(self.lists.get(key, []))

    async def lpop(self, key):
        items = self.lists.get(key, [])
        return items.pop(0) if items else None


COPY_BLUEPRINT = {
    "deployment_id": "fdep-1", "strategy_id": "fs-1", "symbol": "BTC/USDT", "market_type": "spot",
    "nodes": CT.build_strategy_payload(symbol="BTC/USDT", timeframe="1m", name=None, max_entry_pct=20)["nodes"],
}


def copy_evaluator(redis):
    async def factory():
        return redis

    return CT.CopySignalEvaluator(COPY_BLUEPRINT, client_factory=factory)


class TestFollowerEvaluator:
    def test_a_buy_is_sized_from_the_followers_own_equity(self):
        redis = FakeRedis()
        run(CT.enqueue("fdep-1", CT.CopySignal("BUY", 0.05, "sig-1", time.time()), client=redis))
        order = run(copy_evaluator(redis).next_order(price=50_000, equity=4_000, position_base=0))
        assert order["side"] == "buy" and order["reduce_only"] is False
        assert order["qty"] == pytest.approx(4_000 * 0.05 / 50_000)
        assert order["source"] == "copy_trading" and order["signal_id"] == "sig-1"

    def test_a_buy_never_exceeds_the_followers_max_entry(self):
        redis = FakeRedis()
        run(CT.enqueue("fdep-1", CT.CopySignal("BUY", 0.9, "s", time.time()), client=redis))
        order = run(copy_evaluator(redis).next_order(price=100, equity=1_000, position_base=0))
        assert order["qty"] == pytest.approx(1_000 * 0.20 / 100)

    def test_a_sell_is_the_same_share_of_the_followers_own_position(self):
        redis = FakeRedis()
        run(CT.enqueue("fdep-1", CT.CopySignal("SELL", 0.25, "s", time.time()), client=redis))
        order = run(copy_evaluator(redis).next_order(price=100, equity=1_000, position_base=0.8))
        assert order["side"] == "sell" and order["reduce_only"] is True and order["qty"] == pytest.approx(0.2)

    def test_a_full_exit_closes_everything(self):
        redis = FakeRedis()
        run(CT.enqueue("fdep-1", CT.CopySignal("SELL", 1.0, "s", time.time()), client=redis))
        assert run(copy_evaluator(redis).next_order(price=100, equity=1_000, position_base=0.37))["qty"] == pytest.approx(0.37)

    def test_a_sell_with_nothing_held_places_nothing(self):
        redis = FakeRedis()
        run(CT.enqueue("fdep-1", CT.CopySignal("SELL", 1.0, "s", time.time()), client=redis))
        ev = copy_evaluator(redis)
        assert run(ev.next_order(price=100, equity=1_000, position_base=0)) is None
        assert ev.last_refusal == "NOTHING_TO_CLOSE"

    def test_stale_and_garbage_signals_are_dropped(self):
        redis = FakeRedis()
        run(CT.enqueue("fdep-1", CT.CopySignal("BUY", 0.1, "old", time.time() - CT.MAX_SIGNAL_AGE_SECONDS - 1), client=redis))
        redis.lists["vq:copy:signals:fdep-1"].append("garbage")
        redis.lists["vq:copy:signals:fdep-1"].append('{"decision":"BUY","fraction":-1,"received_at":0}')
        run(CT.enqueue("fdep-1", CT.CopySignal("BUY", 0.1, "fresh", time.time()), client=redis))
        assert run(copy_evaluator(redis).next_order(price=100, equity=1_000, position_base=0))["signal_id"] == "fresh"

    def test_copy_and_tradingview_queues_are_separate(self):
        redis = FakeRedis()
        run(TV.enqueue("fdep-1", TV.Alert("BUY", None, time.time()), client=redis))
        assert not run(copy_evaluator(redis).has_pending())


def test_the_follower_bot_takes_copy_signals_through_its_normal_order_path():
    from backend_app.backend import master_executor

    src = inspect.getsource(master_executor)
    assert "CopySignalEvaluator(strategy_blueprint)" in src
    # One queue evaluator slot; evaluation is the only branch point, every check follows it.
    assert src.index("order_payload = await tv_eval.next_order(") < src.index(
        "authorization_reason = evaluate_authorization_window(") < src.index("await self.risk_manager.validate_trade_request(")


def test_the_seller_publishes_only_after_the_fill_is_settled():
    from backend_app.backend import master_executor

    src = inspect.getsource(master_executor.BotRunner)
    settle = src.index("filled_qty, self.recovered_exposure_coins = settle_exposure(\n                        side=side,")
    publish = src.index("self._publish_copy_fill(\n")
    assert settle < publish
    body = inspect.getsource(master_executor.BotRunner._publish_copy_fill)
    assert "asyncio.create_task(" in body and "except Exception" in body


def test_the_copy_environment(monkeypatch):
    from backend_app.backend.master_executor import BotRunner

    bot = BotRunner.__new__(BotRunner)
    bot.paper_trading = True
    assert bot._copy_environment() == "paper"
    bot.paper_trading, bot._key_sandbox = False, True
    assert bot._copy_environment() == "testnet"
    bot._key_sandbox = False
    assert bot._copy_environment() == "live"


def test_publishing_never_raises_into_the_sellers_trade(monkeypatch, flag_on):
    from backend_app.backend.master_executor import BotRunner

    bot = BotRunner.__new__(BotRunner)
    bot.paper_trading, bot._key_sandbox = False, True
    bot.blueprint = None  # .get() raises
    bot._publish_copy_fill(side="buy", filled_qty=1, price=1, previous_position=0)


# ---------------------------------------------------------------------------
# A fake store
# ---------------------------------------------------------------------------


class _Q:
    def __init__(self, db, table):
        self.db, self.table, self.filters, self.write = db, table, [], None

    def select(self, *_a, **_k):
        return self

    def eq(self, col, val):
        self.filters.append(("eq", col, val))
        return self

    def neq(self, col, val):
        self.filters.append(("neq", col, val))
        return self

    def gt(self, col, val):
        self.filters.append(("gt", col, val))
        return self

    def gte(self, col, val):
        self.filters.append(("gte", col, val))
        return self

    def in_(self, col, vals):
        self.filters.append(("in", col, [str(v) for v in vals]))
        return self

    def lt(self, col, val):
        self.filters.append(("lt", col, val))
        return self

    def is_(self, col, val):
        self.filters.append(("is", col, val))
        return self

    def order(self, *_a, **_k):
        return self

    def limit(self, _n):
        return self

    def insert(self, row):
        self.write = ("insert", row)
        return self

    def upsert(self, row, on_conflict=None):
        self.write = ("upsert", row, on_conflict)
        return self

    def update(self, row):
        self.write = ("update", row)
        return self

    def _match(self, r):
        for op, col, val in self.filters:
            have = r.get(col)
            if op == "eq" and str(have) != str(val):
                return False
            if op == "neq" and str(have) == str(val):
                return False
            if op == "in" and str(have) not in val:
                return False
            if op == "gt" and not (have is not None and float(have) > float(val)):
                return False
            if op == "gte" and not (have is not None and str(have) >= str(val)):
                return False
            if op == "lt" and not (have is not None and str(have) < str(val)):
                return False
            if op == "is" and val == "null" and have is not None:
                return False
        return True

    def execute(self):
        if self.db.fail_on == self.table:
            raise RuntimeError("store down")
        rows = self.db.rows.setdefault(self.table, [])
        if self.write and self.write[0] == "insert":
            row = dict(self.write[1])
            for key, cols in self.db.unique.get(self.table, []):
                if any(key(r) and all(str(r.get(c)) == str(row.get(c)) for c in cols) for r in rows):
                    raise RuntimeError("23505 duplicate key")
            row = {"id": str(uuid.uuid4()), "status": "active", "high_water_mark": 0, "created_at": "2026-01-01T00:00:00+00:00", **row}
            rows.append(row)
            data = [row]
        elif self.write and self.write[0] == "upsert":
            row, key = self.write[1], self.write[2]
            existing = [r for r in rows if str(r.get(key)) == str(row.get(key))]
            if existing:
                existing[0].update(row)
                data = [existing[0]]
            else:
                rows.append(dict(row))
                data = [row]
        elif self.write:
            data = [r for r in rows if self._match(r)]
            for r in data:
                r.update(self.write[1])
        else:
            data = [dict(r) for r in rows if self._match(r)]

        class R:
            pass

        R.data = data
        return R()


class FakeSB:
    def __init__(self, rows):
        self.rows = rows
        self.fail_on = None
        active = lambda r: r.get("status") != "stopped"  # noqa: E731
        self.unique = {
            "copy_follows": [(active, ("follower_strategy_id",)), (active, ("follower_id", "library_id", "symbol"))],
            "copy_profit_statements": [(lambda r: True, ("follow_id", "period_start"))],
        }

    def table(self, name):
        return _Q(self, name)


SELLER, FOLLOWER, OTHER = "u-seller", "u-follower", "u-other"
LIB = "33333333-3333-4333-8333-333333333333"
LEADER_STRAT = "44444444-4444-4444-8444-444444444444"
COPY_STRAT = "55555555-5555-4555-8555-555555555555"
TV_STRAT = "66666666-6666-4666-8666-666666666666"
COPY_GRAPH = _stored(CT.build_strategy_payload(symbol="BTC/USDT", timeframe="1m", name=None, max_entry_pct=10))
TV_GRAPH = _stored(TV.build_strategy_payload(symbol="BTC/USDT", timeframe="1m", name=None, entry_pct=10))


def _store(**extra):
    rows = {
        "library_strategies": [{
            "id": LIB, "name": "Momentum", "author_id": SELLER, "source_strategy_id": LEADER_STRAT,
            "symbol": "BTC/USDT", "timeframe": "1h", "price": 499, "is_active": True, "moderation_status": "approved",
        }],
        "copy_listing_settings": [{"library_id": LIB, "seller_id": SELLER, "copy_enabled": True, "allow_subscription": True, "profit_share_pct": 20}],
        "strategy_deployments": [
            {"id": "ldep", "user_id": SELLER, "strategy_id": LEADER_STRAT, "exchange_symbol": "BTC/USDT", "environment": "testnet", "status": "running"},
            {"id": "fdep-1", "user_id": FOLLOWER, "strategy_id": COPY_STRAT, "exchange_symbol": "BTC/USDT", "environment": "paper", "status": "running"},
        ],
        "strategies": [{"id": COPY_STRAT, "user_id": FOLLOWER}, {"id": TV_STRAT, "user_id": FOLLOWER}],
        "strategy_versions": [
            {"strategy_id": COPY_STRAT, "is_current": True, "blueprint": COPY_GRAPH},
            {"strategy_id": TV_STRAT, "is_current": True, "blueprint": TV_GRAPH},
        ],
    }
    rows.update(extra)
    return FakeSB(rows)


def _follow(**over):
    row = {
        "id": "f-1", "follower_id": FOLLOWER, "leader_user_id": SELLER, "library_id": LIB,
        "leader_strategy_id": LEADER_STRAT, "follower_strategy_id": COPY_STRAT, "symbol": "BTC/USDT",
        "pricing_model": "profit_share", "profit_share_pct": 20, "multiplier": 1, "status": "active",
        "high_water_mark": 0, "created_at": "2026-01-01T00:00:00+00:00",
    }
    row.update(over)
    return row


def _publish(sb, redis, **over):
    kwargs = dict(
        leader_user_id=SELLER, strategy_id=LEADER_STRAT, deployment_id="ldep", environment="testnet",
        symbol="BTC/USDT", side="buy", filled_qty=0.1, price=50_000, equity=50_000, previous_position=0,
        sb=sb, redis_client=redis,
    )
    kwargs.update(over)
    return run(CT.publish_leader_fill(**kwargs))


# ---------------------------------------------------------------------------
# Fan-out
# ---------------------------------------------------------------------------


class TestFanOut:
    def test_off_means_nothing(self, monkeypatch):
        monkeypatch.delenv("COPY_TRADING_ENABLED", raising=False)
        redis, sb = FakeRedis(), _store(copy_follows=[_follow()])
        assert _publish(sb, redis) == 0 and redis.lists == {}

    def test_a_testnet_fill_reaches_the_followers_running_deployment(self, flag_on):
        redis, sb = FakeRedis(), _store(copy_follows=[_follow(multiplier=2)])
        assert _publish(sb, redis) == 1
        signal = CT.CopySignal.from_json(redis.lists["vq:copy:signals:fdep-1"][0])
        assert signal.decision == "BUY" and signal.fraction == pytest.approx(0.2)
        log = sb.rows["copy_signal_log"][0]
        assert log["outcome"] == "queued" and log["follower_id"] == FOLLOWER and log["queued_for"] == 1

    def test_a_paper_fill_is_never_copied(self, flag_on):
        redis, sb = FakeRedis(), _store(copy_follows=[_follow()])
        assert _publish(sb, redis, environment="paper") == 0 and redis.lists == {}

    @pytest.mark.parametrize("over", [{"status": "paused"}, {"symbol": "ETH/USDT"}, {"leader_user_id": OTHER}])
    def test_only_active_matching_follows_of_this_seller(self, flag_on, over):
        redis, sb = FakeRedis(), _store(copy_follows=[_follow(**over)])
        assert _publish(sb, redis) == 0 and redis.lists == {}

    def test_a_subscriber_running_the_listing_is_never_copied(self, flag_on):
        # The marketplace deploy runs the OWNER's strategy_id under the subscriber's user id.
        redis, sb = FakeRedis(), _store(copy_follows=[_follow()])
        assert _publish(sb, redis, leader_user_id=OTHER) == 0 and redis.lists == {}

    def test_no_running_deployment_is_logged_not_queued(self, flag_on):
        redis, sb = FakeRedis(), _store(copy_follows=[_follow()])
        sb.rows["strategy_deployments"][1]["status"] = "paused"
        assert _publish(sb, redis) == 0
        assert sb.rows["copy_signal_log"][0]["reason"] == "NO_RUNNING_DEPLOYMENT"

    def test_a_subscription_follow_is_rechecked_every_signal(self, flag_on, monkeypatch):
        redis, sb = FakeRedis(), _store(copy_follows=[_follow(pricing_model="subscription", profit_share_pct=None)])
        verdicts = iter([False])

        async def entitles(_sb, follower, library):
            assert (follower, library) == (FOLLOWER, LIB)
            return next(verdicts)

        monkeypatch.setattr(CT, "subscription_entitles", entitles)
        assert _publish(sb, redis) == 0
        assert sb.rows["copy_signal_log"][0]["reason"] == "SUBSCRIPTION_NOT_ACTIVE"

    def test_an_unreadable_entitlement_is_not_entitled(self, monkeypatch):
        from backend_app.backend.marketplace import entitlement_resolver

        async def broken(*_a, **_k):
            raise entitlement_resolver.EntitlementReadFailed("down")

        monkeypatch.setattr(entitlement_resolver, "resolve", broken)
        assert run(CT.subscription_entitles(object(), FOLLOWER, LIB)) is False

    def test_a_sell_copies_the_share_of_the_position(self, flag_on):
        redis, sb = FakeRedis(), _store(copy_follows=[_follow(multiplier=3)])
        _publish(sb, redis, side="sell", filled_qty=0.05, previous_position=0.2)
        signal = CT.CopySignal.from_json(redis.lists["vq:copy:signals:fdep-1"][0])
        assert signal.decision == "SELL" and signal.fraction == pytest.approx(0.25)

    def test_a_broken_store_never_raises(self, flag_on):
        redis, sb = FakeRedis(), _store(copy_follows=[_follow()])
        sb.fail_on = "copy_follows"
        assert _publish(sb, redis) == 0


# ---------------------------------------------------------------------------
# Profit share
# ---------------------------------------------------------------------------


class TestProfitShare:
    def test_realised_pnl_is_average_cost(self):
        fills = [
            {"deployment_id": "d", "symbol": "BTC/USDT", "decision": "BUY", "filled": 1, "average_price": 100, "executed_at": "1"},
            {"deployment_id": "d", "symbol": "BTC/USDT", "decision": "BUY", "filled": 1, "average_price": 200, "executed_at": "2"},
            {"deployment_id": "d", "symbol": "BTC/USDT", "decision": "SELL", "filled": 1, "average_price": 250, "executed_at": "3"},
            {"deployment_id": "d", "symbol": "BTC/USDT", "decision": "SELL", "filled": 5, "average_price": 100, "executed_at": "4"},
        ]
        # 1 @ 250 vs avg 150 = +100; then the remaining 1 @ 100 vs 150 = -50.
        assert CT.realised_pnl(fills) == Decimal(50)

    def test_only_profit_above_the_high_water_mark_is_chargeable(self):
        share = CT.profit_share(cumulative_pnl=Decimal(300), high_water_mark=100, share_pct=20)
        assert share.chargeable_profit == 200 and share.fee == Decimal("40.00")
        assert CT.profit_share(cumulative_pnl=Decimal(80), high_water_mark=100, share_pct=20).fee == 0
        assert CT.profit_share(cumulative_pnl=Decimal(-500), high_water_mark=0, share_pct=20).fee == 0

    def test_the_rate_is_capped(self):
        assert CT.profit_share(cumulative_pnl=Decimal(100), high_water_mark=0, share_pct=90).share_pct == CT.MAX_PROFIT_SHARE_PCT

    def test_it_is_always_test_mode(self):
        assert CT.profit_share(cumulative_pnl=Decimal(1), high_water_mark=0, share_pct=10).as_dict()["test_mode"] is True

    def test_accrual_raises_the_high_water_mark_and_is_once_per_period(self):
        sb = _store(copy_follows=[_follow()], signals=[
            {"deployment_id": "fdep-1", "symbol": "BTC/USDT", "decision": "BUY", "filled": 1, "average_price": 100, "executed_at": "2026-02-01"},
            {"deployment_id": "fdep-1", "symbol": "BTC/USDT", "decision": "SELL", "filled": 1, "average_price": 150, "executed_at": "2026-02-02"},
        ])
        follow = sb.rows["copy_follows"][0]
        row = run(CT.accrue(sb, follow, period_start="2026-02-01", period_end="2026-02-28"))
        assert row["fee_amount"] == pytest.approx(10.0) and row["test_mode"] is True
        assert follow["high_water_mark"] == pytest.approx(50.0)
        with pytest.raises(RuntimeError):
            run(CT.accrue(sb, follow, period_start="2026-02-01", period_end="2026-02-28"))


def test_the_migration_refuses_a_statement_that_is_not_test_mode():
    from pathlib import Path

    sql = (Path(__file__).resolve().parents[1] / "backend_app/migrations/089_f5_copy_trading.sql").read_text()
    assert "CONSTRAINT chk_cps_test_mode CHECK (test_mode)" in sql
    assert "CHECK (follower_id <> leader_user_id)" in sql


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@pytest.fixture
def client(monkeypatch):
    from fastapi.testclient import TestClient

    from backend_app.main import app
    from backend_app.routers import copy_trading as router_mod

    sb = _store()
    user = {"id": FOLLOWER}

    async def svc():
        return sb

    async def entitles(_sb, follower, library):
        return sb.rows.get("_entitled", False)

    monkeypatch.setattr(router_mod, "_service_client", svc)
    monkeypatch.setattr(CT, "subscription_entitles", entitles)
    app.dependency_overrides[get_current_user] = lambda: dict(user)
    app.dependency_overrides[get_admin_user] = lambda: {"id": "admin"}
    try:
        c = TestClient(app, raise_server_exceptions=False)
        c.sb, c.user = sb, user
        yield c
    finally:
        app.dependency_overrides.clear()


def _follow_body(**over):
    body = {"library_id": LIB, "strategy_id": COPY_STRAT, "pricing_model": "profit_share", "multiplier": 1.5, "accept_disclosure": True}
    body.update(over)
    return body


class TestRoutes:
    def test_disabled_is_404_except_status(self, client, monkeypatch):
        monkeypatch.delenv("COPY_TRADING_ENABLED", raising=False)
        assert client.get("/api/copy-trading/status").json()["enabled"] is False
        for res in (
            client.get(f"/api/copy-trading/listings/{LIB}"),
            client.post("/api/copy-trading/follows", json=_follow_body()),
            client.get("/api/copy-trading/follows"),
        ):
            assert res.status_code == 404 and res.json()["detail"]["error"] == "COPY_TRADING_DISABLED"

    def test_offer_shows_pricing_and_live_symbols_never_logic(self, client, flag_on):
        body = client.get(f"/api/copy-trading/listings/{LIB}").json()
        assert body["copy_enabled"] is True and body["symbols"] == ["BTC/USDT"]
        models = {o["model"] for o in body["pricing"]["options"]}
        assert models == {"subscription", "profit_share"}
        assert "nodes" not in str(body) and LEADER_STRAT not in str(body)

    def test_a_hidden_listing_is_404(self, client, flag_on):
        client.sb.rows["library_strategies"][0]["moderation_status"] = "pending"
        assert client.get(f"/api/copy-trading/listings/{LIB}").status_code == 404

    def test_strategy_graph_writes_nothing(self, client, flag_on):
        res = client.get(f"/api/copy-trading/listings/{LIB}/strategy-graph?symbol=BTC/USDT&max_entry_pct=5")
        assert res.status_code == 200 and CT.is_copy_graph(res.json())
        assert "copy_follows" not in client.sb.rows

    def test_follow_on_profit_share(self, client, flag_on):
        res = client.post("/api/copy-trading/follows", json=_follow_body())
        assert res.status_code == 201, res.text
        row = client.sb.rows["copy_follows"][0]
        assert row["leader_user_id"] == SELLER and row["leader_strategy_id"] == LEADER_STRAT
        assert row["profit_share_pct"] == 20 and row["symbol"] == "BTC/USDT" and row["multiplier"] == 1.5
        assert LEADER_STRAT not in res.text  # the follower never learns the seller's strategy id

    def test_follow_twice_is_409(self, client, flag_on):
        assert client.post("/api/copy-trading/follows", json=_follow_body()).status_code == 201
        res = client.post("/api/copy-trading/follows", json=_follow_body())
        assert res.status_code == 409 and res.json()["detail"]["error"] == "ALREADY_FOLLOWING"

    def test_subscription_needs_an_active_subscription(self, client, flag_on):
        res = client.post("/api/copy-trading/follows", json=_follow_body(pricing_model="subscription"))
        assert res.status_code == 403 and res.json()["detail"]["error"] == "SUBSCRIPTION_REQUIRED"
        client.sb.rows["_entitled"] = True
        res = client.post("/api/copy-trading/follows", json=_follow_body(pricing_model="subscription"))
        assert res.status_code == 201 and client.sb.rows["copy_follows"][0]["profit_share_pct"] is None

    @pytest.mark.parametrize("mutate,body,status,code", [
        (None, {"accept_disclosure": False}, 422, "DISCLOSURE_NOT_ACCEPTED"),
        ("not_offered", {}, 409, "COPY_NOT_OFFERED"),
        ("no_share", {}, 409, "PRICING_NOT_OFFERED"),
        (None, {"strategy_id": TV_STRAT}, 422, "NOT_A_COPY_STRATEGY"),
        (None, {"strategy_id": "77777777-7777-4777-8777-777777777777"}, 404, "STRATEGY_NOT_FOUND"),
        ("leader_stopped", {}, 409, "SYMBOL_NOT_RUNNING"),
        ("leader_paper", {}, 409, "SYMBOL_NOT_RUNNING"),
        ("self", {}, 422, "CANNOT_COPY_YOURSELF"),
    ])
    def test_follow_refusals(self, client, flag_on, mutate, body, status, code):
        rows = client.sb.rows
        if mutate == "not_offered":
            rows["copy_listing_settings"][0]["copy_enabled"] = False
        elif mutate == "no_share":
            rows["copy_listing_settings"][0]["profit_share_pct"] = None
        elif mutate == "leader_stopped":
            rows["strategy_deployments"][0]["status"] = "stopped"
        elif mutate == "leader_paper":
            rows["strategy_deployments"][0]["environment"] = "paper"
        elif mutate == "self":
            client.user["id"] = SELLER
        res = client.post("/api/copy-trading/follows", json=_follow_body(**body))
        assert res.status_code == status, res.text
        assert res.json()["detail"]["error"] == code
        assert not rows.get("copy_follows")

    def test_multiplier_is_bounded(self, client, flag_on):
        assert client.post("/api/copy-trading/follows", json=_follow_body(multiplier=6)).status_code == 422

    def test_transitions(self, client, flag_on):
        fid = client.post("/api/copy-trading/follows", json=_follow_body()).json()["follow"]["id"]
        assert client.post(f"/api/copy-trading/follows/{fid}/resume").status_code == 409
        assert client.post(f"/api/copy-trading/follows/{fid}/pause").json()["follow"]["status"] == "paused"
        assert client.post(f"/api/copy-trading/follows/{fid}/resume").json()["follow"]["status"] == "active"
        assert client.post(f"/api/copy-trading/follows/{fid}/stop").json()["follow"]["status"] == "stopped"
        assert client.post(f"/api/copy-trading/follows/{fid}/pause").status_code == 409
        assert client.get("/api/copy-trading/follows").json()["follows"] == []

    def test_another_users_follow_is_404(self, client, flag_on):
        fid = client.post("/api/copy-trading/follows", json=_follow_body()).json()["follow"]["id"]
        client.user["id"] = OTHER
        assert client.post(f"/api/copy-trading/follows/{fid}/stop").status_code == 404
        assert client.get(f"/api/copy-trading/follows/{fid}/signals").status_code == 404
        assert client.get(f"/api/copy-trading/follows/{fid}/profit-share").status_code == 404

    def test_profit_share_preview_writes_nothing(self, client, flag_on):
        fid = client.post("/api/copy-trading/follows", json=_follow_body()).json()["follow"]["id"]
        body = client.get(f"/api/copy-trading/follows/{fid}/profit-share").json()
        assert body["applies"] is True and body["current"]["test_mode"] is True
        assert "copy_profit_statements" not in client.sb.rows or client.sb.rows["copy_profit_statements"] == []

    def test_only_the_seller_sets_listing_settings(self, client, flag_on):
        body = {"copy_enabled": True, "allow_subscription": True, "profit_share_pct": 25}
        assert client.put(f"/api/copy-trading/listings/{LIB}/settings", json=body).status_code == 404
        client.user["id"] = SELLER
        assert client.put(f"/api/copy-trading/listings/{LIB}/settings", json=body).status_code == 200
        assert client.sb.rows["copy_listing_settings"][0]["profit_share_pct"] == 25
        bad = {"copy_enabled": True, "allow_subscription": False, "profit_share_pct": None}
        assert client.put(f"/api/copy-trading/listings/{LIB}/settings", json=bad).json()["detail"]["error"] == "NO_PRICING_OPTION"
        assert client.put(f"/api/copy-trading/listings/{LIB}/settings", json={**body, "profit_share_pct": 60}).status_code == 422

    def test_seller_view_never_names_followers(self, client, flag_on):
        client.post("/api/copy-trading/follows", json=_follow_body())
        client.user["id"] = SELLER
        body = client.get("/api/copy-trading/seller/followers").json()
        assert body["listings"][LIB]["active"] == 1 and body["listings"][LIB]["profit_share"] == 1
        assert FOLLOWER not in str(body) and body["billing_test_mode"] is True

    def test_admin_accrual_is_test_mode(self, client, flag_on):
        client.post("/api/copy-trading/follows", json=_follow_body())
        res = client.post("/api/copy-trading/admin/accrue", json={"period_start": "2026-02-01", "period_end": "2026-02-28"})
        assert res.status_code == 200 and res.json() == {"written": 1, "skipped": 0, "paused_overdue": 0, "test_mode": True}
        again = client.post("/api/copy-trading/admin/accrue", json={"period_start": "2026-02-01", "period_end": "2026-02-28"})
        assert again.json()["skipped"] == 1


# ---------------------------------------------------------------------------
# Profit-share collection (090, behind COPY_PROFIT_SHARE_BILLING_ENABLED)
# ---------------------------------------------------------------------------


@pytest.fixture
def billing_on(monkeypatch):
    monkeypatch.setenv(CT.BILLING_ENV, "true")
    monkeypatch.setenv(CT.RATE_ENV, "85.5")


class TestBillingSwitch:
    def test_off_by_default_and_needs_a_rate(self, monkeypatch):
        monkeypatch.delenv(CT.BILLING_ENV, raising=False)
        monkeypatch.delenv(CT.RATE_ENV, raising=False)
        assert CT.billing_enabled() is False
        monkeypatch.setenv(CT.BILLING_ENV, "true")
        assert CT.billing_enabled() is False
        for bad in ("", "abc", "0", "-1", "nan", "inf"):
            monkeypatch.setenv(CT.RATE_ENV, bad)
            assert CT.billing_enabled() is False, bad
        monkeypatch.setenv(CT.RATE_ENV, "85")
        assert CT.billing_enabled() is True

    def test_charge_is_test_mode_while_off(self, monkeypatch):
        monkeypatch.delenv(CT.BILLING_ENV, raising=False)
        assert CT.statement_charge(Decimal("10")) == {
            "test_mode": True, "status": "test", "amount_minor": None, "charge_currency": None, "fx_rate": None,
        }

    def test_charge_converts_to_paise(self, billing_on):
        c = CT.statement_charge(Decimal("10"))
        assert c["status"] == "due" and c["test_mode"] is False
        assert c["amount_minor"] == 85500 and c["charge_currency"] == "INR"

    def test_a_tiny_or_zero_fee_is_waived_not_rounded_up(self, billing_on):
        assert CT.statement_charge(Decimal("0"))["status"] == "waived"
        assert CT.statement_charge(Decimal("0.01"))["status"] == "waived"  # 0.855 INR < 1 INR
        assert CT.statement_charge(Decimal("0.0117"))["amount_minor"] == 100


def _statement(sb, **over):
    row = {
        "id": str(uuid.uuid4()), "follow_id": over.pop("follow_id"), "follower_id": FOLLOWER, "seller_id": SELLER,
        "status": "due", "amount_minor": 85500, "charge_currency": "INR", "provider_order_id": None,
        "fee_amount": 10, "created_at": "2026-02-28T00:00:00+00:00", "test_mode": False,
    }
    row.update(over)
    sb.rows.setdefault("copy_profit_statements", []).append(row)
    return row


class TestPayRoute:
    def _follow(self, client):
        return client.post("/api/copy-trading/follows", json=_follow_body()).json()["follow"]["id"]

    def test_refused_in_test_mode(self, client, flag_on, monkeypatch):
        monkeypatch.delenv(CT.BILLING_ENV, raising=False)
        fid = self._follow(client)
        st = _statement(client.sb, follow_id=fid)
        res = client.post(f"/api/copy-trading/follows/{fid}/profit-share/{st['id']}/pay")
        assert res.status_code == 409 and res.json()["detail"]["error"] == "BILLING_TEST_MODE"

    def test_creates_one_order_from_the_statement_and_reuses_it(self, client, flag_on, billing_on, monkeypatch):
        from backend_app.routers import billing as billing_mod

        calls = []

        def fake_order(statement, *, user_id):
            calls.append((statement["id"], user_id, statement["amount_minor"]))
            return {"order_id": "order_X", "razorpay_key": "rzp_live_k", "amount": statement["amount_minor"], "currency": "INR"}

        monkeypatch.setattr(CT, "create_payment_order", fake_order)
        monkeypatch.setattr(billing_mod, "_validate_keys", lambda provider: "rzp_live_k")
        fid = self._follow(client)
        st = _statement(client.sb, follow_id=fid)
        first = client.post(f"/api/copy-trading/follows/{fid}/profit-share/{st['id']}/pay")
        assert first.status_code == 200 and first.json()["order_id"] == "order_X" and first.json()["amount"] == 85500
        assert st["status"] == "pending_payment" and st["provider_order_id"] == "order_X"
        again = client.post(f"/api/copy-trading/follows/{fid}/profit-share/{st['id']}/pay")
        assert again.json()["order_id"] == "order_X" and len(calls) == 1
        assert calls == [(st["id"], FOLLOWER, 85500)]

    def test_paid_waived_and_foreign_statements_are_refused(self, client, flag_on, billing_on, monkeypatch):
        monkeypatch.setattr(CT, "create_payment_order", lambda *a, **k: pytest.fail("no order"))
        fid = self._follow(client)
        for status in ("paid", "waived", "test"):
            st = _statement(client.sb, follow_id=fid, status=status)
            res = client.post(f"/api/copy-trading/follows/{fid}/profit-share/{st['id']}/pay")
            assert res.status_code == 409 and res.json()["detail"]["error"] == "STATEMENT_NOT_PAYABLE"
        other = _statement(client.sb, follow_id=fid, follower_id=OTHER)
        assert client.post(f"/api/copy-trading/follows/{fid}/profit-share/{other['id']}/pay").status_code == 404

    def test_order_failure_charges_nothing_and_leaves_the_statement(self, client, flag_on, billing_on, monkeypatch):
        def boom(*_a, **_k):
            raise CT.PaymentOrderFailed("down")

        monkeypatch.setattr(CT, "create_payment_order", boom)
        fid = self._follow(client)
        st = _statement(client.sb, follow_id=fid)
        res = client.post(f"/api/copy-trading/follows/{fid}/profit-share/{st['id']}/pay")
        assert res.status_code == 503 and st["status"] == "due" and st["provider_order_id"] is None

    def test_resume_is_refused_while_a_statement_is_overdue(self, client, flag_on):
        fid = self._follow(client)
        client.post(f"/api/copy-trading/follows/{fid}/pause")
        st = _statement(client.sb, follow_id=fid, created_at="2020-01-01T00:00:00+00:00")
        res = client.post(f"/api/copy-trading/follows/{fid}/resume")
        assert res.status_code == 409 and res.json()["detail"]["error"] == "UNPAID_PROFIT_SHARE"
        st["status"] = "paid"
        assert client.post(f"/api/copy-trading/follows/{fid}/resume").json()["follow"]["status"] == "active"

    def test_accrual_pauses_overdue_follows(self, client, flag_on):
        fid = self._follow(client)
        _statement(client.sb, follow_id=fid, created_at="2020-01-01T00:00:00+00:00")
        res = client.post("/api/copy-trading/admin/accrue", json={"period_start": "2026-03-01", "period_end": "2026-03-31"})
        assert res.json()["paused_overdue"] == 1
        assert next(f for f in client.sb.rows["copy_follows"] if f["id"] == fid)["status"] == "paused"

    def test_a_recent_unpaid_statement_does_not_pause(self, client, flag_on):
        fid = self._follow(client)
        _statement(client.sb, follow_id=fid, created_at="2999-01-01T00:00:00+00:00")
        assert run(CT.pause_overdue(client.sb)) == 0


class TestSettlement:
    def _sb(self, **over):
        sb = _store()
        row = {"id": "st1", "follow_id": "f1", "follower_id": FOLLOWER, "status": "pending_payment", "provider_order_id": "order_X"}
        row.update(over)
        sb.rows["copy_profit_statements"] = [row]
        return sb, row

    def test_settles_the_payers_statement(self):
        sb, row = self._sb(amount_minor=85501)
        assert run(CT.settle_statement(sb, {"statement_id": "st1", "user_id": FOLLOWER}, payment_id="pay_1", order_id="order_X"))
        assert row["status"] == "paid" and row["provider_payment_id"] == "pay_1" and row["paid_at"]
        # 091: the seller's 90% (rounded down to the paisa) is recorded for the payout.
        assert row["seller_share_minor"] == 76950 and row["platform_fee_minor"] == 8551

    def test_seller_split_is_the_marketplace_rule(self):
        assert CT.seller_split(100) == (90, 10)
        assert CT.seller_split(85500) == (76950, 8550)

    def test_refuses_another_users_statement(self):
        sb, row = self._sb()
        assert not run(CT.settle_statement(sb, {"statement_id": "st1", "user_id": OTHER}, payment_id="pay_1", order_id="order_X"))
        assert row["status"] == "pending_payment"

    def test_refuses_a_different_order(self):
        sb, row = self._sb()
        assert not run(CT.settle_statement(sb, {"statement_id": "st1", "user_id": FOLLOWER}, payment_id="pay_1", order_id="order_Y"))
        assert row["status"] == "pending_payment"

    def test_is_idempotent(self):
        sb, row = self._sb(status="paid", provider_payment_id="pay_1")
        assert run(CT.settle_statement(sb, {"statement_id": "st1", "user_id": FOLLOWER}, payment_id="pay_2", order_id="order_X"))
        assert row["provider_payment_id"] == "pay_1"

    def test_the_webhook_routes_profit_share_to_settlement(self, monkeypatch):
        from backend_app.routers import billing as billing_mod

        seen = {}

        async def fake_settle(sb, notes, *, payment_id, order_id):
            seen.update(notes=notes, payment_id=payment_id, order_id=order_id)
            return True

        monkeypatch.setattr(CT, "settle_statement", fake_settle)
        monkeypatch.setattr(billing_mod, "_background_sb", lambda: object())
        order_notes = {"user_id": FOLLOWER, "item": CT.PROFIT_SHARE_ITEM, "statement_id": "st1", "currency": "INR"}
        meta = billing_mod._razorpay_settlement_metadata(order_notes, {"id": "pay_1", "order_id": "order_X", "amount": 85500})
        run(billing_mod._apply_billing_entitlement(FOLLOWER, CT.PROFIT_SHARE_ITEM, False, meta, provider="razorpay"))
        assert seen == {"notes": {**meta, "user_id": FOLLOWER}, "payment_id": "pay_1", "order_id": "order_X"}


def test_migration_090_lifts_test_mode_with_coherence_checks():
    from pathlib import Path

    root = Path(__file__).resolve().parents[1] / "backend_app/migrations"
    sql = (root / "090_f5_profit_share_collection.sql").read_text()
    assert "DROP CONSTRAINT IF EXISTS chk_cps_test_mode" in sql
    assert "CHECK (test_mode = (status = 'test'))" in sql
    assert "amount_minor >= 100 AND charge_currency = 'INR'" in sql
    assert "UNIQUE (provider_order_id)" in sql
    assert (root / "rollback/090_f5_rollback.sql").exists()


def test_migration_091_pays_sellers_through_the_creator_payout():
    from pathlib import Path

    root = Path(__file__).resolve().parents[1] / "backend_app/migrations"
    sql = (root / "091_f5_profit_share_payouts.sql").read_text()
    assert "CREATE OR REPLACE FUNCTION public.create_creator_payout(" in sql
    assert "INSERT INTO public.copy_profit_payout_claims (payout_id, statement_id)" in sql
    assert "DELETE FROM public.copy_profit_payout_claims" in sql
    assert "UNIQUE (statement_id)" in sql
    assert (root / "rollback/091_f5_rollback.sql").exists()
