# VyomQuant Research — implementation baseline

Phase A. Measured state of the repository, the production site and the CI pipeline as of
2026-12-14, plus the architectural constraints a blog has to fit inside. Every number here
was measured, not estimated; commands are given so each one can be re-checked.

## 1. Repository state

| Fact | Value |
| --- | --- |
| `origin/main` | `05477d21` — "Merge pull request #513 from Narendra2212/kiro/seo-canonical-html-redirect" |
| PR #513 | **MERGED** |
| PR #512 | merged, `b9a39f65` |
| PR #511 | merged, `3f140b53` |
| Working tree | clean apart from untracked `docs/blog/` |
| Active worktree | `C:\Users\aa\Downloads\vq-seo` |

## 2. CI status — the earlier billing block is RESOLVED

My previous report said billing was blocking every workflow. **That is now stale and I was
asked to re-verify rather than repeat it.** Re-checked against `05477d21`:

| Workflow | Conclusion |
| --- | --- |
| `01 PR Check` | success |
| `02 Build` | success |
| `05 Security` | success |
| `11 Layout` | success |
| `03 Deploy` | success |
| `06 Frontend Deploy` | **failure** |
| `09 Deploy Freshness` | **failure** (×6) |

No job carries the "payments have failed / spending limit" annotation any more. Runners are
executing normally.

### Why the frontend deploy failed, and why it is not a code defect

Run `49230740236` died at step 3 of 25, *Require the test workflow to have passed for this
commit*:

```
TEST GATE: 01 PR Check must have passed for 05477d21
REFUSING: 01 PR Check concluded 'failure' for 05477d21.
Run: https://github.com/Narendra2212/vyomquant-saas/actions/runs/49230740334
```

Run `49230740334` **now reports `success`**. It failed once, was re-run, and passed — but
the deploy gate had already read the failed conclusion and refused. The gate behaved
correctly; it simply sampled a conclusion that later changed.

Consequence: the frontend was never published for `05477d21`, so `09 Deploy Freshness`
correctly reports the frontend as stale. Both clear by re-running `06 Frontend Deploy`.

**Risk of that re-run is low.** PR #513 changed only `infra/cloudfront/spa-rewrite-v2.js`
(an unpublished artifact), one test file, and one document. No `src/` file changed, so the
built bundle is behaviourally identical to the one already live. Re-running it changes the
recorded SHA, not the user-visible site. It is still a production deploy and is listed in
§8 as needing approval.

## 3. Production state

| Check | Result |
| --- | --- |
| `GET /release.json` | `{"sha":"b9a39f65…","built_at":"2026-12-13T19:11:46Z"}` |
| `GET /` | 200, 4,430 bytes |
| Live commit | `b9a39f65` — two commits behind `origin/main` |

Production is healthy. It is serving the comment-stripped shell from PR #511.

## 4. Frontend architecture

- **Vite 7 + React 18 + react-router-dom 7**, `createRoot` (not `hydrateRoot`). Tauri
  desktop build shares the bundle.
- **No SSR, deliberately.** `tests/test_react_router_exception_premises.py` holds a
  documented security exception for CVE-2026-53666 and CVE-2026-21884 whose premises are
  literally "no Framework Mode, no SSR build, `createRoot` not `hydrateRoot`". Adopting SSR
  or MDX-via-SSR would fail that test and pull both advisories into scope. **Prerendering
  must stay a post-build Playwright snapshot.**
- **Routing**: flat `<Route>` table in `src/App.jsx`, public routes lazy-loaded behind
  `Suspense` with `PUBLIC_FALLBACK`; authenticated routes behind `AuthGuard` → `AppShell`.
- **Design tokens**: 107 tokens in `src/styles/tokens.css`, generated into
  `src/design/tokens.js` by `scripts/gen-tokens.mjs`, with `prebuild` running
  `gen-tokens.mjs --check` so a stale token file fails the build. Light and dark themes via
  `[data-theme="light"]`. Semantic groups: `surface`, `line`, `content`, `brand`, `status`,
  `env`, plus `--font-sans` / `--font-mono` and `--text-*` scale.
  **The blog must extend these, not fork them.**
