"""F5: copy trading from marketplace strategies.

WHAT IT IS
    A seller opts a marketplace listing into copy trading. A follower then runs a COPY
    strategy of their own: a builder strategy whose graph never signals by itself (the same
    construction as F4's TradingView strategy) and whose orders come from the seller's real
    fills. When the seller's bot fills an order on a testnet or live deployment of the
    listed strategy, one copy signal is queued for each running follower deployment, and the
    follower's own bot turns it into the follower's own order on its next tick.

WHAT IT NEVER DOES
    It never places an order for anyone. The platform is algo-only: the follower's order is
    placed by the follower's own deployed bot, through the follower's own paid-period
    check, paper plan limits, execution limits, portfolio limits, per-strategy risk engine
    and kill switches, live entitlement and signal-trace audit. A follower's kill switch
    stops copied orders exactly as it stops any other. The seller never touches the
    follower's account, keys or balance, and the follower never sees the seller's logic.

SIZING (the follower's own)
    * Entry: the seller's fill is expressed as the FRACTION of the seller's equity it used;
      the follower commits ``fraction x multiplier`` of the follower's equity, never more
      than the copy strategy's ``max entry %`` (the entry node's ``quantity``).
    * Exit: the seller's sell is expressed as the fraction of the seller's position it
      sold; the follower sells that fraction of the follower's own position (spot: no short).

PRICING (two options per follow)
    * ``subscription``: the listing's existing monthly subscription. Re-checked through the
      marketplace ``entitlement_resolver`` at every fan-out, so an expired or cancelled
      subscription stops copying at once.
    * ``profit_share``: a percentage of the follower's realised profit above a high-water
      mark, accrued per period into ``copy_profit_statements``. BILLING TEST MODE ONLY: the
      table's check constraint refuses a row that is not ``test_mode``, so nothing here can
      charge anyone until a migration lifts that, after legal and tax sign-off.

FEATURE FLAG
    ``COPY_TRADING_ENABLED`` (default off). Off means every copy route answers 404
    ``COPY_TRADING_DISABLED`` and the seller-side fan-out is a no-op.
"""

from __future__ import annotations

import inspect
import json
import logging
import os
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Dict, Iterable, List, Mapping, Optional, Tuple

from backend_app.backend import tradingview as TV

logger = logging.getLogger(__name__)

ENTRY_TAG = "copy_entry"
EXIT_TAG = "copy_exit"
QUEUE_KEY = "vq:copy:signals:"
MAX_SIGNAL_AGE_SECONDS = 120
DEFAULT_MAX_ENTRY_PCT = 10
MAX_MULTIPLIER = Decimal("5")
MAX_PROFIT_SHARE_PCT = Decimal("50")
PRICING_MODELS = ("subscription", "profit_share")
FOLLOW_STATUSES = ("active", "paused", "stopped")
#: Only real-market fills are copied: a seller's paper trades are not "a live strategy".
COPIED_ENVIRONMENTS = ("testnet", "live")
#: Follower deployments a copy signal is queued for (as F4: a paused bot would only let it go stale).
RECEIVING_STATUSES = ("running", "active", "deployed", "starting", "restarting")
FOLLOW_CACHE_SECONDS = 30
ENTITLEMENT_CACHE_SECONDS = 300


def enabled() -> bool:
    return str(os.getenv("COPY_TRADING_ENABLED", "")).strip().lower() in ("1", "true", "yes", "on")


# ---------------------------------------------------------------------------
# Real profit-share billing (off unless the operator switches it on)
# ---------------------------------------------------------------------------

BILLING_ENV = "COPY_PROFIT_SHARE_BILLING_ENABLED"
RATE_ENV = "COPY_PROFIT_SHARE_USDT_INR"
PROFIT_SHARE_ITEM = "copy_profit_share"
#: Razorpay refuses an order below one rupee.
RAZORPAY_MIN_MINOR = 100
#: A due statement left unpaid this long pauses the follow until it is paid.
PAYMENT_DUE_DAYS = 7
UNPAID_STATUSES = ("due", "pending_payment")


