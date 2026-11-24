"""
core/billing_lifecycle.py — the two billing-lifecycle operations that are real.

THIS MODULE USED TO ADVERTISE A LIFECYCLE IT DID NOT HAVE. The docstring listed trial
management, activation, upgrade/downgrade, expiration, renewal and grace period, and nine
of its functions had **no production caller at all** -- they were reachable only from tests
and one attack script. Read together, the file described a subscription system far more
complete than the one that ran, which is the most expensive kind of wrong comment: it
invites a reader to assume a trial exists, or that a scheduled downgrade will execute.

What was removed, and what it would have done if anything had called it:

  * ``start_trial`` / ``calculate_trial_end_date`` / ``check_trial_expiry`` and
    ``TRIAL_DAYS = 14`` -- there is no trial in this product. Nothing ever wrote
    ``SubscriptionStatus.TRIAL``.
  * ``calculate_grace_period_end_date`` / ``check_subscription_expiry`` and
    ``GRACE_PERIOD_DAYS = 7`` -- there is no grace period. Nothing ever wrote
    ``SubscriptionStatus.GRACE_PERIOD``.
  * ``activate_subscription`` -- the webhook writes ``profiles`` directly instead.
  * ``upgrade_subscription`` -- an upgrade is a fresh checkout whose webhook overwrites the
    tier. There was never any proration.
  * ``downgrade_subscription`` -- wrote ``profiles.pending_downgrade_tier``, a column
    **nothing anywhere reads**. A scheduled downgrade would never have executed.
  * ``renew_subscription`` -- its only caller was the Stripe ``invoice.payment_succeeded``
    handler, removed with the provider. Razorpay orders do not recur, so nothing renews.
  * ``calculate_next_billing_date`` -- AND THIS ONE CARRIED A MONEY BUG. It did
    ``current_date.replace(month=current_date.month + 1)``, which raises
    ``ValueError: day is out of range for month`` on the 29th/30th/31st rolling into a
    shorter month. It was live on the Stripe renewal path, the exception was swallowed by
    the handler's ``except``, and the webhook still reported success -- so roughly seven
    days a year a customer was charged and the renewal was silently not recorded. The
    calendar-safe ``add_billing_period`` below already existed beside it and is what the
    Razorpay path always used. Removing Stripe removed the bug's only caller; removing the
    function removes the bug.

WHAT REMAINS IS WHAT HAS CALLERS: ``add_billing_period`` (``routers/billing.py``) and
``cancel_subscription`` (``routers/billing.py``). If a recurring gateway is added later,
build its renewal on ``add_billing_period`` and do not resurrect the function above.

BILL-TRIAL-01 ADDED THAT RECURRING GATEWAY, SO TWO SENTENCES ABOVE ARE NOW FALSE
================================================================================
This docstring said, twice and emphatically, "there is no trial in this product" and
"Razorpay orders do not recur, so nothing renews". Both statements were true when written and
are not any more. They are left in place above because the history explains why the surviving
code is shaped the way it is, but read them as past tense:

  * There IS a trial — ten days of a paid plan for the gateway's minimum charge, with a
    standing autopay mandate. See ``core.subscription_engine``'s trial section.
  * There IS a recurring gateway. Plan purchases now go through Razorpay SUBSCRIPTIONS
    (``core.razorpay_subscriptions``), which hold their own schedule and emit
    ``subscription.charged`` every cycle. The gateway owns the period for those accounts,
    which is why ``subscription_dependencies._one_time_period_has_lapsed`` and
    ``core.plan_expiry`` both now skip rows carrying a ``gateway_subscription_id``.
  * ``SubscriptionStatus.TRIAL``/``TRIALING`` IS written, by the
    ``subscription.authenticated`` handler. The note on that class that said nothing writes it
    has been corrected.

The one-time ORDER path still exists and is still correct for the ML add-on and for subscribers
who bought before this change; their period is still the two ``profiles`` columns migration 037
added, still swept by ``core.plan_expiry``. Two period models coexist deliberately, and which
one applies is decided by one question: does the profile carry a ``gateway_subscription_id``?

WHAT IS STILL ABSENT, so the correction does not over-claim: ``GRACE_PERIOD`` is still never
written — Razorpay runs its own retry schedule and emits ``subscription.halted`` when it gives
up, and a second grace period layered on top would mean two systems deciding when a customer is
past due. There is still no proration; an upgrade is a fresh checkout.
"""

