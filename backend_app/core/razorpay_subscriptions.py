"""
core/razorpay_subscriptions.py — the recurring half of the Razorpay integration.

WHAT THIS MODULE IS, AND WHY IT IS NOT IN ``routers/billing.py``
===============================================================
BILL-TRIAL-01 introduced the first RECURRING product this platform sells: ten days of a paid
plan for one unit of the charge currency, then the plan's full published price debited
automatically every period. ``routers/billing.py`` already holds the one-time Razorpay ORDER
path and is three thousand lines; the recurring path needs a gateway-object lifecycle of its
own (Plans, Subscriptions, mandate states) and belongs beside the other ``core`` services the
router calls into, not inside it.

The division is by GATEWAY OBJECT, not by convenience:

* **This module** owns Razorpay ``Plan`` and ``Subscription`` objects and the local tables that
  mirror them (``billing_gateway_plans``, ``billing_subscriptions``, migration 083). It knows
  how to create a mandate, read one back, and cancel one.
* **``routers/billing.py``** owns the HTTP surface, webhook verification and idempotency, and
  the entitlement writes to ``profiles``. It decides WHO gets what; this module only talks to
  the gateway and records what the gateway said.

Nothing here writes ``profiles.subscription_tier`` or touches an entitlement. That stays in
``_apply_billing_entitlement``, which is the single writer, so there is still exactly one place
a plan can be granted.

THE TRIAL MECHANISM, AS RAZORPAY ACTUALLY IMPLEMENTS IT
=======================================================
There is no ``trial_days`` parameter. Razorpay builds a trial out of two documented features
(https://razorpay.com/docs/payments/subscriptions/create/):

1. **A future ``start_at``.** The subscription's billing cycle begins at that instant, so the
   gap between authentication and ``start_at`` IS the trial window. The customer's instrument
   is charged nothing by the subscription itself during it.
2. **An ``addons`` entry.** Collected as part of the AUTHENTICATION TRANSACTION, up front —
   which is where the ₹1 comes from. Razorpay calls this the "upfront amount" and documents it
   for setup and delivery fees; a trial price is the same mechanic.

So one API call produces: a ₹1 charge now, a mandate registered now, and the first full debit
at ``start_at``. That is precisely the product, and it is why this is a Subscription rather
than a one-time order plus a scheduled job — the mandate and the schedule live at the gateway,
which means they keep working if this server is down on day 10.

``total_count`` IS REQUIRED AND IS NOT A TRIAL LENGTH
-----------------------------------------------------
Razorpay requires the number of billing cycles up front. It is NOT how long the trial runs and
NOT how long the subscription lasts in days — it is how many times the mandate may debit before
the subscription completes on its own. :data:`TOTAL_CYCLES` sets a ten-year mandate (see its
note) -- long enough to read as "until cancelled", short enough that a bank or UPI app will
register it -- and ``subscription.completed`` tells the customer to renew rather than letting
the plan lapse silently.

WHY A LOCAL PLAN REGISTRY
=========================
A Razorpay Plan is a persistent gateway object keyed by (amount, currency, period), and its
amount is **immutable once created**. Creating one per checkout would accumulate duplicates and
make the amount a customer is charged depend on which duplicate the code happened to pick.
:func:`ensure_gateway_plan` therefore looks the tuple up in ``billing_gateway_plans`` and only
creates on a miss — and, critically, compares the registered ``amount_minor`` against the
catalogue's current figure. When they diverge (the published price changed), the row is RETIRED
and a new gateway plan provisioned, because reusing the old one would keep charging last year's
price under this year's label.

WHAT IS DELIBERATELY NOT HERE
=============================
* **No webhook handling.** Signature verification, IP allowlisting and the two-phase idempotency
  claim are ``routers/billing.py``'s, and duplicating any of it would create a second, weaker
  door into the same state.
* **No entitlement write.** See above.
* **No retry or dunning policy.** Razorpay retries a failed debit on its own schedule and emits
  ``subscription.halted`` when it gives up. Re-implementing that here would mean two systems
  deciding when a customer is past due.
* **No INR fallback.** Unlike the one-time path, a subscription is created in the currency the
  customer is charged in, full stop. A mandate registered in one currency cannot debit in
  another, so "display in EUR, charge in INR" has no meaning for a recurring product.
"""

from __future__ import annotations

import asyncio
import logging
import os
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Mapping, Optional

from backend_app.core.subscription_engine import (
    TRIAL_DAYS,
    SubscriptionEngine,
    trial_price_minor,
)

logger = logging.getLogger("RazorpaySubscriptions")

#: The gateway name recorded in ``billing_gateway_plans.gateway`` and
#: ``billing_subscriptions.gateway``. A column rather than an assumption so a second recurring
#: provider would be an added row, not a schema change.
GATEWAY = "razorpay"

