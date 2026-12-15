"""F5: copy trading routes, mounted at ``/api/copy-trading``.

Everything except ``GET /status`` answers 404 ``COPY_TRADING_DISABLED`` while
``COPY_TRADING_ENABLED`` is off. See ``backend/copy_trading.py`` for what copying is and,
more importantly, what it never does (it never places an order).
"""

from __future__ import annotations

import asyncio
import inspect
import logging
from datetime import date, datetime, timezone
from typing import Any, Dict, List, Literal, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from backend_app.backend import copy_trading as CT
from backend_app.core.dependencies import get_admin_user, get_current_user, get_service_supabase_async
from backend_app.core.rate_limit import limiter

logger = logging.getLogger(__name__)

router = APIRouter()

PUBLIC_MODERATION = ("approved", "featured")
LEADER_RUNNING = ("running", "active", "deployed", "starting", "restarting")

DISCLOSURE_BASE = (
    "Copy trading copies the seller's future trades into your own account with your own size "
    "and risk limits. Past results do not guarantee future results, and you can lose money. "
)
DISCLOSURE_TEST = DISCLOSURE_BASE + "Profit share is shown in test mode only: nothing is charged."
DISCLOSURE_BILLED = DISCLOSURE_BASE + (
    "Profit share is charged in INR on new profit above your previous high, once per period. "
    f"An unpaid statement pauses copying after {CT.PAYMENT_DUE_DAYS} days."
)
# Kept for importers; the live text is ``disclosure()``.
DISCLOSURE = DISCLOSURE_TEST


def disclosure() -> str:
    return DISCLOSURE_BILLED if CT.billing_enabled() else DISCLOSURE_TEST


def _require_enabled() -> None:
    if not CT.enabled():
        raise HTTPException(404, {"error": "COPY_TRADING_DISABLED", "message": "Copy trading is not available yet."})


async def _service_client():
    res = get_service_supabase_async()
    client = await res if inspect.isawaitable(res) else res
    if client is None:
        raise HTTPException(503, {"error": "STORE_UNAVAILABLE", "message": "Try again shortly."})
    return client


async def _rows(query: Any) -> List[Dict[str, Any]]:
    res = query.execute()
    res = await res if inspect.isawaitable(res) else res
    return list(getattr(res, "data", None) or [])


def _uid(user: dict) -> str:
    return str(user.get("id") or user.get("sub"))


async def _listing(sb: Any, library_id: str, *, public: bool) -> Dict[str, Any]:
    query = (
        sb.table("library_strategies")
        .select("id, name, author_id, source_strategy_id, symbol, timeframe, price, is_active, moderation_status")
        .eq("id", library_id)
        .limit(1)
    )
    rows = await _rows(query)
    row = rows[0] if rows else None
    if row is None or (public and not (row.get("is_active") and row.get("moderation_status") in PUBLIC_MODERATION)):
        raise HTTPException(404, {"error": "LISTING_NOT_FOUND", "message": "No such listing."})
    return row


async def _settings(sb: Any, library_id: str) -> Dict[str, Any]:
    rows = await _rows(
        sb.table("copy_listing_settings")
        .select("library_id, seller_id, copy_enabled, allow_subscription, profit_share_pct, updated_at")
        .eq("library_id", library_id)
        .limit(1)
    )
    return rows[0] if rows else {"library_id": library_id, "copy_enabled": False, "allow_subscription": True, "profit_share_pct": None}


async def _leader_symbols(sb: Any, listing: Dict[str, Any]) -> List[str]:
    """Symbols the seller is running the listed strategy on right now (any environment;
    only testnet/live fills are copied)."""
    if not listing.get("source_strategy_id"):
        return []
    rows = await _rows(
        sb.table("strategy_deployments")
        .select("exchange_symbol, environment, status")
        .eq("user_id", str(listing["author_id"]))
        .eq("strategy_id", str(listing["source_strategy_id"]))
        .in_("status", list(LEADER_RUNNING))
    )
    out: List[str] = []
    for r in rows:
        sym = str(r.get("exchange_symbol") or "").upper()
        if sym and str(r.get("environment") or "").lower() != "paper" and sym not in out:
            out.append(sym)
    return out


