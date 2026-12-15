"""F4: TradingView alerts as a strategy's signal source.

What is pinned:
* a TradingView strategy is a valid builder strategy whose graph never signals itself;
* alerts parse strictly, and the bot turns a queued alert into the SAME order payload shape
  a graph signal produces (so every later check applies), dropping stale ones;
* the receiver only queues - it never places an order - and only for a running deployment;
* the secret is stored only as a hash, shown once, and rotation kills the old URL.
"""

from __future__ import annotations

import asyncio
import inspect
import json
import os
import time
import uuid
from decimal import Decimal
from typing import Any, Dict, List

import numpy as np
import pandas as pd
import pytest

from backend_app.backend import strategy_compiler as SC
from backend_app.backend import tradingview as TV
from backend_app.backend.dag_engine import DAGEngine
from backend_app.backend.strategy_dag import registry as registry_module
from backend_app.backend.strategy_dag.schema import load_graph
from backend_app.core.dependencies import get_current_user
from backend_app.core.safety_config import ExecutionFlags
from backend_app.routers.strategies import _compile_payload


def run(coro):
    return asyncio.run(coro)


def _stored(payload):
    cols = _compile_payload(payload).canonical_columns
    return (cols() if callable(cols) else cols)["graph_json"]


# ---------------------------------------------------------------------------
# The strategy
# ---------------------------------------------------------------------------


class TestStrategy:
    def test_it_saves_as_a_valid_strategy_and_is_recognised(self):
        payload = TV.build_strategy_payload(symbol="eth-usdt", timeframe="5m", name=None, entry_pct=25)
        compiled = _compile_payload(payload)
        assert compiled.validation_state == "VALID"
        # What strategy_versions.blueprint stores: the canonical graph, as saved.
        stored = _stored(payload)
        assert TV.is_tradingview_graph(stored)
        assert TV.entry_percent(stored) == Decimal("25")
        assert TV.graph_symbol(stored) == "ETH/USDT"
        assert payload["name"] == "TradingView · ETH/USDT 5m"

    def test_an_ordinary_strategy_is_not_one(self):
        from backend_app.backend.strategy_templates import build_strategy_payload

        assert not TV.is_tradingview_graph(build_strategy_payload("ema_crossover"))
        assert not TV.is_tradingview_graph(None)

    @pytest.mark.parametrize("kwargs", [{"timeframe": "2m"}, {"entry_pct": 0}, {"entry_pct": 101}])
    def test_bad_inputs(self, kwargs):
        base = {"symbol": "BTC/USDT", "timeframe": "1m", "name": None, "entry_pct": 10} | kwargs
        with pytest.raises(TV.AlertError):
            TV.build_strategy_payload(**base)

    def test_the_graph_never_signals_by_itself(self):
        previous_mode = os.environ.get("VYOMQUANT_MODE")
        previous = ExecutionFlags.STRATEGY_SIGNAL_EXECUTION, ExecutionFlags.PAPER_TRADING_ENABLED
        os.environ["VYOMQUANT_MODE"] = "paper"
        ExecutionFlags.enable_paper_trading()
        try:
            reg = registry_module.build_registry()
            graph = load_graph(TV.build_strategy_payload(symbol="BTC/USDT", timeframe="1h", name=None, entry_pct=10))
            plan = SC.compile_graph(graph, reg)
            nodes, edges = SC.plan_to_engine_graph(plan, reg)
            t = np.arange(400)
            close = pd.Series(100 + 15 * np.sin(t / 9), index=pd.date_range("2024-01-01", periods=400, freq="1h", name="timestamp"))
            candles = pd.DataFrame({"open": close, "high": close + 1, "low": close - 1, "close": close, "volume": 1.0})
            signals = DAGEngine(enable_tracing=False, enable_event_buffer=False).execute(
                nodes=nodes, edges=edges, market_data=candles
            )["signals"]
            assert int((signals != 0).sum()) == 0
        finally:
            ExecutionFlags.STRATEGY_SIGNAL_EXECUTION, ExecutionFlags.PAPER_TRADING_ENABLED = previous
            if previous_mode is None:
                os.environ.pop("VYOMQUANT_MODE", None)
            else:
                os.environ["VYOMQUANT_MODE"] = previous_mode


# ---------------------------------------------------------------------------
# Alerts
# ---------------------------------------------------------------------------


