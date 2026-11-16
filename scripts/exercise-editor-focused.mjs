#!/usr/bin/env node
/**
 * Focused editor exercise: select entities first, then test inspector rename,
 * context menu rename, spawn-to-viewport, and inspector field edits.
 */
import { chromium } from 'playwright';

const PORT = 3000;
const URL = `http://localhost:${PORT}/`;
const ARTEFACT_DIR = '.artifacts/editor-focused';

const fs = await import('fs');
const path = await import('path');
fs.mkdirSync(ARTEFACT_DIR, { recursive: true });

let step = 0;
function shot(page, label) {
  const file = path.join(ARTEFACT_DIR, String(++step).padStart(3, '0') + '_' + label + '.png');
  page.screenshot({ path: file, fullPage: true }).catch(() => {});
  console.log('  [' + step + '] ' + label);
}

async function safeClickOne(page, selector, label, timeout = 5000) {
  const loc = page.locator(selector);
  const n = await loc.count();
  if (n === 0) { console.log('    (not found) ' + label); return false; }
  try {
    const el = loc.first();
    if (await el.isDisabled()) { console.log('    (disabled) ' + label); return false; }
    await el.waitFor({ state: 'visible', timeout: timeout });
    await el.click({ timeout: timeout });
    await page.waitForTimeout(400);
    console.log('  OK: ' + label);
    return true;
  } catch (e) {
    console.log('    SKIP: ' + label + ' - ' + String(e).slice(0, 60));
    return false;
  }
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
  await safeClickOne(page, 'text=TOOLS & MAP EDITOR', 'TOOLS & MAP EDITOR');
  await page.waitForTimeout(1000);
  await shot(page, '01-tools-screen');

  await safeClickOne(page, 'text=Map / Room Editor', 'Map / Room Editor');
  console.log('Waiting 35 seconds for openEditor()...');
  await page.waitForTimeout(35000);
  await shot(page, '02-dock-editor-opened');

  const dock = await page.locator('.editor-dock-layout:visible').count();
  console.log('Dock visible: ' + (dock > 0));
  if (dock === 0) {
    console.log('  ERROR: Dock editor did not open');
    await browser.close();
    return;
  }

  // ── Select an entity to unlock inspector ──
  console.log('\n=== Select Entity to Unlock Inspector ===');
  const rows = await page.locator('[data-node-id]').all();
  console.log('Hierarchy rows: ' + rows.length);
  if (rows.length > 0) {
    try {
      await rows[0].click({ timeout: 2000 });
      await page.waitForTimeout(800);
      console.log('  Selected row 0');
    } catch (e) {
      console.log('    SKIP select row 0: ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '03-entity-selected');

  // ── Inspector rename via name field ──
  console.log('\n=== Inspector Name Field Rename ===');
  // Look for name input in right slot
  const rightSlot = page.locator('.editor-dock-layout__slot--right');
  const nameInputs = await rightSlot.locator('input[type="text"]').all();
  console.log('  Text inputs in inspector: ' + nameInputs.length);
  for (let i = 0; i < nameInputs.length; i++) {
    try {
      await nameInputs[i].fill('Renamed via Inspector');
      await nameInputs[i].press('Enter');
      await page.waitForTimeout(500);
      console.log('  OK: Renamed via inspector input ' + i);
    } catch (e) {
      console.log('    SKIP inspector input ' + i + ': ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '04-inspector-rename');

  // ── Context menu on selected row ──
  console.log('\n=== Context Menu on Selected Row ===');
  if (rows.length > 0) {
    try {
      await rows[0].click({ button: 'right', timeout: 2000 });
      await page.waitForTimeout(800);
      await shot(page, '05-context-menu-open');
      
      // List all visible buttons (context menu should be visible)
      const menuBtns = await page.locator('button:visible').all();
      console.log('  Visible buttons (context menu): ' + menuBtns.length);
      for (let i = 0; i < menuBtns.length; i++) {
        const txt = await menuBtns[i].textContent().catch(() => '(no text)');
        console.log('    menu btn[' + i + ']: ' + JSON.stringify(txt.slice(0, 40)));
      }
      
      // Try clicking Rename specifically
      const renameBtn = page.locator('button:visible', { hasText: /Rename/i }).first();
      if ((await renameBtn.count()) > 0) {
        try {
          await renameBtn.click({ timeout: 2000 });
          console.log('  OK: Clicked context menu Rename');
          await page.waitForTimeout(500);
          // Type new name
          const renameInputs = await page.locator('input').all();
          if (renameInputs.length > 0) {
            await renameInputs[renameInputs.length - 1].fill('Renamed via Context Menu');
            await renameInputs[renameInputs.length - 1].press('Enter');
            await page.waitForTimeout(500);
            console.log('  OK: Typed new name in rename overlay');
          }
        } catch (e) {
          console.log('    SKIP context rename: ' + String(e).slice(0, 60));
        }
      }
      
      // Dismiss context menu
      await page.click('body', { position: { x: 50, y: 50 } });
    } catch (e) {
      console.log('    SKIP context menu: ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '06-after-context-menu');

  // ── Double-click rename ──
  console.log('\n=== Double-Click Rename ===');
  const rows2 = await page.locator('[data-node-id]').all();
  if (rows2.length > 0) {
    try {
      await rows2[0].dblclick({ timeout: 2000 });
      await page.waitForTimeout(800);
      const renameInputs = await page.locator('input').all();
      if (renameInputs.length > 0) {
        await renameInputs[renameInputs.length - 1].fill('Renamed via Double-Click');
        await renameInputs[renameInputs.length - 1].press('Enter');
        await page.waitForTimeout(500);
        console.log('  OK: Renamed via double-click');
      } else {
        console.log('    No rename input appeared after dblclick');
      }
    } catch (e) {
      console.log('    SKIP dblclick rename: ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '07-after-dblclick-rename');

  // ── Inspector transform edits ──
  console.log('\n=== Inspector Transform Edits ===');
  const numInputs = await rightSlot.locator('input[type="number"]').all();
  console.log('  Number inputs: ' + numInputs.length);
  for (let i = 0; i < numInputs.length; i++) {
    try {
      await numInputs[i].fill((i + 1) * 10);
      await numInputs[i].press('Enter');
      await page.waitForTimeout(300);
      console.log('  OK: Set number input ' + i + ' to ' + ((i + 1) * 10));
    } catch (e) {
      console.log('    SKIP number input ' + i + ': ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '08-transform-edits');

  // ── Inspector sliders ──
  console.log('\n=== Inspector Sliders ===');
  const sliders = await rightSlot.locator('input[type="range"]').all();
  console.log('  Sliders: ' + sliders.length);
  for (let i = 0; i < sliders.length; i++) {
    try {
      await sliders[i].dragTo(page.locator('body'), { targetPosition: { x: 100, y: 100 } });
      await page.waitForTimeout(300);
      console.log('  OK: Dragged slider ' + i);
    } catch (e) {
      console.log('    SKIP slider ' + i + ': ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '09-slider-edits');

  // ── Inspector checkboxes ──
  console.log('\n=== Inspector Checkboxes ===');
  const checkboxes = await rightSlot.locator('input[type="checkbox"]').all();
  console.log('  Checkboxes: ' + checkboxes.length);
  for (let i = 0; i < checkboxes.length; i++) {
    try {
      await checkboxes[i].click({ timeout: 2000 });
      await page.waitForTimeout(200);
      console.log('  OK: Toggled checkbox ' + i);
    } catch (e) {
      console.log('    SKIP checkbox ' + i + ': ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '10-checkboxes');

  // ── Inspector selects ──
  console.log('\n=== Inspector Select Dropdowns ===');
  const selects = await rightSlot.locator('select').all();
  console.log('  Selects: ' + selects.length);
  for (let i = 0; i < selects.length; i++) {
    try {
      await selects[i].click({ timeout: 2000 });
      await page.waitForTimeout(300);
      const opts = await selects[i].locator('option').all();
      if (opts.length > 1) {
        await opts[1].click({ timeout: 2000 });
        console.log('  OK: Changed select ' + i);
      }
      await page.waitForTimeout(300);
    } catch (e) {
      console.log('    SKIP select ' + i + ': ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '11-selects');

  // ── Spawn object then drag ──
  console.log('\n=== Spawn Object & Drag to Viewport ===');
  await safeClickOne(page, '.editor-dock-layout__slot--bottom button:visible', 'Spawn Library tab');
  await page.waitForTimeout(500);
  const spawnCards = await page.locator('[data-prefab-id]').all();
  console.log('Spawn library cards: ' + spawnCards.length);
  if (spawnCards.length > 0) {
    try {
      await spawnCards[0].click({ timeout: 2000 });
      await page.waitForTimeout(800);
      console.log('  OK: Clicked spawn card 0');
    } catch (e) {
      console.log('    SKIP spawn card click: ' + String(e).slice(0, 60));
    }
    
    const canvas = page.locator('canvas').first();
    if ((await canvas.count()) > 0) {
      const box = await canvas.boundingBox();
      if (box) {
        try {
          await spawnCards[0].dragTo(canvas, { targetPosition: { x: box.width / 2, y: box.height / 2 } });
          console.log('  OK: Dragged spawn card to viewport');
          await page.waitForTimeout(1000);
        } catch (e) {
          console.log('    SKIP dragTo: ' + String(e).slice(0, 80));
          // Fallback: click canvas directly
          try {
            await page.mouse.click(box.width / 2, box.height / 2);
            await page.waitForTimeout(500);
            console.log('  OK: Clicked canvas center as fallback');
          } catch (e2) {
            console.log('    SKIP canvas click: ' + String(e2).slice(0, 60));
          }
        }
      }
    }
  }
  await shot(page, '12-spawn-drag');

  // ── Undo/Redo ──
  console.log('\n=== Undo/Redo ===');
  try {
    await page.keyboard.down('Control');
    await page.keyboard.press('z');
    await page.keyboard.up('Control');
    await page.waitForTimeout(500);
    console.log('  OK: Undo (Ctrl+Z)');
  } catch {}
  try {
    await page.keyboard.down('Control');
    await page.keyboard.press('y');
    await page.keyboard.up('Control');
    await page.waitForTimeout(500);
    console.log('  OK: Redo (Ctrl+Y)');
  } catch {}
  await shot(page, '13-undo-redo');

  await shot(page, '14-final-state');

  console.log('\n=== ERRORS (' + errors.length + ') ===');
  for (const e of errors) console.log('  ' + e);

  await browser.close();
  console.log('\nDone. Screenshots in ' + ARTEFACT_DIR);
}

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});
