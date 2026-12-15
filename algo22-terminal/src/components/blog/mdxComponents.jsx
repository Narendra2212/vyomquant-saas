/**
 * src/components/blog/mdxComponents.jsx — the element map every article renders with.
 *
 * PASSED AS A `components` PROP, NOT THROUGH MDXProvider. `@mdx-js/react`'s provider would add
 * a runtime dependency and a context read per MDX element; this object is plain data and costs
 * nothing. It is also why `providerImportSource` is unset in mdx.config.mjs.
 *
 * Two elements are wrapped rather than styled, for the same reason: a code listing and a wide
 * table are the only things in an article that can exceed the 68ch measure. Each gets its own
 * scroll container, so the PAGE never scrolls horizontally -- the defect the visual QA brief
 * names first.
 *
 * ON THE `no-noninteractive-tabindex` SUPPRESSION BELOW
 * ----------------------------------------------------
 * `tabIndex={0}` on these two containers IS THE WCAG 2.1.1 FIX, not a violation of it. A
 * horizontally scrollable region has to be reachable by keyboard or its overflowed content is
 * unreachable for anyone not using a mouse; axe-core reports the absence of exactly this as
 * `scrollable-region-focusable`, and `tabindex="0"` with `role="region"` plus an accessible
 * name is the documented remedy.
 *
 * The lint rule's heuristic -- tabindex belongs only on interactive elements -- has no notion
 * of a scroll container, so it is wrong in this specific case. Suppressed narrowly, with a
 * reason, rather than by deleting the attribute: that would trade a lint error for a real
 * accessibility failure, which is the opposite of the trade worth making. The behaviour is
 * asserted in tests/unit/blogRoutes.test.jsx, and `14 Accessibility` sweeps the rendered page.
 */

/* eslint-disable jsx-a11y-x/no-noninteractive-tabindex -- see the header: tabindex on a
   scrollable region is the WCAG 2.1.1 remedy, and the rule cannot tell a scroll container
   from a decorative div. Re-enabled immediately after the two containers. */

/** Syntax highlighting already happened at build time; this only provides the container. */
function Pre(props) {
  return (
    <div className="vq-blog__code" tabIndex={0} role="region" aria-label="Code example">
      <pre {...props} />
    </div>
  );
}

function Table(props) {
  return (
    <div className="vq-blog__table-wrap" tabIndex={0} role="region" aria-label="Table">
      <table {...props} />
    </div>
  );
}

/* eslint-enable jsx-a11y-x/no-noninteractive-tabindex */

/**
 * A callout. `risk` is the only one that uses the warning colour.
 *
 * In this subject a yellow box means "this can lose you money", so the token is not spent on
 * emphasis, tips or asides -- see the colour system in the design system document.
 */
export function Callout({ kind = 'note', title, children }) {
  const variant = kind === 'risk' ? 'risk' : 'note';
  const label = title ?? (variant === 'risk' ? 'Risk' : 'Note');
  return (
    <aside className={`vq-blog__callout vq-blog__callout--${variant}`}>
      <strong className="vq-blog__callout-label">{label}</strong>
      {children}
    </aside>
  );
}

/** An image with a required caption. Articles have no decorative images. */
export function Figure({ src, alt, caption }) {
  return (
    <figure>
      <img src={src} alt={alt} loading="lazy" decoding="async" />
      {caption ? <figcaption>{caption}</figcaption> : null}
    </figure>
  );
}

/** A references list, rendered as real markup so citations are machine-readable. */
export function References({ items = [] }) {
  if (items.length === 0) return null;
  return (
    <>
      <h2 id="references">References</h2>
      <ol>
        {items.map((item) => (
          <li key={item.href ?? item.text}>
            {item.href
              ? <a href={item.href} rel="noopener noreferrer">{item.text}</a>
              : item.text}
          </li>
        ))}
      </ol>
    </>
  );
}

export const mdxComponents = {
  pre: Pre,
  table: Table,
  Callout,
  Figure,
  References,
};

export default mdxComponents;
