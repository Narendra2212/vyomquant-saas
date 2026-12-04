"""routers/payouts.py — payout details, payout history, admin payout queue, RazorpayX webhook (PAY-AUTO-01).

Mounted at /api/payouts.

  GET  /beneficiary                       the caller's payout details, masked
  PUT  /beneficiary                       save bank account or UPI + PAN (encrypted)
  GET  /history                           the caller's creator + referral payouts
  GET  /admin/queue                       admin: payouts with their dispatch state
  POST /admin/{kind}/{payout_id}/decision admin: approve / hold / clear
  GET  /admin/settings                    admin: automation settings + rail status
  PUT  /admin/settings                    admin: change them
  POST /razorpayx/webhook                 RazorpayX payout status events (signed)

payout_beneficiaries, payout_settings, payout_dispatches and payout_approvals have no
browser RLS policy at all, so every query here runs on the service-role client, and
always AFTER the caller's identity (or admin role) has been established.
"""

from __future__ import annotations

import inspect
import json
import logging
import re
from datetime import datetime, timezone
from typing import Literal, Optional

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field

from backend_app.core import payout_crypto, razorpayx_client
from backend_app.core.dependencies import get_admin_user, get_current_user, get_service_supabase
from backend_app.core.payout_dispatcher import DETAILS_COOLDOWN, PayoutDispatcher
from backend_app.core.rate_limit import limiter

logger = logging.getLogger("Payouts")
router = APIRouter()

IFSC_RE = re.compile(r"^[A-Z]{4}0[A-Z0-9]{6}$")
VPA_RE = re.compile(r"^[A-Za-z0-9._-]{2,255}@[A-Za-z]{2,64}$")
PAN_RE = re.compile(r"^[A-Z]{5}[0-9]{4}[A-Z]$")
ACCOUNT_RE = re.compile(r"^[0-9]{9,18}$")


async def _exec(query):
    resp = query.execute()
    if inspect.isawaitable(resp):
        resp = await resp
    return getattr(resp, "data", None)


def _require_db(sb):
    if sb is None:
        raise HTTPException(status_code=503, detail="Database connection unavailable")
    return sb


def _masked(row: Optional[dict]) -> dict:
    if not row:
        return {"configured": False}
    changed = row.get("details_changed_at")
    ready_at = None
    try:
        ready_at = (datetime.fromisoformat(str(changed).replace("Z", "+00:00")) + DETAILS_COOLDOWN).isoformat()
    except (TypeError, ValueError):
        pass
    return {
        "configured": True,
        "method": row["method"],
        "account_holder_name": row["account_holder_name"],
        "bank_account_last4": row.get("bank_account_last4"),
        "bank_ifsc": row.get("bank_ifsc"),
        "vpa": row.get("vpa"),
        "pan_on_file": bool(row.get("pan_enc")),
        "pan_last4": row.get("pan_last4"),
        "details_changed_at": changed,
        "eligible_for_payouts_from": ready_at,
    }


# ── payout details ────────────────────────────────────────────────────────────
class BeneficiaryIn(BaseModel):
    method: Literal["bank_account", "vpa"]
    account_holder_name: str = Field(..., min_length=3, max_length=120)
    account_number: Optional[str] = Field(None, max_length=40)
    ifsc: Optional[str] = Field(None, max_length=11)
    vpa: Optional[str] = Field(None, max_length=300)
    pan: Optional[str] = Field(None, max_length=10)


@router.get("/beneficiary")
async def get_beneficiary(user: dict = Depends(get_current_user), sb=Depends(get_service_supabase)):
    db = _require_db(sb)
    rows = await _exec(db.table("payout_beneficiaries").select("*").eq("user_id", user["id"]).limit(1)) or []
    return _masked(rows[0] if rows else None)


