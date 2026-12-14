/**
 * mdx.config.mjs — the MDX plugin, defined ONCE and imported by both Vite configs.
 *
 * WHY THIS FILE EXISTS. This project has two Vite configs: `vite.config.js` for dev and
 * build, and `vitest.config.js` for the test run. Vitest resolves `vitest.config.js` and
 * **ignores `vite.config.js` entirely**, so a plugin registered only in the latter is absent
 * during tests. That is not a theoretical hazard -- it is exactly what happened here: MDX
 * compiled correctly in `vite build` while every test importing an `.mdx` file died with
 *
 *     RollupError: Parse failure: The left-hand side of an assignment expression
 *     must be a variable or a property access.  at pipeline-smoke-test.mdx:1:2
 *
 * which is Rollup parsing YAML frontmatter as JavaScript. Duplicating the plugin list into
 * both configs would have fixed the symptom and guaranteed they drift; one module imported
 * twice cannot drift.
 *
 * EVERY PLUGIN HERE RUNS AT BUILD TIME AND SHIPS NO RUNTIME JAVASCRIPT, which is the
 * selection criterion, because the blog must not slow the trading application:
 *
 *   * `remark-frontmatter` + `remark-mdx-frontmatter` expose the YAML block as a named
 *     `frontmatter` export, so `src/lib/blog/` reads real module exports rather than parsing
 *     strings at runtime.
 *   * `remark-gfm` gives tables, which are not optional in this subject.
 *   * `remark-math` + `rehype-katex` render formulas to static HTML AT BUILD. Only KaTeX's
 *     stylesheet and fonts reach the browser -- no KaTeX runtime, no client-side equation
 *     layout, no flash of raw TeX.
 *   * `rehype-slug` puts ids on headings, which the table of contents anchors to. Generating
 *     the ToC from the same heading nodes is what stops it drifting from the prose.
 *   * `@shikijs/rehype` highlights code AT BUILD into inline-styled markup. Deliberately
 *     chosen over Prism and highlight.js, which both ship a runtime plus a theme stylesheet.
 *     Shiki is a devDependency whose whole cost is paid during the build, so
 *     `npm audit --audit-level=high --omit=dev` -- the command CI blocks on -- stays at 0.
 */

import mdx from '@mdx-js/rollup';
import remarkFrontmatter from 'remark-frontmatter';
import remarkMdxFrontmatter from 'remark-mdx-frontmatter';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import rehypeSlug from 'rehype-slug';
import rehypeShiki from '@shikijs/rehype';

/**
 * The MDX plugin, forced ahead of `@vitejs/plugin-react`.
 *
 * ORDERING IS NOT COSMETIC. MDX compiles to JSX, so if the React plugin ran first it would
 * never see this code and raw JSX would reach the browser. `enforce: 'pre'` guarantees the
 * order regardless of array position in either config.
 *
 * `providerImportSource` is deliberately NOT set. `@mdx-js/react`'s MDXProvider would add a
 * runtime dependency and a context read per MDX element; articles instead receive an
 * explicit `components` prop, which is a plain object and costs nothing.
 */
export function mdxPlugin() {
  return {
    enforce: 'pre',
    ...mdx({
      jsxImportSource: 'react',
      remarkPlugins: [
        remarkFrontmatter,
        [remarkMdxFrontmatter, { name: 'frontmatter' }],
        remarkGfm,
        remarkMath,
      ],
      rehypePlugins: [
        rehypeSlug,
        // Non-strict so an unparseable formula renders as visible text with a warning rather
        // than failing the build. A broken equation is an editing error to see, not a deploy
        // to block.
        [rehypeKatex, { strict: false, throwOnError: false }],
        [
          rehypeShiki,
          {
            // Two themes switched by CSS variable, so code follows the site's light/dark
            // theme without a second highlight pass or a flash on theme change.
            themes: { light: 'github-light', dark: 'github-dark' },
            defaultColor: false,
            cssVariablePrefix: '--shiki-',
          },
        ],
      ],
    }),
  };
}

export default mdxPlugin;
