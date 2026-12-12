/**
 * GA4 page-view tracking — consent gating, SPA navigation, de-duplication, URL
 * sanitisation and the desktop exclusion.
 *
 * WHAT THIS FILE IS FOR
 * =====================
 * `tests/unit/csp_fe02.test.js` already pins whether the gtag LOADER is injected (it must
 * not be without consent). This file pins what happens afterwards: which `page_view`
 * events are sent, how many, and what they carry. Those are different failure modes —
 * a correctly gated tag can still over-count every route or forward an access token.
 *
 * HOW CONSENT IS SET HERE
 * =======================
 * Through `setAnalyticsConsent()` rather than by writing localStorage directly, which is
 * the opposite of what csp_fe02.test.js does and for a specific reason: that file calls
 * `vi.resetModules()`, so its consent module instance is not the one bootstrap.js imports
 * and only the storage is shared. This file does NOT reset modules — the in-memory
 * `onConsentChange` subscriber list is exactly what is under test for the late-consent
 * case, so the real API has to be used and the module instance has to be shared.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, act, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route, Link } from 'react-router-dom';
import userEvent from '@testing-library/user-event';

import PageViewTracker from '../../src/analytics/PageViewTracker.jsx';
import {
  buildPageViewParams,
  isGaActive,
  markGaActive,
  resetAnalyticsStateForTests,
  sanitiseSearch,
  sendPageView,
} from '../../src/analytics/ga.js';
import { setAnalyticsConsent, CONSENT_VERSION } from '../../src/legal/consent.js';

const CONSENT_STORAGE_KEY = `vq.analyticsConsent.v${CONSENT_VERSION}`;

/** Every `page_view` event `window.gtag` was called with, in order. */
function pageViews(gtag) {
  return gtag.mock.calls
    .filter((call) => call[0] === 'event' && call[1] === 'page_view')
    .map((call) => call[2]);
}

/**
 * A fresh `bootstrap.js` + `ga.js` pair, for the two cases that drive the real loader.
 *
 * MODULE ISOLATION IS REQUIRED HERE, and the reasons are both pre-existing production
 * behaviour rather than test noise:
 *
 *   1. `bootstrap.js` holds an `analyticsLoaded` flag so a repeated consent event cannot
 *      inject the tags twice. It is module-level, so a second `runBootstrap()` in the same
 *      module instance is a no-op and would assert nothing.
 *   2. `runBootstrap()` registers an `onConsentChange` listener that REPLACES `window.gtag`
 *      with an inert stub on withdrawal. Left on the shared consent instance, that listener
 *      clobbers this file's `vi.fn()` spy the moment any later case changes consent.
 *
 * Importing `ga.js` first and `bootstrap.js` second means both resolve from the same
 * post-reset registry, so `markGaActive()` and `isGaActive()` refer to one instance — which
 * is the property the real two-entry build relies on. The returned `ga` must be used
 * instead of the top-level import, which still points at the original instance.
 *
 * CONSENT MUST BE ABSENT AT IMPORT TIME, which is why this clears it and the caller grants
 * it afterwards. `bootstrap.js` ends with a bare `runBootstrap()` at module scope, so
 * importing it with consent already granted runs the loader once against the test
 * environment's own (empty) `import.meta.env` — which claims the `analyticsLoaded` guard
 * while injecting nothing, and the caller's explicit `runBootstrap({...})` then returns
 * early. `csp_fe02.test.js` imports under the same constraint for the same reason.
 */
async function freshBootstrap() {
  window.localStorage.removeItem(CONSENT_STORAGE_KEY);
  vi.resetModules();
  const ga = await import('../../src/analytics/ga.js');
  const bootstrap = await import('../../src/bootstrap.js');
  return { ga, bootstrap };
}

let gtag;

beforeEach(() => {
  resetAnalyticsStateForTests();
  window.localStorage.removeItem(CONSENT_STORAGE_KEY);
  gtag = vi.fn();
  window.gtag = gtag;
  document.title = 'VyomQuant';
});

afterEach(() => {
  delete window.gtag;
  delete window.__TAURI_INTERNALS__;
  resetAnalyticsStateForTests();
  window.localStorage.removeItem(CONSENT_STORAGE_KEY);
  vi.restoreAllMocks();
});

/* ─────────────────────────────────────────────────────────────────────────────
 * 1 + 2. The consent gate
 * ──────────────────────────────────────────────────────────────────────────── */

