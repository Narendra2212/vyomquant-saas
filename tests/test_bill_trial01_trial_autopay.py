"""BILL-TRIAL-01: the ten-day trial and the autopay mandate behind it.

WHAT IS BEING PROTECTED HERE, AND WHY EACH ASSERTION EARNS ITS PLACE
====================================================================
The product now sells ten days of a paid plan for the gateway's minimum charge, with a
Razorpay Subscription holding a standing mandate that debits the full published price on day
ten. That shape has four ways to lose a customer money or lie to them, and there is a class
below for each:

1. **The trial is advertised without the charge that follows it.** A "₹1 for 10 days" line
   with the ₹999 debit absent from the screen is the dark pattern this feature is most likely
   to acquire by accident, because the shorter sentence is the more appealing one.
   ``trial_terms`` is built so the two figures cannot be separated, and
   ``TestTheOfferIsStatedWholeOrNotAtAll`` holds that.

2. **A plan is trialled that cannot be charged on day ten.** Free is ₹0 and the ``scale``
   tier is quoted per agreement, so neither has an amount for a mandate to debit. Eligibility
   is DERIVED from the price list rather than listed, and ``TestWhichPlansMayBeTrialled``
   pins the derivation so a new plan cannot be silently omitted or wrongly included.

3. **The customer cancels and is charged anyway.** This is the expensive one. Cancellation
   must reach Razorpay BEFORE local state moves, and inside the trial window it must cancel
   immediately rather than at cycle end — because the "cycle end" during a trial IS the
   moment of the first debit. ``TestCancellingBeatsTheCharge`` covers both.

4. **A trial becomes a state with no exit.** The predecessor of this feature was forbidden
   outright for exactly this reason (see ``test_billing_lifecycle_surface.py``). Conversion
   and lapse are the two exits, and ``TestATrialAlwaysEnds`` asserts the lapse sweep both
   exists and refuses to strip a customer whose payment actually succeeded.

Every test here is behavioural or structural over real code paths. None of them asserts that
a mock returned what it was told to return, which is the failure mode the lifecycle surface
test file documents at length.
"""

from __future__ import annotations

import ast
import asyncio
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import pytest

from backend_app.core import plan_expiry
from backend_app.core.billing_lifecycle import BillingLifecycle, SubscriptionStatus
from backend_app.core.razorpay_subscriptions import (
    DEBITING_STATES,
    can_still_debit,
    map_state,
    trial_start_at,
)
from backend_app.core.subscription_dependencies import (
    _REVOKING_STATUSES,
    _one_time_period_has_lapsed,
)
from backend_app.core.subscription_engine import (
    TRIAL_DAYS,
    TRIAL_PRICE_MINOR_DEFAULT,
    Plan,
    SubscriptionEngine,
    trial_price_minor,
)

REPO = Path(__file__).resolve().parents[1]
BACKEND = REPO / "backend_app"

#: Every currency the platform can CHARGE in. Imported rather than retyped so a change to the
#: chargeable set is covered here automatically.
from backend_app.core.fx_service import DEFAULT_RAZORPAY_CHECKOUT_CURRENCIES


# ══════════════════════════════════════════════════════════════════════════
# 1. The offer is stated whole, or not at all
# ══════════════════════════════════════════════════════════════════════════


class TestTheOfferIsStatedWholeOrNotAtAll:
    """``trial_terms`` cannot describe a trial without the charge that follows it."""

    def test_the_trial_charge_and_the_renewal_charge_arrive_together(self):
        terms = SubscriptionEngine.trial_terms("pro", "month", "INR")
        assert terms is not None
        # Both figures, in one payload, so a template cannot hold one without the other being
        # in reach. This is the whole structural defence against the dark pattern.
        assert terms["trial_amount_minor"] == trial_price_minor("INR")
        assert terms["renewal_amount_minor"] == 99900, (
            "the renewal figure must be the plan's published monthly price, which is what the "
            "mandate debits on day ten"
        )
        assert terms["trial_days"] == TRIAL_DAYS
        assert terms["autopay"] is True, (
            "a payload that does not say autopay is involved describes a free trial, which "
            "this is not"
        )

    def test_the_renewal_figure_is_null_rather_than_guessed_when_unknown(self):
        """A currency the catalogue does not publish yields ``None``, never a substitute.

        ``PricingService`` passes the FX-converted figure in for those currencies. When nobody
        passes one and the catalogue has none, the honest answer is null -- a wrong auto-debit
        figure on screen is worse than a missing one, and `lib/trialState.js` renders no panel
        at all rather than a partial one.
        """
        terms = SubscriptionEngine.trial_terms("pro", "month", "JPY")
        assert terms is not None
        assert terms["renewal_amount_minor"] is None

    def test_an_explicitly_supplied_renewal_figure_is_used_verbatim(self):
        """The FX path's figure wins over the catalogue's, because it is what will be charged."""
        terms = SubscriptionEngine.trial_terms(
            "pro", "month", "EUR", renewal_amount_minor=1234
        )
        assert terms["renewal_amount_minor"] == 1234

    def test_the_annual_interval_quotes_the_annual_price(self):
        monthly = SubscriptionEngine.trial_terms("pro", "month", "INR")
        annual = SubscriptionEngine.trial_terms("pro", "year", "INR")
        assert annual["renewal_interval"] == "year"
        assert annual["renewal_amount_minor"] == 999000
        # The TRIAL charge does not change with the interval -- it is a gateway floor, not a
        # fraction of the plan price. An annual trial costing twelve times a monthly one would
        # be a price nobody decided.
        assert annual["trial_amount_minor"] == monthly["trial_amount_minor"]

    def test_the_price_source_is_not_published_or_fx(self):
        """The trial charge is neither a committed price point nor a conversion of one.

        ``PricingService`` uses ``published`` and ``fx``. Grouping the trial charge with either
        would let a surface present a gateway constraint as a price the business chose.
        """
        terms = SubscriptionEngine.trial_terms("starter", "month", "USD")
        assert terms["trial_price_source"] == "gateway_minimum"
        assert terms["trial_price_source"] not in ("published", "fx")


