# CSP Report-Only — policy matrix, reporting, and rollout

**Status: prepared and reviewable. NOT deployed.** The enforced policy production
serves today is untouched. This document records what the report-only header
contains, why each origin is in it, where reports go, and the operator steps that
would attach it.

Measured 2026-12-14 against `https://app.vyomquant.in/`.

## The two policies, and why they coexist

| | Enforced | Report-Only |
|---|---|---|
| Delivered by | `<meta http-equiv>` in `algo22-terminal/index.html` | `Content-Security-Policy-Report-Only` response header |
| Declared in | `index.html` | `terraform/cloudfront.tf` → `custom_headers_config` |
| Live today | **yes**, 851 bytes, 10 directives | no |
| Blocks anything | yes | **no, by definition** |
| Can carry `frame-ancestors` | **no** — spec has browsers ignore it on meta | yes |
| Can report | **no** — same reason | yes |

**The enforcing header is deliberately NOT added.** Two enforced policies
*intersect* rather than merge: a CloudFront `Content-Security-Policy` header
alongside the meta tag would silently reduce the effective policy to whichever of
the two is narrower, per directive. That is how a CDN change breaks an
application. A report-only header is purely additive, so the meta tag keeps
enforcing exactly what it enforces today.

This also closes the gap INF-02 recorded: the meta policy has never been able to
express `frame-ancestors` (the actual clickjacking control) or report a single
violation, because the HTML spec has browsers ignore `frame-ancestors`, `sandbox`
and the reporting directives outside an HTTP header.

## Window 1 policy = enforced verbatim + header-only directives

Every origin is copied from the live enforced policy **without subtraction**.

| Directive | Window-1 report-only value | Relation to enforced |
|---|---|---|
| `default-src` | `'self'` | identical |
| `script-src` | `'self'` + sentry-cdn, googletagmanager, clarity.ms, checkout.razorpay.com | identical |
| `style-src` | `'self' 'unsafe-inline'` + fonts.googleapis.com | identical |
| `font-src` | `'self' data:` + fonts.gstatic.com | identical |
| `img-src` | `'self' data: blob:` + googletagmanager, `*.google-analytics.com`, `*.clarity.ms` | identical |
| `connect-src` | 15 sources — see below | identical |
| `frame-src` | checkout.razorpay.com, api.razorpay.com | identical |
| `object-src` | `'none'` | identical |
| `base-uri` | `'self'` | identical |
| `form-action` | `'self'` | identical |
| `frame-ancestors` | `'none'` | **added — header-only** |
| `upgrade-insecure-requests` | — | **added — header-only** |
| `report-to` | `csp-endpoint` | **added — header-only** |

`tests/unit/guards/csp-report-only.test.js` enforces the superset rule
mechanically, reading both policies from the files that produce them. It is
proven non-vacuous: deleting `https://www.googletagmanager.com` from the
report-only `connect-src` fails two tests naming that exact origin.

### Why window 1 changes no origins

Instrumenting and tightening at the same time makes the resulting report stream
uninterpretable — you cannot tell a finding caused by the application from one
caused by your own narrower policy. Window 1 validates three things and nothing
else: that the header is delivered, that the collector receives, and what
`frame-ancestors 'none'` would do.

This is a correction of an earlier revision of this work, which proposed a
hand-written 751-byte "canonical" policy. That policy **dropped three analytics
grants that production serves**:

| Grant | Enforced in production | Earlier proposal |
|---|---|---|
| `connect-src https://www.googletagmanager.com` | present | **removed** |
| `connect-src https://*.google-analytics.com` | present | narrowed to `www.google-analytics.com` |
| `img-src https://*.google-analytics.com` | present | **removed entirely** |

Enforced, that would have broken analytics. Report-only, it would have reported
Google Analytics as a violation on every page view. Both are now blocked by the
guard test.

## Analytics origins — retained, with the reason

