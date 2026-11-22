"""`--stage` must refuse a password that is already public in this repository's history.

WHY THIS TEST EXISTS
--------------------
On 2026-11-16 `rotate_database_password.py --stage` worked perfectly and staged a value that
`audit_secrets_in_git_history.py` reports as recoverable from this repository's public history,
first published 2026-08-14. The mechanics were never the problem: `jwt_secret` and
`master_encryption_keys` rotated through the same tooling and both still report `clean`.

What failed was PASSWORD SELECTION, and nothing checked it. Both existing guards passed — the
value was longer than 16 characters, and it was not the currently-stored one. See
`docs/launch_readiness/SEC-01_INCIDENT.md` for the Secrets Manager version timeline that
establishes the date.

So the guard is new, and this pins it in both directions. A refusal that never fires is not a
guard, and a refusal that always fires would block every rotation — including the one that
closes the incident.

WHAT IS DELIBERATELY NOT TESTED
-------------------------------
Nothing here stages anything, reads a real secret, or touches AWS. `_published_in_history` is a
pure function of (a string, the local git history), which is exactly why the check was put in
its own function rather than inline in `cmd_stage`.
"""

from __future__ import annotations

import os
import subprocess
import sys
import uuid

import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "scripts")))

from rotate_database_password import _published_in_history  # noqa: E402


def _is_full_clone() -> bool:
    shallow = subprocess.run(
        ["git", "rev-parse", "--is-shallow-repository"],
        capture_output=True, text=True,
    ).stdout.strip()
    if shallow == "true":
        return False
    count = subprocess.run(
        ["git", "rev-list", "--all", "--count"],
        capture_output=True, text=True,
    ).stdout.strip()
    return count.isdigit() and int(count) >= 2


needs_history = pytest.mark.skipif(
    not _is_full_clone(),
    reason="needs a full clone; the scan-error arm is covered separately",
)


# ---------------------------------------------------------------------------
# Direction 1: a string that IS in history is detected
# ---------------------------------------------------------------------------

@needs_history
def test_a_string_present_in_history_is_reported_as_published() -> None:
    """Non-vacuity. Without this, a detector that always answered False would pass below.

    The probe is the name of this very tool, which has been committed since the file was
    added, so it is certain to appear in `git log -p` output. Using a real leaked value as
    the probe would mean committing one, which is the thing this file exists to prevent.
    """
    published, scan_error = _published_in_history("rotate_database_password")

    assert scan_error is None, f"the scan should have run: {scan_error}"
    assert published is True, (
        "a string that is demonstrably in this repository's history was not detected, so the "
        "guard would not have caught 2026-11-16"
    )


# ---------------------------------------------------------------------------
# Direction 2: a fresh string is NOT reported as published
# ---------------------------------------------------------------------------

@needs_history
def test_a_freshly_generated_string_is_not_reported_as_published() -> None:
    """The direction that matters for actually closing the incident.

    A guard that refused everything would pass the test above and would also make the
    remediation impossible. A v4 UUID has never been committed here.
    """
    fresh = uuid.uuid4().hex + uuid.uuid4().hex

    published, scan_error = _published_in_history(fresh)

    assert scan_error is None, f"the scan should have run: {scan_error}"
    assert published is False, "a freshly generated value must be stageable"


@needs_history
def test_the_answer_is_exact_rather_than_fuzzy() -> None:
    """A near-miss is not a match.

    Passwords are compared as exact substrings. A guard that matched loosely would refuse
    legitimate values for resembling committed text, and operators would learn to set
    ALLOW_UNCHECKED_HISTORY=1 reflexively — which would retire the guard in practice while
    leaving it green in CI.
    """
    published, scan_error = _published_in_history(
        "rotate_database_password" + uuid.uuid4().hex
    )

    assert scan_error is None
    assert published is False


# ---------------------------------------------------------------------------
# The scan-error arm is a THIRD answer, not a False
# ---------------------------------------------------------------------------

def test_a_failed_scan_is_distinguishable_from_not_published(tmp_path, monkeypatch) -> None:
    """`(False, None)` and `(False, "reason")` must not be confused by the caller.

    `cmd_stage` treats the first as permission to stage and the second as a refusal, so the
    distinction carries the whole fail-closed property. Run from a directory that is not a git
    repository at all, which is the cheapest way to make the scan fail for real rather than by
    monkeypatching the thing under test.
    """
    monkeypatch.chdir(tmp_path)

    published, scan_error = _published_in_history("anything")

    assert published is False
    assert scan_error is not None, (
        "a scan that could not run must say so; returning a bare False would let "
        "cmd_stage read 'I could not check' as 'it is safe'"
    )
