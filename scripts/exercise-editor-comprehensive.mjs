#!/usr/bin/env node
/**
 * Final comprehensive editor exercise
 * Opens dock editor (30s wait), clicks all buttons, tests rename
 */
import { chromium } from 'playwright';

const PORT = 3000;
const URL = `http://localhost:${PORT}/`;
const ARTEFACT_DIR = '.artifacts/editor-final-comprehensive';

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

async function safeFill(page, selector, value, label, timeout = 5000) {
  const loc = page.locator(selector);
  if ((await loc.count()) === 0) { console.log('    (not found) ' + label); return false; }
  try {
    await loc.waitFor({ state: 'visible', timeout: timeout });
    await loc.fill(value);
    console.log('  ' + label + ': filled "' + value + '"');
    return true;
  } catch (e) {
    console.log('    fill failed ' + label + ': ' + String(e).slice(0, 60));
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
  });

  console.log('Opening main menu...');
  await page.goto(URL, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  await shot(page, '00-main-menu');

  // ── Open dock editor ──
  console.log('\n=== Open Dock Editor ===');
  await safeClick(page, 'text=TOOLS & MAP EDITOR', 'TOOLS & MAP EDITOR');
  await page.waitForTimeout(1000);
  await shot(page, '01-tools-screen');

  await safeClick(page, 'text=Map / Room Editor', 'Map / Room Editor');
  console.log('Waiting 30 seconds for openEditor()...');
  await page.waitForTimeout(30000);
  await shot(page, '02-dock-editor-opened');

  const dock = await page.locator('.editor-dock-layout:visible').count();
  console.log('Dock visible: ' + (dock > 0));
  if (dock === 0) {
    console.log('  ERROR: Dock editor did not open');
    await browser.close();
    return;
  }

  // ── Top Action Bar static buttons ──
  console.log('\n=== Top Action Bar (static) ===');
  await safeClick(page, '.editor-dock-layout__slot--topbar button', 'topbar static buttons');
  await page.waitForTimeout(500);
  await shot(page, '03-topbar-static');

  // ── Select hierarchy row to populate dynamic buttons ──
  console.log('\n=== Select Hierarchy Row ===');
  const rows1 = await page.locator('[data-node-id]').all();
  console.log('Hierarchy rows: ' + rows1.length);
  if (rows1.length > 0) {
    try { await rows1[0].click({ timeout: 2000 }); } catch {}
    await page.waitForTimeout(500);
  }

  // ── Top Action Bar dynamic buttons ──
  console.log('\n=== Top Action Bar (dynamic, after selection) ===');
  await safeClick(page, '.editor-dock-layout__slot--topbar button', 'topbar dynamic buttons');
  await page.waitForTimeout(500);
  await shot(page, '04-topbar-dynamic');

  // ── Rename via context menu ──
  console.log('\n=== Rename via Context Menu ===');
  const rows2 = await page.locator('[data-node-id]').all();
  if (rows2.length > 0) {
    try {
      await rows2[0].click({ button: 'right', timeout: 2000 });
      await page.waitForTimeout(500);
      await safeClick(page, 'button:text("Rename")', 'context menu Rename', 3000);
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
  await shot(page, '05-after-rename-context');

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
  await shot(page, '06-after-rename-dblclick');

  // ── Hierarchy panel buttons ──
  console.log('\n=== Hierarchy Panel ===');
  await safeClick(page, '.editor-dock-layout__slot--left button', 'hierarchy buttons');
  await page.waitForTimeout(500);
  await shot(page, '07-hierarchy-buttons');

  // ── Inspector panel buttons ──
  console.log('\n=== Inspector Panel ===');
  await safeClick(page, '.editor-dock-layout__slot--right button', 'inspector buttons');
  await safeClick(page, '.studio-btn', 'studio buttons');
  await page.waitForTimeout(500);
  await shot(page, '08-inspector-buttons');

  // ── Bottom panel tabs ──
  console.log('\n=== Bottom Panel Tabs ===');
  await safeClick(page, '.editor-dock-layout__slot--bottom button', 'bottom tab buttons');
  await page.waitForTimeout(500);
  await shot(page, '09-bottom-tabs');

  // ── Spawn library cards ──
  console.log('\n=== Spawn Library ===');
  const spawnCards = await page.locator('[data-prefab-id]').all();
  console.log('Spawn library cards: ' + spawnCards.length);
  if (spawnCards.length > 0) {
    try {
      await spawnCards[0].click({ timeout: 2000 });
      await page.waitForTimeout(800);
      await shot(page, '10-after-spawn-click');
    } catch {}
  }

  // ── Gizmo modes ──
  console.log('\n=== Transform Gizmo Modes ===');
  const gizmoModes = ['Select', 'Move', 'Rotate', 'Scale'];
  for (const mode of gizmoModes) {
    const btn = page.locator('button', { hasText: new RegExp('\\b' + mode + '\\b') }).first();
    if (await btn.count() > 0) {
      try { await btn.click({ timeout: 2000 }); } catch {}
      await page.waitForTimeout(300);
    }
  }

  // ── Undo/Redo ──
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

  await shot(page, '11-final-state');

  console.log('\n=== ERRORS (' + errors.length + ') ===');
  for (const e of errors) console.log('  ' + e);

  await browser.close();
  console.log('\nDone. Screenshots in ' + ARTEFACT_DIR);
}

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});
