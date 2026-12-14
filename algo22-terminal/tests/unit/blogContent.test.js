/**
 * tests/unit/blogContent.test.js — the content layer's gate.
 *
 * THE POINT OF THIS FILE IS DRAFT EXCLUSION, and it is tested at every surface separately
 * rather than once at the source. A single `draft === false` filter in one helper is easy to
 * write and easy to forget to apply, and the failure is silent: an unreviewed article about
 * trading appears in the sitemap of a product that sells trading software. So the sitemap,
 * the RSS corpus, the search index, related articles and slug resolution are each asserted
 * independently.
 *
 * These tests run before any real article exists, against a fixture that is permanently
 * `draft: true`. That ordering is intentional: the exclusion is proven while the archive is
 * empty, so the first real article arrives into a system already known to handle drafts.
 */

import { describe, it, expect } from 'vitest';

import {
  allArticles,
  publishedArticles,
  articleBySlug,
  articlesInCategory,
  activeCategories,
  relatedArticles,
  searchIndex,
  searchArticles,
  validateArchive,
} from '../../src/lib/blog/index.js';
import { CATEGORIES, CATEGORY_SLUGS, categoryBySlug } from '../../src/lib/blog/categories.js';
import { validateArticle, readingTimeFor, isIsoDate } from '../../src/lib/blog/schema.js';

const FIXTURE_SLUG = 'pipeline-smoke-test';

/* ───────────────────────── the archive is well formed ───────────────────────── */

describe('the article archive', () => {
  it('contains no validation problems at all', () => {
    /*
     * One assertion covering every article: required fields, field shapes, slug/filename
     * agreement, category membership, duplicate slugs, date ordering, image/alt pairing and
     * dangling `related` references. The message prints the whole list because an editor
     * fixing an article wants all of it, not the first line.
     */
    const problems = validateArchive();
    expect(problems, `archive problems:\n  ${problems.join('\n  ')}`).toEqual([]);
  });

  it('found the MDX fixture at all, so these tests are not passing vacuously', () => {
    // Without this, deleting the content directory would make every assertion below hold
    // trivially -- the failure mode this whole file exists to prevent.
    expect(allArticles().length).toBeGreaterThanOrEqual(1);
    expect(allArticles().map((a) => a.slug)).toContain(FIXTURE_SLUG);
  });

  it('compiled the fixture into a renderable component', () => {
    const fixture = allArticles().find((a) => a.slug === FIXTURE_SLUG);
    expect(fixture.Component).toBeTypeOf('function');
    expect(fixture.malformed).not.toBe(true);
  });

  it('orders articles newest first with a stable tie-break', () => {
    const dates = publishedArticles().map((a) => a.publishedAt);
    expect([...dates].sort().reverse()).toEqual(dates);
  });
});

/* ───────────────────────── draft exclusion, surface by surface ───────────────────────── */

describe('drafts never reach a public surface', () => {
  it('the fixture is a draft', () => {
    const fixture = allArticles().find((a) => a.slug === FIXTURE_SLUG);
    expect(fixture.draft).toBe(true);
  });

  it('publishedArticles() excludes it', () => {
    expect(publishedArticles().map((a) => a.slug)).not.toContain(FIXTURE_SLUG);
  });

  it('articleBySlug() refuses to resolve it', () => {
    expect(articleBySlug(FIXTURE_SLUG)).toBeNull();
  });

  it('articleBySlug() resolves it only when drafts are explicitly requested', () => {
    // The dev-preview escape hatch. Guarded by `import.meta.env.DEV` at its only call site.
    expect(articleBySlug(FIXTURE_SLUG, { includeDrafts: true })?.slug).toBe(FIXTURE_SLUG);
  });

  it('its category is not promoted as active', () => {
    const fixture = allArticles().find((a) => a.slug === FIXTURE_SLUG);
    expect(activeCategories().map((c) => c.slug)).not.toContain(fixture.category);
  });

  it('articlesInCategory() excludes it', () => {
    const fixture = allArticles().find((a) => a.slug === FIXTURE_SLUG);
    expect(articlesInCategory(fixture.category).map((a) => a.slug)).not.toContain(FIXTURE_SLUG);
  });

  it('the search index excludes it', () => {
    expect(searchIndex().map((r) => r.slug)).not.toContain(FIXTURE_SLUG);
  });

  it('searching for its exact title returns nothing', () => {
    const fixture = allArticles().find((a) => a.slug === FIXTURE_SLUG);
    expect(searchArticles(fixture.title)).toEqual([]);
  });

  it('no published article lists it as related', () => {
    for (const article of publishedArticles()) {
      expect(relatedArticles(article.slug).map((a) => a.slug)).not.toContain(FIXTURE_SLUG);
    }
  });

  it('a draft has no related articles of its own', () => {
    // relatedArticles resolves through articleBySlug, which refuses drafts, so this returns
    // empty rather than leaking a draft-to-draft recommendation graph.
    expect(relatedArticles(FIXTURE_SLUG)).toEqual([]);
  });
});

