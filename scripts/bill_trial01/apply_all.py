#!/usr/bin/env python
"""
BILL-TRIAL-01 — apply the ten-day trial and autopay mandate change set.

    python scripts/bill_trial01/apply_all.py            # apply, then verify
    python scripts/bill_trial01/apply_all.py --check     # verify only, write nothing

WHAT THIS IS FOR
================
The feature's NEW files (``core/razorpay_subscriptions.py``, migration 083 and its rollback,
``src/lib/trialState.js``, and the two test suites) are untracked and survive a ``git restore``.
The EDITS to pre-existing files do not — they were lost twice during the session that wrote
them. This script holds those edits as data so recovering them is one command.

It is idempotent: an edit whose replacement is already present is skipped, so running it on an
already-applied tree is a no-op that still prints a verification. Each file is written at most
once and only after all of its edits resolve, so a refused anchor cannot leave half a webhook
handler on disk.

AFTER IT PASSES, COMMIT IMMEDIATELY. That is the only thing that makes the work durable; this
script is a recovery mechanism, not a substitute for a commit.

WHAT IS STILL OUTSIDE THIS SCRIPT, stated so the green output is not read as "ready to ship":

  * ``src/legal/documents.js`` still describes a NON-RECURRING product — "Paid plans are sold
    for a fixed term and are NOT REFUNDABLE", "you ... are not charged again". There is no
    autopay or e-mandate disclosure anywhere in it. Shipping a mandate against terms that say
    the opposite is a compliance problem, not a copy problem, and the commercial wording is the
    owner's to write.
  * The Razorpay account must have Subscriptions enabled, International Recurring enabled for
    non-INR mandates, and the six ``subscription.*`` webhook events subscribed. None of that is
    reachable from code; ``razorpay_subscriptions.SubscriptionsNotEnabled`` exists to name it
    rather than fail obscurely.
  * Migration 083 has to be applied to the database. It is picked up automatically by
    ``scripts/provision_database.py``'s numbered-SQL pass, in numeric order.
  * Nothing here has been exercised against Razorpay test mode.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from _apply import run  # noqa: E402
import edits_core  # noqa: E402
import edits_engine  # noqa: E402
import edits_frontend  # noqa: E402
import edits_router  # noqa: E402
import edits_router2  # noqa: E402
import edits_tests  # noqa: E402

#: Ordered so a reader can follow the money: the catalogue declares the terms, the core
#: services enforce the period, the router takes the payment, the frontend states the offer,
#: and the tests ratchet all of it.
STAGES = [
    ("the plan catalogue and the billing lifecycle", edits_engine.EDITS),
    ("the request schema, the sweeps, the gates, the price payload", edits_core.EDITS),
    ("the router: helpers, checkout, verifier", edits_router.EDITS),
    ("the router: webhook, cancel, resume, entitlements", edits_router2.EDITS),
    ("the frontend: checkout, controls, api, billing page, pricing page", edits_frontend.EDITS),
    ("the two ratchet test files", edits_tests.EDITS),
]

MARKERS: dict = {}
for _module in (
    edits_engine,
    edits_core,
    edits_router,
    edits_router2,
    edits_frontend,
    edits_tests,
):
    for _path, _expected in _module.MARKERS.items():
        MARKERS.setdefault(_path, []).extend(_expected)

#: The files the feature ADDS. Verified here too, because the whole reason this script exists
#: is that "the change is on disk" stopped being safe to assume.
NEW_FILES = {
    "backend_app/core/razorpay_subscriptions.py": [
        "def ensure_gateway_plan",
        "def create_trial_subscription",
        "def map_state",
        '"addons"',
        '"start_at"',
    ],
    "backend_app/migrations/083_bill_trial01_trial_autopay_subscriptions.sql": [
        "billing_gateway_plans",
        "billing_subscriptions",
        "uq_billing_subscriptions_one_trial_per_user",
        "chk_billing_subscriptions_trial_coherent",
    ],
    "backend_app/migrations/rollback/083_bill_trial01_rollback.sql": ["force_rollback"],
    "algo22-terminal/src/lib/trialState.js": [
        "export function resolveTrialState",
        "export function trialOfferCopy",
    ],
    "tests/test_bill_trial01_trial_autopay.py": ["TestEveryColumnWrittenIsDeclared"],
    "algo22-terminal/tests/unit/lib/trialState.test.js": [
        "describes the trial only when it can also state the charge",
    ],
}
for _path, _expected in NEW_FILES.items():
    MARKERS.setdefault(_path, []).extend(_expected)


if __name__ == "__main__":
    code = run(STAGES, MARKERS)
    if code == 0:
        print(
            "\nNEXT: commit now -- that is what makes this durable. Then see this file's\n"
            "docstring for the four things deliberately outside it (legal terms, the Razorpay\n"
            "account switches, migration 083, and a test-mode run)."
        )
    sys.exit(code)
