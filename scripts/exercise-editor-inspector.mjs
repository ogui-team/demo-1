#!/usr/bin/env node
/**
 * Editor exercise - inspector field edits after entity selection
 */
import { chromium } from 'playwright';

const PORT = 3000;
const URL = `http://localhost:${PORT}/`;
const ARTEFACT_DIR = '.artifacts/editor-inspector-edits';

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

  // ── Select hierarchy row 0 via evaluate ──
  console.log('\n=== Select Entity ===');
  try {
    await page.evaluate(() => {
      const rows = document.querySelectorAll('[data-node-id]');
      if (rows.length > 0) {
        rows[0].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        return { selected: rows[0].getAttribute('data-node-id'), label: rows[0].getAttribute('data-label') };
      }
      return { selected: null, count: rows.length };
    });
    await page.waitForTimeout(800);
    console.log('  OK: Entity selected');
  } catch (e) {
    console.log('    SKIP: ' + String(e).slice(0, 60));
  }
  await shot(page, '02-entity-selected');

  // ── Inspector field edits ──
  console.log('\n=== Inspector Field Edits ===');
  const rightSlot = page.locator('.editor-dock-layout__slot--right');

  // Number inputs (transform fields)
  console.log('\n--- Number Inputs (Transform) ---');
  const numInputs = await rightSlot.locator('input[type="number"]').all();
  console.log('  Number inputs: ' + numInputs.length);
  for (let i = 0; i < numInputs.length; i++) {
    try {
      await numInputs[i].fill(String((i + 1) * 10));
      await numInputs[i].press('Enter');
      await page.waitForTimeout(300);
      console.log('  OK: Set number input ' + i + ' to ' + ((i + 1) * 10));
    } catch (e) {
      console.log('    SKIP number input ' + i + ': ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '03-number-inputs');

  // Checkboxes
  console.log('\n--- Checkboxes ---');
  const checkboxes = await rightSlot.locator('input[type="checkbox"]').all();
  console.log('  Checkboxes: ' + checkboxes.length);
  for (let i = 0; i < checkboxes.length; i++) {
    try {
      await checkboxes[i].click({ force: true, timeout: 3000 });
      await page.waitForTimeout(200);
      console.log('  OK: Toggled checkbox ' + i);
    } catch (e) {
      console.log('    SKIP checkbox ' + i + ': ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '04-checkboxes');

  // Sliders - use evaluate to set value
  console.log('\n--- Sliders ---');
  const sliders = await rightSlot.locator('input[type="range"]').all();
  console.log('  Sliders: ' + sliders.length);
  for (let i = 0; i < sliders.length; i++) {
    try {
      await page.evaluate((sliderIndex) => {
        const sliders = document.querySelectorAll('input[type="range"]');
        if (sliders[sliderIndex]) {
          sliders[sliderIndex].value = '0.75';
          sliders[sliderIndex].dispatchEvent(new Event('input', { bubbles: true }));
          sliders[sliderIndex].dispatchEvent(new Event('change', { bubbles: true }));
          return { set: true, index: sliderIndex };
        }
        return { set: false, index: sliderIndex };
      }, i);
      await page.waitForTimeout(200);
      console.log('  OK: Set slider ' + i + ' via evaluate');
    } catch (e) {
      console.log('    SKIP slider ' + i + ': ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '05-sliders');

  // Select dropdowns
  console.log('\n--- Select Dropdowns ---');
  const selects = await rightSlot.locator('select').all();
  console.log('  Selects: ' + selects.length);
  for (let i = 0; i < selects.length; i++) {
    try {
      await selects[i].click({ force: true, timeout: 3000 });
      await page.waitForTimeout(300);
      const opts = await selects[i].locator('option').all();
      if (opts.length > 1) {
        await opts[1].click({ force: true, timeout: 3000 });
        console.log('  OK: Changed select ' + i);
      }
      await page.waitForTimeout(300);
    } catch (e) {
      console.log('    SKIP select ' + i + ': ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '06-selects');

  // Color inputs
  console.log('\n--- Color Inputs ---');
  const colors = await rightSlot.locator('input[type="color"]').all();
  console.log('  Color inputs: ' + colors.length);
  for (let i = 0; i < colors.length; i++) {
    try {
      await page.evaluate((idx) => {
        const inputs = document.querySelectorAll('input[type="color"]');
        if (inputs[idx]) {
          inputs[idx].value = '#ff0000';
          inputs[idx].dispatchEvent(new Event('input', { bubbles: true }));
          inputs[idx].dispatchEvent(new Event('change', { bubbles: true }));
          return { set: true, index: idx };
        }
        return { set: false, index: idx };
      }, i);
      await page.waitForTimeout(200);
      console.log('  OK: Set color input ' + i + ' to #ff0000');
    } catch (e) {
      console.log('    SKIP color input ' + i + ': ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '07-colors');

  // Text inputs (name field)
  console.log('\n--- Text Inputs (Name) ---');
  const textInputs = await rightSlot.locator('input[type="text"]').all();
  console.log('  Text inputs: ' + textInputs.length);
  for (let i = 0; i < textInputs.length; i++) {
    try {
      await textInputs[i].fill('Inspector Renamed Entity');
      await textInputs[i].press('Enter');
      await page.waitForTimeout(500);
      console.log('  OK: Set text input ' + i + ' to "Inspector Renamed Entity"');
    } catch (e) {
      console.log('    SKIP text input ' + i + ': ' + String(e).slice(0, 60));
    }
  }
  await shot(page, '08-text-inputs');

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
