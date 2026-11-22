import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: false, args: ['--disable-backgrounding-occluded-windows', '--window-size=1600,900'] });
const context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
const page = await context.newPage();
await page.goto('http://localhost:3000/', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('#cs-main-menu', { state: 'visible', timeout: 60000 });

const click = async (text) => {
  const item = page.locator('#cs-main-menu li, #cs-main-menu button, #cs-main-menu [data-menu-index]').filter({ hasText: text }).first();
  await item.click();
  console.log(`clicked: ${text}`);
};

await click('AURELIA HUB');
await page.waitForTimeout(2500);
console.log('--- after AURELIA HUB ---');
await dumpMenu(page);

await click('CREATE NEW CHARACTER');
await page.waitForTimeout(2500);
console.log('--- after CREATE NEW CHARACTER ---');
await dumpMenu(page);

await browser.close();

async function dumpMenu(page) {
  const info = await page.evaluate(() => {
    const menu = document.getElementById('cs-main-menu');
    const out = [];
    if (!menu) return out;
    const walk = (el) => {
      for (const child of el.querySelectorAll('button, [data-menu-index], [role="button"]')) {
        const rect = child.getBoundingClientRect();
        const cs = getComputedStyle(child);
        out.push({
          tag: child.tagName,
          id: child.id || null,
          cls: (child.className || '').toString().slice(0, 40),
          text: (child.textContent || '').trim().slice(0, 48),
          visible: rect.width > 0 && rect.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden',
          display: cs.display,
          rect: `${Math.round(rect.width)}x${Math.round(rect.height)}`,
        });
      }
    };
    walk(menu);
    // Also anything outside the menu with a button (the sheet might mount elsewhere)
    for (const child of document.querySelectorAll('body > div button')) {
      const rect = child.getBoundingClientRect();
      const cs = getComputedStyle(child);
      if (cs.display === 'none') continue;
      out.push({
        tag: child.tagName,
        id: child.id || null,
        cls: (child.className || '').toString().slice(0, 40),
        text: (child.textContent || '').trim().slice(0, 48),
        visible: rect.width > 0 && rect.height > 0,
        display: cs.display,
        rect: `${Math.round(rect.width)}x${Math.round(rect.height)}`,
      });
    }
    return out;
  });
  for (const row of info) {
    console.log(`${row.visible ? 'V' : 'H'} ${row.tag}#${row.id ?? ''} "${row.text}" ${row.rect} display=${row.display}`);
  }
}
