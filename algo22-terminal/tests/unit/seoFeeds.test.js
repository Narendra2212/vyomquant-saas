/*
 * tests/unit/seoFeeds.test.js — the RSS and Atom feeds.
 *
 * THE FEEDS ARE EMPTY TODAY, AND THESE TESTS ARE WRITTEN TO STAY MEANINGFUL EITHER WAY.
 * `src/content/blog/` holds one `.mdx` and it is `draft: true`, so both feeds generate with
 * zero items. A suite that only asserted "zero items" would pass for the wrong reason and
 * stop testing anything the day an article lands, so the assertions are expressed against
 * the PUBLISHED SET read from disk rather than against the number nought.
 *
 * WHY THE XML IS PARSED RATHER THAN GREPPED
 * ========================================
 * An earlier generated document in this pipeline shipped a `--` inside an XML comment, which
 * makes the whole file unparseable while every regex-based check still reports it as fine.
 * A feed reader rejects a malformed document wholesale, so these go through `DOMParser`.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { CANONICAL_ORIGIN } from '../../src/seo/canonical.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '../..');
const PUBLIC = path.join(REPO, 'public');
const CONTENT_DIR = path.join(REPO, 'src', 'content', 'blog');
const ATOM_NS = 'http://www.w3.org/2005/Atom';

const RSS = fs.readFileSync(path.join(PUBLIC, 'feed.xml'), 'utf-8');
const ATOM = fs.readFileSync(path.join(PUBLIC, 'atom.xml'), 'utf-8');
const INDEX_HTML = fs.readFileSync(path.join(REPO, 'index.html'), 'utf-8');

/** Frontmatter of every `.mdx`, read the way the generator reads it. */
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
      return { name, slug: field('slug'), draft: field('draft'), title: field('title') };
    });
}

const published = () => articles().filter((a) => a.draft === 'false');
const drafts = () => articles().filter((a) => a.draft !== 'false');

let rssDoc;
let atomDoc;

beforeAll(() => {
  rssDoc = new DOMParser().parseFromString(RSS, 'application/xml');
  atomDoc = new DOMParser().parseFromString(ATOM, 'application/xml');
});

/* ───────────────────────────── both parse ───────────────────────────────── */

describe('both feeds', () => {
  it('parse as XML', () => {
    expect(rssDoc.getElementsByTagName('parsererror')).toHaveLength(0);
    expect(atomDoc.getElementsByTagName('parsererror')).toHaveLength(0);
  });

  it('contain no "--" inside an XML comment', () => {
    for (const xml of [RSS, ATOM]) {
      for (const [, body] of xml.matchAll(/<!--([\s\S]*?)-->/g)) {
        expect(body).not.toContain('--');
      }
    }
  });

  it('declare the right root element', () => {
    expect(rssDoc.documentElement.nodeName).toBe('rss');
    expect(rssDoc.documentElement.getAttribute('version')).toBe('2.0');
    expect(atomDoc.documentElement.namespaceURI).toBe(ATOM_NS);
    expect(atomDoc.documentElement.localName).toBe('feed');
  });

  it('point their self links at the canonical host', () => {
    expect(RSS).toContain(`${CANONICAL_ORIGIN}/feed.xml`);
    expect(ATOM).toContain(`${CANONICAL_ORIGIN}/atom.xml`);
  });

  it('never double-escape an ampersand', () => {
    // `&` has to be escaped before `<` and `"`, or the ampersands the later replacements
    // introduce get escaped again and titles arrive visibly mangled.
    for (const xml of [RSS, ATOM]) {
      expect(xml).not.toContain('&amp;amp;');
      expect(xml).not.toContain('&amp;lt;');
    }
  });
});

/* ──────────────────── they contain exactly what is published ────────────── */