#: Razorpay's ``period`` vocabulary for the two intervals this platform sells. Its own words,
#: not ours: ``"month"``/``"year"`` happen to coincide with ``BillingInterval``, but the mapping
#: is written out so a future interval (``"week"``, ``"quarterly"``) cannot silently pass a
#: string the gateway rejects.
_RAZORPAY_PERIOD = {"month": "monthly", "year": "yearly"}

#: Billing cycles a subscription is authorised for, per interval: TEN YEARS of either.
#:
#: Razorpay requires ``total_count`` and will COMPLETE the subscription once it is reached,
#: after which the mandate stops debiting. There is no "unlimited" value.
#:
#: BILL-MANDATE-01. This used to be 1200 for both intervals -- meant to read as "until somebody
#: cancels". 1200 MONTHS is a 100-year mandate, which is exactly Razorpay's documented maximum
#: subscription length (and the ten-day trial pushes the end past the creation date + 100
#: years), and the checkout told the customer "₹499 every month until 9 Nov 2126". Banks and UPI
#: apps register the mandate with that end date, and a century-long debit authority is refused
#: or abandoned at the authentication step -- the ₹1 payment fails and no trial starts. 1200
#: YEARS on the yearly interval was worse: twelve centuries.
#:
#: Ten years is the common ceiling for Indian recurring mandates, still reads as "until
#: cancelled" to a customer, and stays an order of magnitude inside every documented limit. The
#: cost is that a ten-year subscriber's mandate completes; ``subscription.completed`` is handled
#: in ``routers/billing.py`` by keeping the paid period and NOTIFYING the customer to renew, so
#: it is never silent.
TOTAL_CYCLES: Dict[str, int] = {"month": 120, "year": 10}

#: Seconds of headroom added to ``start_at`` beyond the trial window.
#:
#: Razorpay rejects a ``start_at`` that is not comfortably in the future, and the value is
#: computed here and evaluated there, so clock skew between this server and the gateway is a
#: real failure mode on a path that has already charged the customer's ₹1. Ten days plus five
#: minutes is still a ten-day trial by any reading, and it removes a class of 400 that would
#: otherwise appear only under skew.
_START_AT_SKEW_SECONDS = 300


class RazorpaySubscriptionError(RuntimeError):
    """A gateway call this platform cannot proceed past.

    Deliberately distinct from ``HTTPException``: this module is not an HTTP layer and does not
    choose status codes. ``routers/billing.py`` decides whether a given failure is a 400 the
    customer caused, a 502 the gateway caused, or a 500 — a decision that needs the request
    context this module does not have.
    """


class SubscriptionsNotEnabled(RazorpaySubscriptionError):
    """The Razorpay account does not have Subscriptions enabled.

    ITS OWN CLASS BECAUSE IT HAS ITS OWN FIX, AND THE FIX IS NOT IN THIS REPOSITORY.
    Subscriptions is an account-level product that is activated in the Razorpay Dashboard, and
    International Recurring is a further activation on top of it for non-INR mandates. Neither
    can be turned on from code, and neither produces a distinctive error until a create call is
    attempted.

    Collapsed into the generic error, an operator reading "subscription creation failed" would
    look for a bug in the payload. Named, the message can say what to go and switch on — which
    is the whole difference between a ten-minute dashboard change and a day of debugging a
    correct request.
    """


@dataclass(frozen=True)
class GatewaySubscription:
    """What the gateway created, as this platform needs to record it.

    A narrow projection of Razorpay's response on purpose. The raw entity is large, changes
    shape between API versions, and carries fields whose meaning is the gateway's business; the
    caller needs the handle, the state, where to send the customer, and the two amounts it must
    disclose. ``raw`` is kept for logging and for the reconciliation read, so nothing is lost —
    it is simply not what the callers destructure.
    """

    subscription_id: str
    gateway_plan_id: str
    state: str
    short_url: Optional[str]
    plan_key: str
    billing_interval: str
    currency: str
    renewal_amount_minor: int
    is_trial: bool
    trial_amount_minor: Optional[int]
    trial_end: Optional[datetime]
    raw: Mapping[str, Any]


# ══════════════════════════════════════════════════════════════════════════
# The client
# ══════════════════════════════════════════════════════════════════════════


def _client():
    """A Razorpay client built from the process credentials.

    Credentials are VALIDATED by ``routers/billing.py::_validate_keys``, which is the single
    credential gate and refuses a test key — a test key collects no money, so honouring one on a
    path that registers a mandate would arm an autopay that can never debit. This function does
    not re-implement that check; it is reached only from paths that have already passed it, and
    a bare ``KeyError`` here would mean a caller skipped the gate, which is a defect worth
    failing loudly on rather than papering over with a second validation.

    Imported inside the function, matching ``routers/billing.py``'s N10 note: the SDK is not
    loaded at import time so a deployment without it can still start and serve everything that
    does not touch the gateway.
    """
    import razorpay

    return razorpay.Client(
        auth=(os.environ["RAZORPAY_KEY_ID"], os.environ["RAZORPAY_KEY_SECRET"])
    )