@router.put("/beneficiary")
@limiter.limit("10/hour")
async def put_beneficiary(request: Request, body: BeneficiaryIn,
                          user: dict = Depends(get_current_user), sb=Depends(get_service_supabase)):
    db = _require_db(sb)
    name = " ".join(body.account_holder_name.split())
    acct_enc = acct_last4 = ifsc = vpa = pan_enc = pan_last4 = None
    if body.method == "bank_account":
        acct = re.sub(r"\s", "", body.account_number or "")
        ifsc = (body.ifsc or "").strip().upper()
        if not ACCOUNT_RE.match(acct):
            raise HTTPException(status_code=422, detail="Account number must be 9 to 18 digits.")
        if not IFSC_RE.match(ifsc):
            raise HTTPException(status_code=422, detail="IFSC must look like ABCD0123456.")
        try:
            acct_enc = payout_crypto.encrypt(acct)
        except payout_crypto.PayoutCryptoUnavailable:
            raise HTTPException(status_code=503, detail="Payout details cannot be stored right now.")
        acct_last4 = acct[-4:]
    else:
        vpa = (body.vpa or "").strip()
        if not VPA_RE.match(vpa):
            raise HTTPException(status_code=422, detail="UPI ID must look like name@bank.")

    if body.pan is not None and body.pan.strip():
        pan = body.pan.strip().upper()
        if not PAN_RE.match(pan):
            raise HTTPException(status_code=422, detail="PAN must look like ABCDE1234F.")
        try:
            pan_enc = payout_crypto.encrypt(pan)
        except payout_crypto.PayoutCryptoUnavailable:
            raise HTTPException(status_code=503, detail="Payout details cannot be stored right now.")
        pan_last4 = pan[-4:]

    now_iso = datetime.now(timezone.utc).isoformat()
    row = {
        "user_id": user["id"], "method": body.method, "account_holder_name": name,
        "bank_account_number_enc": acct_enc, "bank_account_last4": acct_last4, "bank_ifsc": ifsc,
        "vpa": vpa, "pan_enc": pan_enc, "pan_last4": pan_last4,
        # Any change invalidates the RazorpayX fund account and restarts the cool-down.
        "razorpayx_contact_id": None, "razorpayx_fund_account_id": None,
        "details_changed_at": now_iso, "updated_at": now_iso,
    }
    saved = await _exec(db.table("payout_beneficiaries").upsert({
        "user_id": row["user_id"], "method": row["method"], "account_holder_name": row["account_holder_name"],
        "bank_account_number_enc": row["bank_account_number_enc"],
        "bank_account_last4": row["bank_account_last4"], "bank_ifsc": row["bank_ifsc"], "vpa": row["vpa"],
        "pan_enc": row["pan_enc"], "pan_last4": row["pan_last4"],
        "razorpayx_contact_id": None, "razorpayx_fund_account_id": None,
        "details_changed_at": row["details_changed_at"], "updated_at": row["updated_at"],
    }, on_conflict="user_id")) or []
    logger.info(f"[Payouts] payout details updated for user {user['id']} (method={body.method})")
    return _masked(saved[0] if saved else row)


# ── payout history ────────────────────────────────────────────────────────────
async def _dispatch_map(db, kind: str, ids: list) -> dict:
    if not ids:
        return {}
    rows = await _exec(db.table("payout_dispatches").select(
        "payout_id,status,provider_status,utr,failure_reason,created_at,finished_at,"
        "amount_minor,currency,fx_rate,fx_rate_source,fx_rate_at")
        .eq("payout_kind", kind).in_("payout_id", ids).order("created_at")) or []
    return {r["payout_id"]: r for r in rows}


def _sent_fields(dispatch: Optional[dict]) -> dict:
    """What actually went to the bank: always INR (RazorpayX pays out only in INR), and
    the rate used when the payout was owed in another currency. Empty until sent."""
    if not dispatch or dispatch.get("status") == "failed":
        return {"sent_amount_minor": None, "sent_currency": None, "fx_rate": None, "fx_rate_at": None}
    rate = dispatch.get("fx_rate")
    return {
        "sent_amount_minor": dispatch.get("amount_minor"),
        "sent_currency": dispatch.get("currency"),
        "fx_rate": float(rate) if rate is not None else None,
        "fx_rate_at": dispatch.get("fx_rate_at"),
    }


def _display_status(payout_status: str, dispatch: Optional[dict]) -> str:
    if payout_status in ("completed", "rejected"):
        return "paid" if payout_status == "completed" else "returned_to_balance"
    if dispatch and dispatch.get("status") in ("queued", "sent"):
        return "sending"
    return "scheduled"


