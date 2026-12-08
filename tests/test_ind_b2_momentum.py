# -*- coding: utf-8 -*-
"""IND-B2: reference values and invariants for the momentum/oscillator batch.

Expected numbers are worked out by hand or from closed-form properties of the
input, never by calling the kernel under test.
"""

import numpy as np
import pytest
from backend_app.backend import indicators_backend as ib

B2 = [
    "stoch_rsi", "ppo", "apo", "cmo", "tsi", "ultimate_oscillator", "kst",
    "dpo", "coppock", "bop", "elder_ray", "connors_rsi", "smi",
]

BOUNDS = {
    "stoch_rsi": (0.0, 100.0),
    "cmo": (-100.0, 100.0),
    "ultimate_oscillator": (0.0, 100.0),
    "bop": (-1.0, 1.0),
    "connors_rsi": (0.0, 100.0),
    "tsi": (-100.0, 100.0),
}


def _frame(n=600, seed=5):
    rng = np.random.default_rng(seed)
    close = 100 + np.cumsum(rng.normal(0, 1, n))
    open_ = close + rng.normal(0, 0.3, n)
    high = np.maximum(open_, close) + rng.uniform(0, 1, n)
    low = np.minimum(open_, close) - rng.uniform(0, 1, n)
    volume = rng.uniform(1, 10, n)
    return {"open": open_, "high": high, "low": low, "close": close, "series": close,
            "volume": volume}


def _args(block_id, frame):
    spec = ib.get_indicator_spec(block_id)
    return [frame[p.name] for p in spec.inputs]


def _defaults(block_id):
    spec = ib.get_indicator_spec(block_id)
    return {p.key: p.default for p in spec.params if p.forward_to_runtime}


def _run(block_id, *series, **params):
    spec = ib.get_indicator_spec(block_id)
    out = spec.resolve_runtime()(*series, **spec.runtime_kwargs(params))
    if isinstance(out, tuple):
        return tuple(np.asarray(o, dtype=float) for o in out)
    return (np.asarray(out, dtype=float),)


@pytest.mark.parametrize("block_id", B2)
def test_shape_warmup_and_no_lookahead(block_id):
    frame = _frame()
    params = _defaults(block_id)
    base = _run(block_id, *_args(block_id, frame), **params)
    spec = ib.get_indicator_spec(block_id)
    assert len(base) == len(spec.outputs)
    warmup = ib.indicator_warmup(block_id, params)
    for out in base:
        assert out.shape == frame["close"].shape
        assert np.isnan(out[0])
        assert not np.isnan(out[warmup:]).any(), (block_id, warmup)

    moved = {k: v.copy() for k, v in frame.items()}
    for k in ("open", "high", "low", "close", "series"):
        moved[k][450:] += 40.0
    after = _run(block_id, *_args(block_id, moved), **params)
    for a, b in zip(base, after):
        np.testing.assert_allclose(a[:450], b[:450], equal_nan=True)


@pytest.mark.parametrize("block_id", sorted(BOUNDS))
def test_bounded_outputs_stay_in_range(block_id):
    lo, hi = BOUNDS[block_id]
    frame = _frame(seed=9)
    for out in _run(block_id, *_args(block_id, frame), **_defaults(block_id)):
        defined = out[~np.isnan(out)]
        assert defined.size > 0
        assert defined.min() >= lo - 1e-9 and defined.max() <= hi + 1e-9


def test_cmo_hand_computed():
    (out,) = _run("cmo", np.array([1.0, 2, 3, 2]), window=3)
    assert np.isnan(out[:3]).all()
    assert out[3] == pytest.approx(100.0 * (2 - 1) / (2 + 1))


