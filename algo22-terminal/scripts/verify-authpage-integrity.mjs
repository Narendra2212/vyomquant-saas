/**
 * scripts/verify-authpage-integrity.mjs — a one-shot static check of `pages/AuthPage.jsx`.
 *
 * WHY THIS EXISTS
 * ---------------
 * A background process committed `b4048ae` while BRAND-01 was mid-edit and captured
 * `pages/AuthPage.jsx` between two halves of one change: the `Zap` import had been removed and
 * its two call sites had not yet been replaced. That revision throws `ReferenceError: Zap is not
 * defined` on first render of `/signin` and `/signup` — the app's only way in.
 *
 * Nothing caught it. ESLint's `no-undef` does not fire on a JSX identifier at `error` for this
 * file, the build succeeds because Vite does not resolve JSX element names, and the unit suite
 * only failed because the component threw at render — which reads as eighteen unrelated test
 * failures rather than one missing import.
 *
 * So this asserts the three properties that revision violated, directly and without a renderer:
 *
 *   1. EVERY JSX ELEMENT NAME IS BOUND. Every `<Capitalised>` used in the file is either
 *      imported or declared in it. This is the exact check that would have caught `b4048ae`.
 *   2. EVERY IMPORT SPECIFIER RESOLVES. A relative import naming a file that does not exist
 *      fails at bundle time, but a WRONG-cased one resolves on Windows and fails on Linux CI —
 *      so the check is case-sensitive about the filename it finds on disk.
 *   3. THE AUTHENTICATION CALLS ARE UNTOUCHED. The six Supabase auth methods this page calls,
 *      counted and compared against the pre-BRAND-01 revision. BRAND-01 is a presentation
 *      change; a change in any of these counts means it was not.
 *
 * Run:  node scripts/verify-authpage-integrity.mjs [baseRef] [--file=<path>]
 * Exits non-zero on any violation. `baseRef` defaults to the commit before BRAND-01 landed.
 *
 * `--file` exists so the check can be pointed at a revision extracted from git — which is how
 * its teeth were confirmed rather than assumed:
 *
 *     git show b4048ae:algo22-terminal/src/pages/AuthPage.jsx > /tmp/head.jsx
 *     node scripts/verify-authpage-integrity.mjs --file=/tmp/head.jsx
 *     → FAIL UNBOUND JSX ELEMENTS: Zap
 *
 * A checker that has never been shown failing on the defect it was written for is a checker
 * nobody can trust.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const TERMINAL_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const REPO_ROOT = path.dirname(TERMINAL_ROOT)
const TARGET_IN_REPO = 'algo22-terminal/src/pages/AuthPage.jsx'

const fileArg = process.argv.find((a) => a.startsWith('--file='))
/**
 * The file under test. `--file` overrides it; the import-resolution pass still resolves
 * specifiers relative to the REAL page, because an extracted revision sits in a temp directory
 * where `../components/ds/Alert` would resolve to nothing for reasons that are not the file's.
 */
const TARGET = fileArg === undefined
  ? path.join(TERMINAL_ROOT, 'src', 'pages', 'AuthPage.jsx')
  : path.resolve(fileArg.slice('--file='.length))
const RESOLVE_FROM = path.join(TERMINAL_ROOT, 'src', 'pages')

/** The six `supabase.auth.*` calls this page makes. Requirement 16.1 puts them out of scope. */
const AUTH_CALLS = [
  'signInWithPassword',
  'signInWithOtp',
  'verifyOtp',
  'signUp',
  'signInWithOAuth',
  'signOut',
]

const failures = []
const notes = []

/**
 * Comments stripped so prose naming a component or a method is not counted as a use.
 *
 * LINE COMMENTS FIRST, AND THAT ORDER IS THE WHOLE POINT. The first version of this function
 * did block comments first — the same order `tests/unit/guards/source-scan.js` uses — and it
 * reported six imported components as unbound. The cause was a `/` + `*` inside a `//` line in
 * the file being checked: the block pass treats it as an opener and blanks everything to the
 * next close, which from the import block is most of the imports. Eleven files under `src/`
 * carry that sequence inside a line comment, so a checker that gets the order wrong reports
 * phantom failures on any of them — and would have let the real `b4048ae` defect hide behind
 * six false positives.
 *
 * Replacing a line comment with an equal run of spaces (rather than deleting it) keeps every
 * subsequent offset where it was, so the block pass that follows sees unshifted text.
 *
 * Strings are kept: the auth method names and `getAuthRedirectUrl` appear inside none of them,
 * and stripping strings properly needs a tokeniser.
 */
function stripComments(source) {
  const withoutLineComments = source
    .split('\n')
    .map((line) => {
      // `[^:]` guard so `https://` inside a string or a URL is not read as a comment.
      const at = line.search(/(^|[^:])\/\//)
      if (at === -1) return line
      const start = line.indexOf('//', at)
      return line.slice(0, start) + ' '.repeat(line.length - start)
    })
    .join('\n')
  return withoutLineComments.replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length))
}

const source = readFileSync(TARGET, 'utf8')
const code = stripComments(source)

// ---------------------------------------------------------------------------
// 1. Every JSX element name is bound
// ---------------------------------------------------------------------------

