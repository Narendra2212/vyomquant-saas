"""F1: starter strategy templates are real, working strategies.

A template is only useful if the strategy it produces (a) is accepted by the same
compiler ``POST /api/strategies`` uses, and (b) actually trades: it enters AND exits on
ordinary price action. Both are asserted against the real registry, validator, compiler
and DAG engine; nothing is mocked except the caller's identity on the HTTP routes.
"""

from __future__ import annotations

import os
import re

import numpy as np
import pandas as pd
import pytest

from backend_app.backend import strategy_compiler as SC
from backend_app.backend import strategy_templates as T
from backend_app.backend.dag_engine import DAGEngine
from backend_app.backend.strategy_dag import registry as registry_module
from backend_app.backend.strategy_dag.schema import EDGE_ID_PATTERN, NODE_ID_PATTERN, load_graph
from backend_app.core.dependencies import get_current_user
from backend_app.core.safety_config import ExecutionFlags, SafetyMonitor
from backend_app.routers.strategies import _compile_payload, _market_identity

TEMPLATE_IDS = [t.id for t in T.TEMPLATES]


@pytest.fixture(scope="module")
def reg():
    return registry_module.build_registry()


@pytest.fixture(scope="module")
def candles():
    """Deterministic: a slow sine wave on a gentle up-drift, so every template sees
    trends, pullbacks and breakouts in 600 hourly bars."""
    n = 600
    t = np.arange(n)
    close = pd.Series(
        100 + 10 * np.sin(t / 25) + t * 0.02,
        index=pd.date_range("2024-01-01", periods=n, freq="1h", name="timestamp"),
    )
    return pd.DataFrame(
        {
            "open": close.shift(1).fillna(close.iloc[0]),
            "high": close + 0.8,
            "low": close - 0.8,
            "close": close,
            "volume": 10.0,
        },
        index=close.index,
    )


@pytest.fixture
def execution_permitted():
    """The platform's own paper switch, restored afterwards (same pattern as
    ``test_plan_engine_adaptation_fidelity``); no safety check is patched."""
    names = (
        "LIVE_TRADING_ENABLED",
        "PAPER_TRADING_ENABLED",
        "MANUAL_ORDER_EXECUTION",
        "STRATEGY_SIGNAL_EXECUTION",
        "BACKTEST_CAN_SUBMIT_ORDERS",
        "ALLOW_ML_INFERENCE",
    )
    previous_mode = os.environ.get("VYOMQUANT_MODE")
    previous = {n: getattr(ExecutionFlags, n) for n in names}
    os.environ["VYOMQUANT_MODE"] = "paper"
    try:
        ExecutionFlags.enable_paper_trading()
        yield
    finally:
        for n, v in previous.items():
            setattr(ExecutionFlags, n, v)
        if previous_mode is None:
            os.environ.pop("VYOMQUANT_MODE", None)
        else:
            os.environ["VYOMQUANT_MODE"] = previous_mode


class TestCatalog:
    def test_every_template_is_listed_with_its_defaults(self):
        listed = T.list_templates()
        assert [t["id"] for t in listed] == TEMPLATE_IDS
        for entry in listed:
            assert entry["name"] and entry["summary"] and entry["how_it_works"]
            assert entry["default_timeframe"] in T.TEMPLATE_TIMEFRAMES
            assert set(entry["risk"]) == {"position_size_pct", "stop_loss_pct", "take_profit_pct"}
            # Fractions, as resolve_backtest_risk reads them - never whole percents.
            assert all(0 < v < 1 for v in entry["risk"].values())

    def test_an_unknown_template_is_refused(self):
        with pytest.raises(T.TemplateError) as exc:
            T.build_strategy_payload("nope")
        assert exc.value.code == "TEMPLATE_NOT_FOUND"

    @pytest.mark.parametrize("symbol", ["btc", "BTC/USDT; drop", "", "/USDT"])
    def test_a_bad_symbol_is_refused(self, symbol):
        with pytest.raises(T.TemplateError) as exc:
            T.build_strategy_payload("ema_crossover", symbol=symbol or "x")
        assert exc.value.code == "INVALID_SYMBOL"

    def test_symbol_spellings_are_normalised(self):
        for raw in ("ethusdt", "ETH-USDT", "eth/usdt"):
            assert T.build_strategy_payload("ema_crossover", symbol=raw)["symbol"] == "ETH/USDT"

    def test_a_bad_timeframe_is_refused(self):
        with pytest.raises(T.TemplateError) as exc:
            T.build_strategy_payload("ema_crossover", timeframe="7m")
        assert exc.value.code == "INVALID_TIMEFRAME"


