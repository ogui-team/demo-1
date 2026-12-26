/**
 * scripts/snap-asset.mjs — Playwright studio contact-sheet capture.
 *
 * Usage:
 *   node scripts/snap-asset.mjs [recipe-id] [seed]
 *   recipe-id: any registry id or short name (ruin_arch, frontier_beacon,
 *              wind_bent_tree, or the full AURELIA_Prop_*_LOD0 ids)
 *   seed:      defaults to 1
 *
 * Requires the dev server (`npm run dev`) on localhost:8080 and Playwright's
 * chromium (`npx playwright install chromium`).
 *
 * Waits for window.__studioReady (the studio bootstrap mounts the recipe,
 * frames the camera, and completes 2 rAF renders before setting it), then
 * captures the four studio views (front, threeQuarter, side, back) and
 * stitches them into one 2x2 PNG contact sheet with an in-page <canvas>
 * (no extra npm deps). Exits non-zero on console.error, pageerror, an
 * unknown recipe id, or a studio-ready timeout.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const RECIPE_ID = process.argv[2] ?? 'wind_bent_tree';
const SEED = Number(process.argv[3] ?? process.env.SEED ?? 1);
const DEV_URL = `http://localhost:3000/?studio=asset&id=${encodeURIComponent(RECIPE_ID)}&seed=${SEED}`;
const SNAP_DIR = path.join(process.cwd(), 'snapshots');
const OUT_PATH = path.join(SNAP_DIR, `asset-${RECIPE_ID}-seed${SEED}.png`);
const VIEWS = ['front', 'threeQuarter', 'side', 'back'];
const READY_TIMEOUT_MS = Number(process.env.READY_TIMEOUT_MS ?? 60000);

const pageErrors = [];
let failed = false;
const fail = (msg) => {
  failed = true;
  console.error(`[snap-asset] ${msg}`);
  pageErrors.push(msg);
};

const browser = await chromium.launch({
  headless: true,
  args: [
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader',
    '--disable-gpu-sandbox',
    '--no-sandbox',
  ],
});

try {
  const context = await browser.newContext({ viewport: { width: 1024, height: 1024 } });
  const page = await context.newPage();

  page.on('console', (msg) => {
    if (msg.type() === 'error') fail(`[console.error] ${msg.text()}`);
  });
  page.on('pageerror', (err) => fail(`[pageerror] ${err?.stack || err?.message || String(err)}`));

  await page.goto(DEV_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });

  // Missing recipe id: the studio bootstrap sets __studioError and never sets
  // __studioReady — check both so the failure names the cause, not a timeout.
  const studioError = await page.evaluate(() => window.__studioError ?? null);
  if (studioError) {
    fail(`studio error: ${studioError.message}`);
  } else {
    try {
      await page.waitForFunction(() => window.__studioReady === true, { timeout: READY_TIMEOUT_MS });
    } catch {
      const lateError = await page.evaluate(() => window.__studioError ?? null);
      fail(`timed out after ${READY_TIMEOUT_MS}ms waiting for __studioReady${lateError ? `: ${lateError.message}` : ' (no __studioError set)'}`);
    }
  }

  if (!failed) {
    const dataUrls = [];
    for (const view of VIEWS) {
      await page.evaluate((v) => window.__studioSetView?.(v), view);
      // Two rAF ticks = at least one render with the new camera pose.
      await page.evaluate(() => new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      }));
      const dataUrl = await page.evaluate(() => {
        const canvas = document.querySelector('canvas');
        return canvas ? canvas.toDataURL('image/png') : null;
      });
      if (!dataUrl) {
        fail(`no canvas capture for view ${view}`);
        break;
      }
      dataUrls.push(dataUrl);
    }

    if (dataUrls.length === VIEWS.length) {
      const stats = await page.evaluate(() => window.__studioStats ?? null);
      if (stats) console.log('[snap-asset] stats:', JSON.stringify(stats));

      // Stitch the 2x2 contact sheet with an offscreen page canvas.
      const composite = await page.evaluate((urls) => new Promise((resolve, reject) => {
        const panel = new Image();
        panel.onload = () => {
          const w = panel.naturalWidth;
          const h = panel.naturalHeight;
          const sheet = document.createElement('canvas');
          sheet.width = w * 2;
          sheet.height = h * 2;
          const ctx = sheet.getContext('2d');
          let loaded = 0;
          const finish = () => {
            if (++loaded === urls.length) resolve(sheet.toDataURL('image/png'));
          };
          urls.forEach((u, i) => {
            const img = new Image();
            img.onload = () => {
              ctx.drawImage(img, (i % 2) * w, Math.floor(i / 2) * h, w, h);
              finish();
            };
            img.onerror = () => reject(new Error(`failed to load panel ${i}`));
            img.src = u;
          });
        };
        panel.onerror = () => reject(new Error('failed to load first panel'));
        panel.src = urls[0];
      }), dataUrls);

      fs.mkdirSync(SNAP_DIR, { recursive: true });
      fs.writeFileSync(OUT_PATH, Buffer.from(composite.split(',')[1], 'base64'));
      console.log(`[snap-asset] Wrote ${OUT_PATH} (2x2 contact sheet, views: ${VIEWS.join(', ')})`);
    }
  }
} catch (err) {
  fail(`unexpected failure: ${err?.stack || err?.message || String(err)}`);
} finally {
  await browser.close();
}

if (failed) {
  console.error(`[snap-asset] FAILED (${pageErrors.length} error(s)):`);
  for (const e of pageErrors) console.error(`  ${e}`);
  process.exit(1);
}
process.exit(0);
