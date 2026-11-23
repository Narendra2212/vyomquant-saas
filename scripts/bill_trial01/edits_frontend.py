"""BILL-TRIAL-01 edits: the five frontend files, plus the two test files they changed.

The novel frontend logic lives in ``src/lib/trialState.js``, which is a NEW file and therefore
survived the restores that took everything else. These edits are the wiring into it:

* ``utils/razorpayCheckout.js``      -- open a SUBSCRIPTION rather than an order
* ``lib/billingControls.js``         -- withdraw Resume for a mandate that cannot be reinstated
* ``api/modules/billing.js``         -- the two new endpoints and the changed contracts
* ``pages/Billing.jsx``              -- the trial panel and the trial checkout
* ``components/landing/Pricing.jsx`` -- the offer on the public plan cards

A note on scope that is easy to get wrong: ``Pricing.jsx`` is WEB-ONLY. ``App.jsx`` routes the
packaged desktop app to ``/signin``, so the desktop build never renders the landing page. The
billing page is shared, so it serves web and all three desktop platforms from one bundle, and
the desktop CSP in ``src-tauri/tauri.conf.json`` already permits the subscription flow -- same
``checkout.razorpay.com`` SDK and same ``api.razorpay.com`` origin as orders, so no Tauri
config change is needed.
"""

CHECKOUT = "algo22-terminal/src/utils/razorpayCheckout.js"
CONTROLS = "algo22-terminal/src/lib/billingControls.js"
API = "algo22-terminal/src/api/modules/billing.js"
BILLING_PAGE = "algo22-terminal/src/pages/Billing.jsx"
PRICING = "algo22-terminal/src/components/landing/Pricing.jsx"
SURFACE_TEST = "tests/test_billing_lifecycle_surface.py"
CONTROLS_TEST = "algo22-terminal/tests/unit/lib/billingControls.test.js"

