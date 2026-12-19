#!/usr/bin/env node
/**
 * scripts/submit-indexnow.mjs — tell IndexNow which public URLs changed.
 *
 *     node scripts/submit-indexnow.mjs --dry-run        # show what would be sent
 *     node scripts/submit-indexnow.mjs --write-key-file # emit dist/<key>.txt
 *     node scripts/submit-indexnow.mjs --submit         # actually POST
 *
 * IT IS OFF UNTIL A KEY EXISTS, AND IT SAYS SO RATHER THAN FAILING
 * ===============================================================
 * With no `INDEXNOW_KEY` in the environment this prints the exact setup steps and exits 0.
 * Exiting non-zero would make an unconfigured optional integration break a deploy, which is
 * how a team learns to add `|| true` to the step and stop reading its output. `--require-key`
 * is there for a workflow that has decided the key must be present.
 *
 * No key is invented. A fabricated key fails verification at the other end and the submission
 * is discarded, so a made-up value buys nothing except a log line that looks like success.
 *
 * THE KEY IS PUBLIC BY DESIGN, AND IS STILL NOT PRINTED IN FULL
 * ============================================================
 * IndexNow proves domain ownership by requiring the key to be readable at
 * `https://host/<key>.txt`, so it is published deliberately — it is not a credential, and
 * treating it as one would mean never serving the file the protocol depends on. It is still
 * redacted in logs: a full key in CI output invites someone to paste it into a bug report or
 * a screenshot, and it is trivially rotatable but only if nobody has to go looking for where
 * it leaked. `INDEXNOW_KEY` lives in GitHub Actions secrets for the same reason.
 *
 * WHAT IT SUBMITS, AND WHY IT READS THE SITEMAP
 * ============================================
 * The URL set comes from `public/sitemap.xml`, which `generate-sitemap.mjs` has already
 * audited: no duplicates, no non-canonical hosts, no private paths, no drafts, and `/blog`
 * only once an article exists. Deriving the list from the same audited artifact means this
 * script cannot submit something the sitemap refuses to advertise — a second URL list would
 * be a second chance to get that wrong, and the mistake would be sending a crawler to an
 * authenticated route.
 *
 * SUBMITTING AN UNCHANGED URL REPEATEDLY IS THE MAIN ABUSE RISK, so a state file records the
 * digest last submitted per URL and only differences are sent. The state is keyed by URL and
 * its digest covers the sitemap's own view of the page, so a URL whose `lastmod` has not
 * moved is not resubmitted on every deploy.
 *
 * DELETED URLs ARE SUBMITTED TOO. A URL in the state file that has left the sitemap is sent
 * once, because that is how IndexNow is told to re-check something that has gone — then it
 * is dropped from the state so it is not sent again.
 *
 * ACCEPTANCE IS NOT INDEXING. A 200 or 202 from IndexNow means the submission was accepted
 * for processing. It is not a statement that anything was crawled, indexed or ranked, and
 * this script's output must not be read as one. See docs/seo/INDEXNOW.md.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { CANONICAL_ORIGIN, isPrivatePath } from '../src/seo/canonical.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITEMAP = path.join(ROOT, 'public', 'sitemap.xml');
const DIST = path.join(ROOT, 'dist');

/** The protocol caps a single submission at 10,000 URLs. */
const MAX_URLS_PER_BATCH = 10_000;

/** One endpoint is enough: participating engines share submissions between them. */
const ENDPOINT = 'https://api.indexnow.org/IndexNow';

const HOST = new URL(CANONICAL_ORIGIN).host;

/** Show enough of a key to correlate two log lines, never enough to reuse it. */
function redact(key) {
  if (typeof key !== 'string' || key.length < 8) return '(invalid)';
  return `${key.slice(0, 4)}…${key.slice(-2)} (${key.length} chars)`;
}

/**
 * IndexNow accepts a key of 8 to 128 hexadecimal characters.
 *
 * Validated rather than trusted, because the failure is silent: a malformed key is rejected
 * at the endpoint and the URLs are simply never processed, which looks identical to a
 * successful submission that nothing came of.
 */
function validateKey(key) {
  if (typeof key !== 'string' || key.length === 0) return 'not set';
  if (!/^[A-Za-z0-9-]+$/.test(key)) return 'contains characters outside [A-Za-z0-9-]';
  if (key.length < 8 || key.length > 128) return `is ${key.length} chars; must be 8 to 128`;
  return null;
}

