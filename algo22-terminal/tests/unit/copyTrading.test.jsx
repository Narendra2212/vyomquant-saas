import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const api = vi.hoisted(() => ({
  copyTrading: {
    status: vi.fn(),
    offer: vi.fn(),
    saveSettings: vi.fn(),
    strategyGraph: vi.fn(),
    follow: vi.fn(),
    listFollows: vi.fn(),
    changeFollow: vi.fn(),
    profitShare: vi.fn(),
    sellerFollowers: vi.fn(),
    payProfitShare: vi.fn(),
  },
  strategies: { create: vi.fn() },
  billing: { verifyPayment: vi.fn() },
}));

const checkout = vi.hoisted(() => ({ runRazorpayCheckout: vi.fn() }));
vi.mock('../../src/utils/razorpayCheckout', async (orig) => ({
  ...(await orig()),
  runRazorpayCheckout: checkout.runRazorpayCheckout,
}));

vi.mock('../../src/api', () => ({ api, default: api, isAuthenticated: () => true }));

import CopyTradingPanel, { pricingLabel } from '../../src/components/CopyTradingPanel';
import CopyTrading from '../../src/pages/CopyTrading';

const OFFER = {
  copy_enabled: true,
  is_seller: false,
  symbols: ['BTC/USDT'],
  pricing: { options: [{ model: 'subscription', monthly_price: 499 }, { model: 'profit_share', profit_share_pct: 20, test_mode: true }] },
  disclosure: 'You can lose money.',
};

const renderIn = (ui) => render(<MemoryRouter>{ui}</MemoryRouter>);

beforeEach(() => {
  Object.values(api.copyTrading).forEach((fn) => fn.mockReset());
  api.strategies.create.mockReset();
  checkout.runRazorpayCheckout.mockReset();
});
afterEach(cleanup);

