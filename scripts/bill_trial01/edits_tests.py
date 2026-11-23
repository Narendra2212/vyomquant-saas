"""BILL-TRIAL-01 edits: the two test files whose assertions the feature changed.

Both were RATCHETS ON THE OLD PRODUCT SHAPE, and both are rewritten rather than deleted —
deleting a ratchet because the fact it pinned has changed removes the protection along with
the stale fact.

* ``tests/test_billing_lifecycle_surface.py`` asserted "there is no trial". The reason its
  docstring gave was not that a trial is wrong, it was that *"nothing expires a trial [...] so
  a profile written into [it] would stay there"* — an objection to a state with no exit. The
  trial now has two exits, so the ratchet is inverted: the trial status is permitted, and what
  is asserted is that both exits still exist. ``GRACE_PERIOD`` still has no exit and is still
  forbidden, unchanged.

* ``algo22-terminal/tests/unit/lib/billingControls.test.js`` gains the autopay cases. The
  important one is ``still offers cancel to an autopay subscriber, always`` — it is what stops
  a later well-intentioned edit trapping a trial user in a mandate they cannot stop.

The schema-drift pin lives in a third file and is handled separately, because it moved for a
reason that needed its own measurement (see that file's note at
``MAX_UNRESOLVABLE_COLUMN_CALL_SITES``).
"""

SURFACE = "tests/test_billing_lifecycle_surface.py"
CONTROLS_TEST = "algo22-terminal/tests/unit/lib/billingControls.test.js"

