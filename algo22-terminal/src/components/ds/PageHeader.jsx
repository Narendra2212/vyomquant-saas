/**
 * ═══════════════════════════════════════════════════════════════════════════
 * ds/PageHeader — the page's title, and the block whose height never moves
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * vyomquant-ui-redesign task 6.23. design.md §5.1, §6.2.
 * Requirements 1.2, 2.2. Property P2.
 *
 * Replaces `SectionH` from `ui-legacy/primitives.jsx` (used in `Portfolio`,
 * `TradeHistory` and `Strategies`) and every page's hand-rolled title row.
 *
 * ═══ THE FIXED 64px IS THE POINT ═══
 *
 * This block is exactly {@link PAGE_HEADER_HEIGHT_PX}px tall for every combination of
 * every prop. Not "about 64px", not "64px when it has a subtitle": the root carries
 * `height` and `box-sizing: border-box` as an inline style, so no content it is given
 * and no class a caller passes can change it.
 *
 * Requirement 2.2 says navigating between two in-scope pages must produce no layout
 * shift of shell elements, and Property P2 asserts shell geometry is invariant across
 * route changes. A header that grew by 18px on the pages that happen to have a subtitle
 * would move the entire content region down on every navigation into and out of them —
 * and §6.2's route-level `Suspense` fallback makes it worse, because the fallback
 * renders a `PageHeader` with a title and nothing else, so a page with a subtitle would
 * jump the moment its lazy chunk resolved. Reserving the space unconditionally is what
 * removes the jump.
 *
 * ═══ WHY THE HEIGHT IS STRUCTURAL AND NOT ARITHMETIC ═══
 *
 * A fixed height on the root is only half an invariant: if the content inside it can
 * exceed 64px it merely clips instead of growing, and clipped text is a defect. So the
 * layout is arranged so that no optional prop can add a row:
 *
 *   Row 1 — the breadcrumb, when present.       `--text-micro` → 16px
 *   Row 2 — the `<h1>`, the environment badge and the subtitle, on ONE line.
 *                                                `--text-page` → 32px
 *   Right — `meta` and `actions`, on ONE line, vertically centred.
 *
 * Worst case on the left is 16 + 32 = 48px inside a 64px box. `subtitle` sits beside
 * the title rather than beneath it, and `meta` sits beside `actions` rather than
 * beneath them, precisely so that neither can contribute height — the two props
 * design.md §5.1 names in its "whether or not" clause are the two that were most
 * tempting to stack. Both truncate instead, which loses characters rather than
 * position, and only when the viewport is genuinely too narrow for them.
 *
 * `overflow: hidden` is the backstop for the one thing this cannot control: a caller's
 * own `actions` node. A 60px-tall action cluster clips rather than moving the page.
 *
 * ═══ ONE `<h1>` PER PAGE ═══
 *
 * `title` is required and renders the page's only `<h1>` — it is the accessible name of
 * the whole route, so it is not optional and it is not a `<div>`. It is also not the
 * place for asynchronous data: pass the ROUTE's title (`'Strategy'`), not the entity's
 * name, and put the entity in `breadcrumb`'s last entry, which is allowed to arrive
 * late. §6.2's `Suspense` fallback resolves the same title out of `navigation.js`, so
 * the heading is identical before and after the chunk loads.
 *
 * ═══ `undefined` AND `null` MEAN DIFFERENT THINGS FOR `environment` ═══
 *
 * `ds/Panel`'s distinction, for the same reason. Omitting `environment` means this page
 * is not about a single trading environment and no badge is rendered. Passing `null`
 * means the server did not report one, and renders `ENVIRONMENT UNCONFIRMED` — never a
 * guess. See `ds/TradingEnvironmentBadge`.
 */

import { Link, useInRouterContext } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';

import { assertContract, hasText } from './devAssert';
import { TradingEnvironmentBadge } from './TradingEnvironmentBadge';

