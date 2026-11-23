/**
 * BILL-TRIAL-01 — `lib/trialState.js`.
 *
 * WHAT THIS FILE IS FOR
 * =====================
 * The module turns the entitlements payload into the trial panel's words. One rule in it
 * matters more than everything else and is the reason it exists as a module rather than as a
 * JSX ternary:
 *
 *     A TRIAL IS NEVER DESCRIBED WITHOUT THE CHARGE THAT FOLLOWS IT.
 *
 * "10 days left in your trial" with the ₹999 debit missing is the dark pattern this feature
 * is most likely to acquire by accident, because it is the shorter and more appealing
 * sentence. `resolveTrialState` returns `null` — no panel at all — when it has the trial but
 * not the amount, and `describes the trial only when it can also state the charge` is the
 * test that holds that. If it is ever deleted, delete the feature with it.
 *
 * The rest is totality and clock-independence. Totality because a billing panel that throws
 * shows the trader nothing, and clock-independence because the countdown is what somebody
 * decides against when choosing whether to cancel before being debited.
 */
import { describe, expect, it } from 'vitest';

import {
  TRIAL_URGENCY,
  TRIAL_URGENCY_CALM,
  TRIAL_URGENCY_IMMINENT,
  TRIAL_URGENCY_SOON,
  formatMinorAmount,
  formatTrialDate,
  planOffersTrial,
  resolveTrialState,
  trialOfferCopy,
  trialUrgency,
} from '../../../src/lib/trialState';

/** A payload in the shape `GET /api/billing/entitlements` sends during a trial. */
const trialing = (overrides = {}) => ({
  is_trialing: true,
  trial_end_date: '2026-12-03T08:00:00Z',
  trial_days_remaining: 7,
  next_charge_amount_minor: 99900,
  next_charge_currency: 'INR',
  autopay_active: true,
  autopay_state: 'authenticated',
  has_gateway_subscription: true,
  ...overrides,
});

describe('resolveTrialState: the one rule', () => {
  it('describes the trial only when it can also state the charge', () => {
    // THE LOAD-BEARING TEST. Both figures present -> a panel.
    const withAmount = resolveTrialState(trialing());
    expect(withAmount).not.toBeNull();
    expect(withAmount.chargeAmountLabel).toContain('999');
    expect(withAmount.detail).toContain('999');

    // The amount could not be read -> NO PANEL, rather than a trial banner with the debit
    // silently omitted. The server sends null here when `billing_subscriptions` is unreadable.
    expect(resolveTrialState(trialing({ next_charge_amount_minor: null }))).toBeNull();
    expect(resolveTrialState(trialing({ next_charge_amount_minor: 0 }))).toBeNull();
    expect(resolveTrialState(trialing({ next_charge_currency: null }))).toBeNull();
  });

  it('always pairs the amount with the deadline in one sentence', () => {
    // Styling cannot separate them if they are one string. That is the point of `detail`.
    const state = resolveTrialState(trialing());
    expect(state.detail).toMatch(/999/);
    expect(state.detail).toMatch(/3 Dec 2026|Dec 3, 2026|03 Dec 2026/);
    expect(state.detail).toMatch(/not be charged/i);
  });

  it('still names the amount when the date is unreadable', () => {
    // The date is dropped rather than fabricated, and the sentence is rewritten so it still
    // carries the figure. A panel that lost both would be a trial with no disclosed terms.
    const state = resolveTrialState(trialing({ trial_end_date: 'not-a-date' }));
    expect(state).not.toBeNull();
    expect(state.chargeDateLabel).toBeNull();
    expect(state.detail).toMatch(/999/);
    expect(state.detail).toMatch(/when your trial ends/i);
  });
});

describe('resolveTrialState: when there is no panel', () => {
  it('returns null unless the server positively says the account is trialing', () => {
    // Identity check, like `subscriptionState.js` makes on `entitling`: a truthy non-boolean
    // is not the server saying yes.
    expect(resolveTrialState(trialing({ is_trialing: false }))).toBeNull();
    expect(resolveTrialState(trialing({ is_trialing: 'true' }))).toBeNull();
    expect(resolveTrialState(trialing({ is_trialing: 1 }))).toBeNull();
    expect(resolveTrialState(trialing({ is_trialing: undefined }))).toBeNull();
  });

  it('is total over inputs that are not records at all', () => {
    // A billing panel that throws while rendering shows the trader nothing, so every input
    // has to produce an answer.
    for (const input of [null, undefined, 'trialing', 42, [], true, NaN]) {
      expect(() => resolveTrialState(input)).not.toThrow();
      expect(resolveTrialState(input)).toBeNull();
    }
  });
});

