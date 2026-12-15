"""
routers/risk.py — Production-Grade Risk Management & Risk Settings API.

Comprehensive End-to-End Features:
- User-level & Tenant-level risk configuration (max daily loss, max positions, leverage, kill switches)
- Real-time risk status & utilization metrics (daily loss vs limit, position utilization, drawdown)
- Emergency kill-switch activation and recovery
- Strategy-specific capital allocation and trade limits
- Audit logging of risk violations and policy enforcement
- WebSocket real-time event broadcasting
- Cache invalidation and multi-tenant security
"""

import asyncio
from datetime import datetime, timezone
from decimal import Decimal
import inspect
import json
import logging
import os
import re
from typing import Any, Dict, List, Optional, Union

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, validator

from backend_app.core.dependencies import (
    create_request_supabase_async, get_alert, get_current_user,
    get_service_supabase_async, get_vault, get_ws_manager
)
from backend_app.core.background_tasks import fire_and_forget_task
# Imported as a MODULE, deliberately: `schedule_user_notification` must be resolved as an
# attribute at call time so a test (and any future decorator) can replace it. A
# `from ... import schedule_user_notification` would bind the original function object and
# make the producer untestable without reaching into this module's globals.
from backend_app.core import notification_dispatcher
from backend_app.core.cache.redis_manager import redis_manager

router = APIRouter()
logger = logging.getLogger("RiskRouter")

RISK_SETTINGS_CACHE_TTL = 300

# ═══════════════════════════════════════════════════════════════════════════
# IN-MEMORY STORE (Fallback & High-Performance Server-Authoritative State)
# ═══════════════════════════════════════════════════════════════════════════

_user_risk_settings: Dict[str, Dict[str, Any]] = {}
_user_strategy_limits: Dict[str, Dict[str, Dict[str, Any]]] = {} # user_id -> {strategy_id: limit_dict}
_user_kill_switch_state: Dict[str, bool] = {} # user_id -> is_active

# RISK-01: a per-process MIRROR of the durable trail in
# `public.risk_violation_audit`, not the trail itself. Kept because
# `record_risk_violation` is called from synchronous code on the per-bar
# evaluation path and must not block on a network write, and because it still
# answers `/violations` when no service-role client is configured. Bounded --
# the unbounded version grew until a strategy refused on every bar OOM-killed
# the task.
_risk_violations_log: Dict[str, List[Dict[str, Any]]] = {} # user_id -> list of violations
_VIOLATION_MIRROR_MAX_PER_USER = 200  # matches the /violations limit ceiling


def get_user_risk_settings_store(user_id: str) -> Dict[str, Any]:
    uid = str(user_id)
    if uid not in _user_risk_settings:
        _user_risk_settings[uid] = {
            "max_daily_loss": 500.0,
            "max_positions": 10,
            "max_leverage": 3,
            "circuit_breaker_armed": True,
            "circuit_breaker_breaches": 0,
            # RISK-05: "streak" defaults to `True` now that it is actually enforced
            # (`PaperTradingService.get_consecutive_loss_count`, wired into both order
            # paths) -- consistent with "loss" and "capital", whose real enforcement is
            # likewise unconditional on this flag. "blackswan" stays `True` here too: the
            # value is cosmetic for an unenforced guard either way, and changing it would
            # not change what the frontend renders (`UNENFORCED_GUARDS` forces its
            # display to "off" regardless of this stored value).
            "kill_switches": {
                "loss": True,
                "drawdown": True,
                "blackswan": True,
                "streak": True,
                "capital": True
            },
            "updated_at": datetime.now(timezone.utc).isoformat()
        }
    return _user_risk_settings[uid]


async def is_user_kill_switched_async(user_id: str) -> bool:
    """The user's halt as every worker sees it -- for any screen that reports it.

    Reads the shared ``tenant_halt`` store, so the answer does not depend on which worker
    served the request (see ``tenant_halt.read_halt_for_display``). Use this rather than
    :func:`is_user_kill_switched` anywhere that can await.
    """
    from backend_app.core.tenant_halt import read_halt_for_display

    return await read_halt_for_display(str(user_id))


def is_user_kill_switched(user_id: str) -> bool:
    """Synchronous, in-process view for dashboards and the paper path.

    The execution engine uses the durable, cross-worker ``tenant_halt`` store instead (RT-19);
    this mirror is only authoritative for the worker that set it.
    """
    uid = str(user_id)
    if _user_kill_switch_state.get(uid, False):
        return True
    from backend_app.core.tenant_halt import mirror_is_halted

    return mirror_is_halted(uid)


async def _persist_risk_violation(
    uid: str, rule: str, reason: str, detail: Dict[str, Any]
) -> bool:
    """Append one refusal to ``public.risk_violation_audit`` (RISK-01).

    Best effort by design. A risk refusal has already been decided by the time
    this runs; failing to record it must not un-refuse the order, and must not
    raise into the caller's path. Every failure is logged at ERROR because a
    silent gap in a safety audit trail is itself the defect.

    Returns True only when a row was accepted, so the caller's tests can
    distinguish "wrote" from "degraded to the mirror".
    """
    try:
        from backend_app.core.dependencies import get_service_supabase_async

        sb = await get_service_supabase_async()
    except Exception as exc:  # noqa: BLE001 - never propagate
        logger.error(
            "[RISK_VIOLATION] service client unavailable, refusal recorded in "
            "memory only: user=%s rule=%s err=%s", uid, rule, exc
        )
        return False

    if sb is None:
        # Ordinary shape of a local/dev/test environment with no
        # SUPABASE_SERVICE_ROLE_KEY. The mirror and the log line are all there
        # is, which is the pre-RISK-01 behaviour -- not a regression, but not
        # evidence either. Debug rather than error so local runs stay quiet.
        logger.debug(
            "[RISK_VIOLATION] no service-role client configured; refusal for "
            "user=%s rule=%s is in-memory only", uid, rule
        )
        return False

    try:
        result = sb.table("risk_violation_audit").insert({
            "user_id": uid,
            "rule": rule,
            "reason": reason,
            "detail": detail,
        }).execute()
        if inspect.isawaitable(result):
            await result
        return True
    except Exception as exc:  # noqa: BLE001 - never propagate
        logger.error(
            "[RISK_VIOLATION] durable write FAILED, refusal recorded in memory "
            "only: user=%s rule=%s err=%s", uid, rule, exc
        )
        return False


def record_risk_violation(user_id: str, rule: str, reason: str, details: Optional[Dict[str, Any]] = None) -> None:
    """Record a risk refusal durably, and mirror it in-process for fast reads.

    RISK-01. This used to append to ``_risk_violations_log`` and nothing else,
    which meant the trail died on restart (all seven services were replaced on
    2026-11-16 during the credential repair), could only ever answer for the
    one task that served the refusal, and grew without bound until a strategy
    refused every bar OOM-killed the task.

    The durable append is SCHEDULED, not awaited: this function is called from
    synchronous code on the per-bar evaluation path
    (``backend/paper_trading_service.py``, eight rules) and a refusal must
    neither wait on an audit write nor fail because one failed.
    """
    uid = str(user_id)
    detail = details or {}
    entry = {
        "id": f"violation_{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S%f')}",
        "user_id": uid,
        "rule": rule,
        "reason": reason,
        "details": detail,
        "timestamp": datetime.now(timezone.utc).isoformat()
    }

    # Bounded mirror. The cap is what stops the unbounded growth described
    # above; the endpoint's own `limit` is capped at 200, so retaining more
    # than this per user would serve no read.
    mirror = _risk_violations_log.setdefault(uid, [])
    mirror.append(entry)
    if len(mirror) > _VIOLATION_MIRROR_MAX_PER_USER:
        del mirror[:-_VIOLATION_MIRROR_MAX_PER_USER]

    logger.warning(f"[RISK_VIOLATION] user={uid} rule={rule} reason={reason}")

    # No running loop means a synchronous caller outside the server (a CLI or a
    # sync test). There is nothing to schedule onto, and blocking here would
    # put a network write on the refusal path, so the mirror and the log line
    # stand alone. Checked rather than caught from create_task so the failure
    # mode is explicit.
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return

    try:
        fire_and_forget_task(
            _persist_risk_violation(uid, rule, reason, detail),
            name=f"risk-violation-audit:{rule}",
        )
    except Exception as exc:  # noqa: BLE001 - never propagate
        logger.error(
            "[RISK_VIOLATION] could not schedule durable write: user=%s "
            "rule=%s err=%s", uid, rule, exc
        )

    # ── RISK-08 / T10: tell the CUSTOMER, not only the audit trail ──
    #
    # Until this, a refusal produced a durable row and a log line and nothing the account
    # holder could see. An account whose daily-loss limit had been hit refused every order
    # for the rest of the day and looked, from the product, like an account that was not
    # trading. The audit write above is for us; this is for them.
    #
    # Scheduled through the same no-loop guard as the audit write (both sit after the
    # `get_running_loop` check above), so a CLI or sync test still refuses, still mirrors
    # and still logs -- it just does not notify. Wrapped because a notification must never
    # propagate into a per-bar evaluation path.
    try:
        shape = _risk_breach_notification(rule, reason)
        if shape is not None:
            notification_dispatcher.schedule_user_notification(
                user_id=uid,
                event_type=shape["event_type"],
                category=shape["category"],
                severity=shape["severity"],
                title=shape["title"],
                message=shape["message"],
                metadata={**shape["metadata"], "details": detail},
            )
    except Exception as exc:  # noqa: BLE001 - never propagate
        logger.error(
            "[RISK_VIOLATION] could not schedule customer notification: user=%s "
            "rule=%s err=%s", uid, rule, exc
        )


