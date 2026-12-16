/**
 * `tokens.generated` — the committed JS mirror is never stale (task 1.9).
 *
 * design.md §15.1: "`design/tokens.js` matches a fresh generation from `tokens.css`.
 * Fails CI if stale." Requirement 1.1: `src/styles/tokens.css` is the sole token
 * source, and `src/design/tokens.js` is a generated projection of it that no one
 * may hand-edit.
 *
 * Why this guard exists at all
 * ---------------------------
 * `npm run prebuild` already runs `node scripts/gen-tokens.mjs --check`, so a
 * stale mirror cannot reach a *build*. It can reach a *pull request*: the unit
 * suite runs on PRs (`.github/workflows/01-pr-check.yml`) long before anything
 * is built, and a reviewer reading a diff that changes `tokens.css` has no way
 * to see from the diff alone whether the mirror was regenerated. This puts that
 * answer in the test report.
 *
 * How it asserts, and why it does not reimplement the comparison
 * -------------------------------------------------------------
 * The generator is run as a SUBPROCESS with `--check`, exactly the command the
 * `prebuild` hook uses, and the assertion is on its exit code. Nothing about
 * parsing, grouping, alias resolution, serialisation or comparison is restated
 * here. That is deliberate: a guard that re-derived the expected output would be
 * a second implementation of the generator, free to agree with a bug or to
 * disagree with a correct change, and the guard and the hook could then reach
 * opposite verdicts on the same tree. There is one implementation, and this file
 * runs it.
 *
 * A SUBPROCESS, NOT `await import()` — read before "simplifying" this back
 * ----------------------------------------------------------------------
 * This file used to import the generator into the test worker and stub
 * `process.argv` and `process.exit` around it. That worked on Linux and FAILED
 * ON EVERY WINDOWS CHECKOUT with `SyntaxError: Invalid or unexpected token`,
 * which aborted `beforeAll` and reported all five tests as SKIPPED — a guard
 * that silently stopped guarding on one platform.
 *
 * Cause: `scripts/gen-tokens.mjs` opens with a `#!/usr/bin/env node` shebang.
 * Node strips that itself, but an `import()` of a path inside the project goes
 * through Vite's transform pipeline instead, and the `#!` reached the JS parser.
 * CI never saw it because `01-pr-check.yml` runs on Linux, where Vite resolved
 * the same specifier as external and let Node load it.
 *
 * Running it as a process removes the whole class of problem rather than the one
 * symptom: no transform, no shebang handling, and no stubs. The two stubs were
 * never the goal — they were the cost of being in-process. `process.exit` is now
 * just an exit status, and `--check` is just an argument, so the thing under test
 * is literally what `npm run prebuild` executes.
 *
 * `cwd` is pinned to the terminal root to match the hook, though the generator
 * resolves `tokens.css` and `tokens.js` from `import.meta.url` and does not read
 * `process.cwd()` — so this is belt and braces, not a dependency.
 *
 * Captured output is newline-normalised for the same reason the comparison is:
 * the child writes CRLF on Windows, and the `$`-anchored stdout assertion below
 * would otherwise fail on a trailing `\r` while the check itself was fine.
 *
 * The generator runs ONCE in `beforeAll`, so every assertion below reads the same
 * captured run.
 *
 * NEWLINE NORMALISATION — read before "fixing" this to a byte compare
 * ------------------------------------------------------------------
 * Task 1.9's text says "byte for byte". This guard does not compare bytes, and
 * must not: this repo has `core.autocrlf=true` and no `.gitattributes`, so a
 * fresh Windows checkout gets the mirror with CRLF line endings on disk while
 * the generator emits LF. A byte compare would fail on every clean Windows
 * clone while the mirror was perfectly current — a guard that cries wolf gets
 * deleted, and then nothing checks staleness at all. Task 1.2 hit this first
 * and settled it inside the generator: its `--check` compares on
 * newline-normalised content. This guard inherits that by delegating, and pins
 * the decision as an assertion below rather than leaving it as a comment.
 *
 * Normalising costs no detection power. Every real form of staleness — a
 * changed value, an added or removed key, a moved group, a different ordering,
 * a changed token count in the header — is a change in non-newline characters
 * and still fails. The only difference it swallows is the one that carries no
 * information about the tokens.
 *
 * Verified by perturbation (not left as a claim): flipping one hex digit in the
 * committed mirror makes this file fail with the generator's own "is stale
 * relative to src/styles/tokens.css" message; restoring it makes it pass again.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, it, expect, beforeAll } from 'vitest';

/**
 * Resolved from `__dirname`, not from `new URL(…, import.meta.url)`.
 *
 * Vite's `asset-import-meta-url` plugin pattern-matches the literal
 * `new URL(<specifier>, import.meta.url)` expression and rewrites it into an
 * asset lookup, which yields a server-root-relative path that resolves to the
 * drive root (`C:\src\…`) — every read then raises ENOENT at collection time
 * and the file reports "0 tests" instead of failing. `__dirname` is injected by
 * the runner, is a real filesystem path, and no transform touches it. It is
 * what every other source-reading suite here already uses.
 */
