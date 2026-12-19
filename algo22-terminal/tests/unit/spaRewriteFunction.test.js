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
    + ` BLOG_PRERENDERED, isBlogRoute, blogDocumentFor, blogCanonicalFor };`,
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

/* ─────────────────────────────────────────────────────────────────────────────
 * The publication guard — why blog documents are NOT routed yet
 *
 * `scripts/prerender.mjs` iterates `SITEMAP_PAGES`, and `/blog` is deliberately absent from
 * it: there are no published articles, and advertising an empty publication is the
 * thin-content pattern the brief forbids. So `dist/blog/index.html` is never built.
 *
 * Routing `/blog` to that key would make S3 miss, `CustomErrorResponses` answer 404, and a
 * route that WORKS TODAY would break — under v1, `/blog` reaches the shell and React renders
 * the blog home. That is rule 3 in the function's header: a mapped route must already exist
 * in the bucket. `BLOG_PRERENDERED` is what keeps v2 publishable before the blog has content.
 * ──────────────────────────────────────────────────────────────────────────── */

describe('blog documents are not routed until they exist', () => {
  it('BLOG_PRERENDERED is off', () => {
    expect(tables.BLOG_PRERENDERED).toBe(false);
  });

  it('/blog renders from the shell, exactly as v1 serves it today', () => {
    // NOT `/blog/index.html`. That object is not produced, so routing to it would turn a
    // working route into a 404 the moment this function is published.
    expect(resolvedUri('/blog')).toBe(tables.SHELL_DOCUMENT);
  });

  it('every blog path renders from the shell while the guard is off', () => {
    for (const uri of ['/blog', '/blog/', '/blog/grid-trading', '/blog/category/backtesting']) {
      expect(resolvedUri(uri), `${uri} must reach the shell`).toBe(tables.SHELL_DOCUMENT);
    }
  });

  it('an invalid slug also reaches the shell, which renders the app not-found view', () => {
    // Same answer v1 gives today. The app owns the not-found experience, so there is one of
    // them rather than an edge 404 for some blog URLs and a React view for others.
    expect(resolvedUri('/blog/Grid-Trading')).toBe(tables.SHELL_DOCUMENT);
  });

  it('no blog document key redirects while the guard is off', () => {
    // The canonical redirect is the inverse of the document rule, so it has to be gated with
    // it: redirecting /blog/x/index.html to /blog/x would send visitors to a clean URL that
    // only the shell can answer, which is fine, but doing it for a document that does not
    // exist advertises an article that was never built.
    expect(route('/blog/grid-trading/index.html').statusCode).toBeUndefined();
    expect(tables.blogCanonicalFor('/blog/grid-trading/index.html')).toBeNull();
  });

  it('still does not treat /bloggy as the blog', () => {
    // The segment-boundary hazard restated for the blog prefix: `/bloggy` must not be
    // mistaken for `/blog/`. It reaches the branded 404 like any other unknown navigation,
    // and crucially NOT the shell, which is where a real blog route would go.
    expect(resolvedUri('/bloggy')).toBe('/404.html');
    expect(resolvedUri('/bloggy')).not.toBe(tables.SHELL_DOCUMENT);
    expect(tables.isBlogRoute('/bloggy')).toBe(false);
  });
});

describe('blog routing resolves by rule once the guard is lifted', () => {
  /*
   * These drive `blogDocumentFor` and `blogCanonicalFor` DIRECTLY rather than through the
   * handler, because the handler is gated. The prefix rule itself is what BLOG-02 added and
   * is what will carry the archive the day `BLOG_PRERENDERED` flips, so it stays tested —
   * a rule that is only exercised after a flag flip is a rule nobody has tested.
   */
  const slugs = [
    'backtest-overfitting-and-how-to-detect-it',
    'grid-trading',
    'rsi2',
    'a',
    'walk-forward-validation-2026',
  ];

  /** The function source with the guard forced on, so the rule can be exercised. */
  let live;
  beforeAll(() => {
    live = new Function(
      `${source.replace('var BLOG_PRERENDERED = false;', 'var BLOG_PRERENDERED = true;')}`
      + '\nreturn { handler, blogDocumentFor, blogCanonicalFor, SHELL_DOCUMENT };',
    )();
  });

  for (const slug of slugs) {
    it(`/blog/${slug} -> /blog/${slug}/index.html`, () => {
      expect(live.blogDocumentFor(`/blog/${slug}`)).toBe(`/blog/${slug}/index.html`);
    });
  }

  it('maps the blog index to its own document', () => {
    expect(live.blogDocumentFor('/blog')).toBe('/blog/index.html');
  });

  it('round-trips every slug through the canonical inverse', () => {
    for (const slug of slugs) {
      const document_ = `/blog/${slug}/index.html`;
      expect(live.blogCanonicalFor(document_)).toBe(`/blog/${slug}`);
      expect(live.blogDocumentFor(`/blog/${slug}`)).toBe(document_);
    }
  });

  it('resolves through the handler once the guard is on', () => {
    const result = live.handler({ request: { uri: '/blog/grid-trading', headers: {} } });
    expect(result.uri).toBe('/blog/grid-trading/index.html');
  });
});

