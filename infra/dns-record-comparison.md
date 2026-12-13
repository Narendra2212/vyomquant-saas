# DNS record comparison template — `vyomquant.in`

**Purpose:** reconcile the GoDaddy zone export against what will exist in Route 53, record by
record, **before** any nameserver change. Fill the middle column from the export; the left
column is what was independently verified by direct query on 2026-12-13.

**Nothing here has been changed.** No record created, modified or deleted. No nameserver
touched. The export is not yet available, which is why this is a template with explicit
gaps rather than a completed reconciliation.

## How to produce the export

GoDaddy → Domain Portfolio → `vyomquant.in` → DNS → **Export Zone File**. That produces a
BIND-format file containing *every* record, including the ones no amount of guessing can
discover. Nothing below should be considered complete until it is reconciled against that
file.

## Verification status legend

| Mark | Meaning |
| :--- | :--- |
| **V** | Verified live by direct query against `ns53.domaincontrol.com` |
| **D** | Derived from an AWS API (authoritative for that value) |
| **U** | **Unverifiable without the export** — may or may not exist |

---

## A / AAAA

| Status | Name | Type | Current value | In export? | Route 53 target | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **V** | `@` | A | `15.197.225.128` | ☐ | **DELETE** | GoDaddy forwarding |
| **V** | `@` | A | `3.33.251.168` | ☐ | **DELETE** | GoDaddy forwarding |
| **V** | `@` | AAAA | *(none)* | ☐ | **CREATE** ALIAS | → `d7d88qs4jmch.cloudfront.net`, zone `Z2FDTNDATAQYW2` |
| — | `@` | A | *(none)* | ☐ | **CREATE** ALIAS | same target |
| **U** | *other A/AAAA* | | ? | ☐ | preserve | **Check the export.** Any host record not listed here is invisible to a direct query. |

## CNAME

| Status | Name | Current value | In export? | Action |
| :--- | :--- | :--- | :--- | :--- |
| **V** | `www` | `d7d88qs4jmch.cloudfront.net` | ☐ | preserve (or convert to ALIAS) |
| **V** | `app` | `d7d88qs4jmch.cloudfront.net` | ☐ | preserve (or convert to ALIAS) |
| **V** | `api` | *does not exist* | ☐ | none — Option A topology, API is same-origin via `/api/*` |
| **U** | *other subdomains* | ? | ☐ | **Check the export.** |

## MX — Zoho inbound. Losing any of these stops mail.

| Status | Name | Priority | Value | In export? |
| :--- | :--- | :--- | :--- | :--- |
| **V** | `@` | 10 | `mx.zoho.in` | ☐ |
| **V** | `@` | 20 | `mx2.zoho.in` | ☐ |
| **V** | `@` | 50 | `mx3.zoho.in` | ☐ |

## TXT — SPF

**Two hops. Both records are in this zone and both must move together.**

| Status | Name | Value | In export? |
| :--- | :--- | :--- | :--- |
| **V** | `@` | `v=spf1 include:dc-8e814c8572._spfm.vyomquant.in ~all` | ☐ |
| **V** | `dc-8e814c8572._spfm` | `v=spf1 include:zohomail.in ~all` | ☐ |

Recreating only the apex record leaves SPF pointing at a name that no longer resolves. SPF
then evaluates to `permerror`/`none` rather than failing loudly, so outbound mail degrades
quietly. The alternative is to collapse both into a single `v=spf1 include:zohomail.in ~all`
at the apex — **only if** nothing else relies on the `_spfm` chain, which the export will
show.

## TXT — DMARC

| Status | Name | Value | In export? |
| :--- | :--- | :--- | :--- |
| **V** | `_dmarc` | `v=DMARC1; p=quarantine; adkim=r; aspf=r; rua=mailto:dmarc_rua@onsecureserver.net;` | ☐ |

Note the `rua` points at `onsecureserver.net`, a GoDaddy-operated aggregate-report address.
Worth deciding whether reports should keep going there after the migration.

