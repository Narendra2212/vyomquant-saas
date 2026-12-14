import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { visualizer } from "rollup-plugin-visualizer";
import { sentryVitePlugin } from "@sentry/vite-plugin";

// BLOG-01: MDX. Defined in mdx.config.mjs and imported by BOTH this config and
// vitest.config.js, because Vitest resolves its own config and ignores this file -- a plugin
// registered only here is absent during tests, which produced a RollupError on every `.mdx`
// import while `vite build` succeeded. One module imported twice cannot drift.
import { mdxPlugin } from "./mdx.config.mjs";
const host = process.env.TAURI_DEV_HOST;
const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN;

/**
 * SEO-04: strip HTML comments from the PRODUCTION index.html only.
 *
 * WHY THIS EXISTS. `index.html` carries an unusual amount of explanatory comment — the CSP
 * rationale, why `og:image` was removed, why the JSON-LD says `operatingSystem: "Web"`, why
 * the canonical host is `www`. That commentary is load-bearing for whoever edits the file
 * and is exactly the convention the rest of this repository follows, so it is NOT being
 * deleted from source. But it also shipped to every visitor. Measured against the live
 * build: 18,058 bytes of HTML, of which 13,615 raw / 5,799 gzipped was comment — 80% of the
 * gzipped HTML payload, on the document that blocks first paint.
 *
 * NO NEW DEPENDENCY. `vite-plugin-html` and friends pull a template engine and a minifier
 * for a transform that is one regex over one file. `transformIndexHtml` is Vite's own hook
 * for exactly this, so the cost here is zero packages.
 *
 * SCOPED TO `apply: 'build'`, so `npm run dev` keeps every comment in the served document.
 * A developer reading the page source during development is the audience the comments were
 * written for.
 *
 * WHAT IT MUST NOT TOUCH, and does not:
 *   * The CSP `<meta http-equiv>` — a tag, not a comment.
 *   * `canonical`, `og:*`, `twitter:*`, `description`, `title` — all tags.
 *   * The JSON-LD block — a `<script type="application/ld+json">`, not a comment.
 *   * `theme-boot.js` and the module scripts — tags.
 *   * CONDITIONAL COMMENTS (`<!--[if ...]> ... <![endif]-->`). None exist in this file
 *     today, but a downlevel-revealed conditional is a comment that a browser EXECUTES, so
 *     stripping one would delete behaviour rather than prose. The pattern below refuses any
 *     comment whose body starts with `[if` or ends with `[endif]`, which is the whole of
 *     that syntax.
 *   * SSI / edge-include directives (`<!--# ... -->`), for the same reason: they are
 *     instructions, not commentary. Not used here, but the exclusion costs one character.
 *
 * `tests/unit/htmlPayload.test.js` asserts both halves — that every required tag survives
 * and that the comment bytes are actually gone — against the built file.
 */
const stripHtmlCommentsPlugin = () => ({
  name: 'strip-html-comments',
  apply: 'build',
  enforce: 'post',
  transformIndexHtml: {
    order: 'post',
    handler(html) {
      const before = Buffer.byteLength(html, 'utf-8');

      // `[\s\S]*?` rather than `.*?` so a comment spanning newlines is matched; every
      // comment in this file is multi-line. The negative lookahead preserves conditional
      // comments and SSI directives.
      const stripped = html
        .replace(/<!--(?!\[if|#)[\s\S]*?-->\n?/g, '')
        // Collapse the blank-line runs the removals leave behind, so the output is not a
        // ladder of empty lines. Two newlines maximum keeps the <head>/<body> split legible
        // for anyone who does view-source on production.
        .replace(/\n{3,}/g, '\n\n');

      const after = Buffer.byteLength(stripped, 'utf-8');
      // Printed rather than silent: a build-time size change that nobody can see is a
      // build-time size change nobody will notice regressing.
      console.log(
        `[strip-html-comments] index.html ${before} -> ${after} bytes `
        + `(-${before - after}, -${(((before - after) / before) * 100).toFixed(1)}%)`,
      );
      return stripped;
    },
  },
});

const deleteSourcemapsPlugin = () => ({
  name: 'delete-sourcemaps',
  closeBundle() {
    import('node:child_process').then(({ execSync }) => {
      try {
        if (process.platform === 'win32') {
          execSync('del /s /q dist\\*.map');
        } else {
          execSync('find dist -name "*.map" -type f -delete');
        }
      } catch(e) {}
    });
  }
});

// https://vite.dev/config/
export default defineConfig(async () => ({
  base: '/',
  plugins: [
    // BEFORE react(): MDX compiles to JSX that react() must still transform.
    mdxPlugin(),
    react(),
    visualizer({ open: false, filename: 'bundle-analysis.html' }),
    sentryAuthToken && sentryVitePlugin({
      org: process.env.SENTRY_ORG || "aerora",
      project: process.env.SENTRY_PROJECT || "algo22-terminal",
      authToken: sentryAuthToken,
      sourcemaps: {
        assets: "./dist/**",
      },
      disable: !sentryAuthToken,
    }),
    stripHtmlCommentsPlugin(),
    deleteSourcemapsPlugin()
  ],

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    // Produce hidden source maps so they can be uploaded to Sentry but not publicly served
    sourcemap: 'hidden',
    outDir: 'dist',
    // PERF-01 EXPERIMENT: manualChunks removed. See the measurement before
    // keeping this. Forcing a vendor into a NAMED chunk that several lazily
    // loaded chunks share makes Rollup hoist that chunk into the entry's static
    // graph (so it is not duplicated), and Vite then emits a modulepreload for
    // it in index.html. Both of these packages are correctly lazy in source --
    // ds/index.js documents at length why `Chart` is deliberately NOT in the
    // barrel, and all six importers of ds/Chart are dynamic -- so the config was
    // undoing the architecture the code had set up.
  },
  test: {
    include: ['src/**/*.{test,spec}.{js,jsx,ts,tsx}', 'tests/**/*.{test,spec}.{js,jsx,ts,tsx}'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/archive/**'],
  },
}));

