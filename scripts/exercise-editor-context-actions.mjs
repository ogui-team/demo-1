#!/usr/bin/env node
/**
 * Editor exercise - click each context menu action individually
 */
import { chromium } from 'playwright';

const PORT = 3000;
const URL = `http://localhost:${PORT}/`;
const ARTEFACT_DIR = '.artifacts/editor-context-actions';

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

  // ── Select first hierarchy row ──
  console.log('\n=== Select Hierarchy Row ===');
  const rows = await page.locator('[data-node-id]').all();
  console.log('Hierarchy rows: ' + rows.length);
  if (rows.length > 0) {
    await rows[0].click({ force: true, timeout: 5000 });
    await page.waitForTimeout(500);
    console.log('  Selected row 0: ' + await rows[0].getAttribute('data-node-id'));
  }
  await shot(page, '02-row-selected');

  // ── Context menu: click each action ──
  console.log('\n=== Context Menu: Each Action ===');
  const contextActions = ['Rename', 'Delete', 'Duplicate', 'Group selected', 'Ungroup', 'Export as Prefab', 'Create child folder', 'Isolate (hide others)', 'Collapse/Expand'];

  for (const action of contextActions) {
    console.log('\n--- Testing: ' + action + ' ---');
    try {
      // Right-click row 0 to open context menu
      await rows[0].click({ button: 'right', force: true, timeout: 5000 });
      await page.waitForTimeout(800);
      await shot(page, '03-context-' + action.toLowerCase().replace(/\s+/g, '-') + '-open');

      // Click the specific action button
      const btn = page.locator('button:visible', { hasText: new RegExp(action, 'i') }).first();
      if ((await btn.count()) > 0) {
        await btn.click({ force: true, timeout: 5000 });
        console.log('  OK: Clicked "' + action + '"');
        await page.waitForTimeout(800);
      } else {
        console.log('    Button not found: ' + action);
      }

      // If rename, type new name
      if (action === 'Rename') {
        const inputs = await page.locator('input').all();
        let renamed = false;
        for (let i = inputs.length - 1; i >= 0; i--) {
          try {
            if (await inputs[i].isVisible() && await inputs[i].isEnabled()) {
              await inputs[i].fill('Context Renamed: ' + action);
              await inputs[i].press('Enter');
              await page.waitForTimeout(500);
              console.log('  OK: Typed rename via input ' + i);
              renamed = true;
              break;
            }
          } catch (e) {
            // try next input
          }
        }
        if (!renamed) console.log('    Could not find visible text input for rename');
      }

      // If delete, accept dialog
      if (action === 'Delete') {
        console.log('  (Delete dialog will be auto-accepted)');
      }

      // Dismiss context menu / overlay
      await page.click('body', { position: { x: 50, y: 50 }, force: true });
      await page.waitForTimeout(300);

    } catch (e) {
      console.log('    SKIP ' + action + ': ' + String(e).slice(0, 80));
      // Try to dismiss any open overlay
      try { await page.keyboard.press('Escape'); } catch {}
      try { await page.click('body', { position: { x: 50, y: 50 }, force: true }); } catch {}
    }
    await shot(page, '04-after-' + action.toLowerCase().replace(/\s+/g, '-'));
  }

  // ── Verify final state ──
  console.log('\n=== Final State ===');
  const finalRows = await page.locator('[data-node-id]').all();
  console.log('Final hierarchy rows: ' + finalRows.length);
  for (let i = 0; i < finalRows.length; i++) {
    const label = await finalRows[i].getAttribute('data-label');
    const nodeId = await finalRows[i].getAttribute('data-node-id');
    console.log('  row[' + i + ']: ' + nodeId + ' = ' + label);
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