def usdt_inr_rate() -> Optional[Decimal]:
    """The operator-set USDT->INR rate used to bill a USDT fee in rupees, or None."""
    raw = str(os.getenv(RATE_ENV, "") or "").strip()
    try:
        rate = Decimal(raw)
    except Exception:  # noqa: BLE001 - unset or malformed is "no rate"
        return None
    return rate if rate.is_finite() and rate > 0 else None


def billing_enabled() -> bool:
    """Real profit-share billing: the flag AND a usable rate. Either missing keeps test mode."""
    flag = str(os.getenv(BILLING_ENV, "") or "").strip().lower() in ("1", "true", "yes", "on")
    return flag and usdt_inr_rate() is not None


class CopyError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


# ---------------------------------------------------------------------------
# The follower's copy strategy
# ---------------------------------------------------------------------------


def build_strategy_payload(*, symbol: str, timeframe: str, name: Optional[str], max_entry_pct: float) -> Dict[str, Any]:
    """A body for ``POST /api/strategies``: a graph that only copy signals can trade."""
    try:
        return TV.never_signalling_payload(
            symbol=symbol, timeframe=timeframe, entry_pct=max_entry_pct,
            entry_tag=ENTRY_TAG, exit_tag=EXIT_TAG, name=name, default_name="Copy",
        )
    except TV.AlertError as exc:
        raise CopyError(exc.code, exc.message)


def is_copy_graph(graph: Any) -> bool:
    return any(TV._tag(n) == ENTRY_TAG for n in TV._nodes(graph))


def compact_symbol(symbol: Any) -> str:
    return "".join(ch for ch in str(symbol or "").upper() if ch.isalnum())


# ---------------------------------------------------------------------------
# Signals
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class CopySignal:
    decision: str            # BUY | SELL
    fraction: float          # BUY: of the follower's equity; SELL: of the follower's position
    signal_id: str
    received_at: float

    def to_json(self) -> str:
        return json.dumps({
            "decision": self.decision, "fraction": self.fraction,
            "signal_id": self.signal_id, "received_at": self.received_at,
        })

    @classmethod
    def from_json(cls, raw: Any) -> Optional["CopySignal"]:
        try:
            data = json.loads(raw.decode() if isinstance(raw, (bytes, bytearray)) else raw)
            decision = str(data["decision"])
            fraction = float(data["fraction"])
            if decision not in ("BUY", "SELL") or not (fraction > 0):
                return None
            return cls(decision, fraction, str(data.get("signal_id") or ""), float(data["received_at"]))
        except Exception:  # noqa: BLE001 - an unreadable queue entry is dropped
            return None


def leader_fraction(*, side: str, filled_qty: Any, price: Any, equity: Any, previous_position: Any) -> Optional[Tuple[str, Decimal]]:
    """Pure: the seller's fill -> ``(decision, fraction)``, or ``None`` when it says nothing copyable."""
    try:
        qty = Decimal(str(filled_qty))
        px = Decimal(str(price))
        eq = Decimal(str(equity))
        prev = Decimal(str(previous_position or 0))
    except Exception:  # noqa: BLE001
        return None
    if not (qty.is_finite() and qty > 0):
        return None
    if str(side).lower() == "buy":
        if not (px > 0 and eq > 0):
            return None
        return "BUY", min(Decimal(1), qty * px / eq)
    if prev <= 0:
        return None
    return "SELL", min(Decimal(1), qty / prev)


def follower_fraction(decision: str, leader: Decimal, multiplier: Any) -> Decimal:
    """Pure: what the follower's signal carries. Exits are proportional, never multiplied."""
    if decision == "SELL":
        return leader
    try:
        mult = Decimal(str(multiplier))
    except Exception:  # noqa: BLE001
        mult = Decimal(1)
    if not (mult.is_finite() and 0 < mult <= MAX_MULTIPLIER):
        mult = Decimal(1)
    return min(Decimal(1), leader * mult)


async def _redis():
    from backend_app.core.cache.redis_manager import redis_manager

    return await redis_manager.get_client()


