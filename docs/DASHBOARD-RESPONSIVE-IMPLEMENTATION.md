# Dashboard Responsive Implementation

What changed, why, and what was deliberately not done. Evidence is in
`DASHBOARD-POPULATED-VISUAL-QA.md`; this document is the reasoning.

**Branch:** `feat/dashboard-populated-qa` — PR #567

## 1. Tier-1 grid: one figure per row on a phone

`src/pages/Dashboard.jsx`

```
- grid grid-cols-2 gap-4 xl:grid-cols-4
+ grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4
```

`grid-cols-2` gave each cell 117px at 390px. A tier-1 currency figure needs up to
202px, so three of four figures were painted over their neighbours.

`sm:` restores the two-up reading at 640px, where two ~290px cells hold a figure
comfortably, so only the phone pays for this. The `xl:grid-cols-4` reading and the
`data-page-tier="1"` container are untouched — Requirement 3.4 and Property 4 key off
that element, not its column count.

## 2. Figure type scale: two axes, not one

This is the part worth reading, because the first attempt was wrong in a way that
looked right.

### 2.1 The viewport axis — `tierClasses`

`src/components/ds/Metric.jsx`

```
- text-figure font-semibold
+ text-title font-semibold sm:text-figure
```

Even single-column, a 320px viewport leaves a 180px cell, and `--text-figure` needs
202px for `128,450.75`. One step down below `sm` closes it. Tablet, laptop and
desktop are unchanged.

### 2.2 The magnitude axis — `figureClassesFor`

A breakpoint cannot finish the job:

| Figure | Chars | At `--text-figure` | 306px tablet cell |
|---|---|---|---|
| `128,450.75` | 10 | 202px | fits |
| `98,765,432,109.87` | 17 | 320px | **overflows by 14px** |

Both are tier 1 at the same viewport. No `sm:`/`md:` rule can separate them, because
the difference is the **value**, and a media query cannot see how many digits arrived.

`figureClassesFor(tier, numeric, text)` selects the step from the rendered length and
keeps its own `sm:` step in each band, so the viewport axis survives inside the
magnitude axis rather than being replaced by it.

**The thresholds are derived, not picked.** The figures are `font-mono tabular-nums`,
so every glyph is the same width and a character count *is* a width: the advance is
~18.8px (320px ÷ 17 chars), a 306px cell therefore holds ~16 characters, and 14 is
that bound with headroom for the comma a longer number adds. The second threshold is
the same arithmetic one step down.

It follows an existing precedent in the same function: a tier-1 **text** value already
took the tier-2 size, because the 28px figure step is sized for a number of a few
digits.

### 2.3 What was refused

No truncation, no ellipsis, no `98.7B`, no dropped decimals, no `overflow: hidden`.
**Every one of those renders a different number from the one the server sent, and none
of them tells the reader a digit is missing.** This is the tier an account's money is
reported in. A smaller figure is still the exact figure.

Ordinary values keep the full `--text-figure` step at every width they already had it,
so the hierarchy a trader sees daily does not move. Verified at 768px, where the
11-digit value steps down while `0.00` and `-4.82%` do not.

## 3. Secondary header row through the tablet band

`src/components/ds/PageHeader.jsx` — `md:hidden` → `lg:hidden`
`src/pages/Dashboard.jsx` — slot choice `BELOW` → `BELOW || TABLET`

At `md:` the row vanished at exactly 768px and handed the selectors back to the 64px
primary row, where they do not fit until ~820px. The LIVE badge was drawn on top of
the environment chip group across that 52px band.

The row's height stays **unconditional** below its breakpoint, which is what keeps
`ShellRouteFallback` and the resolved page the same height. Raising the breakpoint
moves where the row stops existing, not whether its geometry is predictable.

### 3.1 A distinction kept on purpose

`isPhone` survives alongside the new `isNarrow` and still means strictly below tablet.

**Which controls are withheld is a capability question and must not follow a layout
breakpoint.** Emergency Halt is disabled on `isPhone`, never on `isNarrow`: the
read-only tier is defined by `shell/ResponsiveGate`, and collapsing the two would let
a layout tweak silently change what a trader is allowed to do.

## 4. Changes tried and reverted

Recorded so they are not retried.

| Attempt | Why it was backed out |
|---|---|
| `<h1>` shrinkable at every width | Fixed the phone collision and broke tablet: the title became the only box that yields at 768px and rendered as "Co...". Now `md:shrink-0`. |
| Subtitle `md:` → `lg:` | Freed width and **did not move the 768px overlap at all**. A behaviour change with no benefit. |
| Signal Trace filters in the secondary row | `Field` stacks label over input at ~50px; the row reserves 40px, so the second select was cut in half. They render in the page body instead. |
| Disabling three Strategies buttons each with a `disabledReason` | `CommandButton` renders the reason as visible text; three reasons put ~100 characters in a 284px row and squeezed the `<h1>` to "S...". Reduced to one. |

## 5. Preserved

- The 64px primary header block — asserted on all 34 fixture cells.
- The tablet title fix (`md:shrink-0`), now merged to `main`.
- Phone header behaviour across all six read-only monitoring routes.
- Design-system typography tokens. No literal sizes were introduced; every step is
  `--text-figure` / `--text-title` / `--text-body` / `--text-micro` through Tailwind.
- Financial formatting semantics. `formatFigure` is untouched; only the glyph size of
  its output changes.

## 6. Not done

- Panels, tables, charts and the equity curve below tier 1 have had no mobile
  information architecture. They are in the screenshots and are not assertion-backed.
- Chart dimensions are not asserted.
- Collapsible secondary sections, rearrangeable widgets and saved layouts from the
  brief's personalisation section are not implemented.
- Landscape orientation is untested.
