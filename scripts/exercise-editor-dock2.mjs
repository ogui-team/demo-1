#!/usr/bin/env node
/**
 * Editor Button & Map Editor Move Exerciser - Part 3: Dock Editor (rename + remaining)
 * Focus: rename via context menu, inspector, spawn library, gizmo modes, undo/redo, P toggle.
 */
import { chromium } from 'playwright';

const PORT = 3000;
const URL = `http://localhost:${PORT}/`;
const ARTEFACT_DIR = '.artifacts/editor-exercise-dock2';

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
      await page.waitForTimeout(200);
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

  // Open dock editor via P key
  console.log('Opening dock editor via P key...');
  await page.keyboard.press('p');
  await page.waitForTimeout(2000);
  await shot(page, '01-dock-editor-opened');

  const dock = await page.locator('.editor-dock-layout:visible').count();
  console.log('Dock editor visible: ' + (dock > 0));
  if (dock === 0) {
    console.log('WARNING: Dock editor not visible');
  }

  // ── Top Action Bar ──
  console.log('\n=== Top Action Bar ===');
  await safeClick(page, '.editor-dock-layout__slot--topbar button', 'topbar buttons');
  await page.waitForTimeout(500);

  // Select hierarchy row to populate dynamic buttons
  const rows1 = await page.locator('[data-node-id]').all();
  console.log('Hierarchy rows: ' + rows1.length);
  if (rows1.length > 0) {
    try { await rows1[0].click({ timeout: 2000 }); } catch {}
    await page.waitForTimeout(500);
  }
  await safeClick(page, '.editor-dock-layout__slot--topbar button', 'topbar dynamic buttons');
  await shot(page, '02-topbar-buttons');

  // ── Rename via context menu ──
  console.log('\n=== Rename via context menu ===');
  const rows2 = await page.locator('[data-node-id]').all();
  if (rows2.length > 0) {
    try {
      await rows2[0].click({ button: 'right', timeout: 2000 });
      await page.waitForTimeout(500);
      await safeClick(page, 'button', 'context menu items', 3000);
      await page.waitForTimeout(500);
      // Look for rename input
      const inputs = await page.locator('input').all();
      if (inputs.length > 0) {
        const lastInput = inputs[inputs.length - 1];
        await lastInput.fill('Renamed Via Context Menu');
        await lastInput.press('Enter');
        await page.waitForTimeout(500);
        console.log('  Renamed entity via context menu');
      }
      // Dismiss any remaining context menu
      await page.click('body', { position: { x: 50, y: 50 } });
    } catch (e) {
      console.log('  Context menu rename failed: ' + String(e).slice(0, 80));
    }
  }
  await shot(page, '03-after-rename');

  // ── Hierarchy buttons ──
  console.log('\n=== Hierarchy Panel ===');
  await safeClick(page, '.editor-dock-layout__slot--left button', 'hierarchy buttons');
  await shot(page, '04-hierarchy-buttons');

  // ── Inspector buttons ──
  console.log('\n=== Inspector Panel ===');
  await safeClick(page, '.editor-dock-layout__slot--right button', 'inspector buttons');
  await safeClick(page, '.studio-btn', 'studio buttons');
  await shot(page, '05-inspector-buttons');

  // ── Bottom tabs ──
  console.log('\n=== Bottom Panel Tabs ===');
  await safeClick(page, '.editor-dock-layout__slot--bottom button', 'bottom tab buttons');
  await shot(page, '06-bottom-tabs');

  // ── Spawn library ──
  console.log('\n=== Spawn Library ===');
  const spawnCards = await page.locator('[data-prefab-id]').all();
  console.log('Spawn library cards: ' + spawnCards.length);
  if (spawnCards.length > 0) {
    try {
      await spawnCards[0].click({ timeout: 2000 });
      await page.waitForTimeout(800);
      await shot(page, '07-after-spawn-click');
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

  // ── P toggle ──
  console.log('\n=== Editor/Play Toggle ===');
  try {
    await page.keyboard.press('p');
    await page.waitForTimeout(2000);
    await shot(page, '08-after-p-toggle');
  } catch (e) {
    console.log('  P toggle failed: ' + String(e).slice(0, 80));
  }

  await shot(page, '09-final-state');

  console.log('\n=== ERRORS (' + errors.length + ') ===');
  for (const e of errors) console.log('  ' + e);

  await browser.close();
  console.log('\nDone. Screenshots in ' + ARTEFACT_DIR);
}

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});
