/**
 * tests/unit/landing_live_execution_disclosure.test.jsx — LIVE-DISC-01.
 *
 * THE CONTRADICTION THIS PINS
 * ---------------------------
 * The capacity table on `#pricing` is accurate to the row: every figure in `Pricing.jsx`'s
 * `COMPARISON` matches `backend_app/core/subscription_engine.PLAN_LIMITS`, and the section says so
 * ("Every figure below is enforced by the platform, not just advertised"). That claim survived
 * checking.
 *
 * What the table cannot say on its own is what the live-strategy allowance BUYS. Until
 * 2026-12, production ran `VYOMQUANT_LIVE_SANDBOX_ONLY=true` and these disclosures said live
 * orders reached exchange testnets. Production now runs `VYOMQUANT_LIVE_SANDBOX_ONLY=false` with
 * `VYOMQUANT_ENABLE_LIVE_TRADING=true`, so a promoted strategy places real orders with real funds,
 * and the disclosures now say that. `PLAN_FEATURES` grants `live_trading` from TRADER upward, so
 * the ladder sells it from ₹499/month.
 *
 * The obligation is unchanged: a visitor at the point where money is committed is told where a
 * live order goes. `FAQ.jsx` says it too, but inside an accordion near the foot of the page, and
 * a disclosure a buyer has to go looking for is not a disclosure.
 *
 * WHY THESE ASSERTIONS AND NOT A SNAPSHOT
 * ---------------------------------------
 * The wording will change; the obligation must not. Each test below asks whether a visitor at a
 * decision point is told the destination of a live order, so a rewrite that keeps the fact passes
 * and a deletion that keeps the price fails.
 *
 * WHEN THIS FILE SHOULD CHANGE
 * ----------------------------
 * If production returns to `VYOMQUANT_LIVE_SANDBOX_ONLY=true`, or a venue completes production
 * certification, these disclosures must be rewritten in the same change that alters that state.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Pricing from '../../src/components/landing/Pricing';
import HowItWorks from '../../src/components/landing/HowItWorks';
import { api } from '../../src/api';

/** Matches real-funds wording without pinning a sentence. */
const REAL_FUNDS = /real funds/i;

describe('LIVE-DISC-01: the live-strategy allowance says where the order goes', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    // Offline, so the section falls back to the published rupee list. The disclosure is a
    // property of the section, not of a priced response.
    vi.spyOn(api.billing, 'getPublicPlans').mockRejectedValue(new Error('offline'));
  });

  const renderPricing = () =>
    render(
      <MemoryRouter>
        <Pricing />
      </MemoryRouter>
    );

  const pricingText = (container) => container.querySelector('#pricing').textContent;

  it('discloses on the pricing surface that live execution uses real funds', async () => {
    const { container } = renderPricing();
    await waitFor(() => expect(screen.getByText('₹499')).toBeDefined());

    expect(
      REAL_FUNDS.test(pricingText(container)),
      'the pricing section sells a live-strategy allowance without saying that live orders '
        + 'are placed with real funds',
    ).toBe(true);
  });

  it('says no venue is production certified, rather than implying one is', async () => {
    const { container } = renderPricing();
    await waitFor(() => expect(screen.getByText('₹499')).toBeDefined());

    expect(pricingText(container)).toMatch(/production certification/i);
  });

  it('keeps the Live strategies row label matchable, qualifier and all', async () => {
    renderPricing();
    await waitFor(() => expect(screen.getByText('₹499')).toBeDefined());

    // The qualifier is a sibling span, so `getNodeText` still sees the label as its own text
    // node — the same shape the `/ month` rows use. If someone inlines it into the label, the
    // capacity-table suite stops finding the row and this test says why.
    expect(screen.getAllByText('Live strategies').length).toBeGreaterThan(0);
  });

  it('does not reach for a forbidden pricing dimension to explain itself', async () => {
    const { container } = renderPricing();
    await waitFor(() => expect(screen.getByText('₹499')).toBeDefined());
    const text = pricingText(container);

    // The disclosure must not smuggle back a word the pricing guard forbids.
    for (const absent of ['Unlimited', 'unlimited', 'RBAC', 'Workspace', 'API access']) {
      expect(text, `"${absent}" must not appear in pricing`).not.toContain(absent);
    }
  });

  it('tells a visitor at step four, not only in the FAQ', () => {
    const { container } = render(
      <MemoryRouter>
        <HowItWorks />
      </MemoryRouter>
    );

    expect(screen.getByText('Go live when ready')).toBeDefined();
    expect(
      REAL_FUNDS.test(container.textContent),
      'step four promises going live without saying the order uses real funds',
    ).toBe(true);
  });
});
