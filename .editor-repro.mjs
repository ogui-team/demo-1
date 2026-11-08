import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto('http://localhost:3000/', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#cs-main-menu', { timeout: 60000 });
console.log('main menu present');

async function clickMenuEntry(label, exact = false) {
  const sel = exact ? `text="${label}"` : `text=${label}`;
  const els = await page.locator(sel).elementHandles();
  for (const el of els) {
    const box = await el.boundingBox();
    if (box && box.width > 0) { await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); return true; }
  }
  return false;
}

// 1. Editor flow
ok(await clickMenuEntry('TOOLS & MAP EDITOR'), 'tools entry');
await page.waitForTimeout(700);
ok(await clickMenuEntry('Map / Room Editor'), 'editor entry');

for (const t of [2000, 4000, 8000]) {
  await page.waitForTimeout(t === 2000 ? 2000 : t - (await page.evaluate(() => window.__lastT || 0)));
  const probe = await sample(t);
  console.log(JSON.stringify(probe));
}
await page.screenshot({ path: 'C:/Users/OGUI-USER/AppData/Local/Temp/opencode/fix-editor.png', timeout: 15000 }).catch((e) => console.log('shot fail', e.message));

// input context check
const ctx = await page.evaluate(() => {
  try { return (window.__Engine?.getAuthoritativeInputContext?.() ?? 'unknown'); } catch { return 'unknown'; }
});
console.log('input context in editor:', ctx);

// 2. Launch flow: back out and start solo freeplay from the menu (console reload-free path: reload then go through menu)
await page.evaluate(() => location.reload());
await page.waitForSelector('#cs-main-menu', { timeout: 60000 });
ok(await clickMenuEntry('HOST MATCH / SOLO'), 'host match');
await page.waitForTimeout(600);
ok(await clickMenuEntry('Solo Sandbox'), 'solo sandbox');
await page.waitForTimeout(600);
// launch screen has a start button
ok(await clickMenuEntry('START', true), 'start mode');
await page.waitForTimeout(12000);
// sample twice more: a late state transition (e.g. in_game -> menu) must not pop the menu on its own either
await page.waitForTimeout(8000);
console.log('launch +8s:', JSON.stringify(await sample(0)));
await page.waitForTimeout(8000);
console.log('launch +16s:', JSON.stringify(await sample(0)));
const launchProbe = await sample(0);
console.log('after launch:', JSON.stringify(launchProbe));
await page.screenshot({ path: 'C:/Users/OGUI-USER/AppData/Local/Temp/opencode/fix-launch.png', timeout: 15000 }).catch((e) => console.log('shot fail', e.message));

console.log('--- relevant console lines ---');
for (const l of logs.filter((x) => /AppState|Editor mode entered|Opening editor|Failed/i.test(x)).slice(-30)) console.log(l);
await browser.close();

async function sample(t) {
  return await page.evaluate((ms) => {
    window.__lastT = ms;
    const menus = [...document.querySelectorAll('#cs-main-menu')];
    const guards = [...document.querySelectorAll('#transition-guard-overlay')];
    const el = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
    return {
      at: ms,
      visibleMenus: menus.filter((m) => getComputedStyle(m).display !== 'none').map((m) => (m.textContent || '').slice(0, 30)),
      guardVisible: guards.some((g) => getComputedStyle(g).display !== 'none'),
      topAtCenter: el ? (el.id || el.tagName) : null,
      canvasAlive: !!document.querySelector('canvas'),
    };
  }, t);
}
function ok(v, label) { console.log((v ? 'OK  ' : 'FAIL') + ' ' + label); }
