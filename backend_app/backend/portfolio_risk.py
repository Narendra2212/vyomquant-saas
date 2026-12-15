"""F2: portfolio-level risk across all of a user's running bots.

Every bot used to judge an order against its OWN position and its OWN P&L only, so three
bots each inside their own limits could together hold three times what the trader meant
to risk. This module adds one check that sees the whole book, and runs it BEFORE the
per-strategy checks (``risk_manager.validate_trade_request``), on every order that can
increase exposure. Reduce-only orders are never refused here: a limit that stopped a bot
from getting smaller would be making risk worse.

The three limits a trader may set (``portfolio_risk_limits``, all optional):

``max_total_exposure_usd``
    The cost basis of every open bot position in this environment, plus the new order.
``max_daily_loss_usd``
    The current loss on open bot positions, marked to the latest price, plus the losses
    realised by today's (UTC) exits. When it reaches the limit, new entries stop for the
    day. Exits keep working.
``max_asset_concentration_pct``
    The share of ``max_total_exposure_usd`` any one base asset (BTC, ETH, ...) may take,
    summed across every bot trading it. Requires a total-exposure limit to be a share of.

WHAT "THE BOOK" IS, PRECISELY
    The net filled quantity of each running deployment (``strategy_deployments.status`` in
    :data:`ACTIVE_DEPLOYMENT_STATUSES`) in ONE environment, rebuilt from its own fills in
    ``signals``, which is the same source the bot rebuilds its own position from (POS-01).
    Paper and live are never mixed. Coins a user holds that no bot bought are not counted:
    they are the user's, not a strategy's.

MARKS
    The order's own symbol is marked at the price the bot is about to trade at. Other
    symbols use the latest price a running bot published (:func:`publish_mark`, a Redis key
    with a short TTL), and failing that the most recent fill price of that symbol in the
    book. The snapshot reports which source each mark came from.

FAILURE POLICY
    A user with no limits set costs nothing: no read is made. A user WITH limits whose book
    cannot be read is refused opening orders (fail closed), with the reason, because a limit
    that silently stops applying when the database hiccups is not a limit.
"""

from __future__ import annotations

import inspect
import logging
import math
from dataclasses import dataclass, field
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any, Dict, Iterable, List, Mapping, Optional, Tuple

logger = logging.getLogger(__name__)

LIMITS_TABLE = "portfolio_risk_limits"

#: Same set ``strategy_service`` uses for "this deployment is live in some sense".
ACTIVE_DEPLOYMENT_STATUSES: Tuple[str, ...] = (
    "deploying", "deployed", "pending", "queued", "starting", "restarting",
    "running", "active", "paused",
)

#: How long a published mark is trusted. A bot ticks at least every bar; five minutes
#: covers a 1m-5m bot comfortably and stops a dead bot's price being used for long.
MARK_TTL_SECONDS = 300
MARK_KEY_PREFIX = "vq:portfolio_risk:mark:"

LIMIT_FIELDS: Tuple[str, ...] = (
    "max_total_exposure_usd",
    "max_daily_loss_usd",
    "max_asset_concentration_pct",
)

# Refusal codes, stable for the UI and the signal trace.
REJECT_TOTAL_EXPOSURE = "PORTFOLIO_MAX_EXPOSURE"
REJECT_DAILY_LOSS = "PORTFOLIO_DAILY_LOSS"
REJECT_CONCENTRATION = "PORTFOLIO_ASSET_CONCENTRATION"
REJECT_UNREADABLE = "PORTFOLIO_STATE_UNREADABLE"


# ---------------------------------------------------------------------------
# Values
# ---------------------------------------------------------------------------


def _positive(value: Any) -> Optional[float]:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) and number > 0 else None


@dataclass(frozen=True)
class PortfolioLimits:
    max_total_exposure_usd: Optional[float] = None
    max_daily_loss_usd: Optional[float] = None
    max_asset_concentration_pct: Optional[float] = None

    @classmethod
    def from_row(cls, row: Optional[Mapping[str, Any]]) -> "PortfolioLimits":
        row = row or {}
        pct = _positive(row.get("max_asset_concentration_pct"))
        return cls(
            max_total_exposure_usd=_positive(row.get("max_total_exposure_usd")),
            max_daily_loss_usd=_positive(row.get("max_daily_loss_usd")),
            max_asset_concentration_pct=min(pct, 100.0) if pct is not None else None,
        )

    @property
    def any_set(self) -> bool:
        return any(getattr(self, name) is not None for name in LIMIT_FIELDS)

    def as_dict(self) -> Dict[str, Optional[float]]:
        return {name: getattr(self, name) for name in LIMIT_FIELDS}


