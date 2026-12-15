/**
 * src/components/blog/mdxComponents.jsx — the element map every article renders with.
 *
 * PASSED AS A `components` PROP, NOT THROUGH MDXProvider. `@mdx-js/react`'s provider would
 * add a runtime dependency and a context read per MDX element; this object is plain data and
 * costs nothing. It is also why `providerImportSource` is unset in mdx.config.mjs.
 *
 * Two elements are wrapped rather than styled, and for the same reason: a code listing and a
 * wide table are the only things in an article that can exceed the 68ch measure. Each gets
 * its own scroll container, so the PAGE never scrolls horizontally -- the defect the visual
 * QA brief calls out first. Both containers are `tabIndex={0}` with an accessible name,
 * because a scrollable region that cannot be reached by keyboard is unreachable for anyone
 * not using a mouse.
 */

/** Syntax highlighting already happened at build time; this only provides the container. */
function Pre(props) {
  return (
    <div
      className="vq-blog__code"
      tabIndex={0}
      role="region"
      aria-label="Code example"
    >
      <pre {...props} />
    </div>
  );
}

function Table(props) {
  return (
    <div
      className="vq-blog__table-wrap"
      tabIndex={0}
      role="region"
      aria-label="Table"
    >
      <table {...props} />
    </div>
  );
}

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
