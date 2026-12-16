---
name: vyomquant-live-interface-engineering
description: Engineering rules for VyomQuant's real-time trading surfaces. Use when touching websocketClient.js, websocketSafety.js, useNotificationStream, streaming price or position updates, connection health indicators, stale-data detection, or any table or chart that updates while mounted. Covers preserving the existing WebSocket architecture instead of adding polling, reconnect and backoff behaviour, last-updated and staleness signalling, avoiding layout shift and scroll-jumping during ticks, memoisation and selector patterns to stop whole-page rerenders, throttling chart redraws, and keeping long-running trading sessions stable without leaks. Read before changing any live-updating component in algo22-terminal.
license: Proprietary — VyomQuant / Aerora Dynamics Private Limited
metadata:
  author: VyomQuant frontend team
  version: 1.0.0
  applies_to: algo22-terminal/src
---

# VyomQuant Live Interface Engineering

Streaming market data is not ordinary dashboard state. A pattern that is fine for
a settings page becomes a performance or correctness defect at 10 updates a second.

## 0. Preserve the existing architecture

`src/websocketClient.js` and `src/websocketSafety.js` are the connection layer.
`hooks/useNotificationStream` is the **single** transport for backend
notification events; it holds a ref-counted module subscription so a second mount
cannot double a toast.

**Do not replace working WebSocket infrastructure with polling.** Do not open a
second socket. Do not add a competing client library. If you need a new stream,
add a subscription to the existing client.

## 1. Connection health must be visible and honest

Model the full set of states; do not collapse them to "online/offline":

| State | Meaning | Do |
| --- | --- | --- |
| `connecting` | First attempt in flight | Show connecting, not an error |
| `connected` | Live and receiving | `token.status.connected` |
| `idle` | Connected, nothing subscribed | **Idle is not down.** A deliberate disconnect returns to idle and stays there |
| `reconnecting` | Dropped, retrying | Show attempt state, keep last values marked stale |
| `disconnected` | Down, not retrying | Explain, offer retry |
| `failed` | Retries exhausted | Explain, offer retry |

The existing test suite asserts the idle distinction
(`tests/unit/shell/connectionIdle.test.js`) — an unused socket is idle, not down.
Do not regress it by rendering idle as an error.

Surface health **where the affected data is**, not only in a shell corner. A user
reading a position table needs to know that table is stale.

## 2. Staleness is a first-class state

1. Every streaming surface records a **last-updated timestamp**.
2. Past a threshold with no update, mark the data **stale** — dim it, badge it, or
   both. Never silently keep drawing an old number as current.
3. On reconnect, **re-fetch a snapshot** before clearing the stale flag. Resuming a
   stream does not repair the gap it missed.
4. Never let a stale value flow into an order confirmation without a warning. See
   `vyomquant-trading-safety-ux`.

Staleness must be communicated non-visually too — a `role="status"` live region,
not colour alone.

## 3. Render containment

A tick must not rerender the page.

- Subscribe **at the leaf** that displays the value, not at a page-level provider
  that re-renders every child.
- Select the narrowest slice. A component showing one pair's price must not depend
  on the whole book.
- `React.memo` the leaf with an explicit comparator when props are objects.
- `useMemo` derived values; `useCallback` handlers passed to memoised children.
- Never create a new object or array literal in a provider's value on every tick —
  it defeats every downstream `memo`.
- Keep high-frequency values **out of React state** when they only need to be
  painted: a ref plus a targeted DOM write, or a dedicated subscribing leaf, beats
  a `setState` storm. Measure before reaching for this.

Verify with the React DevTools profiler, or `react-doctor` / `improve-react`.
"Looks fast" is not a measurement.

## 4. No layout shift, no scroll jumping

This is where live tables usually fail.

- **Reserve width for numbers.** Use tabular numerals and a fixed-width column so
  `1.9` → `1,912.44` does not resize the column and reflow the row.
- **Stable keys.** Key rows by a stable identity (order id, position id, symbol) —
  never by array index. An index key makes every insertion look like a mutation of
  every following row.
- **Do not re-sort on every tick** unless the user asked for live sorting. A table
  that reorders under the cursor is unusable.
- **Preserve scroll position** across updates. Never reset `scrollTop` on a data
  change.
- **Do not animate price changes.** A flash on every tick is noise, costs a paint,
  and at speed becomes a strobe. If a directional cue is wanted, make it brief,
  token-based, and disabled under `prefers-reduced-motion`.
- Keep streaming regions out of the document flow of static content so a change
  cannot push unrelated layout. Target CLS ≤ 0.1.

The `@layout` Playwright project asserts box geometry
(`.github/workflows/11-layout.yml`). Use it, and the `fix-layout-shift` skill.

## 5. Charts

`ds/Chart` wraps recharts and is **lazy-imported only** (see
`vyomquant-design-system` §4).

- **Never redraw a chart on every tick.** Batch into an interval appropriate to
  the series — typically 250 ms to 1 s. A candle chart does not need 60 fps.
- Append to the series; do not rebuild the whole dataset per update.
- Cap retained points for long sessions. An unbounded series is a memory leak that
  surfaces after hours — exactly the sessions traders run.
- Memoise the data array. A new array identity each render forces a full recompute.
- Resize via `ResizeObserver`, debounced. Never a `window.resize` handler that
  re-renders synchronously.
- Give every chart a text alternative: an accessible summary or an adjacent table.
  A canvas or SVG alone is not accessible.

## 6. Long-running session stability

Trading sessions run for hours. Leaks matter here more than anywhere else.

Every `useEffect` that subscribes must unsubscribe:

- WebSocket handlers
- `setInterval` / `setTimeout`
- `ResizeObserver` / `IntersectionObserver` / `MutationObserver`
- `addEventListener`, including on `window` and `document`
- `AbortController` for in-flight fetches on unmount

Also:

- Bound every growing buffer — trade logs, notification lists, chart series.
- Cancel timers on unmount; a timer firing into an unmounted component is a state
  update on a dead tree.
- Guard async resolution with a `cancelled` flag, the pattern already used by
  `AdminGuard` and `useGuardedAuthToken` in `App.jsx`.
- Clear backoff timers on a successful reconnect so they cannot fire later.

Validate with a long-session soak: leave the terminal open, watch heap and
listener counts, confirm both plateau.

## 7. Reconnect behaviour

- Exponential backoff with jitter and a ceiling. Never a tight retry loop.
- Cap attempts, then move to `failed` with an explicit user-triggered retry.
- On reconnect: re-authenticate, re-subscribe, **re-fetch a snapshot**, then clear
  stale flags.
- Reconnecting must not duplicate subscriptions. Reconnecting five times must not
  produce five handlers for one stream.
- Never drop a user out of a page because the socket dropped. Degrade the data,
  keep the page.

## 8. Checklist

- [ ] Existing WebSocket client reused; no new polling, socket or library
- [ ] All connection states modelled; idle rendered as idle, not down
- [ ] Last-updated timestamp recorded and shown
- [ ] Stale data marked, announced, and re-snapshotted on reconnect
- [ ] Subscription at the leaf; narrow selectors; memoised props
- [ ] No new object/array identity per tick in a provider
- [ ] Numeric columns fixed-width with tabular numerals
- [ ] Stable row keys; no re-sort or scroll reset on tick
- [ ] No animation on price updates; `prefers-reduced-motion` respected
- [ ] Chart updates batched, series appended and bounded, resize debounced
- [ ] Every subscription, timer and observer torn down on unmount
- [ ] Reconnect uses backoff, re-subscribes once, re-fetches a snapshot
- [ ] Soak-tested: heap and listener counts plateau