def base_asset(symbol: str) -> str:
    return str(symbol or "").split("/")[0].split("-")[0].split(":")[0].upper()


@dataclass
class _Lot:
    qty: Decimal = Decimal("0")
    cost: Decimal = Decimal("0")  # total cost basis of ``qty``
    last_price: Optional[Decimal] = None
    last_at: str = ""

    @property
    def avg_cost(self) -> Optional[Decimal]:
        return self.cost / self.qty if self.qty > 0 else None


@dataclass
class PortfolioSnapshot:
    """The book in one environment, and every figure the limits are judged on."""

    positions: Dict[str, Dict[str, float]] = field(default_factory=dict)  # symbol -> figures
    exposure_usd: float = 0.0
    exposure_by_asset: Dict[str, float] = field(default_factory=dict)
    open_loss_usd: float = 0.0
    realized_loss_today_usd: float = 0.0
    mark_sources: Dict[str, str] = field(default_factory=dict)

    @property
    def daily_loss_usd(self) -> float:
        return self.open_loss_usd + self.realized_loss_today_usd

    def as_dict(self) -> Dict[str, Any]:
        return {
            "positions": self.positions,
            "exposure_usd": round(self.exposure_usd, 2),
            "exposure_by_asset": {k: round(v, 2) for k, v in self.exposure_by_asset.items()},
            "open_loss_usd": round(self.open_loss_usd, 2),
            "realized_loss_today_usd": round(self.realized_loss_today_usd, 2),
            "daily_loss_usd": round(self.daily_loss_usd, 2),
            "mark_sources": self.mark_sources,
        }


def _dec(value: Any) -> Optional[Decimal]:
    try:
        number = Decimal(str(value))
    except Exception:  # noqa: BLE001 - any unreadable number is absent
        return None
    return number if number.is_finite() else None


def build_snapshot(
    fills: Iterable[Mapping[str, Any]],
    marks: Optional[Mapping[str, float]] = None,
    *,
    today: Optional[str] = None,
) -> PortfolioSnapshot:
    """The book from fill rows (``decision``, ``filled``, ``average_price``, ``symbol``,
    ``deployment_id``, ``executed_at``), oldest first. Pure; no I/O.

    Positions are tracked per (deployment, symbol) at average cost, as each bot tracks its
    own; a sell realises ``(sell price - average cost) x quantity`` and only the part of a
    sell that the deployment actually held counts (spot cannot go short).
    """
    marks = dict(marks or {})
    today = today or datetime.now(timezone.utc).date().isoformat()
    lots: Dict[Tuple[str, str], _Lot] = {}
    realized_today = Decimal("0")

    ordered = sorted(fills, key=lambda r: str(r.get("executed_at") or ""))
    for row in ordered:
        qty = _dec(row.get("filled"))
        price = _dec(row.get("average_price"))
        symbol = str(row.get("symbol") or "").upper()
        if qty is None or qty <= 0 or price is None or price <= 0 or not symbol:
            continue
        key = (str(row.get("deployment_id") or ""), symbol)
        lot = lots.setdefault(key, _Lot())
        lot.last_price = price
        lot.last_at = str(row.get("executed_at") or "")
        if str(row.get("decision") or "").upper() == "BUY":
            lot.qty += qty
            lot.cost += qty * price
            continue
        sold = min(qty, lot.qty)
        if sold <= 0:
            continue
        avg = lot.avg_cost or price
        if lot.last_at[:10] == today:
            realized_today += (price - avg) * sold
        lot.cost -= avg * sold
        lot.qty -= sold

    snap = PortfolioSnapshot()
    latest_fill_price: Dict[str, Tuple[str, Decimal]] = {}
    for (_dep, symbol), lot in lots.items():
        if lot.last_price is not None and lot.last_at >= latest_fill_price.get(symbol, ("", Decimal(0)))[0]:
            latest_fill_price[symbol] = (lot.last_at, lot.last_price)

    by_symbol: Dict[str, Dict[str, Decimal]] = {}
    for (_dep, symbol), lot in lots.items():
        if lot.qty <= 0:
            continue
        agg = by_symbol.setdefault(symbol, {"qty": Decimal(0), "cost": Decimal(0)})
        agg["qty"] += lot.qty
        agg["cost"] += lot.cost

    for symbol, agg in by_symbol.items():
        if symbol in marks and marks[symbol] and marks[symbol] > 0:
            mark = Decimal(str(marks[symbol]))
            snap.mark_sources[symbol] = "live"
        else:
            mark = latest_fill_price[symbol][1]
            snap.mark_sources[symbol] = "last_fill"
        value = agg["qty"] * mark
        loss = max(Decimal(0), agg["cost"] - value)
        snap.positions[symbol] = {
            "quantity": float(agg["qty"]),
            "cost_basis_usd": round(float(agg["cost"]), 2),
            "mark": float(mark),
            "market_value_usd": round(float(value), 2),
        }
        snap.exposure_usd += float(agg["cost"])
        asset = base_asset(symbol)
        snap.exposure_by_asset[asset] = snap.exposure_by_asset.get(asset, 0.0) + float(agg["cost"])
        snap.open_loss_usd += float(loss)

    snap.realized_loss_today_usd = float(max(Decimal(0), -realized_today))
    return snap


