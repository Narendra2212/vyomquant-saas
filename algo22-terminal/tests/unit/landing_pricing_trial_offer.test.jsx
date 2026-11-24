/**
 * tests/unit/landing_pricing_trial_offer.test.jsx — the trial offer, on the public price list.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * BILL-TRIAL-01 shipped the trial and it was reported as NOT VISIBLE on the landing page. The
 * backend was verified to send complete `trial` terms for the three eligible plans, so the
 * question was whether the render path consumed them. Nothing asserted that it did: the existing
 * pricing suite builds a catalogue WITHOUT `trial`, so it passes whether the offer renders or not.
 *
 * That gap is the actual defect this file closes. A feature whose visibility nothing asserts is a
 * feature that can be invisible in production while every test is green.
 *
 * WHAT IS ASSERTED, AND THE ONE RULE THAT MATTERS MOST
 * ---------------------------------------------------
 * The offer sentence must name BOTH figures — the trial charge and the price that follows it. A
 * card reading "₹1 for 10 days" without the ₹999 beside it is the dark pattern this whole feature
 * is shaped to prevent, and it is most dangerous exactly here, on the page that sells the plan.
 * `trialOfferCopy` returns ONE sentence containing both so styling cannot separate them, and the
 * test below asserts both halves are present in the same element rather than merely somewhere on
 * the page.
 *
 * The negative cases are equally load-bearing: Free has nothing to debit and the custom tier is
 * quoted per agreement, so neither may advertise a trial. And a catalogue that arrives WITHOUT
 * trial terms — an older backend, or a read that failed — must render the ordinary price list
 * rather than a half-built offer.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Pricing from '../../src/components/landing/Pricing';
import { api } from '../../src/api';

/**
 * A `GET /api/billing/plans` response carrying trial terms, in the shape
 * `PricingService.get_localized_plans` actually returns.
 *
 * The `trial` sub-object is transcribed from `SubscriptionEngine.trial_terms`' return value —
 * field for field, including the ones this component does not read — because a payload invented
 * here that the server never sends would make the suite prove nothing. Verified against a live
 * call to that service: trial_amount_minor is 100 in every chargeable currency (the gateway
 * floor), and renewal_amount_minor is the plan's own localised price in minor units.
 */
const withTrial = ({ currency, symbol, rows }) => ({
  country: currency === 'INR' ? 'IN' : 'US',
  currency,
  currency_symbol: symbol,
  base_currency: 'INR',
  base_currency_symbol: '₹',
  supported_currencies: null,
  plans: Object.entries(rows).map(([id, row]) => ({
    id,
    currency,
    currency_symbol: symbol,
    decimals: 2,
    base_currency: 'INR',
    localized_price: row.monthly,
    price_source: currency === 'INR' ? 'published' : 'fx',
    annual:
      row.annualTotal == null
        ? null
        : {
            localized_price: row.annualTotal,
            monthly_equivalent: row.monthlyEquivalent,
            savings_percent: 17,
            price_source: currency === 'INR' ? 'published' : 'fx',
            checkout_amount_minor: Math.round(row.annualTotal * 100),
            checkout_currency: currency,
          },
    trial: row.renewalMinor
      ? {
          trial_days: 10,
          trial_amount_minor: 100,
          trial_currency: currency,
          trial_price_source: 'gateway_minimum',
          renewal_amount_minor: row.renewalMinor,
          renewal_currency: currency,
          renewal_interval: 'month',
          plan: id,
          plan_name: id,
          tier: id.toUpperCase(),
          autopay: true,
          cancellable_until_charge: true,
        }
      : null,
    trial_annual: row.annualMinor
      ? {
          trial_days: 10,
          trial_amount_minor: 100,
          trial_currency: currency,
          trial_price_source: 'gateway_minimum',
          renewal_amount_minor: row.annualMinor,
          renewal_currency: currency,
          renewal_interval: 'year',
          plan: id,
          plan_name: id,
          tier: id.toUpperCase(),
          autopay: true,
          cancellable_until_charge: true,
        }
      : null,
  })),
});

/** The published rupee list, with the trial terms the server sends alongside it. */
const INR_WITH_TRIAL = withTrial({
  currency: 'INR',
  symbol: '₹',
  rows: {
    // Free is ₹0 and carries no trial — `trial_terms` returns null for it.
    free: { monthly: 0, annualTotal: null, monthlyEquivalent: null, renewalMinor: null },
    starter: { monthly: 499, annualTotal: 4990, monthlyEquivalent: 416, renewalMinor: 49900, annualMinor: 499000 },
    pro: { monthly: 999, annualTotal: 9990, monthlyEquivalent: 833, renewalMinor: 99900, annualMinor: 999000 },
    enterprise: { monthly: 2499, annualTotal: 24990, monthlyEquivalent: 2083, renewalMinor: 249900, annualMinor: 2499000 },
    // The custom tier is quoted, not listed.
    scale: { monthly: 0, annualTotal: null, monthlyEquivalent: null, renewalMinor: null },
  },
});

/** The same list without any trial terms — an older backend, or a plan set that offers none. */
const INR_NO_TRIAL = {
  ...INR_WITH_TRIAL,
  plans: INR_WITH_TRIAL.plans.map((plan) => ({ ...plan, trial: null, trial_annual: null })),
};

