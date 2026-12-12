/**
 * src/bootstrap.js — FE-02
 *
 * Local-dev detection, lightweight error telemetry (Sentry) and analytics (GA/Clarity)
 * wiring, extracted from three inline `<script>` blocks that used to live directly in
 * `index.html`.
 *
 * WHY THIS IS A SEPARATE MODULE AND NOT INLINE HTML
 * --------------------------------------------------
 * index.html is served as a static file from S3 behind CloudFront (see
 * .github/workflows/06-frontend-deploy.yml) — there is no per-request server that could hand
 * out a CSP nonce the way `backend_app/main.py`'s `SecurityHeadersMiddleware` does for the
 * API. A `<meta http-equiv="Content-Security-Policy">` tag baked into the static HTML is the
 * only CSP this SPA gets, and a meta-tag CSP cannot carry a nonce either. The one way to keep
 * script-src free of `'unsafe-inline'` for a build with no per-request origin is for every
 * script to be a same-origin file: `'self'` already has to be in script-src for the app's own
 * bundle, so a loader shipped as `/src/bootstrap.js` needs no additional CSP grant at all.
 *
 * `%VITE_X%` token substitution (what the old inline scripts read) is an index.html-only Vite
 * feature; a real module reads `import.meta.env.VITE_X` instead, which Vite replaces at build
 * time the same way. The old "is this literally the unsubstituted `%VITE_X%` placeholder"
 * checks are gone because `import.meta.env` never leaves a token unexpanded — an unset env var
 * reads as `undefined`, already handled by `isDummyValue`'s falsy check.
 *
 * Loaded as `<script type="module" src="/src/bootstrap.js">` ahead of
 * `<script type="module" src="/src/main.jsx">` in index.html's `<body>`, so `window.gtag` /
 * `window.clarity` / `window.__VQ_LOCAL__` are defined before the app bundle (module scripts
 * without `async` run in document order, after parsing, before `DOMContentLoaded`).
 */

import {
  hasAnalyticsConsent,
  neutraliseAnalytics,
  onConsentChange,
} from './legal/consent.js';
// GA4 page views are emitted explicitly (see the `send_page_view: false` call below and
// src/analytics/PageViewTracker.jsx). `markGaActive` is how this loader tells that tracker
// a real tag exists; the tracker must not infer it from `window.gtag`, which is also
// installed as an inert stub before consent.
import { markGaActive } from './analytics/ga.js';
// The packaged desktop shell is excluded from GA (see `loadAnalytics`). Reusing the
// project's existing detector rather than testing a Tauri global here, so there is one
// answer to "is this the desktop app" and `src/runtime/desktop.js` remains the only place
// that knows how to tell.
import { isDesktopApp } from './runtime/desktop.js';

function isDummyValue(value) {
  if (!value) return true;
  const lower = String(value).toLowerCase();
  return lower.indexOf('dummy') !== -1 || lower.indexOf('placeholder') !== -1 || lower.indexOf('test') !== -1;
}

function detectLocal() {
  const h = window.location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h.slice(-6) === '.local';
}

function initSentry(sentryDsn, isLocal) {
  if (!isDummyValue(sentryDsn)) {
    const script = document.createElement('script');
    script.src = 'https://js.sentry-cdn.com/browser.min.js';
    script.crossOrigin = 'anonymous';
    script.onload = function onSentryLoad() {
      if (window.Sentry) {
        window.Sentry.init({
          dsn: sentryDsn,
          tracesSampleRate: 1.0,
          profilesSampleRate: 1.0,
        });
         
        console.log('Telemetry: Sentry initialized in browser.');
      }
    };
    document.head.appendChild(script);
  } else if (isLocal) {
    window.onerror = function onLocalError(msg, url, lineNo, columnNo, error) {
       
      console.error('[DEV Telemetry] ', msg, url, lineNo, columnNo, error);
      return false;
    };
  }
}

/** Guard so a repeated consent event cannot inject the tags twice. */
let analyticsLoaded = false;

/**
 * Install inert stubs so callers can always call `gtag`/`clarity` safely.
 *
 * Every analytics call site in the app assumes these globals exist. Before
 * consent they must exist AND DO NOTHING — not queue for later replay, which
 * would collect behaviour from before the visitor agreed and send it the moment
 * they did. A denied visitor's events are dropped, not deferred.
 */
function installAnalyticsStubs(isLocal) {
  window.gtag = function gtagStub() {
    if (isLocal) {
       
      console.log('[DEV] GA Event (not sent - no consent):', arguments);
    }
  };
  window.clarity = function clarityStub() {
    if (isLocal) {
       
      console.log('[DEV] Clarity Event (not sent - no consent):', arguments);
    }
  };
}

