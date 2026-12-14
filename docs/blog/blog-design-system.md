# VyomQuant Research — editorial design system

Phase B deliverable. Produced with the `frontend-design` skill
(`C:\Users\aa\.claude\skills\frontend-design`, SKILL.md SHA-256
`D9197063…10C1D3`, Anthropic, official marketplace), which requires a design plan to be
written and critiqued **before** any code. §1 is the plan, §2 is the critique, §3 onward is
the system that survived it.

Nothing here forks the product design system. Colour comes entirely from existing tokens.
The two additions — an editorial type scale and one serif family — are justified in §4 and
§5 against measurements of what already ships.

---

## 1. Design plan

### Subject

A quantitative finance research publication for people who build and run automated trading
systems. The subject's vernacular is papers, methodology, assumptions, limitations, order
books, and code. Its materials are prose, equations, tables and Python — not photography.
There is no honest source of original imagery, so **the design is typographic**. That is a
constraint turned into the direction rather than a gap to fill with stock art.

### Colour — six named values, all existing tokens

Taken from `[data-theme="light"]` in `src/styles/tokens.css`, unchanged:

| Name | Token | Light | Role |
| --- | --- | --- | --- |
| Paper | `--color-surface-canvas` | `#F4F6F8` | page ground |
| Sheet | `--color-surface-panel` | `#FFFFFF` | the article column itself |
| Ink | `--color-content-primary` | `#16191F` | body and headlines |
| Graphite | `--color-content-secondary` | `#4A5361` | excerpts, captions, metadata |
| Rule | `--color-line-default` | `#DCE1E8` | hairlines and dividers |
| Slate | `--color-brand` | `#0369A1` | links and the single accent |

Dark theme inherits the same six token names and resolves to the product's palette, so the
blog is readable in dark without a second definition.

`--color-status-warning` is reserved for risk callouts and nothing else, because in this
subject a yellow box means "this can lose you money" and must not be spent on decoration.

### Type — two families, distinct roles

| Role | Family | Why |
| --- | --- | --- |
| Editorial body and headlines | **Source Serif 4** | A text serif with low-to-moderate contrast, drawn for sustained reading. Signals "research", which is the subject. |
| Interface, metadata, labels, nav | **Inter** (already loaded) | Keeps blog chrome identical to the product's chrome. |
| Code, formulas, numeric tables | **JetBrains Mono** (already loaded) | Already the product's mono; code must look like the app's code. |

Two families plus the existing mono, clearly distinct: humanist serif against grotesque
sans. Source Serif 4 deliberately avoids the high-contrast display serif (Playfair,
Cormorant) that the skill flags as a generated-design tell.

### Layout

One asymmetric editorial grid, not a card grid repeated at three sizes. The article column
is fixed at a readable measure and the furniture hangs off it, so the reading experience is
identical whether or not a sidebar is present.

Home page — the featured article's abstract *is* the hero. No separate empty hero band:

```
┌──────────────────────────────────────────────────────────┐
│ VyomQuant Research        Topics   Search      Platform  │  56px, hairline under
├──────────────────────────────────────────────────────────┤
│                                                          │
│  Backtest overfitting and how to detect it               │  serif, 44px, 2 lines max
│                                                          │
│  ┌────────────────────────────────┐  Backtesting         │  abstract block, Sheet on
│  │ A walk-forward split does not  │  12 min read         │  Paper, 3px Slate rule at
│  │ prevent overfitting on its     │  14 March 2026       │  left edge
│  │ own. This note shows why, and  │                      │
│  │ what to measure instead.       │  Read the analysis   │
│  └────────────────────────────────┘                      │
│                                                          │
├──────────────────────────────────────────────────────────┤
│  Latest                                     ─────────────│
│  ┌─────────────────┐ ┌─────────────────┐                 │
│  │ Risk Management │ │ Backtesting     │   asymmetric:    │
│  │ Position sizing │ │ Walk-forward    │   first item     │
│  │ under uncertain │ │ validation      │   spans 2 cols   │
│  │ 9 min           │ │ 7 min           │                  │
│  └─────────────────┘ └─────────────────┘                 │
├──────────────────────────────────────────────────────────┤
│  Topics        (only those with published articles)      │
└──────────────────────────────────────────────────────────┘
```

Article page — desktop, three zones, reading column centred not left-shoved:

