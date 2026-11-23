"""
core/subscription_dependencies.py — the entitlement gates every route hangs off.

WHAT THIS MODULE IS
===================
FastAPI dependencies that assert a caller's plan permits what they are about to do. It is the
ONLY enforcement path in the backend: :mod:`core.subscription_engine` says what a plan allows,
:mod:`core.usage_ledger` says what the account has used, and this module turns the two into a
403 or a pass. Nothing here trusts the client — not a header, not a body field, not a token
claim about a tier. The plan is read from ``profiles.subscription_tier`` on every request that
needs it (behind a short cache), because that column is what billing writes and therefore the
only thing that can be authoritative.

STRUCTURED REFUSALS, NOT SENTENCES
==================================
A quota refusal used to be ``403 "Quota exceeded for strategies: 3/3. Upgrade your plan."`` — a
string. A client could render it and nothing else: it could not tell which limit was hit, how
close the account was, or which plan would fix it, so every upgrade prompt in the UI had to
restate the plan ladder locally and could disagree with the server.

Refusals now carry :class:`EntitlementRefusal`, serialised as the ``detail`` of the 403:

    {
      "code": "STRATEGY_LIMIT_REACHED",
      "resource": "strategies",
      "current": 3,
      "limit": 3,
      "plan": "starter",
      "tier": "TRADER",
      "required_plan": "pro",
      "required_tier": "PRO_QUANT",
      "message": "You've reached your Trader strategy capacity.",
      "upgrade_message": "Upgrade to Pro Quant to run up to 10 strategies.",
      "cta_label": "Upgrade to Pro — ₹999",
      "contact_sales": false
    }

Every number in that payload is measured, not assumed, and the copy is generated from the one
catalogue — so the sentence a trader reads and the limit the server enforced cannot drift apart.
``contact_sales`` is what the top of the ladder sets instead of naming a higher plan, because
there isn't one to name.
"""

from __future__ import annotations

import asyncio
import inspect
import json
import logging
import os
import random
import time
import uuid
from contextlib import asynccontextmanager
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Dict, Mapping, Optional

from fastapi import Depends, HTTPException, Request, status

from backend_app.core.cache import redis_manager
from backend_app.core.dependencies import get_current_user, get_request_supabase
from backend_app.core.subscription_engine import (
    COUNTED_RESOURCES,
    METERED_RESOURCES,
    Feature,
    Plan,
    Resource,
    SubscriptionEngine,
)
from backend_app.core import usage_ledger
from backend_app.core.usage_ledger import UsageReadFailed

logger = logging.getLogger("SubscriptionDependencies")


def _is_production() -> bool:
    return os.getenv("ENV", "").lower() == "production"


# ══════════════════════════════════════════════════════════════════════════
# The refusal
# ══════════════════════════════════════════════════════════════════════════

#: Refusal code per resource. Stable strings: a client branches on these, so they are part of
#: the API contract and are asserted by the test suite.
_LIMIT_CODES: Dict[str, str] = {
    Resource.STRATEGIES.value: "STRATEGY_LIMIT_REACHED",
    Resource.PAPER_STRATEGIES.value: "PAPER_STRATEGY_LIMIT_REACHED",
    Resource.BOTS.value: "LIVE_STRATEGY_LIMIT_REACHED",
    Resource.EXCHANGE_CONNECTIONS.value: "EXCHANGE_CONNECTION_LIMIT_REACHED",
    Resource.TRADING_ACCOUNTS.value: "TRADING_ACCOUNT_LIMIT_REACHED",
    Resource.BACKTESTS.value: "BACKTEST_LIMIT_REACHED",
    Resource.CUSTOM_INDICATORS.value: "CUSTOM_INDICATOR_LIMIT_REACHED",
    Resource.STRATEGY_VERSIONS.value: "STRATEGY_VERSION_LIMIT_REACHED",
    Resource.ML_MODELS.value: "ML_MODEL_LIMIT_REACHED",
    Resource.ML_TRAININGS.value: "ML_TRAINING_LIMIT_REACHED",
    Resource.OPTIMIZATIONS.value: "OPTIMIZATION_LIMIT_REACHED",
    Resource.MARKETPLACE_SUBSCRIPTIONS.value: "MARKETPLACE_SUBSCRIPTION_LIMIT_REACHED",
    Resource.MARKETPLACE_PUBLISHED.value: "MARKETPLACE_LISTING_LIMIT_REACHED",
}

#: Refusal code per feature.
_FEATURE_CODES: Dict[str, str] = {
    Feature.LIVE_TRADING.value: "LIVE_TRADING_NOT_INCLUDED",
    Feature.ML_TRAINING.value: "ML_NOT_INCLUDED",
    Feature.ML_NODES.value: "ML_NOT_INCLUDED",
    Feature.OPTIMIZATION.value: "OPTIMIZATION_NOT_INCLUDED",
    Feature.MARKETPLACE_SUBSCRIBE.value: "MARKETPLACE_SUBSCRIBE_NOT_INCLUDED",
    Feature.MARKETPLACE_PUBLISH.value: "MARKETPLACE_PUBLISH_NOT_INCLUDED",
    Feature.ADVANCED_RISK.value: "ADVANCED_RISK_NOT_INCLUDED",
}


@dataclass(frozen=True)
class FeatureCopy:
    """The sentences a locked capability shows.

    Held here, next to the refusal that raises them, so the backend and the frontend read the
    same words: the upgrade panel renders the server's ``message`` / ``upgrade_message`` rather
    than composing its own from a local plan table. ``{plan}`` is filled with the display name of
    the cheapest plan that grants the capability.
    """

    label: str
    #: Overrides the default "X is available with Y." sentence where the product has a specific
    #: phrasing. ``None`` uses the default.
    message: Optional[str] = None
    #: The verb on the button. Defaults to "Upgrade to".
    verb: str = "Upgrade to"


