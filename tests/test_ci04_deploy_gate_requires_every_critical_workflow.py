"""CI-04: the frontend deploy gate requires EVERY critical workflow, not just one.

WHAT THIS IS ABOUT, WITH THE DATE ON IT
=======================================
`06 Frontend Deploy` called `scripts/require_tests_passed.py`, which asked about
`01 PR Check` and nothing else. On 2026-12-15 PR #525 merged with `main` carrying a
red `11 Layout` — seven workflow stages overflowing a 1024px viewport, and the
`Start free` call to action hanging 21px past the right edge at 768px — while this
job waited on `01 PR Check` alone. Repairing the one lint error in `01 PR Check`
would have turned the gate green and published a release whose browser-measured
responsive gate was still failing.

The layout and accessibility sweeps were already running. They simply did not gate
anything, which makes them documentation rather than a gate.

These tests pin the five required workflows, and pin the behaviour for each of the
four evidence shapes the brief names: missing, failed, successful, still running.
`tests/test_ci01_deploy_gate_rerun_race.py` covers `decide()` itself in depth; this
file is about the SET.
"""

from __future__ import annotations

import importlib.util
import os

import pytest
import yaml

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
SCRIPT = os.path.join(REPO, "scripts", "require_tests_passed.py")
WF = os.path.join(REPO, ".github", "workflows")

#: The five that can refuse a release. `09 Deploy Freshness` is deliberately absent —
#: see the test that asserts its absence and says why.
EXPECTED = ["01 PR Check", "02 Build", "05 Security", "11 Layout", "14 Accessibility"]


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
    # `GATE_WORKFLOW_NAME` (singular) pins the gate to one workflow and would defeat
    # the whole subject of this file, so it is cleared if the environment carries it.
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


def _per_workflow(mod, mapping, default=None):
    """Stub `_runs_for` so each workflow name can return different evidence.

    The real signature is `(repo, sha, token, workflow_name=...)` and the gate calls
    it positionally, so the fourth positional argument is the name.
    """
    def fake(_repo, _sha, _token, workflow_name=mod.WORKFLOW_NAME):
        return list(mapping.get(workflow_name, default if default is not None else []))
    mod._runs_for = fake


# ───────────────────────────── the required set ─────────────────────────────

def test_the_five_critical_workflows_are_required_by_default(gate):
    assert gate.required_workflows() == EXPECTED


def test_deploy_freshness_is_not_a_required_gate(gate):
    """It would deadlock every release.

    `09 Deploy Freshness` compares what is DEPLOYED against `main`, so it is red
    exactly while a legitimate deploy is pending. Requiring it here would mean a
    deploy can only start once the deploy it is waiting for has finished.
    """
    assert "09 Deploy Freshness" not in gate.required_workflows()


def test_a_single_name_still_pins_the_gate_to_one_workflow(gate, monkeypatch):
    """The existing single-workflow contract is preserved for other callers."""
    monkeypatch.setenv("GATE_WORKFLOW_NAME", "05 Security")
    assert gate.required_workflows() == ["05 Security"]


def test_the_set_is_configurable_and_blank_entries_are_dropped(gate, monkeypatch):
    # A trailing comma must not become a workflow named "", which would refuse every
    # deploy for a reason nobody could find.
    monkeypatch.setenv("GATE_WORKFLOW_NAMES", "01 PR Check, 11 Layout, ")
    assert gate.required_workflows() == ["01 PR Check", "11 Layout"]


# ──────────────────── the four evidence shapes, per the brief ────────────────

def test_all_green_deploys(gate):
    _per_workflow(gate, {name: [_r("success")] for name in EXPECTED})
    assert gate.main() == 0


@pytest.mark.parametrize("red", EXPECTED)
def test_any_single_failed_workflow_refuses(gate, red):
    """Each of the five can refuse on its own.

    Parameterised over all five rather than spot-checking one, because the defect
    this file exists for was precisely that four of them could not refuse.
    """
    runs = {name: [_r("success")] for name in EXPECTED}
    runs[red] = [_r("failure")]
    _per_workflow(gate, runs)
    assert gate.main() == 1


@pytest.mark.parametrize("conclusion", ["failure", "cancelled", "skipped", "timed_out", None])
def test_every_non_success_conclusion_on_the_layout_gate_refuses(gate, conclusion):
    """`cancelled` and `skipped` are not passes.

    A skipped required check is the easiest way to ship an unmeasured release: the
    job exists, the badge is not red, and nothing ran.
    """
    runs = {name: [_r("success")] for name in EXPECTED}
    runs["11 Layout"] = [_r(conclusion)]
    _per_workflow(gate, runs)
    assert gate.main() == 1


