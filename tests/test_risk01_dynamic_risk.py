# -*- coding: utf-8 -*-
"""RISK-01: builder blocks feed a per-bar stop / target / size into an entry action.

The safety rule under test throughout: a block can TIGHTEN the strategy's risk (a smaller
stop, a smaller position) but never loosen it.
"""

from decimal import Decimal

import numpy as np
import pandas as pd
import pytest
from backend_app.backend import dag_engine as de
from backend_app.backend.strategy_dag import block_specs as bs
from backend_app.backend.strategy_dag import registry as registry_module
from backend_app.backend.strategy_dag import validator as V
from backend_app.backend.strategy_dag.schema import EdgeSpec, StrategyGraph
from tests.test_logic_and_indicator_executors import (_action, _data, _node,
                                                      _required, run_graph)


@pytest.fixture(scope="module")
def reg():
    return registry_module.build_registry()


def _candles(n=240, *, falling_tail=False):
    stamps = pd.date_range("2024-01-01", periods=n, freq="5min", name="timestamp")
    values = 100 + 8 * np.sin(np.linspace(0, 10 * np.pi, n))
    if falling_tail:  # end on a sell-off so RSI < 40 on the last bar and the action fires
        values[-30:] = values[-31] - np.arange(1, 31) * 0.8
    close = pd.Series(values, index=stamps)
    return pd.DataFrame(
        {"open": close, "high": close + 1, "low": close - 1, "close": close,
         "volume": pd.Series(1000.0, index=stamps)},
        index=stamps,
    )


# -- descriptors -----------------------------------------------------------------------


def test_engine_and_specs_agree_on_the_risk_ports():
    assert de.ACTION_RISK_PORTS == bs.RISK_INPUT_PORTS


def test_entry_actions_take_optional_risk_ports_and_exits_do_not(reg):
    for block_id in ("action_buy_market", "action_sell_market",
                     "action_buy_limit", "action_sell_limit"):
        ports = {p.name: p for p in reg[block_id].inputs}
        assert set(ports) == {"signal", *bs.RISK_INPUT_PORTS}, block_id
        assert ports["signal"].required
        assert not any(ports[name].required for name in bs.RISK_INPUT_PORTS)
    for spec in bs.action_specs():
        if spec.metadata.get("intent") == "exit":
            assert [p.name for p in spec.inputs] == ["signal"], spec.block_id


# -- the clamp -------------------------------------------------------------------------


@pytest.mark.parametrize(
    "port, block, configured, expected",
    [
        ("stop_loss_pct", 0.01, 0.05, 0.01),   # tighter: taken
        ("stop_loss_pct", 0.20, 0.05, 0.05),   # wider: clamped to the strategy's stop
        ("size_pct", 0.50, 0.10, 0.10),        # bigger: clamped to the strategy's size
        ("size_pct", 0.02, 0.10, 0.02),        # smaller: taken
        ("take_profit_pct", 0.30, 0.15, 0.30), # a target adds no risk
        ("take_profit_pct", 500.0, 0.15, de.MAX_DYNAMIC_TAKE_PROFIT_PCT),
        ("stop_loss_pct", np.nan, 0.05, 0.05), # warm-up bar: configured number
        ("stop_loss_pct", -1.0, 0.05, 0.05),
        ("stop_loss_pct", 0.0, 0.05, 0.05),
        ("stop_loss_pct", None, 0.05, 0.05),
        ("stop_loss_pct", "x", 0.05, 0.05),
        ("stop_loss_pct", 0.03, None, 0.03),   # no configured stop: the block adds one
    ],
)
def test_clamp_only_tightens(port, block, configured, expected):
    assert de.clamp_dynamic_risk_value(port, block, configured) == pytest.approx(expected)


def test_clamp_rejects_an_unknown_port():
    with pytest.raises(ValueError):
        de.clamp_dynamic_risk_value("leverage", 5, 1)


def test_resolve_arrays_without_blocks_is_the_configured_scalars():
    idx = pd.RangeIndex(5)
    configured = {"stop_loss_pct": 0.05, "take_profit_pct": 0.15, "size_pct": 0.1}
    out = de.resolve_dynamic_risk_arrays({}, configured, idx)
    assert out == configured