import logging
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

from backend_app.core.cache import redis_manager
from backend_app.core.subscription_engine import Plan

logger = logging.getLogger("BillingLifecycle")


class SubscriptionStatus:
    """The values written to ``profiles.subscription_status``.

    WHICH OF THESE ARE ACTUALLY WRITTEN, stated because this docstring previously got it
    wrong in the other direction:

      * ``TRIALING`` -- written by the ``subscription.authenticated`` webhook handler. A paid
        plan is granted and the mandate is armed; the first full debit has not happened.
        **Entitled**: the customer paid for these ten days.
      * ``ACTIVE`` -- a one-time order capture, or ``subscription.charged``.
      * ``CANCELLED`` -- the customer stopped future billing. Still entitled to the end of the
        period already paid for; see ``subscription_dependencies._REVOKING_STATUSES``.
      * ``PAST_DUE`` -- Razorpay's ``pending``: a debit failed and a retry is in flight.
      * ``HALTED`` -- Razorpay has STOPPED retrying. Needs customer action, and is kept
        distinct from ``PAST_DUE`` for exactly that reason: one resolves itself, the other
        cannot.
      * ``EXPIRED`` -- the period ended with no renewal. The one status that revokes.

    ``TRIAL`` is retained as a DEPRECATED alias of ``TRIALING``. The two spellings exist
    because the original constant was ``"trial"`` and other modules may compare against it;
    ``"trialing"`` is what is written, matching ``billing_subscriptions.state`` so the profile
    column and the subscription ledger use one vocabulary rather than two.

    ``GRACE_PERIOD`` is still never written -- Razorpay's retry schedule is the dunning model.
    Do not read its presence as evidence the state exists.
    """
    #: DEPRECATED spelling of :attr:`TRIALING`. Kept so an existing comparison still resolves.
    TRIAL = "trial"
    TRIALING = "trialing"
    ACTIVE = "active"
    PAST_DUE = "past_due"
    HALTED = "halted"
    CANCELLED = "cancelled"
    EXPIRED = "expired"
    GRACE_PERIOD = "grace_period"


