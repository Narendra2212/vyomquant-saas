/**
 * ═══════════════════════════════════════════════════════════════════════════
 * src/lib/trialState.js — what the trial panel says, as a decision that can be asserted
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * BILL-TRIAL-01. The platform sells ten days of a paid plan for one unit of the charge
 * currency, with an autopay mandate that debits the full published price on day ten. This
 * module turns the server's entitlements payload into the words and the urgency the billing
 * page renders, for the same reason `lib/billingControls.js` exists: the rule was going to be
 * an inline JSX ternary, and the rule is the part that must not be got wrong.
 *
 * THE ONE RULE THIS MODULE ENFORCES
 * =================================
 * **A trial is never described without the charge that follows it.** Every value this module
 * produces that mentions the trial also carries `chargeAmountLabel` and `chargeDateLabel`, and
 * {@link resolveTrialState} returns `null` — no panel at all — when it has the trial but not
 * the charge. A "10 days for ₹1" banner with the ₹999 debit missing is the dark pattern the
 * whole feature is shaped against, and the way to make it unbuildable is to refuse to produce
 * a partial answer.
 *
 * That is why there is no `trialBadge()` that takes a status alone. The badge is only reachable
 * through the resolver, which can see whether the amount is there.
 *
 * NOTHING IS COMPUTED FROM THE BROWSER'S CLOCK
 * ============================================
 * `daysRemaining` is the server's `trial_days_remaining`, passed through. It is NOT derived
 * from `trial_end_date` here, even though that field is present and the arithmetic is trivial.
 * Two reasons, and the second is the real one:
 *
 *   * A trader can set their own clock, and this number is what tells them how long they have
 *     to cancel before being charged.
 *   * It has to agree with the date Razorpay will actually debit on. The server computes it
 *     from the same instant it stored as the gateway's `start_at`. A second, independent
 *     calculation here would drift from that by whatever the clock skew is, and the customer
 *     would be shown a different deadline from the one the mandate honours.
 *
 * So when the server does not send the number, this module reports `daysRemaining: null` and
 * the page renders the date without a countdown. An absent figure and a fabricated one look
 * identical to a trader and mean opposite things — the same rule `design/reported.js` applies
 * to every other unreadable figure.
 *
 * URGENCY IS A PROPERTY OF THE DEADLINE, NOT OF THE DESIGN
 * ========================================================
 * {@link TRIAL_URGENCY} has three levels and the thresholds are stated here rather than in the
 * page, so a test can pin them. The hue is asked of `design/semantic.js`'s `statusToken`,
 * which is the one module permitted to turn a state into a colour (Requirement 1.4) — this
 * module names a semantic state and never a colour.
 */

import { statusToken } from '../design/semantic';

// ── Urgency ────────────────────────────────────────────────────────────────────────────

/** More than three days left. The trial is simply running. */
export const TRIAL_URGENCY_CALM = 'calm';

/** Three days or fewer. The charge is close enough to mention prominently. */
export const TRIAL_URGENCY_SOON = 'soon';

/** The last day, or the deadline has passed with the trial not yet converted. */
export const TRIAL_URGENCY_IMMINENT = 'imminent';

/**
 * Days remaining at or below which the charge is "soon".
 *
 * Three, because that is long enough for a customer who checks the product a couple of times a
 * week to still see the warning before being debited. A tighter threshold would put the notice
 * in front of only the people who happen to log in on the final day.
 */
export const TRIAL_SOON_THRESHOLD_DAYS = 3;

/** Days remaining at or below which the charge is "imminent". */
export const TRIAL_IMMINENT_THRESHOLD_DAYS = 1;

/** The three urgency levels, frozen so a property test can generate from the same list. */
export const TRIAL_URGENCY = Object.freeze([
  TRIAL_URGENCY_CALM,
  TRIAL_URGENCY_SOON,
  TRIAL_URGENCY_IMMINENT,
]);

/** Urgency → the semantic state its hue is asked for under. */
const URGENCY_TOKEN_STATE = Object.freeze({
  [TRIAL_URGENCY_CALM]: 'live',
  [TRIAL_URGENCY_SOON]: 'warning',
  [TRIAL_URGENCY_IMMINENT]: 'error',
});

/**
 * How urgent an imminent charge is, from the days remaining.
 *
 * `null` days — the server did not send a countdown — resolves to `SOON`, not `CALM`. The
 * deadline exists whether or not we can count down to it, and the cost of over-stating urgency
 * is a customer who looks at their billing page a day early; the cost of under-stating it is one
 * who is charged without noticing. Only one of those is worth protecting against.
 *
 * @param {number|null|undefined} daysRemaining
 * @returns {'calm'|'soon'|'imminent'}
 */
export function trialUrgency(daysRemaining) {
  if (!Number.isFinite(daysRemaining)) return TRIAL_URGENCY_SOON;
  if (daysRemaining <= TRIAL_IMMINENT_THRESHOLD_DAYS) return TRIAL_URGENCY_IMMINENT;
  if (daysRemaining <= TRIAL_SOON_THRESHOLD_DAYS) return TRIAL_URGENCY_SOON;
  return TRIAL_URGENCY_CALM;
}

