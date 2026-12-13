/**
 * The prerendered documents in `dist/`, inspected as HTML rather than as React state.
 *
 * WHY THIS LOOKS AT FILES AND NOT AT COMPONENTS
 * =============================================
 * `seoCanonical.test.jsx` already proves `RouteMetadata` writes the right tags into a jsdom
 * document. That is a different claim from "the file uploaded to S3 contains them". The
 * prerender runs a real browser against a real build and writes real files; the only way to
 * know those files are right is to read them.
 *
 * TWO GROUPS OF CASES, AND THE SPLIT MATTERS
 * ==========================================
 * The WIRING cases always run: the script exists, `npm run prerender` points at it, and
 * `build` is still exactly `vite build`. That last one is not cosmetic — 
 * `tests/test_react_router_exception_premises.py` holds a documented security exception for
 * a cluster of react-router SSR advisories whose premise is that there is no SSR build, and
 * `prerender` must never be folded into `build` in a way that breaks it.
 *
 * The OUTPUT cases skip when `dist/` has not been prerendered, because `npm run prerender`
 * is deliberately NOT part of `build`: the documents cannot be served until the
 * `spa-rewrite` CloudFront Function is replaced, so running it on every build would ship
 * dead weight. Run `npm run build && npm run prerender` to activate them. When the function
 * is published, prerender joins the deploy pipeline and these stop skipping.
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CANONICAL_ORIGIN,
  PRIVATE_PATH_PREFIXES,
  SITEMAP_PAGES,
  canonicalUrlFor,
  pageMetaFor,
} from '../../src/seo/canonical.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const DIST = path.join(ROOT, 'dist');
const SCRIPT = path.join(ROOT, 'scripts', 'prerender.mjs');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));

/**
 * Where the prerender writes each route, mirroring outputPathFor() in the script.
 *
 * The homepage goes to `home/index.html`, NOT `index.html`. That is the property which makes
 * the whole artifact safe to upload while the published CloudFront function still rewrites
 * every extensionless path to `/index.html`: the shell stays untouched, nothing routes to
 * the new documents, and production behaviour does not change until the function does.
 */
