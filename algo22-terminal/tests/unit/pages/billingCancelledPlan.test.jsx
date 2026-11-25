/**
 * tests/unit/pages/billingCancelledPlan.test.jsx -- BILL-CANCEL-02.
 *
 * A customer who cancelled saw their plan still labelled "Current" with a disabled "Current
 * plan" button, and a "Resume subscription" control. A cancellation is now final: no Resume,
 * the plan card says "Cancelled -- ends <date>", and "Subscribe again" starts a new checkout.
 * Harness copied from billingTrialOffer.test.jsx.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

/*
 * `vi.hoisted` because `vi.mock` factories are lifted above every `const` in the file, so a
 * factory closing over an ordinary top-level binding throws `Cannot access 'x' before
 * initialization`. Same pattern as `billingSocketLifecycle.test.jsx`, for the same reason.
 */
const { mockBilling, wsMock } = vi.hoisted(() => ({
  mockBilling: {
    getPlans: vi.fn(),
    getEntitlements: vi.fn(),
    getInvoices: vi.fn(),
    getTrialEligibility: vi.fn(),
    createCheckout: vi.fn(),
    verifyPayment: vi.fn(),
    verifySubscription: vi.fn(),
    cancelSubscription: vi.fn(),
    resumeSubscription: vi.fn(),
    setCurrency: vi.fn(),
  },
  wsMock: { subscribe: vi.fn(() => () => {}), on: vi.fn(() => () => {}), off: vi.fn() },
}));

vi.mock('../../../src/websocketClient', () => ({ default: wsMock }));

vi.mock('../../../src/api', async () => {
  // `isAuthenticated` comes from the REAL transport rather than being stubbed: a `vi.mock`
  // factory replaces the whole module, and `useEntitlements.load()` calls it unguarded, so an
  // omitted export surfaces as an unhandled error with every test still reporting as passed.
  // `tests/test_api_mock_factories_declare_isauthenticated.py` is the guard for that.
  const { isAuthenticated, getToken } = await import('../../../src/apiClient');
  const api = { billing: mockBilling };
  return { api, endpoints: api, default: api, isAuthenticated, getToken };
});

import Billing from '../../../src/pages/Billing';

const {
  getPlans,
  getEntitlements,
  getInvoices,
  getTrialEligibility,
  createCheckout,
} = mockBilling;

/** One `/api/billing/plans` entry, with the trial terms the server sends. */
const planRow = ({ id, name, monthly, renewalMinor, annualMinor }) => ({
  id,
  name,
  description: `${name} plan`,
  currency: 'INR',
  currency_symbol: '₹',
  localized_price: monthly,
  decimals: 2,
  features: ['strategy_builder', 'backtesting'],
  cta_label: 'Start Automating',
  is_custom_priced: false,
  recommended: id === 'pro',
  checkout_currency: 'INR',
  annual: annualMinor
    ? {
        localized_price: annualMinor / 100,
        monthly_equivalent: Math.round(annualMinor / 1200),
        savings_percent: 17,
        checkout_amount_minor: annualMinor,
        checkout_currency: 'INR',
      }
    : null,
  trial: renewalMinor
    ? {
        trial_days: 10,
        trial_amount_minor: 100,
        trial_currency: 'INR',
        trial_price_source: 'gateway_minimum',
        renewal_amount_minor: renewalMinor,
        renewal_currency: 'INR',
        renewal_interval: 'month',
        plan: id,
        plan_name: name,
        tier: id.toUpperCase(),
        autopay: true,
        cancellable_until_charge: true,
      }
    : null,
  trial_annual: annualMinor
    ? {
        trial_days: 10,
        trial_amount_minor: 100,
        trial_currency: 'INR',
        trial_price_source: 'gateway_minimum',
        renewal_amount_minor: annualMinor,
        renewal_currency: 'INR',
        renewal_interval: 'year',
        plan: id,
        plan_name: name,
        tier: id.toUpperCase(),
        autopay: true,
        cancellable_until_charge: true,
      }
    : null,
});