#: Per-feature copy. A feature absent from this table gets a sentence derived from its flag name,
#: which reads acceptably for simple flags and is why this table only carries the ones that need
#: better words.
_FEATURE_COPY: Dict[str, FeatureCopy] = {
    Feature.LIVE_TRADING.value: FeatureCopy(
        label="Live trading",
        message="Live trading is available with {plan}.",
    ),
    Feature.ML_TRAINING.value: FeatureCopy(
        label="ML Strategy Nodes",
        message="ML Strategy Nodes are available with {plan}.",
    ),
    Feature.ML_NODES.value: FeatureCopy(
        label="ML Strategy Nodes",
        message="ML Strategy Nodes are available with {plan}.",
    ),
    Feature.OPTIMIZATION.value: FeatureCopy(
        label="Parameter optimization",
        message="Parameter optimization is available with {plan}.",
    ),
    Feature.MARKETPLACE_SUBSCRIBE.value: FeatureCopy(
        label="Marketplace subscriptions",
        message="Marketplace subscriptions start with {plan}.",
    ),
    Feature.MARKETPLACE_PUBLISH.value: FeatureCopy(
        label="Marketplace publishing",
        message="Marketplace publishing starts with {plan}.",
        verb="Unlock",
    ),
    Feature.CREATOR_REVENUE.value: FeatureCopy(
        label="Creator earnings",
        message="Publishing to the marketplace and earning from subscribers starts with {plan}.",
        verb="Unlock",
    ),
    Feature.ADVANCED_RISK.value: FeatureCopy(
        label="Strategy-level risk controls",
        message="Strategy-level risk controls are available with {plan}.",
    ),
    Feature.PORTFOLIO_RISK.value: FeatureCopy(
        label="Portfolio-level risk controls",
        message="Portfolio-level risk controls are available with {plan}.",
    ),
}


def _feature_copy(feature: str) -> FeatureCopy:
    return _FEATURE_COPY.get(feature, FeatureCopy(label=feature.replace("_", " ").capitalize()))


#: The capabilities a UI surface renders a locked state for.
#:
#: Narrower than the full :class:`Feature` enum on purpose. ``GET /api/billing/entitlements`` emits
#: a refusal payload for each of these that the caller's plan lacks, so a frontend gate can render
#: the server's own words without a request per gate — and a list of every flag would bloat that
#: payload with copy for capabilities no screen gates on (``tick_data``, ``historical_data``, the
#: analytics flags). These are the ones with a lock on screen behind them.
GATEABLE_FEATURES: tuple = (
    Feature.LIVE_TRADING.value,
    Feature.ADVANCED_RISK.value,
    Feature.PORTFOLIO_RISK.value,
    Feature.OPTIMIZATION.value,
    Feature.ML_TRAINING.value,
    Feature.ML_NODES.value,
    Feature.ADVANCED_BUILDER.value,
    Feature.STRATEGY_VERSIONING.value,
    Feature.MARKETPLACE_SUBSCRIBE.value,
    Feature.MARKETPLACE_PUBLISH.value,
    Feature.CREATOR_REVENUE.value,
)

#: The published monthly rupee price, for the CTA label. Read from the catalogue so the figure in
#: an upgrade button is the figure the checkout will charge.
def _price_label(plan_id: str) -> str:
    config = SubscriptionEngine.get_plan_config(plan_id)
    if not config or config.is_custom_priced:
        return ""
    paise = config.pricing.get("INR")
    if not paise:
        return ""
    return f"₹{paise // 100:,}"


def _capacity_sentence(resource: str, limit: int) -> str:
    """``"run up to 10 strategies"`` — the phrase that completes an upgrade prompt."""
    noun = usage_ledger.describes(resource)
    if resource in METERED_RESOURCES:
        return f"run up to {limit} {noun}"
    return f"run up to {limit} {noun}"


@dataclass
class EntitlementRefusal:
    """A machine-readable refusal. Serialised as the ``detail`` of a 403."""

    code: str
    message: str
    plan: str
    tier: str
    resource: Optional[str] = None
    feature: Optional[str] = None
    current: Optional[int] = None
    limit: Optional[int] = None
    required_plan: Optional[str] = None
    required_tier: Optional[str] = None
    upgrade_message: Optional[str] = None
    cta_label: Optional[str] = None
    contact_sales: bool = False

    def as_detail(self) -> Dict[str, Any]:
        return {k: v for k, v in asdict(self).items() if v is not None}

    def as_http(self) -> HTTPException:
        return HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=self.as_detail())


def build_quota_refusal(
    resource: str,
    plan_key: str,
    current: int,
    limit: int,
) -> EntitlementRefusal:
    """The refusal for a capacity limit, with the upgrade path resolved from the catalogue."""
    config = SubscriptionEngine.get_plan_config(plan_key) or SubscriptionEngine.get_plan_config(
        Plan.FREE.value
    )
    noun = usage_ledger.describes(resource)
    code = _LIMIT_CODES.get(resource, "PLAN_LIMIT_REACHED")

    # The cheapest plan that would admit one more unit. `None` means no plan on the ladder does,
    # which is the top of the ladder and a sales conversation rather than a self-serve upgrade.
    required = SubscriptionEngine.minimum_plan_for_quota(resource, current + 1)
    if required is not None and SubscriptionEngine.plan_rank(required) <= SubscriptionEngine.plan_rank(
        config.id
    ):
        required = SubscriptionEngine.next_plan(config.id)

    message = (
        f"You've reached your {config.name} capacity for {noun}."
        if limit > 0
        else f"{noun.capitalize()} are not included in {config.name}."
    )

    if required is None:
        return EntitlementRefusal(
            code=code,
            message=message,
            plan=config.id,
            tier=config.tier,
            resource=resource,
            current=current,
            limit=limit,
            upgrade_message="Contact us for custom capacity.",
            cta_label="Talk to Sales",
            contact_sales=True,
        )

    required_config = SubscriptionEngine.get_plan_config(required)
    required_limit = SubscriptionEngine.get_quota_limit(required, resource)
    if required_config.is_custom_priced:
        return EntitlementRefusal(
            code=code,
            message=message,
            plan=config.id,
            tier=config.tier,
            resource=resource,
            current=current,
            limit=limit,
            required_plan=required_config.id,
            required_tier=required_config.tier,
            upgrade_message="Contact us for custom capacity.",
            cta_label="Talk to Sales",
            contact_sales=True,
        )

    price = _price_label(required_config.id)
    return EntitlementRefusal(
        code=code,
        message=message,
        plan=config.id,
        tier=config.tier,
        resource=resource,
        current=current,
        limit=limit,
        required_plan=required_config.id,
        required_tier=required_config.tier,
        upgrade_message=(
            f"Upgrade to {required_config.name} to "
            f"{_capacity_sentence(resource, required_limit)}."
        ),
        cta_label=f"Upgrade to {required_config.name}{f' — {price}' if price else ''}",
    )


