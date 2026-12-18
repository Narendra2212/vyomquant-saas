# Frontend redesign: status

Read this first when resuming. Each phase gets one branch and one PR. The owner merges; Claude never pushes to `main`, merges or deploys.

## Current phase

**Phase 3 (the builder and app shell), in the approved order 3e scroll fix, 3a, 3c, 3b, 3d, rest of 3e.** 3e scroll fix merged; 3a, 3c, 3b and 3d have PRs open, stacked in that order. Next: the rest of 3e.

## Done

- [x] Phase 0 baseline: build, lint, vitest, Playwright layout and a11y, bundle sizes, landing LCP/CLS. Results are in `AUDIT.md` §1.
- [x] Screenshots of every public route at 1440 and 390, in `baseline/`.
- [x] Comparison with 5 of 6 competitors from their public pages (Cryptohopper refused automated fetch).
- [x] `AUDIT.md`: comparison table, where we are stronger and weaker, ranked fixes F1–F14.
- [x] Phase 0 approved by the owner (2026-12-17).
- [x] Identity step: grill-me interview (2 rounds) and 3 directions; the owner chose B with C's voice (2026-12-17).
- [x] Extra skills reviewed and installed, project-only, under `.claude/skills/` (see "Installed skills").

## Pending

- [ ] Seeded test account for `/app/*`: `TEST_BASE_URL` plus an `A11Y_STORAGE_STATE` file. Until it exists, every `/app/*` page is **unverified**.
- [x] `inventory/landing.md` and `phase1-plan.md` written (2026-12-17).
- [x] Plan questions answered (2026-12-17): Q1 by PR #573; Q2, Q3 and Q4 approved ("Accept your proposals").
- [x] Phase 1a implemented: 11 bands, still D9 graph, F1 (footer mojibake), F2 (no trailing order), F3 (banner on phones), D2 (first visit dark). Verification is in the PR body.
- [ ] Q2 follow-up: `/download` must carry every install warning and checksum line before the download band can shrink on `/`. Until then the band stays whole.
- [x] Phase 1a merged (PR #575, 2026-12-17).
- [x] Phase 2, step 1: ADR-0008 and the steering exception merged (PR #576, 2026-12-17).
- [x] Phase 2, step 2: the self-wiring graph merged (PR #577, 2026-12-17).
- [x] Phase 2, step 3: the builder showcase (`#build`) at the top of the Logic chapter merged (PR #580).
- [ ] Phase 3: the builder and app shell.
- [ ] Phase 3, step 2 (3a, PR open): compact palette rows with details behind a disclosure (9 rows visible at 1440x900, was 2), named port chips (`close · PRICE_SERIES`), named handle rows on canvas nodes with 2+ ports on a side, and Enter/Space on a row adds the block at the canvas centre. Screenshots are in `phase3/3a/`. Deferred: `NodePreview.jsx` muted text (one axe node, dark theme), to 3c.
- [ ] Phase 3, step 3 (3c, PR open, stacked on 3a): the two banners above the canvas become one header line shared with the action-refusal reasons: "N errors · M warnings — first message", a "Go to <block>" button that cycles through affected blocks, and "Show list" when the backend report is authoritative. The local-check note appears once. Issue rows name the block ("MACD (n-2)"). Go to centres the block (no animation under reduced motion) and moves focus to the inspector heading. Text in `NodePreview.jsx`, `NodeTrace.jsx` and the palette count moves from the muted token to secondary; axe on the builder is now 0 in both themes. Screenshots are in `phase3/3c/`. Not done: making the status strip's check count a link to the panel.
- [ ] Phase 3, step 4 (3b, PR open, stacked on 3c): one zoom cluster, on the canvas (the toolbar's zoom in, zoom out and fit view are gone, Q4), restyled to tokens in both themes with the attribution kept; React Flow's interactivity toggle removed, because it could turn dragging and connecting back on under a deployed version's read-only lock; every fit capped at 100%, so a first drop lands at natural size (was up to 2x); lane labels never ellipsised (a lane too narrow for its name, as at 1024, shows its icon and number, with the full label kept in its accessible text and title). Also fixed: in review mode (768–1023px) the canvas rendered 0px wide on `main`, so a strategy opened there showed nothing; a new layout spec covers it. Screenshots are in `phase3/3b/`.
- [ ] Phase 3, step 5 (3d, PR open, stacked on 3b): the empty canvas offers two actions instead of a monospace hint: "Add a data block" (opens the library, clears a search that hides Market Data, expands it and focuses its first add button, so Enter adds a block; a ring marks it after a pointer click too) and "Start from a template" (`/app/strategies?templates=1`, the F1 quick start). The DATA sentence is unchanged under them. Review mode keeps its own sentence with no actions. Screenshots are in `phase3/3d/`.
- [ ] Phase 4: remaining pages, one PR per page.

## Decisions

- 2026-12-17: The builder showcase draws the builder's own card. `NodeCard` was moved verbatim out of `StrategyBuilder.jsx` into `components/builder/NodeCard.jsx` ("Extract shared card"), and the refusal wording into `lib/connectionRefusal.js`; the builder re-exports both, so its exports are unchanged. It sits at the top of the Logic chapter ("Inside the Logic chapter") and does not move: the hero stays the one signature moment.
- 2026-12-17: The refusal on the showcase is whatever the builder's check says over the backend registry, and the test runs the check over the backend's full fixture as well as the four-block slice. That test caught a slice that read as a type mismatch; the real rule is category flow ("INDICATOR cannot feed ACTION"), so that is what the page shows.
- 2026-12-17: The showcase is lazy-loaded. Its check brings the builder's legality and validation code (about 18 kB gzip), which would have nearly doubled the landing chunk. Landing chunk: +0.4 kB gzip against `main` (21.67 → 22.07); the lazy part is 20.4 kB across three chunks; LCP and CLS unchanged. The fallback reserves its measured height.
- 2026-12-17: The card's `block_id` line moved from `content-muted` to `content-secondary` (3.01:1 → passes). The landing gate caught it; the builder canvas had never been swept with nodes on it, so it is fixed in the builder too.
- 2026-12-17: The reviewer agent found that builder cards had **no border at rest**. `color + '90'` appended hex alpha to a `var()` token, which is invalid CSS, so the browser dropped the whole border; on hover a 2px border appeared and the card grew 4px. It now uses `color-mix(in srgb, <token> 56%, transparent)`, so builder cards show their stage-band border at rest. The showcase passes `interactive={false}`: no hover state, transition or pointer cursor.
- 2026-12-17: The showcase fails closed. If the check stops accepting a drawn wire, or stops refusing the shortcut, it draws nothing. A local error boundary keeps a failed chunk load from taking down the whole landing page.
- 2026-12-17: Follow-up, not this PR: in the light theme, with the page scrolled, axe measures the landing nav's links at 2.21:1 (9 nodes at 1280, 1 at 768). Identical on `main`. The a11y gate measures only the top of the page in dark, so it does not see this.
- 2026-12-17: Follow-up, not this PR: opening `/` with an anchor (`/#logic`, `/#pricing`) does not scroll to it on first load; measured the same on `main`.

- 2026-12-17: The owner accepted ADR-0008 by merging PR #576: the hero motion is CSS keyframes, not `motion`, and there is no gradient exception.
- 2026-12-17: Production serves `/` prerendered, and `createRoot` then replaces that DOM. The graph marks `<html data-sg-played>` so the snapshot carries it; the fresh copy continues the sequence from first contentful paint instead of restarting it. Measured locally on a prerendered build: no element's progress ever went backwards across the swap.
- 2026-12-17: Two kept section headings stay where they are ("Keep headings"): "Four things that decide whether a bot survives" opens chapter 4 (Checks), and the product-tour intro opens chapter 3 (Logic). Each now describes more than its own chapter; the owner chose not to move them into a page-level intro.
- 2026-12-17: Phase 1a kept `DownloadSection` whole on `/`. Q2 was approved on the condition that `/download` carries every installer string; it does not (it shows one platform at a time and lacks the "same account" line and the checksum-notes link).
- 2026-12-17: Opening `/` dark (D2) made the a11y sweep measure the landing page in dark for the first time. Muted 10–11px labels failed contrast there (3.01–3.27:1), including three qualifiers in the Pricing capacity table. They now use `content-secondary`; that is the only change inside `Pricing.jsx` (a colour class, no wording, amount or logic).

- 2026-12-17: F8 was answered by identity decision D2. First-time visitors to `/` get the dark theme; a saved choice wins; `/app` is unchanged.

- 2026-12-17: Phase 0 measures production (`app.vyomquant.in`) for screenshots and real-network LCP. Later PRs compare against a local `vite preview` of `main` measured the same way.
- 2026-12-17: Playwright in this container runs through a throwaway override config that points at `/opt/pw-browsers/chromium`. The repo pins 1.59.1, which needs Chromium build 1217, but the container has 1243. The override is not committed. Recreate it when resuming (see the next section).

## Installed skills

All are MIT-licensed. Each upstream licence is copied as `LICENSE.upstream` next to the skill. They were copied unmodified.

| Skill | Source | Commit | Review notes |
| --- | --- | --- | --- |
| grill-me, grilling | github.com/mattpocock/skills (`skills/productivity/`) | `0cf239c83ccd814b53e8d526dd7bef0e9a49aca3` | Instructions only. grill-me calls grilling. |
| better-interface, better-typography, better-colors, better-layout | github.com/jakubkrehel/skills | `f8457b0f6c786ae1342d20ecd85ef8e332d652a2` | Instructions only, no scripts. They hand off to sibling skills that are not installed (accessibility, motion, ui, writing). |
| tastemaker (with its bundled `ideagram`) | github.com/codeswithroh/tastemaker (`skills/tastemaker/`) | `e94338dcfcbec66e27e3db913fd52264bfada882` | Instructions plus 18 Python scripts. Network use goes only through `_netguard.py`, an https-only list of allowed hosts (iconify, openverse, pixabay, jsdelivr, cdnjs). No subprocess, exec or eval was found. Installed at the owner's request (2026-12-17). |

**Rules for using tastemaker here.** Where it conflicts with this project, the project wins: the master prompt, the steering file and the `vyomquant-*` skills.

- No generated palettes. Cyan and the existing tokens stay.
- No shadcn, registry or MCP component pulls, and no second component or icon library.
- No GSAP or CDN scripts. The only animation library is `motion`, and only under `components/landing/**`.
- No stock photos or fetched brand logos. Its truth rules on invented metrics still apply.
- Don't run `fetch_*.py` or `install_cursor.py`.
- Only offline checks are allowed (`check_contrast.py`, `anti_slop_scan.py`, `audit_motion.py`), and only after reading each script.
- Its `.tastemaker/` state files are not written to the repo. Decisions go in `docs/redesign/IDENTITY.md`.

## Open questions for the owner

1. **F5 `/wizard` signed out** shows the error page. The fix may touch the route guard, which is out of UI scope. Is it in scope, and if so, which behaviour do you want (redirect to `/signin`)?
2. The steering file's baseline numbers (4,333 tests) are out of date: the real count is 4,746 tests, 14 skipped. Update them in the Phase 1 PR?
3. Should competitor research retry Cryptohopper manually, or leave it out?

## How to re-run the baseline

```bash
cd algo22-terminal
npm ci && npm run build && npm run lint && npx vitest run
# Playwright: the container's Chromium differs from the pinned version, so use an override config (do not commit it):
cat > pw.local-baseline.config.ts <<'EOF'
import base from './playwright.config';
const exe = { launchOptions: { executablePath: '/opt/pw-browsers/chromium' } };
export default { ...base, use: { ...base.use, ...exe },
  projects: (base.projects ?? []).map((p: any) => ({ ...p, use: { ...p.use, ...exe } })) };
EOF
CI=1 npx playwright test -c pw.local-baseline.config.ts --project=layout --trace off
CI=1 npx playwright test -c pw.local-baseline.config.ts --project=a11y --trace off
rm pw.local-baseline.config.ts
git checkout -- bundle-analysis.html   # the build rewrites it
```