/**
 * The reserved height, in pixels (design.md §5.1).
 *
 * Exported as the one place this number is written down: the shell (task 8.5) renders a
 * `PageHeader` in its route `Suspense` fallback and Property P2 asserts the geometry
 * across route changes, and a second copy of `64` in either of them would be a second
 * copy of the contract.
 */
export const PAGE_HEADER_HEIGHT_PX = 64;

/**
 * The mobile-only secondary row's height. REQUIREMENT 2.2, AS AMENDED (MOBILE-RO-02).
 *
 * ═══ WHY A SECOND ROW EXISTS ═══
 *
 * A 64px single row cannot hold breadcrumb + title + environment chip + subtitle + meta +
 * actions in the 284px content column a 390px phone gives. Measured: `/app/signal-trace`
 * needed 628px of header and clipped 344px of it; `/app/trades` 518px; `/app/dashboard`
 * 423px. The casualty was always the trailing group — the status context a trader most
 * needs on a phone.
 *
 * Two CSS-only fixes were tried first and both measured as regressions (relaxing the
 * `<h1>`'s `shrink-0` introduced overflow at 320px; letting the trailing group shrink made
 * four routes worse, signal-trace 344px → 438px). Neither created room; they redistributed
 * which content was cut. The constraint is structural, so the fix is structural.
 *
 * ═══ WHY THE HEIGHT IS UNCONDITIONAL ═══
 *
 * This row renders at mobile widths WHETHER OR NOT it has content, exactly as the 64px
 * block is 64px "not 'about 64px', not '64px when it has a subtitle'".
 *
 * That is what makes the amendment safe. `App.jsx`'s `ShellRouteFallback` renders
 * `<PageHeader title={title} />` with NO `secondary` while a lazy chunk loads. Had this
 * row's presence depended on content, the fallback would reserve 64px and the resolved
 * page 104px, shifting every mobile route transition by 40px — the precise defect
 * Requirement 2.2 exists to prevent, reintroduced by the fix for it.
 *
 * Because the fallback renders THE SAME COMPONENT, an unconditional row means the two
 * geometries match BY CONSTRUCTION rather than by a second measurement someone has to keep
 * in step. There is no number to synchronise.
 *
 * 40px is `token.space.10` (2.5rem). It clears the 24px WCAG 2.2 SC 2.5.8 target floor for
 * a control placed in it, without taking the vertical room a phone needs for figures.
 */
export const PAGE_HEADER_SECONDARY_HEIGHT_PX = 40;

/**
 * Geometry that must not be overridable.
 *
 * Inline rather than a `h-16` utility for two reasons: an inline style beats a utility
 * class, so `className="h-auto"` cannot quietly undo Requirement 2.2; and it is
 * readable without a stylesheet, so the unit tests and Property P2 can assert the
 * height in jsdom rather than needing a browser.
 */
/**
 * MOBILE-RO-02. The secondary row's geometry, mirroring {@link FIXED_BLOCK}'s discipline.
 *
 * Same four properties and the same reasons: a fixed `height` with `border-box` so padding
 * cannot add to it, `overflow: hidden` as the backstop for a long value, and
 * `flexShrink: 0` because this renders as a sibling flex item in the page's `flex-col`
 * scroll container and `overflow: hidden` would otherwise let it collapse to 0 on a short
 * viewport — which would shift the content below it.
 */
const SECONDARY_FIXED_BLOCK = Object.freeze({
  height: `${PAGE_HEADER_SECONDARY_HEIGHT_PX}px`,
  boxSizing: 'border-box',
  overflow: 'hidden',
  flexShrink: 0,
});