#: The refusals that fire because MONEY WAS LOST, as opposed to because a cap was hit.
#:
#: These three are the platform's stop-loss. Each locks new position opens until its
#: condition clears, which is what a stop-loss does; there is no ORDER-level stop on the
#: production path (`deployment_runtime.EXECUTABLE_ORDER_TYPES` is `("market",)`, and
#: nothing evaluates `stop_loss_pct` outside the backtester). So these are the only real
#: stop-loss events this system can produce, and announcing them as such is not
#: fabricating a backtest concept into production.
STOP_LOSS_RULE_CODES: frozenset = frozenset({
    "MAX_DAILY_LOSS_EXCEEDED",
    "MAX_DRAWDOWN_EXCEEDED",
    "CONSECUTIVE_LOSS_LIMIT_EXCEEDED",
})

#: Rules whose refusal is ALREADY announced by the endpoint that produced it. Announcing
#: them here as well would send a customer two notifications for one act.
_SELF_ANNOUNCED_RULE_CODES: frozenset = frozenset({
    # `activate_kill_switch` dispatches its own `critical` kill_switch_activated and then
    # calls record_risk_violation for the audit trail. The audit write is the point of
    # that call, not a second alert.
    "KILL_SWITCH_MANUAL_ACTIVATION",
})


def _risk_breach_notification(rule: str, reason: str) -> Optional[Dict[str, Any]]:
    """The notification a risk refusal should produce, or ``None`` for silence.

    RISK-08 / T10. `record_risk_violation` wrote a durable audit row and a log line and
    told the CUSTOMER nothing -- so an account that refused every order for an hour
    because its daily-loss limit had been hit looked, from the product, like an account
    that simply was not trading.

    Returns a dict rather than dispatching, so the classification is testable without a
    loop, a store or a monkeypatch -- and so the hour-bucketed key below is asserted on
    its own terms.

    THE KEY CARRIES AN HOUR BUCKET. A breached limit refuses EVERY attempt while it
    holds, and the paper path evaluates these rules per bar; one notification per refusal
    is a storm, not coverage. The bucket makes every refusal of one rule inside one hour
    produce the SAME `idempotency_key`, which `uq_notifications_user_idempotency`
    collapses to one row. Collapsing is the database's job; this is the input that lets
    it do it.
    """
    rule_code = str(rule)
    if rule_code in _SELF_ANNOUNCED_RULE_CODES:
        return None

    is_stop_loss = rule_code in STOP_LOSS_RULE_CODES
    bucket = datetime.now(timezone.utc).strftime("%Y%m%d%H")

    if is_stop_loss:
        return {
            "event_type": "stop_loss_triggered",
            "category": "risk",
            # `critical`: the account has stopped taking positions and the customer did
            # not ask for that. It is also on the mandatory floor, so no preference hides
            # it -- see core/notification_preferences.MANDATORY_EVENT_TYPES.
            "severity": "critical",
            "title": "Trading Halted — Loss Limit Reached",
            "message": f"{reason} New positions are blocked until this clears.",
            "metadata": {
                "rule": rule_code,
                "idempotency_key": f"risk_breach:{rule_code}:{bucket}",
            },
        }

    return {
        "event_type": "risk_limit_breached",
        "category": "risk",
        "severity": "warning",
        "title": "Order Refused — Risk Limit",
        "message": reason,
        "metadata": {
            "rule": rule_code,
            "idempotency_key": f"risk_breach:{rule_code}:{bucket}",
        },
    }


def _safe_uid(uid: str) -> str:
    if re.match(r"^[a-zA-Z0-9\-_]{1,128}$", str(uid)):
        return str(uid)
    raise ValueError(f"Unsafe user_id: '{uid}'")


async def _sb(user: dict):
    token = user.get("access_token")
    if not token:
        return None
    try:
        res = create_request_supabase_async(token)
        return await res if inspect.isawaitable(res) else res
    except Exception:
        return None


def _persistence_configured() -> bool:
    """Whether a configuration store is attached to this deployment at all.

    RISK-06. The discriminator between "deliberately unconfigured" and "broken" is the
    CONFIG, not whether the caller presented a token. An authenticated request carrying a
    perfectly good JWT still has nowhere to persist to when `SUPABASE_URL` /
    `SUPABASE_ANON_KEY` are unset -- which is the normal state in DEV_MODE and in the test
    suite, and the first version of this fix wrongly answered 503 for it.

    Mirrors `core/dependencies.get_supabase`'s own test on the same two variables. Note
    that dependencies.py already fails CLOSED on a missing config in production (it raises
    rather than returning None), so in production this returning False means the
    deployment genuinely has no store and a 503 is the honest answer either way.
    """
    return bool(os.environ.get("SUPABASE_URL") and os.environ.get("SUPABASE_ANON_KEY"))


#: Columns `public.strategy_limits` actually declares, measured against production
#: 2026-11-18. The payload model carries a subset; `max_allocation_usd`, `max_leverage`
#: and `is_active` exist in the table with defaults and are deliberately NOT written here
#: -- this endpoint has no field for them and writing a default would silently reset a
#: value some other path set.
_STRATEGY_LIMIT_COLUMNS = (
    "max_position_size",
    "max_daily_trades",
    "allowed_symbols",
    "max_drawdown_pct",
    "enabled",
)


def _strategy_limit_row(uid: str, strategy_id: str, data: dict) -> dict:
    """One `strategy_limits` row from an API payload.

    Only keys the caller actually supplied are included, so a partial update does not
    overwrite unmentioned columns with model defaults. `user_id`/`strategy_id` carry the
    UNIQUE key (`uq_strategy_limits`) the upsert conflicts on.
    """
    row = {"user_id": uid, "strategy_id": str(strategy_id)}
    for col in _STRATEGY_LIMIT_COLUMNS:
        if col in data and data[col] is not None:
            row[col] = data[col]
    row["updated_at"] = datetime.now(timezone.utc).isoformat()
    return row


async def _persist_strategy_limits(user: dict, uid: str, rows: list[dict]) -> bool:
    """Upsert per-strategy limits, refusing rather than reporting a save that failed.

    WHY THIS WRITE USES THE SERVICE-ROLE CLIENT
    -------------------------------------------
    `public.strategy_limits` grants `authenticated` **SELECT only** -- measured against
    production 2026-11-18. The first version of this function wrote through the caller's
    own request-scoped client, which would have failed with 42501 on every save in
    production; the 503 below would have fired every time and the save still would not
    have worked. `scripts/sec22_authenticated_write_inventory.py` caught it in CI by
    noticing the inventory of browser-role writes had grown.

    Keeping it on the service-role client is also the right answer on the merits, and the
    same one MKT-10 reached for `strategy_backtests`: this table holds risk caps that
    `paper_trading_service` ENFORCES, so making the application depend on a browser-role
    write grant here would mean the grant could never be revoked, and a customer able to
    PostgREST-write their own caps could loosen what is enforced against them.

    The service-role client is not subject to RLS, so ownership is enforced here instead:
    `user_id` comes from `_strategy_limit_row`, which takes it from the verified JWT, and
    the upsert conflicts on `uq_strategy_limits (user_id, strategy_id)` so a row can only
    ever be created or updated for the authenticated caller. Reads are deliberately NOT
    moved -- `GET /strategy-limits` keeps the request-scoped client and its RLS layer.

    Returns True when the rows are durable, False only when no store is configured
    (DEV_MODE and the test suite). Raises 503 when a store should have been reachable and
    was not: a limit a trader is told was saved must be stored.
    """
    if not rows:
        return False
    if not user.get("access_token") or not _persistence_configured():
        return False

    try:
        res = get_service_supabase_async()
        sb = await res if inspect.isawaitable(res) else res
    except Exception as exc:
        logger.error(
            "[RISK-07] no service-role client for %s; refusing to report a "
            "strategy-limit save: %s", uid, exc,
        )
        sb = None
    if sb is None:
        raise HTTPException(
            status_code=503,
            detail={
                "error": "STRATEGY_LIMITS_PERSISTENCE_UNAVAILABLE",
                "message": "Strategy limits were not saved: the configuration store is "
                           "unavailable. Your existing limits remain in force.",
            },
        )
    try:
        q = sb.table("strategy_limits").upsert(
            rows, on_conflict="user_id,strategy_id"
        ).execute()
        await q if inspect.isawaitable(q) else q
        return True
    except Exception as exc:
        logger.error(
            "[RISK-07] strategy_limits upsert failed for %s, nothing was saved: %s",
            uid, exc,
        )
        raise HTTPException(
            status_code=503,
            detail={
                "error": "STRATEGY_LIMITS_PERSIST_FAILED",
                "message": "Strategy limits were not saved. Your existing limits remain "
                           "in force -- please retry.",
                "reason": str(exc)[:300],
            },
        )