# ══════════════════════════════════════════════════════════════════════════
# 2. Which plans may be trialled
# ══════════════════════════════════════════════════════════════════════════


class TestWhichPlansMayBeTrialled:
    """Eligibility is derived from the price list, so a new plan cannot be forgotten."""

    def test_the_eligible_set_is_exactly_the_self_serve_paid_plans(self):
        assert SubscriptionEngine.trial_eligible_plans() == [
            Plan.STARTER.value,
            Plan.PRO.value,
            Plan.ENTERPRISE.value,
        ]

    def test_free_cannot_be_trialled_because_there_is_nothing_to_debit(self):
        assert SubscriptionEngine.trial_terms(Plan.FREE.value, "month", "INR") is None

    def test_the_custom_tier_cannot_be_trialled_because_it_has_no_published_price(self):
        """``scale`` is quoted per agreement, so no Razorpay Plan can be built for it."""
        config = SubscriptionEngine.get_plan_config(Plan.SCALE.value)
        assert config.is_custom_priced is True
        assert config.trial_eligible is False
        assert SubscriptionEngine.trial_terms(Plan.SCALE.value, "month", "INR") is None

    def test_eligibility_is_derived_and_not_a_hardcoded_list(self):
        """Every eligible plan has a positive base price; every ineligible one does not.

        This is the property the derivation guarantees, asserted directly so that replacing
        ``PlanConfig.trial_eligible`` with a literal list -- the change that would reintroduce
        the "somebody forgot to update it" defect -- fails here.
        """
        for config in SubscriptionEngine.get_all_plans():
            has_self_serve_price = (
                not config.is_custom_priced and config.pricing.get("INR", 0) > 0
            )
            assert config.trial_eligible is has_self_serve_price, (
                f"{config.id}: trial_eligible={config.trial_eligible} but "
                f"self-serve price={has_self_serve_price}. Eligibility must follow the price "
                f"list, not a maintained list."
            )

    def test_an_unknown_plan_key_is_not_trial_eligible(self):
        assert SubscriptionEngine.trial_terms("not_a_plan", "month", "INR") is None


# ══════════════════════════════════════════════════════════════════════════
# 3. The trial price is the gateway floor, in every chargeable currency
# ══════════════════════════════════════════════════════════════════════════


class TestTheTrialPriceIsTheGatewayFloor:
    """One unit of the charge currency, never an FX conversion of ₹1."""

    @pytest.mark.parametrize("currency", sorted(DEFAULT_RAZORPAY_CHECKOUT_CURRENCIES))
    def test_every_chargeable_currency_is_priced_at_or_above_the_floor(self, currency):
        """Below 100 subunits Razorpay refuses the order, so nobody is charged at all.

        This is the assertion that makes the product decision enforceable: ₹1 ≈ $0.012, which
        is about one cent, and an FX conversion of the rupee price would land there. The floor
        is what the gateway will actually take.
        """
        assert trial_price_minor(currency) >= TRIAL_PRICE_MINOR_DEFAULT

    def test_the_floor_matches_the_routers_own_minimum(self):
        """The two constants must agree or checkout refuses its own trial amount.

        ``routers/billing.py`` guards every Razorpay call with ``RAZORPAY_MIN_AMOUNT_MINOR``.
        If the trial price fell below it, the guard would reject the trial before the gateway
        ever saw it -- a feature refused by its own validation.
        """
        from backend_app.routers.billing import RAZORPAY_MIN_AMOUNT_MINOR

        assert TRIAL_PRICE_MINOR_DEFAULT >= RAZORPAY_MIN_AMOUNT_MINOR

    def test_an_override_can_only_raise_the_price_never_lower_it(self, monkeypatch):
        """A sub-floor override would produce orders the gateway refuses.

        The override table exists for a currency whose real minimum is HIGHER than 100. Using
        it to go lower is the one way it could cause harm, so ``trial_price_minor`` clamps.
        """
        monkeypatch.setattr(
            "backend_app.core.subscription_engine.TRIAL_PRICE_MINOR_OVERRIDES",
            {"USD": 1, "AED": 500},
        )
        assert trial_price_minor("USD") == TRIAL_PRICE_MINOR_DEFAULT  # clamped up
        assert trial_price_minor("AED") == 500                        # honoured

    def test_currency_is_matched_case_insensitively(self):
        assert trial_price_minor("inr") == trial_price_minor("INR")
        assert trial_price_minor("") == TRIAL_PRICE_MINOR_DEFAULT