async def enqueue(deployment_id: str, signal: CopySignal, *, client: Any = None) -> None:
    client = client or await _redis()
    if client is None:
        raise RuntimeError("redis unavailable")
    key = QUEUE_KEY + str(deployment_id)
    await client.rpush(key, signal.to_json())
    await client.ltrim(key, -TV.QUEUE_MAX, -1)
    await client.expire(key, TV.QUEUE_TTL_SECONDS)


class CopySignalEvaluator(TV.TradingViewSignalEvaluator):
    """The follower bot's side: queued copy signals in, the follower's own order out."""

    QUEUE_PREFIX = QUEUE_KEY
    ENTRY_TAG = ENTRY_TAG
    MAX_AGE_SECONDS = MAX_SIGNAL_AGE_SECONDS
    LOG_TAG = "[COPY]"

    def _decode(self, raw: Any) -> Optional[CopySignal]:
        return CopySignal.from_json(raw)

    def _to_order(self, signal: CopySignal, *, price: Any, equity: Any, position_base: Any) -> Optional[Dict[str, Any]]:
        try:
            px, eq = Decimal(str(price)), Decimal(str(equity))
            position = Decimal(str(position_base or 0))
            fraction = Decimal(str(signal.fraction))
        except Exception:  # noqa: BLE001
            self.last_refusal = "SIZE_UNRESOLVABLE"
            return None
        if signal.decision == "BUY":
            if px <= 0 or eq <= 0:
                self.last_refusal = "SIZE_UNRESOLVABLE"
                return None
            pct = min(fraction * 100, self.entry_pct)
            qty = eq * pct / Decimal(100) / px
            side, reduce_only = "buy", False
        else:
            if position <= 0:
                self.last_refusal = "NOTHING_TO_CLOSE"
                return None
            qty = position if fraction >= Decimal("0.999") else position * fraction
            side, reduce_only = "sell", True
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
            "signal_id": signal.signal_id or None,
            "source": "copy_trading",
        }


# ---------------------------------------------------------------------------
# The seller's side: fan-out
# ---------------------------------------------------------------------------


async def _rows(query: Any) -> List[Dict[str, Any]]:
    res = query.execute()
    res = await res if inspect.isawaitable(res) else res
    return list(getattr(res, "data", None) or [])


async def _service_client():
    from backend_app.core.dependencies import get_service_supabase_async

    res = get_service_supabase_async()
    return await res if inspect.isawaitable(res) else res


_follow_cache: Dict[str, Tuple[float, List[Dict[str, Any]]]] = {}
_entitlement_cache: Dict[Tuple[str, str], Tuple[float, bool]] = {}


def clear_caches() -> None:
    _follow_cache.clear()
    _entitlement_cache.clear()


async def _active_follows(sb: Any, leader_strategy_id: str) -> List[Dict[str, Any]]:
    hit = _follow_cache.get(leader_strategy_id)
    if hit and time.monotonic() - hit[0] < FOLLOW_CACHE_SECONDS:
        return hit[1]
    rows = await _rows(
        sb.table("copy_follows")
        .select("id, follower_id, leader_user_id, library_id, follower_strategy_id, symbol, pricing_model, multiplier")
        .eq("leader_strategy_id", leader_strategy_id)
        .eq("status", "active")
    )
    _follow_cache[leader_strategy_id] = (time.monotonic(), rows)
    return rows


async def subscription_entitles(sb: Any, follower_id: str, library_id: str) -> bool:
    """The marketplace's own admission decision, cached briefly. A read that fails is NOT
    entitled for this signal (it is skipped and logged, never guessed)."""
    key = (follower_id, library_id)
    hit = _entitlement_cache.get(key)
    if hit and time.monotonic() - hit[0] < ENTITLEMENT_CACHE_SECONDS:
        return hit[1]
    from backend_app.backend.marketplace import entitlement_resolver

    try:
        ent = await entitlement_resolver.resolve({"id": follower_id}, library_id, sb, datetime.now(timezone.utc))
        ok = bool(ent.entitling)
    except Exception as exc:  # noqa: BLE001
        logger.warning("[COPY] entitlement unreadable for a follow of %s: %s", library_id, type(exc).__name__)
        return False
    _entitlement_cache[key] = (time.monotonic(), ok)
    return ok