# ═══════════════════════════════════════════════════════════════════════════
# SCHEMAS
# ═══════════════════════════════════════════════════════════════════════════

class RiskSettingsUpdateRequest(BaseModel):
    max_daily_loss: Optional[float] = Field(None, gt=0, le=1_000_000, description="Max daily loss in USD")
    max_positions: Optional[int] = Field(None, gt=0, le=100, description="Max concurrent open positions")
    max_leverage: Optional[int] = Field(None, ge=1, le=50, description="Max allowed account leverage")
    circuit_breaker_armed: Optional[bool] = Field(None, description="Armed state of institutional circuit breaker")
    kill_switches: Optional[Any] = Field(default=None, description="Kill switch configurations")


class RiskValidateRequest(BaseModel):
    max_daily_loss: Optional[float] = None
    max_positions: Optional[int] = None
    max_leverage: Optional[int] = None


class UserKillSwitchRequest(BaseModel):
    scope: str = "user"
    confirm_code: Optional[str] = "CONFIRM"
    reason: Optional[str] = "Emergency manual halt triggered"


# ═══════════════════════════════════════════════════════════════════════════
# ENDPOINTS
# ═══════════════════════════════════════════════════════════════════════════

@router.get("/settings")
async def get_risk_settings(user: dict = Depends(get_current_user)):
    """
    Get authoritative risk settings for authenticated user.
    """
    uid = str(user.get("id") or user.get("sub"))
    
    # Try Cache
    try:
        redis_client = await redis_manager.get_client()
        if redis_client:
            cached = await redis_client.get(f"risk_settings:{uid}")
            if cached:
                return json.loads(cached)
    except Exception as e:
        logger.debug(f"Redis cache read skipped for user {uid}: {e}")

    # Memory / Database authoritative store
    settings = get_user_risk_settings_store(uid)

    # Populate from Supabase if table exists
    sb = await _sb(user)
    if sb:
        try:
            q = sb.table("risk_settings").select("*").eq("user_id", uid).limit(1).execute()
            resp = await q if inspect.isawaitable(q) else q
            if resp and hasattr(resp, "data") and resp.data:
                row = resp.data[0]
                settings.update({
                    "max_daily_loss": float(row.get("max_daily_loss", settings["max_daily_loss"])),
                    "max_positions": int(row.get("max_positions", settings["max_positions"])),
                    "max_leverage": int(row.get("max_leverage", settings["max_leverage"])),
                    "circuit_breaker_armed": bool(row.get("circuit_breaker_armed", True)),
                })
        except Exception as e:
            logger.debug(f"DB fetch fallback to memory store for user {uid}: {e}")

    return settings


def platform_risk_ceilings() -> dict:
    """RISK-03: the server-side ceilings a user's own risk settings cannot exceed.

    Read from ``RiskThresholds`` rather than restated here, so the API boundary and the
    order path cannot drift apart: if a threshold moves, both move with it.

    WHY THESE AND NOT THE PLAN QUOTA
    ---------------------------------
    The finding's suggested action was to clamp against the account's plan tier, the way
    ``max_leverage`` is already clamped against the drawdown tier. ``TenantQuota.for_plan``
    does carry per-plan figures -- FREE 5 positions / 1.0x leverage, BASIC 20 / 1.0x,
    PROFESSIONAL 100 / 3.0x, ENTERPRISE 500 / 10.0x -- but they are the wrong ceiling:

    * They are a FAIR-USE resource table, not a risk policy, and the only thing that ever
      enforced them (``core/hard_quota_enforcer``) is deprecated and unwired -- it raises
      a ``DeprecationWarning`` on construction and is carried by no route.
    * FREE caps leverage at 1.0x, i.e. no margin at all, while this very endpoint offers
      3x as its DEFAULT. Every account on the platform is on the free tier today, so
      clamping to the plan quota would have silently withdrawn margin trading from the
      entire user base and called it a safety fix.

    ``RiskThresholds`` is the ceiling that is ALREADY IN FORCE: it is exactly what the
    order path applies to any account with no ``risk_settings`` row. Enforcing it here
    means configuring your settings can tighten what the platform gives you by default
    but never loosen it -- which is the whole of this finding.

    ``max_daily_loss`` is absent on purpose. It is stored in account currency and compared
    as a fraction of capital, and capital is not known at this boundary, so the conversion
    and its clamp belong in the order path. See ``validate_trade_request``.
    """
    from backend_app.core.risk_manager import RiskThresholds

    limits = RiskThresholds()
    return {
        # Truncated rather than rounded: a fractional ceiling must land BELOW itself, and
        # both columns are integers in `risk_settings`.
        "max_positions": int(limits.max_open_trades),
        "max_leverage": int(limits.base_max_leverage),
    }


def _safe_platform_ceilings() -> dict:
    """``platform_risk_ceilings()`` for use in a response body, which must not 500.

    An unreadable threshold is reported as an empty mapping rather than an exception: the
    settings were already saved by the time this is called, so raising here would tell the
    client the save failed when it did not.
    """
    try:
        return platform_risk_ceilings()
    except Exception as exc:  # noqa: BLE001
        logger.warning("[RISK-03] could not report the platform ceilings: %s", exc)
        return {}


def clamp_to_platform_ceilings(record: dict) -> list:
    """Hold a settings record to the platform ceilings, reporting what it changed.

    CLAMPED, NOT REFUSED, and the distinction is the point. The defect this closes is that
    a stored limit was not the limit being enforced: a trader could save
    ``max_positions = 100``, read it back unchanged, and believe their account permitted a
    hundred concurrent positions while the order path held them to far fewer. Either half
    of that gap would do as a fix -- refuse the value, or store the value that is actually
    in force -- but refusing would reject this endpoint's own default of 10 positions, so
    the only option that does not break the product is to store the truth.

    The adjustment is RETURNED rather than swallowed, so the response can say a limit was
    lowered and to what. A clamp the caller cannot see is the same lie in the other
    direction.
    """
    adjustments = []
    for field, ceiling in platform_risk_ceilings().items():
        requested = record.get(field)
        if requested is None:
            continue
        try:
            requested_num = float(requested)
        except (TypeError, ValueError):
            continue
        if requested_num <= ceiling:
            continue
        record[field] = ceiling
        adjustments.append(
            {
                "field": field,
                "requested": requested,
                "applied": ceiling,
                "reason": (
                    f"{field} was lowered to the platform limit of {ceiling}. The order "
                    f"path enforces that ceiling, so a higher value would have been "
                    f"stored but never honoured."
                ),
            }
        )
    return adjustments


