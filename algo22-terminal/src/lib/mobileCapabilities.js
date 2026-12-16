/**
 * ═══════════════════════════════════════════════════════════════════════════
 * lib/mobileCapabilities — the enforcement half of the read-only tier
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * MOBILE-RO-01. `shell/ResponsiveGate` DECIDES that a route is read-only; this module
 * ENFORCES it, at the one place every request passes through.
 *
 * ═══ WHY THIS EXISTS AT ALL, GIVEN THE SERVER AUTHORISES EVERYTHING ═══
 *
 * It is defence in depth, and it is explicitly NOT a security boundary. The server
 * remains the only authority on what a request may do, and nothing here weakens or
 * substitutes for that: a client cannot be trusted to police itself, and an attacker
 * simply does not run this code.
 *
 * What this DOES buy, which hiding buttons does not:
 *
 *   1. A mutating request that escapes a read-only surface fails HERE, locally, with a
 *      named reason — instead of reaching the backend and being answered 4xx, which the
 *      UI would render as an error the user cannot act on.
 *   2. It is a TESTABLE INVARIANT. `tests/unit/shell/mobileCapabilities.test.js` can
 *      assert "no mutation is reachable in read-only mode" over the whole API surface in
 *      milliseconds. Proving the same thing by hunting for buttons in a browser is
 *      neither exhaustive nor fast, and the product owner asked for proof.
 *   3. It fails CLOSED. A page added to `READ_ONLY_ROUTES` without a capability audit
 *      cannot quietly ship a working mutation, because the default for every mutating
 *      method is refusal.
 *
 * The brief's instruction was "do not merely hide buttons". A hidden button is a
 * presentation choice; this is a refusal.
 *
 * ═══ MODULE STATE, AND WHY IT IS NOT REACT CONTEXT ═══
 *
 * `apiClient.js` is a plain module, not a component — it cannot read React context, and
 * making it a hook would mean rewriting every one of its ~27 importers. A module-level
 * flag, written by exactly one place (`ResponsiveGate`'s effect) and read by exactly one
 * place (the request interceptor), is the narrowest thing that works.
 *
 * It is deliberately NOT exported as a mutable binding. `setReadOnlyMode` is the only
 * writer, so a grep for it finds every place the mode can change — currently one.
 */

/** HTTP methods that can change server state. Compared case-insensitively. */
const MUTATING_METHODS = Object.freeze(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * The ONLY mutating request paths permitted while read-only. Deny-by-default: a path not
 * named here is refused.
 *
 * ═══ EVERY ENTRY NEEDS A REASON, AND THERE IS CURRENTLY ONE ═══
 *
 *   `/api/legal/acceptance` — recording that the user accepted updated terms.
 *       `components/legal/ReacceptanceGate` is mounted SHELL-WIDE (App.jsx), so it is
 *       live on every read-only route. Refusing this would not protect anything: it moves
 *       no money, changes no position and touches no credential. It would instead lock a
 *       mobile user out of the product entirely — the gate asks for acceptance before
 *       anything else renders, so a refusal here is an unresolvable dead end.
 *
 * ═══ WHAT MUST NEVER BE ADDED ═══
 *
 * Anything that places or cancels an order, deploys/pauses/resumes/stops/deletes a
 * strategy, connects or disconnects an exchange, submits an API credential, changes MFA,
 * edits a risk limit, or modifies a financial account. Those are the capabilities the
 * product owner's Option B decision withholds, and they are the reason this list exists
 * rather than the methods simply being allowed.
 *
 * Matched by PREFIX on the request path. A prefix is used rather than an exact match so a
 * query string cannot bypass it; it is a deliberate trade, so keep entries specific.
 */
const READ_ONLY_ALLOWED_PREFIXES = Object.freeze(['/api/legal/acceptance']);

/**
 * Raised when a mutating request is attempted on a read-only surface.
 *
 * A named class rather than a bare `Error` so `design/apiErrors.js` and any caller can
 * distinguish "this was refused locally, by policy" from "the network failed" or "the
 * server said no". They warrant different copy: the first is a standing condition of the
 * screen size, not a fault.
 */
export class ReadOnlyModeError extends Error {
  constructor(method, url) {
    super(
      `Refused ${method} ${url}: this screen is in monitoring-only mode. Trading and `
        + 'account actions are withheld below the minimum supported viewport. Open the '
        + 'terminal on a tablet or larger to act.',
    );
    this.name = 'ReadOnlyModeError';
    this.code = 'READ_ONLY_MODE';
    this.method = method;
    this.url = url;
    /** Marks this as a deliberate local policy refusal, never a transport failure. */
    this.refusedLocally = true;
  }
}

/**
 * Module state. One writer, one reader. Starts `false`: on a desktop, which is the
 * overwhelmingly common case, nothing should change behaviour until something measures a
 * viewport below the floor.
 */
let readOnlyMode = false;

/**
 * Set by `shell/ResponsiveGate` whenever its access decision changes.
 *
 * @param {boolean} value True when the current route is read-only.
 */
export function setReadOnlyMode(value) {
  readOnlyMode = value === true;
}

/** @returns {boolean} Whether mutating requests are currently refused. */
export function isReadOnlyMode() {
  return readOnlyMode;
}

/**
 * Whether a method/path pair would be refused right now.
 *
 * Pure and exported so a test can enumerate the whole API surface without issuing a
 * request, and so a component can ask the question before offering a control at all —
 * a refusal the user never had to trigger is better UX than one they did.
 *
 * @param {string} method HTTP method, any case.
 * @param {string} url Request URL or path.
 * @returns {boolean}
 */
export function isMutationRefused(method, url) {
  if (!readOnlyMode) return false;

  const upper = typeof method === 'string' ? method.toUpperCase() : '';
  // An ABSENT method is treated as mutating. axios defaults to GET, but a config that
  // reached here without one is a config nobody checked, and guessing "probably a read"
  // is the wrong way to resolve that at a money boundary.
  if (upper !== '' && !MUTATING_METHODS.includes(upper)) return false;

  const path = pathOf(url);
  return !READ_ONLY_ALLOWED_PREFIXES.some((prefix) => path.startsWith(prefix));
}

/**
 * The path portion of `url`, without origin or query string.
 *
 * Handles both absolute (`https://host/api/x?y=1`) and relative (`/api/x`) forms, because
 * `apiClient` is configured with a `baseURL` and callers pass relative paths while
 * interceptors may see either.
 *
 * @param {unknown} url
 * @returns {string}
 */
function pathOf(url) {
  if (typeof url !== 'string' || url === '') return '';
  // `URL` needs a base for a relative input; the base is discarded.
  try {
    return new URL(url, 'http://local.invalid').pathname;
  } catch {
    return url.split('?')[0];
  }
}

/**
 * Throws {@link ReadOnlyModeError} when the request must be refused. Called by
 * `apiClient`'s request interceptor — the single choke point every request crosses.
 *
 * @param {string} method
 * @param {string} url
 * @throws {ReadOnlyModeError}
 */
export function assertMutationAllowed(method, url) {
  if (isMutationRefused(method, url)) {
    throw new ReadOnlyModeError(typeof method === 'string' ? method.toUpperCase() : 'UNKNOWN', url);
  }
}

/** Exported for tests and documentation. Do not mutate. */
export const READ_ONLY_POLICY = Object.freeze({
  mutatingMethods: MUTATING_METHODS,
  allowedPrefixes: READ_ONLY_ALLOWED_PREFIXES,
});
