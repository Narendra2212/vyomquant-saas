# HSTS subdomain readiness — `vyomquant.in`

**Verdict: `includeSubDomains` NOT READY. `preload` NOT READY, and currently
ineligible.** Both are set to `false` in `terraform/cloudfront.tf`. This document
is the evidence and the conditions for changing that.

Measured 2026-12-14 against live DNS and live HTTPS.

## Why this needed an audit at all

`terraform/cloudfront.tf` declared:

```hcl
strict_transport_security {
  access_control_max_age_sec = 31536000
  include_subdomains         = true   # ← now false
  preload                    = true   # ← now false
}
```

These are not observation settings. `includeSubDomains` asserts HTTPS-only over
every name under the apex, including names that do not exist yet, and `preload`
asks browser vendors to bake that assertion into the binary — removal takes
months of release trains, and there is no per-subdomain opt-out.

## What production serves today

| Host | `Strict-Transport-Security` |
|---|---|
| `https://www.vyomquant.in/` | **absent** |
| `https://app.vyomquant.in/` | **absent** |

Every other security response header is absent too — `Content-Security-Policy`,
`X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`. The only CSP in
production is the `<meta>` tag in the document body.

So this Terraform block does not *preserve* an HSTS behaviour. Whatever it says
is what HSTS becomes on first apply, from nothing.

## Subdomain inventory

Every name under `vyomquant.in` referenced anywhere in this repository, plus the
apex, resolved live.

| Name | A record | CNAME | Serves browser traffic? | HTTPS | Verdict |
|---|---|---|---|---|---|
| `vyomquant.in` (apex) | `15.197.225.128`, `3.33.251.168` | — | redirect only | **TLS handshake FAILS** | **BLOCKER** |
| `www.vyomquant.in` | `99.86.30.47/.117/.118/.129` | `d7d88qs4jmch.cloudfront.net` | yes — canonical host | 200 | ready |
| `app.vyomquant.in` | `99.86.30.117/.118/.129/.47` | `d7d88qs4jmch.cloudfront.net` | yes — application | 200 | ready |
| `api.vyomquant.in` | **NXDOMAIN** | — | not yet | n/a | **risk if bound** |
| `supabase.vyomquant.in` | **NXDOMAIN** | — | not yet | n/a | **risk if bound** |
| `_dmarc.vyomquant.in` | — | — | no — TXT only | n/a | unaffected |
| `*._spfm.vyomquant.in` | **NXDOMAIN** as a bare name | — | no — SPF macro suffix | n/a | unaffected |
| `*._domainkey.vyomquant.in` | **NXDOMAIN** as a bare name | — | no — DKIM selector suffix | n/a | unaffected |

Mail infrastructure is Zoho: the apex `TXT` carries
`v=spf1 include:dc-8e814c8572._spfm.vyomquant.in ~all` plus a `zoho-verification`
record, and `_dmarc` carries `v=DMARC1; p=quarantine; adkim=r; aspf=r; rua=…`.
None of these are HTTP endpoints, so HSTS does not reach them — DNS-only names
are outside the scope of a browser policy. They are listed so the next reader
does not have to re-establish that.

## Finding 1 — the apex has no working HTTPS (blocks `preload`)

```
https://vyomquant.in/   →  TLS failure: "Could not create SSL/TLS secure channel"
http://vyomquant.in/    →  403 Forbidden
```

The apex resolves to `15.197.225.128` / `3.33.251.168`, which are **not** this
distribution. CloudFront distribution `EEOXECPHQ8SR0` does carry `vyomquant.in`
as an alias, and the ACM certificate
`arn:aws:acm:us-east-1:273709947018:certificate/0ccf9401-214d-4691-bf69-f4786c7db010`
already covers the apex as a SAN — but DNS does not point at it, so none of that
is reachable.

`src/seo/canonical.js` reaches the same conclusion from the SEO side and is why
the canonical host is `www` rather than the apex.

**Why this blocks preload specifically.** The HSTS preload submission
requirements are: serve a valid certificate on the apex; redirect HTTP to HTTPS
*on the same host*; serve the HSTS header from the HTTPS apex with
`includeSubDomains` and `preload`, max-age ≥ 31536000. This estate fails the
first and second outright. A submission would be rejected.

And the failure mode if it were somehow accepted is worse than rejection: a
preloaded apex means browsers refuse to try HTTP for `vyomquant.in` at all. The
host cannot complete TLS, so the apex would stop resolving to anything a browser
will load — permanently unreachable rather than merely redirect-dependent.

## Finding 2 — `includeSubDomains` would bind names that do not exist

`api.vyomquant.in` and `supabase.vyomquant.in` are both referenced in this
repository and both currently NXDOMAIN:

- `api.vyomquant.in` appears in the frontend's API-host allow-list.
- `supabase.vyomquant.in` appears in the Supabase URL validation path
  (`VITE_SUPABASE_URL` is permitted to be `*.supabase.co` **or** `*.vyomquant.in`).

Asserting HTTPS-only across the whole subtree in advance means the first time
either is stood up as an HTTP-only internal endpoint — a staging box, a health
probe, a migration shim — it is unreachable from every browser that has seen the
header, for up to a year, with no way to exempt that one name.

That is a tolerable cost once the subtree is known and all of it is HTTPS. It is
not tolerable while two of its names are unbuilt.

## What has to be true before either flag is enabled

Ordered. Do not skip to `preload`.

1. **Point the apex at the distribution.** It is already an alias and the
   certificate already covers it. This is a DNS change, not an infrastructure
   build, and it is the single item that unblocks everything else.
2. **Verify `https://vyomquant.in/` returns 200 or a same-host 301** and that
   `http://vyomquant.in/` redirects to `https://vyomquant.in/` — same host, not
   straight to `www`. Preload checks this specifically.
3. **Re-run this inventory.** Any name that has appeared since must be HTTPS or
   must be known not to serve browsers.
4. **Enable `include_subdomains` alone** and leave it for at least one full
   `max-age` window (one year as configured, or shorten `max-age` deliberately
   for the trial). This is the reversible step; `preload` is not.
5. **Only then** consider `preload`, and treat submission as a one-way door.

## Reproducing the measurements

```bash
dig +short vyomquant.in A
dig +short www.vyomquant.in CNAME
dig +short app.vyomquant.in CNAME
dig +short api.vyomquant.in A            # expect empty
dig +short supabase.vyomquant.in A       # expect empty
dig +short _dmarc.vyomquant.in TXT

curl -sS -o /dev/null -w '%{http_code}\n' https://vyomquant.in/   # expect TLS failure
curl -sS -o /dev/null -w '%{http_code}\n' http://vyomquant.in/
curl -sSI https://www.vyomquant.in/ | grep -i strict-transport    # expect no match
curl -sSI https://app.vyomquant.in/ | grep -i strict-transport    # expect no match
```