def _pricing(listing: Dict[str, Any], settings: Dict[str, Any]) -> Dict[str, Any]:
    options = []
    if settings.get("allow_subscription", True):
        options.append({"model": "subscription", "monthly_price": listing.get("price")})
    if settings.get("profit_share_pct"):
        options.append({"model": "profit_share", "profit_share_pct": float(settings["profit_share_pct"]), "test_mode": not CT.billing_enabled()})
    return {"options": options}


# ---------------------------------------------------------------------------
# Status and offers
# ---------------------------------------------------------------------------


@router.get("/status")
@limiter.limit("60/minute")
async def copy_status(request: Request, user: dict = Depends(get_current_user)):
    return {"enabled": CT.enabled(), "billing_test_mode": not CT.billing_enabled()}


@router.get("/listings/{library_id}")
@limiter.limit("60/minute")
async def get_offer(request: Request, library_id: UUID, user: dict = Depends(get_current_user)):
    """What a follower sees before following: whether the seller offers copying, the
    pricing options and the symbols being copied. Never the seller's logic."""
    _require_enabled()
    sb = await _service_client()
    listing = await _listing(sb, str(library_id), public=True)
    settings = await _settings(sb, str(library_id))
    return {
        "library_id": str(library_id),
        "name": listing.get("name"),
        "copy_enabled": bool(settings.get("copy_enabled")),
        "pricing": _pricing(listing, settings),
        "symbols": await _leader_symbols(sb, listing) if settings.get("copy_enabled") else [],
        "is_seller": str(listing.get("author_id")) == _uid(user),
        "disclosure": disclosure(),
    }


class ListingSettingsRequest(BaseModel):
    copy_enabled: bool
    allow_subscription: bool = True
    profit_share_pct: Optional[float] = Field(None, gt=0, le=50)


@router.put("/listings/{library_id}/settings")
@limiter.limit("20/minute")
async def put_listing_settings(request: Request, library_id: UUID, body: ListingSettingsRequest, user: dict = Depends(get_current_user)):
    """The seller opts a listing into copying and sets the profit-share rate."""
    _require_enabled()
    uid = _uid(user)
    sb = await _service_client()
    listing = await _listing(sb, str(library_id), public=False)
    if str(listing.get("author_id")) != uid:
        raise HTTPException(404, {"error": "LISTING_NOT_FOUND", "message": "No such listing."})
    if body.copy_enabled and not body.allow_subscription and not body.profit_share_pct:
        raise HTTPException(422, {"error": "NO_PRICING_OPTION", "message": "Offer a subscription, a profit share, or both."})
    await _rows(
        sb.table("copy_listing_settings").upsert({
            "library_id": str(library_id),
            "seller_id": uid,
            "copy_enabled": body.copy_enabled,
            "allow_subscription": body.allow_subscription,
            "profit_share_pct": body.profit_share_pct,
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }, on_conflict="library_id")
    )
    return {"library_id": str(library_id), **body.model_dump()}


@router.get("/listings/{library_id}/strategy-graph")
@limiter.limit("30/minute")
async def get_copy_strategy_graph(
    request: Request,
    library_id: UUID,
    symbol: str = Query(..., max_length=30),
    timeframe: str = Query("1m", max_length=4),
    max_entry_pct: float = Query(CT.DEFAULT_MAX_ENTRY_PCT, gt=0, le=100),
    user: dict = Depends(get_current_user),
):
    """The body to save the follower's copy strategy with ``POST /api/strategies``. Writes nothing."""
    _require_enabled()
    sb = await _service_client()
    listing = await _listing(sb, str(library_id), public=True)
    try:
        return CT.build_strategy_payload(
            symbol=symbol, timeframe=timeframe, max_entry_pct=max_entry_pct,
            name=f"Copy · {listing.get('name') or 'strategy'}"[:120],
        )
    except CT.CopyError as exc:
        raise HTTPException(422, {"error": exc.code, "message": exc.message})
    except Exception as exc:  # noqa: BLE001 - e.g. a symbol the normaliser refuses
        raise HTTPException(422, {"error": getattr(exc, "code", "INVALID_STRATEGY"), "message": str(exc)})


