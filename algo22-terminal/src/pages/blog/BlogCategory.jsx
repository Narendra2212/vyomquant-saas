/**
 * src/pages/blog/BlogCategory.jsx — one topic.
 *
 * A CATEGORY PAGE EXISTS ONLY IF IT HAS PUBLISHED ARTICLES. An unknown slug and a defined-but
 * -empty category are both treated as not found, deliberately: the brief forbids promoting an
 * empty category as a destination, and a category page with nothing on it is the thin-content
 * pattern search engines demote. So a category in `categories.js` with no articles is not a
 * 404 by accident -- it is a 404 on purpose, and routing to it is prevented upstream because
 * `activeCategories()` is the only thing that produces links.
 */

import { Link, useParams } from 'react-router-dom';

import { articlesInCategory } from '../../lib/blog/index.js';
import { categoryBySlug } from '../../lib/blog/categories.js';
import { ArticleCard, BlogFooter, BlogNav, Breadcrumbs, SkipLink } from '../../components/blog/BlogChrome.jsx';
import '../../components/blog/blog.css';

export default function BlogCategory() {
  const { category: slug } = useParams();
  const category = categoryBySlug(slug);
  const articles = category === null ? [] : articlesInCategory(slug);

  if (category === null || articles.length === 0) {
    return (
      <div className="vq-blog" data-theme="light">
        <SkipLink target="#category-main" />
        <BlogNav />
        <main id="category-main" className="vq-blog__wrap">
          <Breadcrumbs trail={[{ label: 'Research', href: '/blog' }, { label: 'Not found' }]} />
          <section className="vq-blog__section">
            <h1 className="vq-blog__featured-title" style={{ fontSize: 'var(--blog-h2)' }}>
              No articles in this topic
            </h1>
            <p className="vq-blog__kicker">
              {category === null
                ? 'That topic does not exist.'
                : `${category.name} has no published articles yet.`}
              {' '}Topics appear in the navigation once they have something to read.
            </p>
            <p><Link className="vq-blog__cat" to="/blog">Back to all research</Link></p>
          </section>
        </main>
        <BlogFooter />
      </div>
    );
  }

  return (
    <div className="vq-blog" data-theme="light">
      <SkipLink target="#category-main" />
      <BlogNav />

      <main id="category-main">
        <div className="vq-blog__wrap">
          <Breadcrumbs trail={[{ label: 'Research', href: '/blog' }, { label: category.name }]} />

          <header className="vq-blog__hero" style={{ paddingTop: '1.5rem' }}>
            <h1 className="vq-blog__featured-title" style={{ fontSize: 'var(--blog-h1)' }}>
              {category.name}
            </h1>
            <p className="vq-blog__kicker">{category.description}</p>
            <p className="vq-blog__count">
              {articles.length} published {articles.length === 1 ? 'article' : 'articles'}
            </p>
          </header>

          <section className="vq-blog__section" aria-label={`Articles in ${category.name}`}>
            <ul className="vq-blog__list">
              {articles.map((article, index) => (
                <li key={article.slug}>
                  <ArticleCard article={article} categoryName={category.name} lead={index === 0} />
                </li>
              ))}
            </ul>
          </section>
        </div>
      </main>

      <BlogFooter />
    </div>
  );
}
