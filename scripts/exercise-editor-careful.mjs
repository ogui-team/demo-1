#!/usr/bin/env node
/**
 * Careful editor exercise - handle dialogs, click buttons one at a time
 */
import { chromium } from 'playwright';

const PORT = 3000;
const URL = `http://localhost:${PORT}/`;
const ARTEFACT_DIR = '.artifacts/editor-careful';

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

  // ── Top Action Bar static buttons ──
  console.log('\n=== Top Action Bar Static Buttons ===');
  await safeClickOne(page, '.editor-dock-layout__slot--topbar button:visible', 'Draw Walls');
  await safeClickOne(page, 'button:visible', 'Undo');
  await safeClickOne(page, 'button:visible', 'Redo');
  await safeClickOne(page, 'button:visible', 'Build World');
  await safeClickOne(page, 'button:visible', 'Save World');
  await safeClickOne(page, 'button:visible', 'Save As');
  await safeClickOne(page, 'button:visible', 'Load World');
  await safeClickOne(page, 'button:visible', 'New Level');
  await safeClickOne(page, 'button:visible', 'Export');
  await safeClickOne(page, 'button:visible', 'Import');
  await shot(page, '03-topbar-static');

  // ── Select hierarchy row ──
  console.log('\n=== Select Hierarchy Row ===');
  const rows1 = await page.locator('[data-node-id]').all();
  console.log('Hierarchy rows: ' + rows1.length);
  if (rows1.length > 0) {
    try { await rows1[0].click({ timeout: 2000 }); } catch {}
    await page.waitForTimeout(500);
  }
  await shot(page, '04-hierarchy-selected');

  // ── Top Action Bar dynamic buttons ──
  console.log('\n=== Top Action Bar Dynamic Buttons ===');
  await safeClickOne(page, '.editor-dock-layout__slot--topbar button:visible', 'Select tool');
  await safeClickOne(page, '.editor-dock-layout__slot--topbar button:visible', 'Move tool');
  await safeClickOne(page, '.editor-dock-layout__slot--topbar button:visible', 'Rotate tool');
  await safeClickOne(page, '.editor-dock-layout__slot--topbar button:visible', 'Scale tool');
  await safeClickOne(page, '.editor-dock-layout__slot--topbar button:visible', 'World/Local toggle');
  await safeClickOne(page, '.editor-dock-layout__slot--topbar button:visible', 'Grid snap');
  await safeClickOne(page, '.editor-dock-layout__slot--topbar button:visible', 'Angle snap');
  await safeClickOne(page, '.editor-dock-layout__slot--topbar button:visible', 'Scale snap');
  await safeClickOne(page, '.editor-dock-layout__slot--topbar button:visible', 'Snap Master toggle');
  await shot(page, '05-topbar-dynamic');

  // ── Rename via context menu ──
  console.log('\n=== Rename via Context Menu ===');
  const rows2 = await page.locator('[data-node-id]').all();
  if (rows2.length > 0) {
    try {
      await rows2[0].click({ button: 'right', timeout: 2000 });
      await page.waitForTimeout(500);
      await safeClickOne(page, 'button:text("Rename")', 'context menu Rename', 3000);
      await page.waitForTimeout(500);
      const inputs = await page.locator('input').all();
      if (inputs.length > 0) {
        const lastInput = inputs[inputs.length - 1];
        await lastInput.fill('Renamed via Context Menu');
        await lastInput.press('Enter');
        await page.waitForTimeout(500);
        console.log('  Renamed entity via context menu');
      }
      await page.click('body', { position: { x: 50, y: 50 } });
    } catch (e) {
      console.log('  Context menu rename failed: ' + String(e).slice(0, 80));
    }
  }
  await shot(page, '06-after-rename-context');

  // ── Rename via double-click ──
  console.log('\n=== Rename via Double-Click ===');
  const rows3 = await page.locator('[data-node-id]').all();
  if (rows3.length > 0) {
    try {
      await rows3[0].dblclick({ timeout: 2000 });
      await page.waitForTimeout(800);
      const inputs = await page.locator('input').all();
      if (inputs.length > 0) {
        const lastInput = inputs[inputs.length - 1];
        await lastInput.fill('Renamed via Double-Click');
        await lastInput.press('Enter');
        await page.waitForTimeout(500);
        console.log('  Renamed entity via double-click');
      }
    } catch (e) {
      console.log('  Double-click rename failed: ' + String(e).slice(0, 80));
    }
  }
  await shot(page, '07-after-rename-dblclick');

  // ── Hierarchy buttons ──
  console.log('\n=== Hierarchy Buttons ===');
  await safeClickOne(page, '.editor-dock-layout__slot--left button:visible', 'Expand All');
  await safeClickOne(page, '.editor-dock-layout__slot--left button:visible', 'Collapse All');
  await safeClickOne(page, '.editor-dock-layout__slot--left button:visible', 'Create Folder');
  await shot(page, '08-hierarchy-buttons');

  // ── Inspector buttons ──
  console.log('\n=== Inspector Buttons ===');
  await safeClickOne(page, '.editor-dock-layout__slot--right button:visible', 'Select');
  await safeClickOne(page, '.editor-dock-layout__slot--right button:visible', 'Foliage Paint');
  await safeClickOne(page, '.editor-dock-layout__slot--right button:visible', 'Whitebox');
  await safeClickOne(page, '.editor-dock-layout__slot--right button:visible', 'Spline Draft');
  await safeClickOne(page, '.editor-dock-layout__slot--right button:visible', 'Terrain Sculpt');
  await safeClickOne(page, '.editor-dock-layout__slot--right button:visible', 'Texture Paint');
  await safeClickOne(page, '.editor-dock-layout__slot--right button:visible', 'Toggle Fog');
  await safeClickOne(page, '.editor-dock-layout__slot--right button:visible', 'Toggle Audio');
  await safeClickOne(page, '.editor-dock-layout__slot--right button:visible', 'Toggle Debug Tools');
  await shot(page, '09-inspector-buttons');

  // ── Bottom tabs ──
  console.log('\n=== Bottom Tabs ===');
  await safeClickOne(page, '.editor-dock-layout__slot--bottom button:visible', 'Spawn Library');
  await safeClickOne(page, '.editor-dock-layout__slot--bottom button:visible', 'Models');
  await safeClickOne(page, '.editor-dock-layout__slot--bottom button:visible', 'Systems');
  await safeClickOne(page, '.editor-dock-layout__slot--bottom button:visible', 'Prefab Generator');
  await safeClickOne(page, '.editor-dock-layout__slot--bottom button:visible', 'Model Builder');
  await shot(page, '10-bottom-tabs');

  // ── Spawn library cards ──
  console.log('\n=== Spawn Library Cards ===');
  const spawnCards = await page.locator('[data-prefab-id]').all();
  console.log('Spawn library cards: ' + spawnCards.length);
  for (let i = 0; i < Math.min(spawnCards.length, 4); i++) {
    await safeClickOne(page, '[data-prefab-id]:visible', 'spawn card ' + i);
    await page.waitForTimeout(400);
  }
  await shot(page, '11-spawn-cards');

  // ── Undo/Redo via keyboard ──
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

  // ── Canvas interactions ──
  console.log('\n=== Canvas Interactions ===');
  const canvas = page.locator('canvas').first();
  if ((await canvas.count()) > 0) {
    const box = await canvas.boundingBox();
    if (box) {
      await page.mouse.click(box.width / 2, box.height / 2);
      await page.waitForTimeout(400);
      await page.mouse.click(box.width / 2, box.height / 2, { button: 'right' });
      await page.waitForTimeout(400);
      console.log('  Canvas left + right click');
    }
  }

  await shot(page, '12-final-state');

  console.log('\n=== ERRORS (' + errors.length + ') ===');
  for (const e of errors) console.log('  ' + e);

  await browser.close();
  console.log('\nDone. Screenshots in ' + ARTEFACT_DIR);
}

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});