# ---------------------------------------------------------------------------
# Follows
# ---------------------------------------------------------------------------


class FollowRequest(BaseModel):
    library_id: UUID
    strategy_id: UUID = Field(..., description="Your copy strategy, saved from /strategy-graph")
    pricing_model: Literal["subscription", "profit_share"]
    multiplier: float = Field(1.0, gt=0, le=float(CT.MAX_MULTIPLIER))
    accept_disclosure: bool


def _public_follow(row: Dict[str, Any], name: Optional[str] = None) -> Dict[str, Any]:
    keys = ("id", "library_id", "follower_strategy_id", "symbol", "pricing_model", "profit_share_pct",
            "multiplier", "status", "high_water_mark", "created_at", "stopped_at")
    out = {k: row.get(k) for k in keys}
    out["listing_name"] = name
    return out


async def _current_graph(sb: Any, strategy_id: str) -> Optional[Dict[str, Any]]:
    rows = await _rows(
        sb.table("strategy_versions").select("blueprint").eq("strategy_id", strategy_id).eq("is_current", True).limit(1)
    )
    graph = rows[0].get("blueprint") if rows else None
    return graph if isinstance(graph, dict) else None


@router.post("/follows", status_code=201)
@limiter.limit("10/minute")
async def create_follow(request: Request, body: FollowRequest, user: dict = Depends(get_current_user)):
    _require_enabled()
    uid = _uid(user)
    if not body.accept_disclosure:
        raise HTTPException(422, {"error": "DISCLOSURE_NOT_ACCEPTED", "message": disclosure()})
    sb = await _service_client()
    lib_id, sid = str(body.library_id), str(body.strategy_id)
    listing = await _listing(sb, lib_id, public=True)
    if str(listing.get("author_id")) == uid:
        raise HTTPException(422, {"error": "CANNOT_COPY_YOURSELF", "message": "You cannot copy your own listing."})
    settings = await _settings(sb, lib_id)
    if not settings.get("copy_enabled"):
        raise HTTPException(409, {"error": "COPY_NOT_OFFERED", "message": "The seller does not offer copy trading on this listing."})
    share_pct = None
    if body.pricing_model == "subscription":
        if not settings.get("allow_subscription", True):
            raise HTTPException(409, {"error": "PRICING_NOT_OFFERED", "message": "This listing is copied on profit share only."})
        if not await CT.subscription_entitles(sb, uid, lib_id):
            raise HTTPException(403, {"error": "SUBSCRIPTION_REQUIRED", "message": "Subscribe to this listing first, or choose profit share."})
    else:
        if not settings.get("profit_share_pct"):
            raise HTTPException(409, {"error": "PRICING_NOT_OFFERED", "message": "This listing is not offered on profit share."})
        share_pct = float(settings["profit_share_pct"])

    owned = await _rows(sb.table("strategies").select("id").eq("id", sid).eq("user_id", uid).limit(1))
    if not owned:
        raise HTTPException(404, {"error": "STRATEGY_NOT_FOUND", "message": "No such strategy."})
    graph = await _current_graph(sb, sid)
    if not CT.is_copy_graph(graph):
        raise HTTPException(422, {"error": "NOT_A_COPY_STRATEGY", "message": "Create the copy strategy from this listing first."})
    from backend_app.backend.tradingview import graph_symbol

    symbol = graph_symbol(graph) or ""
    if CT.compact_symbol(symbol) not in {CT.compact_symbol(s) for s in await _leader_symbols(sb, listing)}:
        raise HTTPException(409, {"error": "SYMBOL_NOT_RUNNING", "message": f"The seller is not running this strategy on {symbol} right now."})

    try:
        rows = await _rows(
            sb.table("copy_follows").insert({
                "follower_id": uid,
                "leader_user_id": str(listing["author_id"]),
                "library_id": lib_id,
                "leader_strategy_id": str(listing["source_strategy_id"]),
                "follower_strategy_id": sid,
                "symbol": symbol,
                "pricing_model": body.pricing_model,
                "profit_share_pct": share_pct,
                "multiplier": body.multiplier,
            })
        )
    except Exception as exc:  # noqa: BLE001
        if "23505" in str(exc) or "duplicate key" in str(exc):
            raise HTTPException(409, {"error": "ALREADY_FOLLOWING", "message": "You already copy this listing on this symbol, or this strategy already copies one."})
        logger.error("[F5] follow create failed: %s", type(exc).__name__)
        raise HTTPException(503, {"error": "FOLLOW_NOT_CREATED", "message": "The follow was not created."})
    CT.clear_caches()
    return {"follow": _public_follow(rows[0] if rows else {}, listing.get("name"))}


