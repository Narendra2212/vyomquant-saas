/**
 * AUTH-TIMEOUT-01 — a sign-in that cannot reach Supabase ends with a message instead of an
 * endless "Authenticating...", and is not reported as a wrong password.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { isNetworkFailure, NETWORK_FAILURE_MESSAGE } from '../../src/lib/networkFailure';
import { AUTH_REQUEST_TIMEOUT_MS, fetchWithAuthTimeout } from '../../src/supabase';

afterEach(() => vi.unstubAllGlobals());

describe('fetchWithAuthTimeout', () => {
  it('gives Auth requests a deadline', async () => {
    const seen = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', seen);
    await fetchWithAuthTimeout('https://x.supabase.co/auth/v1/token?grant_type=password', { method: 'POST' });
    expect(seen.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(AUTH_REQUEST_TIMEOUT_MS).toBe(30_000);
  });

  it('leaves database and storage requests alone', async () => {
    const seen = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', seen);
    await fetchWithAuthTimeout('https://x.supabase.co/storage/v1/object/a', { method: 'PUT' });
    await fetchWithAuthTimeout('https://x.supabase.co/rest/v1/profiles', {});
    expect(seen.mock.calls.every(([, init]) => init.signal === undefined)).toBe(true);
  });

  it('keeps a signal the caller already passed', async () => {
    const seen = vi.fn().mockResolvedValue(new Response('{}'));
    vi.stubGlobal('fetch', seen);
    const own = new AbortController().signal;
    await fetchWithAuthTimeout('https://x.supabase.co/auth/v1/user', { signal: own });
    expect(seen.mock.calls[0][1].signal).toBe(own);
  });
});

describe('isNetworkFailure', () => {
  it.each([
    [{ name: 'AuthRetryableFetchError', status: 0, message: 'signal timed out' }],
    [{ name: 'TimeoutError', message: 'The operation timed out.' }],
    [{ name: 'TypeError', message: 'Failed to fetch' }],
    [{ name: 'TypeError', message: 'Load failed' }],
  ])('treats %o as unreachable', (err) => {
    expect(isNetworkFailure(err)).toBe(true);
  });

  it('does not treat a wrong password as a network failure', () => {
    expect(isNetworkFailure({ name: 'AuthApiError', status: 400, message: 'Invalid login credentials' })).toBe(false);
  });

  it('says what to do', () => {
    expect(NETWORK_FAILURE_MESSAGE).toMatch(/internet connection/);
  });
});