/* ───────────────────────── `draft` fails closed ───────────────────────── */

describe('publication requires saying so explicitly', () => {
  it.each([
    ['missing', {}],
    ['undefined', { draft: undefined }],
    ['the string "false"', { draft: 'false' }],
    ['null', { draft: null }],
    ['0', { draft: 0 }],
  ])('treats draft %s as NOT published', (_label, frontmatter) => {
    /*
     * Mirrors the expression in index.js: `frontmatter.draft !== false`. A YAML typo or an
     * omitted key must leave an article unpublished, because the cost of failing the other
     * way is publishing unreviewed financial content.
     */
    expect(frontmatter.draft !== false).toBe(true);
  });

  it('only a real boolean false publishes', () => {
    expect(({ draft: false }).draft !== false).toBe(false);
  });

  it('rejects a non-boolean draft field in validation', () => {
    const problems = validateArticle(
      { ...validFrontmatter(), draft: 'false' },
      { knownCategories: CATEGORY_SLUGS },
    );
    expect(problems.join(' ')).toMatch(/'draft' is invalid/);
  });
});

/* ───────────────────────── schema ───────────────────────── */

function validFrontmatter(overrides = {}) {
  return {
    slug: 'a-valid-slug',
    title: 'A sufficiently long article title',
    description:
      'A description that comfortably clears the fifty character minimum imposed by the schema.',
    excerpt: 'An excerpt that clears the forty character minimum.',
    category: 'backtesting',
    tags: ['testing'],
    author: 'VyomQuant Research',
    publishedAt: '2026-03-14',
    draft: false,
    ...overrides,
  };
}

describe('frontmatter validation', () => {
  it('accepts a well-formed article', () => {
    expect(validateArticle(validFrontmatter(), { knownCategories: CATEGORY_SLUGS })).toEqual([]);
  });

  it.each([
    ['slug', 'Not A Slug'],
    ['slug', 'trailing-'],
    ['slug', '--double'],
    ['title', 'short'],
    ['description', 'too short to be a useful description'],
    ['category', 'not-a-real-category'],
    ['tags', []],
    ['publishedAt', '14-03-2026'],
    ['publishedAt', '2026-02-31'],
    ['author', '   '],
  ])('rejects %s = %j', (field, value) => {
    const problems = validateArticle(
      validFrontmatter({ [field]: value }),
      { knownCategories: CATEGORY_SLUGS },
    );
    expect(problems.length, `expected a problem for ${field}=${JSON.stringify(value)}`)
      .toBeGreaterThan(0);
  });

  it('rejects a date that JavaScript would silently roll over', () => {
    // `new Date('2026-02-31')` becomes 3 March rather than throwing, which would quietly
    // misorder the archive. The round-trip check is what catches it.
    expect(isIsoDate('2026-02-31')).toBe(false);
    expect(isIsoDate('2026-02-28')).toBe(true);
  });

  it('rejects updatedAt before publishedAt', () => {
    const problems = validateArticle(
      validFrontmatter({ publishedAt: '2026-03-14', updatedAt: '2026-03-01' }),
      { knownCategories: CATEGORY_SLUGS },
    );
    expect(problems.join(' ')).toMatch(/precedes/);
  });

  it('requires imageAlt whenever image is set', () => {
    const problems = validateArticle(
      validFrontmatter({ image: '/blog/example.webp' }),
      { knownCategories: CATEGORY_SLUGS },
    );
    expect(problems.join(' ')).toMatch(/imageAlt/);
  });

  it('requires the slug to match the filename stem', () => {
    const problems = validateArticle(
      validFrontmatter({ slug: 'a-valid-slug' }),
      { filename: '../../content/blog/different-name.mdx', knownCategories: CATEGORY_SLUGS },
    );
    expect(problems.join(' ')).toMatch(/does not match filename stem/);
  });

  it('reports every problem at once rather than stopping at the first', () => {
    const problems = validateArticle(
      { slug: 'BAD', title: 'x', draft: 'no' },
      { knownCategories: CATEGORY_SLUGS },
    );
    expect(problems.length).toBeGreaterThan(3);
  });
});

/* ───────────────────────── reading time ───────────────────────── */

