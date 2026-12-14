"""tests/test_ci01_deploy_gate_rerun_race.py — the deploy gate's decision logic.

A GitHub re-run does not create a new run. It increments ``run_attempt`` on the SAME run id
and REWRITES ``conclusion`` in place, so "completed" is not "final". An earlier version of
``scripts/require_tests_passed.py`` read a conclusion that later changed, and blocked the
deploy of a commit whose tests had in fact passed:

    06 Frontend Deploy run 49230740236 attempt 3, for 05477d21
      -> REFUSING: 01 PR Check concluded 'failure'
    01 PR Check run 49230740334 was then re-run; attempt 2 concluded 'success'

``decide()`` is pure -- no network, no clock, no environment -- precisely so these cases can
be driven as data. Every interesting failure of a CI gate is a SHAPE of API response, not a
timing accident, and shapes can be enumerated.

The gate must never be weakened to make a deploy proceed, so the refusal cases are tested as
carefully as the passing ones.
"""

from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]
SCRIPT = REPO / "scripts" / "require_tests_passed.py"


def _load():
    spec = importlib.util.spec_from_file_location("require_tests_passed", SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


gate = _load()

SHA = "05477d212da74ef5477dcb3c1cdab275dfff2dc5"


def run(
    *,
    run_id=1,
    attempt=1,
    status="completed",
    conclusion="success",
    started="2026-12-14T06:54:15Z",
    name="01 PR Check",
    head_sha=SHA,
):
    return {
        "id": run_id,
        "run_attempt": attempt,
        "status": status,
        "conclusion": conclusion,
        "run_started_at": started,
        "name": name,
        "head_sha": head_sha,
        "html_url": "https://github.com/x/y/actions/runs/%d" % run_id,
    }


# ───────────────────────── the straightforward cases ─────────────────────────

def test_a_single_successful_run_passes():
    verdict, chosen = gate.decide([run()])
    assert verdict == gate.PASSED
    assert chosen["id"] == 1


def test_a_single_failed_run_refuses():
    verdict, chosen = gate.decide([run(conclusion="failure")])
    assert verdict == gate.FAILED
    assert chosen["conclusion"] == "failure"


@pytest.mark.parametrize("conclusion", ["failure", "cancelled", "skipped", "timed_out", None])
def test_every_non_success_conclusion_refuses(conclusion):
    """`success` is the only word that opens the gate.

    Listed explicitly because 'cancelled' and 'skipped' are the two that read as benign and
    are not: a cancelled test run is an untested commit.
    """
    verdict, _ = gate.decide([run(conclusion=conclusion)])
    assert verdict == gate.FAILED


def test_no_run_at_all_is_missing_not_passing():
    verdict, chosen = gate.decide([])
    assert verdict == gate.MISSING
    assert chosen is None


# ───────────────────────── waiting ─────────────────────────

@pytest.mark.parametrize("status", ["queued", "in_progress", "waiting", "requested", "pending"])
def test_an_incomplete_run_is_pending(status):
    verdict, _ = gate.decide([run(status=status, conclusion=None)])
    assert verdict == gate.PENDING


def test_an_in_flight_rerun_of_a_failed_run_is_pending_not_failed():
    """THE BUG, AS DATA.

    The user clicks "Re-run failed jobs" on a red check. GitHub sets that run back to
    in_progress. The gate must wait for the new attempt rather than refuse on the conclusion
    the previous attempt left behind -- refusing here is exactly what blocked 05477d21.
    """
    verdict, _ = gate.decide([
        run(run_id=49230740334, attempt=2, status="in_progress", conclusion="failure"),
    ])
    assert verdict == gate.PENDING


def test_waits_when_any_run_is_incomplete_even_if_another_already_passed():
    """A green run does not license skipping a sibling that is still going.

    Checking every run, not only the newest, matters because a re-run resets
    `run_started_at`, so the in-flight attempt is not reliably the newest while it runs.
    """
    verdict, _ = gate.decide([
        run(run_id=1, conclusion="success", started="2026-12-14T06:00:00Z"),
        run(run_id=2, status="in_progress", conclusion=None, started="2026-12-14T07:00:00Z"),
    ])
    assert verdict == gate.PENDING


# ───────────────────────── reruns ─────────────────────────

def test_a_completed_rerun_that_succeeded_passes():
    """The resolution of the observed incident: attempt 2 succeeded, so the gate passes."""
    verdict, chosen = gate.decide([
        run(run_id=49230740334, attempt=2, conclusion="success"),
    ])
    assert verdict == gate.PASSED
    assert chosen["run_attempt"] == 2


def test_the_newest_attempt_wins_over_an_older_failed_one():
    """Requirement 3: never accept an older failed attempt when the latest succeeded."""
    verdict, chosen = gate.decide([
        run(run_id=10, attempt=1, conclusion="failure", started="2026-12-14T06:00:00Z"),
        run(run_id=10, attempt=2, conclusion="success", started="2026-12-14T07:00:00Z"),
    ])
    assert verdict == gate.PASSED
    assert chosen["run_attempt"] == 2


def test_a_newer_failed_attempt_beats_an_older_success():
    """Requirement 4: never accept a genuinely failed latest attempt.

    The mirror of the test above, and the one that stops this fix becoming a weakening. If
    someone re-runs a green commit and it goes red, the gate must refuse.
    """
    verdict, chosen = gate.decide([
        run(run_id=10, attempt=1, conclusion="success", started="2026-12-14T06:00:00Z"),
        run(run_id=10, attempt=2, conclusion="failure", started="2026-12-14T07:00:00Z"),
    ])
    assert verdict == gate.FAILED
    assert chosen["run_attempt"] == 2


def test_attempt_number_breaks_a_tie_on_identical_start_times():
    """Two attempts recorded in the same second must still order deterministically."""
    verdict, chosen = gate.decide([
        run(run_id=10, attempt=1, conclusion="failure", started="2026-12-14T06:54:15Z"),
        run(run_id=10, attempt=3, conclusion="success", started="2026-12-14T06:54:15Z"),
    ])
    assert verdict == gate.PASSED
    assert chosen["run_attempt"] == 3


# ───────────────────────── concurrent runs ─────────────────────────

def test_the_newest_of_two_concurrent_runs_decides():
    """A push and a workflow_dispatch can both run for one SHA. The newer one is the answer."""
    verdict, chosen = gate.decide([
        run(run_id=1, conclusion="failure", started="2026-12-14T06:00:00Z"),
        run(run_id=2, conclusion="success", started="2026-12-14T08:00:00Z"),
    ])
    assert verdict == gate.PASSED
    assert chosen["id"] == 2


def test_two_indistinguishable_runs_that_disagree_are_ambiguous():
    """Fail closed rather than let list order decide whether a commit deploys.

    Same start time, same attempt, different outcome. There is no principled winner, so the
    gate refuses and asks a human to re-run one of them.
    """
    verdict, _ = gate.decide([
        run(run_id=1, attempt=1, conclusion="success", started="2026-12-14T06:54:15Z"),
        run(run_id=2, attempt=1, conclusion="failure", started="2026-12-14T06:54:15Z"),
    ])
    assert verdict == gate.AMBIGUOUS


def test_indistinguishable_runs_that_agree_are_not_ambiguous():
    # Only disagreement is ambiguous. Two runs that both passed are simply a pass.
    verdict, _ = gate.decide([
        run(run_id=1, attempt=1, conclusion="success", started="2026-12-14T06:54:15Z"),
        run(run_id=2, attempt=1, conclusion="success", started="2026-12-14T06:54:15Z"),
    ])
    assert verdict == gate.PASSED


def test_ordering_is_independent_of_input_order():
    """Determinism, stated as a property rather than hoped for."""
    runs = [
        run(run_id=1, attempt=1, conclusion="failure", started="2026-12-14T06:00:00Z"),
        run(run_id=2, attempt=1, conclusion="success", started="2026-12-14T07:00:00Z"),
    ]
    assert gate.decide(runs)[0] == gate.decide(list(reversed(runs)))[0]


# ───────────────────────── wrong commit, wrong workflow ─────────────────────────

def test_runs_for_rejects_another_commits_run():
    """Requirement 3's other half: a success on a DIFFERENT commit must never count.

    `runs_for` re-checks `head_sha` client-side even though the API call filters on it,
    because a gate that trusts a filter it never verifies is one API change away from
    deploying an untested commit.
    """
    payload = {
        "workflow_runs": [
            run(run_id=1, conclusion="success", head_sha="0" * 40),
            run(run_id=2, conclusion="success", head_sha=SHA),
        ],
    }
    gate._api = lambda path, token: payload  # noqa: SLF001 - deliberate injection
    selected = gate._runs_for("o/r", SHA, "token")
    assert [r["id"] for r in selected] == [2]


def test_runs_for_rejects_a_different_workflow():
    payload = {
        "workflow_runs": [
            run(run_id=1, name="05 Security", conclusion="success"),
            run(run_id=2, name="01 PR Check", conclusion="success"),
        ],
    }
    gate._api = lambda path, token: payload  # noqa: SLF001
    selected = gate._runs_for("o/r", SHA, "token", workflow_name="01 PR Check")
    assert [r["id"] for r in selected] == [2]


# ───────────────────────── evidence is recorded ─────────────────────────

def test_describe_records_run_id_attempt_sha_and_conclusion():
    """Requirement 7. Without this the run log cannot be audited after the fact."""
    text = gate.describe(run(run_id=49230740334, attempt=2, conclusion="success"))
    assert "run_id=49230740334" in text
    assert "attempt=2" in text
    assert "sha=05477d21" in text
    assert "conclusion=success" in text


def test_describe_handles_no_evidence():
    assert "none" in gate.describe(None)


# ───────────────────────── the gate is not weakened ─────────────────────────

def test_success_is_the_only_passing_verdict():
    """Guard against a future edit that adds a second 'good enough' conclusion."""
    verdicts = {
        c: gate.decide([run(conclusion=c)])[0]
        for c in ["success", "failure", "cancelled", "skipped", "timed_out", "neutral",
                  "action_required", "stale", None]
    }
    assert verdicts.pop("success") == gate.PASSED
    assert set(verdicts.values()) == {gate.FAILED}, verdicts


def test_the_settle_window_is_bounded_and_configurable():
    """A confirmation pass must not become an unbounded wait.

    The settle window is what converts the observed false refusal into a correct pass. It is
    read from the environment so a workflow can shorten it, and it must stay a finite number
    of seconds rather than a loop.
    """
    assert isinstance(gate.SETTLE_SECONDS, int)
    assert 0 <= gate.SETTLE_SECONDS <= 600