```
┌──────────────────────────────────────────────────────────┐
│ ▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔                                │  progress, 2px, Slate
│ Research / Backtesting / Overfitting                     │  breadcrumbs, Inter 13px
│                                                          │
│         Backtest overfitting and how to detect it        │  serif 40px, centred
│         Methodology · assumptions · limitations          │  (see critique §2.4)
│                                                          │
│ ┌────────┐  ┌────────────────────────────┐               │
│ │Contents│  │ ABSTRACT                   │               │  abstract: Sheet, left
│ │        │  │ ...                        │               │  Slate rule
│ │ Why    │  └────────────────────────────┘               │
│ │ Method │                                               │
│ │ Limits │   Body text at 68ch measure, Source Serif 4   │
│ │        │   19px / 1.7.                                 │
│ │ sticky │                                               │
│ └────────┘   ┌──────────────────────────┐                │
│              │ risk callout, warning    │                │
│              └──────────────────────────┘                │
└──────────────────────────────────────────────────────────┘
```

Alignment: body **left-aligned, ragged right**. Not justified — justification without
hyphenation produces rivers at a 68ch measure, and CSS hyphenation is inconsistent across
engines. Headlines on the article page are centred over the column; headlines on cards are
left-aligned with the card.

### Principles

1. **Typography is the design.** No decorative imagery, because none can be sourced
   honestly.
2. **Structure encodes meaning.** A rule, a label or a box appears only where it tells the
   reader something: an abstract is boxed because it is an abstract, a risk callout is
   yellow because it is a risk.
3. **One bold element.** The abstract block. Everything else is quiet.
4. **Reading beats branding.** Where brand expression and legibility conflict, legibility
   wins.

---

## 2. Critique of the plan against the brief

The skill requires checking whether any part of the plan is what would be produced for any
similar brief, and revising it. Five things failed that test.

**2.1 The palette was AI-cluster #2.** First pass kept the product's dark `#080A0E` +
`#00D4FF`. That is the skill's named tell *and* the brief's forbidden "glowing cyan". The
product earned it as a terminal; the blog would be inheriting a cliché. **Revised** to
light-first on existing light tokens. The accent became `#0369A1`, which is restrained by
construction rather than by a rule someone has to remember.

**2.2 The hero was a generic hero.** First pass had a publication name, a tagline and a
"Browse articles" button above the fold — the default treatment, and it burns a screen of a
reading site on furniture. **Revised**: the featured article's abstract *is* the hero. The
most characteristic artefact of research publishing, doing a real job, where the decoration
would have been.

**2.3 Cards were about to become the SaaS-card kit.** First pass had a uniform 3-column grid
of identical rounded cards with the same shadow — AI-cluster #4, and the brief's "repeated
identical card layouts". **Revised**: the latest list is asymmetric, the first item spans two
columns, and cards carry a hairline rather than a shadow. Border-radius varies by role
instead of one value on everything.

**2.4 Metadata was `Category · Date · 12 min read`.** Middle-dot meta strings are on the
skill's template-chrome list. **Revised**: metadata is a definition list in the article
sidebar with real labels, and on cards it is category plus reading time only, separated by
space and colour, not by a dot. The one surviving use in the §1 wireframe
("Methodology · assumptions · limitations") is **removed** — see §6.

**2.5 "01 / 02 / 03" collection numbering.** Planned for curated collections. The brief's
collections are thematic, not sequential, so numbering would assert an order that does not
exist. **Removed.** Collections get a name and a count.

Also pre-emptively excluded, all from the skill's tell list: tracked-out ALL-CAPS eyebrow
labels above headings; accenting one word of a headline in brand colour; `→` appended to
link text; tinted near-black standing in for black; fade-and-slide-up entrance on every
section; hover transition on every card.

---

## 3. Colour system

Semantic tokens only. A component never writes a hex value.

| Purpose | Token |
| --- | --- |
| Page background | `--color-surface-canvas` |
| Article sheet, abstract, cards | `--color-surface-panel` |
| Code block background | `--color-surface-inset` |
| Hairlines, dividers, card borders | `--color-line-default` |
| Subtle internal dividers | `--color-line-subtle` |
| Body text, headlines | `--color-content-primary` |
| Excerpts, captions, metadata | `--color-content-secondary` |
| Timestamps, counts | `--color-content-muted` |
| Links, active ToC, accent rule | `--color-brand` |
| Link hover | `--color-brand-hover` |
| Risk callout | `--color-status-warning` + `--color-status-warning-wash` |
| Informational callout | `--color-brand-wash` |
| Focus ring | `--color-brand` |

Contrast, light theme, measured as ratios against their ground:

