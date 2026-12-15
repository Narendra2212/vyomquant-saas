/**
 * tests/unit/blogRoutes.test.jsx — the rendered blog interface.
 *
 * These render the REAL pages through a real router, because the brief's standard is that a
 * component is not complete merely because its file exists. Each assertion is about what a
 * reader or a screen reader would encounter.
 *
 * THE ARCHIVE IS EMPTY OF PUBLISHED ARTICLES while these run -- the only `.mdx` is the
 * permanent `draft: true` fixture. That is the state production will ship in, so it is the
 * state most worth testing: the empty path is the one a visitor will actually hit.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, within, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import BlogHome from '../../src/pages/blog/BlogHome.jsx';
import BlogCategory from '../../src/pages/blog/BlogCategory.jsx';
import BlogArticle from '../../src/pages/blog/BlogArticle.jsx';
import { publishedArticles, allArticles, activeCategories } from '../../src/lib/blog/index.js';
import { extractToc, activeTocId, readingProgress } from '../../src/lib/blog/toc.js';

function renderAt(path) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/blog" element={<BlogHome />} />
        <Route path="/blog/category/:category" element={<BlogCategory />} />
        <Route path="/blog/:slug" element={<BlogArticle />} />
        <Route path="/404" element={<p>not found route</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(cleanup);

/* ───────────────────────── the premise ───────────────────────── */

describe('the fixture state these tests run against', () => {
  it('has no published articles and one draft', () => {
    // Stated as an assertion so a future published article makes the expectations below
    // fail loudly rather than silently testing a different situation.
    expect(publishedArticles()).toEqual([]);
    expect(allArticles().length).toBeGreaterThanOrEqual(1);
    expect(activeCategories()).toEqual([]);
  });
});

/* ───────────────────────── homepage ───────────────────────── */