@router.put("/settings")
async def update_risk_settings(
    body: RiskSettingsUpdateRequest,
    user: dict = Depends(get_current_user),
    ws_mgr = Depends(get_ws_manager),
):
    """
    Validate and save updated risk configuration.
    """
    uid = str(user.get("id") or user.get("sub"))

    if body.max_daily_loss is not None and body.max_daily_loss <= 0:
        raise HTTPException(400, "Max daily loss must be greater than 0")
    if body.max_positions is not None and body.max_positions <= 0:
        raise HTTPException(400, "Max positions must be greater than 0")
    if body.max_leverage is not None and body.max_leverage < 1:
        raise HTTPException(400, "Max leverage must be at least 1")

    # Format kill switches
    #
    # RISK-PUT-02: the baseline an omitted field falls back to is what GET /settings answers
    # (Redis cache, then the `risk_settings` row), not this worker's process-local store.
    # Found in production 2026-11-20 after RISK-PUT-01 shipped: Max Daily Loss 250 saved,
    # then `{"max_leverage": 2}` alone read back 500 -- the save ran on a gunicorn worker
    # whose memory store had never loaded the row and still held the platform defaults.
    try:
        current_settings = dict(await get_risk_settings(user))
    except Exception as exc:  # noqa: BLE001 - fall back to this worker's store
        logger.warning("[RISK-PUT-02] could not read persisted settings for %s: %s", uid, exc)
        current_settings = get_user_risk_settings_store(uid)
    for _key, _default in (("max_daily_loss", 500.0), ("max_positions", 10), ("max_leverage", 3)):
        current_settings.setdefault(_key, _default)
    ks_dict = current_settings.get("kill_switches", {})
    if isinstance(body.kill_switches, dict):
        ks_dict = body.kill_switches
    elif isinstance(body.kill_switches, list):
        for item in body.kill_switches:
            if isinstance(item, dict) and "key" in item:
                ks_dict[item["key"]] = bool(item.get("active", item.get("enabled", True)))
            elif hasattr(item, "key"):
                ks_dict[item.key] = bool(getattr(item, "active", getattr(item, "enabled", True)))

    updated_record = {
        "user_id": uid,
        "max_daily_loss": float(body.max_daily_loss if body.max_daily_loss is not None else current_settings["max_daily_loss"]),
        "max_positions": int(body.max_positions if body.max_positions is not None else current_settings["max_positions"]),
        "max_leverage": int(body.max_leverage if body.max_leverage is not None else current_settings["max_leverage"]),
        "circuit_breaker_armed": bool(body.circuit_breaker_armed if body.circuit_breaker_armed is not None else current_settings.get("circuit_breaker_armed", True)),
        "kill_switches": ks_dict,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }

    # ── RISK-03: store the limit that is actually in force, not the one asked for ──
    #
    # Applied HERE, to the assembled record, rather than to `body` -- because this record
    # is the single thing that then goes to the in-memory store, the `risk_settings`
    # upsert, the WebSocket broadcast, the notification and the response body. Clamping it
    # at the point it is built is what makes all six agree; clamping `body` would leave the
    # `current_settings` fall-through unclamped, and a value already stored above the
    # ceiling would survive a save that did not mention it.
    #
    # The order path clamps independently (`validate_trade_request`) and that is the
    # enforcement guarantee -- this is not a second safety layer, it is the honesty half:
    # what a trader reads back is what their account will do.
    try:
        limit_adjustments = clamp_to_platform_ceilings(updated_record)
        if limit_adjustments:
            logger.info(
                "[RISK-03] held submitted limits to the platform ceilings for %s: %s",
                uid,
                ", ".join(
                    f"{a['field']} {a['requested']}->{a['applied']}"
                    for a in limit_adjustments
                ),
            )
    except Exception as exc:  # noqa: BLE001
        # Fails OPEN deliberately: the order path's own clamp is in force either way, so a
        # ceiling that cannot be read costs no safety here -- it only costs the trader an
        # accurate read-back. Logged rather than swallowed, because it means this stopped
        # checking.
        limit_adjustments = []
        logger.warning(
            "[RISK-03] could not read the platform ceilings, so the submitted limits "
            "were stored unclamped for %s (the order path still enforces them): %s",
            uid,
            exc,
        )

    # ── RISK-06: persist FIRST, and refuse rather than report a save that failed ──
    #
    # This block used to run AFTER `_user_risk_settings[uid] = updated_record` and to
    # swallow the failure:
    #
    #     except Exception as e:
    #         logger.warning(f"Database persist for risk_settings skipped: {e}")
    #
    # ...after which the handler returned {"status": "ok", "message": "Risk settings
    # saved successfully"} unconditionally. In production that except branch was taken on
    # EVERY request: `circuit_breaker_armed` was undeclared, so PostgREST rejected the
    # whole upsert with 42703 (migration 075 declares it). The trader's limits lived only
    # in the process-local dict below -- invisible to the other gunicorn workers and to
    # the five worker services, gone on restart -- and the response said they were saved.
    #
    # Two things changed, and the ORDER is the point:
    #
    #   1. The upsert runs BEFORE the in-memory store is mutated. On failure this worker
    #      must not start serving a value the database does not hold; that divergence is
    #      what made the defect invisible from inside the app.
    #   2. A failure refuses with 503. Following the SUP-02 precedent in
    #      routers/support.py: the in-memory store is a substitute for a DELIBERATELY
    #      UNCONFIGURED backend, never for a broken one.
    #
    # Risk configuration is the one thing in this system where "saved" must mean stored.
    # A trader who lowers their daily-loss limit and is told it saved has been given a
    # false assurance about money.
    persisted = False
    if user.get("access_token") and _persistence_configured():
        sb = await _sb(user)
        if sb is None:
            # A token was presented but no client could be built -- that is a broken
            # dependency, not an unconfigured one. Do not fall through to memory.
            logger.error(
                "[RISK-06] could not build a database client for %s; refusing to report "
                "a save", uid,
            )
            raise HTTPException(
                status_code=503,
                detail={
                    "error": "RISK_SETTINGS_PERSISTENCE_UNAVAILABLE",
                    "message": "Risk settings were not saved: the configuration store is "
                               "unavailable. Your existing limits remain in force.",
                },
            )
        try:
            # ── RISK-09: the WRITE goes through the service-role client ──
            #
            # `public.risk_settings` granted `authenticated` INSERT and UPDATE, so a
            # customer holding the anon key could PostgREST-write their own risk row
            # directly and set `max_daily_loss`, `max_positions` or `max_leverage` to
            # anything. Measured in production 2026-11-18:
            #
            #     risk_settings   authenticated   INSERT,SELECT,UPDATE
            #
            # NOT an enforcement bypass, and that distinction is worth keeping straight:
            # `core/risk_manager.validate_trade_request` clamps every limit to the
            # platform ceiling on the order path independently of this row
            # (RISK-03), so a forged value buys no extra exposure. What it does buy is a
            # LIE: the trader reads back a limit the engine will not honour, which is the
            # exact defect RISK-03's clamp exists to prevent on the honest path. It also
            # defeats the ceiling-clamp audit trail, since the stored value no longer
            # records what this endpoint decided.
            #
            # Same remedy, same order, as MKT-10 for `strategy_backtests` and RISK-07 for
            # `strategy_limits`: move the writer, THEN take the privilege away. Migration
            # 076 performs the revoke and is safe precisely because this is the only
            # writer -- every other reference to the table in `backend_app` is a SELECT
            # (`routers/risk.py:511`, `core/risk_manager.py:180`,
            # `dashboard_aggregation_service.py:1062`), and those keep `authenticated`
            # SELECT and their RLS layer.
            #
            # The service-role client is not subject to RLS, so ownership is enforced in
            # the row instead: `updated_record["user_id"]` is `uid`, taken from the
            # verified JWT at the top of this handler, and the upsert conflicts on
            # `risk_settings_user_id_key` so it can only ever create or update the
            # authenticated caller's single row.
            res = get_service_supabase_async()
            service_sb = await res if inspect.isawaitable(res) else res
            if service_sb is None:
                raise RuntimeError(
                    "no service-role client; refusing to fall back to the caller's "
                    "client, which no longer holds INSERT/UPDATE on risk_settings"
                )
            q = service_sb.table("risk_settings").upsert(
                updated_record, on_conflict="user_id"
            ).execute()
            await q if inspect.isawaitable(q) else q
            persisted = True
        except Exception as e:
            logger.error(
                "[RISK-06] risk_settings upsert failed for %s, nothing was saved: %s",
                uid, e,
            )
            raise HTTPException(
                status_code=503,
                detail={
                    "error": "RISK_SETTINGS_PERSIST_FAILED",
                    "message": "Risk settings were not saved. Your existing limits remain "
                               "in force -- please retry.",
                    "reason": str(e)[:300],
                },
            )

    _user_risk_settings[uid] = updated_record

    # Invalidate Redis cache
    try:
        redis_client = await redis_manager.get_client()
        if redis_client:
            await redis_client.delete(f"risk_settings:{uid}")
    except Exception as e:
        logger.debug(f"Redis cache delete skipped: {e}")

    # PERF-01: also invalidate risk_manager.py's own cache (a different key/shape --
    # see that module's _risk_settings_cache_key), so a tightened or relaxed limit is
    # visible to the NEXT TRADE immediately rather than staying stale for up to
    # RISK_SETTINGS_CACHE_TTL seconds.
    try:
        from backend_app.core.risk_manager import invalidate_user_risk_settings_cache

        await invalidate_user_risk_settings_cache(uid)
    except Exception as e:
        logger.debug(f"risk_manager trade-settings cache invalidation skipped: {e}")

    # Emit real-time WebSocket event
    try:
        fire_and_forget_task(
            ws_mgr.broadcast_user(
                uid,
                {
                    "type": "risk.settings.updated",
                    "settings": updated_record,
                    "timestamp": updated_record["updated_at"]
                }
            ),
            name=f"risk_ws_update_{uid}"
        )
    except Exception as e:
        logger.debug(f"WebSocket broadcast skipped: {e}")

    try:
        from backend_app.core.notification_dispatcher import dispatch_user_notification
        await dispatch_user_notification(
            user_id=uid,
            event_type="risk_settings_updated",
            category="risk",
            severity="info",
            title="Risk Parameters Updated",
            message=f"Risk controls updated (Max Loss: ${updated_record['max_daily_loss']:,}, Max Positions: {updated_record['max_positions']}).",
            # NOTIF-RISK-01: the key names THIS save. It was `risk_settings:{uid}`, and the
            # notifications table de-duplicates (user_id, idempotency_key) durably, so a user
            # was told about their first risk change ever and never again -- a later change
            # (including one they did not make) raised no notice, and the one shown was stale.
            metadata={
                "settings": updated_record,
                "idempotency_key": f"risk_settings:{uid}:{updated_record['updated_at']}",
            },
            ws_manager=ws_mgr,
        )
    except Exception as notif_err:
        logger.debug(f"[RISK] Notification dispatch error: {notif_err}")

    # RISK-06: the message must match what actually happened. `persisted` is False only
    # on the tokenless path (no access_token at all -- service and test contexts), where
    # the in-memory store is the deliberate behaviour. Every other outcome either
    # persisted or already raised 503 above, so "saved" is never printed over a failure.
    # Durability and clamping are INDEPENDENT facts and the message has to carry both.
    # The first version of this branch replaced the message wholesale when `persisted` was
    # False and dropped the clamp reasons with it, which broke RISK-03's guarantee that a
    # trader is told their limit was lowered and to what. Both halves now compose.
    if persisted:
        message_parts = [
            "Risk settings saved." if limit_adjustments
            else "Risk settings saved successfully"
        ]
    else:
        message_parts = [
            "Risk settings applied to this process only -- no configuration store is "
            "attached to this session. They will not survive a restart."
        ]
    message_parts.extend(a["reason"] for a in limit_adjustments)
    saved_message = " ".join(message_parts)

    return {
        "status": "ok",
        "message": saved_message,
        # RISK-06: explicit so a client never has to infer durability from prose.
        "persisted": persisted,
        # RISK-03: empty on the ordinary path, so a client can treat a non-empty list as
        # "tell the user their limit was lowered, and to what".
        "limit_adjustments": limit_adjustments,
        "platform_ceilings": _safe_platform_ceilings(),
        "data": updated_record,
        **updated_record
    }


