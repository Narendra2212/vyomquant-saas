# AI and search crawler policy

**Canonical host:** `https://www.vyomquant.in`
**Source of truth:** `algo22-terminal/src/seo/crawlers.js`
**Generated artifact:** `algo22-terminal/public/robots.txt` (`node scripts/generate-robots.mjs`)
**Policy recorded:** 2026-12-17

`robots.txt` is **generated**, not hand-edited. Edit `crawlers.js` (policy) or `canonical.js`
(routes), then run the generator. CI fails if the committed file is stale:

```bash
node scripts/generate-robots.mjs --check
```

---

## 1. The rule that governs this file's whole design

**`robots.txt` groups are not inherited.** A crawler obeys the most specific group whose
`User-agent` matches it and ignores every other group, including `*`.

So this is not a partially-protected site. It is an open door:

```
User-agent: *
Disallow: /app/

User-agent: OAI-SearchBot
Allow: /
```

`OAI-SearchBot` is no longer told to stay out of `/app/`. It has been handed a blanket
allow and the disallows it used to inherit are gone.

This matters here because the file went from one group to eleven. Every group therefore
repeats the full private-path block, and that block is **emitted from
`PRIVATE_PATH_PREFIXES`** rather than typed per group — eleven hand-maintained copies of
six lines would be correct the day they were written and wrong six months later.

Two guards enforce it, and both are mutation-tested in
`algo22-terminal/tests/unit/seoCrawlers.test.js`:

| Guard | Catches |
| --- | --- |
| `assertEveryGroupProtectsPrivatePaths` | A group that grants something without restating the private block. |
| `assertNoPublicPageIsBlocked` | A private prefix over-matching a public route. |

> The previous check asked whether a `Disallow` for each prefix appeared **anywhere in the
> document**. That was adequate with one group and became misleading with eleven: it
> reported PASS on precisely the open-door file above, because the `*` group still
> mentioned `/app/`.

## 2. Bare prefixes, not trailing slashes

The private block emits `Disallow: /app`, not `Disallow: /app/`.

`Disallow:` is a **prefix match**, so the bare form covers `/app`, `/app/`, and
`/app/dashboard`. The trailing-slash form covers only paths that already have the slash —
and three of these prefixes are **leaf routes with nothing beneath them**:

- `/reset-password`
- `/2fa`
- `/wizard`

For those, `Disallow: /reset-password/` matches no URL that exists, while reading as
though the page were protected. An earlier draft of this work shipped exactly that and the
regression was caught by the leaf-route test.

The cost of the bare form is over-matching: `Disallow: /app` would also block a future
public `/application` page, silently, in all eleven groups at once. That is what
`assertNoPublicPageIsBlocked` exists for — a guard checked against the route inventory,
rather than a slash convention someone has to get right per prefix.

## 3. Search crawlers and training crawlers are different decisions

Conflating them is the most common error in this area, and it is expensive in both
directions:

- Blocking `GPTBot` does **not** remove the site from ChatGPT Search. That is
  `OAI-SearchBot`.
- Blocking `OAI-SearchBot` **does** remove the site from ChatGPT Search, while doing
  nothing about training.

Each entry in `crawlers.js` therefore records a `purpose`, and policy is set per purpose.

## 4. Current policy

### Allowed — public discovery

| User-agent | Operator | Purpose | Why |
| --- | --- | --- | --- |
| `Googlebot` | Google | search | Google Search, and the crawl behind AI Overviews and AI Mode. |
| `Bingbot` | Microsoft | search | Bing Search, and the index Microsoft Copilot answers from. |
| `OAI-SearchBot` | OpenAI | search | Surfacing and linking in ChatGPT Search. Not used for training. |
| `ChatGPT-User` | OpenAI | user-fetch | A user pasted a VyomQuant URL into ChatGPT. |
| `Claude-SearchBot` | Anthropic | search | Lets Claude find and cite pages. |
| `Claude-User` | Anthropic | user-fetch | A user referenced a VyomQuant URL in Claude. |
| `PerplexityBot` | Perplexity | search | Lets Perplexity surface and cite pages. |

The two user-fetch agents are allowed deliberately. Refusing them means a prospective
customer who asks an assistant about a VyomQuant page gets nothing back — a worse outcome
than the page being read, since the page is public anyway.

