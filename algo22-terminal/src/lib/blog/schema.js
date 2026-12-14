/**
 * src/lib/blog/schema.js — what an article's frontmatter must contain, and why.
 *
 * THIS FILE IS A GATE, NOT A TYPE HINT. `validateArticle` is run over every `.mdx` file by
 * `tests/unit/blogContent.test.js`, so a malformed article fails the suite rather than
 * rendering a page with an empty `<title>` or a canonical pointing at nothing.
 *
 * THE RULE THAT MATTERS MOST IS `draft`. An article is published only when `draft` is
 * explicitly `false`. A missing `draft` key is treated as a DRAFT, not as published --
 * fail-closed, because the failure mode in the other direction is publishing something
 * nobody reviewed under a brand that sells trading software. Everything downstream
 * (sitemap, RSS, search index, related articles, prerender) reads `publishedArticles()`,
 * never the raw list.
 */

/** Words per minute used for the reading-time estimate. */
export const WORDS_PER_MINUTE = 225;

/**
 * Fields every article must declare, with the check each one has to pass.
 *
 * `slug` is deliberately NOT derived from the filename. A filename is a convenience for the
 * person editing; the slug is a permanent public URL, and deriving one from the other means
 * renaming a file silently breaks every inbound link and the canonical with it. Declaring it
 * makes the URL an explicit editorial decision. `validateArticle` still asserts the two
 * agree, so the convenience holds without the coupling.
 */
const REQUIRED = {
  slug: (v) => typeof v === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(v),
  title: (v) => typeof v === 'string' && v.trim().length >= 10 && v.length <= 120,
  description: (v) => typeof v === 'string' && v.trim().length >= 50 && v.length <= 200,
  excerpt: (v) => typeof v === 'string' && v.trim().length >= 40,
  category: (v) => typeof v === 'string' && v.length > 0,
  tags: (v) => Array.isArray(v) && v.length > 0 && v.every((t) => typeof t === 'string' && t.length > 0),
  author: (v) => typeof v === 'string' && v.trim().length > 0,
  publishedAt: (v) => typeof v === 'string' && isIsoDate(v),
  draft: (v) => typeof v === 'boolean',
};

/** Optional fields, validated only when present. */
const OPTIONAL = {
  updatedAt: (v) => typeof v === 'string' && isIsoDate(v),
  image: (v) => typeof v === 'string' && v.startsWith('/'),
  imageAlt: (v) => typeof v === 'string' && v.trim().length >= 10,
  seoTitle: (v) => typeof v === 'string' && v.length <= 120,
  seoDescription: (v) => typeof v === 'string' && v.length <= 200,
  related: (v) => Array.isArray(v) && v.every((s) => typeof s === 'string'),
};

/**
 * A strict `YYYY-MM-DD` check.
 *
 * `new Date('2026-02-31')` does not throw in JavaScript -- it rolls over to 3 March -- so
 * parsing alone would accept a date that does not exist and then silently misorder the
 * archive. Round-tripping through `toISOString` is what catches it.
 */
export function isIsoDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return false;
  return parsed.toISOString().slice(0, 10) === value;
}

/**
 * Estimate reading time from raw MDX source.
 *
 * Fenced code is EXCLUDED rather than counted. A 60-line Python listing is not read at
 * 225 words per minute, and counting it inflates the estimate on exactly the articles whose
 * readers skim code fastest. Frontmatter, import statements and JSX tags are stripped for
 * the same reason: they are not prose.
 *
 * @param {string} source raw `.mdx` file contents
 * @returns {number} whole minutes, minimum 1
 */
export function readingTimeFor(source) {
  const prose = String(source)
    .replace(/^---\n[\s\S]*?\n---\n/, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`]*`/g, ' ')
    .replace(/^import .*$/gm, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    .replace(/\$[^$\n]*\$/g, ' ');
  const words = prose.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  return Math.max(1, Math.round(words.length / WORDS_PER_MINUTE));
}

/**
 * Validate one article's frontmatter.
 *
 * Returns ALL problems rather than throwing on the first. An editor fixing an article wants
 * the whole list, not one error per build.
 *
 * @param {object} frontmatter
 * @param {{filename?: string, knownCategories?: string[]}} [context]
 * @returns {string[]} empty when valid
 */
export function validateArticle(frontmatter, context = {}) {
  const problems = [];
  const where = context.filename ? `${context.filename}: ` : '';

  if (frontmatter === null || typeof frontmatter !== 'object') {
    return [`${where}frontmatter is missing or not an object`];
  }

  for (const [field, check] of Object.entries(REQUIRED)) {
    if (!(field in frontmatter)) {
      problems.push(`${where}missing required field '${field}'`);
      continue;
    }
    if (!check(frontmatter[field])) {
      problems.push(`${where}field '${field}' is invalid: ${JSON.stringify(frontmatter[field])}`);
    }
  }

  for (const [field, check] of Object.entries(OPTIONAL)) {
    if (field in frontmatter && !check(frontmatter[field])) {
      problems.push(`${where}optional field '${field}' is invalid: ${JSON.stringify(frontmatter[field])}`);
    }
  }

  // An image without alt text is an accessibility failure that reaches production as a
  // silently undescribed hero on every share card, so the pair is required together.
  if (frontmatter.image && !frontmatter.imageAlt) {
    problems.push(`${where}'image' is set but 'imageAlt' is missing`);
  }

  if (frontmatter.updatedAt && frontmatter.publishedAt
      && isIsoDate(frontmatter.updatedAt) && isIsoDate(frontmatter.publishedAt)
      && frontmatter.updatedAt < frontmatter.publishedAt) {
    problems.push(`${where}'updatedAt' (${frontmatter.updatedAt}) precedes 'publishedAt' (${frontmatter.publishedAt})`);
  }

  if (context.knownCategories && frontmatter.category
      && !context.knownCategories.includes(frontmatter.category)) {
    problems.push(
      `${where}category '${frontmatter.category}' is not in the registry `
      + `(${context.knownCategories.join(', ')})`,
    );
  }

  if (context.filename && typeof frontmatter.slug === 'string') {
    const stem = context.filename.replace(/^.*[/\\]/, '').replace(/\.mdx$/, '');
    if (stem !== frontmatter.slug) {
      problems.push(`${where}slug '${frontmatter.slug}' does not match filename stem '${stem}'`);
    }
  }

  return problems;
}

export default { validateArticle, readingTimeFor, isIsoDate, WORDS_PER_MINUTE };