describe('CopyTradingPanel', () => {
  it('renders nothing while copy trading is off', async () => {
    api.copyTrading.status.mockResolvedValue({ enabled: false });
    const { container } = renderIn(<CopyTradingPanel listingId="lib-1" />);
    await waitFor(() => expect(api.copyTrading.status).toHaveBeenCalled());
    expect(api.copyTrading.offer).not.toHaveBeenCalled();
    expect(container.textContent).toBe('');
  });

  it('renders nothing when the seller does not offer copying', async () => {
    api.copyTrading.status.mockResolvedValue({ enabled: true });
    api.copyTrading.offer.mockResolvedValue({ ...OFFER, copy_enabled: false });
    const { container } = renderIn(<CopyTradingPanel listingId="lib-1" />);
    await waitFor(() => expect(api.copyTrading.offer).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });

  it('creates a copy strategy and follows only after the disclosure is accepted', async () => {
    api.copyTrading.status.mockResolvedValue({ enabled: true });
    api.copyTrading.offer.mockResolvedValue(OFFER);
    api.copyTrading.strategyGraph.mockResolvedValue({ name: 'Copy', nodes: [], edges: [] });
    api.strategies.create.mockResolvedValue({ id: 'strat-9' });
    api.copyTrading.follow.mockResolvedValue({ follow: { id: 'f1' } });
    renderIn(<CopyTradingPanel listingId="lib-1" />);
    const start = await screen.findByRole('button', { name: /start copying/i });
    expect(start.disabled || start.getAttribute('aria-disabled') === 'true').toBe(true);
    fireEvent.click(screen.getByLabelText(/profit share: 20%/i));
    fireEvent.click(screen.getByLabelText(/you can lose money/i));
    fireEvent.click(screen.getByRole('button', { name: /start copying/i }));
    await waitFor(() => expect(api.copyTrading.follow).toHaveBeenCalledWith({
      listingId: 'lib-1', strategyId: 'strat-9', pricingModel: 'profit_share', multiplier: 1,
    }));
    expect(api.copyTrading.strategyGraph).toHaveBeenCalledWith('lib-1', { symbol: 'BTC/USDT', maxEntryPct: 10 });
    expect((await screen.findByText(/copy strategy created/i)).textContent).toBeTruthy();
  });

  it('shows the seller their settings instead of a follow form', async () => {
    api.copyTrading.status.mockResolvedValue({ enabled: true });
    api.copyTrading.offer.mockResolvedValue({ ...OFFER, is_seller: true });
    api.copyTrading.saveSettings.mockResolvedValue({});
    renderIn(<CopyTradingPanel listingId="lib-1" />);
    fireEvent.click(await screen.findByRole('button', { name: /save copy settings/i }));
    await waitFor(() => expect(api.copyTrading.saveSettings).toHaveBeenCalledWith('lib-1', {
      copy_enabled: true, allow_subscription: true, profit_share_pct: 20,
    }));
    expect(screen.queryByRole('button', { name: /start copying/i })).toBeNull();
  });

  it('labels profit share as test mode', () => {
    expect(pricingLabel({ model: 'profit_share', profit_share_pct: 15 })).toMatch(/test mode/);
  });
});

describe('CopyTrading page', () => {
  it('says it is not available while the flag is off', async () => {
    api.copyTrading.status.mockResolvedValue({ enabled: false });
    renderIn(<CopyTrading />);
    expect((await screen.findByText(/not available yet/i)).textContent).toBeTruthy();
    expect(api.copyTrading.listFollows).not.toHaveBeenCalled();
  });

  it('lists follows and pauses one', async () => {
    api.copyTrading.status.mockResolvedValue({ enabled: true });
    api.copyTrading.listFollows.mockResolvedValue({ follows: [{
      id: 'f1', listing_name: 'Momentum', symbol: 'BTC/USDT', multiplier: 1, pricing_model: 'profit_share',
      profit_share_pct: 20, status: 'active',
    }] });
    api.copyTrading.sellerFollowers.mockResolvedValue({ listings: {} });
    api.copyTrading.profitShare.mockResolvedValue({ applies: true, current: { realised_pnl: 50, high_water_mark: 0, fee: 10, currency: 'USDT', test_mode: true } });
    api.copyTrading.changeFollow.mockResolvedValue({});
    renderIn(<CopyTrading />);
    expect((await screen.findByText('Momentum')).textContent).toBe('Momentum');
    expect((await screen.findByTestId('profit-share')).textContent).toMatch(/test mode, not charged/);
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await waitFor(() => expect(api.copyTrading.changeFollow).toHaveBeenCalledWith('f1', 'pause'));
  });
});

describe('profit-share collection', () => {
  const FOLLOW = {
    id: 'f1', listing_name: 'Momentum', symbol: 'BTC/USDT', multiplier: 1, pricing_model: 'profit_share',
    profit_share_pct: 20, status: 'active',
  };
  const setup = (statements) => {
    api.copyTrading.status.mockResolvedValue({ enabled: true });
    api.copyTrading.listFollows.mockResolvedValue({ follows: [FOLLOW] });
    api.copyTrading.sellerFollowers.mockResolvedValue({ listings: {} });
    api.copyTrading.profitShare.mockResolvedValue({
      applies: true,
      current: { realised_pnl: 50, high_water_mark: 0, fee: 10, currency: 'USDT', test_mode: false },
      statements,
    });
  };

  it('labels the billed option without "test mode"', () => {
    expect(pricingLabel({ model: 'profit_share', profit_share_pct: 15, test_mode: false })).not.toMatch(/test mode/);
  });

  it('pays a due statement through Razorpay with the server-created order', async () => {
    setup([{ id: 's1', period_start: '2026-02-01', period_end: '2026-02-28', fee_amount: 10, currency: 'USDT', status: 'due', amount_minor: 85500 }]);
    const session = { order_id: 'order_X', razorpay_key: 'rzp_live_k', amount: 85500, currency: 'INR' };
    api.copyTrading.payProfitShare.mockResolvedValue(session);
    checkout.runRazorpayCheckout.mockResolvedValue({ status: 'verified' });
    renderIn(<CopyTrading />);
    fireEvent.click(await screen.findByRole('button', { name: 'Pay ₹855.00' }));
    await waitFor(() => expect(api.copyTrading.payProfitShare).toHaveBeenCalledWith('f1', 's1'));
    await waitFor(() => expect(checkout.runRazorpayCheckout).toHaveBeenCalled());
    expect(checkout.runRazorpayCheckout.mock.calls[0][0].session).toEqual(session);
    expect(checkout.runRazorpayCheckout.mock.calls[0][0].verify).toBe(api.billing.verifyPayment);
  });

  it('shows no Pay button for paid, waived or test statements', async () => {
    setup([
      { id: 'a', period_start: '2026-01-01', period_end: '2026-01-31', fee_amount: 10, currency: 'USDT', status: 'paid', amount_minor: 85500 },
      { id: 'b', period_start: '2025-12-01', period_end: '2025-12-31', fee_amount: 0, currency: 'USDT', status: 'waived' },
      { id: 'c', period_start: '2025-11-01', period_end: '2025-11-30', fee_amount: 5, currency: 'USDT', status: 'test' },
    ]);
    renderIn(<CopyTrading />);
    expect((await screen.findAllByTestId('profit-statement')).length).toBe(3);
    expect(screen.queryByRole('button', { name: /^Pay/ })).toBeNull();
  });
});