def _is_subscriptions_disabled(exc: BaseException) -> bool:
    """Does this gateway error mean "Subscriptions is not switched on for this account"?

    Razorpay surfaces it as a generic ``BadRequestError``, so the text is what distinguishes it.
    Kept NARROW and matched against several spellings because the cost of a false positive is
    telling an operator to enable a product they already have, while the cost of a false
    negative is only the generic message — so the bias is deliberately towards not claiming it.
    """
    text = str(exc).lower()
    return any(
        marker in text
        for marker in (
            "subscription is not enabled",
            "subscriptions are not enabled",
            "not enabled for subscription",
            "feature not enabled",
            "not allowed to create subscription",
        )
    )


def _wrap(exc: BaseException, operation: str) -> RazorpaySubscriptionError:
    """Turn a gateway exception into this module's vocabulary, naming the operation."""
    if _is_subscriptions_disabled(exc):
        return SubscriptionsNotEnabled(
            f"Razorpay refused {operation} because Subscriptions is not enabled on this "
            f"account. It is activated in the Razorpay Dashboard (Account & Settings -> "
            f"Subscriptions), and non-INR mandates additionally require International "
            f"Recurring. No code change will fix this. Gateway said: {exc}"
        )
    return RazorpaySubscriptionError(f"Razorpay {operation} failed: {type(exc).__name__}: {exc}")


# ══════════════════════════════════════════════════════════════════════════
# The plan registry
# ══════════════════════════════════════════════════════════════════════════


async def ensure_gateway_plan(
    sb: Any,
    plan_key: str,
    billing_interval: str,
    currency: str,
    amount_minor: int,
) -> str:
    """The Razorpay Plan id for this (plan, interval, currency), creating it if absent.

    Idempotent through ``uq_billing_gateway_plans_live``: concurrent callers race to INSERT, the
    loser's insert collides, and it re-reads the winner's row rather than creating a second
    gateway plan. "Look up, create on miss" is only safe because that index exists; see
    migration 083.

    A REGISTERED AMOUNT THAT NO LONGER MATCHES THE CATALOGUE IS NOT REUSED. A Razorpay Plan's
    amount cannot be edited, so when the published price changes the registry row is retired and
    a fresh gateway plan provisioned. Reusing it would keep debiting the old figure while every
    surface quoted the new one — a customer charged a price the product never showed them, which
    is the worst defect available on this path. Existing subscriptions keep the gateway plan they
    were created with, which is correct: they were sold at that price.
    """
    period = _RAZORPAY_PERIOD.get(str(billing_interval).strip().lower())
    if not period:
        raise RazorpaySubscriptionError(
            f"Billing interval {billing_interval!r} has no Razorpay period mapping. "
            f"Supported: {', '.join(sorted(_RAZORPAY_PERIOD))}."
        )

    code = str(currency).strip().upper()
    amount = int(amount_minor)
    if amount <= 0:
        raise RazorpaySubscriptionError(
            f"A recurring plan needs a positive amount; {plan_key}/{billing_interval} in "
            f"{code} computed {amount}. A zero-amount mandate debits nothing, which is a free "
            f"subscription wearing an autopay badge."
        )

    def _read():
        return (
            sb.table("billing_gateway_plans")
            .select("id,gateway_plan_id,amount_minor")
            .eq("gateway", GATEWAY)
            .eq("plan_key", plan_key)
            .eq("billing_interval", billing_interval)
            .eq("currency", code)
            .is_("retired_at", "null")
            .limit(1)
            .execute()
        )

    rows = (await asyncio.to_thread(_read)).data or []
    if rows:
        registered = int(rows[0].get("amount_minor") or 0)
        if registered == amount:
            return str(rows[0]["gateway_plan_id"])
        # The published price moved. Retire, then fall through and provision.
        logger.warning(
            "[TRIAL] Gateway plan for %s/%s/%s was registered at %s minor units but the "
            "catalogue now says %s. Retiring it and provisioning a new Razorpay Plan: a "
            "Razorpay Plan amount is immutable, so reusing this one would keep charging the "
            "old price under the new label.",
            plan_key, billing_interval, code, registered, amount,
        )

        def _retire(row_id=rows[0]["id"]):
            return (
                sb.table("billing_gateway_plans")
                .update({"retired_at": datetime.now(timezone.utc).isoformat()})
                .eq("id", row_id)
                .execute()
            )

        await asyncio.to_thread(_retire)

    config = SubscriptionEngine.get_plan_config(plan_key)
    plan_name = config.name if config else plan_key
    interval_word = "Yearly" if billing_interval == "year" else "Monthly"

    try:
        created = await asyncio.to_thread(
            _client().plan.create,
            {
                "period": period,
                "interval": 1,
                "item": {
                    # What a customer reads on a Razorpay receipt and a bank statement, so it
                    # carries the DISPLAY name. `plan_key.upper()` would print "ENTERPRISE" for
                    # the Business tier -- the stored id and the display name diverge
                    # deliberately; see `core.subscription_engine`.
                    "name": f"VyomQuant {plan_name} ({interval_word})",
                    "amount": amount,
                    "currency": code,
                    "description": f"VyomQuant {plan_name} subscription, billed {billing_interval}ly.",
                },
                "notes": {
                    "plan_key": plan_key,
                    "billing_interval": billing_interval,
                    "platform": "vyomquant",
                },
            },
        )
    except Exception as exc:  # noqa: BLE001 - re-raised in this module's vocabulary
        raise _wrap(exc, f"plan creation for {plan_key}/{billing_interval}/{code}") from exc

    gateway_plan_id = str(created.get("id") or "")
    if not gateway_plan_id:
        raise RazorpaySubscriptionError(
            f"Razorpay returned no plan id for {plan_key}/{billing_interval}/{code}. "
            f"Nothing is recorded, so a retry will create the plan cleanly."
        )

    def _register():
        return (
            sb.table("billing_gateway_plans")
            .insert(
                {
                    "gateway": GATEWAY,
                    "plan_key": plan_key,
                    "billing_interval": billing_interval,
                    "currency": code,
                    "gateway_plan_id": gateway_plan_id,
                    "amount_minor": amount,
                }
            )
            .execute()
        )

    try:
        await asyncio.to_thread(_register)
    except Exception as exc:  # noqa: BLE001
        # Lost the race against a concurrent caller. The gateway plan just created is an orphan
        # at Razorpay -- harmless, unreferenced, and preferable to two callers disagreeing about
        # which plan id is current. Re-read and use the winner's.
        rows = (await asyncio.to_thread(_read)).data or []
        if rows:
            logger.info(
                "[TRIAL] Lost the plan-registration race for %s/%s/%s; using the registered "
                "plan %s. The plan just created at Razorpay (%s) is an unreferenced orphan.",
                plan_key, billing_interval, code, rows[0]["gateway_plan_id"], gateway_plan_id,
            )
            return str(rows[0]["gateway_plan_id"])
        raise RazorpaySubscriptionError(
            f"Razorpay plan {gateway_plan_id} was created but could not be registered locally "
            f"({type(exc).__name__}: {exc}). Refusing to use it: an unregistered plan id cannot "
            f"be found again, so the next checkout would create yet another duplicate."
        ) from exc

    logger.info(
        "[TRIAL] Provisioned Razorpay plan %s for %s/%s/%s at %s minor units.",
        gateway_plan_id, plan_key, billing_interval, code, amount,
    )
    return gateway_plan_id


