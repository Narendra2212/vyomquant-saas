/**
 * src/seo/crawlers.js — which crawlers may read this site, and for what.
 *
 * THE DEFECT THIS EXISTS TO PREVENT
 * ================================
 * `robots.txt` groups are NOT inherited. A crawler obeys the most specific group whose
 * `User-agent` matches it and ignores every other group, including `*`. So the moment a
 * named group is added:
 *
 *     User-agent: *
 *     Disallow: /app/
 *
 *     User-agent: OAI-SearchBot
 *     Allow: /
 *
 * `OAI-SearchBot` is no longer told to stay out of `/app/`. It has been handed a blanket
 * allow and the disallows it used to inherit are gone. The file still *reads* as if the
 * private areas are protected, and a validator that only greps for `Disallow: /app/`
 * anywhere in the document still passes — which is what `checkRobots` did before this
 * landed.
 *
 * That is why the rules below are DERIVED rather than written out per group:
 * `buildRobotsTxt` puts the full private-path block into every group it emits, and
 * `assertEveryGroupProtectsPrivatePaths` fails the build if any group lacks it. Adding a
 * crawler cannot silently open `/app/`, because the disallows are not something an author
 * remembers to repeat.
 *
 * SEARCH CRAWLERS AND TRAINING CRAWLERS ARE DIFFERENT THINGS
 * =========================================================
 * Conflating them is the other common error. `GPTBot` is not how ChatGPT Search finds
 * pages; `OAI-SearchBot` is. Blocking `OAI-SearchBot` removes the site from ChatGPT's
 * search results while doing nothing about training. Blocking `GPTBot` declines training
 * use while leaving search discovery intact. Each entry below therefore records its
 * `purpose`, and the policy is set per purpose rather than per vendor.
 *
 * VERIFY BEFORE TRUSTING. A user-agent string is self-declared. Every `verify` link below
 * is the operator's published IP-range or reverse-DNS procedure, which is the only way to
 * tell a real crawler from something wearing its name. See docs/seo/AI-CRAWLER-POLICY.md.
 *
 * THE USER-AGENT LIST GOES STALE. These were taken from each operator's own documentation;
 * the policy doc records when, and the review cadence. A crawler that renames itself is
 * indistinguishable from one that stopped visiting, so this file is a claim about a date,
 * not a permanent truth.
 */

/** What a crawler is being allowed or refused *for*. */
export const PURPOSE = Object.freeze({
  /** Builds a search index, or fetches to answer a search query with a citation. */
  SEARCH: 'search',
  /** Collects pages as training corpus for a foundation model. */
  TRAINING: 'training',
  /** Fetches one page because a user asked that assistant about that URL. */
  USER_FETCH: 'user-fetch',
});

/**
 * The crawlers this project has made a decision about.
 *
 * `allow: true` emits a group with `Allow: /` plus the private-path disallows.
 * `allow: false` emits a group with `Disallow: /`, which is a refusal of the whole site.
 *
 * Anything NOT listed here falls through to the `*` group, which allows public pages and
 * disallows the private areas. That default is deliberate: an unknown crawler is treated
 * as a potential search crawler, because the cost of missing a search engine nobody has
 * heard of yet is higher than the cost of it reading pages that are public anyway.
 */
