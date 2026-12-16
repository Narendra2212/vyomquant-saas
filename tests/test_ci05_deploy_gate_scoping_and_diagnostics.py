"""CI-05: each deploy gate requires the workflows that can report on it, and says which.

TWO DEFECTS, BOTH INTRODUCED BY THE CI-04 CHANGE THAT MADE THE GATE REQUIRE A SET
================================================================================

1. THE BACKEND DEPLOY WAS DEADLOCKED.
   `scripts/require_tests_passed.py` defaults to five workflows. `06-frontend-deploy.yml`
   named its set explicitly; `03-deploy.yml` did not, so it inherited the default —
   including the two browser sweeps.

   At the time of this repair `11 Layout` and `14 Accessibility` triggered on `push` to
   main only under `paths: algo22-terminal/**` (or their own workflow file). A release
   that touches `backend_app/**`, `migrations/**` or `tests/**` and nothing in the
   frontend matches neither path, so NEITHER WORKFLOW RAN for that SHA. The gate then
   looked for their runs, found none, and a missing run is correctly a refusal — so no
   backend-only commit could ever deploy, and the only way out would have been
   `allow_untested`, which exists for dispatching an older commit rather than for
   routine releases.

   The repair here is scoping, not deletion: the backend deploy asks for the three gates
   that can report on a backend commit, and the frontend deploy still asks for all five.

   MAIN REPAIRED THE SAME DEADLOCK FROM THE OTHER END, INDEPENDENTLY. `c677f70c` deleted
   `paths:` from both sweeps' PUSH trigger, so every commit on `main` now produces a run
   whether or not it touches the frontend. The two repairs do not conflict — they are
   belt and braces — but they have different costs: main's makes every backend merge pay
   for a full browser sweep, while scoping the gate does not. Because the frontend
   deploy gate still needs both verdicts for the commit it deploys, restoring the push
   filters is a judgement call for the owner and is deliberately NOT made here. What is
   asserted below is the half that is unambiguous: the `pull_request` filters stay, so a
   backend pull request never starts a browser.

2. THE GATE MIS-REPORTED WHICH WORKFLOW WAS MISSING.
   Three messages inside `_gate_one()` interpolated the module-level `WORKFLOW_NAME`
   (i.e. `GATE_WORKFLOW_NAME`, defaulting to the literal `"01 PR Check"`) instead of the
   `workflow_name` argument. Since the function runs once per required workflow, a
   missing `14 Accessibility` printed

       REFUSING: no 01 PR Check run exists for abc12345.

   while `01 PR Check` had in fact passed. The verdict was right and the diagnosis was
   confidently wrong, which is worse than silence in a release gate.

`decide()`, `_runs_for()` and `select_authoritative()` are NOT touched by either repair,
and the last two tests here assert that their guarantees still hold.
"""

from __future__ import annotations

import importlib.util
import os

import pytest
import yaml

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
SCRIPT = os.path.join(REPO, "scripts", "require_tests_passed.py")
WF = os.path.join(REPO, ".github", "workflows")

BACKEND = ["01 PR Check", "02 Build", "05 Security"]
FRONTEND = ["01 PR Check", "02 Build", "05 Security", "11 Layout", "14 Accessibility"]
BROWSER_ONLY = ["11 Layout", "14 Accessibility"]


@pytest.fixture
def gate(monkeypatch):
    spec = importlib.util.spec_from_file_location("require_tests_passed", SCRIPT)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    for key, value in {
        "GITHUB_TOKEN": "t",
        "GITHUB_REPOSITORY": "o/r",
        "DEPLOY_SHA": "a" * 40,
        "ALLOW_UNTESTED": "false",
    }.items():
        monkeypatch.setenv(key, value)
    monkeypatch.delenv("GATE_WORKFLOW_NAME", raising=False)
    monkeypatch.delenv("GATE_WORKFLOW_NAMES", raising=False)
    mod.WAIT_SECONDS = 0
    mod._sleep = lambda _seconds: None
    return mod


def _r(conclusion, status="completed"):
    return {
        "status": status,
        "conclusion": conclusion,
        "run_started_at": "2026-01-01T00:00:00Z",
        "html_url": "u",
    }


def _per_workflow(mod, mapping):
    """Stub `_runs_for` so each workflow name returns its own evidence.

    The real signature is `(repo, sha, token, workflow_name=...)` and the gate calls it
    positionally, so the fourth positional argument is the name. A workflow absent from
    `mapping` returns no runs, which is how "this workflow never ran" is expressed.
    """
    def fake(_repo, _sha, _token, workflow_name=mod.WORKFLOW_NAME):
        return list(mapping.get(workflow_name, []))
    mod._runs_for = fake


