/**
 * scripts/play-cheetahmen-stage2.mjs — skip to Stage 2 via the QA probe and
 * bot-play the platformer, logging player position from debugGetState().
 * Usage: node scripts/play-cheetahmen-stage2.mjs [port] [seconds]
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const PORT = process.argv[2] ?? '3000';
const BUDGET_S = Number(process.argv[3] ?? 120);
const OUT = path.join(process.cwd(), 'snapshots');
const errors = [];
const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox', '--no-sandbox'],
});
const page = await browser.newContext({ viewport: { width: 1280, height: 720 } }).then((c) => c.newPage());
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errors.push(`[console.error] ${m.text()}`); });
const sleep = (ms) => page.waitForTimeout(ms);
const shot = async (name) => { await page.screenshot({ path: path.join(OUT, name) }); console.log(`[s2] ${name}`); };
const state = () => page.evaluate(() => window.__cheetahmenDebug?.debugGetState() ?? null);
const hold = async (key, ms) => { await page.keyboard.down(key); await sleep(ms); await page.keyboard.up(key); };

await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await page.waitForSelector('canvas', { timeout: 60000 });
await sleep(6000);
for (let i = 0; i < 9; i += 1) { await page.keyboard.press('ArrowDown'); await sleep(120); }
await page.keyboard.press('Enter');
await sleep(800);
for (let i = 0; i < 2; i += 1) { await page.keyboard.press('ArrowDown'); await sleep(120); }
await page.keyboard.press('Enter');
await page.waitForSelector('button[data-game-id="cheetahmen"]', { timeout: 20000 });
await page.locator('button[data-game-id="cheetahmen"]').click();
await page.waitForSelector('#minigame-hint', { timeout: 30000 });
await sleep(2000);
await page.evaluate(() => window.__cheetahmenDebug?.debugSkipToStage(2));
await sleep(1500);
console.log('[s2] after skip:', JSON.stringify(await state()));
await shot('stage2-select.png');
await hold('1', 800);
console.log('[s2] after select:', JSON.stringify(await state()));

// Bot the climb: forward (W), jump when progress stalls, steer X toward 0.
const deadline = Date.now() + BUDGET_S * 1000;
let cycle = 0;
let lastZ = -999;
let stall = 0;
while (Date.now() < deadline) {
  cycle += 1;
  const s = await state();
  if (!s) { console.log('[s2] game gone'); break; }
  console.log(`[s2] cycle ${cycle} state=${s.stageState} stage=${s.stageId} pos=(${s.player.x.toFixed(1)},${s.player.y.toFixed(1)},${s.player.z.toFixed(1)}) grounded=${s.player.grounded} time=${s.timeRemaining.toFixed(0)}`);
  if (s.stageId !== 'stage_2') { console.log('[s2] left stage 2 ->', s.stageId, s.stageState); break; }
  if (s.player.z <= lastZ + 0.05) stall += 1; else stall = 0;
  lastZ = s.player.z;
  // Steer x toward 0 (platforms column).
  if (s.player.x > 0.4) await page.keyboard.down('a');
  else if (s.player.x < -0.4) await page.keyboard.down('d');
  await page.keyboard.down('w');
  await sleep(550);
  if (stall >= 1) {
    await page.keyboard.down('Space');
    await sleep(500);
    await page.keyboard.up('Space');
    await sleep(300);
  }
  await page.keyboard.up('w');
  await page.keyboard.up('a').catch(() => {});
  await page.keyboard.up('d').catch(() => {});
  if (cycle % 3 === 0) await shot(`stage2-play-${cycle}.png`);
  if (stall > 14) { console.log('[s2] STALLED — no z progress'); break; }
}
await shot('stage2-final.png');
console.log('[s2] final:', JSON.stringify(await state()));
await page.keyboard.press('Escape').catch(() => {});
await sleep(800);
await browser.close();
if (errors.length) { console.error('ERRORS:', errors.slice(0, 10)); process.exit(1); }
console.log('[s2] done, 0 page errors');
