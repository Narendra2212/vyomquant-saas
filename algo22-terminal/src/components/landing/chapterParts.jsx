/**
 * Shared pieces for the landing page's chapters (direction B, docs/redesign/IDENTITY.md D11).
 *
 * The hero's strategy graph is the page's outline. Each chapter opens on a still "crop" of
 * the graph's five lanes, with the lanes that chapter is about lit in their stage hue and the
 * rest dimmed. This is the only device that repeats; there are no eyebrow labels. A chapter
 * heading says what it covers, and the lit lane says where it sits in the graph.
 *
 * Every hue class is written out in full, because Tailwind v4 scans source as text and an
 * interpolated `text-${hue}` would emit no CSS.
 */

import { Link } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'

/** The builder's five lanes, in order, with the hues `design/semantic.js` STAGE_BANDS gives them. */
export const LANES = [
  { id: 'data', label: 'Market data', lit: 'border-status-neutral' },
  { id: 'transform', label: 'Transform', lit: 'border-brand' },
  { id: 'logic', label: 'Logic', lit: 'border-status-warning' },
  { id: 'model', label: 'Model', lit: 'border-status-neutral' },
  { id: 'action', label: 'Action', lit: 'border-status-live' },
]

/**
 * The still crop. Decorative for assistive technology: the chapter heading already names the
 * subject, and a list of five lane names read before every heading would be noise.
 *
 * The lit lane is marked by its stage-hue top edge and weight, not by dimming the others:
 * `content-muted` on `surface-raised` measured 3.01:1 at this size, under the 4.5:1 minimum,
 * and hue text at 10px is no better, so both states use text tokens that pass.
 */
export function LaneCrop({ lit = [] }) {
  return (
    <ol className="mb-6 flex flex-wrap gap-1.5" aria-hidden="true">
      {LANES.map((lane) => {
        const on = lit.includes(lane.id)
        return (
          <li
            key={lane.id}
            className={`rounded-md border-t-2 bg-surface-raised px-2.5 py-1 font-mono text-micro ${
              on
                ? `${lane.lit} font-semibold text-content-primary`
                : 'border-line-default text-content-secondary'
            }`}
          >
            {lane.label}
          </li>
        )
      })}
    </ol>
  )
}

/** One chapter band. */
export function Chapter({ id, lit, title, intro, tone = 'canvas', children }) {
  const surface = tone === 'panel' ? 'bg-surface-panel/40' : 'bg-surface-canvas'
  return (
    <section
      id={id}
      aria-labelledby={`${id}-heading`}
      className={`scroll-mt-20 border-t border-line-default py-20 lg:py-24 ${surface}`}
    >
      <div className="section-container">
        <div className="section-inner">
          <div className="max-w-3xl">
            <LaneCrop lit={lit} />
            <h2 id={`${id}-heading`} className="text-3xl font-black tracking-tight text-content-primary sm:text-4xl">
              {title}
            </h2>
            {intro ? (
              <p className="mt-5 text-lg leading-relaxed text-content-secondary">{intro}</p>
            ) : null}
          </div>
          {children}
        </div>
      </div>
    </section>
  )
}

/** A capability pillar: the four that used to sit together in `TrustSection`. */
export function Pillar({ icon: Icon, title, body, points, tone }) {
  return (
    <article className={`rounded-2xl border border-line-default bg-surface-raised p-7 transition-colors duration-150 sm:p-8 ${tone.hover}`}>
      <span className={`mb-6 inline-flex h-12 w-12 items-center justify-center rounded-xl border ${tone.ring} ${tone.wash}`}>
        <Icon className={`h-5 w-5 ${tone.icon}`} aria-hidden="true" />
      </span>
      <h3 className="text-xl font-bold tracking-tight text-content-primary">{title}</h3>
      <p className="mt-3 text-base leading-relaxed text-content-secondary">{body}</p>
      <ul className="mt-6 flex flex-wrap gap-2">
        {points.map((point) => (
          <li
            key={point}
            className="rounded-full border border-line-default bg-surface-inset px-3 py-1 text-xs font-medium text-content-secondary"
          >
            {point}
          </li>
        ))}
      </ul>
    </article>
  )
}

/** A smaller capability card. */
export function Fact({ icon: Icon, title, body }) {
  return (
    <article className="rounded-2xl border border-line-default bg-surface-panel p-6 transition-colors duration-150 hover:border-line-strong">
      <div className="mb-3 flex items-center gap-2.5">
        <Icon className="h-4 w-4 shrink-0 text-content-secondary" aria-hidden="true" />
        <h3 className="text-base font-bold text-content-primary">{title}</h3>
      </div>
      <p className="text-sm leading-relaxed text-content-secondary">{body}</p>
    </article>
  )
}

/** A titled panel of product detail. The title is the panel's real name, not a window chrome. */
export function Panel({ title, children }) {
  return (
    <div className="rounded-xl border border-line-default bg-surface-canvas p-5 sm:p-6">
      <p className="mb-3 text-xs font-semibold uppercase tracking-wider text-content-secondary">
        {title}
      </p>
      {children}
    </div>
  )
}

/** The explanation beside a panel, with its link into signup. */
export function Aside({ title, body, cta }) {
  return (
    <div>
      <h3 className="text-2xl font-bold tracking-tight text-content-primary">{title}</h3>
      <p className="mt-3 text-body leading-relaxed text-content-secondary">{body}</p>
      <Link
        to="/signup"
        className="mt-5 inline-flex items-center gap-1.5 text-sm font-bold text-brand hover:underline"
      >
        {cta}
        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
      </Link>
    </div>
  )
}

/** Hue sets, written out in full for Tailwind's text scan. */
export const TONES = {
  brand: { icon: 'text-brand', wash: 'bg-brand-wash', ring: 'border-brand/30', hover: 'hover:border-brand/40' },
  warning: {
    icon: 'text-status-warning',
    wash: 'bg-status-warning-wash',
    ring: 'border-status-warning/30',
    hover: 'hover:border-status-warning/40',
  },
  paper: { icon: 'text-env-paper', wash: 'bg-env-paper-wash', ring: 'border-env-paper/30', hover: 'hover:border-env-paper/40' },
  profit: {
    icon: 'text-status-profit',
    wash: 'bg-status-profit-wash',
    ring: 'border-status-profit/30',
    hover: 'hover:border-status-profit/40',
  },
}