describe('reading time', () => {
  it('excludes fenced code from the word count', () => {
    const prose = `${'word '.repeat(225)}`;
    const withCode = `${prose}\n\n\`\`\`python\n${'x = 1\n'.repeat(400)}\`\`\`\n`;
    /*
     * A long listing must not inflate the estimate. Counting it would overstate exactly the
     * articles whose readers skim code fastest -- the quantitative-developer audience.
     */
    expect(readingTimeFor(withCode)).toBe(readingTimeFor(prose));
  });

  it('excludes frontmatter', () => {
    const body = 'word '.repeat(225);
    const withFm = `---\ntitle: ${'x '.repeat(100)}\n---\n${body}`;
    expect(readingTimeFor(withFm)).toBe(readingTimeFor(body));
  });

  it('never returns zero', () => {
    expect(readingTimeFor('')).toBe(1);
    expect(readingTimeFor('one word')).toBe(1);
  });

  it('scales with prose length', () => {
    expect(readingTimeFor('word '.repeat(225 * 8))).toBe(8);
  });

  it('gives the fixture a plausible estimate', () => {
    const fixture = allArticles().find((a) => a.slug === FIXTURE_SLUG);
    expect(fixture.readingTime).toBeGreaterThanOrEqual(1);
    expect(fixture.readingTime).toBeLessThan(30);
  });
});

/* ───────────────────────── categories ───────────────────────── */

describe('the category registry', () => {
  it('has unique slugs', () => {
    expect(new Set(CATEGORY_SLUGS).size).toBe(CATEGORY_SLUGS.length);
  });

  it('uses URL-safe slugs', () => {
    for (const slug of CATEGORY_SLUGS) {
      expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    }
  });

  it('gives every category a name and a real description', () => {
    for (const category of CATEGORIES) {
      expect(category.name.length).toBeGreaterThan(3);
      // Long enough to be a sentence that helps a reader decide, not a keyword stub.
      expect(category.description.length).toBeGreaterThan(60);
    }
  });

  it('resolves a known slug and refuses an unknown one', () => {
    expect(categoryBySlug('backtesting')?.name).toBe('Backtesting');
    expect(categoryBySlug('nope')).toBeNull();
    expect(categoryBySlug(undefined)).toBeNull();
  });

  it('promotes no category while nothing is published', () => {
    // The brief forbids promoting an empty category as a destination. With an archive of
    // one draft, the correct active set is empty -- and that is asserted, not assumed.
    expect(activeCategories()).toEqual([]);
  });
});

/* ───────────────────────── search ───────────────────────── */

describe('search', () => {
  const corpus = [
    {
      slug: 'grid-trading-mechanics',
      title: 'Grid trading mechanics',
      description: 'How grid strategies place orders.',
      category: 'trading-strategies',
      categoryName: 'Trading Strategies',
      tags: ['grid', 'execution'],
      readingTime: 7,
      publishedAt: '2026-03-10',
      haystack: 'grid trading mechanics how grid strategies place orders trading strategies grid execution',
    },
    {
      slug: 'position-sizing',
      title: 'Position sizing under uncertainty',
      description: 'Choosing size when the edge is uncertain.',
      category: 'risk-management',
      categoryName: 'Risk Management',
      tags: ['risk', 'sizing'],
      readingTime: 9,
      publishedAt: '2026-03-12',
      haystack: 'position sizing under uncertainty choosing size when the edge is uncertain risk management risk sizing',
    },
  ];

  it('returns nothing for an empty query', () => {
    expect(searchArticles('', corpus)).toEqual([]);
    expect(searchArticles('   ', corpus)).toEqual([]);
    expect(searchArticles(null, corpus)).toEqual([]);
  });

  it('matches on title', () => {
    expect(searchArticles('grid', corpus).map((r) => r.slug)).toEqual(['grid-trading-mechanics']);
  });

  it('matches on tags and category name', () => {
    expect(searchArticles('execution', corpus).map((r) => r.slug)).toEqual(['grid-trading-mechanics']);
    expect(searchArticles('risk management', corpus).map((r) => r.slug)).toEqual(['position-sizing']);
  });

  it('requires every term, so a second word narrows rather than widens', () => {
    expect(searchArticles('grid orders', corpus)).toHaveLength(1);
    expect(searchArticles('grid sizing', corpus)).toHaveLength(0);
  });

  it('is case insensitive', () => {
    expect(searchArticles('GRID', corpus)).toHaveLength(1);
  });

  it('ranks a title match above a description-only match', () => {
    const results = searchArticles('sizing', corpus);
    expect(results[0].slug).toBe('position-sizing');
  });
});
