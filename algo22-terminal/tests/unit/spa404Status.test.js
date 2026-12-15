/**
 * tests/unit/spa404Status.test.js — the viewer-response function that makes the 404 real.
 *
 * `spa-rewrite` (viewer-request) rewrites unknown navigation to `/404.html` and marks the
 * request. `spa-404-status` (viewer-response) reads that mark and promotes the 200 to a 404.
 *
 * THE PROPERTY THESE TESTS EXIST TO PIN IS FAIL-SAFE BEHAVIOUR. If the mark does not reach
 * the viewer-response event — which is the one thing no local test and no `test-function`
 * call can settle, because both replay an event the caller invents — every branch must be
 * skipped and the response returned untouched. The worst outcome of publishing then becomes
 * "no change", never a regression, and that is the entire argument for proving it in
 * production rather than on a scratch distribution.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FUNCTION_PATH = path.resolve(__dirname, '../../../infra/cloudfront/spa-404-status.js');
const REWRITE_PATH = path.resolve(__dirname, '../../../infra/cloudfront/spa-rewrite-v2.js');

let handler;
let source;

beforeAll(() => {
  source = fs.readFileSync(FUNCTION_PATH, 'utf-8');
  // eslint-disable-next-line no-new-func
  handler = new Function(`${source}\nreturn handler;`)();
});

/** A viewer-response event, shaped as CloudFront delivers it. */
function respond({ uri = '/404.html', mark = null, status = 200, headers = {} } = {}) {
  const requestHeaders = { host: { value: 'www.vyomquant.in' } };
  if (mark !== null) requestHeaders['x-vq-notfound'] = { value: mark };
  return handler({
    version: '1.0',
    request: { method: 'GET', uri, headers: requestHeaders },
    response: { statusCode: status, statusDescription: 'OK', headers: { ...headers } },
  });
}

/* ───────────────────────── promoting the status ───────────────────────── */

describe('a marked response becomes a real 404', () => {
  it('promotes 200 to 404 when the mark is present', () => {
    const r = respond({ mark: '1' });
    expect(r.statusCode).toBe(404);
    expect(r.statusDescription).toBe('Not Found');
  });

  it('records that it promoted, so production is diagnosable from one curl', () => {
    expect(respond({ mark: '1' }).headers['x-vq-softnotfound'].value).toBe('promoted');
  });

  it('does not touch the body', () => {
    // Only the status line changes. The branded page S3 returned is what the visitor reads,
    // which is the whole point of rewriting to a document that exists.
    const r = respond({ mark: '1' });
    expect(r.body).toBeUndefined();
  });
});

/* ───────────────────────── fail-safe ───────────────────────── */

describe('it fails safe in every case it cannot be sure about', () => {
  it('leaves the response alone when the mark is absent', () => {
    /*
     * THE CASE THAT MAKES PUBLICATION SAFE. If a request header set in viewer-request does not
     * reach the viewer-response event, this is what happens on every request: nothing. The
     * site keeps serving today's soft 404 and no route changes.
     */
    const r = respond({ mark: null });
    expect(r.statusCode).toBe(200);
    expect(r.headers['x-vq-softnotfound']).toBeUndefined();
  });

  it('a direct request for /404.html keeps its 200', () => {
    // Required explicitly by the brief. viewer-request returns at the asset branch for a
    // dotted URI without setting the mark, so the error page is still a normal document that
    // a person or a monitor can fetch and get a 200 for.
    expect(respond({ uri: '/404.html', mark: null }).statusCode).toBe(200);
  });

  it.each([301, 302, 304, 403, 404, 500, 502, 503])(
    'never rewrites an origin status of %i',
    (status) => {
      /*
       * Only a 200 is ever promoted. Rewriting a 301 would break the canonical redirects this
       * distribution depends on; rewriting a 503 would present an origin outage as a missing
       * page, which is the failure mode that wastes an on-call hour. The mark is deliberately
       * ignored here — a marked request that somehow produced a non-200 is a situation this
       * function does not understand, so it declines to act.
       */
      const r = respond({ mark: '1', status });
      expect(r.statusCode).toBe(status);
      expect(r.headers['x-vq-softnotfound']).toBeUndefined();
    },
  );

  it('ignores a mark with any value other than exactly "1"', () => {
    // Strict equality, so a stray or spoofed header cannot turn a working page into a 404.
    for (const mark of ['0', 'true', 'yes', '', '2', '1 ']) {
      expect(respond({ mark }).statusCode, `mark=${JSON.stringify(mark)}`).toBe(200);
    }
  });

  it('survives an event with no request object at all', () => {
    const r = handler({ response: { statusCode: 200, headers: {} } });
    expect(r.statusCode).toBe(200);
  });

  it('survives a request with no headers', () => {
    const r = handler({ request: { uri: '/x' }, response: { statusCode: 200, headers: {} } });
    expect(r.statusCode).toBe(200);
  });
});