# ══════════════════════════════════════════════════════════════════════════
# The subscription
# ══════════════════════════════════════════════════════════════════════════


def trial_start_at(now: Optional[datetime] = None) -> datetime:
    """When the first full debit falls due: ``now`` + :data:`TRIAL_DAYS`, plus skew headroom.

    The one place this instant is computed, so the date disclosed to the customer, the date
    stored in ``billing_subscriptions.trial_end``, and the date handed to the gateway are the
    same date. Three independently-computed "ten days from now" values is how a customer ends up
    told one date and debited on another.
    """
    base = now or datetime.now(timezone.utc)
    if base.tzinfo is None:
        base = base.replace(tzinfo=timezone.utc)
    return base + timedelta(days=TRIAL_DAYS, seconds=_START_AT_SKEW_SECONDS)


#: Razorpay subscription states from which the customer can no longer authenticate the
#: mandate, so an abandoned trial in one of them needs no cancel before its row is reused.
_GATEWAY_DEAD_STATES = frozenset({"cancelled", "expired", "completed"})

#: States meaning the customer DID authenticate (or a debit is in flight). A trial in one of these
#: is a real, used trial even if this server's row has not caught up yet.
_GATEWAY_AUTHENTICATED_STATES = frozenset({"authenticated", "active", "pending", "halted", "paused"})


