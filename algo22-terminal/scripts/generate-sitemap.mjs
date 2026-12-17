#!/usr/bin/env node
/**
 * scripts/generate-sitemap.mjs — write `public/sitemap.xml` from the canonical route
 * inventory and the published-article set.
 *
 * WHY GENERATED
 * =============
 * `public/sitemap.xml` was a hand-maintained file that happened to agree with
 * `src/seo/canonical.js`. "Happened to" is the problem: the agreement was held by a test
 * comparing them, so adding a public route meant editing two files and the test told you
 * only after you forgot. Now there is one source and the file is derived from it.
 *
 *     node scripts/generate-sitemap.mjs            # write
 *     node scripts/generate-sitemap.mjs --check    # fail if the committed file is stale
 *
 * WHY IT PARSES MDX FRONTMATTER INSTEAD OF IMPORTING THE ARTICLE INDEX
 * ===================================================================
 * `src/lib/blog/index.js` is the article index and it is the right place to ask what is
 * published — but it is built on `import.meta.glob`, which only exists inside Vite. A plain
 * Node script cannot import it, and running the sitemap through a Vite build to read nine
 * frontmatter blocks would be a build dependency for a text file.
 *
 * So this reads the same `.mdx` files and applies the same rule, and it imports the REAL
 * validator (`src/lib/blog/schema.js`, which is plain JavaScript) rather than restating the
 * field rules. That matters: a malformed article is excluded here for exactly the reason it
 * is excluded there, not for a second opinion about what "valid" means.
 *
 * THE PUBLICATION RULE IS FAIL-CLOSED, and copied from `publishedArticles()` deliberately:
 * `draft === false` and nothing else. A missing `draft` key is a draft. The failure mode in
 * the other direction is advertising an unreviewed article under a brand that sells trading
 * software, so the default has to be exclusion.
 *
 * WHAT IS DELIBERATELY NOT IN THE OUTPUT
 * =====================================
 * `/blog` ITSELF, UNTIL AN ARTICLE IS PUBLISHED. An index page listing nothing is an empty
 * page, and a sitemap is a list of pages worth ranking. The rule is self-regulating: the
 * moment one article is approved, `/blog` and that article enter together.
 *
 * `lastmod` ON THE STATIC PAGES. There is no maintained modification timestamp for
 * `/download` or `/legal/terms` — the honest options are a real date or no date, and a
 * build-time `new Date()` is neither. It would tell crawlers every page changed on every
 * deploy, which is a freshness claim rather than a fact. Articles DO carry real
 * `publishedAt`/`updatedAt` dates in frontmatter, so they get a `lastmod` and the static
 * pages do not.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import {
  CANONICAL_ORIGIN,
  SITEMAP_PAGES,
  isPrivatePath,
} from '../src/seo/canonical.js';
import { validateArticle } from '../src/lib/blog/schema.js';
import { CATEGORIES } from '../src/lib/blog/categories.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGET = path.join(ROOT, 'public', 'sitemap.xml');
const CONTENT = path.join(ROOT, 'src', 'content', 'blog');

/** Category slugs, for the validator's `knownCategories` check. */
function knownCategories() {
  if (Array.isArray(CATEGORIES)) {
    return CATEGORIES.map((c) => (typeof c === 'string' ? c : c.slug)).filter(Boolean);
  }
  return Object.keys(CATEGORIES || {});
}

/**
 * Parse one `.mdx` file's YAML frontmatter.
 *
 * A deliberately small parser: the frontmatter in this project is flat scalars plus two
 * string lists (`tags`, `related`), and pulling in a YAML dependency to read that would be
 * a supply-chain decision taken for a sitemap. `validateArticle` is what judges the result,
 * so a field this misreads fails validation rather than passing silently.
 */
function parseFrontmatter(source, filename) {
  /*
   * NORMALISE LINE ENDINGS FIRST. `core.autocrlf` is true in this repository and `.mdx`
   * carries no `.gitattributes` rule, so a Windows checkout delivers `---\r\n`. The first
   * version of this matched `/^---\n/` and reported "no frontmatter block" for a file whose
   * frontmatter was perfectly well formed -- which then REFUSED to write the sitemap, on a
   * Windows machine only. A content parser has no business caring which OS cloned the repo.
   */
  const text = String(source).replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---/.exec(text);
  if (match === null) return null;

  const data = {};
  let listKey = null;

  for (const raw of match[1].split('\n')) {
    if (raw.trim() === '' || raw.trimStart().startsWith('#')) continue;

    const item = /^\s*-\s+(.*)$/.exec(raw);
    if (item !== null && listKey !== null) {
      data[listKey].push(stripQuotes(item[1].trim()));
      continue;
    }

    const field = /^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/.exec(raw);
    if (field === null) continue;
    const [, key, rest] = field;

    if (rest.trim() === '') {
      listKey = key;
      data[key] = [];
      continue;
    }

    listKey = null;
    const value = stripQuotes(rest.trim());
    if (value === 'true') data[key] = true;
    else if (value === 'false') data[key] = false;
    else data[key] = value;
  }

  data.__filename = filename;
  return data;
}

