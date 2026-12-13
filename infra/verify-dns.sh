#!/usr/bin/env bash
#
# infra/verify-dns.sh — assert every record vyomquant.in depends on still resolves.
#
# WHAT IT IS FOR
# --------------
# Moving DNS hosting for this domain to Route 53 means recreating EVERY record by hand
# before the nameservers change (infra/dns-apex-migration.md). The domain carries live Zoho
# inbound mail, a two-hop SPF chain, a Resend verification record, DMARC, and three ACM
# validation CNAMEs that the certificate's AUTOMATIC RENEWAL depends on. Dropping any of
# them fails silently: mail stops, or deliverability degrades, or the certificate quietly
# fails to renew months later.
#
# Run it against the NEW nameservers BEFORE cutover, while GoDaddy is still authoritative. A
# failure then costs nothing. The same failure afterwards is an outage.
#
#   ./infra/verify-dns.sh --server ns-1234.awsdns-56.org   # pre-cutover, against Route 53
#   ./infra/verify-dns.sh                                   # post-cutover, public resolvers
#   ./infra/verify-dns.sh --expect-apex-cloudfront          # after the apex ALIAS is live
#
# Exit code 0 only when every required record is present.

set -euo pipefail

DOMAIN="vyomquant.in"
SERVER=""
EXPECT_APEX_CLOUDFRONT=0

while [ $# -gt 0 ]; do
  case "$1" in
    --server) SERVER="$2"; shift 2 ;;
    --expect-apex-cloudfront) EXPECT_APEX_CLOUDFRONT=1; shift ;;
    -h|--help) sed -n '2,25p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

if ! command -v dig >/dev/null 2>&1; then
  echo "ERROR: dig is required (bind9-dnsutils / bind-utils)." >&2
  exit 2
fi

DIG_TARGET=""
[ -n "$SERVER" ] && DIG_TARGET="@$SERVER"

PASS=0
FAIL=0

# Query and strip quotes so TXT comparisons are not defeated by dig's formatting.
q() {
  # shellcheck disable=SC2086
  dig +short $DIG_TARGET "$2" "$1" 2>/dev/null | tr -d '"' | sed 's/[[:space:]]*$//'
}

ok()   { PASS=$((PASS+1)); printf '  ok    %s\n' "$1"; }
bad()  { FAIL=$((FAIL+1)); printf '  FAIL  %s\n       %s\n' "$1" "$2"; }

# Require that querying NAME for TYPE yields something containing NEEDLE.
require() {
  local name="$1" type="$2" needle="$3" label="$4"
  local got
  got="$(q "$name" "$type")"
  if [ -z "$got" ]; then
    bad "$label" "no $type record returned for $name"
  elif printf '%s' "$got" | grep -qF -- "$needle"; then
    ok "$label"
  else
    bad "$label" "expected to contain '$needle', got: $(printf '%s' "$got" | tr '\n' ' ')"
  fi
}

echo "============================================================"
echo "DNS verification for $DOMAIN"
echo "resolver: ${SERVER:-system/public}"
echo "============================================================"

echo
echo "Nameservers"
require "$DOMAIN" NS "domaincontrol.com" "NS delegation present (GoDaddy, pre-cutover)" || true

echo
echo "Mail — inbound (Zoho). Losing these stops all mail to the domain."
require "$DOMAIN" MX "mx.zoho.in"  "MX 10  mx.zoho.in"
require "$DOMAIN" MX "mx2.zoho.in" "MX 20  mx2.zoho.in"
require "$DOMAIN" MX "mx3.zoho.in" "MX 50  mx3.zoho.in"

echo
echo "Mail — authentication. The SPF chain is TWO hops; both must resolve."
require "$DOMAIN" TXT "v=spf1 include:dc-8e814c8572._spfm.$DOMAIN" "SPF apex record"
require "dc-8e814c8572._spfm.$DOMAIN" TXT "include:zohomail.in" "SPF second hop (_spfm)"
require "_dmarc.$DOMAIN" TXT "v=DMARC1" "DMARC policy"

echo
echo "Mail — provider verification. Resend sends this product's auth email."
require "$DOMAIN" TXT "zoho-verification=zb13743596" "Zoho domain verification"
require "$DOMAIN" TXT "resend-domain-verification=64517a7950b27c7d5c5dd7308c80ed3c" "Resend verification"

echo
echo "ACM validation — required for AUTOMATIC certificate renewal (expires 2027-03-29)."
require "_fa0b6d09ecad89aef8f7e61d5beac5f2.$DOMAIN" CNAME \
  "acm-validations.aws" "ACM validation: apex"
require "_c42d237832b9493995bb0c0f66ecf931.www.$DOMAIN" CNAME \
  "acm-validations.aws" "ACM validation: www"
require "_f6f16b472416430e68c3887c709e6b4b.app.$DOMAIN" CNAME \
  "acm-validations.aws" "ACM validation: app"

echo
echo "Application hosts"
require "www.$DOMAIN" CNAME "d7d88qs4jmch.cloudfront.net" "www -> CloudFront"
require "app.$DOMAIN" CNAME "d7d88qs4jmch.cloudfront.net" "app -> CloudFront"

echo
echo "Apex"
if [ "$EXPECT_APEX_CLOUDFRONT" -eq 1 ]; then
  # After the ALIAS lands the apex answers with CloudFront edge addresses, which are not a
  # fixed list -- so assert that it is NOT the GoDaddy forwarding pair rather than matching
  # an address set that changes.
  apex_a="$(q "$DOMAIN" A)"
  if [ -z "$apex_a" ]; then
    bad "apex A resolves" "no A record returned"
  elif printf '%s' "$apex_a" | grep -qE '^(15\.197\.|3\.33\.)'; then
    bad "apex points at CloudFront" "still on GoDaddy forwarding: $(printf '%s' "$apex_a" | tr '\n' ' ')"
  else
    ok "apex points away from GoDaddy forwarding ($(printf '%s' "$apex_a" | tr '\n' ' '))"
  fi
  if [ -n "$(q "$DOMAIN" AAAA)" ]; then
    ok "apex AAAA present (CloudFront is IPv6-enabled)"
  else
    bad "apex AAAA present" "no AAAA record; the ALIAS pair is incomplete"
  fi
else
  apex_a="$(q "$DOMAIN" A)"
  if printf '%s' "$apex_a" | grep -qE '^(15\.197\.|3\.33\.)'; then
    ok "apex still on GoDaddy forwarding (expected pre-migration)"
  else
    printf '  note  apex A is %s (not the GoDaddy forwarding pair)\n' \
      "$(printf '%s' "$apex_a" | tr '\n' ' ')"
  fi
fi

echo
echo "============================================================"
printf '%d passed, %d failed\n' "$PASS" "$FAIL"
echo "============================================================"

if [ "$FAIL" -gt 0 ]; then
  cat <<'EOF'

FAILED. Do not change nameservers while any check above is failing.

If this ran with --server against a new Route 53 zone, the missing records have not been
recreated there yet. Add them, re-run, and only cut over once this is clean. See
infra/dns-apex-migration.md for the full record inventory and the rollback plan.

Reminder: this script checks the records that were DISCOVERABLE by direct query. GoDaddy
refuses AXFR, so DKIM selectors in particular could not be enumerated. Export the zone from
the GoDaddy console and reconcile before migrating.
EOF
  exit 1
fi

echo
echo "OK. Every required record resolves."
exit 0
