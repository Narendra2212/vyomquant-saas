# VyomQuant Research — visual QA report

BLOG-03. Captured by `algo22-terminal/scripts/blog-screenshots.mjs` against `npm run dev`,
32 page/viewport combinations plus two interaction captures. Raw measurements are in
`docs/blog/visual-qa-audit.json`; the PNGs are gitignored because they are 6.3 MB and
regenerable.

## Why the dev server, not the production build

The only article that exists is the permanent `draft: true` fixture, and `BlogArticle`
resolves drafts only behind `import.meta.env.DEV`, which Vite replaces with `false` at build
time. So the article reading experience is reachable in development and **unreachable in
production** — which is the property the brief asks for, and the reason the article capture
has to come from the dev server. The home and category captures would be identical either
way.

## What was measured, not just photographed

A screenshot shows a human what is wrong. These numbers fail a run, and the script exits
non-zero if any of them breach:

| Check | Threshold | Result across all 32 |
| --- | --- | --- |
| Horizontal page overflow | 0 px | **0 px everywhere** |
| `<h1>` count | exactly 1 | **1 everywhere** |
| Computed prose font size | ≥ 19 px | **19 px** on every article capture |
| Measure | ≤ 80 ch | **68.0 ch** on every article capture |
| Standalone target height | ≥ 24 px (WCAG 2.5.8 AA) | **0 breaches** |

Viewports: 360×800, 390×844, 430×932, 768×1024, 1024×768, 1280×800, 1440×900, 1920×1080.
Pages: `/blog`, `/blog/category/backtesting` (defined but empty), `/blog/pipeline-smoke-test`
(draft fixture), `/blog/category/not-a-real-topic` (unknown). Plus the mobile drawer open at
390×844 and the search no-results state.

## Defects found and fixed

### 1. Tap targets below the WCAG 2.5.8 minimum — 32 breaches

The first run flagged every page at every viewport: footer links, topic links, contents-panel
entries and card metadata were ~18 px tall against the 24 px AA minimum. Fixed with
`min-height: 24px` and padding rather than a larger font, so the type scale is untouched.

The audit now **exempts links inside running prose and inside the breadcrumb trail**, because
2.5.8 exempts a target "in a sentence or block of text" — enlarging an in-paragraph link would
break the line rhythm of the prose it sits in, which is a worse outcome for the same readers.
Everything that is a standalone control is still held to the floor. After the fix: 32 → 4 → 0,
the middle step being the mobile contents panel, which has its own selector and was missed on
the first pass.

### 2. Content obscured by the consent banner

Visible only by looking at `home-1440x900.png`: the application-wide consent banner is
`position: fixed` at the bottom of the viewport, so the last rows of the footer sat
permanently underneath it for any visitor who had not yet answered it. Fixed with
`padding-bottom: 7rem` on the blog footer. No measurement would have caught this — it needed
a human to look.

### 3. The X account was filed under "Legal"

An X account is not a legal document, and a bare "X" as link text tells a screen-reader user
nothing about where it goes. Moved to its own "Elsewhere" list with
`aria-label="VyomQuant on X"`.

### 4. Dead vertical space on the empty home page

With nothing published, the gap between the search status line and the product card read as
an unfinished page. Section padding tightened from 2.5rem to 2rem and the product section
given a reduced top pad.

## What the captures show

**Home page.** Light-first, serif display headline, the empty state stated plainly rather than
filled with placeholder research. No topic grid and no collections, because neither has
members — the brief forbids promoting an empty category, and the footer's "No topics published
yet" is the honest version of the same information.

**Article page.** Serif prose at 19 px over a 68 ch measure, sticky contents panel with author
and date as a definition list, build-highlighted Python in a bordered scroll container, a GFM
table with a shaded header, and KaTeX rendering both inline (`σ = √Var(r)`) and display
mathematics. Breadcrumbs, a draft marker, share and back links, then the contextual product
note. The code block clips at its container edge and scrolls — intended, and the reason prose
never scrolls horizontally.

**Category pages.** Both the unknown-slug and the defined-but-empty cases render a single `h1`,
explain which situation the reader is in, and offer a route back.

**Mobile.** Single column at 360–430 px, navigation collapses to a drawer, contents panel
becomes a `<details>`, no sticky sidebar. Body text is **not** reduced below 19 px at any
width; only display and heading sizes step down.

## Not covered here

Core Web Vitals (LCP, INP, CLS, FCP, TTFB) are not measured in this report. They need a
production build served over the network to mean anything, and the blog is not yet routed in
production. Deferred to BLOG-06 with the axe-core sweep, rather than estimated.
