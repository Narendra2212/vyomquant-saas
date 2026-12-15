/**
 * SEO-04: the production index.html is stripped of comments and still complete.
 *
 * WHY BOTH HALVES ARE ASSERTED
 * ============================
 * `vite.config.js`'s `strip-html-comments` plugin deletes 13.6 kB of explanatory comment
 * from the built document — 75% of its bytes, 80% of its gzipped bytes, on the file that
 * blocks first paint. The source keeps every word of it.
 *
 * A regex that removes `<!-- ... -->` from an HTML document is a small thing that can go
 * wrong in a large way: greedy matching across two comments would swallow the tags between
 * them, and the tags between them are the CSP, the canonical, the Open Graph block and the
 * JSON-LD. So this file asserts the removal happened AND that nothing load-bearing went
 * with it. The second half is the one that matters; the first is only there so the
 * optimisation cannot silently stop working.
 *
 * SKIPS WITHOUT A BUILD. The plugin is `apply: 'build'`, so there is nothing to inspect
 * until `npm run build` has run. CI builds before testing, so these are live there.
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const DIST = path.join(ROOT, 'dist');
const BUILT = path.join(DIST, 'index.html');
const SOURCE = path.join(ROOT, 'index.html');

const built = fs.existsSync(BUILT);
const whenBuilt = built ? describe : describe.skip;

/** Tags the document cannot lose. Each is a tag, not a comment, so each must survive. */
const REQUIRED_TAGS = {
  'CSP meta': 'http-equiv="Content-Security-Policy"',
  canonical: 'rel="canonical"',
  'og:url': 'property="og:url"',
  'og:title': 'property="og:title"',
  'og:description': 'property="og:description"',
  'og:type': 'property="og:type"',
  'og:site_name': 'property="og:site_name"',
  'twitter:url': 'property="twitter:url"',
  'twitter:card': 'property="twitter:card"',
  'twitter:title': 'property="twitter:title"',
  'meta description': 'name="description"',
  'meta keywords': 'name="keywords"',
  'meta author': 'name="author"',
  'meta viewport': 'name="viewport"',
  'meta theme-color': 'name="theme-color"',
  'title element': '<title>',
  'JSON-LD block': 'application/ld+json',
  /*
   * BRAND-01 replaced the hand-written `/vq-favicon.svg` placeholder with a real icon set
   * under `/assets/branding/`, and DELETED the placeholder from the repository. This entry
   * still named the old file, so it asserted the presence of a string that production had
   * correctly stopped emitting -- a stale expectation, not a regression in the build.
   *
   * Updated rather than removed, and widened to the whole set: `favicon.ico` is what a
   * browser requests at the document root, the two PNGs are the sized variants, and
   * `apple-touch-icon` is the home-screen icon. Any one of them going missing is a real
   * defect. `tests/unit/htmlPayload.test.js` also now asserts each referenced file EXISTS in
   * `dist/` -- see "every icon the document references is actually shipped" below -- because
   * a `<link>` to a file that was never built is worse than no `<link>` at all, and a string
   * match alone cannot tell the two apart.
   */
  'favicon ico': 'href="/assets/branding/favicon.ico"',
  'favicon 32': 'href="/assets/branding/favicon-32x32.png"',
  'favicon 16': 'href="/assets/branding/favicon-16x16.png"',
  'apple touch icon': 'href="/assets/branding/apple-touch-icon.png"',
  'fonts preconnect': 'fonts.gstatic.com',
  'fonts stylesheet': 'fonts.googleapis.com/css2',
  'theme-boot script': '/theme-boot.js',
  'root element': 'id="root"',
};

describe('html payload: the source keeps its documentation', () => {
  it('index.html still carries the explanatory comments', () => {
    // The point of doing this at build time is that the source is NOT changed. If someone
    // "optimises" by deleting the comments from source instead, this fails and says why.
    const source = fs.readFileSync(SOURCE, 'utf-8');
    const comments = source.match(/<!--[\s\S]*?-->/g) || [];
    expect(comments.length).toBeGreaterThan(5);
    // A few of the specific rationales that would be expensive to rediscover.
    expect(source).toMatch(/Content-Security-Policy/);
    expect(source).toMatch(/og:image/);
    expect(source).toMatch(/CANONICAL HOST/);
  });
});