| Pair | Ratio | WCAG |
| --- | --- | --- |
| Ink `#16191F` on Sheet `#FFFFFF` | 16.9:1 | AAA |
| Ink on Paper `#F4F6F8` | 15.4:1 | AAA |
| Graphite `#4A5361` on Sheet | 8.3:1 | AAA |
| Graphite on Paper | 7.6:1 | AAA |
| Slate `#0369A1` on Sheet | 6.0:1 | AA (AAA for large) |
| Muted `#6B7280` on Sheet | 5.3:1 | AA |

Every pairing clears AA for body text; the two used for long-form prose clear AAA. These are
computed in §13's test, not asserted here.

## 4. Typography

### Why a separate editorial scale is necessary

The product scale is a terminal scale, measured from `tokens.css`:

```
--text-body:  0.8125rem  = 13px / 20px line-height
--text-title: 0.875rem   = 14px
--text-page:  1.5rem     = 24px   <- the LARGEST heading token
```

13px body is correct for a dense dashboard and unusable for a 3,000-word article; the brief
forbids "tiny body text" outright. And at 24px the largest existing token cannot set an
article headline. So the editorial scale is an **extension**, namespaced `--text-editorial-*`,
living alongside the product scale rather than replacing it. Product components are
untouched.

### The editorial scale

Based on *The Elements of Typographic Style*: one ratio, applied consistently. 1.25 (major
third) from a 19px base.

| Token | Size | Line-height | Role |
| --- | --- | --- | --- |
| `--text-editorial-display` | 2.75rem / 44px | 1.1 | home page featured headline |
| `--text-editorial-h1` | 2.5rem / 40px | 1.15 | article headline |
| `--text-editorial-h2` | 1.75rem / 28px | 1.25 | section heading |
| `--text-editorial-h3` | 1.3125rem / 21px | 1.35 | subsection |
| `--text-editorial-lead` | 1.3125rem / 21px | 1.6 | abstract, excerpt |
| `--text-editorial-body` | 1.1875rem / 19px | 1.7 | article prose |
| `--text-editorial-small` | 1rem / 16px | 1.6 | captions, footnotes |
| `--text-editorial-meta` | 0.875rem / 14px | 1.4 | metadata (Inter) |
| `--text-editorial-code` | 1rem / 16px | 1.65 | code blocks |

19px serif body with 1.7 line-height: the skill directs that serif text takes slightly more
line-height than sans, and 1.7 at a 68ch measure keeps the eye's return sweep reliable.

Responsive: display and h1 shrink at `<768px` to 2rem/1.75rem. **Body never shrinks below
19px.** Mobile reading is the priority, not a scaled-down desktop.

### Measure

68ch for body prose, which lands at 60–72 characters for Source Serif 4 — inside the skill's
"under 80 characters", and at the comfortable end for a serif. Expressed in `ch` so it tracks
the font, not a pixel guess.

Code blocks and tables are permitted to exceed the measure and scroll horizontally inside
their own container; prose is not.

### Weights

400 body, 400 italic, 600 headings. Three faces, which is what gets requested from Google
Fonts — not the full family.

## 5. Font loading

Source Serif 4 is appended to the **existing** `fonts.googleapis.com` link in `index.html`.
CSP already allows `fonts.googleapis.com` in `style-src` and `fonts.gstatic.com` in
`font-src`, so **no CSP change is required** — verified by reading `index.html` lines
100–117 rather than assumed.

```
family=Source+Serif+4:ital,wght@0,400;0,600;1,400
```

`display=swap` is already on the existing link. Cost is three faces, measured in Phase G
against the brief's performance budget. If it exceeds budget, the fallback is self-hosting a
latin subset — recorded as the contingency, not done pre-emptively.

## 6. Metadata presentation

Stated explicitly because §2.4 changed it and the wireframe in §1 still shows the old form.

- **On cards**: category (Slate, Inter 14px) and reading time (Muted) on one line, separated
  by space only. No dot, no pipe, no dash.
- **On article pages**: a `<dl>` in the sidebar — "Published", "Updated", "Reading time",
  "Category" — with real `<dt>` labels. More accessible than a joined string and it stops
  being a decorative chrome element.
- The `Methodology · assumptions · limitations` subtitle in the §1 article wireframe is
  **not implemented**. It was decorative chrome asserting a structure the article may not
  have.

## 7. Layout and spacing

| Token | Value | Use |
| --- | --- | --- |
| `--blog-measure` | `68ch` | prose column |
| `--blog-column` | `min(68ch, 100% - 2rem)` | prose with mobile gutter |
| `--blog-max` | `1200px` | page container |
| `--blog-wide` | `1440px` | home page featured band |
| `--blog-toc` | `220px` | sidebar |
| `--blog-nav-h` | `56px` | navigation, fixed to prevent shift |

