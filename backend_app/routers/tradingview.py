"""F4: TradingView webhooks.

Two kinds of route:

* Authenticated management (``/strategy-graph``, ``/webhooks``, ``/alerts``): build a
  TradingView strategy's graph (the client saves it through ``POST /api/strategies`` like
  any other, so plan quotas and validation apply), create / rotate / revoke its secret URL,
  and read what alerts arrived and what became of them.
* The public receiver ``POST /hook/{token}``: TradingView cannot authenticate, so the
  token in the path is the credential. The receiver only QUEUES the alert for the user's
  running deployment(s) of that strategy; the bot places nothing that its own risk checks,
  kill switches and entitlement checks do not allow. See ``backend/tradingview.py``.
"""

from __future__ import annotations

import inspect
import logging
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field

from backend_app.backend import tradingview as TV
from backend_app.core.dependencies import get_current_user, get_service_supabase_async
from backend_app.core.rate_limit import limiter

logger = logging.getLogger(__name__)

router = APIRouter()

#: Deployments an alert is queued for. A paused bot skips signals and the alert would only
#: go stale, so it is not one.
RECEIVING_STATUSES = ("running", "active", "deployed", "starting", "restarting")

PUBLIC_BASE_PATH = "/api/tradingview/hook/"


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


def _hook_url(request: Request, token: str) -> str:
    base = str(request.base_url).rstrip("/")
    return f"{base}{PUBLIC_BASE_PATH}{token}"


# ---------------------------------------------------------------------------
# Management
# ---------------------------------------------------------------------------


@router.get("/strategy-graph")
@limiter.limit("30/minute")
async def get_strategy_graph(
    request: Request,
    symbol: str = Query("BTC/USDT", max_length=30),
    timeframe: str = Query("1m", max_length=4),
    entry_pct: float = Query(TV.DEFAULT_ENTRY_PCT, gt=0, le=100),
    name: Optional[str] = Query(None, max_length=120),
    user: dict = Depends(get_current_user),
):
    """The body to save a TradingView strategy with ``POST /api/strategies``. Writes nothing."""
    try:
        return TV.build_strategy_payload(symbol=symbol, timeframe=timeframe, name=name, entry_pct=entry_pct)
    except TV.AlertError as exc:
        raise HTTPException(422, {"error": exc.code, "message": exc.message})
    except Exception as exc:  # noqa: BLE001 - e.g. a symbol the normaliser refuses
        code = getattr(exc, "code", "INVALID_STRATEGY")
        raise HTTPException(422, {"error": code, "message": str(exc)})


async def _current_graph(sb: Any, strategy_id: str) -> Optional[Dict[str, Any]]:
    rows = await _rows(
        sb.table("strategy_versions")
        .select("blueprint")
        .eq("strategy_id", strategy_id)
        .eq("is_current", True)
        .limit(1)
    )
    graph = rows[0].get("blueprint") if rows else None
    return graph if isinstance(graph, dict) else None


async def _owned_tradingview_strategy(sb: Any, uid: str, strategy_id: str) -> Dict[str, Any]:
    rows = await _rows(
        sb.table("strategies").select("id, name").eq("id", strategy_id).eq("user_id", uid).limit(1)
    )
    if not rows:
        raise HTTPException(404, {"error": "STRATEGY_NOT_FOUND", "message": "No such strategy."})
    graph = await _current_graph(sb, strategy_id)
    if not TV.is_tradingview_graph(graph):
        raise HTTPException(422, {
            "error": "NOT_A_TRADINGVIEW_STRATEGY",
            "message": "Only a strategy created as a TradingView strategy can receive alerts.",
        })
    return rows[0]


async def _issue(sb: Any, uid: str, strategy_id: str) -> tuple:
    token = TV.new_token()
    rows = await _rows(
        sb.table("tradingview_webhooks").insert(
            {"user_id": uid, "strategy_id": strategy_id, "token_hash": TV.token_hash(token)}
        )
    )
    return token, (rows[0] if rows else {})


def _public_webhook(row: Dict[str, Any], name: Optional[str] = None) -> Dict[str, Any]:
    return {
        "id": row.get("id"),
        "strategy_id": row.get("strategy_id"),
        "strategy_name": name,
        "created_at": row.get("created_at"),
        "last_alert_at": row.get("last_alert_at"),
    }


class CreateWebhookRequest(BaseModel):
    strategy_id: UUID = Field(..., description="A TradingView strategy you own")


def _not_provisioned(exc: Exception) -> bool:
    text = str(exc)
    return "tradingview_" in text and ("42P01" in text or "does not exist" in text or "PGRST205" in text)