# ══════════════════════════════════════════════════════════════════════════
# 4. Cancelling beats the charge
# ══════════════════════════════════════════════════════════════════════════


class _FakeTable:
    """Minimal PostgREST-shaped recorder. Records the update payload; never asserts on it."""

    def __init__(self, store: Dict[str, Any], rows: List[Dict[str, Any]]):
        self._store = store
        self._rows = rows

    def update(self, payload):
        self._store["update"] = payload
        return self

    def select(self, *_a, **_k):
        return self

    def eq(self, *_a, **_k):
        return self

    def is_(self, *_a, **_k):
        return self

    def lt(self, *_a, **_k):
        return self

    def neq(self, *_a, **_k):
        return self

    def limit(self, *_a, **_k):
        return self

    def execute(self):
        class _R:
            data = self._rows

        return _R()


class _FakeSupabase:
    def __init__(self, rows=None):
        self.store: Dict[str, Any] = {}
        self._rows = rows or [{}]

    def table(self, _name):
        return _FakeTable(self.store, self._rows)


class TestCancellingBeatsTheCharge:
    """The promise is "cancel inside ten days and you are not charged". These hold it."""

    def test_the_cancel_route_calls_the_gateway_before_touching_local_state(self):
        """Provider-first ordering, asserted structurally over the real handler.

        A local-only cancellation on a recurring gateway means the page says "cancelled" while
        the card keeps being charged. This is asserted on the AST rather than by mocking,
        because the property is about ORDER of operations within one function and a mock-based
        test would pass whichever order the calls were written in.
        """
        tree = ast.parse((BACKEND / "routers" / "billing.py").read_text(encoding="utf-8"))
        handler = next(
            n for n in ast.walk(tree)
            if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
            and n.name == "cancel_subscription"
        )

        gateway_line = None
        local_line = None
        for node in ast.walk(handler):
            if not isinstance(node, ast.Call):
                continue
            attr = getattr(node.func, "attr", None)
            # `rzp_subs.cancel_subscription(...)` -- the mandate withdrawal.
            if attr == "cancel_subscription" and isinstance(node.func, ast.Attribute):
                owner = getattr(node.func.value, "id", None)
                if owner == "rzp_subs" and gateway_line is None:
                    gateway_line = node.lineno
                # `BillingLifecycle.cancel_subscription(...)` -- the local write.
                if owner == "BillingLifecycle" and local_line is None:
                    local_line = node.lineno

        assert gateway_line is not None, (
            "cancel_subscription no longer calls razorpay_subscriptions.cancel_subscription. "
            "A Razorpay Subscription holds a standing debit instruction; without this call the "
            "customer is told they cancelled and keeps being charged."
        )
        assert local_line is not None, "the local cancellation write is gone"
        assert gateway_line < local_line, (
            f"the local write (line {local_line}) precedes the gateway withdrawal "
            f"(line {gateway_line}). Local state must not move until the mandate is actually "
            f"withdrawn, or a failed gateway call leaves the UI claiming a cancellation that "
            f"did not happen."
        )

    def test_a_gateway_refusal_changes_nothing_locally(self):
        """The 502 path must not fall through to the local write.

        Structural, for the reason above: what matters is that the raise is INSIDE the except
        that wraps the gateway call, so no later statement in the function can run.
        """
        source = (BACKEND / "routers" / "billing.py").read_text(encoding="utf-8")
        assert "PROVIDER_CANCEL_FAILED" in source
        tree = ast.parse(source)
        handler = next(
            n for n in ast.walk(tree)
            if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
            and n.name == "cancel_subscription"
        )
        handlers_with_raise = [
            h for h in ast.walk(handler)
            if isinstance(h, ast.ExceptHandler)
            and any(isinstance(n, ast.Raise) for n in ast.walk(h))
        ]
        assert handlers_with_raise, (
            "no except handler in cancel_subscription raises. A gateway refusal that is "
            "logged and swallowed would continue into the local write."
        )

    def test_inside_the_trial_the_mandate_is_cancelled_immediately_not_at_cycle_end(self):
        """``at_cycle_end=not in_trial`` is the single most important expression here.

        During the trial the cycle end IS the first debit, so cancelling at cycle end would let
        that debit happen -- the customer asked not to be charged and would be charged anyway.
        """
        source = (BACKEND / "routers" / "billing.py").read_text(encoding="utf-8")
        assert "at_cycle_end=not in_trial" in source, (
            "the cancel route no longer varies at_cycle_end by trial state. If it passes "
            "at_cycle_end=True during a trial, the scheduled charge still happens and the "
            "central promise of this feature is broken."
        )

    def test_is_in_trial_closes_the_window_once_the_end_date_has_passed(self):
        """A stale ``trialing`` row must not keep offering "cancel before you are charged"."""
        past = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
        future = (datetime.now(timezone.utc) + timedelta(days=3)).isoformat()
        assert BillingLifecycle.is_in_trial("trialing", future) is True
        assert BillingLifecycle.is_in_trial("trialing", past) is False
        assert BillingLifecycle.is_in_trial("active", future) is False

    def test_an_unreadable_trial_end_keeps_the_cancel_window_open(self):
        """Fails in the direction that keeps the control on screen.

        Showing "cancel before you are charged" a few minutes late costs nothing. Hiding it
        from somebody about to be debited is the harm, so an unparseable date is treated as
        still-in-trial.
        """
        assert BillingLifecycle.is_in_trial("trialing", "not-a-date") is True

    @pytest.mark.asyncio
    async def test_clearing_the_gateway_subscription_is_opt_in(self):
        """``clear_gateway_subscription`` must not be inferred from ``cancel_at_period_end``.

        The two answer different questions -- whether access continues, and whether a debit
        instruction still exists -- so the caller sets the second only after the mandate is
        actually gone.
        """
        sb = _FakeSupabase()
        await BillingLifecycle.cancel_subscription(
            user_id="u1", cancel_at_period_end=True, supabase=sb
        )
        assert "gateway_subscription_id" not in sb.store["update"]

        sb2 = _FakeSupabase()
        await BillingLifecycle.cancel_subscription(
            user_id="u1",
            cancel_at_period_end=True,
            supabase=sb2,
            clear_gateway_subscription=True,
        )
        assert sb2.store["update"]["gateway_subscription_id"] is None
        assert sb2.store["update"]["autopay_state"] == "cancelled"
        # The trial end date is evidence that the cancellation beat the charge, so it stays.
        assert "trial_end_date" not in sb2.store["update"]

    def test_resume_refuses_for_a_gateway_subscription(self):
        """A withdrawn Razorpay mandate cannot be reinstated, and the route says so."""
        source = (BACKEND / "routers" / "billing.py").read_text(encoding="utf-8")
        assert "SUBSCRIPTION_CANNOT_BE_RESUMED" in source, (
            "resume no longer refuses for an autopay subscriber. Clearing "
            "cancel_at_period_end locally would claim a renewal the gateway will not perform."
        )