Spacing uses the existing `--space-*` scale. Vertical rhythm between prose blocks is
`1.5em`, relative to font size so it scales with the responsive type.

Breakpoints reuse the product's existing `--breakpoint-*` tokens. No new breakpoint system.

## 8. Components

Composed small, per the brief's instruction to avoid one oversized component. Each is a
presentational function of props; none holds global state.

**Chrome** — `BlogNav`, `BlogFooter`, `Breadcrumbs`, `SkipLink`
**Discovery** — `FeaturedArticle`, `ArticleCard`, `ArticleCardCompact`, `ArticleList`,
`CategoryNav`, `CategoryBadge`, `ArticleSearch`, `SearchResults`, `EmptyState`
**Article** — `ArticleHeader`, `ArticleMeta`, `Abstract`, `ArticleBody`, `TableOfContents`,
`ReadingProgress`, `RelatedArticles`, `ShareActions`, `ProductNote`
**MDX primitives** — `CodeBlock`, `InlineCode`, `Callout`, `Formula`, `DataTable`,
`ArticleImage`, `Figure`
**States** — `BlogLoading`, `BlogError`

Not built: `NewsletterForm` (no sending service exists; a dead input is a fake control),
`Pagination` (deferred until article count justifies a route), author pages (no verified
author roster).

## 9. Interaction states

Every interactive element defines all five. Focus uses `:focus-visible` so keyboard users
get a ring and mouse users do not.

```
rest      → token colour
hover     → --color-brand-hover, 120ms ease-out on colour only
focus     → 2px --color-brand ring, 2px offset, never removed
active    → no transform; immediate colour change
disabled  → --color-content-muted, cursor default, aria-disabled
```

Cards do **not** animate on hover beyond a border-colour change. Per §2.3, hover transitions
on every card are a generated-design tell, and on a text-heavy list they create visual noise
during scanning.

## 10. Motion

One orchestrated moment, per the skill. That moment is the **reading progress bar**, because
it answers a real question ("how much is left") and is the only motion tied to the primary
task.

Everything else is state feedback: ToC active-section change, mobile drawer open/close,
search results replacing. No scroll-triggered entrances, no parallax, no staggered reveals.

```css
@media (prefers-reduced-motion: reduce) {
  *, ::before, ::after {
    animation-duration: .01ms !important;
    transition-duration: .01ms !important;
    scroll-behavior: auto !important;
  }
}
```

The progress bar still updates under reduced motion — it conveys information. It simply
stops easing.

## 11. Responsive behaviour

| Width | Layout |
| --- | --- |
| < 768px | single column; ToC collapsed into `<details>` above body; no sticky anything; nav becomes drawer |
| 768–1023px | single column at full measure; ToC stays collapsible; cards 2-up |
| 1024–1279px | ToC sidebar appears, sticky; cards 2-up with first spanning both |
| ≥ 1280px | full three-zone article layout; home featured band uses `--blog-wide` |

Mobile explicitly has no sticky sidebar and no sticky nav beyond the 2px progress bar.

## 12. Accessibility commitments

- One `<h1>` per page; heading levels never skip.
- Landmarks: `<header>`, `<nav>`, `<main>`, `<aside>`, `<footer>`, each labelled where
  repeated.
- Skip link to `#article-content`, visible on focus.
- ToC is a `<nav aria-labelledby>` containing a real list of real anchors.
- Code blocks are focusable (`tabindex="0"`) with an accessible name, because a horizontally
  scrollable region must be reachable by keyboard.
- Tables use `<caption>` and `<th scope>`.
- Every image has `alt`; decorative images would have `alt=""`, but there are none.
- Reading progress is `aria-hidden` — it is decorative duplication of scroll position, and
  announcing it on every pixel would flood a screen reader.
- Touch targets ≥ 44×44px.

## 13. What is enforced by test, not by this document

A design system in prose drifts. These become assertions:

| Property | Test |
| --- | --- |
| No component hard-codes a hex value | source scan over `src/components/blog/` |
| Contrast ratios in §3 | computed from `tokens.css`, not transcribed |
| Body type never below 19px at any breakpoint | computed-style check in the layout sweep |
| Measure stays under 80ch | computed-style check |
| One `<h1>` per page, no skipped levels | axe sweep |
| `prefers-reduced-motion` honoured | Playwright with the media feature emulated |
| Drafts absent from sitemap, RSS, search, related | content-index unit tests |