def test_resolve_arrays_clamps_bar_by_bar():
    idx = pd.RangeIndex(4)
    stop = pd.Series([np.nan, 0.01, 0.20, 0.03], index=idx)
    out = de.resolve_dynamic_risk_arrays(
        {"stop_loss_pct": stop, "size_pct": None},
        {"stop_loss_pct": 0.05, "take_profit_pct": 0.15, "size_pct": 0.1},
        idx,
    )
    np.testing.assert_allclose(out["stop_loss_pct"], [0.05, 0.01, 0.05, 0.03])
    assert out["size_pct"] == 0.1 and out["take_profit_pct"] == 0.15


# -- the quantity cap (paper / live) ----------------------------------------------------


def test_size_cap_only_shrinks():
    risk = {"size_pct": 0.05}
    # 10_000 equity x 5% / 100 price = 5 units
    assert de.cap_quantity_by_dynamic_size(Decimal("8"), risk, equity=10_000, price=100) == Decimal("5")
    assert de.cap_quantity_by_dynamic_size(Decimal("2"), risk, equity=10_000, price=100) == Decimal("2")
    assert de.cap_quantity_by_dynamic_size(8.0, risk, equity=10_000, price=100) == 5.0


@pytest.mark.parametrize(
    "risk, equity, price",
    [(None, 10_000, 100), ({}, 10_000, 100), ({"size_pct": np.nan}, 10_000, 100),
     ({"size_pct": 0.05}, None, 100), ({"size_pct": 0.05}, 10_000, None)],
)
def test_size_cap_without_usable_inputs_leaves_quantity_alone(risk, equity, price):
    assert de.cap_quantity_by_dynamic_size(Decimal("8"), risk, equity=equity, price=price) == Decimal("8")
    assert de.cap_quantity_by_dynamic_size(None, risk, equity=equity, price=price) is None


# -- validation and execution through the real pipeline ---------------------------------


def _atr_stop_graph(reg, *, stop_into="stop_loss_pct"):
    """RSI < 40 buys; stop = 2% x NATR (NATR is in percent)."""
    data = _data(reg)
    rsi = _node(reg, "rsi", window=14)
    low = _node(reg, "constant", value=40.0)
    below = _node(reg, "lt", **_required(reg["lt"]))
    natr = _node(reg, "natr", **_required(reg["natr"]))
    k = _node(reg, "constant", value=0.02)
    stop = _node(reg, "multiply")
    action = _action(reg)
    graph = StrategyGraph(
        nodes=[data, rsi, low, below, natr, k, stop, action],
        edges=[
            EdgeSpec.create(data.id, "close", rsi.id, "series"),
            EdgeSpec.create(rsi.id, "value", below.id, "left"),
            EdgeSpec.create(low.id, "value", below.id, "right"),
            EdgeSpec.create(below.id, "out", action.id, "signal"),
            EdgeSpec.create(data.id, "high", natr.id, "high"),
            EdgeSpec.create(data.id, "low", natr.id, "low"),
            EdgeSpec.create(data.id, "close", natr.id, "close"),
            EdgeSpec.create(natr.id, "value", stop.id, "a"),
            EdgeSpec.create(k.id, "value", stop.id, "b"),
            EdgeSpec.create(stop.id, "out", action.id, stop_into),
        ],
    )
    return graph, below, stop, action


def test_indicator_math_chain_into_the_stop_port_validates_and_runs(reg, monkeypatch):
    # The suite runs with the kill switch on; open it for this one engine run, the same way
    # tests/test_task_9_4_limits_and_runtime_optimisations.py does.
    monkeypatch.setattr(
        "backend_app.backend.dag_engine.SafetyMonitor.check_execution_allowed",
        staticmethod(lambda _operation: None),
    )
    graph, below, stop, action = _atr_stop_graph(reg)
    engine, result = run_graph(reg, graph, _candles())

    risk = result["dynamic_risk"]
    assert set(risk) == set(de.ACTION_RISK_PORTS)
    assert risk["size_pct"] is None and risk["take_profit_pct"] is None
    expected = pd.Series(engine.node_outputs[(stop.id, "out")], dtype=float)
    np.testing.assert_allclose(
        risk["stop_loss_pct"].to_numpy(), expected.to_numpy(), equal_nan=True
    )
    # The stop series (~0.02) must never be read as the trigger: the action fires exactly
    # where the comparator does.
    fired = np.asarray(engine.node_outputs[(below.id, "out")], dtype=float) > 0.5
    np.testing.assert_array_equal(
        np.asarray(engine.node_results[action.id]) > 0, fired
    )


