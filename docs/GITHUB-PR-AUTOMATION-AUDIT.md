# GitHub PR Automation Audit

Investigation into two reported anomalies: PR #557 merging unusually quickly, and
PR #560 changing from draft to ready without the author's action.

Every finding below is from the GitHub API, recorded with the query that produced
it. Where the evidence does not identify a cause, this says so rather than
inferring one.

## 1. Headline findings

1. **`main` has no branch protection and no rulesets.** CI is advisory. Nothing at
   the platform level prevents a merge while checks are pending or failing.
2. **GitHub's native auto-merge is disabled**, so no platform automation merged
   either PR.
3. **Both merges are attributed to the human account `Narendra2212` (`type=User`,
   not a bot.)** No GitHub App or bot appears in either timeline.
4. **PR #560 was merged nine seconds after being marked ready for review**, at a
   head commit that was already one commit out of date.
5. **A verified fix was lost as a result.** See §4 — this is the concrete harm, and
   it is the reason this audit matters beyond process tidiness.

## 2. Evidence

### 2.1 Repository configuration

```
gh api repos/Narendra2212/vyomquant-saas --jq '{allow_auto_merge, delete_branch_on_merge, default_branch}'
→ allow_auto_merge:        false
→ delete_branch_on_merge:  false
→ default_branch:          main

gh api repos/Narendra2212/vyomquant-saas/branches/main/protection
→ HTTP 404  "Branch not protected"

gh api repos/Narendra2212/vyomquant-saas/rulesets
→ []
```

`allow_auto_merge: false` rules out GitHub's queue-and-merge-when-green feature.
The 404 and the empty ruleset list together mean there are **no required status
checks, no required reviews and no required linear history** on the default branch.

Note the contradiction worth flagging: `delete_branch_on_merge` is `false`, yet
`feat/mobile-readonly-pages` no longer exists on the remote
(`git ls-remote --heads origin feat/mobile-readonly-pages` returns nothing). The
deletion was therefore an explicit act, not the repository setting. No
`head_ref_deleted` event appears in the PR #560 timeline, so the API does not
attribute it.

### 2.2 PR #557 timeline

```
merged  2026-12-16T20:36:41Z  Narendra2212  type=User
closed  2026-12-16T20:36:41Z  Narendra2212  type=User
```

No `ready_for_review` event, because #557 was opened ready. The interval between
the branch being pushed and the merge was roughly four minutes.

### 2.3 PR #560 timeline

```
ready_for_review  2026-12-16T21:56:33Z  Narendra2212
merged            2026-12-16T21:56:42Z  Narendra2212
closed            2026-12-16T21:56:42Z  Narendra2212
```

**Nine seconds** separate ready-for-review from merge. #560 was opened as a draft
by this agent; the `ready_for_review` event is not this agent's action.

## 3. What the evidence does and does not establish

**Established.** No GitHub App, bot or native auto-merge was involved. Every state
change was made by a credential belonging to the `Narendra2212` user account. There
is no platform-level gate that a merge could have bypassed, because no gate exists.

**Not established — who held that credential at the time.** The GitHub API cannot
distinguish a person clicking in the browser from a process using a token issued to
the same account. Both appear identically as `Narendra2212 / type=User`.

**The most likely explanation, stated as a hypothesis rather than a finding.** This
workspace has `gh` authenticated as `Narendra2212` via an OAuth token in the OS
keyring:

```
gh auth status
→ Logged in to github.com account Narendra2212 (keyring)
→ Token: gho_****  Active account: true
```

Any process on this machine invoking `gh` therefore acts as that account and would
be indistinguishable from the user in these timelines. A concurrent agent session
has already been observed operating in these repositories: it committed branding,
CSP and SEO work, and it deleted the `vq-seo` checkout together with its nine
modified files. A second session marking a PR ready and merging it would produce
exactly the events recorded above, including the nine-second interval, which is
fast for a human and unremarkable for two sequential API calls.

