#!/usr/bin/env node
/**
 * Editor exercise - force clicks, evaluate-based interaction
 */
import { chromium } from 'playwright';

const PORT = 3000;
const URL = `http://localhost:${PORT}/`;
const ARTEFACT_DIR = '.artifacts/editor-force';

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
  page.on('dialog', async (dialog) => {
    console.log('  Dialog: ' + dialog.message());
    await dialog.accept();
    await page.waitForTimeout(500);
  });

  console.log('Opening main menu...');
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  await shot(page, '00-main-menu');

  // ── Open dock editor ──
  console.log('\n=== Open Dock Editor ===');
  await page.locator('text=TOOLS & MAP EDITOR').click({ timeout: 5000 });
  await page.waitForTimeout(1000);
  await shot(page, '01-tools-screen');

  await page.locator('text=Map / Room Editor').click({ timeout: 5000 });
  console.log('Waiting 35 seconds for openEditor()...');
  await page.waitForTimeout(35000);
  await shot(page, '02-dock-editor-opened');

  // ── Wait for hierarchy to stabilize ──
  console.log('\n=== Wait for hierarchy to stabilize ===');
  await page.waitForTimeout(2000);
  await shot(page, '03-stabilized');

  // ── Force-click hierarchy rows ──
  console.log('\n=== Force-Click Hierarchy Rows ===');
  const rows = await page.locator('[data-node-id]').all();
  console.log('Hierarchy rows: ' + rows.length);
  for (let i = 0; i < rows.length; i++) {
    try {
      await rows[i].click({ force: true, timeout: 5000 });
      console.log('  Force-clicked row ' + i);
      await page.waitForTimeout(500);
    } catch (e) {
      console.log('    SKIP row ' + i + ': ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '04-rows-clicked');

  // ── Try context menu with force ──
  console.log('\n=== Force Right-Click Context Menu ===');
  const rows2 = await page.locator('[data-node-id]').all();
  if (rows2.length > 0) {
    try {
      await rows2[0].click({ button: 'right', force: true, timeout: 5000 });
      await page.waitForTimeout(800);
      await shot(page, '05-context-menu-open');
      
      // Check if context menu appeared - look for buttons with specific text
      const menuBtns = await page.locator('button:visible').all();
      console.log('  Visible buttons: ' + menuBtns.length);
      for (let i = 0; i < menuBtns.length; i++) {
        const txt = await menuBtns[i].textContent().catch(() => '(no text)');
        console.log('    btn[' + i + ']: ' + JSON.stringify(txt.slice(0, 50)));
      }
      
      // Dismiss
      await page.click('body', { position: { x: 50, y: 50 }, force: true });
    } catch (e) {
      console.log('    SKIP right-click: ' + String(e).slice(0, 60));
    }
  }

  // ── Double-click with force ──
  console.log('\n=== Force Double-Click Rename ===');
  const rows3 = await page.locator('[data-node-id]').all();
  if (rows3.length > 0) {
    try {
      await rows3[0].dblclick({ force: true, timeout: 5000 });
      await page.waitForTimeout(1000);
      await shot(page, '06-dblclick-rename');
      
      // Check for rename input
      const inputs = await page.locator('input').all();
      console.log('  Visible inputs after dblclick: ' + inputs.length);
      for (let i = 0; i < inputs.length; i++) {
        const visible = await inputs[i].isVisible();
        if (visible) {
          try {
            await inputs[i].fill('Force Renamed');
            await inputs[i].press('Enter');
            await page.waitForTimeout(500);
            console.log('  OK: Renamed via force input ' + i);
          } catch (e) {
            console.log('    SKIP input fill ' + i + ': ' + String(e).slice(0, 60));
          }
        }
      }
    } catch (e) {
      console.log('    SKIP dblclick: ' + String(e).slice(0, 60));
    }
  }

  // ── Try evaluating DOM directly ──
  console.log('\n=== Evaluate-based Interaction ===');
  try {
    const result = await page.evaluate(() => {
      const rows = document.querySelectorAll('[data-node-id]');
      const info = [];
      rows.forEach((row, i) => {
        info.push({
          index: i,
          nodeId: row.getAttribute('data-node-id'),
          label: row.getAttribute('data-label'),
          visible: row.offsetParent !== null,
          disabled: row.disabled,
        });
      });
      return info;
    });
    console.log('  DOM rows:', JSON.stringify(result, null, 2));
  } catch (e) {
    console.log('    Evaluate failed: ' + String(e).slice(0, 60));
  }

  // ── Try clicking spawn card ──
  console.log('\n=== Spawn Card Click ===');
  await page.locator('.editor-dock-layout__slot--bottom button:visible', { hasText: /Spawn Library/i }).click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(500);
  const spawnCards = await page.locator('[data-prefab-id]').all();
  console.log('Spawn cards: ' + spawnCards.length);
  if (spawnCards.length > 0) {
    try {
      await spawnCards[0].click({ force: true, timeout: 5000 });
      console.log('  Force-clicked spawn card 0');
      await page.waitForTimeout(800);
    } catch (e) {
      console.log('    SKIP spawn card: ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '07-spawn-card');

  // ── Try spawning via evaluate ──
  console.log('\n=== Direct Canvas Click ===');
  const canvas = page.locator('canvas').first();
  if ((await canvas.count()) > 0) {
    const box = await canvas.boundingBox();
    if (box) {
      await page.mouse.click(box.width / 2, box.height / 2);
      await page.waitForTimeout(500);
      console.log('  OK: Clicked canvas center');
    }
  }

  await shot(page, '08-final-state');

  console.log('\n=== ERRORS (' + errors.length + ') ===');
  for (const e of errors) console.log('  ' + e);

  await browser.close();
  console.log('\nDone. Screenshots in ' + ARTEFACT_DIR);
}

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});