async def _log(sb: Any, follow: Mapping[str, Any], signal_id: str, decision: str, fraction: Any, outcome: str, reason: Optional[str], queued_for: int) -> None:
    try:
        await _rows(
            sb.table("copy_signal_log").insert({
                "follow_id": follow.get("id"),
                "follower_id": follow.get("follower_id"),
                "signal_id": signal_id,
                "decision": decision,
                "fraction": float(fraction),
                "outcome": outcome,
                "reason": reason,
                "queued_for": queued_for,
            })
        )
    except Exception as exc:  # noqa: BLE001 - the log is a record, not the signal
        logger.warning("[COPY] signal log write failed: %s", type(exc).__name__)


async def publish_leader_fill(
    *,
    leader_user_id: str,
    strategy_id: Any,
    deployment_id: Any,
    environment: str,
    symbol: Any,
    side: str,
    filled_qty: Any,
    price: Any,
    equity: Any,
    previous_position: Any,
    sb: Any = None,
    redis_client: Any = None,
    now: Optional[float] = None,
) -> int:
    """Queue one copy signal per running follower deployment. Returns how many were queued.

    TOTAL: called fire-and-forget from the seller's order path after a fill has been
    settled; nothing here can raise into, delay, or change the seller's own trade.
    """
    try:
        if not enabled() or environment not in COPIED_ENVIRONMENTS or not strategy_id:
            return 0
        lf = leader_fraction(side=side, filled_qty=filled_qty, price=price, equity=equity, previous_position=previous_position)
        if lf is None:
            return 0
        decision, leader = lf
        sb = sb or await _service_client()
        if sb is None:
            return 0
        follows = await _active_follows(sb, str(strategy_id))
        if not follows:
            return 0
        sym = compact_symbol(symbol)
        received = time.time() if now is None else now
        signal_id = f"{deployment_id}:{int(received * 1000)}:{decision}"
        queued_total = 0
        for follow in follows:
            if str(follow.get("leader_user_id")) != str(leader_user_id):
                # Only the SELLER's own fills are copied. A subscriber running the listing
                # through the marketplace deploy executes the owner's strategy_id too, so
                # their bot reaches here with the same strategy_id and must not be copied.
                continue
            if compact_symbol(follow.get("symbol")) != sym:
                continue
            fraction = follower_fraction(decision, leader, follow.get("multiplier"))
            if follow.get("pricing_model") == "subscription" and not await subscription_entitles(
                sb, str(follow["follower_id"]), str(follow["library_id"])
            ):
                await _log(sb, follow, signal_id, decision, fraction, "skipped", "SUBSCRIPTION_NOT_ACTIVE", 0)
                continue
            deployments = await _rows(
                sb.table("strategy_deployments")
                .select("id")
                .eq("user_id", str(follow["follower_id"]))
                .eq("strategy_id", str(follow["follower_strategy_id"]))
                .in_("status", list(RECEIVING_STATUSES))
            )
            if not deployments:
                await _log(sb, follow, signal_id, decision, fraction, "skipped", "NO_RUNNING_DEPLOYMENT", 0)
                continue
            signal = CopySignal(decision, float(fraction), signal_id, received)
            queued = 0
            for dep in deployments:
                try:
                    await enqueue(str(dep["id"]), signal, client=redis_client)
                    queued += 1
                except Exception as exc:  # noqa: BLE001
                    logger.warning("[COPY] enqueue failed: %s", type(exc).__name__)
            await _log(sb, follow, signal_id, decision, fraction,
                       "queued" if queued else "skipped", None if queued else "QUEUE_UNAVAILABLE", queued)
            queued_total += queued
        return queued_total
    except Exception as exc:  # noqa: BLE001
        logger.error("[COPY] fan-out failed for strategy %s: %s", strategy_id, type(exc).__name__)
        return 0


