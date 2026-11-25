/**
 * Which subscription control the billing panel offers, as a decision that can be asserted.
 *
 * WHY THIS IS NOT AN INLINE JSX CONDITION ANY MORE
 * ------------------------------------------------
 * BILL-CANCEL-01. The Cancel control used to be hidden by two extra conditions, and both of
 * them stranded customers:
 *
 *   * `!isPaymentFailed` -- a subscription at `past_due`/`payment_failed` is one the
 *     platform is still trying to collect on, and hiding Cancel there left the customer
 *     unable to stop their own billing from the product. Support was the only way out.
 *   * `cancelAtPeriodEnd.available` -- that field is `ABSENCE.UNREPORTED`, so an
 *     entitlements response that omitted `cancel_at_period_end` rendered NEITHER control
 *     and left the page with no cancellation path at all.
 *
 * `routers/billing.py::cancel_subscription` is deliberately NOT gated on AAL2 so that a
 * paying customer who never enrolled an MFA factor can always stop being charged, and
 * `test_cancel_subscription_is_not_gated_so_a_customer_can_always_stop_billing` enforces
 * that server-side. A UI that hides the only control calling it re-creates the same trap
 * somewhere the server-side guard cannot see it -- so the rule lives here, where a test can
 * reach it, instead of inside a JSX ternary.
 *
 * THE RULE, in one sentence: cancellation is offered on a paid plan unless the page
 * positively knows there is nothing left to cancel. Not knowing is not a reason to strand
 * someone in a subscription.
 *
 * BILL-TRIAL-01 ADDED ONE CONDITION, AND IT ONLY EVER WITHDRAWS *RESUME*
 * ---------------------------------------------------------------------
 * An autopay subscriber's cancellation is TERMINAL at the gateway: cancelling a Razorpay
 * Subscription has no inverse, so `POST /api/billing/resume` answers
 * `409 SUBSCRIPTION_CANNOT_BE_RESUMED` for one. Offering Resume there is a button whose only
 * outcome is a refusal, and worse, it implies a reversal the product cannot perform.
 *
 * So `hasGatewaySubscription` suppresses RESUME and falls back to NONE. It deliberately does
 * NOT touch CANCEL. The asymmetry is the same one `routers/billing.py` applies to AAL2 and
 * for the same reason — the direction of the money:
 *
 *     stops billing   ->  always offered
 *     resumes billing ->  only when it would actually work
 *
 * A trader must never be unable to stop a mandate from inside the product, so no condition
 * added here may remove Cancel.
 *
 * BILL-CANCEL-02: RESUME IS NO LONGER OFFERED AT ALL
 * --------------------------------------------------
 * Product decision (2026-11-25): a cancellation is final. The plan stays active until the end of
 * the paid period, and continuing after that is a new subscription from the plan grid.
 * `POST /api/billing/resume` now answers `409 SUBSCRIPTION_CANNOT_BE_RESUMED` for every caller,
 * so a scheduled cancellation offers NONE. `RESUME` stays in the enum so an old caller compares
 * against a defined value, but this function never returns it.
 */

/** What the panel may show. Mutually exclusive by construction. */
export const SUBSCRIPTION_CONTROL = Object.freeze({
  CANCEL: 'cancel',
  RESUME: 'resume',
  NONE: 'none',
});

/**
 * @param {Object} state
 * @param {boolean} state.planIsPaid Whether the current plan is a paid tier. A free plan has
 *   no billing to stop, so it gets no control.
 * @param {boolean} state.isCancelled The subscription is already `cancelled` -- nothing left
 *   to cancel, and resuming is what that state offers.
 * @param {boolean} state.cancellationIsScheduled The page POSITIVELY knows a cancellation is
 *   already pending, i.e. `cancel_at_period_end` was reported AND is true. An unreported
 *   field is `false` here, which is what keeps Cancel reachable when the server said nothing.
 * @param {boolean} [state.hasGatewaySubscription] The account holds a Razorpay Subscription,
 *   i.e. the entitlements payload reported `has_gateway_subscription: true`. Suppresses
 *   RESUME, because that cancellation has no inverse at the gateway. Identity-checked, so an
 *   unreported field leaves Resume available exactly as before -- this condition may only
 *   remove a control the page POSITIVELY knows cannot work.
 * @returns {'cancel'|'resume'|'none'}
 */
export function subscriptionControlFor({
  planIsPaid,
  isCancelled,
  cancellationIsScheduled,
  hasGatewaySubscription,
}) {
  if (planIsPaid !== true) return SUBSCRIPTION_CONTROL.NONE;

  // A PENDING cancellation is the one thing `POST /api/billing/resume` reverses, so that is
  // the only state offering the undo -- and only for a subscriber it can reverse for. An
  // autopay mandate withdrawn at Razorpay cannot be reinstated, so the server answers
  // `409 SUBSCRIPTION_CANNOT_BE_RESUMED` and the button would be a control whose only
  // outcome is a refusal, implying a reversal the product cannot perform.
  // BILL-CANCEL-02: nothing is offered once a cancellation is scheduled -- it is final, and
  // re-subscribing is done from the plan grid. `hasGatewaySubscription` no longer changes the
  // answer; it is still accepted so existing callers need not change.
  void hasGatewaySubscription;
  if (cancellationIsScheduled === true) return SUBSCRIPTION_CONTROL.NONE;

  // An already-`cancelled` subscription gets neither, which is the behaviour this panel has
  // always had. Resume is NOT offered here on purpose: that endpoint reverses a pending
  // cancellation, and a subscription whose term has ended is not pending -- offering it
  // would be a control that answers with a refusal.
  if (isCancelled === true) return SUBSCRIPTION_CONTROL.NONE;

  return SUBSCRIPTION_CONTROL.CANCEL;
}

export default subscriptionControlFor;
