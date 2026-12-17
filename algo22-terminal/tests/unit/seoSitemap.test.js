/*
 * tests/unit/seoSitemap.test.js — the generated sitemap, and the rules it must not break.
 *
 * WHY THE XML IS PARSED RATHER THAN GREPPED
 * ========================================
 * `validate-seo.mjs` finds URLs with `/<loc>([^<]+)<\/loc>/`, which works perfectly well
 * inside a document no XML parser will accept. That is not hypothetical: the first version
 * of the generator's own header comment contained `--`, which is forbidden inside an XML
 * comment, and the result was a sitemap that every crawler rejects wholesale while every
 * regex-based check reported it as fine. So the assertions below go through
 * `DOMParser`, and the generator carries its own well-formedness gate.
 *
 * WHAT A SITEMAP MUST NEVER SAY
 * =============================
 * Each case corresponds to a way the file misleads a crawler rather than merely being
 * untidy: a duplicate spends crawl budget on one URL twice, a private path invites a
 * crawler into the authenticated application, a non-canonical host splits one page's
 * signals across two URLs, and an advertised draft publishes something nobody approved.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  CANONICAL_ORIGIN,
  PUBLIC_PAGES,
  SITEMAP_PAGES,
  isPrivatePath,
} from '../../src/seo/canonical.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '../..');
const SITEMAP = fs.readFileSync(path.join(REPO, 'public', 'sitemap.xml'), 'utf-8');
const CONTENT_DIR = path.join(REPO, 'src', 'content', 'blog');

const SITEMAP_NS = 'http://www.sitemaps.org/schemas/sitemap/0.9';

let doc;
let urls;

beforeAll(() => {
  doc = new DOMParser().parseFromString(SITEMAP, 'application/xml');
  urls = [...doc.getElementsByTagNameNS(SITEMAP_NS, 'url')].map((node) => {
    const text = (tag) => {
      const el = node.getElementsByTagNameNS(SITEMAP_NS, tag)[0];
      return el === undefined ? null : el.textContent.trim();
    };
    return {
      loc: text('loc'),
      lastmod: text('lastmod'),
      changefreq: text('changefreq'),
      priority: text('priority'),
    };
  });
});

/** Frontmatter of every `.mdx`, read the same way the generator reads it. */
function articles() {
  if (!fs.existsSync(CONTENT_DIR)) return [];
  return fs.readdirSync(CONTENT_DIR)
    .filter((n) => n.endsWith('.mdx'))
    .map((name) => {
      const text = fs.readFileSync(path.join(CONTENT_DIR, name), 'utf-8')
        .replace(/\r\n/g, '\n');
      const fm = /^---\n([\s\S]*?)\n---/.exec(text);
      const body = fm === null ? '' : fm[1];
      const field = (k) => {
        const m = new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(body);
        return m === null ? null : m[1].trim().replace(/^['"]|['"]$/g, '');
      };
      return { name, slug: field('slug'), draft: field('draft') };
    });
}

/* ──────────────────────────── it is valid XML ───────────────────────────── */

describe('the sitemap document', () => {
  it('parses as XML', () => {
    // A parsererror element is how DOMParser reports failure; it does not throw.
    expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
  });

  it('contains no "--" inside an XML comment', () => {
    // Forbidden by the XML spec, and the exact defect that made the first generated file
    // unparseable while every regex check still passed.
    for (const [, body] of SITEMAP.matchAll(/<!--([\s\S]*?)-->/g)) {
      expect(body).not.toContain('--');
    }
  });

  it('declares the sitemaps.org namespace', () => {
    expect(doc.documentElement.namespaceURI).toBe(SITEMAP_NS);
    expect(doc.documentElement.localName).toBe('urlset');
  });

  it('declares at least every static route the table advertises', () => {
    expect(urls.length).toBeGreaterThanOrEqual(SITEMAP_PAGES.length);
  });
});

/* ───────────────────────── what it must never advertise ─────────────────── */

describe('the advertised URLs', () => {
  it('are all on the canonical host over HTTPS', () => {
    for (const { loc } of urls) {
      expect(loc.startsWith(`${CANONICAL_ORIGIN}/`), loc).toBe(true);
    }
  });

  it('contain no duplicates', () => {
    const locs = urls.map((u) => u.loc);
    expect(new Set(locs).size).toBe(locs.length);
  });

  it('contain no private path', () => {
    for (const { loc } of urls) {
      const pathname = loc.slice(CANONICAL_ORIGIN.length) || '/';
      expect(isPrivatePath(pathname), `${loc} is a private path`).toBe(false);
    }
  });

  it('contain no path the route table calls indexable-but-unadvertised', () => {
    // `/signin` and `/signup` carry a self-referencing canonical on purpose and are kept
    // out of the sitemap on purpose: a sitemap lists pages worth ranking, and an
    // authentication form is not one.
    const withheld = PUBLIC_PAGES.filter((p) => p.sitemap === null).map((p) => p.path);
    expect(withheld.length).toBeGreaterThan(0);
    for (const p of withheld) {
      expect(urls.map((u) => u.loc)).not.toContain(`${CANONICAL_ORIGIN}${p}`);
    }
  });

  it('advertise no draft article', () => {
    // THE RULE THAT MATTERS MOST. `draft` is fail-closed: an article is published only when
    // it is explicitly `false`, because the failure in the other direction is advertising
    // something unreviewed under a brand that sells trading software.
    const drafts = articles().filter((a) => a.draft !== 'false');
    for (const a of drafts) {
      expect(SITEMAP, `${a.name} is a draft but appears in the sitemap`)
        .not.toContain(`/blog/${a.slug}`);
    }
  });

  it('omits /blog entirely while no article is published', () => {
    // An index page listing nothing is an empty page. This is self-regulating: the moment
    // one article is approved, /blog and that article enter together.
    const published = articles().filter((a) => a.draft === 'false');
    const hasBlogIndex = urls.some((u) => u.loc === `${CANONICAL_ORIGIN}/blog`);
    expect(hasBlogIndex).toBe(published.length > 0);
  });
});

/* ──────────────────────────── freshness claims ──────────────────────────── */

describe('lastmod', () => {
  it('is absent from the static pages, because none has a maintained date', () => {
    // A build-time timestamp would tell crawlers every page changed on every deploy, which
    // is a freshness claim rather than a fact.
    const staticLocs = new Set(SITEMAP_PAGES.map((p) => p.url));
    for (const u of urls) {
      if (staticLocs.has(u.loc)) {
        expect(u.lastmod, `${u.loc} claims a lastmod it cannot support`).toBeNull();
      }
    }
  });

  it('is a plain calendar date wherever it does appear', () => {
    for (const u of urls) {
      if (u.lastmod === null) continue;
      expect(u.lastmod).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
});

/* ───────────────────────── it is actually generated ─────────────────────── */

describe('the committed file', () => {
  it('matches what the generator produces', () => {
    // The hand-maintained predecessor agreed with canonical.js only because a test compared
    // them, so adding a route meant editing two files and finding out afterwards.
    const out = execFileSync(
      process.execPath,
      [path.join(REPO, 'scripts', 'generate-sitemap.mjs'), '--check'],
      { cwd: REPO, encoding: 'utf-8' },
    );
    expect(out).toMatch(/up to date/);
  });

  it('says it is generated, so nobody edits it by hand', () => {
    expect(SITEMAP).toContain('GENERATED by scripts/generate-sitemap.mjs');
  });

  it('is regenerated by the prebuild gate', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf-8'));
    const gates = String(pkg.scripts.prebuild).split('&&').map((s) => s.trim());
    expect(gates).toContain('node scripts/generate-sitemap.mjs --check');
  });
});
