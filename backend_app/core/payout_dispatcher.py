"""core/payout_dispatcher.py — sends creator and referral payouts through RazorpayX (PAY-AUTO-01).

WHAT A TICK DOES (every POLL_INTERVAL_SECONDS, leader only)
  0. Reads payout_settings. Does NOTHING unless `auto_enabled` is true AND the
     RAZORPAYX_* environment is configured (see core/razorpayx_client.py).
  1. Weekly: creates referral payouts (create_referral_auto_payouts) for each
     referrer's approved balance minus commissions still inside the hold period.
  2. Picks payable payouts in ANY currency:
       creator  -- pending, created at least `hold_days` ago (so every earning in it
                   is at least that old), owner has payout details on file.
       referral -- pending, created by the automatic sweep.
     and skips any that an admin put on hold, that are above the approval threshold
     without an approval, or whose payout details changed in the last 48 hours.
  3. For each: claims it (payout_dispatch_claim -- one active dispatch per payout,
     enforced by a unique index), makes sure a RazorpayX contact + fund account exist,
     and creates the payout with the dispatch id as idempotency key.
  4. Retries dispatches whose send outcome was unknown (same idempotency key, so a
     retry can never pay twice) and reconciles sent ones the webhook has not
     finished.

CURRENCIES. RazorpayX pays out only in INR. A payout owed in another currency is
converted at claim time with a LIVE rate (core/fx_service.py, cross-rated through
USD); the claim stores the rate, its source and time on the dispatch and sends the
INR amount rounded down to the paisa. If only the emergency fallback table has a
rate, the payout is skipped this tick rather than converted at a guessed rate.
The minimum and the approval threshold are applied to the INR amount.

Finishing always goes through payout_dispatch_finish, which calls the existing
settle_creator_payout / settle_referral_payout: success marks the payout completed
with the bank UTR; failure rejects it, which returns the money to the balance (or
frees the creator's earnings) so next week's sweep pays it again.

Leader election reuses the creator payout scheduler's Redis lease pattern, under its
own key, failing closed when Redis is unavailable.
"""

from __future__ import annotations

import asyncio
import inspect
import logging
import uuid
from datetime import datetime, timedelta, timezone
from decimal import ROUND_FLOOR, Decimal
from typing import Any, Awaitable, Callable, Dict, List, NamedTuple, Optional

from backend_app.core import payout_crypto
from backend_app.core.razorpayx_client import (
    FAILURE_STATUSES,
    SUCCESS_STATUSES,
    RazorpayXClient,
    RazorpayXError,
    RazorpayXUnavailable,
    choose_mode,
    load_config,
)

logger = logging.getLogger("PayoutDispatcher")

POLL_INTERVAL_SECONDS = 900
REFERRAL_SWEEP_INTERVAL = timedelta(days=7)
DETAILS_COOLDOWN = timedelta(hours=48)
RECONCILE_AFTER = timedelta(minutes=30)
MAX_SEND_ATTEMPTS = 10
MAX_PAYOUTS_PER_TICK = 200
LEADER_LOCK_KEY = "leader:payout_dispatcher"
LEADER_LOCK_TTL_SECONDS = POLL_INTERVAL_SECONDS * 3
RAIL_CURRENCY = "INR"


class InrQuote(NamedTuple):
    """INR per 1 unit of a currency, and where and when that rate came from."""
    rate: Decimal
    source: str
    at: datetime


async def live_inr_quote(currency: str) -> Optional[InrQuote]:
    """A LIVE INR rate for `currency`, or None. Never the emergency fallback table:
    this rate decides how much real money is sent."""
    from backend_app.core.fx_service import FXService

    ccy = (currency or "").strip().upper()
    if ccy == RAIL_CURRENCY:
        return InrQuote(Decimal(1), "identity", _now())
    try:
        inr = await FXService.get_fx_rate(RAIL_CURRENCY)
        src = await FXService.get_fx_rate(ccy)
    except Exception as exc:  # noqa: BLE001
        logger.warning(f"[PayoutDispatcher] FX lookup for {ccy} failed: {exc}")
        return None
    if inr.is_fallback or src.is_fallback or not FXService.is_valid_rate(inr.rate) \
            or not FXService.is_valid_rate(src.rate):
        return None
    rate = (Decimal(str(inr.rate)) / Decimal(str(src.rate))).quantize(Decimal("1e-10"))
    stamps = [t for t in (_parse_ts(inr.timestamp), _parse_ts(src.timestamp)) if t is not None]
    return InrQuote(rate, f"{src.source}:{ccy}/USD/INR", min(stamps) if stamps else _now())


