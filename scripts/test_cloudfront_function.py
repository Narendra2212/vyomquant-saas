#!/usr/bin/env python3
"""Exercise a STAGED CloudFront function through the real AWS test-function API.

Local vitest proves the logic. This proves the artifact AWS actually holds, in the runtime
AWS actually runs it in -- the gap between "the code is right" and "the deployed thing is
right". Run it against DEVELOPMENT before publishing, and against LIVE after.

    python scripts/test_cloudfront_function.py [DEVELOPMENT|LIVE]
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile

NAME = "spa-rewrite"

#: Must match MARK_HEADER / MARK_VALUE in infra/cloudfront/spa-rewrite-v2.js and
#: infra/cloudfront/spa-404-status.js. The two functions share no module -- a CloudFront
#: Function cannot import -- so these strings are kept in step by assertion, not by reuse.
MARK_HEADER = "x-vq-notfound"
MARK_VALUE = "1"
NOT_FOUND_DOCUMENT = "/404.html"

#: uri -> expected resolution. A bare path means "request.uri ends up here"; `REDIRECT:<url>`
#: means a 301 to that absolute location.
CASES = [
    ("/", "/home/index.html"),
    ("/index.html", "/home/index.html"),
    ("/download", "/download/index.html"),
    ("/marketplace", "/marketplace/index.html"),
    ("/legal/terms", "/legal/terms/index.html"),
    ("/legal/privacy", "/legal/privacy/index.html"),
    # Application routes keep rendering client-side from the untouched shell.
    ("/app", "/index.html"),
    ("/app/dashboard", "/index.html"),
    ("/app/builder", "/index.html"),
    ("/signin", "/index.html"),
    # Blog stays on the shell while BLOG_PRERENDERED is false. blog/index.html is NOT in S3,
    # so any of these resolving to a document would be the 404 the guard exists to prevent.
    ("/blog", "/index.html"),
    ("/blog/", "/index.html"),
    ("/blog/nonexistent-slug", "/index.html"),
    ("/blog/category/nonexistent", "/index.html"),
    # Segment boundary: /bloggy is not the blog.
    ("/bloggy", "/404.html"),
    # Unknown navigation -> branded 404 (soft: status stays 200).
    ("/nonexistent-xyz", "/404.html"),
    ("/pricing", "/404.html"),
    # The error document itself, and real assets, pass through untouched.
    ("/404.html", "/404.html"),
    ("/robots.txt", "/robots.txt"),
    ("/sitemap.xml", "/sitemap.xml"),
    ("/release.json", "/release.json"),
    # A MISSING asset must NOT become HTML -- the browser would parse a document as a script.
    ("/assets/missing-chunk.js", "/assets/missing-chunk.js"),
    ("/assets/missing.css", "/assets/missing.css"),
    ("/missing-image.png", "/missing-image.png"),
    # Canonical redirects retire the reachable .html duplicates.
    ("/home/index.html", "REDIRECT:https://www.vyomquant.in/"),
    ("/download/index.html", "REDIRECT:https://www.vyomquant.in/download"),
    # Trailing slashes resolve to the same document as the bare path, shell included.
    ("/app/", "/index.html"),
    ("/download/", "/download/index.html"),
    # ENCODED PATHS. A percent-encoded traversal must never be decoded into a document, nor
    # admitted as a blog article. `/blog/...` still lands on the shell because it is under the
    # blog prefix -- the SPA answers for it -- while the others are unknown navigation and so
    # take the mark.
    ("/%2e%2e/etc/passwd", "/404.html"),
    ("/blog/%2e%2e%2fadmin", "/index.html"),
    ("/caf%C3%A9", "/404.html"),
    # QUERY STRINGS, as the optional third element. Routing is decided by PATH ALONE: a
    # tracking parameter must not divert a prerendered page to the shell, and a parameter on an
    # unknown route must not suppress the mark. These expectations were derived by running the
    # function source itself rather than guessed.
    ("/", "/home/index.html", "utm_source=x&utm_medium=y"),
    ("/app/builder", "/index.html", "ref=abc"),
    ("/blog", "/index.html", "page=2"),
    ("/nonexistent-xyz", "/404.html", "q=1"),
    # SEO-04: product pages render client-side from the shell. A malformed one is genuinely
    # not a page and correctly takes the branded 404.
    ("/features/backtesting", "/index.html"),
    ("/features/strategy-builder", "/index.html"),
    ("/integrations/exchanges", "/index.html"),
    ("/features/Bad_Slug", "/404.html"),
    ("/features/a/b", "/404.html"),
]


def aws(*args: str, attempts: int = 5) -> str:
    """Run an AWS CLI command, retrying CloudFront's transient internal errors.

    `TestFunction` returns `ServiceUnavailable: CloudFront encountered an internal error` often
    enough that a single attempt makes this harness flaky and the flakiness look like a routing
    failure. Retried with backoff so a red result means the function is wrong, not that the API
    had a moment.
    """
    import time

    last = ""
    for attempt in range(attempts):
        p = subprocess.run(["aws", *args], capture_output=True, text=True, shell=True)
        if p.returncode == 0:
            return p.stdout.strip()
        last = p.stderr[:600]
        if "ServiceUnavailable" not in last and "internal error" not in last:
            break
        time.sleep(2 * (attempt + 1))
    raise SystemExit(f"aws {' '.join(args)} failed after {attempts} attempt(s):\n{last}")


def main() -> int:
    stage = (sys.argv[1] if len(sys.argv) > 1 else "DEVELOPMENT").upper()
    etag = aws("cloudfront", "describe-function", "--name", NAME,
               "--stage", stage, "--query", "ETag", "--output", "text")
    print(f"stage={stage}  ETag={etag}\n")

    passed, failures = 0, []
    fd, path = tempfile.mkstemp(suffix=".json")
    os.close(fd)
    try:
        for case in CASES:
            # A case is (uri, expected) or (uri, expected, querystring). The third element
            # exists because routing must be decided by PATH ALONE: a tracking parameter on a
            # prerendered page must not divert it to the shell, and `?q=` on an unknown route
            # must not stop the 404 mark being set.
            uri, expected = case[0], case[1]
            query = case[2] if len(case) > 2 else ""
            querystring = {}
            for pair in filter(None, query.split("&")):
                key, _, value = pair.partition("=")
                querystring[key] = {"value": value}
            label = f"{uri}?{query}" if query else uri
            # THE FULL EVENT SHAPE IS REQUIRED. A minimal {version, request} payload makes
            # TestFunction answer `ServiceUnavailable: CloudFront encountered an internal
            # error` -- not a validation error naming the missing field, and it survives
            # retries, so it reads like an outage rather than a malformed request. `context`,
            # `viewer`, `querystring` and `cookies` are all needed.
            event = {
                "version": "1.0",
                "context": {
                    "distributionDomainName": "d7d88qs4jmch.cloudfront.net",
                    "distributionId": "EEOXECPHQ8SR0",
                    "eventType": "viewer-request",
                    "requestId": "test-request-id",
                },
                "viewer": {"ip": "198.51.100.11"},
                "request": {
                    "method": "GET",
                    "uri": uri,
                    "querystring": querystring,
                    "headers": {"host": {"value": "www.vyomquant.in"}},
                    "cookies": {},
                },
            }
            with open(path, "w", encoding="utf-8") as fh:
                json.dump(event, fh)

            raw = aws("cloudfront", "test-function", "--name", NAME, "--if-match", etag,
                      "--stage", stage, "--event-object", f"fileb://{path}", "--output", "json")
            result = json.loads(raw)["TestResult"]

            if result.get("FunctionErrorMessage"):
                failures.append(f"{label}: function error {result['FunctionErrorMessage']}")
                continue

            out = json.loads(result["FunctionOutput"])

            if expected.startswith("REDIRECT:"):
                want = expected.split(":", 1)[1]
                resp = out.get("response") or {}
                code = resp.get("statusCode")
                got = (resp.get("headers", {}).get("location", {}) or {}).get("value")
                if code == 301 and got == want:
                    passed += 1
                    print(f"  PASS  {label:<34} 301 -> {got}")
                else:
                    failures.append(f"{label}: expected 301 {want}, got {code} {got}")
            else:
                req = out.get("request") or {}
                got = req.get("uri")
                if got != expected:
                    failures.append(f"{label}: expected {expected}, got {got}")
                    continue

                # The mark that spa-404-status reads. Asserted here, against the real
                # runtime, because the local suite can only prove the source sets it -- it
                # cannot prove the runtime keeps a header added in viewer-request.
                #
                # Derived from the table rather than listed, so the rule itself is what gets
                # checked: the mark belongs on a request REWRITTEN to the error document, and
                # must be absent on a direct request to /404.html. If it leaked onto the
                # latter, the error page would 404 itself once the viewer-response function
                # is associated.
                want_mark = expected == NOT_FOUND_DOCUMENT and uri != NOT_FOUND_DOCUMENT
                got_mark = (req.get("headers", {}).get(MARK_HEADER, {}) or {}).get("value")

                if want_mark and got_mark != MARK_VALUE:
                    failures.append(
                        f"{label}: rewritten to {expected} but mark {MARK_HEADER} is "
                        f"{got_mark!r}, expected {MARK_VALUE!r} -- the 404 would stay soft"
                    )
                elif not want_mark and got_mark is not None:
                    failures.append(
                        f"{label}: carries mark {MARK_HEADER}={got_mark!r} but must not -- "
                        f"this would turn a working response into a 404"
                    )
                else:
                    passed += 1
                    note = f"  [{MARK_HEADER}={got_mark}]" if want_mark else ""
                    print(f"  PASS  {label:<34} -> {got}{note}")
    finally:
        os.unlink(path)

    print(f"\nstage {stage}: {passed} passed, {len(failures)} failed")
    if failures:
        print("FAILURES:")
        for f in failures:
            print("  -", f)
        return 1
    print(f"All {passed} CloudFront API cases passed against {stage}.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