async def _reclaim_abandoned_trial(sb: Any, user_id: Any) -> Optional[str]:
    """TRIAL-RETRY-01: the id of this account's ABANDONED trial row, made safe to reuse; or None.

    THE DEFECT. Starting a trial writes a ``billing_subscriptions`` row (``is_trial``, state
    ``created``) and creates the subscription at Razorpay; the customer then authenticates the
    mandate in Razorpay's window. If they closed that window, or a card step failed, the row
    stayed ``created`` and never authenticated -- and ``uq_billing_subscriptions_one_trial_per_user``
    (and ``..._one_live_per_user``) count it. Every later attempt collided on insert and the
    customer saw "Your trial could not be set up", indefinitely: one abandoned checkout used up
    the account's trial without a rupee or a mandate behind it. A gateway refusal did the same
    (``_mark_failed`` leaves the row ``expired`` but still ``is_trial``).

    THE RULE. A trial is USED when a mandate was authenticated, not when a checkout was opened.
    A never-authenticated trial row is therefore reused IN PLACE -- updated, not re-inserted --
    so the one-trial index keeps meaning "one real trial" without being weakened.

    SAFETY. If that earlier subscription still exists at Razorpay and could still be
    authenticated (an old tab, a resent link), it is CANCELLED there first: otherwise the
    customer could authenticate it after this row has moved on, and its ₹1 / renewal events would
    reach a server that no longer resolves them. If the gateway says it was in fact
    authenticated, this is a real trial whose confirmation is in flight, and nothing is reused.
    Every uncertain case refuses rather than guesses.
    """
    def _select():
        return (
            sb.table("billing_subscriptions")
            .select("id,gateway_subscription_id,state,authenticated_at,is_trial")
            .eq("user_id", str(user_id))
            .eq("is_trial", True)
            .execute()
        )

    try:
        rows = (await asyncio.to_thread(_select)).data or []
    except Exception as exc:  # noqa: BLE001
        raise RazorpaySubscriptionError(
            f"Could not read this account's earlier trial attempts ({type(exc).__name__}). "
            f"No mandate was registered."
        ) from exc

    abandoned = [
        row for row in rows
        if row.get("is_trial") is not False
        and not row.get("authenticated_at")
        and str(row.get("state") or "") in ("created", "expired")
    ]
    if not abandoned:
        return None
    row = abandoned[0]
    previous = str(row.get("gateway_subscription_id") or "")

    if previous and not previous.startswith("pending:") and str(row.get("state")) == "created":
        try:
            remote = await asyncio.to_thread(_client().subscription.fetch, previous)
        except Exception as exc:  # noqa: BLE001
            raise _wrap(exc, f"checking the earlier trial subscription {previous}") from exc
        status = str((remote or {}).get("status") or "").lower()
        if status in _GATEWAY_AUTHENTICATED_STATES:
            raise RazorpaySubscriptionError(
                f"The earlier trial subscription {previous} is {status} at Razorpay: the mandate "
                f"was authenticated and its confirmation has not been applied yet. It is not "
                f"replaced; the trial will activate when that confirmation arrives."
            )
        if status not in _GATEWAY_DEAD_STATES:
            try:
                await asyncio.to_thread(
                    _client().subscription.cancel, previous, {"cancel_at_cycle_end": 0}
                )
            except Exception as exc:  # noqa: BLE001
                raise _wrap(exc, f"cancelling the abandoned trial subscription {previous}") from exc
            logger.info(
                "[TRIAL] Cancelled abandoned, never-authenticated trial subscription %s for "
                "user %s before starting a new one.", previous, user_id,
            )
    return str(row["id"])


