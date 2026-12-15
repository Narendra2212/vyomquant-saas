# Branch protection for `main` — findings and the exact configuration to apply

**Finding: `main` has no protection of any kind.** PR #525 and PR #526 did not bypass a
rule; there was no rule. Nothing needs to be "fixed" in a bypass setting, because
nothing was being bypassed.

Measured 2026-12-15. **Not applied** — applying it changes a repository setting and
is left to the owner.

## What was measured

| Probe | Result |
|---|---|
| `GET /repos/.../branches/main/protection` | **404 `Branch not protected`** |
| `GET /repos/.../rulesets` | **`[]`** — no rulesets |
| `allow_auto_merge` | **`false`** — auto-merge was not the mechanism |
| Merge automation in `.github/workflows` | **none** (the one grep hit in `07-desktop-build.yml` is a comment) |
| `GET /repos/.../actions/permissions` | `enabled: true`, `allowed_actions: all`, `sha_pinning_required: false` |
| Repository visibility | **`public`** |

### The earlier 403 was a visibility artefact, not an access problem

An earlier probe in this workstream returned
`403 Upgrade to GitHub Pro or make this repository public`, and the honest conclusion
at the time was "classic branch protection cannot be inspected, do not assume it is
absent". That caveat can now be discharged: the repository is **public**, the endpoint
answers, and it answers **404 Branch not protected**. That is authoritative.

### How #525 and #526 merged with red checks

`Narendra2212` opened PR #525 at 05:03:17Z and merged it at 05:03:50Z — 33 seconds
later, with GitHub's auto-generated branch-name title, while checks were still
running. With no required status checks, the merge button is green from the moment
the PR exists. The account has admin rights, `allow_auto_merge` is off, and no
workflow performs merges, so this was a direct merge against an unprotected branch.

**This is a configuration gap, not misconduct.** The repository has fourteen
workflows, several of which exist specifically to stop bad merges — including
`10-paired-artifacts.yml`, whose own header lists six prior incidents of `main` going
red after a merge, one of which blocked production deploys for a day. None of them can
refuse a merge, because none of them is required.

## Recommended configuration

Five required checks, matching the deploy gate this branch adds to
`scripts/require_tests_passed.py` — so the same evidence that must be green to deploy
must also be green to merge.

```bash
gh api -X PUT repos/Narendra2212/vyomquant-saas/branches/main/protection \
  --input - <<'JSON'
{
  "required_status_checks": {
    "strict": true,
    "contexts": [
      "Frontend Build & Unit Tests",
      "Unit & Integration Tests",
      "Database Tests (PostgreSQL)",
      "Execution Tests (production posture)",
      "Provisioning, Privilege Hardening & Tenant Isolation",
      "Docker Build Validation",
      "Bandit SAST & Dependency Security Scan",
      "Trivy Secret Scan — whole repository (blocking, CRITICAL/HIGH)",
      "Blocking Dependency Vulnerability Audit (pip-audit + npm audit)",
      "Layout sweep (real browser — shell at 3 viewports, landing at 9 widths)",
      "Accessibility sweep (real browser — 15 shell routes + the public landing page)"
    ]
  },
  "enforce_admins": true,
  "required_pull_request_reviews": {
    "required_approving_review_count": 1,
    "dismiss_stale_reviews": true,
    "require_last_push_approval": true
  },
  "required_linear_history": false,
  "allow_force_pushes": false,
  "allow_deletions": false,
  "block_creations": false,
  "required_conversation_resolution": true,
  "lock_branch": false,
  "restrictions": null
}
JSON
```

### Why each setting

| Setting | Value | Reason |
|---|---|---|
| `required_status_checks.strict` | `true` | A branch must be up to date with `main` before merging. Without it, two individually-green PRs can merge into a broken combination — which is how a green #525 landed on a `main` that had moved. |
| `contexts` | the eleven job names above | **Job names, not workflow names.** The API matches check-run names, which are the `jobs.<id>.name` strings. `11 Layout` as a context would never match and would deadlock every merge. |
| `enforce_admins` | `true` | The whole point. Without it the owner account keeps the 33-second merge, and these rules document an intention rather than enforce one. |
| `required_approving_review_count` | `1` | On a single-maintainer repository this is the one genuinely debatable entry. It forces self-review through the PR UI, which is where a diff is actually read. Drop to `0` if it becomes a rubber stamp — but keep the status checks either way, because they are what caught the layout regression. |
| `require_last_push_approval` | `true` | Stops a fresh push after approval from riding an old approval. |
| `allow_force_pushes` / `allow_deletions` | `false` | `main` has merged history from several contributors' PRs; a force push would rewrite commits other branches are based on. |
| `required_conversation_resolution` | `true` | An unresolved review comment is a question someone asked and nobody answered. |
| `restrictions` | `null` | No push allowlist. Protection should come from the checks, not from a list of people. |

### Getting the context names right

Context strings must match check-run names exactly, including the em dashes in the
browser sweeps' job names. Read them from a commit that has run everything rather than
transcribing them:

```bash
gh api repos/Narendra2212/vyomquant-saas/commits/main/check-runs \
  --jq '.check_runs[].name' | sort -u
```

If a context never appears, the branch is permanently unmergeable and the symptom is
"Expected — Waiting for status to be reported" that never clears.

### Dependabot

Nine of the twenty-one open PRs are Dependabot, and `main` currently reports **13
vulnerabilities (1 critical, 7 high, 4 moderate, 1 low)**. With `strict: true` and
eleven required checks, each will need a rebase and a full check run. That is the
intended cost; the alternative is the state this document exists to describe. Consider
grouping them before turning `strict` on.

## Two things deliberately not recommended here

**Narrowing `allowed_actions`.** `allowed_actions: all` with
`sha_pinning_required: false` is looser than this repository's own convention — the
workflows already pin actions to commit SHAs by hand. Tightening it is a separate
change with its own blast radius across fourteen workflows.

**Anything touching account credentials or connected-app permissions.** Out of scope
without explicit approval, and nothing in the evidence above points at them: the merge
came from an account that legitimately holds admin rights on a branch with no rules.

## One further observation, outside CI

The repository is **public** and was private earlier the same day. Combined with the 13
open Dependabot alerts and a git history that includes an `08 Secret History Audit`
workflow, that is worth a deliberate decision rather than a default. It does not affect
the configuration above, which is why it is recorded here rather than acted on.