- **npm scripts**: `tokens`, `prebuild`, `build`, `test`, `lint`, `validate:seo`,
  `prerender`.

### Content tooling: none exists

`package.json` has 34 dependencies and **zero** of: `mdx`, `@mdx-js/*`, `remark`, `rehype`,
`gray-matter`, `prismjs`, `shiki`, `highlight.js`, `katex`, `contentlayer`, `contentful`,
`sanity`. Everything in Phase C has to be added.

## 5. SEO infrastructure — one source of truth, and it is static

`src/seo/canonical.js` is the single registry. It exports `CANONICAL_ORIGIN`,
`PRIVATE_PATH_PREFIXES`, `CANONICAL_REDIRECTS`, `PUBLIC_PAGES`, `SITEMAP_PAGES`,
`SITEMAP_URL`, and the functions `normalisePath`, `isPrivatePath`, `canonicalPathFor`,
`canonicalUrlFor`, `pageMetaFor`.

Everything else is *derived from or asserted against* it:

| Consumer | Relationship |
| --- | --- |
| `src/seo/RouteMetadata.jsx` | rewrites `<title>`, canonical, OG, Twitter per navigation |
| `public/sitemap.xml` | static file, asserted equal to `SITEMAP_PAGES` |
| `public/robots.txt` | `Disallow` lines asserted to mirror `PRIVATE_PATH_PREFIXES` |
| `scripts/prerender.mjs` | **iterates `SITEMAP_PAGES`** to decide what to snapshot |
| `scripts/validate-seo.mjs` | CI gate |
| `infra/cloudfront/spa-rewrite-v2.js` | `PRERENDERED` asserted to equal `SITEMAP_PAGES` |

Two consequences for the blog:

1. **Good**: adding published articles to `SITEMAP_PAGES` makes `prerender.mjs` snapshot
   them automatically. No prerender change needed.
2. **Bad**: `PUBLIC_PAGES` is a frozen array with a hand-written title and description per
   path. Articles cannot be hand-listed there. `canonicalPathFor` / `pageMetaFor` must
   learn to resolve `/blog/:slug` from a generated index.

## 6. THE BLOCKING CONSTRAINT: the CloudFront function cannot enumerate articles

This is the finding that changes the design, and it is arithmetic, not opinion.