function documentFor(routePath) {
  if (routePath === '/') return path.join(DIST, 'home', 'index.html');
  return path.join(DIST, routePath.replace(/^\//, ''), 'index.html');
}

const prerendered = SITEMAP_PAGES.every((page) => fs.existsSync(documentFor(page.path)))
  && fs.existsSync(path.join(DIST, '404.html'));

const whenPrerendered = prerendered ? describe : describe.skip;

function read(file) {
  return fs.readFileSync(file, 'utf-8');
}

function attr(html, pattern) {
  const m = html.match(pattern);
  return m === null ? null : m[1];
}

function count(html, pattern) {
  return (html.match(pattern) || []).length;
}

/* ─────────────────────────────────────────────────────────────────────────────
 * Wiring — always runs
 * ──────────────────────────────────────────────────────────────────────────── */

describe('prerender wiring', () => {
  it('the script exists and is wired to an npm script', () => {
    expect(fs.existsSync(SCRIPT)).toBe(true);
    expect(MANIFEST.scripts.prerender).toBe('node scripts/prerender.mjs');
  });

  it('build is still exactly `vite build`, with no prerender or SSR step folded in', () => {
    /*
     * tests/test_react_router_exception_premises.py::test_the_build_produces_static_assets
     * asserts "vite build" is in this string and that it is not a Framework Mode build. The
     * exception it guards covers CVE-2026-53666 (SSR hydration) and CVE-2026-21884 (SSR
     * ScrollRestoration), both of which need SSR to be reachable. Prerendering is a
     * post-build browser snapshot and does not change that -- but only while it stays out
     * of the build script and out of src/main.jsx.
     */
    expect(MANIFEST.scripts.build).toBe('vite build');
    expect(MANIFEST.scripts.build).not.toMatch(/prerender/);
    expect(MANIFEST.scripts.build).not.toMatch(/--ssr/);
  });

  it('the app still mounts with createRoot, not hydrateRoot', () => {
    // A prerendered document is REPLACED by the client tree, not hydrated. Switching to
    // hydrateRoot would be the thing that pulls the SSR advisories into scope.
    const main = read(path.join(ROOT, 'src', 'main.jsx'));
    expect(main).toMatch(/createRoot/);
    expect(main).not.toMatch(/hydrateRoot/);
  });

  it('writes to the exact paths the CloudFront function will ask for', () => {
    // The function's PRERENDERED map and this script's outputPathFor() have to agree, or
    // the edge rewrites to a key the build never produced.
    const fn = read(path.resolve(ROOT, '../infra/cloudfront/spa-rewrite-v2.js'));
    for (const page of SITEMAP_PAGES) {
      const key = page.path === '/' ? '/home/index.html' : `${page.path}/index.html`;
      expect(fn, `${page.path} -> ${key} missing from the function`).toContain(`'${key}'`);
    }
    // The shell the function sends application routes to is the untouched index.html.
    expect(fn).toContain("var SHELL_DOCUMENT = '/index.html'");
  });
});

/* ─────────────────────────────────────────────────────────────────────────────
 * Output — skips until `npm run prerender` has run
 * ──────────────────────────────────────────────────────────────────────────── */

whenPrerendered('prerendered documents', () => {
  it('exist for every sitemap route, plus the 404', () => {
    for (const page of SITEMAP_PAGES) {
      expect(fs.existsSync(documentFor(page.path)), `${page.path} not prerendered`).toBe(true);
    }
    expect(fs.existsSync(path.join(DIST, '404.html'))).toBe(true);
  });

  it('leaves dist/index.html as the untouched shell -- the v1 safety property', () => {
    /*
     * THE MOST IMPORTANT CASE IN THIS FILE. The published function (v1) sends every
     * extensionless path to /index.html. If the prerendered homepage were written there,
     * uploading this artifact would immediately serve homepage markup for /app/dashboard,
     * /signin and every other application route -- before any function change, with no
     * rollback other than re-uploading. Keeping the homepage at /home/index.html is what
     * makes the upload inert and the rollout staged.
     */
    const shell = fs.readFileSync(path.join(DIST, 'index.html'), 'utf-8');
    expect(shell).toMatch(/<div id="root"><\/div>/);
    expect(shell).not.toMatch(/<h1[\s>]/);
    // And it must be small -- the shell, not a rendered page.
    expect(shell.length).toBeLessThan(16 * 1024);
  });

  it('contain meaningful rendered content, not an empty shell', () => {
    // The shell is ~13 kB with an empty <div id="root">. A document that size means the
    // capture happened before React rendered and the whole exercise achieved nothing.
    const shellSize = read(path.join(DIST, 'index.html')).length;
    for (const page of SITEMAP_PAGES) {
      const html = read(documentFor(page.path));
      expect(html.length, `${page.path} is no larger than the shell`).toBeGreaterThan(shellSize);
      expect(html).toMatch(/<h1[\s>]/);
      expect(html).not.toMatch(/<div id="root"><\/div>/);
    }
  });

  it('carry their OWN canonical, not the homepage default', () => {
    for (const page of SITEMAP_PAGES) {
      const html = read(documentFor(page.path));
      const canonical = attr(html, /<link rel="canonical" href="([^"]*)"/);
      expect(canonical, `${page.path}`).toBe(canonicalUrlFor(page.path));
    }
  });

  it('carry their own title and description', () => {
    for (const page of SITEMAP_PAGES) {
      const html = read(documentFor(page.path));
      const meta = pageMetaFor(page.path);
      // Entity-encoded in HTML, so compare on a distinctive prefix rather than the whole
      // string: '&' becomes '&amp;' and the em dash may be encoded too.
      const title = attr(html, /<title>([^<]*)<\/title>/);
      expect(title, `${page.path} title`).not.toBeNull();
      expect(title.slice(0, 12)).toBe(meta.title.slice(0, 12));

      const description = attr(html, /<meta name="description" content="([^"]*)"/);
      expect(description, `${page.path} description`).not.toBeNull();
      expect(description.length).toBeGreaterThan(30);
    }
  });

  it('give every route a unique title and description', () => {
    const titles = new Set();
    const descriptions = new Set();
    for (const page of SITEMAP_PAGES) {
      const html = read(documentFor(page.path));
      titles.add(attr(html, /<title>([^<]*)<\/title>/));
      descriptions.add(attr(html, /<meta name="description" content="([^"]*)"/));
    }
    expect(titles.size).toBe(SITEMAP_PAGES.length);
    expect(descriptions.size).toBe(SITEMAP_PAGES.length);
  });

  it('keep Open Graph consistent with the canonical', () => {
    for (const page of SITEMAP_PAGES) {
      const html = read(documentFor(page.path));
      const canonical = canonicalUrlFor(page.path);
      expect(attr(html, /<meta property="og:url" content="([^"]*)"/), page.path).toBe(canonical);
      expect(attr(html, /<meta property="twitter:url" content="([^"]*)"/), page.path).toBe(canonical);
      expect(attr(html, /<meta property="og:title" content="([^"]*)"/), page.path).not.toBeNull();
    }
  });

  it('have no duplicate head tags', () => {
    /*
     * RouteMetadata mutates the tags index.html already declares rather than appending new
     * ones. If that ever regressed to appending, a prerendered document would carry two
     * canonicals and Google would pick one at random.
     */
    for (const page of SITEMAP_PAGES) {
      const html = read(documentFor(page.path));
      expect(count(html, /rel="canonical"/g), `${page.path} canonical`).toBe(1);
      expect(count(html, /<title>/g), `${page.path} title`).toBe(1);
      expect(count(html, /property="og:url"/g), `${page.path} og:url`).toBe(1);
      expect(count(html, /name="description"/g), `${page.path} description`).toBe(1);
      expect(count(html, /<h1[\s>]/g), `${page.path} h1`).toBe(1);
    }
  });

  it('keep valid structured data naming the canonical host', () => {
    for (const page of SITEMAP_PAGES) {
      const html = read(documentFor(page.path));
      const ld = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
      expect(ld, `${page.path} has no JSON-LD`).not.toBeNull();
      const parsed = JSON.parse(ld[1]);
      expect(parsed.url).toBe(`${CANONICAL_ORIGIN}/`);
      expect(parsed['@type']).toBe('SoftwareApplication');
    }
  });

  it('still boot the client bundle, so React navigation keeps working', () => {
    // The capture must retain the module script tags. Without them the document is a dead
    // snapshot: no router, no navigation, no consent banner.
    for (const page of SITEMAP_PAGES) {
      const html = read(documentFor(page.path));
      expect(html, page.path).toMatch(/<script[^>]+type="module"[^>]+src="\/assets\/index-[^"]+\.js"/);
      expect(html, page.path).toMatch(/<div id="root"/);
    }
  });

  it('expose no authenticated content and no private links', () => {
    for (const page of SITEMAP_PAGES) {
      const html = read(documentFor(page.path));
      for (const prefix of PRIVATE_PATH_PREFIXES) {
        if (prefix === '/api') continue; // the bundle legitimately references /api paths
        expect(html, `${page.path} links to ${prefix}`).not.toMatch(
          new RegExp(`href="${prefix}/`),
        );
      }
      // Nothing that would only exist for a signed-in session.
      expect(html).not.toMatch(/sessionStorage\.getItem\("token"\)/);
      expect(html).not.toMatch(/Bearer\s+eyJ/);
    }
  });

  it('do not leak a granted analytics consent or a live GA tag', () => {
    // The prerender runs with no consent, so no gtag loader may be baked into a document
    // that every visitor receives -- that would load GA before anyone agreed.
    for (const page of SITEMAP_PAGES) {
      const html = read(documentFor(page.path));
      expect(html, page.path).not.toMatch(/googletagmanager\.com\/gtag\/js/);
    }
  });

  it('render the 404 document from the app, with no canonical', () => {
    const notFound = read(path.join(DIST, '404.html'));
    expect(notFound).toMatch(/<h1[\s>]/);
    // canonical.js returns null for an unknown path and RouteMetadata removes the tag, so a
    // 404 must not claim to be a duplicate of the homepage.
    expect(count(notFound, /rel="canonical"/g)).toBe(0);
  });
});
