/**
 * mobileCapabilities — proof that no trading mutation is reachable in read-only mode.
 *
 * MOBILE-RO-01. The product owner's Option B decision requires evidence that a phone
 * cannot trigger a trading mutation. Hunting for buttons in a browser proves nothing
 * exhaustively; enumerating the mutating API surface against the policy does.
 *
 * This asserts the CLIENT-SIDE refusal only. The server remains the authority on what a
 * request may do, and nothing here is a substitute for that — see the module header.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';

import {
  READ_ONLY_POLICY,
  ReadOnlyModeError,
  assertMutationAllowed,
  isMutationRefused,
  isReadOnlyMode,
  setReadOnlyMode,
} from '../../../src/lib/mobileCapabilities';

/**
 * The capabilities the decision withholds, as concrete method/path pairs taken from the
 * real API modules rather than invented. Each names the instruction it satisfies.
 */
const WITHHELD = Object.freeze([
  { why: 'orders', method: 'POST', url: '/api/orders' },
  { why: 'order cancellation', method: 'DELETE', url: '/api/orders/ord-1' },
  { why: 'strategy deployment', method: 'POST', url: '/api/strategies/strat-1/deploy' },
  { why: 'strategy pause', method: 'POST', url: '/api/strategies/strat-1/pause' },
  { why: 'strategy resume', method: 'POST', url: '/api/strategies/strat-1/resume' },
  { why: 'strategy stop', method: 'POST', url: '/api/strategies/strat-1/stop' },
  { why: 'strategy deletion', method: 'DELETE', url: '/api/strategies/strat-1' },
  { why: 'strategy edit', method: 'PUT', url: '/api/strategies/strat-1' },
  { why: 'exchange connection', method: 'POST', url: '/api/exchanges/connect' },
  { why: 'exchange disconnection', method: 'DELETE', url: '/api/exchanges/acct-1' },
  { why: 'API credential submission', method: 'POST', url: '/api/exchanges/credentials' },
  { why: 'MFA change', method: 'POST', url: '/api/auth/mfa/enroll' },
  { why: 'risk-limit change', method: 'PATCH', url: '/api/risk/limits' },
  { why: 'financial account modification', method: 'PUT', url: '/api/billing/payment-method' },
  { why: 'subscription change', method: 'POST', url: '/api/billing/subscribe' },
  { why: 'backtest job start', method: 'POST', url: '/api/backtests' },
]);

/** Reads a monitoring surface legitimately needs. None may ever be refused. */
const MONITORING_READS = Object.freeze([
  '/api/dashboard?equity_days=30&environment=live',
  '/api/strategies',
  '/api/positions',
  '/api/trades?limit=50',
  '/api/backtests?limit=20',
  '/api/exchanges',
  '/api/signals/sig-1/trace',
  '/api/notifications/unread-count',
  '/api/legal/acceptance',
]);

afterEach(() => {
  // Module state leaks between tests otherwise, and a leaked `true` would make every
  // later suite in this file pass for the wrong reason.
  setReadOnlyMode(false);
});

describe('mobileCapabilities — default state', () => {
  it('is not read-only until something measures a small viewport', () => {
    expect(isReadOnlyMode()).toBe(false);
  });

  it('refuses nothing at all while not read-only', () => {
    for (const { method, url } of WITHHELD) {
      expect(isMutationRefused(method, url), `${method} ${url}`).toBe(false);
      expect(() => assertMutationAllowed(method, url)).not.toThrow();
    }
  });
});

