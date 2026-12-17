# Frontend redesign: status

Read this first when resuming. Each phase gets one branch and one PR. The owner merges; Claude never pushes to `main`, merges or deploys.

## Current phase

**Phase 0: audit and baseline.** Done and awaiting the owner's approval. Nothing past Phase 0 has started.

## Done

- [x] Phase 0 baseline: build, lint, vitest, Playwright layout and a11y, bundle sizes, landing LCP/CLS. Results are in `AUDIT.md` §1.
- [x] Screenshots of every public route at 1440 and 390, in `baseline/`.
- [x] Comparison with 5 of 6 competitors from their public pages (Cryptohopper refused automated fetch).
- [x] `AUDIT.md`: comparison table, where we are stronger and weaker, ranked fixes F1–F14.

## Pending

- [ ] **Owner approval of Phase 0.**
- [ ] Seeded test account for `/app/*`: `TEST_BASE_URL` plus an `A11Y_STORAGE_STATE` file. Until it exists, every `/app/*` page is **unverified**.
- [ ] Approval to install the extra skills (grill-me; tastemaker; better-interface, typography, colors and layout). Each needs its README, licence and scripts reviewed and its source commit recorded before install. These are needed from the identity step on.
- [ ] Identity step: a grill-me interview, 3 directions, then `IDENTITY.md`.
- [ ] Phase 1, the landing page. Write `inventory/landing.md` before any edit. Then an ADR for the landing motion and gradient exception, with the steering file updated.
- [ ] Phase 2: the builder showcase (`#build`).
- [ ] Phase 3: the builder and app shell.
- [ ] Phase 4: remaining pages, one PR per page.

## Decisions

- 2026-12-17: Phase 0 measures production (`app.vyomquant.in`) for screenshots and real-network LCP. Later PRs compare against a local `vite preview` of `main` measured the same way.
- 2026-12-17: Playwright in this container runs through a throwaway override config that points at `/opt/pw-browsers/chromium`. The repo pins 1.59.1, which needs Chromium build 1217, but the container has 1243. The override is not committed. Recreate it when resuming (see the next section).

## Open questions for the owner

1. **F5 `/wizard` signed out** shows the error page. The fix may touch the route guard, which is out of UI scope. Is it in scope, and if so, which behaviour do you want (redirect to `/signin`)?
2. **F8 first-visit theme.** Should `/` default to dark for first-time visitors even when the OS is light? A saved choice would still win.
3. The steering file's baseline numbers (4,333 tests) are out of date: the real count is 4,746 tests, 14 skipped. Update them in the Phase 1 PR?
4. Should competitor research retry Cryptohopper manually, or leave it out?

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
