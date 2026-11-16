#!/usr/bin/env node
/**
 * Editor Button & Map Editor Move Exerciser - Part 1: EditorMenu
 * Works with the actual EditorMenu UI (spawn catalog, tools, entity list, etc.)
 */
import { chromium } from 'playwright';

const PORT = 3000;
const URL = `http://localhost:${PORT}/`;
const ARTEFACT_DIR = '.artifacts/editor-exercise';

const fs = await import('fs');
const path = await import('path');
fs.mkdirSync(ARTEFACT_DIR, { recursive: true });

let step = 0;
function shot(page, label) {
  const file = path.join(ARTEFACT_DIR, String(++step).padStart(3, '0') + '_' + label + '.png');
  page.screenshot({ path: file, fullPage: true }).catch(() => {});
  console.log('  [' + step + '] ' + label);
}

async function ensureMenuOpen(page) {
  for (let i = 0; i < 3; i++) {
    const vis = await page.locator('#editor-menu:visible').count();
    if (vis > 0) return true;
    await page.keyboard.press('n');
    await page.waitForTimeout(800);
  }
  return await page.locator('#editor-menu:visible').count() > 0;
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

  // Open EditorMenu via N key
  console.log('Opening EditorMenu...');
  if (!(await ensureMenuOpen(page))) {
    console.log('  WARNING: EditorMenu did not open');
  }
  await shot(page, '01-editor-menu-opened');

  // ── Header: SAVE LEVEL → save dialog ──
  console.log('\n=== Header: SAVE LEVEL ===');
  await safeClick(page, '#editor-save-btn', 'SAVE LEVEL');
  await page.waitForTimeout(400);
  await safeFill(page, '#editor-save-dialog-input', 'TestLevel', 'save name input');
  await safeClick(page, '#editor-save-dialog-cancel', 'save dialog CANCEL');
  await page.waitForTimeout(300);
  await safeClick(page, '#editor-save-dialog-close', 'save dialog close X');
  await page.waitForTimeout(300);

  await safeClick(page, '#editor-save-btn', 'SAVE LEVEL (2nd)');
  await page.waitForTimeout(400);
  await safeFill(page, '#editor-save-dialog-input', 'TestLevel2', 'save name input (2nd)');
  await safeClick(page, '#editor-save-dialog-confirm', 'save dialog SAVE');
  await page.waitForTimeout(800);

  // Close editor menu
  await safeClick(page, '#editor-close-btn', 'editor close X');
  await page.waitForTimeout(400);

  // ── Re-open ──
  console.log('\n=== Re-open editor ===');
  if (!(await ensureMenuOpen(page))) {
    console.log('  WARNING: EditorMenu did not re-open');
  }
  await shot(page, '02-editor-reopened');

  // ── Category buttons ──
  console.log('\n=== Spawn Categories ===');
  await safeClick(page, '.editor-spawn-category-btn', 'category buttons');
  await page.waitForTimeout(400);

  // ── Spawn catalog cards ──
  console.log('\n=== Spawn Catalog Cards ===');
  const spawnCards = await page.locator('.editor-spawn-btn').all();
  console.log('Spawn cards total: ' + spawnCards.length);
  for (let i = 0; i < Math.min(spawnCards.length, 6); i++) {
    try {
      await spawnCards[i].click({ timeout: 2000 });
      console.log('  Clicked spawn card [' + i + ']');
      await page.waitForTimeout(300);
    } catch (e) {
      console.log('    skipped card [' + i + ']: ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '03-after-spawn-clicks');

  // ── Tools buttons ──
  console.log('\n=== Tools ===');
  await safeClick(page, '#editor-physgun-btn', 'GIVE PHYSGUN');
  await safeClick(page, '#editor-daynight-btn', 'DAY/NIGHT (on)');
  await safeClick(page, '#editor-daynight-btn', 'DAY/NIGHT (off)');
  await safeClick(page, '#editor-rotate-btn', 'ROTATE ZONE');
  await safeClick(page, '#editor-fire-btn', 'FIRE ZONE');
  await safeClick(page, '#editor-damage-btn', 'DAMAGE ZONE');
  await shot(page, '04-tools-toggled');

  // ── Entity list search ──
  console.log('\n=== Entity List ===');
  if ((await page.locator('#editor-entity-search').count()) > 0) {
    await safeFill(page, '#editor-entity-search', 'cube', 'entity search');
    await page.waitForTimeout(300);
    await safeFill(page, '#editor-entity-search', '', 'clear entity search');
    await page.waitForTimeout(300);
  }

  // ── Controls ──
  console.log('\n=== Controls ===');
  await safeClick(page, '#editor-delete-btn', 'DELETE');
  await page.waitForTimeout(300);
  await safeClick(page, '#editor-clear-all-btn', 'CLEAR ALL');
  await page.waitForTimeout(600);

  // ── Close menu, then drag spawn card to viewport ──
  console.log('\n=== Drag Spawn to Viewport ===');
  await safeClick(page, '#editor-close-btn', 'editor close X (before drag)');
  await page.waitForTimeout(500);
  const cards2 = await page.locator('.editor-spawn-btn').all();
  const canvas = page.locator('canvas').first();
  if (cards2.length > 0 && (await canvas.count()) > 0) {
    const box = await canvas.boundingBox();
    if (box) {
      // Re-open menu briefly so cards exist, then close again
      if (!(await ensureMenuOpen(page))) {
        console.log('  WARNING: could not re-open menu for cards');
      } else {
        const card = await page.locator('.editor-spawn-btn').first();
        await card.dragTo(canvas, { targetPosition: { x: box.width / 2, y: box.height / 2 } }).catch(() => {
          console.log('    dragTo intercepted by overlay, trying direct canvas click instead');
        });
        await page.waitForTimeout(1000);
        console.log('  Attempted drag spawn card to viewport center');
        await shot(page, '05-after-spawn-drag');
      }
    }
  }

  // ── Canvas click selection ──
  console.log('\n=== Canvas selection ===');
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

  await shot(page, '06-final-state');

  console.log('\n=== ERRORS (' + errors.length + ') ===');
  for (const e of errors) console.log('  ' + e);

  await browser.close();
  console.log('\nDone. Screenshots in ' + ARTEFACT_DIR);
}

main().catch((e) => {
  console.error('Fatal:', e);
  process.exit(1);
});