/*
 * The handler-driven copies of these cases lived here and have been REMOVED, not
 * weakened. They asserted that `/blog/<slug>` resolves to its document through
 * `handler()`, which is now gated behind `BLOG_PRERENDERED`; with the guard off they
 * asserted the opposite of the intended behaviour. The rule they covered is still
 * tested, against the same slugs, in "blog routing resolves by rule once the guard is
 * lifted" above -- which forces the flag on and drives the rule directly, so the archive
 * the flag will one day carry is exercised rather than taken on trust.
 */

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

  it('sends an unknown blog path to the shell while the guard is off', () => {
    /*
     * CHANGED WITH THE PUBLICATION GUARD, and the new answer is the better one.
     *
     * This asserted the URI passed through unchanged so the origin would miss and
     * `CustomErrorResponses` would answer 404. That was right when the blog branch was
     * always on. With `BLOG_PRERENDERED` off, `isBlogRoute()` matches everything under
     * `/blog/`, so a nested or malformed slug reaches the shell and the React app renders
     * its own not-found view — which is exactly what v1 serves today, and means the site has
     * ONE not-found experience rather than an edge 404 for some blog URLs and an in-app view
     * for others.
     *
     * When the guard is lifted this reverts: `blogDocumentFor` returns null for an invalid
     * slug, nothing else claims it, and branch 9 passes it through for a real 404. That
     * version is asserted in "blog routing rejects everything it should" against
     * `blogDocumentFor` directly, so both behaviours stay covered.
     */
    expect(resolvedUri('/blog/2026/grid-trading')).toBe(tables.SHELL_DOCUMENT);
    // The rule still refuses to manufacture a document for it, guard or no guard.
    expect(tables.blogDocumentFor('/blog/2026/grid-trading')).toBeNull();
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

/* ─────────────────────────────────────────────────────────────────────────────
 * The interim soft-404's blast radius
 *
 * Rewriting unknown navigation to an HTML document is only safe if it CANNOT catch anything
 * that is not navigation. These are the cases that would turn a 403 into a confusing MIME
 * error or, worse, corrupt an API response.
 * ──────────────────────────────────────────────────────────────────────────── */

describe('the 404 rewrite cannot catch anything that is not navigation', () => {
  it.each([
    ['javascript', '/assets/missing-chunk-a1b2c3.js'],
    ['javascript at root', '/missing.js'],
    ['stylesheet', '/assets/missing-styles.css'],
    ['source map', '/assets/index-abc.js.map'],
    ['png', '/assets/branding/missing.png'],
    ['webp', '/assets/branding/missing.webp'],
    ['svg', '/missing-icon.svg'],
    ['font', '/assets/fonts/missing.woff2'],
    ['ico', '/favicon.ico'],
    ['json', '/missing-data.json'],
    ['xml', '/missing-feed.xml'],
  ])('a missing %s asset is passed through, not turned into HTML', (_label, uri) => {
    /*
     * A missing script answered with an HTML body is strictly worse than a missing script
     * answered with an error: the browser parses the document as JavaScript and reports a
     * syntax error at line 1, which hides the real cause. Branch 3 returns for any dotted URI
     * before branch 9 can see it, so this is structural -- but it is the single property most
     * worth pinning, because widening branch 3 would break it silently.
     */
    expect(resolvedUri(uri)).toBe(uri);
    expect(resolvedUri(uri)).not.toBe('/404.html');
  });

  it('API paths are protected by the ASSOCIATION, not by this function', () => {
    /*
     * A CORRECTION WORTH STATING, BECAUSE THE FIRST VERSION OF THIS TEST ASSERTED A SAFETY
     * PROPERTY THAT DOES NOT EXIST HERE.
     *
     * `/api/billing/currency` has no dot, so if this function ever ran for it, branch 9 would
     * rewrite it to `/404.html`. That is demonstrated below rather than hidden, because
     * pretending otherwise would be the dangerous kind of green test.
     *
     * What actually keeps the API safe is the DISTRIBUTION: `/api/*`, `/auth/v1/*`,
     * `/rest/v1/*`, `/storage/v1/*`, `/graphql/v1*`, `/ws/*`, `/health*`, `/metrics*` and
     * `/openapi.json` each have their own cache behaviour pointing at the ALB, and
     * `get-distribution-config` reports FunctionAssociations Quantity 0 for every one of
     * them. The function is attached to DefaultCacheBehavior alone, so it never executes for
     * those paths.
     *
     * The consequence to remember: ATTACHING THIS FUNCTION TO A WIDER BEHAVIOUR WOULD TURN
     * API RESPONSES INTO HTML. That is a distribution-level mistake this file cannot prevent,
     * so it is written down where someone changing the association will read it.
     */
    expect(resolvedUri('/api/billing/currency')).toBe('/404.html');

    // The one API path this function would leave alone on its own merits: it has a dot, so
    // branch 3 returns it before branch 9 is reached.
    expect(resolvedUri('/openapi.json')).toBe('/openapi.json');
  });

  it('a traversal or encoded path is never turned into a blog document', () => {
    /*
     * The property that matters is that none of these becomes a `/blog/<slug>/index.html`
     * key. Where they land otherwise is unremarkable: a dotted one passes through, a dotless
     * one under `/blog/` reaches the shell (the guard treats the whole subtree as
     * client-rendered) and the app renders not-found, and anything else gets the branded 404.
     * Asserting a single destination for all of them would be asserting an accident.
     */
    for (const uri of ['/../etc/passwd', '/%2e%2e%2fsecrets', '/blog/%2e%2e%2fsecrets',
      '/..%2f..%2fetc', '/blog/../../app/dashboard']) {
      expect(resolvedUri(uri), `${uri} must not become a blog document`)
        .not.toMatch(/^\/blog\/[a-z0-9-]+\/index\.html$/);
      expect(tables.blogDocumentFor(uri), `${uri} must not resolve as a blog slug`).toBeNull();
    }
  });

  it('is decided by path alone, so the query string cannot change routing', () => {
    /*
     * CloudFront exposes the query separately from `request.uri`, so a query cannot reach the
     * branching at all. Pinned because a future edit that starts reading `request.querystring`
     * would make routing depend on it, and cache keys are configured per behaviour rather than
     * per branch -- two URLs differing only by query would then share one cached document.
     */
    const withQuery = { request: { uri: '/nonexistent-xyz', querystring: 'utm_source=x', headers: {} } };
    expect(handler(withQuery).uri).toBe('/404.html');
    const knownWithQuery = { request: { uri: '/download', querystring: 'ref=abc', headers: {} } };
    expect(handler(knownWithQuery).uri).toBe('/download/index.html');
  });

  it('is method independent, so HEAD resolves exactly as GET', () => {
    // The function never reads `request.method`. A HEAD that resolved differently from its GET
    // would give a link checker a different answer from a browser.
    for (const uri of ['/nonexistent-xyz', '/download', '/blog', '/assets/missing.js']) {
      const get = handler({ request: { uri, method: 'GET', headers: {} } });
      const head = handler({ request: { uri, method: 'HEAD', headers: {} } });
      expect(head.uri ?? head.statusCode).toBe(get.uri ?? get.statusCode);
    }
  });

  it('normalises a trailing slash before deciding, including for unknown paths', () => {
    expect(resolvedUri('/download/')).toBe('/download/index.html');
    expect(resolvedUri('/nonexistent-xyz/')).toBe('/404.html');
    expect(resolvedUri('/blog/')).toBe(tables.SHELL_DOCUMENT);
  });
});

describe('unknown navigation gets the branded 404 document', () => {
  /*
   * THIS BLOCK'S EXPECTATION INVERTED, AND THE REASON IS WORTH READING.
   *
   * It previously asserted that unknown paths pass through UNCHANGED so the origin would miss
   * and `CustomErrorResponses` would answer with a real 404. That plan is dead, killed by
   * measurement rather than preference: `CustomErrorResponses` exists only at
   * `DistributionConfig` level -- the live `/api/*` cache behaviour has no such field -- so a
   * mapping applies to EVERY behaviour, including the ALB. Eleven backend files return HTTP
   * 403 (`core/dependencies.py`, `subscription_dependencies.py`, `subscription_middleware.py`,
   * `routers/copilot.py` and others), so a global `403 -> /404.html` would turn every
   * subscription-gate and authorisation refusal into an HTML 404 page.
   *
   * Passing through instead leaves the visitor S3's raw `AccessDenied` XML, measured on
   * production at `/nonexistent-asset-xyz.js`. That is worse for a human than today's shell.
   *
   * So the interim answer is the branded document with a 200 -- AN ADMITTED SOFT 404, not a
   * real one. `docs/cloudfront-404-architecture.md` specifies the viewer-response follow-up
   * that fixes the status without touching the ALB.
   */
  const unknownNavigation = [
    '/nonexistent-xyz',
    '/bloggy',
    '/pricing',
    '/about-us',
    '/legacy/path/that/never/existed',
    '/APP/dashboard',
  ];

  for (const uri of unknownNavigation) {
    it(`${uri} serves the branded 404`, () => {
      expect(resolvedUri(uri)).toBe('/404.html');
    });
  }

  it('does not send unknown navigation to the SPA shell', () => {
    // The shell would render the app's own not-found view -- the v1 behaviour. The branded
    // document is prerendered from that same route, so the visible result matches without
    // booting the whole application to produce it.
    for (const uri of unknownNavigation) {
      expect(resolvedUri(uri)).not.toBe(tables.SHELL_DOCUMENT);
    }
  });

  it('serves the 404 document directly rather than rewriting it onto itself', () => {
    // It contains a dot, so branch 3 returns it untouched. Without that, a request for the
    // error page would be rewritten to the error page: harmless but circular, and it would
    // mask the object going missing.
    expect(resolvedUri('/404.html')).toBe('/404.html');
  });
  it('matches shell prefixes on a segment boundary only', () => {
    /*
     * A bare `startsWith('/app')` would swallow these and route a public page to the shell.
     * They now resolve to the branded 404 rather than passing through, which is the same
     * statement about PREFIX MATCHING: what matters is that none of them reaches
     * SHELL_DOCUMENT, because that is what a boundary bug would produce.
     */
    for (const uri of ['/application', '/apple', '/administrator', '/signinx', '/legalese']) {
      expect(resolvedUri(uri), `${uri} must not be treated as a shell route`)
        .not.toBe(tables.SHELL_DOCUMENT);
      expect(resolvedUri(uri)).toBe('/404.html');
    }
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


/* ─────────────────────────────────────────────────────────────────────────────
 * SEO-04. Product pages reach the shell instead of the 404.
 *
 * WHY THIS IS SHELL ROUTING AND NOT PRERENDERING. A product page needs its own document to
 * be worth prerendering, and there is no room left in this function for the map that would
 * point at one: a computed resolver plus a BLOG_PRERENDERED-style guard measured 965 bytes
 * against 595 free, and enumerating the eleven proposed pages costs 641. So these routes
 * join the shell list, which is what blog routes do while their own guard is off -- the
 * page is reachable the day its React route merges, Google renders it, and a prerendered
 * document can be introduced later once space is reclaimed from this file's comments.
 *
 * The alternative was leaving them as unknown navigation, which serves the branded 404 to
 * a page that exists. That is the defect these cases exist to prevent.
 * ──────────────────────────────────────────────────────────────────────────── */

describe('product pages', () => {
  it('serve the shell for a well-formed /features and /integrations slug', () => {
    for (const uri of [
      '/features/backtesting',
      '/features/strategy-builder',
      '/features/paper-trading',
      '/integrations/exchanges',
      '/integrations/tradingview',
    ]) {
      const out = route(uri);
      expect(out.uri, `${uri} did not reach the shell`).toBe('/index.html');
    }
  });

  it('does not mark a product page as not-found', () => {
    // The mark is what spa-404-status promotes to a real 404. A page that exists must not
    // carry it, or the viewer-response function would 404 a working page.
    const out = route('/features/backtesting');
    expect(out.headers['x-vq-notfound']).toBeUndefined();
  });

  it('treats a malformed product path as unknown navigation', () => {
    // Anchored, single lowercase segment. Everything else is genuinely not a page, and
    // getting the branded 404 is the correct answer for it.
    for (const uri of [
      '/features',            // bare prefix, no page
      '/features/',           // no slug
      '/features/Bad_Slug',   // uppercase and underscore
      '/features/a/b',        // two segments
      '/features/%2e%2e',     // encoded traversal
      '/integrations/',
    ]) {
      const out = route(uri);
      expect(out.uri, `${uri} should not have been treated as a page`).toBe('/404.html');
      expect(out.headers['x-vq-notfound'].value).toBe('1');
    }
  });

  it('leaves every existing route exactly as it was', () => {
    // The change is one added condition; this is the guard that it added nothing else.
    expect(resolvedUri('/')).toBe('/home/index.html');
    expect(resolvedUri('/download')).toBe('/download/index.html');
    expect(resolvedUri('/app/dashboard')).toBe('/index.html');
    expect(resolvedUri('/blog')).toBe('/index.html');
    expect(resolvedUri('/nonexistent-xyz')).toBe('/404.html');
    expect(resolvedUri('/assets/missing.js')).toBe('/assets/missing.js');
  });

  it('is still inside the CloudFront size limit, with the headroom recorded', () => {
    // 9,898 bytes with 342 free when this landed. The number is asserted loosely because
    // the point is the limit, not the figure -- but the margin is small enough that the
    // next addition to this file has to check rather than assume.
    const bytes = Buffer.byteLength(source, 'utf-8');
    expect(bytes).toBeLessThan(10 * 1024);
    expect(source).not.toContain('\r');
  });
});