# ---------------------------------------------------------------------------
# Profit share (billing test mode)
# ---------------------------------------------------------------------------


def _dec(value: Any) -> Optional[Decimal]:
    try:
        d = Decimal(str(value))
    except Exception:  # noqa: BLE001
        return None
    return d if d.is_finite() else None


def realised_pnl(fills: Iterable[Mapping[str, Any]]) -> Decimal:
    """Pure: average-cost realised P&L of one follower's copy fills, per deployment+symbol."""
    rows = []
    for row in fills:
        qty, price = _dec(row.get("filled")), _dec(row.get("average_price"))
        side = str(row.get("decision") or "").upper()
        at = str(row.get("executed_at") or "")
        if not qty or qty <= 0 or not price or price <= 0 or side not in ("BUY", "SELL"):
            continue
        rows.append((at, str(row.get("deployment_id") or ""), compact_symbol(row.get("symbol")), side, qty, price))
    rows.sort(key=lambda r: r[0])
    lots: Dict[Tuple[str, str], List[Decimal]] = {}
    pnl = Decimal(0)
    for _at, dep, sym, side, qty, price in rows:
        lot = lots.setdefault((dep, sym), [Decimal(0), Decimal(0)])
        if side == "BUY":
            lot[0] += qty
            lot[1] += qty * price
        elif lot[0] > 0:
            closed = min(qty, lot[0])
            avg = lot[1] / lot[0]
            pnl += (price - avg) * closed
            lot[0] -= closed
            lot[1] -= avg * closed
    return pnl


@dataclass(frozen=True)
class ProfitShare:
    realised_pnl: Decimal
    high_water_mark: Decimal
    chargeable_profit: Decimal
    share_pct: Decimal
    fee: Decimal

    def as_dict(self) -> Dict[str, Any]:
        return {
            "realised_pnl": float(self.realised_pnl),
            "high_water_mark": float(self.high_water_mark),
            "chargeable_profit": float(self.chargeable_profit),
            "share_pct": float(self.share_pct),
            "fee": float(self.fee),
            "currency": "USDT",
            "test_mode": not billing_enabled(),
        }


def profit_share(*, cumulative_pnl: Decimal, high_water_mark: Any, share_pct: Any) -> ProfitShare:
    """Pure: the fee on profit above the high-water mark. Never negative; a loss owes nothing
    and must be earned back before anything is owed again."""
    hwm = _dec(high_water_mark) or Decimal(0)
    pct = _dec(share_pct) or Decimal(0)
    pct = max(Decimal(0), min(MAX_PROFIT_SHARE_PCT, pct))
    chargeable = max(Decimal(0), cumulative_pnl - hwm)
    fee = (chargeable * pct / Decimal(100)).quantize(Decimal("0.01"))
    return ProfitShare(cumulative_pnl, hwm, chargeable, pct, fee)


async def follower_pnl(sb: Any, follow: Mapping[str, Any]) -> Decimal:
    """Realised P&L of the follower's copy deployments since the follow began."""
    deployments = await _rows(
        sb.table("strategy_deployments")
        .select("id")
        .eq("user_id", str(follow["follower_id"]))
        .eq("strategy_id", str(follow["follower_strategy_id"]))
    )
    ids = [str(d["id"]) for d in deployments if d.get("id")]
    if not ids:
        return Decimal(0)
    query = (
        sb.table("signals")
        .select("deployment_id, symbol, decision, filled, average_price, executed_at")
        .in_("deployment_id", ids)
        .gt("filled", 0)
    )
    if follow.get("created_at"):
        query = query.gte("executed_at", str(follow["created_at"]))
    return realised_pnl(await _rows(query))


async def preview(sb: Any, follow: Mapping[str, Any]) -> ProfitShare:
    pnl = await follower_pnl(sb, follow)
    return profit_share(cumulative_pnl=pnl, high_water_mark=follow.get("high_water_mark"), share_pct=follow.get("profit_share_pct"))