def build_feature_refusal(feature: str, plan_key: str) -> EntitlementRefusal:
    """The refusal for a capability a plan does not include."""
    config = SubscriptionEngine.get_plan_config(plan_key) or SubscriptionEngine.get_plan_config(
        Plan.FREE.value
    )
    required = SubscriptionEngine.minimum_plan_for_feature(feature)
    copy = _feature_copy(feature)
    code = _FEATURE_CODES.get(feature, "FEATURE_NOT_INCLUDED")

    if required is None:
        return EntitlementRefusal(
            code=code,
            message=f"{copy.label} is not available on any plan.",
            plan=config.id,
            tier=config.tier,
            feature=feature,
            contact_sales=True,
            cta_label="Talk to Sales",
        )

    required_config = SubscriptionEngine.get_plan_config(required)
    price = _price_label(required_config.id)
    template = copy.message or "{label} is available with {plan}."
    return EntitlementRefusal(
        code=code,
        message=template.format(plan=required_config.name, label=copy.label),
        plan=config.id,
        tier=config.tier,
        feature=feature,
        required_plan=required_config.id,
        required_tier=required_config.tier,
        upgrade_message=f"{required_config.name} — {required_config.tagline}",
        cta_label=(
            "Talk to Sales"
            if required_config.is_custom_priced
            else f"{copy.verb} {required_config.name}{f' — {price}' if price else ''}"
        ),
        contact_sales=required_config.is_custom_priced,
    )


# ══════════════════════════════════════════════════════════════════════════
# The plan read
# ══════════════════════════════════════════════════════════════════════════


@dataclass
class PlanContext:
    """A caller's resolved commercial state, read once per request."""

    plan: str
    tier: str
    display_name: str
    status: Optional[str] = None
    overrides: Mapping[str, Any] = field(default_factory=dict)

    def limit(self, resource: str) -> int:
        return SubscriptionEngine.get_effective_quotas(self.plan, self.overrides).get(resource, 0)


#: Cache TTL for the resolved plan. Short enough that an upgrade takes effect promptly even if
#: the explicit invalidation below is missed, long enough that a route carrying three gates makes
#: one profile read rather than three. ``invalidate_plan_cache`` is called by
#: ``billing._apply_billing_entitlement`` so a paid upgrade is visible immediately.
_PLAN_CACHE_TTL = 15

#: Subscription statuses that revoke paid entitlement.
#:
#: ``expired`` only. A ``cancelled`` subscription is still entitled until the period it has
#: already paid for ends — the same rule the marketplace applies in
#: ``design/subscriptionState.js`` and ``entitlement_resolver`` — and ``past_due`` /
#: ``payment_failed`` are left to the existing dunning behaviour rather than being turned into an
#: instant downgrade here. Changing that would be a billing-policy decision, not an entitlement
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
_REVOKING_STATUSES = frozenset({"expired"})


#: The ``profiles`` column sets this read will accept, widest first.
#:
#: WHY THERE IS MORE THAN ONE
#: --------------------------
#: ``plan_limit_overrides`` arrives with migration ``017_plan_entitlements.sql``, and code can
#: reach a database that has not run it yet — a deploy that lands before the migration, a replica
#: mid-rollout, a developer's own Supabase project. PostgREST answers a request for a column it
#: does not have with ``42703 undefined column``, which fails the WHOLE select: the tier and the
#: subscription status come back with it, not just the new column.
#:
#: That matters because this read fails CLOSED in production — correctly, since an unreadable
#: profile is not evidence of a Free account. Combined, the two behaviours would turn a missing
#: column into a 500 on every gated route until the migration ran, making the deploy order
#: load-bearing in the most expensive possible way.
#:
#: So the read degrades by COLUMN rather than by outcome: it asks for everything, and on failure
#: asks again for the set that predates the migration. An account on an un-migrated database keeps
#: its plan and its gates, and simply has no contractual overrides to apply — which is the truth,
#: because the column that would hold them does not exist. The retry logs a warning naming the
#: migration, so the skew is visible rather than silent.
_PROFILE_COLUMN_SETS = (
    # BILL-TRIAL-01: gateway_subscription_id arrives with migration 083 and decides WHO OWNS
    # THE PERIOD (see `_one_time_period_has_lapsed`). It goes in the widest set only, so a
    # database that has not run 083 degrades to the set below rather than failing the read --
    # and on such a database there are no gateway subscriptions to exempt anyway, which makes
    # the fallback's behaviour correct rather than merely tolerable.
    "subscription_tier,subscription_status,plan_limit_overrides,payment_provider,"
    "next_billing_date,gateway_subscription_id",
    # BILL-01: payment_provider/next_billing_date arrive with migration 037.
    "subscription_tier,subscription_status,plan_limit_overrides,payment_provider,next_billing_date",
    "subscription_tier,subscription_status,plan_limit_overrides",
    "subscription_tier,subscription_status",
)


def _one_time_period_has_lapsed(row: Mapping) -> bool:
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
    raw = row.get("next_billing_date")
    if not raw:
        return False
    try:
        end = datetime.fromisoformat(str(raw).replace("Z", "+00:00"))
    except ValueError:
        return False
    if end.tzinfo is None:
        end = end.replace(tzinfo=timezone.utc)
    return datetime.now(timezone.utc) > end


def _plan_cache_key(user_id: str) -> str:
    return f"entitlement:plan:{user_id}"


class PlanVerificationUnavailable(RuntimeError):
    """The caller's commercial state could not be READ, so no entitlement was assumed.

    NOT A BUG, AND THAT IS THE POINT OF GIVING IT A NAME
    ---------------------------------------------------
    :func:`get_plan_context` fails closed in production: when the ``profiles`` read does not
    answer, it refuses rather than defaulting to Free, because defaulting would silently strip a
    paying customer of the capacity they bought the moment the database hiccups. That refusal is
    correct, and it is a DEPENDENCY being unavailable — not the server breaking.

    Raised as a bare ``RuntimeError`` it was indistinguishable from one. Every caller funnelled it
    into the same generic 500 as a genuine defect, so the only way to tell "we could not read your
    plan" from "this endpoint is broken" was to read the server log — which is exactly the
    position a production billing page was in when it reported `BILLING_ENTITLEMENTS_FAILED` for a
    transient read failure.

    A SUBCLASS of ``RuntimeError``, deliberately: ``routers/strategy_operations.py`` and
    ``backend/model_versioning.py`` already wrap this call in broad handlers, and
    ``tests/test_pricing_ladder.py`` asserts ``pytest.raises(RuntimeError)`` on the fail-closed
    path. Every one of them keeps working unchanged; a caller that wants to tell the two apart
    now can.
    """


async def invalidate_plan_cache(user_id: str) -> None:
    """Drop a user's cached plan so a billing change takes effect on the next request."""
    try:
        await redis_manager.delete(_plan_cache_key(user_id))
    except Exception as exc:
        logger.debug("Plan cache invalidation skipped for %s: %s", user_id, exc)


