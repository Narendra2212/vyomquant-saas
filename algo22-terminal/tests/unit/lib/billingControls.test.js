/**
 * BILL-CANCEL-01 — a customer can always stop their own billing.
 *
 * REPORTED AS "the cancellation button is not there; people have to contact support".
 * It was true in two states, and both were the UI re-creating a trap the backend
 * deliberately refuses to create.
 *
 * `routers/billing.py::cancel_subscription` is NOT gated on AAL2 on purpose: `require_aal2`
 * is a hard 403 for any `aal1` session and MFA enrolment is not required to hold an account,
 * so gating it would mean a paying customer who never enrolled a factor could not stop being
 * charged. The route's docstring calls that a consumer-protection harm and a dark pattern,
 * and
 * `tests/test_sec15_billing_mutations_require_aal2.py::test_cancel_subscription_is_not_gated_so_a_customer_can_always_stop_billing`
 * keeps a later change from adding the gate.
 *
 * None of that helps if the UI hides the only control that calls the route. It did, twice:
 *
 *   1. `!isPaymentFailed` -- hidden at `past_due`/`payment_failed`, which is exactly when a
 *      customer wants out and exactly when the platform is still trying to collect.
 *   2. `cancelAtPeriodEnd.available` -- that field is `ABSENCE.UNREPORTED`, so an
 *      entitlements response omitting `cancel_at_period_end` rendered NEITHER control.
 *
 * This file is the front-end half of the server-side guard, and it is a unit test rather
 * than a page render because the rule is the thing worth pinning: a server-side test cannot
 * see a button that was never drawn.
 */

import { describe, it, expect } from 'vitest';

import { SUBSCRIPTION_CONTROL, subscriptionControlFor } from '../../../src/lib/billingControls';

/** An active paid subscription with nothing pending. */
const ACTIVE = Object.freeze({
  planIsPaid: true,
  isCancelled: false,
  cancellationIsScheduled: false,
});

describe('subscriptionControlFor', () => {
  it('offers cancellation on an active paid plan', () => {
    expect(subscriptionControlFor(ACTIVE)).toBe(SUBSCRIPTION_CONTROL.CANCEL);
  });

  it('offers the undo once a cancellation is scheduled', () => {
    expect(
      subscriptionControlFor({ ...ACTIVE, cancellationIsScheduled: true }),
    ).toBe(SUBSCRIPTION_CONTROL.RESUME);
  });

  it('offers nothing on a free plan, which has no billing to stop', () => {
    expect(subscriptionControlFor({ ...ACTIVE, planIsPaid: false })).toBe(
      SUBSCRIPTION_CONTROL.NONE,
    );
  });

  it('offers nothing once the subscription has actually ended', () => {
    // `POST /api/billing/resume` reverses a PENDING cancellation; a term that has ended is
    // not pending, so a Resume control here would answer with a refusal.
    expect(subscriptionControlFor({ ...ACTIVE, isCancelled: true })).toBe(
      SUBSCRIPTION_CONTROL.NONE,
    );
  });

  // -------------------------------------------------------------------------
  // The two regressions. These are the reason this file exists.
  // -------------------------------------------------------------------------

  it('still offers cancellation when the payment is failing', () => {
    /*
     * The defect, stated as the user hit it: a subscription being dunned showed no way to
     * cancel. Payment state is NOT an input to this decision at all -- which is the fix,
     * because any branch on it is a branch that can hide the control from someone being
     * charged. Passing it is harmless and changes nothing.
     */
    expect(
      subscriptionControlFor({ ...ACTIVE, isPaymentFailed: true, status: 'past_due' }),
    ).toBe(SUBSCRIPTION_CONTROL.CANCEL);
    expect(
      subscriptionControlFor({ ...ACTIVE, isPaymentFailed: true, status: 'payment_failed' }),
    ).toBe(SUBSCRIPTION_CONTROL.CANCEL);
  });

  it('still offers cancellation when the server did not report the pending flag', () => {
    /*
     * `cancel_at_period_end` is ABSENCE.UNREPORTED, so "absent" is a real case and used to
     * render nothing. Not knowing whether a cancellation is pending is not a reason to
     * strand someone in a subscription: the server is authoritative and will say so.
     */
    expect(subscriptionControlFor({ planIsPaid: true })).toBe(SUBSCRIPTION_CONTROL.CANCEL);
    expect(
      subscriptionControlFor({
        planIsPaid: true,
        isCancelled: undefined,
        cancellationIsScheduled: undefined,
      }),
    ).toBe(SUBSCRIPTION_CONTROL.CANCEL);
  });

  it('never answers with both controls at once', () => {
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
});
