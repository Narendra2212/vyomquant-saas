# VyomQuant Research — UX research and design strategy

Phase B. Written before any component, and it constrains them.

## 1. What this publication is

**VyomQuant Research — quantitative thinking, systematic trading, better decisions.**

The job is not lead generation dressed as writing. It is to show that the people building
VyomQuant understand markets, statistics and execution well enough to be trusted with
someone's capital and API keys. Every design decision below is judged against that.

A reader should be able to tell within one screen that this is written by people who know
what survivorship bias does to a backtest.

## 2. Audiences, and what each one actually needs

Five groups, in the order the brief names them. The useful question is not "who are they"
but "what makes them leave".

### A — Beginner algorithmic trader
Arrives from search on a question like "how do crypto trading bots work". Does not know
what a Sharpe ratio is and will not admit it.

- **Needs**: plain definitions at first use, a worked example with real numbers, an explicit
  statement of what can go wrong.
- **Leaves because**: undefined jargon in the first two paragraphs; a wall of equations;
  being sold to before being taught.
- **Design consequence**: every article needs a one-paragraph plain-language answer near the
  top, before the methodology. Technical terms link to a definition on first use.

### B — Experienced crypto trader
Trades discretionarily, wants to systematise. Sceptical of anything that smells like a
signals service.

- **Needs**: concrete mechanics — order types, slippage, funding, fees, exchange quirks.
  Wants to skim to the part that matters.
- **Leaves because**: content that stays abstract; claims without numbers; anything implying
  guaranteed returns.
- **Design consequence**: a table of contents that permits skimming, and headings that name
  the content rather than tease it.

### C — Quantitative developer
Will read the code. Will notice if the Python is wrong.

- **Needs**: correct, runnable snippets; stated assumptions; reproducibility; honest
  limitations.
- **Leaves because**: pseudo-code presented as working code; unlabelled axes; hand-waved
  statistics; invented citations.
- **Design consequence**: first-class code blocks with language labels and horizontal
  scroll, a visually distinct assumptions/limitations treatment, and real formula rendering
  rather than images of maths.

### D — Systematic strategy researcher
Cares about methodology above all. Reads the limitations section first.

- **Needs**: explicit methodology, parameter ranges, out-of-sample treatment, what was *not*
  tested.
- **Leaves because**: in-sample results presented as performance; no mention of transaction
  costs.
- **Design consequence**: a standard article structure with methodology, assumptions and
  limitations as named sections, not optional extras.

### E — Prospective VyomQuant customer
Already half-convinced. Wants to know whether the product does the thing the article
describes.

- **Needs**: an honest link from the concept to the feature, and a way to try it.
- **Leaves because**: interruptive banners mid-read; CTAs that overpromise.
- **Design consequence**: product discovery appears **after** the article body and in the
  footer, never as an interstitial. It names the specific capability the article discussed.

### The conflict, and how it is resolved

A and C want opposite things from the same page: A wants everything explained, C wants to
skip the explanation. Serving both with one linear document is the core IA problem.

Resolution: **progressive disclosure through structure, not through hiding.** Every article
opens with the plain answer, then deepens. The table of contents lets C jump past the
introduction in one click. Nothing is collapsed behind an interaction, because collapsed
content is invisible to search engines and to readers who do not know it is there.

## 3. Information architecture

```
/blog                        publication home
/blog/category/:category     one category, only when it has published articles
/blog/:slug                  article
/rss.xml                     feed (published only)
```

Deliberately **not** built:

- `/blog/tag/:tag` — tags are search and filter metadata. Giving every tag a page
  manufactures thin pages that compete with the category pages for the same queries.
- `/blog/author/:author` — one author page per real author is worth having, but inventing
  author identities is forbidden, and there is no verified author roster yet.
- `/blog/page/2` — pagination as a route. Deferred until article count justifies it;
  until then the home page lists everything.
- Date-based URLs (`/blog/2026/03/slug`) — they date an evergreen methodology article and
  guarantee a migration later.

Slugs are flat (`/blog/:slug`), not nested under category, so recategorising an article
does not change its URL or break inbound links.

## 4. Primary journeys

**J1 — search arrival (the dominant journey).** Google → article → table of contents →
read → related article → product. The entry point is an *article*, not the home page, so the
article page carries its own navigation, its own category context and its own
breadcrumbs. The home page is not on this path at all.

