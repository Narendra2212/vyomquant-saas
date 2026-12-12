/**
 * FE-02 -- the web app is served without a Content-Security-Policy.
 *
 * THE DEFECT
 *   index.html is served as a static file from S3 behind CloudFront (no origin that could
 *   set per-request response headers, unlike the API's SecurityHeadersMiddleware), and it
 *   carried no CSP of any kind -- not even a <meta> one. Its three inline <script> blocks
 *   (local-dev detection, Sentry, GA/Clarity) would also have forced 'unsafe-inline' into
 *   script-src the moment a CSP was added, defeating most of what a CSP is for.
 *
 * THE FIX
 *   1. index.html now carries a <meta http-equiv="Content-Security-Policy"> with a script-src
 *      that is 'self' plus only the CDN origins this build actually loads scripts from -- no
 *      'unsafe-inline', no 'unsafe-eval'.
 *   2. The three inline scripts moved into src/bootstrap.js, a same-origin module already
 *      covered by 'self', loaded via <script type="module" src="/src/bootstrap.js"> ahead of
 *      main.jsx.
 *
 * WHAT THIS FILE PROVES
 *   1. index.html's CSP meta tag exists, scopes script-src to 'self' + named origins only (no
 *      unsafe-inline/unsafe-eval), and every other directive it declares is non-empty.
 *   2. index.html contains no inline, executable <script> block any more -- every <script> tag
 *      either names a src (same-origin or an explicitly CSP-allowed origin) or is a
 *      non-executable type (application/ld+json), which browsers do not run as script and
 *      CSP's script-src does not gate.
 *   3. src/bootstrap.js's isDummyValue/detectLocal/runBootstrap reproduce the exact behaviour
 *      the old inline scripts had: a dummy/placeholder/unset id gets a harmless local-only
 *      stub, a real-looking id gets the real third-party script injected -- NOW ONLY ONCE
 *      THE VISITOR HAS CONSENTED. See below.
 *
 * ANALYTICS IS GATED ON CONSENT, AND THAT CHANGED THIS FILE
 *   `src/bootstrap.js` now ends with
 *
 *       installAnalyticsStubs(isLocal);
 *       if (hasAnalyticsConsent()) { loadAnalytics(gaId, clarityId); }
 *
 *   and `src/legal/consent.hasAnalyticsConsent()` is FALSE until the visitor actively
 *   chooses -- an absent decision is not permission. So the two cases below that assert a
 *   real-looking id injects its loader now GRANT CONSENT FIRST; without that they were
 *   asserting the pre-consent behaviour and failed as soon as the gate landed.
 *
 *   Granting it in the test rather than loosening the assertion is the point: the gate is a
 *   privacy guarantee, so the file now pins BOTH directions -- consent granted loads the
 *   script, and no decision loads nothing. The second direction had no test at all, which is
 *   the half that actually matters if the gate regresses.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CONSENT_VERSION } from '../../src/legal/consent.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_HTML_PATH = path.resolve(__dirname, '../../index.html');
const INDEX_HTML = fs.readFileSync(INDEX_HTML_PATH, 'utf-8');

function parseCspDirectives(cspContent) {
  const directives = {};
  for (const part of cspContent.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [name, ...rest] = trimmed.split(/\s+/);
    directives[name] = rest;
  }
  return directives;
}

describe('FE-02: index.html declares a real CSP with no inline-script escape hatch', () => {
  it('carries a Content-Security-Policy meta tag', () => {
    expect(INDEX_HTML).toMatch(/<meta\s+http-equiv="Content-Security-Policy"/);
  });

  it('script-src is self + named origins only -- no unsafe-inline, no unsafe-eval', () => {
    const match = INDEX_HTML.match(
      /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/s,
    );
    expect(match).not.toBeNull();
    const directives = parseCspDirectives(match[1]);

    expect(directives['script-src']).toBeDefined();
    expect(directives['script-src']).toContain("'self'");
    expect(directives['script-src']).not.toContain("'unsafe-inline'");
    expect(directives['script-src']).not.toContain("'unsafe-eval'");
    for (const token of directives['script-src']) {
      if (token === "'self'") continue;
      expect(token).toMatch(/^https:\/\//);
    }

    // every directive this policy declares actually restricts something (no empty directive
    // left over from an edit)
    for (const [name, values] of Object.entries(directives)) {
      expect(values.length, `${name} has no values`).toBeGreaterThan(0);
    }
  });

  it('has no inline, executable <script> block left (every tag has a src, or is non-executable)', () => {
    const scriptTagRe = /<script\b([^>]*)>([\s\S]*?)<\/script>/g;
    let match;
    let sawAny = false;
    while ((match = scriptTagRe.exec(INDEX_HTML)) !== null) {
      sawAny = true;
      const [, attrs, body] = match;
      const hasSrc = /\bsrc=/.test(attrs);
      const typeMatch = attrs.match(/\btype="([^"]*)"/);
      const type = typeMatch ? typeMatch[1] : null;
      const isNonExecutableType = type === 'application/ld+json';

      if (!hasSrc && !isNonExecutableType) {
        throw new Error(
          `inline executable <script> block found in index.html (type=${type}): ` +
          `${body.slice(0, 80)}...`,
        );
      }
      if (hasSrc) {
        // a src-based script must be same-origin (module loaders) -- nothing here should
        // point at a third-party host, which would need its own CSP grant and defeats the
        // point of keeping script-src narrow
        const srcMatch = attrs.match(/\bsrc="([^"]*)"/);
        expect(srcMatch[1].startsWith('/')).toBe(true);
      }
    }
    expect(sawAny).toBe(true);
  });

  /*
   * GA4 CANNOT REPORT IF ITS COLLECTION ENDPOINTS ARE NOT REACHABLE, and that failure is
   * silent from inside the page: the tag loads, `gtag('event', 'page_view', …)` returns
   * normally, and the browser drops the beacon. Nothing in the application can detect it.
   *
   * script-src already admitted www.googletagmanager.com, so the tag always loaded. What was
   * missing was the POST target. GA4 routes /g/collect to regional hosts
   * (`region1.google-analytics.com` and siblings) picked by Google at runtime, so the exact
   * `www.google-analytics.com` entry this policy used to carry measured some visitors and
   * silently dropped others.
   *
   * Pinned as a wildcard rather than a host list because the set of regional hosts is
   * Google's to change. Asserted on BOTH directives because img-src is the fallback transport
   * when fetch and sendBeacon are unavailable, which is the same silent-failure path.
   */
  it('permits GA4 collection endpoints, including regional hosts, in connect-src and img-src', () => {
    const match = INDEX_HTML.match(
      /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/s,
    );
    const directives = parseCspDirectives(match[1]);

    expect(directives['connect-src']).toContain('https://*.google-analytics.com');
    expect(directives['img-src']).toContain('https://*.google-analytics.com');
    // gtag fetches its remote config from the host already trusted to execute script here.
    expect(directives['connect-src']).toContain('https://www.googletagmanager.com');
    // The tag itself must still be loadable.
    expect(directives['script-src']).toContain('https://www.googletagmanager.com');
  });

  /*
   * The ads endpoints Google's fuller table lists are deliberately absent, and this pins that
   * decision so it is a choice rather than a drift.
   *
   * src/bootstrap.js sets ad_storage, ad_user_data and ad_personalization to 'denied', so the
   * tag cannot generate traffic to them. Granting them anyway would be permission for
   * requests this build does not make — the same objection the file header raises against
   * carrying Stripe origins for a payment path that does not exist. If Google Signals is ever
   * enabled, https://www.google.com has to be added and this expectation updated with it.
   */
  it('does not grant Google advertising endpoints, which this build cannot reach', () => {
    const match = INDEX_HTML.match(
      /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/s,
    );
    const directives = parseCspDirectives(match[1]);
    const adOrigins = [
      'https://*.g.doubleclick.net',
      'https://pagead2.googlesyndication.com',
      'https://www.googleadservices.com',
    ];

    for (const directive of ['connect-src', 'img-src', 'script-src']) {
      for (const origin of adOrigins) {
        expect(directives[directive] || []).not.toContain(origin);
      }
    }
  });

  it('loads src/bootstrap.js ahead of src/main.jsx in document order', () => {
    const bootstrapIdx = INDEX_HTML.indexOf('/src/bootstrap.js');
    const mainIdx = INDEX_HTML.indexOf('/src/main.jsx');
    expect(bootstrapIdx).toBeGreaterThan(-1);
    expect(mainIdx).toBeGreaterThan(-1);
    expect(bootstrapIdx).toBeLessThan(mainIdx);
  });
});

