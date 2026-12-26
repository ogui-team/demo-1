/**
 * scripts/probe-cheetahmen-inputs.mjs — input verification probe.
 * Launches both Cheetahmen games on a FRESH dev server and drives every
 * advertised input with real Playwright keyboard/mouse, screenshotting each
 * step into snapshots/input-*.png and dumping the HUD DOM text per step.
 * Usage: node scripts/probe-cheetahmen-inputs.mjs [port]
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const PORT = process.argv[2] ?? '3001';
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

const sleep = (ms) => page.waitForTimeout(ms);
const shot = async (name) => { await page.screenshot({ path: path.join(OUT, name) }); console.log(`[probe] ${name}`); };
const hold = async (key, ms) => { await page.keyboard.down(key); await sleep(ms); await page.keyboard.up(key); };
const hudText = async (sel) => (await page.evaluate((s) => document.querySelector(s)?.textContent?.trim() ?? '(absent)', sel));

async function launchGame(id) {
  await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
  await page.waitForSelector('canvas', { timeout: 60000 });
  await sleep(6000);
  for (let i = 0; i < 9; i += 1) { await page.keyboard.press('ArrowDown'); await sleep(120); }
  await page.keyboard.press('Enter');
  await sleep(800);
  for (let i = 0; i < 2; i += 1) { await page.keyboard.press('ArrowDown'); await sleep(120); }
  await page.keyboard.press('Enter');
  await page.waitForSelector('button[data-game-id]', { timeout: 20000 });
  for (let t = 0; t < 12; t += 1) {
    const card = page.locator(`button[data-game-id="${id}"]`);
    if ((await card.count()) > 0) { await card.click(); break; }
    const pages = page.locator('button', { hasText: /^\d+$/ });
    await pages.nth((await pages.count()) - 1).click();
    await sleep(400);
  }
  await page.waitForSelector('#minigame-hint', { timeout: 30000 });
  await sleep(2500);
  // Real mouse click on the canvas (focus click, like a player).
  await page.mouse.click(640, 400);
  await sleep(400);
}

try {
  console.log('=== FLAGSHIP ===');
  await launchGame('cheetahmen');
  console.log('[probe] hud after launch:', await hudText('#cheetahmen-hud'));
  await shot('input-1-flagship-select.png');
  await hold('d', 1000); // should NOT move yet (select state)
  await hold('1', 900);  // select Aries
  console.log('[probe] hud after 1:', await hudText('#cheetahmen-hud'));
  await shot('input-2-flagship-after-select-key.png');
  await hold('ArrowRight', 1600);
  await shot('input-3-flagship-moved-right.png');
  await page.keyboard.down('Space');
  await sleep(350);
  await shot('input-4-flagship-jump.png');
  await sleep(600);
  await page.keyboard.up('Space');
  await hold('j', 900);
  await shot('input-5-flagship-attack-key.png');
  await page.mouse.down();
  await sleep(900);
  await shot('input-6-flagship-attack-mouse.png');
  await page.mouse.up();
  console.log('[probe] hud after attacks:', await hudText('#cheetahmen-hud'));
  await page.keyboard.press('Escape');
  await sleep(1500);

  console.log('=== NES ===');
  await launchGame('cheetahmen_nes');
  console.log('[probe] hud after launch:', await hudText('#cheetahmen-nes-hud'));
  await shot('input-7-nes-start.png');
  await hold('ArrowRight', 1600);
  await shot('input-8-nes-moved.png');
  await page.keyboard.down('Space');
  await sleep(350);
  await shot('input-9-nes-jump.png');
  await sleep(600);
  await page.keyboard.up('Space');
  await hold('j', 900);
  await shot('input-10-nes-attack.png');
  await page.mouse.down();
  await sleep(700);
  await page.mouse.up();
  console.log('[probe] hud after inputs:', await hudText('#cheetahmen-nes-hud'));
  await page.keyboard.press('Escape');
  await sleep(1200);
} catch (e) {
  errors.push(`[probe-failed] ${e.message}`);
} finally {
  await browser.close();
}
if (errors.length > 0) {
  console.error(`FAILED (${errors.length}):`);
  for (const e of errors.slice(0, 20)) console.error(`  ${e}`);
  process.exit(1);
}
console.log('[probe] done, 0 page errors');
