"""F4: TradingView alerts as a strategy's signal source.

THE RULE THIS FEATURE IS BUILT AROUND
    VyomQuant is algo-only: no order is placed except by a deployed bot (``BotRunner``),
    and direct order endpoints refuse (``routers/orders.py``). So an alert NEVER places an
    order. It is queued for the user's running deployment of one strategy, and that bot
    turns it into an order on its next tick, through the SAME path every other bot order
    takes: the paid-period check, paper plan limits, the deployment's execution limits, the
    portfolio limits, the per-strategy risk engine (kill switches included), live
    entitlement, and the signal-trace audit. Nothing here can skip one of those, because
    nothing here places anything.

WHAT A TRADINGVIEW STRATEGY IS
    An ordinary builder strategy (so it saves, versions, deploys, pauses and stops like any
    other) whose graph never signals by itself: its buy and exit are wired to
    ``close crosses close``, which is never true. What marks it is the ``client_tag`` on its
    two action nodes (``tradingview_entry`` / ``tradingview_exit``), which the canonical
    graph keeps. The entry node's ``quantity`` (percent of equity) sizes every buy.

THE WEBHOOK
    One secret URL per strategy: ``POST /api/webhooks/tradingview/{token}``. TradingView
    cannot send custom headers, so the token in the path IS the credential; only its SHA-256
    is stored, it is shown once, and it can be rotated (which kills the old URL). The body is
    TradingView's alert message: ``{"action": "buy" | "sell" | "exit", "id": "..."}``, or
    just the word ``buy`` / ``sell`` / ``exit``. ``sell`` and ``exit`` both close the whole
    position: spot has no short.

STALE AND REPEATED ALERTS
    A queued alert older than :data:`MAX_ALERT_AGE_SECONDS` when the bot reaches it is
    dropped, not traded: a signal from minutes ago is a different trade. An alert carrying an
    ``id`` already seen for that webhook in the last day is accepted but not queued again.
"""

from __future__ import annotations

import hashlib
import json
import logging
import secrets
import time
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Dict, Mapping, Optional

logger = logging.getLogger(__name__)

ENTRY_TAG = "tradingview_entry"
EXIT_TAG = "tradingview_exit"
ACTIONS = {"buy": "BUY", "long": "BUY", "sell": "CLOSE", "exit": "CLOSE", "close": "CLOSE"}
MAX_BODY_BYTES = 2048
MAX_ALERT_AGE_SECONDS = 120
QUEUE_MAX = 20
QUEUE_TTL_SECONDS = 3600
SEEN_TTL_SECONDS = 86400
QUEUE_KEY = "vq:tv:alerts:"
SEEN_KEY = "vq:tv:seen:"
DEFAULT_ENTRY_PCT = 10
TIMEFRAMES = ("1m", "5m", "15m", "30m", "1h", "4h", "1d")


class AlertError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


# ---------------------------------------------------------------------------
# Tokens
# ---------------------------------------------------------------------------


def new_token() -> str:
    return secrets.token_urlsafe(32)


def token_hash(token: str) -> str:
    return hashlib.sha256(str(token).encode("utf-8")).hexdigest()


# ---------------------------------------------------------------------------
# The strategy
# ---------------------------------------------------------------------------


def build_strategy_payload(*, symbol: str, timeframe: str, name: Optional[str], entry_pct: float) -> Dict[str, Any]:
    """A body for ``POST /api/strategies``: a graph that only alerts can trade."""
    return never_signalling_payload(
        symbol=symbol, timeframe=timeframe, entry_pct=entry_pct,
        entry_tag=ENTRY_TAG, exit_tag=EXIT_TAG,
        name=name, default_name="TradingView",
    )


def never_signalling_payload(
    *,
    symbol: str,
    timeframe: str,
    entry_pct: float,
    entry_tag: str,
    exit_tag: str,
    name: Optional[str],
    default_name: str,
) -> Dict[str, Any]:
    """A builder strategy whose graph never signals by itself; its orders come from a queue.

    Shared by F4 (TradingView alerts) and F5 (copy trading). The two action nodes carry
    ``entry_tag`` / ``exit_tag`` as their ``client_tag``; the entry node's ``quantity`` is
    the percent of equity an entry may use.
    """
    from backend_app.backend.strategy_templates import _GraphBuilder, normalise_symbol

    sym = normalise_symbol(symbol, "BTC/USDT")
    tf = (timeframe or "1m").strip()
    if tf not in TIMEFRAMES:
        raise AlertError("INVALID_TIMEFRAME", f"Timeframe must be one of {', '.join(TIMEFRAMES)}.")
    pct = float(entry_pct)
    if not 0 < pct <= 100:
        raise AlertError("INVALID_ENTRY_SIZE", "Entry size must be between 0 and 100 percent of equity.")

    g = _GraphBuilder(sym, tf)
    feed = g.feed()
    # `close` crossing `close` is never true, so the graph itself never signals: every
    # order this strategy makes comes from its queue.
    never_up = g.node("cross_above", "LOGIC")
    never_down = g.node("cross_below", "LOGIC")
    for gate in (never_up, never_down):
        g.wire(feed, "close", gate, "fast")
        g.wire(feed, "close", gate, "slow")
    g.buy(never_up)
    g.close(never_down)
    for node in g.nodes:
        params = node["params"]
        if node["block_id"] == "action_buy_market":
            params["client_tag"] = entry_tag
            params["quantity"] = pct
        elif node["block_id"] == "action_sell_market":
            params["client_tag"] = exit_tag
    return {
        "name": (name or "").strip()[:120] or f"{default_name} · {sym} {tf}",
        "schema_version": 2,
        "nodes": g.nodes,
        "edges": g.edges,
        "symbol": sym,
        "timeframe": tf,
    }