export const CRAWLERS = Object.freeze([
  // ── Google ────────────────────────────────────────────────────────────────
  {
    userAgent: 'Googlebot',
    operator: 'Google',
    purpose: PURPOSE.SEARCH,
    allow: true,
    note:
      'Google Search, and the crawl that feeds AI Overviews and AI Mode. Blocking this '
      + 'removes the site from Google entirely.',
    verify: 'https://developers.google.com/search/docs/crawling-indexing/verifying-googlebot',
  },
  {
    userAgent: 'Google-Extended',
    operator: 'Google',
    purpose: PURPOSE.TRAINING,
    allow: false,
    note:
      'NOT a crawler. A policy token controlling whether already-crawled content may be '
      + 'used to ground and train Gemini outside Google Search. Refusing it does NOT '
      + 'affect AI Overviews or AI Mode, which are served from the Googlebot crawl; that '
      + 'visibility is governed by Googlebot plus the generative-AI preference in Search '
      + 'Console. Refused to stay consistent with the GPTBot and ClaudeBot decision.',
    verify: 'https://developers.google.com/search/docs/crawling-indexing/overview-google-crawlers',
  },

  // ── Microsoft ─────────────────────────────────────────────────────────────
  {
    userAgent: 'Bingbot',
    operator: 'Microsoft',
    purpose: PURPOSE.SEARCH,
    allow: true,
    note:
      'Bing Search, and the index Microsoft Copilot answers from. Bing AI preferences are '
      + 'configured in Bing Webmaster Tools, not here.',
    verify: 'https://www.bing.com/webmasters/help/verify-bingbot-2195837f',
  },

  // ── OpenAI ────────────────────────────────────────────────────────────────
  {
    userAgent: 'OAI-SearchBot',
    operator: 'OpenAI',
    purpose: PURPOSE.SEARCH,
    allow: true,
    note:
      'Surfacing and linking in ChatGPT Search. This is the one that matters for ChatGPT '
      + 'visibility; it is not used for training.',
    verify: 'https://platform.openai.com/docs/bots',
  },
  {
    userAgent: 'ChatGPT-User',
    operator: 'OpenAI',
    purpose: PURPOSE.USER_FETCH,
    allow: true,
    note:
      'Fetches a page because a ChatGPT user asked about it. Allowed: refusing it means a '
      + 'prospective customer who pastes a VyomQuant URL into ChatGPT gets nothing back.',
    verify: 'https://platform.openai.com/docs/bots',
  },
  {
    userAgent: 'GPTBot',
    operator: 'OpenAI',
    purpose: PURPOSE.TRAINING,
    allow: false,
    note:
      'Training corpus collection. Refused per the conservative training-crawler default. '
      + 'Does not affect ChatGPT Search, which uses OAI-SearchBot.',
    verify: 'https://platform.openai.com/docs/bots',
  },

  // ── Anthropic ─────────────────────────────────────────────────────────────
  {
    userAgent: 'Claude-SearchBot',
    operator: 'Anthropic',
    purpose: PURPOSE.SEARCH,
    allow: true,
    note: 'Indexes pages so Claude can find and cite them when answering a search query.',
    verify: 'https://support.anthropic.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler',
  },
  {
    userAgent: 'Claude-User',
    operator: 'Anthropic',
    purpose: PURPOSE.USER_FETCH,
    allow: true,
    note: 'Fetches a page on behalf of a Claude user who referenced it. Allowed for the '
      + 'same reason as ChatGPT-User.',
    verify: 'https://support.anthropic.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler',
  },
  {
    userAgent: 'ClaudeBot',
    operator: 'Anthropic',
    purpose: PURPOSE.TRAINING,
    allow: false,
    note:
      'Training corpus collection. Refused per the conservative default. Does not affect '
      + 'Claude-SearchBot or Claude-User.',
    verify: 'https://support.anthropic.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler',
  },

  // ── Perplexity ────────────────────────────────────────────────────────────
  {
    userAgent: 'PerplexityBot',
    operator: 'Perplexity',
    purpose: PURPOSE.SEARCH,
    allow: true,
    note: 'Indexes pages so Perplexity can surface and cite them.',
    verify: 'https://docs.perplexity.ai/guides/bots',
  },
]);

/** Crawlers allowed to read the public site. */
export const ALLOWED_CRAWLERS = Object.freeze(CRAWLERS.filter((c) => c.allow));

/** Crawlers refused the whole site. */
export const REFUSED_CRAWLERS = Object.freeze(CRAWLERS.filter((c) => !c.allow));

/**
 * Parse a robots.txt into groups, the way a crawler reads it.
 *
 * A group is one or more consecutive `User-agent:` lines followed by that group's rules.
 * Blank lines and comments separate nothing by themselves -- only a `User-agent:` line
 * after at least one rule starts a new group -- which is the behaviour this has to model to
 * be worth anything.
 *
 * @param {string} text
 * @returns {Array<{userAgents: string[], allow: string[], disallow: string[]}>}
 */
