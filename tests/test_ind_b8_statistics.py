# -*- coding: utf-8 -*-
"""IND-B8: reference values for the statistics batch."""

import numpy as np
import pytest
from backend_app.backend import indicators_backend as ib


def test_percent_rank_hand_computed():
    out = ib.percent_rank(np.array([1.0, 3, 2, 4, 0]), window=3)
    assert np.isnan(out[:3]).all()
    assert out[3] == pytest.approx(100.0)  # 4 beats 1, 3, 2
    assert out[4] == pytest.approx(0.0)    # 0 beats none of 3, 2, 4


def test_skew_and_kurtosis_of_symmetric_and_known_windows():
    sym = np.array([1.0, 2, 3, 4, 5])
    assert ib.rolling_skew(sym, 5)[-1] == pytest.approx(0.0)
    # population excess kurtosis of 1..5 is 1.7 - 3 = -1.3
    assert ib.rolling_kurtosis(sym, 5)[-1] == pytest.approx(-1.3)
    right_tail = np.array([0.0, 0, 0, 0, 10])
    assert ib.rolling_skew(right_tail, 5)[-1] > 0


def test_flat_window_moments_are_zero():
    flat = np.full(10, 3.0)
    assert ib.rolling_skew(flat, 5)[-1] == 0.0
    assert ib.rolling_kurtosis(flat, 5)[-1] == 0.0


def test_r_squared_line_and_noise():
    assert ib.r_squared(np.arange(30.0), 10)[-1] == pytest.approx(1.0)
    assert ib.r_squared(-2.0 * np.arange(30.0), 10)[-1] == pytest.approx(1.0)
    zigzag = np.tile([0.0, 1.0], 15)
    assert ib.r_squared(zigzag, 10)[-1] < 0.1


def test_correlation_signs():
    x = np.arange(40.0)
    assert ib.correlation(x, 3 * x + 1, 20)[-1] == pytest.approx(1.0)
    assert ib.correlation(x, -x, 20)[-1] == pytest.approx(-1.0)
    assert ib.correlation(x, np.full(40, 5.0), 20)[-1] == 0.0


@pytest.mark.parametrize("block_id", ["percent_rank", "rolling_skew", "rolling_kurtosis",
                                      "r_squared", "correlation"])
def test_no_lookahead(block_id):
    rng = np.random.default_rng(1)
    a = rng.normal(0, 1, 300)
    b = rng.normal(0, 1, 300)
    fn = ib.get_indicator_spec(block_id).resolve_runtime()
    args = (a, b) if block_id == "correlation" else (a,)
    base = fn(*args)
    a2, b2 = a.copy(), b.copy()
    a2[250:] += 5
    b2[250:] -= 5
    moved = fn(*((a2, b2) if block_id == "correlation" else (a2,)))
    np.testing.assert_allclose(base[:250], moved[:250], equal_nan=True)
