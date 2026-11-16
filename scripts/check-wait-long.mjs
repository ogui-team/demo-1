#!/usr/bin/env node
/**
 * Editor exercise - click Map/Room Editor and wait 15 seconds for async open
 */
import { chromium } from 'playwright';

const PORT = 3000;
const URL = `http://localhost:${PORT}/`;
const ARTEFACT_DIR = '.artifacts/editor-wait-long';

const fs = await import('fs');
const path = await import('path');
fs.mkdirSync(ARTEFACT_DIR, { recursive: true });

let step = 0;
function shot(page, label) {
  const file = path.join(ARTEFACT_DIR, String(++step).padStart(3, '0') + '_' + label + '.png');
  page.screenshot({ path: file, fullPage: true }).catch(() => {});
  console.log('  [' + step + '] ' + label);
}

async function safeClick(page, selector, label, timeout = 5000) {
  const loc = page.locator(selector);
  const n = await loc.count();
  if (n === 0) { console.log('    (not found) ' + label); return 0; }
  let clicked = 0;
  for (let i = 0; i < n; i++) {
    try {
      const el = loc.nth(i);
      if (await el.isDisabled()) continue;
      await el.waitFor({ state: 'visible', timeout: timeout });
      await el.click({ timeout: timeout });
      clicked++;
      await page.waitForTimeout(300);
    } catch (e) {
      console.log('    skipped [' + i + '] ' + label + ': ' + String(e).slice(0, 60));
    }
  }
  if (clicked > 0) console.log('  ' + label + ': ' + clicked + '/' + n + ' clicked');
  return clicked;
}

async function main() {
  const browser = await chromium.launch({
    headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox'],
  });
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const page = await context.newPage();

  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('dialog', async (dialog) => {
    console.log('  Dialog: ' + dialog.message());
    await dialog.accept();
  });

  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  await shot(page, '00-main-menu');

  await safeClick(page, 'text=TOOLS & MAP EDITOR', 'TOOLS & MAP EDITOR');
  await page.waitForTimeout(1000);
  await shot(page, '01-tools-screen');

  await safeClick(page, 'text=Map / Room Editor', 'Map / Room Editor');
  console.log('Waiting 15 seconds for openEditor()...');
  await page.waitForTimeout(15000);
  await shot(page, '02-after-15s-wait');

  const dock = await page.locator('.editor-dock-layout:visible').count();
  console.log('Dock visible: ' + (dock > 0));
  const editorMenu = await page.locator('#editor-menu:visible').count();
  console.log('EditorMenu visible: ' + (editorMenu > 0));

  const buttons = await page.locator('button:visible').all();
  console.log('Visible buttons: ' + buttons.length);
  for (let i = 0; i < Math.min(buttons.length, 40); i++) {
    const txt = await buttons[i].textContent().catch(() => '(no text)');
    console.log('  btn[' + i + ']: ' + JSON.stringify(txt.slice(0, 60)));
  }

  const topbar = await page.locator('.editor-dock-layout__slot--topbar:visible').count();
  console.log('Topbar visible: ' + (topbar > 0));
  const left = await page.locator('.editor-dock-layout__slot--left:visible').count();
  console.log('Left slot visible: ' + (left > 0));
  const right = await page.locator('.editor-dock-layout__slot--right:visible').count();
  console.log('Right slot visible: ' + (right > 0));
  const bottom = await page.locator('.editor-dock-layout__slot--bottom:visible').count();
  console.log('Bottom slot visible: ' + (bottom > 0));

  await browser.close();
  console.log('\nDone.');
}

main().catch((e) => { console.error('Fatal:', e); process.exit(1); });
