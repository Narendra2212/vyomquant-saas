/**
 * Supabase client configuration
 * Handles authentication and database operations
 */

import { createClient } from '@supabase/supabase-js';

/**
 * AUTH-TIMEOUT-01. supabase-js sets no timeout on its requests, so when the network stalls
 * (a captive portal, a proxy that never answers, a laptop waking from sleep) a sign-in sat on
 * "Authenticating..." forever with no message. Found launching the packaged desktop app on a
 * network that could not reach Supabase; the web app behaves the same way.
 *
 * Only Auth requests (`/auth/v1/`) get a deadline. Database reads and Storage uploads keep the
 * library's behaviour, because a large upload can legitimately take longer than this. A
 * request that already carries its own `signal` keeps it.
 */
/**
 * The localStorage key supabase-js keeps the session under: `sb-<first hostname label>-auth-token`
 * (its `defaultStorageKey`). Sign-out removes it by hand as a fallback, so it must be derived the
 * same way -- not from the whole URL, which names a key that never exists. Null when unparseable.
 */
export function supabaseSessionStorageKey(url = import.meta.env.VITE_SUPABASE_URL) {
  try {
    return `sb-${new URL(url).hostname.split('.')[0]}-auth-token`;
  } catch {
    return null;
  }
}

export const AUTH_REQUEST_TIMEOUT_MS = 30_000;

export function fetchWithAuthTimeout(input, init = {}) {
  const url = typeof input === 'string' ? input : input?.url || String(input);
  if (init.signal || !url.includes('/auth/v1/') || typeof AbortSignal?.timeout !== 'function') {
    return fetch(input, init);
  }
  return fetch(input, { ...init, signal: AbortSignal.timeout(AUTH_REQUEST_TIMEOUT_MS) });
}

// Environment variables
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

/**
 * AUTH-OUTAGE-01. Google sign-in NAVIGATES the browser to `<project>.supabase.co/auth/v1/
 * authorize`; it is not a fetch this page can catch. When the auth service is down
 * (2026-11-30/12-01: Cloudflare "522 Connection timed out" for hours) that navigation
 * leaves the trader on a raw Cloudflare error page, off our site. A short reachability
 * check first lets the sign-in page say what is happening and keep them here.
 *
 * Resolves true when the service answered 2xx, false on a gateway error, a timeout or a
 * network failure. With no configuration it resolves true, so the existing
 * "not configured" handling is what reports that case.
 */
export const AUTH_PREFLIGHT_TIMEOUT_MS = 8_000;

export async function authServiceReachable(fetchImpl = (...a) => fetch(...a)) {
  if (!supabaseUrl || !supabaseAnonKey) return true;
  try {
    const init = { headers: { apikey: supabaseAnonKey } };
    if (typeof AbortSignal?.timeout === 'function') {
      init.signal = AbortSignal.timeout(AUTH_PREFLIGHT_TIMEOUT_MS);
    }
    const res = await fetchImpl(`${supabaseUrl.replace(/\/+$/, '')}/auth/v1/health`, init);
    return Boolean(res && res.ok);
  } catch {
    return false;
  }
}