@dataclass(frozen=True)
class PortfolioDecision:
    allowed: bool
    code: Optional[str] = None
    message: str = ""

    @classmethod
    def allow(cls) -> "PortfolioDecision":
        return cls(True)


def evaluate(
    limits: PortfolioLimits,
    snapshot: PortfolioSnapshot,
    *,
    symbol: str,
    notional_usd: float,
    reduce_only: bool,
) -> PortfolioDecision:
    """Whether one order may go, against the whole book. Pure."""
    if reduce_only or not limits.any_set:
        return PortfolioDecision.allow()
    notional = max(0.0, float(notional_usd or 0.0))

    if limits.max_daily_loss_usd is not None and snapshot.daily_loss_usd >= limits.max_daily_loss_usd:
        return PortfolioDecision(
            False,
            REJECT_DAILY_LOSS,
            f"Portfolio daily loss ${snapshot.daily_loss_usd:,.2f} has reached your limit of "
            f"${limits.max_daily_loss_usd:,.2f} across all bots. New entries are paused until "
            "00:00 UTC; exits still run.",
        )

    if limits.max_total_exposure_usd is not None:
        after = snapshot.exposure_usd + notional
        if after > limits.max_total_exposure_usd:
            return PortfolioDecision(
                False,
                REJECT_TOTAL_EXPOSURE,
                f"This order (${notional:,.2f}) would take exposure across all bots to "
                f"${after:,.2f}, over your portfolio limit of ${limits.max_total_exposure_usd:,.2f}.",
            )
        if limits.max_asset_concentration_pct is not None:
            asset = base_asset(symbol)
            cap = limits.max_total_exposure_usd * limits.max_asset_concentration_pct / 100.0
            asset_after = snapshot.exposure_by_asset.get(asset, 0.0) + notional
            if asset_after > cap:
                return PortfolioDecision(
                    False,
                    REJECT_CONCENTRATION,
                    f"This order would put ${asset_after:,.2f} in {asset} across all bots, over "
                    f"your {limits.max_asset_concentration_pct:g}% single-asset limit "
                    f"(${cap:,.2f}).",
                )
    return PortfolioDecision.allow()


# ---------------------------------------------------------------------------
# I/O
# ---------------------------------------------------------------------------


async def _run(query: Any) -> List[Dict[str, Any]]:
    res = query.execute()
    res = await res if inspect.isawaitable(res) else res
    return list(getattr(res, "data", None) or [])


async def load_limits(sb: Any, user_id: str) -> PortfolioLimits:
    rows = await _run(
        sb.table("portfolio_risk_limits")
        .select("max_total_exposure_usd, max_daily_loss_usd, max_asset_concentration_pct")
        .eq("user_id", str(user_id))
        .limit(1)
    )
    return PortfolioLimits.from_row(rows[0] if rows else None)