const FIXED_BLOCK = Object.freeze({
  height: `${PAGE_HEADER_HEIGHT_PX}px`,
  // Without this, any vertical padding would be added to the 64px.
  boxSizing: 'border-box',
  // The backstop for a caller's own `actions` node. See the docblock.
  overflow: 'hidden',
  // Never shrink. Every page renders this as the first child of a `flex-col` scroll
  // container, and `overflow: hidden` drops a flex item's automatic minimum height to 0 —
  // so on a short viewport (a zoomed-in browser: 150% on a 1440×900 screen is 960×600)
  // the column squeezed the header to ZERO height and the page title disappeared under
  // the app bar. A fixed block has to be fixed in the flex axis too.
  flexShrink: 0,
});

/**
 * The breadcrumb trail. `to` is an in-app route, so it is a `Link` inside a router and a
 * plain anchor outside one — `ds/ActionControl`'s precedent, for its reason: a primitive
 * that hard-fails without a router cannot be rendered in isolation, and both this
 * component's unit tests and the shell's property test render it bare.
 *
 * The LAST entry is the current page. It is never a link, whether or not it carries a
 * `to`, and it carries `aria-current="page"`.
 *
 * An entry with no label is dropped rather than rendered or reported. That is the one
 * silent failure in this file and it is deliberate: the last crumb is usually an
 * entity's name, which arrives from a request, and a crumb that is missing while the
 * name is loading is honest — inventing a placeholder or logging an error on every
 * detail page's first render would both be worse.
 */