@router.post("/validate")
async def validate_risk_configuration(
    body: RiskValidateRequest,
    user: dict = Depends(get_current_user)
):
    """
    Validates proposed risk settings without saving.
    """
    errors = []
    if body.max_daily_loss is not None and body.max_daily_loss <= 0:
        errors.append("max_daily_loss must be > 0")
    if body.max_positions is not None and (body.max_positions <= 0 or body.max_positions > 100):
        errors.append("max_positions must be between 1 and 100")
    if body.max_leverage is not None and (body.max_leverage < 1 or body.max_leverage > 50):
        errors.append("max_leverage must be between 1 and 50")

    # RISK-03: additive, and the reason this endpoint is worth asking. The bounds checked
    # above are the API's declared range (1..100 positions, 1..50x); the platform ceilings
    # are what the order path will actually hold the account to, and they are lower. A
    # value can therefore be `valid` here and still be clamped on save -- which is not a
    # contradiction, but a caller that cannot see the ceiling has no way to show it.
    return {
        "valid": len(errors) == 0,
        "errors": errors,
        "platform_ceilings": _safe_platform_ceilings(),
    }


@router.get("/status")
async def get_risk_status(user: dict = Depends(get_current_user)):
    """
    Get live risk metrics, utilization percentages, and status badge.
    """
    uid = str(user.get("id") or user.get("sub"))
    settings = get_user_risk_settings_store(uid)
    max_loss = settings["max_daily_loss"]
    max_pos = settings["max_positions"]
    
    # Query current positions and paper/live account performance.
    #
    # marketplace-subscriptions-paper-trading task 23.5: these two reads reach the **persisted**
    # Paper_Account (Requirement 25.5). The arithmetic below is untouched - only where its inputs
    # come from changed. Both reads carry the caller's token so the row-level-security policies on
    # the ``paper_*`` tables apply to the identity that made the request, and both are scoped to
    # ``uid``. A refusal - 503 ``PAPER_PERSISTENCE_UNAVAILABLE`` when 009 is unapplied, 503
    # ``PAPER_READ_FAILED`` when a statement did not complete - is deliberately **not** caught
    # here: an unreadable account is an outage, and answering 200 with a default balance would
    # show a trader a healthy margin they may not have (Requirements 17.2, 28.3).
    from backend_app.backend.paper_trading_service import get_paper_trading_service
    paper_svc = get_paper_trading_service()
    paper_summary = paper_svc.get_performance_summary(uid, access_token=user.get("access_token"))
    acct = paper_summary.get("account", {})
    
    realized_loss = float(-min(Decimal("0"), Decimal(str(acct.get("realized_pnl", "0")))))
    loss_utilization_pct = round((realized_loss / max_loss * 100), 2) if max_loss > 0 else 0.0
    # A fully closed position persists at ``size = 0`` instead of being deleted (Requirement
    # 18.5), so "open" is a predicate on size here as well as in the read. The read already
    # filters ``closed_at IS NULL`` in the statement and drops a zero-size row in Python, and
    # this is the second, independent boundary: a row left at ``size = 0`` with ``closed_at``
    # still null - what a process that stopped between the fill insert and the close marker
    # leaves behind - must not be reported as an open position, because at ``max_positions`` it
    # would block an order. Compared as ``Decimal``, never through binary float.
    open_positions = paper_svc.get_positions(uid, access_token=user.get("access_token"))
    open_pos_count = len([
        position for position in open_positions
        if Decimal(str(position.get("size", "0"))) > Decimal("0")
    ])
    pos_utilization_pct = round((open_pos_count / max_pos * 100), 2) if max_pos > 0 else 0.0
    
    kill_active = await is_user_kill_switched_async(uid)

    # vyomquant-ui-redesign BC-1 (design.md §1.5, §16, Requirement 19.2). ``drawdown_pct`` was a
    # literal ``0.0`` here, which asserts "this account has no drawdown" - a claim nothing on this
    # path measured. A trader reads drawdown to decide whether to reduce size, so a fabricated
    # zero is worse than no answer.
    #
    # Current drawdown is peak-to-trough and therefore needs an equity *series*. This endpoint
    # used to read only the paper performance summary and the open positions, neither of which
    # carries one, and passed an empty series through on purpose so the honest answer was
    # ``null``.
    #
    # RISK-04 gives it a series to read: ``paper_equity_snapshots``, the durable, per-fill
    # equity history ``place_order`` and ``BotPaperLedger`` both write to, and the same series
    # the live-order-path kill switch (``core/risk_manager.py``'s ``REJECT_DRAWDOWN``, fed via
    # ``PaperTradingService.get_current_drawdown_pct``) now enforces against. Routed through the
    # dashboard projection's function rather than hardcoded, so there is one definition of this
    # figure in the codebase, and the number this endpoint SHOWS a trader is the number the
    # order path actually ENFORCES against - not two independent readings of the same account.
    # ``GET /status`` declares no ``response_model``, so the returned dict is serialised as-is
    # and ``None`` still reaches the client as JSON ``null`` on a persistence failure or an
    # account too new to have a measurable peak (fewer than two snapshots).
    from backend_app.backend.dashboard_aggregation_service import (
        current_drawdown_pct_from_equity_curve,
    )
    from backend_app.backend.paper import paper_repository as _paper_repo

    try:
        equity_curve_in_hand: List[Dict[str, Any]] = [
            {"equity": snap.get("total_equity")}
            for snap in _paper_repo.get_equity_snapshots(
                paper_svc.persistence_client(user.get("access_token")), uid
            )
        ]
    except Exception:  # noqa: BLE001 - an unreadable series means "unmeasurable", the
        # same honest ``null`` BC-1 already returns for an empty one; it must never turn
        # a display read into a 500.
        equity_curve_in_hand = []
    drawdown_pct: Optional[float] = current_drawdown_pct_from_equity_curve(equity_curve_in_hand)

    # Status calculation
    if kill_active:
        risk_level = "BLOCKED"
    elif loss_utilization_pct >= 100 or pos_utilization_pct >= 100:
        risk_level = "BLOCKED"
    elif loss_utilization_pct >= 85 or pos_utilization_pct >= 85:
        risk_level = "CRITICAL"
    elif loss_utilization_pct >= 60 or pos_utilization_pct >= 60:
        risk_level = "WARNING"
    else:
        risk_level = "SAFE"

    return {
        "status": risk_level,
        "kill_switch_active": kill_active,
        "daily_loss": {
            "current": realized_loss,
            "max": max_loss,
            "utilization_pct": loss_utilization_pct
        },
        "positions": {
            "current": open_pos_count,
            "max": max_pos,
            "utilization_pct": pos_utilization_pct
        },
        "leverage": {
            "configured_max": settings["max_leverage"],
            "current": 1.0
        },
        "drawdown_pct": drawdown_pct,
        "circuit_breaker_armed": settings.get("circuit_breaker_armed", True),
        "timestamp": datetime.now(timezone.utc).isoformat()
    }


@router.get("/guard-status")
async def get_guard_status(user: dict = Depends(get_current_user)):
    """RISK-05: the real figures the "Consecutive Loss Protection" and "Capital
    Utilization Limit" kill switches evaluate, for display alongside the switches that
    now actually enforce them (`RiskSettings.jsx`).

    A NEW endpoint rather than new fields on `GET /status` or `GET /settings` on purpose:
    both of those already have frozen shape baselines
    (`tests/regression/baseline/risk_utilisation.json`,
    `tests/regression/baseline/surface_risk_settings.json`) that assert their exact key
    set, and growing either would mean rewriting a baseline this task has no reason to
    touch. This endpoint carries no such baseline and is free to grow.

    PAPER accounts only - see `PaperTradingService.get_consecutive_loss_count` and
    `.get_capital_utilization_pct` for exactly why (no equivalent trade/position history
    is persisted for a LIVE account anywhere in this codebase; the identical restriction
    RISK-04 recorded for `drawdown_pct` above). Either figure is `None` - never a
    fabricated `0` - when it cannot yet be measured (a brand-new account, or a read
    failure): the same honesty `drawdown_pct` already practises on this same router.
    """
    uid = str(user.get("id") or user.get("sub"))
    from backend_app.backend.paper_trading_service import (
        CAPITAL_UTILIZATION_LIMIT_PCT,
        CONSECUTIVE_LOSS_LIMIT,
        get_paper_trading_service,
    )

    paper_svc = get_paper_trading_service()
    token = user.get("access_token")
    return {
        "consecutive_losses": paper_svc.get_consecutive_loss_count(
            uid, access_token=token
        ),
        "consecutive_loss_limit": CONSECUTIVE_LOSS_LIMIT,
        "capital_utilization_pct": paper_svc.get_capital_utilization_pct(
            uid, access_token=token
        ),
        "capital_utilization_limit_pct": CAPITAL_UTILIZATION_LIMIT_PCT,
    }


