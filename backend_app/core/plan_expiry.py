"""BILL-01: persist the end of one-time (Razorpay) plan purchases.

``get_plan_context`` already stops honouring a lapsed tier on every request; this makes the
state true in the database as well (tier -> free, status -> expired) so reads that do not go
through the entitlement resolver, reports and the billing page agree.

Scope is deliberately narrow: only rows with ``payment_provider = 'razorpay'`` whose recorded
period has ended. Stripe customers are never touched here - Stripe's webhooks own their period.
Idempotent and safe to run from several workers: each update is conditional on the row still
being a lapsed Razorpay plan.

BILL-TRIAL-01: THERE ARE NOW TWO SWEEPS, AND THE DIVISION IS WHO OWNS THE PERIOD
===============================================================================
:func:`expire_lapsed_one_time_plans` now EXCLUDES rows carrying a ``gateway_subscription_id``.
A Razorpay Subscription holds its own schedule: it charges on ``next_billing_date`` and the
``subscription.charged`` webhook extends the period afterwards, so there is always a window in
which that date is in the past and the customer is fully paid up. Sweeping those rows would
downgrade a paying subscriber mid-charge, and on a delayed webhook delivery it would do so for
hours. The same exclusion is applied per-request by
``subscription_dependencies._one_time_period_has_lapsed``; the two must agree, and both answer
the ownership question from that one column before reading any date.

:func:`expire_dead_trials` is the second sweep, and it exists because excluding gateway rows
opens a gap the gateway itself does not close. A trial whose window has passed and which never
produced a ``subscription.charged`` is an account holding a paid tier with no payment behind it
- the first debit failed outright, or the webhook was lost. The gateway will not tell us again.
That sweep is narrow: it touches only ``trialing`` rows whose ``trial_end_date`` has passed, and
it reads the subscription ledger before acting so a trial that DID convert but whose profile
write failed is left alone rather than being stripped from a customer who is being charged.
"""
from __future__ import annotations

import asyncio
import logging
import re
from datetime import datetime, timezone
from typing import Any, List, Optional

logger = logging.getLogger(__name__)

SWEEP_INTERVAL_SECONDS = 3600
_BATCH = 500


async def expire_lapsed_one_time_plans(sb: Any, now: Optional[datetime] = None) -> List[str]:
    """Downgrade lapsed Razorpay ONE-TIME plans to free. Returns the user ids expired.

    Rows with a ``gateway_subscription_id`` are excluded: the gateway owns their period. See the
    module docstring, and :func:`expire_dead_trials` for the sweep that covers them.
    """
    now = now or datetime.now(timezone.utc)
    cutoff = now.isoformat()

    def _select():
        return (sb.table("profiles").select("id,subscription_tier,next_billing_date")
                .eq("payment_provider", "razorpay").neq("subscription_tier", "free")
                # BILL-TRIAL-01: never sweep a gateway-owned period.
                .is_("gateway_subscription_id", "null")
                .lt("next_billing_date", cutoff).limit(_BATCH).execute())

    rows = (await asyncio.to_thread(_select)).data or []
    expired: List[str] = []
    for row in rows:
        uid = row["id"]

        def _expire(uid=uid):
            return (sb.table("profiles")
                    .update({"subscription_tier": "free", "subscription_status": "expired",
                             "cancel_at_period_end": False})
                    .eq("id", uid).eq("payment_provider", "razorpay")
                    # Re-asserted in the UPDATE, not just the SELECT: between the two a
                    # `subscription.authenticated` webhook may have attached a mandate to this
                    # row, and downgrading it then would strip a customer who just subscribed.
                    .is_("gateway_subscription_id", "null")
                    .lt("next_billing_date", cutoff).execute())

        try:
            res = await asyncio.to_thread(_expire)
            if res.data:
                expired.append(uid)
                logger.info("[BILLING] BILL-01: plan %s expired for user %s (period ended %s)",
                            row.get("subscription_tier"), uid, row.get("next_billing_date"))
                try:
                    from backend_app.core.subscription_dependencies import invalidate_plan_cache
                    await invalidate_plan_cache(uid)
                except Exception:  # noqa: BLE001
                    pass
        except Exception as exc:  # noqa: BLE001
            # BILL-09: this one matters more than the loop's, because it fires
            # per user. A plan that failed to expire is a customer still holding
            # paid entitlements they have stopped paying for, and the old log
            # line could not say why.
            logger.error(
                "[BILLING] BILL-01: could not expire plan for %s: %s: %s",
                uid, type(exc).__name__, _describe(exc), exc_info=True,
            )
    return expired