/** `import X`, `import { A, B as C }`, `import * as NS` — every local binding introduced. */
function importedBindings(src) {
  const bound = new Set()
  for (const match of src.matchAll(/import\s+([^;]+?)\s+from\s+['"][^'"]+['"]/g)) {
    const clause = match[1]
    const named = /\{([^}]*)\}/.exec(clause)
    if (named !== null) {
      for (const part of named[1].split(',')) {
        const token = part.trim()
        if (token === '') continue
        const alias = /\sas\s+([A-Za-z0-9_$]+)$/.exec(token)
        bound.add(alias === null ? token : alias[1])
      }
    }
    const namespace = /\*\s+as\s+([A-Za-z0-9_$]+)/.exec(clause)
    if (namespace !== null) bound.add(namespace[1])
    const def = /^([A-Za-z0-9_$]+)\s*(?:,|$)/.exec(clause.replace(/\{[^}]*\}/, '').trim())
    if (def !== null) bound.add(def[1])
  }
  return bound
}

/** `function X`, `const X =`, `class X` declared in this file. */
function localDeclarations(src) {
  const declared = new Set()
  for (const m of src.matchAll(/\b(?:export\s+)?(?:default\s+)?function\s+([A-Z][A-Za-z0-9_$]*)/g)) {
    declared.add(m[1])
  }
  for (const m of src.matchAll(/\b(?:export\s+)?const\s+([A-Z][A-Za-z0-9_$]*)\s*=/g)) {
    declared.add(m[1])
  }
  for (const m of src.matchAll(/\bclass\s+([A-Z][A-Za-z0-9_$]*)/g)) declared.add(m[1])
  return declared
}

const bindings = new Set([...importedBindings(code), ...localDeclarations(code)])
// `<Foo.Bar>` takes the root binding; `<Foo>` takes the name itself.
const elements = new Set(
  [...code.matchAll(/<([A-Z][A-Za-z0-9_$]*)(?:\.[A-Za-z0-9_$]+)*[\s/>]/g)].map((m) => m[1]),
)
const unbound = [...elements].filter((name) => !bindings.has(name))

if (unbound.length > 0) {
  failures.push(
    `UNBOUND JSX ELEMENTS: ${unbound.join(', ')}\n`
      + '  Each of these is rendered and never imported or declared. This is the defect\n'
      + '  b4048ae shipped: the element throws ReferenceError on first render.',
  )
} else {
  notes.push(`${elements.size} JSX element names, all bound`)
}

// ---------------------------------------------------------------------------
// 2. Every relative import resolves, case-sensitively
// ---------------------------------------------------------------------------

const EXTENSIONS = ['', '.js', '.jsx', '.ts', '.tsx', '/index.js', '/index.jsx']
const unresolved = []

for (const match of code.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
  const specifier = match[1]
  const base = path.resolve(RESOLVE_FROM, specifier)
  const hit = EXTENSIONS.map((ext) => `${base}${ext}`).find((candidate) => existsSync(candidate))
  if (hit === undefined) {
    unresolved.push(`${specifier} — no file at ${base}{${EXTENSIONS.join(',')}}`)
    continue
  }
  // Windows resolves `./Field` to `field.jsx`. Linux CI does not. Compare the real entry.
  const dir = path.dirname(hit)
  const wanted = path.basename(hit)
  if (existsSync(dir) && !readdirSync(dir).includes(wanted)) {
    unresolved.push(`${specifier} — resolves to ${wanted} only case-insensitively`)
  }
}

if (unresolved.length > 0) {
  failures.push(`UNRESOLVED IMPORTS:\n  ${unresolved.join('\n  ')}`)
} else {
  notes.push('every relative import resolves, case-sensitively')
}

// ---------------------------------------------------------------------------
// 3. The authentication calls are untouched
// ---------------------------------------------------------------------------

const baseRef = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'b4048ae~1'
let base = null
try {
  base = execFileSync('git', ['show', `${baseRef}:${TARGET_IN_REPO}`], {
    cwd: REPO_ROOT,
    maxBuffer: 1e8,
  }).toString('utf8')
} catch {
  failures.push(`Could not read ${baseRef}:${TARGET_IN_REPO} — cannot compare auth calls.`)
}

if (base !== null) {
  const baseCode = stripComments(base)
  const drift = []
  for (const method of AUTH_CALLS) {
    const pattern = new RegExp(`\\bauth\\.${method}\\s*\\(`, 'g')
    const before = (baseCode.match(pattern) ?? []).length
    const after = (code.match(pattern) ?? []).length
    if (before !== after) drift.push(`supabase.auth.${method}: ${before} → ${after}`)
  }
  // The redirect helper every link-producing call must carry. Its absence made production
  // users land on a developer's laptop — see the page's header and authRedirectOrigin.test.jsx.
  const redirectBefore = (baseCode.match(/getAuthRedirectUrl\s*\(/g) ?? []).length
  const redirectAfter = (code.match(/getAuthRedirectUrl\s*\(/g) ?? []).length
  if (redirectBefore !== redirectAfter) {
    drift.push(`getAuthRedirectUrl: ${redirectBefore} → ${redirectAfter}`)
  }

  if (drift.length > 0) {
    failures.push(
      `AUTHENTICATION CALL DRIFT against ${baseRef}:\n  ${drift.join('\n  ')}\n`
        + '  BRAND-01 is a presentation change. Any movement here means it is not.',
    )
  } else {
    notes.push(`all ${AUTH_CALLS.length} auth call counts unchanged against ${baseRef}`)
  }
}

// ---------------------------------------------------------------------------

for (const note of notes) console.log(`  ok   ${note}`)
for (const failure of failures) console.error(`  FAIL ${failure}`)
if (failures.length > 0) {
  console.error(`\n${failures.length} integrity failure(s) in src/pages/AuthPage.jsx`)
  process.exit(1)
}
console.log('\nsrc/pages/AuthPage.jsx: integrity verified')