class TestParse:
    @pytest.mark.parametrize("body,decision", [
        (b"buy", "BUY"), (b" SELL ", "CLOSE"), (b"exit", "CLOSE"),
        (b'{"action":"buy","id":"a1"}', "BUY"), (b'{"action":"close"}', "CLOSE"),
    ])
    def test_accepted(self, body, decision):
        assert TV.parse_alert(body, strategy_symbol="BTC/USDT").decision == decision

    def test_id_is_kept(self):
        assert TV.parse_alert(b'{"action":"buy","id":"x-1"}', strategy_symbol=None).alert_id == "x-1"

    @pytest.mark.parametrize("body,code", [
        (b"", "ALERT_EMPTY"), (b"short", "ALERT_ACTION_UNKNOWN"), (b"{nope", "ALERT_NOT_JSON"),
        (b"[1]", "ALERT_ACTION_UNKNOWN"), (b'{"action":"buy","symbol":"ETHUSDT"}', "ALERT_SYMBOL_MISMATCH"),
        (b"x" * (TV.MAX_BODY_BYTES + 1), "ALERT_TOO_LARGE"),
    ])
    def test_refused(self, body, code):
        with pytest.raises(TV.AlertError) as err:
            TV.parse_alert(body, strategy_symbol="BTC/USDT")
        assert err.value.code == code

    def test_tradingview_ticker_spelling_matches(self):
        assert TV.parse_alert(b'{"action":"buy","ticker":"BTCUSDT"}', strategy_symbol="BTC/USDT").decision == "BUY"


class FakeRedis:
    def __init__(self):
        self.lists: Dict[str, List[str]] = {}
        self.keys: Dict[str, str] = {}

    async def set(self, key, value, ex=None, nx=False):
        if nx and key in self.keys:
            return None
        self.keys[key] = value
        return True

    async def rpush(self, key, value):
        self.lists.setdefault(key, []).append(value)

    async def ltrim(self, key, start, end):
        self.lists[key] = self.lists.get(key, [])[start:] if end == -1 else self.lists[key][start:end + 1]

    async def expire(self, key, ttl):
        return True

    async def llen(self, key):
        return len(self.lists.get(key, []))

    async def lpop(self, key):
        items = self.lists.get(key, [])
        return items.pop(0) if items else None


BLUEPRINT = {
    "deployment_id": "dep-1", "strategy_id": "s-1", "symbol": "BTC/USDT", "market_type": "spot",
    "nodes": TV.build_strategy_payload(symbol="BTC/USDT", timeframe="1m", name=None, entry_pct=20)["nodes"],
}


@pytest.fixture
def redis():
    return FakeRedis()


def evaluator(redis):
    async def factory():
        return redis

    return TV.TradingViewSignalEvaluator(BLUEPRINT, client_factory=factory)


class TestEvaluator:
    def test_buy_is_sized_from_the_entry_percent(self, redis):
        ev = evaluator(redis)
        run(TV.enqueue("dep-1", TV.Alert("BUY", "a", time.time()), client=redis))
        assert run(ev.has_pending())
        order = run(ev.next_order(price=50_000, equity=10_000, position_base=0))
        assert order["side"] == "buy" and order["reduce_only"] is False
        assert order["qty"] == pytest.approx(10_000 * 0.20 / 50_000)
        assert order["source"] == "tradingview" and order["signal_id"] == "a"
        assert not run(ev.has_pending())

    def test_exit_closes_the_whole_position_and_only_reduces(self, redis):
        ev = evaluator(redis)
        run(TV.enqueue("dep-1", TV.Alert("CLOSE", None, time.time()), client=redis))
        order = run(ev.next_order(price=100, equity=1_000, position_base=0.37))
        assert order["side"] == "sell" and order["qty"] == pytest.approx(0.37) and order["reduce_only"] is True

    def test_exit_with_nothing_held_places_nothing(self, redis):
        ev = evaluator(redis)
        run(TV.enqueue("dep-1", TV.Alert("CLOSE", None, time.time()), client=redis))
        assert run(ev.next_order(price=100, equity=1_000, position_base=0)) is None
        assert ev.last_refusal == "NOTHING_TO_CLOSE"

    def test_a_stale_alert_is_dropped_not_traded(self, redis):
        ev = evaluator(redis)
        run(TV.enqueue("dep-1", TV.Alert("BUY", None, time.time() - TV.MAX_ALERT_AGE_SECONDS - 5), client=redis))
        run(TV.enqueue("dep-1", TV.Alert("BUY", "fresh", time.time()), client=redis))
        order = run(ev.next_order(price=100, equity=1_000, position_base=0))
        assert order["signal_id"] == "fresh"

    def test_garbage_in_the_queue_is_skipped(self, redis):
        ev = evaluator(redis)
        redis.lists["vq:tv:alerts:dep-1"] = ["not json"]
        assert run(ev.next_order(price=100, equity=1_000, position_base=0)) is None

    def test_queues_are_per_deployment(self, redis):
        run(TV.enqueue("other", TV.Alert("BUY", None, time.time()), client=redis))
        assert not run(evaluator(redis).has_pending())

    def test_first_delivery(self, redis):
        alert = TV.Alert("BUY", "same", time.time())
        assert run(TV.first_delivery("w1", alert, client=redis)) is True
        assert run(TV.first_delivery("w1", alert, client=redis)) is False
        assert run(TV.first_delivery("w2", alert, client=redis)) is True
        assert run(TV.first_delivery("w1", TV.Alert("BUY", None, 0), client=redis)) is True


