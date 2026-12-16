"""The 404 mark is spelled identically in all three places that depend on it.

THE DEFECT THIS GUARDS

    A real HTTP 404 is produced by two CloudFront functions cooperating through one request
    header: `spa-rewrite-v2.js` (viewer-request) sets it when it rewrites unknown navigation
    to /404.html, and `spa-404-status.js` (viewer-response) reads it to promote that 200 to a
    404. A CloudFront Function cannot `import`, so the two files cannot share a constant --
    each declares its own copy, and `scripts/test_cloudfront_function.py` declares a third to
    assert the mark against the real AWS runtime.

    Three copies of one string, kept in step by nothing. Rename it in one place and the
    mechanism stops working with NO error anywhere: the rewrite still happens, the error page
    still renders, the status silently stays 200. The symptom is a soft 404 that is
    indistinguishable from success in a browser, and the harness would keep reporting PASS
    because its own expectation moved with the file it was reading.

    That is the worst shape a defect can take here -- it degrades the thing the whole design
    exists to fix, and it degrades it quietly.

WHY THIS IS SEPARATE FROM THE VITEST SUITE

    algo22-terminal/tests/unit/spa404Status.test.js already asserts the two JS sources name
    the same header. It cannot see the Python harness, which is the copy most likely to drift:
    it lives in a different language, a different directory and a different test runner, and
    it is the one a reader is least likely to remember exists.

WHY THE VALUES ARE PINNED HERE

    Deliberately duplicated a fourth time rather than derived, so that renaming the header
    requires editing this file too. That edit is the review signal: a change to the contract
    between the two functions should be visible as a change to the contract, not inferred from
    a diff in one of them.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

REPO = Path(__file__).resolve().parents[1]

REWRITE = REPO / "infra" / "cloudfront" / "spa-rewrite-v2.js"
STATUS = REPO / "infra" / "cloudfront" / "spa-404-status.js"
HARNESS = REPO / "scripts" / "test_cloudfront_function.py"

#: The contract. Changing the mark means changing these, which is the point.
MARK_HEADER = "x-vq-notfound"
MARK_VALUE = "1"
NOT_FOUND_DOCUMENT = "/404.html"


def _read(path: Path) -> str:
    assert path.is_file(), f"{path.relative_to(REPO)} is missing"
    return path.read_text(encoding="utf-8")


@pytest.mark.parametrize("path", [REWRITE, STATUS, HARNESS], ids=lambda p: p.name)
def test_every_participant_names_the_same_mark_header(path: Path) -> None:
    """All three files declare MARK_HEADER as the same literal."""
    source = _read(path)
    declared = re.findall(r"""MARK_HEADER\s*=\s*['"]([^'"]+)['"]""", source)

    assert declared, (
        f"{path.name} declares no MARK_HEADER. If the constant was renamed or inlined, the "
        f"other two files still expect {MARK_HEADER!r} and the 404 silently stays soft."
    )
    assert set(declared) == {MARK_HEADER}, (
        f"{path.name} declares MARK_HEADER as {sorted(set(declared))}, expected "
        f"[{MARK_HEADER!r}]. The functions share no module, so a rename in one file stops "
        f"the promotion with no error raised anywhere."
    )


@pytest.mark.parametrize("path", [REWRITE, STATUS, HARNESS], ids=lambda p: p.name)
def test_every_participant_names_the_same_error_document(path: Path) -> None:
    """All three agree on which document the unknown route is rewritten to."""
    source = _read(path)
    declared = re.findall(
        r"""NOT_FOUND_DOCUMENT\s*=\s*['"]([^'"]+)['"]""", source
    )

    assert set(declared) == {NOT_FOUND_DOCUMENT}, (
        f"{path.name} declares NOT_FOUND_DOCUMENT as {sorted(set(declared))}, expected "
        f"[{NOT_FOUND_DOCUMENT!r}]. This must be a key that EXISTS in S3: a viewer-response "
        f"function does not run at all when the origin returns 400 or higher, so pointing "
        f"this at a missing document would take the status promotion out of the path entirely."
    )


def test_the_rewrite_sets_the_value_the_reader_tests_for() -> None:
    """spa-rewrite writes `'1'`; spa-404-status promotes only on `=== '1'`.

    Checked as a pair because strict equality is a deliberate guard -- it stops a stray or
    spoofed header from turning a working page into a 404 -- and strictness is exactly what
    makes a value mismatch total rather than partial.
    """
    rewrite = _read(REWRITE)
    status = _read(STATUS)

    assert re.search(
        r"request\.headers\[MARK_HEADER\]\s*=\s*\{\s*value:\s*'" + MARK_VALUE + r"'\s*\}",
        rewrite,
    ), (
        f"spa-rewrite-v2.js no longer assigns MARK_HEADER the value {MARK_VALUE!r}. "
        f"spa-404-status.js promotes only on strict equality with {MARK_VALUE!r}."
    )

    assert re.search(r"===\s*'" + MARK_VALUE + r"'", status), (
        f"spa-404-status.js no longer compares the mark against {MARK_VALUE!r} with strict "
        f"equality. Loosening this would let any truthy header value 404 a working page."
    )


def test_the_harness_asserts_the_mark_rather_than_only_the_uri() -> None:
    """The AWS harness checks the header, not just where the request was rewritten to.

    Before this was added the harness asserted `request.uri` alone, so a build that rewrote
    correctly but set no mark passed every one of its cases -- which is precisely the failure
    that produces a soft 404.
    """
    harness = _read(HARNESS)

    assert "MARK_HEADER" in harness and "got_mark" in harness, (
        "scripts/test_cloudfront_function.py no longer inspects the mark header. The real "
        "AWS runtime is the only place the mark can be observed being set; without this the "
        "harness proves the rewrite and says nothing about the promotion."
    )