async def create_trial_subscription(
    sb: Any,
    user_id: str,
    user_email: Optional[str],
    plan_key: str,
    billing_interval: str,
    currency: str,
    renewal_amount_minor: int,
    notes: Optional[Dict[str, str]] = None,
) -> GatewaySubscription:
    """Register a mandate: one unit of ``currency`` now, full price from day :data:`TRIAL_DAYS`.

    ORDER OF OPERATIONS, AND WHY IT IS THIS WAY ROUND
    -------------------------------------------------
    The local ledger row is written BEFORE the customer can authenticate, and that ordering is
    the security property. ``billing_subscriptions`` is what the webhook resolves a subscription
    id against; a subscription that exists at the gateway with no local row would have its
    ``subscription.charged`` events REFUSED, which is money collected with nothing delivered.
    Writing locally first means the row is always there by the time any event can arrive.

    The cost is the opposite failure, and it is the cheap one: if the local insert succeeds and
    something later fails, a ``created`` row exists for a subscription nobody ever authenticated.
    It never debits (no mandate), it holds the account's "one live subscription" slot until it is
    reconciled, and it is visible in exactly the table an operator would look in. A stranded row
    is recoverable; an unidentifiable charge is not.

    THE ``₹1`` IS AN ``addons`` ENTRY, NOT THE PLAN AMOUNT. See the module docstring. The plan
    amount is the full renewal price and is what ``start_at`` begins charging; the addon is
    collected during authentication and is not a discount on anything.
    """
    code = str(currency).strip().upper()
    interval = str(billing_interval).strip().lower()
    trial_amount = trial_price_minor(code)
    start = trial_start_at()

    config = SubscriptionEngine.get_plan_config(plan_key)
    if not config or not config.trial_eligible:
        # Defence in depth: `routers/billing.py` refuses this first, with a message shaped for
        # the customer. Repeated here because this function registers a MANDATE, and a mandate
        # against a plan with no published price is a debit instruction for an unknown amount.
        raise RazorpaySubscriptionError(
            f"Plan {plan_key!r} is not trial-eligible, so no mandate may be registered for it. "
            f"Eligible: {', '.join(SubscriptionEngine.trial_eligible_plans())}."
        )

    gateway_plan_id = await ensure_gateway_plan(
        sb, plan_key, interval, code, renewal_amount_minor
    )

    payload: Dict[str, Any] = {
        "plan_id": gateway_plan_id,
        "total_count": TOTAL_CYCLES[interval],
        # The trial window: the cycle starts here, so nothing is debited before it.
        "start_at": int(start.timestamp()),
        # Razorpay emails its own authentication/charge notices when this is on. Left ON
        # deliberately: a pre-debit notification is an RBI requirement for recurring mandates,
        # and the gateway is the party that can send one reliably on the day it debits. This
        # platform's own notification is additional, not a substitute.
        "customer_notify": 1,
        # THE TRIAL CHARGE. Collected as part of the authentication transaction.
        "addons": [
            {
                "item": {
                    "name": f"{TRIAL_DAYS}-day trial — VyomQuant {config.name}",
                    "amount": trial_amount,
                    "currency": code,
                }
            }
        ],
        "notes": {
            # The authorisation facts. Read back from the SERVER-CREATED subscription during
            # reconciliation, never from a webhook payload -- the SEC-02 rule, applied to the
            # recurring path.
            "user_id": str(user_id),
            "item": plan_key,
            "interval": interval,
            "currency": code,
            "is_trial": "true",
            "trial_days": str(TRIAL_DAYS),
            "trial_amount_minor": str(trial_amount),
            "renewal_amount_minor": str(int(renewal_amount_minor)),
            **(notes or {}),
        },
    }
    if user_email:
        # Razorpay uses this for the mandate notices above. Omitted entirely rather than
        # defaulted to a placeholder: a notice sent to an address we invented is worse than no
        # notice, because it reads as delivered.
        payload["notify_info"] = {"notify_email": user_email}

    # ── An abandoned earlier attempt is reused, not collided with (TRIAL-RETRY-01). ──
    recycle_id = await _reclaim_abandoned_trial(sb, user_id)

    # ── The local ledger row, first. See the docstring. ──
    #
    # Two LITERAL payloads rather than one shared dict, so the schema-drift guard
    # (tests/test_schema_table_reference_drift.py) can check every column of both writes.
    # The gateway id is a placeholder until the gateway answers: the column is NOT NULL and the
    # row has to exist before the call, so a deterministic sentinel derived from the user is used
    # -- never a blank (rejected by chk_billing_subscriptions_ids_not_blank) and never a random
    # value, so a retry finds and reuses this row instead of stranding it.
    placeholder = f"pending:{user_id}"
    trial_notes = {"source": "checkout", "trial_days": TRIAL_DAYS}

    def _insert():
        if recycle_id is not None:
            # Same row, new attempt: the one-trial index still sees exactly one trial row.
            return (
                sb.table("billing_subscriptions")
                .update(
                    {
                        "gateway_subscription_id": placeholder,
                        "gateway_plan_id": gateway_plan_id,
                        "plan_key": plan_key,
                        "billing_interval": interval,
                        "currency": code,
                        "renewal_amount_minor": int(renewal_amount_minor),
                        "trial_amount_minor": trial_amount,
                        "trial_end": start.isoformat(),
                        "state": "created",
                        "gateway_state": None,
                        "ended_at": None,
                        "cancelled_at": None,
                        "notes": trial_notes,
                        "updated_at": datetime.now(timezone.utc).isoformat(),
                    }
                )
                .eq("id", recycle_id)
                .execute()
            )
        return (
            sb.table("billing_subscriptions")
            .insert(
                {
                    "user_id": str(user_id),
                    "gateway": GATEWAY,
                    "gateway_subscription_id": placeholder,
                    "gateway_plan_id": gateway_plan_id,
                    "plan_key": plan_key,
                    "billing_interval": interval,
                    "currency": code,
                    "renewal_amount_minor": int(renewal_amount_minor),
                    "is_trial": True,
                    "trial_amount_minor": trial_amount,
                    "trial_end": start.isoformat(),
                    "state": "created",
                    "notes": trial_notes,
                }
            )
            .execute()
        )

    try:
        await asyncio.to_thread(_insert)
    except Exception as exc:  # noqa: BLE001
        # Either this account already holds a trial (uq_..._one_trial_per_user) or it already
        # holds a live subscription (uq_..._one_live_per_user). Both are the database enforcing
        # a rule the caller is supposed to have checked, and both must stop the gateway call --
        # proceeding would register a second mandate against the same account, which is the
        # double-debit those indexes exist to prevent.
        raise RazorpaySubscriptionError(
            f"Could not record a trial subscription for {user_id}: {type(exc).__name__}: {exc}. "
            f"No mandate was registered. This is usually the one-trial-per-account or "
            f"one-live-subscription-per-account rule from migration 083."
        ) from exc

    try:
        created = await asyncio.to_thread(_client().subscription.create, payload)
    except Exception as exc:  # noqa: BLE001
        # The gateway refused. Mark the stranded row so it does not hold the account's live slot
        # for a mandate that does not exist. Best effort: the raise below is what the caller acts
        # on, and failing to tidy up must not replace the real error with a bookkeeping one.
        await _mark_failed(sb, user_id, reason=f"gateway refused: {type(exc).__name__}")
        raise _wrap(exc, f"subscription creation for {plan_key}/{interval}/{code}") from exc

    subscription_id = str(created.get("id") or "")
    if not subscription_id:
        await _mark_failed(sb, user_id, reason="gateway returned no subscription id")
        raise RazorpaySubscriptionError(
            "Razorpay returned no subscription id. No mandate can be reconciled without one, "
            "so nothing is treated as created."
        )

    def _attach():
        return (
            sb.table("billing_subscriptions")
            .update(
                {
                    "gateway_subscription_id": subscription_id,
                    "gateway_state": str(created.get("status") or ""),
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                }
            )
            .eq("user_id", str(user_id))
            .eq("gateway_subscription_id", f"pending:{user_id}")
            .execute()
        )

    try:
        await asyncio.to_thread(_attach)
    except Exception as exc:  # noqa: BLE001
        # CRITICAL, not a warning. The subscription exists at the gateway and can be
        # authenticated by the customer, but this server cannot resolve its events to a user --
        # which is exactly the charge-without-delivery the write-first ordering exists to avoid,
        # arriving one step later. Everything needed to repair it by hand is in this line.
        logger.critical(
            "[TRIAL] Razorpay subscription %s was created for user %s (plan=%s interval=%s "
            "currency=%s renewal=%s trial_end=%s) but the local row could not be updated with "
            "its id (%s: %s). Its webhooks WILL BE REFUSED until "
            "billing_subscriptions.gateway_subscription_id is set to this value. Cancel the "
            "subscription at Razorpay or repair the row; do not leave it authenticated.",
            subscription_id, user_id, plan_key, interval, code, renewal_amount_minor,
            start.isoformat(), type(exc).__name__, exc,
        )
        raise RazorpaySubscriptionError(
            "The subscription was created at the gateway but could not be recorded locally. "
            "It has not been activated and no charge has been taken."
        ) from exc

    logger.info(
        "[TRIAL] Registered Razorpay subscription %s for user %s: %s %s trial of %s %s, then "
        "%s %s per %s from %s.",
        subscription_id, user_id, TRIAL_DAYS, "day", trial_amount, code,
        renewal_amount_minor, code, interval, start.isoformat(),
    )

    return GatewaySubscription(
        subscription_id=subscription_id,
        gateway_plan_id=gateway_plan_id,
        state=str(created.get("status") or "created"),
        short_url=created.get("short_url") or None,
        plan_key=plan_key,
        billing_interval=interval,
        currency=code,
        renewal_amount_minor=int(renewal_amount_minor),
        is_trial=True,
        trial_amount_minor=trial_amount,
        trial_end=start,
        raw=created,
    )