def inr_paise(major: Decimal, quote: InrQuote) -> int:
    """Same arithmetic as payout_dispatch_claim: rounded DOWN to the paisa."""
    return int((major * quote.rate * 100).to_integral_value(rounding=ROUND_FLOOR))


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _parse_ts(value: Any) -> Optional[datetime]:
    if not value:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(tzinfo=timezone.utc)
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


async def _exec(query):
    resp = query.execute()
    if inspect.isawaitable(resp):
        resp = await resp
    return getattr(resp, "data", None)


class PayoutDispatcher:
    def __init__(self, db=None, client: Optional[RazorpayXClient] = None,
                 poll_interval: int = POLL_INTERVAL_SECONDS,
                 fx: Optional[Callable[[str], Awaitable[Optional[InrQuote]]]] = None):
        self._db = db
        self._client = client
        self._fx = fx or live_inr_quote
        self._quotes: Dict[str, Optional[InrQuote]] = {}
        self._poll_interval = poll_interval
        self._task: Optional[asyncio.Task] = None
        self._running = False
        self._instance_id = str(uuid.uuid4())

    # ── lifecycle ─────────────────────────────────────────────────────────────
    async def start(self) -> None:
        if self._running:
            return
        self._running = True
        self._task = asyncio.create_task(self._loop(), name="payout_dispatcher")

    async def stop(self) -> None:
        self._running = False
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass

    async def _loop(self) -> None:
        while self._running:
            try:
                if await self._try_become_leader():
                    await self.run_once()
            except asyncio.CancelledError:
                break
            except Exception as exc:  # noqa: BLE001
                logger.error(f"[PayoutDispatcher] tick failed: {exc}", exc_info=True)
            await asyncio.sleep(self._poll_interval)

    async def _try_become_leader(self) -> bool:
        from backend_app.core.cache.redis_manager import redis_manager

        try:
            client = await redis_manager.get_client()
            if client is None:
                return False
            if await client.get(LEADER_LOCK_KEY) == self._instance_id:
                await client.set(LEADER_LOCK_KEY, self._instance_id, ex=LEADER_LOCK_TTL_SECONDS)
                return True
            return bool(await client.set(LEADER_LOCK_KEY, self._instance_id, nx=True,
                                         ex=LEADER_LOCK_TTL_SECONDS))
        except Exception as exc:  # noqa: BLE001
            logger.warning(f"[PayoutDispatcher] leadership check failed: {exc}")
            return False

    # ── dependencies ──────────────────────────────────────────────────────────
    def _svc(self):
        if self._db is not None:
            return self._db
        from backend_app.core.dependencies import get_service_supabase

        return get_service_supabase()

    def _rail(self) -> Optional[RazorpayXClient]:
        if self._client is not None:
            return self._client
        cfg = load_config()
        return RazorpayXClient(cfg) if cfg else None

    async def _rpc(self, name: str, params: Dict[str, Any]):
        return await _exec(self._svc().rpc(name, params))

    async def _quote(self, currency: str) -> Optional[InrQuote]:
        """One rate per currency per tick, so every payout in a tick uses the same one."""
        ccy = (currency or "").strip().upper()
        if ccy not in self._quotes:
            self._quotes[ccy] = await self._fx(ccy)
            if self._quotes[ccy] is None:
                logger.warning(f"[PayoutDispatcher] no live INR rate for {ccy}; its payouts wait")
        return self._quotes[ccy]

    # ── one tick ──────────────────────────────────────────────────────────────
    async def run_once(self) -> Dict[str, int]:
        """One full pass. Returns counters (for logs and tests)."""
        stats = {"created_referral": 0, "sent": 0, "processed": 0, "failed": 0,
                 "skipped": 0, "unknown": 0}
        db = self._svc()
        if db is None:
            logger.error("[PayoutDispatcher] no service database client; tick skipped")
            return stats

        settings_rows = await _exec(db.table("payout_settings").select("*").eq("id", 1).limit(1))
        settings = (settings_rows or [None])[0]
        if not settings or not settings.get("auto_enabled"):
            return stats
        rail = self._rail()
        if rail is None:
            logger.warning("[PayoutDispatcher] automatic payouts are enabled in settings but "
                           "RazorpayX is not configured; nothing sent")
            return stats

        self._quotes = {}
        hold_days = int(settings.get("hold_days") or 0)
        min_minor = int((settings.get("min_payout_minor") or {}).get(RAIL_CURRENCY, 0) or 0)
        threshold = int(settings.get("manual_approval_above_minor") or 0)

        stats["created_referral"] = await self._maybe_sweep_referrals(settings, hold_days, min_minor)

        # Unknown-outcome retries and reconciliation first, so a payout is never
        # re-picked while an earlier attempt for it is unresolved.
        await self._retry_queued(rail, stats)
        await self._reconcile_sent(rail, stats)

        for kind, payout in await self._candidates(hold_days):
            if sum(stats[k] for k in ("sent", "processed", "failed")) >= MAX_PAYOUTS_PER_TICK:
                break
            await self._dispatch_one(rail, kind, payout, threshold, min_minor, stats)
        if any(stats.values()):
            logger.info(f"[PayoutDispatcher] tick: {stats}")
        return stats

    async def _maybe_sweep_referrals(self, settings: dict, hold_days: int, min_minor: int) -> int:
        last = _parse_ts(settings.get("last_referral_sweep_at"))
        if last is not None and _now() - last < REFERRAL_SWEEP_INTERVAL:
            return 0
        wallets = await _exec(self._svc().table("referral_wallets").select("currency")
                              .gt("approved_balance", 0)) or []
        created = 0
        for ccy in sorted({str(w["currency"]).upper() for w in wallets if w.get("currency")}):
            quote = await self._quote(ccy)
            if quote is None:
                continue
            # The INR minimum, expressed in this wallet's currency.
            min_amount = (Decimal(min_minor) / 100 / quote.rate).quantize(Decimal("0.01"))
            rows = await self._rpc("create_referral_auto_payouts", {
                "p_currency": ccy, "p_hold_days": hold_days, "p_min_amount": float(min_amount),
            }) or []
            created += len(rows) if isinstance(rows, list) else 1
        await _exec(self._svc().table("payout_settings")
                    .update({"last_referral_sweep_at": _now().isoformat()}).eq("id", 1))
        return created

    async def _candidates(self, hold_days: int) -> List[tuple]:
        db = self._svc()
        cutoff = (_now() - timedelta(days=hold_days)).isoformat()
        creator = await _exec(
            db.table("marketplace_creator_payouts").select("*")
            .eq("status", "pending")
            .lte("created_at", cutoff).order("created_at").limit(MAX_PAYOUTS_PER_TICK)) or []
        referral = await _exec(
            db.table("referral_payouts").select("*")
            .eq("status", "pending")
            .like("payout_method", "razorpayx_%").order("created_at")
            .limit(MAX_PAYOUTS_PER_TICK)) or []
        return [("creator", p) for p in creator] + [("referral", p) for p in referral]

    @staticmethod
    def _amount_major(kind: str, payout: dict) -> Decimal:
        if kind == "creator":
            return Decimal(int(payout["amount_minor"])) / 100  # 059: USD or INR, 2 decimals
        return Decimal(str(payout["amount"]))

    async def _dispatch_one(self, rail, kind: str, payout: dict, threshold: int,
                            min_minor: int, stats: Dict[str, int]) -> None:
        db = self._svc()
        payout_id = payout["id"]
        user_id = payout.get("owner_id") if kind == "creator" else payout.get("user_id")
        quote = await self._quote(payout.get("currency") or "")
        if quote is None:
            stats["skipped"] += 1
            return
        amount = inr_paise(self._amount_major(kind, payout), quote)

        approval = (await _exec(db.table("payout_approvals").select("decision")
                                .eq("payout_kind", kind).eq("payout_id", payout_id).limit(1)) or [None])[0]
        decision = (approval or {}).get("decision")
        if decision == "held" or (amount > threshold and decision != "approved") or amount < min_minor:
            stats["skipped"] += 1
            return

        ben = (await _exec(db.table("payout_beneficiaries").select("*")
                           .eq("user_id", user_id).limit(1)) or [None])[0]
        changed = _parse_ts((ben or {}).get("details_changed_at"))
        if not ben or changed is None or _now() - changed < DETAILS_COOLDOWN:
            stats["skipped"] += 1
            return

        if kind == "creator" and await self._has_unclaimed_reversal(user_id, payout["currency"]):
            # A refund arrived after this payout was created. Reject it so the next weekly
            # sweep re-nets the refund against these earnings instead of overpaying.
            try:
                await self._rpc("settle_creator_payout", {
                    "p_payout_id": payout_id, "p_status": "rejected", "p_reference": None,
                    "p_reason": "Refund received after this payout was created; re-netted next week"})
            except Exception as exc:  # noqa: BLE001
                logger.warning(f"[PayoutDispatcher] re-net reject of {payout_id} failed: {exc}")
            stats["skipped"] += 1
            return

        is_inr = str(payout.get("currency") or "").upper() == RAIL_CURRENCY
        dispatch = await self._rpc("payout_dispatch_claim", {
            "p_kind": kind, "p_payout_id": payout_id,
            "p_fx_rate": None if is_inr else str(quote.rate),
            "p_fx_source": None if is_inr else quote.source,
            "p_fx_at": None if is_inr else quote.at.isoformat()})
        if isinstance(dispatch, list):
            dispatch = dispatch[0] if dispatch else None
        if not dispatch or not dispatch.get("id"):
            stats["skipped"] += 1
            return
        await self._send(rail, dispatch, ben, stats)

    async def _has_unclaimed_reversal(self, owner_id: str, currency: str) -> bool:
        db = self._svc()
        reversals = await _exec(db.table("marketplace_settlements").select("id")
                                .eq("owner_id", owner_id).eq("currency", currency)
                                .eq("is_reversal", True)) or []
        if not reversals:
            return False
        ids = [r["id"] for r in reversals]
        claimed = await _exec(db.table("marketplace_creator_payout_claims").select("settlement_id")
                              .in_("settlement_id", ids)) or []
        return len({c["settlement_id"] for c in claimed}) < len(set(ids))

    async def _ensure_fund_account(self, rail, ben: dict) -> str:
        if ben.get("razorpayx_fund_account_id"):
            return ben["razorpayx_fund_account_id"]
        db = self._svc()
        contact_id = ben.get("razorpayx_contact_id")
        if not contact_id:
            contact_id = await rail.create_contact(name=ben["account_holder_name"],
                                                   reference_id=str(ben["user_id"]))
            await _exec(db.table("payout_beneficiaries").update(
                {"razorpayx_contact_id": contact_id}).eq("user_id", ben["user_id"]))
        if ben["method"] == "bank_account":
            fund_id = await rail.create_fund_account(
                contact_id=contact_id, method="bank_account", name=ben["account_holder_name"],
                account_number=payout_crypto.decrypt(ben["bank_account_number_enc"]),
                ifsc=ben["bank_ifsc"])
        else:
            fund_id = await rail.create_fund_account(
                contact_id=contact_id, method="vpa", name=ben["account_holder_name"], vpa=ben["vpa"])
        # Only stored if the details did not change while we were creating it.
        await _exec(db.table("payout_beneficiaries").update({"razorpayx_fund_account_id": fund_id})
                    .eq("user_id", ben["user_id"]).eq("details_changed_at", ben["details_changed_at"]))
        return fund_id

    async def _send(self, rail, dispatch: dict, ben: Optional[dict], stats: Dict[str, int]) -> None:
        dispatch_id = dispatch["id"]
        try:
            if ben is None:
                ben = (await _exec(self._svc().table("payout_beneficiaries").select("*")
                                   .eq("user_id", dispatch["user_id"]).limit(1)) or [None])[0]
                if ben is None:
                    await self._finish(dispatch_id, "failed", reason="No payout details on file", stats=stats)
                    return
            fund_id = await self._ensure_fund_account(rail, ben)
            result = await rail.create_payout(
                idempotency_key=dispatch_id, fund_account_id=fund_id,
                amount_paise=int(dispatch["amount_minor"]),
                mode=choose_mode(ben["method"], int(dispatch["amount_minor"])),
                reference_id=dispatch_id.replace("-", "")[:40],
                narration=f"VyomQuant {dispatch['payout_kind']} payout")
        except RazorpayXUnavailable as exc:
            await self._rpc("payout_dispatch_mark_attempt", {"p_dispatch_id": dispatch_id, "p_error": str(exc)})
            stats["unknown"] += 1
            return
        except (RazorpayXError, payout_crypto.PayoutCryptoUnavailable, ValueError, KeyError) as exc:
            await self._finish(dispatch_id, "failed", reason=f"RazorpayX refused the payout: {exc}", stats=stats)
            return
        await self._apply_provider_state(dispatch_id, result, stats, just_sent=True)

    async def _apply_provider_state(self, dispatch_id: str, payout: dict,
                                    stats: Dict[str, int], just_sent: bool = False) -> None:
        status = str(payout.get("status") or "").lower()
        provider_id = payout.get("id")
        if status in SUCCESS_STATUSES:
            if just_sent:
                await self._rpc("payout_dispatch_mark_sent", {
                    "p_dispatch_id": dispatch_id, "p_provider_payout_id": provider_id,
                    "p_provider_status": status})
            await self._finish(dispatch_id, "processed", reference=payout.get("utr") or provider_id,
                               provider_status=status, stats=stats)
        elif status in FAILURE_STATUSES:
            if just_sent and provider_id:
                await self._rpc("payout_dispatch_mark_sent", {
                    "p_dispatch_id": dispatch_id, "p_provider_payout_id": provider_id,
                    "p_provider_status": status})
            reason = ((payout.get("status_details") or {}).get("description")
                      or payout.get("failure_reason") or f"RazorpayX status {status}")
            await self._finish(dispatch_id, "failed", reason=reason, provider_status=status, stats=stats)
        else:
            await self._rpc("payout_dispatch_mark_sent", {
                "p_dispatch_id": dispatch_id, "p_provider_payout_id": provider_id,
                "p_provider_status": status or "unknown"})
            if just_sent:
                stats["sent"] += 1

    async def _finish(self, dispatch_id: str, outcome: str, *, reference: Optional[str] = None,
                      reason: Optional[str] = None, provider_status: Optional[str] = None,
                      stats: Optional[Dict[str, int]] = None) -> None:
        await self._rpc("payout_dispatch_finish", {
            "p_dispatch_id": dispatch_id, "p_outcome": outcome, "p_reference": reference,
            "p_reason": (reason or "")[:500] or None, "p_provider_status": provider_status})
        if stats is not None:
            stats["processed" if outcome == "processed" else "failed"] += 1

    async def _retry_queued(self, rail, stats: Dict[str, int]) -> None:
        rows = await _exec(self._svc().table("payout_dispatches").select("*")
                           .eq("status", "queued")
                           .lt("attempts", MAX_SEND_ATTEMPTS).limit(MAX_PAYOUTS_PER_TICK)) or []
        for d in rows:
            await self._send(rail, d, None, stats)
        stuck = await _exec(self._svc().table("payout_dispatches").select("id")
                            .eq("status", "queued").gte("attempts", MAX_SEND_ATTEMPTS)) or []
        for d in stuck:
            logger.critical(f"[PayoutDispatcher] dispatch {d['id']} has an unknown outcome after "
                            f"{MAX_SEND_ATTEMPTS} attempts; check RazorpayX and settle it from the admin screen")

    async def _reconcile_sent(self, rail, stats: Dict[str, int]) -> None:
        before = (_now() - RECONCILE_AFTER).isoformat()
        rows = await _exec(self._svc().table("payout_dispatches").select("*")
                           .eq("status", "sent").lte("updated_at", before)
                           .limit(MAX_PAYOUTS_PER_TICK)) or []
        for d in rows:
            if not d.get("provider_payout_id"):
                continue
            try:
                payout = await rail.fetch_payout(d["provider_payout_id"])
            except (RazorpayXUnavailable, RazorpayXError) as exc:
                logger.warning(f"[PayoutDispatcher] reconcile {d['id']} failed: {exc}")
                continue
            await self._apply_provider_state(d["id"], payout, stats)

    # ── webhook entry point ───────────────────────────────────────────────────
    async def handle_provider_event(self, payout_entity: dict) -> Optional[str]:
        """Apply a RazorpayX payout entity from a webhook. Returns the dispatch id it
        matched, or None when the payout is not one of ours."""
        provider_id = payout_entity.get("id")
        if not provider_id:
            return None
        db = self._svc()
        rows = await _exec(db.table("payout_dispatches").select("*")
                           .eq("provider_payout_id", provider_id).limit(1)) or []
        if not rows:
            # The create call may have timed out before we stored the provider id;
            # match on the reference id we sent (the dispatch id without dashes).
            ref = str(payout_entity.get("reference_id") or "")
            if len(ref) == 32:
                dispatch_id = str(uuid.UUID(ref))
                rows = await _exec(db.table("payout_dispatches").select("*")
                                   .eq("id", dispatch_id).limit(1)) or []
        if not rows:
            return None
        d = rows[0]
        if d["status"] in ("processed", "failed"):
            return d["id"]
        await self._apply_provider_state(d["id"], payout_entity, {"sent": 0, "processed": 0, "failed": 0},
                                         just_sent=not d.get("provider_payout_id"))
        return d["id"]


_dispatcher: Optional[PayoutDispatcher] = None


def get_payout_dispatcher() -> PayoutDispatcher:
    global _dispatcher
    if _dispatcher is None:
        _dispatcher = PayoutDispatcher()
    return _dispatcher


async def start_payout_dispatcher() -> None:
    await get_payout_dispatcher().start()


async def stop_payout_dispatcher() -> None:
    if _dispatcher is not None:
        await _dispatcher.stop()