EDITS = [
    # ══════════════════════════════════════════════════════════════════════════════════════
    # razorpayCheckout.js — subscription mode
    # ══════════════════════════════════════════════════════════════════════════════════════
    (
        CHECKOUT,
        """/** The order id, under either spelling. */
function readOrderId(session) {
  return session?.order_id || session?.provider_reference || '';
}""",
        """/** The order id, under either spelling. */
function readOrderId(session) {
  return session?.order_id || session?.provider_reference || '';
}

/**
 * The subscription id, present only on a TRIAL / autopay session.
 *
 * BILL-TRIAL-01. A Razorpay Subscription is authenticated rather than paid: the modal is opened
 * with `subscription_id` instead of `order_id`, the customer authorises a standing mandate, and
 * the upfront trial amount is collected as part of that one transaction. The two are mutually
 * exclusive in `options` — passing both is a Razorpay error — which is why
 * {@link readCheckoutMode} picks one rather than merging them.
 */
function readSubscriptionId(session) {
  return session?.subscription_id || '';
}

/**
 * Which kind of checkout this session is: `'subscription'`, `'order'`, or `null`.
 *
 * SUBSCRIPTION IS CHECKED FIRST, AND THAT ORDER IS LOAD-BEARING. A trial session carries a
 * `subscription_id` and no `order_id`; but if a future server response ever carried both,
 * opening it as an order would charge the trial amount as a one-off and register NO mandate —
 * the customer would get ten days and then silently lose access, having been told they were
 * signing up for autopay. Preferring the subscription means the worst case is a mandate the
 * customer agreed to, rather than one they were promised and did not get.
 *
 * `null` means the session is not openable and the caller must fall back to a hosted URL or
 * report unavailability — never fabricate an identifier.
 *
 * @param {object} session response body from createCheckout / library.checkout
 * @returns {'subscription'|'order'|null}
 */
export function readCheckoutMode(session) {
  if (!readKeyId(session)) return null;
  if (readSubscriptionId(session)) return 'subscription';
  if (readOrderId(session)) return 'order';
  return null;
}""",
    ),
    (
        CHECKOUT,
        """export function canOpenRazorpayCheckout(session) {
  return Boolean(readKeyId(session) && readOrderId(session));
}""",
        """export function canOpenRazorpayCheckout(session) {
  return readCheckoutMode(session) !== null;
}""",
    ),
    (
        CHECKOUT,
        """  if (!canOpenRazorpayCheckout(session)) {
    return {
      status: CheckoutOutcome.UNAVAILABLE,
      message: 'The payment session is missing its order reference. Nothing has been charged.',
    };
  }""",
        """  if (!canOpenRazorpayCheckout(session)) {
    return {
      status: CheckoutOutcome.UNAVAILABLE,
      message:
        'The payment session is missing its order or subscription reference. '
        + 'Nothing has been charged.',
    };
  }""",
    ),
    (
        CHECKOUT,
        """    const options = {
      // PUBLISHABLE key id, from the server, per checkout.
      key: readKeyId(session),
      order_id: readOrderId(session),
      name,""",
        """    const mode = readCheckoutMode(session);
    const options = {
      // PUBLISHABLE key id, from the server, per checkout.
      key: readKeyId(session),
      // Exactly one of these. Razorpay rejects a payload carrying both, and the choice decides
      // what the trader is agreeing to: an order is a single charge, a subscription is a
      // standing mandate. See `readCheckoutMode`.
      ...(mode === 'subscription'
        ? { subscription_id: readSubscriptionId(session) }
        : { order_id: readOrderId(session) }),
      name,""",
    ),
    (
        CHECKOUT,
        """        try {
          const result = await verify({
            razorpay_order_id: response?.razorpay_order_id || readOrderId(session),
            razorpay_payment_id: response?.razorpay_payment_id || '',
            razorpay_signature: response?.razorpay_signature || '',
          });
          settle({
            status: CheckoutOutcome.VERIFIED,
            result,
            orderId: response?.razorpay_order_id,
            paymentId: response?.razorpay_payment_id,
            message: result?.detail
              || 'Payment verified. Your plan will activate once the gateway confirms it.',
          });""",
        """        try {
          // THE TWO MODES SIGN DIFFERENT STRINGS, which is why the payload differs rather
          // than one shape covering both. Razorpay signs an order callback over
          // `order_id|payment_id` and a subscription callback over
          // `payment_id|subscription_id` — different fields AND a different concatenation
          // order. The server has a dedicated verifier for each; sending a subscription
          // callback to the order verifier would compute a mismatch and report a genuine
          // authorisation as a possible forgery.
          const result = await verify(
            mode === 'subscription'
              ? {
                  razorpay_subscription_id:
                    response?.razorpay_subscription_id || readSubscriptionId(session),
                  razorpay_payment_id: response?.razorpay_payment_id || '',
                  razorpay_signature: response?.razorpay_signature || '',
                }
              : {
                  razorpay_order_id: response?.razorpay_order_id || readOrderId(session),
                  razorpay_payment_id: response?.razorpay_payment_id || '',
                  razorpay_signature: response?.razorpay_signature || '',
                },
          );
          settle({
            status: CheckoutOutcome.VERIFIED,
            result,
            orderId: response?.razorpay_order_id,
            subscriptionId: response?.razorpay_subscription_id || readSubscriptionId(session),
            paymentId: response?.razorpay_payment_id,
            message: result?.detail
              || (mode === 'subscription'
                ? 'Mandate authorised. Your trial starts once the gateway confirms it.'
                : 'Payment verified. Your plan will activate once the gateway confirms it.'),
          });""",
    ),
    # ══════════════════════════════════════════════════════════════════════════════════════
    # billingControls.js — Resume is withdrawn, Cancel never is
    # ══════════════════════════════════════════════════════════════════════════════════════
    (
        CONTROLS,
        """ * THE RULE, in one sentence: cancellation is offered on a paid plan unless the page
 * positively knows there is nothing left to cancel. Not knowing is not a reason to strand
 * someone in a subscription.
 */""",
        """ * THE RULE, in one sentence: cancellation is offered on a paid plan unless the page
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
 */""",
    ),
    (
        CONTROLS,
        """ *   field is `false` here, which is what keeps Cancel reachable when the server said nothing.
 * @returns {'cancel'|'resume'|'none'}
 */
export function subscriptionControlFor({ planIsPaid, isCancelled, cancellationIsScheduled }) {
  if (planIsPaid !== true) return SUBSCRIPTION_CONTROL.NONE;

  // A PENDING cancellation is the one thing `POST /api/billing/resume` reverses, so that is
  // the only state offering the undo.
  if (cancellationIsScheduled === true) return SUBSCRIPTION_CONTROL.RESUME;""",
        """ *   field is `false` here, which is what keeps Cancel reachable when the server said nothing.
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
  if (cancellationIsScheduled === true) {
    return hasGatewaySubscription === true
      ? SUBSCRIPTION_CONTROL.NONE
      : SUBSCRIPTION_CONTROL.RESUME;
  }""",
    ),
    # ══════════════════════════════════════════════════════════════════════════════════════
    # api/modules/billing.js
    # ══════════════════════════════════════════════════════════════════════════════════════
    (
        API,
        """  /**
   * Cancel subscription at period end.
   * Server-authoritative: sets cancel_at_period_end=true on profiles.
   * @returns {Promise<{status: string, detail: string, cancel_at_period_end: boolean}>}
   */
  cancelSubscription: () => post('/api/billing/cancel', {}),""",
        """  /**
   * Whether this account may still take the 10-day trial, and the terms if so.
   *
   * BILL-TRIAL-01. Deliberately NOT read from `getEntitlements`, even though that payload
   * carries `trial_consumed`. Entitlements are cached server-side for 10s and read on every
   * page; this answer changes at one specific instant — when a trial is authenticated — and a
   * stale "eligible" would leave a trial CTA on screen for someone who just used theirs.
   * Pressing it would then produce a full charge where they expected the trial price.
   *
   * `reason` is a stable code to branch on, not a sentence to parse: `TRIAL_ALREADY_USED`,
   * `SUBSCRIPTION_ALREADY_ACTIVE`, `PLAN_NOT_TRIAL_ELIGIBLE`, `TRIAL_ELIGIBILITY_UNREADABLE`.
   * `message` is the server's own copy for it — render that rather than composing a local
   * sentence, for the same reason the entitlement refusals travel with their copy.
   *
   * `eligible_plans` is the CATALOGUE's answer (which plans offer a trial at all), not this
   * account's. The two are different facts and are deliberately not intersected.
   *
   * @returns {Promise<{eligible: boolean, reason: string|null, message: string|null,
   *   trial_days: number, eligible_plans: string[], trial_amount_minor: number,
   *   trial_currency: string}>}
   */
  getTrialEligibility: () => get('/api/billing/trial-eligibility'),

  /**
   * Ask the server to confirm a Razorpay SUBSCRIPTION authentication callback is authentic.
   *
   * Separate from `verifyPayment` because Razorpay signs a different string for each: an order
   * callback over `order_id|payment_id`, a subscription callback over
   * `payment_id|subscription_id` — different fields and the opposite order. Sending one to the
   * other endpoint computes a mismatch and reports a genuine authorisation as a forgery.
   * `utils/razorpayCheckout.js` picks the right one from the session shape; callers normally
   * pass `billingApi.verifySubscription` as its `verify` for a trial session.
   *
   * As with `verifyPayment`, `verified: true` does NOT mean the trial is active —
   * `entitlement_pending` is always true. The `subscription.authenticated` webhook is what
   * grants the plan and arms the mandate.
   *
   * @param {{razorpay_subscription_id: string, razorpay_payment_id: string, razorpay_signature: string}} payload
   * @returns {Promise<{verified: boolean, subscription_id: string, payment_id: string,
   *   entitlement_pending: boolean, detail: string}>}
   */
  verifySubscription: (payload) => post('/api/billing/verify-subscription', payload),

  /**
   * Cancel subscription at period end.
   *
   * Server-authoritative: sets cancel_at_period_end=true on profiles.
   *
   * BILL-TRIAL-01 — WHAT THIS NOW DOES FOR A TRIAL OR AUTOPAY SUBSCRIBER. When the account
   * holds a Razorpay Subscription the server withdraws the MANDATE at the gateway first and
   * only then writes local state; a gateway failure is a `502 PROVIDER_CANCEL_FAILED` and
   * nothing is changed, because a page saying "cancelled" over a live mandate is the worst
   * outcome available here. Inside the trial window the mandate is cancelled immediately
   * rather than at cycle end, so the scheduled debit never happens.
   *
   * `autopay_stopped` positively confirms the mandate is gone — render that rather than
   * inferring it. `was_in_trial` lets the confirmation say "you will not be charged" instead
   * of "your plan will not renew", which are different promises.
   *
   * @returns {Promise<{status: string, detail: string, cancel_at_period_end: boolean,
   *   was_in_trial: boolean, autopay_stopped: boolean}>}
   */
  cancelSubscription: () => post('/api/billing/cancel', {}),""",
    ),
    (
        API,
        """  /**
   * Resume (reverse) a pending cancellation.
   * Server-authoritative: clears cancel_at_period_end, restores active status.
   * @returns {Promise<{status: string, detail: string, cancel_at_period_end: boolean}>}
   */
  resumeSubscription: () => post('/api/billing/resume', {}),""",
        """  /**
   * Resume (reverse) a pending cancellation.
   *
   * Server-authoritative: clears cancel_at_period_end, restores active status.
   *
   * BILL-TRIAL-01 — THIS CANNOT RESUME AN AUTOPAY SUBSCRIPTION, and answers
   * `409 SUBSCRIPTION_CANNOT_BE_RESUMED` for one. Cancelling a Razorpay Subscription is
   * terminal: there is no un-cancel API and the subscription id is dead once the gateway has
   * processed it. Writing "active, renewing" locally would produce a profile with nothing at
   * the gateway to renew it, and the customer would simply stop having a plan on their next
   * billing date having been told they were resumed.
   *
   * So render the server's refusal copy — it names re-subscribing, which is the real path —
   * and prefer not to OFFER this control when `has_gateway_subscription` is true.
   * `lib/billingControls.js` makes that decision; do not re-derive it at a call site.
   *
   * @returns {Promise<{status: string, detail: string, cancel_at_period_end: boolean}>}
   */
  resumeSubscription: () => post('/api/billing/resume', {}),""",
    ),
    # ══════════════════════════════════════════════════════════════════════════════════════
    # pages/Billing.jsx
    # ══════════════════════════════════════════════════════════════════════════════════════
    (
        BILLING_PAGE,
        "import { SUBSCRIPTION_CONTROL, subscriptionControlFor } from '../lib/billingControls';",
        """import { SUBSCRIPTION_CONTROL, subscriptionControlFor } from '../lib/billingControls';
import { resolveTrialState } from '../lib/trialState';""",
    ),
    (
        BILLING_PAGE,
        """  const handleCheckout = async (planId, planCurrency) => {
    if (checkoutInFlight) return;
    setNotice(null);
    setCheckoutInFlight(planId);
    try {""",
        """  /**
   * Buy a plan, or start its trial.
   *
   * BILL-TRIAL-01 added `startTrial`. It is an explicit argument with no default rather than
   * something derived here from eligibility, because the two callers are different buttons
   * making different promises: "Start your 10-day trial" sends `true`, "Subscribe" sends
   * nothing. Deriving it would mean a trader pressing Subscribe could silently register an
   * autopay mandate, which is the one direction `CheckoutRequest.start_trial`'s server-side
   * default of `false` exists to prevent. A mandate is something a customer asks for in words.
   *
   * The server may REFUSE the trial and return an ordinary checkout instead — already used,
   * subscription live, eligibility unreadable. That is not an error and is not retried here:
   * `data.is_trial` says which happened and `data.trial_unavailable_message` says why, and
   * both are surfaced below so the trader is told before the modal quotes a full charge.
   */
  const handleCheckout = async (planId, planCurrency, startTrial = false) => {
    if (checkoutInFlight) return;
    setNotice(null);
    setCheckoutInFlight(planId);
    try {""",
    ),
    (
        BILLING_PAGE,
        """      const data = await api.billing.createCheckout({
        tier: planId,
        currency: planCurrency ?? plansCurrencyRef.current ?? undefined,
        interval: checkoutInterval,
      });""",
        """      const data = await api.billing.createCheckout({
        tier: planId,
        currency: planCurrency ?? plansCurrencyRef.current ?? undefined,
        interval: checkoutInterval,
        // Sent only when a trial was actually asked for, so an ordinary checkout's request
        // body is byte-identical to what it was before BILL-TRIAL-01.
        ...(startTrial ? { start_trial: true } : {}),
      });

      /*
        The trader pressed a trial button and the server answered with an ordinary checkout.
        Said BEFORE the modal opens, because the next thing they see is Razorpay quoting the
        full plan price, and discovering the trial was unavailable at that moment — with a card
        form already in front of them — is how someone pays for a month they thought was a
        ten-day trial. The server's own sentence is rendered rather than one composed here; it
        knows which of the four reasons applied.
      */
      if (startTrial && data && data.is_trial !== true) {
        setNotice({
          severity: 'warning',
          message:
            data.trial_unavailable_message
            || 'A trial is not available on this account, so this is a standard subscription.',
        });
      }""",
    ),
    (
        BILLING_PAGE,
        """        const outcome = await runRazorpayCheckout({
          session: data,
          verify: api.billing.verifyPayment,
          description: `Aerora Dynamics — ${String(planId).toUpperCase()}`,
        });""",
        """        const outcome = await runRazorpayCheckout({
          session: data,
          /*
            BILL-TRIAL-01: the verifier has to match the checkout MODE, because Razorpay signs
            a different string for each — an order over `order_id|payment_id`, a subscription
            over `payment_id|subscription_id`, different fields and the opposite order. Sending
            a subscription callback to the order verifier recomputes a mismatch and the server
            logs a genuine mandate authorisation as a possible forgery.

            Selected from `data.is_trial` rather than from the presence of `subscription_id`,
            so the choice follows the server's own statement about what it created.
          */
          verify: data.is_trial === true
            ? api.billing.verifySubscription
            : api.billing.verifyPayment,
          description: data.is_trial === true
            ? `Aerora Dynamics — ${String(planId).toUpperCase()} (${data.trial_days}-day trial)`
            : `Aerora Dynamics — ${String(planId).toUpperCase()}`,
        });""",
    ),
    (
        BILLING_PAGE,
        """  const subscriptionControl = subscriptionControlFor({
    planIsPaid,
    isCancelled,
    cancellationIsScheduled: cancelAtPeriodEnd.available && cancelAtPeriodEnd.value === true,
  });""",
        """  const subscriptionControl = subscriptionControlFor({
    planIsPaid,
    isCancelled,
    cancellationIsScheduled: cancelAtPeriodEnd.available && cancelAtPeriodEnd.value === true,
    /*
      BILL-TRIAL-01. Withdraws RESUME only — an autopay mandate cancelled at Razorpay cannot
      be reinstated, so `POST /api/billing/resume` answers
      `409 SUBSCRIPTION_CANNOT_BE_RESUMED` for one and the button would be a control whose
      only outcome is a refusal. Identity-checked against the server's boolean, so a response
      that does not carry the field behaves exactly as it did before. It never removes Cancel;
      see that module.
    */
    hasGatewaySubscription: entitlementsBody?.has_gateway_subscription === true,
  });

  /*
    BILL-TRIAL-01: the trial panel, resolved in `lib/trialState.js` so the rule can be tested
    without mounting this page — the same reason `subscriptionControlFor` lives next door.

    `null` means NO PANEL, and it means that in three different situations which deliberately
    share one outcome: the account is not in a trial, the payload is unreadable, or — the
    important one — the trial is real but the server could not report the amount that will be
    debited. A panel announcing "10 days left" without the charge that follows is the dark
    pattern this whole feature is shaped against, so the module refuses to produce a partial
    answer rather than letting this page render half of one.
  */
  const trial = useMemo(() => resolveTrialState(entitlementsBody), [entitlementsBody]);""",
    ),
    (
        BILLING_PAGE,
        """      {isPaymentFailed ? (
        <div className="mt-3">
          <Alert
            severity="error"
            title="Payment failed — action required"
          >""",
        """      {/* ══ THE TRIAL PANEL (BILL-TRIAL-01) ════════════════════════════════════
          ABOVE the catalogue and above everything else on this page, because it is the only
          block that carries a deadline. A trader who opens this page during a trial is most
          often here to answer one question — "when am I charged, and how do I stop it?" — and
          both halves of that answer are in these four lines.

          THE CANCEL CONTROL IS REPEATED HERE EVEN THOUGH THE CURRENT-PLAN PANEL BELOW ALSO
          CARRIES ONE. That duplication is deliberate: the panel below is reached by scrolling
          past the whole plan catalogue, and the catalogue is a wall of purchase buttons. Asking
          someone who wants to stop a charge to scroll through five upgrade CTAs to find the one
          control that stops it is a dark pattern by layout rather than by copy, and it is the
          kind that survives review because no individual element is wrong.

          Nothing here is computed in the browser: the countdown, the amount, the date and the
          urgency all come from `resolveTrialState`, which reads the server's own figures. See
          that module for why the days remaining are never derived from the client's clock. */}
      {trial ? (
        <div className="mt-3">
          <Alert
            severity={trial.urgency === 'imminent' ? 'warning' : 'info'}
            title={trial.headline}
          >
            <p>{trial.detail}</p>
            {/* Surfaced only when Razorpay has stopped retrying, which the customer cannot
                discover anywhere else in the product. */}
            {trial.mandateWarning ? (
              <p className="mt-1.5 font-semibold">{trial.mandateWarning}</p>
            ) : null}
            {subscriptionControl === SUBSCRIPTION_CONTROL.CANCEL ? (
              <div className="mt-3">
                <CommandButton
                  intent="danger"
                  size="sm"
                  onClick={handleCancel}
                  loading={isCancelLoading}
                  data-testid="trial-cancel"
                >
                  {trial.cancelCtaLabel}
                </CommandButton>
              </div>
            ) : null}
          </Alert>
        </div>
      ) : null}

      {isPaymentFailed ? (
        <div className="mt-3">
          <Alert
            severity="error"
            title="Payment failed — action required"
          >""",
    ),
    # ══════════════════════════════════════════════════════════════════════════════════════
    # components/landing/Pricing.jsx — WEB ONLY (desktop routes to /signin)
    # ══════════════════════════════════════════════════════════════════════════════════════
    (
        PRICING,
        "import { api } from '../../api'",
        """import { api } from '../../api'
import { planOffersTrial, trialOfferCopy } from '../../lib/trialState'""",
    ),
    (
        PRICING,
        """    return { amount: monthly, annualTotal: null, savings: null, decimals: 2 }
  }""",
        """    return { amount: monthly, annualTotal: null, savings: null, decimals: 2 }
  }

  /**
   * The trial offer line for a plan, or `null`.
   *
   * BILL-TRIAL-01. SERVER ONLY — there is deliberately no local fallback, unlike `priceFor`
   * above. Two reasons, and the second is the one that decides it:
   *
   *   * The trial charge is the GATEWAY's minimum in the charge currency, not a conversion of
   *     a rupee figure, so the local `PLANS` constants contain nothing that could stand in
   *     for it. There is no honest fallback to write.
   *   * `trialOfferCopy` refuses to produce a sentence unless it has BOTH the trial amount
   *     and the renewal amount. A pricing card that said "₹1 for 10 days" without naming the
   *     ₹999 that follows would be the dark pattern this feature is built to avoid, in its
   *     most visible location. So when the server has not answered, the card shows its
   *     ordinary price and no trial line — which is a true, if incomplete, price list.
   *
   * No eligibility argument is passed: this is the PUBLIC pricing page and the visitor has no
   * account to check. `planOffersTrial` treats an absent eligibility as "show the catalogue
   * offer", which is correct here — the card describes what the plan includes, not what this
   * particular person still qualifies for.
   */
  const trialFor = (plan) => {
    const server = serverPlans[plan.id]
    if (!server) return null
    if (!planOffersTrial(server, undefined, isAnnual ? 'year' : 'month')) return null
    return trialOfferCopy(server, isAnnual ? 'year' : 'month')
  }""",
    ),
    (
        PRICING,
        """              const priced = priceFor(plan)
              const isRecommended = plan.recommended
              const isQuoted = plan.inr === null""",
        """              const priced = priceFor(plan)
              const trial = trialFor(plan)
              const isRecommended = plan.recommended
              const isQuoted = plan.inr === null""",
    ),
    (
        PRICING,
        """                    {isQuoted ? (
                      <p className="mt-1.5 text-xs text-content-secondary">
                        Priced per agreement.
                      </p>
                    ) : null}
                  </div>""",
        """                    {isQuoted ? (
                      <p className="mt-1.5 text-xs text-content-secondary">
                        Priced per agreement.
                      </p>
                    ) : null}
                    {/* BILL-TRIAL-01 — the trial offer, and the charge that follows it, in one
                        sentence from `trialOfferCopy`.

                        THE TWO FIGURES ARE NOT SPLIT ACROSS TWO ELEMENTS, and that is the point.
                        It would be easy to render the eye-catching "₹1 for 10 days" prominently
                        and put "then ₹999/month" somewhere quieter; `trialOfferCopy` returns one
                        `sentence` containing both so that styling cannot separate them. The
                        renewal half is not fine print — it is the price. */}
                    {trial ? (
                      <p
                        className="mt-2.5 text-xs font-semibold text-brand"
                        data-testid={`trial-offer-${plan.id}`}
                      >
                        {trial.sentence}
                      </p>
                    ) : null}
                  </div>""",
    ),
    (
        PRICING,
        """                        {plan.cta}
                        {/* The CTA quotes the SAME figure the card does, in the same currency.
                            It used to hardcode the rupee constant, which under a dollar heading
                            would have read "Start Automating — ₹499" beside "$5.20". */}
                        {priced && priced.amount > 0
                          ? ` — ${symbol}${formatMoney(priced.amount, priced.decimals)}`
                          : ''}""",
        """                        {/* BILL-TRIAL-01: when a trial is on offer the CTA leads with it and
                            quotes the TRIAL charge, because that is the amount pressing this
                            button results in. Quoting the monthly price next to "Start your
                            10-day trial" would name a figure the visitor is not about to pay.

                            The renewal figure is not dropped — it is in the offer sentence
                            directly above, which `trialOfferCopy` guarantees contains both. */}
                        {trial
                          ? `Start your ${trial.days}-day trial — ${trial.trialLabel}`
                          : (
                            <>
                              {plan.cta}
                              {/* The CTA quotes the SAME figure the card does, in the same
                                  currency. It used to hardcode the rupee constant, which under
                                  a dollar heading would have read "Start Automating — ₹499"
                                  beside "$5.20". */}
                              {priced && priced.amount > 0
                                ? ` — ${symbol}${formatMoney(priced.amount, priced.decimals)}`
                                : ''}
                            </>
                          )}""",
    ),
]

MARKERS = {
    CHECKOUT: [
        "readCheckoutMode",
        "razorpay_subscription_id",
        "subscription_id: readSubscriptionId(session)",
    ],
    CONTROLS: ["hasGatewaySubscription"],
    API: ["getTrialEligibility", "verifySubscription", "autopay_stopped"],
    BILLING_PAGE: [
        "resolveTrialState",
        "start_trial: true",
        "verifySubscription",
        "hasGatewaySubscription",
        "trial-cancel",
    ],
    PRICING: ["trialOfferCopy", "planOffersTrial", "const trialFor", "trial-offer-"],
}