describe('feed contents', () => {
  it('hold one item per published article, and no more', () => {
    // Expressed against the published set rather than a literal count, so this keeps
    // testing something after the first article is approved.
    const expected = published().length;
    expect(rssDoc.getElementsByTagName('item')).toHaveLength(expected);
    expect(atomDoc.getElementsByTagNameNS(ATOM_NS, 'entry')).toHaveLength(expected);
  });

  it('advertise no draft, by slug or by title', () => {
    // THE RULE THAT MATTERS MOST: `draft` is fail-closed, so only an explicit `false`
    // publishes. The failure in the other direction is advertising unreviewed research
    // under a brand that sells trading software.
    const unpublished = drafts();
    expect(unpublished.length).toBeGreaterThan(0); // keeps this from being vacuous
    for (const a of unpublished) {
      for (const xml of [RSS, ATOM]) {
        expect(xml, `${a.name} is a draft but appears in a feed`).not.toContain(a.slug);
        if (a.title) expect(xml).not.toContain(a.title);
      }
    }
  });

  it('give every RSS item a permalink guid matching its link', () => {
    for (const item of [...rssDoc.getElementsByTagName('item')]) {
      const link = item.getElementsByTagName('link')[0].textContent;
      const guid = item.getElementsByTagName('guid')[0];
      expect(guid.textContent).toBe(link);
      expect(guid.getAttribute('isPermaLink')).toBe('true');
      expect(link.startsWith(`${CANONICAL_ORIGIN}/blog/`)).toBe(true);
    }
  });

  it('date RSS items in RFC 822 and Atom entries in RFC 3339', () => {
    // The two specs require different formats for the same calendar date, which is why the
    // generator formats it twice rather than reusing one string.
    for (const item of [...rssDoc.getElementsByTagName('item')]) {
      const pub = item.getElementsByTagName('pubDate')[0].textContent;
      expect(Number.isNaN(Date.parse(pub))).toBe(false);
      expect(pub).toMatch(/GMT$/);
    }
    for (const entry of [...atomDoc.getElementsByTagNameNS(ATOM_NS, 'entry')]) {
      for (const tag of ['updated', 'published']) {
        const value = entry.getElementsByTagNameNS(ATOM_NS, tag)[0].textContent;
        expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
      }
    }
  });

  it('declares no lastBuildDate, which would change on every build', () => {
    // A build timestamp is a freshness claim rather than a fact -- the same reason the
    // sitemap carries no lastmod on its static pages.
    expect(RSS).not.toContain('<lastBuildDate>');
  });

  it('puts no author name in the RSS author field, which means an email', () => {
    // The schema's `author` is a person's name and no author email is published anywhere
    // in this repository. A name in <author> is how feeds end up showing a person's name
    // where an address belongs.
    expect(RSS).not.toContain('<author>');
  });
});

/* ───────────────────────────── autodiscovery ────────────────────────────── */

describe('autodiscovery', () => {
  it('is declared in index.html for both formats', () => {
    expect(INDEX_HTML).toMatch(
      /<link rel="alternate" type="application\/rss\+xml"[\s\S]{0,160}feed\.xml/,
    );
    expect(INDEX_HTML).toMatch(
      /<link rel="alternate" type="application\/atom\+xml"[\s\S]{0,160}atom\.xml/,
    );
  });

  it('points at files that exist', () => {
    expect(fs.existsSync(path.join(PUBLIC, 'feed.xml'))).toBe(true);
    expect(fs.existsSync(path.join(PUBLIC, 'atom.xml'))).toBe(true);
  });
});

/* ───────────────────────── they are actually generated ──────────────────── */

describe('the committed feeds', () => {
  it('match what the generator produces', () => {
    const out = execFileSync(
      process.execPath,
      [path.join(REPO, 'scripts', 'generate-rss.mjs'), '--check'],
      { cwd: REPO, encoding: 'utf-8' },
    );
    expect(out).toMatch(/up to date/);
  });

  it('are regenerated by the prebuild gate', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf-8'));
    const gates = String(pkg.scripts.prebuild).split('&&').map((s) => s.trim());
    expect(gates).toContain('node scripts/generate-rss.mjs --check');
  });

  it('say they are generated, so nobody edits them by hand', () => {
    for (const xml of [RSS, ATOM]) {
      expect(xml).toContain('GENERATED by scripts/generate-rss.mjs');
    }
  });

  it('read the article set through the one shared reader', () => {
    // Two frontmatter parsers would be the duplicate content index this work exists to
    // avoid: they drift, and the first symptom is a sitemap and a feed that disagree.
    const rss = fs.readFileSync(path.join(REPO, 'scripts', 'generate-rss.mjs'), 'utf-8');
    const sitemap = fs.readFileSync(
      path.join(REPO, 'scripts', 'generate-sitemap.mjs'), 'utf-8',
    );
    for (const source of [rss, sitemap]) {
      expect(source).toContain("from './lib/publishedArticles.mjs'");
      expect(source).not.toContain('function parseFrontmatter');
    }
  });
});
