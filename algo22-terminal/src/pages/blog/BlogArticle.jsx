/**
 * src/pages/blog/BlogArticle.jsx — the reading experience.
 *
 * THE DRAFT ESCAPE HATCH IS GUARDED BY `import.meta.env.DEV`. An author needs to preview an
 * unpublished article, and the brief requires the interface to be testable without publishing
 * anything; `includeDrafts` is how both happen. Vite replaces `import.meta.env.DEV` with
 * `false` at build time, so the branch is dead code in the production bundle and the draft is
 * unreachable in production no matter what URL is requested.
 *
 * THE TABLE OF CONTENTS IS READ FROM THE RENDERED PROSE, never from frontmatter. `rehype-slug`
 * has already put stable ids on the headings at build time, so the panel links to what the
 * reader can actually see; a `toc:` array would be a second copy that drifts the first time a
 * heading is edited. See src/lib/blog/toc.js.
 *
 * SCROLL WORK IS ONE PASSIVE LISTENER INSIDE ONE rAF. The naive version attaches a listener
 * that calls setState per event and re-measures every heading each time, which is the
 * "expensive scroll handler" the brief calls out. Here the heading positions are read inside
 * a single animation frame, the listener is passive so it never blocks scrolling, and state
 * only changes when the active section actually changes.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useParams } from 'react-router-dom';

import { articleBySlug, relatedArticles } from '../../lib/blog/index.js';
import { categoryBySlug } from '../../lib/blog/categories.js';
import { activeTocId, extractToc, readingProgress } from '../../lib/blog/toc.js';
import { ArticleCard, BlogFooter, BlogNav, Breadcrumbs, SkipLink } from '../../components/blog/BlogChrome.jsx';
import { mdxComponents } from '../../components/blog/mdxComponents.jsx';
import '../../components/blog/blog.css';
import 'katex/dist/katex.min.css';

function formatDate(iso) {
  if (typeof iso !== 'string') return '';
  const parsed = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function TocList({ entries, activeId, idPrefix }) {
  return (
    <ol>
      {entries.map((entry) => (
        <li key={`${idPrefix}-${entry.id}`} data-depth={entry.depth}>
          <a href={`#${entry.id}`} aria-current={activeId === entry.id ? 'true' : undefined}>
            {entry.text}
          </a>
        </li>
      ))}
    </ol>
  );
}

export default function BlogArticle() {
  const { slug } = useParams();
  const article = articleBySlug(slug, { includeDrafts: import.meta.env.DEV });

  const bodyRef = useRef(null);
  const [toc, setToc] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [progress, setProgress] = useState(0);

  // Headings are read once after the article renders. The dependency is the slug, so
  // navigating between articles rebuilds the panel without re-running on every state change.
  useEffect(() => {
    setToc(extractToc(bodyRef.current));
    setActiveId(null);
    setProgress(0);
  }, [slug]);

  useEffect(() => {
    if (toc.length === 0) return undefined;
    let frame = 0;
    const onScroll = () => {
      if (frame !== 0) return;              // coalesce bursts into one frame
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        const measure = (id) => {
          const node = document.getElementById(id);
          return node === null ? null : { top: node.getBoundingClientRect().top };
        };
        setActiveId(activeTocId(toc, measure));
        const body = bodyRef.current;
        if (body !== null) {
          const box = body.getBoundingClientRect();
          setProgress(readingProgress({ top: box.top, height: box.height }, window.innerHeight));
        }
      });
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    return () => {
      if (frame !== 0) window.cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [toc]);

  const related = useMemo(() => (article === null ? [] : relatedArticles(article.slug, 3)), [article]);

  // An unknown or unpublished slug is not an error page of its own: it hands over to the
  // application's existing NotFound route, so there is one not-found experience on the site.
  if (article === null) return <Navigate to="/404" replace />;

  const category = categoryBySlug(article.category);
  const categoryName = category?.name ?? article.category;
  const Body = article.Component;

  return (
    <div className="vq-blog" data-theme="light">
      <div
        className="vq-blog__progress"
        style={{ width: `${(progress * 100).toFixed(2)}%` }}
        aria-hidden="true"
      />
      <SkipLink target="#article-content" />
      <BlogNav />

      <main>
        <div className="vq-blog__wrap">
          <Breadcrumbs
            trail={[
              { label: 'Research', href: '/blog' },
              { label: categoryName, href: `/blog/category/${article.category}` },
              { label: article.title },
            ]}
          />

          <header className="vq-blog__article-head">
            <p className="vq-blog__card-meta">
              <Link className="vq-blog__cat" to={`/blog/category/${article.category}`}>{categoryName}</Link>
              <span className="vq-blog__time">{article.readingTime} min read</span>
              {article.draft && <span className="vq-blog__time">Draft — not published</span>}
            </p>
            <h1>{article.title}</h1>
            <p className="vq-blog__excerpt">{article.excerpt}</p>
          </header>

          <div className="vq-blog__article-body">
            <aside className="vq-blog__toc" aria-labelledby="toc-heading">
              <h2 id="toc-heading">Contents</h2>
              {toc.length > 0
                ? <TocList entries={toc} activeId={activeId} idPrefix="d" />
                : <p className="vq-blog__count">No sections</p>}
              <dl className="vq-blog__dl">
                <dt>Author</dt>
                <dd>{article.author}</dd>
                <dt>Published</dt>
                <dd><time dateTime={article.publishedAt}>{formatDate(article.publishedAt)}</time></dd>
                {article.updatedAt && (<><dt>Updated</dt>
                  <dd><time dateTime={article.updatedAt}>{formatDate(article.updatedAt)}</time></dd></>)}
              </dl>
            </aside>

            <div>
              {toc.length > 0 && (
                <details className="vq-blog__toc-mobile">
                  <summary>Contents</summary>
                  <TocList entries={toc} activeId={activeId} idPrefix="m" />
                </details>
              )}

              <article id="article-content" className="vq-blog__prose" ref={bodyRef}>
                <Body components={mdxComponents} />
              </article>

              <p className="vq-blog__card-meta" style={{ marginTop: '2rem' }}>
                <a
                  className="vq-blog__cat"
                  href={`https://x.com/intent/post?text=${encodeURIComponent(article.title)}`}
                  rel="noopener noreferrer"
                >
                  Share on X
                </a>
                <Link className="vq-blog__time" to="/blog">Back to all research</Link>
              </p>
            </div>
          </div>
        </div>

        {related.length > 0 && (
          <section className="vq-blog__section" aria-labelledby="related-heading">
            <div className="vq-blog__wrap">
              <div className="vq-blog__section-head"><h2 id="related-heading">Related research</h2></div>
              <ul className="vq-blog__list vq-blog__list--flat">
                {related.map((item) => (
                  <li key={item.slug}>
                    <ArticleCard
                      article={item}
                      categoryName={categoryBySlug(item.category)?.name ?? item.category}
                    />
                  </li>
                ))}
              </ul>
            </div>
          </section>
        )}

        <section className="vq-blog__section" aria-labelledby="article-platform">
          <div className="vq-blog__wrap">
            <div className="vq-blog__product">
              <h2 id="article-platform">Put this into practice</h2>
              <p>
                {categoryName} work described here is what VyomQuant is built for. Paper
                trading is the default, so a strategy can be rehearsed before any capital is
                committed.
              </p>
              <p><a className="vq-blog__cat" href="/">See how VyomQuant works</a></p>
            </div>
          </div>
        </section>
      </main>

      <BlogFooter />
    </div>
  );
}