# ══════════════════════════════════════════════════════════════════════════
# 5. A trial always ends
# ══════════════════════════════════════════════════════════════════════════


class _SweepTable:
    """Records updates per table and answers selects from a scripted result."""

    def __init__(self, name, state):
        self.name = name
        self.state = state

    def select(self, *_a, **_k):
        return self

    def update(self, payload):
        self.state["updates"].append((self.name, payload))
        return self

    def eq(self, *_a, **_k):
        return self

    def neq(self, *_a, **_k):
        return self

    def is_(self, *_a, **_k):
        return self

    def lt(self, *_a, **_k):
        return self

    def limit(self, *_a, **_k):
        return self

    def execute(self):
        rows = self.state["rows"].get(self.name, [])
        if self.state["updates"] and self.state["updates"][-1][0] == self.name:
            # An update's `.execute()` reports which rows it touched.
            class _R:
                data = self.state["update_result"]

            return _R()

        class _R:
            data = rows

        return _R()


class _SweepClient:
    def __init__(self, rows, update_result=None):
        self.state = {
            "rows": rows,
            "updates": [],
            "update_result": update_result if update_result is not None else [{"id": "u1"}],
        }

    def table(self, name):
        return _SweepTable(name, self.state)


class TestATrialAlwaysEnds:
    """The invariant the old "no trial" ratchet actually protected: a state with an exit."""

    def test_the_lapse_sweep_exists_and_is_wired_into_the_loop(self):
        tree = ast.parse((BACKEND / "core" / "plan_expiry.py").read_text(encoding="utf-8"))
        defined = {
            n.name for n in ast.walk(tree)
            if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
        }
        assert "expire_dead_trials" in defined
        called = [
            n for n in ast.walk(tree)
            if isinstance(n, ast.Call) and getattr(n.func, "id", None) == "expire_dead_trials"
        ]
        assert called, "expire_dead_trials is defined but never called, so it never runs"

    @pytest.mark.asyncio
    async def test_a_trial_that_never_converted_is_downgraded(self):
        past = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
        client = _SweepClient(
            rows={
                "profiles": [
                    {
                        "id": "u1",
                        "subscription_tier": "pro",
                        "trial_end_date": past,
                        "gateway_subscription_id": None,
                    }
                ]
            }
        )
        expired = await plan_expiry.expire_dead_trials(client)
        assert expired == ["u1"]
        patch = dict(client.state["updates"][-1][1])
        assert patch["subscription_tier"] == "free"
        assert patch["subscription_status"] == "expired"
        # The flag stays SET. Clearing it would hand the account a second trial.
        assert "trial_consumed" not in patch

    @pytest.mark.asyncio
    async def test_a_converted_trial_keeps_its_plan_even_when_the_status_is_stale(self):
        """THE MOST IMPORTANT TEST IN THIS FILE.

        ``_apply_subscription_entitlement`` logs a failed profile write at CRITICAL and
        deliberately does not raise, so a customer can be successfully CHARGED while their
        ``subscription_status`` is still ``trialing``. If the sweep read the profile alone it
        would downgrade exactly those customers: charged and stripped, the worst pair of
        outcomes this feature can produce.
        """
        past = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()
        client = _SweepClient(
            rows={
                "profiles": [
                    {
                        "id": "u1",
                        "subscription_tier": "pro",
                        "trial_end_date": past,
                        "gateway_subscription_id": "sub_live",
                    }
                ],
                "billing_subscriptions": [{"state": "active"}],
            }
        )
        expired = await plan_expiry.expire_dead_trials(client)
        assert expired == [], "a paying subscriber was downgraded by the trial sweep"
        patches = [p for (_t, p) in client.state["updates"]]
        assert patches, "the stale status was not corrected"
        assert all(p.get("subscription_tier") != "free" for p in patches), (
            "the sweep downgraded the tier of a subscription the ledger reports as active"
        )
        assert patches[-1]["subscription_status"] == "active"

    @pytest.mark.asyncio
    async def test_an_unreadable_ledger_revokes_nothing(self):
        """An unreadable record is not evidence of non-payment. Fails closed, like the gates."""
        past = (datetime.now(timezone.utc) - timedelta(days=2)).isoformat()

        class _Broken(_SweepClient):
            def table(self, name):
                if name == "billing_subscriptions":
                    raise RuntimeError("ledger unavailable")
                return super().table(name)

        client = _Broken(
            rows={
                "profiles": [
                    {
                        "id": "u1",
                        "subscription_tier": "pro",
                        "trial_end_date": past,
                        "gateway_subscription_id": "sub_x",
                    }
                ]
            }
        )
        assert await plan_expiry.expire_dead_trials(client) == []

    @pytest.mark.asyncio
    async def test_a_missing_table_is_reported_and_revokes_nothing(self):
        """Migration 083 not applied must not turn into a mass downgrade."""

        class _NoTable:
            def table(self, _name):
                raise RuntimeError('relation "profiles" column does not exist')

        assert await plan_expiry.expire_dead_trials(_NoTable()) == []

    def test_a_trialing_account_is_entitled(self):
        """The customer paid for these ten days; revoking would withhold what was sold."""
        assert "trialing" not in _REVOKING_STATUSES
        assert SubscriptionStatus.TRIALING not in _REVOKING_STATUSES

    def test_a_halted_mandate_does_not_revoke_mid_period(self):
        """Collection failed, but the period already paid for has not ended."""
        assert "halted" not in _REVOKING_STATUSES


