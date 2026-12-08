# -*- coding: utf-8 -*-
"""IND-B7: candlestick patterns, each checked on bars built to match or miss it."""

import numpy as np
import pytest
from backend_app.backend import indicators_backend as ib
from backend_app.backend.strategy_dag.block_specs import logic_and

B7 = [
    "doji", "hammer", "shooting_star", "bullish_engulfing", "bearish_engulfing",
    "bullish_harami", "bearish_harami", "inside_bar", "outside_bar",
    "three_white_soldiers", "three_black_crows",
]


def _bars(*rows):
    """rows of (open, high, low, close) -> dict of series."""
    a = np.asarray(rows, dtype=float)
    return {"open": a[:, 0], "high": a[:, 1], "low": a[:, 2], "close": a[:, 3]}


def _run(block_id, bars, **params):
    spec = ib.get_indicator_spec(block_id)
    out = spec.resolve_runtime()(*[bars[p.name] for p in spec.inputs], **params)
    return np.asarray(out, dtype=float)


def test_every_pattern_declares_one_boolean_output():
    for block_id in B7:
        outputs = ib.get_indicator_spec(block_id).outputs
        assert [(p.name, p.type) for p in outputs] == [("value", "BOOLEAN_SERIES")]


@pytest.mark.parametrize("block_id", B7)
def test_values_are_zero_one_or_warmup_nan_and_no_lookahead(block_id):
    rng = np.random.default_rng(2)
    n = 400
    close = 100 + np.cumsum(rng.normal(0, 1, n))
    open_ = close + rng.normal(0, 0.8, n)
    bars = {"open": open_, "close": close,
            "high": np.maximum(open_, close) + rng.uniform(0, 1, n),
            "low": np.minimum(open_, close) - rng.uniform(0, 1, n)}
    out = _run(block_id, bars)
    warmup = ib.indicator_warmup(block_id, {})
    assert np.isnan(out[: warmup - 1]).all()
    assert set(np.unique(out[warmup - 1 :])) <= {0.0, 1.0}
    moved = {k: v.copy() for k, v in bars.items()}
    for k in moved:
        moved[k][300:] = moved[k][300:][::-1]
    np.testing.assert_array_equal(out[:300], _run(block_id, moved)[:300])


def test_warmup_nan_is_false_downstream():
    out = _run("bullish_engulfing", _bars((10, 11, 9, 10.5)))
    assert np.isnan(out[0])
    assert logic_and(out, np.array([1.0])).tolist() == [False]


@pytest.mark.parametrize(
    "block_id,rows,expected",
    [
        ("doji", [(10, 12, 8, 10.1)], 1),
        ("doji", [(10, 12, 8, 11.5)], 0),
        ("hammer", [(11.6, 12, 8, 11.9)], 1),
        ("hammer", [(9, 12, 8, 11)], 0),
        ("shooting_star", [(8.4, 12, 8, 8.1)], 1),
        ("shooting_star", [(11.6, 12, 8, 11.9)], 0),
        ("bullish_engulfing", [(10, 10.5, 8.5, 9), (8.8, 11, 8.5, 10.5)], 1),
        ("bullish_engulfing", [(10, 10.5, 8.5, 9), (9.2, 10, 9, 9.8)], 0),
        ("bearish_engulfing", [(9, 10.5, 8.5, 10), (10.2, 10.5, 8.5, 8.8)], 1),
        ("bearish_engulfing", [(9, 10.5, 8.5, 10), (9.8, 10, 9, 9.2)], 0),
        ("bullish_harami", [(12, 12.5, 7.5, 8), (9, 10, 8.8, 10.5)], 1),
        ("bullish_harami", [(12, 12.5, 7.5, 8), (9, 13, 8.8, 12.5)], 0),
        ("bearish_harami", [(8, 12.5, 7.5, 12), (11, 11.5, 8.8, 9)], 1),
        ("bearish_harami", [(8, 12.5, 7.5, 12), (12.5, 13, 7, 7.5)], 0),
        ("inside_bar", [(10, 12, 8, 11), (10, 11, 9, 10.5)], 1),
        ("inside_bar", [(10, 12, 8, 11), (10, 12.5, 9, 10.5)], 0),
        ("outside_bar", [(10, 12, 8, 11), (10, 13, 7, 10.5)], 1),
        ("outside_bar", [(10, 12, 8, 11), (10, 11, 9, 10.5)], 0),
        ("three_white_soldiers", [(10, 11.2, 9.9, 11), (10.5, 12.2, 10.4, 12), (11.5, 13.2, 11.4, 13)], 1),
        ("three_white_soldiers", [(10, 11.2, 9.9, 11), (10.5, 12.2, 10.4, 12), (12.5, 13.2, 12.4, 13)], 0),
        ("three_black_crows", [(13, 13.1, 11.8, 12), (12.5, 12.6, 10.8, 11), (11.5, 11.6, 9.8, 10)], 1),
        ("three_black_crows", [(13, 13.1, 11.8, 12), (12.5, 12.6, 10.8, 11), (11.5, 12.5, 9.8, 11.2)], 0),
    ],
)
def test_pattern_hand_built(block_id, rows, expected):
    assert _run(block_id, _bars(*rows))[-1] == expected


def test_doji_ratio_param():
    bars = _bars((10, 12, 8, 10.6))
    assert _run("doji", bars, body_ratio=0.1)[0] == 0
    assert _run("doji", bars, body_ratio=0.2)[0] == 1


def test_zero_range_bar_is_never_a_pattern():
    bars = _bars((10, 10, 10, 10))
    for block_id in ("doji", "hammer", "shooting_star"):
        assert _run(block_id, bars)[0] == 0