/* ───────────────────────── diagnostics ───────────────────────── */

describe('it reports what the event actually exposed', () => {
  it('echoes the URI and mark it saw', () => {
    const r = respond({ uri: '/404.html', mark: '1' });
    expect(r.headers['x-vq-saw-uri'].value).toBe('/404.html');
    expect(r.headers['x-vq-saw-mark'].value).toBe('1');
    expect(r.headers['x-vq-origin-status'].value).toBe('200');
  });

  it('says so plainly when the mark is missing', () => {
    // This is the header that will answer the open question on the first production request:
    // whether viewer-request's mark survives into viewer-response.
    expect(respond({ mark: null }).headers['x-vq-saw-mark'].value).toBe('(absent)');
  });

  it('reports diagnostics even when it declines to act', () => {
    const r = respond({ mark: '1', status: 503 });
    expect(r.headers['x-vq-origin-status'].value).toBe('503');
    expect(r.statusCode).toBe(503);
  });
});

/* ───────────────────────── the two functions agree ───────────────────────── */

describe('the mark matches the one spa-rewrite sets', () => {
  it('both functions name the same header', () => {
    /*
     * The two are separate artifacts with no shared module — a CloudFront Function cannot
     * import — so a rename in one would silently stop the other working, and the symptom
     * would be a soft 404 that looks exactly like success. Asserted against both sources.
     */
    const rewrite = fs.readFileSync(REWRITE_PATH, 'utf-8');
    const nameOf = (src) => src.match(/MARK_HEADER = '([^']+)'/)[1];
    expect(nameOf(source)).toBe(nameOf(rewrite));
    expect(nameOf(source)).toBe('x-vq-notfound');
  });

  it('spa-rewrite sets the mark only on the unknown-navigation branch', () => {
    const rewrite = fs.readFileSync(REWRITE_PATH, 'utf-8');
    // Exactly one assignment, and it sits with the 404 rewrite rather than anywhere a known
    // route passes through.
    const assignments = rewrite.match(/request\.headers\[MARK_HEADER\]/g) || [];
    expect(assignments).toHaveLength(1);
    expect(rewrite).toMatch(/request\.headers\[MARK_HEADER\][^;]*;\s*\n\s*request\.uri = NOT_FOUND_DOCUMENT;/);
  });
});

/* ───────────────────────── the deployable artifact ───────────────────────── */

describe('the deployable artifact', () => {
  it('exposes a handler and nothing the runtime would reject', () => {
    expect(typeof handler).toBe('function');
    expect(source).not.toMatch(/\brequire\(/);
    expect(source).not.toMatch(/\bimport\s/);
    expect(source).not.toMatch(/=>/);        // cloudfront-js-2.0 is ES5.1
    expect(source).not.toMatch(/\bconst\b|\blet\b/);
  });

  it('is well inside the CloudFront Functions size limit', () => {
    const bytes = Buffer.byteLength(source, 'utf-8');
    expect(bytes).toBeLessThan(10 * 1024);
    // Far smaller than spa-rewrite, which matters: this one has room to lose its diagnostic
    // headers and gain real logic without another prose-trimming exercise.
    expect(bytes).toBeLessThan(5 * 1024);
  });

  /*
   * These sources are uploaded byte for byte with `--function-code fileb://...`, so a CR on
   * every line is 210 extra bytes on spa-rewrite-v2.js against 385 of headroom -- decided by
   * nothing more than which OS ran `git clone`. .gitattributes pins `eol=lf`, but an
   * attribute only applies at checkout, so without this test it could be dropped and the
   * budget would quietly go back to being per-machine. Asserted for the whole directory
   * rather than this one file: the next function added inherits the guarantee.
   */
  it('has no CR bytes in any CloudFront function source, so uploaded size is deterministic', () => {
    const dir = path.resolve(__dirname, '../../../infra/cloudfront');
    const sources = fs
      .readdirSync(dir, { recursive: true })
      .filter((name) => String(name).endsWith('.js'));

    expect(sources.length).toBeGreaterThanOrEqual(3);

    const offenders = sources.filter((name) =>
      fs.readFileSync(path.join(dir, String(name))).includes(0x0d),
    );
    expect(offenders).toEqual([]);
  });
});
