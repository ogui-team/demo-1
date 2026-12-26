/**
 * scripts/play-cheetahmen.mjs — bot-play the flagship Cheetahmen.
 * Launches via the real menu, picks Aries, then loops: run right + attack,
 * switching brother when the active chip gets low, jumping occasionally.
 * Screenshots stage 1 mid-fight and the moment Stage 2 appears, then plays
 * Stage 2 (forward + jumps) with screenshots. Usage: node scripts/play-cheetahmen.mjs [port] [seconds]
 */
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const PORT = process.argv[2] ?? '3000';
const BUDGET_S = Number(process.argv[3] ?? 300);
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
const shot = async (name) => { await page.screenshot({ path: path.join(OUT, name) }); console.log(`[bot] ${name}`); };
const hud = () => page.evaluate(() => document.querySelector('#cheetahmen-hud')?.textContent?.replace(/\s+/g, ' ').trim() ?? '(no hud)');
const stageOf = async () => (await hud()).match(/Stage \d+[^S]*/)?.[0] ?? (await hud());
const chips = () => page.evaluate(() => {
  const out = [];
  document.querySelectorAll('#cheetahmen-hud .cheetahmen-hud-chip-value').forEach((el) => out.push(el.textContent?.trim()));
  return out;
});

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
await sleep(2500);
await page.keyboard.down('1');
await sleep(800);
await page.keyboard.up('1');
console.log('[bot] playing, HUD:', await hud());

const deadline = Date.now() + BUDGET_S * 1000;
let active = 0; // 0 aries 1 hercules 2 apollo
let stage2At = null;
let midShot = false;
let cycle = 0;
while (Date.now() < deadline) {
  cycle += 1;
  const stage = await stageOf();
  const chipVals = await chips();
  const hp = Number.parseInt((chipVals[active] ?? '999').split('/')[0], 10);
  if (!midShot) { await shot('play-stage1-midfight.png'); midShot = true; }
  if (/Stage 2/.test(stage)) {
    if (!stage2At) {
      stage2At = Date.now();
      console.log('[bot] REACHED STAGE 2:', stage, '| chips:', chipVals.join(','));
      await shot('play-stage2-select.png');
    }
    // Stage 2 (platformer): select brother, walk forward with jumps.
    if (cycle % 6 === 0) { await page.keyboard.down(String(active + 1)); await sleep(200); await page.keyboard.up(String(active + 1)); }
    await page.keyboard.down('w');
    await sleep(500);
    await page.keyboard.down('Space');
    await sleep(180);
    await page.keyboard.up('Space');
    await sleep(500);
    await page.keyboard.up('w');
    if (cycle % 4 === 0) await shot('play-stage2-climbing.png');
    if (Date.now() - stage2At > 45000) { console.log('[bot] ending stage-2 observation window'); break; }
    continue;
  }
  // Switch brother when the active one is nearly dead.
  if (hp < 30) {
    for (let tries = 0; tries < 3; tries += 1) {
      const next = (active + 1) % 3;
      const nhp = Number.parseInt((chipVals[next] ?? '0').split('/')[0], 10);
      if (nhp > 30) {
        active = next;
        await page.keyboard.down(String(next + 1));
        await sleep(250);
        await page.keyboard.up(String(next + 1));
        console.log(`[bot] switched to brother ${next + 1} (hp ${nhp})`);
        break;
      }
      if (tries === 2) console.log('[bot] all brothers low:', chipVals.join(','));
    }
  }
  // Run right, chop, occasional jump.
  await page.keyboard.down('d');
  await sleep(350);
  await page.keyboard.down('j');
  await sleep(220);
  await page.keyboard.up('j');
  if (cycle % 5 === 0) {
    await page.keyboard.down('Space');
    await sleep(150);
    await page.keyboard.up('Space');
  }
  await sleep(250);
  await page.keyboard.up('d');
  if (cycle % 20 === 0) console.log(`[bot] cycle ${cycle} stage=${stage} chips=${chipVals.join(',')} hud=${await hud()}`);
}
console.log('[bot] final HUD:', await hud());
await shot('play-final.png');
await page.keyboard.press('Escape').catch(() => {});
await sleep(1000);
await browser.close();
if (errors.length) { console.error('ERRORS:', errors.slice(0, 10)); process.exit(1); }
console.log('[bot] done, 0 page errors');
