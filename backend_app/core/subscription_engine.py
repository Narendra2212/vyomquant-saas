"""
core/subscription_engine.py — Centralized Subscription Capability Engine

THE ONE PLAN CATALOGUE
======================
This module is the single authoritative definition of the VyomQuant plan ladder: the
identifiers, the display names, the published prices, the per-plan capacity limits and the
feature set. Everything else in the platform — the entitlement dependencies, the billing
router, ``PricingService``, the marketplace gates, the ``/api/billing/plans`` and
``/api/billing/entitlements`` payloads the frontend renders — DERIVES from here. There is
deliberately no second copy of these numbers anywhere in the backend, and the frontend reads
them over the wire rather than restating them.

THE LADDER, AND WHY THE STORED IDENTIFIERS LOOK MISMATCHED
=========================================================
``profiles.subscription_tier`` is a live production column written by
``billing._apply_billing_entitlement`` with the raw checkout ``item_key``. Renaming a value in
that column would silently reassign paying customers, so the stored identifiers are kept
exactly as they are and the DISPLAY name is what moved:

    stored id       tier key        display name    published price
    ------------    ------------    ------------    ---------------
    free            FREE            Free            ₹0
    starter         TRADER          Trader          ₹499 / mo, ₹4,990 / yr
    pro             PRO_QUANT       Pro Quant       ₹999 / mo, ₹9,990 / yr
    enterprise      BUSINESS        Business        ₹2,499 / mo, ₹24,990 / yr
    scale           ENTERPRISE      Enterprise      custom

``enterprise`` is the id of the **Business** tier. That is not a typo. The historic
``enterprise`` plan was the ₹2,499 top tier, which is precisely the commercial position the new
Business tier occupies, so every existing ₹2,499 subscriber lands on Business with no migration
and no capacity loss (Business raises every one of that plan's limits). The genuinely new tier
is the custom-priced one, and it takes a NEW id, ``scale``.

The alternative — making ``enterprise`` mean the new custom tier and mapping the legacy value
forward — was rejected because ``migrate_plan_key`` resolves a live ``Plan`` value to itself
before consulting the alias table. A stored ``enterprise`` would then be ambiguous forever:
either a legacy ₹2,499 subscriber or a new custom account. Ambiguity on a billing column is not
an acceptable trade for a tidier name.

WHAT IS METERED AND WHAT IS COUNTED
===================================
Two different kinds of limit, enforced two different ways (see :mod:`core.usage_ledger`):

* **Counted** resources are point-in-time facts — how many strategies exist right now, how many
  exchange credentials are stored, how many models are active. These are counted from the
  persistence layer at check time. A counter would drift; the table cannot.
* **Metered** resources are monthly consumption — backtests, optimizations, ML training runs.
  These accumulate in a period-scoped ledger and are **never decremented**, which is what stops
  a user resetting their month by deleting the artefact they produced.

WHAT IS DELIBERATELY NOT METERED
================================
Historical data, tick data, standard market data, alerts, webhooks, basic analytics and
marketplace browsing carry no plan limit. Where a technical protection exists for them it stays
(rate limits, ``TenantQuota`` infrastructure ceilings); none of it is exposed as a commercial
gate. There are no team, workspace, RBAC or customer-API dimensions in this catalogue because
the product is single-user and has no customer API tier.
"""

import logging
import os
from dataclasses import dataclass, field
from datetime import datetime, timezone
from enum import Enum
from typing import Any, Dict, List, Mapping, Optional, Tuple

from backend_app.core.cache import redis_manager

logger = logging.getLogger("SubscriptionEngine")


class Plan(Enum):
    """Subscription plan identifiers, as stored in ``profiles.subscription_tier``.

    These strings are persisted production values and are also the ``item_key`` a checkout
    carries through the gateway and back on the webhook. Adding a member is safe; renaming or
    removing one is not. See the module docstring for why ``ENTERPRISE`` is the Business tier.
    """

    FREE = "free"
    STARTER = "starter"          # displayed as "Trader"
    PRO = "pro"                  # displayed as "Pro Quant"
    ENTERPRISE = "enterprise"    # displayed as "Business" — the historic ₹2,499 tier
    SCALE = "scale"              # displayed as "Enterprise" — custom, sales-led


class PlanTier(Enum):
    """The ladder key used in code, tests, entitlement errors and upgrade copy.

    Separate from :class:`Plan` so that the vocabulary a reviewer, a test and an API error use
    (``PRO_QUANT``, ``BUSINESS``) is not tied to the historic stored spelling (``pro``,
    ``enterprise``). One catalogue, indexed two ways — never two catalogues.
    """

    FREE = "FREE"
    TRADER = "TRADER"
    PRO_QUANT = "PRO_QUANT"
    BUSINESS = "BUSINESS"
    ENTERPRISE = "ENTERPRISE"


class Feature(Enum):
    """Capability flags gated by plan.

    ``UNLIMITED_BACKTESTING`` / ``UNLIMITED_BUILDER`` are retained as DEPRECATED aliases only.
    Backtesting is metered now, so "unlimited" was a false claim; the honest flags are
    :attr:`BACKTESTING` and :attr:`STRATEGY_BUILDER`. ``_FEATURE_ALIASES`` keeps any existing
    caller that asks for the old spelling answering correctly.
    """

    # ── Core, every plan ────────────────────────────────────────────────
    STRATEGY_BUILDER = "strategy_builder"
    BACKTESTING = "backtesting"
    PAPER_TRADING = "paper_trading"
    MARKETPLACE_BROWSE = "marketplace_browse"
    BASIC_ANALYTICS = "basic_analytics"
    HISTORICAL_DATA = "historical_data"
    TICK_DATA = "tick_data"
    ALERTS = "alerts"

    # ── Trader and above ────────────────────────────────────────────────
    LIVE_TRADING = "live_trading"
    MULTI_EXCHANGE = "multi_exchange"
    ADVANCED_BACKTESTING = "advanced_backtesting"
    ADVANCED_RISK = "advanced_risk"
    EXECUTION_MONITORING = "execution_monitoring"
    ADVANCED_ANALYTICS = "advanced_analytics"
    OPTIMIZATION = "optimization"
    MARKETPLACE_SUBSCRIBE = "marketplace_subscribe"

    # ── Pro Quant and above ─────────────────────────────────────────────
    ADVANCED_BUILDER = "advanced_builder"
    ML_TRAINING = "ml_training"
    ML_NODES = "ml_nodes"
    PORTFOLIO_RISK = "portfolio_risk"
    STRATEGY_COMPARISON = "strategy_comparison"
    STRATEGY_VERSIONING = "strategy_versioning"
    MARKETPLACE_PUBLISH = "marketplace_publish"
    CREATOR_REVENUE = "creator_revenue"
    PRIORITY_SUPPORT = "priority_support"

    # ── Business and above ──────────────────────────────────────────────
    ADVANCED_PORTFOLIO_RISK = "advanced_portfolio_risk"
    OPERATIONAL_MONITORING = "operational_monitoring"
    AUDIT_HISTORY = "audit_history"
    DEDICATED_EXECUTION = "dedicated_execution"

    # ── DEPRECATED aliases. Resolved via _FEATURE_ALIASES, never listed on a plan. ──
    MARKETPLACE_ACCESS = "marketplace_access"          # → marketplace_browse
    UNLIMITED_BACKTESTING = "unlimited_backtesting"    # → backtesting
    UNLIMITED_BUILDER = "unlimited_builder"            # → strategy_builder
    API_ACCESS = "api_access"                          # not a pricing dimension; see below