describe('resolveTrialState: the countdown is the server’s', () => {
  it('passes trial_days_remaining through without recomputing it', () => {
    // Deliberately inconsistent input: a date far in the future with 2 days reported. The
    // module must report 2 — the server computed it from the instant the gateway holds as
    // `start_at`, and a local recomputation would drift from the date Razorpay debits on.
    const state = resolveTrialState(
      trialing({ trial_end_date: '2030-01-01T00:00:00Z', trial_days_remaining: 2 }),
    );
    expect(state.daysRemaining).toBe(2);
    expect(state.headline).toContain('2 days');
  });

  it('reports null rather than deriving a countdown the server did not send', () => {
    const state = resolveTrialState(trialing({ trial_days_remaining: null }));
    expect(state.daysRemaining).toBeNull();
    // An absent figure and a fabricated one look the same to a trader and mean opposites.
    expect(state.headline).toBe('Your trial is running');
  });

  it('rejects a countdown that is not a sane number', () => {
    for (const bad of ['3', -1, Infinity, NaN, {}]) {
      expect(resolveTrialState(trialing({ trial_days_remaining: bad })).daysRemaining)
        .toBeNull();
    }
  });

  it('says "ends today" at zero and uses the singular at one', () => {
    expect(resolveTrialState(trialing({ trial_days_remaining: 0 })).headline)
      .toBe('Your trial ends today');
    expect(resolveTrialState(trialing({ trial_days_remaining: 1 })).headline)
      .toContain('1 day left');
  });
});

describe('trialUrgency', () => {
  it('escalates as the deadline approaches', () => {
    expect(trialUrgency(10)).toBe(TRIAL_URGENCY_CALM);
    expect(trialUrgency(4)).toBe(TRIAL_URGENCY_CALM);
    expect(trialUrgency(3)).toBe(TRIAL_URGENCY_SOON);
    expect(trialUrgency(1)).toBe(TRIAL_URGENCY_IMMINENT);
    expect(trialUrgency(0)).toBe(TRIAL_URGENCY_IMMINENT);
  });

  it('treats an unknown countdown as SOON, not CALM', () => {
    // The deadline exists whether or not we can count down to it. Over-stating urgency costs
    // a trader an early look at their billing page; under-stating it costs them a charge they
    // did not notice. Only one of those is worth protecting against.
    expect(trialUrgency(null)).toBe(TRIAL_URGENCY_SOON);
    expect(trialUrgency(undefined)).toBe(TRIAL_URGENCY_SOON);
  });

  it('only ever produces one of the three declared levels', () => {
    for (const input of [null, undefined, -5, 0, 1, 3, 4, 999, NaN, 'x', {}]) {
      expect(TRIAL_URGENCY).toContain(trialUrgency(input));
    }
  });
});

describe('resolveTrialState: the mandate', () => {
  it('reports autopay as armed only when the server says so', () => {
    expect(resolveTrialState(trialing()).autopayArmed).toBe(true);
    expect(resolveTrialState(trialing({ autopay_active: false })).autopayArmed).toBe(false);
    expect(resolveTrialState(trialing({ autopay_active: 'yes' })).autopayArmed).toBe(false);
  });

  it('warns when Razorpay has stopped retrying, which is invisible elsewhere', () => {
    const halted = resolveTrialState(trialing({ autopay_state: 'halted' }));
    expect(halted.mandateWarning).toMatch(/stopped retrying/i);
    // No warning in the ordinary case: a banner on every trial would train people to ignore it.
    expect(resolveTrialState(trialing()).mandateWarning).toBeNull();
  });

  it('names the outcome in the cancel label, not just the action', () => {
    // "Cancel" alone leaves a customer unsure whether they lose access immediately. They do
    // not — they keep the days they paid for.
    expect(resolveTrialState(trialing()).cancelCtaLabel).toMatch(/before you are charged/i);
  });
});

describe('formatMinorAmount', () => {
  it('converts minor units to the currency’s own notation', () => {
    expect(formatMinorAmount(99900, 'INR')).toMatch(/999/);
    expect(formatMinorAmount(100, 'USD')).toMatch(/1\.00/);
  });

  it('returns null rather than a partial string when the input is unusable', () => {
    // The caller treats null as "no panel", so a half-formatted amount must never escape.
    expect(formatMinorAmount(null, 'INR')).toBeNull();
    expect(formatMinorAmount(0, 'INR')).toBeNull();
    expect(formatMinorAmount(-100, 'INR')).toBeNull();
    expect(formatMinorAmount('99900', 'INR')).toBeNull();
    expect(formatMinorAmount(99900, null)).toBeNull();
    expect(formatMinorAmount(99900, '')).toBeNull();
  });

  it('renders an unrecognised but well-formed code through Intl, not the fallback', () => {
    /*
     * `Intl.NumberFormat` accepts ANY well-formed three-letter currency code and uses the
     * code itself in place of a symbol. It does not throw, so the `catch` in the module is
     * NOT the unknown-currency path — asserted here because that is the natural wrong guess,
     * and a reader who believed it would think the fallback was covering a case it never sees.
     *
     * Matched loosely on purpose: Intl separates the code from the figure with a NON-BREAKING
     * space (U+00A0), and pinning the exact character would make this test a statement about
     * ICU's spacing rather than about this module.
     */
    const formatted = formatMinorAmount(100, 'ZZZ');
    expect(formatted).toMatch(/ZZZ/);
    expect(formatted).toMatch(/1\.00/);
  });

  it('falls back to code plus figure when the code is malformed enough for Intl to throw', () => {
    // The real trigger for the fallback: not three letters, so `Intl` raises RangeError. Both
    // halves are still real values, so they are shown plainly rather than dropped — returning
    // null would read as "no trial panel" and hide a debit disclosure over a formatting fault.
    expect(formatMinorAmount(100, 'ZZZZ')).toBe('ZZZZ 1.00');
    expect(formatMinorAmount(250, 'Z')).toBe('Z 2.50');
  });
});