/**
 * Inject Google Analytics and Microsoft Clarity.
 *
 * LEGAL-01: called only once consent is GRANTED. This used to run on every page
 * load before the visitor had been asked anything, while the Privacy Policy
 * claimed no third-party tracking was used. Both halves of that are now fixed:
 * the Policy discloses these services, and this function does not run until
 * `hasAnalyticsConsent()` is true.
 */
function loadAnalytics(gaId, clarityId) {
  if (analyticsLoaded) return;
  analyticsLoaded = true;

  // DESKTOP IS EXCLUDED FROM GA, and only from GA. This property measures acquisition on
  // the public website: who finds vyomquant.in and how. The packaged app is opened by
  // people who have already been acquired, downloaded and installed, and it reports a
  // `tauri://localhost` / `http://tauri.localhost` origin that is not a web page at all, so
  // its sessions would inflate the very numbers the property exists to answer.
  //
  // Clarity and Sentry are untouched here, on purpose: product-interaction replay and crash
  // diagnostics are as relevant in the desktop shell as in the browser, and nothing about
  // this exclusion applies to them.
  if (!isDummyValue(gaId) && !isDesktopApp()) {
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://www.googletagmanager.com/gtag/js?id=' + gaId;
    document.head.appendChild(script);

    window.dataLayer = window.dataLayer || [];
    window.gtag = function gtag() { window.dataLayer.push(arguments); };
    window.gtag('js', new Date());
    // GA consent mode, set explicitly rather than left to GA's defaults, so the
    // tag itself knows analytics storage is permitted and advertising is not.
    window.gtag('consent', 'default', {
      analytics_storage: 'granted',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
    });
    // `send_page_view: false` — THE TAG MUST NOT COUNT PAGES BY ITSELF.
    //
    // Two reasons, and the second is the one that matters. First, this is a single-page app:
    // the automatic view fires once on load and never again, so React Router navigations
    // went uncounted entirely. Second, the automatic view reports `window.location` VERBATIM
    // — including an in-flight PKCE `?code=` on `/reset-password`, and a legacy
    // `#access_token=…&type=recovery` fragment, both of which are real shapes on this origin
    // (see App.jsx's `PasswordRecoveryHandler`). That is a bearer credential sent to Google.
    //
    // Every view, the first one included, now comes from src/analytics/PageViewTracker.jsx
    // via `ga.sendPageView`, which allow-lists query parameters and discards the fragment.
    // Turning this off is therefore what makes the sanitisation effective rather than
    // merely additional: with it on, GA would send its own unsanitised view first and the
    // explicit one would be a duplicate.
    window.gtag('config', gaId, { send_page_view: false });
    markGaActive();
  }

  if (!isDummyValue(clarityId)) {
    (function loadClarity(c, l, a, r, i) {
      c[a] = c[a] || function clarityQueue() { (c[a].q = c[a].q || []).push(arguments); };
      const t = l.createElement(r);
      t.async = 1;
      t.src = 'https://www.clarity.ms/tag/' + i;
      const y = l.getElementsByTagName(r)[0];
      y.parentNode.insertBefore(t, y);
    }(window, document, 'clarity', 'script', clarityId));
  }
}

/**
 * Wire analytics to the visitor's consent decision.
 *
 * Stubs first, unconditionally, so the globals are safe to call. Then load the
 * real tags only if consent is already granted, and subscribe so that granting
 * it later takes effect immediately rather than on the next page load.
 */
function initAnalytics(gaId, clarityId, isLocal) {
  installAnalyticsStubs(isLocal);

  if (hasAnalyticsConsent()) {
    loadAnalytics(gaId, clarityId);
  }

  onConsentChange((state) => {
    if (state === 'granted') {
      loadAnalytics(gaId, clarityId);
    } else {
      // Withdrawal. Stubs out our call paths; a tag already executed in this
      // page stays executed until reload, which consent.js and the Privacy
      // Policy both state rather than implying a clean revocation.
      neutraliseAnalytics();
      installAnalyticsStubs(isLocal);
    }
  });
}

export function runBootstrap(env) {
  const vars = env || import.meta.env;
  const isLocal = detectLocal();
  window.__VQ_LOCAL__ = isLocal;
  // Sentry is NOT consent-gated: it is error diagnostics relied on under
  // legitimate interest, declared as such in the Privacy Policy, and configured
  // not to capture credentials. Gating fault reporting behind a cookie banner
  // would mean losing the crashes of exactly the visitors who never answer it.
  initSentry(vars.VITE_SENTRY_DSN, isLocal);
  initAnalytics(vars.VITE_GA_TRACKING_ID, vars.VITE_CLARITY_PROJECT_ID, isLocal);
  return isLocal;
}

export { isDummyValue, detectLocal };

runBootstrap();
