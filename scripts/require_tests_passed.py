#!/usr/bin/env python3
"""Refuse to deploy a commit whose test workflow did not pass (CI-01).

``03-deploy.yml`` chains off ``02 Build`` through ``workflow_run``. ``01 PR Check`` - the backend
unit lane, the PostgreSQL lane, provisioning/isolation, the paper-mode lane, the Docker build
and the frontend lane - runs on the same commit but gated nothing, so a commit whose tests were
red (or never ran) still deployed. This is the same gate ``require_security_scan.py`` applies
to ``05 Security``, pointed at the test workflow.

THE RERUN RACE THIS FILE NOW HANDLES
====================================
A GitHub re-run does NOT create a new run. It increments ``run_attempt`` on the SAME run id and
REWRITES ``conclusion`` in place. So "completed" is not the same as "final", and an earlier
version of this gate read a conclusion that later changed:

    06 Frontend Deploy run 49230740236, attempt 3, for 05477d21
      -> REFUSING: 01 PR Check concluded 'failure'
    01 PR Check   run 49230740334 was then re-run; attempt 2 concluded 'success'

The gate was correct at the instant it sampled and wrong a minute later, and the deploy stayed
blocked on a commit whose tests passed. Two changes fix that without weakening anything:

1. AN IN-FLIGHT RERUN IS PENDING, NOT FAILED. Any run that is not ``completed`` means the
   answer is not knowable yet - including a re-run in flight on a run whose previous attempt
   concluded ``failure``. That single rule is what resolves the incident above.
2. A VERDICT IS CONFIRMED, NOT ASSUMED FINAL. Both directions are re-read after a bounded
   settle window: a failure may be superseded by a re-run a human has just started, and a pass
   must not be accepted on evidence that changed while the gate was deciding.

FAIL-CLOSED CASES, all of them deliberate:
  * no run for the exact SHA -> refuse ("nobody tested it" is not evidence of safety);
  * a run still in progress past the deadline -> refuse;
  * ``cancelled`` / ``skipped`` / ``failure`` / ``timed_out`` on the newest attempt -> refuse;
  * two candidate runs that cannot be ordered by age and disagree -> refuse as ambiguous;
  * any API error -> refuse rather than guess.

A manual ``workflow_dispatch`` of an older commit may set ``allow_untested``; the override is
printed so it is recorded in the run log.
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request

WORKFLOW_NAME = os.environ.get("GATE_WORKFLOW_NAME", "01 PR Check")

#: ─────────────────────────────────────────────────────────────────────────────
#: CI-04 — THE GATE REQUIRES A SET OF WORKFLOWS, NOT ONE.
#:
#: This gate used to ask only about ``01 PR Check``, and that was a real hole rather
#: than a theoretical one. On 2026-12-15 the merge of PR #525 left ``main`` with
#: ``11 Layout`` red (seven workflow stages overflowing a 1024px viewport) while
#: ``06 Frontend Deploy`` sat waiting on ``01 PR Check`` alone. Fixing the one lint
#: error in ``01 PR Check`` would have turned this gate green and shipped a release
#: whose responsive layout gate was still failing — the browser-measured evidence
#: was being collected and then ignored at the only point where it could stop a
#: deploy.
#:
#: WHY A SET AND NOT A DEPENDENT CHAIN. ``workflow_run`` chaining was the obvious
#: alternative and it does not work here: ``11 Layout`` and ``14 Accessibility``
#: are ``pull_request``-triggered, so on a push to ``main`` there is no chain to
#: hang off. Asking the API for every required workflow's verdict against the exact
#: deploy SHA is the only form that answers the question actually being asked —
#: "did everything that gates a release pass for THIS commit".
#:
#: Each name is evaluated with the same :func:`decide` logic, so the rerun-race
#: handling, the ambiguity rule and the fail-closed cases documented above apply
#: to all five identically.
#:
#: ``GATE_WORKFLOW_NAME`` still works and still means one workflow: setting it
#: narrows the gate to that single name, which is what other callers of this script
#: and its unit tests rely on.
#: ─────────────────────────────────────────────────────────────────────────────
DEFAULT_REQUIRED_WORKFLOWS = (
    "01 PR Check",       # backend + frontend unit lanes, Docker, provisioning
    "02 Build",          # the image the backend release is cut from
    "05 Security",       # Bandit, Trivy, pip-audit / npm audit, secret sweep
    "11 Layout",         # browser-measured responsive sweep, 9 widths
    "14 Accessibility",  # browser-measured axe sweep, 15 shell routes + landing
)


def required_workflows() -> list:
    """The workflow names this gate insists on, in report order.

    ``GATE_WORKFLOW_NAMES`` takes a comma-separated list and is how a caller widens
    or narrows the set. ``GATE_WORKFLOW_NAME`` (singular) pins it to exactly one and
    wins, because that is the existing contract for callers that gate a single
    workflow.

    Blank entries are dropped rather than treated as a workflow named "", which
    would otherwise make a trailing comma refuse every deploy.
    """
    if os.environ.get("GATE_WORKFLOW_NAME"):
        return [os.environ["GATE_WORKFLOW_NAME"]]
    raw = os.environ.get("GATE_WORKFLOW_NAMES")
    if raw is None:
        return list(DEFAULT_REQUIRED_WORKFLOWS)
    names = [part.strip() for part in raw.split(",")]
    return [name for name in names if name]
WAIT_SECONDS = int(os.environ.get("TEST_GATE_WAIT_SECONDS", "5400"))
#: How long to wait before trusting a verdict. Covers the window in which a human clicks
#: "Re-run failed jobs" after seeing a red check.
SETTLE_SECONDS = int(os.environ.get("TEST_GATE_SETTLE_SECONDS", "60"))
POLL_SECONDS = int(os.environ.get("TEST_GATE_POLL_SECONDS", "30"))

#: Indirection so tests can drive the confirmation pass without really sleeping. The gate's
#: correctness lives in :func:`decide`, which is pure; this hook keeps the loop around it
#: testable at full speed instead of a minute per case.
_sleep = time.sleep

#: Verdicts returned by :func:`decide`.
PASSED = "passed"
FAILED = "failed"
PENDING = "pending"
MISSING = "missing"
AMBIGUOUS = "ambiguous"


def _api(path: str, token: str) -> dict:
    req = urllib.request.Request("https://api.github.com" + path)
    req.add_header("Authorization", "Bearer " + token)
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    with urllib.request.urlopen(req, timeout=30) as response:
        return json.loads(response.read().decode())


def _runs_for(repo: str, sha: str, token: str, workflow_name: str = WORKFLOW_NAME) -> list:
    """Every run of the gated workflow recorded against this exact commit.

    ``head_sha`` is re-checked client-side. The query parameter is already a filter, but a
    gate that trusts a server-side filter it never verifies is one API change away from
    accepting another commit's success.
    """
    data = _api("/repos/%s/actions/runs?head_sha=%s&per_page=100" % (repo, sha), token)
    return [
        run for run in data.get("workflow_runs", [])
        if run.get("name") == workflow_name and run.get("head_sha") == sha
    ]


def _sort_key(run: dict) -> tuple:
    """Order runs oldest -> newest.

    ``run_started_at`` first because a re-run updates it to the latest attempt's start, then
    ``run_attempt`` to break a tie between a run and its own re-run recorded in the same
    second, then ``id`` so the order is total and therefore deterministic.
    """
    return (
        str(run.get("run_started_at") or ""),
        int(run.get("run_attempt") or 1),
        int(run.get("id") or 0),
    )


def select_authoritative(runs: list):
    """The one run whose conclusion decides the gate, or ``None``.

    The newest by :func:`_sort_key`. Newest rather than "any success", which is what stops an
    older green run authorising a commit whose latest run is red.
    """
    if not runs:
        return None
    return sorted(runs, key=_sort_key)[-1]


def decide(runs: list):
    """Classify the evidence. Pure: no network, no clock, no environment.

    Returns ``(verdict, run)``. This is the function the unit tests drive, because every
    interesting failure of a CI gate is a shape of API response rather than a timing accident.
    """
    if not runs:
        return MISSING, None

    # ANY incomplete run means the answer is not knowable yet, including the case that matters
    # most: a re-run in flight on a run that previously concluded 'failure'. Checking every
    # run rather than only the newest is deliberate -- a re-run resets `run_started_at`, so
    # the in-flight attempt is not reliably the newest by sort order while it is running.
    if any(run.get("status") != "completed" for run in runs):
        return PENDING, select_authoritative(runs)

    newest = select_authoritative(runs)

    # Ambiguity: runs that are indistinguishable IN AGE and disagree on the outcome.
    #
    # The age key deliberately excludes `id`. `_sort_key` includes it so the ordering is total
    # and deterministic, but a run id is an allocation counter, not evidence about which run is
    # more authoritative -- letting it settle a success-versus-failure disagreement would make
    # the gate's answer depend on which run GitHub happened to number higher.
    def age(run: dict) -> tuple:
        return _sort_key(run)[:2]

    top = age(newest)
    tied = [r for r in runs if age(r) == top]
    if len({r.get("conclusion") for r in tied}) > 1:
        return AMBIGUOUS, newest

    if newest.get("conclusion") == "success":
        return PASSED, newest
    return FAILED, newest


def describe(run) -> str:
    """The evidence line: run id, attempt, SHA, status and conclusion.

    Without this a refusal cannot be audited after the fact, which matters because the
    conclusion it refused on may since have changed.
    """
    if run is None:
        return "    evidence: none"
    return (
        "    evidence: run_id=%s attempt=%s sha=%s status=%s conclusion=%s\n"
        "    url: %s" % (
            run.get("id"),
            run.get("run_attempt"),
            str(run.get("head_sha") or "")[:8],
            run.get("status"),
            run.get("conclusion"),
            run.get("html_url") or "(unavailable)",
        )
    )


def main() -> int:
    token = os.environ.get("GITHUB_TOKEN", "")
    repo = os.environ.get("GITHUB_REPOSITORY", "")
    sha = (os.environ.get("DEPLOY_SHA") or "").strip()
    allow_untested = os.environ.get("ALLOW_UNTESTED", "").lower() == "true"

    if not token or not repo or not sha:
        print("TEST GATE: cannot run - GITHUB_TOKEN, GITHUB_REPOSITORY and DEPLOY_SHA are all")
        print("required. Refusing rather than assuming the tests passed.")
        return 1

    workflows = required_workflows()
    print("TEST GATE: %d workflow(s) must have passed for %s" % (len(workflows), sha[:8]))
    for name in workflows:
        print("  required: %s" % name)

    # ONE SHARED DEADLINE across all of them, not one each. The workflows run
    # concurrently, so the wall-clock budget is the time until the slowest finishes,
    # not the sum of five independent waits. Five sequential 90-minute budgets would
    # be a 7.5-hour deploy job.
    deadline = time.time() + WAIT_SECONDS

    results = {}
    for name in workflows:
        code = _gate_one(name, repo, sha, token, allow_untested, deadline)
        results[name] = code
        # Keep going after a refusal rather than returning immediately: a release
        # engineer needs to know everything that is red, not just the first one. The
        # exit code below still refuses.
    print("")
    print("TEST GATE SUMMARY for %s" % sha[:8])
    for name in workflows:
        print("  %-20s %s" % (name, "PASS" if results[name] == 0 else "REFUSE"))

    failed = [name for name in workflows if results[name] != 0]
    if failed:
        print("")
        print("  REFUSING THE DEPLOY: %d of %d required workflow(s) did not pass: %s"
              % (len(failed), len(workflows), ", ".join(failed)))
        return 1
    print("")
    print("  All %d required workflows passed for this commit." % len(workflows))
    return 0


def _gate_one(workflow_name, repo, sha, token, allow_untested, deadline) -> int:
    """Evaluate ONE required workflow against the exact deploy SHA.

    Factored out of :func:`main` unchanged in behaviour — this is the body the gate
    has always run, now called once per required workflow. Returns 0 to allow and 1
    to refuse.

    CI-05 — EVERY MESSAGE IN HERE NAMES ``workflow_name``, THE ARGUMENT.
    ====================================================================
    Three of them used to interpolate the module-level ``WORKFLOW_NAME``, which is
    ``GATE_WORKFLOW_NAME`` or the literal ``"01 PR Check"``. Since this function is
    called once per required workflow, that made the gate mis-report itself: a
    missing ``14 Accessibility`` run printed

        REFUSING: no 01 PR Check run exists for abc12345.

    while ``01 PR Check`` had in fact passed. The verdict was correct and the
    diagnosis sent the reader to the wrong workflow — the worst kind of log line in
    a release gate, because it is confidently wrong rather than silent.

    The decision logic is untouched by this: ``decide()`` already received the right
    name through ``_runs_for``, so only the printed strings were wrong.
    """
    print("")
    print("TEST GATE: %s must have passed for %s" % (workflow_name, sha[:8]))

    def look():
        # POSITIONAL, not `workflow_name=`. The unit tests substitute `_runs_for` with a
        # stub that takes `*_`, which accepts any number of positional arguments and no
        # keywords — so a keyword call here would raise `TypeError` inside the gate and
        # turn every one of those tests into an error rather than a verdict.
        return decide(_runs_for(repo, sha, token, workflow_name))

    while True:
        try:
            verdict, run = look()
        except urllib.error.HTTPError as exc:
            print("  GitHub API returned %s; refusing rather than guessing." % exc.code)
            return 1
        except urllib.error.URLError as exc:
            print("  GitHub API unreachable (%s); refusing rather than guessing." % exc.reason)
            return 1

        if verdict == PENDING:
            if time.time() >= deadline:
                print("  REFUSING: tests were still running after %ds." % WAIT_SECONDS)
                print(describe(run))
                return 1
            print("  tests still running; waiting...")
            _sleep(POLL_SECONDS)
            continue

        if verdict == MISSING:
            if allow_untested:
                print("  NO TEST RUN FOUND, but allow_untested was set for this manual run.")
                print("  Proceeding. This override is recorded here on purpose.")
                return 0
            # `workflow_name`, NOT the module-level `WORKFLOW_NAME` — see CI-05 in this
            # function's docstring. This is the line that used to send a reader chasing
            # `01 PR Check` when it was `14 Accessibility` that had no run.
            print("  REFUSING: no %s run exists for %s." % (workflow_name, sha[:8]))
            print("  Nobody tested this commit, which is not evidence that it works.")
            return 1

        if verdict == AMBIGUOUS:
            print("  REFUSING: two runs for this commit are indistinguishable in age and")
            print("  disagree on the outcome. Re-run one of them so the evidence is unambiguous.")
            print(describe(run))
            return 1

        # PASSED or FAILED. Confirm before acting -- see the rerun race in the header. Both
        # directions are confirmed: a failure may be superseded by a re-run, and a pass must
        # not be accepted on evidence that changed while this gate was deciding.
        if SETTLE_SECONDS > 0 and time.time() < deadline:
            print("  provisional verdict: %s; confirming in %ds" % (verdict, SETTLE_SECONDS))
            _sleep(SETTLE_SECONDS)
            try:
                confirmed, run2 = look()
            except (urllib.error.HTTPError, urllib.error.URLError) as exc:
                print("  GitHub API failed during confirmation (%s); refusing." % exc)
                return 1
            if confirmed != verdict:
                print("  verdict changed to %s on re-read; re-evaluating." % confirmed)
                continue
            run = run2

        if verdict == PASSED:
            print("  PASSED: %s succeeded for this commit." % workflow_name)
            print(describe(run))
            return 0

        print("  REFUSING: %s concluded %r for %s."
              % (workflow_name, run.get("conclusion") if run else None, sha[:8]))
        print(describe(run))
        return 1


if __name__ == "__main__":
    sys.exit(main())
