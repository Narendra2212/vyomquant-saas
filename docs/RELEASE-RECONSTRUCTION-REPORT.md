# Release reconstruction report

| | |
|---|---|
| **Canonical base at branch time** | `05477d21` |
| **Canonical `main` now** | `531f37c0` (advanced by 5 commits during the work) |
| **Branch** | `kiro/vyomquant-release-reconstruction` @ `24375430` |
| **Snapshot source (read-only)** | local `master` `53d36824` |
| **Change size** | 45 files, +3,981 / −80 |
| **Deletions from upstream** | 1 (`public/vq-favicon.svg`, intentional) |
| **Deployed** | **no** |
| **CloudFront touched** | **no** |
| **Cache invalidated** | **no** |

---

## Completed and verified

### Canonical workspace
Snapshot preserved untouched: `master` still `53d36824`, working tree clean, plus
a verified `git bundle` of all refs at
`c:\Users\aa\Downloads\vyomquant-snapshot-backup\local-all-refs.bundle` (61 MB,
"bundle records a complete history"). No force push, no rewrite of `main`, no
merge of unrelated histories.

Work was done in a `git worktree` cut from `origin/main`, so the branch has
genuine common ancestry: `git merge-base HEAD origin/main` = `05477d21`.

### Six workstreams
1. **Branding** (`03ec95f`) — logo, icon set, share card, five verified profiles,
   Organization JSON-LD. Commit `dc562041`.
2. **Branding smoke scope** (`fc3c2c8`) — folded into the above.
3. **Mobile overflow** (`af4d5c1`) — `relative` on the pricing scroll container.
   Commit `d7720844`.
4. **CI gates** (`938d859`) — landing page joins `11 Layout` and `14 Accessibility`;
   five contrast violations fixed at source. Commit `b0d5e276`.
5. **CSP** (`ba68221`) — **rewritten**: enforced policy preserved, report-only
   header added, real collector built. Commit `24375430`.
6. **Rollout artifacts** (`53d3682`) — **rewritten** into Terraform + procedure.

### CSP — enforced policy preserved, proven
The `<meta>` CSP production serves is **byte-identical** in this build:

```
built_len=851   live_len=851   BYTE_IDENTICAL=True
```

Measured by extracting the tag from `dist/index.html` after a production build and
from a live fetch of `https://app.vyomquant.in/`. No enforcing header is added:
two enforced policies intersect rather than merge.

### CSP Report-Only
Declared in `terraform/cloudfront.tf` as a `custom_headers_config` entry, because
CloudFront's `security_headers_config.content_security_policy` emits only the
enforcing form. Window 1 is the enforced policy **verbatim** plus the three
directives a meta tag cannot express: `frame-ancestors 'none'`,
`upgrade-insecure-requests`, `report-to`.

`algo22-terminal/tests/unit/guards/csp-report-only.test.js` — **6/6 passing** —
reads both policies from the files that produce them and enforces a superset rule.
**Proven non-vacuous:** deleting `https://www.googletagmanager.com` from the
report-only `connect-src` failed two tests naming that exact origin; restored and
green again.

### Report collection
`POST /api/security/csp-report` — a real endpoint on the existing `/api/security`
router, reachable through the `/api/*` behaviour the distribution already has.
**7/7 tests passing.** Accepts both the legacy `application/csp-report` shape and
the Reporting API `application/reports+json` envelope array; always 204; bounded at
16 KB, content-type allow-list, 60/minute; unauthenticated by design; not in the
OpenAPI document.

### HSTS audit
`docs/HSTS-SUBDOMAIN-READINESS.md`. **`include_subdomains` and `preload` both
changed from `true` to `false`** on measured evidence:

- `https://vyomquant.in/` — **TLS handshake fails**; `http://vyomquant.in/` → 403.
  The apex resolves to `15.197.225.128` / `3.33.251.168`, not this distribution.
  Preload requires the apex to serve HSTS over HTTPS and redirect on the same
  host; this estate fails that, and a preloaded apex that cannot complete TLS is
  permanently unreachable.
- `api.vyomquant.in` and `supabase.vyomquant.in` are referenced in the repo and
  both **NXDOMAIN**; `includeSubDomains` would bind them before they exist.
- Production serves **no** HSTS header today (verified on `www` and `app`), so
  nothing existing was changed.

### Upstream preserved
One deletion, intentional. All 199 files the snapshot tree would have removed are
present, including `src/seo/RouteMetadata.jsx`, `src/seo/canonical.js`,
`infra/cloudfront/spa-rewrite-v{1,2}.js` and `scripts/prerender.mjs`.

