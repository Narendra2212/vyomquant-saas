# Apex DNS migration runbook — `vyomquant.in`

**Status: PREPARED, NOT EXECUTED.** No DNS record was created, changed or deleted, and no
nameserver was touched. Everything below was read back from the authoritative nameserver
`ns53.domaincontrol.com` and from AWS on 2026-12-13.

## Why this is wanted

`https://vyomquant.in` fails its TLS handshake. Not for want of a certificate — see
`docs/canonical-domain.md`. CloudFront `EEOXECPHQ8SR0` already lists `vyomquant.in` as an
alias and its certificate already covers it (ISSUED, valid to 2027-03-29). The apex simply
resolves somewhere else.

## STOP — this is not an additive change

**There is no public Route 53 hosted zone for `vyomquant.in`.** Verified:

```
aws route53 list-hosted-zones
```

returns exactly one zone, `vyomquant.internal.` — a **private** zone created by AWS Cloud
Map for service discovery (`ns-bgyjwgzvljjyfisz`), unrelated to the public domain.

So pointing the apex at CloudFront is not "add two records". GoDaddy cannot put a CNAME or
ALIAS on an apex — a DNS protocol restriction with no GoDaddy workaround — so the only way
to serve the apex from CloudFront is to **move DNS hosting to Route 53**, which means
**every existing record has to be recreated before the nameservers change**.

**And this domain carries live production email.** Missing one record silently breaks
inbound mail, outbound deliverability, or certificate renewal.

## Records that MUST be preserved

Read from `ns53.domaincontrol.com`. **Not a complete zone dump** — GoDaddy refuses AXFR, so
this is every record discoverable by direct query. **Before any migration, export the full
zone from the GoDaddy DNS console and reconcile it against this table.** A record that
exists but was not queried for here would be silently dropped.

### Mail — Zoho (inbound)

| Type | Name | Value | Priority |
| :--- | :--- | :--- | :--- |
| MX | `@` | `mx.zoho.in` | 10 |
| MX | `@` | `mx2.zoho.in` | 20 |
| MX | `@` | `mx3.zoho.in` | 50 |

**Losing these stops all inbound email to the domain.**

### Mail — authentication and verification

| Type | Name | Value |
| :--- | :--- | :--- |
| TXT | `@` | `v=spf1 include:dc-8e814c8572._spfm.vyomquant.in ~all` |
| TXT | `dc-8e814c8572._spfm` | `v=spf1 include:zohomail.in ~all` |
| TXT | `@` | `zoho-verification=zb13743596.zmverify.zoho.in` |
| TXT | `@` | `resend-domain-verification=64517a7950b27c7d5c5dd7308c80ed3c` |
| TXT | `_dmarc` | `v=DMARC1; p=quarantine; adkim=r; aspf=r; rua=mailto:dmarc_rua@onsecureserver.net;` |

Two things worth noticing:

- **The SPF record is a two-hop chain.** `@` includes `dc-8e814c8572._spfm.vyomquant.in`,
  which is itself a TXT record in this zone that includes `zohomail.in`. That is GoDaddy's
  SPF-merge feature. **Recreating only the apex TXT would leave SPF pointing at a name that
  no longer resolves, which fails open to `~all` and tanks deliverability.** Both records
  move together, or SPF is rewritten as a single `v=spf1 include:zohomail.in ~all`.
- **`resend-domain-verification`** means Resend sends transactional mail for this domain.
  This product sends password-reset and auth email; breaking it breaks account recovery.
  Resend DKIM records were not discoverable by guessing selectors — **get them from the
  Resend dashboard before migrating.**

> **DKIM was not fully enumerated.** `zoho._domainkey.vyomquant.in` does not exist, so Zoho
> is either using a different selector or DKIM is not configured. Selectors cannot be
> discovered without a zone export. This is the single largest gap in this inventory and is
> the reason the GoDaddy export is mandatory rather than advisory.

### ACM certificate validation — required for renewal

| Type | Name | Value |
| :--- | :--- | :--- |
| CNAME | `_fa0b6d09ecad89aef8f7e61d5beac5f2` | `_f52fee537526fd84731d39e04bae5f5c.jkddzztszm.acm-validations.aws.` |
| CNAME | `_c42d237832b9493995bb0c0f66ecf931.www` | `_1df24a3f5d90c5978602234b96309ce1.jkddzztszm.acm-validations.aws.` |
| CNAME | `_f6f16b472416430e68c3887c709e6b4b.app` | `_54eaec94b20eda339305f1f1c3cb4323.wzccmgtwzk.acm-validations.aws.` |

ACM re-checks these for **automatic renewal**. Drop them and the certificate fails to renew
in March 2027 — a silent failure that surfaces as a site-wide TLS outage months later.
Verified present: the apex one resolves today.

### Application hosts

| Type | Name | Value |
| :--- | :--- | :--- |
| CNAME | `www` | `d7d88qs4jmch.cloudfront.net` |
| CNAME | `app` | `d7d88qs4jmch.cloudfront.net` |
| A | `@` | `15.197.225.128` — GoDaddy forwarding |
| A | `@` | `3.33.251.168` — GoDaddy forwarding |
| NS | `@` | `ns53.domaincontrol.com`, `ns54.domaincontrol.com` |