| Origin | Directives | Why it stays |
|---|---|---|
| `https://www.googletagmanager.com` | `script-src`, `img-src`, `connect-src` | GTM loader; the live bundle references `googletagmanager`. GTM beacons to its own origin as well as to GA. |
| `https://*.google-analytics.com` | `img-src`, `connect-src` | GA transport. Wildcard, not `www`: GA4 sends to regional hosts (`region1.google-analytics.com`) as well as `www`. Narrowing this to `www` is the specific mistake the earlier proposal made. |
| `https://www.google-analytics.com` | covered by the wildcard above | Listed in the brief; the wildcard already includes it, so no separate entry is needed. |
| `https://*.clarity.ms` | `img-src`, `connect-src` | Microsoft Clarity. The live bundle references `clarity.ms`; `index.html` records that Clarity is desktop-only but keeps its grant in both policies. |
| `https://js.sentry-cdn.com`, `https://*.sentry.io` | `script-src`, `connect-src` | Sentry loader and ingest. Bundle references `sentry` three times. |

No analytics retirement experiment is in progress, so none of these is a
candidate for removal.

## Removal candidates — window 2, documented as intentional experiments

Neither is applied. Both are recorded here with the evidence so the decision is
reviewable rather than silent.

### `https://*.vyomquant.com` / `wss://*.vyomquant.com` — strong candidate

Measured against the live bundle `/assets/index-D_aJ0Ir-.js` (806,964 bytes):
`vyomquant.com` occurs **6 times, and all 6 are email addresses** —
`privacy@`, `grievance@`, `billing@`, `support@vyomquant.com` in the legal/consent
copy. Zero are network origins.

This is a `.com` grant on an estate that serves from `.in`. The app has no code
path that connects to it.

**Experiment:** remove both grants in window 2 and confirm zero
`connect-src`/`vyomquant.com` violations across a full window. Risk: low. If a
future marketing or redirect host is stood up on `.com`, this must be revisited —
which is the point of doing it as a measured window rather than a quiet edit.

### `https://*.supabase.co` / `wss://*.supabase.co` — candidate, conditional

`supabase.co` occurs **3 times in the live bundle, and all 3 are in hostname
VALIDATION code**, not connection targets:

```js
return e.push("*.supabase.co","*.supabase.in"), e.push("localhost","127.0.0.1","[::1]"), e
…
s = n.endsWith(".supabase.co"), o = (n === "vyomquant.in" || n.endsWith(".vyomquant.in"));
!s && !o && t.push(`VITE_SUPABASE_URL has invalid hostname: ${n}. Expected *.supabase.co or *.vyomquant.in`)
```

So the app *accepts* either a hosted Supabase on `*.supabase.co` **or** a
self-hosted one on `*.vyomquant.in`. The deployed configuration is the
self-hosted form: `app.vyomquant.in/auth/v1/health` answers as GoTrue v2.199.0 on
the app's own origin, and CloudFront has dedicated `/auth/v1/*`, `/rest/v1/*`,
`/storage/v1/*` and `/graphql/v1*` behaviours routing to the ALB.

**This corrects an earlier claim in this workstream** that the bundle contained no
`supabase.co` at all. It does; the occurrences are just not connection targets.

**Experiment:** removal is safe for the *current* configuration and would break a
future re-point to hosted Supabase. Condition it on confirming that
`VITE_SUPABASE_URL` is pinned to the self-hosted host in the deploy workflow, and
run it as its own window so the two candidates are not confounded.

## Reporting

### The collector is real

`POST /api/security/csp-report` →
`backend_app/routers/security.py::collect_csp_report`.

There was no report-collection endpoint anywhere in this repository and no Sentry
CSP ingest key on record, so one was built rather than invented. It is reachable
at `https://app.vyomquant.in/api/security/csp-report` through the `/api/*` cache
behaviour this distribution already has — same origin, so no CORS preflight is
needed from inside the policy being measured, and no new DNS or distribution.

Properties, each pinned by `tests/test_csp_report_collector.py` (7 tests):

- **Accepts both wire formats.** `application/csp-report` (legacy `report-uri`,
  dashed field names, one object under a `csp-report` key — Safari and older
  Chrome) and `application/reports+json` (Reporting API, camelCase, an *array* of
  envelopes — current Chrome and Edge). A collector wired for one loses every
  report from the other half of the fleet.
- **Always 204.** Reports are fire-and-forget: the browser does not read the
  status and does not retry. A 4xx would only add noise at both ends.
- **Bounded.** 16 KB body cap and a content-type allow-list, because this is a
  public unauthenticated write path. Rate-limited at 60/minute per source.
