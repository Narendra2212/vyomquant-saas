#!/usr/bin/env node
/**
 * scripts/attribute-overflow.mjs — attribute document overflow by REMOVAL, not by bounding box.
 *
 * WHY NOT A BOUNDING-BOX WALK. `getBoundingClientRect` reports an element's LAYOUT box and
 * cannot see that an ancestor clips it, so a correctly contained scroll region looks identical
 * to a leaking one. The MOBILE-OVF-01 comment in Pricing.jsx records exactly that trap: a
 * 1152px hero glow was named as an offender while `overflow-hidden` on the hero section was
 * already clipping it, and the removal-based attribution assigned it zero pixels.
 *
 * This hides one subtree at a time with `display: none` and re-measures
 * `documentElement.scrollWidth`. The drop is that subtree's real contribution. It is slower
 * and it is correct.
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
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp',
  '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.xml': 'application/xml', '.txt': 'text/plain', '.map': 'application/json',
};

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
      res.writeHead(404).end('nf');
      return;
    }
    res.writeHead(200, { 'content-type': MIME['.html'] }).end(shell);
  });
}

const WIDTHS = (process.env.ATTR_WIDTHS || '320,768,1024').split(',').map(Number);
const ROUTE = process.env.ATTR_ROUTE || '/';

async function main() {
  const shell = fs.readFileSync(path.join(DIST, 'index.html'), 'utf-8');
  const server = serve(shell);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();

  for (const width of WIDTHS) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    await page.goto(`${origin}${ROUTE}`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(400);

    const result = await page.evaluate((vw) => {
      const doc = document.documentElement;
      const baseline = doc.scrollWidth;
      if (baseline <= vw) return { baseline, overflow: 0, attribution: [] };

      // Walk progressively deeper: start at the top-level sections, then descend into
      // whichever subtree actually owns the overflow.
      const attribution = [];
      let scope = document.body;
      for (let depth = 0; depth < 6; depth += 1) {
        const children = [...scope.children];
        if (children.length === 0) break;
        let worst = null;
        for (const child of children) {
          const prev = child.style.display;
          child.style.display = 'none';
          const after = doc.scrollWidth;
          child.style.display = prev;
          const drop = baseline - after;
          if (drop > 0 && (worst === null || drop > worst.drop)) {
            worst = {
              drop,
              tag: child.tagName.toLowerCase(),
              cls: (typeof child.className === 'string' ? child.className : '').slice(0, 80),
              id: child.id || '',
              node: child,
            };
          }
        }
        if (worst === null) break;
        attribution.push({ depth, drop: worst.drop, tag: worst.tag, cls: worst.cls, id: worst.id });
        scope = worst.node;
      }
      return { baseline, overflow: baseline - vw, attribution };
    }, width);

    console.log(`\n=== ${ROUTE} @ ${width}px  scrollWidth=${result.baseline}  overflow=${result.overflow}px ===`);
    if (result.overflow <= 0) {
      console.log('  within the viewport');
    } else if (result.attribution.length === 0) {
      console.log('  overflow present but no single subtree accounts for it');
    } else {
      for (const a of result.attribution) {
        console.log(`  d${a.depth} -${a.drop}px  <${a.tag}>${a.id ? ' #' + a.id : ''} ${a.cls}`);
      }
    }
    await context.close();
  }

  await browser.close();
  server.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
