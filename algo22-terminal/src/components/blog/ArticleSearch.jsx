/**
 * src/components/blog/ArticleSearch.jsx — search and category filtering.
 *
 * REAL SEARCH OVER THE REAL INDEX. `searchIndex()` is built from published articles only, so
 * a draft cannot surface here however it is spelled -- asserted separately in
 * tests/unit/blogContent.test.js rather than trusted.
 *
 * NO SEARCH BUTTON, AND NO DEBOUNCE. The corpus is a few hundred objects held in memory, so
 * filtering is synchronous and instant; a submit button would add a step that buys nothing,
 * and a debounce would add latency to hide work that takes microseconds. The brief's
 * "instant search" is met by doing the obvious thing rather than simulating it.
 *
 * `aria-live="polite"` on the result count is what makes this usable without sight: typing
 * changes a list the user cannot see, so the count has to be announced. `polite` rather than
 * `assertive` so it waits for a pause in typing instead of interrupting every keystroke.
 */

import { useId, useMemo, useState } from 'react';

import { searchArticles, searchIndex } from '../../lib/blog/index.js';
import { categoryBySlug } from '../../lib/blog/categories.js';
import { ArticleCard } from './BlogChrome.jsx';

export default function ArticleSearch({ categories }) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState(null);
  const inputId = useId();

  const index = useMemo(() => searchIndex(), []);

  const results = useMemo(() => {
    const base = query.trim() === '' ? index : searchArticles(query, index);
    return category === null ? base : base.filter((r) => r.category === category);
  }, [query, category, index]);

  const filtered = query.trim() !== '' || category !== null;

  return (
    <section className="vq-blog__section" aria-labelledby="search-heading">
      <div className="vq-blog__section-head">
        <h2 id="search-heading">Find research</h2>
      </div>

      <div className="vq-blog__search">
        <label className="vq-blog__skip" htmlFor={inputId}>Search research articles</label>
        <input
          id={inputId}
          type="search"
          value={query}
          placeholder="Search titles, topics and tags"
          onChange={(event) => setQuery(event.target.value)}
          aria-describedby="search-status"
        />
        {filtered && (
          <button
            type="button"
            className="vq-blog__btn"
            onClick={() => { setQuery(''); setCategory(null); }}
          >
            Clear filters
          </button>
        )}
      </div>

      {categories.length > 0 && (
        <div className="vq-blog__filters" role="group" aria-label="Filter by topic">
          {categories.map((entry) => (
            <button
              key={entry.slug}
              type="button"
              className="vq-blog__btn"
              aria-pressed={category === entry.slug}
              onClick={() => setCategory((current) => (current === entry.slug ? null : entry.slug))}
            >
              {entry.name}
            </button>
          ))}
        </div>
      )}

      <p className="vq-blog__status" id="search-status" aria-live="polite">
        {index.length === 0
          ? 'No research has been published yet.'
          : `${results.length} of ${index.length} articles`}
      </p>

      {results.length === 0 && index.length > 0 && (
        <div className="vq-blog__empty">
          <h3>Nothing matched</h3>
          <p>
            No article matches every word you typed. Searching narrows rather than widens, so
            removing a word will usually find more.
          </p>
        </div>
      )}

      {results.length > 0 && (
        <ul className="vq-blog__list vq-blog__list--flat">
          {results.map((record) => (
            <li key={record.slug}>
              <ArticleCard
                article={record}
                categoryName={categoryBySlug(record.category)?.name ?? record.category}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
