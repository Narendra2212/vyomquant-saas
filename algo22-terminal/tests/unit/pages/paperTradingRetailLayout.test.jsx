/**
 * paperTradingRetailLayout.test.jsx — the retail simplification pass on `pages/PaperTrading.jsx`.
 *
 * WHY THIS FILE EXISTS SEPARATELY FROM `src/pages/__tests__/PaperTrading.test.jsx`
 * -------------------------------------------------------------------------------
 * That suite holds the page's CORRECTNESS in place: the eight panel states, the equity curve's
 * single source, the four disposals, the retention bounds, the simulated labels and the three
 * honesty guarantees. All 49 of its declarations pass unchanged across this pass, and that is
 * exactly what makes them unable to catch a regression of it — every one of them asserts that
 * something is PRESENT, and this pass changed where things are, not whether they are there.
 *
 * So the claims below are about ORDER, DISCLOSURE STATE and WEIGHT, and each is a claim a later
 * refactor could undo while leaving that suite green:
 *
 * | # | claim                                                             | what undoing it looks like |
 * |---|-------------------------------------------------------------------|----------------------------|
 * | 1 | the session picker precedes the start form                        | the form moves back on top  |
 * | 2 | the form is open with no session and collapsed with one           | `defaultOpen` hardcoded     |
 * | 3 | the two telemetry panels live under Activity, not Overview        | moved back into the strip   |
 * | 4 | a feed that does not admit execution says so in Overview          | the banner is dropped       |
 * | 5 | an unsettled stop discloses its readings with no toggle           | wrapped in an accordion     |
 * | 6 | equity and total return outweigh the other seven figures          | one weight again            |
 *
 * THE ONE THING THIS FILE MUST NEVER BE USED TO JUSTIFY. Claim 3 asserts the telemetry panels are
 * under a different tab — NOT that they are gone. It reads them through `data-ds="tabpanel"`, so
 * deleting either panel fails it rather than satisfying it. Same for claim 5: it asserts the
 * readings RENDER, and the toggle's absence is the mechanism, not the goal.
 *
 * `ds/Tabs` mounts every panel and only sets `hidden` on the inactive ones, which is why a
 * `querySelector` inside a tabpanel finds the Activity content while the Overview tab is showing.
 * `ds/Accordion` is the opposite — it UNMOUNTS its closed body — which is why claim 2 can assert a
 * collapsed form by the absence of its fields from the document.
 *
 * _Requirements: 7.1, 7.2, 8.1, 16.2, 19.6, 20.1, 20.2_
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { paperSessions, libraryApi, wsMock } = vi.hoisted(() => ({
  paperSessions: {
    create: vi.fn(),
    list: vi.fn(),
    get: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    stop: vi.fn(),
    reset: vi.fn(),
    orders: vi.fn(),
    fills: vi.fn(),
    positions: vi.fn(),
    trades: vi.fn(),
    equity: vi.fn(),
    metrics: vi.fn(),
    events: vi.fn(),
  },
  libraryApi: { myStrategies: vi.fn() },
  wsMock: {
    subscribeChannel: vi.fn(),
    onStatusChange: vi.fn(),
    onOpen: vi.fn(),
    acquire: vi.fn(),
    release: vi.fn(),
    getStatus: vi.fn(),
  },
}));

// `isAuthenticated` is declared even though nothing below reads entitlements, and
// `tests/test_api_mock_factories_declare_isauthenticated.py` is why. A `vi.mock` factory
// REPLACES the whole module, so an omitted export throws on access rather than falling
// through to the real one — and `useEntitlements.load()` calls `isAuthenticated()`
// unguarded inside an async function. The throw therefore surfaces as an UNHANDLED ERROR
// with every test in the file still reporting as passed, while vitest exits non-zero: a
// red build whose own report says nothing failed. It took `main` red and stopped both
// deploy pipelines, which refuse any commit whose test workflow did not pass.
//
// `() => false` rather than a token read, because this file never signs in — it asserts
// layout and type scale only, and drives no auth store.
vi.mock('../../../src/api', () => ({
  api: { paper: { sessions: paperSessions }, library: libraryApi },
  isAuthenticated: () => false,
}));
vi.mock('../../../src/websocketClient', () => ({ default: wsMock }));

// recharts measures its container and jsdom has no geometry, so the charts are stubbed to
// nothing. This file asserts no chart data — `PaperTrading.test.jsx` owns that.
vi.mock('recharts', () => {
  const stub = (name) => {
    const Component = ({ children }) => React.createElement('div', { 'data-recharts': name }, children);
    Component.displayName = `Stub(${name})`;
    return Component;
  };
  const empty = (name) => {
    const Component = () => null;
    Component.displayName = `Stub(${name})`;
    return Component;
  };
  return {
    ResponsiveContainer: stub('ResponsiveContainer'),
    AreaChart: stub('AreaChart'),
    ComposedChart: stub('ComposedChart'),
    Area: empty('Area'),
    Line: empty('Line'),
    Scatter: empty('Scatter'),
    CartesianGrid: empty('CartesianGrid'),
    ReferenceLine: empty('ReferenceLine'),
    Tooltip: empty('Tooltip'),
    XAxis: empty('XAxis'),
    YAxis: empty('YAxis'),
  };
});

import PaperTrading from '../../../src/pages/PaperTrading';
import { token } from '../../../src/design/tokens';

const SESSION_ID = 'sess-1';
const AT = '2026-01-01T00:00:00.000Z';

const sessionRow = (overrides = {}) => ({
  id: SESSION_ID,
  symbol: 'BTC/USDT',
  timeframe: '1m',
  exchange_id: 'binance',
  session_state: 'RUNNING',
  feed_state: 'HEALTHY',
  feed_transport: 'websocket',
  market_data_source: 'binance.ws',
  currency: 'USD',
  initial_capital_minor: 10000000,
  event_sequence: 12,
  created_at: AT,
  ...overrides,
});

const COMPUTED_METRICS = {
  metrics: {
    realized_pnl: '10.0000000000',
    unrealized_pnl: '-2.0000000000',
    total_return_pct: '1.25',
    max_drawdown_amount: '5.0000000000',
    max_drawdown_fraction: '0.0500000000',
    win_rate: '0.6250000000',
    closed_trade_count: 8,
  },
  computed: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  // Listed as STOPPED so the page opens with no session selected, as these tests expect: the
  // page now opens on a RUNNING or PAUSED session by itself (see the auto-select tests). Tests
  // that need the session pick it explicitly through `renderWithSession`, and `get` still
  // returns it RUNNING.
  paperSessions.list.mockResolvedValue({ sessions: [sessionRow({ session_state: 'STOPPED' })] });
  paperSessions.get.mockResolvedValue({ session: sessionRow() });
  paperSessions.equity.mockResolvedValue({
    equity: [
      {
        series_index: 0,
        taken_at: AT,
        cause: 'TICK',
        stale: false,
        total_equity: '100000.0000000000',
        available_balance: '90000.0000000000',
        locked_balance: '0.0000000000',
        position_market_value: '10000.0000000000',
      },
    ],
  });
  paperSessions.metrics.mockResolvedValue(COMPUTED_METRICS);
  paperSessions.positions.mockResolvedValue({ positions: [] });
  paperSessions.orders.mockResolvedValue({ orders: [] });
  paperSessions.trades.mockResolvedValue({ trades: [], count: 0 });
  paperSessions.events.mockResolvedValue({ events: [] });
  libraryApi.myStrategies.mockResolvedValue({
    items: [
      {
        entry_id: 'entry-owned',
        ownership: 'OWNED',
        strategy_id: 'stg-1',
        name: 'Mean Reversion',
        symbol: 'BTC/USDT',
        timeframe: '1m',
        entitling: true,
        unavailable_reason: null,
        allowed_actions: ['start_paper', 'run_backtest'],
      },
    ],
  });
  wsMock.getStatus.mockReturnValue('connected');
  wsMock.subscribeChannel.mockReturnValue(vi.fn());
  wsMock.onOpen.mockReturnValue(vi.fn());
  wsMock.onStatusChange.mockReturnValue(vi.fn());
  wsMock.acquire.mockReturnValue(1);
  wsMock.release.mockReturnValue(0);
  window.showToast = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete window.showToast;
});

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/app/paper-trading']}>
      <PaperTrading />
    </MemoryRouter>,
  );

/** Render, then select the fixture session so the seven session-scoped reads run. */
async function renderWithSession() {
  const utils = renderPage();
  const select = await screen.findByLabelText('Session');
  await act(async () => {
    fireEvent.change(select, { target: { value: SESSION_ID } });
  });
  await waitFor(() => expect(paperSessions.events).toHaveBeenCalledWith(SESSION_ID, 0));
  await act(async () => {});
  return utils;
}

