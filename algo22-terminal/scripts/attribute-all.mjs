#!/usr/bin/env node
/**
 * scripts/attribute-all.mjs — every contributing subtree, not just the worst one.
 *
 * attribute-overflow.mjs descends into the single largest contributor, which loses siblings:
 * at 320px it reported 36px at the root and only 9px at `#pricing`, leaving 27px unexplained
 * somewhere outside `<main>`. This reports the drop for EVERY element at a given depth, so the
 * total is accounted for rather than partially traced.
 */

import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.xml': 'application/xml', '.txt': 'text/plain', '.map': 'application/json',
};

function serve(shell) {
  return createServer((req, res) => {
    const uri = decodeURIComponent((req.url || '/').split('?')[0]);
    if (path.extname(uri) !== '') {
      const f = path.join(DIST, uri);
      if (f.startsWith(DIST) && fs.existsSync(f) && fs.statSync(f).isFile()) {
        res.writeHead(200, { 'content-type': MIME[path.extname(uri)] || 'application/octet-stream' });
        res.end(fs.readFileSync(f));
        return;
      }
      res.writeHead(404).end('nf');
      return;
    }
    res.writeHead(200, { 'content-type': MIME['.html'] }).end(shell);
  });
}

async function main() {
  const shell = fs.readFileSync(path.join(DIST, 'index.html'), 'utf-8');
  const server = serve(shell);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();

  for (const width of (process.env.ATTR_WIDTHS || '320,1024').split(',').map(Number)) {
    const ctx = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`${origin}/`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(400);

    const out = await page.evaluate((vw) => {
      const doc = document.documentElement;
      const baseline = doc.scrollWidth;
      // Every section, header and footer in the page, measured independently.
      const candidates = [...document.querySelectorAll('header, footer, nav, main > section, main > div')];
      const rows = [];
      for (const el of candidates) {
        const prev = el.style.display;
        el.style.display = 'none';
        const drop = baseline - doc.scrollWidth;
        el.style.display = prev;
        if (drop > 0) {
          rows.push({
            drop,
            tag: el.tagName.toLowerCase(),
            id: el.id || '',
            cls: (typeof el.className === 'string' ? el.className : '').slice(0, 60),
          });
        }
      }
      rows.sort((a, b) => b.drop - a.drop);
      return { baseline, viewport: vw, overflow: baseline - vw, rows };
    }, width);

    console.log(`\n=== / @ ${width}px  scrollWidth=${out.baseline}  overflow=${out.overflow}px ===`);
    if (out.rows.length === 0) console.log('  nothing attributable');
    for (const r of out.rows) {
      console.log(`  -${String(r.drop).padStart(4)}px  <${r.tag}>${r.id ? ' #' + r.id : ''}  ${r.cls}`);
    }
    await ctx.close();
  }

  await browser.close();
  server.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
