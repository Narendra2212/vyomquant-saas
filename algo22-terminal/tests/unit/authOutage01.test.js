/**
 * AUTH-OUTAGE-01 — when the auth service itself is down (Cloudflare 522 in front of
 * Supabase, 2026-11-30/12-01) the sign-in page says so, never blames the trader's
 * connection, never shows a raw HTML error page, and does not navigate Google sign-in
 * onto that error page.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  isServiceUnavailable,
  NETWORK_FAILURE_MESSAGE,
  outageMessage,
  SERVICE_UNAVAILABLE_MESSAGE,
} from '../../src/lib/networkFailure';
import { authServiceReachable } from '../../src/supabase';

describe('outageMessage', () => {
  it.each([522, 520, 524, 530, 502, 503, 504])('a gateway %i is our outage', (status) => {
    const err = { name: 'AuthRetryableFetchError', status, message: '{}' };
    expect(isServiceUnavailable(err)).toBe(true);
    expect(outageMessage(err)).toBe(SERVICE_UNAVAILABLE_MESSAGE);
  });

  it('a raw Cloudflare HTML page is never shown as the message', () => {
    const err = { message: '<!DOCTYPE html><title>supabase.co | 522: Connection timed out</title>' };
    expect(outageMessage(err)).toBe(SERVICE_UNAVAILABLE_MESSAGE);
  });

  it('a request that never got an answer is still the network message', () => {
    expect(outageMessage({ name: 'AuthRetryableFetchError', status: 0, message: 'Failed to fetch' }))
      .toBe(NETWORK_FAILURE_MESSAGE);
  });

  it('a wrong password is not an outage', () => {
    expect(outageMessage({ name: 'AuthApiError', status: 400, message: 'Invalid login credentials' }))
      .toBeNull();
  });
});

describe('authServiceReachable', () => {
  // The test environment may carry no Supabase config; then the check defers (true) to the
  // client's own "not configured" error, which this case also pins.
  const configured = Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY);

  it.runIf(configured)('is false on a gateway error, a throw, and true on 200', async () => {
    expect(await authServiceReachable(vi.fn().mockResolvedValue(new Response('x', { status: 522 })))).toBe(false);
    expect(await authServiceReachable(vi.fn().mockRejectedValue(new TypeError('Failed to fetch')))).toBe(false);
    const ok = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    expect(await authServiceReachable(ok)).toBe(true);
    expect(ok.mock.calls[0][0]).toMatch(/\/auth\/v1\/health$/);
    expect(ok.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it.runIf(!configured)('defers to the not-configured path when there is no config', async () => {
    const f = vi.fn();
    expect(await authServiceReachable(f)).toBe(true);
    expect(f).not.toHaveBeenCalled();
  });
});