const PLANS = {
  currency: 'INR',
  currency_symbol: '₹',
  plans: [
    planRow({ id: 'free', name: 'Free', monthly: 0, renewalMinor: null, annualMinor: null }),
    planRow({ id: 'starter', name: 'Trader', monthly: 499, renewalMinor: 49900, annualMinor: 499000 }),
    planRow({ id: 'pro', name: 'Pro Quant', monthly: 999, renewalMinor: 99900, annualMinor: 999000 }),
  ],
};

/** A FREE account: nothing to cancel, everything to offer. */
const _UNUSED_FREE = {
  plan: 'free',
  display_name: 'Free',
  features: [],
  quotas: {},
  usage: {},
  subscription_status: 'active',
  cancel_at_period_end: false,
  is_trialing: false,
  trial_consumed: false,
  has_gateway_subscription: false,
};

const mount = () =>
  render(
    <MemoryRouter>
      <Billing />
    </MemoryRouter>,
  );


/** A Pro Quant subscriber who cancelled: paid to Dec 5, cancellation scheduled. */
const CANCELLED_PRO = {
  plan: 'pro',
  display_name: 'Pro Quant',
  features: [],
  quotas: {},
  usage: {},
  subscription_status: 'cancelled',
  cancel_at_period_end: true,
  renewal_date: '2026-12-05T00:00:00Z',
  is_trialing: false,
  trial_consumed: true,
  has_gateway_subscription: false,
};

describe('Billing page — a cancelled plan (BILL-CANCEL-02)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.setItem('token', 'test-token');
    getPlans.mockResolvedValue(PLANS);
    getEntitlements.mockResolvedValue(CANCELLED_PRO);
    getInvoices.mockResolvedValue([]);
    getTrialEligibility.mockResolvedValue({ eligible: false, reason: 'TRIAL_ALREADY_USED' });
    createCheckout.mockResolvedValue({ provider: 'razorpay', checkoutUrl: null });
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  it('offers no Resume once the plan is cancelled', async () => {
    mount();
    await waitFor(() => screen.getByTestId('billing-cancelled-note'));
    expect(screen.queryByText(/Resume subscription/i)).toBeNull();
    expect(screen.getByTestId('billing-cancelled-note').textContent).toMatch(
      /cancelled and will not renew/,
    );
  });

  it('does not label the cancelled plan Current, and lets the customer subscribe again', async () => {
    mount();
    const badge = await waitFor(() => screen.getByTestId('billing-plan-ending-pro'));
    expect(badge.textContent).toMatch(/Cancelled/);
    // "Current plan" is still the summary panel's own heading; what must be gone is the badge on
    // the plan card and the disabled "Current plan" button.
    expect(screen.queryByText(/^Current$/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Current plan$/ })).toBeNull();

    const again = screen.getByText('Subscribe again').closest('button');
    expect(again.disabled).toBe(false);
    fireEvent.click(again);
    await waitFor(() => expect(createCheckout).toHaveBeenCalled());
    expect(createCheckout.mock.calls[0][0]).toMatchObject({ tier: 'pro' });
  });
});

describe('Billing page — Free after a cancelled trial (BILL-CANCEL-03)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.setItem('token', 'test-token');
    getPlans.mockResolvedValue(PLANS);
    // What the account looks like once a trial cancellation moved it to Free: the plan is free,
    // and the status still records that the last subscription was cancelled.
    getEntitlements.mockResolvedValue({
      ...CANCELLED_PRO,
      plan: 'free',
      display_name: 'Free',
      cancel_at_period_end: false,
      renewal_date: null,
    });
    getInvoices.mockResolvedValue([]);
    getTrialEligibility.mockResolvedValue({ eligible: false, reason: 'TRIAL_ALREADY_USED' });
  });

  afterEach(() => {
    sessionStorage.clear();
  });

  it('shows Free as the current plan, not "Cancelled", with no "Subscribe again"', async () => {
    mount();
    await waitFor(() => screen.getByText('Current'));
    expect(screen.queryByTestId('billing-plan-ending-free')).toBeNull();
    expect(screen.queryByText('Subscribe again')).toBeNull();
    expect(screen.queryByTestId('billing-cancelled-note')).toBeNull();
    expect(screen.queryByText(/^cancelled$/i)).toBeNull();
  });
});