@router.get("/margin-health")
async def get_margin_health(user: dict = Depends(get_current_user)):
    """
    Get live margin health and overall risk score.
    """
    uid = str(user.get("id") or user.get("sub"))
    # Task 23.5: the persisted Paper_Account, scoped to ``uid`` and read under the caller's token.
    # ``get_or_create_account`` raises rather than returning a default when the Persistence_Layer
    # cannot answer, and that refusal travels to the client as its catalogued 503 (Requirement
    # 28.3) - there is no ``except`` here for it to be swallowed by.
    from backend_app.backend.paper_trading_service import get_paper_trading_service
    paper_svc = get_paper_trading_service()
    acct = paper_svc.get_or_create_account(uid, access_token=user.get("access_token"))
    
    # Exact decimal, parsed from the stored text: money must not round-trip through binary float
    # (Requirements 8.13, 16.12, 18.1). The ``.get`` defaults are retained from before the
    # repoint and are unreachable - the account body always carries all three keys - and are
    # spelled as strings so the parse is uniform.
    avail = Decimal(str(acct.get("available_balance", "100000.0")))
    locked = Decimal(str(acct.get("locked_balance", "0.0")))
    total = Decimal(str(acct.get("total_equity", "100000.0")))
    
    # The same two ratios and the same score. ``float`` at the response boundary only, so the
    # JSON stays ``{"margin_ratio": 9.76, "free_margin": 68.33, "risk_score": 14}``.
    margin_ratio = float(round((locked / total * 100), 2)) if total > 0 else 0.0
    free_margin = float(round((avail / total * 100), 2)) if total > 0 else 100.0

    # MARGIN-01. The capital-utilisation GUARD measures open-position notional over equity
    # (``get_capital_utilization_pct``), but this panel measured ``locked_balance`` -- which a
    # filled paper position does not hold -- so it read ~0 % used / ~100 % free while the guard
    # was refusing orders at 80 %. Report the guard's own figure whenever it can be measured;
    # ``locked_balance`` remains only the fallback when it cannot.
    utilization = paper_svc.get_capital_utilization_pct(uid, access_token=user.get("access_token"))
    if utilization is not None:
        used_pct = Decimal(str(utilization)) * 100
        margin_ratio = float(round(used_pct, 2))
        free_margin = float(round(max(Decimal(0), Decimal(100) - used_pct), 2))
    risk_score = min(100, int(margin_ratio * 0.8 + (100 - free_margin) * 0.2))

    return {
        "margin_ratio": margin_ratio,
        "free_margin": free_margin,
        "risk_score": risk_score,
        "currency": "USD"
    }


@router.get("/account-health")
async def account_health(user: dict = Depends(get_current_user)):
    """
    Real-time account risk telemetry: drawdown, daily P&L and total exposure.

    Reads the QuestDB ``account_health`` series that ``backend/dashboard_data_ingester.py``
    writes and that ``RiskManager``'s kill switches are evaluated against. This is a
    different reading from ``GET /margin-health``, which reports the paper account's margin
    ratios out of the persistence layer; neither substitutes for the other.

    ``total_exposure_usdt`` is the column the ingester writes while ``total_exposure`` is the
    response key, so the SELECT aliases rather than renaming either side. Fix 409cb6f: the
    bare column name made every call fail and burn ~3.2 s of retry/backoff before falling
    back to hardcoded zeros. The route itself was then dropped in the f0e4fc6 rewrite of this
    module, so every call 404'd and ``api/modules/risk.js`` repointed its caller at
    ``/margin-health`` (recorded in that file) because the UI spec could not reach
    ``backend_app/``. Restored here with the alias intact.
    """
    try:
        safe_uid = _safe_uid(str(user.get("id") or user.get("sub")))

        # Imported inside the handler: ``app_state.telemetry`` is bound at startup, so a
        # module-level import would capture the pre-boot object.
        from backend_app.core.state import app_state

        # ``_safe_uid`` above admits only [A-Za-z0-9_-]{1,128}, so the id cannot close the
        # quote; QuestDB's HTTP endpoint takes no bind parameters.
        query = (
            "SELECT current_drawdown_pct, daily_pnl_pct, total_exposure_usdt AS total_exposure "  # nosec: B608
            "FROM account_health WHERE user_id = '" + safe_uid + "' LIMIT 1;"
        )
        result = await app_state.telemetry.execute_query(query)
        if result and result.get("dataset"):
            cols = [c["name"] for c in result["columns"]]
            return dict(zip(cols, result["dataset"][0]))
        # No telemetry series for this user yet. MARGIN-01: that is not "no exposure" -- a paper
        # position the capital-utilisation guard is already counting used to show 0.0 here.
        # Report the paper account's open notional (the guard's numerator) instead.
        exposure = 0.0
        try:
            from backend_app.backend.paper_trading_service import get_paper_trading_service

            svc = get_paper_trading_service()
            token = user.get("access_token")
            util = svc.get_capital_utilization_pct(str(user.get("id") or user.get("sub")),
                                                   access_token=token)
            if util:
                acct = svc.get_or_create_account(str(user.get("id") or user.get("sub")),
                                                 access_token=token)
                equity = Decimal(str(acct.get("total_equity") or "0"))
                exposure = float(round(Decimal(str(util)) * equity, 2))
        except Exception as exc:  # noqa: BLE001 - the telemetry answer still stands
            logger.debug("[RISK_ACCOUNT_HEALTH] paper exposure unavailable: %s", exc)
        return {"current_drawdown_pct": 0.0, "daily_pnl_pct": 0.0, "total_exposure": exposure}
    except Exception as e:
        logger.error(
            "[RISK_ACCOUNT_HEALTH] telemetry read failed: "
            f"exception_type={type(e).__name__}, exception_message={e}, "
            f"user_id_truncated={str(user.get('id'))[:8] if user.get('id') else 'missing'}..."
        )
        raise HTTPException(
            status_code=500,
            detail={"error": "RISK_ACCOUNT_HEALTH_FAILED", "message": "Failed to fetch account health"}
        )


@router.post("/kill-switch")
async def activate_kill_switch(
    body: Optional[UserKillSwitchRequest] = None,
    user: dict = Depends(get_current_user),
    ws_mgr = Depends(get_ws_manager)
):
    """
    Instantly halt trading and activate user-level emergency kill switch.
    """
    if body is None:
        body = UserKillSwitchRequest()
    uid = str(user.get("id") or user.get("sub"))
    _user_kill_switch_state[uid] = True
    from backend_app.core.tenant_halt import set_halt

    persisted = await set_halt(uid, True)
    record_risk_violation(uid, "KILL_SWITCH_MANUAL_ACTIVATION", body.reason or "Emergency kill switch activated by user")

    fire_and_forget_task(
        ws_mgr.broadcast_user(
            uid,
            {
                "type": "risk.kill_switch_activated",
                "scope": "user",
                "message": "Emergency Kill Switch Activated: All new executions blocked.",
                "reason": body.reason,
                "timestamp": datetime.now(timezone.utc).isoformat()
            }
        ),
        name=f"risk_ws_kill_{uid}"
    )

    try:
        from backend_app.core.notification_dispatcher import dispatch_user_notification
        await dispatch_user_notification(
            user_id=uid,
            event_type="kill_switch_activated",
            category="risk",
            severity="critical",
            title="Emergency Kill Switch Activated",
            message="Emergency Kill Switch is ACTIVE. All new trading and strategy executions are halted.",
            metadata={"reason": body.reason or "Manual kill switch triggered", "idempotency_key": f"kill_switch_active:{uid}"},
            ws_manager=ws_mgr,
        )
    except Exception as notif_err:
        logger.debug(f"[RISK] Notification dispatch error: {notif_err}")

    logger.critical(f"[KILL SWITCH ACTIVATED] User {uid} has activated emergency kill switch.")
    return {
        "status": "halted",
        "kill_switch_active": True,
        "persisted": persisted,
        "message": "Emergency Kill Switch is ACTIVE. All new strategy and order executions are halted."
    }