async def expire_dead_trials(sb: Any, now: Optional[datetime] = None) -> List[str]:
    """BILL-TRIAL-01: downgrade trials that ended without ever being charged.

    THE GAP THIS CLOSES. ``expire_lapsed_one_time_plans`` excludes rows with a
    ``gateway_subscription_id`` because the gateway owns their period — correct, and it means
    nothing sweeps a trial that simply stopped. A customer who cancels is handled elsewhere (the
    cancel path clears the column, so they fall back to the one-time sweep). What is left here is
    the trial whose first real debit failed outright, or whose ``subscription.charged`` webhook
    never arrived: an account holding a paid tier with no payment behind it, indefinitely.

    WHY THE LEDGER IS READ BEFORE ANYTHING IS REVOKED
    -------------------------------------------------
    A ``trialing`` profile whose ``trial_end_date`` has passed is NOT sufficient evidence the
    trial failed. The conversion may have succeeded at the gateway while the profile write that
    follows it failed — ``_apply_subscription_entitlement`` logs that case CRITICAL and
    deliberately does not raise, precisely so the customer keeps the plan they are being charged
    for. Revoking on the profile alone would strip exactly those customers: charged, and
    downgraded, which is the worst pair of outcomes available here.

    So the subscription row is consulted, and the sweep acts only when it agrees the
    subscription is not live. When the ledger cannot be read, nothing is revoked — the same
    fail-closed direction ``get_plan_context`` takes, for the same reason: an unreadable record
    is not evidence of non-payment.

    Returns the user ids that were expired.
    """
    now = now or datetime.now(timezone.utc)
    cutoff = now.isoformat()

    def _select():
        return (sb.table("profiles")
                .select("id,subscription_tier,trial_end_date,gateway_subscription_id")
                .eq("subscription_status", "trialing")
                .neq("subscription_tier", "free")
                .lt("trial_end_date", cutoff).limit(_BATCH).execute())

    try:
        rows = (await asyncio.to_thread(_select)).data or []
    except Exception as exc:  # noqa: BLE001
        # Almost certainly migration 083 not applied. Logged once per sweep rather than per row,
        # and the one-time sweep above is unaffected.
        logger.error(
            "[BILLING] BILL-TRIAL-01: the dead-trial sweep could not read profiles: %s: %s. "
            "Apply migration 083_bill_trial01_trial_autopay_subscriptions.sql. Until then a "
            "trial that ends without converting keeps its paid tier.",
            type(exc).__name__, _describe(exc),
        )
        return []

    expired: List[str] = []
    for row in rows:
        uid = row["id"]
        subscription_id = row.get("gateway_subscription_id")

        if subscription_id:
            def _ledger(sid=subscription_id):
                return (sb.table("billing_subscriptions").select("state")
                        .eq("gateway", "razorpay")
                        .eq("gateway_subscription_id", sid).limit(1).execute())

            try:
                ledger_rows = (await asyncio.to_thread(_ledger)).data or []
            except Exception as exc:  # noqa: BLE001
                logger.error(
                    "[BILLING] BILL-TRIAL-01: subscription ledger unreadable for %s (%s); "
                    "leaving the plan in place. An unreadable record is not evidence of "
                    "non-payment.", uid, _describe(exc),
                )
                continue

            state = str((ledger_rows[0].get("state") if ledger_rows else "") or "").lower()
            if state in ("active", "past_due", "halted"):
                # It converted, or collection is still being attempted. Either way the customer
                # is a payer and the stale `trialing` status is a profile write that failed, not
                # a trial that lapsed. Repair the status; do not touch the tier.
                logger.warning(
                    "[BILLING] BILL-TRIAL-01: user %s is still 'trialing' past %s but "
                    "subscription %s is %s. Correcting the status and KEEPING the plan — this "
                    "is a lost profile write, not an unpaid trial.",
                    uid, row.get("trial_end_date"), subscription_id, state,
                )

                def _repair(uid=uid, state=state):
                    return (sb.table("profiles")
                            .update({"subscription_status":
                                     "active" if state == "active" else state})
                            .eq("id", uid).eq("subscription_status", "trialing").execute())

                try:
                    await asyncio.to_thread(_repair)
                    from backend_app.core.subscription_dependencies import invalidate_plan_cache
                    await invalidate_plan_cache(uid)
                except Exception as exc:  # noqa: BLE001
                    logger.error(
                        "[BILLING] BILL-TRIAL-01: could not correct the status for %s: %s",
                        uid, _describe(exc),
                    )
                continue

        def _expire(uid=uid):
            return (sb.table("profiles")
                    .update({"subscription_tier": "free", "subscription_status": "expired",
                             "cancel_at_period_end": False,
                             "gateway_subscription_id": None,
                             "autopay_state": "expired"})
                    # Conditional on the row STILL being an ended trial: between the select and
                    # here a conversion webhook may have landed, and this update must lose that
                    # race rather than win it.
                    .eq("id", uid).eq("subscription_status", "trialing")
                    .lt("trial_end_date", cutoff).execute())

        try:
            res = await asyncio.to_thread(_expire)
            if res.data:
                expired.append(uid)
                logger.info(
                    "[BILLING] BILL-TRIAL-01: trial of %s expired unconverted for user %s "
                    "(window ended %s). `trial_consumed` is deliberately LEFT SET — the trial "
                    "was taken, and clearing it would hand out a second one.",
                    row.get("subscription_tier"), uid, row.get("trial_end_date"),
                )
                try:
                    from backend_app.core.subscription_dependencies import invalidate_plan_cache
                    await invalidate_plan_cache(uid)
                except Exception:  # noqa: BLE001
                    pass
        except Exception as exc:  # noqa: BLE001
            logger.error(
                "[BILLING] BILL-TRIAL-01: could not expire the ended trial for %s: %s: %s",
                uid, type(exc).__name__, _describe(exc), exc_info=True,
            )
    return expired


