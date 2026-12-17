# ADR-0008: The landing page's one moving moment

## Status

Proposed (2026-12-17). Accepted when the owner merges the PR that adds it. The implementation (Phase 2 of `docs/redesign/`) starts only after that.

## Context

Identity decision D9 (`docs/redesign/IDENTITY.md`) names one signature moment. The hero's strategy graph wires itself once and then stays still: `ohlcv_feed` → EMA 9 and EMA 21 → `cross_above` → `and` (with RSI 14 < 70) → `action_buy_market`, plus one refused wire. D11 adds that motion happens once, in the hero, and that there is no scroll animation.

Phase 1a (PR #575) shipped that graph as a still SVG in `src/components/landing/StrategyGraph.jsx`. The still frame is complete and truthful without JavaScript and in the prerender. Phase 2 only adds the movement.

Three rules stand in the way, so they need a written exception.

1. The steering file (`.kiro/steering/vyomquant-frontend-excellence.md` §3, Design) allows two durations (`--transition-fast` 120 ms, `--transition-base` 180 ms) and animation of `opacity` and `transform` only. A wire that draws itself animates `stroke-dashoffset`, and a sequence of 180 ms steps reads as a flicker, not as wiring.
2. The steering file bans decorative gradients, glow and neon.
3. The master prompt allows the `motion` library only under `components/landing/**`. The Phase 1 plan assumed Phase 2 would use it. Nothing in `src/` uses it today, and it is not in `package.json`.

### What `motion` would cost

These sizes were measured on 2026-12-17 with `motion@12.23.12`. Each entry point was bundled with esbuild (minified, ESM, React external) and compressed with gzip -9:

| Smallest useful import | Raw | Gzip |
| --- | --- | --- |
| `animate()` from `motion` (imperative, no React) | 63.4 kB | 22.7 kB |
| `LazyMotion` + `domAnimation` + `m.path` from `motion/react` | 77.0 kB | 27.3 kB |
| `motion.path` from `motion/react` | 124.1 kB | 40.8 kB |

After Phase 1a, the whole landing chunk is 20.5 kB gzip. The cheapest option would more than double it to run one sequence about two seconds long. The library would also start only after hydration, so the still graph would paint first and then have to be hidden and redrawn. That is a visible flash, or the frame stays blank until JavaScript runs. The graph would also no longer be final in the prerender.

CSS `@keyframes` are already the house pattern. `src/styles/ds.css` declares `ds-shimmer` and `ds-rotate`, and every duration in it is a `var(--…)` token.

## Decision

**Animate the hero graph with CSS keyframes in one landing-scoped stylesheet. Add no dependency. Ask for no gradient exception.**

### 1. What moves, in order

The sequence runs once per page load, from first paint. It follows the graph's real data flow, so it reads as wiring, not decoration:

1. The five lane bands are present from the first frame and do not move.
2. The `ohlcv_feed` node fades in and rises 4 px (`opacity`, `transform`).
3. The three wires from the feed draw toward EMA 9, EMA 21 and RSI 14 (`stroke-dashoffset`). Each indicator node fades in as its wire arrives.
4. The wires from EMA 9 and EMA 21 draw into `Cross above`, and the RSI wire draws into `Less than`. Those nodes fade in.
5. Both wires draw into `And`, then the wire from `And` draws into `Buy (market)`.
6. Last, the dashed refused wire starts from RSI toward `Buy (market)` and stops short. The "Connection refused" box fades in beside it.

Each step lasts 400 ms, and steps overlap by 150 ms. The whole sequence takes no more than 2.4 s. It does not loop, does not replay on scroll, theme change or resize, and has no hover state.

### 2. The last frame is the Phase 1a still, exactly

Every animated property ends at the value the still SVG already has, and the keyframes use `animation-fill-mode: both`. The markup does not change: no element is added or removed, and no text changes. The `aria-label`, the stacked list below 1024 px and the disclaimer stay as they are. A screen reader gets the same description at every moment.

### 3. Reduced motion, and where nothing moves

- The keyframes are declared inside `@media (prefers-reduced-motion: no-preference)`. Under reduced motion they do not exist, so the first frame is the final frame. The global block in `tokens.css` is a second net.
- The stacked lane list shown below 1024 px never animates. On phones the page is static.
- With CSS disabled or failing, the SVG is the still graph.

### 4. The exception to the steering file, and its limits

The exception covers only the hero graph in `StrategyGraph.jsx`:

- **Duration.** One new token, `--motion-signature-step: 400ms`, in `tokens.css`. Its easing is the existing curve. Nothing outside this graph may use it.
- **Properties.** `opacity`, `transform`, and `stroke-dashoffset` on the graph's wire paths. That is about ten paths in one SVG. Nothing reflows, so layout shift stays at 0.
- **Timing.** It plays once per page load, so it never plays on a value, a price or anything in `/app/*`.

### 5. No gradient, glow or pulse

The sequence needs no gradient. A "signal pulse" travelling along the wires was considered and left out. It would need a gradient or glow, it would read as live data on a diagram that is labelled illustrative, and it would loop. The steering file's ban stands unchanged.

### 6. Where it lives

There is one stylesheet, `src/components/landing/strategyGraph.css`, imported only by `StrategyGraph.jsx`. Its rules are keyed to `data-` attributes the SVG already carries, or adds in Phase 2 (order index only). It holds no colour and declares no duration other than the token. Tauri shares the code and gets the same behaviour.

## Consequences

- **Bundle.** No JavaScript is added. The CSS grows by an estimated 1 kB or less, which Phase 2 will measure and report against the Phase 1a numbers.
- **LCP and CLS.** The LCP element stays the H1, which does not animate. Transforms and opacity cause no shift, and the Phase 2 PR must show CLS at 0.
- **Prerender and no-JS.** These are unchanged: the still graph is the static output.
- **Tests Phase 2 adds:**
  - (a) a unit test that the stylesheet's keyframes sit only inside `prefers-reduced-motion: no-preference`;
  - (b) a unit test that the token exists and that nothing outside `StrategyGraph` references it;
  - (c) a Playwright check that, after the sequence ends, the graph's bounding boxes and computed opacity match a reduced-motion load;
  - (d) the existing a11y and layout sweeps, unchanged.
- **Reversibility.** Deleting the stylesheet import returns the Phase 1a still, with no other edits.

## Alternatives considered

**`motion` (the library the plan named).** It is rejected on cost, as the table above shows. It would also start only after hydration, which means a flash of the still frame or a blank frame, and the graph would no longer be final in the prerender. Revisit it if the landing page ever needs interruptible, gesture-driven or layout animation. A once-only line drawing needs none of those.

**A lazily imported `motion/animate` after first paint.** The 22.7 kB is the same download, just moved later. The still graph would then visibly reset and replay. That is worse than either a still or a CSS sequence.

**No motion at all.** The page is already complete without it. It stays available as the fallback if the owner declines this ADR. D9 asked for the moment, so this ADR proposes the cheapest honest way to give it.

## Implementation notes (Phase 2, step 2)

These are where the build differs from the text above, and why:

- **One mask, and `pathLength="1"` on the wires.** The refused wire is dashed, so it cannot draw itself with its own dash. A solid copy draws inside a `<mask>` instead. Every wire carries `pathLength="1"`, so one dash covers the whole wire. These are the only additions to the markup. No text or accessible name changed.
- **The motion class comes off at rest.** A CSS animation restarts whenever its element is hidden and shown again, and the SVG is hidden below 1024 px. With the class left on, the sequence would replay each time the window crossed that width. After 2.6 s, `sg-graph` is removed, and the resting graph is the plain still markup.
- **Prerendered `/`.** Production serves a snapshot, and `createRoot` then replaces it. The client copy continues the sequence from first contentful paint instead of restarting it, using a `data-sg-played` mark that the snapshot carries. If the paint time is unknown, it shows the still. Measured on a local prerendered build, no element's progress went backwards across the swap.
- **JavaScript.** The step order, the offset and the timer add about 0.9 kB gzip to the landing chunk: 21.4 kB, up from 20.5 kB. The stylesheet is 345 B gzip.
- **Timing.** A wire leaves its source node in the same step the node fades in, so the wiring visibly flows. The whole sequence ends at 2.15 s.