/**
 * The key `src/legal/consent.js` stores the decision under.
 *
 * Written directly rather than by importing `setAnalyticsConsent`, because `beforeEach`
 * calls `vi.resetModules()` and the module instance the test would talk to is not the one
 * `bootstrap.js` imports afterwards. The storage is the shared contract between them, so
 * it is the thing to set. Derived from `CONSENT_VERSION` so a version bump fails loudly
 * here instead of silently granting nothing.
 */
const CONSENT_STORAGE_KEY = `vq.analyticsConsent.v${CONSENT_VERSION}`;

function grantConsent() {
  window.localStorage.setItem(CONSENT_STORAGE_KEY, 'granted');
}

function clearConsent() {
  window.localStorage.removeItem(CONSENT_STORAGE_KEY);
}

describe('FE-02: src/bootstrap.js reproduces the old inline scripts behaviour', () => {
  let isDummyValue;
  let detectLocal;
  let runBootstrap;

  beforeEach(async () => {
    vi.resetModules();
    document.head.innerHTML = '';
    // Clarity's loader snippet inserts its tag next to the page's own first <script> element
    // (document.getElementsByTagName('script')[0]) -- in the real page that is always this
    // very module script tag (or main.jsx's), never absent. Reproduced here so the snippet
    // has the same thing to insert next to that it always has in production.
    document.body.innerHTML = '<script id="host-script"></script>';
    delete window.gtag;
    delete window.clarity;
    delete window.dataLayer;
    delete window.onerror;
    delete window.__VQ_LOCAL__;
    // Start every case from NO DECISION, which is what a first-time visitor has and what
    // `hasAnalyticsConsent()` treats as denied. Cleared rather than assumed absent, because
    // jsdom's localStorage persists across cases in a file.
    clearConsent();
    const mod = await import('../../src/bootstrap.js');
    isDummyValue = mod.isDummyValue;
    detectLocal = mod.detectLocal;
    runBootstrap = mod.runBootstrap;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('treats unset, empty, and dummy/placeholder/test values as dummy', () => {
    expect(isDummyValue(undefined)).toBe(true);
    expect(isDummyValue('')).toBe(true);
    expect(isDummyValue('dummy')).toBe(true);
    expect(isDummyValue('DUMMY-sentry-dsn')).toBe(true);
    expect(isDummyValue('placeholder-id')).toBe(true);
    expect(isDummyValue('test-ga-id')).toBe(true);
  });

  it('treats a real-looking id as not dummy', () => {
    expect(isDummyValue('G-ABC123XYZ')).toBe(false);
    expect(isDummyValue('https://abc123@o0.ingest.sentry.io/1')).toBe(false);
  });

  it('detectLocal recognises localhost/127.0.0.1/.local, not a real host', () => {
    const hostnameSpy = vi.spyOn(window, 'location', 'get');
    hostnameSpy.mockReturnValue({ hostname: 'localhost' });
    expect(detectLocal()).toBe(true);
    hostnameSpy.mockReturnValue({ hostname: '127.0.0.1' });
    expect(detectLocal()).toBe(true);
    hostnameSpy.mockReturnValue({ hostname: 'dev-box.local' });
    expect(detectLocal()).toBe(true);
    hostnameSpy.mockReturnValue({ hostname: 'app.vyomquant.in' });
    expect(detectLocal()).toBe(false);
    hostnameSpy.mockRestore();
  });

  it('with dummy GA/Clarity ids: no third-party script injected, stubs installed instead', () => {
    runBootstrap({ VITE_SENTRY_DSN: 'dummy', VITE_GA_TRACKING_ID: 'dummy', VITE_CLARITY_PROJECT_ID: 'dummy' });

    expect(document.querySelector('script[src*="googletagmanager.com"]')).toBeNull();
    expect(document.querySelector('script[src*="clarity.ms"]')).toBeNull();
    expect(document.querySelector('script[src*="sentry-cdn.com"]')).toBeNull();
    expect(typeof window.gtag).toBe('function');
    expect(typeof window.clarity).toBe('function');
  });

  it('with a real-looking GA id AND consent: the gtag loader script is injected with that id', () => {
    grantConsent();
    runBootstrap({ VITE_SENTRY_DSN: 'dummy', VITE_GA_TRACKING_ID: 'G-REAL123', VITE_CLARITY_PROJECT_ID: 'dummy' });

    const gaScript = document.querySelector('script[src*="googletagmanager.com"]');
    expect(gaScript).not.toBeNull();
    expect(gaScript.src).toContain('G-REAL123');
    expect(Array.isArray(window.dataLayer)).toBe(true);
  });

  it('with a real-looking Clarity id AND consent: the clarity loader script is injected with that id', () => {
    grantConsent();
    runBootstrap({ VITE_SENTRY_DSN: 'dummy', VITE_GA_TRACKING_ID: 'dummy', VITE_CLARITY_PROJECT_ID: 'real-clarity-id' });

    const clarityScript = document.querySelector('script[src*="clarity.ms/tag/real-clarity-id"]');
    expect(clarityScript).not.toBeNull();
  });

  it('with real ids but NO consent decision: nothing third-party is loaded', () => {
    // The direction that matters. Both ids are real, so the only thing standing between the
    // visitor and two third-party trackers is the consent gate -- and a first-time visitor
    // has made no decision, which is not permission.
    runBootstrap({
      VITE_SENTRY_DSN: 'dummy',
      VITE_GA_TRACKING_ID: 'G-REAL123',
      VITE_CLARITY_PROJECT_ID: 'real-clarity-id',
    });

    expect(document.querySelector('script[src*="googletagmanager.com"]')).toBeNull();
    expect(document.querySelector('script[src*="clarity.ms"]')).toBeNull();

    // The stubs still go in, so page code calling gtag()/clarity() does not throw. That is
    // the difference between "not tracking" and "broken".
    expect(typeof window.gtag).toBe('function');
    expect(typeof window.clarity).toBe('function');
  });

  it('with real ids and consent explicitly DENIED: nothing third-party is loaded', () => {
    // Distinct from the case above: a recorded refusal, not an absent decision. They must
    // behave the same, and only one of them is the library's default.
    window.localStorage.setItem(CONSENT_STORAGE_KEY, 'denied');
    runBootstrap({
      VITE_SENTRY_DSN: 'dummy',
      VITE_GA_TRACKING_ID: 'G-REAL123',
      VITE_CLARITY_PROJECT_ID: 'real-clarity-id',
    });

    expect(document.querySelector('script[src*="googletagmanager.com"]')).toBeNull();
    expect(document.querySelector('script[src*="clarity.ms"]')).toBeNull();
  });

  it('with a real-looking Sentry DSN: the Sentry loader script is injected', () => {
    runBootstrap({
      VITE_SENTRY_DSN: 'https://abc123@o0.ingest.sentry.io/1',
      VITE_GA_TRACKING_ID: 'dummy',
      VITE_CLARITY_PROJECT_ID: 'dummy',
    });

    expect(document.querySelector('script[src="https://js.sentry-cdn.com/browser.min.js"]')).not.toBeNull();
  });
});
