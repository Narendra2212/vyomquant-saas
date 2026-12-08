# -*- coding: utf-8 -*-
"""IND-B5/B6: reference values and invariants for the volume and price-level batch."""

import numpy as np
import pytest
from backend_app.backend import indicators_backend as ib

B5_B6 = [
    "ad_line", "chaikin_oscillator", "force_index", "ease_of_movement", "vpt",
    "nvi", "pvi", "pvo", "klinger_oscillator", "relative_volume",
    "highest", "lowest", "midprice", "pivot_fibonacci", "pivot_woodie", "pivot_demark",
]
# Cumulative lines are defined from the first bar.
DEFINED_FROM_FIRST_BAR = {"ad_line", "nvi", "pvi"}


def _frame(n=600, seed=33):
    rng = np.random.default_rng(seed)
    close = 100 + np.cumsum(rng.normal(0, 1, n))
    open_ = close + rng.normal(0, 0.3, n)
    high = np.maximum(open_, close) + rng.uniform(0.01, 1, n)
    low = np.minimum(open_, close) - rng.uniform(0.01, 1, n)
    volume = rng.uniform(100, 1000, n)
    return {"open": open_, "high": high, "low": low, "close": close, "series": close,
            "volume": volume}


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


@pytest.mark.parametrize("block_id", B5_B6)
def test_shape_warmup_and_no_lookahead(block_id):
    frame = _frame()
    base = _run(block_id, frame)
    assert len(base) == len(ib.get_indicator_spec(block_id).outputs)
    warmup = ib.indicator_warmup(block_id, _defaults(block_id))
    for out in base:
        assert out.shape == frame["close"].shape
        if block_id not in DEFINED_FROM_FIRST_BAR:
            assert np.isnan(out[0])
        assert not np.isnan(out[warmup:]).any(), (block_id, warmup)
    moved = {k: v.copy() for k, v in frame.items()}
    for k in moved:
        moved[k][450:] *= 1.4
    for a, b in zip(base, _run(block_id, moved)):
        np.testing.assert_allclose(a[:450], b[:450], equal_nan=True)


def test_ad_line_hand_computed():
    # bar0 closes at the high (+1 x 10), bar1 at the low (-1 x 20), bar2 mid (0)
    (out,) = _run("ad_line", None, np.array([2.0, 2, 2]), np.array([1.0, 1, 1]),
                  np.array([2.0, 1, 1.5]), np.array([10.0, 20, 30]))
    np.testing.assert_allclose(out, [10, -10, -10])


def test_chaikin_oscillator_flat_ad_is_zero():
    n = 60
    (out,) = _run("chaikin_oscillator", None, np.full(n, 2.0), np.full(n, 1.0), np.full(n, 1.5),
                  np.full(n, 50.0), fast=3, slow=10)
    np.testing.assert_allclose(out[~np.isnan(out)], 0.0)


def test_force_index_window_one_is_raw():
    (out,) = _run("force_index", None, np.array([10.0, 12, 11]), np.array([5.0, 7, 3]), window=1)
    assert np.isnan(out[0])
    np.testing.assert_allclose(out[1:], [2 * 7, -1 * 3])


def test_vpt_hand_computed():
    (out,) = _run("vpt", None, np.array([100.0, 110, 99]), np.array([1.0, 50, 100]))
    assert np.isnan(out[0])
    np.testing.assert_allclose(out[1:], [0.1 * 50, 0.1 * 50 - 0.1 * 100])


def test_nvi_and_pvi_hand_computed():
    close = np.array([100.0, 110, 121, 110])
    volume = np.array([10.0, 5, 8, 8])
    (n_out,) = _run("nvi", None, close, volume)
    (p_out,) = _run("pvi", None, close, volume)
    np.testing.assert_allclose(n_out, [1000, 1100, 1100, 1100])
    np.testing.assert_allclose(p_out, [1000, 1000, 1100, 1100])


def test_pvo_is_ppo_of_volume():
    v = _frame()["volume"]
    for a, b in zip(_run("pvo", None, v), _run("ppo", None, v, fast=12, slow=26, signal=9)):
        np.testing.assert_allclose(a, b, equal_nan=True)


def test_klinger_on_a_steady_rise_is_zero():
    c = np.arange(200, dtype=float)
    kvo, signal = _run("klinger_oscillator", None, c + 1, c - 1, c, np.full(200, 10.0))
    np.testing.assert_allclose(kvo[~np.isnan(kvo)], 0.0, atol=1e-9)


def test_relative_volume_hand_computed():
    (out,) = _run("relative_volume", None, np.array([10.0, 20, 30, 60]), window=3)
    assert np.isnan(out[:3]).all()
    assert out[3] == pytest.approx(60 / 20)


def test_ease_of_movement_hand_computed():
    # mid moves 1.5 -> 2.5 (+1); range 1; volume 10000 -> box ratio 1 -> 1 x 10000 / 10000
    (out,) = _run("ease_of_movement", None, np.array([2.0, 3.0]), np.array([1.0, 2.0]),
                  np.array([10000.0, 10000.0]), window=1, volume_divisor=10000.0)
    assert out[1] == pytest.approx(1.0)


def test_highest_lowest_midprice():
    h = np.array([1.0, 5, 3, 2, 4])
    lo = np.array([0.0, 2, 1, 1, 3])
    (hi,) = _run("highest", None, h, window=3)
    (low,) = _run("lowest", None, lo, window=3)
    (mid,) = _run("midprice", None, h, lo, window=3)
    np.testing.assert_allclose(hi[2:], [5, 5, 4])
    np.testing.assert_allclose(low[2:], [0, 1, 1])
    np.testing.assert_allclose(mid[2:], [2.5, 3, 2.5])


def test_fibonacci_pivots_from_previous_bar():
    out = _run("pivot_fibonacci", None, np.array([12.0, 0]), np.array([6.0, 0]), np.array([9.0, 0]))
    pp, r1, r2, r3, s1, s2, s3 = (o[1] for o in out)
    assert pp == 9.0
    assert (r1, r2, r3) == pytest.approx((9 + 0.382 * 6, 9 + 0.618 * 6, 15))
    assert (s1, s2, s3) == pytest.approx((9 - 0.382 * 6, 9 - 0.618 * 6, 3))
    assert all(np.isnan(o[0]) for o in out)


def test_woodie_pivots_from_previous_bar():
    out = _run("pivot_woodie", None, np.array([12.0, 0]), np.array([4.0, 0]), np.array([10.0, 0]))
    pp, r1, r2, s1, s2 = (o[1] for o in out)
    assert pp == 9.0
    assert (r1, r2, s1, s2) == pytest.approx((14, 17, 6, 1))


@pytest.mark.parametrize(
    "o,c,x",
    [(11.0, 9.0, 12 + 2 * 4 + 9), (9.0, 11.0, 2 * 12 + 4 + 11), (10.0, 10.0, 12 + 4 + 20)],
)
def test_demark_pivots_by_bar_direction(o, c, x):
    pp, r1, s1 = (v[1] for v in _run("pivot_demark", None, np.array([o, 0]), np.array([12.0, 0]),
                                       np.array([4.0, 0]), np.array([c, 0])))
    assert (pp, r1, s1) == pytest.approx((x / 4, x / 2 - 4, x / 2 - 12))
