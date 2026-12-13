# Canonical domain: why `www.vyomquant.in`

**Status:** current. **Measured:** 2026-12-12 against live production.

The canonical host for the public website is:

```
https://www.vyomquant.in
```

This is recorded in one place in code, `algo22-terminal/src/seo/canonical.js`, as
`CANONICAL_ORIGIN`. Everything else — the `<link rel="canonical">`, `og:url`,
`twitter:url`, the JSON-LD `url`, `public/sitemap.xml` and the `Sitemap:` line in
`public/robots.txt` — derives from or is checked against that constant.

## Why `www` and not the apex

Not a preference. The apex **cannot serve the site over HTTPS at all.**

| URL | Measured result |
| :--- | :--- |
| `https://www.vyomquant.in/` | **200 OK** — CloudFront → S3 (`Server: AmazonS3`, `Via: … cloudfront.net`) |
| `https://app.vyomquant.in/` | **200 OK** — byte-identical bundle, matching `ETag "dfe01292c5f24ee6d5e6a3fb97424176"` |
| `http://vyomquant.in/` | **301** → `https://www.vyomquant.in` (GoDaddy forwarding, `Server: ip-100-74-…eu-west-2.compute.internal`) |
| `https://vyomquant.in/` | **TLS handshake fails** — `SEC_E_ILLEGAL_MESSAGE`, fatal TLS alert |

