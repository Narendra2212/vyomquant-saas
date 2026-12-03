/**
 * AWS-SELFHOST-01 -- `src/supabase.js` accepts the self-hosted Supabase URL served from the
 * app's own origin (https://app.vyomquant.in), keeps accepting hosted *.supabase.co, and
 * still refuses any other host (it then falls back to the unconfigured stand-in client).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockCreateClient = vi.fn(() => ({
  auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } }) },
  from: () => ({}),
}));
vi.mock('@supabase/supabase-js', () => ({ createClient: (...args) => mockCreateClient(...args) }));

const KEY = `anon-key-${'x'.repeat(50)}`;

describe('AWS-SELFHOST-01: Supabase URL hostname validation', () => {
  beforeEach(() => {
    mockCreateClient.mockClear();
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', KEY);
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([
    'https://app.vyomquant.in',
    'https://vyomquant.in',
    'https://abcdefghijklmnop.supabase.co',
  ])('builds the real client for %s', async (url) => {
    vi.stubEnv('VITE_SUPABASE_URL', url);
    await import('../../../src/supabase.js');
    expect(mockCreateClient).toHaveBeenCalledTimes(1);
    expect(mockCreateClient.mock.calls[0][0]).toBe(url);
  });

  it.each([
    'https://evil.example.com',
    'https://vyomquant.in.evil.com',
    'http://app.vyomquant.in',
  ])('refuses %s', async (url) => {
    vi.stubEnv('VITE_SUPABASE_URL', url);
    await import('../../../src/supabase.js');
    expect(mockCreateClient).not.toHaveBeenCalled();
  });
});

describe('supabaseSessionStorageKey matches supabase-js defaultStorageKey', () => {
  it.each([
    ['https://app.vyomquant.in', 'sb-app-auth-token'],
    ['https://abcdefghijklmnop.supabase.co', 'sb-abcdefghijklmnop-auth-token'],
  ])('%s -> %s', async (url, key) => {
    const { supabaseSessionStorageKey } = await import('../../../src/supabase.js');
    expect(supabaseSessionStorageKey(url)).toBe(key);
  });

  it('returns null for a missing or unparseable URL', async () => {
    const { supabaseSessionStorageKey } = await import('../../../src/supabase.js');
    expect(supabaseSessionStorageKey('')).toBeNull();
    expect(supabaseSessionStorageKey(undefined)).toBeNull();
  });
});
