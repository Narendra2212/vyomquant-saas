# Release reconstruction matrix

Per-change record for the reconstruction of six local-snapshot commits onto the
canonical GitHub history.

- **Canonical base:** `05477d21` (`main` at branch time)
- **Branch:** `kiro/vyomquant-release-reconstruction`
- **Snapshot source (read-only):** local `master` `53d36824`, root `471b39b3`
- **Relationship:** **unrelated histories.** `git merge-base` exits 1. Snapshot is
  21 commits from its own root; canonical is 1,947 from a different root. Nothing
  was merged, rebased or force-pushed between them; every change below was
  re-derived or ported file by file.

## How to read the Result column

| Marker | Meaning |
|---|---|
| **ported** | File does not exist upstream; content taken from the snapshot as-is. |
| **re-derived** | File exists upstream and has diverged; change reapplied by hand against upstream content. |
| **rewritten** | Intent kept, implementation materially changed because the snapshot's premise was false here. |
| **dropped** | Deliberately not reconstructed. Reason given. |

## The 52-file snapshot scope was wrong in both directions

Treated as an inventory, not an instruction, as directed.

**Understated.** `src/lib/socialLinks.js` and all twelve `public/assets/branding/*`
files are absent from the six commits' diff entirely — they were introduced by
`b4048ae9`, a concurrent background commit outside the set. The brand components
appear as `M` rather than `A` for the same reason. Reconstructing only the 52
would have produced a branch importing `socialLinks.js` that did not exist.

**Overstated.** Several of the 52 are comment-only edits describing a mobile
read-only tier that does not exist in this repository (see Workstream 7).

---

## Workstream 1 — branding (`03ec95f`)

| Original file | Upstream state | Intended change | Upstream change since snapshot | Reconstructed as | Tests | Result |
|---|---|---|---|---|---|---|
| `src/components/brand/VyomQuantLogo.jsx` | absent | `<picture>` WebP + PNG | — | ported | `brandingSmoke` | **ported** |
| `src/components/brand/SocialMediaIcon.jsx` | absent | inlined simple-icons paths | — | ported | `socialLinks` | **ported** |
| `src/components/brand/SocialMediaLinks.jsx` | absent | profile link row | — | ported | a11y block | **ported** |
| `src/components/brand/SocialMediaSection.jsx` | absent | community strip | — | ported | — | **ported** |
| `src/components/brand/ShareLinks.jsx` | absent | share row | — | ported | — | **ported** |
| `src/lib/socialLinks.js` | absent | five verified profiles | — | ported *(not in the 52)* | `socialLinks.test.js` | **ported** |
| `public/assets/branding/*` (8 referenced) | absent | icon set, logo, share card | — | ported | `brandingSmoke` | **ported** |
| `public/assets/branding/*` (4 unreferenced) | absent | — | — | **relocated to `brand-source/`** | — | **re-derived** |
| `BRANDING.md` | absent | asset documentation | — | ported + split table | — | **re-derived** |
| `scripts/gen-branding.py` | absent | asset generator | — | ported + `SOURCE_DIR` split | — | **re-derived** |
| `scripts/verify-authpage-integrity.mjs` | absent | integrity check | — | ported | — | **ported** |
| `index.html` | present, diverged | icons, `og:image`, Organization JSON-LD | canonical host moved to `www`; comment bug fixed; **meta CSP now active** | **re-derived** | `csp_fe02` | **re-derived** |
| `src/App.jsx` | present | mark in `PUBLIC_FALLBACK` | — | re-derived | — | **re-derived** |
| `src/pages/AuthPage.jsx` | present | logo replaces `Zap`; social footer | — | re-derived | — | **re-derived** |
| `src/pages/NotFound.jsx` | present | mark on public variant | — | re-derived | — | **re-derived** |
| `src/pages/TwoFA.jsx` | present | mark above the shield | — | re-derived | — | **re-derived** |
| `src/pages/UpdatePasswordPage.jsx` | present | mark on the reset card | — | re-derived | — | **re-derived** |
| `src/pages/Wizard.jsx` | present | mark on onboarding | **no `<h1>` upstream** | **re-derived, `alt` changed** | a11y block | **re-derived** |
| `src/components/shell/ResponsiveGate.jsx` | present | mark on gate screen | no mobile read-only tier | re-derived, comments rewritten | — | **re-derived** |
| `src/components/Sidebar.jsx` | present | comment-only edits | feature referenced is absent | — | — | **dropped** |
| `public/vq-favicon.svg` | present | delete placeholder | — | deleted | — | **re-derived** |