@router.get("/webhooks")
@limiter.limit("60/minute")
async def list_webhooks(request: Request, user: dict = Depends(get_current_user)):
    uid = _uid(user)
    sb = await _service_client()
    try:
        hooks = await _rows(
            sb.table("tradingview_webhooks")
            .select("id, strategy_id, created_at, last_alert_at, revoked_at")
            .eq("user_id", uid)
        )
    except Exception as exc:  # noqa: BLE001
        if _not_provisioned(exc):
            return {"available": False, "webhooks": []}
        raise HTTPException(503, {"error": "WEBHOOKS_UNREADABLE", "message": "Your webhooks could not be read."})
    active = [h for h in hooks if not h.get("revoked_at")]
    names: Dict[str, str] = {}
    if active:
        strategies = await _rows(
            sb.table("strategies").select("id, name").in_("id", [str(h["strategy_id"]) for h in active])
        )
        names = {str(s["id"]): s.get("name") for s in strategies}
    return {
        "available": True,
        "webhooks": [_public_webhook(h, names.get(str(h.get("strategy_id")))) for h in active],
    }


@router.post("/webhooks", status_code=201)
@limiter.limit("10/minute")
async def create_webhook(request: Request, body: CreateWebhookRequest, user: dict = Depends(get_current_user)):
    """Issue the strategy's alert URL. The URL (with its secret) is returned ONCE."""
    uid = _uid(user)
    sid = str(body.strategy_id)
    sb = await _service_client()
    strategy = await _owned_tradingview_strategy(sb, uid, sid)
    existing = await _rows(
        sb.table("tradingview_webhooks").select("id, revoked_at").eq("strategy_id", sid)
    )
    if any(not h.get("revoked_at") for h in existing):
        raise HTTPException(409, {
            "error": "WEBHOOK_EXISTS",
            "message": "This strategy already has an alert URL. Rotate it to get a new one.",
        })
    try:
        token, row = await _issue(sb, uid, sid)
    except Exception as exc:  # noqa: BLE001
        logger.error("[F4] webhook create failed for %s: %s", uid, type(exc).__name__)
        raise HTTPException(503, {"error": "WEBHOOK_NOT_CREATED", "message": "The alert URL was not created."})
    return {"webhook": _public_webhook(row, strategy.get("name")), "url": _hook_url(request, token)}


async def _owned_active_webhook(sb: Any, uid: str, webhook_id: str) -> Dict[str, Any]:
    rows = await _rows(
        sb.table("tradingview_webhooks")
        .select("id, strategy_id, revoked_at")
        .eq("id", webhook_id)
        .eq("user_id", uid)
        .limit(1)
    )
    if not rows or rows[0].get("revoked_at"):
        raise HTTPException(404, {"error": "WEBHOOK_NOT_FOUND", "message": "No such alert URL."})
    return rows[0]


async def _revoke(sb: Any, webhook_id: str) -> None:
    await _rows(
        sb.table("tradingview_webhooks")
        .update({"revoked_at": datetime.now(timezone.utc).isoformat()})
        .eq("id", webhook_id)
    )


@router.post("/webhooks/{webhook_id}/rotate")
@limiter.limit("10/minute")
async def rotate_webhook(request: Request, webhook_id: UUID, user: dict = Depends(get_current_user)):
    """Revoke the URL and issue a new one (returned ONCE). The old URL stops working at once."""
    uid = _uid(user)
    sb = await _service_client()
    hook = await _owned_active_webhook(sb, uid, str(webhook_id))
    await _revoke(sb, str(webhook_id))
    token, row = await _issue(sb, uid, str(hook["strategy_id"]))
    return {"webhook": _public_webhook(row), "url": _hook_url(request, token)}


@router.delete("/webhooks/{webhook_id}")
@limiter.limit("10/minute")
async def revoke_webhook(request: Request, webhook_id: UUID, user: dict = Depends(get_current_user)):
    uid = _uid(user)
    sb = await _service_client()
    await _owned_active_webhook(sb, uid, str(webhook_id))
    await _revoke(sb, str(webhook_id))
    return {"revoked": True}


@router.get("/alerts")
@limiter.limit("60/minute")
async def list_alerts(
    request: Request,
    limit: int = Query(50, ge=1, le=200),
    user: dict = Depends(get_current_user),
):
    uid = _uid(user)
    sb = await _service_client()
    try:
        rows = await _rows(
            sb.table("tradingview_alerts")
            .select("id, strategy_id, deployment_id, action, alert_id, outcome, reason, received_at")
            .eq("user_id", uid)
            .order("received_at", desc=True)
            .limit(limit)
        )
    except Exception as exc:  # noqa: BLE001
        if _not_provisioned(exc):
            return {"available": False, "alerts": []}
        raise HTTPException(503, {"error": "ALERTS_UNREADABLE", "message": "Your alerts could not be read."})
    return {"available": True, "alerts": rows}