@pytest.mark.parametrize("template_id", TEMPLATE_IDS)
class TestEachTemplateIsARealStrategy:
    def test_ids_are_fresh_and_well_formed(self, template_id):
        a = T.build_strategy_payload(template_id)
        b = T.build_strategy_payload(template_id)
        for payload in (a, b):
            assert all(NODE_ID_PATTERN.match(n["id"]) for n in payload["nodes"])
            assert all(EDGE_ID_PATTERN.match(e["id"]) for e in payload["edges"])
        assert not {n["id"] for n in a["nodes"]} & {n["id"] for n in b["nodes"]}

    def test_the_save_path_compiler_accepts_it_for_the_chosen_market(self, template_id):
        payload = T.build_strategy_payload(template_id, symbol="XRP/USDT", timeframe="5m")
        compiled = _compile_payload(payload)
        assert len(compiled.plan.action_nodes) == 2
        # The saved row's market comes from the DATA node, exactly as create_strategy reads it.
        assert _market_identity(compiled.graph) == {"symbol": "XRP/USDT", "timeframe": "5m"}

    def test_orders_are_sized_explicitly(self, template_id):
        actions = [n for n in T.build_strategy_payload(template_id)["nodes"] if n["category"] == "ACTION"]
        entry = next(n for n in actions if n["block_id"] == "action_buy_market")
        exit_ = next(n for n in actions if n["block_id"] == "action_sell_market")
        assert entry["params"] == {
            "quantity_type": "percent_of_equity", "quantity": 10, "client_tag": "template_entry",
        }
        # The exit can only reduce: spot paths cap a sell at the holding.
        assert exit_["params"]["reduce_only"] is True

    def test_it_enters_and_exits_in_the_engine(self, template_id, reg, candles, execution_permitted):
        graph = load_graph(T.build_strategy_payload(template_id))
        plan = SC.compile_graph(graph, reg)
        nodes, edges = SC.plan_to_engine_graph(plan, reg)
        assert sorted(n["action"] for n in nodes if n.get("action")) == ["buy", "sell"]
        signals = DAGEngine(enable_tracing=False, enable_event_buffer=False).execute(
            nodes=nodes, edges=edges, market_data=candles
        )["signals"]
        buys, sells = int((signals == 1).sum()), int((signals == -1).sum())
        assert buys >= 2 and sells >= 2, f"{template_id}: {buys} entries, {sells} exits"
        # Edge-triggered: a handful of trades over 600 bars, not one order per bar.
        assert buys < 20 and sells < 20


def test_safe_mode_is_restored():
    assert SafetyMonitor.check_execution_allowed("strategy_signal")


# ---------------------------------------------------------------------------
# HTTP
# ---------------------------------------------------------------------------


@pytest.fixture
def client():
    from fastapi.testclient import TestClient

    from backend_app.core.rate_limit import limiter
    from backend_app.main import app

    limiter.reset()
    app.dependency_overrides[get_current_user] = lambda: {"id": "u-templates", "email": "qa@example.com"}
    try:
        yield TestClient(app, raise_server_exceptions=False)
    finally:
        app.dependency_overrides.clear()
        limiter.reset()


class TestRoutes:
    def test_catalog(self, client):
        res = client.get("/api/strategy-templates")
        assert res.status_code == 200
        assert [t["id"] for t in res.json()["templates"]] == TEMPLATE_IDS

    def test_graph_is_a_ready_to_save_body(self, client):
        res = client.get(
            "/api/strategy-templates/rsi_mean_reversion/graph",
            params={"symbol": "BNBUSDT", "timeframe": "1h", "name": "My first bot"},
        )
        assert res.status_code == 200
        body = res.json()
        assert body["name"] == "My first bot"
        assert body["symbol"] == "BNB/USDT" and body["timeframe"] == "1h"
        assert body["template_id"] == "rsi_mean_reversion"
        _compile_payload(body)

    def test_unknown_template_is_404(self, client):
        res = client.get("/api/strategy-templates/nope/graph")
        assert res.status_code == 404
        assert res.json()["detail"]["error"] == "TEMPLATE_NOT_FOUND"

    def test_bad_timeframe_is_422(self, client):
        res = client.get("/api/strategy-templates/ema_crossover/graph", params={"timeframe": "2w"})
        assert res.status_code == 422
        assert res.json()["detail"]["error"] == "INVALID_TIMEFRAME"

    def test_signed_out_is_refused(self):
        from fastapi.testclient import TestClient

        from backend_app.main import app

        res = TestClient(app, raise_server_exceptions=False).get("/api/strategy-templates")
        assert res.status_code in (401, 403)


def test_default_names_say_what_and_where():
    name = T.build_strategy_payload("donchian_breakout", symbol="SOL/USDT", timeframe="4h")["name"]
    assert re.fullmatch(r"Donchian channel breakout · SOL/USDT 4h", name)
