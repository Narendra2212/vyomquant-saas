/**
 * Canonical domain and technical SEO.
 *
 * WHAT THIS FILE IS FOR
 * =====================
 * Two production defects, both of which were invisible from inside the application and
 * neither of which any existing test could have caught:
 *
 *   1. Every SEO URL named `https://vyomquant.in` -- an apex host whose TLS handshake
 *      FAILS. The canonical, og:url, twitter:url, all nine sitemap entries and robots.txt's
 *      Sitemap line pointed crawlers at an address that cannot be fetched over HTTPS.
 *   2. `index.html`'s single static canonical named the HOMEPAGE, and CloudFront serves
 *      that document for every path -- so `/download`, `/marketplace` and all four
 *      `/legal/*` documents declared themselves duplicates of `/`.
 *
 * The second is the more damaging and the easier to reintroduce, which is why the
 * uniqueness and self-reference cases below are not just host assertions.
 *
 * The sitemap and robots.txt are read FROM DISK and compared against
 * `src/seo/canonical.js`. They are separate artifacts that Vite copies verbatim, so a
 * table-only test would pass while the files served to Google stayed wrong.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  CRAWLERS,
  REFUSED_CRAWLERS,
  assertEveryGroupProtectsPrivatePaths,
  assertNoPublicPageIsBlocked,
  parseRobotsGroups,
} from '../../src/seo/crawlers.js';
import RouteMetadata, {
  applyRouteMetadata,
  resetMetadataDefaultsForTests,
} from '../../src/seo/RouteMetadata.jsx';
import {
  CANONICAL_ORIGIN,
  DEFAULT_SHARE_IMAGE,
  DEFAULT_SHARE_IMAGE_ALT,
  OG_LOCALE,
  PRIVATE_PATH_PREFIXES,
  PUBLIC_PAGES,
  SITEMAP_PAGES,
  SITEMAP_URL,
  canonicalPathFor,
  canonicalUrlFor,
  isPrivatePath,
  normalisePath,
  pageMetaFor,
  shareImageFor,
} from '../../src/seo/canonical.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '../..');
const PUBLIC_DIR = path.resolve(__dirname, '../../public');
const SITEMAP = fs.readFileSync(path.join(PUBLIC_DIR, 'sitemap.xml'), 'utf-8');
const ROBOTS = fs.readFileSync(path.join(PUBLIC_DIR, 'robots.txt'), 'utf-8');
const INDEX_HTML = fs.readFileSync(path.resolve(__dirname, '../../index.html'), 'utf-8');

/** Every `<loc>` in the sitemap, in document order. */
function sitemapLocs() {
  return [...SITEMAP.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
}

function head(selector) {
  return document.head.querySelector(selector);
}

function canonicalHref() {
  const link = head('link[rel="canonical"]');
  return link === null ? null : link.getAttribute('href');
}

function metaContent(selector) {
  const el = head(selector);
  return el === null ? null : el.getAttribute('content');
}

/**
 * A head seeded with index.html's real build-time defaults, so `applyRouteMetadata`
 * captures the same fallbacks it would in the browser.
 */
function seedHead() {
  document.head.innerHTML = `
    <link rel="canonical" href="${CANONICAL_ORIGIN}/" />
    <meta name="title" content="VyomQuant — Build, Backtest &amp; Automate Crypto Trading Strategies" />
    <meta name="description" content="Design systematic crypto trading strategies on a visual canvas." />
    <meta property="og:url" content="${CANONICAL_ORIGIN}/" />
    <meta property="og:title" content="VyomQuant" />
    <meta property="og:description" content="Design systematic crypto trading strategies on a visual canvas." />
    <meta property="twitter:url" content="${CANONICAL_ORIGIN}/" />
    <meta property="twitter:title" content="VyomQuant" />
    <meta property="twitter:description" content="Design systematic crypto trading strategies on a visual canvas." />
  `;
  document.title = 'VyomQuant — Build, Backtest & Automate Crypto Trading Strategies';
}

beforeEach(() => {
  resetMetadataDefaultsForTests();
  seedHead();
});

afterEach(() => {
  document.head.innerHTML = '';
  resetMetadataDefaultsForTests();
});

/* ─────────────────────────────────────────────────────────────────────────────
 * 1 + 8. The canonical host, everywhere
 * ──────────────────────────────────────────────────────────────────────────── */

describe('canonical host', () => {
  it('is the www host that production actually serves', () => {
    expect(CANONICAL_ORIGIN).toBe('https://www.vyomquant.in');
  });

  it('every sitemap URL uses https://www.vyomquant.in', () => {
    const locs = sitemapLocs();
    expect(locs.length).toBeGreaterThan(0);
    for (const loc of locs) {
      expect(loc.startsWith(`${CANONICAL_ORIGIN}/`)).toBe(true);
    }
  });

  it('robots.txt points at the sitemap on the canonical host', () => {
    const match = ROBOTS.match(/^Sitemap:\s*(\S+)\s*$/m);
    expect(match).not.toBeNull();
    expect(match[1]).toBe(SITEMAP_URL);
    expect(match[1]).toBe('https://www.vyomquant.in/sitemap.xml');
  });

  it('index.html declares the canonical, og:url and twitter:url on the www host', () => {
    const canonical = INDEX_HTML.match(/<link rel="canonical" href="([^"]+)"/);
    const og = INDEX_HTML.match(/<meta property="og:url" content="([^"]+)"/);
    const tw = INDEX_HTML.match(/<meta property="twitter:url" content="([^"]+)"/);

    expect(canonical[1]).toBe(`${CANONICAL_ORIGIN}/`);
    expect(og[1]).toBe(`${CANONICAL_ORIGIN}/`);
    expect(tw[1]).toBe(`${CANONICAL_ORIGIN}/`);
  });

  it('no apex-host URL survives anywhere in the SEO configuration', () => {
    /*
     * THE REGRESSION GUARD, and the reason it is a negative assertion rather than a
     * positive one: the apex is not merely non-preferred, it is UNREACHABLE over TLS. A
     * single `https://vyomquant.in` that creeps back into any of these three artifacts
     * points a crawler at a dead address, and nothing in the running app would reveal it.
     *
     * The pattern deliberately requires a host boundary after `.in`, so it matches
     * `https://vyomquant.in/...` and bare `https://vyomquant.in` without matching
     * `https://www.vyomquant.in` or `https://app.vyomquant.in`.
     */
    const apex = /https:\/\/vyomquant\.in(?=["'/\s<]|$)/g;

    expect(SITEMAP.match(apex)).toBeNull();
    // robots.txt and index.html both discuss the apex in prose, so the assertion is scoped
    // to the lines that are instructions rather than commentary.
    const robotsSitemapLine = ROBOTS.split('\n').filter((l) => l.startsWith('Sitemap:')).join('\n');
    expect(robotsSitemapLine.match(apex)).toBeNull();

    const seoTags = [
      ...INDEX_HTML.matchAll(/<link rel="canonical"[^>]*>/g),
      ...INDEX_HTML.matchAll(/<meta property="(?:og|twitter):url"[^>]*>/g),
      ...INDEX_HTML.matchAll(/"url":\s*"[^"]*"/g),
    ].map((m) => m[0]).join('\n');
    expect(seoTags.match(apex)).toBeNull();
  });

  it('structured data names the canonical host', () => {
    const ld = INDEX_HTML.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    expect(ld).not.toBeNull();
    const parsed = JSON.parse(ld[1]);
    expect(parsed.url).toBe(`${CANONICAL_ORIGIN}/`);
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * 2. Sitemap validity and contents
 * ──────────────────────────────────────────────────────────────────────────── */

describe('sitemap.xml', () => {
  it('is well-formed XML with a urlset root', () => {
    // jsdom's DOMParser reports XML errors as a <parsererror> element rather than throwing.
    const doc = new DOMParser().parseFromString(SITEMAP, 'application/xml');
    expect(doc.querySelector('parsererror')).toBeNull();
    expect(doc.documentElement.nodeName).toBe('urlset');
    expect(doc.documentElement.getAttribute('xmlns')).toBe(
      'http://www.sitemaps.org/schemas/sitemap/0.9',
    );
  });

  it('matches SITEMAP_PAGES exactly, in order', () => {
    expect(sitemapLocs()).toEqual(SITEMAP_PAGES.map((p) => p.url));
  });

  it('every entry carries a changefreq and a priority', () => {
    const doc = new DOMParser().parseFromString(SITEMAP, 'application/xml');
    const urls = [...doc.querySelectorAll('url')];
    expect(urls.length).toBe(SITEMAP_PAGES.length);
    for (const url of urls) {
      expect(url.querySelector('loc')).not.toBeNull();
      expect(url.querySelector('changefreq').textContent).toMatch(
        /^(always|hourly|daily|weekly|monthly|yearly|never)$/,
      );
      const priority = Number(url.querySelector('priority').textContent);
      expect(priority).toBeGreaterThanOrEqual(0);
      expect(priority).toBeLessThanOrEqual(1);
    }
  });

  it('contains no duplicate URLs', () => {
    const locs = sitemapLocs();
    expect(new Set(locs).size).toBe(locs.length);
  });

  it('excludes authentication pages', () => {
    // /signin and /signup were in the sitemap before this change. They stay indexable and
    // crawlable; they are simply not advertised as pages worth ranking.
    const locs = sitemapLocs();
    expect(locs).not.toContain(`${CANONICAL_ORIGIN}/signin`);
    expect(locs).not.toContain(`${CANONICAL_ORIGIN}/signup`);
  });

  it('excludes every private area, including per-user strategy pages', () => {
    const locs = sitemapLocs().join('\n');
    for (const prefix of PRIVATE_PATH_PREFIXES) {
      expect(locs).not.toContain(`${CANONICAL_ORIGIN}${prefix}`);
    }
    expect(locs).not.toMatch(/\/app\/strategies/);
    expect(locs).not.toMatch(/\/admin/);
    expect(locs).not.toMatch(/\/api\//);
  });

  it('lists only paths the public route table knows about', () => {
    const publicPaths = new Set(PUBLIC_PAGES.map((p) => p.path));
    for (const loc of sitemapLocs()) {
      const pathname = loc.slice(CANONICAL_ORIGIN.length) || '/';
      const normalised = pathname === '/' ? '/' : pathname.replace(/\/+$/, '');
      expect(publicPaths.has(normalised)).toBe(true);
    }
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * 3. robots.txt still protects what it protected
 * ──────────────────────────────────────────────────────────────────────────── */

describe('robots.txt', () => {
  it('still disallows every private prefix', () => {
    // The only intended edit to this file was the Sitemap host. This pins the rest, so a
    // future edit cannot quietly open the authenticated app to crawlers.
    for (const prefix of PRIVATE_PATH_PREFIXES) {
      expect(ROBOTS).toMatch(new RegExp(`^Disallow:\\s*${prefix}`, 'm'));
    }
  });

  /*
   * THIS TEST USED TO COMPARE THE SET OF `Disallow` VALUES TO `PRIVATE_PATH_PREFIXES`.
   * That worked while robots.txt had exactly one group, and stopped meaning anything the
   * moment it had eleven: with a block per crawler the values repeat, so the set no longer
   * describes who is actually restricted. Worse, the old form would have PASSED the exact
   * defect that matters here -- a named group carrying `Allow: /` and no disallows at all,
   * because some other group still mentioned `/app`.
   *
   * The replacement asserts per GROUP, which is the unit a crawler actually obeys.
   */
  it('restricts every private prefix in every group that grants anything', () => {
    const problems = assertEveryGroupProtectsPrivatePaths(ROBOTS, PRIVATE_PATH_PREFIXES);
    expect(problems).toEqual([]);
  });

  it('never blocks a public page, in any group', () => {
    // The private block uses bare prefixes, which are prefix matches: `Disallow: /app`
    // would also catch a future public `/application`. This is the guard for that, and it
    // is why the bare form is safe to use.
    const problems = assertNoPublicPageIsBlocked(ROBOTS, PUBLIC_PAGES.map((p) => p.path));
    expect(problems).toEqual([]);
  });

  it('uses bare prefixes, because a trailing slash misses the leaf routes', () => {
    // `/reset-password`, `/2fa` and `/wizard` have nothing beneath them, so
    // `Disallow: /reset-password/` would match no URL that exists while reading as though
    // the page were protected.
    for (const prefix of PRIVATE_PATH_PREFIXES) {
      expect(ROBOTS).toMatch(new RegExp(`^Disallow:\\s*${prefix}\\s*$`, 'm'));
    }
  });

  it('declares a group for every crawler the policy has decided about', () => {
    for (const crawler of CRAWLERS) {
      expect(ROBOTS).toMatch(new RegExp(`^User-agent:\\s*${crawler.userAgent}\\s*$`, 'm'));
    }
  });

  it('refuses the training crawlers outright, and only those', () => {
    const groups = parseRobotsGroups(ROBOTS);
    const refused = groups
      .filter((g) => g.disallow.includes('/'))
      .flatMap((g) => g.userAgents)
      .sort();
    expect(refused).toEqual(REFUSED_CRAWLERS.map((c) => c.userAgent).sort());
  });

  it('separates search crawlers from training crawlers', () => {
    // The distinction this whole file turns on: blocking GPTBot is a training decision and
    // must not remove the site from ChatGPT Search, which arrives as OAI-SearchBot.
    const groups = parseRobotsGroups(ROBOTS);
    const byAgent = new Map();
    for (const g of groups) for (const ua of g.userAgents) byAgent.set(ua, g);

    expect(byAgent.get('OAI-SearchBot').disallow).not.toContain('/');
    expect(byAgent.get('GPTBot').disallow).toContain('/');
    expect(byAgent.get('Claude-SearchBot').disallow).not.toContain('/');
    expect(byAgent.get('ClaudeBot').disallow).toContain('/');
    // Googlebot must never be refused: it is the crawl behind Google Search AND the
    // AI Overviews / AI Mode surfaces.
    expect(byAgent.get('Googlebot').disallow).not.toContain('/');
  });

  it('keeps the public surface crawlable', () => {
    expect(ROBOTS).toMatch(/^User-agent:\s*\*/m);
    expect(ROBOTS).toMatch(/^Allow:\s*\/$/m);
  });

  it('is exactly what the generator produces, so it cannot be hand-edited apart', () => {
    // robots.txt is generated. If someone edits the file instead of the policy, the groups
    // stop matching canonical.js and nothing else here would necessarily notice.
    const generated = execFileSync(
      process.execPath,
      [path.join(REPO, 'scripts', 'generate-robots.mjs'), '--check'],
      { cwd: REPO, encoding: 'utf-8' },
    );
    expect(generated).toMatch(/up to date/);
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * 4 + 5. Per-route canonicals: correct host, unique, self-referencing
 * ──────────────────────────────────────────────────────────────────────────── */

describe('per-route canonical URLs', () => {
  it('gives every public page an absolute https canonical on the canonical host', () => {
    for (const page of PUBLIC_PAGES) {
      const url = canonicalUrlFor(page.path);
      expect(url).not.toBeNull();
      expect(url.startsWith('https://www.vyomquant.in')).toBe(true);
      expect(() => new URL(url)).not.toThrow();
    }
  });

  it('gives each public page a UNIQUE canonical, so none is folded into another', () => {
    // The defect this replaces: one static canonical meant nine pages shared it and eight
    // of them were declaring themselves duplicates of the homepage.
    const urls = PUBLIC_PAGES.map((p) => canonicalUrlFor(p.path));
    expect(new Set(urls).size).toBe(PUBLIC_PAGES.length);
  });

  it('canonicalises each page to ITSELF, not to the homepage', () => {
    for (const page of PUBLIC_PAGES) {
      if (page.path === '/') continue;
      expect(canonicalUrlFor(page.path)).not.toBe(`${CANONICAL_ORIGIN}/`);
      expect(canonicalUrlFor(page.path)).toBe(`${CANONICAL_ORIGIN}${page.path}`);
    }
  });

  it('treats a trailing slash as the same page', () => {
    expect(canonicalUrlFor('/download/')).toBe(`${CANONICAL_ORIGIN}/download`);
    expect(canonicalUrlFor('/legal/terms/')).toBe(`${CANONICAL_ORIGIN}/legal/terms`);
    expect(normalisePath('/')).toBe('/');
    expect(canonicalUrlFor('/')).toBe(`${CANONICAL_ORIGIN}/`);
  });

  it('resolves the /legal redirect to the document it lands on', () => {
    // App.jsx renders <Navigate to="/legal/terms" replace /> for /legal.
    expect(canonicalPathFor('/legal')).toBe('/legal/terms');
    expect(canonicalUrlFor('/legal')).toBe(`${CANONICAL_ORIGIN}/legal/terms`);
  });

  it('emits NO canonical for private routes or unknown paths', () => {
    // Not `/`. A dashboard or a 404 that claims to be a duplicate of the landing page is
    // the bug, in a quieter form.
    expect(canonicalUrlFor('/app/dashboard')).toBeNull();
    expect(canonicalUrlFor('/app/strategies/abc-123')).toBeNull();
    expect(canonicalUrlFor('/admin/payouts')).toBeNull();
    expect(canonicalUrlFor('/reset-password')).toBeNull();
    expect(canonicalUrlFor('/this-route-does-not-exist')).toBeNull();
  });

  it('every public page has a non-empty, unique title and description', () => {
    const titles = new Set();
    const descriptions = new Set();
    for (const page of PUBLIC_PAGES) {
      const meta = pageMetaFor(page.path);
      expect(meta.title.length).toBeGreaterThan(10);
      expect(meta.description.length).toBeGreaterThan(30);
      titles.add(meta.title);
      descriptions.add(meta.description);
    }
    expect(titles.size).toBe(PUBLIC_PAGES.length);
    expect(descriptions.size).toBe(PUBLIC_PAGES.length);
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * 6. Private route classification
 * ──────────────────────────────────────────────────────────────────────────── */

describe('private route detection', () => {
  it('recognises every private area and its descendants', () => {
    expect(isPrivatePath('/app')).toBe(true);
    expect(isPrivatePath('/app/dashboard')).toBe(true);
    expect(isPrivatePath('/app/strategies/uuid-1')).toBe(true);
    expect(isPrivatePath('/admin/marketplace')).toBe(true);
    expect(isPrivatePath('/api/market/health')).toBe(true);
    expect(isPrivatePath('/reset-password')).toBe(true);
    expect(isPrivatePath('/2fa')).toBe(true);
    expect(isPrivatePath('/wizard')).toBe(true);
  });

  it('does not treat a public page as private', () => {
    for (const page of PUBLIC_PAGES) {
      expect(isPrivatePath(page.path)).toBe(false);
    }
  });

  it('matches on a segment boundary, so a future /application page is unaffected', () => {
    // A plain startsWith('/app') would deindex this. The cost of that mistake is the whole
    // page disappearing from search, so it is pinned.
    expect(isPrivatePath('/application')).toBe(false);
    expect(isPrivatePath('/apple')).toBe(false);
    expect(isPrivatePath('/apiary')).toBe(false);
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * 7. The tags actually written to the document
 * ──────────────────────────────────────────────────────────────────────────── */

describe('document head on navigation', () => {
  it('writes the canonical, title, description and Open Graph tags for a public page', () => {
    applyRouteMetadata('/legal/privacy');

    expect(canonicalHref()).toBe(`${CANONICAL_ORIGIN}/legal/privacy`);
    expect(document.title).toBe('Privacy Policy — VyomQuant');
    expect(metaContent('meta[property="og:url"]')).toBe(`${CANONICAL_ORIGIN}/legal/privacy`);
    expect(metaContent('meta[property="twitter:url"]')).toBe(`${CANONICAL_ORIGIN}/legal/privacy`);
    expect(metaContent('meta[property="og:title"]')).toBe('Privacy Policy — VyomQuant');
    expect(metaContent('meta[name="description"]')).toContain('analytics consent');
    expect(metaContent('meta[property="og:description"]')).toContain('analytics consent');
  });

  it('keeps Open Graph consistent with the canonical on every public page', () => {
    for (const page of PUBLIC_PAGES) {
      seedHead();
      resetMetadataDefaultsForTests();
      applyRouteMetadata(page.path);

      const canonical = canonicalHref();
      expect(canonical).toBe(canonicalUrlFor(page.path));
      expect(metaContent('meta[property="og:url"]')).toBe(canonical);
      expect(metaContent('meta[property="twitter:url"]')).toBe(canonical);
      expect(metaContent('meta[property="og:title"]')).toBe(document.title);
      expect(metaContent('meta[property="og:description"]')).toBe(
        metaContent('meta[name="description"]'),
      );
    }
  });

  it('removes the canonical and share URLs on a private route, and adds noindex', () => {
    applyRouteMetadata('/app/dashboard');

    expect(canonicalHref()).toBeNull();
    expect(head('meta[property="og:url"]')).toBeNull();
    expect(head('meta[property="twitter:url"]')).toBeNull();
    expect(metaContent('meta[name="robots"]')).toBe('noindex, nofollow');
  });

  it('never puts noindex on a public page', () => {
    // The failure that would be worst to ship. Checked for all nine, not a sample.
    for (const page of PUBLIC_PAGES) {
      seedHead();
      resetMetadataDefaultsForTests();
      applyRouteMetadata(page.path);
      expect(head('meta[name="robots"]')).toBeNull();
    }
  });

  it('clears noindex when leaving a private route for a public one', () => {
    applyRouteMetadata('/app/dashboard');
    expect(metaContent('meta[name="robots"]')).toBe('noindex, nofollow');

    applyRouteMetadata('/download');
    expect(head('meta[name="robots"]')).toBeNull();
    expect(canonicalHref()).toBe(`${CANONICAL_ORIGIN}/download`);
  });

  it('leaves an unknown path without a canonical and without noindex', () => {
    // NotFound renders here. No canonical, because it is not a duplicate of anything; no
    // noindex either, because guessing in that direction risks deindexing a real page that
    // the table has simply not been told about yet.
    applyRouteMetadata('/no-such-page');

    expect(canonicalHref()).toBeNull();
    expect(head('meta[name="robots"]')).toBeNull();
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * 9. Routing still works, driven through the real component
 * ──────────────────────────────────────────────────────────────────────────── */

describe('RouteMetadata mounted in a router', () => {
  function Harness({ initialEntries }) {
    return (
      <MemoryRouter initialEntries={initialEntries}>
        <RouteMetadata />
        <Routes>
          <Route path="/" element={<h1>home</h1>} />
          <Route path="/download" element={<h1>download</h1>} />
          <Route path="/legal/terms" element={<h1>terms</h1>} />
          <Route path="/app/dashboard" element={<h1>dashboard</h1>} />
        </Routes>
      </MemoryRouter>
    );
  }

  it('applies the metadata for the entry route on mount', () => {
    render(<Harness initialEntries={['/download']} />);

    expect(canonicalHref()).toBe(`${CANONICAL_ORIGIN}/download`);
    expect(document.title).toContain('Download VyomQuant Terminal');
  });

  it('renders the route content as well as the metadata, so routing is intact', () => {
    const { getByRole } = render(<Harness initialEntries={['/legal/terms']} />);

    expect(getByRole('heading', { level: 1 }).textContent).toBe('terms');
    expect(canonicalHref()).toBe(`${CANONICAL_ORIGIN}/legal/terms`);
  });

  it('does not expose a canonical for the authenticated shell', () => {
    render(<Harness initialEntries={['/app/dashboard']} />);

    expect(canonicalHref()).toBeNull();
    expect(metaContent('meta[name="robots"]')).toBe('noindex, nofollow');
  });

  it('is inert when it renders nothing', () => {
    const { container } = render(<Harness initialEntries={['/']} />);
    // The component itself must contribute no DOM; only the route's own element shows.
    expect(container.querySelector('h1').textContent).toBe('home');
  });
});


/* ─────────────────────────────────────────────────────────────────────────────
 * SEO-01. The share card, and the locale that was never declared.
 * ──────────────────────────────────────────────────────────────────────────── */

describe('the share image', () => {
  it('is absolute, because a relative og:image is not reliably resolved', () => {
    // Several Open Graph consumers do not resolve a relative og:image against the
    // document, and the failure is a blank card rather than an error anyone sees.
    for (const page of PUBLIC_PAGES) {
      const { url } = shareImageFor(page.path);
      expect(url.startsWith(`${CANONICAL_ORIGIN}/`)).toBe(true);
    }
  });

  it('points at an asset that actually exists in public/', () => {
    // The reason no per-route images were invented: there is exactly one social preview
    // asset, so nine bespoke `image:` entries would have produced nine broken cards.
    const file = path.join(PUBLIC_DIR, DEFAULT_SHARE_IMAGE.replace(/^\//, ''));
    expect(fs.existsSync(file), `${DEFAULT_SHARE_IMAGE} is declared but missing`).toBe(true);
    expect(fs.statSync(file).size).toBeGreaterThan(10_000);
  });

  it('is returned for an unknown path and a private route too, unlike the canonical', () => {
    // Deliberately different from canonicalUrlFor's null. A canonical asserts which URL is
    // authoritative; a share image is only what renders when the link is pasted somewhere.
    // Blanking it would empty the card on exactly the pages people share while reporting a
    // problem.
    for (const p of ['/definitely-not-a-route', '/app/dashboard', '/admin']) {
      const { url, alt } = shareImageFor(p);
      expect(url).toBe(`${CANONICAL_ORIGIN}${DEFAULT_SHARE_IMAGE}`);
      expect(alt).toBe(DEFAULT_SHARE_IMAGE_ALT);
      expect(canonicalUrlFor(p)).toBeNull();
    }
  });

  it('carries alt text, so the card is described rather than silent', () => {
    const { alt } = shareImageFor('/');
    expect(alt.trim().length).toBeGreaterThan(10);
  });

  it('lets a page override the image, but only with its alt text', () => {
    // The override path the blog needs: its frontmatter schema already declares `image`
    // and `imageAlt`, and requires them as a pair for the same reason.
    const overridden = PUBLIC_PAGES.filter((p) => p.image);
    for (const page of overridden) {
      expect(page.imageAlt, `${page.path} sets image without imageAlt`).toBeTruthy();
      const file = path.join(PUBLIC_DIR, page.image.replace(/^\//, ''));
      expect(fs.existsSync(file), `${page.path} points at missing ${page.image}`).toBe(true);
    }
  });
});

describe('og:locale', () => {
  it('is a language_TERRITORY pair, not a bare language', () => {
    // `<html lang="en">` declares the language. og:locale declares language AND territory,
    // and with it absent the consumer default is en_US -- wrong for a rupee-priced product
    // operated by an Indian company, rather than merely missing.
    expect(OG_LOCALE).toMatch(/^[a-z]{2}_[A-Z]{2}$/);
  });

  it('is declared in index.html too, for a crawler that runs no JavaScript', () => {
    expect(INDEX_HTML).toMatch(
      new RegExp(`<meta property="og:locale" content="${OG_LOCALE}"`),
    );
  });

  it('does not change the document language declaration', () => {
    // Guards against someone "fixing" the pair by making them agree: these are different
    // claims and lang must stay territory-free.
    expect(INDEX_HTML).toMatch(/<html lang="en"/);
  });
});

describe('applyRouteMetadata writes the card per route', () => {
  it('sets og:image, twitter:image and their alts', () => {
    applyRouteMetadata('/download');
    const expected = `${CANONICAL_ORIGIN}${DEFAULT_SHARE_IMAGE}`;
    expect(head('meta[property="og:image"]').getAttribute('content')).toBe(expected);
    expect(head('meta[property="twitter:image"]').getAttribute('content')).toBe(expected);
    expect(head('meta[property="og:image:alt"]').getAttribute('content'))
      .toBe(DEFAULT_SHARE_IMAGE_ALT);
    expect(head('meta[property="twitter:image:alt"]').getAttribute('content'))
      .toBe(DEFAULT_SHARE_IMAGE_ALT);
  });

  it('sets og:locale', () => {
    applyRouteMetadata('/');
    expect(head('meta[property="og:locale"]').getAttribute('content')).toBe(OG_LOCALE);
  });

  it('keeps the image on a 404 while removing the canonical', () => {
    applyRouteMetadata('/definitely-not-a-route');
    expect(head('link[rel="canonical"]')).toBeNull();
    expect(head('meta[property="og:url"]')).toBeNull();
    // The card still renders; it just makes no claim about which URL is authoritative.
    expect(head('meta[property="og:image"]').getAttribute('content'))
      .toBe(`${CANONICAL_ORIGIN}${DEFAULT_SHARE_IMAGE}`);
  });
});