// ── Reading the server ─────────────────────────────────────────────────────────────────

/**
 * Server text, or `null`. Never the empty string — a blank is an absent value wearing a
 * present value's clothes. Same helper, same reasoning, as `design/subscriptionState.js`.
 */
function serverText(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text === '' ? null : text;
}

/** A finite non-negative integer, or `null`. Rejects `'3'`, `NaN`, `-1` and `Infinity`. */
function serverCount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.floor(value);
}

/**
 * Minor units → a display string, using the currency's own symbol where one is known.
 *
 * Every currency this platform can charge is two-decimal — the backend's
 * `DEFAULT_RAZORPAY_CHECKOUT_CURRENCIES` excludes the zero- and three-decimal ones precisely so
 * arithmetic like this is safe — so the divisor is 100 rather than a per-currency exponent.
 *
 * Returns `null` rather than a partial string when the amount cannot be read. The caller is
 * {@link resolveTrialState}, which treats a null here as "no panel": see the module docstring.
 *
 * @param {unknown} minor
 * @param {unknown} currency ISO-4217 code
 * @returns {string|null}
 */
export function formatMinorAmount(minor, currency) {
  const units = serverCount(minor);
  if (units === null || units <= 0) return null;
  const code = serverText(currency);
  if (!code) return null;
  const major = units / 100;
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: code,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(major);
  } catch {
    /*
     * WHEN THIS ACTUALLY FIRES, stated precisely because the obvious guess is wrong.
     *
     * `Intl.NumberFormat` does NOT reject a currency code it has never heard of: any
     * well-formed three-letter code is accepted and rendered with the code itself standing in
     * for a symbol (`ZZZ 1.00`, with a non-breaking space). So this branch is not the
     * "unknown currency" path — that path succeeds above and needs no help.
     *
     * It fires for a MALFORMED code: `Intl` throws `RangeError` when the string is not three
     * letters, which is what a truncated or mis-keyed value from an upstream response looks
     * like. The code and the figure are both real values even then, so they are shown plainly
     * rather than dropped — the alternative is returning null, which the caller reads as "no
     * trial panel", and hiding a debit disclosure over a formatting problem is the wrong
     * trade.
     */
    return `${code} ${major.toFixed(2)}`;
  }
}

/**
 * An ISO instant → a short readable date, or `null`.
 *
 * Formatting only — no clock is consulted and no arithmetic is done, so this cannot disagree
 * with the server's countdown. An unparseable value is `null`, never today's date.
 *
 * @param {unknown} iso
 * @returns {string|null}
 */