# ══════════════════════════════════════════════════════════════════════════
# 6. Who owns the period
# ══════════════════════════════════════════════════════════════════════════


class TestTheGatewayOwnsASubscriptionsPeriod:
    """A late webhook must not downgrade a customer whose card was charged on time."""

    def test_a_gateway_subscription_is_never_lapsed_by_the_per_request_read(self):
        past = (datetime.now(timezone.utc) - timedelta(days=5)).isoformat()
        one_time = {"payment_provider": "razorpay", "next_billing_date": past}
        with_mandate = {**one_time, "gateway_subscription_id": "sub_1"}

        assert _one_time_period_has_lapsed(one_time) is True
        assert _one_time_period_has_lapsed(with_mandate) is False, (
            "a subscription whose charge webhook is late was treated as lapsed, which "
            "downgrades a paying customer mid-charge"
        )

    def test_the_one_time_sweep_excludes_gateway_rows(self):
        """Asserted on the source: the exclusion must be in the SELECT and in the UPDATE.

        Re-asserting it in the update is what stops a row that acquired a mandate between the
        two statements from being downgraded.
        """
        source = (BACKEND / "core" / "plan_expiry.py").read_text(encoding="utf-8")
        occurrences = source.count('is_("gateway_subscription_id", "null")')
        assert occurrences >= 2, (
            f"the gateway exclusion appears {occurrences} time(s) in plan_expiry.py; it is "
            f"needed in both the select and the conditional update, or a subscription "
            f"authenticated mid-sweep is downgraded."
        )

    def test_the_entitlement_read_asks_for_the_ownership_column(self):
        """Without it in the column set, ``_one_time_period_has_lapsed`` cannot see a mandate."""
        from backend_app.core.subscription_dependencies import _PROFILE_COLUMN_SETS

        assert any("gateway_subscription_id" in cols for cols in _PROFILE_COLUMN_SETS)
        # And it must be in the WIDEST set only, so a database without migration 083 degrades
        # instead of failing every gated request.
        assert "gateway_subscription_id" not in _PROFILE_COLUMN_SETS[-1]