// Production-grade env validation
const validateSupabaseConfig = () => {
  const errors = [];
  
  if (!supabaseUrl) {
    errors.push('VITE_SUPABASE_URL is missing');
  } else {
    // Validate URL format
    try {
      const url = new URL(supabaseUrl);
      // AWS-SELFHOST-01: Auth/REST/Storage run self-hosted on AWS behind the app's own
      // origin (https://app.vyomquant.in/auth/v1, /rest/v1, /storage/v1), so our own domain
      // is as valid a Supabase URL as a hosted *.supabase.co project.
      const host = url.hostname;
      const isHosted = host.endsWith('.supabase.co');
      const isSelfHosted = host === 'vyomquant.in' || host.endsWith('.vyomquant.in');
      if (!isHosted && !isSelfHosted) {
        errors.push(`VITE_SUPABASE_URL has invalid hostname: ${host}. Expected *.supabase.co or *.vyomquant.in`);
      }
      if (url.protocol !== 'https:') {
        errors.push(`VITE_SUPABASE_URL must use HTTPS protocol`);
      }
    } catch (e) {
      errors.push(`VITE_SUPABASE_URL is malformed: ${supabaseUrl}`);
    }
  }
  
  if (!supabaseAnonKey) {
    errors.push('VITE_SUPABASE_ANON_KEY is missing');
  } else if (supabaseAnonKey.length < 50) {
    errors.push('VITE_SUPABASE_ANON_KEY appears invalid (too short)');
  }
  
  if (errors.length > 0) {
    console.error('🔴 SUPABASE CONFIGURATION ERRORS:', errors);
    throw new Error(`Supabase configuration invalid: ${errors.join('; ')}`);
  }
  
  // Log successful validation
  console.log('🟢 Supabase configuration validated:', {
    url: supabaseUrl,
    hasAnonKey: !!supabaseAnonKey,
    anonKeyLength: supabaseAnonKey?.length
  });
};

const NOT_CONFIGURED_MESSAGE = 'Supabase not configured';

/**
 * The error every unconfigured-client call reports. `code` is a real field on both
 * `AuthError` and `PostgrestError`, so callers that already branch on `error.code`
 * (see `lib/waitlistApi.js`) get a machine-readable reason rather than a bare message.
 */
const notConfiguredError = () => {
  const error = new Error(NOT_CONFIGURED_MESSAGE);
  error.code = 'SUPABASE_NOT_CONFIGURED';
  return error;
};

/**
 * Postgrest query-builder methods this app actually chains, enumerated from the call
 * sites in `lib/waitlistApi.js`. (It also enumerated `lib/downloadAnalyticsApi.js`,
 * which DEPLOY-05 removed as vestigial; the chain shapes below are unchanged, because
 * `select('*').gte(...).eq(...)` is still what waitlistApi chains.) Each returns the
 * builder so a chain of any length terminates in an awaitable that resolves to the
 * not-configured result - `select('*').gte(...).eq(...)` used to die on the second
 * link, because `select` returned a plain result object with no `gte` on it.
 */
const QUERY_BUILDER_METHODS = [
  'select', 'insert', 'update', 'delete',
  'eq', 'gte', 'or', 'order', 'range', 'single',
];

const createUnconfiguredQuery = () => {
  const result = {
    data: null,
    error: notConfiguredError(),
    count: null,
    status: 0,
    statusText: NOT_CONFIGURED_MESSAGE,
  };
  const builder = {
    then: (onFulfilled, onRejected) => Promise.resolve(result).then(onFulfilled, onRejected),
    catch: (onRejected) => Promise.resolve(result).catch(onRejected),
    finally: (onFinally) => Promise.resolve(result).finally(onFinally),
  };
  QUERY_BUILDER_METHODS.forEach((method) => {
    builder[method] = () => builder;
  });
  return builder;
};

/**
 * Stand-in client used when Supabase env vars are absent, so the module can keep the
 * promise it logs: "App will run without Supabase functionality".
 *
 * Every method below exists because some module in `src/` calls it. Two of them are
 * load-bearing beyond their own feature:
 *
 *   - `auth.onAuthStateChange` is invoked at MODULE SCOPE by `src/apiClient.js`, so its
 *     absence made `import './apiClient.js'` throw a TypeError and took the whole app -
 *     and every test file that transitively imports apiClient - down at load time. It
 *     returns the real client's `{ data: { subscription } }` because `App.jsx`
 *     destructures it and calls `subscription.unsubscribe()` on cleanup. It does NOT
 *     invoke the callback: the real client's first emission is a session event, and
 *     synthesising a SIGNED_OUT here would clear the stored token on every boot.
 *   - `auth.mfa.*` is the whole of `pages/TwoFA.jsx` and the security read in
 *     `pages/Wizard.jsx`.
 *
 * Result shapes mirror supabase-js's own error path per method, including the detail
 * that `getUser` returns `data: { user: null }` rather than `data: null` - callers
 * destructure `data.user` with no optional chaining.
 *
 * When adding a call against `supabase` anywhere in `src/`, add it here too.
 * `tests/unit/lib/supabaseUnconfiguredClient.test.js` enumerates the contract.
 */
