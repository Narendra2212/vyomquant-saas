/**
 * connectionRefusal.js — how a refused connection is worded (task 24.4a, design.md §9.3,
 * Requirement 5.4).
 *
 * Moved verbatim from `pages/StrategyBuilder.jsx`, which re-exports all three names, so the
 * landing page's builder showcase words a refusal exactly as the builder does without importing
 * the builder page.
 */

/** Line one's lead-in. The only frontend-authored words in a refusal. */
export const REFUSAL_HEADLINE_PREFIX = 'Cannot connect: ';

/** Line two's lead-in, `§9.3`'s arrow. */
export const REFUSAL_HINT_PREFIX = '→ ';

/**
 * The two lines of a refusal, **verbatim from the server** (Requirement 5.4, `§9.3`).
 *
 *     Cannot connect: {issue.message}
 *     → {issue.fix_hint}
 *
 * Line two is **omitted** when `fix_hint` is absent. It is not replaced with frontend-authored
 * rule text, not replaced with the message again, and not replaced with a generic sentence:
 * this page does not know the rules, `backend_app/backend/strategy_dag/validator.py` does, and
 * a hint invented here would be a second rule set that can disagree with it (the exact drift
 * `lib/connectionLegality.js`'s header refuses for the rules themselves).
 *
 * A function rather than inline JSX so the wording is assertable without a DOM — task 24.5's
 * Property 9 asserts a surfaced reason contains the issue's `fix_hint` when present and its
 * `message` when not, and that is a statement about this return value.
 *
 * Total over every input: a non-issue answers `[]`, which renders nothing at all rather than
 * an empty callout. A non-string `message` or `fix_hint` is treated as absent for the same
 * reason — `String(undefined)` on screen is worse than a line that is not there.
 *
 * @param {object|null|undefined} issue A `schema.make_issue` shape:
 *   `{ code, severity, node_id, edge_id, field, message, expected, actual, fix_hint }`.
 * @returns {Array<string>} `[]`, `[headline]`, or `[headline, hint]`. Never longer.
 */
export function connectionRefusalLines(issue) {
  if (issue === null || typeof issue !== 'object' || Array.isArray(issue)) return [];
  const message = typeof issue.message === 'string' ? issue.message : '';
  const fixHint = typeof issue.fix_hint === 'string' ? issue.fix_hint : '';
  if (message.trim() === '' && fixHint.trim() === '') return [];
  const lines = [`${REFUSAL_HEADLINE_PREFIX}${message}`];
  if (fixHint.trim() !== '') lines.push(`${REFUSAL_HINT_PREFIX}${fixHint}`);
  return lines;
}
