/**
 * @fileoverview Support Center (`/app/support`) — the first test that mounts it.
 *
 * WHY THIS FILE EXISTS
 * ====================
 * `components/SupportCenter.jsx` is 839 lines, it is wired to a live route in `App.jsx`, it is
 * one of the five destinations in `shell/AccountMenu.jsx`, and until this file **nothing in the
 * suite rendered it**. The four places that named it all asserted on source text or on a path
 * string rather than on behaviour:
 *
 *   tests/unit/guards/nav-contract.test.js   `ROUTE_SOURCE` matches `element={<SupportCenter`
 *   tests/unit/shell/accountMenu.test.jsx    `/app/support` appears in the menu's path list
 *   tests/unit/shell/navigation.test.js      the path is in `PATH_MAP`
 *   tests/unit/guards/no-local-tokens.test.js a source scan
 *
 * So the route was proven to be *declared* and never proven to *work*. A page that throws on
 * mount would satisfy all four. That is a bad gap anywhere and a worse one here: this is the
 * page a user reaches when something else has already gone wrong, so it is the last surface
 * that should be the one nobody checked.
 *
 * WHAT THIS PINS, AND WHAT IT DELIBERATELY DOES NOT
 * =================================================
 * This is a characterisation suite written BEFORE the typography pass that `absolute-font-sizes`
 * still has pending for this file at 69 occurrences — the largest entry in that budget. The
 * point is to observe `F` and pin it, so that pass has something to regress against, which is
 * `production-launch-hardening` §Testing Strategy's observation-first rule applied to a file
 * that had no observations at all.
 *
 * It therefore pins BEHAVIOUR and the WORDS a reader sees, and asserts nothing about pixel
 * sizes, colours or layout. Those are what the typography pass is expected to change — §2.5 of
 * `retail-ui-simplification/design.md` is explicit that growth is the normal case and that the
 * layout yields rather than the size. A test that pinned `fontSize: 11` here would have to be
 * deleted by the very next commit, and a test that exists to be deleted is worse than no test:
 * it reads like a requirement.
 *
 * The three states asserted are the three `loadTickets` can produce, because that is the one
 * read the page issues on mount:
 *
 *   1. resolved with rows      → the ticket is listed, with its status rendered as a WORD
 *   2. resolved with no rows   → the empty marker, not a zero and not a spinner left running
 *   3. rejected                → the page says the read failed and still renders its own frame
 *
 * THE API MOCK DECLARES `isAuthenticated`, AND THAT IS NOT INCIDENTAL
 * ==================================================================
 * `tests/test_api_mock_factories_declare_isauthenticated.py` is a ratchet over exactly this,
 * and PR #393 existed because one file omitted it: a `vi.mock` factory replaces the whole
 * module, so `useEntitlements`' unguarded `isAuthenticated()` throws as an unhandled rejection
 * — every test still reports as passed and vitest exits non-zero anyway. This page does not
 * reach that hook today, which is precisely the expiring promise the ratchet's docstring warns
 * about, so the export is declared here rather than relied upon to stay unnecessary.
 *
 * `() => false` is the honest value: this file writes no `sessionStorage` token and asserts
 * only on what the support surface renders.
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import SupportCenter from '../../../src/components/SupportCenter';
import { api } from '../../../src/api';

vi.mock('../../../src/api', () => ({
  api: {
    support: {
      getTickets: vi.fn(),
      getTicket: vi.fn(),
      getFaqs: vi.fn(),
      createTicket: vi.fn(),
      addComment: vi.fn(),
      updateTicket: vi.fn(),
    },
  },
  // See the docblock: the ratchet requires this, and `false` is what this file means.
  isAuthenticated: () => false,
}));

/** One ticket, shaped as `GET /api/support/tickets` returns it. */
const ticket = (overrides = {}) => ({
  id: 'tkt_1',
  subject: 'Binance key rejected on order routing',
  status: 'open',
  priority: 'high',
  category: 'trading',
  created_at: '2026-11-20T10:00:00Z',
  ...overrides,
});

const mount = () =>
  render(
    <MemoryRouter>
      <SupportCenter />
    </MemoryRouter>,
  );

