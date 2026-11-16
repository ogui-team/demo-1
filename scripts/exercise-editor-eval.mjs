#!/usr/bin/env node
/**
 * Editor exercise - use evaluate to dispatch events directly on DOM
 */
import { chromium } from 'playwright';

const PORT = 3000;
const URL = `http://localhost:${PORT}/`;
const ARTEFACT_DIR = '.artifacts/editor-eval';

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
  await page.locator('text=Map / Room Editor').click({ timeout: 5000 });
  console.log('Waiting 35 seconds for openEditor()...');
  await page.waitForTimeout(35000);
  await shot(page, '01-dock-editor-opened');
  await page.waitForTimeout(2000);

  // ── Evaluate: click hierarchy row 0 ──
  console.log('\n=== Evaluate-Click Hierarchy Row ===');
  try {
    await page.evaluate(() => {
      const rows = document.querySelectorAll('[data-node-id]');
      if (rows.length > 0) {
        rows[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
        rows[0].dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
        rows[0].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        return { clicked: true, nodeId: rows[0].getAttribute('data-node-id'), label: rows[0].getAttribute('data-label') };
      }
      return { clicked: false, count: rows.length };
    });
    await page.waitForTimeout(500);
    console.log('  OK: Evaluate-clicked row 0');
  } catch (e) {
    console.log('    SKIP: ' + String(e).slice(0, 60));
  }
  await shot(page, '02-row-eval-clicked');

  // ── Evaluate: right-click row 0 for context menu ──
  console.log('\n=== Evaluate Right-Click Context Menu ===');
  try {
    const result = await page.evaluate(() => {
      const rows = document.querySelectorAll('[data-node-id]');
      if (rows.length === 0) return { error: 'no rows' };
      const row = rows[0];
      const rect = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2, clientX: rect.left + 10, clientY: rect.top + 10 }));
      row.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 2, clientX: rect.left + 10, clientY: rect.top + 10 }));
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: rect.left + 10, clientY: rect.top + 10 }));
      return { rightClicked: true, nodeId: row.getAttribute('data-node-id'), rect: { x: rect.left, y: rect.top, w: rect.width, h: rect.height } };
    });
    console.log('  Right-click result:', JSON.stringify(result));
    await page.waitForTimeout(800);
    await shot(page, '03-context-menu-open');
  } catch (e) {
    console.log('    SKIP: ' + String(e).slice(0, 60));
  }

  // ── Click context menu actions ──
  console.log('\n=== Click Context Menu Actions ===');
  const actions = ['Rename', 'Delete', 'Duplicate', 'Group selected', 'Ungroup', 'Export as Prefab', 'Create child folder', 'Isolate (hide others)', 'Collapse/Expand'];
  
  for (const action of actions) {
    console.log('\n--- Testing: ' + action + ' ---');
    try {
      // First re-open context menu
      await page.evaluate(() => {
        const rows = document.querySelectorAll('[data-node-id]');
        if (rows.length > 0) {
          const row = rows[0];
          const rect = row.getBoundingClientRect();
          row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: rect.left + 10, clientY: rect.top + 10 }));
        }
      });
      await page.waitForTimeout(500);

      // Click the action button
      const btn = page.locator('button:visible', { hasText: new RegExp(action, 'i') }).first();
      if ((await btn.count()) > 0) {
        await btn.click({ force: true, timeout: 5000 });
        console.log('  OK: Clicked "' + action + '"');
        await page.waitForTimeout(600);
      } else {
        console.log('    Button not found: ' + action);
      }

      // Handle rename input
      if (action === 'Rename') {
        const inputs = await page.locator('input:visible:enabled[type="text"]').all();
        if (inputs.length > 0) {
          try {
            await inputs[inputs.length - 1].fill('Eval Renamed: ' + action);
            await inputs[inputs.length - 1].press('Enter');
            await page.waitForTimeout(500);
            console.log('  OK: Typed rename');
          } catch (e) {
            console.log('    Rename fill failed: ' + String(e).slice(0, 60));
          }
        }
      }

      // Dismiss overlay
      await page.click('body', { position: { x: 50, y: 50 }, force: true });
      await page.waitForTimeout(300);

    } catch (e) {
      console.log('    SKIP ' + action + ': ' + String(e).slice(0, 80));
      try { await page.keyboard.press('Escape'); } catch {}
      try { await page.click('body', { position: { x: 50, y: 50 }, force: true }); } catch {}
    }
    await shot(page, '04-after-' + action.toLowerCase().replace(/\s+/g, '-'));
  }

  // ── Final state ──
  console.log('\n=== Final State ===');
  try {
    const info = await page.evaluate(() => {
      const rows = document.querySelectorAll('[data-node-id]');
      return Array.from(rows).map((r, i) => ({
        index: i,
        nodeId: r.getAttribute('data-node-id'),
        label: r.getAttribute('data-label'),
      }));
    });
    console.log('  Rows:', JSON.stringify(info, null, 2));
  } catch (e) {
    console.log('    Evaluate failed: ' + String(e).slice(0, 60));
  }
  await shot(page, '05-final-state');

  console.log('\n=== ERRORS (' + errors.length + ') ===');
  for (const e of errors) console.log('  ' + e);

  await browser.close();
  console.log('\nDone. Screenshots in ' + ARTEFACT_DIR);
}

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});
