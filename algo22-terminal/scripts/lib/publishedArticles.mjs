/**
 * scripts/lib/publishedArticles.mjs — the one place a build script asks what is published.
 *
 * WHY THIS MODULE EXISTS
 * ======================
 * `generate-sitemap.mjs` and `generate-rss.mjs` both need the published-article set, and
 * writing the frontmatter parser twice would be exactly the duplicate content index this
 * work is supposed to avoid: two parsers drift, and the first symptom is a sitemap and a
 * feed that disagree about what the publication contains.
 *
 * WHY IT DOES NOT IMPORT src/lib/blog/index.js
 * ===========================================
 * That is the real article index and it would be the right thing to call, but it is built
 * on `import.meta.glob`, which exists only inside Vite. A Node script cannot import it, and
 * running a Vite build so a text file can read nine frontmatter blocks would make the
 * sitemap depend on a bundler.
 *
 * So this reads the same `.mdx` files and imports the REAL validator from
 * `src/lib/blog/schema.js`, which is plain JavaScript. A malformed article is excluded here
 * for exactly the reason the application excludes it, rather than for a second opinion about
 * what "valid" means.
 *
 * THE PUBLICATION RULE IS FAIL-CLOSED, copied verbatim from `publishedArticles()`:
 * `draft === false` and nothing else. A missing `draft` key is a draft. The failure in the
 * other direction is publishing something nobody reviewed under a brand that sells trading
 * software, so exclusion has to be the default.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateArticle } from '../../src/lib/blog/schema.js';
import { CATEGORIES } from '../../src/lib/blog/categories.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const CONTENT_DIR = path.resolve(HERE, '../../src/content/blog');

/** Category slugs, for the validator's `knownCategories` check. */
export function knownCategories() {
  if (Array.isArray(CATEGORIES)) {
    return CATEGORIES.map((c) => (typeof c === 'string' ? c : c.slug)).filter(Boolean);
  }
  return Object.keys(CATEGORIES || {});
}

/**
 * Parse one `.mdx` file's YAML frontmatter.
 *
 * Deliberately small: the frontmatter here is flat scalars plus two string lists (`tags`,
 * `related`), and adding a YAML dependency to read that would be a supply-chain decision
 * taken for a sitemap. `validateArticle` judges the result, so a field this misreads fails
 * validation rather than passing quietly.
 *
 * NORMALISES LINE ENDINGS FIRST. `core.autocrlf` is true in this repository and `.mdx`
 * carries no `.gitattributes` rule, so a Windows checkout delivers `---\r\n`. An earlier
 * version matched `/^---\n/` and reported "no frontmatter block" for a perfectly well formed
 * file, which then refused the build on Windows only. A content parser has no business
 * caring which OS cloned the repository.
 */
export function parseFrontmatter(source, filename) {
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
 * Every genuinely published article, newest first, plus anything wrong.
 *
 * A DRAFT IS NOT A PROBLEM. It is excluded, and that is the normal state of an article
 * nobody has approved; reporting it would train whoever runs the build to ignore the
 * output. Only a PUBLISHED article that fails validation is a problem — a file meant to be
 * published and silently absent from the feed is the harder failure to notice.
 *
 * @returns {{articles: object[], problems: string[], draftCount: number}}
 */
export function publishedArticles() {
  if (!fs.existsSync(CONTENT_DIR)) {
    return { articles: [], problems: [], draftCount: 0 };
  }

  const categories = knownCategories();
  const articles = [];
  const problems = [];
  let draftCount = 0;

  for (const name of fs.readdirSync(CONTENT_DIR).sort()) {
    if (!name.endsWith('.mdx')) continue;

    const source = fs.readFileSync(path.join(CONTENT_DIR, name), 'utf-8');
    const frontmatter = parseFrontmatter(source, name);

    if (frontmatter === null) {
      // Unparseable frontmatter is a problem even for a draft: without it there is no way
      // to know it IS a draft, and guessing is the thing the fail-closed rule forbids.
      problems.push(`${name}: no frontmatter block`);
      continue;
    }

    if (frontmatter.draft !== false) {
      draftCount += 1;
      continue;
    }

    const issues = validateArticle(frontmatter, {
      filename: name,
      knownCategories: categories.length > 0 ? categories : undefined,
    });
    if (issues.length > 0) {
      problems.push(...issues);
      continue;
    }

    articles.push(frontmatter);
  }

  articles.sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)));
  return { articles, problems, draftCount };
}

export default { publishedArticles, parseFrontmatter, knownCategories, CONTENT_DIR };