def test_the_kill_switch_still_blocks_an_action_with_risk_inputs(reg):
    # conftest runs the suite in VYOMQUANT_MODE=safe: the action must stay silent.
    graph, below, _stop, action = _atr_stop_graph(reg)
    engine, _ = run_graph(reg, graph, _candles())
    assert np.asarray(engine.node_outputs[(below.id, "out")], dtype=float).sum() > 0
    assert not np.asarray(engine.node_results[action.id]).any()


def test_an_indicator_still_cannot_trigger_an_order(reg):
    data = _data(reg)
    rsi = _node(reg, "rsi", window=14)
    action = _action(reg)
    graph = StrategyGraph(
        nodes=[data, rsi, action],
        edges=[
            EdgeSpec.create(data.id, "close", rsi.id, "series"),
            EdgeSpec.create(rsi.id, "value", action.id, "signal"),
        ],
    )
    assert not V.validate(graph, reg).valid


def test_an_exit_action_has_no_risk_port(reg):
    data = _data(reg)
    rsi = _node(reg, "rsi", window=14)
    low = _node(reg, "constant", value=40.0)
    below = _node(reg, "lt", **_required(reg["lt"]))
    close = _node(reg, "action_close_position", **_required(reg["action_close_position"]))
    graph = StrategyGraph(
        nodes=[data, rsi, low, below, close],
        edges=[
            EdgeSpec.create(data.id, "close", rsi.id, "series"),
            EdgeSpec.create(rsi.id, "value", below.id, "left"),
            EdgeSpec.create(low.id, "value", below.id, "right"),
            EdgeSpec.create(below.id, "out", close.id, "signal"),
            EdgeSpec.create(rsi.id, "value", close.id, "stop_loss_pct"),
        ],
    )
    assert not V.validate(graph, reg).valid


def test_two_entries_combine_to_the_smaller_value():
    engine = de.DAGEngine(enable_event_buffer=False)
    idx = pd.RangeIndex(3)
    engine.node_results = {
        "s1": pd.Series([0.01, 0.05, np.nan], index=idx),
        "s2": pd.Series([0.03, 0.02, 0.04], index=idx),
    }
    engine.node_outputs = {}
    nodes = [{"id": "a1", "action": "buy"}, {"id": "a2", "action": "buy"}]
    edges = [
        {"source": "s1", "target": "a1", "target_port": "stop_loss_pct"},
        {"source": "s2", "target": "a2", "target_port": "stop_loss_pct"},
    ]
    got = engine._collect_dynamic_risk(nodes, edges, ["a1", "a2"])
    np.testing.assert_allclose(got["stop_loss_pct"].to_numpy(), [0.01, 0.02, 0.04])


# -- the simulator takes per-bar arrays ------------------------------------------------


def test_per_bar_helper_aligns_and_passes_scalars():
    from backend_app.backend.backtesting_engine import _describe_fraction, _per_bar

    assert _per_bar(0.05, 4) == 0.05
    np.testing.assert_allclose(_per_bar(np.array([1, 2, 3, 4, 5.0]), 3), [3, 4, 5])
    padded = _per_bar([0.1, 0.2], 3)
    assert np.isnan(padded[0]) and list(padded[1:]) == [0.1, 0.2]
    assert _describe_fraction(0.05) == "5.00%"
    assert _describe_fraction(np.array([0.01, 0.03])) == "per-bar 1.00%..3.00%"