def environment_labels(paper: bool) -> Tuple[str, str]:
    """``(strategy_deployments.environment, signals.environment)`` for one environment."""
    return ("paper", "PAPER") if paper else ("live", "LIVE")


async def load_book_fills(sb: Any, user_id: str, *, paper: bool) -> List[Dict[str, Any]]:
    deployment_env, signal_env = environment_labels(paper)
    deployments = await _run(
        sb.table("strategy_deployments")
        .select("id")
        .eq("user_id", str(user_id))
        .eq("environment", deployment_env)
        .in_("status", list(ACTIVE_DEPLOYMENT_STATUSES))
    )
    ids = [str(row["id"]) for row in deployments if row.get("id")]
    if not ids:
        return []
    return await _run(
        sb.table("signals")
        .select("deployment_id, symbol, decision, filled, average_price, executed_at")
        .eq("user_id", str(user_id))
        .eq("environment", signal_env)
        .in_("deployment_id", ids)
        .gt("filled", 0)
    )


async def _redis():
    from backend_app.core.cache.redis_manager import redis_manager

    return await redis_manager.get_client()


async def publish_mark(symbol: str, price: float) -> None:
    """A running bot's latest price for its symbol, for other bots' portfolio checks.
    Best effort: a failed publish only means a fallback mark is used."""
    if not symbol or not price or price <= 0:
        return
    try:
        client = await _redis()
        if client is not None:
            await client.setex(MARK_KEY_PREFIX + symbol.upper(), MARK_TTL_SECONDS, repr(float(price)))
    except Exception as exc:  # noqa: BLE001
        logger.debug("[PORTFOLIO_RISK] mark publish skipped for %s: %s", symbol, exc)


async def read_marks(symbols: Iterable[str]) -> Dict[str, float]:
    marks: Dict[str, float] = {}
    try:
        client = await _redis()
        if client is None:
            return marks
        for symbol in {s.upper() for s in symbols if s}:
            raw = await client.get(MARK_KEY_PREFIX + symbol)
            if raw is None:
                continue
            value = _positive(raw.decode() if isinstance(raw, (bytes, bytearray)) else raw)
            if value is not None:
                marks[symbol] = value
    except Exception as exc:  # noqa: BLE001
        logger.debug("[PORTFOLIO_RISK] marks unreadable, falling back to fill prices: %s", exc)
    return marks


async def snapshot_for(sb: Any, user_id: str, *, paper: bool, own_symbol: str = "", own_price: float = 0.0) -> PortfolioSnapshot:
    fills = await load_book_fills(sb, user_id, paper=paper)
    marks = await read_marks(str(r.get("symbol") or "") for r in fills)
    if own_symbol and own_price and own_price > 0:
        marks[own_symbol.upper()] = float(own_price)
    return build_snapshot(fills, marks)


async def check_order(
    user_id: str,
    *,
    paper: bool,
    symbol: str,
    quantity: float,
    price: float,
    reduce_only: bool,
    sb: Any = None,
) -> PortfolioDecision:
    """The bot's entry point: may this order go, against the user's whole book?"""
    if reduce_only:
        return PortfolioDecision.allow()
    try:
        if sb is None:
            from backend_app.core.dependencies import get_service_supabase

            sb = get_service_supabase()
        limits = await load_limits(sb, user_id)
    except Exception as exc:  # noqa: BLE001
        # No readable limits row: either the table is not provisioned yet or the read
        # failed. Nothing the trader set can be enforced, and nothing was set that we know
        # of; the per-strategy checks still run.
        logger.warning("[PORTFOLIO_RISK] limits unreadable for %s: %s", user_id, exc)
        return PortfolioDecision.allow()
    if not limits.any_set:
        return PortfolioDecision.allow()
    try:
        snap = await snapshot_for(sb, user_id, paper=paper, own_symbol=symbol, own_price=price)
    except Exception as exc:  # noqa: BLE001
        logger.warning("[PORTFOLIO_RISK] book unreadable for %s: %s", user_id, exc)
        return PortfolioDecision(
            False,
            REJECT_UNREADABLE,
            "Your portfolio limits are set but the positions across your bots could not be "
            "read, so this entry was not placed. Exits still run.",
        )
    return evaluate(
        limits, snap, symbol=symbol, notional_usd=float(quantity) * float(price), reduce_only=False
    )