def _nodes(graph: Any):
    nodes = graph.get("nodes") if isinstance(graph, Mapping) else None
    return [n for n in (nodes or []) if isinstance(n, Mapping)]


def _tag(node: Mapping[str, Any]) -> str:
    params = node.get("params") or node.get("config") or {}
    return str(params.get("client_tag") or "") if isinstance(params, Mapping) else ""


def is_tradingview_graph(graph: Any) -> bool:
    return any(_tag(n) == ENTRY_TAG for n in _nodes(graph))


def entry_percent(graph: Any, tag: str = ENTRY_TAG) -> Optional[Decimal]:
    for node in _nodes(graph):
        if _tag(node) == tag:
            params = node.get("params") or node.get("config") or {}
            try:
                pct = Decimal(str(params.get("quantity")))
            except Exception:  # noqa: BLE001
                return None
            return pct if pct.is_finite() and 0 < pct <= 100 else None
    return None


def graph_symbol(graph: Any) -> Optional[str]:
    for node in _nodes(graph):
        if node.get("block_id") == "ohlcv_feed":
            params = node.get("params") or {}
            return str(params.get("symbol") or "").upper() or None
    return None


# ---------------------------------------------------------------------------
# Alerts
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Alert:
    decision: str            # BUY | CLOSE
    alert_id: Optional[str]
    received_at: float

    def to_json(self) -> str:
        return json.dumps({"decision": self.decision, "alert_id": self.alert_id, "received_at": self.received_at})

    @classmethod
    def from_json(cls, raw: Any) -> Optional["Alert"]:
        try:
            data = json.loads(raw.decode() if isinstance(raw, (bytes, bytearray)) else raw)
            return cls(str(data["decision"]), data.get("alert_id"), float(data["received_at"]))
        except Exception:  # noqa: BLE001 - an unreadable queue entry is dropped
            return None


def _compact_symbol(symbol: str) -> str:
    return "".join(ch for ch in str(symbol).upper() if ch.isalnum())


def parse_alert(body: bytes, *, strategy_symbol: Optional[str], now: Optional[float] = None) -> Alert:
    """TradingView's message -> an :class:`Alert`, or :class:`AlertError`."""
    if len(body) > MAX_BODY_BYTES:
        raise AlertError("ALERT_TOO_LARGE", f"An alert message may be at most {MAX_BODY_BYTES} bytes.")
    text = body.decode("utf-8", errors="replace").strip()
    if not text:
        raise AlertError("ALERT_EMPTY", "The alert message is empty.")
    alert_id: Optional[str] = None
    symbol: Optional[str] = None
    if text.startswith("{"):
        try:
            data = json.loads(text)
        except ValueError:
            raise AlertError("ALERT_NOT_JSON", "The alert message starts with { but is not valid JSON.")
        if not isinstance(data, dict):
            raise AlertError("ALERT_NOT_JSON", "The alert message must be a JSON object.")
        action = str(data.get("action") or "").strip().lower()
        raw_id = data.get("id") or data.get("alert_id")
        alert_id = str(raw_id)[:128] if raw_id not in (None, "") else None
        symbol = data.get("symbol") or data.get("ticker")
    else:
        action = text.lower()
    decision = ACTIONS.get(action)
    if decision is None:
        raise AlertError("ALERT_ACTION_UNKNOWN", 'The alert action must be "buy", "sell" or "exit".')
    if symbol and strategy_symbol and _compact_symbol(symbol) != _compact_symbol(strategy_symbol):
        raise AlertError(
            "ALERT_SYMBOL_MISMATCH",
            f"This webhook trades {strategy_symbol}; the alert named {symbol}.",
        )
    return Alert(decision, alert_id, time.time() if now is None else now)


async def _redis():
    from backend_app.core.cache.redis_manager import redis_manager

    return await redis_manager.get_client()