@router.get("/follows")
@limiter.limit("60/minute")
async def list_follows(request: Request, user: dict = Depends(get_current_user)):
    _require_enabled()
    uid = _uid(user)
    sb = await _service_client()
    rows = await _rows(
        sb.table("copy_follows")
        .select("id, library_id, follower_strategy_id, symbol, pricing_model, profit_share_pct, multiplier, status, high_water_mark, created_at, stopped_at")
        .eq("follower_id", uid)
        .neq("status", "stopped")
    )
    names: Dict[str, str] = {}
    if rows:
        listings = await _rows(sb.table("library_strategies").select("id, name").in_("id", list({str(r["library_id"]) for r in rows})))
        names = {str(x["id"]): x.get("name") for x in listings}
    return {"follows": [_public_follow(r, names.get(str(r.get("library_id")))) for r in rows]}


async def _own_follow(sb: Any, uid: str, follow_id: str) -> Dict[str, Any]:
    rows = await _rows(
        sb.table("copy_follows")
        .select("id, follower_id, leader_user_id, library_id, follower_strategy_id, symbol, pricing_model, profit_share_pct, multiplier, status, high_water_mark, created_at, stopped_at")
        .eq("id", follow_id)
        .eq("follower_id", uid)
        .limit(1)
    )
    if not rows:
        raise HTTPException(404, {"error": "FOLLOW_NOT_FOUND", "message": "No such follow."})
    return rows[0]


_TRANSITIONS = {"pause": ("active", "paused"), "resume": ("paused", "active"), "stop": (None, "stopped")}


@router.post("/follows/{follow_id}/{action}")
@limiter.limit("20/minute")
async def change_follow(request: Request, follow_id: UUID, action: Literal["pause", "resume", "stop"], user: dict = Depends(get_current_user)):
    """Pause, resume or stop copying. Stopping does not close the follower's open position
    (their own bot and kill switch do that); it only stops new copy signals."""
    _require_enabled()
    uid = _uid(user)
    sb = await _service_client()
    follow = await _own_follow(sb, uid, str(follow_id))
    required, target = _TRANSITIONS[action]
    if follow.get("status") == "stopped" or (required and follow.get("status") != required):
        raise HTTPException(409, {"error": "INVALID_TRANSITION", "message": f"Cannot {action} a follow that is {follow.get('status')}."})
    if action == "resume" and await CT.overdue_follow_ids(sb, follow_id=str(follow_id)):
        raise HTTPException(409, {
            "error": "UNPAID_PROFIT_SHARE",
            "message": "Pay the overdue profit-share statement before resuming this follow.",
        })
    if target == "stopped":
        stopped_at = datetime.now(timezone.utc).isoformat()
        await _rows(
            sb.table("copy_follows").update({"status": "stopped", "stopped_at": stopped_at})
            .eq("id", str(follow_id)).eq("follower_id", uid)
        )
        follow = {**follow, "status": "stopped", "stopped_at": stopped_at}
    else:
        await _rows(
            sb.table("copy_follows").update({"status": target}).eq("id", str(follow_id)).eq("follower_id", uid)
        )
        follow = {**follow, "status": target}
    CT.clear_caches()
    return {"follow": _public_follow(follow)}


