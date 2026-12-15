/**
 * F3: the verified track-record panel and the leaderboard page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { trackRecords } = vi.hoisted(() => ({
  trackRecords: { leaderboard: vi.fn(), forListing: vi.fn() },
}));

vi.mock('../../src/api', () => ({ api: { trackRecords }, isAuthenticated: () => false }));

import TrackRecordPanel, { pct } from '../../src/components/TrackRecordPanel';
import Leaderboard from '../../src/pages/Leaderboard';

const RECORD = {
  fills: 24, closed_trades: 12, return_pct: 18.5, max_drawdown_pct: 6.25, months_running: 2.1,
  realized_pnl_usd: 185, running: true, curve: [{ date: '2026-10-01', pnl_usd: 0 }, { date: '2026-10-02', pnl_usd: 5 }],
};
const EMPTY = { fills: 0, closed_trades: 0, return_pct: null, max_drawdown_pct: 0, months_running: 0, curve: [] };

beforeEach(() => {
  trackRecords.forListing.mockResolvedValue({ listing: { id: 'L1' }, records: { paper: RECORD, testnet: EMPTY, live: EMPTY } });
  trackRecords.leaderboard.mockImplementation(async (env) => ({
    environment: env,
    min_closed_trades: 10,
    min_days_running: 30,
    items: env === 'paper'
      ? [{ rank: 1, listing: { id: 'L1', name: 'Trend Rider', symbol: 'BTC/USDT' }, record: RECORD }]
      : [],
  }));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('pct', () => {
  it('signs and rounds, and shows a dash for no figure', () => {
    expect(pct(18.5)).toBe('+18.50%');
    expect(pct(-6.25)).toBe('-6.25%');
    expect(pct(null)).toBe('—');
  });
});

describe('TrackRecordPanel', () => {
  it('shows each environment separately and says when one has no trades', async () => {
    const { container } = render(<TrackRecordPanel libraryId="L1" />);
    await screen.findByText('+18.50%');
    expect(trackRecords.forListing).toHaveBeenCalledWith('L1');
    const paper = container.querySelector('[data-record-environment="Paper"]');
    expect(paper.textContent).toMatch('-6.25%');
    expect(paper.textContent).toMatch('Running');
    expect(container.querySelector('[data-record-environment="Live"]').textContent).toMatch('No trades yet.');
    expect(container.querySelector('[data-record-environment="Testnet"]').textContent).toMatch('No trades yet.');
  });
});

describe('Leaderboard', () => {
  it('ranks, links to the listing, and states the thresholds', async () => {
    render(<MemoryRouter><Leaderboard /></MemoryRouter>);
    const link = await screen.findByRole('link', { name: 'Trend Rider' });
    expect(link.getAttribute('href')).toBe('/app/marketplace?listing_id=L1');
    expect(screen.getByText('Ranked: at least 10 closed trades over 30 days.')).toBeTruthy();
    expect(trackRecords.leaderboard).toHaveBeenCalledWith('paper');
  });

  it('switches environment and says when nothing qualifies', async () => {
    render(<MemoryRouter><Leaderboard /></MemoryRouter>);
    await screen.findByRole('link', { name: 'Trend Rider' });
    fireEvent.click(screen.getByRole('tab', { name: 'Live' }));
    await waitFor(() => expect(trackRecords.leaderboard).toHaveBeenCalledWith('live'));
    expect(await screen.findByText(/No strategy qualifies in this environment yet/)).toBeTruthy();
  });
});