> **CORRECTION (2026-12-13).** An earlier revision of this document attributed the apex TLS
> failure to a missing certificate. That was wrong, and the real cause is both narrower and
> easier to fix. Read back from the live AWS account (`273709947018`):
>
> | Fact | Value |
> | :--- | :--- |
> | Distribution aliases | `www.vyomquant.in`, `app.vyomquant.in`, **`vyomquant.in`** |
> | Viewer certificate | `arn:aws:acm:us-east-1:273709947018:certificate/0ccf9401-214d-4691-bf69-f4786c7db010` |
> | Certificate domain | `vyomquant.in` (primary) |
> | SANs | `vyomquant.in`, `www.vyomquant.in`, `app.vyomquant.in` |
> | Status | **ISSUED**, valid to 2027-03-29, validation SUCCESS on all three names |
>
> So CloudFront is **already configured and already certified** to serve the apex over
> HTTPS. The only thing missing is DNS: `vyomquant.in` resolves to GoDaddy's forwarding
> IPs instead of the distribution, so a browser never reaches the certificate that would
> have answered for it. The apex TLS fix is therefore a **DNS change only** — no
> certificate request, no CloudFront change, no new validation records. See
> [Migrating to an apex canonical later](#migrating-to-an-apex-canonical-later).

DNS, resolved through `8.8.8.8`:

| Name | Answer |
| :--- | :--- |
| `vyomquant.in` | `15.197.225.128`, `3.33.251.168` — GoDaddy forwarding IPs, **not** CloudFront |
| `www.vyomquant.in` | CNAME → `d7d88qs4jmch.cloudfront.net` |
| `app.vyomquant.in` | CNAME → `d7d88qs4jmch.cloudfront.net` |

So the apex is a registrar-level forwarding record that answers only on port 80. Production
implemented **Option A, path A2** from `infra/dns.md`: `www` and `app` are CloudFront
aliases and the apex is a 301 to `www`.

### The defect this caused

Before this change, every SEO reference named `https://vyomquant.in`:

- `index.html`'s `canonical`, `og:url` and `twitter:url`
- all nine `<loc>` entries in `sitemap.xml`
- the `Sitemap:` line in `robots.txt`

Each of those pointed a crawler at a URL whose TLS handshake fails. A canonical naming an
unfetchable address is worse than no canonical: it is a positive instruction to index an
address that does not answer.

### The second, larger defect

`index.html` is one static document and CloudFront serves it for **every** path (the SPA
rewrite). Its single `<link rel="canonical" href="https://vyomquant.in/">` was therefore
the canonical for `/download`, `/marketplace` and all four `/legal/*` documents as well —
so eight public pages declared themselves duplicates of the homepage and asked to be
dropped from the index. `document.title` was never assigned anywhere in `src/` either, so
all nine shared one title.

`algo22-terminal/src/seo/RouteMetadata.jsx` now rewrites the canonical, `og:url`,
`twitter:url`, title and description on each navigation, from the table in `canonical.js`.

## Known limitation: client-side canonicals

This is a client-rendered SPA with no SSR and no prerender step. The per-route canonical
exists only after the bundle has executed.

- **Googlebot** renders JavaScript and reads the post-render DOM, so it sees the correct
  per-page canonical.
- **A non-rendering crawler** (many social scrapers, some SEO tools, Bing in some modes)
  sees `index.html`'s build-time defaults, which are the **homepage's** values.

That is strictly better than the previous state, where even a rendering crawler was told
every page duplicated `/`. It is not equivalent to server-rendered tags.

**Prerendering the seven sitemap routes is the real fix** and is separate work. It would
mean a build step emitting a static HTML file per public route with that route's head
already populated, plus a CloudFront routing change so those paths serve their own file
rather than the SPA shell. Nothing in this change delivers that.

## Subdomain behaviour

`www.vyomquant.in` and `app.vyomquant.in` are aliases on the **same** CloudFront
distribution serving the **same** S3 bundle — confirmed by the matching ETag above. Both
hostnames therefore expose the entire public site, and `app.vyomquant.in/robots.txt` is the
same file, with the same `Allow: /`.

This means the public pages are reachable at two hostnames and would otherwise compete as
duplicates. The self-referencing canonicals now emitted on `www` are what consolidates
them: a page loaded on `app` still names its `www` URL as canonical.

A per-host `robots.txt` on `app` would be the stronger instrument, but it needs a
CloudFront Function or a second origin, which is an infrastructure change and out of scope
here. Not doing it is a deliberate choice, not an oversight.

## Sitemap configuration

`algo22-terminal/public/sitemap.xml` is a static file that Vite copies verbatim into
`dist/`. It is generated from, and tested against, `SITEMAP_PAGES` in `canonical.js`.

**Seven URLs**, all on `https://www.vyomquant.in`:

| Path | changefreq | priority |
| :--- | :--- | :--- |
| `/` | weekly | 1.0 |
| `/download` | monthly | 0.8 |
| `/marketplace` | daily | 0.8 |
| `/legal/terms` | yearly | 0.3 |
| `/legal/privacy` | yearly | 0.3 |
| `/legal/risk` | yearly | 0.3 |
| `/legal/refund` | yearly | 0.3 |

Deliberately **excluded**:

- `/signin` and `/signup` — authentication forms. They were in the sitemap before this
  change. They stay crawlable in `robots.txt` and now carry correct self-referencing
  canonicals; they are simply no longer advertised as pages worth ranking. A `Disallow`
  would be the wrong tool, because it would also stop a crawler reading those canonicals.
- `/app/*` — the authenticated application, including per-user `/app/strategies/:id` pages.
- `/admin/*`, `/api/*` (CloudFront proxies these to the ALB on this origin),
  `/reset-password`, `/2fa`, `/wizard`.

No `<lastmod>`. It would need hand-maintaining on every content edit, and a stale `lastmod`
is a worse signal than an absent one.

**No `--` anywhere in the XML comments.** XML forbids a double hyphen inside a comment, and
an early draft of that file used one as a dash, which made the whole document unparseable.
Google rejects a malformed sitemap outright, so the damage would have been total rather
than cosmetic. Both the unit test and the validation script now check for it.

## Canonical URL policy

1. One source of truth: `CANONICAL_ORIGIN` in `algo22-terminal/src/seo/canonical.js`.
2. Every canonical is **absolute**, **HTTPS**, and on the canonical host.
3. Every public page canonicalises to **itself**, never to the homepage.
4. A trailing slash is normalised away, so `/download/` and `/download` yield one canonical.
5. `/legal` resolves to `/legal/terms`, the document its redirect lands on.
6. A private route or an unknown path emits **no** canonical at all. It is not
   canonicalised to `/` — declaring a dashboard or a 404 to be a duplicate of the landing
   page is the original defect in a quieter form.
7. Private areas additionally carry `noindex, nofollow`, applied only on an affirmative
   prefix match on a segment boundary, so a future `/application` route cannot inherit
   `/app`'s rule.

## Enforcement

- `algo22-terminal/tests/unit/seoCanonical.test.jsx` — 36 cases over the source: host
  consistency, sitemap validity and contents, robots rules, canonical uniqueness and
  self-reference, private-route classification, and the tags actually written to the
  document head.
- `algo22-terminal/scripts/validate-seo.mjs` (`npm run validate:seo`) — the release gate.
  Reads `dist/` as well as the sources, so it checks the bytes that will be served. Exits
  non-zero on critical findings only. Wired into `01 PR Check` as the last step of the
  **Frontend Build & Unit Tests** job.

## Migrating to an apex canonical later

If the bare domain is wanted as canonical, all of the following are required. **Do not
change DNS or CloudFront aliases without explicit approval**; none of it is done here.

**Steps 1 and 2 of an earlier revision are already done.** The distribution already lists
`vyomquant.in` as an alias and the `us-east-1` certificate already covers it, ISSUED and
validated (see the correction near the top). Nothing needs requesting. What remains:

1. **Point the apex at CloudFront in DNS.** This is the whole of the TLS fix, and it is the
   only genuinely blocking step. GoDaddy cannot put a CNAME on an apex — a DNS protocol
   restriction with no `ALIAS`/`ANAME` alternative there — so either:
   - **Move DNS hosting to Route 53** (path **A1** in `infra/dns.md`): create a public
     hosted zone for `vyomquant.in`, add an **A/ALIAS** and an **AAAA/ALIAS** record for `@`
     targeting `d7d88qs4jmch.cloudfront.net` with hosted-zone id `Z2FDTNDATAQYW2` (the
     AWS-published constant for CloudFront; the distribution has `IsIPV6Enabled: true`),
     recreate `www` and `app` as ALIAS records to the same target, then change the
     nameservers at GoDaddy. **Remove the two parking/forwarding A records** only at
     cutover.
   - Or **keep GoDaddy DNS**, in which case the apex can only ever be an HTTP 301 forward
     and cannot be the canonical host. That is the current state and it is self-consistent.

   Reversible: the aliases and the certificate already exist, so a rollback is a DNS
   change, and `d7d88qs4jmch.cloudfront.net` keeps working throughout.

2. **Reverse the redirect**: `www` → apex, instead of apex → `www`. With both names on the
   distribution this is a CloudFront Function concern, not a registrar one — see
   `docs/cloudfront-spa-rewrite-proposal.md`, which has to change anyway.
4. **Change `CANONICAL_ORIGIN`** in `src/seo/canonical.js`, regenerate `public/sitemap.xml`
   and update the `Sitemap:` line in `public/robots.txt`. The unit tests and
   `validate-seo.mjs` both read that constant, so they will fail until all three agree.
5. **Update `index.html`**'s build-time `canonical`, `og:url`, `twitter:url` and JSON-LD
   `url`.
6. **Re-verify in Search Console** and submit the new sitemap. Expect a re-indexing period.

## Related documents

- `infra/dns.md` — the DNS setup guide. **Its "current state" sections are stale**: they
  describe a pre-launch estate with `Aliases: NONE`, no issued certificate and the domain
  on registry `clientHold`. None of that is true now; `www` and `app` are live aliases on a
  working certificate. The architecture options and the three traps in §2.1 are still
  accurate and still worth reading.
- `terraform/DO-NOT-APPLY.md` — why the Terraform module does not describe production.