function createUnconfiguredClient() {
  return {
    auth: {
      signInWithPassword: () => ({ data: { user: null, session: null }, error: notConfiguredError() }),
      signInWithOtp: () => ({ data: { user: null, session: null }, error: notConfiguredError() }),
      verifyOtp: () => ({ data: { user: null, session: null }, error: notConfiguredError() }),
      signInWithOAuth: (credentials) => ({
        data: { provider: credentials?.provider ?? null, url: null },
        error: notConfiguredError(),
      }),
      signUp: () => ({ data: { user: null, session: null }, error: notConfiguredError() }),
      signOut: () => ({ error: null }),
      getUser: () => ({ data: { user: null }, error: notConfiguredError() }),
      // Added with the *Forgot password?* control on `pages/AuthPage.jsx`. Before that
      // control existed there was no `resetPasswordForEmail` call site anywhere in `src/`
      // (the comment further down this file still records the consequence), so the stub
      // did not need it. Now it does, and the reason is the whole point of this object:
      // without the entry, pressing the control on a deployment whose Supabase config is
      // missing throws `TypeError: supabase.auth.resetPasswordForEmail is not a function`
      // -- an unhandled crash -- instead of the handler catching a "Supabase not
      // configured" error and rendering it. A stub that omits a method the app calls is
      // worse than no stub, because it converts a clean refusal into a broken page.
      resetPasswordForEmail: () => ({ data: null, error: notConfiguredError() }),
      // FE-01: `App.jsx`'s `useGuardedAuthToken` (`AuthGuard`/`GuestGuard`) and
      // `PasswordRecoveryHandler` both now await `getSession()` while a PKCE code
      // exchange may be in flight. Resolves with no session and no error -- the
      // unconfigured client has none to report, and a guard waiting on this must still
      // settle rather than hang forever when Supabase is not configured at all.
      getSession: () => ({ data: { session: null }, error: null }),
      updateUser: () => ({ data: { user: null }, error: notConfiguredError() }),
      onAuthStateChange: (callback) => ({
        data: {
          subscription: {
            id: 'supabase-not-configured',
            callback,
            unsubscribe: () => {},
          },
        },
      }),
      mfa: {
        listFactors: () => ({ data: null, error: notConfiguredError() }),
        challenge: () => ({ data: null, error: notConfiguredError() }),
        verify: () => ({ data: null, error: notConfiguredError() }),
        enroll: () => ({ data: null, error: notConfiguredError() }),
        unenroll: () => ({ data: null, error: notConfiguredError() }),
        getAuthenticatorAssuranceLevel: () => ({ data: null, error: notConfiguredError() }),
      },
    },
    from: () => createUnconfiguredQuery(),
  };
}

