#!/usr/bin/env node

/**
 * BROWSER HARNESS — the first one here that measures anything real
 * ================================================================
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Frame time, GPU time and draw calls only exist inside a page with a live WebGL
 * context. Every attempt to measure them from Node has therefore measured
 * nothing: `stress-test.mjs` fabricated its results, and `validate:streaming` /
 * `validate:scale` exercise dummies defined inside their own test files. This
 * drives an actual browser instead, which is the only place the numbers live.
 *
 * WHAT IT MEASURES, AND WHAT IT DELIBERATELY DOES NOT
 * ---------------------------------------------------
 * It reads the fly-through's own GPU timer (`EXT_disjoint_timer_query_webgl2`)
 * through a hook the page exposes. That is the same instrument the on-screen HUD
 * shows, so a harness number and a screenshot always agree.
 *
 * It does NOT try to be a pass/fail gate. A performance assertion needs a
 * baseline from committed hardware, and this project's machines vary by an order
 * of magnitude. So it reports a MEASUREMENT and writes an artefact, and a human
 * decides. A gate that fails on a slower laptop teaches people to ignore gates.
 *
 * USAGE
 * -----
 *   node scripts/browser-harness.mjs                 # headless, showcase stage
 *   node scripts/browser-harness.mjs --headed        # watch it
 *   node scripts/browser-harness.mjs --field=24      # 24 km field
 *   node scripts/browser-harness.mjs --seconds=20    # sampling window
 *   node scripts/browser-harness.mjs --stage=streamed
 *
 * Requires the dev server to be running (`npm run dev`).
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const artefactDir = path.join(projectRoot, '.artifacts');

const args = process.argv.slice(2);
const headed = args.includes('--headed');
const valueArg = (name, fallback) => {
  const match = args.find((arg) => arg.startsWith(`--${name}=`));
  return match === undefined ? fallback : match.slice(name.length + 3);
};

const stage = valueArg('stage', 'showcase');
const fieldKm = valueArg('field', '12');
const seconds = Number.parseFloat(valueArg('seconds', '12'));
const port = valueArg('port', '3000');
const target = valueArg('url', `http://localhost:${port}/`);

const LINE = '='.repeat(78);

async function main() {
  // Imported lazily so a missing Playwright produces ONE clear message rather
  // than a stack trace before the harness has printed anything useful.
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    console.error('playwright is not installed. `npm i -D playwright && npx playwright install chromium`');
    process.exit(2);
  }

  fs.mkdirSync(artefactDir, { recursive: true });

  const consoleLines = [];
  const pageErrors = [];

  const browser = await chromium.launch({
    headless: !headed,
    // WebGL in headless Chromium needs SwiftShader unless the GPU is exposed.
    // Without these flags the page loads and the GPU timer reports nothing —
    // which looks exactly like a harness bug and is not one.
    args: [
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--disable-gpu-sandbox',
    ],
  });

  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();

  page.on('console', (message) => {
    consoleLines.push(`[${message.type()}] ${message.text()}`);
    if (process.env.HARNESS_VERBOSE === '1') console.log(`  ${message.type()}: ${message.text()}`);
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const url = `${target}?fly=${encodeURIComponent(fieldKm)}`;
  console.log(`\n${LINE}`);
  console.log('BROWSER HARNESS');
  console.log(LINE);
  console.log(`url            ${url}`);
  console.log(`stage          ${stage}`);
  console.log(`sampling       ${seconds}s`);
  console.log(`browser        ${browser.browserType().name()} ${browser.version()}`);
  console.log(LINE + '\n');

  await page.goto(url, { waitUntil: 'domcontentloaded' });

  // Wait for the ENGINE, not the demo. The fly-through has to be started, and the
  // harness starts it the way a user does — by pressing F9. An earlier version
  // waited for the demo to become active on its own, which it never does, so it
  // sat until the timeout and then reported "the fly-through never became
  // active" about a page that was working perfectly.
  const booted = await page
    .waitForFunction(() => window.__flythroughProbe !== undefined, null, { timeout: 30000 })
    .then(() => true)
    .catch(() => false);

  if (!booted) {
    console.error('The engine never published its probe. Is the dev server actually serving this build?');
    console.error('Page errors, if any:');
    for (const message of pageErrors) console.error(`  ${message}`);
    console.error('\nconsole output:');
    for (const line of consoleLines.slice(-30)) console.error(`  ${line}`);
    await browser.close();
    process.exit(3);
  }

  // Click the canvas first: the demo reads keys from the window, and a
  // context-less page can swallow the first keypress.
  await page.locator('canvas').first().click({ position: { x: 40, y: 40 } }).catch(() => {});
  await page.keyboard.press('F9');

  const active = await page
    .waitForFunction(() => window.__flythroughProbe?.isActive?.() === true, null, { timeout: 20000 })
    .then(() => true)
    .catch(() => false);

  if (!active) {
    console.error('F9 did not start the fly-through. Page errors, if any:');
    for (const message of pageErrors) console.error(`  ${message}`);
    console.error('\nconsole output:');
    for (const line of consoleLines.slice(-30)) console.error(`  ${line}`);
    await browser.close();
    process.exit(3);
  }

  if (stage !== 'showcase') {
    // `W` cycles showcase → streamed → world, so it is pressed once for
    // `streamed` and twice for `world`. By key rather than through the probe,
    // for the same reason the demo is started by key: an instrument that can
    // change what it measures will eventually be used to make the number good.
    const presses = stage === 'streamed' ? 1 : 2;
    for (let i = 0; i < presses; i += 1) {
      await page.keyboard.press('w');
      await page.waitForTimeout(1200);
    }
    const now = await page.evaluate(() => window.__flythroughProbe.read().stage);
    if (now !== stage) {
      console.warn(`  note: asked for stage "${stage}", page reports "${now}"`);
    }
  }

  // Let the GPU timer settle: the first sample arrives a few frames after the
  // query resolves, and a reading taken before then is `-1` rather than a number.
  await page.waitForTimeout(2500);

  const before = await page.evaluate(() => window.__flythroughProbe.read());
  const screenshotPath = path.join(artefactDir, `harness-${stage}-${fieldKm}km.png`);
  await page.screenshot({ path: screenshotPath });

  await page.waitForTimeout(seconds * 1000);

  const after = await page.evaluate(() => window.__flythroughProbe.read());
  await page.screenshot({ path: path.join(artefactDir, `harness-${stage}-${fieldKm}km-end.png`) });

  /**
   * What is actually doing the drawing.
   *
   * The harness launches with `--use-angle=swiftshader`, which rasterises on the
   * CPU. That makes every fps number it produces a statement about the host's
   * single-core rasterisation throughput and nothing at all about the engine —
   * and SwiftShader does not implement `EXT_disjoint_timer_query_webgl2`, so the
   * GPU time comes back `n/a` and the two `n/a` lines sit there looking like
   * missing data rather than like the warning they are.
   *
   * Read from a throwaway context rather than inferred from the flags: the flags
   * say what was requested, the renderer string says what was granted, and those
   * are not the same thing on a machine with a real GPU that Chromium decided to
   * ignore.
   */
  const renderer = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return { name: 'none', timerExtension: false };
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const name = debugInfo
      ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER));
    return {
      name,
      timerExtension: !!gl.getExtension('EXT_disjoint_timer_query_webgl2'),
    };
  });

  const softwareRendered = /swiftshader|llvmpipe|software|basic render|microsoft basic/i
    .test(renderer.name);

  const report = {
    url,
    stage,
    fieldKm,
    sampledSeconds: seconds,
    viewport: { width: 1280, height: 720 },
    browser: { name: browser.browserType().name(), version: browser.version() },
    renderer,
    /**
     * True when the drawing was done by the CPU. Carried into the artefact so a
     * number cannot be quoted out of context later — the report outlives the
     * terminal it was printed to, and a bare "observed fps 22" in a file six
     * weeks old reads as an engine regression.
     */
    softwareRendered,
    reading: after,
    readings: [before, after],
    pageErrors,
    screenshots: [screenshotPath, path.join(artefactDir, `harness-${stage}-${fieldKm}km-end.png`)],
  };
  const reportPath = path.join(artefactDir, `harness-${stage}-${fieldKm}km.json`);
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));

  console.log('\nMEASUREMENT');
  console.log(LINE);

  if (softwareRendered) {
    // Printed above the numbers, not below them. A warning at the bottom of a
    // report is a warning nobody reads.
    console.log('  *** SOFTWARE RENDERING — THESE NUMBERS DO NOT DESCRIBE THE ENGINE ***');
    console.log(`  renderer          ${renderer.name}`);
    console.log('  Everything below is the host CPU rasterising pixels. Triangle count is');
    console.log('  the only figure here that transfers to real hardware; fps does not.');
    console.log('  For an engine measurement, open the dev server in a real browser');
    console.log('  (npm run dev:client) and read the same overlay there — the GPU timer');
    console.log('  needs a real driver, and this context has none.');
    console.log(LINE);
  }

  console.log(`  renderer          ${renderer.name}`);
  console.log(`  gpu timer ext     ${renderer.timerExtension ? 'present' : 'MISSING'}`);
  console.log(`  gpu ms            ${after.gpuMs > 0 ? after.gpuMs.toFixed(2) : 'n/a'}`);
