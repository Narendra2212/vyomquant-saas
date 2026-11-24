"""BILL-TRIAL-01 edits: the plan catalogue and the billing lifecycle.

``core/subscription_engine.py`` is THE ONE PLAN CATALOGUE, so the trial's terms are declared
there and everything else derives from them. ``core/billing_lifecycle.py`` gets the trial
helpers and has two now-false sentences in its docstring corrected.
"""

ENGINE = "backend_app/core/subscription_engine.py"
LIFECYCLE = "backend_app/core/billing_lifecycle.py"

EDITS = [
    # ── The trial policy block, declared next to the price list it derives from ──────────
    (
        ENGINE,
        "CREATOR_REVENUE_SHARE_PERCENT = 90",
        '''CREATOR_REVENUE_SHARE_PERCENT = 90


# ══════════════════════════════════════════════════════════════════════════
# THE TRIAL (BILL-TRIAL-01)
# ══════════════════════════════════════════════════════════════════════════
#
# WHAT IS BEING SOLD
# ------------------
# Ten days of a paid plan for the smallest amount the gateway will accept — ₹1.00 in India,
# $1.00 / €1.00 / £1.00 abroad — collected up front, with a standing autopay mandate that
# debits the plan's FULL published price on day 10 and every period after. Cancelling inside
# the ten days stops the mandate before it ever debits; the trial charge is not refunded,
# because it is the price of the ten days.
#
# This is the first thing in this platform that RECURS. `core/billing_lifecycle.py` was
# explicit that "there is no trial in this product" and "Razorpay orders do not recur, so
# nothing renews". Both sentences are now false, and the machinery those comments warned
# about — provider-first cancellation ordering, a gateway that owns the period rather than
# `next_billing_date` — comes back with the recurring gateway, exactly as
# `routers/billing.py::cancel_subscription` said it would have to.
#
# THE TRIAL PRICE IS THE GATEWAY'S FLOOR, NOT A CONVERSION OF ₹1
# ---------------------------------------------------------------
# ₹1 is 100 paise, which is EXACTLY `billing.RAZORPAY_MIN_AMOUNT_MINOR` — the gateway's
# minimum. That coincidence is the whole design: there is no FX conversion to make, because
# an FX conversion of ₹1 into any other currency lands at roughly one CENT (₹1 ≈ $0.012),
# about 1 minor unit, and Razorpay's `amount` floor is 100 subunits. Such an order is
# refused — by this repository's own guard before it is even sent, and by the card networks
# after that, for an amount smaller than the per-transaction fee charged to process it.
#
# So the rule, decided by the product owner: EVERY currency is charged ITS OWN Razorpay
# minimum. One unit of whatever the buyer is charged in, because every chargeable currency
# here is two-decimal (`fx_service.DEFAULT_RAZORPAY_CHECKOUT_CURRENCIES` lists twelve and
# excludes the zero- and three-decimal ones for exactly this kind of reason).
#
# STATED PLAINLY, BECAUSE IT IS A REAL ASYMMETRY: an international trial costs about eighty
# times what an Indian one does in absolute value. That is not arbitrage, it is the floor of
# the rails — there is no amount between "one cent" and "one dollar" that a card network will
# take. The alternative considered and rejected was denominating the whole subscription in INR
# so that ₹1 could be literal worldwide; that would have discarded the committed USD/EUR/GBP
# price points MC-01 established above and handed every foreign renewal to the card issuer's
# exchange rate plus a cross-border fee. A trial priced at the floor is the smaller
# distortion, and it is a one-off, where the other would have recurred forever.
#
# This is therefore the one figure in the billing system that is deliberately NOT a
# localisation of a base price. It is a gateway constraint wearing a price tag, and
# `trial_terms` reports `price_source: "gateway_minimum"` so that no surface can present it as
# a converted rupee price or group it with `"published"` / `"fx"`.
#
# WHY THE AUTO-DEBIT AMOUNT IS NOT THIS
# -------------------------------------
# The mandate debits the plan's own published price for the chosen interval, resolved through
# `FXService.localize_plan_price` like any other charge. The floor charge buys the ten days; it
# does not discount what follows. Every surface that shows the trial MUST also show the amount
# and the date of the first real debit — that pairing is a consumer-protection requirement, not
# a UI preference, and :meth:`SubscriptionEngine.trial_terms` returns both together so a caller
# cannot render one without the other.

#: Days of paid access the trial buys. Changing this changes `start_at` on every NEW
#: subscription; it does not move a mandate already registered at the gateway, because that
#: date belongs to the gateway once the subscription is authenticated.
TRIAL_DAYS = 10

#: Razorpay's documented floor for `amount`, in minor units, and so the default trial price.
#:
#: Razorpay publishes no per-currency minimum TABLE — the API documents a minimum of 100
#: subunits for `amount`, and `billing.RAZORPAY_MIN_AMOUNT_MINOR` has enforced exactly that
#: across every currency in this platform since before the trial existed. This constant is the
#: same number, named for the purpose it serves here.
TRIAL_PRICE_MINOR_DEFAULT = 100

#: Per-currency overrides, for a currency whose real floor turns out to be HIGHER than 100
#: subunits. Deliberately empty: an entry here is a claim about a gateway limit, and inventing
#: one would make the trial dearer than it needs to be in that currency for no evidenced reason.
#:
#: The failure mode if a floor IS higher and is not listed: Razorpay refuses the subscription and
#: `routers/billing.py` surfaces a 400 that names the computed amount and the currency, which is
#: the diagnostic needed to add the line. It fails loudly and charges nobody, which is the right
#: direction for a guess about somebody else's minimum.
TRIAL_PRICE_MINOR_OVERRIDES: Mapping[str, int] = {}

#: What `trial_terms` reports as the provenance of the trial charge. Deliberately not
#: `"published"` or `"fx"` — the two values `PricingService` already uses — because it is neither
#: a committed price point nor a conversion of one, and a surface that grouped it with either
#: would be making a claim the catalogue does not support.
TRIAL_PRICE_SOURCE = "gateway_minimum"


def trial_price_minor(currency: str) -> int:
    """The trial charge in ``currency``, in minor units. Never below the gateway floor.

    One unit of the currency in every case the platform can currently charge, because every
    chargeable currency is two-decimal and the floor is 100 subunits. ``max`` rather than a plain
    lookup so an override can only ever RAISE the amount to a real floor, never lower it below
    the one Razorpay documents — a sub-floor override would produce orders the gateway refuses,
    which is the one outcome this table exists to prevent.
    """
    code = str(currency or "").strip().upper()
    return max(TRIAL_PRICE_MINOR_DEFAULT, int(TRIAL_PRICE_MINOR_OVERRIDES.get(code, 0)))''',
    ),
    # ── PlanConfig.trial_eligible: derived, never a maintained list ──────────────────────
    (
        ENGINE,
        """    @property
    def published_currencies(self) -> Tuple[str, ...]:
        return tuple(sorted(self.pricing.keys()))""",
        '''    @property
    def published_currencies(self) -> Tuple[str, ...]:
        return tuple(sorted(self.pricing.keys()))

    @property
    def trial_eligible(self) -> bool:
        """Whether this plan can be sold as a :data:`TRIAL_DAYS`-day trial with autopay.

        DERIVED, NOT DECLARED, and that is deliberate. A hand-maintained list of eligible plan
        ids is a list somebody forgets to update when a plan is added, and the consequence of
        forgetting lands on a money path: a plan omitted from the list silently loses its trial
        (quiet revenue loss), and a plan wrongly included produces a Razorpay plan creation call
        with no amount to put in it (a 500 at checkout). Both are avoided by asking the two
        questions that actually decide it:

        * **Is there a price to debit on day 10?** A plan with no published base price has
          nothing for the mandate to charge. This excludes ``free`` — ₹0 — where a trial is a
          contradiction: there is nothing to try and nothing to debit.
        * **Is the price self-serve?** ``is_custom_priced`` marks the sales-led ``scale`` tier,
          which is quoted per agreement. No published figure exists, so no gateway plan can be
          built, and ``create_checkout_session`` already refuses it with
          ``PLAN_REQUIRES_SALES_CONTACT``. An Enterprise trial is a conversation, not a button.

        Everything in between — Trader, Pro Quant, Business, monthly and annual — is eligible,
        which is what "a demo on all plans" means for a ladder whose ends are ₹0 and "call us".
        """
        if self.is_custom_priced:
            return False
        return int(self.pricing.get(PRICE_BASE_CURRENCY, 0)) > 0''',
    ),
    # ── The two catalogue classmethods ───────────────────────────────────────────────────
    (
        ENGINE,
        '''    def next_plan(cls, plan_key: str) -> Optional[str]:
        """The next plan up the ladder, or ``None`` at the top."""
        config = cls.get_plan_config(plan_key)
        return config.upgrade_to if config else Plan.STARTER.value''',
        '''    def next_plan(cls, plan_key: str) -> Optional[str]:
        """The next plan up the ladder, or ``None`` at the top."""
        config = cls.get_plan_config(plan_key)
        return config.upgrade_to if config else Plan.STARTER.value

    # ══════════════════════════════════════════════════════════════════════
    # The trial (BILL-TRIAL-01)
    # ══════════════════════════════════════════════════════════════════════

    @classmethod
    def trial_eligible_plans(cls) -> List[str]:
        """Plan ids that can be sold as a trial, in ladder order.

        See :attr:`PlanConfig.trial_eligible` for the rule and why it is derived.
        """
        return [config.id for config in cls.get_all_plans() if config.trial_eligible]

    @classmethod
    def trial_terms(
        cls,
        plan_key: str,
        interval: str,
        charge_currency: str,
        renewal_amount_minor: Optional[int] = None,
    ) -> Optional[Dict[str, Any]]:
        """Everything a surface needs to state the trial offer honestly, or ``None``.

        ``None`` for a plan that cannot be trialled, so a caller that renders the return value
        cannot accidentally advertise a trial on ``free`` or on the sales-led tier.

        THE TRIAL CHARGE AND THE RENEWAL CHARGE ARE RETURNED TOGETHER, ON PURPOSE
        -----------------------------------------------------------------------
        ``trial_amount_minor`` is a floor charge; ``renewal_amount_minor`` is what the mandate
        debits on day :data:`TRIAL_DAYS`. Showing the first without the second is the dark
        pattern this whole payload is shaped to prevent — "₹1 for 10 days" with the ₹2,499 that
        follows left off the screen. They travel in one dict so a template cannot have one
        without the other being right there.

        ``renewal_amount_minor`` is passed IN rather than computed here because the authoritative
        figure comes from ``FXService.localize_plan_price``, which is async and consults an
        exchange rate for a currency the catalogue does not publish. This module holds the
        catalogue and no I/O. When it is omitted the published figure for ``charge_currency`` is
        used if the catalogue has one, and ``renewal_amount_minor`` is ``None`` if it does not —
        null rather than a guess, because a wrong auto-debit figure on screen is worse than a
        missing one.
        """
        config = cls.get_plan_config(plan_key)
        if not config or not config.trial_eligible:
            return None

        currency = str(charge_currency or PRICE_BASE_CURRENCY).strip().upper()
        cycle = "year" if str(interval or "month").strip().lower() == "year" else "month"
        published = config.pricing_annual if cycle == "year" else config.pricing

        renewal = renewal_amount_minor
        if renewal is None:
            candidate = published.get(currency)
            renewal = int(candidate) if candidate else None

        return {
            "trial_days": TRIAL_DAYS,
            "trial_amount_minor": trial_price_minor(currency),
            "trial_currency": currency,
            "trial_price_source": TRIAL_PRICE_SOURCE,
            # The two facts that must never be shown apart. See above.
            "renewal_amount_minor": renewal,
            "renewal_currency": currency,
            "renewal_interval": cycle,
            "plan": config.id,
            "plan_name": config.name,
            "tier": config.tier,
            # Autopay is the point: the mandate is registered during the trial's authentication
            # transaction and debits without further action. A surface that omits this is
            # describing a free trial, which this is not.
            "autopay": True,
            "cancellable_until_charge": True,
        }''',
    ),
    # ── billing_lifecycle: correct the two now-false sentences, and widen the imports ────
    (
        LIFECYCLE,
        """WHAT REMAINS IS WHAT HAS CALLERS: ``add_billing_period`` (``routers/billing.py``) and
``cancel_subscription`` (``routers/billing.py``). If a recurring gateway is added later,
build its renewal on ``add_billing_period`` and do not resurrect the function above.
\"\"\"

import logging
from datetime import datetime
from typing import Any, Dict, Optional""",
        '''WHAT REMAINS IS WHAT HAS CALLERS: ``add_billing_period`` (``routers/billing.py``) and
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
from typing import Any, Dict, Optional''',
    ),
    # ── The status vocabulary ────────────────────────────────────────────────────────────
    (
        LIFECYCLE,
        '''class SubscriptionStatus:
    """Subscription status constants.

    ``TRIAL`` and ``GRACE_PERIOD`` are retained as vocabulary but NOTHING WRITES THEM --
    the code that would have is gone (see the module docstring). They are kept rather than
    deleted because they are plain strings that other modules may compare against, and a
    missing attribute is a harder failure than an unused one. Do not read their presence as
    evidence that either state exists.
    """
    TRIAL = "trial"
    ACTIVE = "active"
    PAST_DUE = "past_due"
    CANCELLED = "cancelled"
    EXPIRED = "expired"
    GRACE_PERIOD = "grace_period"''',
        '''class SubscriptionStatus:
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
    GRACE_PERIOD = "grace_period"''',
    ),
    # ── trial_end / is_in_trial ──────────────────────────────────────────────────────────
    (
        LIFECYCLE,
        """        day = min(start.day, calendar.monthrange(year, month)[1])
        return start.replace(year=year, month=month, day=day)""",
        '''        day = min(start.day, calendar.monthrange(year, month)[1])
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
        return datetime.now(timezone.utc) <= end''',
    ),
    # ── cancel_subscription gains the opt-in mandate clear ───────────────────────────────
    (
        LIFECYCLE,
        '''    async def cancel_subscription(
        user_id: str,
        cancel_at_period_end: bool = True,
        supabase: Any = None,
    ) -> Dict[str, Any]:
        """
        Cancel subscription.
        If cancel_at_period_end is True, subscription remains active until billing date.
        If False, subscription is cancelled immediately.
        """
        try:''',
        '''    async def cancel_subscription(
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
        try:''',
    ),
    (
        LIFECYCLE,
        """                message = "Subscription cancelled immediately"
            
            resp = (
                supabase.table("profiles")""",
        """                message = "Subscription cancelled immediately"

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
                supabase.table("profiles")""",
    ),
]

MARKERS = {
    ENGINE: [
        "TRIAL_DAYS = 10",
        "TRIAL_PRICE_MINOR_DEFAULT",
        "def trial_price_minor",
        "def trial_eligible(self)",
        "def trial_eligible_plans",
        "def trial_terms",
    ],
    LIFECYCLE: [
        "def trial_end",
        "def is_in_trial",
        'TRIALING = "trialing"',
        'HALTED = "halted"',
        "clear_gateway_subscription",
        "from datetime import datetime, timedelta, timezone",
    ],
}