def statement_charge(fee: Decimal) -> Dict[str, Any]:
    """Pure: how a period's fee is billed. Test mode unless real billing is switched on.

    With billing on, the USDT fee is converted at the operator-set rate into INR paise for
    Razorpay. A fee too small for Razorpay's minimum order (or zero) is waived, never rounded
    up into a charge.
    """
    if not billing_enabled():
        return {"test_mode": True, "status": "test", "amount_minor": None, "charge_currency": None, "fx_rate": None}
    rate = usdt_inr_rate()
    amount_minor = int((fee * rate * 100).quantize(Decimal(1), rounding=ROUND_HALF_UP)) if fee > 0 else 0
    if amount_minor < RAZORPAY_MIN_MINOR:
        return {"test_mode": False, "status": "waived", "amount_minor": None, "charge_currency": None, "fx_rate": float(rate)}
    return {"test_mode": False, "status": "due", "amount_minor": amount_minor, "charge_currency": "INR", "fx_rate": float(rate)}


async def accrue(sb: Any, follow: Mapping[str, Any], *, period_start: str, period_end: str) -> Dict[str, Any]:
    """Write one statement for a period and raise the high-water mark.

    A TEST-MODE statement unless real billing is on (``billing_enabled``), in which case it
    is ``due`` and payable through Razorpay. Idempotent per (follow, period_start): the
    table's unique key refuses a second statement for the same period, and the high-water
    mark only moves up.
    """
    share = await preview(sb, follow)
    new_hwm = max(share.high_water_mark, share.realised_pnl)
    charge = statement_charge(share.fee)
    rows = await _rows(
        sb.table("copy_profit_statements").insert({
            "follow_id": follow["id"],
            "follower_id": follow["follower_id"],
            "seller_id": follow["leader_user_id"],
            "period_start": period_start,
            "period_end": period_end,
            "realised_pnl": float(share.realised_pnl),
            "hwm_before": float(share.high_water_mark),
            "hwm_after": float(new_hwm),
            "chargeable_profit": float(share.chargeable_profit),
            "share_pct": float(share.share_pct),
            "fee_amount": float(share.fee),
            "test_mode": charge["test_mode"],
            "status": charge["status"],
            "amount_minor": charge["amount_minor"],
            "charge_currency": charge["charge_currency"],
            "fx_rate": charge["fx_rate"],
        })
    )
    await _rows(
        sb.table("copy_follows").update({"high_water_mark": float(new_hwm)}).eq("id", str(follow["id"]))
    )
    return rows[0] if rows else {}


async def overdue_follow_ids(sb: Any, *, now: Optional[datetime] = None, follow_id: Optional[str] = None) -> List[str]:
    """Follows with a real statement unpaid for longer than ``PAYMENT_DUE_DAYS``
    (only ``follow_id`` when given)."""
    cutoff = ((now or datetime.now(timezone.utc)) - timedelta(days=PAYMENT_DUE_DAYS)).isoformat()
    query = (
        sb.table("copy_profit_statements")
        .select("follow_id")
        .in_("status", list(UNPAID_STATUSES))
        .lt("created_at", cutoff)
    )
    if follow_id:
        query = query.eq("follow_id", str(follow_id))
    rows = await _rows(query)
    return sorted({str(r["follow_id"]) for r in rows if r.get("follow_id")})


async def pause_overdue(sb: Any, *, now: Optional[datetime] = None) -> int:
    """Pause every active follow that owes an overdue profit share. Returns how many."""
    paused = 0
    for follow_id in await overdue_follow_ids(sb, now=now):
        rows = await _rows(
            sb.table("copy_follows").update({"status": "paused"}).eq("id", follow_id).eq("status", "active")
        )
        paused += len(rows)
    if paused:
        clear_caches()
    return paused


def seller_split(amount_minor: Any) -> Tuple[int, int]:
    """The seller's share and the platform fee of a paid statement, in paise: the
    marketplace's own 90/10 split (``money.split_ninety_ten``), so profit share and
    subscriptions pay sellers by one rule. The weekly creator payout sends the share."""
    from backend_app.backend.marketplace.money import split_ninety_ten

    return split_ninety_ten(int(amount_minor or 0))


