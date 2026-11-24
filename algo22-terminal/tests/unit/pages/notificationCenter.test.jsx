/**
 * @fileoverview Notification Center (`/app/notifications`) — the first test that mounts it.
 *
 * WHY THIS FILE EXISTS
 * ====================
 * `components/NotificationCenter.jsx` is 735 lines on a live route, reached from the bell in
 * `shell/AccountMenu.jsx`, and nothing in the suite rendered it. The only references were a
 * path string in `shell/navigation.test.js` and guard source-scans — the same gap
 * `pages/SupportCenter.jsx` and `components/FirstTradeWizard.jsx` had, and in both of those the
 * first render test found a real defect immediately.
 *
 * THE DEFECT THIS FILE PINS, AND WHY IT IS THE WORST OF THE THREE
 * ==============================================================
 * `fetchNotifications` sets `error` and leaves `notifications` at `[]`. The error banner and
 * the feed are independent, so a FAILED read renders the banner AND the empty state together.
 * The empty state's own copy is:
 *
 *     No Notifications
 *     Your quantitative trading systems and risk engines are running normally.
 *
 * That sentence is an affirmative claim about system health, made at the moment the platform
 * has just failed to read its own notification feed. `SupportCenter.jsx` said "you have no
 * tickets" and `FirstTradeWizard.jsx` crashed; this one reassures a trader that their risk
 * engines are fine on the strength of a read that did not complete. On a platform that routes
 * real orders, that is the worst of the three.
 *
 * `unread_count` has the same shape: `setUnreadCount(data.unread_count || 0)`, so a failed read
 * leaves the count at 0 and the badge silently disappears rather than going unknown.
 *
 * WHAT THIS PINS, AND WHAT IT DELIBERATELY DOES NOT
 * =================================================
 * Behaviour and the words a reader sees. Nothing about pixel sizes — this file still has 17
 * absolute sizes in `absolute-font-sizes.budget.js` and a test pinning `fontSize: 12` would
 * have to be deleted by that commit.
 *
 * `wsClient` is stubbed rather than mocked loosely: the component calls `subscribe` and reads
 * `connectionStatus`, and an unstubbed `subscribe` returning `undefined` makes the cleanup in
 * its `useEffect` throw on unmount, which surfaces as an unhandled error with every test still
 * reporting as passed. `subscribe` therefore returns an unsubscribe function.
 *
 * The api mock declares `isAuthenticated`, per the ratchet that made PR #393 necessary.
 */

import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import NotificationCenter from '../../../src/components/NotificationCenter';
import { api } from '../../../src/api';

vi.mock('../../../src/api', () => ({
  api: {
    notifications: {
      list: vi.fn(),
      markRead: vi.fn(),
      markAllRead: vi.fn(),
      delete: vi.fn(),
      deleteAll: vi.fn(),
    },
  },
  isAuthenticated: () => false,
}));

vi.mock('../../../src/websocketClient', () => ({
  default: {
    // Returns an unsubscribe function. See the docblock: without it the effect cleanup throws
    // on unmount and lands as an unhandled error while every test still reports as passed.
    subscribe: vi.fn(() => () => {}),
    connectionStatus: 'disconnected',
  },
}));

/** One notification, shaped as `GET /api/notifications` returns it. */
const notification = (overrides = {}) => ({
  id: 'n-1',
  title: 'Drawdown stop armed on BTCUSDT',
  message: 'The position cap was reached and the strategy was halted.',
  category: 'risk',
  read: false,
  created_at: '2026-11-22T10:00:00Z',
  ...overrides,
});

const mount = () =>
  render(
    <MemoryRouter>
      <NotificationCenter />
    </MemoryRouter>,
  );

describe('Notification Center: the route renders, and says what the read returned', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it('mounts without throwing and issues exactly one read', async () => {
    api.notifications.list.mockResolvedValue({ items: [], unread_count: 0 });

    mount();

    await waitFor(() => expect(screen.getByText('Notifications')).toBeDefined());
    expect(api.notifications.list).toHaveBeenCalledTimes(1);
  });

  it('renders a returned notification with its title and message', async () => {
    api.notifications.list.mockResolvedValue({ items: [notification()], unread_count: 1 });

    mount();

    await waitFor(() =>
      expect(screen.getByText(/Drawdown stop armed on BTCUSDT/)).toBeDefined(),
    );
    expect(document.body.textContent).toMatch(/The position cap was reached/);
  });

  it('reports a genuinely empty feed as empty', async () => {
    api.notifications.list.mockResolvedValue({ items: [], unread_count: 0 });

    mount();

    await waitFor(() => expect(screen.getByText('No Notifications')).toBeDefined());

    // An empty feed says it is empty, and nothing more. It used to say the trading systems and
    // risk engines were "running normally" — a health claim this component has no evidence for,
    // even on a successful read.
    expect(document.body.textContent).toMatch(/You have no notifications yet/);
    expect(document.body.textContent).not.toMatch(/running normally/);
    expect(document.body.textContent).not.toMatch(/Failed to load notifications/);
  });

  // ---------------------------------------------------------------------------
  // A failed read is not an empty feed, and must not reassure anybody
  // ---------------------------------------------------------------------------

  it('does not claim the risk engines are running normally when the read failed', async () => {
    api.notifications.list.mockRejectedValue(new Error('upstream 503'));

    mount();

    await waitFor(() =>
      expect(screen.getByText(/Failed to load notifications/)).toBeDefined(),
    );

    // The assertion this file exists for. "Your quantitative trading systems and risk engines
    // are running normally" is a claim about the system, and a read that threw is not evidence
    // for it. A trader reading that sentence beside a failure banner is being told two
    // contradictory things, and the reassuring one is the more legible.
    expect(document.body.textContent).not.toMatch(/running normally/);
  });

  it('does not report an empty feed when the read failed', async () => {
    api.notifications.list.mockRejectedValue(new Error('upstream 503'));

    mount();

    await waitFor(() =>
      expect(screen.getByText(/Failed to load notifications/)).toBeDefined(),
    );

    expect(document.body.textContent).not.toMatch(/No Notifications/);
  });

  it('keeps its own frame when the read fails, so the user is not stranded', async () => {
    api.notifications.list.mockRejectedValue(new Error('upstream 503'));

    mount();

    await waitFor(() =>
      expect(screen.getByText(/Failed to load notifications/)).toBeDefined(),
    );

    // The heading and the search affordance survive a failed read.
    expect(screen.getByText('Notifications')).toBeDefined();
    expect(document.querySelector('input[placeholder="Search notifications..."]')).not.toBeNull();
  });

  it('tolerates a response with no items key rather than throwing on it', async () => {
    // `setNotifications(data.items || [])` is the page's own defence, and this file is about to
    // be rewritten by a typography pass, so the fragility is worth pinning.
    api.notifications.list.mockResolvedValue({});

    mount();

    await waitFor(() => expect(screen.getByText('No Notifications')).toBeDefined());
  });
});