@router.get("/follows/{follow_id}/signals")
@limiter.limit("60/minute")
async def follow_signals(request: Request, follow_id: UUID, limit: int = Query(50, ge=1, le=200), user: dict = Depends(get_current_user)):
    _require_enabled()
    uid = _uid(user)
    sb = await _service_client()
    await _own_follow(sb, uid, str(follow_id))
    rows = await _rows(
        sb.table("copy_signal_log")
        .select("id, decision, fraction, outcome, reason, queued_for, created_at")
        .eq("follow_id", str(follow_id))
        .order("created_at", desc=True)
        .limit(limit)
    )
    return {"signals": rows}


@router.get("/follows/{follow_id}/profit-share")
@limiter.limit("30/minute")
async def follow_profit_share(request: Request, follow_id: UUID, user: dict = Depends(get_current_user)):
    """What profit share would accrue now, and past statements. Writes nothing."""
    _require_enabled()
    uid = _uid(user)
    sb = await _service_client()
    follow = await _own_follow(sb, uid, str(follow_id))
    if follow.get("pricing_model") != "profit_share":
        return {"applies": False}
    share = await CT.preview(sb, follow)
    statements = await _rows(
        sb.table("copy_profit_statements")
        .select("id, period_start, period_end, realised_pnl, chargeable_profit, share_pct, fee_amount, currency, test_mode, status, amount_minor, charge_currency, fx_rate, paid_at, created_at")
        .eq("follow_id", str(follow_id))
        .order("period_start", desc=True)
        .limit(24)
    )
    return {"applies": True, "current": share.as_dict(), "statements": statements}


@router.post("/follows/{follow_id}/profit-share/{statement_id}/pay")
@limiter.limit("10/minute")
async def pay_profit_share(request: Request, follow_id: UUID, statement_id: UUID, user: dict = Depends(get_current_user)):
    """Create (or reuse) the Razorpay order for one of the caller's due statements.

    The amount comes from the statement row, never the request. Settlement happens only
    in the Razorpay ``payment.captured`` webhook, after the order is matched (SEC-02).
    """
    _require_enabled()
    if not CT.billing_enabled():
        raise HTTPException(409, {"error": "BILLING_TEST_MODE", "message": "Profit share is in test mode: nothing is charged."})
    uid = _uid(user)
    sb = await _service_client()
    await _own_follow(sb, uid, str(follow_id))
    rows = await _rows(
        sb.table("copy_profit_statements")
        .select("id, follow_id, follower_id, status, amount_minor, charge_currency, provider_order_id")
        .eq("id", str(statement_id))
        .eq("follow_id", str(follow_id))
        .eq("follower_id", uid)
        .limit(1)
    )
    statement = rows[0] if rows else None
    if statement is None:
        raise HTTPException(404, {"error": "STATEMENT_NOT_FOUND", "message": "No such statement."})
    if statement.get("status") not in CT.UNPAID_STATUSES:
        raise HTTPException(409, {"error": "STATEMENT_NOT_PAYABLE", "message": f"This statement is {statement.get('status')}."})
    if statement.get("charge_currency") != "INR" or int(statement.get("amount_minor") or 0) < CT.RAZORPAY_MIN_MINOR:
        raise HTTPException(409, {"error": "STATEMENT_NOT_PAYABLE", "message": "This statement has no payable amount."})
    if statement.get("provider_order_id"):
        # One order per statement: a retried checkout reuses it, so a payment can only ever
        # settle this statement once.
        from backend_app.routers.billing import _validate_keys

        try:
            key_id = _validate_keys("razorpay")
        except HTTPException:
            raise HTTPException(503, {"error": "PAYMENTS_UNAVAILABLE", "message": "Payments are unavailable right now. Nothing was charged."})
        return {
            "order_id": statement["provider_order_id"],
            "razorpay_key": key_id,
            "amount": int(statement["amount_minor"]),
            "currency": "INR",
        }
    try:
        order = await asyncio.to_thread(CT.create_payment_order, statement, user_id=uid)
    except CT.PaymentOrderFailed as exc:
        logger.error("[F5] profit-share order not created: %s", exc)
        raise HTTPException(503, {"error": "PAYMENTS_UNAVAILABLE", "message": "Payments are unavailable right now. Nothing was charged."})
    claimed = await _rows(
        sb.table("copy_profit_statements")
        .update({"provider_order_id": order["order_id"], "status": "pending_payment"})
        .eq("id", str(statement_id))
        .eq("status", "due")
        .is_("provider_order_id", "null")
    )
    if not claimed:
        # A concurrent request attached its order first; use that one.
        again = await _rows(
            sb.table("copy_profit_statements").select("provider_order_id, status").eq("id", str(statement_id)).limit(1)
        )
        current = again[0] if again else {}
        if current.get("status") not in CT.UNPAID_STATUSES or not current.get("provider_order_id"):
            raise HTTPException(409, {"error": "STATEMENT_NOT_PAYABLE", "message": "This statement changed; reload and try again."})
        order = {**order, "order_id": current["provider_order_id"]}
    return order


