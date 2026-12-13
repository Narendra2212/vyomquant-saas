"""tests/test_browser_workflows_pin_the_runner.py

`playwright install --with-deps` installs the system libraries chromium links against, and
Playwright ships that library list PER DISTRIBUTION. On a distribution it has no list for
it does not warn and carry on -- it exits 1 with
"ERROR: Playwright does not support chromium on <distro>".

So `runs-on: ubuntu-latest` is a time bomb for any job that drives a real browser: the
label moves to a new Ubuntu on GitHub's schedule, not ours, and the job breaks on a commit
that changed nothing. That is not hypothetical here. `06 Frontend Deploy` ran on
`ubuntu-latest`, the label rolled to 26.04, and run 49144172337 died at "Install chromium
for prerendering" -- blocking every frontend deploy. (It failed before the S3 sync, so
production was unchanged; the cost was the blocked pipeline, not a bad release.)
`11 Layout` and `14 Accessibility` survived that roll because they pin `ubuntu-24.04`.

This test exists because the three pins have to move TOGETHER. A partial bump is the state
that produced the outage: two workflows pinned, one not, and the comment in the unpinned
one claiming it matched the other two. Chasing the runner rather than bumping Playwright is
the deliberate choice (see the comment in 11-layout.yml); a browser-engine major gets its
own PR with its own measurement.

Checked against the workflow YAML rather than a hardcoded list of filenames, so a NEW
browser job inherits the rule instead of being exempt from it by omission.
"""

from __future__ import annotations

from pathlib import Path

import pytest
import yaml

REPO = Path(__file__).resolve().parents[1]
WORKFLOWS = REPO / ".github" / "workflows"


def _steps(job):
    """Every `run` string in a job, as a list. Tolerates jobs with no `steps`."""
    if not isinstance(job, dict):
        return []
    return [
        step["run"]
        for step in (job.get("steps") or [])
        if isinstance(step, dict) and isinstance(step.get("run"), str)
    ]


def _browser_jobs():
    """(workflow filename, job id, job) for every job that installs browser system deps.

    Keyed on `--with-deps`, not on `playwright` alone: a job that only runs
    `playwright install chromium` downloads the browser binary, which is distribution
    independent, and is not what breaks on an unsupported OS.
    """
    found = []
    for path in sorted(WORKFLOWS.glob("*.yml")):
        doc = yaml.safe_load(path.read_text(encoding="utf-8"))
        if not isinstance(doc, dict):
            continue
        for job_id, job in (doc.get("jobs") or {}).items():
            runs = _steps(job)
            if any("playwright install" in r and "--with-deps" in r for r in runs):
                found.append((path.name, job_id, job))
    return found


@pytest.fixture(scope="module")
def browser_jobs():
    return _browser_jobs()


def test_there_are_browser_jobs_to_check(browser_jobs):
    """Guard the guard.

    If `--with-deps` is renamed or the prerender step is rewritten, `_browser_jobs()`
    returns nothing and every assertion below passes vacuously. That is precisely the
    silence this file is here to prevent, so an empty result is a failure.
    """
    assert browser_jobs, (
        "No workflow job runs `playwright install --with-deps`. Either the browser jobs "
        "were removed (then delete this test) or the step was reworded (then update "
        "`_browser_jobs()`) -- do not leave it matching nothing."
    )


def test_every_browser_job_pins_an_explicit_runner(browser_jobs):
    unpinned = [
        (wf, job_id, job.get("runs-on"))
        for wf, job_id, job in browser_jobs
        if not (isinstance(job.get("runs-on"), str) and not job["runs-on"].endswith("-latest"))
    ]
    assert not unpinned, (
        "These jobs drive a real browser but do not pin their runner: "
        + "; ".join(f"{wf}:{job_id} runs-on={runs!r}" for wf, job_id, runs in unpinned)
        + ". `playwright install --with-deps` fails outright on an Ubuntu release "
        "Playwright has no dependency list for, so a floating label breaks the job on a "
        "commit that changed nothing -- this is what blocked run 49144172337. Pin to the "
        "same release as the other browser jobs."
    )


def test_all_browser_jobs_pin_the_same_release(browser_jobs):
    """A split pin is the outage state, so it fails here rather than on main."""
    pins = {job.get("runs-on") for _, _, job in browser_jobs}
    assert len(pins) == 1, (
        "Browser jobs disagree about the runner: "
        + "; ".join(
            f"{wf}:{job_id}={job.get('runs-on')!r}" for wf, job_id, job in sorted(browser_jobs)
        )
        + ". They share one Playwright version from one lockfile, so they must share one "
        "runner; bumping them one at a time is how the deploy ended up on an OS the other "
        "two had already been pinned away from."
    )