**J2 — browse.** Home → featured or category → article. Needs scannable headlines and
honest excerpts.

**J3 — reference return.** Reader comes back for a specific thing they half-remember.
Search over titles, descriptions, categories and tags, with instant results.

**J4 — evaluation.** Prospective customer reads two or three articles to judge competence,
then looks for the product. Served by related articles and the post-article product section.

**J5 — mobile read.** Arrives on a phone, reads 2,000 words. Needs comfortable measure,
real line-height, no sticky furniture stealing the viewport, and code that scrolls
horizontally instead of breaking the layout.

## 5. Competitor observations

Studied as references, not templates. What is worth taking, and what is not.

| Source | Worth taking | Not taking |
| --- | --- | --- |
| Academic finance papers (SSRN/arXiv style) | Methodology / assumptions / limitations as named sections; abstract-first | Two-column PDF layout; dead typography |
| Quantitative research blogs (Quantopian-era, QuantStart) | Code and prose interleaved; reproducibility | Cramped measure; code as unstyled `<pre>` |
| Developer documentation (Stripe, Tailwind) | Sticky table of contents; precise headings; excellent code blocks | Doc chrome — a publication is not an API reference |
| Long-form technology journalism | Generous measure; strong article openings; restrained furniture | Full-bleed decorative photography, which we have no honest source for |
| Financial terminals (incl. VyomQuant's own app) | Dense data typography where data is genuinely dense | Dense typography for prose — the mistake this design must avoid |

**The most important observation:** every serious research publication is *light-first* for
reading, and every trading terminal is dark-first for monitoring. That is not fashion. It
reflects the task: monitoring is glanceable and long-lived on screen; reading is sustained
and benefits from positive contrast polarity. §6 acts on this.

## 6. The central design decision

VyomQuant's product identity is a dark terminal: `#080A0E` canvas, `#00D4FF` cyan brand.
That is correct for a dashboard and wrong for a 3,000-word methodology article.

It is also, candidly, the exact aesthetic the installed `frontend-design` skill flags as a
generated-design tell: *"a near-black background with a single bright acid-green or
vermilion accent"*. The product earned that palette honestly as a terminal; the blog would
inherit it as a cliché.

The brief resolves the tension itself. It requires the editorial section to have "its own
carefully designed visual personality", forbids "excessive glowing cyan elements", and
forbids forking the design system.

**Decision: the editorial section is light-first, using the design system's existing LIGHT
theme as its default, with dark fully supported.**

This is not a new palette. `[data-theme="light"]` already exists and already resolves to
`#16191F` text on `#F4F6F8`, with the brand at `#0369A1` — a restrained slate blue, not a
glowing cyan. So the single highest-impact editorial decision is made *entirely out of
tokens that already ship*, and it removes the forbidden cyan glow by construction rather
than by rule.

The trading app is unaffected: it keeps its dark default. A reader who prefers dark gets it
through the existing `ThemeToggle`.

## 7. UX goals, and how each is measured

| Goal | Mechanism | Verified by |
| --- | --- | --- |
| Find a relevant article fast | Instant client-side search over title, description, category, tags | Phase F keyboard and search tests |
| Judge an article before committing | Honest excerpt, reading time, category on every card | Visual QA |
| Read 3,000 words comfortably | Editorial type scale, 66–75ch measure, serif body | Phase G screenshots at 8 viewports |
| Navigate a long technical piece | ToC from real H2/H3, active-section highlighting | Unit test on heading extraction |
| Find related material | Related articles by shared category and tags | Unit test: no self-reference, no drafts |
| Reach the product without being pushed | Post-article section naming the specific capability | Heuristics review |
| Read on a phone | Single column, collapsible ToC, no sticky sidebar | 360×800 screenshot |
| Operate by keyboard | Visible focus, skip link, real `<button>`/`<a>` semantics | axe sweep + manual tab pass |

## 8. Content discovery, honestly scoped

The brief forbids promoting empty categories. With zero published articles that rule has a
blunt consequence, and it is being respected rather than worked around:

- Categories are defined in code but **a category page only exists when it has at least one
  published article**. Empty categories are not linked and not routed.
- Curated collections require genuine member articles, so none ship initially.
- `/blog` stays out of `SITEMAP_PAGES` and out of the main site navigation until a real
  article is published.

The infrastructure is complete and tested; the publication is simply not announced before it
has something to say. That is the honest reading of the brief, not a shortfall against it.