describe('Support Center: the route renders, and says what the read returned', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The FAQ tab is not the landing tab, but `getFaqs` is given a resolution anyway so an
    // accidental call cannot surface as an unhandled rejection and be read as a page defect.
    api.support.getFaqs.mockResolvedValue({ faqs: [] });
  });
  afterEach(() => cleanup());

  it('mounts without throwing and issues exactly one ticket read', async () => {
    api.support.getTickets.mockResolvedValue({ tickets: [] });

    mount();

    // The heading is the page's own frame, so its presence separates "the page rendered" from
    // "the read resolved" — the two things the states below have to be told apart by.
    await waitFor(() => expect(screen.getByText(/Support & Help Center/i)).toBeDefined());
    expect(api.support.getTickets).toHaveBeenCalledTimes(1);
  });

  it('lists a returned ticket and states its status as a word, not a code', async () => {
    api.support.getTickets.mockResolvedValue({ tickets: [ticket()] });

    mount();

    await waitFor(() => expect(screen.getByText(/Binance key rejected on order routing/)).toBeDefined());

    // `STATUS_CONFIG.open.label` is `OPEN`. The word is what the row is read by — a reader
    // should never have to map `open` or a colour back to a meaning.
    expect(document.body.textContent).toMatch(/OPEN/);
  });

  it('shows the empty marker when the read succeeds with no rows', async () => {
    api.support.getTickets.mockResolvedValue({ tickets: [] });

    mount();

    await waitFor(() => expect(screen.getByText(/No Support Tickets Found/i)).toBeDefined());

    // An empty list is a successful read, so it must not leave a spinner running and must not
    // claim a failure. Both are the confusions this page is most likely to cause.
    expect(document.body.textContent).not.toMatch(/Failed to load support tickets/i);
    expect(document.querySelector('.animate-spin')).toBeNull();
  });

  it('says the read failed, rather than rendering an empty list, when it rejects', async () => {
    api.support.getTickets.mockRejectedValue(new Error('upstream 503'));

    mount();

    await waitFor(() =>
      expect(screen.getByText(/Failed to load support tickets/i)).toBeDefined(),
    );

    // The distinction this asserts is the one the whole repo cares about: a read that FAILED
    // must not be presented as a read that returned nothing. "No Support Tickets Found" would
    // tell a user they have no open tickets when the truth is that nobody knows.
    expect(document.body.textContent).not.toMatch(/No Support Tickets Found/i);
  });

  it('renders the ticket count as the marker, not as zero, when the read failed', async () => {
    api.support.getTickets.mockRejectedValue(new Error('upstream 503'));

    mount();

    await waitFor(() => expect(screen.getByText(/Failed to load support tickets/i)).toBeDefined());

    // `tickets` holds `[]` both before the read and after a failed one, so the tab counter
    // printed `My Tickets (0)` on failure — a measured-looking zero for a number nobody has.
    // This is the same defect as the empty marker above, in a second place on the same screen,
    // and it is the one a reader is more likely to believe because it looks like a figure.
    expect(document.body.textContent).toMatch(/My Tickets \(—\)/);
    expect(document.body.textContent).not.toMatch(/My Tickets \(0\)/);
  });

  it('still shows a real count of zero when the read genuinely returned none', async () => {
    api.support.getTickets.mockResolvedValue({ tickets: [] });

    mount();

    await waitFor(() => expect(screen.getByText(/No Support Tickets Found/i)).toBeDefined());

    // The other direction, and the reason the fix is a branch on `error` rather than on
    // `tickets.length`: a genuine zero is a fact and must still read as `0`. Collapsing both
    // into the marker would trade one lie for another.
    expect(document.body.textContent).toMatch(/My Tickets \(0\)/);
    expect(document.body.textContent).not.toMatch(/My Tickets \(—\)/);
  });

  it('keeps its own frame when the read fails, so the user is not stranded', async () => {
    api.support.getTickets.mockRejectedValue(new Error('upstream 503'));

    mount();

    await waitFor(() => expect(screen.getByText(/Failed to load support tickets/i)).toBeDefined());

    // The heading and the request affordance survive a failed read. A support page that
    // renders only an error has removed the one action the user came to perform.
    expect(screen.getByText(/Support & Help Center/i)).toBeDefined();
    expect(document.body.textContent).toMatch(/New Support Request/i);
  });

  it('tolerates a response with no tickets key rather than throwing on it', async () => {
    // `setTickets(response.tickets || [])` is the page's own defence. Pinned because the
    // typography pass will touch this file heavily and this is a one-character fragility.
    api.support.getTickets.mockResolvedValue({});

    mount();

    await waitFor(() => expect(screen.getByText(/No Support Tickets Found/i)).toBeDefined());
  });
});