whenBuilt('html payload: the built document', () => {
  const html = () => fs.readFileSync(BUILT, 'utf-8');

  it('has no HTML comments left', () => {
    expect(html().match(/<!--/g)).toBeNull();
  });

  it('keeps every required tag', () => {
    const doc = html();
    const missing = Object.entries(REQUIRED_TAGS)
      .filter(([, needle]) => !doc.includes(needle))
      .map(([label]) => label);
    expect(missing, `stripped tags: ${missing.join(', ')}`).toEqual([]);
  });

  it('every icon the document references is actually shipped', () => {
    /*
     * THE ASSERTION THE OLD ONE WAS STANDING IN FOR. Matching the string `vq-favicon.svg`
     * only ever proved that a `<link>` existed; it could not tell a working icon from a
     * reference to a file nobody built. That is the failure mode worth catching, because a
     * broken favicon is invisible in review and shows up as a blank tab in production.
     *
     * Every `href` under `/assets/` in the built document is resolved against `dist/` and
     * required to be a non-empty file. Derived from the HTML rather than from a hardcoded
     * list, so a fifth icon added tomorrow is covered without touching this test.
     */
    const hrefs = [...html().matchAll(/href="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
    expect(hrefs.length, 'the document should reference at least the icon set').toBeGreaterThan(3);

    const missing = [];
    for (const href of new Set(hrefs)) {
      const onDisk = path.join(DIST, href.replace(/^\//, ''));
      if (!fs.existsSync(onDisk) || fs.statSync(onDisk).size === 0) missing.push(href);
    }
    expect(missing, `referenced but not present in dist/: ${missing.join(', ')}`).toEqual([]);
  });

  it('keeps the CSP intact, directive for directive', () => {
    /*
     * The CSP is the single most dangerous thing to lose here: it sits between two long
     * comment blocks, so a greedy match would take it. Losing it does not break the page —
     * it silently removes every restriction, which is strictly worse than a visible
     * failure.
     */
    const match = html().match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/s);
    expect(match).not.toBeNull();
    const directives = match[1];
    for (const directive of [
      'default-src', 'script-src', 'style-src', 'font-src', 'img-src',
      'connect-src', 'frame-src', 'object-src', 'base-uri', 'form-action',
    ]) {
      expect(directives, `${directive} missing from the built CSP`).toContain(directive);
    }
    expect(directives).not.toContain("'unsafe-inline' https://js.sentry-cdn.com");
    expect(directives).toContain('https://*.google-analytics.com');
  });

  it('keeps exactly one canonical, title and description', () => {
    const doc = html();
    expect((doc.match(/rel="canonical"/g) || []).length).toBe(1);
    expect((doc.match(/<title>/g) || []).length).toBe(1);
    expect((doc.match(/name="description"/g) || []).length).toBe(1);
  });

  it('keeps the JSON-LD parseable and pointing at the canonical host', () => {
    // The JSON-LD is a <script>, not a comment, but it sits inside the comment-heavy block
    // and contains `--`-free prose that a careless pattern could still clip.
    const ld = html().match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    expect(ld).not.toBeNull();
    const parsed = JSON.parse(ld[1]);
    expect(parsed['@type']).toBe('SoftwareApplication');
    expect(parsed.url).toBe('https://www.vyomquant.in/');
  });

  it('keeps the two scripts that must load, in order', () => {
    const doc = html();
    // theme-boot is synchronous and in <head> to avoid a flash; the bundle is a module in
    // <body>. Order matters and the strip must not have reordered anything.
    const themeBoot = doc.indexOf('/theme-boot.js');
    const bundle = doc.search(/<script[^>]+type="module"[^>]+src="\/assets\//);
    expect(themeBoot).toBeGreaterThan(-1);
    expect(bundle).toBeGreaterThan(-1);
    expect(themeBoot).toBeLessThan(bundle);
  });

  it('is well-formed enough to parse, with head and body intact', () => {
    const doc = html();
    expect(doc.trimStart().startsWith('<!doctype html>')).toBe(true);
    expect((doc.match(/<head>/g) || []).length).toBe(1);
    expect((doc.match(/<\/head>/g) || []).length).toBe(1);
    expect((doc.match(/<body/g) || []).length).toBe(1);
    expect((doc.match(/<\/body>/g) || []).length).toBe(1);
    // A greedy strip across the head/body boundary would leave these unbalanced.
    expect(doc.indexOf('</head>')).toBeLessThan(doc.indexOf('<body'));
  });

  it('is materially smaller than the source, raw and gzipped', () => {
    /*
     * The regression guard. Not an exact byte count -- that would fail on every copy edit
     * to the comments -- but a floor on the saving, so the plugin silently not running is a
     * failure. Measured at the time of writing: 18,058 -> 4,430 raw, 7,343 -> 1,465 gzip.
     */
    const source = fs.readFileSync(SOURCE);
    const output = fs.readFileSync(BUILT);
    expect(output.length).toBeLessThan(source.length * 0.5);

    const gzSource = zlib.gzipSync(source, { level: 9 }).length;
    const gzOutput = zlib.gzipSync(output, { level: 9 }).length;
    expect(gzOutput).toBeLessThan(gzSource * 0.5);

    // And an absolute ceiling, so a future comment block cannot quietly undo this.
    expect(output.length).toBeLessThan(8 * 1024);
  });

  it('leaves no ladder of blank lines behind', () => {
    // Cosmetic, but view-source on production is a thing people do, and a document that is
    // 60% empty lines reads as broken.
    expect(html()).not.toMatch(/\n{3,}/);
  });
});
