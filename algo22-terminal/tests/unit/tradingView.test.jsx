/**
 * F4: the TradingView page. The server does the work; this pins the flow the page drives
 * (graph -> ordinary strategy save -> alert URL shown once) and what it shows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { tradingview, strategies } = vi.hoisted(() => ({
  tradingview: {
    strategyGraph: vi.fn(),
    listWebhooks: vi.fn(),
    createWebhook: vi.fn(),
    rotateWebhook: vi.fn(),
    revokeWebhook: vi.fn(),
    listAlerts: vi.fn(),
  },
  strategies: { create: vi.fn() },
}));

vi.mock('../../src/api', () => ({ api: { tradingview, strategies }, isAuthenticated: () => false }));

import TradingView, { ALERT_MESSAGE_EXAMPLE } from '../../src/pages/TradingView';

const URL_ONCE = 'https://api.example.test/api/tradingview/hook/SECRET_TOKEN_VALUE_1234567890';

beforeEach(() => {
  tradingview.listWebhooks.mockResolvedValue({
    available: true,
    webhooks: [{ id: 'w1', strategy_id: 's1', strategy_name: 'TV BTC', last_alert_at: null }],
  });
  tradingview.listAlerts.mockResolvedValue({
    available: true,
    alerts: [{ id: 'a1', action: 'buy', outcome: 'rejected', reason: 'NO_RUNNING_DEPLOYMENT', received_at: '2026-12-15T10:00:00Z' }],
  });
  tradingview.strategyGraph.mockResolvedValue({ name: 'TradingView · BTC/USDT 1m', nodes: [], edges: [] });
  strategies.create.mockResolvedValue({ id: 's2' });
  tradingview.createWebhook.mockResolvedValue({ webhook: { id: 'w2' }, url: URL_ONCE });
  tradingview.rotateWebhook.mockResolvedValue({ webhook: { id: 'w3' }, url: `${URL_ONCE}-rotated` });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const renderPage = () => render(<MemoryRouter><TradingView /></MemoryRouter>);

describe('TradingView page', () => {
  it('lists alert URLs without their secret, and the alert log with reasons', async () => {
    renderPage();
    expect(await screen.findByText('TV BTC')).toBeTruthy();
    expect(await screen.findByText(/NO_RUNNING_DEPLOYMENT/)).toBeTruthy();
    expect(screen.queryByTestId('tv-url')).toBeNull();
    expect(screen.getByText(ALERT_MESSAGE_EXAMPLE)).toBeTruthy();
  });

  it('creates through the ordinary strategy save, then shows the URL once', async () => {
    renderPage();
    await screen.findByText('TV BTC');
    fireEvent.change(screen.getByLabelText('Market'), { target: { value: 'ETH/USDT' } });
    fireEvent.change(screen.getByLabelText('Entry size (% of equity)'), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('button', { name: /Create strategy and alert URL/ }));
    await waitFor(() => expect(tradingview.createWebhook).toHaveBeenCalledWith('s2'));
    expect(tradingview.strategyGraph).toHaveBeenCalledWith({ symbol: 'ETH/USDT', timeframe: '1m', entryPct: 25 });
    expect(strategies.create).toHaveBeenCalledWith({ name: 'TradingView · BTC/USDT 1m', nodes: [], edges: [] });
    expect((await screen.findByTestId('tv-url')).textContent).toBe(URL_ONCE);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByTestId('tv-url')).toBeNull();
  });

  it('shows a save failure and issues no URL', async () => {
    strategies.create.mockRejectedValue(new Error('boom'));
    renderPage();
    await screen.findByText('TV BTC');
    fireEvent.click(screen.getByRole('button', { name: /Create strategy and alert URL/ }));
    await waitFor(() => expect(strategies.create).toHaveBeenCalled());
    expect(tradingview.createWebhook).not.toHaveBeenCalled();
    expect(screen.queryByTestId('tv-url')).toBeNull();
  });

  it('rotating shows the new URL', async () => {
    renderPage();
    await screen.findByText('TV BTC');
    fireEvent.click(screen.getByRole('button', { name: 'Rotate URL' }));
    await waitFor(() => expect(tradingview.rotateWebhook).toHaveBeenCalledWith('w1'));
    expect((await screen.findByTestId('tv-url')).textContent).toBe(`${URL_ONCE}-rotated`);
  });

  it('says so before the feature is provisioned', async () => {
    tradingview.listWebhooks.mockResolvedValue({ available: false, webhooks: [] });
    renderPage();
    expect(await screen.findByText('TradingView alerts are not available yet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Create strategy and alert URL/ })).toBeNull();
  });
});