`api.vyomquant.in` does not exist. That matches the Option A topology in `dns.md`: the API
is reached same-origin through CloudFront's `/api/*` behaviour, not a separate hostname.

## Proposed change

Only the two apex A records are replaced; the two ALIAS records below are what make the
apex serve from CloudFront.

| Action | Type | Name | Value |
| :--- | :--- | :--- | :--- |
| **CREATE** | A (ALIAS) | `vyomquant.in` | `d7d88qs4jmch.cloudfront.net`, hosted zone `Z2FDTNDATAQYW2`, evaluate-target-health `false` |
| **CREATE** | AAAA (ALIAS) | `vyomquant.in` | same target (`IsIPV6Enabled: true` on the distribution) |
| **DELETE** | A | `vyomquant.in` | `15.197.225.128` (GoDaddy forwarding) |
| **DELETE** | A | `vyomquant.in` | `3.33.251.168` (GoDaddy forwarding) |
| **CHANGE** | NS | `vyomquant.in` | GoDaddy → the four Route 53 NS values from the new zone |

`Z2FDTNDATAQYW2` is the AWS-published global constant for CloudFront ALIAS targets, not a
zone in this account.

### Change batch, once the zone exists

```bash
HOSTED_ZONE_ID=<the new public zone id>
cat > apex-alias.json <<'JSON'
{
  "Comment": "Point the apex at CloudFront EEOXECPHQ8SR0 (SEO-03)",
  "Changes": [
    { "Action": "CREATE", "ResourceRecordSet": {
        "Name": "vyomquant.in.", "Type": "A",
        "AliasTarget": { "HostedZoneId": "Z2FDTNDATAQYW2",
          "DNSName": "d7d88qs4jmch.cloudfront.net.", "EvaluateTargetHealth": false } } },
    { "Action": "CREATE", "ResourceRecordSet": {
        "Name": "vyomquant.in.", "Type": "AAAA",
        "AliasTarget": { "HostedZoneId": "Z2FDTNDATAQYW2",
          "DNSName": "d7d88qs4jmch.cloudfront.net.", "EvaluateTargetHealth": false } } }
  ]
}
JSON
aws route53 change-resource-record-sets \
  --hosted-zone-id "$HOSTED_ZONE_ID" --change-batch file://apex-alias.json
```

## Execution order

The nameserver change is the irreversible-feeling step, so everything else happens first and
is verified while GoDaddy is still authoritative.

1. **Export the full zone from the GoDaddy console.** Reconcile against the tables above.
   Do not proceed on this document alone.
2. **Collect Resend's DKIM records** from the Resend dashboard, and Zoho's DKIM selector
   from the Zoho console.
3. **Create the public hosted zone** (`aws route53 create-hosted-zone --name vyomquant.in`).
   Creating it changes nothing: GoDaddy is still authoritative until the NS records move.
4. **Recreate every record** from steps 1–2 in the new zone, plus the apex ALIAS pair.
5. **Verify against the new nameservers directly, before cutover** — this is what
   `infra/verify-dns.sh` is for:
   ```bash
   ./infra/verify-dns.sh --server <one of the new Route 53 NS>
   ```
   Every check must pass while GoDaddy is still live. A failure here costs nothing; the same
   failure after cutover is an outage.
6. **Lower TTLs at GoDaddy to 600 s** and wait for the old TTL to expire. Shrinks the
   rollback window from hours to minutes.
7. **Change the nameservers at GoDaddy** to the four Route 53 values.
8. **Verify through public resolvers** (`./infra/verify-dns.sh` with no `--server`), then
   confirm `https://vyomquant.in/` returns 200 or the intended 301.
9. **Only then** consider `REDIRECT_APEX = true` in `infra/cloudfront/spa-rewrite-v2.js`.
   Enabling it before this point builds a loop against GoDaddy's own forward.
10. **Leave the ACM validation CNAMEs in place forever.** They are renewal infrastructure.

## Rollback

| Step reached | Rollback | Recovery time |
| :--- | :--- | :--- |
| Zone created, records added, NS not changed | Delete the hosted zone. Nothing was ever authoritative. | instant, zero impact |
| NS changed, problem found | Restore `ns53`/`ns54.domaincontrol.com` at GoDaddy. The GoDaddy zone is **not deleted** by a nameserver change and comes back intact. | one NS TTL, typically 1–48 h |
| Apex ALIAS wrong, NS already moved | Delete the A/AAAA ALIAS pair and re-add the two GoDaddy forwarding A records in Route 53. | 600 s if TTLs were lowered in step 6 |
| `REDIRECT_APEX` loop | Set it back to `false`, republish, invalidate. | ~5 min |

**The slow rollback is the nameserver one**, which is why steps 5 and 6 exist. Verify
against Route 53 directly and shorten TTLs before cutting over, and the irreversible step
becomes the only one you have not already tested.

**Do not delete the GoDaddy zone** after cutover. It is the rollback.

## What this does not change

- **Email keeps flowing through Zoho and Resend** provided steps 1–2 are done. Nothing about
  the mail providers changes; only who answers DNS queries for the domain.
- **`www` and `app` keep working throughout.** They are CNAMEs to the distribution before
  and after.
- **The certificate is untouched.** Already issued, already covers all three names.
- **No CloudFront change is required** for the apex to start working — the alias is already
  configured. This is DNS only.