@router.post("/kill-switch/recover")
async def recover_kill_switch(
    user: dict = Depends(get_current_user),
    ws_mgr = Depends(get_ws_manager)
):
    """
    Deactivate emergency kill switch and resume normal trading operations.
    """
    uid = str(user.get("id") or user.get("sub"))
    from backend_app.core.tenant_halt import HaltWriteOutcome, set_halt_outcome

    # THE RETURN VALUE USED TO BE DISCARDED, AND THIS ROUTE THEN LIED.
    #
    # `set_halt` documents that "the caller is told via the return value", and the sibling
    # activate route binds it and reports it as `persisted`. This one called
    # `await set_halt(uid, False)` and threw the answer away, then unconditionally answered
    # {"status": "active", "kill_switch_active": False, "Trading is active."}.
    #
    # When the shared write fails the Redis key `tenant_halt:<id>` is STILL SET, so
    # `is_halted` -- the authoritative check on the execution path -- keeps refusing every
    # order, on this worker and every other. The direction of the failure was safe; the
    # REPORT was false. The user was told trading had resumed, and every order they then
    # placed was rejected, with the one surface that could have explained it insisting
    # everything was fine.
    #
    # It is also why the in-process mirror is no longer cleared optimistically: the old
    # ordering left this worker's mirror saying "not halted" while the shared store said
    # "halted", so the dashboards (which read the mirror) and execution (which reads the
    # store) disagreed about a safety control. `set_halt_outcome` restores the mirror on a
    # failed write.
    outcome = await set_halt_outcome(uid, False)

    if outcome is HaltWriteOutcome.WRITE_FAILED:
        # NOT a 500: nothing is broken about the request, and the halt is intact, which is
        # the safe state. 503 with a stable code, because the action is to retry once the
        # shared store is reachable -- and the halt is still protecting the account until
        # then, which the message says rather than implying a failure to protect.
        logger.error(
            "[KILL SWITCH] recovery for %s could not be written to the shared store; the "
            "halt REMAINS ENGAGED and the caller has been told so.", uid,
        )
        raise HTTPException(
            status_code=503,
            detail={
                "error": "KILL_SWITCH_RECOVERY_UNCONFIRMED",
                "message": (
                    "The emergency kill switch could NOT be lifted: the shared safety store "
                    "did not accept the change, so trading remains halted on every worker. "
                    "Your account is still protected. Try again shortly."
                ),
            },
        )

    # Only now is the local fast-path view safe to clear.
    _user_kill_switch_state[uid] = False

    fire_and_forget_task(
        ws_mgr.broadcast_user(
            uid,
            {
                "type": "risk.kill_switch_recovered",
                "scope": "user",
                "message": "Emergency Kill Switch Deactivated: Trading resumed.",
                "timestamp": datetime.now(timezone.utc).isoformat()
            }
        ),
        name=f"risk_ws_recover_{uid}"
    )

    try:
        from backend_app.core.notification_dispatcher import dispatch_user_notification
        await dispatch_user_notification(
            user_id=uid,
            event_type="kill_switch_recovered",
            category="risk",
            severity="info",
            title="Trading Operations Resumed",
            message="Emergency Kill Switch deactivated. Strategy and order executions are now active.",
            metadata={"idempotency_key": f"kill_switch_recover:{uid}"},
            ws_manager=ws_mgr,
        )
    except Exception as notif_err:
        logger.debug(f"[RISK] Notification dispatch error: {notif_err}")

    logger.info(f"[KILL SWITCH RECOVERED] User {uid} has deactivated emergency kill switch.")
    return {
        "status": "active",
        "kill_switch_active": False,
        # Reported for the same reason the activate route reports it: so a caller can tell
        # "cleared in the shared store, every worker will see it" from "cleared locally
        # because this deployment has no shared store at all". NO_SHARED_STORE is the normal
        # local-dev shape, not a failure -- the mirror is the whole of the state there.
        "persisted": outcome is HaltWriteOutcome.PERSISTED,
        "message": "Kill switch recovered. Trading is active."
    }


@router.get("/violations")
async def get_risk_violations(
    limit: int = Query(50, ge=1, le=200),
    user: dict = Depends(get_current_user)
):
    """
    Get audit history of risk rejections and policy violations for user.

    RISK-01. Reads the durable trail in ``public.risk_violation_audit``, which
    survives restarts and is shared across workers. The in-process mirror is
    the fallback for deployments with no service-role client configured, and
    for the window before a scheduled write lands.

    ``source`` names which one answered, so a caller can tell "you have no
    violations" from "this deployment cannot see them".
    """
    uid = str(user.get("id") or user.get("sub"))

    try:
        from backend_app.core.dependencies import get_service_supabase_async

        sb = await get_service_supabase_async()
    except Exception as exc:  # noqa: BLE001
        logger.warning("[RISK_VIOLATION] read: service client error: %s", exc)
        sb = None

    if sb is not None:
        try:
            result = sb.table("risk_violation_audit").select(
                "violation_id, user_id, rule, reason, detail, recorded_at"
            ).eq("user_id", uid).order(
                "recorded_at", desc=True
            ).limit(limit).execute()
            if inspect.isawaitable(result):
                result = await result

            rows = getattr(result, "data", None) or []
            return {
                "violations": [
                    {
                        "id": str(r.get("violation_id")),
                        "user_id": r.get("user_id"),
                        "rule": r.get("rule"),
                        "reason": r.get("reason"),
                        "details": r.get("detail") or {},
                        "timestamp": r.get("recorded_at"),
                    }
                    for r in rows
                ],
                "count": len(rows),
                "source": "durable",
            }
        except Exception as exc:  # noqa: BLE001
            # Falling through to the mirror is deliberate: a reporting endpoint
            # going dark is worse than serving a partial, labelled answer.
            logger.warning(
                "[RISK_VIOLATION] read: durable query failed, serving mirror: %s",
                exc,
            )

    violations = _risk_violations_log.get(uid, [])
    return {
        "violations": sorted(violations, key=lambda x: x.get("timestamp", ""), reverse=True)[:limit],
        "count": len(violations),
        "source": "memory",
    }


# ── STRATEGY LIMITS ───────────────────────────────────────────────────────

class StrategyLimitItem(BaseModel):
    strategy_id: Optional[str] = None
    max_position_size: Optional[float] = Field(1000.0, gt=0)
    max_daily_trades: Optional[int] = Field(100, gt=0)
    allowed_symbols: Optional[List[str]] = Field(default_factory=list)
    max_drawdown_pct: Optional[float] = Field(0.1, ge=0, le=1)
    enabled: Optional[bool] = True


class StrategyLimitsPayload(BaseModel):
    limits: Optional[List[StrategyLimitItem]] = None
    max_position_size: Optional[float] = None
    max_daily_trades: Optional[int] = None
    allowed_symbols: Optional[List[str]] = None
    max_drawdown_pct: Optional[float] = None
    enabled: Optional[bool] = None


@router.get("/strategy-limits")
async def get_strategy_limits(user: dict = Depends(get_current_user)):
    """
    Get per-strategy risk limits configured by the user.

    Two stores hold one answer, exactly as ``GET /settings`` above: the ``strategy_limits``
    table is the persisted record and the in-memory map is this process's copy (the one
    ``paper_trading_service`` enforces against). This read used to consult the table and the
    f0e4fc6 rewrite of this module left only the in-memory half, so a limit saved before a
    restart — or saved against another worker — read back as no limit at all.

    The table is read under the caller's own token, so RLS scopes it. They are merged by
    ``strategy_id`` with the in-memory copy last, because a limit this process just wrote is
    the fresher of the two.

    AN UNREADABLE TABLE IS A REFUSAL, NOT AN EMPTY LIST
    --------------------------------------------------
    The read used to ``logger.debug`` a failure and carry on with the in-memory half alone, so a
    database error answered **200 with the limits it happened to have** - usually
    ``{"limits": [], "count": 0}`` on a fresh process. An empty list and an unreadable list are
    different facts and they look identical on screen: ``RiskSettings.jsx`` titles the panel
    "Strategy capital allocations (0)" and renders nothing, which reads as "you have configured no
    per-strategy limits". A trader who concludes that may then size a position believing no cap
    applies, while the cap is sitting in a table this endpoint could not reach - and
    ``paper_trading_service`` is still enforcing whatever the in-memory map holds. The failure
    mode is a trader acting on a limit they have been told does not exist.

    So a failed read now refuses with 503 ``STRATEGY_LIMITS_FETCH_FAILED``. Partial is not
    offered: returning the in-memory subset labelled as the whole list is the same lie in a
    smaller font, and this endpoint's contract is "the limits configured on this account".

    STILL OPEN, AND DELIBERATELY NOT CHANGED HERE
    ---------------------------------------------
    ``sb is None`` - no access token, or ``create_request_supabase_async`` refused - still falls
    through to the in-memory store and answers 200. That path is NOT the swallow this fix is
    about, and closing it means deciding what a ``None`` from the module-shared :func:`_sb` means
    for every handler in this file (it conflates "no token" with "client construction failed"),
    which would change the answer ``tests/test_risk_management_lifecycle.py`` and
    ``tests/test_risk_gate_enforcement.py`` depend on - both read this endpoint with no database
    configured and legitimately expect the in-memory record. ``GET /settings`` above has the same
    shape and a weaker claim (it enriches a defaulted record rather than reporting a store), and
    it is left alone for the same reason. Both are recorded in
    ``docs/pre-existing-test-failures.md``.
    """
    uid = str(user.get("id") or user.get("sub"))
    merged: Dict[str, Dict[str, Any]] = {}

    sb = await _sb(user)
    if sb:
        try:
            q = sb.table("strategy_limits").select("*").eq("user_id", uid).execute()
            resp = await q if inspect.isawaitable(q) else q
            for row in (getattr(resp, "data", None) or []):
                merged[str(row.get("strategy_id"))] = {
                    "strategy_id": row.get("strategy_id"),
                    "max_position_size": row.get("max_position_size", 1000.0),
                    "max_daily_trades": row.get("max_daily_trades", 100),
                    "allowed_symbols": row.get("allowed_symbols", []),
                    "max_drawdown_pct": row.get("max_drawdown_pct", 0.1),
                    "enabled": row.get("enabled", True),
                }
        except Exception as e:
            # `error`, not `debug`: this is an outage on a risk surface, and it used to be
            # invisible precisely because it was logged at a level nothing collects.
            logger.error(
                "[RISK] strategy_limits read failed for %s (%s); refusing rather than "
                "reporting the in-memory subset as the configured list.",
                uid,
                e,
            )
            raise HTTPException(
                status_code=503,
                detail={
                    "error": "STRATEGY_LIMITS_FETCH_FAILED",
                    "message": (
                        "Your per-strategy limits could not be read, so none are listed rather "
                        "than an incomplete set. Your configured limits are unchanged and are "
                        "still enforced."
                    ),
                },
            )

    for sid, limit in _user_strategy_limits.get(uid, {}).items():
        merged[str(sid)] = limit

    limits_list = list(merged.values())
    return {
        "limits": limits_list,
        "count": len(limits_list),
        "user_id": uid
    }


