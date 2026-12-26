/**
 * scripts/snap-cheetahmen.mjs — live snapshots of both Cheetahmen minigames.
 *
 * Drives the REAL menu like a player: keyboard navigation to MINIGAMES ->
 * BROWSE ALL, then a real Playwright pointer click on the catalogue card
 * (data-game-id), presses 1 to pick a brother / moves + attacks, and saves
 * PNGs under snapshots/. Exits non-zero on page errors.
 *
 * Usage: node scripts/snap-cheetahmen.mjs [boot|flagship|nes|all]
 * Requires the client dev server on http://localhost:3000.
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const MODE = process.argv[2] ?? 'all';
const OUT = path.join(process.cwd(), 'snapshots');
fs.mkdirSync(OUT, { recursive: true });

const errors = [];
const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox', '--no-sandbox'],
});
const page = await browser.newContext({ viewport: { width: 1280, height: 720 } }).then((c) => c.newPage());
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errors.push(`[console.error] ${m.text()}`); });

const shot = async (name) => {
  const p = path.join(OUT, name);
  await page.screenshot({ path: p });
  console.log(`[snap] wrote ${p}`);
};
const sleep = (ms) => page.waitForTimeout(ms);

async function openMinigameBrowser() {
  // Root menu: MINIGAMES is index 9 (selectedIndex starts at 0).
  for (let i = 0; i < 9; i += 1) { await page.keyboard.press('ArrowDown'); await sleep(120); }
  await page.keyboard.press('Enter');
  await sleep(800);
  // Minigames screen: BROWSE ALL is index 2.
  for (let i = 0; i < 2; i += 1) { await page.keyboard.press('ArrowDown'); await sleep(120); }
  await page.keyboard.press('Enter');
  await page.waitForSelector('button[data-game-id]', { timeout: 20000 });
}

async function clickCard(id) {
  for (let page_try = 0; page_try < 12; page_try += 1) {
    const card = page.locator(`button[data-game-id="${id}"]`);
    if ((await card.count()) > 0) { await card.click(); return true; }
    // Advance to the next browser page (highest numbered pager button).
    const pages = page.locator('button', { hasText: /^\d+$/ });
    const n = await pages.count();
    if (n === 0) break;
    await pages.nth(n - 1).click();
    await sleep(400);
  }
  return false;
}

async function launch() {
  await page.goto('http://localhost:3000/', { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForSelector('canvas', { timeout: 60000 });
  await sleep(6000); // engine boot + menu vista
}

try {
  if (MODE === 'boot' || MODE === 'all') {
    await launch();
    await shot('cheetahmen-boot-menu.png');
  }

  if (MODE === 'flagship' || MODE === 'all') {
    if (MODE !== 'all') await launch();
    await openMinigameBrowser();
    if (!(await clickCard('cheetahmen'))) throw new Error('cheetahmen card not found');
    await page.waitForSelector('#minigame-hint', { timeout: 30000 });
    await sleep(2500);
    await shot('cheetahmen-flagship-select.png');
    // Hold keys: headless SwiftShader frames can take longer than a tap-press,
    // and a key released between ticks is never seen by the harness.
    const hold = async (key, ms) => { await page.keyboard.down(key); await sleep(ms); await page.keyboard.up(key); };
    await hold('1', 800); // pick Aries -> playing
    await sleep(400);
    await hold('d', 1200);
    await hold('j', 700);
    await sleep(400);
    await shot('cheetahmen-flagship-playing.png');
    await hold('o', 700); // controls hint overlay
    await sleep(300);
    await shot('cheetahmen-flagship-controls.png');
    await page.keyboard.press('Escape');
    await sleep(1200);
  }

  if (MODE === 'nes' || MODE === 'all') {
    if (MODE !== 'all') await launch();
    await openMinigameBrowser();
    if (!(await clickCard('cheetahmen_nes'))) throw new Error('cheetahmen_nes card not found');
    await page.waitForSelector('#minigame-hint', { timeout: 30000 });
    await sleep(2000);
    await page.keyboard.down('ArrowRight');
    await sleep(1800);
    await page.keyboard.down('j');
    await sleep(700);
    await page.keyboard.up('j');
    await sleep(400);
    await shot('cheetahmen-nes-playing.png');
    await page.keyboard.up('ArrowRight');
    await page.keyboard.press('Escape');
    await sleep(1200);
  }
} catch (e) {
  errors.push(`[snap-failed] ${e.message}`);
} finally {
  await browser.close();
}

if (errors.length > 0) {
  console.error(`FAILED (${errors.length} errors):`);
  for (const e of errors.slice(0, 20)) console.error(`  ${e}`);
  process.exit(1);
}
console.log('[snap] done, 0 page errors');
