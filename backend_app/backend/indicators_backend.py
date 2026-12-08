"""
Aerora compatibility indicator library.

This module is intentionally valid and self-contained so the trading backend
can boot reliably. The implementations are lightweight NumPy versions that
return array-shaped outputs compatible with the rest of the codebase.
"""

from __future__ import annotations

import inspect
import math
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import numpy as np

EPS = 1e-12

# NOTE: `AVAILABLE_INDICATORS` is no longer a hand-maintained list. It is derived
# from `INDICATOR_SPECS` at the bottom of this module, so an implementation can
# never again be runnable but unselectable (defect SB-04).


def _as_float_array(x):
    return np.asarray(x, dtype=np.float64)


def _nan_array(n):
    return np.full(int(n), np.nan, dtype=np.float64)


def _rolling_mean(a, window):
    a = _as_float_array(a)
    n = len(a)
    out = _nan_array(n)
    if window < 1 or n < window:
        return out
    for i in range(window - 1, n):
        out[i] = np.mean(a[i - window + 1 : i + 1])
    return out


def _rolling_std(a, window, ddof=0):
    a = _as_float_array(a)
    n = len(a)
    out = _nan_array(n)
    if window < 2 or n < window:
        return out
    for i in range(window - 1, n):
        out[i] = np.std(a[i - window + 1 : i + 1], ddof=ddof)
    return out


def _ema_after_warmup(a, window):
    """EMA of a series that itself begins with a warmup region.

    ``ema`` seeds from the *first* ``window`` values, so one leading NaN NaNs the seed and
    the recursion then carries that NaN to the end of the series. Smoothing the defined tail
    and leaving the warmup NaN is the honest answer: the smoothed series starts once it has
    ``window`` defined observations, and the bars before that stay undefined rather than
    being replaced by a substituted number that a comparison would treat as real.

    Only ``adx`` needs this today - it is the one indicator that smooths a series which is
    itself an EMA ratio. ``macd`` and ``trix`` substitute zero for their inner warmup
    instead; that is their existing published behaviour and is not changed here.
    """
    a = _as_float_array(a)
    out = _nan_array(len(a))
    defined = np.flatnonzero(~np.isnan(a))
    if defined.size == 0:
        return out
    start = int(defined[0])
    out[start:] = ema(a[start:], int(window))
    return out


def shift_array(arr, periods, fill_value=np.nan):
    arr = _as_float_array(arr)
    n = len(arr)
    out = np.full(n, fill_value, dtype=np.float64)
    periods = int(periods)
    if periods > 0:
        out[periods:] = arr[:-periods]
    elif periods < 0:
        out[:periods] = arr[-periods:]
    else:
        out[:] = arr.copy()
    return out


def sma(close, window=20):
    return _rolling_mean(close, int(window))


def ema(close, window=14):
    close = _as_float_array(close)
    n = len(close)
    out = _nan_array(n)
    window = int(window)
    if window < 1 or n < window:
        return out
    out[window - 1] = np.mean(close[:window])
    k = 2.0 / (window + 1.0)
    for i in range(window, n):
        out[i] = (close[i] - out[i - 1]) * k + out[i - 1]
    return out


def wma(close, window=9):
    close = _as_float_array(close)
    n = len(close)
    out = _nan_array(n)
    window = int(window)
    if window < 1 or n < window:
        return out
    weights = np.arange(1.0, window + 1.0)
    weight_sum = np.sum(weights)
    for i in range(window - 1, n):
        out[i] = np.sum(close[i - window + 1 : i + 1] * weights) / weight_sum
    return out