async def _mark_failed(sb: Any, user_id: str, reason: str) -> None:
    """Release the stranded placeholder row so it does not hold the account's live slot.

    Best effort by design, and the swallow is deliberate: the caller is already raising a real
    error about a failed gateway call, and replacing it with a bookkeeping error would hide the
    cause. ``expired`` rather than ``cancelled`` because nothing was ever authenticated — there
    was no mandate to cancel, and ``cancelled`` on a subscription that never existed would read
    as a customer decision in the audit trail.
    """
    try:

        def _update():
            return (
                sb.table("billing_subscriptions")
                .update(
                    {
                        "state": "expired",
                        "ended_at": datetime.now(timezone.utc).isoformat(),
                        "updated_at": datetime.now(timezone.utc).isoformat(),
                        "notes": {"failed_reason": reason},
                    }
                )
                .eq("user_id", str(user_id))
                .eq("gateway_subscription_id", f"pending:{user_id}")
                .execute()
            )

        await asyncio.to_thread(_update)
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "[TRIAL] Could not release the placeholder subscription row for %s after %s "
            "(%s). It may block the next checkout with the one-live-subscription rule.",
            user_id, reason, exc,
        )


async def fetch_subscription(subscription_id: str) -> Mapping[str, Any]:
    """Read a subscription back from the gateway (patchable seam, like ``_fetch_razorpay_order``).

    The authoritative read for reconciliation. A webhook payload is attacker-influenced in the
    same way a Standard Checkout payment's ``notes`` are (SEC-02), so authorisation facts are
    taken from the subscription AS THE GATEWAY HOLDS IT, fetched with the server's own
    credentials, never from the event body.
    """
    try:
        return await asyncio.to_thread(_client().subscription.fetch, subscription_id)
    except Exception as exc:  # noqa: BLE001
        raise _wrap(exc, f"subscription fetch for {subscription_id}") from exc


