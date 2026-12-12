/**
 * src/analytics/ga.js — GA4 page-view transport and URL sanitisation.
 *
 * WHY THIS MODULE EXISTS
 * ======================
 * `bootstrap.js` LOADS the Google tag; this module DECIDES WHAT IT IS TOLD. Before this,
 * the single `gtag('config', gaId)` call in bootstrap.js sent one automatic `page_view` on
 * first paint and nothing afterwards — so every React Router navigation in this SPA was
 * invisible, and the one event that did fire carried whatever happened to be in the URL,
 * including an in-flight PKCE `?code=` or a legacy `#access_token=` fragment.
 *
 * The fix is in two halves, and both live here rather than in bootstrap.js so they can be
 * tested without injecting a third-party script:
 *   1. GA is configured with `send_page_view: false` (see bootstrap.js) and every view —
 *      including the first — is emitted explicitly through `sendPageView` below.
 *   2. Nothing reaches `gtag` that has not been through `buildPageViewParams`.
 *
 * WHY A MODULE-LEVEL FLAG IS THE RIGHT CHANNEL TO bootstrap.js
 * ============================================================
 * `bootstrap.js` and `main.jsx` are two separate `<script type="module">` tags in
 * index.html, but an ES module is instantiated ONCE PER URL — the browser in dev, and
 * Rollup's shared-chunk hoisting in the production build, both give the two entries the
 * SAME instance of this file. `src/legal/consent.js` already depends on exactly that
 * property (bootstrap.js and CookieConsent.jsx share its `listeners` Set), so this is the
 * established pattern in this codebase and not a new assumption.
 *
 * The alternative — having the tracker sniff `window.dataLayer` or `window.gtag` to decide
 * whether GA is live — is what this deliberately avoids. Those globals are also installed
 * as inert stubs before consent, so they prove nothing about whether a real tag is loaded.
 *
 * WHAT THIS IS NOT
 * ================
 * Not a consent mechanism. `src/legal/consent.js` owns that decision and this module only
 * reads it. Not a second Google tag: there is exactly one `gtag/js` loader, in bootstrap.js.
 */

import { hasAnalyticsConsent } from '../legal/consent.js';
import { isDesktopApp } from '../runtime/desktop.js';

/**
 * The ONLY query parameters forwarded to analytics.
 *
 * AN ALLOW-LIST, NOT A DENY-LIST, and that choice is the whole privacy guarantee here. A
 * deny-list has to predict every sensitive parameter name this app or any future auth
 * provider might use; it fails silently and in the dangerous direction the first time one
 * is missed. This list fails closed: an unrecognised parameter is dropped, so a PKCE
 * `?code=`, a `?token=`, an `?email=`, an exchange key or a payment reference cannot reach
 * Google even if a route starts using one tomorrow.
 *
 * Scoped to acquisition attribution, because that is what this GA property is for
 * (measuring the public website). The app's own resource parameters — `intent`,
 * `listing_id`, `strategy_id` — are deliberately ABSENT: they identify records, not
 * traffic sources, and nothing in the acquisition reports needs them.
 *
 * `ref` is deliberately ABSENT TOO, and that is not an oversight. This product has a
 * referral programme (`src/lib/pendingReferral`), so a referral code resolves to a
 * specific user account — a personal identifier under the privacy requirements, not a
 * campaign label. Attribution for it belongs in the backend, which already records
 * claims, not in a third-party analytics property.
 */
export const ALLOWED_QUERY_PARAMS = Object.freeze([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'utm_id',
  'gclid',
  'fbclid',
]);

/**
 * Whether a real Google tag has been loaded in this page.
 *
 * Written only by `markGaActive()` from bootstrap.js, at the point the `gtag/js` script is
 * actually appended. False means one of: no consent yet, no Measurement ID configured, or
 * the desktop shell — and in all three cases `sendPageView` must do nothing.
 */
let gaActive = false;

/**
 * The last `page_path` successfully sent, or `null`.
 *
 * This is the duplicate-prevention mechanism. Three separate things can ask for a view of
 * the same route — the mount effect, a route-change effect re-running, and the
 * consent-granted callback — and React's StrictMode double-invokes effects in development,
 * mounting the tracker twice. Keying on the path means all of those collapse to one event.
 */
let lastSentPath = null;

/** Called by bootstrap.js once the real `gtag/js` loader has been injected. */
export function markGaActive() {
  gaActive = true;
}

/** Whether a real Google tag is loaded. Exported for tests and for `sendPageView`. */
export function isGaActive() {
  return gaActive;
}

