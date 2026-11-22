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
 * What the table could not say is what the live-strategy allowance currently BUYS. Production runs
 * `VYOMQUANT_LIVE_SANDBOX_ONLY=true`, and `core/live_execution_gate.assert_sandbox_only_policy`
 * refuses every venue write that is not proven to address an exchange testnet
 * (`LiveExecutionRefused: LIVE_SANDBOX_ONLY`). `PLAN_FEATURES` grants `live_trading` from TRADER
 * upward, so the ladder sells it from ₹499/month.
 *
 * The failure a customer meets: subscribe to Trader, connect real exchange keys, promote a
 * strategy, and every order is refused. Nothing on the surface where the money is committed said
 * so. `FAQ.jsx` was already honest — "no venue has completed full production certification yet" —
 * but it says it inside an accordion near the foot of the page, and a disclosure a buyer has to go
 * looking for is not a disclosure.
 *
 * WHY THESE ASSERTIONS AND NOT A SNAPSHOT
 * ---------------------------------------
 * The wording will change; the obligation must not. Each test below asks whether a visitor at a
 * decision point is told the destination of a live order, so a rewrite that keeps the fact passes
 * and a deletion that keeps the price fails.
 *
 * WHEN THIS FILE SHOULD CHANGE
 * ----------------------------
 * When a venue reaches production certification and `VYOMQUANT_LIVE_SANDBOX_ONLY` is unset, these
 * disclosures become false and should be rewritten in the same commit that flips the flag — which
 * is the point of asserting them here rather than trusting a copy review.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Pricing from '../../src/components/landing/Pricing';
import HowItWorks from '../../src/components/landing/HowItWorks';
import { api } from '../../src/api';

/** Matches sandbox/testnet wording without pinning a sentence. */
const SANDBOX = /sandbox|testnet/i;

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

  it('discloses on the pricing surface that live execution reaches a sandbox', async () => {
    const { container } = renderPricing();
    await waitFor(() => expect(screen.getByText('₹499')).toBeDefined());

    expect(
      SANDBOX.test(pricingText(container)),
      'the pricing section sells a live-strategy allowance without saying that live orders '
        + 'currently reach an exchange testnet',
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
      SANDBOX.test(container.textContent),
      'step four promises going live without saying the order reaches a sandbox',
    ).toBe(true);
  });
});