### Decisions that changed the content

1. **Absolute asset URLs use `www`, not the apex.** The snapshot wrote
   `https://vyomquant.in/assets/branding/…`. `src/seo/canonical.js` records that
   `https://` on the apex never completes TLS — independently confirmed here
   (handshake failure; HTTP answers 403). Apex asset URLs would have sent every
   crawler to an unreachable host, reintroducing the defect PR #513 fixed.
2. **`/wizard` takes `alt="VyomQuant"`.** The snapshot used `alt=""` because it
   had an `sr-only` `<h1>` from a commit outside this set. Upstream `Wizard.jsx`
   has no heading element, so a decorative mark leaves the route with no brand
   statement at all.
3. **2.79 MB moved out of `public/`.** `vyomquant-logo-original.png` (1.91 MB),
   `-transparent` (368 KB), `-dark` (303 KB) and `-light` (340 KB) have no
   reference in `src/` or `index.html` — only in `BRANDING.md` and the generator.
   Under `public/` Vite copies them to S3, so they were unreachable objects in the
   production bucket. Deployed branding is now 447 KB over 8 files.
4. **Sidebar comment edits dropped.** They describe `MOBILE-RO-01`, absent here.

---

## Workstream 2 — branding smoke scope (`fc3c2c8`)

| Original file | Upstream state | Result |
|---|---|---|
| `tests/e2e/brandingSmoke.spec.ts` | absent | **ported** (final content, both commits folded) |

---

## Workstream 3 — mobile overflow (`af4d5c1`)

| Original file | Upstream state | Intended change | Result |
|---|---|---|---|
| `src/components/landing/Pricing.jsx` | **defect present unchanged** | `relative` on the scroll container; `useId`; `role="region"`; scroll hint | **re-derived** |
| `tests/e2e/landingResponsive.spec.ts` | absent | nine-width assertion spec | **ported** |

Upstream verified to carry the same defect before editing: `overflow-x-auto` with
no `position` at line 822, `sr-only` spans at 303 and 311.

---

## Workstream 4 — CI gates (`938d859`)

| Original file | Upstream state | Intended change | Result |
|---|---|---|---|
| `.github/workflows/11-layout.yml` | present, same structure | job name + rationale | **re-derived** |
| `.github/workflows/14-a11y.yml` | present, same structure | job name + rationale | **re-derived** |
| `tests/e2e/a11yRatchet.spec.ts` | present | `PUBLIC_STATES`, `measurePublic`, public describe block | **re-derived** |
| `src/components/download/PlatformArtifact.jsx` | present, construct identical | contrast fix | **re-derived** |
| `src/components/landing/DownloadSection.jsx` | present, construct identical | contrast fix | **re-derived** |

No `run:` step changed. `playwright.config.ts` already selects by tag (`layout`
greps `/@layout/`). Every selector the new a11y block depends on was confirmed
present upstream first: `main#main-content`, `Open navigation menu`
(Navbar.jsx:132), `Build Your First Strategy Free` (Hero.jsx:171),
`a[data-social-platform]`. The helper reuses upstream's `AXE_SOURCE`,
`WCAG_TAGS` and `Violation` rather than redeclaring them.

---

## Workstream 5 — CSP (`ba68221`) — **rewritten**

