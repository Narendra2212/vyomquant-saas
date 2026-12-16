"""
scripts/platform_catalog.py - the platform-listed strategy catalog.

WHAT THIS IS
------------
The strategies VyomQuant itself publishes to the Marketplace, labelled "Platform listed" on
every listing, with 100% of their subscription revenue going to the platform. Each entry is a
real, runnable strategy graph built from the same blocks and the same ``_GraphBuilder`` the
user-facing templates (``strategy_templates``) use, so a subscriber deploying one runs exactly
the graph that was backtested.

WHAT THIS IS NOT
----------------
It holds no performance figures. Every number a buyer sees for a platform listing is measured
by ``scripts/seed_platform_catalog.py``, which runs each entry through the production backtest
endpoint on historical exchange data and publishes the results it gets, good or bad. A catalog
entry that carried a figure would be a figure nobody measured.

Pure: no I/O, no clock, no database. ``build_payload`` returns the body ``POST /api/strategies``
accepts, exactly as ``strategy_templates.build_strategy_payload`` does for a template.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any, Callable, Dict, List, Mapping, Tuple

from backend_app.backend.strategy_templates import _GraphBuilder, normalise_symbol

__all__ = [
    "CATALOG",
    "CATALOG_VERSION",
    "PLATFORM_ACCOUNT_DISPLAY_NAME",
    "PlatformStrategy",
    "EVIDENCE_WINDOW_COUNT",
    "EVIDENCE_WINDOW_DAYS",
    "build_payload",
    "catalog_slugs",
    "evidence_windows",
    "get_entry",
    "headline_window",
]

#: Bumped when an entry's graph, market or risk changes, so a re-seed can tell which listings
#: were measured under an older definition.
CATALOG_VERSION = "platform-catalog/1.0.0"

#: The creator alias every platform listing shows (``profiles.display_name`` of the platform
#: account, resolved by ``marketplace/aliases.py`` like any other creator).
PLATFORM_ACCOUNT_DISPLAY_NAME = "VyomQuant"


# ---------------------------------------------------------------------------
# Graph helpers on top of the template builder
# ---------------------------------------------------------------------------


def _const(g: _GraphBuilder, value: float) -> str:
    return g.node("constant", "MATH", {"value": float(value)})


def _cross(g: _GraphBuilder, kind: str, fast: Tuple[str, str], slow: Tuple[str, str]) -> str:
    gate = g.node(kind, "LOGIC")
    g.wire(fast[0], fast[1], gate, "fast")
    g.wire(slow[0], slow[1], gate, "slow")
    return gate


def _hlc(g: _GraphBuilder, feed: str, block_id: str, params: Mapping[str, Any]) -> str:
    node = g.node(block_id, "INDICATOR", dict(params))
    for port in ("high", "low", "close"):
        g.wire(feed, port, node, port)
    return node


def _series(g: _GraphBuilder, feed: str, block_id: str, params: Mapping[str, Any]) -> str:
    node = g.node(block_id, "INDICATOR", dict(params))
    g.wire(feed, "close", node, "series")
    return node


# ---------------------------------------------------------------------------
# The strategy logics. Each takes the builder and its own parameters.
# ---------------------------------------------------------------------------


def ema_cross(g: _GraphBuilder, fast: int, slow: int) -> None:
    feed = g.feed()
    f = _series(g, feed, "ema", {"window": fast, "source": "close"})
    s = _series(g, feed, "ema", {"window": slow, "source": "close"})
    g.buy(_cross(g, "cross_above", (f, "value"), (s, "value")))
    g.close(_cross(g, "cross_below", (f, "value"), (s, "value")))


def rsi_reversion(g: _GraphBuilder, window: int, low: float, high: float) -> None:
    feed = g.feed()
    rsi = _series(g, feed, "rsi", {"window": window})
    g.buy(_cross(g, "cross_below", (rsi, "value"), (_const(g, low), "value")))
    g.close(_cross(g, "cross_above", (rsi, "value"), (_const(g, high), "value")))


def rsi_momentum(g: _GraphBuilder, window: int, enter: float, leave: float) -> None:
    feed = g.feed()
    rsi = _series(g, feed, "rsi", {"window": window})
    g.buy(_cross(g, "cross_above", (rsi, "value"), (_const(g, enter), "value")))
    g.close(_cross(g, "cross_below", (rsi, "value"), (_const(g, leave), "value")))


def donchian_breakout(g: _GraphBuilder, window: int) -> None:
    feed = g.feed()
    highest = _series(g, feed, "highest", {"window": window, "source": "close"})
    prior = g.node("shift", "MATH", {"bars": 1})
    g.wire(highest, "value", prior, "a")
    g.buy(_cross(g, "cross_above", (feed, "close"), (prior, "out")))
    channel = g.node("donchian_channel", "INDICATOR", {"window": window})
    g.wire(feed, "high", channel, "high")
    g.wire(feed, "low", channel, "low")
    g.close(_cross(g, "cross_below", (feed, "close"), (channel, "middle")))


def macd_cross(g: _GraphBuilder, fast: int, slow: int, signal: int) -> None:
    feed = g.feed()
    m = _series(g, feed, "macd", {"fast": fast, "slow": slow, "signal": signal})
    g.buy(_cross(g, "cross_above", (m, "macd"), (m, "signal")))
    g.close(_cross(g, "cross_below", (m, "macd"), (m, "signal")))


def bollinger_reversion(g: _GraphBuilder, window: int, num_std: float) -> None:
    feed = g.feed()
    bb = _series(g, feed, "bollinger_bands", {"window": window, "num_std": num_std})
    g.buy(_cross(g, "cross_below", (feed, "close"), (bb, "lower")))
    g.close(_cross(g, "cross_above", (feed, "close"), (bb, "middle")))


def supertrend_flip(g: _GraphBuilder, window: int, multiplier: float) -> None:
    feed = g.feed()
    st = _hlc(g, feed, "supertrend", {"window": window, "multiplier": multiplier})
    zero = _const(g, 0.0)
    g.buy(_cross(g, "cross_above", (st, "direction"), (zero, "value")))
    g.close(_cross(g, "cross_below", (st, "direction"), (zero, "value")))


def stochastic_reversal(g: _GraphBuilder, k_window: int, low: float, high: float) -> None:
    feed = g.feed()
    st = _hlc(g, feed, "stochastic", {"k_window": k_window, "d_window": 3})
    g.buy(_cross(g, "cross_above", (st, "k"), (_const(g, low), "value")))
    g.close(_cross(g, "cross_below", (st, "k"), (_const(g, high), "value")))


def adx_trend(g: _GraphBuilder, fast: int, slow: int, adx_floor: float) -> None:
    feed = g.feed()
    f = _series(g, feed, "ema", {"window": fast, "source": "close"})
    s = _series(g, feed, "ema", {"window": slow, "source": "close"})
    adx = _hlc(g, feed, "adx", {"window": 14})
    up = _cross(g, "cross_above", (f, "value"), (s, "value"))
    trending = g.node("gt", "LOGIC")
    g.wire(adx, "adx", trending, "left")
    g.wire(_const(g, adx_floor), "value", trending, "right")
    both = g.node("and", "LOGIC")
    g.wire(up, "out", both, "a")
    g.wire(trending, "out", both, "b")
    g.buy(both)
    g.close(_cross(g, "cross_below", (f, "value"), (s, "value")))


def keltner_breakout(g: _GraphBuilder, window: int, multiplier: float) -> None:
    feed = g.feed()
    kc = _hlc(g, feed, "keltner_channels", {"window": window, "multiplier": multiplier})
    g.buy(_cross(g, "cross_above", (feed, "close"), (kc, "upper")))
    g.close(_cross(g, "cross_below", (feed, "close"), (kc, "middle")))


def cci_reversal(g: _GraphBuilder, window: int, level: float) -> None:
    feed = g.feed()
    cci = _hlc(g, feed, "cci", {"window": window})
    g.buy(_cross(g, "cross_above", (cci, "value"), (_const(g, -level), "value")))
    g.close(_cross(g, "cross_below", (cci, "value"), (_const(g, level), "value")))


def williams_reversal(g: _GraphBuilder, window: int) -> None:
    feed = g.feed()
    wr = _hlc(g, feed, "williams_r", {"window": window})
    g.buy(_cross(g, "cross_above", (wr, "value"), (_const(g, -80.0), "value")))
    g.close(_cross(g, "cross_below", (wr, "value"), (_const(g, -20.0), "value")))


def aroon_cross(g: _GraphBuilder, window: int) -> None:
    feed = g.feed()
    ar = g.node("aroon", "INDICATOR", {"window": window})
    g.wire(feed, "high", ar, "high")
    g.wire(feed, "low", ar, "low")
    g.buy(_cross(g, "cross_above", (ar, "up"), (ar, "down")))
    g.close(_cross(g, "cross_below", (ar, "up"), (ar, "down")))


def ichimoku_tk(g: _GraphBuilder, tenkan: int, kijun: int) -> None:
    feed = g.feed()
    ic = _hlc(g, feed, "ichimoku_cloud", {"tenkan": tenkan, "kijun": kijun, "senkou_b": kijun * 2})
    g.buy(_cross(g, "cross_above", (ic, "tenkan"), (ic, "kijun")))
    g.close(_cross(g, "cross_below", (ic, "tenkan"), (ic, "kijun")))


def psar_flip(g: _GraphBuilder, step: float, max_step: float) -> None:
    feed = g.feed()
    ps = _hlc(g, feed, "psar", {"step": step, "max_step": max_step})
    g.buy(_cross(g, "cross_above", (feed, "close"), (ps, "value")))
    g.close(_cross(g, "cross_below", (feed, "close"), (ps, "value")))


def hma_trend(g: _GraphBuilder, window: int) -> None:
    feed = g.feed()
    h = _series(g, feed, "hma", {"window": window, "source": "close"})
    g.buy(_cross(g, "cross_above", (feed, "close"), (h, "value")))
    g.close(_cross(g, "cross_below", (feed, "close"), (h, "value")))


def stoch_rsi_cross(g: _GraphBuilder, window: int) -> None:
    feed = g.feed()
    sr = _series(
        g, feed, "stoch_rsi",
        {"rsi_window": window, "stoch_window": window, "k_smooth": 3, "d_smooth": 3},
    )
    g.buy(_cross(g, "cross_above", (sr, "k"), (_const(g, 20.0), "value")))
    g.close(_cross(g, "cross_below", (sr, "k"), (_const(g, 80.0), "value")))


# ---------------------------------------------------------------------------
# The catalog
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class PlatformStrategy:
    """One platform-listed strategy: what it is, where it trades and how it is built."""

    slug: str
    name: str
    description: str
    category: str
    difficulty: str
    tags: Tuple[str, ...]
    symbol: str
    timeframe: str
    risk: Mapping[str, float]
    logic: Callable[..., None]
    params: Mapping[str, Any] = field(default_factory=dict)
    risk_classification: str = "moderate"
    limitations: str = ""
    #: The indicator technique, for maintainers only. Never published: a listing's name and
    #: description say what market and risk a strategy trades, not the rules it trades by.
    technique: str = ""


_TREND_RISK = {"position_size_pct": 0.1, "stop_loss_pct": 0.03, "take_profit_pct": 0.08}
_SWING_RISK = {"position_size_pct": 0.1, "stop_loss_pct": 0.04, "take_profit_pct": 0.1}
_REVERSION_RISK = {"position_size_pct": 0.1, "stop_loss_pct": 0.025, "take_profit_pct": 0.05}
_BREAKOUT_RISK = {"position_size_pct": 0.1, "stop_loss_pct": 0.035, "take_profit_pct": 0.09}

_TREND_LIMITS = (
    "Trend-following: it gives back part of each move before exiting, and can lose "
    "repeatedly in sideways, choppy markets."
)
_REVERSION_LIMITS = (
    "Mean reversion: it buys weakness, so in a sustained downtrend it can enter repeatedly "
    "and rely on its stop-loss to cap each loss."
)
_BREAKOUT_LIMITS = (
    "Breakout: many breakouts fail and reverse, so it depends on a minority of large winners "
    "to cover frequent small losses."
)


def regime_filtered(inner: Callable[..., None]) -> Callable[..., None]:
    """``inner`` traded only in an up-trend: its entries need the close above a long EMA, and
    a close crossing below that EMA also exits. Long-only spot cannot profit from a falling
    market, so this keeps the strategy out of one instead of buying every dip into it."""

    def logic(g: _GraphBuilder, regime: int = 200, **params: Any) -> None:
        feed = g.feed()
        trend = _series(g, feed, "ema", {"window": regime, "source": "close"})
        above = g.node("gt", "LOGIC")
        g.wire(feed, "close", above, "left")
        g.wire(trend, "value", above, "right")
        broke = _cross(g, "cross_below", (feed, "close"), (trend, "value"))
        real_buy, real_close = g.buy, g.close

        def buy(signal: str, signal_port: str = "out") -> None:
            both = g.node("and", "LOGIC")
            g.wire(signal, signal_port, both, "a")
            g.wire(above, "out", both, "b")
            real_buy(both)

        def close(signal: str, signal_port: str = "out") -> None:
            either = g.node("or", "LOGIC")
            g.wire(signal, signal_port, either, "a")
            g.wire(broke, "out", either, "b")
            real_close(either)

        g.buy, g.close = buy, close  # type: ignore[method-assign]
        try:
            inner(g, **params)
        finally:
            g.buy, g.close = real_buy, real_close  # type: ignore[method-assign]

    logic.__name__ = f"regime_{inner.__name__}"
    return logic


#: The public codename of each entry. A name says nothing about the rules a strategy trades by.
_CODENAMES: Dict[str, str] = {
    "ema-9-21-btc-1h": "Orion",
    "ema-12-26-eth-1h": "Vega",
    "ema-20-50-sol-15m": "Altair",
    "rsi-rev-btc-1h": "Rigel",
    "rsi-rev-eth-15m": "Sirius",
    "rsi-rev-sol-15m": "Polaris",
    "rsi-mom-bnb-1h": "Deneb",
    "donchian-20-btc-1h": "Antares",
    "donchian-20-sol-1h": "Capella",
    "donchian-40-eth-1h": "Arcturus",
    "macd-btc-1h": "Procyon",
    "macd-eth-1h": "Spica",
    "macd-xrp-1h": "Aldebaran",
    "bb-rev-btc-1h": "Betelgeuse",
    "bb-rev-eth-15m": "Canopus",
    "bb-rev-bnb-1h": "Achernar",
    "supertrend-btc-1h": "Bellatrix",
    "supertrend-sol-15m": "Castor",
    "supertrend-eth-15m": "Pollux",
    "stoch-rev-eth-1h": "Regulus",
    "stoch-rev-xrp-1h": "Mira",
    "adx-trend-btc-1h": "Electra",
    "adx-trend-sol-1h": "Alnilam",
    "keltner-btc-1h": "Mintaka",
    "keltner-bnb-1h": "Saiph",
    "cci-rev-eth-1h": "Hadar",
    "cci-rev-sol-1h": "Shaula",
    "williams-btc-1h": "Nunki",
    "aroon-eth-1h": "Alphard",
    "aroon-xrp-4h": "Mizar",
    "ichimoku-btc-1h": "Alcor",
    "ichimoku-sol-1h": "Dubhe",
    "psar-eth-1h": "Merak",
    "psar-bnb-4h": "Algol",
    "hma-55-btc-1h": "Fomalhaut",
    "hma-55-xrp-1h": "Hamal",
    "stochrsi-bnb-1h": "Markab",
}

_STYLE_PHRASE = {
    "trend": "trend-following",
    "swing": "swing trend-following",
    "reversion": "mean-reversion",
    "breakout": "breakout",
}


def _entry(
    slug: str,
    technique: str,
    logic: Callable[..., None],
    params: Mapping[str, Any],
    symbol: str,
    timeframe: str,
    *,
    style: str,
    how: str,
    difficulty: str = "intermediate",
) -> PlatformStrategy:
    risk, limits, category, risk_class = {
        "trend": (_TREND_RISK, _TREND_LIMITS, "trend_following", "moderate"),
        "swing": (_SWING_RISK, _TREND_LIMITS, "trend_following", "moderate"),
        "reversion": (_REVERSION_RISK, _REVERSION_LIMITS, "mean_reversion", "moderate"),
        "breakout": (_BREAKOUT_RISK, _BREAKOUT_LIMITS, "momentum", "aggressive"),
    }[style]
    base = symbol.split("/")[0]
    return PlatformStrategy(
        slug=slug,
        name=f"VyomQuant {_CODENAMES[slug]} · {symbol} {timeframe}",
        description=(
            f"A systematic {_STYLE_PHRASE[style]} strategy, built and run by VyomQuant. Its entry "
            "and exit rules are proprietary: subscribers run it on VyomQuant's servers and never "
            f"receive its logic. Trades {symbol} spot on the {timeframe} chart, long only, sized at 10% of "
            f"equity per entry with a {risk['stop_loss_pct'] * 100:g}% stop-loss and a "
            f"{risk['take_profit_pct'] * 100:g}% take-profit. Published by VyomQuant; the "
            "figures shown are backtest results on historical data, not live trading."
        ),
        category=category,
        difficulty=difficulty,
        tags=("platform", style, base.lower(), timeframe),
        symbol=symbol,
        timeframe=timeframe,
        risk=dict(risk),
        logic=logic,
        params=dict(params),
        risk_classification=risk_class,
        limitations=limits,
        technique=f"{technique}: {how}",
    )


_EMA_HOW = "Buys when the fast EMA crosses above the slow EMA and exits on the cross back down."
_RSI_REV_HOW = "Buys when RSI drops into oversold territory and exits once it recovers to overbought."
_RSI_MOM_HOW = "Buys when RSI climbs through its momentum threshold and exits when momentum fades."
_DONCH_HOW = "Buys a close above the prior channel high and exits below the channel midline."
_MACD_HOW = "Buys when the MACD line crosses above its signal line and exits on the opposite cross."
_BB_HOW = "Buys a close below the lower Bollinger Band and exits when price returns to the middle band."
_ST_HOW = "Buys when Supertrend flips to an up-trend and exits when it flips back down."
_STOCH_HOW = "Buys when the Stochastic %K leaves oversold and exits when it falls out of overbought."
_ADX_HOW = "Buys an EMA crossover only when ADX confirms a trending market, and exits on the cross back."
_KC_HOW = "Buys a close above the upper Keltner Channel and exits below its middle line."
_CCI_HOW = "Buys when CCI climbs back above its oversold level and exits as it falls from overbought."
_WR_HOW = "Buys when Williams %R leaves oversold and exits when it drops out of overbought."
_AROON_HOW = "Buys when Aroon Up crosses above Aroon Down and exits on the reverse cross."
_ICHI_HOW = "Buys when the Ichimoku Tenkan-sen crosses above the Kijun-sen and exits on the reverse cross."
_PSAR_HOW = "Buys when price crosses above the Parabolic SAR and exits when it crosses below."
_HMA_HOW = "Buys a close above the Hull moving average and exits on a close back below it."
_SRSI_HOW = "Buys when Stochastic RSI %K leaves oversold and exits when it falls out of overbought."


CATALOG: Tuple[PlatformStrategy, ...] = (
    _entry("ema-9-21-btc-1h", "EMA 9/21 crossover", ema_cross, {"fast": 9, "slow": 21}, "BTC/USDT", "1h", style="trend", how=_EMA_HOW, difficulty="beginner"),
    _entry("ema-12-26-eth-1h", "EMA 12/26 crossover", ema_cross, {"fast": 12, "slow": 26}, "ETH/USDT", "1h", style="trend", how=_EMA_HOW, difficulty="beginner"),
    _entry("ema-20-50-sol-15m", "EMA 20/50 intraday trend", ema_cross, {"fast": 20, "slow": 50}, "SOL/USDT", "15m", style="trend", how=_EMA_HOW, difficulty="beginner"),
    _entry("rsi-rev-btc-1h", "RSI 7 mean reversion", rsi_reversion, {"window": 7, "low": 30.0, "high": 65.0}, "BTC/USDT", "1h", style="reversion", how=_RSI_REV_HOW, difficulty="beginner"),
    _entry("rsi-rev-eth-15m", "RSI 14 mean reversion", rsi_reversion, {"window": 14, "low": 30.0, "high": 65.0}, "ETH/USDT", "15m", style="reversion", how=_RSI_REV_HOW, difficulty="beginner"),
    _entry("rsi-rev-sol-15m", "RSI 7 scalp reversion", rsi_reversion, {"window": 7, "low": 25.0, "high": 70.0}, "SOL/USDT", "15m", style="reversion", how=_RSI_REV_HOW),
    _entry("rsi-mom-bnb-1h", "RSI momentum", rsi_momentum, {"window": 14, "enter": 55.0, "leave": 45.0}, "BNB/USDT", "1h", style="trend", how=_RSI_MOM_HOW),
    _entry("donchian-20-btc-1h", "Donchian 20 breakout", donchian_breakout, {"window": 20}, "BTC/USDT", "1h", style="breakout", how=_DONCH_HOW),
    _entry("donchian-20-sol-1h", "Donchian 20 breakout", donchian_breakout, {"window": 20}, "SOL/USDT", "1h", style="breakout", how=_DONCH_HOW),
    _entry("donchian-40-eth-1h", "Donchian 40 breakout", donchian_breakout, {"window": 40}, "ETH/USDT", "1h", style="breakout", how=_DONCH_HOW, difficulty="advanced"),
    _entry("macd-btc-1h", "MACD signal cross", macd_cross, {"fast": 12, "slow": 26, "signal": 9}, "BTC/USDT", "1h", style="trend", how=_MACD_HOW),
    _entry("macd-eth-1h", "MACD signal cross", macd_cross, {"fast": 12, "slow": 26, "signal": 9}, "ETH/USDT", "1h", style="trend", how=_MACD_HOW),
    _entry("macd-xrp-1h", "MACD signal cross", macd_cross, {"fast": 12, "slow": 26, "signal": 9}, "XRP/USDT", "1h", style="trend", how=_MACD_HOW),
    _entry("bb-rev-btc-1h", "Bollinger band reversion", bollinger_reversion, {"window": 20, "num_std": 2.0}, "BTC/USDT", "1h", style="reversion", how=_BB_HOW),
    _entry("bb-rev-eth-15m", "Bollinger band scalp", bollinger_reversion, {"window": 20, "num_std": 2.0}, "ETH/USDT", "15m", style="reversion", how=_BB_HOW),
    _entry("bb-rev-bnb-1h", "Bollinger band reversion", bollinger_reversion, {"window": 20, "num_std": 2.0}, "BNB/USDT", "1h", style="reversion", how=_BB_HOW),
    _entry("supertrend-btc-1h", "Supertrend 7/1.5", supertrend_flip, {"window": 7, "multiplier": 1.5}, "BTC/USDT", "1h", style="trend", how=_ST_HOW),
    _entry("supertrend-sol-15m", "Supertrend 10/2", supertrend_flip, {"window": 10, "multiplier": 2.0}, "SOL/USDT", "15m", style="trend", how=_ST_HOW),
    _entry("supertrend-eth-15m", "Supertrend 10/2", supertrend_flip, {"window": 10, "multiplier": 2.0}, "ETH/USDT", "15m", style="trend", how=_ST_HOW),
    _entry("stoch-rev-eth-1h", "Stochastic reversal", stochastic_reversal, {"k_window": 14, "low": 20.0, "high": 80.0}, "ETH/USDT", "1h", style="reversion", how=_STOCH_HOW),
    _entry("stoch-rev-xrp-1h", "Stochastic reversal", stochastic_reversal, {"k_window": 14, "low": 20.0, "high": 80.0}, "XRP/USDT", "1h", style="reversion", how=_STOCH_HOW),
    _entry("adx-trend-btc-1h", "ADX-filtered EMA trend", adx_trend, {"fast": 12, "slow": 26, "adx_floor": 20.0}, "BTC/USDT", "1h", style="trend", how=_ADX_HOW, difficulty="advanced"),
    _entry("adx-trend-sol-1h", "ADX-filtered EMA trend", adx_trend, {"fast": 12, "slow": 26, "adx_floor": 20.0}, "SOL/USDT", "1h", style="trend", how=_ADX_HOW, difficulty="advanced"),
    _entry("keltner-btc-1h", "Keltner channel breakout", keltner_breakout, {"window": 20, "multiplier": 2.0}, "BTC/USDT", "1h", style="breakout", how=_KC_HOW),
    _entry("keltner-bnb-1h", "Keltner channel breakout", keltner_breakout, {"window": 20, "multiplier": 2.0}, "BNB/USDT", "1h", style="breakout", how=_KC_HOW),
    _entry("cci-rev-eth-1h", "CCI reversal", cci_reversal, {"window": 20, "level": 100.0}, "ETH/USDT", "1h", style="reversion", how=_CCI_HOW),
    _entry("cci-rev-sol-1h", "CCI reversal", cci_reversal, {"window": 20, "level": 100.0}, "SOL/USDT", "1h", style="reversion", how=_CCI_HOW),
    _entry("williams-btc-1h", "Williams %R reversal", williams_reversal, {"window": 14}, "BTC/USDT", "1h", style="reversion", how=_WR_HOW),
    _entry("aroon-eth-1h", "Aroon trend cross", aroon_cross, {"window": 25}, "ETH/USDT", "1h", style="trend", how=_AROON_HOW),
    _entry("aroon-xrp-4h", "Aroon trend cross", aroon_cross, {"window": 14}, "XRP/USDT", "4h", style="swing", how=_AROON_HOW),
    _entry("ichimoku-btc-1h", "Ichimoku TK cross", ichimoku_tk, {"tenkan": 9, "kijun": 26}, "BTC/USDT", "1h", style="trend", how=_ICHI_HOW, difficulty="advanced"),
    _entry("ichimoku-sol-1h", "Ichimoku TK cross", ichimoku_tk, {"tenkan": 9, "kijun": 26}, "SOL/USDT", "1h", style="trend", how=_ICHI_HOW, difficulty="advanced"),
    _entry("psar-eth-1h", "Parabolic SAR flip", psar_flip, {"step": 0.02, "max_step": 0.2}, "ETH/USDT", "1h", style="trend", how=_PSAR_HOW),
    _entry("psar-bnb-4h", "Parabolic SAR flip", psar_flip, {"step": 0.02, "max_step": 0.2}, "BNB/USDT", "4h", style="swing", how=_PSAR_HOW),
    _entry("hma-55-btc-1h", "Hull MA 55 trend", hma_trend, {"window": 55}, "BTC/USDT", "1h", style="trend", how=_HMA_HOW),
    _entry("hma-55-xrp-1h", "Hull MA 55 trend", hma_trend, {"window": 55}, "XRP/USDT", "1h", style="trend", how=_HMA_HOW),
    _entry("stochrsi-bnb-1h", "Stochastic RSI reversal", stoch_rsi_cross, {"window": 14}, "BNB/USDT", "1h", style="reversion", how=_SRSI_HOW),
)

_BY_SLUG: Dict[str, PlatformStrategy] = {e.slug: e for e in CATALOG}


def get_entry(slug: str) -> PlatformStrategy:
    try:
        return _BY_SLUG[slug]
    except KeyError:
        raise KeyError(f"No platform strategy is named {slug!r}.") from None


def build_payload(entry: PlatformStrategy) -> Dict[str, Any]:
    """The ``POST /api/strategies`` body for ``entry``: name, graph, risk and market."""
    symbol = normalise_symbol(entry.symbol, entry.symbol)
    g = _GraphBuilder(symbol, entry.timeframe)
    entry.logic(g, **entry.params)
    return {
        "name": entry.name,
        "schema_version": 2,
        "nodes": g.nodes,
        "edges": g.edges,
        "risk": dict(entry.risk),
        "symbol": symbol,
        "timeframe": entry.timeframe,
    }


def catalog_slugs() -> List[str]:
    return [e.slug for e in CATALOG]


# ---------------------------------------------------------------------------
# The backtest plan every entry is measured under
# ---------------------------------------------------------------------------

#: Length of one evidence window. Above the evidence validator's 90-day floor
#: (``evidence_validator.MIN_WINDOW_DAYS``) with room for a partial first or last bar.
EVIDENCE_WINDOW_DAYS = 100

#: How many evidence windows each listing submits: the validator's floor
#: (``evidence_validator.MIN_CONDITIONS``).
EVIDENCE_WINDOW_COUNT = 5

#: The production backtester's bar cap (``backtest_runtime._BACKTEST_BAR_CAP``), less a margin, so
#: a headline run is sized to cover its window rather than be silently truncated by the cap.
_HEADLINE_MAX_BARS = 9_900

_MINUTES = {"15m": 15, "1h": 60, "4h": 240}


def evidence_windows(anchor: date) -> List[Tuple[date, date]]:
    """Five back-to-back, non-overlapping windows ending on ``anchor``, oldest first.

    Each window is ``EVIDENCE_WINDOW_DAYS`` calendar days, start and end inclusive, and the next
    one starts the day after the previous one ends, so no two overlap at all (the validator
    permits up to 25%).
    """
    windows = []
    end = anchor
    for _ in range(EVIDENCE_WINDOW_COUNT):
        start = end - timedelta(days=EVIDENCE_WINDOW_DAYS - 1)
        windows.append((start, end))
        end = start - timedelta(days=1)
    return list(reversed(windows))


def headline_window(entry: PlatformStrategy, anchor: date) -> Tuple[date, date]:
    """The single long run whose figures the listing card shows.

    It spans the five evidence windows, shortened from the start where the timeframe would
    exceed the backtester's bar cap, so the run covers exactly the period it reports.
    """
    first_start = evidence_windows(anchor)[0][0]
    span_days = (anchor - first_start).days + 1
    cap_days = (_HEADLINE_MAX_BARS * _MINUTES[entry.timeframe]) // (24 * 60)
    days = min(span_days, cap_days)
    return anchor - timedelta(days=days - 1), anchor