def _workflow_gate_env(filename, script="require_tests_passed.py"):
    """The `env:` block of the step in `filename` that runs the gate script."""
    doc = yaml.safe_load(open(os.path.join(WF, filename), encoding="utf-8"))
    for job in doc["jobs"].values():
        for step in job.get("steps", []):
            if script in step.get("run", ""):
                return step.get("env", {})
    raise AssertionError(f"{filename} runs no step calling {script}")


# ───────────────────── 1 & 2: the two deploys ask for different sets ─────────────────

def test_the_backend_deploy_requires_exactly_three_workflows():
    env = _workflow_gate_env("03-deploy.yml")
    names = [n.strip() for n in env["GATE_WORKFLOW_NAMES"].split(",")]
    assert names == BACKEND


def test_the_frontend_deploy_still_requires_exactly_five_workflows():
    env = _workflow_gate_env("06-frontend-deploy.yml")
    names = [n.strip() for n in env["GATE_WORKFLOW_NAMES"].split(",")]
    assert names == FRONTEND


def test_the_frontend_deploy_keeps_both_browser_sweeps():
    """Stated separately from the exact-list assertion.

    If someone narrows the frontend set, the test above fails on the whole list and the
    diff is easy to misread as a reordering. This one names the two gates whose removal
    would be the actual regression.
    """
    env = _workflow_gate_env("06-frontend-deploy.yml")
    names = [n.strip() for n in env["GATE_WORKFLOW_NAMES"].split(",")]
    for sweep in BROWSER_ONLY:
        assert sweep in names, f"the frontend deploy no longer requires {sweep}"


def test_the_backend_deploy_does_not_inherit_the_default_set():
    """The defect itself: no `GATE_WORKFLOW_NAMES` meant five, which could not pass."""
    env = _workflow_gate_env("03-deploy.yml")
    assert "GATE_WORKFLOW_NAMES" in env, (
        "03-deploy.yml does not name its required set, so it inherits the five-workflow "
        "default including the browser sweeps, which do not run on a backend-only commit"
    )


# ───────────────── 3: the browser sweeps cannot block a backend deploy ───────────────

def test_a_backend_deploy_passes_when_the_browser_sweeps_never_ran(gate, monkeypatch):
    """The deadlock, reproduced and then shown fixed.

    Evidence shaped exactly like a backend-only release: the three backend gates green,
    and NO run at all for either browser sweep because neither matched its path filter.
    """
    monkeypatch.setenv("GATE_WORKFLOW_NAMES", ",".join(BACKEND))
    _per_workflow(gate, {name: [_r("success")] for name in BACKEND})
    assert gate.main() == 0


def test_the_same_evidence_refuses_under_the_old_five_workflow_default(gate):
    """The regression stated as a test rather than as a paragraph.

    With no `GATE_WORKFLOW_NAMES` the gate falls back to five, and the identical
    backend-only evidence is refused — which is what blocked every backend release.
    """
    _per_workflow(gate, {name: [_r("success")] for name in BACKEND})
    assert gate.required_workflows() == FRONTEND
    assert gate.main() == 1


@pytest.mark.parametrize("sweep", BROWSER_ONLY)
def test_a_failed_browser_sweep_cannot_block_a_backend_deploy(gate, monkeypatch, sweep):
    """Not merely absent — actively red, and still irrelevant to a backend release.

    A frontend regression must stop `06 Frontend Deploy`; it must not strand an
    unrelated backend fix, which may be the thing that repairs production.
    """
    monkeypatch.setenv("GATE_WORKFLOW_NAMES", ",".join(BACKEND))
    runs = {name: [_r("success")] for name in BACKEND}
    runs[sweep] = [_r("failure")]
    _per_workflow(gate, runs)
    assert gate.main() == 0


# ───────────────── 4: the backend's own gates still block the backend ────────────────

@pytest.mark.parametrize("red", BACKEND)
def test_any_failed_backend_gate_still_blocks_the_backend_deploy(gate, monkeypatch, red):
    monkeypatch.setenv("GATE_WORKFLOW_NAMES", ",".join(BACKEND))
    runs = {name: [_r("success")] for name in BACKEND}
    runs[red] = [_r("failure")]
    _per_workflow(gate, runs)
    assert gate.main() == 1


