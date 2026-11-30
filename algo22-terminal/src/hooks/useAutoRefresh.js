/**
 * useAutoRefresh — keep a page's data current by reacting to CHANGES, not by a fast clock.
 *
 * Pages that read through `usePanelState` get this behaviour from its `intervalMs`
 * option. This hook is for pages that still load with their own `useEffect` + `async`
 * function. Both go through {@link subscribeAutoRefresh}, which calls `refresh(true)`
 * ("background": keep what is on screen, no full-page loader).
 *
 * REFRESH-02: WHY THIS IS NO LONGER A PLAIN `setInterval`
 * ------------------------------------------------------
 * Every open page re-read the backend every 10–15 s whether or not anything had changed,
 * so N open tabs were N × 4–6 reads a minute — each a database round trip. On the Free
 * plan's 0.5 GB database that steady load is part of what exhausted its connections on
 * 2026-11-24 and 2026-11-25 ("sorry, too many clients already"). A refresh now happens
 * when there is a reason for one:
 *
 *   1. CHANGE PUSHED BY THE BACKEND. The app-wide telemetry socket (held open by
 *      `DataPipelineContext`) already carries `order_update`, `trade_executed`,
 *      `position_update`, `bot_status`, `strategy_update`, `signal_update`,
 *      `subscription_update`, `plan_changed`, `payment_failed`, `risk.*` … When one arrives
 *      the subscribed panels re-read within {@link CHANGE_DEBOUNCE_MS}, and no panel re-reads
 *      for pushes more than once per {@link CHANGE_MIN_GAP_MS} (a burst of fills is one read).
 *   2. THE TRADER COMES BACK — tab becomes visible, window focus, or the first input after
 *      being idle: one immediate read (throttled), as before.
 *   3. A SAFETY NET on a timer. While the socket is CONNECTED the push is the primary
 *      signal and the timer only backstops a missed event: it runs every
 *      max(intervalMs × {@link CONNECTED_INTERVAL_FACTOR}, {@link CONNECTED_MIN_INTERVAL_MS}).
 *      While the socket is DOWN the timer runs at the page's own `intervalMs`, so nothing
 *      goes stale when pushes cannot arrive.
 *
 * And the timer does nothing when nobody is looking: a tick is skipped while the tab is
 * hidden (as before) and while the trader has been idle for {@link IDLE_AFTER_MS}. The first
 * delay is shortened by up to {@link JITTER_FRACTION}, so after an outage every open browser
 * does not re-read in the same second.
 *
 * `refresh` is read through a ref, so an inline arrow does not restart the timer.
 */

import { useEffect, useRef } from 'react';
import wsClient from '../websocketClient';

/** Two focus-type events within this window produce one refresh. */
export const FOCUS_REFRESH_THROTTLE_MS = 2000;

/** While the socket is connected, the safety-net timer runs this many times slower… */
export const CONNECTED_INTERVAL_FACTOR = 8;
/** …and never faster than this. */
export const CONNECTED_MIN_INTERVAL_MS = 120000;

/** No input for this long and timer ticks stop until the trader is back. */
export const IDLE_AFTER_MS = 5 * 60 * 1000;

/** A pushed change is acted on after this quiet period (coalesces a burst). */
export const CHANGE_DEBOUNCE_MS = 1500;
/** A panel re-reads for pushed changes at most once per this window. */
export const CHANGE_MIN_GAP_MS = 5000;

/** The first timer delay is shortened by up to this fraction (never lengthened). */
export const JITTER_FRACTION = 0.15;

/** Shared cadences: the rate used when change pushes CANNOT arrive (socket down). */
export const REFRESH = Object.freeze({
  /** Live trading state: deployments, orders, positions. */
  LIVE: 10000,
  /** Account-level views: dashboard, history, signals, connections. */
  ACCOUNT: 15000,
  /** Slow-moving reads: billing, entitlements. */
  SLOW: 60000,
});

/**
 * Backend push events that mean "account data changed", by the kind of panel that cares.
 * Market-data ticks (`ticker`, `orderbook`, `pnl_update`) are deliberately absent: they
 * arrive many times a second and their own components render them directly.
 */
export const CHANGE_EVENTS = Object.freeze({
  TRADING: Object.freeze([
    // A user notification ("trade executed", "bot stopped", "payment failed" …) is the one
    // push every account receives on this socket, so it is the backstop for any change event
    // a given backend path does not emit directly.
    'notification',
    'order_update', 'trade_executed', 'position_update', 'bot_status',
    'strategy_update', 'signal_update', 'stop_loss_triggered',
    'risk.kill_switch_activated', 'risk.kill_switch_recovered', 'risk.settings.updated',
    'risk_limit_breached',
  ]),
  ACCOUNT: Object.freeze([
    'notification',
    'subscription_update', 'plan_changed', 'payment_failed', 'subscription_expiring',
    'quota_warning', 'quota_exceeded',
  ]),
});

/** The events a panel at `intervalMs` listens for, when it does not name its own. */
export function defaultChangeEvents(intervalMs) {
  if (intervalMs >= REFRESH.SLOW) return CHANGE_EVENTS.ACCOUNT;
  return [...new Set([...CHANGE_EVENTS.TRADING, ...CHANGE_EVENTS.ACCOUNT])];
}

// ── activity tracking (module-level: one set of listeners for the whole app) ──────────
let lastActivity = Date.now();
const activityWakers = new Set();
let activityInstalled = false;

