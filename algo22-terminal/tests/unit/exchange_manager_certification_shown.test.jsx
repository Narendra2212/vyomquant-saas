/**
 * CERT-01 (frontend) — the Exchange Manager shows the measured certification level.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * `FAQ.jsx` sells this page as the safeguard for routing real funds:
 *
 *   "Any exchange can be connected and tested in the Exchange Manager, where the real
 *    certification level is shown before you route anything."
 *
 * It was not shown. `GET /api/exchanges/` has always carried `certification_level`,
 * `is_certified` and `certification_status`, and a search of `src/` found no component reading
 * any of them. The page rendered Spot / Futures / Sandbox — what a venue OFFERS — and never what
 * this platform had verified against it.
 *
 * `core/exchange_certification.py` grades all eight venues `LEVEL_1_MARKET_METADATA_VERIFIED` and
 * records that none has reached LEVEL_2, which requires a single authenticated account call. So
 * the honest word for every venue today is "uncertified", and the line a trader reads before
 * pasting an API key now says it.
 *
 * WHAT IS ASSERTED
 * ----------------
 * That the level reaches the screen, that the word rather than the number carries the warning,
 * and that a response without a level asserts nothing — the marker discipline this page applies
 * to every other absent figure. A rewording passes; dropping the disclosure does not.
 */

import React from 'react';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import ExchangeManager from '../../src/pages/ExchangeManager';
import { api } from '../../src/api';

vi.mock('../../src/api', () => ({
  api: {
    exchange: {
      list: vi.fn(),
      getSupported: vi.fn(),
      getAuthSchema: vi.fn(),
      testConnection: vi.fn(),
      saveKeys: vi.fn(),
      delete: vi.fn(),
      testStoredConnection: vi.fn(),
      reconnect: vi.fn(),
    },
  },
  // A factory replaces the whole module, so `useEntitlements`' unguarded
  // `isAuthenticated()` would throw as an unhandled rejection rather than fail an
  // assertion — green report, red job. This file never signs in: it writes no
  // `sessionStorage` token and asserts only on what the venue row renders, so
  // `false` is what it actually means by signed in.
  // See tests/test_api_mock_factories_declare_isauthenticated.py.
  isAuthenticated: () => false,
}));

/** One venue, shaped as `GET /api/exchanges/` returns it. */
const venue = (overrides = {}) => ({
  id: 'binance',
  display_name: 'Binance',
  spot_support: true,
  futures_support: true,
  sandbox_support: true,
  ...overrides,
});

const mount = async (venues) => {
  api.exchange.getSupported.mockResolvedValue({ exchanges: venues });
  api.exchange.list.mockResolvedValue([]);
  render(<ExchangeManager />);
  await waitFor(() => expect(screen.getByText(/Binance/)).toBeDefined());
};

describe('CERT-01: the venue row states what has actually been certified', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it('calls a level-1 venue uncertified, in words and not only as a figure', async () => {
    await mount([venue({ certification_level: 1, is_certified: false })]);

    // The word is the warning. A bare "1/5" is a figure a reader has to look up, and this one
    // decides whether real funds are routed.
    expect(document.body.textContent).toMatch(/Uncertified/i);
    expect(document.body.textContent).toContain('level 1/5');
  });

  it('does not call a venue certified unless it reached level five', async () => {
    await mount([venue({ certification_level: 4, is_certified: true })]);

    // `is_certified` arriving true below level 5 is the exact overstatement CERT-01 removed from
    // the connection-schema endpoint; the page must not reintroduce it.
    expect(document.body.textContent).toMatch(/Uncertified/i);
    expect(document.body.textContent).not.toMatch(/Certified for live/i);
  });

  it('says certified for live only at level five', async () => {
    await mount([venue({ certification_level: 5, is_certified: true })]);

    expect(document.body.textContent).toMatch(/Certified for live/i);
    expect(document.body.textContent).not.toMatch(/Uncertified/i);
  });

  it('asserts nothing when the response carried no level', async () => {
    await mount([venue()]);

    // An older payload adds no claim rather than calling a venue uncertified it said nothing
    // about. The capability line still renders.
    expect(document.body.textContent).not.toMatch(/Uncertified/i);
    expect(document.body.textContent).not.toMatch(/Certified for live/i);
    expect(document.body.textContent).toContain('Spot');
  });

  it('keeps the capability flags it already showed', async () => {
    await mount([venue({ certification_level: 1, is_certified: false })]);

    const text = document.body.textContent;
    for (const flag of ['Spot', 'Futures', 'Sandbox']) {
      expect(text, `${flag} disappeared from the capability line`).toContain(flag);
    }
  });
});