@pytest.mark.parametrize("conclusion", ["failure", "cancelled", "skipped", "timed_out", None])
def test_every_non_success_conclusion_blocks_the_backend_deploy(gate, monkeypatch, conclusion):
    """`cancelled` and `skipped` are not passes.

    A skipped required check is the easiest way to ship an unmeasured release: the job
    exists, no badge is red, and nothing ran.
    """
    monkeypatch.setenv("GATE_WORKFLOW_NAMES", ",".join(BACKEND))
    runs = {name: [_r("success")] for name in BACKEND}
    runs["05 Security"] = [_r(conclusion)]
    _per_workflow(gate, runs)
    assert gate.main() == 1


# ───────────────── 5: the sweeps still block the FRONTEND deploy ─────────────────────

@pytest.mark.parametrize("sweep", BROWSER_ONLY)
def test_a_failed_browser_sweep_still_blocks_the_frontend_deploy(gate, monkeypatch, sweep):
    monkeypatch.setenv("GATE_WORKFLOW_NAMES", ",".join(FRONTEND))
    runs = {name: [_r("success")] for name in FRONTEND}
    runs[sweep] = [_r("failure")]
    _per_workflow(gate, runs)
    assert gate.main() == 1


@pytest.mark.parametrize("sweep", BROWSER_ONLY)
def test_a_missing_browser_sweep_still_blocks_the_frontend_deploy(gate, monkeypatch, sweep):
    """The frontend deploy publishes the documents these sweeps measure.

    For it, "the sweep never ran" is not a scoping question — it is missing evidence
    about the very artifact being shipped.
    """
    monkeypatch.setenv("GATE_WORKFLOW_NAMES", ",".join(FRONTEND))
    runs = {name: [_r("success")] for name in FRONTEND}
    runs.pop(sweep)
    _per_workflow(gate, runs)
    assert gate.main() == 1


# ───────────────── 6: missing required workflows still fail closed ───────────────────

@pytest.mark.parametrize("absent", BACKEND)
def test_a_missing_backend_gate_fails_closed(gate, monkeypatch, absent):
    monkeypatch.setenv("GATE_WORKFLOW_NAMES", ",".join(BACKEND))
    runs = {name: [_r("success")] for name in BACKEND}
    runs.pop(absent)
    _per_workflow(gate, runs)
    assert gate.main() == 1


def test_the_override_still_only_covers_a_missing_run(gate, monkeypatch):
    """`allow_untested` must not launder a FAILED required check."""
    monkeypatch.setenv("GATE_WORKFLOW_NAMES", ",".join(BACKEND))
    monkeypatch.setenv("ALLOW_UNTESTED", "true")
    runs = {name: [_r("success")] for name in BACKEND}
    runs["02 Build"] = [_r("failure")]
    _per_workflow(gate, runs)
    assert gate.main() == 1


# ───────────────── 7: the message names the workflow that is actually missing ────────

def test_the_refusal_names_the_workflow_that_is_actually_missing(gate, monkeypatch, capsys):
    """The diagnostic defect, pinned.

    `14 Accessibility` has no run; `01 PR Check` passed. The log must say so, and must
    not name `01 PR Check` as the missing one.
    """
    monkeypatch.setenv("GATE_WORKFLOW_NAMES", ",".join(FRONTEND))
    runs = {name: [_r("success")] for name in FRONTEND}
    runs.pop("14 Accessibility")
    _per_workflow(gate, runs)

    assert gate.main() == 1
    out = capsys.readouterr().out
    assert "no 14 Accessibility run exists" in out
    assert "no 01 PR Check run exists" not in out


def test_the_refusal_names_the_workflow_that_actually_failed(gate, monkeypatch, capsys):
    monkeypatch.setenv("GATE_WORKFLOW_NAMES", ",".join(FRONTEND))
    runs = {name: [_r("success")] for name in FRONTEND}
    runs["11 Layout"] = [_r("failure")]
    _per_workflow(gate, runs)

    assert gate.main() == 1
    out = capsys.readouterr().out
    assert "11 Layout concluded 'failure'" in out
    assert "01 PR Check concluded" not in out


def test_each_passing_workflow_is_named_in_its_own_success_line(gate, monkeypatch, capsys):
    monkeypatch.setenv("GATE_WORKFLOW_NAMES", ",".join(BACKEND))
    _per_workflow(gate, {name: [_r("success")] for name in BACKEND})

    assert gate.main() == 0
    out = capsys.readouterr().out
    for name in BACKEND:
        assert f"PASSED: {name} succeeded" in out


