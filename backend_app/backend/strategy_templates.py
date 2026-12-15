"""Starter strategy templates (F1): real builder graphs, not a separate code path.

A template is a recipe that produces a **schema version 2 canonical graph** made of
blocks from the published registry. Nothing here runs, saves or backtests a strategy:
the client receives the graph from ``GET /api/strategy-templates/{id}/graph`` and saves
it through the ordinary ``POST /api/strategies`` route, so the same compiler, quota,
rate limit, version history and backtest pipeline apply to a template as to a graph
drawn by hand. A template that the compiler would refuse is a bug in this file, and
``tests/test_f1_strategy_templates.py`` compiles every one of them to prove it is not.

Every build mints fresh node and edge ids, so two strategies made from one template
share no identifiers, and the market (symbol, timeframe) is the caller's choice; the
template only supplies defaults.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional, Tuple

from backend_app.backend.strategy_dag.schema import new_edge_id, new_node_id

#: Timeframes a template may be built for. A subset of what the feed accepts, chosen so
#: the default indicator windows stay meaningful (no 1-second bars, no monthly bars).
TEMPLATE_TIMEFRAMES: Tuple[str, ...] = ("1m", "5m", "15m", "30m", "1h", "4h", "1d")

#: ``BASE/QUOTE`` with upper-case alphanumerics, e.g. ``BTC/USDT``. Anything else is a
#: 422 at the route rather than a graph the validator would refuse later.
SYMBOL_PATTERN = re.compile(r"^[A-Z0-9]{2,15}/[A-Z0-9]{2,10}$")


class TemplateError(ValueError):
    """A template id, symbol or timeframe the caller asked for that cannot be built."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


@dataclass(frozen=True)
class StrategyTemplate:
    id: str
    name: str
    summary: str
    how_it_works: str
    difficulty: str
    style: str
    default_symbol: str
    default_timeframe: str
    risk: Dict[str, float]
    build: Callable[["_GraphBuilder"], None]

    def catalog_entry(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "name": self.name,
            "summary": self.summary,
            "how_it_works": self.how_it_works,
            "difficulty": self.difficulty,
            "style": self.style,
            "default_symbol": self.default_symbol,
            "default_timeframe": self.default_timeframe,
            "risk": dict(self.risk),
            "timeframes": list(TEMPLATE_TIMEFRAMES),
        }


class _GraphBuilder:
    """Collects nodes and edges with freshly minted ids."""

    def __init__(self, symbol: str, timeframe: str) -> None:
        self.symbol = symbol
        self.timeframe = timeframe
        self.nodes: List[Dict[str, Any]] = []
        self.edges: List[Dict[str, Any]] = []

    def node(self, block_id: str, category: str, params: Optional[Dict[str, Any]] = None) -> str:
        node_id = new_node_id()
        self.nodes.append(
            {"id": node_id, "block_id": block_id, "category": category, "params": dict(params or {})}
        )
        return node_id

    def wire(self, source: str, source_port: str, target: str, target_port: str) -> None:
        self.edges.append(
            {
                "id": new_edge_id(),
                "source": source,
                "target": target,
                "source_port": source_port,
                "target_port": target_port,
            }
        )

    def feed(self) -> str:
        return self.node(
            "ohlcv_feed",
            "DATA",
            {
                "symbol": self.symbol,
                "timeframe": self.timeframe,
                "market_type": "spot",
                "mode": "streaming",
            },
        )

    def buy(self, signal: str, signal_port: str = "out") -> None:
        buy = self.node(
            "action_buy_market",
            "ACTION",
            {"quantity_type": "percent_of_equity", "quantity": 10, "client_tag": "template_entry"},
        )
        self.wire(signal, signal_port, buy, "signal")

    def close(self, signal: str, signal_port: str = "out") -> None:
        # The exit is a reduce-only market sell sized at 100% of equity, which every spot
        # path caps at the holding (``deployment_runtime._to_order`` live,
        # ``_spot_sell_capped_at_holding`` on paper), so it closes the whole position and
        # can never open a short. Not ``action_close_position``: the backtest adapter
        # executes exit blocks as a hold, so an exit authored with it would never fire in
        # the backtest a new user runs first (pinned by the template test suite).
        close = self.node(
            "action_sell_market",
            "ACTION",
            {
                "quantity_type": "percent_of_equity",
                "quantity": 100,
                "reduce_only": True,
                "client_tag": "template_exit",
            },
        )
        self.wire(signal, signal_port, close, "signal")


# ---------------------------------------------------------------------------
# The templates
# ---------------------------------------------------------------------------


def _ema_crossover(g: _GraphBuilder) -> None:
    feed = g.feed()
    fast = g.node("ema", "INDICATOR", {"window": 9, "source": "close"})
    slow = g.node("ema", "INDICATOR", {"window": 21, "source": "close"})
    g.wire(feed, "close", fast, "series")
    g.wire(feed, "close", slow, "series")
    up = g.node("cross_above", "LOGIC")
    down = g.node("cross_below", "LOGIC")
    for gate in (up, down):
        g.wire(fast, "value", gate, "fast")
        g.wire(slow, "value", gate, "slow")
    g.buy(up)
    g.close(down)


def _rsi_mean_reversion(g: _GraphBuilder) -> None:
    feed = g.feed()
    rsi = g.node("rsi", "INDICATOR", {"window": 14})
    g.wire(feed, "close", rsi, "series")
    oversold = g.node("constant", "MATH", {"value": 30.0})
    overbought = g.node("constant", "MATH", {"value": 70.0})
    # Edge-triggered: one entry when RSI drops through 30, not one per oversold bar, so
    # a long oversold stretch cannot pyramid the position bar after bar.
    enter = g.node("cross_below", "LOGIC")
    leave = g.node("cross_above", "LOGIC")
    g.wire(rsi, "value", enter, "fast")
    g.wire(oversold, "value", enter, "slow")
    g.wire(rsi, "value", leave, "fast")
    g.wire(overbought, "value", leave, "slow")
    g.buy(enter)
    g.close(leave)