`spa-rewrite-v2.js` is **9,916 bytes** against a hard CloudFront Functions limit of
**10,240 bytes**, comments included. Headroom: **324 bytes**. The limit is already asserted
by `tests/unit/spaRewriteFunction.test.js` ("is small enough for the CloudFront Functions
size limit").

Cost of adding one article to the two maps the current design requires:

```
slug "backtest-overfitting-and-how-to-detect-it" (41 chars)
  PRERENDERED entry :  115 bytes
  reverse-map entry :  115 bytes
  per article       :  230 bytes
  headroom          :  324 bytes
  ARTICLES THAT FIT :    1
```

Even a 12-character slug costs 114 bytes per article and fits only **2**.

**So the "enumerate every route" design is dead on arrival for a blog.** A publication with
twenty articles would need roughly 2.3 kB more than the function is permitted to contain.

### Decision: a computed prefix rule, not enumeration

`/blog/<slug>` → `/blog/<slug>/index.html` as a *rule*, costing a fixed ~300 bytes once
regardless of article count. It also has to reject traversal and nested paths, and preserve
the existing exact-match behaviour for the seven static pages.

This forces a change to the existing drift guard. The test currently asserts
`PRERENDERED` keys equal `SITEMAP_PAGES` paths exactly. With a prefix rule, blog paths are
served by rule rather than by map key, so the guard must become "every sitemap path
**resolves to** a document" instead of "every sitemap path **is a key**". That is a
strictly stronger assertion and it keeps covering the static pages.

### Headroom must be reclaimed first

324 bytes is not enough to add a prefix branch. The function carries extensive prose that
belongs in `docs/cloudfront-spa-rewrite-proposal.md`; moving it is how the branch gets paid
for. This is tracked as the first task of Phase E, not as an afterthought.

## 7. Existing verification assets to reuse, not replace

| Asset | What it gives the blog |
| --- | --- |
| `.github/workflows/14-a11y.yml` | axe-core Playwright sweep over **every route**, pinned `ubuntu-24.04` |
| `.github/workflows/11-layout.yml` | layout sweep at three viewports, same pin |
| `tests/test_browser_workflows_pin_the_runner.py` | keeps all browser jobs on one pinned runner |
| `algo22-terminal/playwright.config.ts` | existing projects incl. chromium-only `layout` |
| `scripts/validate-seo.mjs` | SEO gate — currently validates the root document only |
| `tests/unit/seoCanonical.test.jsx` | canonical/sitemap/robots drift guard |
| `tests/unit/prerenderedHtml.test.js` | asserts prerendered docs carry their own metadata |
| `tests/unit/htmlPayload.test.js` | comment-stripping and payload size |

`validate-seo.mjs` validating only the root document is a real gap for a blog, and §15 of
the brief requires it to validate generated article HTML. That is a Phase E task.

## 8. Risks, and what needs approval

| Risk | Mitigation |
| --- | --- |
| Function exceeds 10 kB and cannot be published | Reclaim headroom first; size test already blocks it |
| Drift guard rewrite weakens coverage | Replace equality with resolution, which is stronger; mutation-test it |
| Blog routes deindex or shadow existing pages | `canonical.js` stays the single registry; no second sitemap |
| Blog bundle slows the trading app | Lazy-load the whole `/blog` subtree behind `Suspense`, as public routes already are |
| SSR creep breaks the react-router exception | Keep `createRoot`; prerender stays a post-build snapshot |
| Drafts leaking into production | Draft exclusion asserted in tests before any article exists |

**Needs explicit approval (not taken):**

1. Re-running `06 Frontend Deploy` to clear the stale frontend and the `09 Deploy Freshness`
   failures.
2. Publishing `spa-rewrite-v2` + `CustomErrorResponses` to CloudFront.
3. Installing the `frontend-design` plugin into the user profile.

Out of scope by instruction: DNS, apex migration, auth, payments, trading execution,
database permissions.

## 9. Content position

Per §10 of the brief, no invented research will be published. No substantive articles have
been supplied or approved, so the deliverable is the **publishing infrastructure**, shipped
with:

- a `draft: true` example article that exercises MDX, headings, code, tables and callouts
  end-to-end without appearing in the sitemap, RSS or search;
- `docs/blog/editorial-guidelines.md` and an article template;
- `/blog` kept out of `SITEMAP_PAGES` and the public navigation until at least one real
  article is published, so no empty category is promoted as a destination.

Draft exclusion is therefore not a claim but a tested property, and it is tested *before*
any real article exists.

## 10. Skill availability — re-checked, unchanged

Re-ran discovery across `.claude/skills/`, `.agents/skills/`, `.kiro/skills/`, both
workspace-level paths and the 316-plugin official marketplace. Name scan for
`ui-?ux|pro-?max|hallmark|vercel|awesome-?ux|access-?lint|heuristic|web-design|react-best|composition-pattern|frontend-design`
returned **zero** directory matches. All nine skills remain unavailable. Details and the
substitutes actually used are in `docs/blog/uiux-skill-application-matrix.md`.

## 11. Plan

| Phase | Work | Gate |
| --- | --- | --- |
| A | this document | — |
| B | UX research, design system on existing tokens | docs reviewed |
| C | MDX pipeline, article schema, metadata validation, index, search index, RSS | metadata + draft-exclusion tests green |
| D | Navigation, homepage, category pages, article page, search, ToC, related, footer | unit tests green |
| E | **Reclaim function headroom**, prefix rule, drift-guard rewrite, canonical/JSON-LD, sitemap, RSS, prerender, `validate-seo` over article HTML | size test + SEO validator green |
| F | axe sweep, keyboard, heuristics review | no critical/serious violations |
| G | Screenshots at 8 viewports, inspect, fix, measure LCP/INP/CLS/FCP/TTFB | visual QA report |
| H | PR, docs, readiness report | CI green |

Phases are sequential because E depends on D's routes existing and C's index shape.