@router.put("/strategy-limits")
async def update_strategy_limits(
    body: StrategyLimitsPayload,
    user: dict = Depends(get_current_user)
):
    """
    Batch update per-strategy risk limits.
    """
    uid = str(user.get("id") or user.get("sub"))
    store = _user_strategy_limits.setdefault(uid, {})
    updated = []
    records = []
    if body.limits:
        for item in body.limits:
            sid = item.strategy_id or f"strat_{len(store)+1}"
            data = item.dict(exclude_none=True)
            data["strategy_id"] = sid
            records.append(_strategy_limit_row(uid, sid, data))
            updated.append((sid, data))

    # ── RISK-07: write to the table the GET reads ──
    #
    # This endpoint used to write ONLY to `_user_strategy_limits`, a process-local dict,
    # and return {"status": "ok"}. `GET /strategy-limits` reads `public.strategy_limits`
    # and merges the dict over it, so a save appeared to work for as long as the request
    # happened to land on the same worker, then vanished -- on restart, on redeploy, or
    # on the next request routed elsewhere. Per-strategy allocation was the one T11
    # control with no persistence at all.
    persisted = await _persist_strategy_limits(user, uid, records)

    # Only mirror into the process cache once the row is durable, so this worker cannot
    # serve a limit the database does not hold.
    for sid, data in updated:
        store[sid] = data

    return {
        "status": "ok",
        "updated": [sid for sid, _ in updated],
        "count": len(updated),
        "persisted": persisted,
    }


@router.put("/strategy-limits/{strategy_id}")
async def update_single_strategy_limit(
    strategy_id: str,
    body: Union[StrategyLimitsPayload, Dict[str, Any]],
    user: dict = Depends(get_current_user)
):
    """
    Update a single strategy-specific risk limit.
    Supports direct field payload e.g. { "max_position_size": 25.0 } or nested { "limits": [...] }.
    """
    uid = str(user.get("id") or user.get("sub"))
    store = _user_strategy_limits.setdefault(uid, {})
    
    if isinstance(body, dict):
        limit_data = body.copy()
    elif hasattr(body, "limits") and body.limits:
        limit_data = body.limits[0].dict(exclude_none=True) if hasattr(body.limits[0], "dict") else body.limits[0]
    elif hasattr(body, "dict"):
        limit_data = body.dict(exclude_none=True)
    else:
        limit_data = {}

    limit_data["strategy_id"] = str(strategy_id)

    # RISK-07: same defect as the batch endpoint above -- persist, then mirror.
    persisted = await _persist_strategy_limits(
        user, uid, [_strategy_limit_row(uid, str(strategy_id), limit_data)]
    )
    store[str(strategy_id)] = limit_data

    return {
        "status": "ok",
        "updated": str(strategy_id),
        "data": limit_data,
        "count": 1,
        "persisted": persisted,
    }


@router.delete("/strategy-limits/{strategy_id}")
async def delete_strategy_limit(
    strategy_id: str,
    user: dict = Depends(get_current_user)
):
    """
    Delete a strategy-specific risk limit.
    """
    uid = str(user.get("id") or user.get("sub"))
    store = _user_strategy_limits.get(uid, {})
    deleted = store.pop(str(strategy_id), None)
    return {
        "status": "ok",
        "deleted": str(strategy_id),
        "affected": 1 if deleted else 0
    }


# ═══════════════════════════════════════════════════════════════════════════════
# F2: portfolio-level limits across every running bot (backend/portfolio_risk.py)
# ═══════════════════════════════════════════════════════════════════════════════


class PortfolioLimitsUpdateRequest(BaseModel):
    """The whole set, every time: ``null`` clears a limit. Not a patch, so what the
    trader sees after saving is exactly what was stored."""

    max_total_exposure_usd: Optional[float] = Field(None, gt=0, le=1_000_000_000)
    max_daily_loss_usd: Optional[float] = Field(None, gt=0, le=1_000_000_000)
    max_asset_concentration_pct: Optional[float] = Field(None, gt=0, le=100)


async def _portfolio_service_client():
    res = get_service_supabase_async()
    return await res if inspect.isawaitable(res) else res


def _portfolio_table_missing(exc: Exception) -> bool:
    text = str(exc)
    return "portfolio_risk_limits" in text and ("42P01" in text or "does not exist" in text or "PGRST205" in text)


@router.get("/portfolio-limits")
async def get_portfolio_limits(user: dict = Depends(get_current_user)):
    """The caller's portfolio limits. ``available: false`` until migration 087 is applied."""
    from backend_app.backend.portfolio_risk import load_limits

    uid = str(user.get("id") or user.get("sub"))
    try:
        limits = await load_limits(await _portfolio_service_client(), uid)
    except Exception as exc:  # noqa: BLE001
        if _portfolio_table_missing(exc):
            return {"available": False, "limits": None}
        logger.error("[F2] portfolio limits unreadable for %s: %s", uid, exc)
        raise HTTPException(503, {"error": "PORTFOLIO_LIMITS_UNREADABLE",
                                  "message": "Your portfolio limits could not be read. Try again."})
    return {"available": True, "limits": limits.as_dict()}


@router.put("/portfolio-limits")
async def update_portfolio_limits(
    body: PortfolioLimitsUpdateRequest, user: dict = Depends(get_current_user)
):
    """Save the caller's portfolio limits (service-role write; the table has no client DML)."""
    from backend_app.backend.portfolio_risk import PortfolioLimits

    if body.max_asset_concentration_pct is not None and body.max_total_exposure_usd is None:
        raise HTTPException(422, {
            "error": "CONCENTRATION_NEEDS_EXPOSURE",
            "message": "A single-asset limit is a share of the total exposure limit; set that too.",
        })
    uid = str(user.get("id") or user.get("sub"))
    try:
        sb = await _portfolio_service_client()
        q = sb.table("portfolio_risk_limits").upsert(
            {
                "user_id": uid,
                "max_total_exposure_usd": body.max_total_exposure_usd,
                "max_daily_loss_usd": body.max_daily_loss_usd,
                "max_asset_concentration_pct": body.max_asset_concentration_pct,
                "updated_at": datetime.now(timezone.utc).isoformat(),
            },
            on_conflict="user_id",
        )
        res = q.execute()
        if inspect.isawaitable(res):
            await res
    except Exception as exc:  # noqa: BLE001
        if _portfolio_table_missing(exc):
            raise HTTPException(503, {"error": "PORTFOLIO_LIMITS_NOT_PROVISIONED",
                                      "message": "Portfolio limits are not available yet."})
        logger.error("[F2] portfolio limits save failed for %s: %s", uid, exc)
        raise HTTPException(503, {"error": "PORTFOLIO_LIMITS_NOT_SAVED",
                                  "message": "Your portfolio limits were not saved. Try again."})
    return {"available": True, "limits": PortfolioLimits.from_row(body.model_dump()).as_dict()}


@router.get("/portfolio")
async def get_portfolio_risk(user: dict = Depends(get_current_user)):
    """The book the limits are judged on, per environment: exposure, per-asset exposure,
    open loss and today's realised loss, with each position's mark and where it came from."""
    from backend_app.backend.portfolio_risk import load_limits, snapshot_for

    uid = str(user.get("id") or user.get("sub"))
    sb = await _portfolio_service_client()
    try:
        limits = (await load_limits(sb, uid)).as_dict()
    except Exception:  # noqa: BLE001 - shown as "no limits"; the book is still useful
        limits = None
    out: Dict[str, Any] = {"limits": limits}
    for name, paper in (("paper", True), ("live", False)):
        try:
            out[name] = (await snapshot_for(sb, uid, paper=paper)).as_dict()
        except Exception as exc:  # noqa: BLE001
            logger.warning("[F2] %s book unreadable for %s: %s", name, uid, exc)
            out[name] = None
    return out