**This remains a hypothesis.** Confirming it needs evidence this audit cannot reach:
GitHub's account security log (`github.com/settings/security-log`), which records
the originating IP and client for each action and is only visible to the account
owner. Recommended as the next step in §6.

## 4. The concrete harm

This is not a process complaint. A verified fix was lost.

PR #560 merged at head `d45df14e`. Commit `a486f59e`, which fixes a regression that
is live on `main`, had been pushed to the same branch and was **not** included:

```
git merge-base --is-ancestor a486f59e origin/main
→ 1   (not an ancestor; not in main)

git show origin/main:algo22-terminal/src/components/ds/PageHeader.jsx | grep 'text-page font-semibold'
→ <h1 className="min-w-0 truncate text-page font-semibold text-content-primary">
    (no md:shrink-0 — the regression is present)
```

The branch was then deleted, leaving the commit in a single local checkout. It has
been re-landed as **PR #564** from a fresh branch cut from current `main`.

The regression itself: PR #557 made the `PageHeader` `<h1>` shrinkable at every
width in order to fix a phone collision. At 768px the title now yields to the
subtitle, environment badge, chip groups and Refresh, and "Command Center" renders
as "Co...". That contradicts the premise the mobile read-only tier rests on — that
`md:` leaves tablet and wider unchanged.

Two independent failures combined to produce this: merging a stale head, and having
no required status checks that would have made the stale head visible.

## 5. CI status at the time of merge

The checks reported green for #560 were attached to `d45df14e`. At the moment of
merge, `a486f59e` carried exactly one completed check run:

```
Supabase Preview  completed  skipped
```

The four substantive workflows — `01 PR Check`, `05 Security`, `11 Layout`,
`14 Accessibility` — had not started on that commit. With no required status
checks configured, nothing surfaced this.

To be fair to the merged content: the checks on `d45df14e` were genuinely
comprehensive, covering a real-browser layout sweep at three viewports, an
accessibility sweep across fifteen shell routes, frontend build and unit tests,
database tests, tenant isolation and the full security suite. The problem is not
the quality of CI. It is that CI is not binding and was pointed at the wrong
commit.

## 6. Recommendations

Not applied. Each changes repository governance and needs the owner's decision.

1. **Enable branch protection on `main` with required status checks.** At minimum
   `Frontend Build & Unit Tests`, `Unit & Integration Tests`, `11 Layout` and
   `14 Accessibility`. This alone would have prevented §4, because a stale head
   cannot satisfy a required check it never ran.
2. **Require branches to be up to date before merging.** This is the specific
   setting that blocks merging a head that has been superseded.
3. **Review the account security log** at `github.com/settings/security-log`,
   filtered to 2026-12-16 20:30–22:00 UTC, to establish whether the merges
   originated from a browser session or an API client. This is the one source that
   can settle §3.
4. **Give each agent session its own credential**, if agent sessions are merging.
   A distinct token or GitHub App makes attribution possible; a shared OAuth token
   makes every actor look like the owner, which is what made this audit
   inconclusive.
5. **Decide the policy on agents merging their own work.** Both PRs here were
   merged within minutes of being pushed, by work the author had explicitly
   described as partially finished. If that is intended, it should be deliberate;
   if not, §6.1 enforces it.

Explicitly **not done**, per the brief: no workflow was disabled, no bot removed,
no permission or organization setting changed.

## 7. Verification trail

| Claim | Command |
|---|---|
| main unprotected | `gh api repos/.../branches/main/protection` → 404 |
| no rulesets | `gh api repos/.../rulesets` → `[]` |
| auto-merge off | `gh api repos/...` → `allow_auto_merge: false` |
| #560 ready→merge in 9s | `gh api repos/.../issues/560/timeline` |
| #557 merged by user | `gh api repos/.../issues/557/timeline` |
| fix absent from main | `git merge-base --is-ancestor a486f59e origin/main` → 1 |
| regression present | `git show origin/main:.../PageHeader.jsx` |
| branch deleted | `git ls-remote --heads origin feat/mobile-readonly-pages` → empty |