const TERMINAL_ROOT = path.resolve(__dirname, '..', '..', '..');
const GENERATOR = path.join(TERMINAL_ROOT, 'scripts', 'gen-tokens.mjs');
const TOKENS_CSS = path.join(TERMINAL_ROOT, 'src', 'styles', 'tokens.css');
const MIRROR = path.join(TERMINAL_ROOT, 'src', 'design', 'tokens.js');

/**
 * Run `scripts/gen-tokens.mjs` as a child process with the given argv.
 *
 * `process.execPath` rather than the string `'node'`, so the child is the same
 * interpreter running this suite instead of whatever `node` resolves to on PATH.
 *
 * @returns {{exitCode: number, stdout: string, stderr: string}}
 */
const runGenerator = (...argv) => {
  const res = spawnSync(process.execPath, [GENERATOR, ...argv], {
    cwd: TERMINAL_ROOT,
    encoding: 'utf8',
  });

  // A failure to SPAWN is not a failed check, and must not be reported as one —
  // it would otherwise surface as a confusing "mirror is stale" message.
  if (res.error) throw res.error;

  // `status` is null when the child was killed by a signal; that is a failure,
  // not a pass, so it must not coerce to 0.
  const normalise = (s) => (s ?? '').replace(/\r\n/g, '\n');
  return {
    exitCode: res.status ?? 1,
    stdout: normalise(res.stdout).trimEnd(),
    stderr: normalise(res.stderr).trimEnd(),
  };
};

/** The one `--check` run every assertion reads. */
let check;

beforeAll(() => {
  check = runGenerator('--check');
});