def test_the_bot_takes_alerts_through_its_normal_order_path():
    from backend_app.backend import master_executor

    src = inspect.getsource(master_executor)
    tv_at = src.index("order_payload = await tv_eval.next_order(")
    graph_at = src.index("self.graph_eval.on_closed_bars,")
    # Evaluation is the only branch point: the paid-period, plan, execution-limit, risk and
    # kill-switch checks all come after it, for both sources.
    assert tv_at < graph_at < src.index("authorization_reason = evaluate_authorization_window(") < src.index(
        "await self.risk_manager.validate_trade_request("
    )
    assert "TradingViewSignalEvaluator(strategy_blueprint)" in src


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


class _Q:
    def __init__(self, db, table):
        self.db, self.table, self.filters, self.write = db, table, [], None

    def select(self, *_a, **_k):
        return self

    def eq(self, col, val):
        self.filters.append(("eq", col, val))
        return self

    def in_(self, col, vals):
        self.filters.append(("in", col, list(vals)))
        return self

    def order(self, *_a, **_k):
        return self

    def limit(self, _n):
        return self

    def insert(self, row):
        self.write = ("insert", row)
        return self

    def update(self, row):
        self.write = ("update", row)
        return self

    def _match(self, r):
        for op, col, val in self.filters:
            if op == "eq" and str(r.get(col)) != str(val):
                return False
            if op == "in" and r.get(col) not in val:
                return False
        return True

    def execute(self):
        rows = self.db.rows.setdefault(self.table, [])
        if self.write and self.write[0] == "insert":
            row = {"id": str(uuid.uuid4()), "revoked_at": None, **self.write[1]}
            rows.append(row)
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

    def table(self, name):
        return _Q(self, name)


TV_GRAPH = _stored(TV.build_strategy_payload(symbol="BTC/USDT", timeframe="1m", name=None, entry_pct=10))
STRAT = "11111111-1111-4111-8111-111111111111"
PLAIN = "22222222-2222-4222-8222-222222222222"


@pytest.fixture
def client(monkeypatch, redis):
    from fastapi.testclient import TestClient

    from backend_app.main import app
    from backend_app.routers import tradingview as router_mod

    sb = FakeSB({
        "strategies": [{"id": STRAT, "user_id": "u1", "name": "TV BTC"}, {"id": PLAIN, "user_id": "u1", "name": "EMA"}],
        "strategy_versions": [
            {"strategy_id": STRAT, "is_current": True, "blueprint": TV_GRAPH},
            {"strategy_id": PLAIN, "is_current": True, "blueprint": {"nodes": [], "edges": []}},
        ],
        "strategy_deployments": [{"id": "dep-9", "user_id": "u1", "strategy_id": STRAT, "status": "running"}],
    })

    async def svc():
        return sb

    async def fake_redis():
        return redis

    monkeypatch.setattr(router_mod, "_service_client", svc)
    monkeypatch.setattr(TV, "_redis", fake_redis)
    app.dependency_overrides[get_current_user] = lambda: {"id": "u1"}
    try:
        c = TestClient(app, raise_server_exceptions=False)
        c.sb, c.redis = sb, redis
        yield c
    finally:
        app.dependency_overrides.clear()


def _create(client, strategy_id=STRAT):
    return client.post("/api/tradingview/webhooks", json={"strategy_id": strategy_id})


def _path(url):
    return url[url.index("/api/tradingview/hook/"):]