function installActivityTracking() {
  if (activityInstalled || typeof window === 'undefined') return;
  activityInstalled = true;
  const onActivity = () => {
    const wasIdle = Date.now() - lastActivity >= IDLE_AFTER_MS;
    lastActivity = Date.now();
    if (wasIdle) activityWakers.forEach((wake) => wake());
  };
  ['pointerdown', 'keydown', 'wheel', 'touchstart', 'mousemove'].forEach((name) =>
    window.addEventListener(name, onActivity, { passive: true }));
}

/** Whether the trader has been idle long enough that background ticks should stop. */
export function isIdle(now = Date.now()) {
  return now - lastActivity >= IDLE_AFTER_MS;
}

/** Test seam: mark activity at `when`. */
export function __markActivity(when = Date.now()) {
  lastActivity = when;
}

function socketConnected() {
  try {
    if (typeof wsClient?.isConnected === 'function') return wsClient.isConnected() === true;
    if (typeof wsClient?.getStatus === 'function') return wsClient.getStatus() === 'connected';
  } catch {
    // An unreadable socket is treated as down: the page then keeps its own cadence.
  }
  return false;
}

/**
 * Call `refresh` when the backend pushes a change, when the trader returns, and on a
 * safety-net timer. See the module docblock.
 *
 * @param {(background: boolean) => any} refresh
 * @param {number} intervalMs Cadence while change pushes cannot arrive; `0` disables the
 *   timer (focus and pushed-change refreshes still run).
 * @param {{enabled?: boolean, events?: string[]}} [options]
 */
export function useAutoRefresh(refresh, intervalMs, { enabled = true, events } = {}) {
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const eventsKey = events ? events.join('|') : '';

  useEffect(() => {
    if (!enabled) return undefined;
    return subscribeAutoRefresh(() => refreshRef.current?.(true), intervalMs, {
      events: eventsKey ? eventsKey.split('|') : undefined,
    });
  }, [enabled, intervalMs, eventsKey]);
}

/**
 * The non-React part, shared with `usePanelState`. Returns a function that stops it.
 *
 * @param {() => any} tick
 * @param {number} intervalMs
 * @param {{events?: string[]}} [options]
 * @returns {() => void}
 */
export function subscribeAutoRefresh(tick, intervalMs, { events } = {}) {
  const hasDocument = typeof document !== 'undefined';
  const hasWindow = typeof window !== 'undefined';
  const isHidden = () => hasDocument && document.visibilityState === 'hidden';
  installActivityTracking();

  let stopped = false;
  let timer = null;
  let changeTimer = null;
  let lastChangeRefresh = 0;
  let lastFocusRefresh = 0;

  const onReturn = () => {
    if (stopped || isHidden()) return;
    const now = Date.now();
    if (now - lastFocusRefresh < FOCUS_REFRESH_THROTTLE_MS) return;
    lastFocusRefresh = now;
    tick();
  };

  // ── 3. the safety-net timer ──────────────────────────────────────────────────────
  const nextDelay = (first) => {
    const base = socketConnected()
      ? Math.max(intervalMs * CONNECTED_INTERVAL_FACTOR, CONNECTED_MIN_INTERVAL_MS)
      : intervalMs;
    return first ? Math.round(base * (1 - Math.random() * JITTER_FRACTION)) : base;
  };
  const schedule = (first) => {
    if (stopped || !(intervalMs > 0)) return;
    timer = setTimeout(() => {
      timer = null;
      if (!stopped && !isHidden() && !isIdle()) tick();
      schedule(false);
    }, nextDelay(first));
  };
  schedule(true);

  // ── 1. pushed changes ────────────────────────────────────────────────────────────
  const onChange = () => {
    if (stopped || changeTimer !== null) return;
    const wait = Math.max(CHANGE_DEBOUNCE_MS, lastChangeRefresh + CHANGE_MIN_GAP_MS - Date.now());
    changeTimer = setTimeout(() => {
      changeTimer = null;
      if (stopped) return;
      if (isHidden()) return; // the return-to-tab read picks it up
      lastChangeRefresh = Date.now();
      tick();
    }, wait);
  };
  const changeEvents = events ?? (intervalMs > 0 ? defaultChangeEvents(intervalMs) : []);
  const unsubscribers = [];
  if (typeof wsClient?.subscribe === 'function') {
    changeEvents.forEach((name) => {
      try {
        const off = wsClient.subscribe(name, onChange);
        unsubscribers.push(() => {
          if (typeof off === 'function') off();
          else if (typeof wsClient.unsubscribe === 'function') wsClient.unsubscribe(name, onChange);
        });
      } catch {
        // A socket that cannot subscribe leaves the timer as the only signal, at full rate.
      }
    });
  }

  // ── 2. the trader comes back ─────────────────────────────────────────────────────
  if (hasDocument) document.addEventListener('visibilitychange', onReturn);
  if (hasWindow) window.addEventListener('focus', onReturn);
  activityWakers.add(onReturn);

  return () => {
    stopped = true;
    if (timer !== null) clearTimeout(timer);
    if (changeTimer !== null) clearTimeout(changeTimer);
    unsubscribers.forEach((off) => off());
    activityWakers.delete(onReturn);
    if (hasDocument) document.removeEventListener('visibilitychange', onReturn);
    if (hasWindow) window.removeEventListener('focus', onReturn);
  };
}

export default useAutoRefresh;