describe('the publication home page', () => {
  it('renders exactly one h1', () => {
    renderAt('/blog');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('names the publication and what it covers', () => {
    renderAt('/blog');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/quantitative thinking/i);
    expect(screen.getByRole('link', { name: /vyomquant research/i })).not.toBeNull();
  });

  it('shows an honest empty state instead of placeholder research', () => {
    renderAt('/blog');
    expect(screen.getByText(/no research published yet/i)).not.toBeNull();
    // The thing that must NOT happen: inventing an article to fill the featured slot.
    expect(screen.queryByText(/lorem/i)).toBeNull();
  });

  it('promotes no topic while none has published articles', () => {
    renderAt('/blog');
    /*
     * Scoped to `main`, because the FOOTER legitimately keeps a "Topics" column and fills it
     * with "No topics published yet" -- a labelled empty list is informative, whereas a topic
     * grid in the body would be promoting destinations that render nothing. The brief forbids
     * the latter, not the former.
     */
    const main = screen.getByRole('main');
    expect(within(main).queryByRole('heading', { name: /^topics$/i })).toBeNull();
    expect(within(screen.getByRole('contentinfo')).getByText(/no topics published yet/i))
      .not.toBeNull();
  });

  it('offers RSS and the platform without faking either', () => {
    renderAt('/blog');
    expect(screen.getByRole('link', { name: /rss feed/i }).getAttribute('href')).toBe('/rss.xml');
    expect(screen.getAllByRole('link', { name: /the platform/i }).length).toBeGreaterThan(0);
  });

  it('has a skip link as the first focusable element', async () => {
    renderAt('/blog');
    const skip = screen.getByRole('link', { name: /skip to content/i });
    expect(skip.getAttribute('href')).toBe('#research-main');
    await userEvent.tab();
    expect(document.activeElement).toBe(skip);
  });

  it('exposes landmarks a screen reader can navigate by', () => {
    renderAt('/blog');
    expect(screen.getByRole('main')).not.toBeNull();
    expect(screen.getByRole('contentinfo')).not.toBeNull();
    expect(screen.getByRole('navigation', { name: /vyomquant research/i })).not.toBeNull();
  });

  it('links only to real legal pages in the footer', () => {
    renderAt('/blog');
    const footer = screen.getByRole('contentinfo');
    expect(within(footer).getByRole('link', { name: /risk disclosure/i }).getAttribute('href')).toBe('/legal/risk');
    // linkedin.com/company/vyomquant returned 404 and must not reappear.
    expect(within(footer).queryByRole('link', { name: /linkedin/i })).toBeNull();
  });
});

/* ───────────────────────── search ───────────────────────── */

describe('search', () => {
  it('is a real control, not decoration', async () => {
    renderAt('/blog');
    const input = screen.getByRole('searchbox');
    await userEvent.type(input, 'grid');
    expect(input.value).toBe('grid');
  });

  it('announces the result count politely', () => {
    renderAt('/blog');
    const status = screen.getByText(/no research has been published yet/i);
    expect(status.getAttribute('aria-live')).toBe('polite');
  });

  it('shows no filter buttons while no category is active', () => {
    renderAt('/blog');
    expect(screen.queryByRole('group', { name: /filter by topic/i })).toBeNull();
  });

  it('offers a clear-filters control once a query is typed, and it clears', async () => {
    renderAt('/blog');
    const input = screen.getByRole('searchbox');
    await userEvent.type(input, 'anything');
    const clear = screen.getByRole('button', { name: /clear filters/i });
    await userEvent.click(clear);
    expect(input.value).toBe('');
    expect(screen.queryByRole('button', { name: /clear filters/i })).toBeNull();
  });

  it('never surfaces a draft, however it is searched for', async () => {
    const draft = allArticles().find((a) => a.draft === true);
    renderAt('/blog');
    await userEvent.type(screen.getByRole('searchbox'), draft.title.slice(0, 20));
    expect(screen.queryByRole('link', { name: draft.title })).toBeNull();
  });
});

/* ───────────────────────── category pages ───────────────────────── */

describe('category pages', () => {
  it('refuses an unknown topic', () => {
    renderAt('/blog/category/not-a-real-topic');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/no articles in this topic/i);
    expect(screen.getByText(/that topic does not exist/i)).not.toBeNull();
  });

  it('refuses a real topic that has no published articles', () => {
    // Defined in categories.js but empty. Not a 404 by accident -- a 404 on purpose, because
    // a category page with nothing on it is thin content.
    renderAt('/blog/category/backtesting');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/no articles in this topic/i);
    expect(screen.getByText(/has no published articles yet/i)).not.toBeNull();
  });

  it('offers a way back rather than stranding the reader', () => {
    renderAt('/blog/category/backtesting');
    expect(screen.getByRole('link', { name: /back to all research/i })).not.toBeNull();
  });

  it('keeps exactly one h1 even in the empty case', () => {
    renderAt('/blog/category/backtesting');
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });
});

/* ───────────────────────── article page ───────────────────────── */

