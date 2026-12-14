"""CI-01: a commit whose test workflow did not pass does not deploy."""
import importlib.util
import os

import pytest
import yaml

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
SCRIPT = os.path.join(REPO, "scripts", "require_tests_passed.py")
WF = os.path.join(REPO, ".github", "workflows")


@pytest.fixture
def gate(monkeypatch):
    spec = importlib.util.spec_from_file_location("require_tests_passed", SCRIPT)
    mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
    for k, v in {"GITHUB_TOKEN": "t", "GITHUB_REPOSITORY": "o/r", "DEPLOY_SHA": "a" * 40, "ALLOW_UNTESTED": "false"}.items():
        monkeypatch.setenv(k, v)
    mod.WAIT_SECONDS = 0
    return mod


def _run(mod, runs):
    mod._runs_for = lambda *_: list(runs)
    # CI-01 rerun race: the gate now CONFIRMS a verdict by re-reading after a settle window,
    # because a GitHub re-run rewrites `conclusion` in place on the same run id and so
    # "completed" is not "final". `_runs_for` above is stable, so the re-read returns the
    # same verdict and the decision is unchanged -- but the real sleep would cost a minute
    # per case here. Patching the hook keeps these tests exercising the full main() loop at
    # full speed; see tests/test_ci01_deploy_gate_rerun_race.py for the race itself.
    mod._sleep = lambda _seconds: None
    return mod.main()


def _r(conclusion, status="completed"):
    return {"status": status, "conclusion": conclusion, "run_started_at": "2026-01-01T00:00:00Z", "html_url": "u"}


def test_green_run_passes(gate):
    assert _run(gate, [_r("success")]) == 0


@pytest.mark.parametrize("c", ["failure", "cancelled", "skipped", "timed_out", None])
def test_anything_but_success_refuses(gate, c):
    assert _run(gate, [_r(c)]) == 1


def test_missing_run_refuses_and_override_is_explicit(gate, monkeypatch):
    assert _run(gate, []) == 1
    monkeypatch.setenv("ALLOW_UNTESTED", "true")
    assert _run(gate, []) == 0


def test_still_running_after_the_wait_refuses(gate):
    assert _run(gate, [_r(None, status="in_progress")]) == 1


def test_latest_run_decides(gate):
    older = dict(_r("failure"), run_started_at="2026-01-01T00:00:00Z")
    newer = dict(_r("success"), run_started_at="2026-01-02T00:00:00Z")
    assert _run(gate, [older, newer]) == 0
    assert _run(gate, [dict(newer, conclusion="failure"), dict(older, conclusion="success", run_started_at="2025-12-01T00:00:00Z")]) == 1


def test_missing_credentials_refuse(gate, monkeypatch):
    monkeypatch.delenv("GITHUB_TOKEN")
    assert gate.main() == 1


def test_deploy_workflow_runs_the_gate_before_building_anything():
    wf = yaml.safe_load(open(os.path.join(WF, "03-deploy.yml"), encoding="utf-8"))
    steps = wf["jobs"]["pre-deployment-validation"]["steps"]
    cmds = [s.get("run", "") for s in steps]
    i = next(k for k, c in enumerate(cmds) if "require_tests_passed.py" in c)
    j = next(k for k, c in enumerate(cmds) if "require_security_scan.py" in c)
    install = next(k for k, c in enumerate(cmds) if "pip install" in c)
    assert i < install and j < install
    assert "allow_untested" in wf[True]["workflow_dispatch"]["inputs"]


def test_test_workflow_also_runs_on_push_to_main_and_gate_name_matches():
    wf = yaml.safe_load(open(os.path.join(WF, "01-pr-check.yml"), encoding="utf-8"))
    triggers = wf[True]
    assert "push" in triggers and "main" in triggers["push"]["branches"]
    assert wf["name"] == "01 PR Check"  # the name the gate looks up


# ── CI-03: the frontend is on the same release train ─────────────────────────


def _frontend_job():
    wf = yaml.safe_load(open(os.path.join(WF, "06-frontend-deploy.yml"), encoding="utf-8"))
    return wf, wf["jobs"]["deploy-frontend"]


def test_ci03_frontend_deploy_is_gated_on_the_test_workflow_before_building():
    wf, job = _frontend_job()
    cmds = [s.get("run", "") for s in job["steps"]]
    gate = next(k for k, c in enumerate(cmds) if "require_tests_passed.py" in c)
    install = next(k for k, c in enumerate(cmds) if "npm ci" in c)
    build = next(k for k, c in enumerate(cmds) if "npm run build" in c)
    sync = next(k for k, c in enumerate(cmds) if "s3 sync" in c)
    assert gate < install < build < sync
    assert job["permissions"].get("actions") == "read"      # the gate lists workflow runs
    assert "allow_untested" in wf[True]["workflow_dispatch"]["inputs"]
    gate_env = job["steps"][gate]["env"]
    assert gate_env["DEPLOY_SHA"] == "${{ github.sha }}"


def test_ci03_frontend_build_is_stamped_with_its_commit_before_publishing():
    _, job = _frontend_job()
    cmds = [s.get("run", "") for s in job["steps"]]
    stamp = next(k for k, c in enumerate(cmds) if "dist/release.json" in c)
    build = next(k for k, c in enumerate(cmds) if "npm run build" in c)
    sync = next(k for k, c in enumerate(cmds) if "s3 sync" in c)
    assert build < stamp < sync
    assert "$GITHUB_SHA" in cmds[stamp]
