/**
 * F1 — start from a template, then the guided first run.
 *
 * Proves the component drives the REAL save path: the template graph goes to
 * `strategies.create` unchanged, the saved strategy's own id is backtested on the version
 * pipeline, the figures shown are the run's own, and a failed backtest does not hide the
 * strategy that was saved.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { TEMPLATES, GRAPH } = vi.hoisted(() => {
  const TEMPLATES = [
  {
    id: 'ema_crossover',
    name: 'EMA crossover (trend following)',
    summary: 'Buys on a fast/slow EMA cross.',
    how_it_works: 'Two EMAs.',
    difficulty: 'beginner',
    style: 'trend',
    default_symbol: 'BTC/USDT',
    default_timeframe: '1h',
    risk: { position_size_pct: 0.1, stop_loss_pct: 0.03, take_profit_pct: 0.06 },
    timeframes: ['15m', '1h', '4h'],
  },
];

const GRAPH = { name: 'EMA crossover · ETH/USDT 4h', nodes: [{ id: 'n_1' }], edges: [], risk: {} };
  return { TEMPLATES, GRAPH };
});

const api = vi.hoisted(() => ({
  strategyTemplates: {
    list: vi.fn(async () => ({ templates: TEMPLATES })),
    graph: vi.fn(async () => GRAPH),
  },
  strategies: {
    create: vi.fn(async () => ({ id: 'strat-1', name: GRAPH.name })),
    executeBacktest: vi.fn(async () => ({
      status: 'completed',
      results: { total_return_pct: 12.34, win_rate_pct: 55, max_drawdown_pct: 8.1, total_trades: 9 },
    })),
  },
}));

vi.mock('../../src/api', () => ({ api, isAuthenticated: () => false }));

import { TemplateQuickStart, backtestWindow } from '../../src/components/TemplateQuickStart';

const renderIt = (props = {}) => {
  const onCreated = vi.fn();
  const onOpenStrategy = vi.fn();
  render(<TemplateQuickStart onCreated={onCreated} onOpenStrategy={onOpenStrategy} {...props} />);
  return { onCreated, onOpenStrategy };
};

const pickAndRun = async ({ symbol = 'ETH/USDT', timeframe = '4h' } = {}) => {
  fireEvent.click(await screen.findByTestId('template-ema_crossover'));
  fireEvent.change(screen.getByLabelText(/Market/), { target: { value: symbol } });
  fireEvent.change(screen.getByLabelText(/Timeframe/), { target: { value: timeframe } });
  fireEvent.click(screen.getByRole('button', { name: /Create and backtest/ }));
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('TemplateQuickStart', () => {
  it('lists the server catalog', async () => {
    renderIt();
    expect(await screen.findByText('EMA crossover (trend following)')).toBeTruthy();
    expect(api.strategyTemplates.list).toHaveBeenCalledTimes(1);
  });

  it('prefills the template defaults when one is chosen', async () => {
    renderIt();
    fireEvent.click(await screen.findByTestId('template-ema_crossover'));
    expect(screen.getByLabelText(/Market/).value).toBe('BTC/USDT');
    expect(screen.getByLabelText(/Timeframe/).value).toBe('1h');
  });

  it('saves the template graph through strategies.create, then backtests that strategy', async () => {
    const { onCreated, onOpenStrategy } = renderIt();
    await pickAndRun();

    await screen.findByTestId('template-first-run');
    expect(api.strategyTemplates.graph).toHaveBeenCalledWith('ema_crossover', { symbol: 'ETH/USDT', timeframe: '4h' });
    expect(api.strategies.create).toHaveBeenCalledWith(GRAPH);
    expect(onCreated).toHaveBeenCalledWith({ id: 'strat-1', name: GRAPH.name });

    const [id, body] = api.strategies.executeBacktest.mock.calls[0];
    expect(id).toBe('strat-1');
    expect(Object.keys(body).sort()).toEqual(['end_date', 'initial_capital', 'start_date']);

    // The run's own figures.
    expect(screen.getByText('12.3%')).toBeTruthy();
    expect(screen.getByText('9')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Open strategy and paper trade/ }));
    expect(onOpenStrategy).toHaveBeenCalledWith('strat-1');
  });

  it('keeps the saved strategy when the backtest fails', async () => {
    api.strategies.executeBacktest.mockRejectedValueOnce(Object.assign(new Error('x'), { data: { detail: { message: 'No market data for that window.' } } }));
    const { onOpenStrategy } = renderIt();
    await pickAndRun();

    await screen.findByText(/The first backtest did not finish/);
    expect(screen.getByText(/No market data for that window/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Open strategy and paper trade/ }));
    expect(onOpenStrategy).toHaveBeenCalledWith('strat-1');
  });

  it('says why when the save is refused, and does not backtest', async () => {
    api.strategies.create.mockRejectedValueOnce(Object.assign(new Error('x'), { data: { detail: { message: 'The graph is invalid.' } } }));
    renderIt();
    await pickAndRun();

    await waitFor(() => expect(screen.getByText(/The graph is invalid/)).toBeTruthy());
    expect(api.strategies.executeBacktest).not.toHaveBeenCalled();
  });
});

describe('backtestWindow', () => {
  it('scales the first window to the timeframe', () => {
    const now = new Date('2026-12-15T12:00:00Z');
    expect(backtestWindow('1m', now)).toEqual({ start_date: '2026-12-08', end_date: '2026-12-15' });
    expect(backtestWindow('1h', now)).toEqual({ start_date: '2026-06-18', end_date: '2026-12-15' });
  });
});
