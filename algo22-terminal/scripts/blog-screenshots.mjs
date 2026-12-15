#!/usr/bin/env node
/**
 * scripts/blog-screenshots.mjs — capture the blog at every viewport the brief lists, and
 * check the things a screenshot alone would not tell you.
 *
 * RUNS AGAINST `npm run dev`, NOT THE PRODUCTION BUILD, AND THAT IS REQUIRED RATHER THAN
 * CONVENIENT. The only article that exists is the permanent `draft: true` fixture, and
 * `BlogArticle` resolves drafts only behind `import.meta.env.DEV`, which Vite replaces with
 * `false` at build time. So the article reading experience is reachable in development and
 * unreachable in production -- exactly the property the brief asks for, and the reason the
 * article shot has to come from the dev server.
 *
 * It also MEASURES rather than just photographs: horizontal overflow, computed body font
 * size, measure in characters, and tap-target heights. A screenshot shows a human what is
 * wrong; these numbers fail a build.
 */

import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'screenshots', 'blog');
const BASE = process.env.BLOG_BASE_URL || 'http://127.0.0.1:1420';

const VIEWPORTS = [
  { name: '360x800', width: 360, height: 800 },
  { name: '390x844', width: 390, height: 844 },
  { name: '430x932', width: 430, height: 932 },
  { name: '768x1024', width: 768, height: 1024 },
  { name: '1024x768', width: 1024, height: 768 },
  { name: '1280x800', width: 1280, height: 800 },
  { name: '1440x900', width: 1440, height: 900 },
  { name: '1920x1080', width: 1920, height: 1080 },
];

const PAGES = [
  { name: 'home', url: '/blog' },
  { name: 'category-empty', url: '/blog/category/backtesting' },
  { name: 'article', url: '/blog/pipeline-smoke-test' },
  { name: 'category-unknown', url: '/blog/category/not-a-real-topic' },
];

/** Measurements that decide pass/fail, taken in the page. */
async function audit(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const overflow = doc.scrollWidth - doc.clientWidth;

    const prose = document.querySelector('.vq-blog__prose');
    let bodyPx = null;
    let measureCh = null;
    if (prose) {
      const style = getComputedStyle(prose);
      bodyPx = parseFloat(style.fontSize);
      // Approximate characters-per-line from the '0' advance width of the same font.
      const probe = document.createElement('span');
      probe.textContent = '0'.repeat(100);
      probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:${style.font}`;
      document.body.appendChild(probe);
      const per = probe.getBoundingClientRect().width / 100;
      probe.remove();
      measureCh = per > 0 ? prose.getBoundingClientRect().width / per : null;
    }

    /*
     * Target size, WCAG 2.5.8 (AA): 24 CSS pixels.
     *
     * Links inside running prose and inside the breadcrumb trail are EXCLUDED, because 2.5.8
     * exempts a target "in a sentence or block of text" -- enlarging an in-paragraph link
     * would break the line rhythm of the prose it sits in, which is a worse outcome for the
     * same readers. Everything that is a standalone control -- navigation, footer lists, the
     * contents panel, card metadata, buttons, the search field -- is held to the 24px floor.
     */
    const small = [...document.querySelectorAll('.vq-blog a, .vq-blog button, .vq-blog input')]
      .filter((el) => !el.closest('.vq-blog__prose') && !el.closest('.vq-blog__crumbs'))
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.height < 24;
      })
      .map((el) => `${el.tagName.toLowerCase()}:${(el.textContent || '').trim().slice(0, 24)}`);

    const h1s = document.querySelectorAll('h1').length;

    return { overflow, bodyPx, measureCh, smallTargets: small.slice(0, 6), h1s };
  });
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const problems = [];
  const rows = [];

  for (const viewport of VIEWPORTS) {
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: 1,
    });
    const page = await context.newPage();

    for (const target of PAGES) {
      await page.goto(`${BASE}${target.url}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.vq-blog', { timeout: 20_000 });
      // Let the fonts settle so the measure reading reflects Source Serif 4, not a fallback.
      await page.evaluate(() => document.fonts && document.fonts.ready);

      const file = path.join(OUT, `${target.name}-${viewport.name}.png`);
      await page.screenshot({ path: file, fullPage: true });

      const result = await audit(page);
      rows.push({ page: target.name, viewport: viewport.name, ...result });

      if (result.overflow > 1) {
        problems.push(`${target.name} @ ${viewport.name}: horizontal overflow ${result.overflow}px`);
      }
      if (result.h1s !== 1) {
        problems.push(`${target.name} @ ${viewport.name}: ${result.h1s} <h1> elements`);
      }
      if (result.bodyPx !== null && result.bodyPx < 19) {
        problems.push(`${target.name} @ ${viewport.name}: body text ${result.bodyPx}px below the 19px floor`);
      }
      if (result.measureCh !== null && result.measureCh > 80) {
        problems.push(`${target.name} @ ${viewport.name}: measure ${result.measureCh.toFixed(0)}ch over 80`);
      }
      if (result.smallTargets.length > 0) {
        problems.push(`${target.name} @ ${viewport.name}: small targets ${result.smallTargets.join(', ')}`);
      }
    }
    await context.close();
  }

  // Mobile navigation needs an interaction, so it gets its own pass.
  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mobilePage = await mobile.newPage();
  await mobilePage.goto(`${BASE}/blog`, { waitUntil: 'networkidle' });
  await mobilePage.click('.vq-blog__burger');
  await mobilePage.waitForSelector('#vq-blog-drawer');
  await mobilePage.screenshot({ path: path.join(OUT, 'mobile-drawer-390x844.png'), fullPage: false });

  // Search: a query that matches nothing, which is the state most likely to look broken.
  await mobilePage.fill('input[type="search"]', 'no such article exists');
  await mobilePage.waitForTimeout(150);
  await mobilePage.screenshot({ path: path.join(OUT, 'search-empty-390x844.png'), fullPage: false });
  await mobile.close();

  await browser.close();

  console.table(rows);
  fs.writeFileSync(path.join(OUT, 'audit.json'), JSON.stringify({ rows, problems }, null, 2));
  console.log(`\n${rows.length} page/viewport combinations captured into screenshots/blog/`);

  if (problems.length > 0) {
    console.error(`\n${problems.length} PROBLEM(S):`);
    for (const problem of problems) console.error(`  - ${problem}`);
    process.exit(1);
  }
  console.log('No overflow, heading, type-size, measure or tap-target problems found.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