class TestRoutes:
    def test_strategy_graph_writes_nothing(self, client):
        res = client.get("/api/tradingview/strategy-graph?symbol=SOL/USDT&timeframe=15m&entry_pct=5")
        assert res.status_code == 200 and TV.is_tradingview_graph(res.json())
        assert client.sb.rows.get("tradingview_webhooks") in (None, [])

    def test_create_returns_the_url_once_and_stores_only_a_hash(self, client):
        res = _create(client)
        assert res.status_code == 201
        url = res.json()["url"]
        token = url.rsplit("/", 1)[1]
        stored = client.sb.rows["tradingview_webhooks"][0]
        assert stored["token_hash"] == TV.token_hash(token) and token not in json.dumps(stored)
        assert "url" not in json.dumps(client.get("/api/tradingview/webhooks").json())
        assert client.get("/api/tradingview/webhooks").json()["webhooks"][0]["strategy_name"] == "TV BTC"

    def test_only_a_tradingview_strategy_you_own(self, client):
        assert _create(client, PLAIN).status_code == 422
        client.sb.rows["strategies"][0]["user_id"] = "someone-else"
        assert _create(client).status_code == 404

    def test_one_url_per_strategy(self, client):
        assert _create(client).status_code == 201
        assert _create(client).status_code == 409

    def test_an_alert_is_queued_for_the_running_bot_not_executed(self, client):
        path = _path(_create(client).json()["url"])
        res = client.post(path, content=b'{"action":"buy","id":"tv-1"}')
        assert res.status_code == 202 and res.json() == {"status": "queued", "queued_for": 1}
        assert len(client.redis.lists["vq:tv:alerts:dep-9"]) == 1
        log = client.sb.rows["tradingview_alerts"]
        assert log[-1]["outcome"] == "queued" and log[-1]["deployment_id"] == "dep-9"

    def test_a_repeated_alert_id_is_not_queued_twice(self, client):
        path = _path(_create(client).json()["url"])
        client.post(path, content=b'{"action":"buy","id":"tv-1"}')
        res = client.post(path, content=b'{"action":"buy","id":"tv-1"}')
        assert res.json()["status"] == "duplicate"
        assert len(client.redis.lists["vq:tv:alerts:dep-9"]) == 1

    def test_no_running_bot_is_a_409_and_is_logged(self, client):
        path = _path(_create(client).json()["url"])
        client.sb.rows["strategy_deployments"][0]["status"] = "paused"
        res = client.post(path, content=b"buy")
        assert res.status_code == 409
        assert client.sb.rows["tradingview_alerts"][-1]["reason"] == "NO_RUNNING_DEPLOYMENT"
        assert not client.redis.lists

    def test_a_bad_alert_is_refused_and_logged(self, client):
        path = _path(_create(client).json()["url"])
        assert client.post(path, content=b"hodl").status_code == 422
        assert client.sb.rows["tradingview_alerts"][-1]["reason"] == "ALERT_ACTION_UNKNOWN"

    def test_an_unknown_token_is_a_404(self, client):
        assert client.post("/api/tradingview/hook/" + "x" * 43, content=b"buy").status_code == 404
        assert client.post("/api/tradingview/hook/short", content=b"buy").status_code == 404

    def test_rotation_kills_the_old_url(self, client):
        created = _create(client).json()
        old = _path(created["url"])
        rotated = client.post(f"/api/tradingview/webhooks/{created['webhook']['id']}/rotate")
        assert rotated.status_code == 200
        assert client.post(old, content=b"buy").status_code == 404
        assert client.post(_path(rotated.json()["url"]), content=b"buy").status_code == 202

    def test_revoke(self, client):
        created = _create(client).json()
        assert client.delete(f"/api/tradingview/webhooks/{created['webhook']['id']}").status_code == 200
        assert client.post(_path(created["url"]), content=b"buy").status_code == 404

    def test_alert_log(self, client):
        path = _path(_create(client).json()["url"])
        client.post(path, content=b"buy")
        alerts = client.get("/api/tradingview/alerts").json()["alerts"]
        assert alerts and alerts[0]["outcome"] == "queued"

    def test_queue_down_is_a_503(self, client, monkeypatch):
        path = _path(_create(client).json()["url"])

        async def none():
            return None

        monkeypatch.setattr(TV, "_redis", none)
        assert client.post(path, content=b'{"action":"buy","id":"z"}').status_code == 503
