# -*- coding: utf-8 -*-
"""IND-B1: reference values and invariants for the moving-average family.

Every expected number below is worked out by hand or from a closed-form
property (a constant series averages to itself; a least-squares line fits a
straight line exactly), never by calling the kernel under test.
"""

import numpy as np
import pytest
from backend_app.backend import indicators_backend as ib

NEW_MAS = ["dema", "tema", "trima", "kama", "zlema", "rma", "alma", "t3", "mcginley", "lsma"]


def _run(block_id, *series, **params):
    spec = ib.get_indicator_spec(block_id)
    fn = spec.resolve_runtime()
    return np.asarray(fn(*series, **spec.runtime_kwargs(params)), dtype=float)


def _defaults(block_id):
    spec = ib.get_indicator_spec(block_id)
    return {p.key: p.default for p in spec.params if p.forward_to_runtime}


@pytest.mark.parametrize("block_id", NEW_MAS)
def test_constant_series_averages_to_itself(block_id):
    close = np.full(300, 42.5)
    out = _run(block_id, close, **_defaults(block_id))
    defined = out[~np.isnan(out)]
    assert defined.size > 0
    np.testing.assert_allclose(defined, 42.5, rtol=0, atol=1e-9)


@pytest.mark.parametrize("block_id", NEW_MAS + ["vwma"])
def test_no_lookahead(block_id):
    rng = np.random.default_rng(7)
    close = 100 + np.cumsum(rng.normal(0, 1, 400))
    volume = rng.uniform(1, 10, 400)
    args = (close, volume) if block_id == "vwma" else (close,)
    base = _run(block_id, *args, **_defaults(block_id))
    future = close.copy()
    future[300:] += 50.0
    args2 = (future, volume) if block_id == "vwma" else (future,)
    moved = _run(block_id, *args2, **_defaults(block_id))
    np.testing.assert_array_equal(np.isnan(base[:300]), np.isnan(moved[:300]))
    np.testing.assert_allclose(base[:300], moved[:300], equal_nan=True)


@pytest.mark.parametrize("block_id", NEW_MAS + ["vwma"])
def test_output_length_matches_input_and_warmup_is_nan(block_id):
    close = np.linspace(10, 20, 120)
    args = (close, np.ones(120)) if block_id == "vwma" else (close,)
    out = _run(block_id, *args, **_defaults(block_id))
    assert out.shape == close.shape
    assert np.isnan(out[0])
    warmup = ib.indicator_warmup(block_id, _defaults(block_id))
    assert warmup < len(close)
    assert not np.isnan(out[warmup:]).any()


def test_rma_hand_computed():
    out = _run("rma", np.array([1.0, 2, 3, 4, 5]), window=3)
    assert np.isnan(out[:2]).all()
    np.testing.assert_allclose(out[2:], [2.0, 2 + 2 / 3, 2 + 2 / 3 + (5 - (2 + 2 / 3)) / 3])


def test_kama_hand_computed_on_clean_trend():
    # Straight line -> efficiency ratio 1 -> sc = (2/(2+1))^2 = 4/9.
    out = _run("kama", np.array([1.0, 2, 3, 4]), window=2, fast=2, slow=30)
    sc = 4.0 / 9.0
    k2 = 2.0 + sc * (3 - 2.0)
    k3 = k2 + sc * (4 - k2)
    assert np.isnan(out[0])
    np.testing.assert_allclose(out[1:], [2.0, k2, k3])


def test_kama_rejects_fast_not_below_slow():
    spec = ib.get_indicator_spec("kama")
    issues = spec.validate({"window": 10, "fast": 30, "slow": 30})
    assert [i["code"] for i in issues] == ["PARAM_CROSS_FIELD_INVALID"]


@pytest.mark.parametrize("block_id,window", [("dema", 9), ("tema", 9), ("zlema", 9), ("lsma", 9)])
def test_lag_free_averages_track_a_straight_line(block_id, window):
    close = 5.0 + 0.5 * np.arange(200, dtype=float)
    out = _run(block_id, close, window=window)
    mask = ~np.isnan(out)
    np.testing.assert_allclose(out[mask], close[mask], atol=1e-9)


def test_trima_on_a_straight_line_is_the_window_centre():
    close = np.arange(100, dtype=float)
    out = _run("trima", close, window=9)
    mask = ~np.isnan(out)
    np.testing.assert_allclose(out[mask], close[mask] - 4.0)


def test_vwma_with_flat_volume_is_the_sma():
    rng = np.random.default_rng(3)
    close = 50 + np.cumsum(rng.normal(0, 1, 80))
    np.testing.assert_allclose(
        _run("vwma", close, np.full(80, 3.0), window=10), ib.sma(close, 10), equal_nan=True
    )


def test_vwma_weights_by_volume():
    out = _run("vwma", np.array([10.0, 20.0]), np.array([1.0, 3.0]), window=2)
    assert out[1] == pytest.approx((10 * 1 + 20 * 3) / 4)


def test_vwma_zero_volume_window_is_undefined():
    out = _run("vwma", np.array([10.0, 20.0, 30.0]), np.zeros(3), window=2)
    assert np.isnan(out).all()


def test_alma_weights_peak_toward_the_newest_bar():
    close = np.array([0.0, 0.0, 0.0, 0.0, 100.0])
    late = _run("alma", close, window=5, offset=0.99, sigma=6.0)[-1]
    early = _run("alma", close, window=5, offset=0.0, sigma=6.0)[-1]
    assert late > 50 > early


def test_t3_with_zero_volume_factor_is_a_triple_ema():
    rng = np.random.default_rng(11)
    close = 100 + np.cumsum(rng.normal(0, 1, 150))
    e = ib.ema(close, 5)
    e = ib._ema_after_warmup(e, 5)
    e = ib._ema_after_warmup(e, 5)
    out = _run("t3", close, window=5, volume_factor=0.0)
    # T3 stays undefined until all six chained EMAs are, even with a zero factor.
    mask = ~np.isnan(out)
    assert mask.sum() > 100
    np.testing.assert_allclose(out[mask], e[mask])


def test_mcginley_moves_toward_price():
    close = np.r_[np.full(14, 100.0), np.full(20, 110.0)]
    out = _run("mcginley", close, window=14)
    tail = out[14:]
    assert (np.diff(tail) > 0).all()
    assert (tail < 110).all() and tail[0] > 100
