/**
 * REFRESH-02 — pages re-read when the backend says something changed, not every 10–15 s.
 *
 * The four behaviours of `subscribeAutoRefresh`, each pinned with a fake socket:
 *   1. a pushed change re-reads (debounced, and at most once per CHANGE_MIN_GAP_MS);
 *   2. while the socket is connected the timer is only a slow safety net;
 *   3. while it is down the page's own cadence holds;
 *   4. an idle trader causes no timer reads, and the first input after idle re-reads.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { fakeSocket } = vi.hoisted(() => {
  const handlers = new Map();
  return {
    fakeSocket: {
      connected: false,
      handlers,
      isConnected() { return this.connected; },
      subscribe(name, cb) {
        if (!handlers.has(name)) handlers.set(name, new Set());
        handlers.get(name).add(cb);
        return () => handlers.get(name)?.delete(cb);
      },
      unsubscribe(name, cb) { handlers.get(name)?.delete(cb); },
      push(name) { (handlers.get(name) || []).forEach((cb) => cb({ type: name })); },
    },
  };
});
vi.mock('../../src/websocketClient', () => ({ default: fakeSocket }));

import {
  subscribeAutoRefresh, REFRESH, CONNECTED_MIN_INTERVAL_MS, CHANGE_DEBOUNCE_MS,
  CHANGE_MIN_GAP_MS, IDLE_AFTER_MS, __markActivity, CHANGE_EVENTS,
} from '../../src/hooks/useAutoRefresh';

beforeEach(() => {
  vi.useFakeTimers();
  fakeSocket.connected = false;
  fakeSocket.handlers.clear();
  __markActivity(Date.now());
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
});
afterEach(() => vi.useRealTimers());

describe('REFRESH-02: change-driven refresh', () => {
  it('re-reads shortly after the backend pushes a trading change', () => {
    fakeSocket.connected = true;
    const tick = vi.fn();
    const stop = subscribeAutoRefresh(tick, REFRESH.ACCOUNT);
    fakeSocket.push('order_update');
    vi.advanceTimersByTime(CHANGE_DEBOUNCE_MS);
    expect(tick).toHaveBeenCalledTimes(1);
    stop();
  });

  it('coalesces a burst of pushes into one read and rate-limits the next', () => {
    fakeSocket.connected = true;
    const tick = vi.fn();
    const stop = subscribeAutoRefresh(tick, REFRESH.LIVE);
    for (let i = 0; i < 20; i += 1) fakeSocket.push('trade_executed');
    vi.advanceTimersByTime(CHANGE_DEBOUNCE_MS);
    expect(tick).toHaveBeenCalledTimes(1);
    fakeSocket.push('position_update');
    vi.advanceTimersByTime(CHANGE_DEBOUNCE_MS);
    expect(tick).toHaveBeenCalledTimes(1); // inside the min gap
    vi.advanceTimersByTime(CHANGE_MIN_GAP_MS);
    expect(tick).toHaveBeenCalledTimes(2);
    stop();
  });

  it('a billing panel ignores trading pushes but follows plan changes', () => {
    fakeSocket.connected = true;
    const tick = vi.fn();
    const stop = subscribeAutoRefresh(tick, REFRESH.SLOW);
    fakeSocket.push('order_update');
    vi.advanceTimersByTime(CHANGE_MIN_GAP_MS);
    expect(tick).not.toHaveBeenCalled();
    fakeSocket.push('plan_changed');
    vi.advanceTimersByTime(CHANGE_MIN_GAP_MS);
    expect(tick).toHaveBeenCalledTimes(1);
    stop();
  });

  it('a user notification (e.g. "trade executed") re-reads a trading panel', () => {
    fakeSocket.connected = true;
    const tick = vi.fn();
    const stop = subscribeAutoRefresh(tick, REFRESH.LIVE);
    fakeSocket.push('notification');
    vi.advanceTimersByTime(CHANGE_DEBOUNCE_MS);
    expect(tick).toHaveBeenCalledTimes(1);
    stop();
  });

  it('market-data ticks never trigger a re-read', () => {
    expect(CHANGE_EVENTS.TRADING).not.toContain('ticker');
    expect(CHANGE_EVENTS.TRADING).not.toContain('pnl_update');
  });

  it('stops listening on unmount', () => {
    fakeSocket.connected = true;
    const tick = vi.fn();
    const stop = subscribeAutoRefresh(tick, REFRESH.ACCOUNT);
    stop();
    fakeSocket.push('order_update');
    vi.advanceTimersByTime(CONNECTED_MIN_INTERVAL_MS * 2);
    expect(tick).not.toHaveBeenCalled();
  });
});

describe('REFRESH-02: the timer is a safety net', () => {
  it('while connected, an account panel re-reads every 2 minutes, not every 15 s', () => {
    fakeSocket.connected = true;
    const tick = vi.fn();
    const stop = subscribeAutoRefresh(tick, REFRESH.ACCOUNT);
    vi.advanceTimersByTime(60000);
    expect(tick).not.toHaveBeenCalled(); // was 4 reads before REFRESH-02
    vi.advanceTimersByTime(CONNECTED_MIN_INTERVAL_MS);
    expect(tick).toHaveBeenCalledTimes(1);
    stop();
  });

  it('while the socket is down, the page keeps its own cadence', () => {
    const tick = vi.fn();
    const stop = subscribeAutoRefresh(tick, REFRESH.ACCOUNT);
    vi.advanceTimersByTime(REFRESH.ACCOUNT * 3);
    expect(tick).toHaveBeenCalledTimes(3);
    stop();
  });

  it('an idle trader causes no timer reads; the first input afterwards re-reads once', () => {
    const tick = vi.fn();
    const stop = subscribeAutoRefresh(tick, REFRESH.ACCOUNT);
    __markActivity(Date.now() - IDLE_AFTER_MS - 1);
    vi.advanceTimersByTime(REFRESH.ACCOUNT * 4);
    expect(tick).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('pointerdown'));
    expect(tick).toHaveBeenCalledTimes(1);
    stop();
  });
});
