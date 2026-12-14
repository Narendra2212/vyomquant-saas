/**
 * infra/cloudfront/spa-rewrite-v2.js — the edge routing function, driven against a path
 * matrix before anyone publishes it.
 *
 * WHY THIS TEST READS THE FILE AND EVALUATES IT
 * =============================================
 * The artifact that gets uploaded to CloudFront is the file on disk, byte for byte. A test
 * that imported a re-exported copy, or re-implemented the logic in the test, would be
 * asserting something other than what ships. So this reads `spa-rewrite-v2.js`, evaluates
 * it in a function scope, and calls the resulting `handler` — the same entry point
 * CloudFront calls. The file stays free of `export`/`module.exports`, which the
 * cloudfront-js-2.0 runtime would not accept.
 *
 * WHAT GOING WRONG LOOKS LIKE IN PRODUCTION
 * =========================================
 * This function is the only routing policy for every extensionless path on three
 * hostnames. The failure modes it has to be held against are not hypothetical:
 *
 *   * a public page routed to the shell instead of its prerendered document — silently
 *     loses the per-route metadata the prerender exists to provide;
 *   * an authenticated route treated as unknown — `/app/dashboard` starts 404ing and the
 *     product is unreachable for signed-in users;
 *   * an asset path rewritten — the whole bundle fails to load;
 *   * an unknown path rewritten to anything at all — reinstates the soft 404 this replaces;
 *   * a prefix matched without a segment boundary — a future `/application` page inherits
 *     `/app`'s rule.
 *
 * Each of those is a case below.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { PUBLIC_PAGES, SITEMAP_PAGES } from '../../src/seo/canonical.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FUNCTION_PATH = path.resolve(__dirname, '../../../infra/cloudfront/spa-rewrite-v2.js');
const V1_PATH = path.resolve(__dirname, '../../../infra/cloudfront/spa-rewrite-v1.js');

let handler;
let source;
/** The function's own route tables, read from the artifact rather than re-declared here. */
let tables;

beforeAll(() => {
  source = fs.readFileSync(FUNCTION_PATH, 'utf-8');
  /*
   * The tables come out of the evaluated artifact, NOT out of a regex over its text. An
   * earlier revision scraped `'key': '/value'` lines with a source regex, which silently
   * widened the moment a second map was added to the file -- the drift guard below started
   * comparing PRERENDERED's routes plus CANONICAL_URL_FOR_DOCUMENT's document keys against
   * the sitemap. Reading the bindings means the assertions describe what the function will
   * actually do at the edge.
   */
  // eslint-disable-next-line no-new-func
  tables = new Function(
    `${source}\nreturn { handler, PRERENDERED, CANONICAL_URL_FOR_DOCUMENT, SHELL_PREFIXES,`
    + ` SHELL_DOCUMENT, REDIRECT_APEX, BLOG_ROOT, BLOG_PREFIX, SLUG_PATTERN,`
    + ` blogDocumentFor, blogCanonicalFor };`,
  )();
  handler = tables.handler;
});

/** A viewer-request event, shaped as CloudFront delivers it. */
function request(uri, host = 'www.vyomquant.in') {
  return { request: { uri, headers: { host: { value: host } } } };
}

/** The URI the origin would be asked for, or the whole response for a redirect. */
function route(uri, host) {
  return handler(request(uri, host));
}

function resolvedUri(uri, host) {
  const result = route(uri, host);
  return result.uri !== undefined ? result.uri : null;
}

/* ─────────────────────────────────────────────────────────────────────────────
 * Assets — must be untouched, and checked first because everything depends on them
 * ──────────────────────────────────────────────────────────────────────────── */