#: Deprecated feature spelling → the flag that actually carries the capability.
#:
#: ``marketplace_access`` used to mean "may transact in the marketplace" and was withheld from
#: Free and Trader, which under the new rules would wrongly block browsing. It now resolves to
#: ``marketplace_browse`` (every plan), and the transacting capabilities have their own flags:
#: ``marketplace_subscribe`` and ``marketplace_publish``.
#:
#: ``api_access`` is NOT in this map. The product has no customer-facing API tier, so it is not
#: a pricing dimension and no plan grants it; a caller asking for it gets a truthful ``False``
#: rather than an alias to something else.
_FEATURE_ALIASES: Dict[str, str] = {
    Feature.MARKETPLACE_ACCESS.value: Feature.MARKETPLACE_BROWSE.value,
    Feature.UNLIMITED_BACKTESTING.value: Feature.BACKTESTING.value,
    Feature.UNLIMITED_BUILDER.value: Feature.STRATEGY_BUILDER.value,
}


class Resource(Enum):
    """Metered and counted resource keys.

    ``STRATEGIES``, ``BOTS``, ``ML_TRAININGS`` and ``MARKETPLACE_PUBLISHED`` keep their historic
    spellings because live Redis keys, the ``/api/billing/entitlements`` payload and the billing
    page's tiles are all keyed on them.
    """

    # Point-in-time counts (counted from the persistence layer)
    STRATEGIES = "strategies"                                 # active, non-archived strategies
    PAPER_STRATEGIES = "paper_strategies"                     # paper deployments
    BOTS = "bots"                                             # live deployments
    EXCHANGE_CONNECTIONS = "exchange_connections"
    TRADING_ACCOUNTS = "trading_accounts"
    CUSTOM_INDICATORS = "custom_indicators"
    STRATEGY_VERSIONS = "strategy_versions"                   # scoped PER STRATEGY
    ML_MODELS = "ml_models"                                   # active models
    MARKETPLACE_SUBSCRIPTIONS = "marketplace_subscriptions"
    MARKETPLACE_PUBLISHED = "marketplace_published"           # marketplace listings

    # Monthly meters (accumulate in the usage ledger, never decremented)
    BACKTESTS = "backtests"
    OPTIMIZATIONS = "optimizations"
    ML_TRAININGS = "ml_trainings"


#: Resources whose limit is consumption over a calendar month. Never decremented, so deleting
#: the artefact a run produced does not hand the month back.
METERED_RESOURCES: Tuple[str, ...] = (
    Resource.BACKTESTS.value,
    Resource.OPTIMIZATIONS.value,
    Resource.ML_TRAININGS.value,
)

#: Resources whose limit is a point-in-time count, counted from the persistence layer.
COUNTED_RESOURCES: Tuple[str, ...] = (
    Resource.STRATEGIES.value,
    Resource.PAPER_STRATEGIES.value,
    Resource.BOTS.value,
    Resource.EXCHANGE_CONNECTIONS.value,
    Resource.TRADING_ACCOUNTS.value,
    Resource.CUSTOM_INDICATORS.value,
    Resource.STRATEGY_VERSIONS.value,
    Resource.ML_MODELS.value,
    Resource.MARKETPLACE_SUBSCRIPTIONS.value,
    Resource.MARKETPLACE_PUBLISHED.value,
)

#: ``STRATEGY_VERSIONS`` is a per-strategy limit, not a per-account one: "3 versions per
#: strategy". Recorded here so a caller cannot accidentally treat it as an account total.
PER_PARENT_RESOURCES: Tuple[str, ...] = (Resource.STRATEGY_VERSIONS.value,)

#: The sentinel for "no fixed catalogue limit — set per contract". Used ONLY by the custom
#: ``scale`` tier, whose real numbers arrive from ``profiles.plan_limit_overrides``. It is not a
#: promise of unlimited capacity and is never rendered as "Unlimited": the UI renders "Custom".
CUSTOM_LIMIT = -1

#: The currency the plan price list is PUBLISHED in. Every other currency is a conversion of it.
#:
#: WHY THERE IS EXACTLY ONE
#: ------------------------
#: The catalogue used to carry two independent columns, ``INR`` and ``USD``, with no declared
#: relationship between them: ₹499 and $5.00 for the same plan. Nothing reconciled the two, and at
#: the prevailing rate ₹499 is about $5.20 — so they were **different value points, roughly 4%
#: apart**, and which one a customer got depended on their currency.
#:
#: It was worse than an inconsistency between two currencies, because every currency the catalogue
#: did NOT publish was converted from the USD column. A visitor in Germany was quoted €4.41, the
#: dollar value point, while the pricing page advertised ₹499, the rupee one. Two price lists meant
#: the published price and the charged price were different commitments wearing the same label.
#:
#: So the published list is the rupee one — ₹0 / 499 / 999 / 2,499 — and every other currency is a
#: localisation of it (``FXService.localize_plan_price``). One value point, expressed in whatever
#: currency the visitor reads.
#:
#: WHAT THIS COSTS, STATED PLAINLY
#: -------------------------------
#: A non-base currency now FOLLOWS THE EXCHANGE RATE. A US visitor sees about $5.20 rather than a
#: flat $5.00, and that figure moves with the rate. Each plan's payload carries
#: ``price_source: "fx"`` for exactly this reason, so a surface can say the figure is a conversion
#: rather than present it as a fixed price.
#:
#: Publishing a committed price point in another currency is a ONE-LINE change and the machinery
#: already honours it: adding ``"USD": 599`` to a plan's ``pricing`` makes that figure authoritative
#: and charged verbatim, reported as ``price_source: "published"``. That is a commercial decision
#: about what the dollar price should BE, so it is left to be made deliberately rather than
#: inherited from a column nobody reconciled.
#:
#: Existing subscriptions are unaffected either way: a Stripe checkout builds ``price_data`` inline
#: per session, so a live subscription keeps the amount it was created with.
#:
#: MC-01 (owner decision 2026-11-21): THAT COMMERCIAL DECISION HAS NOW BEEN MADE. Each paid plan
#: publishes fixed USD, EUR and GBP price points beside the rupee list, charged verbatim
#: (``price_source: "published"``). Annual is ten times monthly in every currency, as in INR.
#: Every other chargeable currency is converted live FROM THE USD PRICE (``FXService``), so the
#: international value point is the dollar one, and India keeps the rupee one.
PUBLISHED_FOREIGN_CURRENCIES = ("USD", "EUR", "GBP")