async def settle_statement(sb: Any, notes: Mapping[str, Any], *, payment_id: Any, order_id: Any) -> bool:
    """Mark a statement paid from a captured Razorpay payment.

    ``notes`` are the SERVER-CREATED order's notes (billing's SEC-02 check returns them only
    after matching the payment to the order's amount and currency), so the statement, the
    payer and the amount were all fixed by this platform. Idempotent: an already-paid
    statement is left as it is.
    """
    statement_id = str(notes.get("statement_id") or "")
    user_id = str(notes.get("user_id") or "")
    if not statement_id or not user_id:
        logger.error("[F5] profit-share payment %s carries no statement_id/user_id", payment_id)
        return False
    rows = await _rows(
        sb.table("copy_profit_statements")
        .select("id, follower_id, status, provider_order_id, amount_minor")
        .eq("id", statement_id)
        .limit(1)
    )
    row = rows[0] if rows else None
    if row is None or str(row.get("follower_id")) != user_id:
        logger.critical("[F5] profit-share payment %s names a statement the payer does not own", payment_id)
        return False
    if row.get("status") == "paid":
        return True
    if order_id and row.get("provider_order_id") and str(row["provider_order_id"]) != str(order_id):
        logger.critical("[F5] profit-share payment %s is for a different order than statement %s", payment_id, statement_id)
        return False
    seller_share, platform_fee = seller_split(row.get("amount_minor"))
    await _rows(
        sb.table("copy_profit_statements")
        .update({
            "status": "paid",
            "paid_at": datetime.now(timezone.utc).isoformat(),
            "provider_payment_id": str(payment_id or ""),
            # Paid out to the seller by the weekly creator payout (migration 091).
            "seller_share_minor": seller_share,
            "platform_fee_minor": platform_fee,
        })
        .eq("id", statement_id)
        .in_("status", list(UNPAID_STATUSES))
    )
    return True


class PaymentOrderFailed(RuntimeError):
    """Razorpay could not create the order; nothing was charged and the statement is unchanged."""


def create_payment_order(statement: Mapping[str, Any], *, user_id: str) -> Dict[str, Any]:
    """Create the Razorpay order for one due statement. Synchronous (the SDK is).

    The amount and the notes come from the statement row, never from the request. ``item``
    is the spelling the existing Razorpay webhook routes on; ``statement_id`` is what
    :func:`settle_statement` settles.
    """
    try:
        from backend_app.routers.billing import _validate_keys

        key_id = _validate_keys("razorpay")
    except Exception as exc:  # noqa: BLE001 - HTTPException included
        raise PaymentOrderFailed(f"razorpay credentials are not usable: {getattr(exc, 'detail', exc)}") from exc
    key_secret = os.environ.get("RAZORPAY_KEY_SECRET")
    if not key_secret:
        raise PaymentOrderFailed("the razorpay key secret is not configured")
    try:
        import razorpay

        client = razorpay.Client(auth=(key_id, key_secret))
        order = client.order.create({
            "amount": int(statement["amount_minor"]),
            "currency": "INR",
            "receipt": f"copy_ps_{str(statement['id'])[:30]}",
            "notes": {
                "user_id": user_id,
                "item": PROFIT_SHARE_ITEM,
                "item_key": PROFIT_SHARE_ITEM,
                "statement_id": str(statement["id"]),
                "currency": "INR",
            },
        })
    except Exception as exc:  # noqa: BLE001 - converted to the defined outcome
        raise PaymentOrderFailed(f"{type(exc).__name__}: {exc}") from exc
    order_id = order.get("id") if isinstance(order, dict) else getattr(order, "id", None)
    if not order_id:
        raise PaymentOrderFailed("razorpay returned an order with no id")
    return {"order_id": str(order_id), "razorpay_key": key_id, "amount": int(statement["amount_minor"]), "currency": "INR"}
