/*
 * tests/unit/seoCrawlers.test.js — the crawler policy, and the robots.txt group semantics
 * it depends on.
 *
 * THE DEFECT THESE TESTS EXIST FOR
 * ===============================
 * robots.txt groups are NOT inherited. A crawler obeys the most specific group whose
 * `User-agent` matches it and ignores every other group, `*` included. So this file:
 *
 *     User-agent: *
 *     Disallow: /app/
 *
 *     User-agent: OAI-SearchBot
 *     Allow: /
 *
 * grants OAI-SearchBot the authenticated application. It reads as though the private area
 * is protected. The check that shipped before this suite — "does a Disallow for each
 * prefix appear anywhere in the document" — reported PASS on exactly that input, because
 * the `*` group still mentioned `/app/`.
 *
 * Every case below is a robots.txt a careless edit could plausibly produce. Asserting that
 * the guards FIRE is the point: a guard for a silent defect is worth only as much as its
 * demonstrated failure mode.
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CRAWLERS,
  PURPOSE,
  ALLOWED_CRAWLERS,
  REFUSED_CRAWLERS,
  assertEveryGroupProtectsPrivatePaths,
  assertNoPublicPageIsBlocked,
  parseRobotsGroups,
} from '../../src/seo/crawlers.js';
import { PRIVATE_PATH_PREFIXES, PUBLIC_PAGES } from '../../src/seo/canonical.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROBOTS = fs.readFileSync(
  path.resolve(__dirname, '../../public/robots.txt'),
  'utf-8',
);

const PUBLIC_PATHS = PUBLIC_PAGES.map((page) => page.path);
const privateBlock = PRIVATE_PATH_PREFIXES.map((p) => `Disallow: ${p}`).join('\n');

/* ───────────────────────────── group parsing ────────────────────────────── */

describe('parseRobotsGroups', () => {
  it('starts a new group only when a User-agent follows a rule', () => {
    // Consecutive User-agent lines share one group; that is how a file assigns the same
    // rules to several crawlers, and treating them as separate groups would make the
    // private-path audit report phantom problems.
    const groups = parseRobotsGroups(
      'User-agent: A\nUser-agent: B\nDisallow: /x\n\nUser-agent: C\nDisallow: /y\n',
    );
    expect(groups).toHaveLength(2);
    expect(groups[0].userAgents).toEqual(['A', 'B']);
    expect(groups[0].disallow).toEqual(['/x']);
    expect(groups[1].userAgents).toEqual(['C']);
  });

  it('ignores comments and blank lines without splitting a group', () => {
    const groups = parseRobotsGroups(
      'User-agent: A\n\n# a comment\nAllow: /\n\nDisallow: /x\n',
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].allow).toEqual(['/']);
    expect(groups[0].disallow).toEqual(['/x']);
  });

  it('drops a rule that appears before any User-agent, because it binds to nobody', () => {
    const groups = parseRobotsGroups('Disallow: /orphan\nUser-agent: A\nAllow: /\n');
    expect(groups).toHaveLength(1);
    expect(groups[0].disallow).toEqual([]);
  });
});

/* ──────────────── the trap: per-group private-path protection ───────────── */

