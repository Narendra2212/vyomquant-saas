"""``core.billing_lifecycle`` advertises only what this product actually performs.

WHY THIS FILE EXISTS
    ``BillingLifecycle`` used to carry 12 classmethods. Ten of them had NO production
    caller: ``start_trial``, ``calculate_trial_end_date``, ``check_trial_expiry``,
    ``calculate_grace_period_end_date``, ``check_subscription_expiry``,
    ``activate_subscription``, ``upgrade_subscription``, ``downgrade_subscription``,
    ``renew_subscription`` and ``calculate_next_billing_date``. They were driven only by
    three audit test files, each against a Supabase mock, each asserting the method's own
    return dict (``act["status"] == "active"``) -- so they proved the library returned what
    it said it returned and nothing about what the product does.

    That mattered, because the class docstring advertised a trial, an upgrade path, a
    downgrade path, a renewal and a grace period, and a reader had every reason to believe
    a 14-day trial existed. It did not. Nothing ever wrote ``SubscriptionStatus.TRIAL`` or
    ``SubscriptionStatus.GRACE_PERIOD``.

    ``renew_subscription`` is the one that deserves naming individually, because it DID have
    a caller: ``billing.py:2883`` at the branch point -- inside ``stripe_webhook()``'s
    ``invoice.payment_succeeded`` branch, immediately after ``stripe.Subscription.retrieve``.
    Stripe recurred, so Stripe had renewals to handle. Razorpay orders are one-time, there
    is no ``invoice.payment_succeeded`` equivalent, and that handler is gone, so the caller
    went with the provider rather than being orphaned.

    ``calculate_next_billing_date`` was additionally a live money bug: it built the next
    period by substituting the month, so 31 January raised ``ValueError: day is out of range
    for month``. ``add_billing_period`` -- which IS called, by ``_record_plan_period`` -- is
    calendar-safe and is what survived.

WHAT THE PRODUCT ACTUALLY DOES, SO THE ABSENCES ABOVE ARE READ CORRECTLY
    * Activation: the Razorpay webhook calls ``_apply_billing_entitlement``, which writes
      ``profiles.subscription_tier``, and ``_record_plan_period``, which writes the period.
    * Renewal: by RE-PURCHASE. Buying the same plan again extends from the current period
      end rather than from today (``_record_plan_period``'s ``previous_plan == item_key``
      branch), so renewing early never costs the buyer time. There is no standing
      instruction at the gateway, so nothing charges a card automatically.
    * Expiry: ``core.subscription_dependencies._one_time_period_has_lapsed`` stops honouring
      the tier once ``next_billing_date`` passes, and ``core.plan_expiry`` persists the
      downgrade to free.
    * Cancel / resume: local state changes, which is why ``cancel_subscription`` survived.
    * Grace period, proration on upgrade, scheduled downgrade at period end: NONE OF THESE
      EXIST. A plan change takes effect when the new plan is paid for.

WHAT BILL-TRIAL-01 CHANGED, AND WHY THIS FILE DID NOT SIMPLY LOSE TWO TESTS
    A trial now exists: ten days of a paid plan for the gateway's minimum charge, with a
    Razorpay SUBSCRIPTION holding an autopay mandate that debits the full price on day ten.
    So two assertions in this file were asserting the absence of a shipped feature, and both
    have been rewritten rather than deleted — deleting them would have removed the ratchet
    along with the stale fact.

    The distinction that matters is WHY the original test forbade writing
    ``SubscriptionStatus.TRIAL``. Its own docstring gave the reason, and it was not "a trial
    is wrong": it was *"nothing expires a trial and nothing ends a grace period, so a profile
    written into either would stay there."* The objection was to a state with no exit. A trial
    now has two exits — ``subscription.charged`` converts it, and
    ``core.plan_expiry.expire_dead_trials`` lapses one that never converted — so the condition
    the test was protecting is satisfied, and the test now asserts THAT rather than asserting
    the feature's absence. ``GRACE_PERIOD`` still has no exit and is still forbidden.

This file is a ratchet on that surface. It is deliberately a structural test: the point is
what the module OFFERS, which is a question about its surface, not about a return value.
"""
from __future__ import annotations

import ast
import inspect
from pathlib import Path

import pytest

from backend_app.core.billing_lifecycle import BillingLifecycle, SubscriptionStatus

REPO = Path(__file__).resolve().parents[1]
BACKEND = REPO / "backend_app"

#: Everything the product calls. Every one is reached from the Razorpay webhook's grant path,
#: the cancel route, the entitlements read or the expiry sweep; none is a mock-only
#: convenience. ``PRODUCTION_CALLERS`` below names the caller for each, and
#: ``test_every_lifecycle_method_has_a_production_caller`` proves the naming is not just a
#: comment.
EXPECTED_SURFACE = {
    "add_billing_period",
    "cancel_subscription",
    # BILL-TRIAL-01.
    "trial_end",
    "is_in_trial",
}