def _donchian_breakout(g: _GraphBuilder) -> None:
    feed = g.feed()
    # The highest CLOSE of the previous 20 bars. Shifted one bar: the current close is
    # inside the current window by construction, so an unshifted comparison never fires.
    highest = g.node("highest", "INDICATOR", {"window": 20, "source": "close"})
    g.wire(feed, "close", highest, "series")
    prior_high = g.node("shift", "MATH", {"bars": 1})
    g.wire(highest, "value", prior_high, "a")
    breakout = g.node("cross_above", "LOGIC")
    g.wire(feed, "close", breakout, "fast")
    g.wire(prior_high, "out", breakout, "slow")
    # Exit when the close falls back through the Donchian midline.
    channel = g.node("donchian_channel", "INDICATOR", {"window": 20})
    g.wire(feed, "high", channel, "high")
    g.wire(feed, "low", channel, "low")
    exit_gate = g.node("cross_below", "LOGIC")
    g.wire(feed, "close", exit_gate, "fast")
    g.wire(channel, "middle", exit_gate, "slow")
    g.buy(breakout)
    g.close(exit_gate)


TEMPLATES: Tuple[StrategyTemplate, ...] = (
    StrategyTemplate(
        id="ema_crossover",
        name="EMA crossover (trend following)",
        summary="Buys when the 9-bar EMA crosses above the 21-bar EMA; exits on the cross back down.",
        how_it_works=(
            "Two exponential moving averages of the close. A fast one crossing above a slow "
            "one is read as a new up-trend; crossing back below closes the position."
        ),
        difficulty="beginner",
        style="trend",
        default_symbol="BTC/USDT",
        default_timeframe="1h",
        risk={"position_size_pct": 0.1, "stop_loss_pct": 0.03, "take_profit_pct": 0.06},
        build=_ema_crossover,
    ),
    StrategyTemplate(
        id="rsi_mean_reversion",
        name="RSI mean reversion",
        summary="Buys when RSI(14) drops below 30 (oversold); exits when it rises back above 70.",
        how_it_works=(
            "The relative strength index measures recent gains against recent losses. "
            "Below 30 the market is treated as stretched to the downside and likely to "
            "bounce; above 70 the bounce is treated as done."
        ),
        difficulty="beginner",
        style="mean_reversion",
        default_symbol="ETH/USDT",
        default_timeframe="15m",
        risk={"position_size_pct": 0.1, "stop_loss_pct": 0.02, "take_profit_pct": 0.04},
        build=_rsi_mean_reversion,
    ),
    StrategyTemplate(
        id="donchian_breakout",
        name="Donchian channel breakout",
        summary="Buys a close above the previous 20-bar closing high; exits when price falls back below the channel midline.",
        how_it_works=(
            "A close above the highest close of the previous 20 bars is a breakout. The "
            "Donchian channel midline (halfway between the 20-bar high and low) is the "
            "line it must hold; closing back below it means the breakout failed."
        ),
        difficulty="intermediate",
        style="breakout",
        default_symbol="SOL/USDT",
        default_timeframe="4h",
        risk={"position_size_pct": 0.1, "stop_loss_pct": 0.04, "take_profit_pct": 0.1},
        build=_donchian_breakout,
    ),
)

_BY_ID: Dict[str, StrategyTemplate] = {t.id: t for t in TEMPLATES}


def list_templates() -> List[Dict[str, Any]]:
    """The catalog: what each template does and its defaults. No graphs."""
    return [t.catalog_entry() for t in TEMPLATES]


def get_template(template_id: str) -> StrategyTemplate:
    template = _BY_ID.get(template_id)
    if template is None:
        raise TemplateError("TEMPLATE_NOT_FOUND", f"No strategy template is named {template_id!r}.")
    return template


def normalise_symbol(raw: Optional[str], default: str) -> str:
    symbol = (raw or default).strip().upper().replace("-", "/")
    if "/" not in symbol and symbol.endswith("USDT") and len(symbol) > 4:
        symbol = f"{symbol[:-4]}/USDT"
    if not SYMBOL_PATTERN.match(symbol):
        raise TemplateError(
            "INVALID_SYMBOL", "Symbol must look like BTC/USDT (base and quote, separated by '/')."
        )
    return symbol


def build_strategy_payload(
    template_id: str,
    *,
    symbol: Optional[str] = None,
    timeframe: Optional[str] = None,
    name: Optional[str] = None,
) -> Dict[str, Any]:
    """A body ready for ``POST /api/strategies``: name, graph, risk, template provenance."""
    template = get_template(template_id)
    resolved_symbol = normalise_symbol(symbol, template.default_symbol)
    resolved_timeframe = (timeframe or template.default_timeframe).strip()
    if resolved_timeframe not in TEMPLATE_TIMEFRAMES:
        raise TemplateError(
            "INVALID_TIMEFRAME",
            f"Timeframe must be one of {', '.join(TEMPLATE_TIMEFRAMES)}.",
        )

    builder = _GraphBuilder(resolved_symbol, resolved_timeframe)
    template.build(builder)

    display_name = (name or "").strip()[:120] or (
        f"{template.name.split(' (')[0]} · {resolved_symbol} {resolved_timeframe}"
    )
    return {
        "name": display_name,
        "schema_version": 2,
        "nodes": builder.nodes,
        "edges": builder.edges,
        "risk": dict(template.risk),
        "symbol": resolved_symbol,
        "timeframe": resolved_timeframe,
        "template_id": template.id,
    }