const tabPanel = (id) => document.querySelector(`[data-ds="tabpanel"][data-tab-id="${id}"]`);

/** The toggle of the accordion whose visible title is `title`, or `null`. */
const toggleFor = (title) =>
  [...document.querySelectorAll('[data-accordion-open] button[aria-expanded]')].find((button) =>
    button.textContent.includes(title),
  ) ?? null;

/** `Figure` renders its value as the second child of the panel the label sits in. */
const figureValueStyle = (label) => {
  const panel = screen.getByText(label).parentElement.parentElement;
  return panel.children[1].style;
};

// ═══════════════════════════════════════════════════════════════════════════
// 1 + 2. PICK, THEN OPERATE, THEN CREATE
// ═══════════════════════════════════════════════════════════════════════════

describe('PaperTrading — the controls card leads with the session picker', () => {
  it('puts the picker ahead of the start form in document order', async () => {
    await renderWithSession();

    const picker = screen.getByLabelText('Session');
    const create = toggleFor('Start a new session');
    expect(create, 'the start form is not behind a named disclosure').not.toBeNull();

    // `compareDocumentPosition` is the order a keyboard and a screen reader walk, which is the
    // thing this claim is about — not pixel geometry, which jsdom does not have.
    const relation = picker.compareDocumentPosition(create);
    expect(
      Boolean(relation & Node.DOCUMENT_POSITION_FOLLOWING),
      'the start form renders BEFORE the session picker, which is the order this pass reversed',
    ).toBe(true);
  });

  it('opens the form when there is no session, because starting one is the only thing to do', async () => {
    renderPage();
    await screen.findByLabelText('Session');

    // Every field is in the document and reachable, with no disclosure in the way.
    expect(screen.getByLabelText('Strategy')).toBeTruthy();
    expect(screen.getByLabelText('Symbol')).toBeTruthy();
    expect(screen.getByLabelText('Timeframe')).toBeTruthy();
    expect(screen.getByLabelText('Currency')).toBeTruthy();
    expect(screen.getByLabelText('Initial simulated capital')).toBeTruthy();
    expect(toggleFor('Start a new session').getAttribute('aria-expanded')).toBe('true');
  });

  it('collapses the form once a session is selected, and unmounts it rather than hiding it', async () => {
    await renderWithSession();

    expect(toggleFor('Start a new session').getAttribute('aria-expanded')).toBe('false');
    // `ds/Accordion` unmounts a closed body, so a collapsed field is not an invisible tab stop.
    expect(screen.queryByLabelText('Initial simulated capital')).toBeNull();
    expect(screen.queryByLabelText('Strategy')).toBeNull();
  });

  it('does not overrule a trader who opened it, when they switch session', async () => {
    // Two sessions, so the selection can move between them.
    const second = sessionRow({ id: 'sess-2', symbol: 'ETH/USDT' });
    paperSessions.list.mockResolvedValue({ sessions: [sessionRow(), second] });
    await renderWithSession();

    // Opened by hand, with a session already selected.
    await act(async () => {
      fireEvent.click(toggleFor('Start a new session'));
    });
    expect(toggleFor('Start a new session').getAttribute('aria-expanded')).toBe('true');

    paperSessions.get.mockResolvedValue({ session: second });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Session'), { target: { value: 'sess-2' } });
    });
    await act(async () => {});

    // The accordion is keyed on "is a session selected", not on which one, precisely so that
    // this does not remount and re-collapse a form the trader deliberately opened.
    expect(
      toggleFor('Start a new session').getAttribute('aria-expanded'),
      'switching session re-collapsed a form the trader had opened',
    ).toBe('true');
    expect(screen.getByLabelText('Initial simulated capital')).toBeTruthy();
  });

  it('gives the collapsed form back, with every field, on one activation', async () => {
    await renderWithSession();
    expect(toggleFor('Start a new session').getAttribute('aria-expanded')).toBe('false');

    await act(async () => {
      fireEvent.click(toggleFor('Start a new session'));
    });

    // Requirement 16.2: collapsed is not removed. All five come back, plus Start.
    expect(screen.getByLabelText('Strategy')).toBeTruthy();
    expect(screen.getByLabelText('Symbol')).toBeTruthy();
    expect(screen.getByLabelText('Timeframe')).toBeTruthy();
    expect(screen.getByLabelText('Currency')).toBeTruthy();
    expect(screen.getByLabelText('Initial simulated capital')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start a simulated paper session' })).toBeTruthy();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 3. THE TELEMETRY PANELS MOVED TAB; THEY DID NOT GO AWAY
// ═══════════════════════════════════════════════════════════════════════════

describe('PaperTrading — feed telemetry sits under Activity, not in the Overview strip', () => {
  it.each([['Market-data status'], ['Feed latency & health']])(
    'renders the %s panel inside the Activity tab panel',
    async (label) => {
      await renderWithSession();

      const activity = tabPanel('activity');
      const overview = tabPanel('overview');
      expect(activity, 'no Activity tab panel in the document').not.toBeNull();
      expect(overview, 'no Overview tab panel in the document').not.toBeNull();

      // Present — so a deletion fails this rather than passing it.
      expect(within(activity).getByText(label)).toBeTruthy();
      expect(within(overview).queryByText(label)).toBeNull();
    },
  );

  it('keeps session status and current price in Overview', async () => {
    await renderWithSession();

    const overview = tabPanel('overview');
    expect(within(overview).getByText('Session status')).toBeTruthy();
    expect(within(overview).getByText('Current price')).toBeTruthy();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 4. A DISCLOSURE MAY COLLAPSE THE EXPLANATION, NEVER THE STATE
// ═══════════════════════════════════════════════════════════════════════════

describe('PaperTrading — a feed that does not admit execution says so in Overview', () => {
  it('states the consequence in Overview when feed_state is not tradeable', async () => {
    paperSessions.get.mockResolvedValue({ session: sessionRow({ feed_state: 'DEGRADED' }) });
    await renderWithSession();

    const banner = screen.getByTestId('paper-feed-not-tradeable');
    expect(tabPanel('overview').contains(banner), 'the banner is not in Overview').toBe(true);
    // The recorded state is named rather than generalised, and the consequence is spelled out.
    expect(banner.textContent).toContain('DEGRADED');
    expect(banner.textContent).toContain('will not fill an order');
    // It is announced, because it appears without the trader doing anything.
    expect(banner.getAttribute('role')).toBe('status');
  });

  it('renders nothing there while the feed is healthy, so it is not standing prose', async () => {
    await renderWithSession();
    expect(screen.queryByTestId('paper-feed-not-tradeable')).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 5. THE REPORTS SPLIT ON THE OUTCOME, NOT ON THE READER'S PATIENCE
// ═══════════════════════════════════════════════════════════════════════════

describe('PaperTrading — a stop discloses its readings only when it went cleanly', () => {
  const stopAnswering = (complete) => ({
    complete,
    session_state: 'STOPPED',
    outstanding: complete ? [] : ['market_data_subscription'],
    finals_committed: complete,
    finals_reason: complete ? null : 'feed_degraded',
    stale: !complete,
    loop_settled: complete,
    registrations_closed: complete ? 1 : 0,
  });

  const stop = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Stop the selected session' }));
    });
  };

  it('puts every reading on the page, behind no toggle, when the stop did not complete', async () => {
    paperSessions.stop.mockResolvedValue(stopAnswering(false));
    await renderWithSession();
    await stop();

    expect(screen.getByText('Stop not complete')).toBeTruthy();
    // The readings a trader opened this card to read.
    expect(screen.getByText('market_data_subscription')).toBeTruthy();
    expect(screen.getByText(/Finals reason/)).toBeTruthy();
    expect(screen.getByText('feed_degraded')).toBeTruthy();
    // And the provenance claim, which moved off the subtitle but did not go behind anything.
    expect(screen.getByText(/not inferred from the call returning/)).toBeTruthy();
    // No disclosure exists for them at all, so none can be left closed over a failure.
    expect(toggleFor('Stop details')).toBeNull();
  });

  it('collapses them when the stop completed, keeping the outcome on the face of the card', async () => {
    paperSessions.stop.mockResolvedValue(stopAnswering(true));
    await renderWithSession();
    await stop();

    expect(screen.getByText('Stop complete')).toBeTruthy();
    const toggle = toggleFor('Stop details');
    expect(toggle, 'a completed stop does not offer its readings at all').not.toBeNull();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(/Finals reason/)).toBeNull();

    // Reachable in one activation, and then complete.
    await act(async () => {
      fireEvent.click(toggle);
    });
    expect(screen.getByText(/Finals reason/)).toBeTruthy();
    expect(screen.getByText(/Loop settled/)).toBeTruthy();
    expect(screen.getByText(/Channel registrations closed/)).toBeTruthy();
    expect(screen.getByText(/not inferred from the call returning/)).toBeTruthy();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// 6. NINE FIGURES AT ONE WEIGHT TOLD A TRADER NOTHING ABOUT WHERE TO LOOK
// ═══════════════════════════════════════════════════════════════════════════

describe('PaperTrading — the figures carry two tiers of weight', () => {
  it.each([['Equity (USD)'], ['Total return']])(
    'renders %s at the tier-1 metric step',
    async (label) => {
      await renderWithSession();
      expect(figureValueStyle(label).fontSize).toBe(token.text.figure);
    },
  );

  it.each([
    ['Cash — available (USD)'],
    ['Unrealized PnL (USD)'],
    ['Realized PnL (USD)'],
    ['Max drawdown (USD)'],
    ['Win rate'],
    ['Closed trade count'],
  ])('leaves %s at the step every figure already had', async (label) => {
    await renderWithSession();
    expect(figureValueStyle(label).fontSize).toBe(token.text.section);
  });

  it('reads both steps from the declared scale rather than a device-pixel size', () => {
    // Requirement 1.1 / 17: this pass added no eighth step. `--text-figure` is the step
    // `tokens.css` already annotates `tier-1 metric`.
    expect(token.text.figure).toBe('1.75rem');
    expect(token.text.section).toBe('1.125rem');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// THE ABSENCE ACCOUNTS STAYED WHERE THEY ACCOUNT FOR SOMETHING
// ═══════════════════════════════════════════════════════════════════════════

describe('PaperTrading — absence copy renders in the state it is about', () => {
  it('does not claim a win rate is absent while reporting one', async () => {
    await renderWithSession();

    // The figure is there, so the sentence that explains its absence must not be.
    expect(figureValueStyle('Win rate').fontSize).toBe(token.text.section);
    expect(screen.getByText('Win rate').parentElement.parentElement.textContent)
      .not.toContain('Shown once a trade has closed');
  });

  it('accounts for the absence, in full, when no metrics row exists', async () => {
    paperSessions.metrics.mockResolvedValue({ metrics: null, computed: false });
    await renderWithSession();

    const panel = screen.getByText('Win rate').parentElement.parentElement;
    expect(panel.textContent).toContain('Shown once a trade has closed.');
    // And it is beside the figure, not behind the derivations disclosure.
    expect(toggleFor('Where these figures come from').getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps every derivation reachable, including the two that left the tiles', async () => {
    await renderWithSession();

    await act(async () => {
      fireEvent.click(toggleFor('Where these figures come from'));
    });

    // Requirement 19.6: moved, not shortened. These two are character-for-character the
    // strings the Unrealized and Realized PnL tiles used to render as their `hint`.
    expect(screen.getByText(/From open quantity at the latest validated price\./)).toBeTruthy();
    expect(screen.getByText(/From closed quantity at recorded fill prices\./)).toBeTruthy();
  });
});

describe('PaperTrading — opens on the session the trader is running', () => {
  it('selects the newest RUNNING session by itself and collapses the start form', async () => {
    const older = sessionRow({ id: 'sess-old', created_at: '2025-12-01T00:00:00.000Z' });
    paperSessions.list.mockResolvedValue({ sessions: [older, sessionRow()] });
    renderPage();
    const select = await screen.findByLabelText('Session');
    await waitFor(() => expect(select.value).toBe(SESSION_ID));
    await waitFor(() => expect(paperSessions.events).toHaveBeenCalledWith(SESSION_ID, 0));
    expect(toggleFor('Start a new session').getAttribute('aria-expanded')).toBe('false');
  });

  it('prefers a PAUSED session over a STOPPED one', async () => {
    paperSessions.list.mockResolvedValue({
      sessions: [
        sessionRow({ id: 'sess-stopped', session_state: 'STOPPED', created_at: '2026-02-01T00:00:00.000Z' }),
        sessionRow({ session_state: 'PAUSED' }),
      ],
    });
    renderPage();
    const select = await screen.findByLabelText('Session');
    await waitFor(() => expect(select.value).toBe(SESSION_ID));
  });

  it('opens on no session when every session is stopped', async () => {
    renderPage();
    const select = await screen.findByLabelText('Session');
    await act(async () => {});
    expect(select.value).toBe('');
    expect(paperSessions.get).not.toHaveBeenCalled();
  });

  it('does not re-select after the trader clears the picker', async () => {
    paperSessions.list.mockResolvedValue({ sessions: [sessionRow()] });
    renderPage();
    const select = await screen.findByLabelText('Session');
    await waitFor(() => expect(select.value).toBe(SESSION_ID));
    await act(async () => {
      fireEvent.change(select, { target: { value: '' } });
    });
    await act(async () => {});
    expect(select.value).toBe('');
  });
});