- **Unauthenticated, deliberately.** Reports carry no session. Requiring auth
  would collect only from signed-in traders and exclude the landing page — the
  surface most likely to break.
- **Nothing from a report is trusted.** Every field is attacker-controllable;
  values are logged as data, truncated, and never used to build a path or a
  further request.
- **Not in the OpenAPI document** (`include_in_schema=False`): it is a telemetry
  sink, not product API.

### Header pairing

`report-to csp-endpoint` is paired with the current `Reporting-Endpoints` header:

```
Reporting-Endpoints: csp-endpoint="https://app.vyomquant.in/api/security/csp-report"
```

The obsolete `Report-To` JSON header is **not** added. The guard test asserts that
the group named by `report-to` is actually defined by `Reporting-Endpoints` — a
`report-to` naming an undefined group is silently inert.

### Cross-browser coverage, stated honestly

| Engine | Mechanism | Window 1 |
|---|---|---|
| Chrome / Edge (current) | `Reporting-Endpoints` + `report-to` | **collected** |
| Firefox (current) | `report-to` support is partial; falls back to console | console only |
| Safari | supports neither; needs `report-uri` | **not collected** |

Safari is a known gap. Closing it means adding the deprecated `report-uri`
directive, which is a deliberate decision with its own trade-off and is not being
smuggled into window 1. Chrome and Edge are the majority of this estate's traffic
and are sufficient to validate the pipeline.

## Observation period — what to do with the reports

Reports land as `csp_violation` log lines:

```
csp_violation disposition=report directive=img-src blocked=https://… document=https://…
```

Categorise every distinct `directive` + `blocked` pair into exactly one of:

1. **Legitimate application dependency** → add the origin to *both* policies.
2. **Analytics** → expected; confirms the grants above are needed.
3. **Supabase** → informs the window-2 experiment.
4. **Browser extension** (`chrome-extension:`, `moz-extension:`, `safari-web-extension:`)
   → noise. Not fixable from the server and not a reason to widen anything.
5. **Third-party integration** → decide per integration.
6. **Unexpected source** → the finding worth having. Investigate before widening.
7. **Inline script/style** → `style-src` already carries `'unsafe-inline'`;
   anything reported against `script-src` as inline is a real finding.

`disposition` must read `report` on every line. A `disposition=enforce` means
something is being blocked by a policy that was supposed to be non-enforcing —
the one condition in this log worth paging on.

**Do not promote the candidate policy to enforcement until every category above
has been accounted for and explicitly reviewed.**

## Deployment — not done, and why

`terraform/cloudfront.tf` is the reviewed declarative source for this header, but
it **cannot** deploy it. `terraform/DO-NOT-APPLY.md` records that the
configuration does not describe the running estate: a measured plan is
**101 to add, 1 to change, 1 to destroy**, including a second CloudFront
distribution, a second ALB, nine ECS services, three NAT gateways, and — the
destructive one — a delete-and-recreate of `aws_security_group.alb`, which is
attached to the live load balancer.

There is also no response headers policy in the account at all: the live default
cache behaviour has no `ResponseHeadersPolicyId`, which is consistent with
production serving zero security headers.

So attaching this header is a separate, separately-authorised operator step:

1. Create a response headers policy from the values in `cloudfront.tf`
   (`aws cloudfront create-response-headers-policy`).
2. Attach it to **`DefaultCacheBehavior.ResponseHeadersPolicyId` only**. The nine
   API behaviours (`/graphql/v1*`, `/storage/v1/*`, `/rest/v1/*`, `/auth/v1/*`,
   `/ws/*`, `/api/*`, `/health*`, `/metrics*`, `/openapi.json`) must keep no RHP —
   the backend sends its own nonce-based CSP on those responses and a second
   policy there would collide with it.
3. Use a **freshly read** ETag from `get-distribution-config`. The ETag captured
   earlier in this workstream (`E3AEGXETSR30VB`) is a snapshot and must be
   re-read, not reused.
4. Verify on all three aliases, fresh and cached, plus `/api/health` to confirm
   the backend's own CSP is unchanged.

Rollback is removal of the `ResponseHeadersPolicyId` field — **the field is
omitted, not set to an empty string.**