class BillingLifecycle:
    """Billing lifecycle manager."""

    @staticmethod
    def add_billing_period(start: datetime, interval: Optional[str]) -> datetime:
        """End of one paid period starting at *start* (BILL-01).

        ``interval`` is ``"year"`` or anything else (monthly). Calendar-safe: Jan 31 + 1 month
        is Feb 28/29, not a ValueError (``calculate_next_billing_date`` cannot do that).
        """
        import calendar

        months = 12 if interval == "year" else 1
        total = start.month - 1 + months
        year, month = start.year + total // 12, total % 12 + 1
        day = min(start.day, calendar.monthrange(year, month)[1])
        return start.replace(year=year, month=month, day=day)

    @staticmethod
    def trial_end(start: Optional[datetime] = None) -> datetime:
        """When a trial started at *start* closes and the first full debit falls due.

        BILL-TRIAL-01. Thin on purpose: the authoritative instant for a subscription that is
        actually registered at the gateway is ``razorpay_subscriptions.trial_start_at``, which
        adds clock-skew headroom because Razorpay evaluates ``start_at`` on its own clock and
        rejects one that is not comfortably ahead. This function is the plain calendar answer,
        for quoting a date to a customer before any gateway call is made and for the expiry
        sweep's arithmetic.

        The two differ by five minutes and must not be used interchangeably on the gateway
        path -- which is why the headroom lives there, next to the call that needs it, rather
        than being baked in here where every caller would inherit it.
        """
        from backend_app.core.subscription_engine import TRIAL_DAYS

        base = start or datetime.now(timezone.utc)
        if base.tzinfo is None:
            base = base.replace(tzinfo=timezone.utc)
        return base + timedelta(days=TRIAL_DAYS)

    @staticmethod
    def is_in_trial(status: Optional[str], trial_end_date: Optional[Any] = None) -> bool:
        """Whether this account is inside its trial window right now.

        Reads the STATUS first and the date only as a secondary check, because the status is
        what the webhook writes and the date is what it writes alongside. A row claiming
        ``trialing`` with a trial end in the past is a trial that should have converted or
        lapsed and did not -- it is reported as NOT in trial, so the UI stops offering
        "cancel before you are charged" for a window that has closed.

        An unparseable date is treated as still in trial when the status says so. That is the
        safe direction here: it keeps the cancel-before-charge control on screen, and the cost
        of showing it a few minutes late is nil next to hiding it from someone who is about to
        be debited.
        """
        normalised = str(status or "").strip().lower()
        if normalised not in (SubscriptionStatus.TRIALING, SubscriptionStatus.TRIAL):
            return False
        if not trial_end_date:
            return True
        try:
            end = datetime.fromisoformat(str(trial_end_date).replace("Z", "+00:00"))
        except ValueError:
            return True
        if end.tzinfo is None:
            end = end.replace(tzinfo=timezone.utc)
        return datetime.now(timezone.utc) <= end

    
    
    
    
    @staticmethod
    async def cancel_subscription(
        user_id: str,
        cancel_at_period_end: bool = True,
        supabase: Any = None,
        clear_gateway_subscription: bool = False,
    ) -> Dict[str, Any]:
        """
        Cancel subscription.
        If cancel_at_period_end is True, subscription remains active until billing date.
        If False, subscription is cancelled immediately.

        ``clear_gateway_subscription`` drops ``profiles.gateway_subscription_id`` and sets
        ``autopay_state``, and is set by the caller ONLY after the mandate has actually been
        withdrawn at Razorpay. It is a separate flag rather than inferred from
        ``cancel_at_period_end`` because the two answer different questions: whether the
        customer keeps access to the end of a paid period, and whether a standing debit
        instruction still exists at the gateway. A cancel-at-period-end on a converted
        subscription withdraws the mandate immediately (no further debit is wanted) while
        access continues -- so inferring one from the other would be wrong in both directions.

        THIS FUNCTION DOES NOT CALL THE GATEWAY, and must not be changed to. The mandate
        withdrawal is ``routers/billing.py::cancel_subscription``'s, which calls
        ``razorpay_subscriptions.cancel_subscription`` FIRST and only reaches here on success.
        That ordering is the whole protection against a profile that says cancelled while the
        card keeps being charged.
        """
        try:
            if cancel_at_period_end:
                # Soft cancel - mark for cancellation at period end
                update_data = {
                    "subscription_status": SubscriptionStatus.CANCELLED,
                    "cancel_at_period_end": True,
                }
                message = "Subscription will be cancelled at the end of the current billing period"
            else:
                # Immediate cancel - downgrade to free
                update_data = {
                    "subscription_tier": Plan.FREE.value,
                    "subscription_status": SubscriptionStatus.CANCELLED,
                    "cancel_at_period_end": False,
                    "next_billing_date": None,
                }
                message = "Subscription cancelled immediately"

            if clear_gateway_subscription:
                # The mandate is gone at the gateway, so the columns that point at it must not
                # keep claiming otherwise: `get_plan_context` reads `gateway_subscription_id`
                # to decide the gateway owns this account's period, and a stale value would
                # make `core.plan_expiry` skip a row that now genuinely needs sweeping.
                #
                # `trial_end_date` is deliberately NOT cleared. It is the record of what the
                # customer was offered and when the debit would have fallen due; clearing it
                # would erase the evidence that the cancellation beat the charge.
                update_data["gateway_subscription_id"] = None
                update_data["autopay_state"] = "cancelled"

            resp = (
                supabase.table("profiles")
                .update(update_data)
                .eq("id", user_id)
                .execute()
            )
            
            # Invalidate profile cache
            await redis_manager.delete(f"profile_limits:{user_id}")
            
            logger.info(f"Subscription cancelled for user {user_id}: {message}")
            
            return {
                "status": "cancelled",
                "cancel_at_period_end": cancel_at_period_end,
                "message": message,
            }
        except Exception as e:
            logger.error(f"Failed to cancel subscription for user {user_id}: {e}")
            raise
    
    
    
    
    