async def get_plan_context(user_id: str, supabase: Any) -> PlanContext:
    """Resolve the caller's plan, subscription status and contractual overrides.

    Fails CLOSED in production: an unreadable profile raises rather than defaulting to Free.
    Defaulting to Free would look like a safe fallback and is not — it silently strips a paying
    customer of the capacity they bought the moment the database hiccups.
    """
    try:
        cached = await redis_manager.get(_plan_cache_key(user_id))
        if cached:
            payload = json.loads(cached)
            return PlanContext(
                plan=payload["plan"],
                tier=payload["tier"],
                display_name=payload["display_name"],
                status=payload.get("status"),
                overrides=payload.get("overrides") or {},
            )
    except Exception as exc:
        logger.debug("Plan cache read skipped for %s: %s", user_id, exc)

    if not supabase:
        if _is_production():
            raise PlanVerificationUnavailable(
                "CRITICAL: Supabase unavailable in production. Subscription verification failed "
                "to prevent unauthorized access."
            )
        return _free_context()

    response = None
    for columns in _PROFILE_COLUMN_SETS:
        try:
            query = supabase.table("profiles").select(columns).eq("id", user_id)
            result = query.execute()
            response = await result if inspect.isawaitable(result) else result
            break
        except Exception as exc:
            # A column this deployment's schema does not have yet. `plan_limit_overrides` arrives
            # with migration 017, and code can reach a database that has not run it — so the read
            # retries with the column set that predates the migration rather than failing closed on
            # a schema skew. See `_PROFILE_COLUMN_SETS`.
            if columns is not _PROFILE_COLUMN_SETS[-1]:
                logger.warning(
                    "profiles read with columns %r failed for %s (%s); retrying with the "
                    "pre-migration column set. Apply migration 017_plan_entitlements.sql.",
                    columns,
                    user_id,
                    exc,
                )
                continue
            logger.error("Failed to read plan for %s: %s", user_id, exc)
            if _is_production():
                raise PlanVerificationUnavailable(
                    f"CRITICAL: Subscription verification failed: {exc}. Operation blocked to "
                    "prevent unauthorized access in production."
                ) from exc
            return _free_context()

    rows = getattr(response, "data", None) or []
    if not rows:
        return _free_context()

    row = rows[0]
    stored = row.get("subscription_tier")
    subscription_status = row.get("subscription_status")
    overrides = row.get("plan_limit_overrides") or {}
    if not isinstance(overrides, Mapping):
        overrides = {}

    plan = SubscriptionEngine.migrate_plan_key(stored)
    if isinstance(subscription_status, str) and subscription_status.strip().lower() in _REVOKING_STATUSES:
        # An expired subscription is not a paid one. The stored tier is left untouched — this is
        # an entitlement decision for this request, not a write.
        logger.info(
            "Plan %s on user %s is not entitled: subscription_status=%s",
            plan,
            user_id,
            subscription_status,
        )
        plan = Plan.FREE.value

    if plan != Plan.FREE.value and _one_time_period_has_lapsed(row):
        # BILL-01: a Razorpay purchase buys a fixed period. Past its end the tier is no longer
        # honoured - an entitlement decision for this request; core.plan_expiry persists it.
        logger.info("Plan %s on user %s lapsed: paid period ended %s",
                    plan, user_id, row.get("next_billing_date"))
        plan = Plan.FREE.value
        subscription_status = "expired"

    config = SubscriptionEngine.get_plan_config(plan)
    context = PlanContext(
        plan=config.id,
        tier=config.tier,
        display_name=config.name,
        status=subscription_status,
        overrides=dict(overrides),
    )

    try:
        await redis_manager.set(
            _plan_cache_key(user_id),
            json.dumps(
                {
                    "plan": context.plan,
                    "tier": context.tier,
                    "display_name": context.display_name,
                    "status": context.status,
                    "overrides": dict(context.overrides),
                }
            ),
            ex=_PLAN_CACHE_TTL,
        )
    except Exception as exc:
        logger.debug("Plan cache write skipped for %s: %s", user_id, exc)

    return context


def _free_context() -> PlanContext:
    config = SubscriptionEngine.get_plan_config(Plan.FREE.value)
    return PlanContext(plan=config.id, tier=config.tier, display_name=config.name)


async def get_user_plan(user_id: str, supabase: Any) -> str:
    """The caller's canonical plan id. Preserved signature; now delegates to the context read."""
    context = await get_plan_context(user_id, supabase)
    return context.plan


_get_user_plan = get_user_plan


# ══════════════════════════════════════════════════════════════════════════
# The gates
# ══════════════════════════════════════════════════════════════════════════


async def require_feature(
    feature: str,
    user: dict = Depends(get_current_user),
    supabase: Any = Depends(get_request_supabase),
):
    """Assert the caller's plan includes ``feature``, or refuse with a structured 403."""
    context = await get_plan_context(user["id"], supabase)
    if not await SubscriptionEngine.check_feature_entitlement(user["id"], context.plan, feature):
        raise build_feature_refusal(feature, context.plan).as_http()
    return True


async def check_feature_optional(
    feature: str,
    user: dict = Depends(get_current_user),
    supabase: Any = Depends(get_request_supabase),
) -> bool:
    """Whether the caller has ``feature``. Returns a boolean instead of raising."""
    context = await get_plan_context(user["id"], supabase)
    return await SubscriptionEngine.check_feature_entitlement(user["id"], context.plan, feature)


async def live_trading_entitlement_holds(user_id: str) -> bool:
    """LIVE-ENT-01: whether ``user_id`` may place a LIVE order NOW. Fails CLOSED.

    The live gate lists ``live_trading_entitlement`` among its REQUIRED_CHECKS, but it was
    only asserted -- checked once by the deploy endpoint (``require_live_trading``) and
    never again. A bot restarted by the orphan sweep (RESUME_LIVE_DEPLOYMENTS) or un-paused
    because its row was set back to ``running`` (a browser role may write ``status``) kept
    trading after the account lost the feature. This is the per-order read; the plan is
    cached by ``get_plan_context``. An unreadable plan refuses: this guards real money.
    """
    try:
        from backend_app.core.supabase_connection import SupabaseConnection

        client = SupabaseConnection().get_client()
        context = await get_plan_context(str(user_id), client)
        return bool(
            await SubscriptionEngine.check_feature_entitlement(
                str(user_id), context.plan, Feature.LIVE_TRADING.value
            )
        )
    except Exception as exc:  # noqa: BLE001 - fail closed
        logger.error("LIVE-ENT-01: live entitlement unreadable for %s (%s); refusing", user_id, exc)
        return False


