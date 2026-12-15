#!/usr/bin/env node
/**
 * scripts/diagnose-overflow.mjs — name the element that overflows, instead of guessing.
 *
 * `document.scrollWidth` tells you the page is too wide and nothing about why. This walks the
 * tree and reports every element whose right edge extends past the viewport, sorted widest
 * first, with the computed properties that usually cause it. The fix follows from the answer;
 * without it the temptation is `overflow-x: hidden` on <body>, which hides the symptom and
 * leaves the content unreachable.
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
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff',
  '.woff2': 'font/woff2', '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.map': 'application/json; charset=utf-8',
};

/** Serve dist the way production does: assets by path, everything else the SPA shell. */
function serve(shell) {
  return createServer((req, res) => {
    const uri = decodeURIComponent((req.url || '/').split('?')[0]);
    if (path.extname(uri) !== '') {
      const file = path.join(DIST, uri);
      if (file.startsWith(DIST) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        res.writeHead(200, { 'content-type': MIME[path.extname(uri)] || 'application/octet-stream' });
        res.end(fs.readFileSync(file));
        return;
      }
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME['.html'] }).end(shell);
  });
}

const ROUTES = (process.env.DIAGNOSE_ROUTES || '/').split(',');
const WIDTHS = (process.env.DIAGNOSE_WIDTHS || '320,768,1024').split(',').map(Number);

async function main() {
  const shell = fs.readFileSync(path.join(DIST, 'index.html'), 'utf-8');
  const server = serve(shell);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const browser = await chromium.launch();
  for (const route of ROUTES) {
    for (const width of WIDTHS) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      const page = await context.newPage();
      await page.goto(`${origin}${route}`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(400);

      const report = await page.evaluate((vw) => {
        const doc = document.documentElement;
        const offenders = [];
        for (const el of document.querySelectorAll('*')) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          if (r.right <= vw + 1) continue;
          const cs = getComputedStyle(el);
          offenders.push({
            tag: el.tagName.toLowerCase(),
            cls: (typeof el.className === 'string' ? el.className : '').slice(0, 70),
            right: Math.round(r.right),
            width: Math.round(r.width),
            scrollW: el.scrollWidth,
            minWidth: cs.minWidth,
            overflowX: cs.overflowX,
            position: cs.position,
            whiteSpace: cs.whiteSpace,
            depth: (() => { let d = 0, n = el; while ((n = n.parentElement)) d += 1; return d; })(),
          });
        }
        offenders.sort((a, b) => b.right - a.right || a.depth - b.depth);
        return { scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth, offenders: offenders.slice(0, 12) };
      }, width);

      console.log(`\n=== ${route} @ ${width}px  scrollWidth=${report.scrollWidth} clientWidth=${report.clientWidth} ===`);
      if (report.offenders.length === 0) console.log('  no element extends past the viewport');
      for (const o of report.offenders) {
        console.log(
          `  right=${String(o.right).padStart(5)} w=${String(o.width).padStart(5)} `
          + `scrollW=${String(o.scrollW).padStart(5)} minW=${o.minWidth} ovfX=${o.overflowX} `
          + `pos=${o.position} ws=${o.whiteSpace} d=${o.depth} <${o.tag}> ${o.cls}`,
        );
      }
      await context.close();
    }
  }
  await browser.close();
  server.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