/**
 * Forget the last-sent path so the current route is eligible again.
 *
 * Called when consent is WITHDRAWN. Without it, a visitor who revokes and then re-grants
 * consent on the same page would never be counted again: the path would still match
 * `lastSentPath` from before the withdrawal and every subsequent view would be suppressed
 * as a duplicate.
 */
export function resetPageViewDedupe() {
  lastSentPath = null;
}

/**
 * Full reset, for tests only. Module state outlives a single test case otherwise, and
 * `vi.resetModules()` cannot be relied on here because the tracker and bootstrap.js must
 * keep sharing one instance.
 */
export function resetAnalyticsStateForTests() {
  gaActive = false;
  lastSentPath = null;
}

/**
 * Strip every query parameter that is not in `ALLOWED_QUERY_PARAMS`.
 *
 * Returns `''` or a string beginning with `?`, so it concatenates onto a path directly.
 * Output order follows the allow-list rather than the input, which also makes the result
 * stable for a given set of parameters regardless of how they were ordered in the URL.
 *
 * @param {unknown} search a `location.search`, with or without its leading `?`
 * @returns {string}
 */
export function sanitiseSearch(search) {
  if (typeof search !== 'string') return '';
  const raw = search.startsWith('?') ? search.slice(1) : search;
  if (raw === '') return '';

  let parsed;
  try {
    parsed = new URLSearchParams(raw);
  } catch {
    // An unparseable query string is dropped entirely rather than forwarded raw.
    return '';
  }

  const kept = new URLSearchParams();
  for (const key of ALLOWED_QUERY_PARAMS) {
    const value = parsed.get(key);
    if (value !== null && value !== '') kept.set(key, value);
  }

  const out = kept.toString();
  return out === '' ? '' : `?${out}`;
}

/**
 * Build the `page_view` payload for a location.
 *
 * THE HASH IS ALWAYS DISCARDED, unconditionally, and never inspected to decide whether it
 * looks safe. Supabase's pre-PKCE recovery links land as `#access_token=…&type=recovery`
 * and `App.jsx`'s `PasswordRecoveryHandler` still handles exactly that shape, so a
 * fragment on this origin can carry a bearer credential. A "strip it only if it matches a
 * token pattern" rule would be a deny-list on the single most sensitive part of the URL;
 * this app has no analytics use for fragments at all, so dropping all of them costs
 * nothing and cannot be got wrong.
 *
 * `page_location` is rebuilt from the origin plus the SANITISED path, never read from
 * `window.location.href`, which would reintroduce both the hash and the dropped query
 * parameters.
 *
 * @param {{pathname?: string, search?: string}} location
 * @param {{origin?: string, title?: string}} [context] test seam; defaults to the document
 * @returns {{page_path: string, page_title: string, page_location: string}}
 */
export function buildPageViewParams(location, context = {}) {
  const pathname =
    location && typeof location.pathname === 'string' && location.pathname !== ''
      ? location.pathname
      : '/';
  const search = sanitiseSearch(location && location.search);
  const pagePath = `${pathname}${search}`;

  const origin =
    typeof context.origin === 'string'
      ? context.origin
      : typeof window !== 'undefined' && window.location
        ? window.location.origin
        : '';

  const title =
    typeof context.title === 'string'
      ? context.title
      : typeof document !== 'undefined'
        ? document.title
        : '';

  return {
    page_path: pagePath,
    page_title: title,
    page_location: `${origin}${pagePath}`,
  };
}

/**
 * Send exactly one `page_view` for this location, if it is permitted and not a repeat.
 *
 * Every guard is a hard return, in order of what it protects:
 *   1. Desktop shell — this GA property measures the public website (see bootstrap.js).
 *   2. Consent — read live rather than captured, so a withdrawal between navigations takes
 *      effect on the very next one without needing to tear the tracker down.
 *   3. A real tag is loaded — false before consent, and before a Measurement ID is set.
 *   4. Not a duplicate of the last view sent.
 *
 * @param {{pathname?: string, search?: string}} location
 * @param {{origin?: string, title?: string}} [context]
 * @returns {boolean} whether an event was sent
 */
export function sendPageView(location, context = {}) {
  if (isDesktopApp()) return false;
  if (!hasAnalyticsConsent()) return false;
  if (!gaActive) return false;
  if (typeof window === 'undefined' || typeof window.gtag !== 'function') return false;

  const params = buildPageViewParams(location, context);
  if (params.page_path === lastSentPath) return false;

  window.gtag('event', 'page_view', params);
  lastSentPath = params.page_path;
  return true;
}

export default {
  ALLOWED_QUERY_PARAMS,
  buildPageViewParams,
  isGaActive,
  markGaActive,
  resetAnalyticsStateForTests,
  resetPageViewDedupe,
  sanitiseSearch,
  sendPageView,
};