async def enforce_quota(
    resource: str,
    user: dict,
    supabase: Any,
    parent_id: Optional[str] = None,
    reserve: bool = False,
    idempotency_key: Optional[str] = None,
) -> int:
    """Assert the caller may add one more unit of ``resource``. Returns the measured usage.

    Counted resources are counted from the persistence layer. Metered resources are RESERVED —
    the increment happens inside the check, atomically, so two concurrent requests cannot both
    be told the last unit is free.
    """
    context = await get_plan_context(user["id"], supabase)
    limit = SubscriptionEngine.get_effective_quotas(context.plan, context.overrides).get(resource, 0)

    if SubscriptionEngine.is_unlimited(limit):
        return 0

    if resource in METERED_RESOURCES and reserve:
        allowed, current, effective = await usage_ledger.reserve(
            resource,
            user["id"],
            context.plan,
            supabase=supabase,
            limit=limit,
            idempotency_key=idempotency_key,
        )
        if not allowed:
            raise build_quota_refusal(resource, context.plan, current, effective).as_http()
        return current

    try:
        if resource in METERED_RESOURCES:
            current = await usage_ledger.usage(resource, user["id"], supabase)
        else:
            current = await usage_ledger.count(resource, user["id"], supabase, parent_id=parent_id)
    except UsageReadFailed as exc:
        # A figure that could not be read is not a figure of zero. 503, not a pass.
        #
        # API-06. `detail["message"]` used to be `str(exc)` -- `UsageReadFailed` is
        # frequently constructed directly from an upstream failure
        # (`usage_ledger.py`'s own `raise UsageReadFailed(str(exc)) from exc`), so the
        # raw Supabase/PostgREST error text (table names, constraint names, connection
        # detail) reached the caller verbatim in a 503 body. The status code was already
        # correct; only the leaked text is replaced here, with the real exception logged
        # server-side where an operator can still read it.
        logger.error("Quota usage for %s could not be read: %s", resource, exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "error": "ENTITLEMENT_USAGE_UNREADABLE",
                "message": "Usage could not be verified right now. Please try again.",
            },
        ) from exc

    if current >= limit:
        raise build_quota_refusal(resource, context.plan, current, limit).as_http()
    return current


async def require_quota(
    resource: str,
    user: dict = Depends(get_current_user),
    supabase: Any = Depends(get_request_supabase),
):
    """Preserved public name. Delegates to :func:`enforce_quota`."""
    await enforce_quota(resource, user, supabase, reserve=resource in METERED_RESOURCES)
    return True


def feature_guard(feature: str, name: Optional[str] = None) -> Callable:
    """A FastAPI dependency asserting one feature. Used to declare the named gates below.

    ``name`` sets the function's ``__name__``, and it is not cosmetic. ``Depends(...)``'s repr is
    the callable's name, several route-contract tests assert on that repr
    (``tests/test_training_endpoints.py``, ``tests/test_sb06_exchange_agnostic_save.py``), and a
    stack trace is easier to follow when the name in it matches the name the route imported. So
    every gate below passes the public alias it is bound to rather than letting the factory derive
    a near-miss like ``require_ml_training`` → ``require_ml_training`` but
    ``check_strategy_quota`` → ``check_strategies_quota``.
    """

    async def _dependency(
        user: dict = Depends(get_current_user),
        supabase: Any = Depends(get_request_supabase),
    ):
        return await require_feature(feature, user, supabase)

    _dependency.__name__ = name or f"require_{feature}"
    _dependency.__qualname__ = _dependency.__name__  # newer FastAPI reprs Depends via __qualname__
    return _dependency


def quota_guard(resource: str, reserve: bool = False, name: Optional[str] = None) -> Callable:
    """A FastAPI dependency asserting one capacity limit. See :func:`feature_guard` on ``name``."""

    async def _dependency(
        user: dict = Depends(get_current_user),
        supabase: Any = Depends(get_request_supabase),
        request: Request = None,  # injected by FastAPI; last so direct callers keep (user, sb)
    ):
        if request is None or not (reserve and resource in METERED_RESOURCES):
            await enforce_quota(resource, user, supabase, reserve=reserve)
            return True
        # QUOTA-422-01. FastAPI runs this dependency BEFORE it validates the request body, so a
        # malformed body used to be refused with a 422 after a unit had already been reserved:
        # the user paid quota for a run that never started. The reservation is recorded on the
        # request, and ``main.validation_exception_handler`` hands it back on a 422.
        key = f"{resource}:{user['id']}:{uuid.uuid4().hex}"
        await enforce_quota(resource, user, supabase, reserve=True, idempotency_key=key)
        pending = getattr(request.state, "quota_reservations", None)
        if pending is None:
            pending = []
            request.state.quota_reservations = pending
        pending.append({"resource": resource, "user_id": user["id"], "key": key,
                        "supabase": supabase})
        return True

    _dependency.__name__ = name or f"check_{resource}_quota"
    _dependency.__qualname__ = _dependency.__name__  # newer FastAPI reprs Depends via __qualname__
    return _dependency


# ── Feature gates ─────────────────────────────────────────────────────────

require_live_trading = feature_guard(Feature.LIVE_TRADING.value, name="require_live_trading")
require_ml_training = feature_guard(Feature.ML_TRAINING.value, name="require_ml_training")
require_optimization = feature_guard(Feature.OPTIMIZATION.value, name="require_optimization")
require_advanced_risk = feature_guard(Feature.ADVANCED_RISK.value, name="require_advanced_risk")
require_marketplace_browse = feature_guard(
    Feature.MARKETPLACE_BROWSE.value, name="require_marketplace_browse"
)
require_marketplace_subscribe = feature_guard(
    Feature.MARKETPLACE_SUBSCRIBE.value, name="require_marketplace_subscribe"
)
require_marketplace_publish = feature_guard(
    Feature.MARKETPLACE_PUBLISH.value, name="require_marketplace_publish"
)

#: DEPRECATED name, preserved so existing route declarations keep resolving. It now asserts
#: BROWSE, which every plan has — the transacting gates are ``require_marketplace_subscribe`` and
#: ``require_marketplace_publish``, and the routes that transact have been moved onto those. Left
#: in place because a name removed from here becomes an ImportError at app startup.
require_marketplace_access = require_marketplace_browse


# ── Capacity gates ────────────────────────────────────────────────────────