describe('formatTrialDate', () => {
  it('formats a real instant and refuses anything else', () => {
    expect(formatTrialDate('2026-12-03T08:00:00Z')).toMatch(/2026/);
    // Never today's date as a stand-in for an unreadable one.
    expect(formatTrialDate('not-a-date')).toBeNull();
    expect(formatTrialDate(null)).toBeNull();
    expect(formatTrialDate('')).toBeNull();
    expect(formatTrialDate(1764748800000)).toBeNull();
  });
});

describe('planOffersTrial', () => {
  const plan = { id: 'pro', trial: { trial_days: 10 }, trial_annual: { trial_days: 10 } };

  it('requires the server to have sent trial terms for the plan', () => {
    // `trial_terms` returns null for Free and the sales-led tier, and this is a direct
    // pass-through of that answer — the catalogue decides, not the browser.
    expect(planOffersTrial(plan)).toBe(true);
    expect(planOffersTrial({ id: 'free', trial: null })).toBe(false);
    expect(planOffersTrial({ id: 'scale' })).toBe(false);
  });

  it('shows the catalogue offer when no account eligibility is supplied', () => {
    // The public pricing page has no account to check. The card describes what the plan
    // includes, not what a particular visitor still qualifies for.
    expect(planOffersTrial(plan, undefined)).toBe(true);
  });

  it('respects a supplied eligibility verdict', () => {
    expect(planOffersTrial(plan, { eligible: true })).toBe(true);
    expect(planOffersTrial(plan, { eligible: false })).toBe(false);
    // Identity-checked: a truthy non-boolean is not the server saying yes.
    expect(planOffersTrial(plan, { eligible: 'yes' })).toBe(false);
  });

  it('selects the interval’s own terms', () => {
    expect(planOffersTrial({ trial: { a: 1 }, trial_annual: null }, undefined, 'year'))
      .toBe(false);
  });

  it('is total over junk input', () => {
    for (const input of [null, undefined, 'pro', 42, []]) {
      expect(() => planOffersTrial(input)).not.toThrow();
      expect(planOffersTrial(input)).toBe(false);
    }
  });
});

describe('trialOfferCopy', () => {
  const terms = {
    trial_days: 10,
    trial_amount_minor: 100,
    trial_currency: 'INR',
    renewal_amount_minor: 99900,
    renewal_currency: 'INR',
    renewal_interval: 'month',
  };

  it('puts both figures in one sentence', () => {
    // Same rule as `resolveTrialState`, in its most visible place: the public pricing card.
    const copy = trialOfferCopy({ trial: terms });
    expect(copy.sentence).toMatch(/for 10 days/);
    expect(copy.sentence).toMatch(/999/);
    expect(copy.sentence).toMatch(/then/i);
    expect(copy.sentence).toMatch(/Cancel anytime/i);
  });

  it('refuses to produce a sentence missing either figure', () => {
    expect(trialOfferCopy({ trial: { ...terms, renewal_amount_minor: null } })).toBeNull();
    expect(trialOfferCopy({ trial: { ...terms, trial_amount_minor: null } })).toBeNull();
    expect(trialOfferCopy({ trial: { ...terms, trial_days: null } })).toBeNull();
  });

  it('quotes the annual cycle when asked for the annual terms', () => {
    const copy = trialOfferCopy(
      { trial_annual: { ...terms, renewal_amount_minor: 999000, renewal_interval: 'year' } },
      'year',
    );
    expect(copy.sentence).toMatch(/\/year/);
    expect(copy.sentence).toMatch(/9,?990/);
  });

  it('returns null for a plan with no trial', () => {
    expect(trialOfferCopy({ trial: null })).toBeNull();
    expect(trialOfferCopy({})).toBeNull();
    expect(trialOfferCopy(null)).toBeNull();
  });
});