def _describe(exc: BaseException) -> str:
    """An exception rendered with enough detail to diagnose, and no credential.

    BILL-09. Both handlers below logged `type(exc).__name__` and nothing else.
    That is why 304 production failures between 2026-11-15 and 2026-11-17
    produced exactly one string -- "APIError" -- and no way to tell what had
    gone wrong. `APIError` is PostgREST's wrapper: the cause is in its
    `message`/`code`/`hint`/`details`, all of which were being thrown away.

    Those four fields are safe to log. They are the server's own account of a
    rejected statement -- "column x does not exist", "permission denied for
    table y" -- and carry no DSN. `str(exc)` is NOT used as the primary source
    because a psycopg2 OperationalError's text can contain the full connection
    string, host and user included; it is used only as a fallback and is
    truncated. Same reasoning as `core/readiness.py::_safe_detail`.
    """
    parts = []
    for attr in ("message", "code", "hint", "details"):
        value = getattr(exc, attr, None)
        if value:
            parts.append(f"{attr}={value}")
    if parts:
        return " ".join(parts)[:400]
    # Nothing structured. Fall back to the text, but keep it short and drop
    # anything that looks like a URI, which is where a credential would sit.
    text = re.sub(r"\b\w+://\S+", "<uri-redacted>", str(exc))
    return text[:300] or "(no detail)"


async def run_plan_expiry_loop(get_client, interval: int = SWEEP_INTERVAL_SECONDS) -> None:
    """Forever: sweep, sleep. Never dies on a failed sweep; cancelled on shutdown.

    The swallow is deliberate and stays: a failed sweep must not kill the loop,
    because the next hour's sweep is what recovers from a transient database
    problem. What changed under BILL-09 is that the failure is now reported in
    enough detail to act on.
    """
    while True:
        try:
            client = get_client()
            if client is not None:
                await expire_lapsed_one_time_plans(client)
                # BILL-TRIAL-01. Run after the one-time sweep, and in its own call so a failure
                # in either does not prevent the other: they cover disjoint sets of accounts
                # (gateway-owned vs not), so a shared failure would leave one whole population
                # un-swept for an hour for a reason that had nothing to do with them.
                await expire_dead_trials(client)
        except asyncio.CancelledError:
            raise
        except Exception as exc:  # noqa: BLE001
            logger.error(
                "[BILLING] plan-expiry sweep failed: %s: %s",
                type(exc).__name__, _describe(exc), exc_info=True,
            )
        await asyncio.sleep(interval)