function stripQuotes(value) {
  const m = /^(['"])([\s\S]*)\1$/.exec(value);
  return m === null ? value : m[2];
}

/**
 * Every article that is genuinely published, newest first.
 *
 * Mirrors `publishedArticles()`: `draft === false` AND structurally valid. A malformed
 * article is reported rather than skipped quietly — a file that was meant to be published
 * and is silently absent from the sitemap is the harder failure to notice.
 */
function publishedArticles() {
  if (!fs.existsSync(CONTENT)) return { articles: [], problems: [] };

  const categories = knownCategories();
  const articles = [];
  const problems = [];

  for (const name of fs.readdirSync(CONTENT).sort()) {
    if (!name.endsWith('.mdx')) continue;
    const source = fs.readFileSync(path.join(CONTENT, name), 'utf-8');
    const frontmatter = parseFrontmatter(source, name);

    if (frontmatter === null) {
      problems.push(`${name}: no frontmatter block`);
      continue;
    }

    const issues = validateArticle(frontmatter, {
      filename: name,
      knownCategories: categories.length > 0 ? categories : undefined,
    });

    // A DRAFT IS NOT A PROBLEM. It is excluded, and that is the normal state of an article
    // that has not been approved -- reporting it would train whoever runs this to ignore
    // the output. Only a PUBLISHED article that fails validation is a problem.
    if (frontmatter.draft !== false) continue;

    if (issues.length > 0) {
      problems.push(...issues);
      continue;
    }

    articles.push(frontmatter);
  }

  articles.sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)));
  return { articles, problems };
}

/** The entries the sitemap advertises, in document order. */
function buildEntries() {
  const { articles, problems } = publishedArticles();

  const entries = SITEMAP_PAGES.map((page) => ({
    url: page.url,
    changefreq: page.changefreq,
    priority: page.priority,
    lastmod: null,
  }));

  if (articles.length > 0) {
    // `/blog` joins only now: an index page listing nothing is an empty page.
    entries.push({
      url: `${CANONICAL_ORIGIN}/blog`,
      changefreq: 'weekly',
      priority: '0.7',
      lastmod: articles[0].updatedAt || articles[0].publishedAt,
    });

    for (const article of articles) {
      entries.push({
        url: `${CANONICAL_ORIGIN}/blog/${article.slug}`,
        changefreq: 'monthly',
        priority: '0.6',
        // A REAL maintained date, which is the only reason any entry here has one.
        lastmod: article.updatedAt || article.publishedAt,
      });
    }
  }

  return { entries, problems, articleCount: articles.length };
}

/**
 * Refuse to emit a sitemap that advertises something it should not.
 *
 * Checked on the ASSEMBLED entries rather than trusted from the inputs, because that is the
 * form a crawler receives. Every one of these corresponds to a way a sitemap misleads: a
 * duplicate wastes crawl budget on one URL twice, a private path invites a crawler into the
 * authenticated app, and a non-canonical host splits the page's signals across two URLs.
 */
function audit(entries) {
  const problems = [];
  const seen = new Set();

  for (const entry of entries) {
    if (seen.has(entry.url)) problems.push(`duplicate URL: ${entry.url}`);
    seen.add(entry.url);

    if (!entry.url.startsWith(`${CANONICAL_ORIGIN}/`)) {
      problems.push(`non-canonical host: ${entry.url}`);
    }

    const pathname = entry.url.slice(CANONICAL_ORIGIN.length) || '/';
    if (isPrivatePath(pathname)) problems.push(`private path advertised: ${entry.url}`);

    if (entry.lastmod !== null && !/^\d{4}-\d{2}-\d{2}$/.test(entry.lastmod)) {
      problems.push(`lastmod is not YYYY-MM-DD: ${entry.url} -> ${entry.lastmod}`);
    }
  }

  return problems;
}