function setupInstructions() {
  return [
    '',
    'INDEXNOW IS NOT CONFIGURED. Nothing was submitted, and that is not a failure.',
    '',
    'To switch it on:',
    '',
    '  1. Generate a key (any 8 to 128 character hex string). For example:',
    '',
    '       node -e "console.log(require(\'crypto\').randomBytes(16).toString(\'hex\'))"',
    '',
    '  2. GitHub -> Settings -> Secrets and variables -> Actions -> Secrets tab',
    '       New repository secret',
    '         Name:  INDEXNOW_KEY',
    '         Value: the key from step 1',
    '',
    '  3. Add the environment variable to the deploy job that runs this script:',
    '',
    '       env:',
    '         INDEXNOW_KEY: ${{ secrets.INDEXNOW_KEY }}',
    '',
    '  4. The deploy must run `--write-key-file` BEFORE syncing dist/ to S3, so that',
    `     https://${HOST}/<key>.txt is readable. IndexNow verifies ownership by`,
    '     fetching that file; if it 404s, every submission is rejected.',
    '',
    '  5. Optionally register the same key in Bing Webmaster Tools. Registration is not',
    '     required for submission to be accepted, but it is where the results surface.',
    '',
    'Until then this script is a no-op, which is the correct state for an integration',
    'whose credential does not exist yet. See docs/seo/INDEXNOW.md.',
    '',
  ].join('\n');
}

/**
 * Every URL the sitemap advertises, with a digest of what it says about each.
 *
 * Parsed from the generated sitemap rather than rebuilt from the route table, so the audit
 * that file already passed applies here too.
 */
function urlsFromSitemap() {
  if (!fs.existsSync(SITEMAP)) {
    throw new Error('public/sitemap.xml does not exist. Run: node scripts/generate-sitemap.mjs');
  }
  const xml = fs.readFileSync(SITEMAP, 'utf-8');
  // Strip comments first so prose mentioning a <loc> cannot be submitted.
  const body = xml.replace(/<!--[\s\S]*?-->/g, '');

  const entries = [];
  for (const [, block] of body.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = /<loc>([^<]+)<\/loc>/.exec(block);
    if (loc === null) continue;
    const lastmod = /<lastmod>([^<]+)<\/lastmod>/.exec(block);
    entries.push({
      url: loc[1].trim(),
      // The digest is what decides "has this changed". `lastmod` is the only per-URL
      // freshness fact the sitemap carries, so it is the honest input: a page with no
      // lastmod is submitted once and then left alone until it gains one.
      digest: crypto.createHash('sha256')
        .update(`${loc[1].trim()}|${lastmod === null ? '' : lastmod[1].trim()}`)
        .digest('hex')
        .slice(0, 16),
    });
  }
  return entries;
}

/**
 * Refuse to submit anything the sitemap should never have contained.
 *
 * A second check over the same data, deliberately. The sitemap generator audits its output,
 * but this script would happily POST a hand-edited sitemap, and the worst case is pointing a
 * crawler at an authenticated route.
 */
function auditUrls(entries) {
  const problems = [];
  const seen = new Set();
  for (const { url } of entries) {
    if (seen.has(url)) problems.push(`duplicate: ${url}`);
    seen.add(url);
    if (!url.startsWith(`${CANONICAL_ORIGIN}/`)) problems.push(`off-host: ${url}`);
    const pathname = url.slice(CANONICAL_ORIGIN.length) || '/';
    if (isPrivatePath(pathname)) problems.push(`private path: ${url}`);
  }
  return problems;
}

function readState(statePath) {
  if (!fs.existsSync(statePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf-8'));
    return parsed && typeof parsed === 'object' ? parsed.urls || {} : {};
  } catch {
    // A corrupt state file means "submit everything once", not a crash: losing the record
    // costs one redundant submission, and refusing to run costs the integration entirely.
    console.warn('  state file unreadable; treating every URL as new');
    return {};
  }
}

function writeState(statePath, urls) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(
    statePath,
    `${JSON.stringify({ host: HOST, updated: new Date().toISOString(), urls }, null, 2)}\n`,
    'utf-8',
  );
}

/** What changed since the last submission. */
export function diffAgainstState(entries, state) {
  const current = new Map(entries.map((e) => [e.url, e.digest]));
  const added = [];
  const changed = [];
  for (const [url, digest] of current) {
    if (!(url in state)) added.push(url);
    else if (state[url] !== digest) changed.push(url);
  }
  const removed = Object.keys(state).filter((url) => !current.has(url));
  return { added, changed, removed };
}

/** Split into protocol-sized batches. */
export function batch(urls, size = MAX_URLS_PER_BATCH) {
  const out = [];
  for (let i = 0; i < urls.length; i += size) out.push(urls.slice(i, i + size));
  return out;
}

/**
 * POST one batch, retrying only what is worth retrying.
 *
 * 429 AND 5xx ARE RETRIED; 4xx IS NOT. A 400 or 403 means the key is wrong or the key file
 * is unreachable, and repeating that request cannot fix it — it only adds load to an
 * endpoint that has already refused us, which is the behaviour rate limits exist to punish.
 * Backoff is exponential for the same reason.
 */