#: Method -> a backend module that calls it. This is the evidence the surface is real, and it
#: is checked rather than trusted: the original defect this file exists to prevent was a
#: lifecycle library whose methods only tests invoked, and a hand-written list of claimed
#: callers would reproduce it one level up.
PRODUCTION_CALLERS = {
    "add_billing_period": ("routers/billing.py",),
    "cancel_subscription": ("routers/billing.py",),
    "trial_end": ("routers/billing.py",),
    "is_in_trial": ("routers/billing.py",),
}

#: Removed because no production code called them. Re-adding any of these means wiring a
#: real caller in the same change, not restoring a library for tests to drive.
REMOVED_BECAUSE_UNCALLED = {
    "activate_subscription",
    "calculate_grace_period_end_date",
    "calculate_next_billing_date",
    "calculate_trial_end_date",
    "check_subscription_expiry",
    "check_trial_expiry",
    "downgrade_subscription",
    "renew_subscription",
    "start_trial",
    "upgrade_subscription",
}


def _public_methods() -> set[str]:
    return {
        name
        for name, _member in inspect.getmembers(
            BillingLifecycle, predicate=lambda m: inspect.isfunction(m) or inspect.ismethod(m)
        )
        if not name.startswith("_")
    }


def test_the_surface_is_exactly_what_the_product_calls():
    assert _public_methods() == EXPECTED_SURFACE, (
        "BillingLifecycle's public surface changed. If a method was ADDED, wire its "
        "production caller in the same change and add it to EXPECTED_SURFACE *and* to "
        "PRODUCTION_CALLERS; a lifecycle operation that only tests invoke is how this class "
        "came to advertise a 14-day trial the product did not have."
    )