def test_vectorbt_accepts_per_bar_stops():
    vbt = pytest.importorskip("vectorbt")
    close = pd.Series([100, 101, 99, 95, 96, 97, 90, 91.0])
    entries = pd.Series([True, False, False, False, True, False, False, False])
    exits = pd.Series(False, index=close.index)
    tight = np.full(len(close), 0.02)
    loose = np.full(len(close), 0.50)
    t = vbt.Portfolio.from_signals(close, entries, exits, sl_stop=tight, size=0.1,
                                   size_type="percent", freq="5T")
    l = vbt.Portfolio.from_signals(close, entries, exits, sl_stop=loose, size=0.1,
                                   size_type="percent", freq="5T")
    # The tight per-bar stop closes trades the loose one does not.
    assert t.trades.closed.count() > l.trades.closed.count()


# -- the live / paper intent carries the current bar's risk inputs ---------------------


def test_trade_intent_carries_the_current_bar_risk_values(reg, monkeypatch):
    from backend_app.backend import strategy_compiler as SC

    monkeypatch.setattr(
        "backend_app.backend.dag_engine.SafetyMonitor.check_execution_allowed",
        staticmethod(lambda _operation: None),
    )
    graph, _below, stop, action = _atr_stop_graph(reg)
    plan = SC.compile_graph(graph, reg)
    candles = _candles(falling_tail=True)
    engine = de.DAGEngine(enable_event_buffer=False)
    intents = engine.execute_plan(plan, candles, de.PlanRuntimeState(), registry=reg)
    (intent,) = [i for i in intents if i.node_id == action.id]
    assert set(intent.dynamic_risk) == {"stop_loss_pct"}
    expected = float(np.asarray(engine.node_outputs[(stop.id, "out")], dtype=float)[-1])
    assert intent.dynamic_risk["stop_loss_pct"] == pytest.approx(expected)
    assert intent.to_dict()["dynamic_risk"] == dict(intent.dynamic_risk)


def test_an_unwired_action_has_no_dynamic_risk(reg, monkeypatch):
    from backend_app.backend import strategy_compiler as SC

    monkeypatch.setattr(
        "backend_app.backend.dag_engine.SafetyMonitor.check_execution_allowed",
        staticmethod(lambda _operation: None),
    )
    data = _data(reg)
    rsi = _node(reg, "rsi", window=14)
    low = _node(reg, "constant", value=40.0)
    below = _node(reg, "lt", **_required(reg["lt"]))
    action = _action(reg)
    graph = StrategyGraph(
        nodes=[data, rsi, low, below, action],
        edges=[
            EdgeSpec.create(data.id, "close", rsi.id, "series"),
            EdgeSpec.create(rsi.id, "value", below.id, "left"),
            EdgeSpec.create(low.id, "value", below.id, "right"),
            EdgeSpec.create(below.id, "out", action.id, "signal"),
        ],
    )
    plan = SC.compile_graph(graph, reg)
    intents = de.DAGEngine(enable_event_buffer=False).execute_plan(
        plan, _candles(falling_tail=True), de.PlanRuntimeState(), registry=reg
    )
    assert intents and all(dict(i.dynamic_risk) == {} for i in intents)


def test_legacy_inputs_without_a_signal_port_never_read_a_risk_series(monkeypatch):
    """An input map that names no `signal` port falls back to the first Series - but
    never to one known to sit on a risk port."""
    monkeypatch.setattr(
        "backend_app.backend.dag_engine.SafetyMonitor.check_execution_allowed",
        staticmethod(lambda _operation: None),
    )
    idx = pd.RangeIndex(4)
    stop = pd.Series([0.9, 0.9, 0.9, 0.9], index=idx)      # would "trigger" if misread
    cond = pd.Series([0.0, 1.0, 0.0, 1.0], index=idx)
    inputs = de.PortInputs(
        {"stop_node": stop, "cond_node": cond},
        port_sources={"stop_loss_pct": ["stop_node"]},
    )
    out = de.ActionExecutor().execute(
        {"id": "a", "action": "buy"}, inputs, pd.DataFrame(index=idx)
    )
    assert out.tolist() == [0, 1, 0, 1]