async def first_delivery(webhook_id: str, alert: Alert, *, client: Any = None) -> bool:
    """``False`` when this webhook already received an alert with the same ``id`` today.
    An alert without an ``id`` is always a first delivery."""
    if not alert.alert_id:
        return True
    client = client or await _redis()
    if client is None:
        raise RuntimeError("redis unavailable")
    return bool(await client.set(f"{SEEN_KEY}{webhook_id}:{alert.alert_id}", "1", ex=SEEN_TTL_SECONDS, nx=True))


async def enqueue(deployment_id: str, alert: Alert, *, client: Any = None) -> None:
    """Queue an alert for one deployment's bot."""
    client = client or await _redis()
    if client is None:
        raise RuntimeError("redis unavailable")
    key = QUEUE_KEY + str(deployment_id)
    await client.rpush(key, alert.to_json())
    await client.ltrim(key, -QUEUE_MAX, -1)
    await client.expire(key, QUEUE_TTL_SECONDS)


# ---------------------------------------------------------------------------
# The bot side
# ---------------------------------------------------------------------------


class TradingViewSignalEvaluator:
    """Queued alerts in, at most one order payload per call out, for one deployment.

    The payload has exactly the shape ``GraphSignalEvaluator._to_order`` returns, so the
    bot treats it the same way from there on. F5's ``CopySignalEvaluator`` subclasses this
    with its own queue, message type and sizing.
    """

    QUEUE_PREFIX = QUEUE_KEY
    ENTRY_TAG = ENTRY_TAG
    MAX_AGE_SECONDS = MAX_ALERT_AGE_SECONDS
    LOG_TAG = "[TV]"

    def __init__(self, blueprint: Mapping[str, Any], *, client_factory=None) -> None:
        self.deployment_id = str(blueprint.get("deployment_id") or "")
        self.strategy_id = blueprint.get("strategy_id")
        self.symbol = blueprint.get("symbol")
        self.market_type = str(blueprint.get("market_type") or "spot").lower()
        self.entry_pct = entry_percent(blueprint, self.ENTRY_TAG) or Decimal(DEFAULT_ENTRY_PCT)
        self._client_factory = client_factory or _redis
        self.last_refusal: Optional[str] = None

    @property
    def key(self) -> str:
        return self.QUEUE_PREFIX + self.deployment_id

    def _decode(self, raw: Any) -> Any:
        return Alert.from_json(raw)

    async def has_pending(self) -> bool:
        try:
            client = await self._client_factory()
            return bool(client is not None and await client.llen(self.key))
        except Exception as exc:  # noqa: BLE001 - no queue reachable means no alert to act on
            logger.debug("%s queue unreadable for %s: %s", self.LOG_TAG, self.deployment_id, exc)
            return False

    async def next_order(
        self, *, price: Any, equity: Any, position_base: Any, now: Optional[float] = None
    ) -> Optional[Dict[str, Any]]:
        client = await self._client_factory()
        if client is None:
            return None
        now = time.time() if now is None else now
        while True:
            raw = await client.lpop(self.key)
            if raw is None:
                return None
            alert = self._decode(raw)
            if alert is None:
                continue
            if now - alert.received_at > self.MAX_AGE_SECONDS:
                self.last_refusal = f"SIGNAL_STALE: received {int(now - alert.received_at)}s ago"
                logger.warning("%s %s: dropped a stale signal (%s)", self.LOG_TAG, self.deployment_id, self.last_refusal)
                continue
            order = self._to_order(alert, price=price, equity=equity, position_base=position_base)
            if order is not None:
                return order

    def _to_order(self, alert: Alert, *, price: Any, equity: Any, position_base: Any) -> Optional[Dict[str, Any]]:
        try:
            px, eq = Decimal(str(price)), Decimal(str(equity))
            position = Decimal(str(position_base or 0))
        except Exception:  # noqa: BLE001
            self.last_refusal = "SIZE_UNRESOLVABLE"
            return None
        if alert.decision == "BUY":
            if px <= 0 or eq <= 0:
                self.last_refusal = "SIZE_UNRESOLVABLE"
                return None
            qty = eq * self.entry_pct / Decimal(100) / px
            side, reduce_only = "buy", False
        else:
            if position <= 0:
                self.last_refusal = "NOTHING_TO_CLOSE"
                return None
            qty, side, reduce_only = position, "sell", True
        if qty <= 0:
            self.last_refusal = "SIZE_UNRESOLVABLE"
            return None
        self.last_refusal = None
        return {
            "user_id": None,
            "strategy_id": self.strategy_id,
            "symbol": self.symbol,
            "side": side,
            "qty": float(qty),
            "reduce_only": reduce_only,
            "order_type": "market",
            "signal_id": alert.alert_id,
            "source": "tradingview",
        }