console.log(`  gpu ceiling fps   ${after.impliedFps > 0 ? after.impliedFps.toFixed(0) : 'n/a'}`);
  // The two lines below are the ones that get quoted, and on a software
  // rasteriser they are the two that mean least. Labelled rather than hidden:
  // hiding them would make the report look like it had nothing to say, and the
  // triangle count two lines further down IS a real figure.
  const qualifier = softwareRendered ? '  (software raster)' : '';
  console.log(`  observed fps      ${after.observedFps.toFixed(1)}${qualifier}`);
  console.log(`  draw calls        ${after.drawCalls}`);
  console.log(`  triangles         ${after.triangles.toLocaleString('en-US')}`);
  console.log(`  verdict           ${after.verdict}${qualifier}`);
  console.log(`  terrain           ${after.terrainTriangleNote}`);
  console.log(`  shot              ${after.shotTitle} (${after.shotIndex + 1}/${after.shotCount})`);
  if (pageErrors.length > 0) {
    console.log(`\n  PAGE ERRORS (${String(pageErrors.length)})`);
    for (const message of pageErrors) console.log(`    ${message}`);
  }
  console.log(`\nartefact  ${reportPath}`);
  console.log(LINE);

  await browser.close();

  // Exits 0 whenever the page ran. A performance result is reported, not asserted:
  // see the file header for why a gate would be worse than a number.
  process.exit(0);
}

main().catch((error) => {
  console.error('harness failed:', error);
  process.exit(4);
});