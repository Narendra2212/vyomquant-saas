/**
 * ═══════════════════════════════════════════════════════════════════════════
 * devLog — lifecycle narration that never reaches a production console
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * WHY THIS EXISTS. Several modules narrated their own progress with an unconditional
 * `console.log`: `websocketClient.js` announced every connect, every frame and a
 * `Subscribed to:`/`Unsubscribed from:` pair per channel per mount, and
 * `pages/Strategies.jsx` announced every request it issued together with the payload that
 * came back. In production that was dozens of lines per page view before a trader did
 * anything, and the cost was not noise for its own sake — it was that the entries which DO
 * matter (a refused subscription, a message gap, a failed read) became unfindable in the
 * console dump attached to a bug report.
 *
 * Two of those lines were also disclosures. The socket logged its full URL, whose per-user
 * form is `/ws/user/<uuid>`, and the strategies page logged whole API response bodies.
 * Neither belongs in a console that a screenshare or a support ticket can capture.
 *
 * WHAT IS DELIBERATELY NOT ROUTED THROUGH HERE. `console.warn` and `console.error` stay as
 * they are. They report things a trader can be affected by, there are few of them, and a
 * production console that still answers "what went wrong" is worth keeping — the same
 * reasoning by which `apiClient.js` keeps logging real API faults in production while
 * dropping its `SLOW_API_REQUEST` telemetry. Use `devLog` for narration, not for faults.
 *
 * WHAT THIS DOES AND DOES NOT REMOVE FROM THE BUNDLE — measured, not assumed.
 * `import.meta.env.DEV` is replaced by Vite with a literal `false` in a production build, so
 * the body of `devLog` is dead code and nothing is ever logged. But because the gate lives
 * in a FUNCTION IN ANOTHER MODULE rather than inline at the call site, the minifier keeps
 * the call itself — `devLog("…")` survives as a call to an empty function, and its string
 * arguments survive with it. A direct `if (import.meta.env.DEV) console.log("…")` IS
 * eliminated outright, argument strings included, which is what `apiClient.js`'s auth-401
 * guard relies on.
 *
 * That trade is taken knowingly: the behaviour this module exists for (nothing narrated in
 * production, no UUID or response body logged) holds either way, and one named helper reads
 * better across 24 call sites than 24 inline guards. What it is NOT is a bundle-size
 * optimisation — roughly a kilobyte of now-unreachable string literals ships. Anything that
 * must genuinely leave the bundle needs the inline form.
 *
 * `import.meta.env.DEV` is read at CALL TIME rather than captured at module load, for the
 * two reasons `design/errorCopy.js` and `components/ds/devAssert.js` both record: a test can
 * stub it with `vi.stubEnv('DEV', false)`, and a production build still gets the folded
 * `false`.
 *
 * @module utils/devLog
 */

/** True in development and under the test runner; false in a production bundle. */
export function isDevelopment() {
  return import.meta.env.DEV === true;
}

/**
 * Narrate something in development only.
 *
 * Arguments are forwarded to `console.log` untouched, so existing call sites keep their
 * formatting, their template literals and their emoji prefixes.
 *
 * @param {...unknown} args Anything `console.log` accepts.
 */
export function devLog(...args) {
  if (isDevelopment()) console.log(...args);
}

export default devLog;
