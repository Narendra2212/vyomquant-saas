/**
 * src/components/legal/CookieConsent.jsx — LEGAL-01
 *
 * Asks before loading Google Analytics and Microsoft Clarity.
 *
 * WHY THIS IS NEEDED RATHER THAN NICE TO HAVE
 * ===========================================
 * Those two scripts used to load on first paint, before any interaction, while
 * the Privacy Policy claimed "We do not use third-party tracking or advertising
 * cookies". Clarity records pointer movement, clicks and scrolling — session
 * replay, not page counting.
 *
 * Signups are open globally and the Privacy Policy now carries GDPR/UK-GDPR
 * rights, so non-essential analytics need consent BEFORE they load. Disclosure
 * is not consent, and a banner that loads the scripts while it asks is not
 * consent either.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO
 * ==================================
 * NO PRE-TICKED BOX, and no styling that makes "Accept" the only obvious
 * action. Reject is a real button of equal prominence, because a choice
 * architecture that buries the refusal is not a free choice and regulators have
 * said so repeatedly.
 *
 * NO COOKIE WALL. Dismissing without choosing leaves analytics denied and the
 * product fully usable. Nothing here blocks access.
 *
 * Sentry is NOT gated by this banner. It is error diagnostics relied on under
 * legitimate interest, declared as such in the Privacy Policy, and configured
 * not to capture credentials. Gating crash reporting behind a banner would lose
 * exactly the crashes of visitors who never answer it.
 */

import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'

import {
  getConsentState,
  needsConsentDecision,
  setAnalyticsConsent,
} from '../../legal/consent'

export default function CookieConsent() {
  // Read on mount rather than at module scope: localStorage is unavailable
  // during SSR and in some sandboxed contexts, and consent.js already answers
  // "unknown" there. Reading in an effect also keeps the first render identical
  // for every visitor, so the banner cannot flash for someone who already chose.
  const [visible, setVisible] = useState(false)
  const bannerRef = useRef(null)

  useEffect(() => {
    setVisible(needsConsentDecision())
  }, [])

  /*
   * UX-D3. THIS BANNER USED TO COVER THE BOTTOM OF EVERY PAGE.
   *
   * It is `fixed … bottom-0 z-[100]`, which takes it out of flow, and nothing reserved the
   * space it occupies — `App.jsx` rendered it as a bare sibling of the shell. So it sat on
   * top of page content: ~100px at 1440x900, on every authenticated route, measured.
   *
   * The people affected are exactly the people who cannot have dismissed it. A returning
   * user decided long ago and never sees it; a first-time user has the bottom of every page
   * hidden until they answer. On `/app/exchange` that band is where `Select an exchange` and
   * `API credentials` begin, so the one page a new user MUST complete had its primary action
   * partly behind a consent dialog.
   *
   * The fix is for the banner to publish its height and for the shell to reserve it. The
   * banner is the only thing that knows whether it is open and how tall it is once its
   * content has wrapped; `<main>` is the thing that owns the scrollable area. A CSS custom
   * property is the narrowest channel between them — no context, no prop drilling through
   * the shell, and `<main>` falls back to `0px` when this component is not mounted at all,
   * which is every page outside the authenticated shell.
   *
   * A `resize` listener rather than a `ResizeObserver`: the height changes when the layout
   * switches between `flex-col` and `md:flex-row`, which is a viewport-width change and
   * nothing else. `ResizeObserver` would be the more general instrument, it is not provided
   * by the jsdom this project pins, and there is no other use of it in `src/` — a new global
   * for a variable that only moves with the viewport is not worth the asymmetry.
   *
   * Keyed on `visible`, so answering the banner runs the cleanup and releases the space in
   * the same commit that unmounts it. An effect with `[]` would leave the property set for
   * the rest of the session, reserving space for a banner that is gone.
   */
  useEffect(() => {
    if (!visible) return undefined

    const publish = () => {
      const el = bannerRef.current
      if (!el) return
      // Rounded UP: a fractional height left a sub-pixel strip of content under the banner.
      const height = Math.ceil(el.getBoundingClientRect().height)
      document.documentElement.style.setProperty('--consent-banner-height', `${height}px`)
    }

    publish()
    window.addEventListener('resize', publish)
    return () => {
      window.removeEventListener('resize', publish)
      document.documentElement.style.removeProperty('--consent-banner-height')
    }
  }, [visible])

  if (!visible) return null

  const decide = (granted) => {
    setAnalyticsConsent(granted)
    setVisible(false)
  }

  return (
    <div
      ref={bannerRef}
      role="dialog"
      aria-live="polite"
      aria-label="Cookie and analytics choice"
      data-testid="cookie-consent"
      className="fixed inset-x-0 bottom-0 z-[100] border-t border-line-default bg-surface-raised/95 px-4 py-3 backdrop-blur md:p-4"
    >
      {/* F3 (docs/redesign/AUDIT.md): on a phone the banner took a large share of the screen.
          Layout only: tighter padding, gap and line height below md, and the two choices side
          by side at equal width. The wording, both controls and their equal weight are
          unchanged, and `--consent-banner-height` is still published from the measured box. */}
      <div className="mx-auto flex max-w-5xl flex-col gap-3 md:flex-row md:items-center md:justify-between md:gap-4">
        <p className="text-xs leading-snug text-content-secondary md:leading-relaxed">
          We use cookies that are necessary to keep you signed in. With your
          agreement we also use{' '}
          <span className="text-content-primary">Google Analytics</span> and{' '}
          <span className="text-content-primary">Microsoft Clarity</span>, which
          measure how the product is used and record page interactions such as
          clicks and scrolling. They are not loaded unless you agree, and you can
          change your mind at any time.{' '}
          <Link to="/legal/privacy" className="text-brand underline">
            Privacy Policy
          </Link>
        </p>

        {/* Equal prominence, deliberately. See the header. */}
        <div className="flex shrink-0 gap-2">
          <button
            type="button"
            onClick={() => decide(false)}
            className="flex-1 rounded-lg border border-line-default px-4 py-2 text-xs font-mono text-content-secondary transition-colors hover:text-content-primary md:flex-none"
          >
            Reject analytics
          </button>
          <button
            type="button"
            onClick={() => decide(true)}
            className="flex-1 rounded-lg border border-brand/40 bg-brand/10 px-4 py-2 text-xs font-mono text-content-primary transition-colors hover:bg-brand/20 md:flex-none"
          >
            Accept analytics
          </button>
        </div>
      </div>
    </div>
  )
}

/**
 * A footer control for changing the decision later.
 *
 * The Privacy Policy promises consent can be withdrawn at any time. A banner
 * that only ever appears once cannot deliver that, so the promise needs a
 * permanent control to be true.
 */
export function CookieSettingsLink({ className = '' }) {
  const [state, setState] = useState('unknown')

  useEffect(() => {
    setState(getConsentState())
  }, [])

  const label =
    state === 'granted'
      ? 'Analytics: on'
      : state === 'denied'
        ? 'Analytics: off'
        : 'Cookie settings'

  return (
    <button
      type="button"
      onClick={() => {
        const next = state !== 'granted'
        setAnalyticsConsent(next)
        setState(next ? 'granted' : 'denied')
        if (!next) {
          // Withdrawal cannot unload a tag the browser already executed; only a
          // reload does. Say so rather than implying a clean revocation — the
          // Privacy Policy carries the same caveat.
           
          window.alert(
            'Analytics turned off. No further data will be sent. Reload the page '
              + 'to fully unload scripts that were already running.',
          )
        }
      }}
      className={className || 'hover:text-content-primary transition-colors'}
    >
      {label}
    </button>
  )
}
