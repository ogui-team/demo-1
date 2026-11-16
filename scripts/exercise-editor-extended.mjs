#!/usr/bin/env node
/**
 * Extended editor exercise: rename assets/prefabs, folders, multi-selection,
 * inspector field edits, spawn library drag-to-viewport, context menu actions.
 */
import { chromium } from 'playwright';

const PORT = 3000;
const URL = `http://localhost:${PORT}/`;
const ARTEFACT_DIR = '.artifacts/editor-extended';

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

  // ── Multi-select: Ctrl+click hierarchy rows ──
  console.log('\n=== Multi-Selection ===');
  const rows = await page.locator('[data-node-id]').all();
  console.log('Hierarchy rows: ' + rows.length);
  for (let i = 0; i < rows.length; i++) {
    try {
      await rows[i].click({ modifiers: ['Control'], timeout: 2000 });
      console.log('  Ctrl+clicked row ' + i);
      await page.waitForTimeout(300);
    } catch (e) {
      console.log('    SKIP ctrl+click row ' + i + ': ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '03-multiselect-hierarchy');

  // ── Shift+click range select ──
  console.log('\n=== Shift+Click Range Select ===');
  if (rows.length > 1) {
    try {
      await rows[0].click({ timeout: 2000 });
      await page.waitForTimeout(300);
      await rows[rows.length - 1].click({ modifiers: ['Shift'], timeout: 2000 });
      console.log('  Shift+clicked range from row 0 to row ' + (rows.length - 1));
      await page.waitForTimeout(300);
    } catch (e) {
      console.log('    SKIP shift+click: ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '04-shift-select');

  // ── Create folder ──
  console.log('\n=== Create Folder ===');
  await safeClickOne(page, '.editor-dock-layout__slot--left button:visible', 'Create Folder');
  await page.waitForTimeout(500);
  await shot(page, '05-create-folder');

  // ── Context menu on a hierarchy row ──
  console.log('\n=== Context Menu Actions ===');
  const rows2 = await page.locator('[data-node-id]').all();
  if (rows2.length > 0) {
    try {
      await rows2[0].click({ button: 'right', timeout: 2000 });
      await page.waitForTimeout(500);
      await shot(page, '06-context-menu-open');
      // Try each context menu action
      const menuBtns = await page.locator('button:visible').all();
      console.log('  Context menu buttons visible: ' + menuBtns.length);
      for (let i = 0; i < menuBtns.length; i++) {
        const txt = await menuBtns[i].textContent().catch(() => '(no text)');
        if (txt && (txt.includes('Rename') || txt.includes('Delete') || txt.includes('Duplicate') || txt.includes('Group') || txt.includes('Ungroup') || txt.includes('Export') || txt.includes('Isolate') || txt.includes('Expand') || txt.includes('Create child folder'))) {
          try {
            await menuBtns[i].click({ timeout: 2000 });
            console.log('  Clicked context menu: ' + JSON.stringify(txt.slice(0, 40)));
            await page.waitForTimeout(400);
          } catch (e) {
            console.log('    SKIP menu ' + JSON.stringify(txt.slice(0, 40)) + ': ' + String(e).slice(0, 60));
          }
        }
      }
      await page.click('body', { position: { x: 50, y: 50 } });
    } catch (e) {
      console.log('    SKIP context menu: ' + String(e).slice(0, 60));
    }
  }

  // ── Rename via inspector Name field ──
  console.log('\n=== Rename via Inspector Name Field ===');
  await safeClickOne(page, '.editor-dock-layout__slot--right input[type="text"]:visible', 'Inspector name input', 3000);
  await page.waitForTimeout(300);
  const nameInputs = await page.locator('.editor-dock-layout__slot--right input[type="text"]').all();
  if (nameInputs.length > 0) {
    try {
      await nameInputs[0].fill('Inspector Renamed Prefab');
      await nameInputs[0].press('Enter');
      await page.waitForTimeout(500);
      console.log('  Renamed via inspector name field');
    } catch (e) {
      console.log('    SKIP inspector rename: ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '07-inspector-rename');

  // ── Inspector transform fields ──
  console.log('\n=== Inspector Transform Fields ===');
  const numInputs = await page.locator('.editor-dock-layout__slot--right input[type="number"]').all();
  console.log('  Number inputs in inspector: ' + numInputs.length);
  for (let i = 0; i < Math.min(numInputs.length, 3); i++) {
    try {
      await numInputs[i].fill((i + 1) * 5 + '.5');
      await numInputs[i].press('Enter');
      await page.waitForTimeout(300);
      console.log('  Set number input ' + i);
    } catch (e) {
      console.log('    SKIP number input ' + i + ': ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '08-transform-fields');

  // ── Inspector Material / Color controls ──
  console.log('\n=== Inspector Material Controls ===');
  const colorInputs = await page.locator('.editor-dock-layout__slot--right input[type="color"]').all();
  console.log('  Color inputs: ' + colorInputs.length);
  for (let i = 0; i < colorInputs.length; i++) {
    try {
      await colorInputs[i].click({ timeout: 2000 });
      await page.waitForTimeout(300);
      console.log('  Clicked color input ' + i);
    } catch (e) {
      console.log('    SKIP color input ' + i + ': ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '09-material-controls');

  // ── Inspector checkboxes ──
  console.log('\n=== Inspector Checkboxes ===');
  const checkboxes = await page.locator('.editor-dock-layout__slot--right input[type="checkbox"]').all();
  console.log('  Checkboxes: ' + checkboxes.length);
  for (let i = 0; i < checkboxes.length; i++) {
    try {
      await checkboxes[i].click({ timeout: 2000 });
      await page.waitForTimeout(200);
      console.log('  Toggled checkbox ' + i);
    } catch (e) {
      console.log('    SKIP checkbox ' + i + ': ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '10-checkboxes');

  // ── Inspector sliders ──
  console.log('\n=== Inspector Sliders ===');
  const sliders = await page.locator('.editor-dock-layout__slot--right input[type="range"]').all();
  console.log('  Sliders: ' + sliders.length);
  for (let i = 0; i < Math.min(sliders.length, 3); i++) {
    try {
      await sliders[i].fill('0.5');
      await page.waitForTimeout(300);
      console.log('  Set slider ' + i);
    } catch (e) {
      console.log('    SKIP slider ' + i + ': ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '11-sliders');

  // ── Inspector Select dropdowns ──
  console.log('\n=== Inspector Select Dropdowns ===');
  const selects = await page.locator('.editor-dock-layout__slot--right select').all();
  console.log('  Selects: ' + selects.length);
  for (let i = 0; i < Math.min(selects.length, 3); i++) {
    try {
      await selects[i].click({ timeout: 2000 });
      await page.waitForTimeout(300);
      const opts = await selects[i].locator('option').all();
      if (opts.length > 1) {
        await opts[1].click({ timeout: 2000 });
        console.log('  Changed select ' + i);
      }
      await page.waitForTimeout(300);
    } catch (e) {
      console.log('    SKIP select ' + i + ': ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '12-selects');

  // ── Spawn library: drag card to viewport ──
  console.log('\n=== Spawn Library Drag to Viewport ===');
  const spawnCards = await page.locator('[data-prefab-id]').all();
  console.log('Spawn library cards: ' + spawnCards.length);
  const canvas = page.locator('canvas').first();
  if (spawnCards.length > 0 && (await canvas.count()) > 0) {
    const box = await canvas.boundingBox();
    if (box) {
      try {
        await spawnCards[0].dragTo(canvas, { targetPosition: { x: box.width / 2, y: box.height / 2 } });
        console.log('  Dragged spawn card 0 to viewport center');
        await page.waitForTimeout(1000);
      } catch (e) {
        console.log('    SKIP dragTo: ' + String(e).slice(0, 80));
        // Fallback: click card then click canvas
        try {
          await spawnCards[0].click({ timeout: 2000 });
          await page.waitForTimeout(300);
          await page.mouse.click(box.width / 2, box.height / 2);
          await page.waitForTimeout(500);
          console.log('  Fallback: clicked spawn card then canvas');
        } catch (e2) {
          console.log('    SKIP fallback: ' + String(e2).slice(0, 60));
        }
      }
    }
  }
  await shot(page, '13-spawn-drag');

  // ── Spawn library category navigation ──
  console.log('\n=== Spawn Library Categories ===');
  const catBtns = await page.locator('.editor-dock-layout__slot--bottom button:visible').all();
  console.log('Bottom tab buttons: ' + catBtns.length);
  for (let i = 0; i < catBtns.length; i++) {
    const txt = await catBtns[i].textContent().catch(() => '(no text)');
    console.log('  tab[' + i + ']: ' + JSON.stringify(txt.slice(0, 40)));
  }
  await shot(page, '14-bottom-tabs');

  // ── Undo/Redo after all edits ──
  console.log('\n=== Undo/Redo ===');
  try {
    await page.keyboard.down('Control');
    await page.keyboard.press('z');
    await page.keyboard.up('Control');
    await page.waitForTimeout(500);
    console.log('  Undo (Ctrl+Z)');
  } catch {}
  try {
    await page.keyboard.down('Control');
    await page.keyboard.press('y');
    await page.keyboard.up('Control');
    await page.waitForTimeout(500);
    console.log('  Redo (Ctrl+Y)');
  } catch {}
  await shot(page, '15-undo-redo');

  await shot(page, '16-final-state');

  console.log('\n=== ERRORS (' + errors.length + ') ===');
  for (const e of errors) console.log('  ' + e);

  await browser.close();
  console.log('\nDone. Screenshots in ' + ARTEFACT_DIR);
}

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});
