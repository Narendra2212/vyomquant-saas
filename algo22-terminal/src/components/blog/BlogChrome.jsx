/**
 * src/components/blog/BlogChrome.jsx — navigation, footer, breadcrumbs, cards.
 *
 * Small presentational pieces that every blog page composes. None of them holds state beyond
 * the mobile drawer's open flag, and none reads global state, so each is a function of its
 * props and can be rendered in a test without a provider.
 *
 * ONLY ACTIVE CATEGORIES ARE EVER LINKED. `activeCategories()` returns categories that have
 * published articles, so navigation cannot advertise a destination that would render an empty
 * page -- the brief forbids promoting empty categories, and a thin page is also the pattern
 * search engines demote.
 */

import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { activeCategories } from '../../lib/blog/index.js';

/** Verified external channels only. linkedin.com/company/vyomquant returned 404 and is absent. */
const SOCIAL = [{ label: 'X', href: 'https://x.com/vyomquant' }];

export function SkipLink({ target = '#article-content' }) {
  return <a className="vq-blog__skip" href={target}>Skip to content</a>;
}

export function BlogNav() {
  const [open, setOpen] = useState(false);
  const { pathname } = useLocation();
  const categories = activeCategories();

  // At most five topics in the bar. Beyond that the row wraps and the navigation becomes a
  // second content area competing with the articles.
  const topics = categories.slice(0, 5);

  return (
    <>
      <nav className="vq-blog__nav" aria-label="VyomQuant Research">
        <div className="vq-blog__nav-inner">
          <Link className="vq-blog__brand" to="/blog">
            VyomQuant <span>Research</span>
          </Link>

          <div className="vq-blog__nav-links">
            {topics.map((category) => (
              <Link
                key={category.slug}
                className="vq-blog__nav-link"
                to={`/blog/category/${category.slug}`}
                aria-current={pathname === `/blog/category/${category.slug}` ? 'page' : undefined}
              >
                {category.name}
              </Link>
            ))}
            <a className="vq-blog__nav-cta" href="/">The platform</a>
          </div>

          <button
            type="button"
            className="vq-blog__burger"
            aria-expanded={open}
            aria-controls="vq-blog-drawer"
            onClick={() => setOpen((v) => !v)}
          >
            {open ? 'Close' : 'Menu'}
          </button>
        </div>
      </nav>

      {open && (
        <div className="vq-blog__drawer" id="vq-blog-drawer">
          <Link to="/blog" onClick={() => setOpen(false)}>All research</Link>
          {categories.map((category) => (
            <Link
              key={category.slug}
              to={`/blog/category/${category.slug}`}
              onClick={() => setOpen(false)}
            >
              {category.name}
            </Link>
          ))}
          <a href="/">The platform</a>
        </div>
      )}
    </>
  );
}

export function Breadcrumbs({ trail }) {
  return (
    <nav className="vq-blog__crumbs" aria-label="Breadcrumb">
      <ol>
        {trail.map((crumb, index) => {
          const last = index === trail.length - 1;
          return (
            <li key={crumb.href ?? crumb.label}>
              {last || !crumb.href
                ? <span aria-current="page">{crumb.label}</span>
                : <><Link to={crumb.href}>{crumb.label}</Link> <span aria-hidden="true">/</span></>}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

/**
 * Metadata on a card: category then reading time.
 *
 * Separated by space and colour, NOT by a middle dot. `A · B · C` is template chrome that
 * appears on generated pages regardless of subject; see docs/blog/blog-design-system.md §2.4.
 */
export function CardMeta({ article, categoryName }) {
  return (
    <p className="vq-blog__card-meta">
      <Link className="vq-blog__cat" to={`/blog/category/${article.category}`}>{categoryName}</Link>
      <span className="vq-blog__time">{article.readingTime} min read</span>
    </p>
  );
}

/**
 * An article card.
 *
 * `lead` gives the first item of a list a heavier rule and a larger headline, which is how
 * the list avoids being an identical-card grid. The variation encodes editorial priority
 * rather than decorating it.
 */
export function ArticleCard({ article, categoryName, lead = false }) {
  return (
    <article className={`vq-blog__card${lead ? ' vq-blog__card--lead' : ''}`}>
      <CardMeta article={article} categoryName={categoryName} />
      <h3><Link to={`/blog/${article.slug}`}>{article.title}</Link></h3>
      <p>{article.excerpt}</p>
    </article>
  );
}

export function BlogFooter() {
  const categories = activeCategories();
  return (
    <footer className="vq-blog__footer">
      <div className="vq-blog__wrap">
        <div className="vq-blog__footer-grid">
          <div>
            <h2>Research</h2>
            <ul>
              <li><Link to="/blog">All research</Link></li>
              <li><a href="/rss.xml">RSS feed</a></li>
            </ul>
          </div>
          <div>
            <h2>Topics</h2>
            <ul>
              {categories.length === 0
                ? <li><span className="vq-blog__count">No topics published yet</span></li>
                : categories.map((c) => (
                  <li key={c.slug}>
                    <Link to={`/blog/category/${c.slug}`}>{c.name}</Link>
                  </li>
                ))}
            </ul>
          </div>
          <div>
            <h2>Platform</h2>
            <ul>
              <li><a href="/">VyomQuant</a></li>
              <li><a href="/marketplace">Strategy marketplace</a></li>
              <li><a href="/download">Desktop terminal</a></li>
            </ul>
          </div>
          <div>
            <h2>Legal</h2>
            <ul>
              <li><a href="/legal/terms">Terms of service</a></li>
              <li><a href="/legal/privacy">Privacy policy</a></li>
              <li><a href="/legal/risk">Risk disclosure</a></li>
            </ul>
            {/*
              Social is its own list, not an extra row under "Legal" -- an X account is not a
              legal document, and a bare "X" as link text gives a screen reader no idea where
              it goes. The visible label stays short; the accessible name says the rest.
            */}
            <h2 style={{ marginTop: '1rem' }}>Elsewhere</h2>
            <ul>
              {SOCIAL.map((s) => (
                <li key={s.href}>
                  <a href={s.href} rel="noopener noreferrer" aria-label={`VyomQuant on ${s.label}`}>
                    {s.label}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </div>
        <p className="vq-blog__colophon">
          VyomQuant Research is published by Aerora Dynamics Private Limited. Everything here
          is educational and is not investment advice.
        </p>
      </div>
    </footer>
  );
}

export default { BlogNav, BlogFooter, Breadcrumbs, ArticleCard, CardMeta, SkipLink };
