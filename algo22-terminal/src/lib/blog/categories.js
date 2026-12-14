/**
 * src/lib/blog/categories.js — the category registry.
 *
 * DEFINING A CATEGORY HERE DOES NOT CREATE A PAGE. `src/lib/blog/index.js` only routes and
 * links a category once it has at least one PUBLISHED article. That split is deliberate: the
 * brief forbids promoting an empty category as a destination, and an SEO landing page with
 * no content is the thin-content pattern search engines demote. So this file answers "what
 * may an article be filed under", and the index answers "what exists".
 *
 * `description` is written for a reader deciding whether to click, not for a keyword target.
 * Each one says what the category contains in plain language, per the design system's rule
 * that copy is design content.
 */

/**
 * @typedef {object} Category
 * @property {string} slug     URL segment, also the frontmatter value
 * @property {string} name     display name
 * @property {string} description one sentence, shown on the category page and in its meta
 */

/** @type {readonly Category[]} */
export const CATEGORIES = Object.freeze([
  Object.freeze({
    slug: 'algorithmic-trading',
    name: 'Algorithmic Trading',
    description:
      'How automated trading systems are structured, from signal generation through order '
      + 'placement, and what separates a rule from a strategy.',
  }),
  Object.freeze({
    slug: 'crypto-markets',
    name: 'Cryptocurrency Markets',
    description:
      'Market structure specific to crypto: exchange mechanics, funding rates, liquidity, '
      + 'and the ways these markets differ from traditional venues.',
  }),
  Object.freeze({
    slug: 'quantitative-finance',
    name: 'Quantitative Finance',
    description:
      'The statistics and mathematics underneath systematic trading, explained with the '
      + 'assumptions each method depends on.',
  }),
  Object.freeze({
    slug: 'trading-strategies',
    name: 'Trading Strategies',
    description:
      'Specific strategy families — trend, mean reversion, grid, breakout — with their '
      + 'mechanics, failure modes and the conditions each one needs.',
  }),
  Object.freeze({
    slug: 'backtesting',
    name: 'Backtesting',
    description:
      'Testing a strategy against history without fooling yourself: data handling, costs, '
      + 'validation design, and the biases that make results look better than they are.',
  }),
  Object.freeze({
    slug: 'risk-management',
    name: 'Risk Management',
    description:
      'Position sizing, drawdown, leverage and capital preservation — the part of a trading '
      + 'system that decides whether it survives.',
  }),
  Object.freeze({
    slug: 'trading-automation',
    name: 'Trading Automation',
    description:
      'Running strategies unattended: scheduling, execution, reconciliation, and what to do '
      + 'when the exchange disagrees with your records.',
  }),
  Object.freeze({
    slug: 'strategy-development',
    name: 'Strategy Development',
    description:
      'Taking an idea from hypothesis to validated system, including how to decide a '
      + 'strategy is not worth pursuing.',
  }),
  Object.freeze({
    slug: 'trading-infrastructure',
    name: 'Trading Infrastructure',
    description:
      'The engineering a trading system rests on: market data, APIs, latency, state and '
      + 'failure handling.',
  }),
]);

const BY_SLUG = new Map(CATEGORIES.map((c) => [c.slug, c]));

/** Every category slug an article may declare. Used by the frontmatter validator. */
export const CATEGORY_SLUGS = Object.freeze(CATEGORIES.map((c) => c.slug));

/**
 * @param {unknown} slug
 * @returns {Category | null}
 */
export function categoryBySlug(slug) {
  return BY_SLUG.get(slug) ?? null;
}

export default { CATEGORIES, CATEGORY_SLUGS, categoryBySlug };
