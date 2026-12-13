#!/usr/bin/env python3
"""DEP-05: run pip-audit and block on the advisories that can actually be acted on.

WHY THIS EXISTS
---------------
``05-security.yml``'s ``dependency-audit`` job used to run bare ``pip-audit``, which exits
non-zero on EVERY advisory it reports -- including ones upstream has not fixed and that no
pin can clear. On 2026-12-10 that turned into a production incident:

    orjson 3.13.0 picked up four advisories (PYSEC-2026-4403/4404/4405/4406) with the
    Fix Versions column EMPTY for all four
      -> 05 Security went red (run 49094759957)
        -> 03 Deploy's pre-deployment gate REFUSED (run 49095654460)
          -> the API tier stopped deploying and sat seven commits behind main for three
             days (run 49095856541, "[STALE] backend")

Nothing could be done about it in the manifest. ``orjson`` is a hard runtime requirement of
``ccxt`` and every version in ccxt's allowed range carried the same advisories; 3.13.0 is
simultaneously the newest release on PyPI and the ``last_affected`` version, with no
``fixed`` event. So the gate was not asking for an action -- it was asking for one that did
not exist, while blocking every unrelated fix behind it.

THIS IS THE POLICY THE REPOSITORY ALREADY WROTE DOWN, NOT A NEW ONE
-------------------------------------------------------------------
Three places already describe the intended behaviour, and the implementation did not match
any of them:

  * ``05-security.yml``'s own comment on this job: "the gate here is **block on every
    advisory pip-audit finds a fix for**, except this explicit, reviewed ignore list".
  * The Trivy container scan in the SAME workflow runs with ``ignore-unfixed: true``, so
    unfixable container findings have never blocked it. ``dependency-triage.md`` records
    that as deliberate: "only fixable criticals fail the gate".
  * ``scripts/require_security_scan.py``'s docstring, explaining what the deploy gate is
    for: "a newly published CVE in some transitive package should not be able to freeze an
    unrelated hotfix".

WHY NOT ``--ignore-vuln``
-------------------------
That was the first attempt, and ``tests/test_dep01_local_version_pins_are_audited.py``
rejected it -- correctly. Its docstring is the argument: "Every historical suppression on
this finding expired without anyone noticing: the starlette ignores outlived their pin by
several commits, the setuptools one outlived its stated premise entirely, and a torch entry
claimed 'no fixed version published in any release yet' after 2.13.0 had shipped one."

A per-id ignore list has to be removed by hand at exactly the right moment, and this
repository has already failed to do that three times. This gate has nothing to remove: the
moment upstream publishes a fix, ``fix_versions`` becomes non-empty and the advisory blocks
again on the next run, with no commit required.

WHAT IS AND IS NOT SUPPRESSED
-----------------------------
Nothing is suppressed. Every advisory pip-audit reports is printed, unfixable ones
included, with its id, aliases and affected package. The only thing that changes is which
ones set the exit code. A finding that is reported, attributed and surfaced in the job log
is not "an advisory we agreed not to look at" -- which is the thing that test exists to
prevent.

EXIT CODES
----------
    0  no FIXABLE advisory (unfixable ones may have been reported)
    1  at least one fixable advisory, or pip-audit could not be run at all
"""

from __future__ import annotations

import json
import subprocess
import sys

#: Advisories whose ``fix_versions`` is empty are unfixable BY DEFINITION OF THE DATA, not
#: by anyone's judgement. There is no list of accepted ids here on purpose -- see the
#: module docstring on why a hand-maintained ignore list is the failure mode being avoided.
PIP_AUDIT_ARGS = ["pip-audit", "--format", "json", "--progress-spinner", "off"]