check_strategy_quota = quota_guard(Resource.STRATEGIES.value, name="check_strategy_quota")
check_paper_strategy_quota = quota_guard(
    Resource.PAPER_STRATEGIES.value, name="check_paper_strategy_quota"
)
check_bot_quota = quota_guard(Resource.BOTS.value, name="check_bot_quota")
check_exchange_connection_quota = quota_guard(
    Resource.EXCHANGE_CONNECTIONS.value, name="check_exchange_connection_quota"
)
check_trading_account_quota = quota_guard(
    Resource.TRADING_ACCOUNTS.value, name="check_trading_account_quota"
)
check_ml_model_quota = quota_guard(Resource.ML_MODELS.value, name="check_ml_model_quota")
check_marketplace_publish_quota = quota_guard(
    Resource.MARKETPLACE_PUBLISHED.value, name="check_marketplace_publish_quota"
)
check_marketplace_subscription_quota = quota_guard(
    Resource.MARKETPLACE_SUBSCRIPTIONS.value, name="check_marketplace_subscription_quota"
)

#: Metered gates RESERVE as they check. The reservation is the check.
check_backtest_quota = quota_guard(
    Resource.BACKTESTS.value, reserve=True, name="check_backtest_quota"
)
check_optimization_quota = quota_guard(
    Resource.OPTIMIZATIONS.value, reserve=True, name="check_optimization_quota"
)
#: Named ``check_ml_quota`` rather than ``check_ml_training_quota`` because that is the name the
#: routes import and the name several route-contract tests look for in ``Depends(...)``'s repr.
#: ``check_ml_training_quota`` is the alias, not the other way round.
check_ml_training_quota = quota_guard(
    Resource.ML_TRAININGS.value, reserve=True, name="check_ml_quota"
)

#: DEPRECATED name for the ML training meter, preserved for existing route declarations.
check_ml_quota = check_ml_training_quota


async def check_ml_model_slot(
    user: dict,
    supabase: Any,
    version_id: Optional[str] = None,
    node_id: Optional[str] = None,
) -> None:
    """Assert the caller may hold one more active ML model.

    NOT a bare dependency, because whether training consumes a model slot depends on WHICH node is
    being trained. ``model_versions`` carries ``uq_mv_active_per_node``, a partial unique index over
    ``(version_id, node_id) WHERE is_active`` — so at most one model is active per node, and
    retraining a node that already has one REPLACES it. The active-model count does not rise.

    A plain quota dependency could not see that difference and refused every retrain once an
    account reached its model limit, which is wrong in the same way refusing an exchange key
    ROTATION at the connection limit is wrong: the operation adds nothing to the thing being
    limited. The limit is on how many models you HOLD, and a replacement holds the same number.

    Refused only when the model would be a NEW one — a node with no active model, pushing the count
    past the plan's cap (Pro Quant 5, Business 15). ``node_id`` omitted means "every model node in
    the graph", which cannot be resolved to a single slot here; that case is admitted and bounded by
    the monthly training meter, which no path can bypass.
    """
    context = await get_plan_context(user["id"], supabase)
    limit = SubscriptionEngine.get_effective_quotas(context.plan, context.overrides).get(
        Resource.ML_MODELS.value, 0
    )
    if SubscriptionEngine.is_unlimited(limit):
        return

    # Zero allowance is a feature refusal, not a capacity one, and `require_ml_training` has
    # already made it. Reaching here with a zero limit means the plan grants ML but no models,
    # which no plan does; refuse rather than divide by it.
    if limit <= 0:
        raise build_quota_refusal(Resource.ML_MODELS.value, context.plan, 0, limit).as_http()

    try:
        held = await usage_ledger.count(Resource.ML_MODELS.value, user["id"], supabase)
    except UsageReadFailed as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"error": "ENTITLEMENT_USAGE_UNREADABLE", "message": str(exc)},
        ) from exc

    if held < limit:
        return

    # At the cap. Admitted only if this node already holds an active model, because completing the
    # run replaces that model rather than adding one.
    if version_id and node_id:
        try:
            replacing = await usage_ledger.has_active_model(
                user["id"], supabase, version_id, node_id
            )
        except UsageReadFailed as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail={"error": "ENTITLEMENT_USAGE_UNREADABLE", "message": str(exc)},
            ) from exc
        if replacing:
            return

    raise build_quota_refusal(Resource.ML_MODELS.value, context.plan, held, limit).as_http()


async def check_exchange_connection_slot(
    user: dict,
    supabase: Any,
    exchange_id: str,
) -> None:
    """Assert the caller may connect ``exchange_id``.

    NOT a bare dependency, because whether this consumes a slot depends on WHICH venue is being
    connected. ``exchange_keys`` carries ``UNIQUE (user_id, exchange_id)``, so storing credentials
    for a venue the account is already connected to is a key ROTATION — it creates no new
    connection and must not be refused. A plain quota dependency could not see the difference and
    would lock an account at its limit out of rotating its own keys, which is a security-relevant
    operation and the last thing a plan limit should obstruct.
    """
    context = await get_plan_context(user["id"], supabase)
    limit = SubscriptionEngine.get_effective_quotas(context.plan, context.overrides).get(
        Resource.EXCHANGE_CONNECTIONS.value, 0
    )
    if SubscriptionEngine.is_unlimited(limit):
        return

    wanted = str(exchange_id or "").strip().lower()
    try:
        existing = await usage_ledger.exchange_ids(user["id"], supabase)
    except UsageReadFailed as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={"error": "ENTITLEMENT_USAGE_UNREADABLE", "message": str(exc)},
        ) from exc

    if wanted in existing:
        # Rotation, not a new connection.
        return

    if len(existing) >= limit:
        raise build_quota_refusal(
            Resource.EXCHANGE_CONNECTIONS.value, context.plan, len(existing), limit
        ).as_http()


#: How long the per-account connection-slot lock may be held. The window it covers is one
#: ``exchange_keys`` read plus one upsert — milliseconds — so this is generous by two orders of
#: magnitude and exists only so a worker killed mid-write cannot wedge the account's own key
#: storage until someone notices. The venue handshake is deliberately OUTSIDE the lock.
_SLOT_LOCK_TTL_SECONDS = 15

#: How long a contender WAITS for its turn before giving up with a 409.
#:
#: A non-blocking lock was the first implementation and it was wrong in a way worth recording:
#: it refused every contender immediately, so a customer connecting five venues from the UI at
#: once got one success and four 409s against a plan that permitted all five. That is
#: over-refusal — safe, but a fabricated failure on a legitimate request. Caught by
#: ``tests/test_quota01_exchange_slot_is_atomic.py::test_eight_concurrent_stores_admit_exactly_the_limit``.
#:
#: Two seconds is roughly two orders of magnitude more than the critical section needs (a read
#: and an upsert), so a contender that still cannot get in has met something pathological — a
#: wedged worker, or a caller hammering the endpoint — and a 409 telling it to retry is then the
#: honest answer rather than a premature one.
_SLOT_LOCK_WAIT_SECONDS = 2.0

