#!/usr/bin/env node
/**
 * scripts/attribute-states.mjs — measure overflow in each STATE, not just on load.
 *
 * A fresh-load measurement said 0px while the Playwright suite said 356px at 320. A number
 * that changes between runs is a number measured in the wrong state, so this walks the states
 * the brief lists -- load, fonts settled, scrolled, resized, consent dismissed, table
 * interacted with -- and attributes the overflow at each one.
 *
 * Attribution is by REMOVAL. A bounding-box walk reports an element's layout box and cannot
 * see that an ancestor clips it; the MOBILE-OVF-01 comment in Pricing.jsx records that trap
 * exactly, where a 1152px hero glow was blamed while `overflow-hidden` was already clipping it.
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
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.xml': 'application/xml',
  '.txt': 'text/plain', '.map': 'application/json',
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

/** Attribute current overflow to the smallest identifiable subtree, by removal. */
const ATTRIBUTE = (vw) => {
  const doc = document.documentElement;
  const baseline = doc.scrollWidth;
  if (baseline <= vw) return { scrollWidth: baseline, overflow: 0, owners: [] };

  // Every element that could own it, not just sections -- the leak may be a single span.
  const owners = [];
  const candidates = [...document.querySelectorAll('body *')];
  for (const el of candidates) {
    if (!el.parentElement) continue;
    const prev = el.style.display;
    el.style.display = 'none';
    const drop = baseline - doc.scrollWidth;
    el.style.display = prev;
    if (drop > 0) {
      const cs = getComputedStyle(el);
      let depth = 0; let n = el;
      while ((n = n.parentElement)) depth += 1;
      owners.push({
        drop,
        depth,
        tag: el.tagName.toLowerCase(),
        id: el.id || '',
        cls: (typeof el.className === 'string' ? el.className : '').slice(0, 64),
        position: cs.position,
        overflowX: cs.overflowX,
        text: (el.textContent || '').trim().slice(0, 36),
      });
    }
  }
  // Deepest first: the innermost element that still accounts for the full drop is the cause.
  owners.sort((a, b) => b.drop - a.drop || b.depth - a.depth);
  return { scrollWidth: baseline, overflow: baseline - vw, owners: owners.slice(0, 6) };
};

async function main() {
  const shell = fs.readFileSync(path.join(DIST, 'index.html'), 'utf-8');
  const server = serve(shell);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();

  const width = Number(process.env.STATE_WIDTH || 320);
  const ctx = await browser.newContext({ viewport: { width, height: 800 } });
  const page = await ctx.newPage();
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });

  const states = [
    ['on domcontentloaded', async () => {}],
    ['networkidle', async () => { await page.waitForLoadState('networkidle'); }],
    ['fonts ready', async () => { await page.evaluate(() => document.fonts && document.fonts.ready); await page.waitForTimeout(250); }],
    ['scrolled to pricing', async () => {
      await page.evaluate(() => document.querySelector('#pricing')?.scrollIntoView());
      await page.waitForTimeout(400);
    }],
    ['scrolled to bottom', async () => {
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(400);
    }],
    ['consent dismissed', async () => {
      const btn = page.getByRole('button', { name: /reject analytics/i });
      if (await btn.count() > 0) { await btn.first().click(); await page.waitForTimeout(300); }
    }],
    ['table scrolled right', async () => {
      await page.evaluate(() => {
        const r = document.querySelector('#pricing [role="region"]');
        if (r) r.scrollLeft = r.scrollWidth;
      });
      await page.waitForTimeout(300);
    }],
    ['resized down and back', async () => {
      await page.setViewportSize({ width: 280, height: 800 });
      await page.waitForTimeout(250);
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(350);
    }],
  ];

  for (const [label, act] of states) {
    await act();
    const r = await page.evaluate(ATTRIBUTE, width);
    const flag = r.overflow > 0 ? 'OVERFLOW' : 'ok      ';
    console.log(`\n[${flag}] ${label}: scrollWidth=${r.scrollWidth} (viewport ${width}, +${r.overflow})`);
    for (const o of r.owners) {
      console.log(
        `    -${String(o.drop).padStart(4)}px d${o.depth} <${o.tag}>${o.id ? ' #' + o.id : ''} `
        + `pos=${o.position} ovfX=${o.overflowX} .${o.cls} :: ${JSON.stringify(o.text)}`,
      );
    }
  }

  await ctx.close();
  await browser.close();
  server.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
