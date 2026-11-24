"""
BILL-TRIAL-01 — the apply engine.

WHY THIS EXISTS, AND WHY IT IS NOT A GIT PATCH
==============================================
Something in this working tree restored every tracked file twice during the change that
produced it, taking fifteen of sixteen edits with it — and taking four pre-existing
uncommitted edits that belonged to somebody else at the same time. Re-typing the work by hand
after each restore is not a plan.

So the edits live here instead, as data, in files that are UNTRACKED and therefore survive a
`git restore`. If the tree is wiped again, the recovery is one command rather than a session.

A git patch was the obvious alternative and was rejected: a patch is keyed on line numbers and
surrounding context, so it rots the moment anything else in the file moves, and it applies
once. These edits are keyed on a unique ANCHOR STRING and are idempotent, so the same script
can be run against a pristine tree, a half-applied tree, or a fully-applied tree and reach the
same end state.

HOW AN EDIT IS DECIDED, AND THE THREE OUTCOMES
==============================================
Each edit is ``(path, anchor, replacement)``. For every one:

  * ``replacement`` already present  -> ALREADY. Nothing written. This is what makes a re-run
    safe, and it is checked FIRST so a half-applied file does not get a second copy.
  * ``anchor`` present exactly once  -> APPLIED. Replaced.
  * ``anchor`` present several times -> REFUSED, and the whole run stops. An ambiguous anchor
    means the replacement would land somewhere unintended, and on a billing path that is worse
    than not applying it at all.
  * neither present                  -> REFUSED, and the run stops. The file has moved on and
    the edit needs a human to re-aim it.

NOTHING IS WRITTEN UNTIL EVERY EDIT FOR A FILE RESOLVES. The file is read once, all its edits
are applied in memory, and only then is it written. A partial write is the one outcome that
would leave a money path in a state neither this script nor a reviewer could reason about —
half a webhook handler is worse than none of it.

USAGE
=====
    python scripts/bill_trial01/apply_all.py            # apply, then verify
    python scripts/bill_trial01/apply_all.py --check    # verify only, write nothing
"""

from __future__ import annotations

import io
import sys
from pathlib import Path
from typing import Dict, Iterable, List, Sequence, Tuple

#: Repository root, from this file's own location. Not the cwd: the script has to behave the
#: same whether it is run from the repo root or from anywhere else.
REPO = Path(__file__).resolve().parents[2]

#: One edit: the file, the unique text to find, the text to put in its place.
Edit = Tuple[str, str, str]

ALREADY = "ALREADY"
APPLIED = "APPLIED"


class EditRefused(RuntimeError):
    """An edit could not be placed unambiguously. The run stops rather than guessing."""


def _read(path: Path) -> Tuple[str, str]:
    """The file's text with LF line endings, and the ending it actually uses.

    LINE ENDINGS ARE THE ONE DETAIL THAT MAKES THIS KIND OF SCRIPT FAIL MYSTERIOUSLY, so they
    are handled explicitly rather than left to the platform. This repository is checked out
    with CRLF on Windows; the anchor strings in the edit modules are Python source and so
    carry LF. Matching one against the other finds nothing, and the error it produces — "the
    file has changed since this edit was written" — points at exactly the wrong thing.

    So matching is always done in LF, and the original ending is returned alongside so the file
    can be written back in its own style. Rewriting a CRLF file as LF would show every line in
    it as modified and bury the real change in the diff.
    """
    raw = io.open(path, encoding="utf-8", newline="").read()
    newline = "\r\n" if "\r\n" in raw else "\n"
    return raw.replace("\r\n", "\n"), newline


def _write(path: Path, text: str, newline: str) -> None:
    # `newline=""` disables translation on write, so the ending restored here is the one the
    # file came in with and nothing else.
    with io.open(path, "w", encoding="utf-8", newline="") as handle:
        handle.write(text.replace("\n", newline) if newline != "\n" else text)


def apply_edits(edits: Sequence[Edit], *, check_only: bool = False) -> Dict[str, int]:
    """Apply every edit, grouped by file, writing each file at most once.

    Returns a tally of outcomes. Raises :class:`EditRefused` on the first edit that cannot be
    placed, before anything is written for that file.
    """
    by_file: Dict[str, List[Edit]] = {}
    for edit in edits:
        by_file.setdefault(edit[0], []).append(edit)

    tally = {ALREADY: 0, APPLIED: 0}

    for rel, file_edits in by_file.items():
        path = REPO / rel
        if not path.exists():
            raise EditRefused(f"{rel}: file does not exist")

        original, newline = _read(path)
        text = original
        outcomes: List[str] = []

        for _rel, anchor, replacement in file_edits:
            if replacement in text:
                outcomes.append(ALREADY)
                tally[ALREADY] += 1
                continue

            found = text.count(anchor)
            if found == 0:
                raise EditRefused(
                    f"{rel}: anchor not found, and the replacement is not present either.\n"
                    f"  The file has changed since this edit was written. Re-aim it.\n"
                    f"  anchor began: {anchor.strip().splitlines()[0][:100]!r}"
                )
            if found > 1:
                raise EditRefused(
                    f"{rel}: anchor appears {found} times, so the replacement would land "
                    f"somewhere unintended. Widen the anchor.\n"
                    f"  anchor began: {anchor.strip().splitlines()[0][:100]!r}"
                )

            text = text.replace(anchor, replacement, 1)
            outcomes.append(APPLIED)
            tally[APPLIED] += 1

        changed = text != original
        if changed and not check_only:
            _write(path, text, newline)

        applied = outcomes.count(APPLIED)
        already = outcomes.count(ALREADY)
        state = (
            "unchanged (all already applied)" if applied == 0
            else f"{applied} applied" + (f", {already} already" if already else "")
        )
        prefix = "WOULD WRITE" if (changed and check_only) else ("WROTE" if changed else "OK   ")
        print(f"  {prefix}  {rel}  -- {state}")

    return tally


def verify(markers: Dict[str, Iterable[str]]) -> int:
    """Confirm each file contains each marker. Returns the number of failures.

    Separate from :func:`apply_edits` on purpose: "the edit was applied" and "the marker is in
    the file now" are different claims, and after a session of silent reverts only the second
    one is worth anything.
    """
    failures = 0
    for rel, expected in markers.items():
        path = REPO / rel
        if not path.exists():
            print(f"  MISSING FILE  {rel}")
            failures += 1
            continue
        text, _newline = _read(path)
        missing = [m for m in expected if m not in text]
        if missing:
            failures += 1
            print(f"  INCOMPLETE    {rel}")
            for m in missing:
                print(f"                   missing: {m!r}")
        else:
            print(f"  OK            {rel}")
    return failures


def run(stages: Sequence[Tuple[str, Sequence[Edit]]], markers: Dict[str, Iterable[str]]) -> int:
    """Apply every stage, then verify. Returns a process exit code."""
    check_only = "--check" in sys.argv

    if not check_only:
        for name, edits in stages:
            print(f"\n== {name} ==")
            try:
                apply_edits(edits)
            except EditRefused as exc:
                print(f"\nREFUSED: {exc}")
                print("\nNothing further was applied. Fix the anchor and re-run.")
                return 2
    else:
        print("\n== --check: nothing will be written ==")

    print("\n== verify ==")
    failures = verify(markers)
    print()
    if failures:
        print(f"FAILURES: {failures}")
        return 1
    print("All BILL-TRIAL-01 edits are present.")
    return 0