# ══════════════════════════════════════════════════════════════════════════
# 7. Gateway state translation
# ══════════════════════════════════════════════════════════════════════════


class TestGatewayStateTranslation:
    """Two opposite biases, each chosen for what it protects."""

    def test_authenticated_is_the_trial_window(self):
        """The mandate exists and the cycle has not started -- which is what a trial is."""
        assert map_state("authenticated") == "trialing"

    def test_an_unknown_state_never_resolves_to_active(self):
        """Resolving optimistically would grant entitlement on a word this build cannot read."""
        assert map_state("some_future_state") is None
        assert map_state(None) is None
        assert map_state(42) is None

    def test_an_unknown_state_is_assumed_to_still_debit(self):
        """The OPPOSITE bias, deliberately: declining to cancel a live mandate is the harm."""
        assert can_still_debit("some_future_state") is True
        assert can_still_debit(None) is True
        assert can_still_debit("cancelled") is False
        assert can_still_debit("completed") is False
        assert can_still_debit("expired") is False

    def test_halted_is_distinct_from_past_due(self):
        """One resolves itself; the other needs the customer to act. Collapsing them hides that."""
        assert map_state("pending") == "past_due"
        assert map_state("halted") == "halted"

    def test_the_debiting_set_matches_the_schema_predicate(self):
        """``uq_billing_subscriptions_one_live_per_user`` lists the same states.

        A state the index counts as live but this module does not would let a second mandate be
        attempted and then refused by the database -- failing a checkout after the gateway call.
        """
        migration = (
            BACKEND / "migrations" / "083_bill_trial01_trial_autopay_subscriptions.sql"
        ).read_text(encoding="utf-8")
        marker = "CREATE UNIQUE INDEX IF NOT EXISTS uq_billing_subscriptions_one_live_per_user"
        start = migration.index(marker)
        predicate = migration[start:start + 400]
        for state in DEBITING_STATES:
            assert f"'{state}'" in predicate, (
                f"state {state!r} is in DEBITING_STATES but not in the "
                f"uq_billing_subscriptions_one_live_per_user predicate"
            )


# ══════════════════════════════════════════════════════════════════════════
# 8. The ten days
# ══════════════════════════════════════════════════════════════════════════


class TestTheTenDays:
    """The window is ten days, and the gateway date is computed in exactly one place."""

    def test_the_trial_is_ten_days(self):
        assert TRIAL_DAYS == 10

    def test_the_calendar_answer_is_ten_days_out(self):
        start = datetime(2026, 1, 1, tzinfo=timezone.utc)
        assert BillingLifecycle.trial_end(start) == datetime(2026, 1, 11, tzinfo=timezone.utc)

    def test_the_gateway_date_carries_skew_headroom_and_is_never_earlier(self):
        """Razorpay evaluates ``start_at`` on its own clock and rejects one too close to now.

        The headroom must only ever push the date LATER -- an earlier date would shorten the
        advertised ten days.
        """
        start = datetime(2026, 1, 1, tzinfo=timezone.utc)
        gateway = trial_start_at(start)
        calendar = BillingLifecycle.trial_end(start)
        assert gateway >= calendar
        assert (gateway - calendar) < timedelta(hours=1), (
            "the skew headroom has grown beyond an hour, which starts to misstate the window"
        )

    def test_a_naive_datetime_is_read_as_utc_by_both(self):
        """A naive local timestamp is the classic way two callers disagree about a date."""
        naive = datetime(2026, 1, 1)
        assert BillingLifecycle.trial_end(naive).tzinfo is not None
        assert trial_start_at(naive).tzinfo is not None