@router.get("/history")
async def payout_history(limit: int = Query(50, ge=1, le=200),
                         user: dict = Depends(get_current_user), sb=Depends(get_service_supabase)):
    db = _require_db(sb)
    creator = await _exec(db.table("marketplace_creator_payouts").select(
        "id,amount_minor,currency,status,reference,reason,created_at,settled_at")
        .eq("owner_id", user["id"]).order("created_at", desc=True).limit(limit)) or []
    referral = await _exec(db.table("referral_payouts").select(
        "id,amount,currency,status,payout_method,created_at,processed_at")
        .eq("user_id", user["id"]).order("created_at", desc=True).limit(limit)) or []
    cmap = await _dispatch_map(db, "creator", [p["id"] for p in creator])
    rmap = await _dispatch_map(db, "referral", [p["id"] for p in referral])
    items = [{
        "kind": "creator", "id": p["id"], "amount_minor": p["amount_minor"], "currency": p["currency"],
        "status": _display_status(p["status"], cmap.get(p["id"])), "created_at": p["created_at"],
        "settled_at": p.get("settled_at"), "utr": (cmap.get(p["id"]) or {}).get("utr"),
        **_sent_fields(cmap.get(p["id"])),
    } for p in creator] + [{
        "kind": "referral", "id": p["id"], "amount_minor": int(round(float(p["amount"]) * 100)),
        "currency": p["currency"], "status": _display_status(p["status"], rmap.get(p["id"])),
        "created_at": p["created_at"], "settled_at": p.get("processed_at"),
        "utr": (rmap.get(p["id"]) or {}).get("utr"),
        **_sent_fields(rmap.get(p["id"])),
    } for p in referral]
    items.sort(key=lambda i: i["created_at"] or "", reverse=True)
    return {"payouts": items[:limit]}


# ── admin ─────────────────────────────────────────────────────────────────────
@router.get("/admin/queue")
async def admin_queue(status: Literal["open", "all"] = "open", limit: int = Query(200, ge=1, le=500),
                      admin: dict = Depends(get_admin_user), sb=Depends(get_service_supabase)):
    db = _require_db(sb)
    open_only = status == "open"
    cq = db.table("marketplace_creator_payouts").select("*").order("created_at", desc=True).limit(limit)
    rq = db.table("referral_payouts").select("*").order("created_at", desc=True).limit(limit)
    if open_only:
        cq = cq.eq("status", "pending")
        rq = rq.in_("status", ["pending", "processing"])
    creator = await _exec(cq) or []
    referral = await _exec(rq) or []
    cmap = await _dispatch_map(db, "creator", [p["id"] for p in creator])
    rmap = await _dispatch_map(db, "referral", [p["id"] for p in referral])
    approvals = await _exec(db.table("payout_approvals").select("*")) or []
    amap = {(a["payout_kind"], a["payout_id"]): a for a in approvals}
    users = list({p["owner_id"] for p in creator} | {p["user_id"] for p in referral})
    bens = await _exec(db.table("payout_beneficiaries").select(
        "user_id,method,bank_account_last4,vpa,details_changed_at").in_("user_id", users)) if users else []
    bmap = {b["user_id"]: b for b in bens or []}

    def item(kind, p, uid, amount_minor, dmap):
        b = bmap.get(uid)
        a = amap.get((kind, p["id"]))
        return {
            "kind": kind, "id": p["id"], "user_id": uid, "amount_minor": amount_minor,
            "currency": p["currency"], "payout_status": p["status"], "created_at": p["created_at"],
            "automatic": kind == "creator" or str(p.get("payout_method") or "").startswith("razorpayx_"),
            "dispatch": dmap.get(p["id"]),
            "decision": (a or {}).get("decision"),
            "beneficiary": None if not b else {
                "method": b["method"],
                "destination": f"A/c ••{b['bank_account_last4']}" if b["method"] == "bank_account" else b["vpa"],
                "details_changed_at": b["details_changed_at"]},
        }

    items = [item("creator", p, p["owner_id"], int(p["amount_minor"]), cmap) for p in creator] + \
            [item("referral", p, p["user_id"], int(round(float(p["amount"]) * 100)), rmap) for p in referral]
    items.sort(key=lambda i: i["created_at"] or "", reverse=True)
    return {"payouts": items}


class DecisionIn(BaseModel):
    decision: Literal["approved", "held", "clear"]
    note: Optional[str] = Field(None, max_length=300)


@router.post("/admin/{kind}/{payout_id}/decision")
async def admin_decision(kind: Literal["creator", "referral"], payout_id: str, body: DecisionIn,
                         admin: dict = Depends(get_admin_user), sb=Depends(get_service_supabase)):
    db = _require_db(sb)
    if body.decision == "clear":
        await _exec(db.table("payout_approvals").delete().eq("payout_kind", kind).eq("payout_id", payout_id))
    else:
        await _exec(db.table("payout_approvals").upsert({
            "payout_kind": kind, "payout_id": payout_id, "decision": body.decision,
            "decided_by": admin["id"], "note": body.note,
            "decided_at": datetime.now(timezone.utc).isoformat()}, on_conflict="payout_kind,payout_id"))
    logger.info(f"[Payouts] admin {admin['id']} set {kind} payout {payout_id} -> {body.decision}")
    return {"kind": kind, "payout_id": payout_id, "decision": None if body.decision == "clear" else body.decision}


