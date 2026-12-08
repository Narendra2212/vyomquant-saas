# -*- coding: utf-8 -*-
"""New indicators through the real validator, compiler and DAG engine.

Covers the input shapes the earlier indicators did not have: a price series plus
volume (``vwma``), open/high/low/close (``garman_klass_volatility``), volume only
(``pvo``), and a BOOLEAN pattern feeding logic without a comparator
(``bullish_engulfing`` -> ``and`` -> action).
"""

import numpy as np
import pandas as pd
import pytest
from backend_app.backend import indicators_backend as ib
from backend_app.backend.strategy_dag import registry as registry_module
from backend_app.backend.strategy_dag.schema import EdgeSpec, StrategyGraph
from tests.test_logic_and_indicator_executors import (_action, _data, _node,
                                                      _required, run_graph)

BARS = 200


@pytest.fixture(scope="module")
def reg():
    return registry_module.build_registry()


@pytest.fixture(scope="module")
def candles():
    stamps = pd.date_range("2024-01-01", periods=BARS, freq="5min", name="timestamp")
    wave = 100 + 10 * np.sin(np.linspace(0, 6 * np.pi, BARS))
    close = pd.Series(wave, index=stamps)
    # Alternate down/up bodies so engulfing bars occur.
    open_ = close + np.where(np.arange(BARS) % 2 == 0, 0.8, -1.6)
    return pd.DataFrame(
        {
            "open": open_,
            "high": np.maximum(open_, close) + 0.5,
            "low": np.minimum(open_, close) - 0.5,
            "close": close,
            "volume": pd.Series(np.linspace(1_000.0, 5_000.0, BARS), index=stamps),
        },
        index=stamps,
    )


def _wire(data, node, ports):
    return [EdgeSpec.create(data.id, p, node.id, target) for p, target in ports]


def _threshold_graph(reg, block_id, ports, read_port):
    data = _data(reg)
    node = _node(reg, block_id, **_required(reg[block_id]))
    zero = _node(reg, "constant", value=0.0)
    gate = _node(reg, "gt", **_required(reg["gt"]))
    action = _action(reg)
    return StrategyGraph(
        nodes=[data, node, zero, gate, action],
        edges=[
            *_wire(data, node, ports),
            EdgeSpec.create(node.id, read_port, gate.id, "left"),
            EdgeSpec.create(zero.id, "value", gate.id, "right"),
            EdgeSpec.create(gate.id, "out", action.id, "signal"),
        ],
    ), node


@pytest.mark.parametrize(
    "block_id,ports,read_port,expected",
    [
        ("vwma", [("close", "series"), ("volume", "volume")], "value",
         lambda c: ib.vwma(c["close"], c["volume"], 20)),
        ("garman_klass_volatility",
         [("open", "open"), ("high", "high"), ("low", "low"), ("close", "close")], "value",
         lambda c: ib.garman_klass_volatility(c["open"], c["high"], c["low"], c["close"], 20, 252)),
        ("pvo", [("volume", "volume")], "histogram",
         lambda c: ib.pvo(c["volume"], 12, 26, 9)[2]),
    ],
)
def test_new_input_shapes_compile_and_run(reg, candles, block_id, ports, read_port, expected):
    graph, node = _threshold_graph(reg, block_id, ports, read_port)
    engine, _ = run_graph(reg, graph, candles)
    np.testing.assert_allclose(
        np.asarray(engine.node_outputs[(node.id, read_port)], dtype=float),
        np.asarray(expected(candles), dtype=float),
        equal_nan=True,
    )


def test_candle_pattern_feeds_logic_and_an_action(reg, candles):
    data = _data(reg)
    node = _node(reg, "bullish_engulfing")
    inside = _node(reg, "outside_bar")
    gate = _node(reg, "or")
    action = _action(reg)
    graph = StrategyGraph(
        nodes=[data, node, inside, gate, action],
        edges=[
            *_wire(data, node, [(p, p) for p in ("open", "high", "low", "close")]),
            *_wire(data, inside, [("high", "high"), ("low", "low")]),
            EdgeSpec.create(node.id, "value", gate.id, "a"),
            EdgeSpec.create(inside.id, "value", gate.id, "b"),
            EdgeSpec.create(gate.id, "out", action.id, "signal"),
        ],
    )
    engine, _ = run_graph(reg, graph, candles)
    produced = np.asarray(engine.node_outputs[(node.id, "value")], dtype=float)
    expected = ib.bullish_engulfing(candles["open"], candles["high"], candles["low"], candles["close"])
    np.testing.assert_array_equal(produced, expected)
    assert np.nansum(produced) > 0
    gate_out = np.asarray(engine.node_outputs[(gate.id, "out")], dtype=bool)
    other = ib.outside_bar(candles["high"], candles["low"])
    # NaN warmup is false; the OR fires exactly where either pattern does.
    np.testing.assert_array_equal(gate_out, (np.nan_to_num(expected) == 1) | (np.nan_to_num(other) == 1))