#: Poll interval while waiting. Jittered at the call site so that N contenders released at once
#: do not retry in lockstep and starve each other.
_SLOT_LOCK_POLL_SECONDS = 0.02


def _slot_lock_key(user_id: str, resource: str) -> str:
    return f"entitlement:slotlock:{resource}:{user_id}"


async def _acquire_slot_lock(lock_key: str, token: str, user_id: str) -> str:
    """Take the per-account slot lock, waiting a bounded time for a contender.

    Returns ``"acquired"``, ``"contended"`` (the wait budget expired with someone else holding
    it) or ``"unavailable"`` (the lock store could not be reached). The caller maps the latter
    two onto refusals; there is no fourth answer, and in particular no "proceed anyway".

    ``SET NX`` is the primitive — the same one ``master_executor`` uses for its execution lock —
    because it holds ACROSS PROCESSES, which an ``asyncio.Lock`` would not, and this runs under
    several workers.
    """
    deadline = time.monotonic() + _SLOT_LOCK_WAIT_SECONDS
    while True:
        try:
            if await redis_manager.set(lock_key, token, nx=True, ex=_SLOT_LOCK_TTL_SECONDS):
                return "acquired"
        except Exception as exc:  # noqa: BLE001
            logger.error("Connection-slot lock store raised for %s: %s", user_id, exc)
            return "unavailable"

        # The acquire was refused. Distinguish "someone holds it" from "there is no lock store":
        # the facade returns falsy for both, and they are different events deserving different
        # answers. A holder that releases in this gap is reported as unavailable rather than
        # contended — both refuse, so the misclassification costs an error code, never an
        # admission.
        try:
            holder = await redis_manager.get(lock_key)
        except Exception as exc:  # noqa: BLE001
            logger.error("Connection-slot lock read-back raised for %s: %s", user_id, exc)
            return "unavailable"
        if not holder:
            return "unavailable"

        if time.monotonic() >= deadline:
            return "contended"
        # Jittered so contenders released together do not collide on every retry.
        await asyncio.sleep(_SLOT_LOCK_POLL_SECONDS * (0.5 + random.random()))


async def _release_slot_lock(lock_key: str, token: str, user_id: str) -> str:
    """Release the slot lock ONLY if this caller still holds it.

    WHY THIS IS NOT A BARE ``DELETE`` (found in the Phase 10 Workstream C closeout review)
    -------------------------------------------------------------------------------------
    The first implementation deleted the key unconditionally. The ownership token was written
    as the lock's VALUE and then never read, which is the classic unlock defect: if a holder's
    critical section outlives ``_SLOT_LOCK_TTL_SECONDS``, the key expires, a WAITING request
    acquires it legitimately, and the original holder's ``finally`` then deletes **that
    request's** lock. A third request can now acquire while the second is still inside its
    critical section — two concurrent writers, which is precisely the overshoot this guard
    exists to prevent.

    The window is narrow (the critical section is one ``exchange_keys`` read plus one upsert,
    against a 15-second TTL) but it is not theoretical: a GC pause or a stalled database call
    is enough, and the consequence is silent.

    Returns ``"released"``, ``"absent"`` (no key came back), ``"not-owner"`` (someone else
    holds it now — deliberately NOT deleted) or ``"unverified"`` (the store raised, so the TTL
    is left to do it). Every outcome except ``"released"`` declines to delete, so the unsafe
    direction is not reachable from any of them.

    ``"absent"`` IS TWO CAUSES THIS FACADE CANNOT SEPARATE, AND SAYS SO. ``redis_manager.get``
    is fail-SOFT: it catches every exception and returns ``None``. So a missing key (the TTL
    really did fire) and an unreachable cache are the same observation here. The action is
    identical either way — do not delete — but the log must not assert a cause it cannot know,
    which is why the message names both. This is the same facade property that made
    ``HardQuotaEnforcer``'s usage counting fail open; it is survivable here only because every
    branch declines to delete rather than proceeding.

    HONEST LIMITATION. Read-then-compare-then-delete is not atomic, so a key that expires
    between the read and the delete can still be mis-deleted. The atomic form is a Lua
    compare-and-delete, which is not portable here: this repository's cache facade exposes
    ``eval`` as a purpose-built idempotency-script emulator (``core/cache/redis_manager.py``),
    not a general interpreter, so a Lua release would behave differently in the development
    lane than in production — and a lock that behaves differently per environment is worse
    than one with a narrow race. The remaining window is recorded as a residual risk in
    ``staging/PHASE10_WSC_COORDINATOR_REVIEW.md``.

    A ``"not-owner"`` result also means mutual exclusion was ALREADY lost before this call, so
    it is logged at ERROR: the write this guard wrapped may have raced, and that is an operator
    signal rather than a tidy-up detail.
    """
    try:
        holder = await redis_manager.get(lock_key)
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "Connection-slot lock ownership could not be verified for %s (%s); not deleting, "
            "it will expire in %ss.",
            user_id,
            exc,
            _SLOT_LOCK_TTL_SECONDS,
        )
        return "unverified"

    if holder is None:
        logger.error(
            "Connection-slot lock for %s was not present at release time. Either the critical "
            "section outlived the %ss TTL — in which case another request may have entered it "
            "concurrently and this account's connection limit may have been exceeded — or the "
            "lock store is unreachable and returned nothing. This facade cannot tell those "
            "apart. Nothing was deleted.",
            user_id,
            _SLOT_LOCK_TTL_SECONDS,
        )
        return "absent"

    if str(holder) != token:
        logger.error(
            "Connection-slot lock for %s is held by a DIFFERENT request at release time: this "
            "request's lock expired mid-write and was re-acquired. Not deleting another "
            "holder's lock. The connection limit may have been exceeded for this account.",
            user_id,
        )
        return "not-owner"

    try:
        await redis_manager.delete(lock_key)
    except Exception as exc:  # noqa: BLE001
        logger.warning(
            "Connection-slot lock release failed for %s (%s); it will expire in %ss.",
            user_id,
            exc,
            _SLOT_LOCK_TTL_SECONDS,
        )
        return "unverified"
    return "released"