def _settings_out(row: dict) -> dict:
    return {
        "auto_enabled": bool(row.get("auto_enabled")),
        "hold_days": row.get("hold_days"),
        "min_payout_inr": round(int((row.get("min_payout_minor") or {}).get("INR", 0)) / 100, 2),
        "manual_approval_above_inr": round(int(row.get("manual_approval_above_minor") or 0) / 100, 2),
        "last_referral_sweep_at": row.get("last_referral_sweep_at"),
        "rail_configured": razorpayx_client.is_configured(),
        "rail_test_mode": razorpayx_client.is_test_mode(),
        "updated_at": row.get("updated_at"),
    }


@router.get("/admin/settings")
async def admin_get_settings(admin: dict = Depends(get_admin_user), sb=Depends(get_service_supabase)):
    db = _require_db(sb)
    rows = await _exec(db.table("payout_settings").select("*").eq("id", 1).limit(1)) or []
    if not rows:
        raise HTTPException(status_code=503, detail="Payout settings are not provisioned")
    return _settings_out(rows[0])


class SettingsIn(BaseModel):
    auto_enabled: Optional[bool] = None
    hold_days: Optional[int] = Field(None, ge=0, le=180)
    min_payout_inr: Optional[float] = Field(None, ge=1, le=1_000_000)
    manual_approval_above_inr: Optional[float] = Field(None, ge=0, le=100_000_000)


@router.put("/admin/settings")
async def admin_put_settings(body: SettingsIn, admin: dict = Depends(get_admin_user),
                             sb=Depends(get_service_supabase)):
    db = _require_db(sb)
    if body.auto_enabled and not razorpayx_client.is_configured():
        raise HTTPException(status_code=409, detail=(
            "RazorpayX is not configured on the server, so automatic payouts cannot be "
            "switched on yet."))
    current = (await _exec(db.table("payout_settings").select("*").eq("id", 1).limit(1)) or [{}])[0]
    min_minor = dict(current.get("min_payout_minor") or {})
    if body.min_payout_inr is not None:
        min_minor["INR"] = int(round(body.min_payout_inr * 100))
    patch = {
        "auto_enabled": body.auto_enabled if body.auto_enabled is not None else bool(current.get("auto_enabled")),
        "hold_days": body.hold_days if body.hold_days is not None else current.get("hold_days", 14),
        "min_payout_minor": min_minor,
        "manual_approval_above_minor": (int(round(body.manual_approval_above_inr * 100))
                                        if body.manual_approval_above_inr is not None
                                        else current.get("manual_approval_above_minor")),
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "updated_by": admin["id"],
    }
    rows = await _exec(db.table("payout_settings").update({
        "auto_enabled": patch["auto_enabled"], "hold_days": patch["hold_days"],
        "min_payout_minor": patch["min_payout_minor"],
        "manual_approval_above_minor": patch["manual_approval_above_minor"],
        "updated_at": patch["updated_at"], "updated_by": patch["updated_by"],
    }).eq("id", 1)) or []
    logger.warning(f"[Payouts] admin {admin['id']} changed payout settings: "
                   f"{ {k: v for k, v in patch.items() if k not in ('updated_at', 'updated_by')} }")
    return _settings_out(rows[0] if rows else patch)


# ── RazorpayX webhook ─────────────────────────────────────────────────────────
@router.post("/razorpayx/webhook")
async def razorpayx_webhook(request: Request,
                            x_razorpay_signature: Optional[str] = Header(None),
                            sb=Depends(get_service_supabase)):
    raw = await request.body()
    if not razorpayx_client.verify_webhook_signature(raw, x_razorpay_signature):
        logger.warning("[Payouts] RazorpayX webhook with a missing or invalid signature rejected")
        raise HTTPException(status_code=400, detail="Invalid signature")
    try:
        event = json.loads(raw)
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid JSON")
    name = str(event.get("event") or "")
    if not name.startswith("payout."):
        return {"status": "ignored"}
    entity = (((event.get("payload") or {}).get("payout") or {}).get("entity")) or {}
    matched = await PayoutDispatcher(db=_require_db(sb)).handle_provider_event(entity)
    return {"status": "ok" if matched else "unknown_payout"}