def hma(close, window=14):
    close = _as_float_array(close)
    window = int(window)
    half = max(1, window // 2)
    sqrt_w = max(1, int(np.sqrt(window)))
    return wma(2 * wma(close, half) - wma(close, window), sqrt_w)


def rsi(close, window=14):
    close = _as_float_array(close)
    n = len(close)
    out = _nan_array(n)
    window = int(window)
    if window < 1 or n <= window:
        return out
    diff = np.diff(close)
    gains = np.where(diff > 0, diff, 0.0)
    losses = np.where(diff < 0, -diff, 0.0)
    avg_gain = np.mean(gains[:window])
    avg_loss = np.mean(losses[:window])
    rs = avg_gain / (avg_loss + EPS)
    out[window] = 100.0 - (100.0 / (1.0 + rs))
    for i in range(window + 1, n):
        avg_gain = (avg_gain * (window - 1) + gains[i - 1]) / window
        avg_loss = (avg_loss * (window - 1) + losses[i - 1]) / window
        rs = avg_gain / (avg_loss + EPS)
        out[i] = 100.0 - (100.0 / (1.0 + rs))
    return out


def macd(close, fast=12, slow=26, signal=9):
    close = _as_float_array(close)
    macd_line = ema(close, fast) - ema(close, slow)
    signal_line = ema(np.where(np.isnan(macd_line), 0.0, macd_line), signal)
    hist = macd_line - signal_line
    return macd_line, signal_line, hist


def atr(high, low, close, window=14):
    high = _as_float_array(high)
    low = _as_float_array(low)
    close = _as_float_array(close)
    n = len(close)
    tr = _nan_array(n)
    tr[0] = high[0] - low[0]
    for i in range(1, n):
        tr[i] = max(
            high[i] - low[i], abs(high[i] - close[i - 1]), abs(low[i] - close[i - 1])
        )
    return ema(tr, int(window))


def bollinger_bands(close, window=20, num_std=2.0):
    close = _as_float_array(close)
    mid = sma(close, int(window))
    std = _rolling_std(close, int(window), ddof=0)
    upper = mid + float(num_std) * std
    lower = mid - float(num_std) * std
    denom = np.where(np.abs(upper - lower) < EPS, np.nan, upper - lower)
    pb = (close - lower) / denom
    bw = (upper - lower) / (mid + EPS)
    return mid, lower, upper, bw, pb


def stochastic(high, low, close, k_window=14, d_window=3):
    high = _as_float_array(high)
    low = _as_float_array(low)
    close = _as_float_array(close)
    n = len(close)
    k = _nan_array(n)
    k_window = int(k_window)
    for i in range(k_window - 1, n):
        hh = np.max(high[i - k_window + 1 : i + 1])
        ll = np.min(low[i - k_window + 1 : i + 1])
        k[i] = 100.0 * (close[i] - ll) / (hh - ll + EPS)
    d = sma(k, int(d_window))
    return k, d


def cci(high, low, close, window=20):
    tp = (_as_float_array(high) + _as_float_array(low) + _as_float_array(close)) / 3.0
    sma_tp = sma(tp, int(window))
    md = _nan_array(len(tp))
    for i in range(int(window) - 1, len(tp)):
        md[i] = np.mean(np.abs(tp[i - int(window) + 1 : i + 1] - sma_tp[i]))
    return (tp - sma_tp) / (0.015 * md + EPS)


def williams_r(high, low, close, window=14):
    high = _as_float_array(high)
    low = _as_float_array(low)
    close = _as_float_array(close)
    n = len(close)
    out = _nan_array(n)
    for i in range(int(window) - 1, n):
        hh = np.max(high[i - int(window) + 1 : i + 1])
        ll = np.min(low[i - int(window) + 1 : i + 1])
        out[i] = -100.0 * (hh - close[i]) / (hh - ll + EPS)
    return out


def obv(close, volume):
    close = _as_float_array(close)
    volume = _as_float_array(volume)
    n = len(close)
    out = _nan_array(n)
    if n == 0:
        return out
    out[0] = volume[0]
    for i in range(1, n):
        if close[i] > close[i - 1]:
            out[i] = out[i - 1] + volume[i]
        elif close[i] < close[i - 1]:
            out[i] = out[i - 1] - volume[i]
        else:
            out[i] = out[i - 1]
    return out


def mfi(high, low, close, volume, window=14):
    high = _as_float_array(high)
    low = _as_float_array(low)
    close = _as_float_array(close)
    volume = _as_float_array(volume)
    tp = (high + low + close) / 3.0
    mf = tp * volume
    pos = np.where(tp[1:] > tp[:-1], mf[1:], 0.0)
    neg = np.where(tp[1:] < tp[:-1], mf[1:], 0.0)
    out = _nan_array(len(close))
    w = int(window)
    for i in range(w, len(close)):
        p = np.sum(pos[i - w : i])
        n_ = np.sum(neg[i - w : i])
        out[i] = 100.0 - (100.0 / (1.0 + (p / (n_ + EPS))))
    return out


def adx(high, low, close, window=14):
    high = _as_float_array(high)
    low = _as_float_array(low)
    close = _as_float_array(close)
    n = len(close)
    plus_dm = _nan_array(n)
    minus_dm = _nan_array(n)
    tr = _nan_array(n)
    tr[0] = high[0] - low[0]
    # Bar 0 has no previous bar, so its directional movement is zero by definition - the
    # same treatment ``tr[0]`` already gets on the line above. Leaving it NaN made
    # ``ema(plus_dm, window)`` seed from a window containing a NaN, which NaNs the seed and
    # then the whole recursion: ``adx``, ``plus_di`` and ``minus_di`` came back 100% NaN for
    # every input length. That was invisible while ``dag_engine.IndicatorExecutor`` had no
    # ADX branch and silently computed RSI(14) instead; it surfaces the moment the executor
    # is re-pointed here (strategy-builder task 5.4).
    plus_dm[0] = 0.0
    minus_dm[0] = 0.0
    for i in range(1, n):
        up = high[i] - high[i - 1]
        down = low[i - 1] - low[i]
        plus_dm[i] = up if (up > down and up > 0) else 0.0
        minus_dm[i] = down if (down > up and down > 0) else 0.0
        tr[i] = max(
            high[i] - low[i], abs(high[i] - close[i - 1]), abs(low[i] - close[i - 1])
        )
    atr_v = ema(tr, int(window))
    pdi = 100.0 * ema(plus_dm, int(window)) / (atr_v + EPS)
    mdi = 100.0 * ema(minus_dm, int(window)) / (atr_v + EPS)
    # DX is undefined while +DI and -DI are still warming, so its EMA has to start after
    # that warmup rather than seed from it - see :func:`_ema_after_warmup`.
    adx_v = _ema_after_warmup(100.0 * np.abs(pdi - mdi) / (pdi + mdi + EPS), int(window))
    return adx_v, pdi, mdi


def supertrend(high, low, close, window=10, multiplier=3.0):
    atr_v = atr(high, low, close, int(window))
    hl2 = (_as_float_array(high) + _as_float_array(low)) / 2.0
    upper = hl2 + float(multiplier) * atr_v
    lower = hl2 - float(multiplier) * atr_v
    direction = _nan_array(len(close))
    trend = _nan_array(len(close))
    direction[:] = 1.0
    for i in range(1, len(close)):
        if close[i] > upper[i - 1]:
            direction[i] = 1.0
        elif close[i] < lower[i - 1]:
            direction[i] = -1.0
        else:
            direction[i] = direction[i - 1]
        trend[i] = lower[i] if direction[i] > 0 else upper[i]
    return trend, direction


def trix(close, window=15):
    close = _as_float_array(close)
    e1 = ema(close, int(window))
    e2 = ema(np.where(np.isnan(e1), 0.0, e1), int(window))
    e3 = ema(np.where(np.isnan(e2), 0.0, e2), int(window))
    out = _nan_array(len(close))
    for i in range(1, len(close)):
        if abs(e3[i - 1]) > EPS:
            out[i] = 100.0 * (e3[i] - e3[i - 1]) / e3[i - 1]
    return out


def vortex_indicator(high, low, close, window=14):
    high = _as_float_array(high)
    low = _as_float_array(low)
    close = _as_float_array(close)
    n = len(close)
    vm_plus = _nan_array(n)
    vm_minus = _nan_array(n)
    tr = _nan_array(n)
    tr[0] = high[0] - low[0]
    for i in range(1, n):
        vm_plus[i] = abs(high[i] - low[i - 1])
        vm_minus[i] = abs(low[i] - high[i - 1])
        tr[i] = max(
            high[i] - low[i], abs(high[i] - close[i - 1]), abs(low[i] - close[i - 1])
        )
    out_p = _nan_array(n)
    out_m = _nan_array(n)
    w = int(window)
    for i in range(w - 1, n):
        tr_sum = np.sum(tr[i - w + 1 : i + 1]) + EPS
        out_p[i] = np.sum(vm_plus[i - w + 1 : i + 1]) / tr_sum
        out_m[i] = np.sum(vm_minus[i - w + 1 : i + 1]) / tr_sum
    return out_p, out_m


def choppiness_index(high, low, close, window=14):
    atr_v = atr(high, low, close, int(window))
    high = _as_float_array(high)
    low = _as_float_array(low)
    n = len(close)
    out = _nan_array(n)
    for i in range(int(window) - 1, n):
        tr_sum = np.sum(atr_v[i - int(window) + 1 : i + 1])
        hh = np.max(high[i - int(window) + 1 : i + 1])
        ll = np.min(low[i - int(window) + 1 : i + 1])
        out[i] = (
            100.0 * np.log10((tr_sum + EPS) / (hh - ll + EPS)) / np.log10(float(window))
        )
    return out


def awesome_oscillator(high, low, fast_w=5, slow_w=34):
    median = (_as_float_array(high) + _as_float_array(low)) / 2.0
    return sma(median, int(fast_w)) - sma(median, int(slow_w))


def fisher_transform(high, low, window=10):
    high = _as_float_array(high)
    low = _as_float_array(low)
    n = len(high)
    out = _nan_array(n)
    hl2 = (high + low) / 2.0
    for i in range(int(window) - 1, n):
        h = np.max(hl2[i - int(window) + 1 : i + 1])
        low = np.min(hl2[i - int(window) + 1 : i + 1])
        value = 2.0 * ((hl2[i] - low) / (h - low + EPS) - 0.5)
        value = np.clip(value, -0.999, 0.999)
        out[i] = 0.5 * np.log((1 + value) / (1 - value))
    return out


def rolling_z_score(close, window=20):
    close = _as_float_array(close)
    mean = sma(close, int(window))
    std = _rolling_std(close, int(window), ddof=0)
    return (close - mean) / (std + EPS)


def historical_volatility(close, window=20, periods_per_year=252):
    close = _as_float_array(close)
    ret = np.diff(np.log(close + EPS), prepend=np.nan)
    return _rolling_std(ret, int(window), ddof=1) * np.sqrt(float(periods_per_year))


def rolling_vwap(high, low, close, volume, window=20):
    tp = (_as_float_array(high) + _as_float_array(low) + _as_float_array(close)) / 3.0
    volume = _as_float_array(volume)
    n = len(close)
    out = _nan_array(n)
    w = int(window)
    for i in range(w - 1, n):
        vol = np.sum(volume[i - w + 1 : i + 1]) + EPS
        out[i] = np.sum(tp[i - w + 1 : i + 1] * volume[i - w + 1 : i + 1]) / vol
    return out


def momentum(close, window=10):
    close = _as_float_array(close)
    out = _nan_array(len(close))
    w = int(window)
    for i in range(w, len(close)):
        out[i] = close[i] - close[i - w]
    return out


def roc(close, window=10):
    close = _as_float_array(close)
    out = _nan_array(len(close))
    w = int(window)
    for i in range(w, len(close)):
        out[i] = 100.0 * (close[i] - close[i - w]) / (close[i - w] + EPS)
    return out


def donchian_channel(high, low, window=20):
    high = _as_float_array(high)
    low = _as_float_array(low)
    n = len(high)
    upper = _nan_array(n)
    lower = _nan_array(n)
    mid = _nan_array(n)
    w = int(window)
    for i in range(w - 1, n):
        upper[i] = np.max(high[i - w + 1 : i + 1])
        lower[i] = np.min(low[i - w + 1 : i + 1])
        mid[i] = (upper[i] + lower[i]) / 2.0
    return upper, lower, mid


def keltner_channels(high, low, close, window=20, multiplier=2.0):
    mid = ema(close, int(window))
    atr_v = atr(high, low, close, int(window))
    upper = mid + float(multiplier) * atr_v
    lower = mid - float(multiplier) * atr_v
    return mid, upper, lower


def ichimoku_cloud(high, low, close, tenkan=9, kijun=26, senkou_b=52):
    high = _as_float_array(high)
    low = _as_float_array(low)
    n = len(close)
    tenkan_line = _nan_array(n)
    kijun_line = _nan_array(n)
    span_a = _nan_array(n)
    span_b = _nan_array(n)
    chikou = shift_array(close, -int(kijun))
    for i in range(int(tenkan) - 1, n):
        tenkan_line[i] = (
            np.max(high[i - int(tenkan) + 1 : i + 1])
            + np.min(low[i - int(tenkan) + 1 : i + 1])
        ) / 2.0
    for i in range(int(kijun) - 1, n):
        kijun_line[i] = (
            np.max(high[i - int(kijun) + 1 : i + 1])
            + np.min(low[i - int(kijun) + 1 : i + 1])
        ) / 2.0
    for i in range(n):
        if not np.isnan(tenkan_line[i]) and not np.isnan(kijun_line[i]):
            j = i + int(kijun)
            if j < n:
                span_a[j] = (tenkan_line[i] + kijun_line[i]) / 2.0
    for i in range(int(senkou_b) - 1, n):
        j = i + int(kijun)
        if j < n:
            span_b[j] = (
                np.max(high[i - int(senkou_b) + 1 : i + 1])
                + np.min(low[i - int(senkou_b) + 1 : i + 1])
            ) / 2.0
    return tenkan_line, kijun_line, span_a, span_b, chikou


def cmf(high, low, close, volume, window=20):
    high = _as_float_array(high)
    low = _as_float_array(low)
    close = _as_float_array(close)
    volume = _as_float_array(volume)
    n = len(close)
    out = _nan_array(n)
    mf = ((close - low) - (high - close)) / (high - low + EPS) * volume
    w = int(window)
    for i in range(w - 1, n):
        out[i] = np.sum(mf[i - w + 1 : i + 1]) / (
            np.sum(volume[i - w + 1 : i + 1]) + EPS
        )
    return out


def psar(high, low, close, step=0.02, max_step=0.2):
    high = _as_float_array(high)
    low = _as_float_array(low)
    n = len(close)
    out = _nan_array(n)
    if n == 0:
        return out
    bull = True
    af = float(step)
    ep = high[0]
    sar = low[0]
    out[0] = sar
    for i in range(1, n):
        sar = sar + af * (ep - sar)
        if bull:
            if low[i] < sar:
                bull = False
                sar = ep
                ep = low[i]
                af = float(step)
            else:
                if high[i] > ep:
                    ep = high[i]
                    af = min(af + float(step), float(max_step))
        else:
            if high[i] > sar:
                bull = True
                sar = ep
                ep = high[i]
                af = float(step)
            else:
                if low[i] < ep:
                    ep = low[i]
                    af = min(af + float(step), float(max_step))
        out[i] = sar
    return out


def fibonacci_rolling(high, low, window=20):
    high = _as_float_array(high)
    low = _as_float_array(low)
    n = len(high)
    w = int(window)
    l_0 = _nan_array(n)
    l_236 = _nan_array(n)
    l_382 = _nan_array(n)
    l_500 = _nan_array(n)
    l_618 = _nan_array(n)
    l_786 = _nan_array(n)
    l_100 = _nan_array(n)
    for i in range(w - 1, n):
        swing_high = np.max(high[i - w + 1 : i + 1])
        swing_low = np.min(low[i - w + 1 : i + 1])
        diff = swing_high - swing_low
        l_0[i] = swing_low
        l_236[i] = swing_low + 0.236 * diff
        l_382[i] = swing_low + 0.382 * diff
        l_500[i] = swing_low + 0.500 * diff
        l_618[i] = swing_low + 0.618 * diff
        l_786[i] = swing_low + 0.786 * diff
        l_100[i] = swing_high
    return l_0, l_236, l_382, l_500, l_618, l_786, l_100


def pivot_standard(high, low, close):
    high = _as_float_array(high)
    low = _as_float_array(low)
    close = _as_float_array(close)
    n = len(close)
    pp = _nan_array(n)
    r1 = _nan_array(n)
    r2 = _nan_array(n)
    r3 = _nan_array(n)
    s1 = _nan_array(n)
    s2 = _nan_array(n)
    s3 = _nan_array(n)
    for i in range(1, n):
        prev_h = high[i - 1]
        prev_l = low[i - 1]
        prev_c = close[i - 1]
        pp[i] = (prev_h + prev_l + prev_c) / 3.0
        r1[i] = 2 * pp[i] - prev_l
        s1[i] = 2 * pp[i] - prev_h
        r2[i] = pp[i] + (prev_h - prev_l)
        s2[i] = pp[i] - (prev_h - prev_l)
        r3[i] = prev_h + 2 * (pp[i] - prev_l)
        s3[i] = prev_l - 2 * (prev_h - pp[i])
    return pp, r1, r2, r3, s1, s2, s3


def pivot_camarilla(high, low, close):
    high = _as_float_array(high)
    low = _as_float_array(low)
    close = _as_float_array(close)
    n = len(close)
    pp = _nan_array(n)
    r1 = _nan_array(n)
    r2 = _nan_array(n)
    r3 = _nan_array(n)
    r4 = _nan_array(n)
    s1 = _nan_array(n)
    s2 = _nan_array(n)
    s3 = _nan_array(n)
    s4 = _nan_array(n)
    for i in range(1, n):
        rng = high[i - 1] - low[i - 1]
        c = close[i - 1]
        pp[i] = (high[i - 1] + low[i - 1] + c) / 3.0
        r1[i] = c + (rng * 1.1 / 12.0)
        r2[i] = c + (rng * 1.1 / 6.0)
        r3[i] = c + (rng * 1.1 / 4.0)
        r4[i] = c + (rng * 1.1 / 2.0)
        s1[i] = c - (rng * 1.1 / 12.0)
        s2[i] = c - (rng * 1.1 / 6.0)
        s3[i] = c - (rng * 1.1 / 4.0)
        s4[i] = c - (rng * 1.1 / 2.0)
    return pp, r1, r2, r3, r4, s1, s2, s3, s4


# ---------------------------------------------------------------------------
# IND-B1: moving-average family
# ---------------------------------------------------------------------------
#
# Every kernel below reads only bars at or before the bar it writes, so none of
# them can look ahead. Each returns NaN until it has enough defined history,
# rather than a substituted number that a comparison would treat as real.


def _rma(a, window):
    """Wilder smoothing (alpha = 1/window), seeded with the first window's mean."""
    a = _as_float_array(a)
    n = len(a)
    out = _nan_array(n)
    window = int(window)
    if window < 1 or n < window:
        return out
    out[window - 1] = np.mean(a[:window])
    alpha = 1.0 / window
    for i in range(window, n):
        out[i] = out[i - 1] + alpha * (a[i] - out[i - 1])
    return out


def rma(close, window=14):
    return _rma(_as_float_array(close), int(window))


def dema(close, window=20):
    window = int(window)
    e1 = ema(close, window)
    e2 = _ema_after_warmup(e1, window)
    return 2.0 * e1 - e2


def tema(close, window=20):
    window = int(window)
    e1 = ema(close, window)
    e2 = _ema_after_warmup(e1, window)
    e3 = _ema_after_warmup(e2, window)
    return 3.0 * e1 - 3.0 * e2 + e3


def trima(close, window=20):
    window = int(window)
    first = (window + 1) // 2 + (window + 1) % 2
    second = window // 2 + 1
    inner = _rolling_mean(close, first)
    out = _nan_array(len(inner))
    defined = np.flatnonzero(~np.isnan(inner))
    if defined.size == 0:
        return out
    start = int(defined[0])
    out[start:] = _rolling_mean(inner[start:], second)
    return out


def kama(close, window=10, fast=2, slow=30):
    """Kaufman adaptive moving average.

    The efficiency ratio (net move / path length over ``window`` bars) scales
    the smoothing constant between the ``fast`` and ``slow`` EMA constants.
    """
    close = _as_float_array(close)
    n = len(close)
    out = _nan_array(n)
    window = int(window)
    if window < 1 or n <= window:
        return out
    fast_sc = 2.0 / (int(fast) + 1.0)
    slow_sc = 2.0 / (int(slow) + 1.0)
    out[window - 1] = close[window - 1]
    abs_diff = np.abs(np.diff(close))
    for i in range(window, n):
        change = abs(close[i] - close[i - window])
        volatility = float(np.sum(abs_diff[i - window : i]))
        er = change / volatility if volatility > 0 else 0.0
        sc = (er * (fast_sc - slow_sc) + slow_sc) ** 2
        out[i] = out[i - 1] + sc * (close[i] - out[i - 1])
    return out


def zlema(close, window=20):
    """Zero-lag EMA: an EMA of the price plus its own momentum over the lag."""
    close = _as_float_array(close)
    window = int(window)
    lag = (window - 1) // 2
    adjusted = close + (close - shift_array(close, lag))
    return _ema_after_warmup(adjusted, window)


def vwma(close, volume, window=20):
    close = _as_float_array(close)
    volume = _as_float_array(volume)
    n = len(close)
    out = _nan_array(n)
    window = int(window)
    if window < 1 or n < window:
        return out
    for i in range(window - 1, n):
        v = volume[i - window + 1 : i + 1]
        total = np.sum(v)
        if total > 0:
            out[i] = np.sum(close[i - window + 1 : i + 1] * v) / total
    return out


def alma(close, window=9, offset=0.85, sigma=6.0):
    """Arnaud Legoux moving average: a Gaussian-weighted window."""
    close = _as_float_array(close)
    n = len(close)
    out = _nan_array(n)
    window = int(window)
    if window < 1 or n < window or float(sigma) <= 0:
        return out
    m = float(offset) * (window - 1)
    s = window / float(sigma)
    idx = np.arange(window, dtype=np.float64)
    weights = np.exp(-((idx - m) ** 2) / (2.0 * s * s))
    weights /= np.sum(weights)
    for i in range(window - 1, n):
        out[i] = np.sum(close[i - window + 1 : i + 1] * weights)
    return out


def t3(close, window=5, volume_factor=0.7):
    """Tillson T3: six chained EMAs combined with volume-factor coefficients."""
    window = int(window)
    a = float(volume_factor)
    e1 = ema(close, window)
    e2 = _ema_after_warmup(e1, window)
    e3 = _ema_after_warmup(e2, window)
    e4 = _ema_after_warmup(e3, window)
    e5 = _ema_after_warmup(e4, window)
    e6 = _ema_after_warmup(e5, window)
    c1 = -(a**3)
    c2 = 3 * a**2 + 3 * a**3
    c3 = -6 * a**2 - 3 * a - 3 * a**3
    c4 = 1 + 3 * a + a**3 + 3 * a**2
    return c1 * e6 + c2 * e5 + c3 * e4 + c4 * e3


def mcginley(close, window=14):
    """McGinley dynamic: a moving average whose speed tracks the price."""
    close = _as_float_array(close)
    n = len(close)
    out = _nan_array(n)
    window = int(window)
    if window < 1 or n < window:
        return out
    out[window - 1] = np.mean(close[:window])
    for i in range(window, n):
        prev = out[i - 1]
        price = close[i]
        if prev == 0 or not np.isfinite(prev) or not np.isfinite(price):
            out[i] = prev
            continue
        denom = window * (price / prev) ** 4
        out[i] = prev + (price - prev) / denom if denom > 0 else prev
    return out


def lsma(close, window=25):
    """Least-squares moving average: the end point of a rolling linear fit."""
    close = _as_float_array(close)
    n = len(close)
    out = _nan_array(n)
    window = int(window)
    if window < 2 or n < window:
        return out
    x = np.arange(window, dtype=np.float64)
    x_mean = x.mean()
    x_var = np.sum((x - x_mean) ** 2)
    for i in range(window - 1, n):
        y = close[i - window + 1 : i + 1]
        y_mean = y.mean()
        slope = np.sum((x - x_mean) * (y - y_mean)) / x_var
        out[i] = y_mean + slope * (window - 1 - x_mean)
    return out


smma = rma


# ---------------------------------------------------------------------------
# IND-B2: momentum and oscillators
# ---------------------------------------------------------------------------


def _on_tail(fn, a, *args, **kwargs):
    """Apply ``fn`` to the defined tail of ``a``; the leading warmup stays NaN."""
    a = _as_float_array(a)
    out = _nan_array(len(a))
    defined = np.flatnonzero(~np.isnan(a))
    if defined.size == 0:
        return out
    start = int(defined[0])
    out[start:] = fn(a[start:], *args, **kwargs)
    return out


def _rolling_max(a, window):
    a = _as_float_array(a)
    n = len(a)
    out = _nan_array(n)
    if window < 1 or n < window:
        return out
    for i in range(window - 1, n):
        out[i] = np.max(a[i - window + 1 : i + 1])
    return out


def _rolling_min(a, window):
    a = _as_float_array(a)
    n = len(a)
    out = _nan_array(n)
    if window < 1 or n < window:
        return out
    for i in range(window - 1, n):
        out[i] = np.min(a[i - window + 1 : i + 1])
    return out


def _rolling_sum(a, window):
    a = _as_float_array(a)
    n = len(a)
    out = _nan_array(n)
    if window < 1 or n < window:
        return out
    for i in range(window - 1, n):
        out[i] = np.sum(a[i - window + 1 : i + 1])
    return out


def stoch_rsi(close, rsi_window=14, stoch_window=14, k_smooth=3, d_smooth=3):
    """Stochastic of RSI, as %K and %D (0..100).

    A flat RSI over the stochastic window has no range; it is reported as the
    neutral 50 rather than NaN so a single flat stretch does not blank the
    smoothed lines for the next ``k_smooth + d_smooth`` bars.
    """
    r = rsi(close, int(rsi_window))
    hi = _on_tail(_rolling_max, r, int(stoch_window))
    lo = _on_tail(_rolling_min, r, int(stoch_window))
    rng = hi - lo
    with np.errstate(invalid="ignore", divide="ignore"):
        raw = np.where(rng > 0, 100.0 * (r - lo) / np.where(rng > 0, rng, 1.0), 50.0)
    raw = np.where(np.isnan(hi), np.nan, raw)
    k = _on_tail(_rolling_mean, raw, int(k_smooth))
    d = _on_tail(_rolling_mean, k, int(d_smooth))
    return k, d


def apo(close, fast=12, slow=26):
    close = _as_float_array(close)
    return ema(close, int(fast)) - ema(close, int(slow))


def ppo(close, fast=12, slow=26, signal=9):
    close = _as_float_array(close)
    slow_ema = ema(close, int(slow))
    with np.errstate(invalid="ignore", divide="ignore"):
        line = 100.0 * (ema(close, int(fast)) - slow_ema) / np.where(
            slow_ema == 0, np.nan, slow_ema
        )
    signal_line = _ema_after_warmup(line, int(signal))
    return line, signal_line, line - signal_line


def cmo(close, window=14):
    """Chande momentum oscillator, bounded -100..100."""
    close = _as_float_array(close)
    n = len(close)
    out = _nan_array(n)
    window = int(window)
    if window < 1 or n <= window:
        return out
    diff = np.diff(close)
    up = np.where(diff > 0, diff, 0.0)
    down = np.where(diff < 0, -diff, 0.0)
    for i in range(window, n):
        su = np.sum(up[i - window : i])
        sd = np.sum(down[i - window : i])
        out[i] = 100.0 * (su - sd) / (su + sd) if (su + sd) > 0 else 0.0
    return out


def tsi(close, long=25, short=13, signal=13):
    """True strength index: double-smoothed momentum over double-smoothed |momentum|."""
    close = _as_float_array(close)
    m = np.r_[np.nan, np.diff(close)]
    num = _ema_after_warmup(_ema_after_warmup(m, int(long)), int(short))
    den = _ema_after_warmup(_ema_after_warmup(np.abs(m), int(long)), int(short))
    with np.errstate(invalid="ignore", divide="ignore"):
        line = np.where(den > 0, 100.0 * num / np.where(den > 0, den, 1.0), 0.0)
    line = np.where(np.isnan(den), np.nan, line)
    return line, _ema_after_warmup(line, int(signal))


def ultimate_oscillator(high, low, close, fast=7, mid=14, slow=28):
    high = _as_float_array(high)
    low = _as_float_array(low)
    close = _as_float_array(close)
    n = len(close)
    out = _nan_array(n)
    prev = shift_array(close, 1)
    bp = close - np.fmin(low, prev)
    tr = np.fmax(high, prev) - np.fmin(low, prev)
    bp[0] = np.nan
    tr[0] = np.nan
    sums = []
    for w in (int(fast), int(mid), int(slow)):
        sums.append((_on_tail(_rolling_sum, bp, w), _on_tail(_rolling_sum, tr, w)))
    for i in range(n):
        parts = []
        for b, t in sums:
            if np.isnan(b[i]) or np.isnan(t[i]):
                break
            parts.append(b[i] / t[i] if t[i] > 0 else 0.5)
        else:
            out[i] = 100.0 * (4 * parts[0] + 2 * parts[1] + parts[2]) / 7.0
    return out


def kst(close, signal=9):
    """Know Sure Thing (Pring), with the standard 10/15/20/30 ROC layout."""
    close = _as_float_array(close)
    line = (
        _on_tail(_rolling_mean, roc(close, 10), 10)
        + 2 * _on_tail(_rolling_mean, roc(close, 15), 10)
        + 3 * _on_tail(_rolling_mean, roc(close, 20), 10)
        + 4 * _on_tail(_rolling_mean, roc(close, 30), 15)
    )
    return line, _on_tail(_rolling_mean, line, int(signal))


def dpo(close, window=20):
    """Detrended price oscillator (trailing form: no future bars are read)."""
    close = _as_float_array(close)
    window = int(window)
    return shift_array(close, window // 2 + 1) - _rolling_mean(close, window)


def coppock(close, wma_window=10, long_roc=14, short_roc=11):
    close = _as_float_array(close)
    total = roc(close, int(long_roc)) + roc(close, int(short_roc))
    return _on_tail(wma, total, int(wma_window))


def bop(open_, high, low, close, window=14):
    """Balance of power: (close - open) / (high - low), smoothed by an SMA."""
    open_ = _as_float_array(open_)
    high = _as_float_array(high)
    low = _as_float_array(low)
    close = _as_float_array(close)
    rng = high - low
    with np.errstate(invalid="ignore", divide="ignore"):
        raw = np.where(rng > 0, (close - open_) / np.where(rng > 0, rng, 1.0), 0.0)
    window = int(window)
    return raw if window <= 1 else _rolling_mean(raw, window)


def elder_ray(high, low, close, window=13):
    base = ema(close, int(window))
    return _as_float_array(high) - base, _as_float_array(low) - base


def _streak(close):
    close = _as_float_array(close)
    out = np.zeros(len(close), dtype=np.float64)
    for i in range(1, len(close)):
        if close[i] > close[i - 1]:
            out[i] = out[i - 1] + 1 if out[i - 1] > 0 else 1
        elif close[i] < close[i - 1]:
            out[i] = out[i - 1] - 1 if out[i - 1] < 0 else -1
    return out


def connors_rsi(close, rsi_window=3, streak_window=2, rank_window=100):
    """Connors RSI: mean of price RSI, streak RSI and the percent rank of the 1-bar return."""
    close = _as_float_array(close)
    n = len(close)
    rank = _nan_array(n)
    ret = roc(close, 1)
    rank_window = int(rank_window)
    for i in range(rank_window + 1, n):
        past = ret[i - rank_window : i]
        rank[i] = 100.0 * np.sum(past < ret[i]) / rank_window
    return (rsi(close, int(rsi_window)) + rsi(_streak(close), int(streak_window)) + rank) / 3.0


def smi(high, low, close, k_window=10, d_window=3, signal=10):
    """Stochastic momentum index (Blau), bounded roughly -100..100."""
    k_window = int(k_window)
    d_window = int(d_window)
    hh = _rolling_max(high, k_window)
    ll = _rolling_min(low, k_window)
    rel = _as_float_array(close) - (hh + ll) / 2.0
    rng = hh - ll
    num = _ema_after_warmup(_ema_after_warmup(rel, d_window), d_window)
    den = _ema_after_warmup(_ema_after_warmup(rng, d_window), d_window)
    with np.errstate(invalid="ignore", divide="ignore"):
        line = np.where(den > 0, 100.0 * num / (0.5 * np.where(den > 0, den, 1.0)), 0.0)
    line = np.where(np.isnan(den), np.nan, line)
    return line, _ema_after_warmup(line, int(signal))


# ---------------------------------------------------------------------------
# IND-B3: trend
# ---------------------------------------------------------------------------


def aroon(high, low, window=25):
    """Aroon up/down (0..100) and their difference, over ``window + 1`` bars."""
    high = _as_float_array(high)
    low = _as_float_array(low)
    n = len(high)
    window = int(window)
    up = _nan_array(n)
    down = _nan_array(n)
    for i in range(window, n):
        h = high[i - window : i + 1]
        lo = low[i - window : i + 1]
        # Most recent extreme wins a tie: argmax on the reversed slice.
        since_high = int(np.argmax(h[::-1]))
        since_low = int(np.argmin(lo[::-1]))
        up[i] = 100.0 * (window - since_high) / window
        down[i] = 100.0 * (window - since_low) / window
    return up, down, up - down


def vhf(close, window=28):
    """Vertical horizontal filter: range over path length. High = trending."""
    close = _as_float_array(close)
    n = len(close)
    out = _nan_array(n)
    window = int(window)
    abs_diff = np.abs(np.diff(close))
    for i in range(window, n):
        seg = close[i - window : i + 1]
        path = float(np.sum(abs_diff[i - window : i]))
        out[i] = (seg.max() - seg.min()) / path if path > 0 else 0.0
    return out


def _stoch_smooth(values, cycle, factor=0.5):
    """One Schaff pass: stochastic of ``values`` over ``cycle``, then smoothed."""
    n = len(values)
    out = _nan_array(n)
    prev_k = None
    prev = None
    for i in range(n):
        if i < cycle - 1 or np.isnan(values[i - cycle + 1 : i + 1]).any():
            continue
        seg = values[i - cycle + 1 : i + 1]
        lo = seg.min()
        rng = seg.max() - lo
        k = 100.0 * (values[i] - lo) / rng if rng > 0 else (prev_k if prev_k is not None else 0.0)
        prev_k = k
        prev = k if prev is None else prev + factor * (k - prev)
        out[i] = prev
    return out


def stc(close, fast=23, slow=50, cycle=10):
    """Schaff trend cycle (0..100): a double-stochastic of the MACD line."""
    close = _as_float_array(close)
    m = ema(close, int(fast)) - ema(close, int(slow))
    return _stoch_smooth(_stoch_smooth(m, int(cycle)), int(cycle))


def qstick(open_, close, window=10):
    return _rolling_mean(_as_float_array(close) - _as_float_array(open_), int(window))


def linreg_slope(close, window=14):
    """Slope per bar of a rolling least-squares line."""
    close = _as_float_array(close)
    n = len(close)
    out = _nan_array(n)
    window = int(window)
    if window < 2 or n < window:
        return out
    x = np.arange(window, dtype=np.float64)
    xc = x - x.mean()
    denom = np.sum(xc**2)
    for i in range(window - 1, n):
        y = close[i - window + 1 : i + 1]
        out[i] = np.sum(xc * (y - y.mean())) / denom
    return out


def chandelier_exit(high, low, close, window=22, multiplier=3.0):
    """Long and short trailing stops hung from the extreme by ``multiplier`` x ATR."""
    window = int(window)
    a = atr(high, low, close, window)
    hh = _rolling_max(high, window)
    ll = _rolling_min(low, window)
    m = float(multiplier)
    return hh - m * a, ll + m * a


# ---------------------------------------------------------------------------
# IND-B4: volatility
# ---------------------------------------------------------------------------


def true_range(high, low, close):
    high = _as_float_array(high)
    low = _as_float_array(low)
    prev = shift_array(_as_float_array(close), 1)
    return np.fmax(high, prev) - np.fmin(low, prev) + np.where(np.isnan(prev), np.nan, 0.0)


def natr(high, low, close, window=14):
    close = _as_float_array(close)
    a = atr(high, low, close, int(window))
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(close != 0, 100.0 * a / np.where(close != 0, close, 1.0), np.nan)


def std_dev(close, window=20):
    return _rolling_std(close, int(window), ddof=0)


def bb_width(close, window=20, num_std=2.0):
    """Bollinger bandwidth: band spread as a percentage of the middle band."""
    mid, upper, lower = _bands(close, window, num_std)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(mid != 0, 100.0 * (upper - lower) / np.where(mid != 0, mid, 1.0), np.nan)


def bb_percent_b(close, window=20, num_std=2.0):
    """%B: where the price sits between the bands (0 = lower, 1 = upper)."""
    close = _as_float_array(close)
    _mid, upper, lower = _bands(close, window, num_std)
    width = upper - lower
    with np.errstate(invalid="ignore", divide="ignore"):
        out = np.where(width > 0, (close - lower) / np.where(width > 0, width, 1.0), 0.5)
    return np.where(np.isnan(width), np.nan, out)


def _bands(close, window, num_std):
    close = _as_float_array(close)
    mid = _rolling_mean(close, int(window))
    std = _rolling_std(close, int(window), ddof=0)
    return mid, mid + float(num_std) * std, mid - float(num_std) * std


def chaikin_volatility(high, low, ema_window=10, roc_window=10):
    spread = ema(_as_float_array(high) - _as_float_array(low), int(ema_window))
    return _on_tail(roc, spread, int(roc_window))


def mass_index(high, low, ema_window=9, sum_window=25):
    ema_window = int(ema_window)
    spread = _as_float_array(high) - _as_float_array(low)
    single = ema(spread, ema_window)
    double = _ema_after_warmup(single, ema_window)
    with np.errstate(invalid="ignore", divide="ignore"):
        ratio = np.where(double > 0, single / np.where(double > 0, double, 1.0), 1.0)
    ratio = np.where(np.isnan(double), np.nan, ratio)
    return _on_tail(_rolling_sum, ratio, int(sum_window))


def ulcer_index(close, window=14):
    """Root-mean-square percentage drawdown from the rolling high."""
    close = _as_float_array(close)
    window = int(window)
    peak = _rolling_max(close, window)
    with np.errstate(invalid="ignore", divide="ignore"):
        dd = np.where(peak > 0, 100.0 * (close - peak) / np.where(peak > 0, peak, 1.0), 0.0)
    dd = np.where(np.isnan(peak), np.nan, dd)
    return np.sqrt(_on_tail(_rolling_mean, dd**2, window))


def parkinson_volatility(high, low, window=20, periods_per_year=252):
    """Annualised range-based volatility (Parkinson, 1980)."""
    high = _as_float_array(high)
    low = _as_float_array(low)
    with np.errstate(invalid="ignore", divide="ignore"):
        hl = np.log(high / low) ** 2
    var = _rolling_mean(hl, int(window)) / (4.0 * np.log(2.0))
    return np.sqrt(var * float(periods_per_year))


def garman_klass_volatility(open_, high, low, close, window=20, periods_per_year=252):
    """Annualised OHLC volatility (Garman-Klass, 1980)."""
    open_ = _as_float_array(open_)
    high = _as_float_array(high)
    low = _as_float_array(low)
    close = _as_float_array(close)
    with np.errstate(invalid="ignore", divide="ignore"):
        term = 0.5 * np.log(high / low) ** 2 - (2.0 * np.log(2.0) - 1.0) * np.log(close / open_) ** 2
    var = np.maximum(_rolling_mean(term, int(window)), 0.0)
    return np.sqrt(var * float(periods_per_year))


# ---------------------------------------------------------------------------
# IND-B5: volume
# ---------------------------------------------------------------------------
#
# The cumulative lines (A/D, VPT, NVI, PVI) are path-dependent like OBV: their
# level depends on where the loaded history starts, so strategies should use
# their slope or crossings rather than an absolute threshold.


def _money_flow_multiplier(high, low, close):
    high = _as_float_array(high)
    low = _as_float_array(low)
    close = _as_float_array(close)
    rng = high - low
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(rng > 0, ((close - low) - (high - close)) / np.where(rng > 0, rng, 1.0), 0.0)


def ad_line(high, low, close, volume):
    """Accumulation/distribution line (Chaikin)."""
    return np.cumsum(_money_flow_multiplier(high, low, close) * _as_float_array(volume))


def chaikin_oscillator(high, low, close, volume, fast=3, slow=10):
    line = ad_line(high, low, close, volume)
    return ema(line, int(fast)) - ema(line, int(slow))


def force_index(close, volume, window=13):
    close = _as_float_array(close)
    raw = np.r_[np.nan, np.diff(close)] * _as_float_array(volume)
    return _ema_after_warmup(raw, int(window))


def ease_of_movement(high, low, volume, window=14, volume_divisor=10000.0):
    high = _as_float_array(high)
    low = _as_float_array(low)
    volume = _as_float_array(volume)
    mid = (high + low) / 2.0
    distance = mid - shift_array(mid, 1)
    rng = high - low
    with np.errstate(invalid="ignore", divide="ignore"):
        raw = np.where(
            (rng > 0) & (volume > 0),
            distance * rng / np.where(volume > 0, volume, 1.0) * float(volume_divisor),
            0.0,
        )
    raw = np.where(np.isnan(distance), np.nan, raw)
    return _on_tail(_rolling_mean, raw, int(window))


def vpt(close, volume):
    """Volume price trend: cumulative volume x percentage price change."""
    close = _as_float_array(close)
    out = _nan_array(len(close))
    if len(close) < 2:
        return out
    prev = close[:-1]
    with np.errstate(invalid="ignore", divide="ignore"):
        change = np.where(prev != 0, (close[1:] - prev) / np.where(prev != 0, prev, 1.0), 0.0)
    out[1:] = np.cumsum(change * _as_float_array(volume)[1:])
    return out


def _volume_index(close, volume, on_lower_volume):
    close = _as_float_array(close)
    volume = _as_float_array(volume)
    n = len(close)
    out = _nan_array(n)
    if n == 0:
        return out
    out[0] = 1000.0
    for i in range(1, n):
        moved = volume[i] < volume[i - 1] if on_lower_volume else volume[i] > volume[i - 1]
        if moved and close[i - 1] != 0:
            out[i] = out[i - 1] * (close[i] / close[i - 1])
        else:
            out[i] = out[i - 1]
    return out


def nvi(close, volume):
    """Negative volume index: price changes counted only on falling volume."""
    return _volume_index(close, volume, on_lower_volume=True)


def pvi(close, volume):
    """Positive volume index: price changes counted only on rising volume."""
    return _volume_index(close, volume, on_lower_volume=False)


def pvo(volume, fast=12, slow=26, signal=9):
    """Percentage volume oscillator: PPO applied to volume."""
    return ppo(volume, fast, slow, signal)


def klinger_oscillator(high, low, close, volume, fast=34, slow=55, signal=13):
    """Klinger volume oscillator (signed-volume form).

    Volume is signed by the direction of the typical price, then the oscillator
    is the difference of a fast and a slow EMA of it.
    """
    tp = (_as_float_array(high) + _as_float_array(low) + _as_float_array(close)) / 3.0
    step = np.r_[np.nan, np.diff(tp)]
    signed = np.where(step >= 0, 1.0, -1.0) * _as_float_array(volume)
    signed = np.where(np.isnan(step), np.nan, signed)
    line = _ema_after_warmup(signed, int(fast)) - _ema_after_warmup(signed, int(slow))
    return line, _ema_after_warmup(line, int(signal))


def relative_volume(volume, window=20):
    """Volume relative to the mean of the previous ``window`` bars."""
    volume = _as_float_array(volume)
    n = len(volume)
    out = _nan_array(n)
    window = int(window)
    for i in range(window, n):
        avg = np.mean(volume[i - window : i])
        out[i] = volume[i] / avg if avg > 0 else np.nan
    return out


# ---------------------------------------------------------------------------
# IND-B6: price levels
# ---------------------------------------------------------------------------


def highest(series, window=20):
    return _rolling_max(series, int(window))


def lowest(series, window=20):
    return _rolling_min(series, int(window))


def midprice(high, low, window=14):
    window = int(window)
    return (_rolling_max(high, window) + _rolling_min(low, window)) / 2.0


def pivot_fibonacci(high, low, close):
    """Fibonacci pivots from the previous bar: PP +/- 0.382, 0.618, 1.0 x range."""
    high = shift_array(high, 1)
    low = shift_array(low, 1)
    close = shift_array(close, 1)
    pp = (high + low + close) / 3.0
    rng = high - low
    return (
        pp,
        pp + 0.382 * rng,
        pp + 0.618 * rng,
        pp + rng,
        pp - 0.382 * rng,
        pp - 0.618 * rng,
        pp - rng,
    )


def pivot_woodie(high, low, close):
    """Woodie pivots from the previous bar (close weighted double)."""
    high = shift_array(high, 1)
    low = shift_array(low, 1)
    close = shift_array(close, 1)
    pp = (high + low + 2.0 * close) / 4.0
    rng = high - low
    return pp, 2.0 * pp - low, pp + rng, 2.0 * pp - high, pp - rng


def pivot_demark(open_, high, low, close):
    """DeMark pivots from the previous bar; the weighting depends on its direction."""
    o = shift_array(open_, 1)
    h = shift_array(high, 1)
    lo = shift_array(low, 1)
    c = shift_array(close, 1)
    x = np.where(c < o, h + 2.0 * lo + c, np.where(c > o, 2.0 * h + lo + c, h + lo + 2.0 * c))
    return x / 4.0, x / 2.0 - lo, x / 2.0 - h


# ---------------------------------------------------------------------------
# IND-B7: candlestick patterns
# ---------------------------------------------------------------------------
#
# Each pattern returns 1.0 on a bar that completes it, 0.0 otherwise, and NaN
# while it does not yet have the bars it looks back over. Downstream logic
# treats NaN as false. Patterns are shape-only: they do not check the trend
# that precedes them, so pair a reversal pattern with a trend filter.


def _candle_parts(open_, high, low, close):
    o = _as_float_array(open_)
    h = _as_float_array(high)
    lo = _as_float_array(low)
    c = _as_float_array(close)
    return o, h, lo, c, np.abs(c - o), h - lo


def _flag(cond, lookback):
    out = np.asarray(cond, dtype=np.float64)
    out[: int(lookback)] = np.nan
    return out


def doji(open_, high, low, close, body_ratio=0.1):
    o, h, lo, c, body, rng = _candle_parts(open_, high, low, close)
    return _flag((rng > 0) & (body <= float(body_ratio) * rng), 0)


def hammer(open_, high, low, close):
    o, h, lo, c, body, rng = _candle_parts(open_, high, low, close)
    lower = np.minimum(o, c) - lo
    upper = h - np.maximum(o, c)
    return _flag((rng > 0) & (lower >= 0.6 * rng) & (upper <= 0.15 * rng), 0)


def shooting_star(open_, high, low, close):
    o, h, lo, c, body, rng = _candle_parts(open_, high, low, close)
    lower = np.minimum(o, c) - lo
    upper = h - np.maximum(o, c)
    return _flag((rng > 0) & (upper >= 0.6 * rng) & (lower <= 0.15 * rng), 0)


def _prev(a):
    return shift_array(a, 1)


def bullish_engulfing(open_, high, low, close):
    o, h, lo, c, body, rng = _candle_parts(open_, high, low, close)
    o1, c1 = _prev(o), _prev(c)
    with np.errstate(invalid="ignore"):
        cond = (c1 < o1) & (c > o) & (o <= c1) & (c >= o1) & (body > np.abs(c1 - o1))
    return _flag(cond, 1)


def bearish_engulfing(open_, high, low, close):
    o, h, lo, c, body, rng = _candle_parts(open_, high, low, close)
    o1, c1 = _prev(o), _prev(c)
    with np.errstate(invalid="ignore"):
        cond = (c1 > o1) & (c < o) & (o >= c1) & (c <= o1) & (body > np.abs(c1 - o1))
    return _flag(cond, 1)


def bullish_harami(open_, high, low, close):
    o, h, lo, c, body, rng = _candle_parts(open_, high, low, close)
    o1, c1 = _prev(o), _prev(c)
    with np.errstate(invalid="ignore"):
        cond = (c1 < o1) & (c > o) & (o >= c1) & (c <= o1) & (body < np.abs(c1 - o1))
    return _flag(cond, 1)


def bearish_harami(open_, high, low, close):
    o, h, lo, c, body, rng = _candle_parts(open_, high, low, close)
    o1, c1 = _prev(o), _prev(c)
    with np.errstate(invalid="ignore"):
        cond = (c1 > o1) & (c < o) & (o <= c1) & (c >= o1) & (body < np.abs(c1 - o1))
    return _flag(cond, 1)


def inside_bar(high, low):
    h = _as_float_array(high)
    lo = _as_float_array(low)
    with np.errstate(invalid="ignore"):
        cond = (h < _prev(h)) & (lo > _prev(lo))
    return _flag(cond, 1)


def outside_bar(high, low):
    h = _as_float_array(high)
    lo = _as_float_array(low)
    with np.errstate(invalid="ignore"):
        cond = (h > _prev(h)) & (lo < _prev(lo))
    return _flag(cond, 1)


def _three_in_a_row(open_, close, bullish):
    o = _as_float_array(open_)
    c = _as_float_array(close)
    n = len(c)
    out = np.zeros(n, dtype=np.float64)
    for i in range(2, n):
        ok = True
        for j in (i - 2, i - 1, i):
            if (c[j] <= o[j]) if bullish else (c[j] >= o[j]):
                ok = False
                break
        if ok:
            for j in (i - 1, i):
                lo_body = min(o[j - 1], c[j - 1])
                hi_body = max(o[j - 1], c[j - 1])
                moved = c[j] > c[j - 1] if bullish else c[j] < c[j - 1]
                if not (lo_body <= o[j] <= hi_body and moved):
                    ok = False
                    break
        out[i] = 1.0 if ok else 0.0
    return _flag(out, 2)


def three_white_soldiers(open_, close):
    return _three_in_a_row(open_, close, bullish=True)


def three_black_crows(open_, close):
    return _three_in_a_row(open_, close, bullish=False)


# ---------------------------------------------------------------------------
# IND-B8: statistics
# ---------------------------------------------------------------------------


def percent_rank(series, window=100):
    """Share (0..100) of the previous ``window`` values below the current one."""
    a = _as_float_array(series)
    n = len(a)
    out = _nan_array(n)
    window = int(window)
    for i in range(window, n):
        past = a[i - window : i]
        if np.isnan(past).any() or np.isnan(a[i]):
            continue
        out[i] = 100.0 * np.sum(past < a[i]) / window
    return out


def _rolling_moment(a, window, fn):
    a = _as_float_array(a)
    n = len(a)
    out = _nan_array(n)
    for i in range(window - 1, n):
        seg = a[i - window + 1 : i + 1]
        if np.isnan(seg).any():
            continue
        sd = seg.std()
        out[i] = fn(seg - seg.mean(), sd) if sd > 0 else 0.0
    return out


def rolling_skew(series, window=30):
    """Population skewness of the window (0 for a symmetric window)."""
    return _rolling_moment(series, int(window), lambda d, sd: np.mean(d**3) / sd**3)


def rolling_kurtosis(series, window=30):
    """Excess kurtosis of the window (0 for a normal distribution)."""
    return _rolling_moment(series, int(window), lambda d, sd: np.mean(d**4) / sd**4 - 3.0)


def r_squared(series, window=20):
    """R-squared of a rolling least-squares line: 1 = a perfectly straight trend."""
    a = _as_float_array(series)
    n = len(a)
    out = _nan_array(n)
    window = int(window)
    x = np.arange(window, dtype=np.float64)
    xc = x - x.mean()
    for i in range(window - 1, n):
        y = a[i - window + 1 : i + 1]
        yc = y - y.mean()
        syy = np.sum(yc**2)
        out[i] = (np.sum(xc * yc) ** 2) / (np.sum(xc**2) * syy) if syy > 0 else 0.0
    return out


def correlation(series, other, window=20):
    """Rolling Pearson correlation of two series (-1..1)."""
    a = _as_float_array(series)
    b = _as_float_array(other)
    n = len(a)
    out = _nan_array(n)
    window = int(window)
    for i in range(window - 1, n):
        x = a[i - window + 1 : i + 1]
        y = b[i - window + 1 : i + 1]
        xc = x - x.mean()
        yc = y - y.mean()
        denom = np.sqrt(np.sum(xc**2) * np.sum(yc**2))
        out[i] = np.sum(xc * yc) / denom if denom > 0 else 0.0
    return out


# aliases used by the rest of the codebase
bb = bollinger_bands
stochastic_oscillator = stochastic
vortex = vortex_indicator
chop = choppiness_index
ao = awesome_oscillator
fisher = fisher_transform
hv = historical_volatility


# ===========================================================================
# Indicator descriptor specs
# ===========================================================================
#
# Every implementation above gains a machine-readable spec. The registry
# (``strategy_dag/registry.py``) assembles its INDICATOR descriptors from
# ``INDICATOR_SPECS`` and never from a parallel list, which is what closes
# defect SB-04 (``wma`` and ``hma`` runnable but unselectable).
#
# Three invariants hold for every spec, and each is covered by a test:
#
#   1. ``runtime_ref`` resolves to a real callable in this module. It is
#      asserted at import time, so a typo fails loudly instead of advertising
#      a block that cannot run.
#   2. ``inputs`` are declared in the order the runtime callable accepts them
#      positionally, and there is exactly one input port per required
#      positional argument. The executor can therefore bind inputs by
#      position: ``fn(*inputs, **spec.runtime_kwargs(params))``.
#   3. ``outputs`` declare one port per distinct value the callable returns,
#      in return-tuple order. Multi-output indicators (``macd``,
#      ``bollinger_bands``, ``stochastic``, ``supertrend``, ``adx``,
#      ``vortex_indicator``, ``ichimoku_cloud``, ``donchian_channel``,
#      ``keltner_channels``, ``fibonacci_rolling``, ``pivot_standard``,
#      ``pivot_camarilla``) expose every output rather than one collapsed
#      series.
#
# Port type strings are the *values* of the canonical ``PortType`` enum in
# ``strategy_dag/schema.py``; they are kept as plain strings here so this
# module stays dependency-free and importable on its own.

MODULE_REF = "indicators_backend"

_PRICE = "PRICE_SERIES"
_SCALAR = "SCALAR_SERIES"
_BOOL = "BOOLEAN_SERIES"

#: Canonical port-type vocabulary (values of ``strategy_dag.schema.PortType``).
CANONICAL_PORT_TYPES = frozenset(
    {
        "OHLCV_FRAME",
        "PRICE_SERIES",
        "SCALAR_SERIES",
        "BOOLEAN_SERIES",
        "FEATURE_MATRIX",
        "PREDICTION",
        "SIGNAL",
        "TRADE_INTENT",
        "SCALAR",
    }
)

_INT = "INTEGER"
_NUM = "NUMBER"
_SELECT = "SELECT"

PARAM_TYPES = frozenset(
    {
        "NUMBER",
        "INTEGER",
        "TEXT",
        "SELECT",
        "MULTISELECT",
        "BOOLEAN",
        "DATE",
        "SYMBOL",
        "TIMEFRAME",
    }
)

# leakage_risk vocabulary
LEAKAGE_NONE = "NONE"
LEAKAGE_LOW = "LOW"
LEAKAGE_REVIEW_REQUIRED = "REVIEW_REQUIRED"

LEAKAGE_LEVELS = (LEAKAGE_NONE, LEAKAGE_LOW, LEAKAGE_REVIEW_REQUIRED)

# execution_semantics vocabulary
SEMANTICS_SERIES_MAP = "SERIES_MAP"
SEMANTICS_WINDOWED = "WINDOWED"
SEMANTICS_STATEFUL = "STATEFUL"
SEMANTICS_TERMINAL = "TERMINAL"

EXECUTION_SEMANTICS = (
    SEMANTICS_SERIES_MAP,
    SEMANTICS_WINDOWED,
    SEMANTICS_STATEFUL,
    SEMANTICS_TERMINAL,
)

PRICE_SOURCES = ("open", "high", "low", "close", "hl2", "hlc3", "ohlc4")


@dataclass(frozen=True)
class Port:
    """A single input or output port of an indicator block.

    ``leakage_risk`` is per-port rather than per-block because an indicator can
    have one forward-looking output among otherwise safe ones — Ichimoku's
    ``chikou`` is exactly that case.
    """

    name: str
    type: str
    required: bool = True
    variadic: bool = False
    description: str = ""
    leakage_risk: str = LEAKAGE_NONE

    def __post_init__(self) -> None:
        if self.type not in CANONICAL_PORT_TYPES:
            raise ValueError(
                f"Port '{self.name}' declares unknown port type '{self.type}'"
            )
        if self.leakage_risk not in LEAKAGE_LEVELS:
            raise ValueError(
                f"Port '{self.name}' declares unknown leakage_risk "
                f"'{self.leakage_risk}'"
            )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "name": self.name,
            "type": self.type,
            "required": self.required,
            "variadic": self.variadic,
            "description": self.description,
            "leakage_risk": self.leakage_risk,
        }


@dataclass(frozen=True)
class ParamSpec:
    """Declarative parameter contract, read by both the UI form generator and
    the backend validator, so a form can never offer a value the backend
    rejects and the backend never depends on the form having checked.

    ``forward_to_runtime`` is False for parameters the runtime callable does
    not accept as a keyword argument (``source`` selects which upstream series
    is wired in; it is resolved by the compiler, not by the indicator).
    """

    key: str
    label: str
    type: str
    required: bool = True
    default: Any = None
    min: Optional[float] = None
    max: Optional[float] = None
    step: Optional[float] = None
    options: Optional[Tuple[Any, ...]] = None
    unit: Optional[str] = None
    example: Any = None
    help: str = ""
    depends_on: Tuple[str, ...] = ()
    affects_warmup: bool = False
    forward_to_runtime: bool = True

    def __post_init__(self) -> None:
        if self.type not in PARAM_TYPES:
            raise ValueError(f"Param '{self.key}' declares unknown type '{self.type}'")
        if self.type in ("SELECT", "MULTISELECT") and not self.options:
            raise ValueError(f"Param '{self.key}' is {self.type} but declares no options")
        if self.min is not None and self.max is not None and self.min > self.max:
            raise ValueError(f"Param '{self.key}' has min > max")

    def to_dict(self) -> Dict[str, Any]:
        return {
            "key": self.key,
            "label": self.label,
            "type": self.type,
            "required": self.required,
            "default": self.default,
            "min": self.min,
            "max": self.max,
            "step": self.step,
            "options": list(self.options) if self.options else None,
            "unit": self.unit,
            "example": self.example,
            "help": self.help,
            "depends_on": list(self.depends_on),
            "affects_warmup": self.affects_warmup,
        }


@dataclass(frozen=True)
class IndicatorSpec:
    """Machine-readable descriptor for one indicator implementation."""

    block_id: str
    display_name: str
    runtime_ref: str
    inputs: Tuple[Port, ...]
    outputs: Tuple[Port, ...]
    params: Tuple[ParamSpec, ...]
    warmup_fn: Callable[[Dict[str, Any]], int]
    description: str = ""
    execution_semantics: str = SEMANTICS_WINDOWED
    validate: Optional[Callable[[Dict[str, Any]], List[Dict[str, Any]]]] = None
    version: str = "1.0.0"

    def __post_init__(self) -> None:
        if self.execution_semantics not in EXECUTION_SEMANTICS:
            raise ValueError(
                f"Indicator '{self.block_id}' declares unknown execution_semantics "
                f"'{self.execution_semantics}'"
            )
        if not self.outputs:
            raise ValueError(f"Indicator '{self.block_id}' declares no output ports")
        _reject_duplicates(self.block_id, "input", [p.name for p in self.inputs])
        _reject_duplicates(self.block_id, "output", [p.name for p in self.outputs])
        _reject_duplicates(self.block_id, "param", [p.key for p in self.params])

    # -- derived views ---------------------------------------------------
    @property
    def leakage_risk(self) -> str:
        """Block-level leakage risk: the strongest risk any output carries."""
        return max(
            (p.leakage_risk for p in self.outputs),
            key=LEAKAGE_LEVELS.index,
            default=LEAKAGE_NONE,
        )

    @property
    def leaky_outputs(self) -> Tuple[str, ...]:
        return tuple(
            p.name for p in self.outputs if p.leakage_risk == LEAKAGE_REVIEW_REQUIRED
        )

    def input_port(self, name: str) -> Optional[Port]:
        return next((p for p in self.inputs if p.name == name), None)

    def output_port(self, name: str) -> Optional[Port]:
        return next((p for p in self.outputs if p.name == name), None)

    def param(self, key: str) -> Optional[ParamSpec]:
        return next((p for p in self.params if p.key == key), None)

    def defaults(self) -> Dict[str, Any]:
        return {p.key: p.default for p in self.params if p.default is not None}

    def runtime_kwargs(self, params: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Params the runtime callable actually accepts, defaults filled in."""
        supplied = dict(params or {})
        resolved: Dict[str, Any] = {}
        for spec in self.params:
            if not spec.forward_to_runtime:
                continue
            if spec.key in supplied:
                resolved[spec.key] = supplied[spec.key]
            elif spec.default is not None:
                resolved[spec.key] = spec.default
        return resolved

    def resolve_runtime(self) -> Callable[..., Any]:
        return _resolve_runtime_ref(self.runtime_ref)

    def warmup(self, params: Optional[Dict[str, Any]] = None) -> int:
        return int(self.warmup_fn(dict(params or {})))

    def to_dict(self) -> Dict[str, Any]:
        return {
            "block_id": self.block_id,
            "display_name": self.display_name,
            "category": "INDICATOR",
            "description": self.description,
            "runtime_ref": self.runtime_ref,
            "inputs": [p.to_dict() for p in self.inputs],
            "outputs": [p.to_dict() for p in self.outputs],
            "params": [p.to_dict() for p in self.params],
            "execution_semantics": self.execution_semantics,
            "leakage_risk": self.leakage_risk,
            "version": self.version,
        }


def _reject_duplicates(block_id: str, kind: str, names: Sequence[str]) -> None:
    seen = set()
    for name in names:
        if name in seen:
            raise ValueError(
                f"Indicator '{block_id}' declares duplicate {kind} '{name}'"
            )
        seen.add(name)


def _resolve_runtime_ref(runtime_ref: str) -> Callable[..., Any]:
    """Resolve ``"indicators_backend.ema"`` to the callable in this module."""
    module_name, _, attr = runtime_ref.rpartition(".")
    if module_name != MODULE_REF:
        raise ValueError(
            f"runtime_ref '{runtime_ref}' does not belong to '{MODULE_REF}'"
        )
    fn = globals().get(attr)
    if not callable(fn):
        raise ValueError(f"runtime_ref '{runtime_ref}' does not resolve to a callable")
    return fn


def resolve_indicator_runtime_ref(runtime_ref: str) -> Callable[..., Any]:
    """Public resolver: ``"indicators_backend.ema"`` -> the callable in this module.

    The INDICATOR counterpart of ``feature_engineering.resolve_feature_runtime``,
    ``ml_models.resolve_model_runtime`` and
    ``strategy_dag.block_specs.resolve_block_runtime``: every family resolves a
    ``runtime_ref`` through the module that owns its implementations, so
    ``registry.build_registry()`` never has to know how a reference is addressed.

    Raises ``ValueError`` naming the offending reference, which is what lets registry
    assembly fail startup rather than advertising a block it cannot run (Requirements
    4.7, 4.8).
    """
    return _resolve_runtime_ref(runtime_ref)


# --- parameter helpers -----------------------------------------------------


def _int_param(params: Dict[str, Any], key: str, default: int) -> int:
    try:
        return int(params.get(key, default))
    except (TypeError, ValueError):
        return int(default)


def _float_param(params: Dict[str, Any], key: str, default: float) -> float:
    try:
        return float(params.get(key, default))
    except (TypeError, ValueError):
        return float(default)


def _window_param(
    default: int,
    key: str = "window",
    label: str = "Period",
    minimum: int = 2,
    maximum: int = 1000,
    help_text: str = "Number of closed bars in the rolling window.",
) -> ParamSpec:
    return ParamSpec(
        key=key,
        label=label,
        type=_INT,
        required=True,
        default=default,
        min=minimum,
        max=maximum,
        step=1,
        unit="bars",
        example=default,
        help=help_text,
        affects_warmup=True,
    )


def _source_param() -> ParamSpec:
    return ParamSpec(
        key="source",
        label="Price source",
        type=_SELECT,
        required=True,
        default="close",
        options=PRICE_SOURCES,
        example="close",
        help="Which price series the indicator reads when an OHLCV frame is wired in.",
        forward_to_runtime=False,
    )


def _multiplier_param(default: float, label: str = "ATR multiplier") -> ParamSpec:
    return ParamSpec(
        key="multiplier",
        label=label,
        type=_NUM,
        required=True,
        default=default,
        min=0.1,
        max=10.0,
        step=0.1,
        example=default,
        help="Band width as a multiple of ATR.",
    )


# --- warmup helpers --------------------------------------------------------


def _warmup_window(default: int, key: str = "window", factor: int = 1, extra: int = 0):
    def warmup_fn(params: Dict[str, Any]) -> int:
        return max(1, factor * _int_param(params, key, default) + extra)

    return warmup_fn


def _warmup_constant(bars: int):
    def warmup_fn(_params: Dict[str, Any]) -> int:
        return max(1, int(bars))

    return warmup_fn


def _warmup_macd(params: Dict[str, Any]) -> int:
    return max(1, _int_param(params, "slow", 26) + _int_param(params, "signal", 9))


def _warmup_stochastic(params: Dict[str, Any]) -> int:
    return max(
        1, _int_param(params, "k_window", 14) + _int_param(params, "d_window", 3)
    )


def _warmup_awesome_oscillator(params: Dict[str, Any]) -> int:
    return max(_int_param(params, "fast_w", 5), _int_param(params, "slow_w", 34))


def _warmup_hma(params: Dict[str, Any]) -> int:
    window = _int_param(params, "window", 14)
    return max(1, window + int(math.isqrt(max(1, window))))


def _warmup_ichimoku(params: Dict[str, Any]) -> int:
    tenkan = _int_param(params, "tenkan", 9)
    kijun = _int_param(params, "kijun", 26)
    senkou_b = _int_param(params, "senkou_b", 52)
    return max(tenkan, kijun, senkou_b) + kijun


# --- cross-field validation hooks -----------------------------------------


def _issue(
    code: str,
    field_name: str,
    message: str,
    expected: Any,
    actual: Any,
    fix_hint: str,
) -> Dict[str, Any]:
    return {
        "code": code,
        "severity": "ERROR",
        "field": field_name,
        "message": message,
        "expected": expected,
        "actual": actual,
        "fix_hint": fix_hint,
    }


def _validate_macd(params: Dict[str, Any]) -> List[Dict[str, Any]]:
    fast = _int_param(params, "fast", 12)
    slow = _int_param(params, "slow", 26)
    if fast >= slow:
        return [
            _issue(
                "PARAM_CROSS_FIELD_INVALID",
                "fast",
                "MACD needs a fast period shorter than its slow period.",
                expected=f"fast < slow (slow = {slow})",
                actual=f"fast = {fast}",
                fix_hint=f"Set fast below {slow}, for example 12 with slow 26.",
            )
        ]
    return []


def _validate_awesome_oscillator(params: Dict[str, Any]) -> List[Dict[str, Any]]:
    fast = _int_param(params, "fast_w", 5)
    slow = _int_param(params, "slow_w", 34)
    if fast >= slow:
        return [
            _issue(
                "PARAM_CROSS_FIELD_INVALID",
                "fast_w",
                "The awesome oscillator needs a fast period shorter than its slow "
                "period.",
                expected=f"fast_w < slow_w (slow_w = {slow})",
                actual=f"fast_w = {fast}",
                fix_hint=f"Set fast_w below {slow}, for example 5 with slow_w 34.",
            )
        ]
    return []


def _validate_psar(params: Dict[str, Any]) -> List[Dict[str, Any]]:
    step = _float_param(params, "step", 0.02)
    max_step = _float_param(params, "max_step", 0.2)
    if step > max_step:
        return [
            _issue(
                "PARAM_CROSS_FIELD_INVALID",
                "step",
                "The parabolic SAR acceleration step cannot exceed its maximum.",
                expected=f"step <= max_step (max_step = {max_step})",
                actual=f"step = {step}",
                fix_hint=f"Lower step to at most {max_step}, for example 0.02.",
            )
        ]
    return []


def _warmup_kama(params: Dict[str, Any]) -> int:
    return max(1, _int_param(params, "window", 10) + 3 * _int_param(params, "slow", 30))


def _validate_kama(params: Dict[str, Any]) -> List[Dict[str, Any]]:
    fast = _int_param(params, "fast", 2)
    slow = _int_param(params, "slow", 30)
    if fast >= slow:
        return [
            _issue(
                "PARAM_CROSS_FIELD_INVALID",
                "fast",
                "KAMA needs a fast period shorter than its slow period.",
                expected=f"fast < slow (slow = {slow})",
                actual=f"fast = {fast}",
                fix_hint=f"Set fast below {slow}, for example 2 with slow 30.",
            )
        ]
    return []


def _order_issue(params, keys, defaults, label):
    values = [_int_param(params, k, d) for k, d in zip(keys, defaults)]
    if all(a < b for a, b in zip(values, values[1:])):
        return []
    order = " < ".join(keys)
    return [
        _issue(
            "PARAM_CROSS_FIELD_INVALID",
            keys[0],
            f"{label} needs its periods in increasing order ({order}).",
            expected=order,
            actual=", ".join(f"{k} = {v}" for k, v in zip(keys, values)),
            fix_hint="Use for example " + ", ".join(
                f"{k} {d}" for k, d in zip(keys, defaults)
            ) + ".",
        )
    ]


def _validate_fast_slow(params: Dict[str, Any]) -> List[Dict[str, Any]]:
    return _order_issue(params, ("fast", "slow"), (12, 26), "This oscillator")


def _validate_ultimate(params: Dict[str, Any]) -> List[Dict[str, Any]]:
    return _order_issue(
        params, ("fast", "mid", "slow"), (7, 14, 28), "The ultimate oscillator"
    )


def _warmup_stoch_rsi(params: Dict[str, Any]) -> int:
    return (
        3 * _int_param(params, "rsi_window", 14)
        + _int_param(params, "stoch_window", 14)
        + _int_param(params, "k_smooth", 3)
        + _int_param(params, "d_smooth", 3)
    )


def _warmup_ppo(params: Dict[str, Any]) -> int:
    return 3 * _int_param(params, "slow", 26) + 3 * _int_param(params, "signal", 9)


def _warmup_apo(params: Dict[str, Any]) -> int:
    return 3 * _int_param(params, "slow", 26)


def _warmup_tsi(params: Dict[str, Any]) -> int:
    return 1 + 3 * (
        _int_param(params, "long", 25)
        + _int_param(params, "short", 13)
        + _int_param(params, "signal", 13)
    )


def _warmup_ultimate(params: Dict[str, Any]) -> int:
    return 1 + _int_param(params, "slow", 28)


def _warmup_kst(params: Dict[str, Any]) -> int:
    return 30 + 15 + _int_param(params, "signal", 9)


def _warmup_coppock(params: Dict[str, Any]) -> int:
    return max(_int_param(params, "long_roc", 14), _int_param(params, "short_roc", 11)) + (
        _int_param(params, "wma_window", 10)
    )


def _warmup_connors(params: Dict[str, Any]) -> int:
    return max(
        3 * _int_param(params, "rsi_window", 3) + 1,
        3 * _int_param(params, "streak_window", 2) + 1,
        _int_param(params, "rank_window", 100) + 2,
    )


def _warmup_smi(params: Dict[str, Any]) -> int:
    return _int_param(params, "k_window", 10) + 3 * (
        2 * _int_param(params, "d_window", 3) + _int_param(params, "signal", 10)
    )


def _periods_per_year_param() -> ParamSpec:
    return ParamSpec(
        key="periods_per_year",
        label="Periods per year",
        type=_INT,
        default=252,
        min=1,
        max=525600,
        step=1,
        unit="bars/year",
        example=365,
        help="Annualisation factor for the timeframe: 252 for daily equities, "
        "365 for daily crypto, 35040 for 15m crypto.",
    )


def _num_std_param() -> ParamSpec:
    return ParamSpec(
        key="num_std",
        label="Standard deviations",
        type=_NUM,
        required=True,
        default=2.0,
        min=0.1,
        max=10.0,
        step=0.1,
        example=2.0,
        help="Band distance from the middle band, in standard deviations.",
    )


def _warmup_stc(params: Dict[str, Any]) -> int:
    return 3 * _int_param(params, "slow", 50) + 4 * _int_param(params, "cycle", 10)


def _validate_stc(params: Dict[str, Any]) -> List[Dict[str, Any]]:
    return _order_issue(params, ("fast", "slow"), (23, 50), "The Schaff trend cycle")


def _warmup_chaikin_volatility(params: Dict[str, Any]) -> int:
    return 3 * _int_param(params, "ema_window", 10) + _int_param(params, "roc_window", 10)


def _warmup_mass_index(params: Dict[str, Any]) -> int:
    return 2 * _int_param(params, "ema_window", 9) + _int_param(params, "sum_window", 25)


def _validate_fast_slow_volume(params: Dict[str, Any]) -> List[Dict[str, Any]]:
    return _order_issue(params, ("fast", "slow"), (3, 10), "The Chaikin oscillator")


def _validate_klinger(params: Dict[str, Any]) -> List[Dict[str, Any]]:
    return _order_issue(params, ("fast", "slow"), (34, 55), "The Klinger oscillator")


def _warmup_chaikin_oscillator(params: Dict[str, Any]) -> int:
    return 3 * _int_param(params, "slow", 10)


def _warmup_klinger(params: Dict[str, Any]) -> int:
    return 1 + 3 * (_int_param(params, "slow", 55) + _int_param(params, "signal", 13))


def _level_ports(names: Sequence[str], what: str) -> Tuple[Port, ...]:
    return tuple(Port(n, _PRICE, description=f"{what} {n.upper()}.") for n in names)


def _ohlc_inputs() -> Tuple[Port, ...]:
    return (Port("open", _PRICE, description="Open price series."),) + _hlc_inputs()


def _oc_inputs() -> Tuple[Port, ...]:
    return (
        Port("open", _PRICE, description="Open price series."),
        Port("close", _PRICE, description="Close price series."),
    )


def _pattern_output(what: str) -> Tuple[Port, ...]:
    return (
        Port(
            "value",
            _BOOL,
            description=f"True on a bar that completes {what}; undefined during warmup.",
        ),
    )


def _pattern_spec(
    block_id: str,
    display_name: str,
    inputs: Tuple[Port, ...],
    bars: int,
    description: str,
) -> IndicatorSpec:
    return IndicatorSpec(
        block_id=block_id,
        display_name=display_name,
        runtime_ref=f"{MODULE_REF}.{block_id}",
        inputs=inputs,
        outputs=_pattern_output(f"a {display_name.lower()} pattern"),
        params=(),
        warmup_fn=_warmup_constant(bars),
        description=description,
    )


# --- the specs -------------------------------------------------------------


def _series_input(description: str = "Price series to smooth.") -> Tuple[Port, ...]:
    return (Port("series", _PRICE, description=description),)


def _hlc_inputs() -> Tuple[Port, ...]:
    return (
        Port("high", _PRICE, description="High price series."),
        Port("low", _PRICE, description="Low price series."),
        Port("close", _PRICE, description="Close price series."),
    )


def _hl_inputs() -> Tuple[Port, ...]:
    return (
        Port("high", _PRICE, description="High price series."),
        Port("low", _PRICE, description="Low price series."),
    )


def _value_output(description: str, port_type: str = _SCALAR) -> Tuple[Port, ...]:
    return (Port("value", port_type, description=description),)


def _volume_port() -> Port:
    return Port("volume", _SCALAR, description="Volume series.")


def _moving_average_spec(
    block_id: str,
    display_name: str,
    default_window: int,
    warmup_fn: Callable[[Dict[str, Any]], int],
    description: str,
    semantics: str = SEMANTICS_WINDOWED,
) -> IndicatorSpec:
    return IndicatorSpec(
        block_id=block_id,
        display_name=display_name,
        runtime_ref=f"{MODULE_REF}.{block_id}",
        inputs=_series_input(),
        outputs=_value_output(f"{display_name} of the input series."),
        params=(_window_param(default_window), _source_param()),
        warmup_fn=warmup_fn,
        description=description,
        execution_semantics=semantics,
    )


#: Ordered descriptor set. ``AVAILABLE_INDICATORS`` is derived from it, so the
#: two can never diverge.
INDICATOR_SPECS: Tuple[IndicatorSpec, ...] = (
    _moving_average_spec(
        "sma",
        "Simple Moving Average",
        20,
        _warmup_window(20),
        "Unweighted mean of the last N closed bars.",
    ),
    _moving_average_spec(
        "ema",
        "Exponential Moving Average",
        14,
        # 3x the window: an EMA is recursive and needs roughly three spans to
        # converge from its seeded value.
        _warmup_window(14, factor=3),
        "Exponentially weighted moving average, seeded with an SMA.",
        semantics=SEMANTICS_STATEFUL,
    ),
    _moving_average_spec(
        "wma",
        "Weighted Moving Average",
        9,
        _warmup_window(9),
        "Linearly weighted moving average; the newest bar carries the most weight.",
    ),
    _moving_average_spec(
        "hma",
        "Hull Moving Average",
        14,
        _warmup_hma,
        "Hull moving average: a WMA of two nested WMAs, smoother and less laggy.",
    ),
    IndicatorSpec(
        block_id="rsi",
        display_name="Relative Strength Index",
        runtime_ref=f"{MODULE_REF}.rsi",
        inputs=_series_input("Price series to measure."),
        outputs=_value_output("Relative strength index, bounded 0..100."),
        params=(_window_param(14, minimum=2, maximum=500),),
        warmup_fn=_warmup_window(14, extra=1),
        description="Momentum oscillator bounded 0..100; classic overbought/oversold.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="macd",
        display_name="MACD",
        runtime_ref=f"{MODULE_REF}.macd",
        inputs=_series_input("Price series to measure."),
        outputs=(
            Port("macd", _SCALAR, description="Fast EMA minus slow EMA."),
            Port("signal", _SCALAR, description="EMA of the MACD line."),
            Port("histogram", _SCALAR, description="MACD line minus signal line."),
        ),
        params=(
            ParamSpec(
                key="fast",
                label="Fast period",
                type=_INT,
                default=12,
                min=2,
                max=200,
                step=1,
                unit="bars",
                example=12,
                help="Span of the fast EMA. Must be shorter than the slow period.",
                affects_warmup=True,
            ),
            ParamSpec(
                key="slow",
                label="Slow period",
                type=_INT,
                default=26,
                min=3,
                max=500,
                step=1,
                unit="bars",
                example=26,
                help="Span of the slow EMA. Must be longer than the fast period.",
                depends_on=("fast",),
                affects_warmup=True,
            ),
            ParamSpec(
                key="signal",
                label="Signal period",
                type=_INT,
                default=9,
                min=2,
                max=100,
                step=1,
                unit="bars",
                example=9,
                help="Span of the EMA applied to the MACD line.",
                affects_warmup=True,
            ),
        ),
        warmup_fn=_warmup_macd,
        description="Moving average convergence/divergence with all three outputs.",
        execution_semantics=SEMANTICS_STATEFUL,
        validate=_validate_macd,
    ),
    IndicatorSpec(
        block_id="atr",
        display_name="Average True Range",
        runtime_ref=f"{MODULE_REF}.atr",
        inputs=_hlc_inputs(),
        outputs=_value_output("Average true range in quote-price units."),
        params=(_window_param(14, minimum=2, maximum=500),),
        warmup_fn=_warmup_window(14, extra=1),
        description="Volatility measure: smoothed true range over N bars.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="bollinger_bands",
        display_name="Bollinger Bands",
        runtime_ref=f"{MODULE_REF}.bollinger_bands",
        inputs=_series_input("Price series to band."),
        # Declaration order matches the return tuple:
        # (mid, lower, upper, bandwidth, percent_b)
        outputs=(
            Port("middle", _PRICE, description="Centre line (SMA of the window)."),
            Port("lower", _PRICE, description="Middle minus N standard deviations."),
            Port("upper", _PRICE, description="Middle plus N standard deviations."),
            Port(
                "bandwidth",
                _SCALAR,
                description="Band width normalised by the centre line.",
            ),
            Port(
                "percent_b",
                _SCALAR,
                description="Where price sits inside the band, 0 at lower, 1 at upper.",
            ),
        ),
        params=(
            _window_param(20, minimum=2, maximum=1000),
            ParamSpec(
                key="num_std",
                label="Standard deviations",
                type=_NUM,
                default=2.0,
                min=0.1,
                max=5.0,
                step=0.1,
                example=2.0,
                help="Band distance from the centre line, in standard deviations.",
            ),
        ),
        warmup_fn=_warmup_window(20),
        description="Volatility bands around a moving average.",
    ),
    IndicatorSpec(
        block_id="stochastic",
        display_name="Stochastic Oscillator",
        runtime_ref=f"{MODULE_REF}.stochastic",
        inputs=_hlc_inputs(),
        outputs=(
            Port("k", _SCALAR, description="%K line, bounded 0..100."),
            Port("d", _SCALAR, description="%D line: SMA of %K."),
        ),
        params=(
            _window_param(
                14,
                key="k_window",
                label="%K period",
                minimum=1,
                maximum=500,
                help_text="Lookback for the raw %K line.",
            ),
            _window_param(
                3,
                key="d_window",
                label="%D smoothing",
                minimum=1,
                maximum=100,
                help_text="SMA length applied to %K to produce %D.",
            ),
        ),
        warmup_fn=_warmup_stochastic,
        description="Where the close sits within its recent high/low range.",
    ),
    IndicatorSpec(
        block_id="cci",
        display_name="Commodity Channel Index",
        runtime_ref=f"{MODULE_REF}.cci",
        inputs=_hlc_inputs(),
        outputs=_value_output("Commodity channel index, unbounded around zero."),
        params=(_window_param(20, minimum=2, maximum=500),),
        warmup_fn=_warmup_window(20, extra=1),
        description="Deviation of typical price from its mean, scaled by mean deviation.",
    ),
    IndicatorSpec(
        block_id="williams_r",
        display_name="Williams %R",
        runtime_ref=f"{MODULE_REF}.williams_r",
        inputs=_hlc_inputs(),
        outputs=_value_output("Williams %R, bounded -100..0."),
        params=(_window_param(14, minimum=2, maximum=500),),
        warmup_fn=_warmup_window(14, extra=1),
        description="Inverted stochastic: distance of the close below the range high.",
    ),
    IndicatorSpec(
        block_id="obv",
        display_name="On-Balance Volume",
        runtime_ref=f"{MODULE_REF}.obv",
        inputs=(
            Port("close", _PRICE, description="Close price series."),
            _volume_port(),
        ),
        outputs=_value_output("Cumulative signed volume."),
        params=(),
        warmup_fn=_warmup_constant(2),
        description="Running total of volume signed by the direction of the close.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="mfi",
        display_name="Money Flow Index",
        runtime_ref=f"{MODULE_REF}.mfi",
        inputs=_hlc_inputs() + (_volume_port(),),
        outputs=_value_output("Money flow index, bounded 0..100."),
        params=(_window_param(14, minimum=2, maximum=500),),
        warmup_fn=_warmup_window(14, extra=1),
        description="Volume-weighted RSI over typical price.",
    ),
    IndicatorSpec(
        block_id="adx",
        display_name="Average Directional Index",
        runtime_ref=f"{MODULE_REF}.adx",
        inputs=_hlc_inputs(),
        # Declaration order matches the return tuple: (adx, +DI, -DI)
        outputs=(
            Port("adx", _SCALAR, description="Trend strength, bounded 0..100."),
            Port("plus_di", _SCALAR, description="Positive directional indicator."),
            Port("minus_di", _SCALAR, description="Negative directional indicator."),
        ),
        params=(_window_param(14, minimum=2, maximum=500),),
        warmup_fn=_warmup_window(14, extra=1),
        description="Trend strength plus both directional indicators.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="supertrend",
        display_name="SuperTrend",
        runtime_ref=f"{MODULE_REF}.supertrend",
        inputs=_hlc_inputs(),
        outputs=(
            Port("trend", _SCALAR, description="Active SuperTrend stop level."),
            # The runtime emits +1.0 / -1.0, not a truth series, so this is a
            # SCALAR_SERIES. Compare it (`direction > 0`) to get a boolean.
            Port(
                "direction",
                _SCALAR,
                description="Trend direction: +1 while long, -1 while short.",
            ),
        ),
        params=(
            _window_param(10, minimum=2, maximum=500),
            _multiplier_param(3.0),
        ),
        warmup_fn=_warmup_window(10),
        description="ATR-banded trailing stop with its direction flag.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="trix",
        display_name="TRIX",
        runtime_ref=f"{MODULE_REF}.trix",
        inputs=_series_input("Price series to measure."),
        outputs=_value_output("Rate of change of a triple-smoothed EMA, in percent."),
        params=(_window_param(15, minimum=2, maximum=500),),
        warmup_fn=_warmup_window(15, factor=3, extra=1),
        description="Percent rate of change of a triple exponential average.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="vortex_indicator",
        display_name="Vortex Indicator",
        runtime_ref=f"{MODULE_REF}.vortex_indicator",
        inputs=_hlc_inputs(),
        outputs=(
            Port("vi_plus", _SCALAR, description="Upward vortex movement, VI+."),
            Port("vi_minus", _SCALAR, description="Downward vortex movement, VI-."),
        ),
        params=(_window_param(14, minimum=2, maximum=500),),
        warmup_fn=_warmup_window(14, extra=1),
        description="Directional trend measure from the two vortex movements.",
    ),
    IndicatorSpec(
        block_id="choppiness_index",
        display_name="Choppiness Index",
        runtime_ref=f"{MODULE_REF}.choppiness_index",
        inputs=_hlc_inputs(),
        outputs=_value_output("Choppiness index, bounded roughly 0..100."),
        params=(_window_param(14, minimum=2, maximum=500),),
        # ATR smoothing plus the rolling sum over the same window.
        warmup_fn=_warmup_window(14, factor=2),
        description="How much the market is ranging rather than trending.",
    ),
    IndicatorSpec(
        block_id="awesome_oscillator",
        display_name="Awesome Oscillator",
        runtime_ref=f"{MODULE_REF}.awesome_oscillator",
        inputs=_hl_inputs(),
        outputs=_value_output("Fast median SMA minus slow median SMA."),
        params=(
            _window_param(
                5,
                key="fast_w",
                label="Fast period",
                minimum=2,
                maximum=200,
                help_text="Fast SMA length over the median price.",
            ),
            _window_param(
                34,
                key="slow_w",
                label="Slow period",
                minimum=3,
                maximum=500,
                help_text="Slow SMA length over the median price.",
            ),
        ),
        warmup_fn=_warmup_awesome_oscillator,
        description="Momentum as the gap between two SMAs of the median price.",
        validate=_validate_awesome_oscillator,
    ),
    IndicatorSpec(
        block_id="fisher_transform",
        display_name="Fisher Transform",
        runtime_ref=f"{MODULE_REF}.fisher_transform",
        inputs=_hl_inputs(),
        outputs=_value_output("Gaussian-shaped transform of the normalised range."),
        params=(_window_param(10, minimum=2, maximum=500),),
        warmup_fn=_warmup_window(10),
        description="Sharpens turning points by normalising price into a Gaussian.",
    ),
    IndicatorSpec(
        block_id="rolling_z_score",
        display_name="Rolling Z-Score",
        runtime_ref=f"{MODULE_REF}.rolling_z_score",
        inputs=_series_input("Price series to standardise."),
        outputs=_value_output("Standard deviations from the rolling mean."),
        params=(_window_param(20, minimum=2, maximum=1000),),
        warmup_fn=_warmup_window(20),
        description="Distance from the rolling mean in rolling standard deviations.",
    ),
    IndicatorSpec(
        block_id="historical_volatility",
        display_name="Historical Volatility",
        runtime_ref=f"{MODULE_REF}.historical_volatility",
        inputs=_series_input("Price series to measure."),
        outputs=_value_output("Annualised standard deviation of log returns."),
        params=(
            _window_param(20, minimum=2, maximum=1000),
            ParamSpec(
                key="periods_per_year",
                label="Periods per year",
                type=_INT,
                default=252,
                min=1,
                max=525600,
                step=1,
                unit="bars/year",
                example=365,
                help="Annualisation factor for the timeframe: 252 for daily equities, "
                "365 for daily crypto, 35040 for 15m crypto.",
            ),
        ),
        warmup_fn=_warmup_window(20, extra=1),
        description="Annualised realised volatility of log returns.",
    ),
    IndicatorSpec(
        block_id="rolling_vwap",
        display_name="Rolling VWAP",
        runtime_ref=f"{MODULE_REF}.rolling_vwap",
        inputs=_hlc_inputs() + (_volume_port(),),
        outputs=_value_output("Volume-weighted average typical price.", _PRICE),
        params=(_window_param(20, minimum=2, maximum=1000),),
        warmup_fn=_warmup_window(20),
        description="Volume-weighted average price over a rolling window.",
    ),
    IndicatorSpec(
        block_id="momentum",
        display_name="Momentum",
        runtime_ref=f"{MODULE_REF}.momentum",
        inputs=_series_input("Price series to measure."),
        outputs=_value_output("Price change over N bars, in quote-price units."),
        params=(_window_param(10, minimum=1, maximum=1000),),
        warmup_fn=_warmup_window(10, extra=1),
        description="Absolute price change over the last N bars.",
    ),
    IndicatorSpec(
        block_id="roc",
        display_name="Rate of Change",
        runtime_ref=f"{MODULE_REF}.roc",
        inputs=_series_input("Price series to measure."),
        outputs=_value_output("Percent price change over N bars."),
        params=(_window_param(10, minimum=1, maximum=1000),),
        warmup_fn=_warmup_window(10, extra=1),
        description="Percent price change over the last N bars.",
    ),
    IndicatorSpec(
        block_id="donchian_channel",
        display_name="Donchian Channel",
        runtime_ref=f"{MODULE_REF}.donchian_channel",
        inputs=_hl_inputs(),
        # Declaration order matches the return tuple: (upper, lower, mid)
        outputs=(
            Port("upper", _PRICE, description="Highest high over the window."),
            Port("lower", _PRICE, description="Lowest low over the window."),
            Port("middle", _PRICE, description="Midpoint of the channel."),
        ),
        params=(_window_param(20, minimum=2, maximum=1000),),
        warmup_fn=_warmup_window(20),
        description="Highest high and lowest low over N bars, plus the midpoint.",
    ),
    IndicatorSpec(
        block_id="keltner_channels",
        display_name="Keltner Channels",
        runtime_ref=f"{MODULE_REF}.keltner_channels",
        inputs=_hlc_inputs(),
        # Declaration order matches the return tuple: (mid, upper, lower)
        outputs=(
            Port("middle", _PRICE, description="EMA centre line."),
            Port("upper", _PRICE, description="Centre line plus N x ATR."),
            Port("lower", _PRICE, description="Centre line minus N x ATR."),
        ),
        params=(
            _window_param(20, minimum=2, maximum=1000),
            _multiplier_param(2.0),
        ),
        warmup_fn=_warmup_window(20),
        description="ATR-based envelope around an EMA.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="ichimoku_cloud",
        display_name="Ichimoku Cloud",
        runtime_ref=f"{MODULE_REF}.ichimoku_cloud",
        inputs=_hlc_inputs(),
        # Declaration order matches the return tuple:
        # (tenkan, kijun, senkou_a, senkou_b, chikou)
        outputs=(
            Port("tenkan", _PRICE, description="Conversion line."),
            Port("kijun", _PRICE, description="Base line."),
            Port("senkou_a", _PRICE, description="Leading span A, plotted ahead."),
            Port("senkou_b", _PRICE, description="Leading span B, plotted ahead."),
            # The lagging span read at bar t encodes bar t+kijun. It is fine on a
            # chart and a leak in a model, so it is flagged for the leakage stage
            # to reject when it reaches FEATURE_ENGINEERING or ML_DL.
            Port(
                "chikou",
                _PRICE,
                description="Lagging span: the close shifted forward by the base "
                "period. Reading it at bar t exposes bar t+kijun, so it must not "
                "feed a feature or a model.",
                leakage_risk=LEAKAGE_REVIEW_REQUIRED,
            ),
        ),
        params=(
            _window_param(
                9,
                key="tenkan",
                label="Conversion period",
                minimum=1,
                maximum=200,
                help_text="Lookback for the conversion line (Tenkan-sen).",
            ),
            _window_param(
                26,
                key="kijun",
                label="Base period",
                minimum=1,
                maximum=400,
                help_text="Lookback for the base line (Kijun-sen); also the span shift.",
            ),
            _window_param(
                52,
                key="senkou_b",
                label="Leading span B period",
                minimum=1,
                maximum=600,
                help_text="Lookback for leading span B (Senkou Span B).",
            ),
        ),
        warmup_fn=_warmup_ichimoku,
        description="Full Ichimoku set: both lines, both spans and the lagging span.",
    ),
    IndicatorSpec(
        block_id="cmf",
        display_name="Chaikin Money Flow",
        runtime_ref=f"{MODULE_REF}.cmf",
        inputs=_hlc_inputs() + (_volume_port(),),
        outputs=_value_output("Chaikin money flow, bounded -1..1."),
        params=(_window_param(20, minimum=2, maximum=500),),
        warmup_fn=_warmup_window(20),
        description="Volume-weighted accumulation/distribution over N bars.",
    ),
    IndicatorSpec(
        block_id="psar",
        display_name="Parabolic SAR",
        runtime_ref=f"{MODULE_REF}.psar",
        inputs=_hlc_inputs(),
        # The runtime returns the stop level only; no direction series is
        # produced, so none is advertised.
        outputs=_value_output("Parabolic stop-and-reverse level.", _PRICE),
        params=(
            ParamSpec(
                key="step",
                label="Acceleration step",
                type=_NUM,
                default=0.02,
                min=0.001,
                max=1.0,
                step=0.001,
                example=0.02,
                help="How fast the stop accelerates towards price on each new extreme.",
            ),
            ParamSpec(
                key="max_step",
                label="Maximum acceleration",
                type=_NUM,
                default=0.2,
                min=0.01,
                max=1.0,
                step=0.01,
                example=0.2,
                help="Ceiling for the acceleration factor.",
                depends_on=("step",),
            ),
        ),
        warmup_fn=_warmup_constant(2),
        description="Parabolic stop-and-reverse trailing level.",
        execution_semantics=SEMANTICS_STATEFUL,
        validate=_validate_psar,
    ),
    IndicatorSpec(
        block_id="fibonacci_rolling",
        display_name="Rolling Fibonacci Levels",
        runtime_ref=f"{MODULE_REF}.fibonacci_rolling",
        inputs=_hl_inputs(),
        # Declaration order matches the return tuple, low to high.
        outputs=(
            Port("level_0", _PRICE, description="Swing low, the 0% retracement."),
            Port("level_236", _PRICE, description="23.6% retracement."),
            Port("level_382", _PRICE, description="38.2% retracement."),
            Port("level_500", _PRICE, description="50% retracement."),
            Port("level_618", _PRICE, description="61.8% retracement."),
            Port("level_786", _PRICE, description="78.6% retracement."),
            Port("level_100", _PRICE, description="Swing high, the 100% retracement."),
        ),
        params=(
            _window_param(
                20,
                minimum=2,
                maximum=1000,
                help_text="Swing window the retracement levels are measured over.",
            ),
        ),
        warmup_fn=_warmup_window(20),
        description="Fibonacci retracements of the rolling swing high and low.",
    ),
    IndicatorSpec(
        block_id="pivot_standard",
        display_name="Standard Pivot Points",
        runtime_ref=f"{MODULE_REF}.pivot_standard",
        inputs=_hlc_inputs(),
        # Declaration order matches the return tuple: (pp, r1, r2, r3, s1, s2, s3)
        outputs=(
            Port("pp", _PRICE, description="Pivot point."),
            Port("r1", _PRICE, description="First resistance."),
            Port("r2", _PRICE, description="Second resistance."),
            Port("r3", _PRICE, description="Third resistance."),
            Port("s1", _PRICE, description="First support."),
            Port("s2", _PRICE, description="Second support."),
            Port("s3", _PRICE, description="Third support."),
        ),
        # Derived from the previous closed bar only; no parameters.
        params=(),
        warmup_fn=_warmup_constant(2),
        description="Classic pivot point with three supports and three resistances.",
    ),
    IndicatorSpec(
        block_id="pivot_camarilla",
        display_name="Camarilla Pivot Points",
        runtime_ref=f"{MODULE_REF}.pivot_camarilla",
        inputs=_hlc_inputs(),
        # Declaration order matches the return tuple:
        # (pp, r1, r2, r3, r4, s1, s2, s3, s4)
        outputs=(
            Port("pp", _PRICE, description="Pivot point."),
            Port("r1", _PRICE, description="First resistance."),
            Port("r2", _PRICE, description="Second resistance."),
            Port("r3", _PRICE, description="Third resistance."),
            Port("r4", _PRICE, description="Fourth resistance."),
            Port("s1", _PRICE, description="First support."),
            Port("s2", _PRICE, description="Second support."),
            Port("s3", _PRICE, description="Third support."),
            Port("s4", _PRICE, description="Fourth support."),
        ),
        params=(),
        warmup_fn=_warmup_constant(2),
        description="Camarilla pivot levels derived from the previous bar's range.",
    ),
    # --- IND-B1: moving-average family ------------------------------------
    _moving_average_spec(
        "dema",
        "Double Exponential Moving Average",
        20,
        _warmup_window(20, factor=4),
        "2 x EMA minus the EMA of that EMA; less lag than a plain EMA.",
        semantics=SEMANTICS_STATEFUL,
    ),
    _moving_average_spec(
        "tema",
        "Triple Exponential Moving Average",
        20,
        _warmup_window(20, factor=5),
        "3 x EMA - 3 x EMA(EMA) + EMA(EMA(EMA)); lower lag still.",
        semantics=SEMANTICS_STATEFUL,
    ),
    _moving_average_spec(
        "trima",
        "Triangular Moving Average",
        20,
        _warmup_window(20, extra=1),
        "SMA of an SMA; weights peak in the middle of the window.",
    ),
    IndicatorSpec(
        block_id="kama",
        display_name="Kaufman Adaptive Moving Average",
        runtime_ref=f"{MODULE_REF}.kama",
        inputs=_series_input(),
        outputs=_value_output("Kaufman adaptive moving average of the input series."),
        params=(
            _window_param(10, label="Efficiency period", maximum=500),
            _window_param(
                2,
                key="fast",
                label="Fast period",
                maximum=100,
                help_text="EMA period used when the market trends cleanly.",
            ),
            _window_param(
                30,
                key="slow",
                label="Slow period",
                maximum=500,
                help_text="EMA period used when the market is choppy.",
            ),
            _source_param(),
        ),
        warmup_fn=_warmup_kama,
        validate=_validate_kama,
        description="Moving average that speeds up in trends and slows in noise.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    _moving_average_spec(
        "zlema",
        "Zero-Lag Exponential Moving Average",
        20,
        _warmup_window(20, factor=4),
        "EMA of price plus its momentum over half the window, cancelling lag.",
        semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="vwma",
        display_name="Volume-Weighted Moving Average",
        runtime_ref=f"{MODULE_REF}.vwma",
        inputs=(
            Port("series", _PRICE, description="Price series to average."),
            _volume_port(),
        ),
        outputs=_value_output("Volume-weighted moving average."),
        params=(_window_param(20), _source_param()),
        warmup_fn=_warmup_window(20),
        description="Moving average where each bar is weighted by its volume.",
    ),
    _moving_average_spec(
        "rma",
        "Wilder's Moving Average (RMA)",
        14,
        _warmup_window(14, factor=3),
        "Wilder smoothing (alpha = 1/N), as used inside RSI and ATR. Also called SMMA.",
        semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="alma",
        display_name="Arnaud Legoux Moving Average",
        runtime_ref=f"{MODULE_REF}.alma",
        inputs=_series_input(),
        outputs=_value_output("Arnaud Legoux moving average of the input series."),
        params=(
            _window_param(9),
            ParamSpec(
                key="offset",
                label="Offset",
                type=_NUM,
                required=True,
                default=0.85,
                min=0.0,
                max=1.0,
                step=0.01,
                example=0.85,
                help="Where the Gaussian peak sits: 1 favours the newest bar.",
            ),
            ParamSpec(
                key="sigma",
                label="Sigma",
                type=_NUM,
                required=True,
                default=6.0,
                min=0.5,
                max=50.0,
                step=0.5,
                example=6.0,
                help="Width of the Gaussian; larger is sharper.",
            ),
            _source_param(),
        ),
        warmup_fn=_warmup_window(9),
        description="Gaussian-weighted moving average with adjustable peak and width.",
    ),
    IndicatorSpec(
        block_id="t3",
        display_name="Tillson T3 Moving Average",
        runtime_ref=f"{MODULE_REF}.t3",
        inputs=_series_input(),
        outputs=_value_output("Tillson T3 moving average of the input series."),
        params=(
            _window_param(5, maximum=200),
            ParamSpec(
                key="volume_factor",
                label="Volume factor",
                type=_NUM,
                required=True,
                default=0.7,
                min=0.0,
                max=1.0,
                step=0.05,
                example=0.7,
                help="0 behaves like a triple EMA; 1 is the smoothest.",
            ),
            _source_param(),
        ),
        warmup_fn=_warmup_window(5, factor=9),
        description="Six chained EMAs blended for a smooth, low-lag average.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    _moving_average_spec(
        "mcginley",
        "McGinley Dynamic",
        14,
        _warmup_window(14, factor=3),
        "Moving average that adjusts its speed to the pace of the market.",
        semantics=SEMANTICS_STATEFUL,
    ),
    _moving_average_spec(
        "lsma",
        "Least Squares Moving Average",
        25,
        _warmup_window(25),
        "End point of a rolling least-squares line (linear regression value).",
    ),
    # --- IND-B2: momentum and oscillators --------------------------------
    IndicatorSpec(
        block_id="stoch_rsi",
        display_name="Stochastic RSI",
        runtime_ref=f"{MODULE_REF}.stoch_rsi",
        inputs=_series_input("Price series to measure."),
        outputs=(
            Port("k", _SCALAR, description="%K: smoothed stochastic of RSI, 0..100."),
            Port("d", _SCALAR, description="%D: SMA of %K."),
        ),
        params=(
            _window_param(14, key="rsi_window", label="RSI period", maximum=500),
            _window_param(14, key="stoch_window", label="Stochastic period", maximum=500),
            _window_param(3, key="k_smooth", label="%K smoothing", minimum=1, maximum=100),
            _window_param(3, key="d_smooth", label="%D smoothing", minimum=1, maximum=100),
        ),
        warmup_fn=_warmup_stoch_rsi,
        description="Where RSI sits within its own recent range; a faster RSI.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="ppo",
        display_name="Percentage Price Oscillator",
        runtime_ref=f"{MODULE_REF}.ppo",
        inputs=_series_input("Price series to measure."),
        outputs=(
            Port("ppo", _SCALAR, description="Fast EMA minus slow EMA, in % of slow EMA."),
            Port("signal", _SCALAR, description="EMA of the PPO line."),
            Port("histogram", _SCALAR, description="PPO line minus signal line."),
        ),
        params=(
            _window_param(12, key="fast", label="Fast period", maximum=500),
            _window_param(26, key="slow", label="Slow period", maximum=500),
            _window_param(9, key="signal", label="Signal period", minimum=1, maximum=500),
        ),
        warmup_fn=_warmup_ppo,
        validate=_validate_fast_slow,
        description="MACD expressed as a percentage, comparable across prices.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="apo",
        display_name="Absolute Price Oscillator",
        runtime_ref=f"{MODULE_REF}.apo",
        inputs=_series_input("Price series to measure."),
        outputs=_value_output("Fast EMA minus slow EMA in price units."),
        params=(
            _window_param(12, key="fast", label="Fast period", maximum=500),
            _window_param(26, key="slow", label="Slow period", maximum=500),
        ),
        warmup_fn=_warmup_apo,
        validate=_validate_fast_slow,
        description="Difference between a fast and a slow EMA.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="cmo",
        display_name="Chande Momentum Oscillator",
        runtime_ref=f"{MODULE_REF}.cmo",
        inputs=_series_input("Price series to measure."),
        outputs=_value_output("Chande momentum oscillator, bounded -100..100."),
        params=(_window_param(14, maximum=500),),
        warmup_fn=_warmup_window(14, extra=1),
        description="Up-moves minus down-moves over their sum, in percent.",
    ),
    IndicatorSpec(
        block_id="tsi",
        display_name="True Strength Index",
        runtime_ref=f"{MODULE_REF}.tsi",
        inputs=_series_input("Price series to measure."),
        outputs=(
            Port("tsi", _SCALAR, description="True strength index, about -100..100."),
            Port("signal", _SCALAR, description="EMA of the TSI line."),
        ),
        params=(
            _window_param(25, key="long", label="Long period", maximum=500),
            _window_param(13, key="short", label="Short period", maximum=500),
            _window_param(13, key="signal", label="Signal period", minimum=1, maximum=500),
        ),
        warmup_fn=_warmup_tsi,
        description="Double-smoothed momentum relative to double-smoothed absolute momentum.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="ultimate_oscillator",
        display_name="Ultimate Oscillator",
        runtime_ref=f"{MODULE_REF}.ultimate_oscillator",
        inputs=_hlc_inputs(),
        outputs=_value_output("Ultimate oscillator, bounded 0..100."),
        params=(
            _window_param(7, key="fast", label="Fast period", maximum=200),
            _window_param(14, key="mid", label="Middle period", maximum=300),
            _window_param(28, key="slow", label="Slow period", maximum=500),
        ),
        warmup_fn=_warmup_ultimate,
        validate=_validate_ultimate,
        description="Buying pressure over true range, blended across three periods.",
    ),
    IndicatorSpec(
        block_id="kst",
        display_name="Know Sure Thing",
        runtime_ref=f"{MODULE_REF}.kst",
        inputs=_series_input("Price series to measure."),
        outputs=(
            Port("kst", _SCALAR, description="Weighted sum of four smoothed ROCs."),
            Port("signal", _SCALAR, description="SMA of the KST line."),
        ),
        params=(_window_param(9, key="signal", label="Signal period", minimum=1, maximum=200),),
        warmup_fn=_warmup_kst,
        description="Pring's KST: smoothed 10/15/20/30-bar rates of change, weighted 1-4.",
    ),
    IndicatorSpec(
        block_id="dpo",
        display_name="Detrended Price Oscillator",
        runtime_ref=f"{MODULE_REF}.dpo",
        inputs=_series_input("Price series to measure."),
        outputs=_value_output("Price from half a cycle ago minus the current SMA."),
        params=(_window_param(20, maximum=500),),
        warmup_fn=_warmup_window(20),
        description="Removes the trend to expose cycles; trailing form, no future bars.",
    ),
    IndicatorSpec(
        block_id="coppock",
        display_name="Coppock Curve",
        runtime_ref=f"{MODULE_REF}.coppock",
        inputs=_series_input("Price series to measure."),
        outputs=_value_output("WMA of the sum of a long and a short rate of change."),
        params=(
            _window_param(10, key="wma_window", label="WMA period", maximum=200),
            _window_param(14, key="long_roc", label="Long ROC period", minimum=1, maximum=200),
            _window_param(11, key="short_roc", label="Short ROC period", minimum=1, maximum=200),
        ),
        warmup_fn=_warmup_coppock,
        description="Long-horizon momentum curve; turns from below zero mark bottoms.",
    ),
    IndicatorSpec(
        block_id="bop",
        display_name="Balance of Power",
        runtime_ref=f"{MODULE_REF}.bop",
        inputs=(Port("open", _PRICE, description="Open price series."),) + _hlc_inputs(),
        outputs=_value_output("Balance of power, bounded -1..1."),
        params=(
            _window_param(
                14,
                minimum=1,
                maximum=500,
                help_text="SMA smoothing; 1 returns the raw per-bar value.",
            ),
        ),
        warmup_fn=_warmup_window(14),
        description="(close - open) / (high - low): who controlled each bar.",
    ),
    IndicatorSpec(
        block_id="elder_ray",
        display_name="Elder Ray (Bull/Bear Power)",
        runtime_ref=f"{MODULE_REF}.elder_ray",
        inputs=_hlc_inputs(),
        outputs=(
            Port("bull_power", _SCALAR, description="High minus the EMA of close."),
            Port("bear_power", _SCALAR, description="Low minus the EMA of close."),
        ),
        params=(_window_param(13, maximum=500),),
        warmup_fn=_warmup_window(13, factor=3),
        description="How far buyers and sellers pushed price away from its EMA.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="connors_rsi",
        display_name="Connors RSI",
        runtime_ref=f"{MODULE_REF}.connors_rsi",
        inputs=_series_input("Price series to measure."),
        outputs=_value_output("Connors RSI, bounded 0..100."),
        params=(
            _window_param(3, key="rsi_window", label="RSI period", maximum=100),
            _window_param(2, key="streak_window", label="Streak RSI period", maximum=100),
            _window_param(100, key="rank_window", label="Percent-rank period", minimum=10, maximum=1000),
        ),
        warmup_fn=_warmup_connors,
        description="Mean of a short RSI, an RSI of the up/down streak and a return percent rank.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="smi",
        display_name="Stochastic Momentum Index",
        runtime_ref=f"{MODULE_REF}.smi",
        inputs=_hlc_inputs(),
        outputs=(
            Port("smi", _SCALAR, description="Stochastic momentum index, about -100..100."),
            Port("signal", _SCALAR, description="EMA of the SMI line."),
        ),
        params=(
            _window_param(10, key="k_window", label="%K period", maximum=500),
            _window_param(3, key="d_window", label="Smoothing period", minimum=1, maximum=100),
            _window_param(10, key="signal", label="Signal period", minimum=1, maximum=200),
        ),
        warmup_fn=_warmup_smi,
        description="Close relative to the midpoint of its range, double-smoothed.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    # --- IND-B3: trend -----------------------------------------------------
    IndicatorSpec(
        block_id="aroon",
        display_name="Aroon",
        runtime_ref=f"{MODULE_REF}.aroon",
        inputs=_hl_inputs(),
        outputs=(
            Port("up", _SCALAR, description="Aroon up: recency of the highest high, 0..100."),
            Port("down", _SCALAR, description="Aroon down: recency of the lowest low, 0..100."),
            Port("oscillator", _SCALAR, description="Aroon up minus Aroon down."),
        ),
        params=(_window_param(25, maximum=500),),
        warmup_fn=_warmup_window(25, extra=1),
        description="How recently the window's high and low were set; trend onset.",
    ),
    IndicatorSpec(
        block_id="vhf",
        display_name="Vertical Horizontal Filter",
        runtime_ref=f"{MODULE_REF}.vhf",
        inputs=_series_input("Price series to measure."),
        outputs=_value_output("Range over path length; higher means trending."),
        params=(_window_param(28, maximum=500),),
        warmup_fn=_warmup_window(28, extra=1),
        description="Separates trending from ranging markets.",
    ),
    IndicatorSpec(
        block_id="stc",
        display_name="Schaff Trend Cycle",
        runtime_ref=f"{MODULE_REF}.stc",
        inputs=_series_input("Price series to measure."),
        outputs=_value_output("Schaff trend cycle, bounded 0..100."),
        params=(
            _window_param(23, key="fast", label="Fast period", maximum=500),
            _window_param(50, key="slow", label="Slow period", maximum=500),
            _window_param(10, key="cycle", label="Cycle period", maximum=200),
        ),
        warmup_fn=_warmup_stc,
        validate=_validate_stc,
        description="Double stochastic of MACD: a faster, bounded trend signal.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="qstick",
        display_name="QStick",
        runtime_ref=f"{MODULE_REF}.qstick",
        inputs=(
            Port("open", _PRICE, description="Open price series."),
            Port("close", _PRICE, description="Close price series."),
        ),
        outputs=_value_output("Average candle body (close - open)."),
        params=(_window_param(10, maximum=500),),
        warmup_fn=_warmup_window(10),
        description="Average body size; positive when closes beat opens.",
    ),
    IndicatorSpec(
        block_id="linreg_slope",
        display_name="Linear Regression Slope",
        runtime_ref=f"{MODULE_REF}.linreg_slope",
        inputs=_series_input("Price series to measure."),
        outputs=_value_output("Slope of the rolling least-squares line, per bar."),
        params=(_window_param(14, maximum=1000),),
        warmup_fn=_warmup_window(14),
        description="Direction and steepness of the recent trend.",
    ),
    IndicatorSpec(
        block_id="chandelier_exit",
        display_name="Chandelier Exit",
        runtime_ref=f"{MODULE_REF}.chandelier_exit",
        inputs=_hlc_inputs(),
        outputs=(
            Port("long_stop", _PRICE, description="Highest high minus N x ATR."),
            Port("short_stop", _PRICE, description="Lowest low plus N x ATR."),
        ),
        params=(_window_param(22, maximum=500), _multiplier_param(3.0)),
        warmup_fn=_warmup_window(22, factor=3),
        description="ATR trailing stops hung from the recent extreme.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    # --- IND-B4: volatility -----------------------------------------------
    IndicatorSpec(
        block_id="true_range",
        display_name="True Range",
        runtime_ref=f"{MODULE_REF}.true_range",
        inputs=_hlc_inputs(),
        outputs=_value_output("Greatest of high-low and the gaps to the previous close."),
        params=(),
        warmup_fn=_warmup_constant(2),
        description="Single-bar range including gaps; the input to ATR.",
    ),
    IndicatorSpec(
        block_id="natr",
        display_name="Normalized ATR",
        runtime_ref=f"{MODULE_REF}.natr",
        inputs=_hlc_inputs(),
        outputs=_value_output("ATR as a percentage of the close."),
        params=(_window_param(14, maximum=500),),
        warmup_fn=_warmup_window(14, extra=1),
        description="ATR divided by price, comparable across instruments.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="std_dev",
        display_name="Standard Deviation",
        runtime_ref=f"{MODULE_REF}.std_dev",
        inputs=_series_input("Series to measure."),
        outputs=_value_output("Rolling population standard deviation."),
        params=(_window_param(20, maximum=1000),),
        warmup_fn=_warmup_window(20),
        description="Dispersion of the series over the window.",
    ),
    IndicatorSpec(
        block_id="bb_width",
        display_name="Bollinger Bandwidth",
        runtime_ref=f"{MODULE_REF}.bb_width",
        inputs=_series_input("Price series to measure."),
        outputs=_value_output("Band spread as a percentage of the middle band."),
        params=(_window_param(20, maximum=1000), _num_std_param()),
        warmup_fn=_warmup_window(20),
        description="Squeeze detector: narrow bands precede expansions.",
    ),
    IndicatorSpec(
        block_id="bb_percent_b",
        display_name="Bollinger %B",
        runtime_ref=f"{MODULE_REF}.bb_percent_b",
        inputs=_series_input("Price series to measure."),
        outputs=_value_output("0 at the lower band, 1 at the upper band."),
        params=(_window_param(20, maximum=1000), _num_std_param()),
        warmup_fn=_warmup_window(20),
        description="Where price sits within its Bollinger Bands.",
    ),
    IndicatorSpec(
        block_id="chaikin_volatility",
        display_name="Chaikin Volatility",
        runtime_ref=f"{MODULE_REF}.chaikin_volatility",
        inputs=_hl_inputs(),
        outputs=_value_output("Rate of change of the smoothed high-low spread, %."),
        params=(
            _window_param(10, key="ema_window", label="EMA period", maximum=200),
            _window_param(10, key="roc_window", label="ROC period", minimum=1, maximum=200),
        ),
        warmup_fn=_warmup_chaikin_volatility,
        description="Widening or narrowing of the trading range.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="mass_index",
        display_name="Mass Index",
        runtime_ref=f"{MODULE_REF}.mass_index",
        inputs=_hl_inputs(),
        outputs=_value_output("Sum of single/double EMA range ratios."),
        params=(
            _window_param(9, key="ema_window", label="EMA period", maximum=100),
            _window_param(25, key="sum_window", label="Sum period", maximum=200),
        ),
        warmup_fn=_warmup_mass_index,
        description="Range expansion that often precedes reversals (bulge above 27).",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="ulcer_index",
        display_name="Ulcer Index",
        runtime_ref=f"{MODULE_REF}.ulcer_index",
        inputs=_series_input("Price series to measure."),
        outputs=_value_output("RMS percentage drawdown from the rolling high."),
        params=(_window_param(14, maximum=1000),),
        warmup_fn=_warmup_window(14, factor=2),
        description="Downside volatility: depth and duration of drawdowns.",
    ),
    IndicatorSpec(
        block_id="parkinson_volatility",
        display_name="Parkinson Volatility",
        runtime_ref=f"{MODULE_REF}.parkinson_volatility",
        inputs=_hl_inputs(),
        outputs=_value_output("Annualised high-low range volatility."),
        params=(_window_param(20, maximum=1000), _periods_per_year_param()),
        warmup_fn=_warmup_window(20),
        description="Volatility from the high-low range; more efficient than close-to-close.",
    ),
    IndicatorSpec(
        block_id="garman_klass_volatility",
        display_name="Garman-Klass Volatility",
        runtime_ref=f"{MODULE_REF}.garman_klass_volatility",
        inputs=(Port("open", _PRICE, description="Open price series."),) + _hlc_inputs(),
        outputs=_value_output("Annualised OHLC volatility."),
        params=(_window_param(20, maximum=1000), _periods_per_year_param()),
        warmup_fn=_warmup_window(20),
        description="Volatility estimator using open, high, low and close.",
    ),
    # --- IND-B5: volume ----------------------------------------------------
    IndicatorSpec(
        block_id="ad_line",
        display_name="Accumulation/Distribution Line",
        runtime_ref=f"{MODULE_REF}.ad_line",
        inputs=_hlc_inputs() + (_volume_port(),),
        outputs=_value_output("Cumulative close-location-weighted volume."),
        params=(),
        warmup_fn=_warmup_constant(1),
        description="Running total of volume weighted by where each bar closed in its range.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="chaikin_oscillator",
        display_name="Chaikin Oscillator",
        runtime_ref=f"{MODULE_REF}.chaikin_oscillator",
        inputs=_hlc_inputs() + (_volume_port(),),
        outputs=_value_output("Fast EMA minus slow EMA of the A/D line."),
        params=(
            _window_param(3, key="fast", label="Fast period", maximum=100),
            _window_param(10, key="slow", label="Slow period", maximum=200),
        ),
        warmup_fn=_warmup_chaikin_oscillator,
        validate=_validate_fast_slow_volume,
        description="Momentum of accumulation/distribution.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="force_index",
        display_name="Force Index",
        runtime_ref=f"{MODULE_REF}.force_index",
        inputs=(Port("close", _PRICE, description="Close price series."), _volume_port()),
        outputs=_value_output("EMA of price change times volume."),
        params=(_window_param(13, minimum=1, maximum=500),),
        warmup_fn=_warmup_window(13, factor=3, extra=1),
        description="Strength behind a move: price change weighted by volume.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="ease_of_movement",
        display_name="Ease of Movement",
        runtime_ref=f"{MODULE_REF}.ease_of_movement",
        inputs=_hl_inputs() + (_volume_port(),),
        outputs=_value_output("SMA of midpoint move per unit of volume-per-range."),
        params=(
            _window_param(14, maximum=500),
            ParamSpec(
                key="volume_divisor",
                label="Volume divisor",
                type=_NUM,
                required=True,
                default=10000.0,
                min=1.0,
                max=1e12,
                step=1.0,
                example=10000.0,
                help="Scales the result; only the size of the numbers changes.",
            ),
        ),
        warmup_fn=_warmup_window(14, extra=1),
        description="How easily price moves: large moves on light volume score high.",
    ),
    IndicatorSpec(
        block_id="vpt",
        display_name="Volume Price Trend",
        runtime_ref=f"{MODULE_REF}.vpt",
        inputs=(Port("close", _PRICE, description="Close price series."), _volume_port()),
        outputs=_value_output("Cumulative volume x percentage price change."),
        params=(),
        warmup_fn=_warmup_constant(2),
        description="Like OBV, but each bar adds volume in proportion to its % change.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="nvi",
        display_name="Negative Volume Index",
        runtime_ref=f"{MODULE_REF}.nvi",
        inputs=(Port("close", _PRICE, description="Close price series."), _volume_port()),
        outputs=_value_output("Index (base 1000) that moves only on falling volume."),
        params=(),
        warmup_fn=_warmup_constant(1),
        description="Tracks price on quiet days, where informed money is said to act.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="pvi",
        display_name="Positive Volume Index",
        runtime_ref=f"{MODULE_REF}.pvi",
        inputs=(Port("close", _PRICE, description="Close price series."), _volume_port()),
        outputs=_value_output("Index (base 1000) that moves only on rising volume."),
        params=(),
        warmup_fn=_warmup_constant(1),
        description="Tracks price on busy days, where the crowd is said to act.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="pvo",
        display_name="Percentage Volume Oscillator",
        runtime_ref=f"{MODULE_REF}.pvo",
        inputs=(_volume_port(),),
        outputs=(
            Port("pvo", _SCALAR, description="Fast minus slow volume EMA, in % of slow."),
            Port("signal", _SCALAR, description="EMA of the PVO line."),
            Port("histogram", _SCALAR, description="PVO line minus signal line."),
        ),
        params=(
            _window_param(12, key="fast", label="Fast period", maximum=500),
            _window_param(26, key="slow", label="Slow period", maximum=500),
            _window_param(9, key="signal", label="Signal period", minimum=1, maximum=500),
        ),
        warmup_fn=_warmup_ppo,
        validate=_validate_fast_slow,
        description="Whether volume is expanding or contracting.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="klinger_oscillator",
        display_name="Klinger Oscillator",
        runtime_ref=f"{MODULE_REF}.klinger_oscillator",
        inputs=_hlc_inputs() + (_volume_port(),),
        outputs=(
            Port("kvo", _SCALAR, description="Fast minus slow EMA of signed volume."),
            Port("signal", _SCALAR, description="EMA of the KVO line."),
        ),
        params=(
            _window_param(34, key="fast", label="Fast period", maximum=500),
            _window_param(55, key="slow", label="Slow period", maximum=500),
            _window_param(13, key="signal", label="Signal period", minimum=1, maximum=200),
        ),
        warmup_fn=_warmup_klinger,
        validate=_validate_klinger,
        description="Volume flow signed by the direction of the typical price.",
        execution_semantics=SEMANTICS_STATEFUL,
    ),
    IndicatorSpec(
        block_id="relative_volume",
        display_name="Relative Volume",
        runtime_ref=f"{MODULE_REF}.relative_volume",
        inputs=(_volume_port(),),
        outputs=_value_output("Volume divided by the average of the previous N bars."),
        params=(_window_param(20, maximum=1000),),
        warmup_fn=_warmup_window(20, extra=1),
        description="Volume spikes: 2.0 means twice the recent average.",
    ),
    # --- IND-B6: price levels ---------------------------------------------
    IndicatorSpec(
        block_id="highest",
        display_name="Highest Value",
        runtime_ref=f"{MODULE_REF}.highest",
        inputs=_series_input("Series to scan (choose High as the source for the highest high)."),
        outputs=_value_output("Highest value over the window, including this bar.", _PRICE),
        params=(_window_param(20, minimum=1, maximum=5000), _source_param()),
        warmup_fn=_warmup_window(20),
        description="Rolling maximum; use with a 1-bar delay for breakout rules.",
    ),
    IndicatorSpec(
        block_id="lowest",
        display_name="Lowest Value",
        runtime_ref=f"{MODULE_REF}.lowest",
        inputs=_series_input("Series to scan (choose Low as the source for the lowest low)."),
        outputs=_value_output("Lowest value over the window, including this bar.", _PRICE),
        params=(_window_param(20, minimum=1, maximum=5000), _source_param()),
        warmup_fn=_warmup_window(20),
        description="Rolling minimum; use with a 1-bar delay for breakdown rules.",
    ),
    IndicatorSpec(
        block_id="midprice",
        display_name="Midprice",
        runtime_ref=f"{MODULE_REF}.midprice",
        inputs=_hl_inputs(),
        outputs=_value_output("Midpoint of the highest high and lowest low.", _PRICE),
        params=(_window_param(14, minimum=1, maximum=5000),),
        warmup_fn=_warmup_window(14),
        description="Centre of the recent trading range.",
    ),
    IndicatorSpec(
        block_id="pivot_fibonacci",
        display_name="Fibonacci Pivot Points",
        runtime_ref=f"{MODULE_REF}.pivot_fibonacci",
        inputs=_hlc_inputs(),
        outputs=_level_ports(("pp", "r1", "r2", "r3", "s1", "s2", "s3"), "Fibonacci pivot"),
        params=(),
        warmup_fn=_warmup_constant(2),
        description="Pivot point with Fibonacci-spaced levels from the previous bar.",
    ),
    IndicatorSpec(
        block_id="pivot_woodie",
        display_name="Woodie Pivot Points",
        runtime_ref=f"{MODULE_REF}.pivot_woodie",
        inputs=_hlc_inputs(),
        outputs=_level_ports(("pp", "r1", "r2", "s1", "s2"), "Woodie pivot"),
        params=(),
        warmup_fn=_warmup_constant(2),
        description="Pivot levels that weight the previous close double.",
    ),
    IndicatorSpec(
        block_id="pivot_demark",
        display_name="DeMark Pivot Points",
        runtime_ref=f"{MODULE_REF}.pivot_demark",
        inputs=(Port("open", _PRICE, description="Open price series."),) + _hlc_inputs(),
        outputs=_level_ports(("pp", "r1", "s1"), "DeMark pivot"),
        params=(),
        warmup_fn=_warmup_constant(2),
        description="One support and one resistance, weighted by the previous bar's direction.",
    ),
    # --- IND-B7: candlestick patterns -------------------------------------
    IndicatorSpec(
        block_id="doji",
        display_name="Doji",
        runtime_ref=f"{MODULE_REF}.doji",
        inputs=_ohlc_inputs(),
        outputs=_pattern_output("a doji"),
        params=(
            ParamSpec(
                key="body_ratio",
                label="Max body / range",
                type=_NUM,
                required=True,
                default=0.1,
                min=0.01,
                max=0.5,
                step=0.01,
                example=0.1,
                help="Body no larger than this fraction of the bar's range.",
            ),
        ),
        warmup_fn=_warmup_constant(1),
        description="Open and close almost equal: indecision.",
    ),
    _pattern_spec("hammer", "Hammer", _ohlc_inputs(), 1,
                  "Long lower shadow, small body near the high. Shape only."),
    _pattern_spec("shooting_star", "Shooting Star", _ohlc_inputs(), 1,
                  "Long upper shadow, small body near the low. Shape only."),
    _pattern_spec("bullish_engulfing", "Bullish Engulfing", _ohlc_inputs(), 2,
                  "An up bar whose body covers the previous down bar's body."),
    _pattern_spec("bearish_engulfing", "Bearish Engulfing", _ohlc_inputs(), 2,
                  "A down bar whose body covers the previous up bar's body."),
    _pattern_spec("bullish_harami", "Bullish Harami", _ohlc_inputs(), 2,
                  "A small up bar inside the previous down bar's body."),
    _pattern_spec("bearish_harami", "Bearish Harami", _ohlc_inputs(), 2,
                  "A small down bar inside the previous up bar's body."),
    _pattern_spec("inside_bar", "Inside Bar", _hl_inputs(), 2,
                  "High below and low above the previous bar: contraction."),
    _pattern_spec("outside_bar", "Outside Bar", _hl_inputs(), 2,
                  "High above and low below the previous bar: expansion."),
    _pattern_spec("three_white_soldiers", "Three White Soldiers", _oc_inputs(), 3,
                  "Three rising up bars, each opening inside the previous body."),
    _pattern_spec("three_black_crows", "Three Black Crows", _oc_inputs(), 3,
                  "Three falling down bars, each opening inside the previous body."),
    # --- IND-B8: statistics -------------------------------------------------
    IndicatorSpec(
        block_id="percent_rank",
        display_name="Percent Rank",
        runtime_ref=f"{MODULE_REF}.percent_rank",
        inputs=(Port("series", _SCALAR, description="Series to rank."),),
        outputs=_value_output("Percent of the previous N values below this one, 0..100."),
        params=(_window_param(100, maximum=5000),),
        warmup_fn=_warmup_window(100, extra=1),
        description="How extreme the current value is relative to its recent history.",
    ),
    IndicatorSpec(
        block_id="rolling_skew",
        display_name="Rolling Skewness",
        runtime_ref=f"{MODULE_REF}.rolling_skew",
        inputs=(Port("series", _SCALAR, description="Series to measure (returns work best)."),),
        outputs=_value_output("Skewness of the window."),
        params=(_window_param(30, minimum=3, maximum=5000),),
        warmup_fn=_warmup_window(30),
        description="Asymmetry of recent values: positive means a longer upside tail.",
    ),
    IndicatorSpec(
        block_id="rolling_kurtosis",
        display_name="Rolling Kurtosis",
        runtime_ref=f"{MODULE_REF}.rolling_kurtosis",
        inputs=(Port("series", _SCALAR, description="Series to measure (returns work best)."),),
        outputs=_value_output("Excess kurtosis of the window."),
        params=(_window_param(30, minimum=4, maximum=5000),),
        warmup_fn=_warmup_window(30),
        description="Fat tails in recent values: above 0 means more extreme moves than normal.",
    ),
    IndicatorSpec(
        block_id="r_squared",
        display_name="R-Squared",
        runtime_ref=f"{MODULE_REF}.r_squared",
        inputs=_series_input("Price series to measure."),
        outputs=_value_output("Fit of a straight line to the window, 0..1."),
        params=(_window_param(20, minimum=3, maximum=5000), _source_param()),
        warmup_fn=_warmup_window(20),
        description="Trend quality: near 1 is a clean trend, near 0 is noise.",
    ),
    IndicatorSpec(
        block_id="correlation",
        display_name="Correlation",
        runtime_ref=f"{MODULE_REF}.correlation",
        # Port names fall back to market-data columns when left unwired, so an
        # unconnected block measures the close against volume.
        inputs=(
            Port("series", _PRICE, description="First series (the close when unwired)."),
            Port(
                "volume",
                _SCALAR,
                description="Second series (volume when unwired; wire any series here).",
            ),
        ),
        outputs=_value_output("Rolling Pearson correlation, -1..1."),
        params=(_window_param(20, minimum=3, maximum=5000),),
        warmup_fn=_warmup_window(20),
        description="How closely two series move together, e.g. price and volume.",
    ),
)


INDICATOR_SPECS_BY_ID: Dict[str, IndicatorSpec] = {
    spec.block_id: spec for spec in INDICATOR_SPECS
}


def get_indicator_spec(block_id: str) -> Optional[IndicatorSpec]:
    """Descriptor for ``block_id``, or None when it is not an indicator."""
    return INDICATOR_SPECS_BY_ID.get(str(block_id).lower())


def resolve_indicator_runtime(block_id: str) -> Callable[..., Any]:
    """Callable behind ``block_id``. Raises KeyError when unknown."""
    spec = get_indicator_spec(block_id)
    if spec is None:
        raise KeyError(f"Unknown indicator block_id '{block_id}'")
    return spec.resolve_runtime()


def indicator_warmup(block_id: str, params: Optional[Dict[str, Any]] = None) -> int:
    """Warmup bars ``block_id`` needs under ``params``."""
    spec = get_indicator_spec(block_id)
    if spec is None:
        raise KeyError(f"Unknown indicator block_id '{block_id}'")
    return spec.warmup(params)


def _required_positional_count(fn: Callable[..., Any]) -> int:
    """How many leading positional arguments ``fn`` requires (its data inputs)."""
    count = 0
    for parameter in inspect.signature(fn).parameters.values():
        if parameter.kind not in (
            inspect.Parameter.POSITIONAL_ONLY,
            inspect.Parameter.POSITIONAL_OR_KEYWORD,
        ):
            continue
        if parameter.default is inspect.Parameter.empty:
            count += 1
    return count


def _assert_specs_are_runnable() -> None:
    """Fail import when a spec advertises something this module cannot run.

    This is the same guarantee ``build_registry()`` asserts at startup, applied
    one level earlier so a bad descriptor can never reach the registry.
    """
    for spec in INDICATOR_SPECS:
        try:
            fn = spec.resolve_runtime()
        except ValueError as exc:
            raise RuntimeError(
                f"Indicator spec '{spec.block_id}' is not runnable: {exc}"
            ) from exc

        expected_inputs = _required_positional_count(fn)
        if len(spec.inputs) != expected_inputs:
            raise RuntimeError(
                f"Indicator spec '{spec.block_id}' declares {len(spec.inputs)} input "
                f"port(s) but '{spec.runtime_ref}' requires {expected_inputs} "
                "positional argument(s)"
            )

        accepted = set(inspect.signature(fn).parameters)
        for param in spec.params:
            if param.forward_to_runtime and param.key not in accepted:
                raise RuntimeError(
                    f"Indicator spec '{spec.block_id}' forwards unknown param "
                    f"'{param.key}' to '{spec.runtime_ref}'"
                )


_assert_specs_are_runnable()


#: Selectable indicators, derived from the descriptors above. Nothing is listed
#: here that cannot be run, and nothing runnable is missing (defect SB-04).
AVAILABLE_INDICATORS: List[str] = [spec.block_id for spec in INDICATOR_SPECS]