### Refused — model training

| User-agent | Operator | Note |
| --- | --- | --- |
| `GPTBot` | OpenAI | Training corpus collection. Does not affect ChatGPT Search. |
| `ClaudeBot` | Anthropic | Training corpus collection. Does not affect Claude-SearchBot or Claude-User. |
| `Google-Extended` | Google | See below. |

### Unnamed crawlers

Fall through to `*`: public pages allowed, private areas refused. An unknown crawler is
treated as a potential search engine, because the cost of missing a search engine nobody
has heard of yet exceeds the cost of it reading pages that are already public.

## 5. The Google-Extended decision, stated explicitly

**Decision: refused.**

`Google-Extended` is **not a crawler**. It is a policy token controlling whether
already-crawled content may be used to ground and train Gemini **outside Google Search**.
Google Search's own crawl is `Googlebot` and is unaffected by it.

Refusing it therefore:

- does **not** affect AI Overviews or AI Mode, which are served from the Googlebot crawl;
- keeps the training posture consistent with `GPTBot` and `ClaudeBot`, which would
  otherwise be an arbitrary difference between vendors.

**Gemini and Google AI visibility come from `Googlebot` plus the generative-AI preference
in Search Console — not from allowing `Google-Extended`.** Treating the two as the same
switch is the specific confusion this entry exists to prevent.

This is the most reversible item in the file: flip `allow` in `crawlers.js`, regenerate,
redeploy.

## 6. What `robots.txt` cannot do

**A robots.txt `Allow` does not override an HTTP 403.** If CloudFront, S3 or a WAF refuses
a request, the crawler gets the refusal regardless of what this file says. The two layers
have to agree, and only one of them is in this repository.

Known and relevant to that:

- Missing static assets return **403 `application/xml`** from the S3 origin via OAC, not
  404. Verified in production.
- `/api/*` is proxied to the ALB on this same hostname, which is why `/api` is in
  `PRIVATE_PATH_PREFIXES` even though no React route serves it.

**Not yet verified:** whether any WAF or bot-protection rule sits in front of the
distribution, and whether any of the allowed user-agents are being challenged or rate-
limited by it. This requires AWS credentials, which were unavailable when this was written.
Until that audit is done, **allowing a crawler here is not proof that it can fetch the
site**. See §8.

Any change to a WAF or bot-protection rule is a production security-policy modification and
needs explicit approval before it is made.

## 7. Verifying a crawler is real

A user-agent string is self-declared. Treating one as proof that a given crawler visited is
unsound — anything can send `User-agent: Googlebot`.

Use each operator's published procedure:

| Operator | Procedure |
| --- | --- |
| Google | <https://developers.google.com/search/docs/crawling-indexing/verifying-googlebot> |
| Google (crawler list) | <https://developers.google.com/search/docs/crawling-indexing/overview-google-crawlers> |
| Microsoft | <https://www.bing.com/webmasters/help/verify-bingbot-2195837f> |
| OpenAI | <https://platform.openai.com/docs/bots> |
| Anthropic | <https://support.anthropic.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler> |
| Perplexity | <https://docs.perplexity.ai/guides/bots> |

## 8. Open items

These are genuinely open, not pending paperwork:

1. **WAF / bot-protection audit** — confirm nothing in front of CloudFront challenges the
   allowed user-agents. Needs AWS credentials.
2. **Access-log evidence** — no log of a verified crawler request has been collected yet.
   Until then, "allowed" describes this file's intent, not observed behaviour.
3. **Search Console generative-AI preference** — an account-side setting; cannot be done
   from the repository.
4. **User-agent drift** — these names were taken from the operators' own documentation on
   the date at the top. A crawler that renames itself is indistinguishable from one that
   stopped visiting. **Review quarterly** against the links in §7.

## 9. What this policy does not claim

- Not that any AI assistant has cited VyomQuant. Allowing a crawler is permission, not an
  outcome. Citation evidence belongs in `docs/seo/AI-SEARCH-MEASUREMENT.md`.
- Not that any page is indexed. A crawl permission is not an index entry.
- Not that `robots.txt` is a ranking signal. It governs access.
