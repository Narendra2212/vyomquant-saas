/** PAY-AUTO-01: the admin payout page cannot switch automatic payouts on without a configured rail. */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const admin = vi.hoisted(() => ({
  getQueue: vi.fn(),
  decide: vi.fn(),
  getSettings: vi.fn(),
  saveSettings: vi.fn(),
}));
vi.mock('../../../src/api', () => ({ api: { payouts: { admin } }, isAuthenticated: () => false }));

import AdminPayouts from '../../../src/pages/AdminPayouts';

const SETTINGS = {
  auto_enabled: false, hold_days: 14, min_payout_inr: 100, manual_approval_above_inr: 10000,
  last_referral_sweep_at: null, rail_configured: false, rail_test_mode: false,
};
const ROW = {
  kind: 'creator', id: 'pay-1', user_id: 'user-1234-5678', amount_minor: 2500000, currency: 'INR',
  payout_status: 'pending', created_at: '2026-11-20T10:00:00Z', automatic: true, dispatch: null,
  decision: null, beneficiary: { method: 'vpa', destination: 'asha@okhdfc', details_changed_at: '2026-11-01T00:00:00Z' },
};

beforeEach(() => {
  Object.values(admin).forEach((m) => m.mockReset());
  admin.getSettings.mockResolvedValue(SETTINGS);
  admin.getQueue.mockResolvedValue({ payouts: [ROW] });
});

const renderPage = () => render(<MemoryRouter><AdminPayouts /></MemoryRouter>);

describe('AdminPayouts', () => {
  it('disables the switch while RazorpayX is not configured', async () => {
    renderPage();
    await screen.findByTestId('payout-settings');
    expect(screen.getByText('not configured')).toBeDefined();
    const toggle = screen.getByRole('button', { name: 'Switch automatic payouts on' });
    expect(toggle.disabled).toBe(true);
  });

  it('switches on when the rail is configured', async () => {
    admin.getSettings.mockResolvedValue({ ...SETTINGS, rail_configured: true, rail_test_mode: true });
    admin.saveSettings.mockResolvedValue({ ...SETTINGS, rail_configured: true, rail_test_mode: true, auto_enabled: true });
    renderPage();
    await screen.findByText('configured (test mode)');
    fireEvent.click(screen.getByRole('button', { name: 'Switch automatic payouts on' }));
    await waitFor(() => expect(admin.saveSettings).toHaveBeenCalledWith({ auto_enabled: true }));
    expect(await screen.findByRole('button', { name: 'Switch automatic payouts off' })).toBeDefined();
  });

  it('lists the queue and records an approve decision', async () => {
    admin.decide.mockResolvedValue({ decision: 'approved' });
    renderPage();
    const row = await screen.findByTestId('payout-row-pay-1');
    expect(row.textContent).toMatch(/asha@okhdfc/);
    expect(row.textContent).toMatch(/25,000\.00/);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(admin.decide).toHaveBeenCalledWith('creator', 'pay-1', 'approved'));
    expect(admin.getQueue).toHaveBeenCalledTimes(2);
  });

  it('offers no actions on a payout that is being sent', async () => {
    admin.getQueue.mockResolvedValue({ payouts: [{ ...ROW, dispatch: { status: 'sent' } }] });
    renderPage();
    const row = await screen.findByTestId('payout-row-pay-1');
    expect(row.textContent).toMatch(/Sending/);
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Hold' })).toBeNull();
  });

  it('shows what was sent in INR for a USD payout', async () => {
    admin.getQueue.mockResolvedValue({ payouts: [{ ...ROW, currency: 'USD', amount_minor: 1757, payout_status: 'completed',
      dispatch: { status: 'processed', amount_minor: 147804, currency: 'INR', fx_rate: 84.1234567890, utr: 'UTR1' } }] });
    renderPage();
    const row = await screen.findByTestId('payout-row-pay-1');
    expect(row.textContent).toMatch(/Sent ₹1,478\.04 at ₹84\.1235 per USD/);
  });

  it('saves the limits as numbers', async () => {
    admin.saveSettings.mockResolvedValue({ ...SETTINGS, hold_days: 21 });
    renderPage();
    await screen.findByTestId('payout-settings');
    fireEvent.change(screen.getByLabelText('Hold days'), { target: { value: '21' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save limits' }));
    await waitFor(() => expect(admin.saveSettings).toHaveBeenCalledWith({
      hold_days: 21, min_payout_inr: 100, manual_approval_above_inr: 10000,
    }));
  });
});
