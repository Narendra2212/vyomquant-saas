# -*- coding: utf-8 -*-
"""IND-B3/B4: reference values and invariants for the trend and volatility batch."""

import math

import numpy as np
import pytest
from backend_app.backend import indicators_backend as ib

B3_B4 = [
    "aroon", "vhf", "stc", "qstick", "linreg_slope", "chandelier_exit",
    "true_range", "natr", "std_dev", "bb_width", "bb_percent_b",
    "chaikin_volatility", "mass_index", "ulcer_index", "parkinson_volatility",
    "garman_klass_volatility",
]

BOUNDS = {"stc": (0.0, 100.0), "vhf": (0.0, 1.0), "ulcer_index": (0.0, 100.0)}


def _frame(n=600, seed=21):
    rng = np.random.default_rng(seed)
    close = 100 + np.cumsum(rng.normal(0, 1, n))
    open_ = close + rng.normal(0, 0.3, n)
    high = np.maximum(open_, close) + rng.uniform(0.01, 1, n)
    low = np.minimum(open_, close) - rng.uniform(0.01, 1, n)
    return {"open": open_, "high": high, "low": low, "close": close, "series": close}


def _defaults(block_id):
    spec = ib.get_indicator_spec(block_id)
    return {p.key: p.default for p in spec.params if p.forward_to_runtime}


def _run(block_id, frame=None, *series, **params):
    spec = ib.get_indicator_spec(block_id)
    if frame is not None:
        series = [frame[p.name] for p in spec.inputs]
    out = spec.resolve_runtime()(*series, **spec.runtime_kwargs(params or _defaults(block_id)))
    if isinstance(out, tuple):
        return tuple(np.asarray(o, dtype=float) for o in out)
    return (np.asarray(out, dtype=float),)


@pytest.mark.parametrize("block_id", B3_B4)
def test_shape_warmup_and_no_lookahead(block_id):
    frame = _frame()
    base = _run(block_id, frame)
    assert len(base) == len(ib.get_indicator_spec(block_id).outputs)
    warmup = ib.indicator_warmup(block_id, _defaults(block_id))
    for out in base:
        assert out.shape == frame["close"].shape
        assert np.isnan(out[0])
        assert not np.isnan(out[warmup:]).any(), (block_id, warmup)
    moved = {k: v.copy() for k, v in frame.items()}
    for k in moved:
        moved[k][450:] *= 1.3
    for a, b in zip(base, _run(block_id, moved)):
        np.testing.assert_allclose(a[:450], b[:450], equal_nan=True)


@pytest.mark.parametrize("block_id", sorted(BOUNDS))
def test_bounded_outputs(block_id):
    lo, hi = BOUNDS[block_id]
    (out,) = _run(block_id, _frame(seed=4))
    d = out[~np.isnan(out)]
    assert d.size and d.min() >= lo - 1e-9 and d.max() <= hi + 1e-9


def test_aroon_on_a_rising_market():
    c = np.arange(60, dtype=float)
    up, down, osc = _run("aroon", None, c + 1, c - 1, window=25)
    # Newest bar is always the high (100) and the oldest bar in the window the low (0).
    np.testing.assert_allclose(up[25:], 100.0)
    np.testing.assert_allclose(down[25:], 0.0)
    np.testing.assert_allclose(osc[25:], 100.0)
    assert np.isnan(up[:25]).all()


def test_vhf_straight_line_is_one():
    (out,) = _run("vhf", None, np.arange(50, dtype=float), window=10)
    np.testing.assert_allclose(out[~np.isnan(out)], 1.0)


def test_qstick_hand_computed():
    (out,) = _run("qstick", None, np.array([1.0, 2.0, 3.0]), np.array([2.0, 2.0, 5.0]), window=3)
    assert out[2] == pytest.approx((1 + 0 + 2) / 3)


def test_linreg_slope_of_a_line():
    (out,) = _run("linreg_slope", None, 3.0 - 0.25 * np.arange(40), window=14)
    np.testing.assert_allclose(out[~np.isnan(out)], -0.25)


