/**
 * src/pages/blog/BlogHome.jsx — the publication home page.
 *
 * THE FEATURED ARTICLE IS THE HERO, and there is no separate hero band. A publication home
 * page that opens with its own name, a tagline and a "Browse articles" button spends the
 * first screen of a reading site on furniture; the most characteristic artefact of research
 * publishing is an abstract, so the newest article's abstract is set large and IS the
 * opening. See docs/blog/blog-design-system.md §2.2.
 *
 * NOTHING IS HARDCODED. The featured story is `publishedArticles()[0]` -- the list is sorted
 * newest-first with a stable tie-break -- so the first approved article becomes the featured
 * story automatically, which is what the brief asks for.
 *
 * THE EMPTY STATE IS THE HONEST DEFAULT, not an error. With no published articles the page
 * says so plainly and shows no featured story, no topic grid and no collections, because the
 * brief forbids promoting an empty category and a curated collection with no members is not a
 * collection. The search section still renders, because its own empty state is informative.
 */

import { Link } from 'react-router-dom';

import { activeCategories, publishedArticles } from '../../lib/blog/index.js';
import { categoryBySlug } from '../../lib/blog/categories.js';
import { ArticleCard, BlogFooter, BlogNav, CardMeta, SkipLink } from '../../components/blog/BlogChrome.jsx';
import ArticleSearch from '../../components/blog/ArticleSearch.jsx';
import '../../components/blog/blog.css';

function formatDate(iso) {
  if (typeof iso !== 'string') return '';
  const parsed = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function Featured({ article }) {
  const categoryName = categoryBySlug(article.category)?.name ?? article.category;
  return (
    <div className="vq-blog__featured">
      <div>
        <h2 className="vq-blog__featured-title">
          <Link to={`/blog/${article.slug}`}>{article.title}</Link>
        </h2>
        <p className="vq-blog__abstract">{article.excerpt}</p>
      </div>
      <dl className="vq-blog__dl">
        <dt>Topic</dt>
        <dd><Link className="vq-blog__cat" to={`/blog/category/${article.category}`}>{categoryName}</Link></dd>
        <dt>Published</dt>
        <dd><time dateTime={article.publishedAt}>{formatDate(article.publishedAt)}</time></dd>
        <dt>Reading time</dt>
        <dd>{article.readingTime} minutes</dd>
      </dl>
    </div>
  );
}

export default function BlogHome() {
  const articles = publishedArticles();
  const categories = activeCategories();
  const [featured, ...rest] = articles;

  return (
    <div className="vq-blog" data-theme="light">
      <SkipLink target="#research-main" />
      <BlogNav />

      <main id="research-main">
        <header className="vq-blog__hero">
          <div className="vq-blog__wrap">
            <h1 className="vq-blog__featured-title" style={{ fontSize: 'var(--blog-h2)', marginBottom: '.75rem' }}>
              Quantitative thinking, systematic trading, better decisions
            </h1>
            <p className="vq-blog__kicker">
              Research notes on building and running automated trading systems: methodology,
              measurement, and the ways a strategy that looks good on history fails in a live
              market.
            </p>

            {featured
              ? <Featured article={featured} />
              : (
                <div className="vq-blog__empty">
                  <h3>No research published yet</h3>
                  <p>
                    The publishing system is in place and the first reviewed article will appear
                    here. Nothing is listed until it has been written and reviewed, so this page
                    shows an honest empty state rather than placeholder research.
                  </p>
                </div>
              )}
          </div>
        </header>

        {rest.length > 0 && (
          <section className="vq-blog__section" aria-labelledby="latest-heading">
            <div className="vq-blog__wrap">
              <div className="vq-blog__section-head">
                <h2 id="latest-heading">Latest</h2>
                <p>{rest.length} more {rest.length === 1 ? 'article' : 'articles'}</p>
              </div>
              <ul className="vq-blog__list">
                {rest.map((article, index) => (
                  <li key={article.slug}>
                    <ArticleCard
                      article={article}
                      categoryName={categoryBySlug(article.category)?.name ?? article.category}
                      lead={index === 0}
                    />
                  </li>
                ))}
              </ul>
            </div>
          </section>
        )}

        {categories.length > 0 && (
          <section className="vq-blog__section" aria-labelledby="topics-heading">
            <div className="vq-blog__wrap">
              <div className="vq-blog__section-head">
                <h2 id="topics-heading">Topics</h2>
              </div>
              <ul className="vq-blog__cats">
                {categories.map((category) => (
                  <li key={category.slug}>
                    <h3><Link to={`/blog/category/${category.slug}`}>{category.name}</Link></h3>
                    <p>{category.description}</p>
                    <p className="vq-blog__count">
                      {category.count} {category.count === 1 ? 'article' : 'articles'}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        )}

        <div className="vq-blog__wrap">
          <ArticleSearch categories={categories} />
        </div>

        <section className="vq-blog__section" aria-labelledby="platform-heading">
          <div className="vq-blog__wrap">
            <div className="vq-blog__product">
              <h2 id="platform-heading">The platform these notes come from</h2>
              <p>
                VyomQuant is where the methods described here are implemented: a visual canvas
                for building strategies, vectorbt-backed backtesting, paper trading by default,
                and automation against your own exchange account.
              </p>
              <p>
                <a className="vq-blog__cat" href="/">See how VyomQuant works</a>
              </p>
            </div>
          </div>
        </section>
      </main>

      <BlogFooter />
    </div>
  );
}
