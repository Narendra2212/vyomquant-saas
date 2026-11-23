"""BILL-TRIAL-01 edits: the request schema, the expiry sweeps, the gates, the price payload.

Four files, one theme each:

* ``core/schemas.py``                  -- ``start_trial`` on the checkout request, and the
                                          subscription signature verifier's own model.
* ``core/plan_expiry.py``              -- the gateway-owned period is never swept, and a trial
                                          that never converted now has somewhere to end.
* ``core/subscription_dependencies.py``-- the per-request read answers "who owns this period?"
                                          before it reads any date.
* ``core/pricing_service.py``          -- the per-plan trial terms on the public price list.
"""

SCHEMAS = "backend_app/core/schemas.py"
EXPIRY = "backend_app/core/plan_expiry.py"
DEPS = "backend_app/core/subscription_dependencies.py"
PRICING = "backend_app/core/pricing_service.py"

EDITS = [
    # ══════════════════════════════════════════════════════════════════════════════════════
    # schemas.py
    # ══════════════════════════════════════════════════════════════════════════════════════
    (
        SCHEMAS,
        '''class CheckoutRequest(BaseModel):
    tier: SubscriptionTier
    currency: str = "INR"  # "INR" triggers Razorpay, "USD" triggers Stripe
    is_addon: bool = False  # Set to true if buying the 199 INR ML strategy addon
    interval: BillingInterval = BillingInterval.MONTH''',
        '''class CheckoutRequest(BaseModel):
    """What a client asks for when it wants to buy or trial a plan.

    ``start_trial`` (BILL-TRIAL-01) selects the RECURRING path: a Razorpay Subscription whose
    authentication transaction collects the gateway's minimum charge, whose billing cycle starts
    ten days later, and whose mandate then debits the full published price every period.
    ``False`` keeps the historic one-time ORDER path, which buys exactly one period and recurs
    never.

    IT DEFAULTS TO ``False``, WHICH IS NOT THE PRODUCT DEFAULT, AND THAT IS DELIBERATE.
    Two independent reasons:

    * **Every existing client sends no such field.** A default of ``True`` would silently
      convert each of them — the marketplace flow, any integration, the test suite — from
      buying one period to registering a standing debit instruction against the customer's
      card. An autopay mandate must be something the caller asked for in words, never
      something it inherited from a schema default it has never read.
    * **A trial is only available once per account.** The server, not the client, knows
      whether this account has already used it (``profiles.trial_consumed`` plus the
      ``uq_billing_subscriptions_one_trial_per_user`` index). A request asking for a trial that
      is not available is answered with the ordinary one-time checkout rather than refused, so
      this field is a REQUEST, not an instruction — see ``create_checkout_session``.

    The UI sends ``start_trial: true`` explicitly on the trial CTA and omits it everywhere
    else, so the wire makes the distinction visible.
    """

    tier: SubscriptionTier
    currency: str = "INR"
    is_addon: bool = False  # Set to true if buying the one-time ML strategy addon
    interval: BillingInterval = BillingInterval.MONTH
    start_trial: bool = False''',
    ),
    (
        SCHEMAS,
        "class RazorpayVerificationRequest(BaseModel):",
        '''class RazorpaySubscriptionVerificationRequest(BaseModel):
    """The three values Razorpay hands back after a SUBSCRIPTION authentication.

    BILL-TRIAL-01. A separate model from :class:`RazorpayVerificationRequest` because Razorpay
    signs a DIFFERENT STRING for a subscription than for an order:

        order        HMAC-SHA256 over  "<order_id>|<payment_id>"
        subscription HMAC-SHA256 over  "<payment_id>|<subscription_id>"

    Different fields, and the identifiers appear in the opposite order. One model with optional
    fields would make the concatenation depend on which of them happened to be populated, on a
    path whose whole job is to decide whether a callback is genuine — so the two shapes are kept
    apart and each handler builds exactly one string.

    Field names are Razorpay's own, so the browser forwards its callback without renaming
    anything. A missing or blank member is a 422 from this model rather than a signature
    computed over the string ``"None"``, which would fail comparison and be reported as a
    possible forgery when it is in fact a client bug.
    """

    razorpay_subscription_id: str = Field(..., min_length=1, max_length=64)
    razorpay_payment_id: str = Field(..., min_length=1, max_length=64)
    razorpay_signature: str = Field(..., min_length=1, max_length=256)

    @field_validator("razorpay_subscription_id", "razorpay_payment_id", "razorpay_signature")
    @classmethod
    def reject_blank(cls, v: str) -> str:
        text = (v or "").strip()
        if not text:
            raise ValueError("Razorpay subscription callback fields must not be blank")
        return text


class RazorpayVerificationRequest(BaseModel):''',
    ),
    # ══════════════════════════════════════════════════════════════════════════════════════
    # plan_expiry.py
    # ══════════════════════════════════════════════════════════════════════════════════════
    (
        EXPIRY,
        """Scope is deliberately narrow: only rows with ``payment_provider = 'razorpay'`` whose recorded
period has ended. Stripe customers are never touched here - Stripe's webhooks own their period.
Idempotent and safe to run from several workers: each update is conditional on the row still
being a lapsed Razorpay plan.
\"\"\"""",
        '''Scope is deliberately narrow: only rows with ``payment_provider = 'razorpay'`` whose recorded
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
"""''',
    ),
    (
        EXPIRY,
        '''async def expire_lapsed_one_time_plans(sb: Any, now: Optional[datetime] = None) -> List[str]:
    """Downgrade lapsed Razorpay plans to free. Returns the user ids that were expired."""
    now = now or datetime.now(timezone.utc)
    cutoff = now.isoformat()

    def _select():
        return (sb.table("profiles").select("id,subscription_tier,next_billing_date")
                .eq("payment_provider", "razorpay").neq("subscription_tier", "free")
                .lt("next_billing_date", cutoff).limit(_BATCH).execute())''',
        '''async def expire_lapsed_one_time_plans(sb: Any, now: Optional[datetime] = None) -> List[str]:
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
                .lt("next_billing_date", cutoff).limit(_BATCH).execute())''',
    ),
    (
        EXPIRY,
        """                    .eq("id", uid).eq("payment_provider", "razorpay")
                    .lt("next_billing_date", cutoff).execute())""",
        """                    .eq("id", uid).eq("payment_provider", "razorpay")
                    # Re-asserted in the UPDATE, not just the SELECT: between the two a
                    # `subscription.authenticated` webhook may have attached a mandate to this
                    # row, and downgrading it then would strip a customer who just subscribed.
                    .is_("gateway_subscription_id", "null")
                    .lt("next_billing_date", cutoff).execute())""",
    ),
    (
        EXPIRY,
        "def _describe(exc: BaseException) -> str:",
        '''async def expire_dead_trials(sb: Any, now: Optional[datetime] = None) -> List[str]:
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


def _describe(exc: BaseException) -> str:''',
    ),
    (
        EXPIRY,
        """            client = get_client()
            if client is not None:
                await expire_lapsed_one_time_plans(client)
        except asyncio.CancelledError:""",
        """            client = get_client()
            if client is not None:
                await expire_lapsed_one_time_plans(client)
                # BILL-TRIAL-01. Run after the one-time sweep, and in its own call so a failure
                # in either does not prevent the other: they cover disjoint sets of accounts
                # (gateway-owned vs not), so a shared failure would leave one whole population
                # un-swept for an hour for a reason that had nothing to do with them.
                await expire_dead_trials(client)
        except asyncio.CancelledError:""",
    ),
    # ══════════════════════════════════════════════════════════════════════════════════════
    # subscription_dependencies.py
    # ══════════════════════════════════════════════════════════════════════════════════════
    (
        DEPS,
        """_PROFILE_COLUMN_SETS = (
    # BILL-01: payment_provider/next_billing_date arrive with migration 037.
    "subscription_tier,subscription_status,plan_limit_overrides,payment_provider,next_billing_date",""",
        """_PROFILE_COLUMN_SETS = (
    # BILL-TRIAL-01: gateway_subscription_id arrives with migration 083 and decides WHO OWNS
    # THE PERIOD (see `_one_time_period_has_lapsed`). It goes in the widest set only, so a
    # database that has not run 083 degrades to the set below rather than failing the read --
    # and on such a database there are no gateway subscriptions to exempt anyway, which makes
    # the fallback's behaviour correct rather than merely tolerable.
    "subscription_tier,subscription_status,plan_limit_overrides,payment_provider,"
    "next_billing_date,gateway_subscription_id",
    # BILL-01: payment_provider/next_billing_date arrive with migration 037.
    "subscription_tier,subscription_status,plan_limit_overrides,payment_provider,next_billing_date",""",
    ),
    (
        DEPS,
        '''def _one_time_period_has_lapsed(row: Mapping) -> bool:
    """True when a Razorpay (one-time order) plan's paid period has ended.

    Only ``payment_provider == 'razorpay'`` rows are judged here: Stripe's period is owned by
    Stripe's subscription webhooks, and a row with no recorded end (legacy / un-migrated) is
    left alone rather than guessed at. An unparseable timestamp is treated as NOT lapsed -
    this read must not strip a paying customer on a data-format surprise.
    """
    if str(row.get("payment_provider") or "").lower() != "razorpay":
        return False
    raw = row.get("next_billing_date")''',
        '''def _one_time_period_has_lapsed(row: Mapping) -> bool:
    """True when a Razorpay ONE-TIME ORDER plan's paid period has ended.

    Only ``payment_provider == 'razorpay'`` rows are judged here: Stripe's period is owned by
    Stripe's subscription webhooks, and a row with no recorded end (legacy / un-migrated) is
    left alone rather than guessed at. An unparseable timestamp is treated as NOT lapsed -
    this read must not strip a paying customer on a data-format surprise.

    BILL-TRIAL-01: A ROW WITH A GATEWAY SUBSCRIPTION IS NEVER JUDGED HERE.
    ---------------------------------------------------------------------
    A Razorpay Subscription owns its own schedule. ``next_billing_date`` is still written for
    those accounts, but as a DISCLOSURE of when the next debit falls due -- not as the fact that
    ends the plan. The gateway charges on that date and the ``subscription.charged`` webhook
    extends the period afterwards, so there is an unavoidable window in which the date is in the
    past and the customer is fully paid up. Judging it would downgrade them mid-charge, and on a
    webhook delivery delay it would do so for hours.

    So the question "who owns this period?" is answered by one column, and the answer is checked
    before the date is read at all. ``trialing`` accounts are covered by the same exemption:
    their ``next_billing_date`` IS the trial end, and a trial that reaches its end either
    converts (webhook) or is swept by ``core.plan_expiry.expire_dead_trials`` -- neither of
    which is this per-request read's job.
    """
    if str(row.get("payment_provider") or "").lower() != "razorpay":
        return False
    if row.get("gateway_subscription_id"):
        return False
    raw = row.get("next_billing_date")''',
    ),
    (
        DEPS,
        """#: instant downgrade here. Changing that would be a billing-policy decision, not an entitlement
#: one, and this module is not where it belongs.
_REVOKING_STATUSES = frozenset({"expired"})""",
        """#: instant downgrade here. Changing that would be a billing-policy decision, not an entitlement
#: one, and this module is not where it belongs.
#:
#: BILL-TRIAL-01 ADDED TWO STATUSES AND NEITHER IS HERE, deliberately:
#:
#: * ``trialing`` — the customer PAID for these ten days. Revoking would sell them a trial and
#:   then withhold it, which is the plainest possible breach of what was advertised. The trial
#:   ends by conversion (``subscription.charged``) or by ``core.plan_expiry.expire_dead_trials``,
#:   which writes ``expired`` — and that is the status that revokes.
#: * ``halted`` — Razorpay has stopped retrying a failed debit, so this account will lose its
#:   plan. But it loses it when the period it last paid for ENDS, not at the moment collection
#:   failed. Revoking on ``halted`` would cut a customer off mid-period over a card that
#:   expired, while they still had paid time remaining and while a support conversation could
#:   still fix it.
_REVOKING_STATUSES = frozenset({"expired"})""",
    ),
    # ══════════════════════════════════════════════════════════════════════════════════════
    # pricing_service.py
    # ══════════════════════════════════════════════════════════════════════════════════════
    (
        PRICING,
        """                    "checkout_price": PricingService._major(
                        annual_calc.checkout_amount_minor, annual_calc.checkout_currency
                    ),
                    "checkout_currency": annual_calc.checkout_currency,""",
        """                    "checkout_price": PricingService._major(
                        annual_calc.checkout_amount_minor, annual_calc.checkout_currency
                    ),
                    # BILL-TRIAL-01: the EXACT minor-unit figure an annual mandate debits.
                    # Sent alongside `checkout_price` rather than left to be recovered from it,
                    # because recovering minor units by multiplying a rounded major figure by
                    # 100 reintroduces the float-money defect MONEY-02 removed — and this is
                    # the number a customer is told they will be charged.
                    "checkout_amount_minor": annual_calc.checkout_amount_minor,
                    "checkout_currency": annual_calc.checkout_currency,""",
    ),
    (
        PRICING,
        """                "annual": annual_payload,
                # The catalogue's own badge decides this, rather than a hardcoded plan id. The
                # previous `plan.id == "pro"` was a second place the ladder was encoded.
                "recommended": plan.badge == "MOST POPULAR",
            })""",
        """                "annual": annual_payload,
                # The catalogue's own badge decides this, rather than a hardcoded plan id. The
                # previous `plan.id == "pro"` was a second place the ladder was encoded.
                "recommended": plan.badge == "MOST POPULAR",
                # ── BILL-TRIAL-01: the trial offer, per plan and per interval ──
                #
                # Two payloads rather than one because the RENEWAL figure differs between them
                # and the trial charge does not. A single payload would force the client to
                # pick a renewal amount for whichever interval the toggle happens to be on,
                # which is a price decision, and price decisions do not belong in the browser.
                #
                # `None` for Free and the custom tier, so a card cannot render a trial badge
                # for a plan that has none — `trial_terms` returns None for exactly those and
                # this is a direct pass-through of that answer.
                #
                # `renewal_amount_minor` is passed in from the LOCALISED calculation above, not
                # left to the catalogue. For a currency the catalogue publishes they agree; for
                # one it does not, the catalogue has no figure and would send null, while the
                # figure the mandate will actually debit is the FX-converted one computed here.
                # Sending null would leave the UI unable to state the debit amount, and
                # `lib/trialState.js` correctly renders no trial at all without it.
                "trial": SubscriptionEngine.trial_terms(
                    plan.id, "month", localized_calc.checkout_currency,
                    renewal_amount_minor=localized_calc.checkout_amount_minor,
                ),
                "trial_annual": (
                    SubscriptionEngine.trial_terms(
                        plan.id, "year", annual_payload["checkout_currency"],
                        renewal_amount_minor=annual_payload["checkout_amount_minor"],
                    )
                    if annual_payload
                    else None
                ),
            })""",
    ),
]

MARKERS = {
    SCHEMAS: [
        "start_trial: bool = False",
        "class RazorpaySubscriptionVerificationRequest",
    ],
    EXPIRY: [
        "async def expire_dead_trials",
        'is_("gateway_subscription_id", "null")',
        "await expire_dead_trials(client)",
    ],
    DEPS: [
        'if row.get("gateway_subscription_id"):',
        "next_billing_date,gateway_subscription_id",
        "BILL-TRIAL-01",
    ],
    PRICING: [
        '"trial": SubscriptionEngine.trial_terms(',
        '"trial_annual":',
        '"checkout_amount_minor": annual_calc.checkout_amount_minor,',
    ],
}
