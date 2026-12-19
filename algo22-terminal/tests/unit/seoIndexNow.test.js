/*
 * tests/unit/seoIndexNow.test.js — the IndexNow submitter.
 *
 * NOTHING HERE SUBMITS ANYTHING. The script's pure helpers are imported and exercised
 * directly; `main()` only runs when the file is invoked as a program, which is why it is
 * guarded by an `import.meta.url` check. A test suite that could POST to a live endpoint
 * would eventually do so from someone's laptop.
 *
 * WHAT IS WORTH TESTING HERE
 * ==========================
 * Two things, and they are different in kind.
 *
 * The first is SAFETY: this script takes a list of URLs and hands them to a search engine.
 * If a private path reaches that list, the result is a crawler being pointed at the
 * authenticated application. The list is derived from the already-audited sitemap, and
 * audited again on the way out, because a hand-edited sitemap would otherwise sail through.
 *
 * The second is RESTRAINT: resubmitting URLs that have not changed is the abuse pattern
 * IndexNow's rate limits exist to punish, so "nothing changed" has to mean "nothing sent".
 */

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  auditUrls,
  batch,
  diffAgainstState,
  redact,
  validateKey,
  MAX_URLS_PER_BATCH,
  ENDPOINT,
} from '../../scripts/submit-indexnow.mjs';
import { CANONICAL_ORIGIN } from '../../src/seo/canonical.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '../..');
const SOURCE = fs.readFileSync(
  path.join(REPO, 'scripts', 'submit-indexnow.mjs'), 'utf-8',
);

const entry = (url, digest = 'aaaaaaaaaaaaaaaa') => ({ url, digest });

/* ───────────────────────────── the key ──────────────────────────────────── */

describe('key validation', () => {
  it('accepts a key in the shape the protocol allows', () => {
    expect(validateKey('0123456789abcdef0123456789abcdef')).toBeNull();
    expect(validateKey('abcd1234')).toBeNull();                 // minimum 8
    expect(validateKey('a'.repeat(128))).toBeNull();            // maximum 128
  });

  it('rejects a key that would be silently discarded at the endpoint', () => {
    // The failure mode this prevents: a malformed key is refused at the far end and the
    // URLs are never processed, which looks identical to a submission nothing came of.
    expect(validateKey(undefined)).toBe('not set');
    expect(validateKey('')).toBe('not set');
    expect(validateKey('short')).toMatch(/must be 8 to 128/);
    expect(validateKey('a'.repeat(129))).toMatch(/must be 8 to 128/);
    expect(validateKey('has spaces in it')).toMatch(/outside/);
    expect(validateKey('key_with_underscore')).toMatch(/outside/);
  });

  it('never returns the whole key from the log formatter', () => {
    // The key is public by design -- IndexNow requires it to be fetchable -- but a full key
    // in CI output invites a paste into a bug report, and rotation only helps if nobody has
    // to go hunting for where it leaked.
    const key = '0123456789abcdef0123456789abcdef';
    const shown = redact(key);
    expect(shown).not.toContain(key);
    expect(shown).toContain('0123');
    expect(shown).toContain('32 chars');
  });

  it('does not invent a key when none is configured', () => {
    /*
     * A fabricated key fails verification at the endpoint and the submission is discarded,
     * so it buys nothing except a log line that looks like success.
     *
     * The first version of this asserted the source contains no `randomBytes(` at all, and
     * failed -- on the setup instructions, which TELL the operator to run
     * `crypto.randomBytes(16)` to make a key. Printing that advice is the opposite of the
     * defect. What matters is that no code path ASSIGNS a key from a generator, so that is
     * what is asserted.
     */
    expect(SOURCE).not.toMatch(/\bkey\s*=\s*(?:crypto\.)?randomBytes/);
    expect(SOURCE).not.toMatch(/INDEXNOW_KEY\s*\|\|/);   // no `?? generated` fallback
    expect(SOURCE).toContain('process.env.INDEXNOW_KEY');
  });
});

/* ──────────────────────────── what may be sent ──────────────────────────── */

describe('the submission audit', () => {
  it('passes a list of canonical public URLs', () => {
    expect(auditUrls([
      entry(`${CANONICAL_ORIGIN}/`),
      entry(`${CANONICAL_ORIGIN}/download`),
    ])).toEqual([]);
  });

  it('refuses a private path', () => {
    // The worst outcome this script can produce: a search engine pointed at the
    // authenticated application.
    const problems = auditUrls([entry(`${CANONICAL_ORIGIN}/app/dashboard`)]);
    expect(problems.some((p) => p.includes('private path'))).toBe(true);
  });

  it('refuses every private prefix, not just /app', () => {
    for (const prefix of ['/app', '/admin', '/api', '/reset-password', '/2fa', '/wizard']) {
      const problems = auditUrls([entry(`${CANONICAL_ORIGIN}${prefix}/thing`)]);
      expect(problems.length, `${prefix} was allowed through`).toBeGreaterThan(0);
    }
  });

  it('refuses a non-canonical host', () => {
    // The apex fails its TLS handshake in production, so submitting it points a crawler at
    // an address that cannot be fetched.
    const problems = auditUrls([entry('https://vyomquant.in/download')]);
    expect(problems.some((p) => p.includes('off-host'))).toBe(true);
  });

  it('refuses a duplicate', () => {
    const problems = auditUrls([
      entry(`${CANONICAL_ORIGIN}/download`),
      entry(`${CANONICAL_ORIGIN}/download`),
    ]);
    expect(problems.some((p) => p.includes('duplicate'))).toBe(true);
  });

  it('reads its URL list from the audited sitemap, not a second list', () => {
    // A separate URL list would be a second chance to get the private-path question wrong.
    expect(SOURCE).toContain("'public', 'sitemap.xml'");
    // It imports only `isPrivatePath` from the route table, for the audit -- it must not
    // rebuild the URL list from PUBLIC_PAGES, which would bypass the sitemap's own audit.
    expect(SOURCE).not.toContain('PUBLIC_PAGES');
  });

  it('strips XML comments before reading <loc>, so prose cannot be submitted', () => {
    // Matched as a literal substring: writing this as a regex means escaping a regex that
    // contains a regex, and the first version of this test failed on its own escaping
    // rather than on the thing it was checking.
    expect(SOURCE).toContain("replace(/<!--[\\s\\S]*?-->/g, '')");
  });
});