def test_chandelier_exit_matches_its_definition():
    f = _frame()
    long_stop, short_stop = _run("chandelier_exit", f, window=22, multiplier=3.0)
    a = ib.atr(f["high"], f["low"], f["close"], 22)
    i = 300
    assert long_stop[i] == pytest.approx(f["high"][i - 21 : i + 1].max() - 3 * a[i])
    assert short_stop[i] == pytest.approx(f["low"][i - 21 : i + 1].min() + 3 * a[i])


def test_true_range_hand_computed():
    (out,) = _run(
        "true_range", None,
        np.array([10.0, 12.0, 11.0]), np.array([9.0, 11.0, 8.0]), np.array([9.5, 11.5, 9.0]),
    )
    assert np.isnan(out[0])
    # gap up: high 12 - prev close 9.5; inside bar: 11.5 - 8 vs 11 - 8
    np.testing.assert_allclose(out[1:], [12 - 9.5, 11.5 - 8])


def test_natr_is_atr_over_close():
    f = _frame()
    (out,) = _run("natr", f, window=14)
    np.testing.assert_allclose(out, 100 * ib.atr(f["high"], f["low"], f["close"], 14) / f["close"],
                               equal_nan=True)


def test_std_dev_hand_computed():
    (out,) = _run("std_dev", None, np.array([2.0, 4, 4, 4, 5, 5, 7, 9]), window=8)
    assert out[-1] == pytest.approx(2.0)


def test_percent_b_and_width_against_bollinger():
    c = _frame()["close"]
    mid, upper, lower = ib.bollinger_bands(c, 20, 2.0)[:3]
    (pb,) = _run("bb_percent_b", None, c, window=20, num_std=2.0)
    (bw,) = _run("bb_width", None, c, window=20, num_std=2.0)
    i = 200
    up, lo, md = max(upper[i], lower[i]), min(upper[i], lower[i]), mid[i]
    assert pb[i] == pytest.approx((c[i] - lo) / (up - lo))
    assert bw[i] == pytest.approx(100 * (up - lo) / md)


def test_percent_b_flat_price_is_mid():
    (pb,) = _run("bb_percent_b", None, np.full(50, 7.0), window=20, num_std=2.0)
    np.testing.assert_allclose(pb[~np.isnan(pb)], 0.5)


def test_mass_index_constant_range_sums_to_window():
    n = 120
    (out,) = _run("mass_index", None, np.full(n, 11.0), np.full(n, 10.0), ema_window=9, sum_window=25)
    np.testing.assert_allclose(out[~np.isnan(out)], 25.0)


def test_chaikin_volatility_constant_range_is_zero():
    (out,) = _run("chaikin_volatility", None, np.full(80, 11.0), np.full(80, 10.0))
    np.testing.assert_allclose(out[~np.isnan(out)], 0.0, atol=1e-9)


def test_ulcer_index_zero_on_rising_price_and_hand_computed():
    (rising,) = _run("ulcer_index", None, np.arange(1.0, 40.0), window=5)
    np.testing.assert_allclose(rising[~np.isnan(rising)], 0.0)
    # window 2: bar1 peak 100 -> close 90 is -10%; bar0 of that window is 0%.
    # mean of squares over bars 1..2 (dd 0, -10) => sqrt(50)
    (out,) = _run("ulcer_index", None, np.array([100.0, 100.0, 90.0]), window=2)
    assert out[2] == pytest.approx(math.sqrt((0 + 100) / 2))


def test_parkinson_hand_computed():
    n = 30
    (out,) = _run("parkinson_volatility", None, np.full(n, math.e), np.full(n, 1.0),
                  window=20, periods_per_year=1)
    np.testing.assert_allclose(out[19:], math.sqrt(1 / (4 * math.log(2))))


def test_garman_klass_with_open_equal_close():
    n = 30
    o = np.full(n, 2.0)
    (out,) = _run("garman_klass_volatility", None, o, np.full(n, 2.0 * math.e), np.full(n, 2.0), o,
                  window=20, periods_per_year=1)
    np.testing.assert_allclose(out[19:], math.sqrt(0.5))


def test_stc_rejects_fast_not_below_slow():
    issues = ib.get_indicator_spec("stc").validate({"fast": 50, "slow": 50, "cycle": 10})
    assert [i["code"] for i in issues] == ["PARAM_CROSS_FIELD_INVALID"]