def test_the_summary_lists_every_required_workflow_and_its_verdict(gate, monkeypatch, capsys):
    """A refusal must report everything red, not only the first one."""
    monkeypatch.setenv("GATE_WORKFLOW_NAMES", ",".join(FRONTEND))
    runs = {name: [_r("success")] for name in FRONTEND}
    runs["11 Layout"] = [_r("failure")]
    runs.pop("14 Accessibility")
    _per_workflow(gate, runs)

    assert gate.main() == 1
    out = capsys.readouterr().out
    assert "TEST GATE SUMMARY" in out
    for name in FRONTEND:
        assert name in out
    # Both of the red ones have to appear in the closing line, not just the first.
    assert "11 Layout" in out and "14 Accessibility" in out


# ───────────────── 8: the rerun race and exact-SHA protections are intact ────────────

def test_an_in_flight_rerun_is_still_pending_not_failed(gate):
    """CI-01's rerun race, re-asserted against the scoped sets.

    A GitHub re-run rewrites `conclusion` in place on the same run id, so "completed" is
    not "final". Any incomplete run means the answer is not knowable yet.
    """
    runs = [
        dict(_r("failure"), run_attempt=1),
        dict(_r(None, status="in_progress"), run_attempt=2),
    ]
    verdict, _run = gate.decide(runs)
    assert verdict == gate.PENDING


def test_a_still_running_backend_gate_refuses_once_the_budget_is_spent(gate, monkeypatch):
    monkeypatch.setenv("GATE_WORKFLOW_NAMES", ",".join(BACKEND))
    runs = {name: [_r("success")] for name in BACKEND}
    runs["01 PR Check"] = [_r(None, status="in_progress")]
    _per_workflow(gate, runs)
    assert gate.main() == 1


def test_a_run_from_another_commit_still_cannot_satisfy_the_gate(gate):
    """`_runs_for` re-checks `head_sha` client-side.

    The query parameter is already a filter, but a gate that trusts a server-side filter
    it never verifies is one API change away from accepting another commit's success.
    """
    gate._api = lambda *_a, **_k: {
        "workflow_runs": [
            {
                "name": "02 Build",
                "head_sha": "b" * 40,
                "status": "completed",
                "conclusion": "success",
            }
        ]
    }
    assert gate._runs_for("o/r", "a" * 40, "token", "02 Build") == []


def test_two_indistinguishable_disagreeing_runs_are_still_ambiguous(gate):
    runs = [
        dict(_r("success"), run_attempt=1, id=1),
        dict(_r("failure"), run_attempt=1, id=2),
    ]
    verdict, _run = gate.decide(runs)
    assert verdict == gate.AMBIGUOUS


def test_every_required_name_in_both_deploys_matches_a_real_workflow():
    """A typo deadlocks a deploy rather than weakening it, but it is still a defect."""
    names = set()
    for entry in os.listdir(WF):
        if not entry.endswith((".yml", ".yaml")):
            continue
        doc = yaml.safe_load(open(os.path.join(WF, entry), encoding="utf-8"))
        if isinstance(doc, dict) and doc.get("name"):
            names.add(doc["name"])
    for required in set(BACKEND) | set(FRONTEND):
        assert required in names, f"required workflow name has no workflow file: {required}"


def test_the_browser_sweeps_keep_their_pull_request_path_filters():
    """The repair must not be "make the sweeps run on every pull request".

    Deleting the `pull_request` filter would turn every backend pull request into a full
    browser sweep to satisfy a gate that does not need the answer. Scoping the gate is
    the cheaper and more honest fix, and this asserts the expensive one was not taken in
    its place.

    THE PUSH TRIGGER IS DELIBERATELY UNFILTERED, AND THAT IS NOT THIS CHANGE'S DOING.
    `c677f70c` on main removed `paths:` from both sweeps' push trigger so that every
    commit on `main` produces a run, because the FRONTEND deploy gate still requires
    both verdicts for the exact commit it deploys. Scoping the backend gate removes the
    backend half of that pressure but not the frontend half, so this test does not
    demand the push filter back: it pins only that the push trigger still exists and is
    still restricted to `main`. An unrestricted push trigger would sweep every branch,
    which is the expensive mistake that remains worth catching here.
    """
    for filename in ("11-layout.yml", "14-a11y.yml"):
        doc = yaml.safe_load(open(os.path.join(WF, filename), encoding="utf-8"))
        triggers = doc[True]  # PyYAML parses the `on:` key as the boolean True
        assert "paths" in triggers["pull_request"], (
            f"{filename}: the pull_request trigger lost its path filter"
        )
        assert any(
            "algo22-terminal" in p for p in triggers["pull_request"]["paths"]
        ), f"{filename}: the pull_request path filter no longer scopes to the frontend"
        assert triggers["push"]["branches"] == ["main"], (
            f"{filename}: the push trigger must stay restricted to main"
        )