| Original file | Upstream state | Snapshot intent | Result |
|---|---|---|---|
| `index.html` | **meta CSP ACTIVE** | remove the meta CSP | **dropped — premise false** |
| `terraform/cloudfront.tf` | RHP exists in config | add CSP | **rewritten** — report-only custom header; HSTS corrected |
| `tests/unit/csp_fe02.test.js` | present, passing | repoint to a removed tag | **dropped** — tag stays, test stays |
| `tests/unit/apiBaseOrigin.test.js` | present | repoint | **dropped** |
| `tests/unit/design/theme.test.js` | present | repoint | **dropped** |
| `tests/test_pay01_razorpay_checkout_frame_allowed.py` | present | repoint | **dropped** |
| `tests/test_tauri_csp_configuration.py` | present | repoint | **dropped** |
| `tests/unit/guards/security-headers.test.js` | absent | guard | **rewritten** as `csp-report-only.test.js` |
| `docs/security/CSP_DEPLOYMENT.md` | absent | procedure | **rewritten** as `CSP_REPORT_ONLY.md` |
| `backend_app/routers/security.py` | present | — | **new** — report collector |
| `tests/test_csp_report_collector.py` | — | — | **new** — 7 tests |

**Why rewritten.** The snapshot removed the meta CSP on the finding that it sat
inside an unterminated comment and never applied. True of the snapshot; false
here. Upstream closed the comment and production serves the policy — verified by
reading it out of a live fetch. The five test repoints all existed to accommodate
a removal that is not happening, so all five are dropped and those tests stay
green as written.

The snapshot's replacement 751-byte policy also dropped three analytics grants
production serves. Retained, and the superset rule is now enforced by a test
proven to fail on a removed origin.

---

## Workstream 6 — rollout artifacts (`53d3682`)

| Original artefact | Result |
|---|---|
| `infra/csp-rollout/rhp-report-only.json` | **rewritten** into `terraform/cloudfront.tf` |
| `infra/csp-rollout/rhp-enforcing.json` | **dropped** — no enforcing header; two enforced policies intersect |
| `infra/csp-rollout/EEOXECPHQ8SR0-original.json` and `-rollback-body.json` | **dropped** — point-in-time snapshots; `CSP_REPORT_ONLY.md` requires a fresh `get-distribution-config` read instead |
| `infra/csp-rollout/staging-distribution-config.json` | **dropped** — continuous deployment is blocked by `http2and3` |
| `infra/csp-rollout/prod-attach-*.json` | **dropped** — superseded by the documented operator procedure |
| `infra/csp-rollout/verify-headers.sh` | **rewritten** as the verification section of `CSP_REPORT_ONLY.md` |
| `scripts/csp-report-only-probe.mjs`, `verify-csp-policy.mjs`, `gen-csp-rollout-artifacts.mjs` | **dropped** — they generated and validated the artefacts above |

The committed JSON bodies were snapshots of a distribution that has since been
re-read; shipping them invites an operator applying a stale body with a stale
ETag. The procedure now derives the body from a live read.

---

## Workstream 7 — mobile read-only tier — **out of scope, not reconstructed**

Not one of the six commits. Introduced by `b4048ae9` and `7981776f`, both from
the concurrent background process. Absent upstream: `src/lib/mobileCapabilities.js`,
`ACCESS.READ_ONLY`, `READ_ONLY_ROUTES`, the API interceptor mutation guard and the
Requirement 2.2 secondary header row.

Not ported, for three reasons:

1. It is outside the authorised six-workstream scope.
2. `b4048ae9` is the commit that captured `AuthPage.jsx` mid-edit (`<Zap>`
   rendered with its import already removed), so that lineage needs its own
   verification pass rather than inclusion in a branding PR.
3. It changes the authorisation model for mutations. That belongs in its own
   reviewable pull request, not folded into 45 files of branding, layout and CSP.

Recommended as a follow-up PR. The snapshot bundle preserves it in full.

---

## Upstream features explicitly verified intact

`git diff --diff-filter=D origin/main HEAD` reports exactly one deletion:
`algo22-terminal/public/vq-favicon.svg`, intentional.

The 199 files the snapshot's tree would have deleted are all present, because the
branch was built from `origin/main` and never overlaid with the snapshot tree.
Spot-checked: `src/seo/RouteMetadata.jsx`, `src/seo/canonical.js`,
`docs/canonical-domain.md`, `infra/cloudfront/spa-rewrite-v1.js` and `-v2.js`,
`infra/cloudfront/custom-error-responses.json`, `scripts/prerender.mjs`,
`scripts/validate-seo.mjs`, `docs/search-console-checklist.md`.