### Local validation
| Check | Result |
|---|---|
| `eslint src/` | **exit 0** |
| Production build | **clean**, `dist/` with branding assets |
| Targeted unit run (20 files incl. `csp_fe02`, `socialLinks`, all guards) | **306 passed, 6 skipped, 0 failed** |
| CSP report-only guard | **6/6**, proven non-vacuous |
| CSP collector (pytest) | **7/7** |
| Built document assertions | icon set, share card, Organization ×5 profiles, no `vq-favicon`, no apex asset URL |

---

## Pending — awaiting GitHub Actions

Authoritative validation is CI, and it has not reported yet. Nothing below is
claimed as passing.

| Workflow | Status |
|---|---|
| `01 PR Check` | pending |
| `02 Build` | pending |
| `05 Security` | pending |
| `11 Layout` (21 tests, 2 files) | pending |
| `14 A11y` (20 tests) | pending |
| `09 Deploy Freshness` | pending |

The full local unit suite (229 files) could **not** be completed: it failed with
`ENOENT … \Temp\…\.tmp-*` after the disk fell to 0.24 GB free mid-run. That is the
same environmental class recorded previously (`ENOSPC`, `VirtualAlloc errno=1455`),
not an assertion failure — only 1 test failed against 224 passed, with 221 *files*
failing to load. The targeted 20-file run above is the local evidence; CI is the
real one.

Browser-measured gates (`11 Layout`, `14 A11y`) were not run locally for the same
reason and are submitted to CI to run, not reported as green.

---

## Blocked / not done

**Deployment.** Not authorised and not performed. `terraform/DO-NOT-APPLY.md`
records that the Terraform does not describe the running estate: a measured plan
is **101 to add, 1 to change, 1 to destroy**, including a second CloudFront
distribution and a delete-and-recreate of the live ALB's security group. There is
also no response headers policy in the account at all, consistent with production
serving zero security headers. Attaching the report-only header is a separate,
separately-authorised operator step written out in
`docs/security/CSP_REPORT_ONLY.md`.

**Mobile read-only tier.** Not reconstructed — out of the six-workstream scope,
sourced from `b4048ae9`/`7981776f` (the lineage that captured `AuthPage.jsx`
mid-edit), and it changes the mutation authorisation model, which belongs in its
own PR. Preserved in the snapshot bundle. Recommended as a follow-up.

**Safari CSP reporting.** Safari supports neither `Reporting-Endpoints` nor
`report-to`. Closing that gap means adding the deprecated `report-uri`, which is
its own decision and was not smuggled into window 1.

---

## Defects found and deliberately not fixed here

**`/openapi.json` returns 500.** Schema generation raises `PydanticUserError`:
`BeneficiaryIn` is an unresolved forward reference in the payouts router, so
`get_openapi` fails for every caller. CloudFront has a dedicated cache behaviour
for that exact path. Found because the obvious version of one collector test
fetches the schema; that test now reads `app.routes` instead, measuring the same
property without standing on a broken endpoint. Fixing an unrelated router inside
a CSP commit is how a reviewable change stops being one.

**The apex is worse than documented.** `src/seo/canonical.js` says the apex
answers on :80 with a 301 to `www`. It now answers **403**, and HTTPS fails the
handshake. Worth a look independently of HSTS.

---

## Corrections to earlier claims in this workstream

Recorded because they were load-bearing and wrong.

1. **"Production ships no CSP."** False. It ships an enforced 851-byte meta
   policy. The earlier check read the stale local file and inspected only response
   *headers*, where a meta policy never appears.
2. **"The live bundle contains no `supabase.co`."** False — three occurrences.
   They are in hostname *validation* code, not connection targets, which supports
   the same conclusion by different evidence. Re-measured against
   `/assets/index-D_aJ0Ir-.js` (806,964 bytes).
3. **"`05477d21` is current `main`."** It was at branch time; `main` is now
   `531f37c0`. Merge verified clean via `git merge-tree --write-tree` (no
   conflicts). The branch was **not** rebased, because that would require a force
   push.

---

## Side effects worth declaring

- `algo22-terminal/node_modules` was deleted from the **snapshot** working tree to
  reclaim ~633 MB. It is gitignored with zero tracked files and the snapshot tree
  was clean before and after; restore with `npm ci`. No committed or tracked
  content was touched.
- A `remote` named `origin` was added to the snapshot repository so the worktree
  could be cut from `origin/main`. `refs/heads/master` is unchanged and no upstream
  tracking was configured for it.