function Breadcrumb({ trail }) {
  const inRouter = useInRouterContext();
  const crumbs = trail.filter((entry) => entry && typeof entry === 'object' && hasText(entry.label));
  if (crumbs.length === 0) return null;

  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1 text-micro text-content-secondary">
        {crumbs.map((entry, index) => {
          const isCurrent = index === crumbs.length - 1;
          const linked = !isCurrent && hasText(entry.to);
          return (
            <li key={`${index}-${entry.label}`} className="flex min-w-0 items-center gap-1">
              {index > 0 ? (
                <ChevronRight
                  size={10}
                  strokeWidth={2}
                  aria-hidden="true"
                  className="shrink-0 text-content-muted"
                />
              ) : null}
              {linked ? (
                inRouter ? (
                  <Link to={entry.to} className="truncate hover:text-content-primary">
                    {entry.label}
                  </Link>
                ) : (
                  <a href={entry.to} className="truncate hover:text-content-primary">
                    {entry.label}
                  </a>
                )
              ) : (
                <span
                  className={isCurrent ? 'truncate text-content-primary' : 'truncate'}
                  aria-current={isCurrent ? 'page' : undefined}
                >
                  {entry.label}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/**
 * The page header.
 *
 * @param {Object} props
 * @param {string} props.title Required. The page's `<h1>`, at `--text-page`. The route's
 *   title, not an entity's name — see the docblock.
 * @param {string} [props.subtitle] One line of qualification, beside the title.
 * @param {'LIVE'|'PAPER'|'BACKTEST'|null} [props.environment] Renders
 *   `ds/TradingEnvironmentBadge` inline. Omit when the page is not about one
 *   environment; pass `null` when the server did not report one.
 * @param {Array<{label: string, to?: string}>} [props.breadcrumb] The trail. The last
 *   entry is the current page and is never a link.
 * @param {React.ReactNode} [props.actions] The right-aligned action cluster —
 *   `ds/CommandButton`s.
 * @param {React.ReactNode} [props.meta] A timestamp or count, beside the actions.
 * @param {string} [props.className] Appended. Cannot change the reserved height.
 */
export function PageHeader({
  title,
  subtitle,
  // Destructured without a default so `undefined` stays distinguishable from `null`.
  environment,
  breadcrumb,
  actions,
  meta,
  /**
   * MOBILE-RO-02. Content for the mobile-only secondary row, rendered BELOW the fixed 64px
   * block and only below `token.breakpoint.tablet` (768px).
   *
   * OPT-IN BY DESIGN. The row's HEIGHT is reserved whether or not this is passed — that is
   * what keeps `ShellRouteFallback` and the resolved page the same height — but its
   * CONTENT is a page's choice, so a page that passes nothing adds no rendered text and
   * stays within its `standing-prose` budget.
   *
   * An earlier draft re-rendered `meta` here instead. Two guards rejected it and both were
   * right: `standing-prose` counts RENDERED text via `textContent`, which includes
   * `display:none` subtrees, so the duplicate counted twice and pushed three pages over
   * budgets under an active reduction ratchet; and `PageHeader`'s own suite caught
   * `getByText` becoming ambiguous. `actions` was never duplicated for a sharper reason —
   * `display:none` hides a subtree from the viewport and the accessibility tree, but React
   * still mounts it and holds its state, and two live instances of a request-issuing
   * control is not a cosmetic risk in a trading app.
   *
   * ───────────────────────────────────────────────────────────────────────────────────
   * MOBILE-RO-03. THIS NOW ACCEPTS AN INTERACTIVE CONTROL, narrowing an earlier
   * "presentational content only" rule that was broader than its own reasoning.
   *
   * Both objections above are objections to DUPLICATION, not to interactivity: each is a
   * statement about what happens when the same node is rendered in two places at once. A
   * page that renders a control in EXACTLY ONE slot — `meta` at `md` and wider, `secondary`
   * below it, chosen from `useViewportAccess().viewport` — trips neither. The text is
   * counted once because it exists once, and there is only ever one mounted instance to
   * issue a request.
   *
   * SO THE RULE IS "RENDERED ONCE", NOT "NOT INTERACTIVE". Passing the same element to both
   * `meta` and `secondary` is still forbidden, and for the original reasons.
   *
   * WHAT BELONGS HERE: reads. The Dashboard's environment and equity-period selectors, a
   * ledger switch, a filter. Not mutations — the read-only tier withholds writes, and a
   * control that cannot work must not be presented as though it can.
   * ───────────────────────────────────────────────────────────────────────────────────
   */
  secondary,
  className = '',
  style,
  ...rest
}) {
  assertContract(
    hasText(title),
    'PageHeader: `title` is required — it renders the page\'s only `<h1>` and is the '
      + 'accessible name of the route (Requirement 18.4). Pass the ROUTE title, resolved from '
      + '`shell/navigation.js`, rather than a value that arrives from a request; an entity\'s '
      + 'name belongs in `breadcrumb`\'s last entry, which may arrive late.',
  );

  const trail = Array.isArray(breadcrumb) ? breadcrumb : [];
  const showsEnvironment = environment !== undefined;

  return (
    <>
    <header
      data-ds="page-header"
      className={`flex w-full min-w-0 items-center justify-between gap-4 ${className}`.trim()}
      {...rest}
      // Spread LAST within the style object, so a caller's own style survives but
      // cannot reopen Requirement 2.2 by setting a height of its own.
      style={{ ...style, ...FIXED_BLOCK }}
    >
      <div className="flex min-w-0 flex-col justify-center">
        {trail.length > 0 ? <Breadcrumb trail={trail} /> : null}
        <div className="flex min-w-0 items-center gap-3">
          {/* Rendered only when there is a title: an empty `<h1>` is a worse accessible
              name than none, and inventing one would be worse still. The block keeps
              its height either way, which is what the route transition depends on. */}
          {/* `min-w-0` AND shrinkable, which `truncate` REQUIRES to do anything.

              MOBILE-RO-03 follow-up. This was `shrink-0 truncate`, and those two fight:
              `shrink-0` refuses to give up width, so the ellipsis never engages and the
              title instead OVERLAPS whatever sits beside it. That was invisible while the
              trailing control group was also `shrink-0` — both boxes held their size and
              the header simply overflowed, which the overflow diagnostic caught. Once that
              group was allowed to shrink, the title became the only rigid box in the row
              and "Command Center" collided with the Dashboard's environment chips at 390px.

              A collision is not an overflow: nothing extends past the viewport, so
              `scrollWidth`, `USER-SCROLLABLE-X` and the unclipped-element count all stayed
              at zero and reported the header as fixed. It took a screenshot to see it. */}
          {/*
              `md:shrink-0` IS LOAD-BEARING, and leaving it off was a real regression.

              An earlier form of this fix dropped `shrink-0` unconditionally, which fixed the
              phone collision and quietly broke TABLET: at 768px the Dashboard's title
              rendered as "Co...", because the title was now the box that yielded when the
              subtitle, the environment badge, two chip groups and Refresh all shared the row.
              That contradicted the claim this work rests on — that `md:` leaves tablet and
              wider byte-for-byte unchanged — and it was found by screenshotting 768px rather
              than by any test.

              So the shrinkability is scoped to the phone, where it is the lesser of two
              evils. Below `md` the title yields and truncates, because an overlapping title
              is worse than a shortened one. At `md` and wider `shrink-0` returns and the
              title holds its full width exactly as it always did.
          */}
          {hasText(title) ? (
            <h1 className="min-w-0 truncate text-page font-semibold text-content-primary md:shrink-0">{title}</h1>
          ) : null}
          {showsEnvironment ? (
            <TradingEnvironmentBadge environment={environment} variant="chip" />
          ) : null}
          {/* Beside the title, never beneath it — see the docblock.

              MOBILE-RO-03. WITHHELD BELOW `md`, because at 390px it was competing with the
              page's own `<h1>`. The row has to hold the title, the environment badge, the
              subtitle and the page's controls inside a 284px content column, and with every
              box shrinkable the loser was the title: "Command Center" truncated to "C..".
              A page whose heading is two characters has lost its orientation, and the
              subtitle is the cheapest thing in the row to give up — it is descriptive prose
              ("Capital, exposure and execution across this account"), while the title is
              the route's accessible name.

              An earlier attempt at this measured as having NO effect and was reverted. That
              was correct at the time and is worth recording: the trailing control group was
              still `shrink-0` then, so the width freed by hiding the subtitle was simply
              taken by that group rather than by the title, and the measurement moved by
              exactly zero. It works now only because the group shrinks.

              `display: none` keeps the text in `textContent`, so the `standing-prose`
              budget is unchanged — this hides prose that was already counted rather than
              adding any. */}
          {hasText(subtitle) ? (
            <p className="hidden truncate text-body text-content-secondary md:block">{subtitle}</p>
          ) : null}
        </div>
      </div>

      {/* One row: `meta` cannot add height because it shares the actions' line, and its
          line box is shorter than a control's.

          ═══ MOBILE-RO-03. WHY THIS GROUP SCROLLS BELOW `md` ═══

          `shrink-0` alone CLIPPED on every read-only route. Measured at 390px, where the
          content column is 284px: `/app/signal-trace` overflowed by 344px, `/app/trades`
          by 234px, `/app/dashboard` by 139px, `/app/strategies` by 65px, and
          `/app/paper-trading` by 11px. The group never shrank, so whatever did not fit
          simply left the box.

          THE CONTROLS HERE ARE READS, NOT MUTATIONS, which is what rules out hiding them.
          An audit of all six read-only routes found: Refresh (re-issues the page's reads),
          the Dashboard's environment and equity-period selectors, Trade History's ledger
          switch, and Signal Trace's strategy filter. Not one of them writes. Hiding them
          below `md` would therefore remove monitoring capability from the exact tier that
          exists to monitor — a phone user could no longer tell live from paper on the
          Dashboard, nor filter a signal list — while removing no risk at all, because the
          mutating controls live in the page's panels and tables rather than up here. The
          read-only tier withholds writes; it is not supposed to withhold reads.

          SCROLLING RATHER THAN WRAPPING because the 64px `FIXED_BLOCK` is a contract the
          route transition depends on (Requirement 2.2). Wrapping would push this group onto
          a second line and make the header taller than the fallback, which is the shift the
          contract exists to prevent. A contained scroll region changes no geometry.

          NOT A HORIZONTAL-OVERFLOW REGRESSION under Requirement 17.1. That requirement is
          about the DOCUMENT scrolling sideways; `overflow-x-auto` here creates a nested
          scroll container, so `document.scrollingElement` stays unscrollable and the
          `sweep` guard's `USER-SCROLLABLE-X` measurement is unaffected.

          `md:` restores the original box exactly, so tablet and wider render byte-for-byte
          as before — `shrink-0` returns and the overflow rule goes back to `visible`, which
          matters because `overflow-x` other than `visible` forces `overflow-y` to compute to
          `auto`, and a popover opened from a control in here must not be clipped at the
          widths where there is room for one. */}
      <div className="flex min-w-0 shrink items-center gap-3 overflow-x-auto md:shrink-0 md:overflow-x-visible">
        {meta ? <div className="text-micro text-content-secondary">{meta}</div> : null}
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </div>
    </header>

    {/*
      ═══ THE MOBILE SECONDARY ROW — Requirement 2.2 as amended (MOBILE-RO-02) ═══

      `md:hidden`, so it exists only below `token.breakpoint.tablet` (768px) — the same
      floor `shell/ResponsiveGate` uses for the read-only tier, and Tailwind's `md`
      resolves to exactly that. Desktop and tablet render byte-for-byte as before: this
      element is `display: none` for them.

      ITS HEIGHT IS UNCONDITIONAL, which is the whole reason the amendment is safe.
      `ShellRouteFallback` renders `<PageHeader title={title} />` with no `secondary`, so a
      content-dependent row would make the fallback 64px and the resolved page 104px and
      shift every mobile route transition by 40px. Same component, same unconditional
      geometry, no number to keep in sync. See `PAGE_HEADER_SECONDARY_HEIGHT_PX`.

      Nothing is moved here and nothing is duplicated — see the `secondary` prop's doc for
      the two guards that rejected the alternative.

      `border-b border-line-subtle` separates it from page content without implying it is
      part of the scrolling body. `truncate` keeps a long value from reopening the overflow
      this row exists to close.
    */}
    <div
      data-ds="page-header-secondary"
      /* `lg:hidden`, RAISED FROM `md:hidden` (MOBILE-RO-05).
      
         At `md:` this row vanished at exactly 768px while the page's controls moved back
         into the 64px row — and they do not fit there until about 820px. The visible result
         was the LIVE badge drawn on top of the environment chip group in a 52px-wide band,
         which the fixture matrix reported as clean for the whole of this work because the
         probe only tested overlap against the `<h1>`.
      
         The height stays UNCONDITIONAL below the breakpoint, which is what keeps
         `ShellRouteFallback` and the resolved page the same height; raising the breakpoint
         moves where the row stops existing, not whether its geometry is predictable. */
      className="flex w-full min-w-0 items-center justify-between gap-3 border-b border-line-subtle lg:hidden"
      style={SECONDARY_FIXED_BLOCK}
    >
      {/* `overflow-x-auto` rather than `truncate`, now that this may host a control
          (MOBILE-RO-03). An ellipsis is the right failure for a sentence and the wrong one
          for a chip group — a truncated control is one a trader cannot reach, where a
          scrolled one is merely one they must scroll to. Same argument, and the same
          mechanism, as the primary row's control group above. */}
      {secondary ? (
        <div className="min-w-0 flex-1 overflow-x-auto text-micro text-content-secondary">{secondary}</div>
      ) : (
        /* An empty cell, not an absent one: the row's height is reserved either way, and a
           flex container with no children still resolves to the same box. Rendered
           explicitly so a reader sees the reservation is deliberate. */
        <div className="min-w-0 flex-1" aria-hidden="true" />
      )}
    </div>
    </>
  );
}

export default PageHeader;
