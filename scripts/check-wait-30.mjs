#!/usr/bin/env node
/**
 * Editor exercise - try opening dock with 30 second wait
 */
import { chromium } from 'playwright';

const PORT = 3000;
const URL = `http://localhost:${PORT}/`;
const ARTEFACT_DIR = '.artifacts/editor-wait-30';

const fs = await import('fs');
const path = await import('path');
fs.mkdirSync(ARTEFACT_DIR, { recursive: true });

let step = 0;
function shot(page, label) {
  const file = path.join(ARTEFACT_DIR, String(++step).padStart(3, '0') + '_' + label + '.png');
  page.screenshot({ path: file, fullPage: true }).catch(() => {});
  console.log('  [' + step + '] ' + label);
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

  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  await shot(page, '00-main-menu');

  // Click through to dock editor
  await page.locator('text=TOOLS & MAP EDITOR').click({ timeout: 5000 });
  await page.waitForTimeout(1000);
  await shot(page, '01-tools-screen');

  await page.locator('text=Map / Room Editor').click({ timeout: 5000 });
  console.log('Waiting 30 seconds for openEditor()...');
  await page.waitForTimeout(30000);
  await shot(page, '02-after-30s-wait');

  const dock = await page.locator('.editor-dock-layout:visible').count();
  console.log('Dock visible: ' + (dock > 0));

  // Check for errors
  console.log('Errors: ' + errors.length);
  for (const e of errors) console.log('  ' + e);

  // List buttons
  const buttons = await page.locator('button:visible').all();
  console.log('Visible buttons: ' + buttons.length);
  for (let i = 0; i < Math.min(buttons.length, 40); i++) {
    const txt = await buttons[i].textContent().catch(() => '(no text)');
    console.log('  btn[' + i + ']: ' + JSON.stringify(txt.slice(0, 60)));
  }

  await browser.close();
  console.log('\nDone.');
}

main().catch((e) => { console.error('Fatal:', e); process.exit(1); });
