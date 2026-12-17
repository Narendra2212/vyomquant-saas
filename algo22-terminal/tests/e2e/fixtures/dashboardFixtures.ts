/**
 * dashboardFixtures.ts — deterministic `GET /api/dashboard` payloads for browser tests.
 *
 * WHY THIS EXISTS. Every Dashboard screenshot taken so far showed the DISCONNECTED state,
 * because this workspace has no backend. That verifies panel chrome, headers and error
 * states and proves nothing about a POPULATED interface — the layout questions that
 * actually matter on a phone (does a currency figure wrap, does a table fit, does a long
 * strategy name push a row sideways) only appear once there is data in the boxes.
 *
 * ───────────────────────────────────────────────────────────────────────────────────────
 * THESE ARE MOCKS. THEY ARE NOT PRODUCTION DATA AND MUST NEVER REACH A REAL ACCOUNT.
 * ───────────────────────────────────────────────────────────────────────────────────────
 * They are served by `page.route` interception inside Playwright only. Nothing here is
 * written anywhere, no exchange is contacted and no order is submitted. Every figure is
 * obviously synthetic on inspection, and `account_label` says so in words so that a
 * screenshot cannot be mistaken for a real account.
 *
 * THE THREE CONTRACT HAZARDS ARE HONOURED, because a fixture that gets them wrong would
 * prove the UI handles a case the server never sends:
 *
 *   1. `risk.current_drawdown_pct` is DEPRECATED — it carries `today_return_pct`, not a
 *      drawdown. It is present here because the server still sends it, and the UI must
 *      keep ignoring it. `current_drawdown_pct_v2` is the real figure.
 *   2. `current_drawdown_pct_v2` is `null` when unmeasurable, NEVER `0.0`.
 *   3. `open_positions_count` is `null` when the positions read failed, NEVER `0` — a
 *      count of zero is the safest-looking reading a broken read can publish. `risk_score`
 *      is `null` alongside it, and `degraded` is what distinguishes "no positions" from
 *      "positions unknown".
 */

/** The marker the server repeats at the response level and inside `risk`. */
type Degraded = { sections: string[]; reason: string } | null;

function baseOverview(over: Record<string, unknown> = {}) {
  return {
    total_value: 128450.75,
    total_equity: 128450.75,
    today_pnl: 1284.5,
    today_return_pct: 1.01,
    unrealized_pnl: 842.15,
    available_balance: 42180.2,
    free_balance: 42180.2,
    used_balance: 86270.55,
    today_realized_pnl: 442.35,
    // Nullable and LIFETIME, not today's — kept distinct on purpose.
    realized_pnl: 18422.9,
    cumulative_pnl: 19265.05,
    total_exposure: 86270.55,
    currency: 'USDT',
    updated_at: '2026-12-17T04:10:00Z',
    ...over,
  };
}

function strategyItems(count: number, longName = false) {
  return Array.from({ length: count }, (_, i) => ({
    id: `mock-strategy-${i + 1}`,
    name: longName && i === 0
      ? 'Mock BTC/USDT Momentum Breakout with Adaptive Volatility Bands and Trailing Exit'
      : `Mock Strategy ${i + 1}`,
    status: i % 3 === 0 ? 'active' : i % 3 === 1 ? 'paused' : 'active',
    health: 'ok',
    symbol: i % 2 === 0 ? 'BTC/USDT' : 'ETH/USDT',
  }));
}

function positionItems(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `mock-position-${i + 1}`,
    symbol: i % 2 === 0 ? 'BTC/USDT' : 'ETH/USDT',
    side: i % 2 === 0 ? 'long' : 'short',
    quantity: 0.125 * (i + 1),
    entry_price: 64250.5 + i * 10,
    mark_price: 64890.25 + i * 10,
    unrealized_pnl: i % 3 === 0 ? -128.4 : 421.15,
    leverage: 3,
  }));
}

function equityCurve(points = 30) {
  return Array.from({ length: points }, (_, i) => ({
    t: `2026-11-${String((i % 28) + 1).padStart(2, '0')}T00:00:00Z`,
    equity: 120000 + Math.round(Math.sin(i / 3) * 4200) + i * 90,
  }));
}

function envelope(over: Record<string, unknown> = {}, degraded: Degraded = null) {
  return {
    overview: baseOverview(),
    subscription: { plan: 'mock-pro', status: 'active', renews_at: '2027-01-17T00:00:00Z' },
    usage: { strategies_used: 4, strategies_limit: 25, backtests_used: 12, backtests_limit: 200 },
    deployments: { running: 3, stopped: 1, total: 4, items: [] },
    strategies: { total: 4, active: 3, paused: 1, items: strategyItems(4) },
    marketplace: { listed: 0, purchased: 2 },
    risk: {
      risk_level: 'moderate',
      // DEPRECATED. Present because the server sends it; read by nothing.
      current_drawdown_pct: 1.01,
      // The real figure. `null` would mean unmeasurable — never 0.0 as a stand-in.
      current_drawdown_pct_v2: -4.82,
      open_positions_count: 4,
      risk_score: 38,
      degraded: null,
      max_daily_loss: 5000,
      circuit_breaker_armed: false,
      circuit_breaker_breaches: 0,
    },
    notifications: { unread: 2, items: [] },
    referrals: { count: 0 },
    health: { status: 'ok', checks: [] },
    exchange: { connected: true, name: 'Mock Exchange (test fixture)', environment: 'live', status: 'ok' },
    recent_activity: [],
    positions: positionItems(4),
    equity_curve: equityCurve(),
    account_label: 'MOCK FIXTURE ACCOUNT — NOT REAL DATA',
    degraded,
    ...over,
  };
}