function renderXml(entries) {
  /*
   * NO DOUBLE HYPHEN ANYWHERE IN THIS COMMENT.
   *
   * `--` is forbidden inside an XML comment, and the first version of this header used it
   * twice: once as prose punctuation and once writing the `--check` flag. The result parsed
   * as "not well-formed (invalid token)" at line 4 -- an unparseable sitemap, which a
   * crawler rejects wholesale rather than partially. The emitted text therefore uses
   * single-hyphen wording and names the flag without its dashes; `assertWellFormed` below
   * fails the build if that ever regresses, because nothing else in this pipeline reads the
   * file as XML.
   */
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!--',
    '  GENERATED by scripts/generate-sitemap.mjs from src/seo/canonical.js and the',
    '  published articles in src/content/blog/. Do not edit it by hand; run the script.',
    '  CI checks that the committed file matches its sources, via the script\'s check flag:',
    '',
    '      node scripts/generate-sitemap.mjs',
    '',
    '  `lastmod` appears only where a real maintained date exists, which today means',
    '  articles and not the static pages: there is no modification timestamp for /download,',
    '  and stamping build time would claim every page changed on every deploy.',
    '',
    '  `changefreq` and `priority` are carried from the route table. Google has stated it',
    '  ignores both; they are kept because they were already declared, and they are not a',
    '  ranking claim.',
    '-->',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ];

  for (const entry of entries) {
    lines.push('  <url>');
    lines.push(`    <loc>${entry.url}</loc>`);
    if (entry.lastmod !== null) lines.push(`    <lastmod>${entry.lastmod}</lastmod>`);
    lines.push(`    <changefreq>${entry.changefreq}</changefreq>`);
    lines.push(`    <priority>${entry.priority}</priority>`);
    lines.push('  </url>');
  }

  lines.push('</urlset>');
  return `${lines.join('\n')}\n`;
}

/**
 * A minimal well-formedness check, returning a reason or `null`.
 *
 * Deliberately not a dependency: the failure modes that matter for a generated document are
 * a `--` inside a comment, an unescaped `&` or `<` in a URL, and unbalanced tags. Those are
 * checkable directly, and adding an XML parser to the build to find them would be a
 * supply-chain decision taken for a file this script fully controls.
 */
function assertWellFormed(xml) {
  const comments = [...xml.matchAll(/<!--([\s\S]*?)-->/g)];
  for (const [, body] of comments) {
    if (body.includes('--')) {
      return 'an XML comment contains "--", which is forbidden and makes the whole '
        + 'document unparseable';
    }
  }
  if (/<!--(?![\s\S]*?-->)/.test(xml)) return 'an XML comment is never closed';

  // Strip comments, then every URL must be entity-safe.
  const body = xml.replace(/<!--[\s\S]*?-->/g, '');
  for (const [, loc] of body.matchAll(/<loc>([^<]*)<\/loc>/g)) {
    if (/&(?!(amp|lt|gt|quot|apos);)/.test(loc)) {
      return `a <loc> contains a raw "&": ${loc}`;
    }
  }

  const opens = (body.match(/<url>/g) || []).length;
  const closes = (body.match(/<\/url>/g) || []).length;
  if (opens !== closes) return `${opens} <url> open tags but ${closes} closing tags`;
  if (!/<\/urlset>\s*$/.test(body)) return 'the document does not end with </urlset>';

  return null;
}

function main() {
  const { entries, problems, articleCount } = buildEntries();
  const auditProblems = audit(entries);
  const all = [...problems, ...auditProblems];

  if (all.length > 0) {
    console.error('REFUSING TO WRITE: the sitemap would be wrong');
    for (const p of all) console.error(`  - ${p}`);
    process.exit(1);
  }

  const generated = renderXml(entries);

  /*
   * WELL-FORMEDNESS IS CHECKED BEFORE WRITING, not assumed.
   *
   * An unparseable sitemap is rejected by a crawler in full, and nothing else in this
   * pipeline ever reads the file as XML -- `validate-seo.mjs` matches `<loc>` with a
   * regex, which finds the URLs perfectly well inside a document no parser will accept.
   * That is exactly how the `--` in the original header survived review.
   */
  const malformed = assertWellFormed(generated);
  if (malformed !== null) {
    console.error(`REFUSING TO WRITE: the sitemap is not well-formed XML -- ${malformed}`);
    process.exit(1);
  }

  const existing = fs.existsSync(TARGET) ? fs.readFileSync(TARGET, 'utf-8') : null;
  const same = existing !== null
    && existing.replace(/\r\n/g, '\n') === generated.replace(/\r\n/g, '\n');

  if (process.argv.includes('--check')) {
    if (same) {
      console.log(`sitemap.xml is up to date (${entries.length} URLs, ${articleCount} article(s))`);
      process.exit(0);
    }
    console.error('sitemap.xml is STALE. Run: node scripts/generate-sitemap.mjs');
    process.exit(1);
  }

  fs.writeFileSync(TARGET, generated, 'utf-8');
  console.log(
    `wrote public/sitemap.xml  (${generated.length} bytes, ${entries.length} URLs, `
    + `${articleCount} published article(s), `
    + `${entries.filter((e) => e.lastmod !== null).length} with lastmod)`,
  );
}

main();