export function formatTrialDate(iso) {
  const text = serverText(iso);
  if (!text) return null;
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return null;
  try {
    return new Intl.DateTimeFormat(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(parsed);
  } catch {
    return parsed.toISOString().slice(0, 10);
  }
}

// ── The resolution ─────────────────────────────────────────────────────────────────────

/**
 * @typedef {{
 *   isTrialing: true,
 *   daysRemaining: number|null,
 *   urgency: 'calm'|'soon'|'imminent',
 *   tokenState: string,
 *   token: { group: string, fg: string, wash: string },
 *   chargeAmountLabel: string,
 *   chargeDateLabel: string|null,
 *   headline: string,
 *   detail: string,
 *   cancelCtaLabel: string,
 *   autopayArmed: boolean,
 *   mandateWarning: string|null
 * }} TrialState
 */

/**
 * One entitlements payload → the trial panel to render, or `null` for no panel.
 *
 * Returns `null` in three cases, and they are different facts that happen to share an outcome:
 *
 *   * **Not in a trial.** `is_trialing` is not exactly `true`. The identity check is the same
 *     one `design/subscriptionState.js` makes on `entitling`: a truthy non-boolean is not the
 *     server saying yes.
 *   * **The charge amount is unreadable.** The panel would describe a trial without the debit
 *     that follows it. See the module docstring — this is the one rule here.
 *   * **The payload is not a record at all.** Total over every input, because a page that
 *     throws while rendering a billing panel shows the trader nothing.
 *
 * `renewal_amount_minor` is read from the server's `next_charge_amount_minor`, falling back to
 * the plan's own figure. Both are the server's; neither is computed here.
 *
 * @param {unknown} entitlements `GET /api/billing/entitlements` body, or anything at all.
 * @returns {TrialState|null}
 */
export function resolveTrialState(entitlements) {
  const source = entitlements !== null && typeof entitlements === 'object' ? entitlements : {};

  if (source.is_trialing !== true) return null;

  const chargeAmountLabel = formatMinorAmount(
    source.next_charge_amount_minor ?? source.renewal_amount_minor,
    source.next_charge_currency ?? source.renewal_currency ?? source.currency,
  );
  // THE REFUSAL. A trial we cannot price is a trial we do not advertise.
  if (!chargeAmountLabel) return null;

  const daysRemaining = serverCount(source.trial_days_remaining);
  const chargeDateLabel = formatTrialDate(source.trial_end_date);
  const urgency = trialUrgency(daysRemaining);
  const tokenState = URGENCY_TOKEN_STATE[urgency];

  // `autopay_active` is the server's statement that a standing instruction exists at the
  // gateway. A trial whose mandate is NOT armed is a real state — the authentication
  // succeeded but the mandate was later withdrawn or halted — and it changes what the
  // customer should be told, so it is surfaced rather than assumed.
  const autopayArmed = source.autopay_active === true;
  const autopayState = serverText(source.autopay_state);

  const dayWord = daysRemaining === 1 ? 'day' : 'days';
  const headline = daysRemaining === null
    ? 'Your trial is running'
    : daysRemaining === 0
      ? 'Your trial ends today'
      : `${daysRemaining} ${dayWord} left in your trial`;

  // The two facts, in one sentence, in this order: what will be taken, and when. The date is
  // omitted rather than guessed when it is unreadable, and the sentence still names the amount.
  const detail = chargeDateLabel
    ? `${chargeAmountLabel} will be charged automatically on ${chargeDateLabel}. `
      + 'Cancel before then and you will not be charged.'
    : `${chargeAmountLabel} will be charged automatically when your trial ends. `
      + 'Cancel before then and you will not be charged.';

  return Object.freeze({
    isTrialing: true,
    daysRemaining,
    urgency,
    tokenState,
    token: statusToken(tokenState),
    chargeAmountLabel,
    chargeDateLabel,
    headline,
    detail,
    // Names the OUTCOME, not the action: "Cancel" alone leaves a customer unsure whether they
    // lose access immediately. They do not — they keep the days they paid for.
    cancelCtaLabel: 'Cancel before you are charged',
    autopayArmed,
    // Surfaced only when the mandate is in a state that will stop the plan. `halted` means
    // Razorpay has given up retrying, which the customer cannot discover anywhere else.
    mandateWarning:
      autopayState === 'halted'
        ? 'Automatic payment has failed and we have stopped retrying. Your plan will not '
          + 'renew unless you subscribe again.'
        : null,
  });
}

/**
 * Whether a plan card should offer a trial, from one `/plans` entry.
 *
 * Two independent conditions, and both are the server's: the plan must carry trial terms
 * (`plan.trial` is non-null only for a trial-eligible plan — `SubscriptionEngine.trial_terms`
 * returns null for Free and the sales-led tier), and this account must still be eligible.
 *
 * `eligibility` is optional because the PUBLIC pricing page has no account to check. Omitted,
 * only the catalogue condition applies, which is correct there: an anonymous visitor is being
 * shown what the plan offers, not what they personally still qualify for.
 *
 * @param {unknown} plan One entry from `GET /api/billing/plans`.
 * @param {unknown} [eligibility] `GET /api/billing/trial-eligibility` body.
 * @param {'month'|'year'} [interval]
 * @returns {boolean}
 */
export function planOffersTrial(plan, eligibility, interval = 'month') {
  const source = plan !== null && typeof plan === 'object' ? plan : {};
  const terms = interval === 'year' ? source.trial_annual : source.trial;
  if (terms === null || terms === undefined || typeof terms !== 'object') return false;
  if (eligibility === null || eligibility === undefined) return true;
  const account = typeof eligibility === 'object' ? eligibility : {};
  return account.eligible === true;
}

/**
 * The trial offer sentence for a plan card, or `null`.
 *
 * Both figures or nothing — the same rule as {@link resolveTrialState}. A card that said
 * "₹1 for 10 days" without naming what follows would be the dark pattern in its most visible
 * place, which is the public pricing page.
 *
 * @param {unknown} plan One entry from `GET /api/billing/plans`.
 * @param {'month'|'year'} [interval]
 * @returns {{ trialLabel: string, renewalLabel: string, sentence: string, days: number }|null}
 */
export function trialOfferCopy(plan, interval = 'month') {
  const source = plan !== null && typeof plan === 'object' ? plan : {};
  const terms = interval === 'year' ? source.trial_annual : source.trial;
  if (terms === null || terms === undefined || typeof terms !== 'object') return null;

  const days = serverCount(terms.trial_days);
  const trialLabel = formatMinorAmount(terms.trial_amount_minor, terms.trial_currency);
  const renewalLabel = formatMinorAmount(terms.renewal_amount_minor, terms.renewal_currency);
  if (days === null || !trialLabel || !renewalLabel) return null;

  const cycle = terms.renewal_interval === 'year' ? 'year' : 'month';
  return {
    trialLabel,
    renewalLabel,
    days,
    sentence: `${trialLabel} for ${days} days, then ${renewalLabel}/${cycle}. Cancel anytime.`,
  };
}

export default resolveTrialState;