// Validate configuration before creating client
let supabase;
try {
  validateSupabaseConfig();
  // Create and export Supabase client
  supabase = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      // FE-01: the implicit-flow fix.
      //
      // Before this, every OAuth / magic-link / sign-up-confirmation redirect this app
      // caused Supabase to send came back as `#access_token=<jwt>` in the URL HASH, and
      // this library's own `detectSessionInUrl` (above) adopted whatever hash it found on
      // ANY page load as the real, internal Supabase session -- no proof the token was
      // ever issued to THIS browser, just that Supabase signed it for someone. That is a
      // forgeable bearer credential sitting in a URL: an attacker who owns any valid
      // Supabase account could craft a link to this app's own redirect target carrying
      // THEIR token, and a victim who clicked it had their browser silently become
      // authenticated as the attacker (login CSRF). `src/App.jsx`'s `getEffectiveToken` /
      // `PasswordRecoveryHandler` narrowed WHERE that hash was honoured (an earlier FE-01
      // pass), but the underlying adoption this library performs internally, before any of
      // that app code runs, was never narrowed by that fix and remained exploitable on
      // literally any route (see the long comment on `getEffectiveToken` in App.jsx).
      //
      // `flowType: 'pkce'` is the real fix. A redirect now carries `?code=<opaque>` in the
      // QUERY STRING instead, and that code is useless on its own: exchanging it for a
      // session (`exchangeCodeForSession`, which `detectSessionInUrl` now triggers
      // automatically) requires a `code_verifier` this library generated and stored
      // LOCALLY, in THIS browser, at the moment the flow was started (signInWithOAuth /
      // signInWithOtp / signUp). An attacker's own valid `code` has no matching verifier in
      // the victim's browser, so the exchange fails and no session is ever adopted --
      // closing the forgery regardless of which path the link targets. As a second-order
      // effect, this library's own URL detection now also actively REJECTS a stray
      // `#access_token=` hash as a flow-type mismatch rather than adopting it (see
      // `@supabase/auth-js`'s `_getSessionFromURL`), rather than silently trusting it.
      //
      // THE PASSWORD-RECOVERY EMAIL IS NOW COVERED TOO -- this paragraph used to say the
      // opposite and was correct when written. It read "this app has no call site for
      // `resetPasswordForEmail` (grep `src/` -- there isn't one), so it has never
      // controlled, and still does not control, what generates that email", and warned
      // that `updateUser` on `/reset-password` might therefore start failing under PKCE.
      // The *Forgot password?* control on `pages/AuthPage.jsx` (`handlePasswordReset`)
      // closed that gap: the product now calls `resetPasswordForEmail` from THIS client,
      // so the recovery email is minted with a `code_challenge` this browser generated and
      // arrives as `?code=` -- and the browser that asked for the reset is the one holding
      // the verifier that completes it. `detectSessionInUrl` above exchanges that code on
      // arrival, which gives `updateUser` the library's own internal session it needs.
      // `/reset-password` is also deliberately outside both route guards and outside
      // `_AUTH_REDIRECT_LANDING_PATHS`, so nothing forwards the user off the reset form
      // mid-exchange (see `hasPendingAuthCodeExchange` in App.jsx).
      //
      // WHAT IS STILL NOT COVERED, AND IT IS INHERENT TO PKCE, NOT A BUG HERE: the reset
      // must be COMPLETED IN THE BROWSER THAT REQUESTED IT. Request on a desktop, open the
      // mail on a phone, and that phone holds no verifier -- the exchange fails, so
      // `updateUser` reports a missing session. Same constraint as a PKCE magic link,
      // but it bites harder for recovery because reading mail on a different device is
      // ordinary behaviour. A cross-device reset needs a server-side exchange, not a
      // client flow-type change. Tracked under FE-01 in
      // docs/launch_readiness/REMEDIATION_LEDGER.json.
      //
      // The `type=recovery` hash branch in `App.jsx` is now a FALLBACK FOR OLD LINKS only
      // -- implicit-shaped mail sent from the Supabase dashboard before 2026-10-28. Those
      // links do fail under PKCE, as this paragraph originally warned; production has four
      // such dispatches, all 2026-09-27..09-29, and the single still-outstanding
      // `recovery_token` among them was sent 2026-09-29 10:25Z, far past any GoTrue
      // recovery lifetime. So the regression has no reachable victim left.
      flowType: 'pkce',
    },
    global: { fetch: fetchWithAuthTimeout },
  });
} catch (error) {
  console.error('Supabase configuration validation failed:', error.message);
  console.warn('App will run without Supabase functionality');
  supabase = createUnconfiguredClient();
}

export { supabase, createUnconfiguredClient };
export default supabase;