@asynccontextmanager
async def exchange_connection_slot_guard(
    user: dict,
    supabase: Any,
    exchange_id: str,
):
    """Serialise one account's connection-slot decision with the write it authorises.

    QUOTA-01: WHY THE DEPENDENCY ALONE IS NOT ENOUGH
    ------------------------------------------------
    :func:`check_exchange_connection_slot` reads the account's venue set, decides, and returns;
    the handler then writes the row. Between those two steps the figure it decided on is stale.
    Two concurrent requests for DIFFERENT venues therefore both read ``len(existing) == limit-1``
    and both pass — measured in ``staging/p10c_probe_before.txt``: a Free account, whose limit is
    ONE, ends up holding two venue credentials.

    ``exchange_keys`` carries ``UNIQUE (user_id, exchange_id)``, which dedupes the SAME venue and
    is why a double-submit of one venue was never a problem. It says nothing about the number of
    distinct rows, which is what the plan limit is about.

    WHAT THIS DOES, AND WHAT IT DOES NOT
    ------------------------------------
    It takes a short per-account lock, RE-READS the venue set inside it, decides again, and holds
    the lock across the caller's write. So the read that authorises a write and the write itself
    are one critical section, per account. Concurrent requests for the same account serialise;
    requests for different accounts do not contend at all, because the key is per user.

    The lock is ``SET NX`` on the shared cache — the same primitive ``master_executor`` uses for
    its execution lock — so it holds ACROSS PROCESSES, which an ``asyncio.Lock`` would not. That
    matters because this runs under multiple workers.

    It is NOT a database constraint, and it is weaker than one. The durable fix has the shape
    WORK-03 used for bots: a constraint in the schema, which holds regardless of what any
    application process believes. That is a shared migration and is recorded as a coordinator
    dependency in ``staging/PHASE10_WSC_QUOTA_CONNECTION_SAFETY.md`` rather than taken unilaterally here.

    FAIL-CLOSED, FOR THE SAME REASON THE USAGE READ IS
    --------------------------------------------------
    If the lock cannot be taken the request is refused, never admitted:

    * lock held by another request for this account → WAIT briefly, then 409 if it is still
      held. Concurrent requests for one account are legitimate — a customer connecting several
      venues from the UI at once — so they are serialised rather than refused. The 409 is for a
      contender that could not get in within ``_SLOT_LOCK_WAIT_SECONDS``, which means something
      pathological, not ordinary concurrency.
    * lock store UNREACHABLE → 503, immediately. A guard that cannot run has not run, and
      admitting on the grounds that the guard is broken is precisely the fail-OPEN shape
      ``HardQuotaEnforcer`` was deprecated for.

    See :func:`_acquire_slot_lock` for how the two are told apart.
    """
    user_id = user["id"]
    resource = Resource.EXCHANGE_CONNECTIONS.value
    lock_key = _slot_lock_key(user_id, resource)
    token = uuid.uuid4().hex

    outcome = await _acquire_slot_lock(lock_key, token, user_id)
    if outcome == "contended":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail={
                "error": "EXCHANGE_CONNECTION_CHANGE_IN_FLIGHT",
                "message": (
                    "Another exchange connection change for this account is still being "
                    "processed. Try again in a few seconds."
                ),
            },
        )
    if outcome != "acquired":
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail={
                "error": "ENTITLEMENT_SLOT_LOCK_UNAVAILABLE",
                "message": (
                    "The exchange connection limit could not be enforced safely, so the "
                    "request was not permitted to proceed. Try again in a moment."
                ),
            },
        )

    try:
        # The authoritative decision. Re-read inside the lock: the pre-check the handler already
        # ran happened before the venue handshake and is an optimisation, not the control.
        await check_exchange_connection_slot(user, supabase, exchange_id)
        yield
    finally:
        # Ownership-checked: a bare delete would drop a SUCCESSOR's lock if this critical
        # section had outlived the TTL. See :func:`_release_slot_lock`.
        await _release_slot_lock(lock_key, token, user_id)


async def check_strategy_version_quota(
    strategy_id: str,
    user: dict,
    supabase: Any,
) -> int:
    """Assert one more version may be created for ``strategy_id``.

    Not a bare dependency because the limit is per strategy, so it needs the parent id. Callers
    invoke it from inside the handler once ownership of the strategy has been established —
    which must happen first, since this counts versions of a row it assumes the caller owns.
    """
    return await enforce_quota(
        Resource.STRATEGY_VERSIONS.value, user, supabase, parent_id=strategy_id
    )


# ── Usage writes ──────────────────────────────────────────────────────────


async def increment_usage(resource: str, user: dict = Depends(get_current_user)):
    """Record consumption of a metered resource."""
    new_usage = await SubscriptionEngine.increment_quota_usage(user["id"], resource)
    logger.info("Incremented %s usage for user %s: %s", resource, user["id"], new_usage)
    return new_usage


async def decrement_usage(resource: str, user: dict = Depends(get_current_user)):
    """Release a metered reservation whose work never started.

    Counted resources are a no-op here: they are counted from the persistence layer, so deleting
    the row IS the decrement and a counter write would only create something to drift.
    """
    if resource in COUNTED_RESOURCES:
        logger.debug(
            "decrement_usage(%s) is a no-op: the figure is counted from the persistence layer.",
            resource,
        )
        return 0
    new_usage = await SubscriptionEngine.decrement_quota_usage(user["id"], resource)
    logger.info("Decremented %s usage for user %s: %s", resource, user["id"], new_usage)
    return new_usage


async def get_user_entitlements(
    user: dict = Depends(get_current_user),
    supabase: Any = Depends(get_request_supabase),
):
    """A caller's full entitlement state: plan, features, limits, measured usage, over-capacity."""
    context = await get_plan_context(user["id"], supabase)
    figures, unavailable = await usage_ledger.collect_usage(user["id"], supabase)
    entitlements = await SubscriptionEngine.get_user_entitlements(
        user["id"], context.plan, figures, overrides=context.overrides
    )
    # Carried alongside the figures so a client renders a reason where a number is missing
    # instead of an invented zero.
    entitlements.usage_unavailable = unavailable
    return entitlements


async def release_unstarted_reservations(request: Any) -> int:
    """QUOTA-422-01: return every quota unit this request reserved. Only for a request refused
    before its handler ran (a 422 from body validation), so no compute was spent. Never raises:
    a failed release must not turn the user's 422 into a 500."""
    state = getattr(request, "state", None)
    pending = getattr(state, "quota_reservations", None) or []
    released = 0
    while pending:
        item = pending.pop()
        try:
            await usage_ledger.release(
                item["resource"], item["user_id"], supabase=item.get("supabase"),
                idempotency_key=item["key"],
            )
            released += 1
        except Exception as exc:  # pragma: no cover - logged, never raised
            logger.warning("Could not release the %s reservation for a 422: %s",
                           item.get("resource"), exc)
    return released