# ══════════════════════════════════════════════════════════════════════════
# 9. The checkout contract
# ══════════════════════════════════════════════════════════════════════════


class TestTheCheckoutContract:
    """A mandate is never registered for a caller that did not ask for one."""

    def test_start_trial_defaults_to_false(self):
        """A schema default of True would convert every existing client to autopay silently."""
        from backend_app.core.schemas import CheckoutRequest

        assert CheckoutRequest(tier="pro").start_trial is False

    def test_the_two_verifiers_sign_different_strings(self):
        """Order: ``order_id|payment_id``. Subscription: ``payment_id|subscription_id``.

        Different fields AND the opposite order. One verifier covering both would compute a
        mismatch on genuine callbacks and log them as possible forgeries.
        """
        source = (BACKEND / "routers" / "billing.py").read_text(encoding="utf-8")
        assert "{body.razorpay_order_id}|{body.razorpay_payment_id}" in source
        assert "{body.razorpay_payment_id}|{body.razorpay_subscription_id}" in source

    def test_the_trial_response_reports_the_trial_charge_not_the_renewal(self):
        """``amount`` is what the customer is about to be debited, and must be the floor.

        The client renders "you will be charged <amount>" from this field. A trial reporting
        the recurring figure there would tell the customer they are about to pay the full plan
        price.
        """
        tree = ast.parse((BACKEND / "routers" / "billing.py").read_text(encoding="utf-8"))
        handler = next(
            n for n in ast.walk(tree)
            if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
            and n.name == "create_checkout_session"
        )
        # The dict literal that carries `is_trial: True` is the trial response.
        trial_returns = [
            n for n in ast.walk(handler)
            if isinstance(n, ast.Dict)
            and any(
                isinstance(k, ast.Constant) and k.value == "is_trial"
                for k in n.keys
            )
            and any(
                isinstance(k, ast.Constant) and k.value == "is_trial"
                and isinstance(v, ast.Constant) and v.value is True
                for k, v in zip(n.keys, n.values)
            )
        ]
        assert trial_returns, "no trial response dict found in create_checkout_session"
        payload = trial_returns[0]
        keys = {k.value for k in payload.keys if isinstance(k, ast.Constant)}
        for required in ("amount", "trial_amount", "renewal_amount", "trial_end", "autopay"):
            assert required in keys, (
                f"the trial checkout response omits {required!r}. The trial charge, the "
                f"renewal charge and the debit date must all be stated together."
            )
        amount_value = next(
            v for k, v in zip(payload.keys, payload.values)
            if isinstance(k, ast.Constant) and k.value == "amount"
        )
        assert isinstance(amount_value, ast.Name) and amount_value.id == "trial_amount", (
            "the trial response's `amount` is not `trial_amount`. The client renders this as "
            "the charge about to be taken."
        )

    def test_an_ineligible_trial_request_still_reports_which_path_was_taken(self):
        source = (BACKEND / "routers" / "billing.py").read_text(encoding="utf-8")
        assert '"is_trial": False' in source
        assert "trial_unavailable_reason" in source
        assert "trial_unavailable_message" in source


# ══════════════════════════════════════════════════════════════════════════
# 10. Every column this feature writes is actually declared
# ══════════════════════════════════════════════════════════════════════════


