# Google Search Console submission checklist

For `https://www.vyomquant.in`. Everything marked **ready** was verified against live
production on 2026-12-13, after PR #507 deployed (`release.json` → `d7a8c518`).

**Nothing here claims Google has indexed anything.** Indexing status can only be read from
Search Console itself, and no Search Console access was available while this was written.
The checklist is about whether the site is *ready to be submitted*, which is a different
and verifiable question.

## Pre-submission state — verified live

| Check | Status | Evidence |
| :--- | :--- | :--- |
| Canonical host serves 200 | **ready** | `https://www.vyomquant.in/` → 200, CloudFront + S3 |
| All seven sitemap routes serve 200 | **ready** | `/`, `/download`, `/marketplace`, `/legal/{terms,privacy,risk,refund}` all 200 `text/html` |
| `sitemap.xml` reachable and well-formed | **ready** | 200 `application/xml`, 7 `<loc>` entries, all `https://www.vyomquant.in` |
| `robots.txt` reachable | **ready** | 200 `text/plain` |
| `robots.txt` names the right sitemap | **ready** | `Sitemap: https://www.vyomquant.in/sitemap.xml` |
| Private areas disallowed | **ready** | `/app/`, `/admin/`, `/api/`, `/reset-password`, `/2fa`, `/wizard` |
| Homepage canonical correct | **ready** | `<link rel="canonical" href="https://www.vyomquant.in/">` |
| Open Graph / Twitter URL correct | **ready** | both `https://www.vyomquant.in/` |
| Structured data names the canonical | **ready** | JSON-LD `"url": "https://www.vyomquant.in/"` |
| No apex URL in any SEO artifact | **ready** | guarded by `seoCanonical.test.jsx` and `validate-seo.mjs` |
| Per-route titles/descriptions/canonicals | **partial** | correct in the rendered DOM; see *Known limitation* |
| Unknown paths return 404 | **NOT ready** | soft 404 — returns 200 with the SPA shell |
| Apex serves HTTPS | **NOT ready** | TLS handshake fails; DNS points at GoDaddy forwarding |

## Submission steps

1. **Add the property.** Use a **URL-prefix** property for `https://www.vyomquant.in/`.
   A Domain property would cover `vyomquant.in` and every subdomain including
   `app.vyomquant.in`, which serves a byte-identical copy of the public site — that would
   merge two hostnames' data and make the duplicate-host question harder to see, not
   easier.
2. **Verify ownership.** DNS TXT is the most durable option, but it is a GoDaddy change.
   The HTML-file method is awkward here: a file in `algo22-terminal/public/` is served
   fine, but any extensionless verification path would be rewritten to `/index.html` by the
   `spa-rewrite` function. Prefer **DNS TXT** or the **HTML tag** method (the tag can go in
   `index.html` next to the other meta tags).
3. **Submit the sitemap** at `sitemap.xml`. Expect 7 discovered URLs.
4. **Request indexing** for `/` and `/download` via URL Inspection to prime the queue.
   Do not bulk-request all seven; it does not help.
5. **Check Page Indexing** after a few days. The specific thing to look for is
   *"Duplicate, Google chose a different canonical"* — if it appears, Google is still
   consolidating from the old apex URLs the previous sitemap advertised, which is expected
   for a while.

## What to watch for, and why

- **"Alternative page with proper canonical" on `app.vyomquant.in` URLs.** This is the
  *desired* outcome: it means the self-referencing `www` canonicals are consolidating the
  duplicate host. If instead Google picks `app` as canonical, escalate to the host-redirect
  option in `docs/cloudfront-spa-rewrite-proposal.md`.
- **"Soft 404" reports.** Expected until the 404 work lands. Every unknown path currently
  returns 200 with the shell.
- **"Crawled — currently not indexed" on the legal pages.** Low-value thin pages often sit
  here; not a defect.
- **Old apex URLs in the index.** The previous sitemap advertised nine
  `https://vyomquant.in/...` URLs whose HTTPS never answered. Those should drop out as the
  new sitemap is processed; the `http://` apex 301 to `www` helps.

## Known limitation: client-side metadata

The per-route `<title>`, description and canonical are written by
`src/seo/RouteMetadata.jsx` **after the bundle executes**. Googlebot renders JavaScript and
reads the post-render DOM, so it sees them. A non-rendering crawler sees `index.html`'s
build-time defaults, which are the homepage's values.

Verify what Googlebot actually sees with **URL Inspection → View crawled page → Screenshot
/ HTML**, not with `curl`. `curl https://www.vyomquant.in/download` returns the shell with
the homepage title, and that is expected rather than a fault.

Prerendering the seven routes removes this caveat entirely and is blocked on the CloudFront
Function change proposed in `docs/cloudfront-spa-rewrite-proposal.md`.

## Blocked on approval

Neither of these is a code change and neither was made:

1. **Apex HTTPS.** The certificate already covers `vyomquant.in` and the distribution
   already lists it as an alias — only DNS points elsewhere. See the correction in
   `docs/canonical-domain.md`.
2. **Real 404s and prerendering.** Both need the `spa-rewrite` function replaced. Exact
   proposed code, rollback and verification commands are in
   `docs/cloudfront-spa-rewrite-proposal.md`.