#: The ML strategy add-on, one-time. INR is the original ₹299; the others are MC-01's fixed points.
ML_ADDON_PRICE_MINOR = {"INR": 29900, "USD": 400, "EUR": 400, "GBP": 300}
PRICE_BASE_CURRENCY = "INR"

#: The creator's share of a marketplace subscription payment, in whole percent. The authoritative
#: arithmetic lives in :func:`backend_app.backend.marketplace.money.split_ninety_ten`, which
#: computes the platform fee as the integer RESIDUAL so the two always sum to the amount. This
#: constant exists so the catalogue can state the share a plan earns; it is asserted equal to
#: ``money.OWNER_SHARE_PERCENT`` by the test suite rather than duplicated as a second source.
CREATOR_REVENUE_SHARE_PERCENT = 90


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
    return max(TRIAL_PRICE_MINOR_DEFAULT, int(TRIAL_PRICE_MINOR_OVERRIDES.get(code, 0)))


@dataclass(frozen=True)
class PlanPrice:
    """A published price for one billing interval, in minor units per currency.

    ``{"USD": 500, "INR": 49900}`` is $5.00 and ₹499.00. Both are PUBLISHED prices, not
    conversions of one another: the INR figure is the committed rupee price list and is charged
    verbatim rather than FX-derived. ``PricingService`` converts only for currencies that have
    no published figure here.
    """

    minor: Mapping[str, int]

    def get(self, currency: str, default: int = 0) -> int:
        return int(self.minor.get(currency.upper(), default))

    def has(self, currency: str) -> bool:
        return currency.upper() in self.minor


@dataclass
class PlanConfig:
    """One plan, whole.

    ``quotas`` / ``features`` / ``pricing`` keep their original names and types so every existing
    reader (``PricingService.get_localized_plans``, the entitlements endpoint, the billing page's
    tiles) keeps working unchanged. Everything else is additive.
    """

    id: str
    name: str
    description: str
    features: List[str]
    quotas: Dict[str, int]
    pricing: Dict[str, int]                     # monthly, minor units. Unchanged shape.

    # ── Additive: the ladder, the copy and the commercial terms ──────────
    tier: str = PlanTier.FREE.value
    journey: str = ""                           # "Explore" / "Automate" / "Quantify" / …
    tagline: str = ""
    badge: Optional[str] = None                 # e.g. "MOST POPULAR"
    cta_label: str = ""
    cta_secondary: Optional[str] = None
    pricing_annual: Dict[str, int] = field(default_factory=dict)
    is_custom_priced: bool = False
    creator_revenue_share_percent: int = 0
    rank: int = 0                               # ladder order, for upgrade/downgrade comparison
    upgrade_to: Optional[str] = None            # next plan id, or None at the top

    # Kept for symmetry with the published price list: the currencies whose figures are
    # committed rather than converted.
    @property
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
        return int(self.pricing.get(PRICE_BASE_CURRENCY, 0)) > 0


@dataclass
class UserEntitlements:
    """A user's resolved entitlement state. Original four fields preserved; four added.

    ``usage_unavailable`` maps a resource to the REASON its figure is missing. It exists because
    the billing page renders a usage bar from ``usage``, and an absent figure reported as ``0``
    is a claim the backend cannot support — ``0 / 10`` and "this could not be read" look identical
    to a trader and mean opposite things.
    """

    plan: str
    features: List[str]
    quotas: Dict[str, int]
    usage: Dict[str, int]
    tier: str = PlanTier.FREE.value
    display_name: str = ""
    over_capacity: Dict[str, Dict[str, int]] = field(default_factory=dict)
    usage_unavailable: Dict[str, str] = field(default_factory=dict)


# ══════════════════════════════════════════════════════════════════════════
# The usage period
# ══════════════════════════════════════════════════════════════════════════

#: The timezone whose calendar month defines a usage period. UTC by default so the boundary is
#: deterministic and does not move with a server's locale. An operator may set
#: ``PLAN_USAGE_TIMEZONE`` (e.g. ``Asia/Kolkata``) to align the reset with a local billing day.
_USAGE_TZ_NAME = os.getenv("PLAN_USAGE_TIMEZONE", "UTC")


def _usage_tzinfo():
    if _USAGE_TZ_NAME.upper() == "UTC":
        return timezone.utc
    try:
        from zoneinfo import ZoneInfo

        return ZoneInfo(_USAGE_TZ_NAME)
    except Exception as exc:  # pragma: no cover - configuration error path
        logger.error(
            "PLAN_USAGE_TIMEZONE=%r could not be resolved (%s); falling back to UTC so the "
            "usage period boundary stays deterministic.",
            _USAGE_TZ_NAME,
            exc,
        )
        return timezone.utc


def usage_period(moment: Optional[datetime] = None) -> str:
    """The ``YYYY-MM`` usage period a moment belongs to.

    One string, computed in one place, so every writer and every reader of the ledger agrees on
    where the month boundary is. A naive ``datetime`` is interpreted as UTC rather than as local
    time, because a naive local timestamp is the classic way two callers end up disagreeing
    about which month a run belongs to.
    """
    now = moment or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    local = now.astimezone(_usage_tzinfo())
    return f"{local.year:04d}-{local.month:02d}"