describe('assertEveryGroupProtectsPrivatePaths', () => {
  it('catches a named group with a blanket Allow and no disallows', () => {
    const problems = assertEveryGroupProtectsPrivatePaths(
      `User-agent: *\nAllow: /\n${privateBlock}\n\nUser-agent: GPTBot\nAllow: /\n`,
      PRIVATE_PATH_PREFIXES,
    );
    expect(problems.length).toBeGreaterThan(0);
    expect(problems[0]).toContain('GPTBot');
    expect(problems[0]).toContain('not inherited');
  });

  it('catches it just the same when the crawler is one we want allowed', () => {
    // The dangerous version. Nobody reviewing a diff worries about a group for a search
    // crawler they intended to permit.
    const problems = assertEveryGroupProtectsPrivatePaths(
      `User-agent: *\nAllow: /\n${privateBlock}\n\nUser-agent: OAI-SearchBot\nAllow: /\n`,
      PRIVATE_PATH_PREFIXES,
    );
    expect(problems.some((p) => p.includes('OAI-SearchBot'))).toBe(true);
  });

  it('catches a single prefix quietly dropped from a single group', () => {
    const partial = PRIVATE_PATH_PREFIXES.filter((p) => p !== '/admin')
      .map((p) => `Disallow: ${p}`).join('\n');
    const problems = assertEveryGroupProtectsPrivatePaths(
      `User-agent: *\nAllow: /\n${privateBlock}\n\nUser-agent: Googlebot\nAllow: /\n${partial}\n`,
      PRIVATE_PATH_PREFIXES,
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('/admin');
  });

  it('rejects the trailing-slash form, which matches no URL on a leaf route', () => {
    // `/reset-password`, `/2fa` and `/wizard` have nothing beneath them, so
    // `Disallow: /reset-password/` protects a directory that does not exist while reading
    // as though the page were covered.
    const slashed = PRIVATE_PATH_PREFIXES.map((p) => `Disallow: ${p}/`).join('\n');
    const problems = assertEveryGroupProtectsPrivatePaths(
      `User-agent: *\nAllow: /\n${slashed}\n`,
      PRIVATE_PATH_PREFIXES,
    );
    expect(problems.length).toBeGreaterThan(0);
  });

  it('accepts a whole-site refusal without demanding anything more specific', () => {
    expect(assertEveryGroupProtectsPrivatePaths(
      `User-agent: *\nAllow: /\n${privateBlock}\n\nUser-agent: GPTBot\nDisallow: /\n`,
      PRIVATE_PATH_PREFIXES,
    )).toEqual([]);
  });

  it('ignores a group that states no rules, because it grants nothing', () => {
    expect(assertEveryGroupProtectsPrivatePaths(
      `User-agent: *\nAllow: /\n${privateBlock}\n\nUser-agent: Empty\n`,
      PRIVATE_PATH_PREFIXES,
    )).toEqual([]);
  });
});

/* ─────────────── the mirror image: over-matching a public page ──────────── */

describe('assertNoPublicPageIsBlocked', () => {
  it('catches a public page caught by a Disallow rule', () => {
    const problems = assertNoPublicPageIsBlocked(
      `User-agent: *\nAllow: /\n${privateBlock}\nDisallow: /download\n`,
      PUBLIC_PATHS,
    );
    expect(problems.some((p) => p.includes('/download'))).toBe(true);
  });

  it('resolves Allow-vs-Disallow by rule length, not by order', () => {
    // robots.txt gives the longest matching rule precedence, and ties go to Allow. A
    // length-blind implementation would call this blocked and fail a correct file.
    expect(assertNoPublicPageIsBlocked(
      `User-agent: *\nAllow: /download\nDisallow: /down\n${privateBlock}\n`,
      ['/download'],
    )).toEqual([]);
  });

  it('does not complain about a group that refuses the whole site', () => {
    expect(assertNoPublicPageIsBlocked(
      'User-agent: GPTBot\nDisallow: /\n',
      PUBLIC_PATHS,
    )).toEqual([]);
  });
});

/* ────────────────────── the committed file itself ───────────────────────── */

describe('the shipped public/robots.txt', () => {
  it('protects every private prefix in every group that grants anything', () => {
    expect(assertEveryGroupProtectsPrivatePaths(ROBOTS, PRIVATE_PATH_PREFIXES)).toEqual([]);
  });

  it('blocks no public page in any group', () => {
    expect(assertNoPublicPageIsBlocked(ROBOTS, PUBLIC_PATHS)).toEqual([]);
  });

  it('puts every decided crawler into force', () => {
    const declared = new Set(parseRobotsGroups(ROBOTS).flatMap((g) => g.userAgents));
    for (const crawler of CRAWLERS) {
      expect(declared.has(crawler.userAgent)).toBe(true);
    }
  });
});

/* ──────────────────────────── the policy itself ─────────────────────────── */

describe('the crawler policy', () => {
  it('allows every search and user-fetch crawler, and refuses every training crawler', () => {
    // The distinction the whole design turns on. If a search crawler were ever marked
    // refused, the site would drop out of that assistant's results while the training
    // decision it was confused with stayed unchanged.
    for (const crawler of CRAWLERS) {
      const expected = crawler.purpose !== PURPOSE.TRAINING;
      expect(crawler.allow, `${crawler.userAgent} (${crawler.purpose})`).toBe(expected);
    }
  });

  it('never refuses Googlebot, which also feeds AI Overviews and AI Mode', () => {
    const googlebot = CRAWLERS.find((c) => c.userAgent === 'Googlebot');
    expect(googlebot.allow).toBe(true);
    expect(googlebot.purpose).toBe(PURPOSE.SEARCH);
  });

  it('keeps each vendor\'s search and training decisions independent', () => {
    const byAgent = new Map(CRAWLERS.map((c) => [c.userAgent, c]));
    // OpenAI and Anthropic each expose both, and the pairs must not move together.
    expect(byAgent.get('OAI-SearchBot').allow).toBe(true);
    expect(byAgent.get('GPTBot').allow).toBe(false);
    expect(byAgent.get('Claude-SearchBot').allow).toBe(true);
    expect(byAgent.get('ClaudeBot').allow).toBe(false);
  });

  it('records a verification procedure for every crawler', () => {
    // A user-agent string is self-declared, so the only thing that distinguishes a real
    // crawler from something wearing its name is the operator's published IP or
    // reverse-DNS procedure. An entry without one cannot be audited.
    for (const crawler of CRAWLERS) {
      expect(crawler.verify, crawler.userAgent).toMatch(/^https:\/\//);
      expect(crawler.note.length, crawler.userAgent).toBeGreaterThan(40);
    }
  });

  it('declares no crawler twice', () => {
    const names = CRAWLERS.map((c) => c.userAgent);
    expect(new Set(names).size).toBe(names.length);
  });

  it('splits cleanly into allowed and refused', () => {
    expect(ALLOWED_CRAWLERS.length + REFUSED_CRAWLERS.length).toBe(CRAWLERS.length);
    expect(ALLOWED_CRAWLERS.every((c) => c.allow)).toBe(true);
    expect(REFUSED_CRAWLERS.every((c) => !c.allow)).toBe(true);
  });
});
