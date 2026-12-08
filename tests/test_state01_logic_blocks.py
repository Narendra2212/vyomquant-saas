# -*- coding: utf-8 -*-
"""STATE-01: stateful condition blocks, by hand-built sequence and through a compiled graph."""

import numpy as np
import pytest
from backend_app.backend.strategy_dag import block_specs as bs
from backend_app.backend.strategy_dag import registry as registry_module
from backend_app.backend.strategy_dag.schema import EdgeSpec, StrategyGraph
from tests.test_logic_and_indicator_executors import (_action, _data, _node,
                                                      _required, run_graph)

T, F, N = 1.0, 0.0, np.nan


def test_bars_since():
    out = bs.logic_bars_since(np.array([F, T, F, F, T, F]))
    assert np.isnan(out[0])
    np.testing.assert_array_equal(out[1:], [0, 1, 2, 0, 1])


def test_bars_since_ignores_undefined_bars():
    out = bs.logic_bars_since(np.array([N, N, T]))
    assert np.isnan(out[:2]).all() and out[2] == 0


def test_latch_set_reset_and_same_bar_reset_wins():
    s = np.array([F, T, F, F, T, F, F])
    r = np.array([F, F, F, T, T, F, T])
    assert bs.logic_latch(s, r).tolist() == [False, True, True, False, False, False, False]


def test_cooldown():
    c = np.array([T, T, T, F, T, T, F, F, T])
    assert bs.logic_cooldown(c, bars=3).tolist() == [
        True, False, False, False, True, False, False, False, True]


def test_true_for():
    c = np.array([T, T, F, T, T, T, T, N])
    assert bs.logic_true_for(c, bars=3).tolist() == [
        False, False, False, False, False, True, True, False]


def test_count_true():
    out = bs.logic_count_true(np.array([T, F, T, T, N]), bars=3)
    assert np.isnan(out[:2]).all()
    np.testing.assert_array_equal(out[2:], [2, 2, 2])


def test_rising_and_falling():
    s = np.array([1.0, 2, 3, 4, 3, 2, 1, N, 5])
    assert bs.logic_rising(s, bars=2).tolist() == [
        False, False, True, True, False, False, False, False, False]
    assert bs.logic_falling(s, bars=3).tolist() == [
        False, False, False, False, False, False, True, False, False]


@pytest.mark.parametrize("fn", [bs.logic_cooldown, bs.logic_true_for, bs.logic_count_true,
                                bs.logic_rising])
def test_bars_must_be_positive(fn):
    with pytest.raises(ValueError):
        fn(np.array([T, F]), bars=0, node_id="n1")


@pytest.mark.parametrize("fn", [bs.logic_bars_since, bs.logic_cooldown, bs.logic_true_for,
                                bs.logic_count_true, bs.logic_rising])
def test_no_lookahead(fn):
    rng = np.random.default_rng(0)
    base_in = (rng.random(200) > 0.6).astype(float)
    moved = base_in.copy()
    moved[150:] = 1 - moved[150:]
    a = np.asarray(fn(base_in), dtype=float)
    b = np.asarray(fn(moved), dtype=float)
    np.testing.assert_array_equal(a[:150], b[:150])


@pytest.fixture(scope="module")
def reg():
    return registry_module.build_registry()


def test_rsi_latch_cooldown_graph_compiles_and_runs(reg):
    import pandas as pd

    stamps = pd.date_range("2024-01-01", periods=200, freq="5min", name="timestamp")
    close = pd.Series(100 + 8 * np.sin(np.linspace(0, 8 * np.pi, 200)), index=stamps)
    candles = pd.DataFrame({"open": close, "high": close + 1, "low": close - 1, "close": close,
                            "volume": pd.Series(1000.0, index=stamps)}, index=stamps)
    data = _data(reg)
    rsi = _node(reg, "rsi", window=14)
    low = _node(reg, "constant", value=40.0)
    high = _node(reg, "constant", value=60.0)
    below = _node(reg, "lt", **_required(reg["lt"]))
    above = _node(reg, "gt", **_required(reg["gt"]))
    latch = _node(reg, "latch")
    cool = _node(reg, "cooldown", bars=10)
    action = _action(reg)
    graph = StrategyGraph(
        nodes=[data, rsi, low, high, below, above, latch, cool, action],
        edges=[
            EdgeSpec.create(data.id, "close", rsi.id, "series"),
            EdgeSpec.create(rsi.id, "value", below.id, "left"),
            EdgeSpec.create(low.id, "value", below.id, "right"),
            EdgeSpec.create(rsi.id, "value", above.id, "left"),
            EdgeSpec.create(high.id, "value", above.id, "right"),
            EdgeSpec.create(below.id, "out", latch.id, "set"),
            EdgeSpec.create(above.id, "out", latch.id, "reset"),
            EdgeSpec.create(latch.id, "out", cool.id, "condition"),
            EdgeSpec.create(cool.id, "out", action.id, "signal"),
        ],
    )
    engine, _ = run_graph(reg, graph, candles)
    latched = np.asarray(engine.node_outputs[(latch.id, "out")], dtype=bool)
    passed = np.asarray(engine.node_outputs[(cool.id, "out")], dtype=bool)
    assert latched.any() and passed.any()
    assert not (passed & ~latched).any()
    hits = np.flatnonzero(passed)
    assert (np.diff(hits) > 10).all()