class SubscriptionEngine:
    """Centralized subscription capability engine."""

    # ══════════════════════════════════════════════════════════════════════
    # THE CATALOGUE
    # ══════════════════════════════════════════════════════════════════════
    _PLANS: Dict[str, PlanConfig] = {
        Plan.FREE.value: PlanConfig(
            id=Plan.FREE.value,
            name="Free",
            description=(
                "Build your first strategy, backtest your ideas and experience the VyomQuant "
                "workflow without paying."
            ),
            tier=PlanTier.FREE.value,
            journey="Explore",
            tagline="Build before you commit.",
            cta_label="Start Free",
            rank=0,
            upgrade_to=Plan.STARTER.value,
            features=[
                Feature.STRATEGY_BUILDER.value,
                Feature.BACKTESTING.value,
                Feature.PAPER_TRADING.value,
                Feature.BASIC_ANALYTICS.value,
                Feature.HISTORICAL_DATA.value,
                Feature.TICK_DATA.value,
                Feature.ALERTS.value,
                Feature.MARKETPLACE_BROWSE.value,
            ],
            quotas={
                Resource.STRATEGIES.value: 1,
                Resource.PAPER_STRATEGIES.value: 1,
                Resource.BOTS.value: 0,
                Resource.EXCHANGE_CONNECTIONS.value: 1,
                Resource.TRADING_ACCOUNTS.value: 1,
                Resource.BACKTESTS.value: 10,
                Resource.CUSTOM_INDICATORS.value: 3,
                Resource.STRATEGY_VERSIONS.value: 3,
                Resource.ML_MODELS.value: 0,
                Resource.ML_TRAININGS.value: 0,
                Resource.OPTIMIZATIONS.value: 0,
                Resource.MARKETPLACE_SUBSCRIPTIONS.value: 0,
                Resource.MARKETPLACE_PUBLISHED.value: 0,
            },
            # Free is free in every currency, and no exchange rate is consulted for it.
            pricing={"INR": 0},
            pricing_annual={"INR": 0},
        ),
        Plan.STARTER.value: PlanConfig(
            id=Plan.STARTER.value,
            name="Trader",
            description=(
                "For traders who have moved beyond experimentation and want to automate their "
                "own strategies."
            ),
            tier=PlanTier.TRADER.value,
            journey="Automate",
            tagline="Turn your strategies into automated systems.",
            cta_label="Start Automating",
            rank=1,
            upgrade_to=Plan.PRO.value,
            features=[
                Feature.STRATEGY_BUILDER.value,
                Feature.BACKTESTING.value,
                Feature.PAPER_TRADING.value,
                Feature.BASIC_ANALYTICS.value,
                Feature.HISTORICAL_DATA.value,
                Feature.TICK_DATA.value,
                Feature.ALERTS.value,
                Feature.MARKETPLACE_BROWSE.value,
                Feature.LIVE_TRADING.value,
                Feature.MULTI_EXCHANGE.value,
                Feature.ADVANCED_BACKTESTING.value,
                Feature.ADVANCED_RISK.value,
                Feature.EXECUTION_MONITORING.value,
                Feature.ADVANCED_ANALYTICS.value,
                Feature.OPTIMIZATION.value,
                Feature.MARKETPLACE_SUBSCRIBE.value,
            ],
            # PRICING-MARGIN-01 (2026-11-24): running bots, optimizations and ML trainings on every
            # paid plan are sized so the WORST-CASE user still leaves 50% margin after GST, the
            # payment gateway, AWS and fixed costs. Model: scripts/unit_economics.py; enforced by
            # tests/test_pricing_margin01_every_plan_keeps_half.py.
            quotas={
                Resource.STRATEGIES.value: 3,
                Resource.PAPER_STRATEGIES.value: 1,
                Resource.BOTS.value: 1,
                Resource.EXCHANGE_CONNECTIONS.value: 2,
                Resource.TRADING_ACCOUNTS.value: 1,
                Resource.BACKTESTS.value: 100,
                Resource.CUSTOM_INDICATORS.value: 10,
                Resource.STRATEGY_VERSIONS.value: 10,
                Resource.ML_MODELS.value: 0,
                Resource.ML_TRAININGS.value: 0,
                Resource.OPTIMIZATIONS.value: 3,
                Resource.MARKETPLACE_SUBSCRIPTIONS.value: 3,
                Resource.MARKETPLACE_PUBLISHED.value: 0,
            },
            # ₹499 / month, ₹4,990 / year. MC-01: fixed USD/EUR/GBP price points (owner
            # decision 2026-11-21); see the MC-01 note above PUBLISHED_FOREIGN_CURRENCIES.
            pricing={"INR": 49900, "USD": 600, "EUR": 600, "GBP": 500},
            pricing_annual={"INR": 499000, "USD": 6000, "EUR": 6000, "GBP": 5000},
        ),
        Plan.PRO.value: PlanConfig(
            id=Plan.PRO.value,
            name="Pro Quant",
            description=(
                "For serious traders who want advanced quantitative capabilities and access to "
                "the VyomQuant Strategy Creator economy."
            ),
            tier=PlanTier.PRO_QUANT.value,
            journey="Quantify",
            tagline="Build. Optimize. Publish. Earn.",
            badge="MOST POPULAR",
            cta_label="Start Pro Quant",
            cta_secondary="Build it. Publish it. Earn from it.",
            rank=2,
            upgrade_to=Plan.ENTERPRISE.value,
            creator_revenue_share_percent=CREATOR_REVENUE_SHARE_PERCENT,
            features=[
                Feature.STRATEGY_BUILDER.value,
                Feature.BACKTESTING.value,
                Feature.PAPER_TRADING.value,
                Feature.BASIC_ANALYTICS.value,
                Feature.HISTORICAL_DATA.value,
                Feature.TICK_DATA.value,
                Feature.ALERTS.value,
                Feature.MARKETPLACE_BROWSE.value,
                Feature.LIVE_TRADING.value,
                Feature.MULTI_EXCHANGE.value,
                Feature.ADVANCED_BACKTESTING.value,
                Feature.ADVANCED_RISK.value,
                Feature.EXECUTION_MONITORING.value,
                Feature.ADVANCED_ANALYTICS.value,
                Feature.OPTIMIZATION.value,
                Feature.MARKETPLACE_SUBSCRIBE.value,
                Feature.ADVANCED_BUILDER.value,
                Feature.ML_TRAINING.value,
                Feature.ML_NODES.value,
                Feature.PORTFOLIO_RISK.value,
                Feature.STRATEGY_COMPARISON.value,
                Feature.STRATEGY_VERSIONING.value,
                Feature.MARKETPLACE_PUBLISH.value,
                Feature.CREATOR_REVENUE.value,
                Feature.PRIORITY_SUPPORT.value,
            ],
            quotas={
                Resource.STRATEGIES.value: 10,
                Resource.PAPER_STRATEGIES.value: 2,
                Resource.BOTS.value: 3,
                Resource.EXCHANGE_CONNECTIONS.value: 5,
                Resource.TRADING_ACCOUNTS.value: 3,
                Resource.BACKTESTS.value: 300,
                Resource.CUSTOM_INDICATORS.value: 30,
                Resource.STRATEGY_VERSIONS.value: 25,
                Resource.ML_MODELS.value: 3,
                Resource.ML_TRAININGS.value: 6,
                Resource.OPTIMIZATIONS.value: 20,
                Resource.MARKETPLACE_SUBSCRIPTIONS.value: 10,
                Resource.MARKETPLACE_PUBLISHED.value: 5,
            },
            # ₹999 / month, ₹9,990 / year.
            pricing={"INR": 99900, "USD": 1200, "EUR": 1100, "GBP": 1000},
            pricing_annual={"INR": 999000, "USD": 12000, "EUR": 11000, "GBP": 10000},
        ),
        Plan.ENTERPRISE.value: PlanConfig(
            # NOTE: id "enterprise" is the BUSINESS tier. See the module docstring.
            id=Plan.ENTERPRISE.value,
            name="Business",
            description=(
                "For advanced traders and professional operators who need substantially more "
                "strategy, account and quantitative capacity."
            ),
            tier=PlanTier.BUSINESS.value,
            journey="Operate",
            tagline="Run a larger systematic trading operation.",
            cta_label="Scale to Business",
            cta_secondary="More strategies. More capacity. More opportunity.",
            rank=3,
            upgrade_to=Plan.SCALE.value,
            creator_revenue_share_percent=CREATOR_REVENUE_SHARE_PERCENT,
            features=[
                Feature.STRATEGY_BUILDER.value,
                Feature.BACKTESTING.value,
                Feature.PAPER_TRADING.value,
                Feature.BASIC_ANALYTICS.value,
                Feature.HISTORICAL_DATA.value,
                Feature.TICK_DATA.value,
                Feature.ALERTS.value,
                Feature.MARKETPLACE_BROWSE.value,
                Feature.LIVE_TRADING.value,
                Feature.MULTI_EXCHANGE.value,
                Feature.ADVANCED_BACKTESTING.value,
                Feature.ADVANCED_RISK.value,
                Feature.EXECUTION_MONITORING.value,
                Feature.ADVANCED_ANALYTICS.value,
                Feature.OPTIMIZATION.value,
                Feature.MARKETPLACE_SUBSCRIBE.value,
                Feature.ADVANCED_BUILDER.value,
                Feature.ML_TRAINING.value,
                Feature.ML_NODES.value,
                Feature.PORTFOLIO_RISK.value,
                Feature.STRATEGY_COMPARISON.value,
                Feature.STRATEGY_VERSIONING.value,
                Feature.MARKETPLACE_PUBLISH.value,
                Feature.CREATOR_REVENUE.value,
                Feature.PRIORITY_SUPPORT.value,
                Feature.ADVANCED_PORTFOLIO_RISK.value,
                Feature.OPERATIONAL_MONITORING.value,
                Feature.AUDIT_HISTORY.value,
                Feature.DEDICATED_EXECUTION.value,
            ],
            quotas={
                Resource.STRATEGIES.value: 25,
                Resource.PAPER_STRATEGIES.value: 5,
                Resource.BOTS.value: 10,
                Resource.EXCHANGE_CONNECTIONS.value: 8,
                Resource.TRADING_ACCOUNTS.value: 5,
                Resource.BACKTESTS.value: 1000,
                Resource.CUSTOM_INDICATORS.value: 75,
                Resource.STRATEGY_VERSIONS.value: 50,
                Resource.ML_MODELS.value: 10,
                Resource.ML_TRAININGS.value: 10,
                Resource.OPTIMIZATIONS.value: 20,
                Resource.MARKETPLACE_SUBSCRIPTIONS.value: 25,
                Resource.MARKETPLACE_PUBLISHED.value: 15,
            },
            # ₹2,499 / month, ₹24,990 / year.
            pricing={"INR": 249900, "USD": 3000, "EUR": 2800, "GBP": 2400},
            pricing_annual={"INR": 2499000, "USD": 30000, "EUR": 28000, "GBP": 24000},
        ),
        Plan.SCALE.value: PlanConfig(
            id=Plan.SCALE.value,
            name="Enterprise",
            description=(
                "Custom capacity, deployment and support arranged around an existing trading "
                "operation."
            ),
            tier=PlanTier.ENTERPRISE.value,
            journey="Scale",
            tagline="Infrastructure built around your operation.",
            cta_label="Talk to Sales",
            rank=4,
            upgrade_to=None,
            is_custom_priced=True,
            creator_revenue_share_percent=CREATOR_REVENUE_SHARE_PERCENT,
            features=[
                # Every Business capability. Nothing beyond it is claimed here: an Enterprise
                # agreement raises CAPACITY and adds deployment/support terms, and this list is
                # rendered on a public pricing page, so it may not advertise a capability that
                # is not implemented.
                Feature.STRATEGY_BUILDER.value,
                Feature.BACKTESTING.value,
                Feature.PAPER_TRADING.value,
                Feature.BASIC_ANALYTICS.value,
                Feature.HISTORICAL_DATA.value,
                Feature.TICK_DATA.value,
                Feature.ALERTS.value,
                Feature.MARKETPLACE_BROWSE.value,
                Feature.LIVE_TRADING.value,
                Feature.MULTI_EXCHANGE.value,
                Feature.ADVANCED_BACKTESTING.value,
                Feature.ADVANCED_RISK.value,
                Feature.EXECUTION_MONITORING.value,
                Feature.ADVANCED_ANALYTICS.value,
                Feature.OPTIMIZATION.value,
                Feature.MARKETPLACE_SUBSCRIBE.value,
                Feature.ADVANCED_BUILDER.value,
                Feature.ML_TRAINING.value,
                Feature.ML_NODES.value,
                Feature.PORTFOLIO_RISK.value,
                Feature.STRATEGY_COMPARISON.value,
                Feature.STRATEGY_VERSIONING.value,
                Feature.MARKETPLACE_PUBLISH.value,
                Feature.CREATOR_REVENUE.value,
                Feature.PRIORITY_SUPPORT.value,
                Feature.ADVANCED_PORTFOLIO_RISK.value,
                Feature.OPERATIONAL_MONITORING.value,
                Feature.AUDIT_HISTORY.value,
                Feature.DEDICATED_EXECUTION.value,
            ],
            # CUSTOM_LIMIT means "set per contract", resolved from
            # profiles.plan_limit_overrides by get_effective_quotas(). It is NOT unlimited: an
            # Enterprise account with no override recorded falls back to the Business figure
            # (see _SCALE_FALLBACK_PLAN) rather than to infinity, so an unprovisioned contract
            # cannot become an uncapped one.
            quotas={resource.value: CUSTOM_LIMIT for resource in Resource},
            pricing={},            # no published price — quoted, not listed
            pricing_annual={},
        ),
    }

    #: Where a ``scale`` quota falls back when no per-account override is recorded. Business is
    #: the floor an Enterprise agreement starts from, so an unprovisioned account behaves as a
    #: Business account rather than as an uncapped one.
    _SCALE_FALLBACK_PLAN = Plan.ENTERPRISE.value

    # ── Legacy plan key mapping (old -> canonical) ────────────────────────
    #
    # Every historic value that may sit in profiles.subscription_tier or arrive as a checkout
    # item_key. `enterprise` is ABSENT on purpose: it is a live Plan value and
    # migrate_plan_key resolves those to themselves, which is exactly the behaviour the
    # Business tier needs.
    _PLAN_MIGRATION: Dict[str, str] = {
        "free": Plan.FREE.value,
        "sandbox": Plan.FREE.value,
        "starter": Plan.STARTER.value,
        "starter_499": Plan.STARTER.value,
        "trader": Plan.STARTER.value,
        "basic": Plan.STARTER.value,
        "BASIC": Plan.STARTER.value,
        "pro": Plan.PRO.value,
        "pro_999": Plan.PRO.value,
        "pro_quant": Plan.PRO.value,
        "professional": Plan.PRO.value,
        "PROFESSIONAL": Plan.PRO.value,
        "ml_addon": Plan.PRO.value,
        # The ₹2,499 historic top tier, under all of its past spellings, is the Business tier.
        "elite": Plan.ENTERPRISE.value,
        "elite_1999": Plan.ENTERPRISE.value,
        "business": Plan.ENTERPRISE.value,
        "institutional": Plan.ENTERPRISE.value,
        "INSTITUTIONAL": Plan.ENTERPRISE.value,
        "ENTERPRISE": Plan.ENTERPRISE.value,
        "enterprise": Plan.ENTERPRISE.value,
        # The new custom tier.
        "scale": Plan.SCALE.value,
        "enterprise_custom": Plan.SCALE.value,
    }

    # ══════════════════════════════════════════════════════════════════════
    # Identity and lookup
    # ══════════════════════════════════════════════════════════════════════

    @classmethod
    def migrate_plan_key(cls, old_key: str) -> str:
        """Normalise any historic or current plan spelling to a canonical :class:`Plan` value."""
        if not old_key:
            return Plan.FREE.value
        k = str(old_key).strip().lower()
        if k in [p.value for p in Plan]:
            return k
        return cls._PLAN_MIGRATION.get(old_key, cls._PLAN_MIGRATION.get(k, Plan.FREE.value))

    @classmethod
    def get_plan_config(cls, plan_key: str) -> Optional[PlanConfig]:
        """The plan's configuration, after normalising the key."""
        plan_key = cls.migrate_plan_key(plan_key)
        return cls._PLANS.get(plan_key)

    @classmethod
    def get_all_plans(cls) -> List[PlanConfig]:
        """Every plan, in ladder order."""
        return sorted(cls._PLANS.values(), key=lambda p: p.rank)

    @classmethod
    def plan_id_for_tier(cls, tier: str) -> Optional[str]:
        """``"PRO_QUANT"`` → ``"pro"``. The one place the two vocabularies meet."""
        wanted = str(tier or "").strip().upper()
        for config in cls._PLANS.values():
            if config.tier == wanted:
                return config.id
        return None

    @classmethod
    def tier_for_plan_id(cls, plan_key: str) -> str:
        """``"pro"`` → ``"PRO_QUANT"``. Falls back to ``FREE`` for an unknown id."""
        config = cls.get_plan_config(plan_key)
        return config.tier if config else PlanTier.FREE.value

    @classmethod
    def display_name(cls, plan_key: str) -> str:
        """The name a trader sees. ``"enterprise"`` → ``"Business"``."""
        config = cls.get_plan_config(plan_key)
        return config.name if config else "Free"

    @classmethod
    def plan_rank(cls, plan_key: str) -> int:
        config = cls.get_plan_config(plan_key)
        return config.rank if config else 0

    @classmethod
    def is_at_least(cls, plan_key: str, minimum_plan_key: str) -> bool:
        """Ladder comparison. ``is_at_least("pro", "starter")`` is ``True``."""
        return cls.plan_rank(plan_key) >= cls.plan_rank(minimum_plan_key)

    @classmethod
    def minimum_plan_for_feature(cls, feature: str) -> Optional[str]:
        """The cheapest plan id that grants ``feature``, or ``None`` if no plan does."""
        resolved = _FEATURE_ALIASES.get(feature, feature)
        for config in cls.get_all_plans():
            if resolved in config.features:
                return config.id
        return None

    @classmethod
    def minimum_plan_for_quota(cls, resource: str, required: int = 1) -> Optional[str]:
        """The cheapest plan id whose ``resource`` limit admits ``required`` units."""
        for config in cls.get_all_plans():
            limit = config.quotas.get(resource, 0)
            if limit == CUSTOM_LIMIT or limit >= required:
                return config.id
        return None

    @classmethod
    def next_plan(cls, plan_key: str) -> Optional[str]:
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
        }

    # ══════════════════════════════════════════════════════════════════════
    # Features
    # ══════════════════════════════════════════════════════════════════════

    @classmethod
    def has_feature(cls, plan_key: str, feature: str) -> bool:
        """Whether a plan grants a capability. Resolves deprecated feature spellings."""
        config = cls.get_plan_config(plan_key)
        if not config:
            return False
        resolved = _FEATURE_ALIASES.get(feature, feature)
        return resolved in config.features

    @classmethod
    async def check_feature_entitlement(cls, user_id: str, plan_key: str, feature: str) -> bool:
        """Whether ``user_id`` on ``plan_key`` may use ``feature``."""
        config = cls.get_plan_config(plan_key)
        if not config:
            logger.warning("Unknown plan key: %s for user %s", plan_key, user_id)
            return False

        resolved = _FEATURE_ALIASES.get(feature, feature)
        if resolved not in config.features:
            logger.info(
                "Feature %s not available on plan %s for user %s", resolved, plan_key, user_id
            )
            return False
        return True

    # ══════════════════════════════════════════════════════════════════════
    # Quotas
    # ══════════════════════════════════════════════════════════════════════

    @classmethod
    def get_quota_limit(cls, plan_key: str, resource: str) -> int:
        """The catalogue limit for ``resource`` on ``plan_key``, before any account override."""
        config = cls.get_plan_config(plan_key)
        if not config:
            return 0
        limit = config.quotas.get(resource, 0)
        if limit == CUSTOM_LIMIT and config.id == Plan.SCALE.value:
            fallback = cls._PLANS[cls._SCALE_FALLBACK_PLAN]
            return fallback.quotas.get(resource, 0)
        return limit

    @classmethod
    def get_effective_quotas(
        cls,
        plan_key: str,
        overrides: Optional[Mapping[str, Any]] = None,
    ) -> Dict[str, int]:
        """Catalogue quotas with any per-account contractual override applied.

        Overrides exist for the custom ``scale`` tier, whose capacity is negotiated rather than
        listed. They are read from ``profiles.plan_limit_overrides`` and are **only honoured
        upward**: an override may raise a limit for a contracted account, never lower it below
        the plan it is paying for. A lower value would be a silent, invisible downgrade of a
        paying customer, which is not something a JSONB column should be able to do.
        """
        config = cls.get_plan_config(plan_key)
        if not config:
            config = cls._PLANS[Plan.FREE.value]

        resolved: Dict[str, int] = {}
        for resource in Resource:
            resolved[resource.value] = cls.get_quota_limit(config.id, resource.value)

        if not overrides or not isinstance(overrides, Mapping):
            return resolved

        for key, raw in overrides.items():
            if key not in resolved:
                continue
            try:
                candidate = int(raw)
            except (TypeError, ValueError):
                logger.warning(
                    "Ignoring non-integer plan_limit_override %s=%r on plan %s",
                    key,
                    raw,
                    config.id,
                )
                continue
            if candidate > resolved[key]:
                resolved[key] = candidate
            elif candidate < resolved[key]:
                logger.warning(
                    "Ignoring plan_limit_override %s=%d on plan %s: it is BELOW the plan's own "
                    "limit of %d and an override may not downgrade a paying account.",
                    key,
                    candidate,
                    config.id,
                    resolved[key],
                )
        return resolved

    @classmethod
    def is_unlimited(cls, limit: Any) -> bool:
        """Whether a limit value means 'no ceiling enforced here'.

        Only the custom tier's :data:`CUSTOM_LIMIT` and a literal infinity qualify. Kept as one
        predicate because the codebase historically spelt unlimited two ways (``-1`` in the
        catalogue, ``float("inf")`` in the retired ``DEPLOYMENT_LIMITS``).
        """
        return limit == CUSTOM_LIMIT or limit == float("inf")

    @classmethod
    async def check_quota_entitlement(
        cls,
        user_id: str,
        plan_key: str,
        resource: str,
        current_usage: int,
        limit: Optional[int] = None,
    ) -> bool:
        """Whether one more unit of ``resource`` is within the plan's limit.

        ``limit`` may be supplied by a caller that has already resolved account overrides; when
        omitted the catalogue limit is used.
        """
        config = cls.get_plan_config(plan_key)
        if not config:
            logger.warning("Unknown plan key: %s for user %s", plan_key, user_id)
            return False

        effective = cls.get_quota_limit(config.id, resource) if limit is None else limit

        if cls.is_unlimited(effective):
            return True

        if current_usage >= effective:
            logger.info(
                "Quota exhausted for %s: %s/%s user %s plan %s",
                resource,
                current_usage,
                effective,
                user_id,
                plan_key,
            )
            return False
        return True

    # ── Redis-backed monthly meters ──────────────────────────────────────
    #
    # These are the METERED resources only. A counted resource is counted from the persistence
    # layer by core.usage_ledger and never passes through here, because a counter that can drift
    # from the table it describes is worse than no counter.

    @staticmethod
    def _meter_key(user_id: str, resource: str, period: Optional[str] = None) -> str:
        """``quota:{user}:{resource}:{YYYY-MM}`` — the period-scoped meter key.

        The period is IN the key, which is what makes the month boundary work: a new month is a
        new key holding zero, with no scheduled job required to reset anything. The previous
        implementation used an unscoped key with a 24-hour TTL, so a "monthly" allowance silently
        reset every day.
        """
        return f"quota:{user_id}:{resource}:{period or usage_period()}"

    #: 40 days: comfortably longer than any month, short enough that abandoned periods expire.
    _METER_TTL_SECONDS = 60 * 60 * 24 * 40

    @classmethod
    async def reserve_quota(
        cls,
        user_id: str,
        plan_key: str,
        resource: str,
        amount: int = 1,
        limit: Optional[int] = None,
        period: Optional[str] = None,
    ) -> Tuple[bool, int, int]:
        """Atomically reserve monthly meter capacity.

        Returns ``(allowed, usage_after_the_decision, limit)``. The increment happens FIRST and
        is reverted on overflow, so two concurrent requests cannot both observe the last unit as
        free — the classic check-then-increment race.

        **The returned usage is bounded by ``[0, limit]``.** A refusal reports the settled
        figure, never the mid-contention transient: ``DECRBY`` answers with the meter as it
        stood after this caller's decrement, which concurrent refusals can still have inflated,
        so the raw reading is clamped and the transient logged instead. Before that clamp, a
        refused caller could be told it had consumed 35 — or 36, in a second job of the same
        CI run ``38061973739`` — against a limit of 10, even though the meter settled at
        exactly 10 both times.

        **An unmeasurable quota refuses.** If the increment does not land — the cache proxy
        returns 0 and logs on a connection fault — this refuses rather than admitting, so a
        broken cache cannot silently disable the limit.
        """
        config = cls.get_plan_config(plan_key)
        if not config:
            return False, 0, 0

        effective = cls.get_quota_limit(config.id, resource) if limit is None else limit
        cache_key = cls._meter_key(user_id, resource, period)

        if cls.is_unlimited(effective):
            new_usage = await redis_manager.incrby(cache_key, amount)
            await redis_manager.expire(cache_key, cls._METER_TTL_SECONDS)
            return True, new_usage, effective

        if effective <= 0:
            # Nothing to reserve, and nothing is written: a plan with a zero allowance must not
            # accumulate a usage figure it can never spend.
            current = await cls.get_quota_usage(user_id, resource, period)
            return False, current, effective

        new_usage = await redis_manager.incrby(cache_key, amount)

        # A HEALTHY ``INCRBY`` OF A POSITIVE AMOUNT CANNOT RETURN LESS THAN THAT AMOUNT.
        #
        # This meter only ever grows through this branch, and every revert below is matched
        # to the increment that caused it, so the key never holds a negative figure. A
        # smaller answer therefore means the increment did not land --
        # ``redis_manager.incrby`` returns 0 when its proxy swallows a connection error and
        # logs a warning (``cache/redis_manager.py``). Without this check that 0 flows into
        # the ``new_usage > effective`` comparison, which is false, and the reservation is
        # ADMITTED: a quota that cannot be measured would stop enforcing exactly when the
        # cache is broken. A limit nobody can read must refuse, not wave traffic through.
        if amount > 0 and new_usage < amount:
            logger.error(
                "Monthly meter for %s could not be incremented (INCRBY returned %s for "
                "amount %s); refusing user %s plan %s because the quota is unmeasurable",
                resource,
                new_usage,
                amount,
                user_id,
                plan_key,
            )
            return False, 0, effective

        if new_usage == amount:
            await redis_manager.expire(cache_key, cls._METER_TTL_SECONDS)

        if new_usage > effective:
            reverted = await redis_manager.decrby(cache_key, amount)

            # ``reverted`` is the meter as it stood after THIS caller's decrement, not this
            # caller's own position. Concurrent refusals have incremented and not yet
            # reverted, so it is a transient that can sit far above the limit. CI run
            # 38061973739 observed it twice at different magnitudes -- 35 in the blocking
            # `Unit & Integration Tests` job and 36 in the non-blocking diagnostics job of
            # the SAME run -- while the meter settled at exactly 10 in both. That the figure
            # is not reproducible is itself the evidence: it is a race snapshot, not a
            # reading. A refused caller consumed nothing, so the only figure true for it is
            # the capacity it was denied -- clamp into [0, effective].
            # The transient is logged rather than returned, so the contention stays visible
            # without telling a user they have spent more than they can.
            settled = min(max(reverted, 0), effective)
            if settled != reverted:
                logger.info(
                    "Monthly meter for %s read %s mid-contention; reporting the settled "
                    "figure %s/%s to user %s",
                    resource,
                    reverted,
                    settled,
                    effective,
                    user_id,
                )
            logger.info(
                "Monthly meter exhausted for %s: %s/%s user %s plan %s",
                resource,
                settled,
                effective,
                user_id,
                plan_key,
            )
            return False, settled, effective

        return True, new_usage, effective

    @classmethod
    async def increment_quota_usage(
        cls,
        user_id: str,
        resource: str,
        amount: int = 1,
        period: Optional[str] = None,
    ) -> int:
        """Increment a monthly meter."""
        cache_key = cls._meter_key(user_id, resource, period)
        new_usage = await redis_manager.incrby(cache_key, amount)
        await redis_manager.expire(cache_key, cls._METER_TTL_SECONDS)
        return new_usage

    @classmethod
    async def decrement_quota_usage(
        cls,
        user_id: str,
        resource: str,
        amount: int = 1,
        period: Optional[str] = None,
    ) -> int:
        """Release a monthly meter reservation.

        Only for releasing a reservation whose work never started (a job rejected downstream
        before execution). A COMPLETED run is never given back — neither a successful one nor a
        failed one — because "delete the artefact to reclaim the month" is exactly the bypass the
        meter exists to prevent.
        """
        cache_key = cls._meter_key(user_id, resource, period)
        new_usage = await redis_manager.decrby(cache_key, amount)
        if new_usage < 0:
            await redis_manager.set(cache_key, "0")
            new_usage = 0
        await redis_manager.expire(cache_key, cls._METER_TTL_SECONDS)
        return new_usage

    @classmethod
    async def get_quota_usage(
        cls,
        user_id: str,
        resource: str,
        period: Optional[str] = None,
    ) -> int:
        """The current monthly meter reading for ``resource``."""
        cache_key = cls._meter_key(user_id, resource, period)
        current = await redis_manager.get(cache_key)
        if current is None:
            return 0
        try:
            return max(0, int(current))
        except (ValueError, TypeError):
            return 0

    @classmethod
    async def get_user_entitlements(
        cls,
        user_id: str,
        plan_key: str,
        usage: Dict[str, int],
        overrides: Optional[Mapping[str, Any]] = None,
    ) -> "UserEntitlements":
        """Assemble a user's entitlement state from their plan and their measured usage."""
        config = cls.get_plan_config(plan_key)
        if not config:
            logger.warning(
                "get_user_entitlements: unknown plan_key=%r for user %s, falling back to FREE",
                plan_key,
                user_id,
            )
            config = cls.get_plan_config(Plan.FREE.value)

        quotas = cls.get_effective_quotas(config.id, overrides)

        # Over-capacity is a real, reportable state after a downgrade: the data is preserved and
        # the account simply cannot add more. Computed here so one shape serves the API, the
        # billing page's warning and the downgrade tests.
        over_capacity: Dict[str, Dict[str, int]] = {}
        for resource, limit in quotas.items():
            if cls.is_unlimited(limit):
                continue
            used = usage.get(resource)
            if isinstance(used, int) and used > limit:
                over_capacity[resource] = {"current": used, "limit": limit}

        return UserEntitlements(
            plan=config.id,
            features=list(config.features),
            quotas=quotas,
            usage=dict(usage),
            tier=config.tier,
            display_name=config.name,
            over_capacity=over_capacity,
        )

    @classmethod
    async def reset_monthly_quotas(cls, user_id: str):
        """Clear the CURRENT period's meters for a user.

        Rarely needed: a meter key carries its period, so a new month is already a fresh key.
        This exists for the support case of granting a user their month back, and for the
        scheduler that historically called it. It deletes only metered resources — a counted
        resource has no counter to reset.
        """
        period = usage_period()
        for resource in METERED_RESOURCES:
            await redis_manager.delete(cls._meter_key(user_id, resource, period))
        logger.info("Reset monthly meters for user %s period %s", user_id, period)


