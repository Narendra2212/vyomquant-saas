"""DEP-05: the dependency gate blocks on fixable advisories and reports the rest.

WHAT THIS PROTECTS
------------------
``scripts/pip_audit_fixable_gate.py`` replaced bare ``pip-audit`` in
``05-security.yml``'s ``dependency-audit`` job after bare pip-audit froze backend
deployment for three days on four orjson advisories that had no published fix (runs
49094759957 / 49095654460 / 49095856541).

The gate is only defensible if BOTH halves hold:

  * a fixable advisory still fails the build -- otherwise this is a suppression wearing a
    different hat, and ``test_dep01_has_no_remaining_dependency_suppressions`` is right to
    object to those;
  * an unfixable advisory is still REPORTED -- otherwise it really is "clean outside the
    advisories we agreed not to look at".

Both are asserted below against synthetic pip-audit reports, so neither depends on what
the live advisory database happens to say today.
"""

from __future__ import annotations

import importlib.util
import re
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
GATE = REPO_ROOT / "scripts" / "pip_audit_fixable_gate.py"
WORKFLOW = REPO_ROOT / ".github" / "workflows" / "05-security.yml"


def _load_gate():
    spec = importlib.util.spec_from_file_location("pip_audit_fixable_gate", GATE)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="module")
def gate():
    assert GATE.is_file(), f"{GATE} is missing"
    return _load_gate()


def _report(*vulns):
    """A pip-audit --format json report containing one package and the given vulns."""
    return {
        "dependencies": [
            {"name": "orjson", "version": "3.11.9", "vulns": list(vulns)}
        ]
    }


# ---------------------------------------------------------------------------
# 1. The blocking half
# ---------------------------------------------------------------------------


def test_an_advisory_with_a_fix_is_classified_as_blocking(gate):
    fixable, unfixable = gate.partition(
        _report({"id": "PYSEC-2026-9999", "fix_versions": ["3.14.0"], "aliases": []})
    )
    assert len(fixable) == 1
    assert fixable[0]["id"] == "PYSEC-2026-9999"
    assert unfixable == []


def test_main_returns_nonzero_when_a_fix_exists(gate, monkeypatch):
    monkeypatch.setattr(
        gate,
        "_run_pip_audit",
        lambda: _report({"id": "PYSEC-2026-9999", "fix_versions": ["3.14.0"], "aliases": []}),
    )
    assert gate.main() == 1, "an advisory with a published fix must fail the build"


def test_a_mixed_report_still_blocks(gate, monkeypatch):
    """One actionable advisory among unfixable ones must not be masked by them."""
    monkeypatch.setattr(
        gate,
        "_run_pip_audit",
        lambda: _report(
            {"id": "PYSEC-2026-4403", "fix_versions": [], "aliases": ["GHSA-8w9h-qcf8-jg86"]},
            {"id": "PYSEC-2026-9999", "fix_versions": ["3.14.0"], "aliases": []},
        ),
    )
    assert gate.main() == 1


# ---------------------------------------------------------------------------
# 2. The reporting half -- the part that makes this not a suppression
# ---------------------------------------------------------------------------


def test_an_advisory_with_no_fix_is_classified_as_non_blocking(gate):
    fixable, unfixable = gate.partition(
        _report({"id": "PYSEC-2026-4403", "fix_versions": [], "aliases": ["CVE-2026-111182"]})
    )
    assert fixable == []
    assert len(unfixable) == 1
    assert unfixable[0]["id"] == "PYSEC-2026-4403"


def test_main_passes_but_prints_every_unfixable_advisory(gate, monkeypatch, capsys):
    monkeypatch.setattr(
        gate,
        "_run_pip_audit",
        lambda: _report(
            {"id": "PYSEC-2026-4403", "fix_versions": [], "aliases": ["GHSA-8w9h-qcf8-jg86"]},
            {"id": "PYSEC-2026-4405", "fix_versions": [], "aliases": ["GHSA-xx49-6mph-j9xm"]},
            {"id": "PYSEC-2026-4406", "fix_versions": [], "aliases": ["GHSA-x24x-6cph-g679"]},
        ),
    )
    assert gate.main() == 0

    out = capsys.readouterr().out
    # Reported, not silently dropped. This is the distinction the no-suppressions test is
    # protecting: an advisory printed with its id and aliases on every run has been looked
    # at, whatever the exit code says.
    for advisory in ("PYSEC-2026-4403", "PYSEC-2026-4405", "PYSEC-2026-4406"):
        assert advisory in out, f"{advisory} was not reported in the job output"
    assert "GHSA-8w9h-qcf8-jg86" in out, "aliases must be printed too"
    assert "NOT BLOCKING" in out
    assert "no published fix" in out


def test_a_clean_report_passes(gate, monkeypatch):
    monkeypatch.setattr(gate, "_run_pip_audit", lambda: {"dependencies": []})
    assert gate.main() == 0


def test_a_package_with_no_vulns_key_does_not_crash(gate):
    fixable, unfixable = gate.partition(
        {"dependencies": [{"name": "requests", "version": "2.33.0"}]}
    )
    assert fixable == [] and unfixable == []


# ---------------------------------------------------------------------------
# 3. The workflow actually uses it, and still has no suppressions
# ---------------------------------------------------------------------------


def test_the_workflow_invokes_the_gate_rather_than_bare_pip_audit():
    workflow = WORKFLOW.read_text(encoding="utf-8")
    live = [
        line.strip()
        for line in workflow.splitlines()
        if "pip-audit" in line and not line.strip().startswith("#")
    ]
    # The only live references should be the install step and the gate's own argv inside
    # the script -- the workflow itself must not run pip-audit directly any more.
    assert any("pip_audit_fixable_gate.py" in line for line in workflow.splitlines()), (
        "05-security.yml no longer calls scripts/pip_audit_fixable_gate.py"
    )
    bare = [line for line in live if re.fullmatch(r"run:\s*pip-audit", line)]
    assert not bare, (
        f"05-security.yml runs bare pip-audit again: {bare}. That is what froze backend "
        "deployment for three days on advisories with no published fix."
    )


def test_the_orjson_pin_guard_is_still_present():
    """The pin is load-bearing: 3.12.0/3.13.0 add a fourth unfixable advisory."""
    workflow = WORKFLOW.read_text(encoding="utf-8")
    assert "Verify the orjson pin" in workflow, (
        "the orjson pin guard step is gone. Without it the pin can drift to 3.13.0, which "
        "takes on PYSEC-2026-4404 (heap buffer overflow in orjson.dumps) -- unfixable, so "
        "the audit step reports it without failing and nothing else would notice."
    )
    requirements = (REPO_ROOT / "requirements-base.txt").read_text(encoding="utf-8")
    assert re.search(r"^orjson==3\.11\.9$", requirements, re.MULTILINE), (
        "requirements-base.txt no longer pins orjson==3.11.9, which the guard step and "
        "DEP-05 both assume."
    )