describe('mobileCapabilities — read-only refuses every withheld capability', () => {
  beforeEach(() => setReadOnlyMode(true));

  it('refuses every mutating trading, exchange, risk and billing operation', () => {
    for (const { why, method, url } of WITHHELD) {
      expect(isMutationRefused(method, url), `${why}: ${method} ${url}`).toBe(true);
      expect(
        () => assertMutationAllowed(method, url),
        `${why} must be refused`,
      ).toThrow(ReadOnlyModeError);
    }
  });

  it('refuses every mutating method, so a new endpoint is covered without being listed', () => {
    // The guarantee is METHOD-shaped, not path-shaped: an endpoint nobody has written yet
    // is refused the day it is added, because the default is refusal.
    for (const method of READ_ONLY_POLICY.mutatingMethods) {
      expect(isMutationRefused(method, '/api/some/endpoint/nobody/has/written/yet')).toBe(true);
    }
  });

  it('refuses a lowercase method too — axios sends them lowercased', () => {
    expect(isMutationRefused('post', '/api/orders')).toBe(true);
    expect(isMutationRefused('delete', '/api/strategies/s1')).toBe(true);
  });

  it('refuses a request whose method is absent rather than assuming it is a read', () => {
    // A config that reached the interceptor without a method is one nobody checked.
    // Guessing "probably a GET" is the wrong way to resolve that at a money boundary.
    expect(isMutationRefused(undefined, '/api/orders')).toBe(true);
    expect(isMutationRefused(null, '/api/orders')).toBe(true);
    expect(isMutationRefused('', '/api/orders')).toBe(true);
  });

  it('cannot be bypassed with an absolute URL or a query string', () => {
    expect(isMutationRefused('POST', 'https://api.vyomquant.in/api/orders')).toBe(true);
    expect(isMutationRefused('POST', '/api/orders?dryRun=false')).toBe(true);
    expect(isMutationRefused('POST', 'https://api.vyomquant.in/api/orders?x=1')).toBe(true);
  });

  it('cannot be bypassed by dressing a path up as the allowed prefix', () => {
    // The allowlist matches a prefix of the PATH, so an origin or a query cannot smuggle
    // the allowed string in somewhere that is not the start of the path.
    expect(isMutationRefused('POST', '/api/orders?next=/api/legal/acceptance')).toBe(true);
    expect(isMutationRefused('POST', 'https://x.invalid/api/legal/acceptance/../../orders')).toBe(true);
  });

  it('never refuses a read', () => {
    for (const url of MONITORING_READS) {
      expect(isMutationRefused('GET', url), `GET ${url}`).toBe(false);
      expect(() => assertMutationAllowed('GET', url)).not.toThrow();
    }
    expect(isMutationRefused('HEAD', '/api/dashboard')).toBe(false);
    expect(isMutationRefused('OPTIONS', '/api/dashboard')).toBe(false);
  });

  it('allows recording legal acceptance, the one justified exception', () => {
    // ReacceptanceGate is mounted shell-wide, so it is live on every read-only route.
    // Refusing this protects nothing and locks the user out of the product entirely.
    expect(isMutationRefused('POST', '/api/legal/acceptance')).toBe(false);
    expect(() => assertMutationAllowed('POST', '/api/legal/acceptance')).not.toThrow();
  });

  it('keeps the allowlist to exactly that one entry', () => {
    // A guard on the policy itself. Adding a prefix is a safety decision and must be a
    // deliberate, reviewed edit — not something that arrives unnoticed with a feature.
    expect(READ_ONLY_POLICY.allowedPrefixes).toEqual(['/api/legal/acceptance']);
  });

  it('raises a named, identifiable error rather than a bare one', () => {
    // `design/apiErrors` and callers must be able to tell "refused locally by policy"
    // from "the network failed" or "the server said no" — they warrant different copy.
    let caught = null;
    try {
      assertMutationAllowed('POST', '/api/orders');
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(ReadOnlyModeError);
    expect(caught.code).toBe('READ_ONLY_MODE');
    expect(caught.refusedLocally).toBe(true);
    expect(caught.method).toBe('POST');
    expect(caught.url).toBe('/api/orders');
    expect(caught.message).toMatch(/monitoring-only/i);
  });
});

describe('mobileCapabilities — the mode lifts again', () => {
  it('stops refusing the moment the viewport widens', () => {
    // A user who rotates to landscape must not find controls visible and still refused.
    setReadOnlyMode(true);
    expect(isMutationRefused('POST', '/api/orders')).toBe(true);

    setReadOnlyMode(false);
    expect(isMutationRefused('POST', '/api/orders')).toBe(false);
    expect(() => assertMutationAllowed('POST', '/api/orders')).not.toThrow();
  });

  it('treats any non-true value as not read-only', () => {
    // The setter coerces, so a stray truthy string cannot silently enable refusal — and
    // more importantly a stray falsy one cannot silently disable it mid-session.
    setReadOnlyMode('yes');
    expect(isReadOnlyMode()).toBe(false);
    setReadOnlyMode(1);
    expect(isReadOnlyMode()).toBe(false);
    setReadOnlyMode(true);
    expect(isReadOnlyMode()).toBe(true);
  });
});