const mount = () =>
  render(
    <MemoryRouter>
      <Pricing />
    </MemoryRouter>,
  );

describe('Landing pricing — the trial offer', () => {
  let getPublicPlans;

  beforeEach(() => {
    vi.restoreAllMocks();
    getPublicPlans = vi.spyOn(api.billing, 'getPublicPlans');
  });

  it('shows the trial charge AND the price that follows it, in one sentence', async () => {
    // THE LOAD-BEARING ASSERTION. Both figures in the SAME element: a test that looked for
    // them anywhere on the page would pass against a layout that put the ₹999 in a footnote.
    getPublicPlans.mockResolvedValue(INR_WITH_TRIAL);
    mount();

    const offer = await waitFor(() => screen.getByTestId('trial-offer-pro'));
    expect(offer.textContent).toMatch(/10 days/);
    expect(offer.textContent).toMatch(/₹1\.00/);
    expect(offer.textContent).toMatch(/999/);
    expect(offer.textContent).toMatch(/month/);
    expect(offer.textContent).toMatch(/cancel anytime/i);
  });

  it('offers the trial on every self-serve paid plan', async () => {
    getPublicPlans.mockResolvedValue(INR_WITH_TRIAL);
    mount();

    await waitFor(() => screen.getByTestId('trial-offer-starter'));
    for (const [id, renewal] of [['starter', '499'], ['pro', '999'], ['enterprise', '2,499']]) {
      const offer = screen.getByTestId(`trial-offer-${id}`);
      expect(offer.textContent).toMatch(/₹1\.00 for 10 days/);
      expect(offer.textContent).toContain(renewal);
    }
  });

  it('never offers a trial on Free or on the quoted tier', async () => {
    // Free has nothing to debit on day ten; the custom tier has no published price to debit.
    // `trial_terms` returns null for both and this is the pass-through of that answer.
    getPublicPlans.mockResolvedValue(INR_WITH_TRIAL);
    mount();

    await waitFor(() => screen.getByTestId('trial-offer-pro'));
    expect(screen.queryByTestId('trial-offer-free')).toBeNull();
    expect(screen.queryByTestId('trial-offer-scale')).toBeNull();
  });

  it('leads the call to action with the trial, quoting the trial charge', async () => {
    // Pressing the button results in the TRIAL charge, so that is the figure it names. Quoting
    // the monthly price next to "Start your 10-day trial" would name an amount the visitor is
    // not about to pay.
    getPublicPlans.mockResolvedValue(INR_WITH_TRIAL);
    mount();

    await waitFor(() => screen.getByTestId('trial-offer-pro'));
    const card = screen.getByTestId('trial-offer-pro').closest('[data-plan="pro"]');
    expect(card).not.toBeNull();
    const cta = card.querySelector('a[href="/signup"]');
    expect(cta.textContent).toMatch(/Start your 10-day trial/);
    expect(cta.textContent).toMatch(/₹1\.00/);
  });

  it('prices the annual trial against the annual renewal', async () => {
    getPublicPlans.mockResolvedValue(INR_WITH_TRIAL);
    mount();

    await waitFor(() => screen.getByTestId('trial-offer-pro'));
    fireEvent.click(screen.getByText('Annual'));

    await waitFor(() => {
      const offer = screen.getByTestId('trial-offer-pro');
      // Still the floor charge for the trial -- it is a gateway minimum, not a fraction of the
      // plan -- but now against the yearly price and the yearly cycle.
      expect(offer.textContent).toMatch(/₹1\.00 for 10 days/);
      expect(offer.textContent).toMatch(/9,990/);
      expect(offer.textContent).toMatch(/\/year/);
    });
  });

  it('renders the ordinary price list when the catalogue carries no trial terms', async () => {
    // An older backend, or a plan set with no trial. The page must show its prices rather than
    // a half-built offer -- `trialOfferCopy` returns null without both figures.
    getPublicPlans.mockResolvedValue(INR_NO_TRIAL);
    mount();

    await waitFor(() => expect(getPublicPlans).toHaveBeenCalled());
    expect(screen.queryByTestId('trial-offer-pro')).toBeNull();
    expect(screen.queryByTestId('trial-offer-starter')).toBeNull();

    /*
      The price list itself is unaffected. Scoped to the Pro card rather than searched for
      page-wide: `/999/` also matches the ANNUAL total 9,990 and the savings copy, so a
      page-wide `getByText` is ambiguous and throws on multiple matches. The point of this
      assertion is that the monthly figure still renders on its own card, so that is what it
      reads.
    */
    const proCard = document.querySelector('[data-plan="pro"]');
    expect(proCard).not.toBeNull();
    expect(proCard.textContent).toMatch(/₹999/);
    // And the CTA falls back to the plan's own wording rather than a trial it has no terms for.
    expect(proCard.querySelector('a[href="/signup"]').textContent).not.toMatch(/trial/i);
  });

  it('does not offer a trial when the read failed', async () => {
    // The offline fallback renders the published rupee constants, which carry no trial terms --
    // the trial charge is a gateway minimum and there is no honest local stand-in for it.
    getPublicPlans.mockRejectedValue(new Error('offline'));
    mount();

    await waitFor(() => expect(getPublicPlans).toHaveBeenCalled());
    expect(screen.queryByTestId('trial-offer-pro')).toBeNull();
  });
});