async def cancel_subscription(subscription_id: str, at_cycle_end: bool) -> Mapping[str, Any]:
    """Withdraw the mandate at the gateway. ``at_cycle_end=False`` stops it immediately.

    THIS IS THE CALL THAT MUST SUCCEED BEFORE LOCAL STATE MOVES, and it is why
    ``routers/billing.py::cancel_subscription`` restores the provider-first ordering it had
    removed. That function's own comment stated the condition exactly: "If a recurring gateway is
    ever added back, the provider-first ordering has to come back WITH it." This is that gateway.
    A local ``cancelled`` flag with a live mandate at Razorpay means the UI says cancelled while
    the card keeps being charged — the precise defect the Stripe-era code carried.

    ``at_cycle_end=False`` IS THE TRIAL PATH AND IS NOT INTERCHANGEABLE WITH ``True``. During the
    trial the "cycle end" is the day the first full debit falls due, so cancelling at cycle end
    would let that debit happen — the customer asked not to be charged and would be charged
    anyway. Cancelling at cycle end is correct only for a subscription that has already converted
    and has a paid period to see out.
    """
    try:
        return await asyncio.to_thread(
            _client().subscription.cancel,
            subscription_id,
            {"cancel_at_cycle_end": 1 if at_cycle_end else 0},
        )
    except Exception as exc:  # noqa: BLE001
        raise _wrap(exc, f"subscription cancellation for {subscription_id}") from exc


# ══════════════════════════════════════════════════════════════════════════
# State translation
# ══════════════════════════════════════════════════════════════════════════

#: Razorpay subscription status -> this platform's ``billing_subscriptions.state``.
#:
#: Transcribed from Razorpay's documented states
#: (https://razorpay.com/docs/payments/subscriptions/states/), in their spelling, for the same
#: reason ``design/subscriptionState.js`` transcribes the backend enum rather than guessing: a
#: wrong state string is the one mistake that cannot fire in testing against mocks.
#:
#: ``authenticated`` maps to ``trialing`` rather than ``active`` because that is exactly what it
#: means here — the mandate is registered and the cycle has not started, which is the trial
#: window. ``halted`` stays its own state rather than collapsing into ``past_due``: Razorpay has
#: STOPPED retrying, so it needs customer action, while ``pending`` is a retry still in flight.
_STATE_MAP = {
    "created": "created",
    "authenticated": "trialing",
    "active": "active",
    "pending": "past_due",
    "halted": "halted",
    "cancelled": "cancelled",
    "completed": "completed",
    "expired": "expired",
    "paused": "paused",
    "resumed": "active",
}


def map_state(gateway_status: Any) -> Optional[str]:
    """Razorpay's status word -> ours, or ``None`` when it is one we do not know.

    ``None`` rather than a default, and never ``"active"``: an unrecognised state resolved
    optimistically would grant entitlement on a word this build cannot interpret. The caller
    records ``gateway_state`` verbatim regardless, so the unknown value is preserved and visible
    rather than flattened into whichever of ours looked closest.
    """
    if not isinstance(gateway_status, str):
        return None
    return _STATE_MAP.get(gateway_status.strip().lower())


#: States in which a mandate can still take money from a customer.
#:
#: Used by the cancel path to decide whether there is anything to withdraw, and by the schema's
#: ``uq_billing_subscriptions_one_live_per_user`` predicate, which lists the same set. The two
#: must agree: a state the index counts as live but this does not would let a second mandate be
#: registered that the database then refuses, failing a checkout after the gateway call.
DEBITING_STATES = frozenset({"created", "trialing", "active", "past_due", "halted", "paused"})


def can_still_debit(state: Any) -> bool:
    """Whether a subscription in ``state`` may still charge the customer. Fails closed.

    An unknown state returns True — deliberately the opposite bias from :func:`map_state`. There
    the risk is granting access on a word we cannot read; here the risk is declining to cancel a
    mandate that is still live, so "I do not recognise this" must mean "assume it can charge" and
    attempt the cancellation.
    """
    if not isinstance(state, str):
        return True
    normalised = state.strip().lower()
    if normalised in DEBITING_STATES:
        return True
    return normalised not in {"cancelled", "completed", "expired"}