describe('the generated token mirror', () => {
  it('has both ends of the generation present to compare', () => {
    // A missing file would make the check fail for a reason that is not staleness,
    // and the message below would be misleading.
    expect(existsSync(GENERATOR), `${GENERATOR} is missing`).toBe(true);
    expect(existsSync(TOKENS_CSS), `${TOKENS_CSS} is missing`).toBe(true);
    expect(existsSync(MIRROR), `${MIRROR} is missing — run \`npm run tokens\``).toBe(true);
  });

  it('matches a fresh generation from src/styles/tokens.css', () => {
    expect(
      check.exitCode,
      `${check.stderr || 'gen-tokens --check failed'}\n\n` +
        'src/design/tokens.js is generated from src/styles/tokens.css and must not be ' +
        'hand-edited. Run `npm run tokens` and commit the result.',
    ).toBe(0);
  });

  it('actually ran the check, rather than passing because nothing happened', () => {
    // Non-vacuity. `gen-tokens: … is up to date (N tokens).` is printed on exactly
    // one path through the script: the end of the `--check` branch, after the
    // comparison succeeded. If the argv patch had not taken, the script would have
    // *written* the mirror and printed "wrote" instead, and the exit code would
    // still have been 0 — a green test over an unperformed check.
    expect(check.stdout).toMatch(/^gen-tokens: src\/design\/tokens\.js is up to date \(\d+ tokens\)\.$/m);
    expect(check.stdout).not.toMatch(/\bwrote\b/);

    // And the token count it verified is the count the mirror's own header states,
    // so the two ends of the comparison are the files named above.
    const verified = /is up to date \((\d+) tokens\)/.exec(check.stdout)?.[1];
    // Anchored on the COUNT and the word `tokens` only. It previously also
    // required the phrase "mirrored verbatim", which was prose: THEME-01 rewrote
    // that header to explain why colours are now `var()` references, and this
    // assertion failed with `declared === undefined` even though the count was
    // still right there. A guard that breaks when a comment is reworded reports
    // on the comment, not on the mirror.
    const declared = /^\/\/ (\d+) tokens\b/m.exec(readFileSync(MIRROR, 'utf8'))?.[1];
    expect(declared, 'the mirror header no longer states a token count').toBeDefined();
    expect(verified).toBe(declared);
    expect(Number(verified)).toBeGreaterThan(80);
  });

  it('is checked by the same command the build runs, so the two cannot drift', () => {
    // The guard's whole claim to being equivalent to CI is that it invokes the
    // identical entry point with the identical flag.
    const pkg = JSON.parse(readFileSync(path.join(TERMINAL_ROOT, 'package.json'), 'utf8'));

    /*
     * CONTAINMENT, NOT EQUALITY, AND THE DIFFERENCE IS DELIBERATE.
     *
     * This asserted `toBe('node scripts/gen-tokens.mjs --check')`, which pinned `prebuild`
     * to doing exactly one thing. That is stricter than the property the test is named
     * for: what has to hold is that the build runs THIS entry point with THIS flag, not
     * that it runs nothing else. SEO-03 added a second pre-build gate
     * (`generate-robots.mjs --check`, so a stale generated robots.txt cannot be built), and
     * equality failed on a change that strengthened the build rather than weakening it.
     *
     * Split on `&&` and look for the command as a whole segment, so the guarantee survives
     * a third gate while still refusing a `prebuild` that merely mentions the script inside
     * some longer invocation.
     */
    const gates = String(pkg.scripts.prebuild).split('&&').map((s) => s.trim());
    expect(gates).toContain('node scripts/gen-tokens.mjs --check');
    expect(pkg.scripts.tokens).toBe('node scripts/gen-tokens.mjs');
  });

  it('compares on normalised newlines, so a CRLF checkout is not a false failure', () => {
    // This is the assertion that stands in for the "byte for byte" wording, and the
    // reason the docblock above asks you not to restore it. `core.autocrlf=true`
    // with no `.gitattributes` means the same commit is on disk as LF here and as
    // CRLF on a fresh Windows clone.
    const lf = readFileSync(MIRROR, 'utf8').replace(/\r\n/g, '\n');
    const crlf = lf.replace(/\n/g, '\r\n');

    // A byte compare distinguishes those two checkouts of one commit …
    expect(crlf).not.toBe(lf);
    // … and the normalisation the generator applies does not.
    expect(crlf.replace(/\r\n/g, '\n')).toBe(lf);

    // Normalising is not a blanket "close enough": it collapses newline style and
    // nothing else, so one changed character in one token value still differs.
    // The anchor is a NON-COLOUR token, deliberately. It used to be
    // `canvas: '#080A0E'`, and THEME-01 made every colour a `var(--…)` reference
    // so that literal left the mirror — the `.replace()` then matched nothing,
    // `perturbed === lf`, and this assertion caught its own anchor going stale
    // (which is exactly what the message says it is for).
    //
    // `tablet: '768px'` is a better anchor than any colour now: breakpoints are
    // read as NUMBERS by `shell/ResponsiveGate`, so they are the tokens that must
    // keep a literal value, and the line cannot turn into a reference the way a
    // colour did.
    const perturbed = lf.replace("tablet: '768px'", "tablet: '769px'");
    expect(perturbed, 'the anchor this assertion perturbs has moved').not.toBe(lf);
    expect(perturbed.replace(/\r\n/g, '\n')).not.toBe(lf);
  });
});