# ---------------------------------------------------------------------------
# The public receiver
# ---------------------------------------------------------------------------


async def _log(sb: Any, hook: Dict[str, Any], *, outcome: str, reason: Optional[str] = None,
               action: Optional[str] = None, alert_id: Optional[str] = None,
               deployment_id: Optional[str] = None) -> None:
    try:
        await _rows(
            sb.table("tradingview_alerts").insert(
                {
                    "webhook_id": hook["id"],
                    "user_id": hook["user_id"],
                    "strategy_id": hook["strategy_id"],
                    "deployment_id": deployment_id,
                    "action": action,
                    "alert_id": alert_id,
                    "outcome": outcome,
                    "reason": reason,
                }
            )
        )
    except Exception as exc:  # noqa: BLE001 - the log is evidence, not the decision
        logger.warning("[F4] alert log write failed: %s", type(exc).__name__)


def _token_key(request: Request) -> str:
    return "tvhook:" + TV.token_hash(request.path_params.get("token", ""))[:16]


@router.post("/hook/{token}", status_code=202)
@limiter.limit("30/minute", key_func=_token_key)
async def receive_alert(request: Request, token: str):
    """TradingView posts here. Queues the alert for the strategy's running bot(s)."""
    if not 20 <= len(token) <= 128:
        raise HTTPException(404, {"error": "WEBHOOK_NOT_FOUND"})
    sb = await _service_client()
    hooks = await _rows(
        sb.table("tradingview_webhooks")
        .select("id, user_id, strategy_id, revoked_at")
        .eq("token_hash", TV.token_hash(token))
        .limit(1)
    )
    if not hooks or hooks[0].get("revoked_at"):
        raise HTTPException(404, {"error": "WEBHOOK_NOT_FOUND"})
    hook = hooks[0]

    body = await request.body()
    graph = await _current_graph(sb, str(hook["strategy_id"]))
    if not TV.is_tradingview_graph(graph):
        await _log(sb, hook, outcome="rejected", reason="NOT_A_TRADINGVIEW_STRATEGY")
        raise HTTPException(409, {"error": "NOT_A_TRADINGVIEW_STRATEGY"})
    try:
        alert = TV.parse_alert(body, strategy_symbol=TV.graph_symbol(graph))
    except TV.AlertError as exc:
        await _log(sb, hook, outcome="rejected", reason=exc.code)
        raise HTTPException(422, {"error": exc.code, "message": exc.message})

    deployments = await _rows(
        sb.table("strategy_deployments")
        .select("id, status")
        .eq("user_id", str(hook["user_id"]))
        .eq("strategy_id", str(hook["strategy_id"]))
        .in_("status", list(RECEIVING_STATUSES))
    )
    action = alert.decision.lower()
    if not deployments:
        await _log(sb, hook, outcome="rejected", reason="NO_RUNNING_DEPLOYMENT", action=action, alert_id=alert.alert_id)
        raise HTTPException(409, {
            "error": "NO_RUNNING_DEPLOYMENT",
            "message": "This strategy is not running, so the alert was not acted on.",
        })

    try:
        if not await TV.first_delivery(str(hook["id"]), alert):
            await _log(sb, hook, outcome="duplicate", action=action, alert_id=alert.alert_id)
            return {"status": "duplicate", "queued_for": 0}
        for dep in deployments:
            await TV.enqueue(str(dep["id"]), alert)
            await _log(sb, hook, outcome="queued", action=action, alert_id=alert.alert_id,
                       deployment_id=str(dep["id"]))
    except Exception as exc:  # noqa: BLE001
        logger.error("[F4] alert queue unavailable: %s", type(exc).__name__)
        await _log(sb, hook, outcome="rejected", reason="QUEUE_UNAVAILABLE", action=action,
                   alert_id=alert.alert_id)
        raise HTTPException(503, {"error": "QUEUE_UNAVAILABLE"})
    queued = len(deployments)

    try:
        await _rows(
            sb.table("tradingview_webhooks")
            .update({"last_alert_at": datetime.now(timezone.utc).isoformat()})
            .eq("id", hook["id"])
        )
    except Exception:  # noqa: BLE001 - a display field only
        pass
    return {"status": "queued", "queued_for": queued}