class TestEveryColumnWrittenIsDeclared:
    """Replaces the schema coverage BILL-TRIAL-01 cost ``test_schema_table_reference_drift``.

    WHY THIS CLASS EXISTS, STATED PRECISELY
    =======================================
    That suite resolves a ``.update(...)`` call site only when its payload is a LITERAL dict,
    and counts the rest as a blind spot under ``MAX_UNRESOLVABLE_COLUMN_CALL_SITES``. This
    feature added two sites it cannot resolve:

      * ``_update_subscription_row`` -- a generic helper whose patch comes from eight different
        call sites in the webhook handler.
      * ``_apply_subscription_entitlement`` -- a patch whose keys depend on whether this is a
        trial and whether a period end is known.

    NEITHER CAN BE MADE LITERAL WITHOUT MAKING THE CODE WRONG. A literal dict would have to
    name every key on every path, which means writing ``None`` for the absent ones -- and
    ``next_billing_date: None`` does not mean "leave it alone", it means "clear the date".
    Forcing the shape the guard prefers would wipe a real debit date off a profile.

    So the pin was raised by two and the coverage is replaced HERE, exactly rather than
    generically: these tests read the keys straight out of the AST and check them against the
    same ``_declared_columns`` oracle the drift suite uses. The risk the generic guard was
    covering -- a mistyped column name reaching a money path undetected -- is covered, and it
    is covered for precisely the two sites that lost it.
    """

    @staticmethod
    def _declared(table: str) -> set:
        from tests.test_schema_table_reference_drift import _declared_columns

        columns, _types, _created, _altered = _declared_columns()
        return set(columns.get(table, set()))

    @staticmethod
    def _billing_tree():
        return ast.parse((BACKEND / "routers" / "billing.py").read_text(encoding="utf-8"))

    def test_the_oracle_can_see_the_new_tables(self):
        """A guard that resolves nothing passes everything, so the oracle is checked first."""
        declared = self._declared("billing_subscriptions")
        assert "gateway_subscription_id" in declared, (
            "the schema oracle does not see billing_subscriptions. Migration 083 may not be "
            "parsed, in which case the two tests below would pass vacuously."
        )
        assert "trial_consumed" in self._declared("profiles")
        assert "kind" in self._declared("billing_invoices")

    def test_every_key_written_to_billing_subscriptions_is_declared(self):
        """Keys reach that table two ways: ``_update_subscription_row`` and the create insert."""
        declared = self._declared("billing_subscriptions")
        tree = self._billing_tree()

        written: Dict[str, int] = {}
        for node in ast.walk(tree):
            # `_update_subscription_row(sb, id, {"state": ..., ...})` -- the third argument.
            if (
                isinstance(node, ast.Call)
                and getattr(node.func, "id", None) == "_update_subscription_row"
            ):
                for arg in node.args:
                    if isinstance(arg, ast.Dict):
                        for key in arg.keys:
                            if isinstance(key, ast.Constant) and isinstance(key.value, str):
                                written[key.value] = node.lineno
                        # A `**{...}` spread inside the literal carries keys too.
                        for value in arg.values:
                            if isinstance(value, ast.Dict):
                                for key in value.keys:
                                    if isinstance(key, ast.Constant):
                                        written[key.value] = node.lineno

        assert written, (
            "no literal patch keys were found at any _update_subscription_row call site. "
            "Either the helper was renamed or the patches stopped being literals, and in "
            "both cases this test has stopped checking anything."
        )

        undeclared = {k: line for k, line in written.items() if k not in declared}
        assert undeclared == {}, (
            f"billing.py writes undeclared column(s) to billing_subscriptions: "
            f"{undeclared}. Declared: {sorted(declared)}. PostgREST rejects the whole "
            f"statement on an undefined column, and these writes are best-effort -- so the "
            f"failure would be a log line on a money path, not an error anybody sees."
        )

    def test_every_key_written_to_profiles_by_the_subscription_path_is_declared(self):
        """``_apply_subscription_entitlement``'s patch, read key by key out of the function."""
        declared = self._declared("profiles")
        tree = self._billing_tree()

        handler = next(
            n for n in ast.walk(tree)
            if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
            and n.name == "_apply_subscription_entitlement"
        )

        written: Dict[str, int] = {}
        for node in ast.walk(handler):
            # The literal `patch: Dict[str, Any] = {...}` initialiser.
            if isinstance(node, ast.Dict):
                for key in node.keys:
                    if isinstance(key, ast.Constant) and isinstance(key.value, str):
                        written[key.value] = node.lineno
            # And every `patch["column"] = ...` added conditionally afterwards.
            if isinstance(node, ast.Subscript) and isinstance(node.slice, ast.Constant):
                owner = getattr(node.value, "id", None)
                if owner == "patch" and isinstance(node.slice.value, str):
                    written[node.slice.value] = node.lineno

        assert written, "no patch keys found in _apply_subscription_entitlement"
        # The metadata dict passed to `_apply_billing_entitlement` is not a profiles payload;
        # its keys are gateway facts, not columns. Excluded by name rather than by guessing.
        not_columns = {"interval", "subscription_id"}
        undeclared = {
            k: line for k, line in written.items()
            if k not in declared and k not in not_columns
        }
        assert undeclared == {}, (
            f"_apply_subscription_entitlement writes undeclared profiles column(s): "
            f"{undeclared}. This write happens AFTER the customer has been charged and its "
            f"failure is logged rather than raised, so an undefined column here means the "
            f"trial end date and the next debit date are silently never shown."
        )

    def test_the_trial_columns_the_entitlements_read_asks_for_are_declared(self):
        """A select naming an undefined column fails the WHOLE read, not just that column."""
        declared = self._declared("profiles")
        source = (BACKEND / "routers" / "billing.py").read_text(encoding="utf-8")
        marker = "trial_end_date,autopay_state,gateway_subscription_id,trial_consumed"
        assert marker in source, (
            "the entitlements read no longer asks for the trial columns, so the billing page "
            "cannot render a trial panel at all."
        )
        for column in marker.split(","):
            assert column in declared, (
                f"the entitlements read asks profiles for {column!r}, which no migration "
                f"declares. PostgREST fails the whole select on it, which would take the "
                f"subscription status and renewal date down with it."
            )