/* ───────────────────────────── restraint ────────────────────────────────── */

describe('change detection', () => {
  const current = [
    entry(`${CANONICAL_ORIGIN}/`, 'digest-home'),
    entry(`${CANONICAL_ORIGIN}/download`, 'digest-download'),
  ];

  it('sends nothing when nothing changed', () => {
    const state = {
      [`${CANONICAL_ORIGIN}/`]: 'digest-home',
      [`${CANONICAL_ORIGIN}/download`]: 'digest-download',
    };
    const { added, changed, removed } = diffAgainstState(current, state);
    expect([...added, ...changed, ...removed]).toEqual([]);
  });

  it('sends a URL whose digest moved', () => {
    const state = {
      [`${CANONICAL_ORIGIN}/`]: 'OLD',
      [`${CANONICAL_ORIGIN}/download`]: 'digest-download',
    };
    const { changed } = diffAgainstState(current, state);
    expect(changed).toEqual([`${CANONICAL_ORIGIN}/`]);
  });

  it('sends a URL it has never seen', () => {
    const { added } = diffAgainstState(current, {});
    expect(added).toHaveLength(2);
  });

  it('announces a URL that left the sitemap, once', () => {
    // How IndexNow is told to re-check something that has gone. It is dropped from state
    // afterwards so it is not announced again on every deploy.
    const state = {
      [`${CANONICAL_ORIGIN}/`]: 'digest-home',
      [`${CANONICAL_ORIGIN}/download`]: 'digest-download',
      [`${CANONICAL_ORIGIN}/retired`]: 'whatever',
    };
    const { removed } = diffAgainstState(current, state);
    expect(removed).toEqual([`${CANONICAL_ORIGIN}/retired`]);
  });

  it('only records state after a submission was accepted', () => {
    // Writing state on a refused batch would drop those URLs permanently: the next run
    // would compute no difference and never retry them.
    const writeIndex = SOURCE.indexOf('writeState(statePath, next)');
    const guardIndex = SOURCE.indexOf('if (!allOk)');
    expect(guardIndex).toBeGreaterThan(-1);
    expect(writeIndex).toBeGreaterThan(guardIndex);
  });
});

/* ───────────────────────── protocol mechanics ───────────────────────────── */

describe('batching and retries', () => {
  it('splits at the protocol limit', () => {
    expect(MAX_URLS_PER_BATCH).toBe(10_000);
    const urls = Array.from({ length: 25_000 }, (_, i) => `${CANONICAL_ORIGIN}/p${i}`);
    const groups = batch(urls);
    expect(groups).toHaveLength(3);
    expect(groups[0]).toHaveLength(10_000);
    expect(groups[2]).toHaveLength(5_000);
    expect(groups.flat()).toHaveLength(urls.length);
  });

  it('returns a single batch for a small site', () => {
    expect(batch([`${CANONICAL_ORIGIN}/`])).toHaveLength(1);
    expect(batch([])).toHaveLength(0);
  });

  it('retries only what retrying can fix', () => {
    // A 400 or 403 means the key is wrong or the key file is unreachable. Repeating that
    // request cannot fix it and only adds load to an endpoint that has already refused us,
    // which is what rate limits are for.
    expect(SOURCE).toMatch(/status === 429 \|\| response\.status >= 500/);
    expect(SOURCE).toContain("headers.get('retry-after')");
  });

  it('posts to one endpoint, because engines share the pool', () => {
    expect(ENDPOINT).toBe('https://api.indexnow.org/IndexNow');
  });

  it('declares keyLocation, which is what proves ownership', () => {
    expect(SOURCE).toContain('keyLocation');
    expect(SOURCE).toContain('.txt');
  });
});

/* ──────────────────────── it is off, and says so ────────────────────────── */

describe('the unconfigured state', () => {
  it('does not run on import, so a test cannot submit', () => {
    expect(SOURCE).toContain('import.meta.url');
    expect(SOURCE).toMatch(/if \(process\.argv\[1\]/);
  });

  it('requires an explicit --submit to send anything', () => {
    expect(SOURCE).toContain("argv.includes('--submit')");
    expect(SOURCE).toContain('DRY RUN');
  });

  it('writes the key file into dist/, never into the committed public/', () => {
    // public/ is committed; a value held in a secret has no business in the working tree,
    // and committing it would make rotation a code change.
    expect(SOURCE).toContain('path.join(DIST,');
    expect(SOURCE).not.toMatch(/path\.join\(ROOT, 'public', `\$\{key\}/);
  });

  it('states that acceptance is not indexing', () => {
    // The claim this whole integration must not make.
    expect(SOURCE).toMatch(/ACCEPTANCE IS NOT INDEXING/);
  });

  it('is documented, including the setup steps it prints', () => {
    const doc = fs.readFileSync(
      path.resolve(REPO, '../docs/seo/INDEXNOW.md'), 'utf-8',
    );
    expect(doc).toContain('INDEXNOW_KEY');
    expect(doc).toContain('implemented and switched off');
    expect(doc).toMatch(/not an indexing guarantee/i);
  });
});