@router.get("/seller/followers")
@limiter.limit("30/minute")
async def seller_followers(request: Request, user: dict = Depends(get_current_user)):
    """A seller's follower counts per listing and their profit-share accruals (test and real).
    Never a follower's identity or account details."""
    _require_enabled()
    uid = _uid(user)
    sb = await _service_client()
    follows = await _rows(
        sb.table("copy_follows").select("library_id, pricing_model, status").eq("leader_user_id", uid).neq("status", "stopped")
    )
    by_listing: Dict[str, Dict[str, int]] = {}
    for f in follows:
        counts = by_listing.setdefault(str(f["library_id"]), {"active": 0, "paused": 0, "subscription": 0, "profit_share": 0})
        counts[str(f.get("status"))] = counts.get(str(f.get("status")), 0) + 1
        counts[str(f.get("pricing_model"))] = counts.get(str(f.get("pricing_model")), 0) + 1
    statements = await _rows(
        sb.table("copy_profit_statements").select("fee_amount, period_start, status").eq("seller_id", uid)
    )
    accrued = round(sum(float(s.get("fee_amount") or 0) for s in statements if (s.get("status") or "test") == "test"), 2)
    paid = round(sum(float(s.get("fee_amount") or 0) for s in statements if s.get("status") == "paid"), 2)
    due = round(sum(float(s.get("fee_amount") or 0) for s in statements if s.get("status") in CT.UNPAID_STATUSES), 2)
    return {
        "listings": by_listing,
        "profit_share_accrued_test": accrued,
        "profit_share_paid": paid,
        "profit_share_due": due,
        "billing_test_mode": not CT.billing_enabled(),
    }


class AccrueRequest(BaseModel):
    period_start: date
    period_end: date


@router.post("/admin/accrue")
@limiter.limit("5/minute")
async def admin_accrue(request: Request, body: AccrueRequest, admin: dict = Depends(get_admin_user)):
    """Write the period's profit-share statements for every live profit-share follow, then
    pause follows whose earlier statements are overdue. Test-mode statements unless real
    billing is switched on."""
    _require_enabled()
    if body.period_end < body.period_start:
        raise HTTPException(422, {"error": "INVALID_PERIOD", "message": "period_end is before period_start."})
    sb = await _service_client()
    follows = await _rows(
        sb.table("copy_follows")
        .select("id, follower_id, leader_user_id, follower_strategy_id, profit_share_pct, high_water_mark, created_at, pricing_model")
        .eq("pricing_model", "profit_share")
        .neq("status", "stopped")
    )
    written, skipped = 0, 0
    for follow in follows:
        try:
            await CT.accrue(sb, follow, period_start=body.period_start.isoformat(), period_end=body.period_end.isoformat())
            written += 1
        except Exception as exc:  # noqa: BLE001 - e.g. the period was already accrued
            skipped += 1
            logger.info("[F5] accrual skipped for a follow: %s", type(exc).__name__)
    paused = await CT.pause_overdue(sb)
    return {"written": written, "skipped": skipped, "paused_overdue": paused, "test_mode": not CT.billing_enabled()}