def test_the_old_single_workflow_gate_would_have_shipped_the_pr525_state(gate, monkeypatch):
    """The regression, stated as a test rather than as a paragraph.

    This reconstructs the exact evidence `main` carried after PR #525 merged: every
    backend lane green, `01 PR Check` green once its lint error was fixed, and
    `11 Layout` red. Pinned to the OLD single-workflow behaviour the gate allows the
    deploy; with the required set it refuses.

    If someone narrows `GATE_WORKFLOW_NAMES` back to one name, the first assertion
    here is what that change actually means.
    """
    runs = {name: [_r("success")] for name in EXPECTED}
    runs["11 Layout"] = [_r("failure")]
    _per_workflow(gate, runs)

    monkeypatch.setenv("GATE_WORKFLOW_NAME", "01 PR Check")
    assert gate.main() == 0, "the old gate ignored a red layout sweep"

    monkeypatch.delenv("GATE_WORKFLOW_NAME")
    assert gate.main() == 1, "the required set must refuse a red layout sweep"


def test_a_missing_run_for_one_workflow_refuses(gate):
    """"Nobody ran the accessibility sweep" is not evidence that it passes."""
    runs = {name: [_r("success")] for name in EXPECTED}
    runs["14 Accessibility"] = []
    _per_workflow(gate, runs)
    assert gate.main() == 1


def test_a_still_running_workflow_refuses_once_the_budget_is_spent(gate):
    """In flight is pending, and pending past the deadline refuses rather than guesses."""
    runs = {name: [_r("success")] for name in EXPECTED}
    runs["02 Build"] = [_r(None, status="in_progress")]
    _per_workflow(gate, runs)
    assert gate.main() == 1


def test_a_result_from_another_commit_cannot_satisfy_the_gate(gate):
    """`_runs_for` re-checks `head_sha` client-side.

    The query parameter is already a filter, but a gate that trusts a server-side
    filter it never verifies is one API change away from accepting another commit's
    success.
    """
    other = {
        "workflow_runs": [
            {
                "name": "11 Layout",
                "head_sha": "b" * 40,
                "status": "completed",
                "conclusion": "success",
            }
        ]
    }
    gate._api = lambda *_args, **_kwargs: other
    assert gate._runs_for("o/r", "a" * 40, "token", "11 Layout") == []


def test_the_override_still_only_covers_a_missing_run(gate, monkeypatch):
    """`allow_untested` must not launder a FAILED required check.

    It exists so a manual dispatch of an older commit, which predates a workflow,
    can still deploy. A failure is evidence; absence is not, and only absence is
    overridable.
    """
    runs = {name: [_r("success")] for name in EXPECTED}
    runs["11 Layout"] = [_r("failure")]
    _per_workflow(gate, runs)
    monkeypatch.setenv("ALLOW_UNTESTED", "true")
    assert gate.main() == 1


def test_the_override_does_cover_a_missing_run(gate, monkeypatch):
    runs = {name: [_r("success")] for name in EXPECTED}
    runs["11 Layout"] = []
    _per_workflow(gate, runs)
    monkeypatch.setenv("ALLOW_UNTESTED", "true")
    assert gate.main() == 0


# ─────────────────────────── the workflow wiring ────────────────────────────

def _frontend_job():
    wf = yaml.safe_load(open(os.path.join(WF, "06-frontend-deploy.yml"), encoding="utf-8"))
    return wf, wf["jobs"]["deploy-frontend"]


def test_the_frontend_deploy_passes_every_critical_workflow_to_the_gate():
    _wf, job = _frontend_job()
    step = next(s for s in job["steps"] if "require_tests_passed.py" in s.get("run", ""))
    names = [n.strip() for n in step["env"]["GATE_WORKFLOW_NAMES"].split(",")]
    assert names == EXPECTED


def test_the_gate_still_runs_before_anything_is_built_or_published():
    """Order is the other half of the guarantee.

    A gate that runs after the S3 sync is a report. `s3 sync` and the CloudFront
    invalidation must both sit behind it.
    """
    _wf, job = _frontend_job()
    cmds = [s.get("run", "") for s in job["steps"]]
    gate = next(k for k, c in enumerate(cmds) if "require_tests_passed.py" in c)
    build = next(k for k, c in enumerate(cmds) if "npm run build" in c)
    sync = next(k for k, c in enumerate(cmds) if "s3 sync" in c)
    invalidate = next(k for k, c in enumerate(cmds) if "create-invalidation" in c)
    assert gate < build < sync < invalidate


def test_every_required_workflow_name_matches_a_real_workflow_file():
    """A typo would silently require a workflow that can never report.

    `decide()` returns MISSING for a name with no runs, and MISSING refuses — so a
    misspelled entry does not weaken the gate, it deadlocks every deploy. Either way
    the name has to be real.
    """
    names = set()
    for entry in os.listdir(WF):
        if not entry.endswith((".yml", ".yaml")):
            continue
        doc = yaml.safe_load(open(os.path.join(WF, entry), encoding="utf-8"))
        if isinstance(doc, dict) and doc.get("name"):
            names.add(doc["name"])
    missing = [name for name in EXPECTED if name not in names]
    assert missing == [], f"required workflow names with no workflow file: {missing}"