describe('GA4 consent gating', () => {
  it('sends NO page_view when no consent decision has been recorded', () => {
    // The first-time visitor. A tag could not even be loaded in this state, so this is
    // belt-and-braces — but it is the direction that matters, and `sendPageView` is called
    // by a component that stays mounted regardless of consent.
    markGaActive();
    const sent = sendPageView({ pathname: '/', search: '' });

    expect(sent).toBe(false);
    expect(pageViews(gtag)).toHaveLength(0);
  });

  it('sends NO page_view when consent is explicitly denied', () => {
    setAnalyticsConsent(false);
    markGaActive();

    expect(sendPageView({ pathname: '/', search: '' })).toBe(false);
    expect(pageViews(gtag)).toHaveLength(0);
  });

  it('sends a page_view once consent is granted and a tag is active', () => {
    setAnalyticsConsent(true);
    markGaActive();

    expect(sendPageView({ pathname: '/download', search: '' })).toBe(true);
    expect(pageViews(gtag)).toEqual([
      {
        page_path: '/download',
        page_title: 'VyomQuant',
        page_location: `${window.location.origin}/download`,
      },
    ]);
  });

  it('sends nothing when consent is granted but no tag was ever loaded', () => {
    // Consent alone is not enough: with no Measurement ID configured, bootstrap.js never
    // calls markGaActive(), and `window.gtag` is an inert stub rather than a real tag.
    setAnalyticsConsent(true);

    expect(isGaActive()).toBe(false);
    expect(sendPageView({ pathname: '/', search: '' })).toBe(false);
    expect(pageViews(gtag)).toHaveLength(0);
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * 9. Missing Measurement ID
 * ──────────────────────────────────────────────────────────────────────────── */

describe('GA4 with no Measurement ID configured', () => {
  it('bootstrap injects no tag and the tracker stays silent, without throwing', async () => {
    // The production state before this change: VITE_GA_TRACKING_ID unset. Consent is
    // GRANTED here deliberately, so the only thing standing between the app and a
    // page_view is the absent id.
    document.head.innerHTML = '';
    document.body.innerHTML = '<script id="host-script"></script>';

    const { ga, bootstrap } = await freshBootstrap();
    setAnalyticsConsent(true);
    bootstrap.runBootstrap({
      VITE_SENTRY_DSN: 'dummy',
      VITE_GA_TRACKING_ID: undefined,
      VITE_CLARITY_PROJECT_ID: 'dummy',
    });

    expect(document.querySelector('script[src*="googletagmanager.com"]')).toBeNull();
    expect(ga.isGaActive()).toBe(false);
    expect(ga.sendPageView({ pathname: '/', search: '' })).toBe(false);

    // `window.gtag` must still be a callable stub, so page code calling it does not throw.
    // That is the difference between "not tracking" and "broken".
    expect(typeof window.gtag).toBe('function');
    expect(() => window.gtag('event', 'anything')).not.toThrow();
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * 7. URL sanitisation
 * ──────────────────────────────────────────────────────────────────────────── */

describe('GA4 URL sanitisation', () => {
  it('keeps acquisition parameters', () => {
    expect(sanitiseSearch('?utm_source=google&utm_medium=cpc&gclid=abc123')).toBe(
      '?utm_source=google&utm_medium=cpc&gclid=abc123',
    );
  });

  it('drops a PKCE auth code', () => {
    // The real shape on this origin: `getAuthRedirectUrl` sends Supabase OAuth, magic-link
    // and recovery flows to `?code=...`. That code is exchangeable for a session.
    expect(sanitiseSearch('?code=pkce-auth-code-value')).toBe('');
  });

  it('drops tokens, credentials, payment and identity parameters', () => {
    const hostile =
      '?access_token=eyJsecret&refresh_token=r3fr3sh&token=bearer123' +
      '&email=person%40example.com&name=Real%20Person&api_key=sk_live_abc' +
      '&api_secret=exchange-secret&razorpay_payment_id=pay_123&card=4111111111111111';

    expect(sanitiseSearch(hostile)).toBe('');
  });

  it('drops the app\'s own resource identifiers', () => {
    // Not credentials, but not traffic sources either. The allow-list excludes them, so
    // this passes by construction rather than by naming each one.
    expect(sanitiseSearch('?intent=subscribe&listing_id=42&strategy_id=uuid-abc')).toBe('');
  });

  it('keeps acquisition parameters while dropping sensitive ones in the same URL', () => {
    // The mixed case is the one a deny-list gets wrong: it must not be all-or-nothing.
    expect(sanitiseSearch('?utm_source=newsletter&code=secret&strategy_id=9')).toBe(
      '?utm_source=newsletter',
    );
  });

  it('excludes the referral code, which identifies a user account', () => {
    expect(sanitiseSearch('?ref=USER-REFERRAL-CODE')).toBe('');
  });

  it('never includes a URL fragment, even one carrying an access token', () => {
    // A pre-PKCE Supabase recovery link. App.jsx's PasswordRecoveryHandler still handles
    // this shape, so it is reachable, and the fragment holds a bearer credential.
    const params = buildPageViewParams({
      pathname: '/reset-password',
      search: '?code=pkce-code',
      hash: '#access_token=eyJsecret&type=recovery&refresh_token=r3f',
    });

    expect(params.page_path).toBe('/reset-password');
    expect(params.page_location).toBe(`${window.location.origin}/reset-password`);

    const serialised = JSON.stringify(params);
    expect(serialised).not.toContain('access_token');
    expect(serialised).not.toContain('eyJsecret');
    expect(serialised).not.toContain('pkce-code');
    expect(serialised).not.toContain('recovery');
  });

  it('sends nothing sensitive for a realistic authenticated URL', () => {
    setAnalyticsConsent(true);
    markGaActive();
    sendPageView({
      pathname: '/app/strategies/abc-123',
      search: '?strategy_id=abc-123&token=bearer',
      hash: '#access_token=eyJ',
    });

    expect(pageViews(gtag)).toEqual([
      {
        page_path: '/app/strategies/abc-123',
        page_title: 'VyomQuant',
        page_location: `${window.location.origin}/app/strategies/abc-123`,
      },
    ]);
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * 8. Desktop exclusion
 * ──────────────────────────────────────────────────────────────────────────── */

describe('GA4 desktop exclusion', () => {
  it('sends no page_view inside the packaged Tauri app, even with consent and a tag', () => {
    // Driven through the real detector's primary signal — Tauri v2's IPC bridge, which it
    // injects into every packaged window — rather than by stubbing isDesktopApp(), so this
    // exercises the same code path the shipped app takes.
    window.__TAURI_INTERNALS__ = { invoke: () => {} };
    setAnalyticsConsent(true);
    markGaActive();

    expect(sendPageView({ pathname: '/', search: '' })).toBe(false);
    expect(pageViews(gtag)).toHaveLength(0);
  });

  it('bootstrap injects no gtag loader on desktop, but still loads Clarity', async () => {
    // The exclusion is GA-only. Clarity and Sentry are unchanged by it.
    window.__TAURI_INTERNALS__ = { invoke: () => {} };
    document.head.innerHTML = '';
    document.body.innerHTML = '<script id="host-script"></script>';

    const { ga, bootstrap } = await freshBootstrap();
    setAnalyticsConsent(true);
    bootstrap.runBootstrap({
      VITE_SENTRY_DSN: 'dummy',
      VITE_GA_TRACKING_ID: 'G-2Q0DMDHC2K',
      VITE_CLARITY_PROJECT_ID: 'real-clarity-id',
    });

    expect(document.querySelector('script[src*="googletagmanager.com"]')).toBeNull();
    expect(ga.isGaActive()).toBe(false);
    expect(document.querySelector('script[src*="clarity.ms/tag/real-clarity-id"]')).not.toBeNull();
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * 3 + 4 + 6. Initial view, navigation, de-duplication
 * ──────────────────────────────────────────────────────────────────────────── */

/** A tiny two-route app with real router links, so navigation is driven as a user would. */
function TestApp({ initialEntries = ['/'] }) {
  return (
    <MemoryRouter initialEntries={initialEntries}>
      <PageViewTracker />
      <Routes>
        <Route
          path="/"
          element={
            <div>
              <Link to="/download">download</Link>
              <Link to="/legal/terms">terms</Link>
              <Link to="/">home again</Link>
            </div>
          }
        />
        <Route path="/download" element={<Link to="/legal/terms">terms</Link>} />
        <Route path="/legal/terms" element={<Link to="/">home</Link>} />
      </Routes>
    </MemoryRouter>
  );
}

describe('GA4 page views across React Router navigation', () => {
  it('records the initial page view exactly once', () => {
    setAnalyticsConsent(true);
    markGaActive();

    render(<TestApp />);

    expect(pageViews(gtag)).toEqual([
      {
        page_path: '/',
        page_title: 'VyomQuant',
        page_location: `${window.location.origin}/`,
      },
    ]);
  });

  it('records the initial view once even when the tracker is mounted twice', () => {
    // Stands in for React StrictMode's development double-invoke of effects, which would
    // otherwise double every page view in dev and in these tests.
    setAnalyticsConsent(true);
    markGaActive();

    const { unmount } = render(<TestApp />);
    unmount();
    render(<TestApp />);

    expect(pageViews(gtag)).toHaveLength(1);
  });

  it('records exactly one page_view per navigation', async () => {
    setAnalyticsConsent(true);
    markGaActive();
    const user = userEvent.setup();

    render(<TestApp />);
    await clickLink(user, 'download');
    await clickLink(user, 'terms');
    await clickLink(user, 'home');

    await waitFor(() => {
      expect(pageViews(gtag).map((v) => v.page_path)).toEqual([
        '/',
        '/download',
        '/legal/terms',
        '/',
      ]);
    });
  });

  it('does not re-send when navigating to the route already displayed', async () => {
    // React Router pushes a NEW location object (with a fresh `key`) for a repeated
    // navigation to the current URL, so the effect re-runs. The event must not.
    setAnalyticsConsent(true);
    markGaActive();
    const user = userEvent.setup();

    render(<TestApp />);
    await clickLink(user, 'home again');
    await clickLink(user, 'home again');

    expect(pageViews(gtag)).toHaveLength(1);
  });

  it('distinguishes routes that differ only by an allow-listed query parameter', async () => {
    setAnalyticsConsent(true);
    markGaActive();

    render(<TestApp initialEntries={['/?utm_source=email']} />);

    expect(pageViews(gtag)[0].page_path).toBe('/?utm_source=email');
  });

  it('treats paths differing only by a dropped query parameter as one view', () => {
    // Both URLs sanitise to `/app/strategies`, so the second is a duplicate. This is the
    // interaction between sanitisation and de-duplication, which is easy to get wrong in
    // the other direction (keying the dedupe on the RAW url would send both).
    setAnalyticsConsent(true);
    markGaActive();

    expect(sendPageView({ pathname: '/app/strategies', search: '?strategy_id=1' })).toBe(true);
    expect(sendPageView({ pathname: '/app/strategies', search: '?strategy_id=2' })).toBe(false);
    expect(pageViews(gtag)).toHaveLength(1);
  });

  it('sends nothing at all across a full navigation sequence without consent', async () => {
    markGaActive();
    const user = userEvent.setup();

    render(<TestApp />);
    await clickLink(user, 'download');
    await clickLink(user, 'terms');

    expect(pageViews(gtag)).toHaveLength(0);
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * 5. Late consent
 * ──────────────────────────────────────────────────────────────────────────── */

describe('GA4 consent granted after the page has loaded', () => {
  it('records the page the visitor is actually on, not the one they landed on', async () => {
    // The real sequence: arrive, browse two pages with the banner still up, then accept.
    // Nothing has been sent so far, and NO further navigation is coming — so if the
    // consent callback did not emit a view, this visit would never be counted.
    const user = userEvent.setup();
    render(<TestApp />);
    await clickLink(user, 'download');

    expect(pageViews(gtag)).toHaveLength(0);

    // Granting consent notifies subscribers in registration order. bootstrap.js's listener
    // loads the tag and calls markGaActive(); this stands in for that half, since no real
    // bootstrap ran in this test.
    await act(async () => {
      markGaActive();
      setAnalyticsConsent(true);
    });

    expect(pageViews(gtag).map((v) => v.page_path)).toEqual(['/download']);
  });

  it('resumes per-navigation tracking after late consent, with no duplicate', async () => {
    const user = userEvent.setup();
    render(<TestApp />);
    await clickLink(user, 'download');

    await act(async () => {
      markGaActive();
      setAnalyticsConsent(true);
    });
    await clickLink(user, 'terms');

    expect(pageViews(gtag).map((v) => v.page_path)).toEqual(['/download', '/legal/terms']);
  });

  it('stops sending on withdrawal, including across later navigations', async () => {
    setAnalyticsConsent(true);
    markGaActive();
    const user = userEvent.setup();

    render(<TestApp />);
    expect(pageViews(gtag)).toHaveLength(1);

    await act(async () => {
      setAnalyticsConsent(false);
    });

    // Consent is re-read on every call rather than captured at mount, so a withdrawal
    // takes effect on the very next navigation without the tracker being torn down.
    await clickLink(user, 'download');
    await clickLink(user, 'terms');

    expect(pageViews(gtag)).toHaveLength(1);
  });

  it('counts the current page again when consent is re-granted', async () => {
    // What `resetPageViewDedupe` on withdrawal buys. Without it, `lastSentPath` would still
    // hold '/' from the first consent period and this second grant would be discarded as a
    // duplicate — so a visitor who toggled analytics off and on would never be counted
    // again on that route.
    //
    // ONE HONEST LIMIT, which is pre-existing and deliberate rather than introduced here:
    // in the real page `consent.js`'s `neutraliseAnalytics` has by this point replaced
    // `window.gtag` with an inert stub, and `bootstrap.js`'s `analyticsLoaded` guard stops
    // it being re-armed, so a same-page re-grant reaches a dead tag until the visitor
    // reloads. `CookieSettingsLink` tells them exactly that, and the Privacy Policy carries
    // the same caveat. This case pins the de-duplication contract, which is what this
    // change owns; it does not claim the tag revives without a reload.
    setAnalyticsConsent(true);
    markGaActive();

    render(<TestApp />);
    expect(pageViews(gtag).map((v) => v.page_path)).toEqual(['/']);

    await act(async () => {
      setAnalyticsConsent(false);
    });
    await act(async () => {
      setAnalyticsConsent(true);
    });

    expect(pageViews(gtag).map((v) => v.page_path)).toEqual(['/', '/']);
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * The browser path through the real loader: one tag, configured not to self-count.
 * ──────────────────────────────────────────────────────────────────────────── */

describe('GA4 bootstrap in the browser', () => {
  it('injects exactly one gtag loader and disables the tag\'s own page_view', async () => {
    document.head.innerHTML = '';
    document.body.innerHTML = '<script id="host-script"></script>';

    const { ga, bootstrap } = await freshBootstrap();
    setAnalyticsConsent(true);
    bootstrap.runBootstrap({
      VITE_SENTRY_DSN: 'dummy',
      VITE_GA_TRACKING_ID: 'G-2Q0DMDHC2K',
      VITE_CLARITY_PROJECT_ID: 'dummy',
    });

    // Exactly one Google tag, carrying the configured Measurement ID.
    const loaders = document.querySelectorAll('script[src*="googletagmanager.com"]');
    expect(loaders).toHaveLength(1);
    expect(loaders[0].src).toContain('G-2Q0DMDHC2K');
    expect(ga.isGaActive()).toBe(true);

    // `send_page_view: false` must be on the config call. With it absent the tag counts
    // pages itself, from the raw `window.location` — query string and fragment included.
    const configCall = window.dataLayer
      .map((args) => Array.from(args))
      .find((args) => args[0] === 'config');
    expect(configCall).toBeDefined();
    expect(configCall[1]).toBe('G-2Q0DMDHC2K');
    expect(configCall[2]).toEqual({ send_page_view: false });

    // Consent mode is untouched by this change and still denies every advertising signal.
    const consentCall = window.dataLayer
      .map((args) => Array.from(args))
      .find((args) => args[0] === 'consent' && args[1] === 'default');
    expect(consentCall[2]).toEqual({
      analytics_storage: 'granted',
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
    });
  });
});

/**
 * Click a link by its exact accessible name, waiting for the route to settle.
 *
 * `findByRole`, NOT `getByRole`, and that is the difference between a deterministic test
 * and a flaky one. React Router 7 runs navigation as an asynchronous transition — the
 * rendered links carry its `data-discover` marker — so `user.click` returning does not mean
 * the next route has committed. A synchronous `getByRole` for the following link therefore
 * races the transition: it passed locally and failed in a clean checkout of the same
 * dependency versions, which is the worst kind of test. `findByRole` retries until the link
 * the next route renders actually exists, which is precisely the condition being waited on.
 *
 * The click is wrapped in `act` so the state update it causes is flushed before the next
 * query runs, rather than warning and leaking into the following assertion.
 */
async function clickLink(user, name) {
  const link = await screen.findByRole('link', { name: new RegExp(`^${name}$`, 'i') });
  await act(async () => {
    await user.click(link);
  });
}