export const DASHBOARD_FIXTURES = {
  /** 1. New user, nothing traded yet. Zeros here are REAL zeros, not stand-ins. */
  freshAccount: () => envelope({
    overview: baseOverview({
      total_value: 0, total_equity: 0, today_pnl: 0, today_return_pct: 0,
      unrealized_pnl: 0, available_balance: 0, free_balance: 0, used_balance: 0,
      today_realized_pnl: 0, realized_pnl: null, cumulative_pnl: 0, total_exposure: 0,
    }),
    deployments: { running: 0, stopped: 0, total: 0, items: [] },
    strategies: { total: 0, active: 0, paused: 0, items: [] },
    risk: {
      risk_level: 'none', current_drawdown_pct: 0,
      // Nothing to measure a drawdown against yet.
      current_drawdown_pct_v2: null,
      open_positions_count: 0, risk_score: 0, degraded: null,
      max_daily_loss: 0, circuit_breaker_armed: false, circuit_breaker_breaches: 0,
    },
    positions: [],
    equity_curve: [],
    exchange: { connected: false, name: null, environment: null, status: 'disconnected' },
  }),

  /** 2. Populated live account, profitable day. */
  livePositive: () => envelope(),

  /** 3. Losing day. Negative figures must stay legible and labelled, not just red. */
  liveNegative: () => envelope({
    overview: baseOverview({
      today_pnl: -2841.6, today_return_pct: -2.16, unrealized_pnl: -1422.85,
      today_realized_pnl: -1418.75, cumulative_pnl: -3204.4,
    }),
    risk: {
      risk_level: 'elevated', current_drawdown_pct: -2.16,
      current_drawdown_pct_v2: -18.44, open_positions_count: 4, risk_score: 72,
      degraded: null, max_daily_loss: 5000, circuit_breaker_armed: true,
      circuit_breaker_breaches: 1,
    },
  }),

  /** 4. Paper ledger. Must never be mistakable for live. */
  paperTrading: () => envelope({
    exchange: { connected: true, name: 'Mock Paper Venue', environment: 'paper', status: 'ok' },
  }),

  /**
   * 5. THE DANGEROUS ONE. The positions read failed, so the count is `null` and NOT `0`,
   * `risk_score` is `null` beside it, and `positions` is empty for a reason that has
   * nothing to do with having no positions. `degraded` is the only thing that tells those
   * two apart, which is exactly why this fixture exists.
   */
  positionsUnreadable: () => envelope(
    {
      risk: {
        risk_level: 'unknown', current_drawdown_pct: 1.01,
        current_drawdown_pct_v2: null,
        open_positions_count: null,
        risk_score: null,
        degraded: { sections: ['positions', 'risk'], reason: 'positions read failed' },
        max_daily_loss: 5000, circuit_breaker_armed: false, circuit_breaker_breaches: 0,
      },
      positions: [],
    },
    { sections: ['positions', 'risk'], reason: 'positions read failed' },
  ),

  /** 6. Optional fields absent entirely, rather than null. */
  missingOptionalFields: () => {
    const e = envelope();
    delete (e.overview as Record<string, unknown>).realized_pnl;
    delete (e as Record<string, unknown>).referrals;
    delete (e as Record<string, unknown>).marketplace;
    return e;
  },

  /** 7. Very large and very small magnitudes in the same payload. */
  extremeValues: () => envelope({
    overview: baseOverview({
      total_value: 98765432109.87, total_equity: 98765432109.87,
      today_pnl: 0.004, today_return_pct: 0.00001,
      unrealized_pnl: -98765432.1, available_balance: 0.00000019,
      used_balance: 98765432109.87, cumulative_pnl: 98765432109.87,
    }),
  }),

  /** 8. Long strategy and asset names, the classic row-widener. */
  longNames: () => envelope({
    strategies: { total: 6, active: 5, paused: 1, items: strategyItems(6, true) },
  }),

  /** 9. Many positions — the table that has to survive a phone. */
  manyPositions: () => envelope({
    positions: positionItems(12),
    risk: {
      risk_level: 'high', current_drawdown_pct: 1.01, current_drawdown_pct_v2: -26.7,
      open_positions_count: 12, risk_score: 84, degraded: null,
      max_daily_loss: 5000, circuit_breaker_armed: true, circuit_breaker_breaches: 2,
    },
  }),

  /** 10. Exchange dropped, account figures still last-known. */
  exchangeDisconnected: () => envelope(
    { exchange: { connected: false, name: 'Mock Exchange (test fixture)', environment: 'live', status: 'disconnected' } },
    { sections: ['exchange'], reason: 'exchange connection lost' },
  ),
} as const;

export type DashboardScenario = keyof typeof DASHBOARD_FIXTURES;
