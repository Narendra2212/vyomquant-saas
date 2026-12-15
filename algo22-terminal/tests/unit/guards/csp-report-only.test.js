/**
 * tests/unit/guards/csp-report-only.test.js
 *
 * CSP-RO-01 — the report-only header must never be STRICTER than the policy
 * production actually enforces.
 *
 * WHY THIS GUARD EXISTS. A report-only policy is a measuring instrument. If it
 * is narrower than the enforced policy, every report it produces describes a
 * restriction that is not in force, and the violation stream fills with findings
 * that are artefacts of the instrument rather than facts about the application.
 * That is precisely how an earlier revision of this work went wrong: a
 * hand-written "canonical" policy dropped `https://www.googletagmanager.com`
 * from `connect-src` and both `https://*.google-analytics.com` grants, which
 * would have reported Google Analytics as a violation on every page view while
 * production was serving those origins perfectly happily.
 *
 * The rule enforced here is a SUPERSET rule, direction-sensitive: for every
 * directive the enforced meta policy declares, the report-only header must allow
 * at least everything the meta policy allows. The report-only header may add
 * directives and may add origins; it may not remove either.
 *
 * Both policies are read from the files that actually produce them — the
 * `<meta>` tag in `index.html` and the `custom_headers_config` block in
 * `terraform/cloudfront.tf` — rather than from a copy kept in this test, so the
 * two cannot drift out from under it.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const HERE = dirname(fileURLToPath(import.meta.url));
const INDEX_HTML = resolve(HERE, '../../../index.html');
const CLOUDFRONT_TF = resolve(HERE, '../../../../terraform/cloudfront.tf');

/** Split a policy string into `{ directive: Set<source> }`. */
function parsePolicy(policy) {
  const out = {};
  for (const chunk of policy.split(';')) {
    const parts = chunk.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) continue;
    const [name, ...sources] = parts;
    out[name.toLowerCase()] = new Set(sources);
  }
  return out;
}

/** The enforced policy, read out of the `<meta>` tag that delivers it. */
function enforcedPolicy() {
  const html = readFileSync(INDEX_HTML, 'utf8');
  const match = html.match(
    /<meta\s+http-equiv="Content-Security-Policy"\s+content="([\s\S]*?)"\s*\/?>/,
  );
  if (!match) throw new Error('no enforcing CSP meta tag found in index.html');
  return match[1].replace(/\s+/g, ' ').trim();
}

/**
 * The report-only policy, read out of the Terraform `join("; ", [...])` list.
 *
 * Parsed from the quoted list entries rather than by evaluating HCL: the point
 * is to read what a reviewer reads, and a regex over the quoted strings is both
 * sufficient and obvious. The anchor is the header name, so this fails loudly if
 * the block is renamed rather than silently matching nothing.
 */
function reportOnlyPolicy() {
  const tf = readFileSync(CLOUDFRONT_TF, 'utf8');
  const headerIndex = tf.indexOf('"Content-Security-Policy-Report-Only"');
  expect(headerIndex, 'the report-only header block is missing from cloudfront.tf')
    .toBeGreaterThan(-1);

  const joinStart = tf.indexOf('join("; ", [', headerIndex);
  expect(joinStart, 'the report-only value is no longer a join("; ", [...]) list')
    .toBeGreaterThan(-1);
  const joinEnd = tf.indexOf('])', joinStart);
  const body = tf.slice(joinStart, joinEnd);

  return [...body.matchAll(/"((?:[^"\\]|\\.)*)"/g)]
    .map((m) => m[1])
    .filter((s) => s !== '; ')
    .join('; ');
}

describe('CSP report-only header vs the enforced meta policy', () => {
  const enforced = parsePolicy(enforcedPolicy());
  const reportOnly = parsePolicy(reportOnlyPolicy());

  it('declares every directive the enforced policy declares', () => {
    const missing = Object.keys(enforced).filter((d) => !(d in reportOnly));
    expect(
      missing,
      `the report-only policy omits directive(s) the enforced policy declares: ${missing.join(', ')}.\n`
        + `An omitted directive falls back to default-src in the report-only policy, which can make it\n`
        + `stricter than production and fill the violation stream with artefacts of this policy.`,
    ).toEqual([]);
  });

  it('allows every source the enforced policy allows, directive by directive', () => {
    const regressions = [];
    for (const [directive, sources] of Object.entries(enforced)) {
      const allowed = reportOnly[directive];
      if (!allowed) continue; // reported by the test above
      for (const source of sources) {
        if (!allowed.has(source)) regressions.push(`${directive}: ${source}`);
      }
    }
    expect(
      regressions,
      `the report-only policy is STRICTER than production for:\n  ${regressions.join('\n  ')}\n`
        + `Window 1 is the enforced policy verbatim plus the header-only directives. Any tightening\n`
        + `belongs in window 2, documented in docs/security/CSP_REPORT_ONLY.md, so that the report\n`
        + `stream stays interpretable.`,
    ).toEqual([]);
  });

  it('retains the analytics origins that an earlier revision dropped', () => {
    // Named explicitly, because these are the exact three grants a previous
    // hand-written policy removed. A generic superset check would catch them,
    // but naming them makes the regression legible if it ever recurs.
    expect(reportOnly['connect-src'], 'connect-src must keep GTM')
      .toContain('https://www.googletagmanager.com');
    expect(reportOnly['connect-src'], 'connect-src must keep GA')
      .toContain('https://*.google-analytics.com');
    expect(reportOnly['img-src'], 'img-src must keep the GA pixel origin')
      .toContain('https://*.google-analytics.com');
  });

  it('adds the header-only directives a meta tag cannot express', () => {
    // These are the entire reason for delivering a policy as a header. If they
    // are absent, the report-only header is measuring nothing the meta tag could
    // not already have told us.
    expect(reportOnly['frame-ancestors'], 'frame-ancestors is the clickjacking control')
      .toBeDefined();
    expect([...reportOnly['frame-ancestors']]).toEqual(["'none'"]);
    expect(reportOnly['report-to'], 'without report-to nothing is collected').toBeDefined();
    expect([...reportOnly['report-to']]).toEqual(['csp-endpoint']);
  });

  it('does not introduce unsafe-eval, and does not widen script-src', () => {
    const script = reportOnly['script-src'];
    expect([...script]).not.toContain("'unsafe-eval'");
    // `style-src` legitimately carries 'unsafe-inline' in the enforced policy and
    // this window copies it verbatim; `script-src` must not acquire it.
    expect([...script]).not.toContain("'unsafe-inline'");
  });

  it('names a report-to group that the Reporting-Endpoints header defines', () => {
    const tf = readFileSync(CLOUDFRONT_TF, 'utf8');
    const group = [...reportOnly['report-to']][0];
    expect(tf).toContain('"Reporting-Endpoints"');
    // A `report-to` naming a group with no matching `Reporting-Endpoints` entry
    // is silently inert — the browser has nowhere to send the report.
    expect(tf, `report-to names "${group}" but Reporting-Endpoints does not define it`)
      .toMatch(new RegExp(`${group}=`));
  });
});