EDITS = [
    # ══════════════════════════════════════════════════════════════════════════════════════
    # The lifecycle surface ratchet
    # ══════════════════════════════════════════════════════════════════════════════════════
    (
        SURFACE,
        """    * Cancel / resume: local state changes, which is why ``cancel_subscription`` survived.
    * Trial, grace period, proration on upgrade, scheduled downgrade at period end: NONE OF
      THESE EXIST. A plan change takes effect when the new plan is paid for.

This file is a ratchet on that surface. It is deliberately a structural test: the point is
what the module OFFERS, which is a question about its surface, not about a return value.
\"\"\"""",
        '''    * Cancel / resume: local state changes, which is why ``cancel_subscription`` survived.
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
"""''',
    ),
    (
        SURFACE,
        """#: Everything the product calls. Both are reached from the Razorpay webhook's grant path or
#: from the cancel route; neither is a mock-only convenience.
EXPECTED_SURFACE = {"add_billing_period", "cancel_subscription"}""",
        '''#: Everything the product calls. Every one is reached from the Razorpay webhook's grant path,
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
}''',
    ),
    (
        SURFACE,
        '''def test_the_surface_is_exactly_what_the_product_calls():
    assert _public_methods() == EXPECTED_SURFACE, (
        "BillingLifecycle's public surface changed. If a method was ADDED, wire its "
        "production caller in the same change and add it to EXPECTED_SURFACE; a lifecycle "
        "operation that only tests invoke is how this class came to advertise a 14-day "
        "trial the product has never had."
    )''',
        '''def test_the_surface_is_exactly_what_the_product_calls():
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
    )''',
    ),
    (
        SURFACE,
        '''def test_nothing_in_the_backend_writes_a_trial_or_grace_period_status():
    """``TRIAL`` and ``GRACE_PERIOD`` are retained as vocabulary, and must stay unwritten.

    They are kept because a missing attribute is a harder failure than an unused one -- a
    stale reader asking for ``SubscriptionStatus.TRIAL`` should get a string, not an
    ``AttributeError`` inside a payment handler. But if anything ever starts WRITING one,
    the product has acquired a state with no code to leave it: nothing expires a trial and
    nothing ends a grace period, so a profile written into either would stay there.
    """
    assert SubscriptionStatus.TRIAL == "trial"
    assert SubscriptionStatus.GRACE_PERIOD == "grace_period"

    writers: list[str] = []
    for path in sorted(BACKEND.rglob("*.py")):
        try:
            tree = ast.parse(path.read_text(encoding="utf-8", errors="replace"))
        except SyntaxError:
            continue
        rel = path.relative_to(REPO).as_posix()
        for node in ast.walk(tree):
            # `SubscriptionStatus.TRIAL` used as a VALUE: a dict value, an assignment, or a
            # call argument. Its definition inside the enum class is excluded by matching
            # only attribute access, never the bare `TRIAL = "trial"` target.
            if not isinstance(node, ast.Attribute):
                continue
            if node.attr not in ("TRIAL", "GRACE_PERIOD"):
                continue
            if getattr(node.value, "id", None) != "SubscriptionStatus":
                continue
            writers.append(f"{rel}:{node.lineno} reads SubscriptionStatus.{node.attr}")

    assert writers == [], (
        "SubscriptionStatus.TRIAL / GRACE_PERIOD is referenced in backend code:\\n  "
        + "\\n  ".join(writers)
        + "\\nThere is no trial and no grace period in this product: nothing starts one and, "
          "more importantly, nothing ends one. A profile written into either state would "
          "stay in it."
    )''',
        '''def _subscription_status_readers(*attrs: str) -> list[str]:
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
        "SubscriptionStatus.GRACE_PERIOD is referenced in backend code:\\n  "
        + "\\n  ".join(writers)
        + "\\nThere is no grace period in this product: nothing starts one and, more "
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
    )''',
    ),
    # ══════════════════════════════════════════════════════════════════════════════════════
    # billingControls.test.js — the autopay cases
    # ══════════════════════════════════════════════════════════════════════════════════════
    (
        CONTROLS_TEST,
        """  it('never answers with both controls at once', () => {
    const states = [
      ACTIVE,
      { ...ACTIVE, cancellationIsScheduled: true },
      { ...ACTIVE, isCancelled: true },
      { ...ACTIVE, planIsPaid: false },
      { planIsPaid: true },
    ];
    for (const state of states) {
      expect(Object.values(SUBSCRIPTION_CONTROL)).toContain(subscriptionControlFor(state));
    }
  });
});""",
        """  it('never answers with both controls at once', () => {
    const states = [
      ACTIVE,
      { ...ACTIVE, cancellationIsScheduled: true },
      { ...ACTIVE, isCancelled: true },
      { ...ACTIVE, planIsPaid: false },
      { planIsPaid: true },
      { ...ACTIVE, hasGatewaySubscription: true },
      { ...ACTIVE, cancellationIsScheduled: true, hasGatewaySubscription: true },
    ];
    for (const state of states) {
      expect(Object.values(SUBSCRIPTION_CONTROL)).toContain(subscriptionControlFor(state));
    }
  });

  /*
   * ── BILL-TRIAL-01: the autopay subscriber ───────────────────────────────────────────────
   *
   * An autopay mandate cancelled at Razorpay cannot be reinstated — the subscription id is
   * dead once the gateway processes it — so `POST /api/billing/resume` answers
   * `409 SUBSCRIPTION_CANNOT_BE_RESUMED`. Offering Resume there is a button whose only
   * outcome is a refusal, and worse, it implies a reversal the product cannot perform.
   *
   * The condition may therefore withdraw RESUME and must never touch CANCEL. That asymmetry
   * is the same one the backend applies to AAL2 and for the same reason — the direction of
   * the money — and the second test below is the one that matters: it is what stops a future
   * well-intentioned edit from trapping a trial user in a mandate they cannot stop.
   */
  it('does not offer resume to an autopay subscriber, because it cannot be reversed', () => {
    expect(
      subscriptionControlFor({
        planIsPaid: true,
        cancellationIsScheduled: true,
        hasGatewaySubscription: true,
      }),
    ).toBe(SUBSCRIPTION_CONTROL.NONE);
  });

  it('still offers cancel to an autopay subscriber, always', () => {
    // THE TRAP THIS PREVENTS: a trial user unable to stop a mandate from inside the product.
    // No condition added to this module may remove Cancel from a paid plan.
    expect(
      subscriptionControlFor({ planIsPaid: true, hasGatewaySubscription: true }),
    ).toBe(SUBSCRIPTION_CONTROL.CANCEL);
    expect(
      subscriptionControlFor({
        planIsPaid: true,
        isCancelled: false,
        cancellationIsScheduled: false,
        hasGatewaySubscription: true,
      }),
    ).toBe(SUBSCRIPTION_CONTROL.CANCEL);
  });

  it('leaves resume available when the flag is absent or not a true boolean', () => {
    // The condition may only remove a control the page POSITIVELY knows cannot work. An
    // entitlements response that predates the field, or carries a truthy non-boolean, must
    // behave exactly as it did before BILL-TRIAL-01.
    const pending = { planIsPaid: true, cancellationIsScheduled: true };
    expect(subscriptionControlFor(pending)).toBe(SUBSCRIPTION_CONTROL.RESUME);
    expect(subscriptionControlFor({ ...pending, hasGatewaySubscription: undefined }))
      .toBe(SUBSCRIPTION_CONTROL.RESUME);
    expect(subscriptionControlFor({ ...pending, hasGatewaySubscription: 'yes' }))
      .toBe(SUBSCRIPTION_CONTROL.RESUME);
    expect(subscriptionControlFor({ ...pending, hasGatewaySubscription: 1 }))
      .toBe(SUBSCRIPTION_CONTROL.RESUME);
  });
});""",
    ),
]

MARKERS = {
    SURFACE: [
        '"trial_end"',
        '"is_in_trial"',
        "PRODUCTION_CALLERS",
        "test_a_written_trial_status_has_a_way_out",
        "expire_dead_trials",
    ],
    CONTROLS_TEST: ["hasGatewaySubscription"],
}
