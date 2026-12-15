/**
 * src/lib/blog/index.js — the content index.
 *
 * ONE RULE GOVERNS THIS FILE: everything public reads `publishedArticles()`, and nothing
 * public reads `allArticles()`. Drafts exist in the module graph because the validator has to
 * check them and because an author needs to preview one in `npm run dev`; they must not
 * reach the sitemap, the RSS feed, the search index, related-article lists or a route that
 * resolves. `tests/unit/blogContent.test.js` asserts each of those separately rather than
 * trusting this comment.
 *
 * WHY `import.meta.glob` WITH `eager: true`, AND WHEN TO STOP
 * ----------------------------------------------------------
 * Eager globbing pulls every article's compiled component into the blog chunk, so the chunk
 * grows with the archive. That is acceptable *because the entire `/blog` subtree is lazily
 * loaded behind `Suspense`*, exactly as the other public routes already are, so none of it
 * reaches the authenticated trading application's bundle. It is not acceptable forever.
 *
 * THRESHOLD: at roughly 25 articles, or when the blog chunk passes ~150 kB gzipped, replace
 * this with a build-time generated index (metadata as JSON) plus `import()` per article.
 * That is a mechanical change behind the functions below, which is why they are the only
 * thing the components use. Recorded here rather than left as a surprise.
 *
 * Reading time is computed from the RAW source, not the compiled component, which is why
 * there are two globs. The compiled module cannot be word-counted: by then the prose is JSX
 * calls and the code fences are highlighted markup.
 */

import { CATEGORY_SLUGS, categoryBySlug } from './categories.js';
import { readingTimeFor, validateArticle } from './schema.js';

const MODULES = import.meta.glob('../../content/blog/*.mdx', { eager: true });
const SOURCES = import.meta.glob('../../content/blog/*.mdx', {
  eager: true,
  query: '?raw',
  import: 'default',
});

/**
 * @typedef {object} Article
 * @property {string} slug
 * @property {string} title
 * @property {string} description
 * @property {string} excerpt
 * @property {string} category        category slug
 * @property {string[]} tags
 * @property {string} author
 * @property {string} publishedAt     YYYY-MM-DD
 * @property {string} [updatedAt]
 * @property {string} [image]
 * @property {string} [imageAlt]
 * @property {string[]} [related]      explicit slugs, highest priority in relatedArticles
 * @property {boolean} draft
 * @property {number} readingTime     whole minutes
 * @property {string} filename
 * @property {Function} Component     the compiled MDX component
 */

function build() {
  const articles = [];
  for (const [filename, mod] of Object.entries(MODULES)) {
    const frontmatter = mod.frontmatter ?? null;
    if (frontmatter === null || typeof frontmatter !== 'object') {
      // Kept in the list with draft:true so the validator reports it instead of this file
      // throwing during a render. A broken article must fail a test, not a page.
      articles.push({
        slug: filename.replace(/^.*[/\\]/, '').replace(/\.mdx$/, ''),
        filename,
        draft: true,
        malformed: true,
        tags: [],
        readingTime: 1,
        Component: mod.default,
      });
      continue;
    }
    articles.push({
      ...frontmatter,
      // `draft` is NOT defaulted to false. A missing or non-boolean value becomes a draft,
      // so an article can only be published by saying so explicitly.
      draft: frontmatter.draft !== false,
      tags: Array.isArray(frontmatter.tags) ? frontmatter.tags : [],
      readingTime: readingTimeFor(SOURCES[filename] ?? ''),
      filename,
      Component: mod.default,
    });
  }
  // Newest first, slug as the tie-break so the order is stable across builds rather than
  // dependent on filesystem enumeration.
  return Object.freeze(
    articles.sort((a, b) => {
      const byDate = String(b.publishedAt ?? '').localeCompare(String(a.publishedAt ?? ''));
      return byDate !== 0 ? byDate : String(a.slug).localeCompare(String(b.slug));
    }),
  );
}

const ARTICLES = build();

/** Every article including drafts and malformed ones. For validation and dev preview only. */
export function allArticles() {
  return ARTICLES;
}

/** Articles cleared for publication, newest first. The only list public surfaces may use. */
export function publishedArticles() {
  return ARTICLES.filter((a) => a.draft === false && a.malformed !== true);
}

/**
 * One published article, or `null`.
 *
 * `includeDrafts` exists for `npm run dev` previews and is never passed by a route in a
 * production build -- `import.meta.env.DEV` guards the only call site.
 */
export function articleBySlug(slug, { includeDrafts = false } = {}) {
  const pool = includeDrafts ? ARTICLES : publishedArticles();
  return pool.find((a) => a.slug === slug) ?? null;
}

/** Published articles in a category, newest first. */
export function articlesInCategory(categorySlug) {
  return publishedArticles().filter((a) => a.category === categorySlug);
}