describe('assets pass through unchanged', () => {
  const assets = [
    '/assets/index-D_aJ0Ir-.js',
    '/assets/index-abc123.css',
    '/robots.txt',
    '/sitemap.xml',
    '/release.json',
    '/vq-favicon.svg',
    '/theme-boot.js',
    // `/404.html` is an asset, not a duplicate: it is the CustomErrorResponses target and
    // has no clean URL, so unlike the prerendered documents it must NOT be redirected.
    '/404.html',
    // NOTE: `/download/index.html` and `/legal/terms/index.html` used to be asserted here as
    // pass-through assets. They are prerendered DOCUMENTS, so they now 301 to the clean URL
    // they back -- see the canonical-redirect block below.
  ];

  for (const asset of assets) {
    it(`${asset} is not rewritten`, () => {
      expect(resolvedUri(asset)).toBe(asset);
    });
  }

  it('maps /index.html to the prerendered homepage, not the shell', () => {
    /*
     * CloudFront applies DefaultRootObject to a request for `/`, so depending on when that
     * happens relative to this function, the URI it sees may already be `/index.html`. That
     * string contains a dot, so without the root branch running FIRST the asset branch would
     * pass it through and the homepage would serve the unprerendered shell -- silently, on
     * the most important page on the site.
     */
    expect(resolvedUri('/index.html')).toBe('/home/index.html');
    expect(resolvedUri('/')).toBe('/home/index.html');
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * Prerendered public documents
 * ──────────────────────────────────────────────────────────────────────────── */

describe('prerendered public routes resolve to their own document', () => {
  const expected = {
    '/': '/home/index.html',
    '/download': '/download/index.html',
    '/marketplace': '/marketplace/index.html',
    '/legal/terms': '/legal/terms/index.html',
    '/legal/privacy': '/legal/privacy/index.html',
    '/legal/risk': '/legal/risk/index.html',
    '/legal/refund': '/legal/refund/index.html',
  };

  for (const [route_, document_] of Object.entries(expected)) {
    it(`${route_} -> ${document_}`, () => {
      expect(resolvedUri(route_)).toBe(document_);
    });
  }

  it('a trailing slash resolves to the same document', () => {
    // '/download/' and '/download' must not become two URLs serving one page; canonical.js
    // collapses the same pair, and the edge has to agree with it.
    expect(resolvedUri('/download/')).toBe('/download/index.html');
    expect(resolvedUri('/legal/terms/')).toBe('/legal/terms/index.html');
  });

  it('RESOLVES every sitemap path to its own document, however it is routed', () => {
    /*
     * THE DRIFT GUARD, AS A STATEMENT ABOUT RESOLUTION RATHER THAN ABOUT MAP KEYS.
     *
     * It used to assert that `PRERENDERED`'s keys equalled the sitemap's paths. That was
     * adequate while every route was enumerated and became WRONG the moment blog routing
     * became a computed prefix rule: a published article resolves correctly through
     * `blogDocumentFor` while never appearing as a map key, so key-equality would fail on a
     * function that works. Asserting resolution covers both mechanisms and is strictly
     * stronger -- key-equality never proved the key pointed anywhere sensible.
     *
     * Each path is driven through the real handler, so this tests the branch order too.
     */
    for (const page of SITEMAP_PAGES) {
      const resolved = resolvedUri(page.path);
      expect(resolved, `${page.path} must resolve to a document`).not.toBeNull();
      expect(resolved, `${page.path} must not fall through to the shell`)
        .not.toBe(tables.SHELL_DOCUMENT);
      expect(resolved, `${page.path} must resolve to an index document`)
        .toMatch(/\/index\.html$/);
      expect(resolved, `${page.path} must not resolve to another page's document`)
        .toBe(page.path === '/' ? '/home/index.html' : `${page.path}/index.html`);
    }
  });

  it('covers exactly the sitemap, no more and no less', () => {
    /*
     * The complement of the resolution test above: the STATIC map must not accumulate
     * entries for routes the sitemap no longer lists, which would point at objects the build
     * no longer produces. Blog paths are excluded because they are served by rule, not by
     * key -- which is what the resolution test covers.
     */
    const sitemapPaths = SITEMAP_PAGES
      .map((page) => page.path)
      .filter((p) => p !== tables.BLOG_ROOT && !p.startsWith(tables.BLOG_PREFIX))
      .sort();
    const prerenderedPaths = Object.keys(tables.PRERENDERED)
      // `/index.html` is an ALIAS for `/`, not an eighth route: CloudFront may hand the
      // function either spelling of the root depending on when DefaultRootObject is
      // applied, so both are mapped. Excluded here so the comparison stays a statement
      // about ROUTES rather than about map keys.
      .filter((p) => p !== '/index.html')
      .sort();

    expect(prerenderedPaths).toEqual(sitemapPaths);

    // And the alias must actually be present, since the root branch depends on it.
    expect(tables.PRERENDERED['/index.html']).toBe('/home/index.html');
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * Blog routing — by RULE, because enumeration does not fit
 *
 * One article costs ~230 bytes across PRERENDERED and CANONICAL_URL_FOR_DOCUMENT, and the
 * function had 324 bytes of headroom against CloudFront's 10,240-byte limit. An enumerated
 * design therefore admitted exactly ONE article. These tests cover the computed rule that
 * replaced it, and in particular the slug pattern, which is the whole security boundary.
 * ──────────────────────────────────────────────────────────────────────────── */

describe('blog routing resolves by rule', () => {
  const slugs = [
    'backtest-overfitting-and-how-to-detect-it',
    'grid-trading',
    'rsi2',
    'a',
    'walk-forward-validation-2026',
  ];

  for (const slug of slugs) {
    it(`/blog/${slug} -> /blog/${slug}/index.html`, () => {
      expect(resolvedUri(`/blog/${slug}`)).toBe(`/blog/${slug}/index.html`);
    });
  }

  it('scales without a map entry per article', () => {
    // The property the rule exists for: no article appears as a key in either map, yet all
    // of them resolve. This is what makes an archive of any size publishable at all.
    for (const slug of slugs) {
      expect(Object.keys(tables.PRERENDERED)).not.toContain(`/blog/${slug}`);
      expect(resolvedUri(`/blog/${slug}`)).toBe(`/blog/${slug}/index.html`);
    }
  });

  it('serves the blog index from its own document', () => {
    expect(resolvedUri('/blog')).toBe('/blog/index.html');
  });

  it('normalises a trailing slash to the same document', () => {
    expect(resolvedUri('/blog/')).toBe('/blog/index.html');
    expect(resolvedUri('/blog/grid-trading/')).toBe('/blog/grid-trading/index.html');
  });

  it('redirects an article document to its clean URL', () => {
    const result = route('/blog/grid-trading/index.html');
    expect(result.statusCode).toBe(301);
    expect(result.headers.location.value).toBe('https://www.vyomquant.in/blog/grid-trading');
  });

  it('redirects the blog index document to /blog', () => {
    const result = route('/blog/index.html');
    expect(result.statusCode).toBe(301);
    expect(result.headers.location.value).toBe('https://www.vyomquant.in/blog');
  });

  it('round-trips every slug: the redirect target resolves back to the document', () => {
    // The no-loop proof for the computed branch, matching the one for the static map.
    for (const slug of slugs) {
      const document_ = `/blog/${slug}/index.html`;
      const redirect = route(document_);
      expect(redirect.statusCode).toBe(301);
      const clean = redirect.headers.location.value.replace('https://www.vyomquant.in', '');
      const followed = route(clean);
      expect(followed.statusCode, `${clean} must not redirect again`).toBeUndefined();
      expect(followed.uri).toBe(document_);
    }
  });
});

describe('blog routing rejects everything it should', () => {
  /*
   * ADVERSARIAL PATHS. None of these may become a blog document. Anything that is not a valid
   * slug falls through to the unknown branch, where the URI is passed through unchanged so
   * the origin misses and CustomErrorResponses produce a real 404 -- it is never guessed at
   * and never silently mapped to a different article.
   */
  const rejected = [
    ['parent traversal', '/blog/../secrets'],
    ['current directory', '/blog/./x'],
    ['bare dots', '/blog/..'],
    ['nested path', '/blog/2026/grid-trading'],
    ['nested index', '/blog/a/b/index.html'],
    ['uppercase', '/blog/Grid-Trading'],
    ['underscore', '/blog/grid_trading'],
    ['space', '/blog/grid trading'],
    ['leading hyphen', '/blog/-grid'],
    ['trailing hyphen', '/blog/grid-'],
    ['double hyphen', '/blog/grid--trading'],
    ['percent encoding', '/blog/%2e%2e%2fsecrets'],
    ['null byte', '/blog/grid\u0000trading'],
    ['query-like', '/blog/grid?x=1'],
    ['prefix collision', '/bloggy'],
    ['prefix collision with path', '/blogger/post'],
  ];

  for (const [label, uri] of rejected) {
    it(`rejects ${label}: ${JSON.stringify(uri)}`, () => {
      expect(tables.blogDocumentFor(uri)).toBeNull();
    });
  }

  it('never maps a rejected path into the blog namespace', () => {
    for (const [, uri] of rejected) {
      const result = route(uri);
      if (result.statusCode !== undefined) continue; // a redirect is not a blog document
      expect(result.uri, `${uri} must not resolve inside /blog/`)
        .not.toMatch(/^\/blog\/[a-z0-9-]+\/index\.html$/);
    }
  });

  it('leaves a genuinely unknown blog path unchanged so the origin can 404', () => {
    // Passed through, NOT rewritten to /404.html -- a viewer-request function cannot set a
    // status, so rewriting would serve the 404 page with a 200.
    expect(resolvedUri('/blog/2026/grid-trading')).toBe('/blog/2026/grid-trading');
  });
});

describe('the edge slug pattern matches the build-time one', () => {
  it('accepts and rejects exactly what src/lib/blog/schema.js does', () => {
    /*
     * A slug the build accepts but the edge rejects is an article that 404s in production; a
     * slug the edge accepts but the build rejects is a URL pointing at an object that was
     * never generated. Both patterns are declared independently -- a CloudFront Function
     * cannot import anything -- so their agreement is asserted rather than assumed.
     */
    const edge = tables.SLUG_PATTERN;
    const build = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
    const cases = [
      'a', 'grid-trading', 'rsi2', 'walk-forward-validation-2026', 'x-y-z',
      '', '-x', 'x-', 'x--y', 'X', 'x_y', 'x y', 'x.y', 'x/y', '..', '%2e',
    ];
    for (const candidate of cases) {
      expect(edge.test(candidate), `edge disagrees with build on ${JSON.stringify(candidate)}`)
        .toBe(build.test(candidate));
    }
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * Canonical redirects — retiring the reachable `.html` duplicates
 *
 * The prerendered documents answer 200 at their own S3 key in production today: v1 only
 * rewrites URIs WITHOUT a dot, so `/home/index.html` passes it, reaches S3, finds a real
 * object and returns the page. (Predicted to 403 before the b9a39f65 deploy; verified
 * against production afterwards, where it returned 200.) They are harmless orphans --
 * each self-canonicalises to its clean URL, nothing links to them, no sitemap entry names
 * them -- but they are duplicates of the seven pages this work exists to get indexed, and
 * a single hop retires them.
 * ──────────────────────────────────────────────────────────────────────────── */

describe('a prerendered document redirects to the clean URL it backs', () => {
  const expected = {
    '/home/index.html': 'https://www.vyomquant.in/',
    '/download/index.html': 'https://www.vyomquant.in/download',
    '/marketplace/index.html': 'https://www.vyomquant.in/marketplace',
    '/legal/terms/index.html': 'https://www.vyomquant.in/legal/terms',
    '/legal/privacy/index.html': 'https://www.vyomquant.in/legal/privacy',
    '/legal/risk/index.html': 'https://www.vyomquant.in/legal/risk',
    '/legal/refund/index.html': 'https://www.vyomquant.in/legal/refund',
  };

  for (const [document_, location] of Object.entries(expected)) {
    it(`${document_} -> 301 ${location}`, () => {
      const result = route(document_);
      expect(result.statusCode).toBe(301);
      expect(result.headers.location.value).toBe(location);
      // A response, not a mutated request: if this still carried a `uri` the function would
      // be rewriting rather than redirecting and the duplicate would still be served.
      expect(result.uri).toBeUndefined();
    });
  }

  it('redirects permanently and lets the hop be cached', () => {
    const result = route('/download/index.html');
    expect(result.statusDescription).toBe('Moved Permanently');
    expect(result.headers['cache-control'].value).toBe('max-age=3600');
  });

  it('sends an absolute URL, so one hop fixes the hostname too', () => {
    /*
     * app.vyomquant.in is an alias on this distribution. A bare-path Location would keep the
     * visitor on that hostname and need a second hop to consolidate; an absolute URL lands
     * them on the canonical host directly. This is independent of REDIRECT_APEX, which
     * solves a different problem and is still off.
     */
    const result = route('/download/index.html', 'app.vyomquant.in');
    expect(result.headers.location.value).toBe('https://www.vyomquant.in/download');
    expect(tables.REDIRECT_APEX).toBe(false);
  });

  it('never redirects either spelling of the root, because that is the loop', () => {
    /*
     * THE ONE WAY THIS BRANCH COULD TAKE THE SITE DOWN. CloudFront applies DefaultRootObject
     * to `/`, so the function may be handed `/index.html` for a request to `/`. Redirecting
     * `/index.html` to `/` would then bounce `/` to `/` forever -- on the homepage. Both
     * spellings are rewritten by branch 1 instead, which the client never sees.
     */
    for (const rootSpelling of ['/', '/index.html']) {
      const result = route(rootSpelling);
      expect(result.statusCode).toBeUndefined();
      expect(result.uri).toBe('/home/index.html');
    }
    expect(tables.CANONICAL_URL_FOR_DOCUMENT['/index.html']).toBeUndefined();
  });

  it('never redirects the 404 document, which has no clean URL', () => {
    const result = route('/404.html');
    expect(result.statusCode).toBeUndefined();
    expect(result.uri).toBe('/404.html');
  });

  it('every redirect lands on a route that resolves back to the same document', () => {
    /*
     * The round trip is the real no-loop proof, and it is stronger than asserting the
     * Location string: it follows the hop through the function a second time and insists the
     * destination is a REWRITE to the document we started from. If a target were ever itself
     * redirected, this fails instead of shipping an infinite bounce.
     */
    for (const [document_, location] of Object.entries(tables.CANONICAL_URL_FOR_DOCUMENT)) {
      const followed = route(location);
      expect(followed.statusCode, `${document_} -> ${location} must not redirect again`)
        .toBeUndefined();
      expect(followed.uri, `${location} must resolve back to ${document_}`).toBe(document_);
    }
  });

  it('covers exactly the prerendered documents, no more and no less', () => {
    /*
     * The second drift guard. A route added to PRERENDERED without a redirect entry leaves a
     * new reachable duplicate behind; an entry here with no matching document points a 301
     * at a page that does not exist.
     */
    const documents = Object.values(tables.PRERENDERED);
    const redirected = Object.keys(tables.CANONICAL_URL_FOR_DOCUMENT);
    expect(redirected.sort()).toEqual([...new Set(documents)].sort());

    // And each one points back at a path the function actually serves.
    for (const cleanUrl of Object.values(tables.CANONICAL_URL_FOR_DOCUMENT)) {
      expect(Object.keys(tables.PRERENDERED)).toContain(cleanUrl);
    }
  });

  it('leaves a near-miss alone rather than guessing', () => {
    // Exact match only. A trailing slash or a wrong case is not a document this function
    // knows about, so it passes through and the origin decides -- which ends in a real 404.
    for (const uri of ['/download/index.html/', '/Download/index.html', '/download/index.htm']) {
      const result = route(uri);
      expect(result.statusCode).toBeUndefined();
      expect(result.uri).toBe(uri);
    }
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * Application routes — the ones that must keep rendering client-side
 * ──────────────────────────────────────────────────────────────────────────── */

describe('application routes still render from the shell', () => {
  const shellRoutes = [
    '/app',
    '/app/dashboard',
    '/app/strategies',
    '/app/strategies/abc-123-uuid',
    '/app/builder',
    '/app/backtest',
    '/app/paper-trading',
    '/app/live-trading',
    '/app/exchange',
    '/app/billing',
    '/app/profile',
    '/app/trades',
    '/app/signal-trace/sig-1',
    '/app/2fa',
    '/admin/waitlist',
    '/admin/marketplace',
    '/admin/payouts',
    '/signin',
    '/signup',
    '/reset-password',
    '/2fa',
    '/wizard',
    '/legal',
  ];

  for (const route_ of shellRoutes) {
    it(`${route_} -> /index.html`, () => {
      expect(resolvedUri(route_)).toBe('/index.html');
    });
  }

  it('every private prefix robots.txt disallows is a shell route, not a 404', () => {
    // Deindexed is not the same as broken. These must keep working for signed-in users.
    for (const prefix of ['/app', '/admin', '/reset-password', '/2fa', '/wizard']) {
      expect(resolvedUri(prefix)).toBe('/index.html');
      expect(resolvedUri(`${prefix}/anything/deeper`)).toBe('/index.html');
    }
  });

  it('application routes get the untouched shell, which is what keeps v1 safe', () => {
    /*
     * THE SAFETY PROPERTY, as an assertion. The prerendered homepage lives at
     * /home/index.html, NOT at /index.html, so the shell every application route resolves to
     * is the file `vite build` produced and nothing has overwritten. That is what lets the
     * prerendered objects be uploaded while v1 is still published: under v1 every
     * extensionless path lands on this same untouched shell, so production behaviour does
     * not change until the function does.
     */
    for (const route_ of ['/app/dashboard', '/signin', '/wizard', '/admin/payouts']) {
      expect(resolvedUri(route_)).toBe('/index.html');
      expect(resolvedUri(route_)).not.toBe('/home/index.html');
    }
  });

  it('every public page in the route table is routed somewhere real', () => {
    // /signin and /signup are indexable but not prerendered, so they belong to the shell.
    for (const page of PUBLIC_PAGES) {
      const uri = resolvedUri(page.path);
      expect(uri, `${page.path} resolved to null`).not.toBeNull();
      expect(uri.endsWith('.html'), `${page.path} -> ${uri}`).toBe(true);
    }
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * Unknown paths — the whole point of the change
 * ──────────────────────────────────────────────────────────────────────────── */

describe('unknown paths are left alone so the origin can 404', () => {
  const unknown = [
    '/nonexistent-xyz',
    // `/blog` WAS here and has been removed, because it is no longer unknown: the blog index
    // now resolves to `/blog/index.html` through the prefix rule. The expectation changed
    // because the system changed, not to make a failing test pass -- the blog block above
    // asserts the new behaviour positively, and `/bloggy` keeps proving the prefix matches on
    // a segment boundary rather than a bare startsWith.
    '/bloggy',
    '/pricing',
    '/about-us',
    '/legacy/path/that/never/existed',
    '/APP/dashboard',
  ];

  for (const uri of unknown) {
    it(`${uri} is not rewritten`, () => {
      expect(resolvedUri(uri)).toBe(uri);
    });
  }

  it('never rewrites an unknown path to the 404 document', () => {
    /*
     * A viewer-request function cannot set a response status, so rewriting to /404.html
     * would serve the 404 page with a 200 — the soft 404 this change exists to remove,
     * wearing a nicer page. The honest 404 comes from CustomErrorResponses instead.
     */
    for (const uri of unknown) {
      expect(resolvedUri(uri)).not.toBe('/404.html');
      expect(resolvedUri(uri)).not.toBe('/index.html');
      
    }
  });

  it('matches shell prefixes on a segment boundary only', () => {
    // A bare startsWith('/app') would swallow these and route a public page to the shell.
    expect(resolvedUri('/application')).toBe('/application');
    expect(resolvedUri('/apple')).toBe('/apple');
    expect(resolvedUri('/administrator')).toBe('/administrator');
    expect(resolvedUri('/signinx')).toBe('/signinx');
    expect(resolvedUri('/legalese')).toBe('/legalese');
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * Host handling
 * ──────────────────────────────────────────────────────────────────────────── */

describe('host handling', () => {
  it('does not redirect the apex while REDIRECT_APEX is off', () => {
    /*
     * The apex resolves to GoDaddy's forwarding IPs today and GoDaddy already 301s to www,
     * so CloudFront never sees an apex request. Enabling the redirect before DNS moves
     * means two redirects can chase each other. This asserts the flag ships OFF.
     */
    expect(source).toMatch(/var REDIRECT_APEX = false;/);

    const result = route('/download', 'vyomquant.in');
    expect(result.statusCode).toBeUndefined();
    expect(result.uri).toBe('/download/index.html');
  });

  it('serves app.vyomquant.in identically, without redirecting it', () => {
    // app may be used operationally to reach the authenticated product. Breaking it to win
    // a duplicate-content point is the wrong trade; the canonical tags already consolidate.
    expect(resolvedUri('/app/dashboard', 'app.vyomquant.in')).toBe('/index.html');
    expect(resolvedUri('/download', 'app.vyomquant.in')).toBe('/download/index.html');
  });

  it('does not depend on a host header being present', () => {
    // CloudFront always sends one, but a function that throws on a missing header fails
    // closed for every request on the distribution.
    expect(() => handler({ request: { uri: '/download', headers: {} } })).not.toThrow();
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * The artifact itself
 * ──────────────────────────────────────────────────────────────────────────── */

describe('the deployable artifact', () => {
  it('exposes a handler and nothing the runtime would reject', () => {
    expect(typeof handler).toBe('function');
    // cloudfront-js-2.0 is not a module runtime.
    expect(source).not.toMatch(/\bexport\s/);
    expect(source).not.toMatch(/module\.exports/);
    expect(source).not.toMatch(/\brequire\(/);
  });

  it('keeps v1 on disk for rollback, unmodified', () => {
    const v1 = fs.readFileSync(V1_PATH, 'utf-8');
    // The live function's body, exactly as `get-function` returned it.
    expect(v1).toMatch(/function handler\(event\) \{/);
    expect(v1).toMatch(/request\.uri = '\/index\.html';/);
    expect(v1).toMatch(/if \(uri\.indexOf\('\.'\) !== -1\) \{/);
  });

  it('is small enough for the CloudFront Functions size limit', () => {
    // CloudFront Functions cap at 10 KB of code. Comments count.
    expect(Buffer.byteLength(source, 'utf-8')).toBeLessThan(10 * 1024);
  });
});
