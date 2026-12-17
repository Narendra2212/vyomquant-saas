# Frontend redesign: status

Read this first when resuming. Each phase gets one branch and one PR. The owner merges; Claude never pushes to `main`, merges or deploys.

## Current phase

**Phase 3 plan approved (2026-12-17, "Approve plan as proposed").** Building in the order Q6 set: first the document-scroll fix from 3e (Profile, Live Trading), then 3a, 3c, 3b, 3d, then the rest of 3e.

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
- [ ] Phase 2, step 2: the self-wiring graph (PR open).
- [ ] Phase 2: the builder showcase (`#build`).
- [x] Phase 3 inventory and plan written (2026-12-17).
- [ ] Phase 3: the builder and app shell (PRs 3a–3e, after approval).
- [ ] Phase 4: remaining pages, one PR per page.

## Decisions

- 2026-12-17: Phase 3 plan approved as proposed. Q1: Leaderboard and Copy Trading go under Practise & Discover after Marketplace; TradingView alerts go under Build & Test after Backtester. Q2: keep the 768px gate for now; lifting it for read-only pages is revisited in Phase 4. Q3: add keyboard "add block". Q4: keep the on-canvas zoom controls and remove the toolbar's duplicate zoom in, zoom out and fit. Q5: Paper Trading's chip becomes "PRICE STREAM DISCONNECTED". Q6: scroll fix first, then 3a, 3c, 3b, 3d, then the rest of 3e.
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