def test_ppo_is_apo_as_percent_of_slow_ema():
    close = _frame()["close"]
    (apo_line,) = _run("apo", close, fast=12, slow=26)
    ppo_line, _signal, hist = _run("ppo", close, fast=12, slow=26, signal=9)
    slow = ib.ema(close, 26)
    np.testing.assert_allclose(ppo_line, 100 * apo_line / slow, equal_nan=True)
    np.testing.assert_allclose(hist, ppo_line - _signal, equal_nan=True)


def test_dpo_on_a_straight_line():
    # close[i - 6] - mean(close[i-9..i]) = (i - 6) - (i - 4.5) = -1.5
    (out,) = _run("dpo", np.arange(40, dtype=float), window=10)
    np.testing.assert_allclose(out[~np.isnan(out)], -1.5)


def test_bop_raw_bar():
    (out,) = _run("bop", np.array([1.0]), np.array([3.0]), np.array([0.0]), np.array([2.0]), window=1)
    assert out[0] == pytest.approx(1 / 3)


def test_bop_zero_range_bar_is_zero():
    (out,) = _run("bop", np.array([2.0]), np.array([2.0]), np.array([2.0]), np.array([2.0]), window=1)
    assert out[0] == 0.0


def test_elder_ray_on_flat_close():
    n = 60
    bull, bear = _run("elder_ray", np.full(n, 11.0), np.full(n, 9.0), np.full(n, 10.0), window=13)
    np.testing.assert_allclose(bull[12:], 1.0)
    np.testing.assert_allclose(bear[12:], -1.0)


def test_streak_counts_runs():
    np.testing.assert_array_equal(
        ib._streak(np.array([1.0, 2, 3, 2, 2, 1, 0])), [0, 1, 2, -1, 0, -1, -2]
    )


def test_ultimate_oscillator_on_symmetric_trend_is_50():
    c = np.arange(100, dtype=float)
    (out,) = _run("ultimate_oscillator", c + 1, c - 1, c, fast=7, mid=14, slow=28)
    np.testing.assert_allclose(out[~np.isnan(out)], 50.0)


def test_tsi_on_a_rising_line_is_100():
    tsi_line, signal = _run("tsi", np.arange(200, dtype=float), long=25, short=13, signal=13)
    np.testing.assert_allclose(tsi_line[~np.isnan(tsi_line)], 100.0)
    np.testing.assert_allclose(signal[~np.isnan(signal)], 100.0)


@pytest.mark.parametrize("block_id", ["kst", "coppock"])
def test_rate_of_change_composites_are_zero_on_flat_price(block_id):
    for out in _run(block_id, np.full(200, 50.0), **_defaults(block_id)):
        np.testing.assert_allclose(out[~np.isnan(out)], 0.0, atol=1e-9)


def test_stoch_rsi_on_flat_price_is_neutral():
    k, d = _run("stoch_rsi", np.full(200, 50.0), **_defaults("stoch_rsi"))
    np.testing.assert_allclose(k[~np.isnan(k)], 50.0)
    np.testing.assert_allclose(d[~np.isnan(d)], 50.0)


def test_smi_is_positive_in_an_uptrend():
    c = np.arange(200, dtype=float)
    smi_line, _ = _run("smi", c + 0.5, c - 0.5, c, k_window=10, d_window=3, signal=10)
    assert (smi_line[~np.isnan(smi_line)] > 0).all()


@pytest.mark.parametrize(
    "block_id,params",
    [
        ("ppo", {"fast": 26, "slow": 12, "signal": 9}),
        ("apo", {"fast": 30, "slow": 30}),
        ("ultimate_oscillator", {"fast": 7, "mid": 30, "slow": 28}),
    ],
)
def test_period_order_is_validated(block_id, params):
    issues = ib.get_indicator_spec(block_id).validate(params)
    assert [i["code"] for i in issues] == ["PARAM_CROSS_FIELD_INVALID"]


@pytest.mark.parametrize("block_id", ["ppo", "apo", "ultimate_oscillator"])
def test_default_periods_are_valid(block_id):
    assert ib.get_indicator_spec(block_id).validate(_defaults(block_id)) == []