# ══════════════════════════════════════════════════════════════════════════
# The auditable matrix
# ══════════════════════════════════════════════════════════════════════════

def _build_plan_limits() -> Dict[str, Dict[str, int]]:
    """``{tier: {resource: limit}}`` — a DERIVED index of the catalogue, not a second copy.

    Exposed because a limit matrix keyed by the ladder vocabulary is what a reviewer and a test
    want to read. It is generated from :attr:`SubscriptionEngine._PLANS` at import time, so it
    cannot drift from the catalogue: there is nothing here to keep in sync by hand.
    """
    matrix: Dict[str, Dict[str, int]] = {}
    for config in SubscriptionEngine.get_all_plans():
        matrix[config.tier] = {
            resource.value: SubscriptionEngine.get_quota_limit(config.id, resource.value)
            for resource in Resource
        }
    return matrix


def _build_plan_features() -> Dict[str, Tuple[str, ...]]:
    """``{tier: (feature, …)}`` — the derived feature half of the matrix."""
    return {
        config.tier: tuple(config.features)
        for config in SubscriptionEngine.get_all_plans()
    }


#: The limit matrix, keyed by ladder tier. Derived; see :func:`_build_plan_limits`.
PLAN_LIMITS: Dict[str, Dict[str, int]] = _build_plan_limits()

#: The feature matrix, keyed by ladder tier. Derived; see :func:`_build_plan_features`.
PLAN_FEATURES: Dict[str, Tuple[str, ...]] = _build_plan_features()