async function postBatch(urls, key, attempt = 1, maxAttempts = 4) {
  const payload = { host: HOST, key, keyLocation: `${CANONICAL_ORIGIN}/${key}.txt`, urlList: urls };

  let response;
  try {
    response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    if (attempt >= maxAttempts) return { ok: false, status: 0, detail: error.message };
    const wait = 2 ** attempt * 1000;
    console.log(`  network error, retrying in ${wait}ms (${attempt}/${maxAttempts})`);
    await new Promise((r) => setTimeout(r, wait));
    return postBatch(urls, key, attempt + 1, maxAttempts);
  }

  if (response.status === 200 || response.status === 202) {
    return { ok: true, status: response.status };
  }

  const retryable = response.status === 429 || response.status >= 500;
  if (retryable && attempt < maxAttempts) {
    const header = Number(response.headers.get('retry-after'));
    const wait = Number.isFinite(header) && header > 0 ? header * 1000 : 2 ** attempt * 1000;
    console.log(`  HTTP ${response.status}, retrying in ${wait}ms (${attempt}/${maxAttempts})`);
    await new Promise((r) => setTimeout(r, wait));
    return postBatch(urls, key, attempt + 1, maxAttempts);
  }

  return { ok: false, status: response.status, detail: await response.text() };
}

async function main() {
  const argv = process.argv.slice(2);
  const dryRun = argv.includes('--dry-run');
  const submit = argv.includes('--submit');
  const writeKeyFile = argv.includes('--write-key-file');
  const requireKey = argv.includes('--require-key');
  const stateIndex = argv.indexOf('--state');
  const statePath = stateIndex !== -1 && argv[stateIndex + 1]
    ? path.resolve(argv[stateIndex + 1])
    : path.join(ROOT, '.indexnow-state.json');

  const key = process.env.INDEXNOW_KEY;
  const keyProblem = validateKey(key);

  if (keyProblem !== null) {
    console.log(`INDEXNOW_KEY ${keyProblem}.`);
    console.log(setupInstructions());
    process.exit(requireKey ? 1 : 0);
  }
  console.log(`INDEXNOW_KEY present: ${redact(key)}`);

  if (writeKeyFile) {
    // Into dist/, because that is what the deploy syncs to S3. public/ is committed and a
    // key derived from a secret has no business appearing in the working tree.
    if (!fs.existsSync(DIST)) {
      console.error('ERROR: dist/ does not exist. Run `npm run build` before --write-key-file.');
      process.exit(1);
    }
    const target = path.join(DIST, `${key}.txt`);
    fs.writeFileSync(target, `${key}\n`, 'utf-8');
    console.log(`wrote dist/${key.slice(0, 4)}….txt  (the ownership proof IndexNow fetches)`);
  }

  const entries = urlsFromSitemap();
  const problems = auditUrls(entries);
  if (problems.length > 0) {
    console.error('REFUSING TO SUBMIT: the sitemap contains URLs that must not be advertised');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }

  const state = readState(statePath);
  const { added, changed, removed } = diffAgainstState(entries, state);
  const toSubmit = [...added, ...changed, ...removed];

  console.log(`sitemap URLs : ${entries.length}`);
  console.log(`  new        : ${added.length}`);
  console.log(`  changed    : ${changed.length}`);
  console.log(`  removed    : ${removed.length}`);
  console.log(`  to submit  : ${toSubmit.length}`);

  if (toSubmit.length === 0) {
    console.log('Nothing changed since the last submission. Submitting anyway is the abuse '
      + 'pattern rate limits exist for, so nothing is sent.');
    return;
  }

  const batches = batch(toSubmit);
  if (dryRun || !submit) {
    console.log(`\nDRY RUN — nothing sent. ${batches.length} batch(es) would go to ${ENDPOINT}:`);
    for (const url of toSubmit.slice(0, 20)) console.log(`  ${url}`);
    if (toSubmit.length > 20) console.log(`  … and ${toSubmit.length - 20} more`);
    console.log('\nPass --submit to send.');
    return;
  }

  let allOk = true;
  for (const [index, group] of batches.entries()) {
    const result = await postBatch(group, key);
    if (result.ok) {
      console.log(`  batch ${index + 1}/${batches.length}: HTTP ${result.status}, ${group.length} URL(s) accepted`);
    } else {
      allOk = false;
      console.error(`  batch ${index + 1}/${batches.length}: HTTP ${result.status} — ${String(result.detail).slice(0, 200)}`);
    }
  }

  if (!allOk) {
    console.error('\nAt least one batch was refused. State NOT updated, so the next run '
      + 'retries the same URLs rather than silently dropping them.');
    process.exit(1);
  }

  // Only now: a URL is recorded as submitted when it actually was. Removed URLs are dropped
  // so they are announced once rather than on every deploy.
  const next = {};
  for (const { url, digest } of entries) next[url] = digest;
  writeState(statePath, next);
  console.log(`\nSubmission ACCEPTED for ${toSubmit.length} URL(s). State written to `
    + `${path.relative(ROOT, statePath)}.`);
  console.log('ACCEPTANCE IS NOT INDEXING. This says the submission was taken for '
    + 'processing, not that anything was crawled, indexed or ranked.');
}

// Only run when invoked directly, so the pure helpers above can be imported by tests
// without performing a submission.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

export { urlsFromSitemap, auditUrls, validateKey, redact, MAX_URLS_PER_BATCH, ENDPOINT };