@pytest.mark.parametrize("method", sorted(EXPECTED_SURFACE))
def test_every_lifecycle_method_has_a_production_caller(method):
    """The surface is justified by callers, and the claim is checked rather than asserted.

    This is the test that would have caught the original defect at the time: ten methods
    present, zero callers. Adding a method to ``EXPECTED_SURFACE`` is not enough to satisfy
    it — something under ``backend_app/`` has to actually invoke it.
    """
    modules = PRODUCTION_CALLERS.get(method)
    assert modules, (
        f"{method} is in EXPECTED_SURFACE but names no production caller in "
        f"PRODUCTION_CALLERS. Name the module that calls it."
    )

    found: list[str] = []
    for rel in modules:
        path = BACKEND / rel
        assert path.exists(), f"PRODUCTION_CALLERS names {rel}, which does not exist"
        tree = ast.parse(path.read_text(encoding="utf-8", errors="replace"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and getattr(node.func, "attr", None) == method:
                found.append(f"{rel}:{node.lineno}")

    assert found, (
        f"BillingLifecycle.{method} is on the public surface and PRODUCTION_CALLERS claims "
        f"{', '.join(modules)} calls it, but no call site was found. Either wire the caller "
        f"or remove the method — a lifecycle operation only tests invoke is exactly what "
        f"this file exists to prevent."
    )


@pytest.mark.parametrize("name", sorted(REMOVED_BECAUSE_UNCALLED))
def test_an_uncalled_lifecycle_operation_has_not_come_back(name):
    assert not hasattr(BillingLifecycle, name), (
        f"BillingLifecycle.{name} is back. It previously existed with no production caller. "
        "If the product now genuinely performs this operation, the caller is the evidence "
        "for that and belongs in the same commit."
    )


def _subscription_status_readers(*attrs: str) -> list[str]:
    """Every ``SubscriptionStatus.<attr>`` attribute access under ``backend_app/``.

    Matches attribute ACCESS only, never the bare ``TRIAL = "trial"`` assignment target, so
    the enum's own declaration is not counted as a use of it.
    """
    wanted = set(attrs)
    readers: list[str] = []
    for path in sorted(BACKEND.rglob("*.py")):
        try:
            tree = ast.parse(path.read_text(encoding="utf-8", errors="replace"))
        except SyntaxError:
            continue
        rel = path.relative_to(REPO).as_posix()
        for node in ast.walk(tree):
            if not isinstance(node, ast.Attribute):
                continue
            if node.attr not in wanted:
                continue
            if getattr(node.value, "id", None) != "SubscriptionStatus":
                continue
            readers.append(f"{rel}:{node.lineno} reads SubscriptionStatus.{node.attr}")
    return readers


def test_nothing_in_the_backend_writes_a_grace_period_status():
    """``GRACE_PERIOD`` is retained as vocabulary and must stay unwritten.

    It is kept because a missing attribute is a harder failure than an unused one -- a stale
    reader asking for it should get a string, not an ``AttributeError`` inside a payment
    handler. But if anything ever starts WRITING it, the product acquires a state with no
    code to leave it: nothing ends a grace period, so a profile written into one would stay
    there.

    THIS TEST USED TO COVER ``TRIAL`` TOO, AND NO LONGER DOES, because the reason above
    stopped applying to it. BILL-TRIAL-01 gave the trial two exits --
    ``subscription.charged`` converts it and ``core.plan_expiry.expire_dead_trials`` lapses
    one that never converted -- and ``test_a_written_trial_status_has_a_way_out`` asserts
    both still exist. Razorpay's own retry schedule is the dunning model, so a grace period
    has neither an entrance nor an exit and remains forbidden.
    """
    assert SubscriptionStatus.GRACE_PERIOD == "grace_period"

    writers = _subscription_status_readers("GRACE_PERIOD")
    assert writers == [], (
        "SubscriptionStatus.GRACE_PERIOD is referenced in backend code:\n  "
        + "\n  ".join(writers)
        + "\nThere is no grace period in this product: nothing starts one and, more "
          "importantly, nothing ends one. A profile written into it would stay in it. "
          "Razorpay's own T+1/T+2/T+3 retry schedule is the dunning model; a second grace "
          "period layered on top would mean two systems deciding when a customer is past due."
    )


def test_a_written_trial_status_has_a_way_out():
    """A trial state is permitted BECAUSE something ends it. That is the invariant.

    BILL-TRIAL-01. The predecessor of this test forbade writing ``SubscriptionStatus.TRIAL``
    outright, and its stated reason was not that a trial is wrong -- it was that "nothing
    expires a trial [...] so a profile written into [it] would stay there". A state with no
    exit is the defect; the trial itself is a product decision.

    So the ratchet is inverted rather than dropped. The trial status may be written, and this
    asserts the two exits exist:

      * **Conversion** -- ``routers/billing.py`` handles ``subscription.charged`` and moves
        the account to ``ACTIVE``.
      * **Lapse** -- ``core.plan_expiry.expire_dead_trials`` downgrades a trial whose window
        closed without a charge.

    Remove either and a trial becomes the trap the original test was guarding against: an
    account holding a paid tier indefinitely with no payment behind it.
    """
    assert SubscriptionStatus.TRIALING == "trialing"
    # The deprecated spelling is retained for stale comparisons and must keep its value.
    assert SubscriptionStatus.TRIAL == "trial"

    # Exit 1: conversion, on the webhook.
    billing = (BACKEND / "routers" / "billing.py").read_text(encoding="utf-8")
    assert "subscription.charged" in billing, (
        "routers/billing.py no longer handles `subscription.charged`, so a trial has no "
        "conversion path: the gateway would debit the customer and the account would stay "
        "in `trialing` until the expiry sweep downgraded a PAYING subscriber."
    )

    # Exit 2: the lapse sweep, with a loop that actually runs it.
    expiry_path = BACKEND / "core" / "plan_expiry.py"
    expiry = expiry_path.read_text(encoding="utf-8")
    tree = ast.parse(expiry)
    defined = {
        n.name for n in ast.walk(tree)
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
    }
    assert "expire_dead_trials" in defined, (
        "core.plan_expiry.expire_dead_trials is gone. A trial that never converts would "
        "keep its paid tier forever -- the exact 'state with no exit' this file forbids."
    )
    called = [
        n.lineno for n in ast.walk(tree)
        if isinstance(n, ast.Call) and getattr(n.func, "id", None) == "expire_dead_trials"
    ]
    assert called, (
        "expire_dead_trials is defined but nothing in core/plan_expiry.py calls it, so the "
        "sweep never runs. A defined-but-uncalled lifecycle function is precisely what this "
        "file exists to catch."
    )


def test_the_real_activation_path_is_the_webhook_not_this_class():
    """The coverage the deleted tests appeared to give actually lives on the webhook path.

    Asserted so that "we deleted the activation tests" cannot be read as "activation is
    untested". The grant is applied by ``_apply_billing_entitlement`` and the paid period by
    ``_record_plan_period``, both reached from ``razorpay_webhook``; the behavioural tests
    for that path are ``test_billing_e2e.py``, ``test_bill01_razorpay_plans_expire.py`` and
    ``test_subscription_renewal_regression.py``.
    """
    billing = (BACKEND / "routers" / "billing.py").read_text(encoding="utf-8")
    tree = ast.parse(billing)

    handlers = [
        n for n in ast.walk(tree)
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name == "razorpay_webhook"
    ]
    assert len(handlers) == 1

    defined = {
        n.name for n in ast.walk(tree)
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))
    }
    for required in ("_apply_billing_entitlement", "_record_plan_period"):
        assert required in defined, f"{required} is gone; the grant path has changed shape"

    # `add_billing_period` is the calendar-safe survivor, and `_record_plan_period` is what
    # calls it. If that call disappears, a paid plan stops acquiring an end date and the
    # BILL-01 defect (a month's payment buying the plan forever) is open again.
    calls_add_period = [
        n.lineno for n in ast.walk(tree)
        if isinstance(n, ast.Call) and getattr(n.func, "attr", None) == "add_billing_period"
    ]
    assert calls_add_period, (
        "nothing calls BillingLifecycle.add_billing_period any more, so a purchased plan "
        "gets no period end and never expires (BILL-01)."
    )