def _run_pip_audit() -> dict:
    """Run pip-audit and return its parsed JSON report.

    pip-audit exits non-zero when it finds anything, which is the whole reason this wrapper
    exists, so the return code is deliberately not checked here -- only the parse is. A
    report that cannot be parsed is treated as a hard failure rather than as "clean",
    because the alternative is a gate that passes when its scanner breaks.
    """
    try:
        completed = subprocess.run(
            PIP_AUDIT_ARGS,
            capture_output=True,
            text=True,
            check=False,
        )
    except FileNotFoundError:
        print("ERROR: pip-audit is not installed on PATH.", file=sys.stderr)
        raise SystemExit(1)

    if not completed.stdout.strip():
        print("ERROR: pip-audit produced no output.", file=sys.stderr)
        if completed.stderr:
            print(completed.stderr, file=sys.stderr)
        raise SystemExit(1)

    try:
        return json.loads(completed.stdout)
    except json.JSONDecodeError as exc:
        print(f"ERROR: pip-audit output is not JSON ({exc}).", file=sys.stderr)
        print(completed.stdout[:2000], file=sys.stderr)
        raise SystemExit(1)


def partition(report: dict) -> tuple[list[dict], list[dict]]:
    """Split every reported advisory into (fixable, unfixable).

    Exposed separately from the I/O so ``tests/test_dep05_pip_audit_fixable_gate.py`` can
    drive it with a synthetic report rather than a live network call.
    """
    fixable: list[dict] = []
    unfixable: list[dict] = []

    for dependency in report.get("dependencies", []):
        name = dependency.get("name", "?")
        version = dependency.get("version", "?")
        for vuln in dependency.get("vulns", []) or []:
            record = {
                "name": name,
                "version": version,
                "id": vuln.get("id", "?"),
                "aliases": vuln.get("aliases") or [],
                "fix_versions": vuln.get("fix_versions") or [],
            }
            if record["fix_versions"]:
                fixable.append(record)
            else:
                unfixable.append(record)

    return fixable, unfixable


def _print_table(title: str, records: list[dict]) -> None:
    print(f"\n{title}")
    print(f"  {'package':<24} {'version':<12} {'advisory':<20} fix versions")
    print(f"  {'-' * 24} {'-' * 12} {'-' * 20} {'-' * 20}")
    for r in records:
        fixes = ", ".join(r["fix_versions"]) or "(none published)"
        print(f"  {r['name']:<24} {r['version']:<12} {r['id']:<20} {fixes}")
        if r["aliases"]:
            print(f"  {'':<24} {'':<12} aliases: {', '.join(r['aliases'])}")


def main() -> int:
    report = _run_pip_audit()
    fixable, unfixable = partition(report)

    skipped = report.get("fixes", None)  # present in some pip-audit versions; unused
    del skipped

    print("=" * 78)
    print("DEPENDENCY AUDIT (pip-audit) -- blocking on fixable advisories")
    print("=" * 78)

    if unfixable:
        _print_table(
            f"REPORTED, NOT BLOCKING -- {len(unfixable)} advisory/advisories with no "
            "published fix:",
            unfixable,
        )
        print(
            "\n  These are NOT suppressed and NOT accepted -- they are printed here every\n"
            "  run. They do not set the exit code because no pin can clear them: upstream\n"
            "  has published no fixed version. The moment one appears, pip-audit reports a\n"
            "  fix version and this gate blocks again with no change to this repository.\n"
            "  Same policy the Trivy container scan in this workflow already uses\n"
            "  (ignore-unfixed: true). Triage lives in\n"
            "  .kiro/specs/production-launch-hardening/dependency-triage.md."
        )

    if fixable:
        _print_table(
            f"BLOCKING -- {len(fixable)} advisory/advisories with a published fix:",
            fixable,
        )
        print(
            "\nFAILED. Each advisory above has a fixed version available, so each one is an\n"
            "action this repository can take. Bump the pin and push again.\n"
        )
        return 1

    if unfixable:
        print("\nOK. No advisory with a published fix. See the non-blocking list above.\n")
    else:
        print("\nOK. No known vulnerabilities.\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
