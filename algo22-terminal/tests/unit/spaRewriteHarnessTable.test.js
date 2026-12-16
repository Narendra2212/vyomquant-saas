/*
 * tests/unit/spaRewriteHarnessTable.test.js — the AWS harness's case table agrees with the
 * function it is supposed to be testing.
 *
 * THE GAP THIS CLOSES. `scripts/test_cloudfront_function.py` is the gate before publication:
 * it replays every case through CloudFront's real `test-function` API. But it only runs when
 * someone has AWS credentials, which CI does not, so until now nothing checked the table
 * itself. An expectation that disagreed with `spa-rewrite-v2.js` would sit unnoticed until a
 * release, and then read as a routing regression rather than as a stale test.
 *
 * What this file can prove: every expectation in the table matches what the function actually
 * returns, and the mark lands on exactly the cases the rule says it should.
 *
 * What it CANNOT prove, and must not be mistaken for: anything about CloudFront's runtime.
 * It executes the same source in Node. The runtime questions -- whether a header set in
 * viewer-request survives to viewer-response, whether the edge rejects a path before the
 * function sees it -- still need the real API and a live request. Production already shows one
 * such divergence: CloudFront answers `/%2e%2e/etc/passwd` with its own 400 before the function
 * runs, so that case is exercised here and by test-function but never on the live site.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, '../../..');
const HARNESS = path.join(REPO, 'scripts', 'test_cloudfront_function.py');
const FUNCTION = path.join(REPO, 'infra', 'cloudfront', 'spa-rewrite-v2.js');

const MARK_HEADER = 'x-vq-notfound';
const MARK_VALUE = '1';
const NOT_FOUND_DOCUMENT = '/404.html';

let handler;
let cases;

beforeAll(() => {
  const source = fs.readFileSync(FUNCTION, 'utf-8');
  // eslint-disable-next-line no-new-func
  handler = new Function(`${source}\nreturn handler;`)();

  const py = fs.readFileSync(HARNESS, 'utf-8');
  const start = py.indexOf('CASES = [');
  expect(start).toBeGreaterThan(-1);
  const table = py.slice(start, py.indexOf('\n]', start));

  cases = [];
  const pattern = /\(\s*"([^"]*)"\s*,\s*"([^"]*)"\s*(?:,\s*"([^"]*)"\s*)?\)/g;
  let m;
  while ((m = pattern.exec(table)) !== null) {
    cases.push({ uri: m[1], expected: m[2], query: m[3] ?? '' });
  }
});

/** Build the viewer-request event CloudFront delivers, including any query string. */
function run({ uri, query }) {
  const querystring = {};
  for (const pair of query.split('&').filter(Boolean)) {
    const [key, value = ''] = pair.split('=');
    querystring[key] = { value };
  }
  return handler({
    version: '1.0',
    context: {
      distributionDomainName: 'd7d88qs4jmch.cloudfront.net',
      distributionId: 'EEOXECPHQ8SR0',
      eventType: 'viewer-request',
      requestId: 'harness-table-test',
    },
    viewer: { ip: '198.51.100.11' },
    request: {
      method: 'GET',
      uri,
      querystring,
      headers: { host: { value: 'www.vyomquant.in' } },
      cookies: {},
    },
  });
}

describe('the AWS harness case table', () => {
  it('was parsed, and covers the whole documented surface', () => {
    // A parse that silently matched nothing would make every assertion below vacuous.
    expect(cases.length).toBeGreaterThanOrEqual(30);

    const uris = cases.map((c) => c.uri);
    // One representative of each class the release is judged on.
    for (const required of [
      '/',                          // prerendered
      '/app',                       // shell
      '/blog',                      // blog shell, guarded by BLOG_PRERENDERED
      '/blog/nonexistent-slug',     // blog child
      '/nonexistent-xyz',           // unknown navigation
      '/404.html',                  // the error document itself
      '/assets/missing-chunk.js',   // missing script
      '/assets/missing.css',        // missing stylesheet
      '/missing-image.png',         // missing image
      '/home/index.html',           // canonical redirect
    ]) {
      expect(uris).toContain(required);
    }

    // The three classes added for this release.
    expect(cases.some((c) => c.query !== '')).toBe(true);
    expect(uris.some((u) => u.includes('%2e') || u.includes('%C3'))).toBe(true);
    expect(uris.some((u) => u.endsWith('/') && u.length > 1)).toBe(true);
  });

  it('states an expectation the function actually satisfies, for every case', () => {
    const failures = [];

    for (const c of cases) {
      const label = c.query ? `${c.uri}?${c.query}` : c.uri;
      const out = run(c);

      if (c.expected.startsWith('REDIRECT:')) {
        const want = c.expected.slice('REDIRECT:'.length);
        const got = out.headers?.location?.value;
        if (out.statusCode !== 301 || got !== want) {
          failures.push(`${label}: expected 301 ${want}, got ${out.statusCode} ${got}`);
        }
        continue;
      }

      if (out.uri !== c.expected) {
        failures.push(`${label}: expected ${c.expected}, got ${out.uri}`);
      }
    }

    expect(failures).toEqual([]);
  });

  it('marks exactly the cases that are rewritten to the error document', () => {
    const failures = [];

    for (const c of cases) {
      if (c.expected.startsWith('REDIRECT:')) continue;
      const label = c.query ? `${c.uri}?${c.query}` : c.uri;

      // The rule the harness derives its expectation from, asserted independently here so the
      // two cannot drift into agreeing on something wrong.
      const shouldMark =
        c.expected === NOT_FOUND_DOCUMENT && c.uri !== NOT_FOUND_DOCUMENT;
      const got = run(c).headers?.[MARK_HEADER]?.value;

      if (shouldMark && got !== MARK_VALUE) {
        failures.push(`${label}: rewritten to the error document but mark is ${got}`);
      }
      if (!shouldMark && got !== undefined) {
        failures.push(`${label}: carries mark ${got} but must not`);
      }
    }

    expect(failures).toEqual([]);
  });

  it('keeps a direct request to the error document unmarked', () => {
    // Called out on its own because this is the case that would 404 the error page itself,
    // which is the one regression the viewer-response design could introduce.
    const out = run({ uri: NOT_FOUND_DOCUMENT, query: '' });
    expect(out.uri).toBe(NOT_FOUND_DOCUMENT);
    expect(out.headers?.[MARK_HEADER]).toBeUndefined();
  });

  it('decides routing by path alone, so a query string cannot change it', () => {
    for (const uri of ['/', '/app/builder', '/blog', '/nonexistent-xyz']) {
      const bare = run({ uri, query: '' });
      const withQuery = run({ uri, query: 'utm_source=x&ref=abc&page=2' });
      expect(withQuery.uri).toBe(bare.uri);
      expect(withQuery.headers?.[MARK_HEADER]?.value).toBe(
        bare.headers?.[MARK_HEADER]?.value,
      );
    }
  });
});