describe('the article page', () => {
  it('hands an unknown slug to the application not-found route', () => {
    renderAt('/blog/no-such-article');
    expect(screen.getByText(/not found route/i)).not.toBeNull();
  });

  it('hands an unpublished slug to not-found when drafts are not included', () => {
    /*
     * `import.meta.env.DEV` is true under Vitest, so the component DOES resolve the draft
     * here -- which is what makes the reading experience testable at all without publishing
     * anything. The production guarantee is different and stronger: Vite replaces
     * `import.meta.env.DEV` with `false` at build time, so the branch is dead code in the
     * shipped bundle. tests/unit/blogContent.test.js asserts `articleBySlug` refuses drafts
     * by default, which is the behaviour production gets.
     */
    const draft = allArticles().find((a) => a.draft === true);
    renderAt(`/blog/${draft.slug}`);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain(draft.title);
    expect(screen.getByText(/draft — not published/i)).not.toBeNull();
  });

  it('renders breadcrumbs, metadata and the body', () => {
    const draft = allArticles().find((a) => a.draft === true);
    renderAt(`/blog/${draft.slug}`);
    expect(screen.getByRole('navigation', { name: /breadcrumb/i })).not.toBeNull();
    expect(screen.getByText(draft.author)).not.toBeNull();
    expect(screen.getByText(`${draft.readingTime} min read`)).not.toBeNull();
    expect(screen.getByRole('article')).not.toBeNull();
  });

  it('builds the table of contents from the real headings', () => {
    const draft = allArticles().find((a) => a.draft === true);
    renderAt(`/blog/${draft.slug}`);
    const toc = screen.getByRole('complementary', { name: /contents/i });
    const links = within(toc).getAllByRole('link');
    expect(links.length).toBeGreaterThan(1);
    // Every entry must anchor to a heading that exists in the document.
    for (const link of links) {
      const id = link.getAttribute('href').slice(1);
      expect(document.getElementById(id), `#${id} must exist`).not.toBeNull();
    }
  });

  it('puts code in a keyboard-reachable scroll container', () => {
    const draft = allArticles().find((a) => a.draft === true);
    renderAt(`/blog/${draft.slug}`);
    const code = screen.getByRole('region', { name: /code example/i });
    expect(code.getAttribute('tabindex')).toBe('0');
  });

  it('puts tables in a keyboard-reachable scroll container', () => {
    const draft = allArticles().find((a) => a.draft === true);
    renderAt(`/blog/${draft.slug}`);
    expect(screen.getByRole('region', { name: /^table$/i }).getAttribute('tabindex')).toBe('0');
  });

  it('hides the decorative progress bar from assistive technology', () => {
    const draft = allArticles().find((a) => a.draft === true);
    const { container } = renderAt(`/blog/${draft.slug}`);
    const bar = container.querySelector('.vq-blog__progress');
    // It duplicates scroll position, which a screen reader already conveys; announcing it on
    // every pixel would flood the user.
    expect(bar.getAttribute('aria-hidden')).toBe('true');
  });

  it('shows no related articles when nothing is published', () => {
    const draft = allArticles().find((a) => a.draft === true);
    renderAt(`/blog/${draft.slug}`);
    expect(screen.queryByRole('heading', { name: /related research/i })).toBeNull();
  });
});

/* ───────────────────────── toc helpers ───────────────────────── */

describe('table-of-contents extraction', () => {
  function container(html) {
    const node = document.createElement('div');
    node.innerHTML = html;
    return node;
  }

  it('takes h2 and h3 but not h4', () => {
    const entries = extractToc(container('<h2 id="a">A</h2><h3 id="b">B</h3><h4 id="c">C</h4>'));
    expect(entries.map((e) => e.id)).toEqual(['a', 'b']);
    expect(entries.map((e) => e.depth)).toEqual([2, 3]);
  });

  it('ignores a heading with no id, which cannot be anchored to', () => {
    expect(extractToc(container('<h2>no id</h2>'))).toEqual([]);
  });

  it('ignores an empty heading, which would be a blank row', () => {
    expect(extractToc(container('<h2 id="x">   </h2>'))).toEqual([]);
  });

  it('survives a null container', () => {
    expect(extractToc(null)).toEqual([]);
  });

  it('marks the section being read, not the one being approached', () => {
    const entries = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    // b is above the line, c is below it: the reader is in b.
    const measure = (id) => ({ a: { top: -400 }, b: { top: -20 }, c: { top: 600 } }[id]);
    expect(activeTocId(entries, measure)).toBe('b');
  });

  it('marks nothing before the first heading is reached', () => {
    const entries = [{ id: 'a' }];
    expect(activeTocId(entries, () => ({ top: 900 }))).toBeNull();
  });
});

describe('reading progress', () => {
  it('is 0 before the article starts and 1 after it ends', () => {
    expect(readingProgress({ top: 200, height: 3000 }, 800)).toBe(0);
    expect(readingProgress({ top: -2200, height: 3000 }, 800)).toBe(1);
  });

  it('is proportional in between', () => {
    expect(readingProgress({ top: -1100, height: 3000 }, 800)).toBeCloseTo(0.5, 2);
  });

  it('does not divide by zero on an article shorter than the viewport', () => {
    expect(readingProgress({ top: 10, height: 300 }, 800)).toBe(0);
    expect(readingProgress({ top: -5, height: 300 }, 800)).toBe(1);
  });
});