## DKIM — **NOT ENUMERABLE. DO NOT GUESS.**

| Status | Name | Value | In export? |
| :--- | :--- | :--- | :--- |
| **U** | Zoho selector | **unknown** | ☐ |
| **U** | Resend selector(s) | **unknown** | ☐ |

`zoho._domainkey.vyomquant.in` returns **NXDOMAIN**, so Zoho is either using a non-default
selector or DKIM is not configured for it. A DKIM selector cannot be discovered by query —
there is no way to enumerate names under `_domainkey` without a zone transfer, and GoDaddy
refuses AXFR.

**No selector is invented in this document.** Get them from:

- **Zoho Mail** → Admin Console → Domains → `vyomquant.in` → Email Configuration → DKIM
- **Resend** → Domains → `vyomquant.in` → DNS records

A missing DKIM record does not bounce mail. It silently drops the signature, DMARC
alignment fails, and `p=quarantine` then sends legitimate mail to spam — including password
resets. That is the worst failure mode in this table because it is invisible from the
sending side.

## TXT — provider verification

| Status | Name | Value | In export? | Consequence if lost |
| :--- | :--- | :--- | :--- | :--- |
| **V** | `@` | `zoho-verification=zb13743596.zmverify.zoho.in` | ☐ | Zoho may un-verify the domain |
| **V** | `@` | `resend-domain-verification=64517a7950b27c7d5c5dd7308c80ed3c` | ☐ | Resend stops sending — **breaks account recovery** |

## ACM certificate validation — required for automatic renewal

Values from `aws acm describe-certificate` (**D** — authoritative). Certificate
`0ccf9401-214d-4691-bf69-f4786c7db010`, expires **2027-03-29**.

| Status | Name | Value | In export? |
| :--- | :--- | :--- | :--- |
| **D/V** | `_fa0b6d09ecad89aef8f7e61d5beac5f2` | `_f52fee537526fd84731d39e04bae5f5c.jkddzztszm.acm-validations.aws.` | ☐ |
| **D** | `_c42d237832b9493995bb0c0f66ecf931.www` | `_1df24a3f5d90c5978602234b96309ce1.jkddzztszm.acm-validations.aws.` | ☐ |
| **D** | `_f6f16b472416430e68c3887c709e6b4b.app` | `_54eaec94b20eda339305f1f1c3cb4323.wzccmgtwzk.acm-validations.aws.` | ☐ |

The apex record was confirmed resolving by direct query; the other two were read from ACM
and not individually re-queried.

**Leave these in place permanently.** ACM re-checks them at renewal. Losing them produces a
TLS outage months later, long after anyone connects it to a DNS migration.

## NS / SOA

| Status | Name | Current | Action |
| :--- | :--- | :--- | :--- |
| **V** | `@` | `ns53.domaincontrol.com`, `ns54.domaincontrol.com` | **CHANGE LAST**, after every row above is ticked and `infra/verify-dns.sh --server <new NS>` is clean |
| — | SOA | registrar-managed | Route 53 creates its own |

## Sign-off gate

Do not change nameservers until all of the following are true:

- [ ] GoDaddy zone export obtained and attached to this document
- [ ] Every row above has its **In export?** box ticked or is explicitly marked *not present*
- [ ] Zoho DKIM selector obtained from the Zoho console and added to Route 53
- [ ] Resend DKIM records obtained from the Resend dashboard and added to Route 53
- [ ] Any record in the export **not** listed above has been triaged and recreated
- [ ] `./infra/verify-dns.sh --server <new Route 53 NS>` passes **before** cutover
- [ ] TTLs lowered to 600 s at GoDaddy and the old TTL has expired
- [ ] A rollback owner is identified and available (see `infra/dns-apex-migration.md`)

The nameserver change is the only step in this migration that cannot be undone in minutes.
Every item above exists to make it the one step that has already been tested.
