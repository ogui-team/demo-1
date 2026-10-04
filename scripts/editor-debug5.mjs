import { chromium } from 'playwright';

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.goto('http://localhost:3000/?autostart=editor', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => Boolean(window.__Engine), null, { timeout: 30000 });
  try {
    await page.waitForFunction(() => document.querySelector('.editor-dock-layout')?.classList.contains('is-active') === true, null, { timeout: 15000 });
  } catch {}
  await page.waitForTimeout(3000);

  const getTypes = () => page.evaluate(() => {
    const em = window.__Engine?.getEntityManager?.();
    if (!em) return null;
    const entities = em.getEntities?.() ?? [];
    return entities.map((e) => ({ id: e.id, type: e.type, hasLocal: !!e.hasComponent?.('localPlayer'), hasAvatar: !!e.hasComponent?.('dodPlayerAvatar') }));
  });

  console.log('[probe] baseline:', JSON.stringify(await getTypes()));

  // 3 P cycles
  for (let cycle = 1; cycle <= 3; cycle++) {
    await page.keyboard.press('p');
    await page.waitForTimeout(2000);
    await page.keyboard.press('p');
    await page.waitForTimeout(8000);
    console.log(`[probe] after cycle ${cycle}:`, JSON.stringify(await getTypes()));
  }

  await browser.close();
  console.log('[probe] done');
})();
