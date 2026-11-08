import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const logs = [];
page.on('console', (m) => logs.push(`[${m.type()}] ${m.text()}`));
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto('http://localhost:3000/', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#cs-main-menu', { timeout: 60000 });

const click = async (label, exact = false) => {
  const sel = exact ? `text="${label}"` : `text=${label}`;
  for (const el of await page.locator(sel).elementHandles()) {
    const box = await el.boundingBox();
    if (box && box.width > 0) { await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); return true; }
  }
  return false;
};

console.log('host match:', await click('HOST MATCH / SOLO'));
await page.waitForTimeout(600);
console.log('sandbox:', await click('Solo Sandbox'));
await page.waitForTimeout(600);
console.log('start:', await click('START', true));

const sample = () => page.evaluate(() => {
  const menus = [...document.querySelectorAll('#cs-main-menu')];
  const el = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
  return {
    visibleMenus: menus.filter((m) => getComputedStyle(m).display !== 'none').map((m) => (m.textContent || '').slice(0, 25)),
    topAtCenter: el ? (el.id || el.tagName) : null,
  };
});
for (const t of [8, 16, 24]) {
  await page.waitForTimeout(8000);
  console.log(`+${t}s:`, JSON.stringify(await sample()));
}
console.log('--- state transitions ---');
for (const l of logs.filter((x) => /AppState|GameLaunch|Falling|fallback|Menu/i.test(x)).slice(-25)) console.log(l);
await browser.close();