/**
 * Categories that actually have published articles, with their counts.
 *
 * This is the function that stops an empty category becoming a route or a navigation link.
 */
export function activeCategories() {
  const counts = new Map();
  for (const article of publishedArticles()) {
    counts.set(article.category, (counts.get(article.category) ?? 0) + 1);
  }
  return CATEGORY_SLUGS
    .filter((slug) => counts.has(slug))
    .map((slug) => ({ ...categoryBySlug(slug), count: counts.get(slug) }));
}

/**
 * Related articles, best match first.
 *
 * Ranking, in order: an explicit `related` slug from the author, then a shared category,
 * then the number of shared tags. Explicit beats computed because an author stating the next
 * step in a learning sequence knows something a tag overlap does not.
 *
 * Never returns the article itself and never returns a draft.
 */
export function relatedArticles(slug, limit = 3) {
  const article = articleBySlug(slug);
  if (article === null) return [];
  const explicit = new Set(Array.isArray(article.related) ? article.related : []);
  const tags = new Set(article.tags);

  return publishedArticles()
    .filter((candidate) => candidate.slug !== slug)
    .map((candidate) => {
      const shared = candidate.tags.filter((t) => tags.has(t)).length;
      let score = shared;
      if (candidate.category === article.category) score += 10;
      if (explicit.has(candidate.slug)) score += 100;
      return { candidate, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score
      || String(b.candidate.publishedAt).localeCompare(String(a.candidate.publishedAt)))
    .slice(0, limit)
    .map((entry) => entry.candidate);
}

/**
 * The client-side search corpus.
 *
 * Published only, and built from metadata rather than body text: the body is compiled JSX by
 * this point, and shipping a second plain-text copy of every article purely to search it
 * would double the payload for a marginal recall gain.
 */
export function searchIndex() {
  return publishedArticles().map((a) => ({
    slug: a.slug,
    title: a.title,
    description: a.description,
    category: a.category,
    categoryName: categoryBySlug(a.category)?.name ?? a.category,
    tags: a.tags,
    readingTime: a.readingTime,
    publishedAt: a.publishedAt,
    haystack: [a.title, a.description, a.excerpt, categoryBySlug(a.category)?.name ?? '', ...a.tags]
      .join(' ')
      .toLowerCase(),
  }));
}

/**
 * Search published articles.
 *
 * Every whitespace-separated term must appear somewhere in the record (AND, not OR), because
 * "grid risk" should narrow rather than widen. Title matches outrank body matches.
 */
export function searchArticles(query, index = searchIndex()) {
  const terms = String(query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  return index
    .filter((record) => terms.every((term) => record.haystack.includes(term)))
    .map((record) => {
      const title = record.title.toLowerCase();
      return { record, score: terms.filter((t) => title.includes(t)).length };
    })
    .sort((a, b) => b.score - a.score
      || String(b.record.publishedAt).localeCompare(String(a.record.publishedAt)))
    .map((entry) => entry.record);
}

/** Every validation problem across the whole archive. Empty means the archive is sound. */
export function validateArchive() {
  const problems = [];
  const seen = new Map();
  for (const article of ARTICLES) {
    problems.push(...validateArticle(
      article.malformed ? null : stripDerived(article),
      { filename: article.filename, knownCategories: CATEGORY_SLUGS },
    ));
    if (seen.has(article.slug)) {
      problems.push(`duplicate slug '${article.slug}' in ${article.filename} and ${seen.get(article.slug)}`);
    }
    seen.set(article.slug, article.filename);
  }
  // An explicit `related` slug pointing at nothing publishable is a dead link on a finished
  // page, so it fails here rather than rendering as an empty list.
  for (const article of publishedArticles()) {
    for (const ref of article.related ?? []) {
      if (articleBySlug(ref) === null) {
        problems.push(`${article.filename}: related slug '${ref}' is not a published article`);
      }
    }
  }
  return problems;
}

/**
 * Remove the fields this module derives, so the validator only sees declared frontmatter.
 *
 * An explicit key list rather than destructuring-and-discarding: the latter reads as four
 * unused bindings, and a reader cannot tell whether that is deliberate or a leftover.
 */
const DERIVED_FIELDS = ['readingTime', 'filename', 'Component', 'malformed'];

function stripDerived(article) {
  const frontmatter = {};
  for (const [key, value] of Object.entries(article)) {
    if (!DERIVED_FIELDS.includes(key)) frontmatter[key] = value;
  }
  return frontmatter;
}

export default {
  allArticles,
  publishedArticles,
  articleBySlug,
  articlesInCategory,
  activeCategories,
  relatedArticles,
  searchIndex,
  searchArticles,
  validateArchive,
};