export function parseRobotsGroups(text) {
  const groups = [];
  let current = null;
  let expectingAgents = false;

  for (const raw of String(text).split('\n')) {
    const line = raw.replace(/#.*$/, '').trim();
    if (line === '') continue;

    const match = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (match === null) continue;
    const field = match[1].toLowerCase();
    const value = match[2].trim();

    if (field === 'user-agent') {
      if (current === null || !expectingAgents) {
        current = { userAgents: [], allow: [], disallow: [] };
        groups.push(current);
        expectingAgents = true;
      }
      current.userAgents.push(value);
      continue;
    }

    if (field === 'allow' || field === 'disallow') {
      if (current === null) continue; // a rule before any User-agent belongs to nobody
      expectingAgents = false;
      current[field === 'allow' ? 'allow' : 'disallow'].push(value);
    }
    // Sitemap: and other non-group fields are file-level; ignored here on purpose.
  }

  return groups;
}

/**
 * Every group that states any rule must disallow every private prefix.
 *
 * Returns a list of problems rather than throwing, so a caller can report all of them at
 * once. A group with no rules at all is skipped: it grants nothing, so it cannot leak.
 *
 * @param {string} text robots.txt contents
 * @param {readonly string[]} privatePrefixes
 * @returns {string[]} empty when every group is safe
 */
export function assertEveryGroupProtectsPrivatePaths(text, privatePrefixes) {
  const problems = [];

  for (const group of parseRobotsGroups(text)) {
    const names = group.userAgents.join(', ');

    // A group that refuses the whole site needs nothing more specific.
    if (group.disallow.includes('/')) continue;

    // A group with no rules grants nothing.
    if (group.allow.length === 0 && group.disallow.length === 0) continue;

    for (const prefix of privatePrefixes) {
      // Only the BARE prefix genuinely covers the private area. `/reset-password/` does
      // not match `/reset-password`, which for a leaf route is the only URL there is, so
      // accepting the trailing-slash form here would bless exactly the defect this
      // function exists to catch.
      const covered = group.disallow.some((rule) => rule === prefix);
      if (!covered) {
        problems.push(
          `User-agent group "${names}" does not disallow ${prefix}. robots.txt groups are `
          + 'not inherited, so this group ignores the * group entirely and this private '
          + 'area is crawlable by it.',
        );
      }
    }
  }

  return problems;
}

/**
 * No public page may be blocked by a `Disallow` rule in a group that is otherwise allowed.
 *
 * THE RISK THIS COVERS. The private block uses bare prefixes (`Disallow: /app`) because
 * three of the prefixes are leaf routes that a trailing slash would fail to match. The
 * price is that `Disallow: /app` is a prefix match and would also block a future public
 * `/application` page -- silently, and in every one of the eleven groups at once.
 *
 * Checking the generated file against the route inventory catches that directly, which is
 * a stronger guarantee than a per-prefix slash convention someone has to get right. A
 * group that refuses the whole site is skipped: blocking public pages is the entire point
 * of it.
 *
 * Longest-match-wins is modelled, because robots.txt resolves a conflict between `Allow`
 * and `Disallow` by rule length, not by order.
 *
 * @param {string} text robots.txt contents
 * @param {readonly string[]} publicPaths paths that must remain crawlable
 * @returns {string[]} empty when every public path survives every group
 */
export function assertNoPublicPageIsBlocked(text, publicPaths) {
  const problems = [];

  for (const group of parseRobotsGroups(text)) {
    if (group.disallow.includes('/')) continue; // a deliberate whole-site refusal
    if (group.allow.length === 0 && group.disallow.length === 0) continue;

    const names = group.userAgents.join(', ');

    for (const page of publicPaths) {
      const matchLength = (rules) => rules
        .filter((rule) => rule !== '' && page.startsWith(rule.replace(/\*$/, '')))
        .reduce((longest, rule) => Math.max(longest, rule.length), -1);

      const blocked = matchLength(group.disallow);
      const allowed = matchLength(group.allow);

      // Google resolves ties in favour of Allow, so only a STRICTLY longer Disallow wins.
      if (blocked > allowed) {
        problems.push(
          `User-agent group "${names}" blocks the public page ${page} via a Disallow rule `
          + `that is more specific than any Allow rule covering it.`,
        );
      }
    }
  }

  return problems;
}

export default {
  PURPOSE,
  CRAWLERS,
  ALLOWED_CRAWLERS,
  REFUSED_CRAWLERS,
  parseRobotsGroups,
  assertEveryGroupProtectsPrivatePaths,
  assertNoPublicPageIsBlocked,
};
