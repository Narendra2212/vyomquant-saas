/**
 * brand/ShareLinks.jsx — share the current public page to X, LinkedIn or Reddit.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THREE TARGETS, NOT FIVE, AND THE TWO MISSING ONES ARE NOT AN OVERSIGHT
 * ═══════════════════════════════════════════════════════════════════════════
 * Instagram publishes no web share intent — it accepts no URL parameter at all, so a "share to
 * Instagram" control can only open instagram.com, which is a button that pretends to do
 * something. YouTube is not a sharing destination. `shareTargets()` in `lib/socialLinks.js`
 * returns the three that have real, documented intent endpoints, and this component renders
 * whatever that function returns rather than deciding for itself.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * WHERE THIS IS AND IS NOT MOUNTED
 * ═══════════════════════════════════════════════════════════════════════════
 * Public marketing surfaces only. It is NOT on `/app/*`: a share control beside a kill switch,
 * a position table or a deploy confirmation is clutter at best, and at worst it is one
 * mis-click away from a trader posting their own screen. `App.jsx`'s authenticated `<main>`
 * carries `data-clarity-mask="true"` precisely because the text inside the shell is the
 * sensitive part of this product — that judgement applies to sharing too.
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * THE URL IS READ AT CLICK TIME, NOT AT RENDER TIME
 * ═══════════════════════════════════════════════════════════════════════════
 * `useMemo` over `window.location.href` would freeze the URL at mount. This is a single-page
 * app: the landing page mounts once at `/` and a reader can be deep-linked to `#community` or
 * arrive from `/marketplace` without this component remounting, so a memoised href would share
 * the wrong page. The targets are therefore computed on every render from props, and the props
 * default to the canonical origin rather than to whatever the address bar happens to hold —
 * `index.html` declares `https://vyomquant.in/` as the canonical URL, and a share of a URL
 * carrying a tracking query string is a worse artefact than a share of the canonical one.
 */

import { Share2 } from 'lucide-react'

import { shareTargets } from '../../lib/socialLinks'

import SocialMediaIcon from './SocialMediaIcon'

/**
 * `index.html`'s `<link rel="canonical">` and `og:url`. Written here because this module cannot
 * read the document head's canonical at build time and guessing from `location.origin` would
 * share a staging or preview host as though it were production.
 */
export const CANONICAL_ORIGIN = 'https://vyomquant.in/'

/**
 * Share controls for a public page.
 *
 * @param {Object} props
 * @param {string} [props.url] The URL to share. Defaults to the canonical origin.
 * @param {string} [props.title] The share text.
 * @param {string} [props.heading] Visible label to the left of the controls. `null` for none.
 * @param {string} [props.className]
 */
export default function ShareLinks({
  url = CANONICAL_ORIGIN,
  title = 'VyomQuant — build, backtest and automate crypto trading strategies',
  heading = 'Share VyomQuant',
  className = '',
}) {
  const targets = shareTargets(url, title)

  return (
    <div className={`flex flex-wrap items-center gap-3 ${className}`.trim()} data-brand="share">
      {heading === null ? null : (
        <span className="inline-flex items-center gap-2 text-body text-content-secondary">
          <Share2 className="h-4 w-4 text-brand" aria-hidden="true" />
          {heading}
        </span>
      )}
      <ul className="flex items-center gap-2" aria-label="Share this page">
        {targets.map((target) => {
          // The accessible name states the DESTINATION and the subject, because "Share" five
          // times over tells a screen-reader user nothing about which control they are on.
          const name = `Share VyomQuant on ${target.name}`
          return (
            <li key={target.platform}>
              <a
                href={target.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={name}
                title={name}
                data-share-platform={target.platform}
                className={
                  'flex h-8 w-8 items-center justify-center rounded-lg border '
                  + 'border-line-default text-content-secondary transition-colors duration-150 '
                  + 'hover:border-brand/40 hover:bg-brand-wash hover:text-brand'
                }
              >
                <SocialMediaIcon platform={target.platform} size={15} />
              </a>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
