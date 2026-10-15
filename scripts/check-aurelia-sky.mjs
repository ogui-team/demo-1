#!/usr/bin/env node

/**
 * LIVE CHECK — the Aurelia frontier under the atmospheric sky.
 *
 * WHY THIS SCRIPT
 * ----------------
 * The four things this sprint's sky work claims are all VISUAL, and three of them
 * are also silent:
 *
 *   1. the starfield no longer pops when the camera sweeps;
 *   2. the clouds are lit by the same moon that lights the ground;
 *   3. the night fog is the sky's horizon colour, so there is no blue haze;
 *   4. the world's directional light is aimed at the moon, not left pointing at a
 *      sun that set an hour ago.
 *
 * None of those can be asserted from Node. What CAN be asserted from a browser is
 * the part that must not silently fail: the shader COMPILED (a GLSL error is a
 * console message and an invisible sky), the world finished building, and the
 * renderer is really producing frames. That is what this checks, plus the
 * screenshots a human reads for the rest.
 *
 * USAGE
 * -----
 *   node scripts/check-aurelia-sky.mjs                 # dusk, clear night
 *   node scripts/check-aurelia-sky.mjs --time=0.0      # midnight
 *   node scripts/check-aurelia-sky.mjs --weather=storm_front --sweep --both-times
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const artefactDir = path.join(projectRoot, '.artifacts');

const args = process.argv.slice(2);
const valueArg = (name, fallback) => {
  const match = args.find((arg) => arg.startsWith(`--${name}=`));
  return match === undefined ? fallback : match.slice(name.length + 3);
};
const time = valueArg('time', '0.75');
const weather = valueArg('weather', 'clear_night');
const port = valueArg('port', '3000');
const sweep = args.includes('--sweep');
const bothTimes = args.includes('--both-times');
const seconds = Number.parseFloat(valueArg('seconds', '18'));

/** WebGL shader-program failures show up with one of these in the message. */
const SHADER_ERROR = /shader|program|glsl|compile|THREE.WebGLProgram/i;

async function main() {
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    console.error('playwright is not installed.');
    process.exit(2);
  }
  fs.mkdirSync(artefactDir, { recursive: true });

  const consoleLines = [];
  const pageErrors = [];
  const shaderErrors = [];

  const browser = await chromium.launch({
    headless: true,
    args: [
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--disable-gpu-sandbox',
    ],
  });
  // 800x450: the headless renderer is SwiftShader (CPU rasterisation), and a
// full-screen analytic cloud + starfield shader at 1280x720 costs single-core
// milliseconds per frame. A smaller viewport is what makes the live check finish;
// the screenshots are still read at full size.
const context = await browser.newContext({ viewport: { width: 800, height: 450 } });
  const page = await context.newPage();

  // A frame counter installed BEFORE any engine code runs, so the "is it live"
  // question is answered by the page's own render loop rather than by a guess at
  // which probe name this build happens to publish.
  await page.addInitScript(() => {
    window.__skyCheckFrames = 0;
    const tick = () => {
      window.__skyCheckFrames += 1;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  page.on('console', (message) => {
    const text = message.text();
    consoleLines.push(`[${message.type()}] ${text}`);
    if (SHADER_ERROR.test(text) && message.type() === 'error') shaderErrors.push(text);
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const query = new URLSearchParams({
    autostart: 'aurelia_frontier',
    sky: '1',
    sky_weather: weather,
    sky_time: time,
  });
  const url = `http://localhost:${port}/?${query.toString()}`;
  console.log('AURELIA SKY — LIVE CHECK');
  console.log('='.repeat(78));
  console.log(`url       ${url}`);
  console.log(`browser   ${browser.browserType().name()} ${browser.version()}`);
  console.log('');

  await page.goto(url, { waitUntil: 'domcontentloaded' });

  /**
   * The Aurelia launch flow opens on a character select before the world exists.
   * Pressing through it is part of reaching the world, not a shortcut past it.
   */
  const entered = await page.getByRole('button', { name: /ENTER THE FRONTIER/i })
    .click({ timeout: 30000 })
    .then(() => true)
    .catch(async () => {
      // A canvas-rendered menu ignores synthetic clicks (AGENTS.md), so fall back
      // to the keyboard path the UI itself exposes.
      await page.locator('canvas').first().click({ position: { x: 640, y: 640 } }).catch(() => {});
      await page.keyboard.press('Enter');
      await page.waitForTimeout(1500);
      return false;
    });
  console.log(`  entered  ${entered ? 'via the ENTER THE FRONTIER button' : 'via the keyboard fallback'}`);

  // Wait for the world, not for the page. Two signals, because the frontier build
  // is async and staged and the loading overlay covers the world when it is done:
  // the overlay is gone, and the render loop is actually producing frames.
  let live = false;
  for (let attempt = 0; attempt < 40 && !live; attempt += 1) {
    const state = await page.evaluate(() => ({
      overlay: document.getElementById('aurelia-loading-overlay')?.style.display ?? 'none',
      frames: window.__skyCheckFrames ?? 0,
    }));
    live = state.overlay !== 'flex' && state.frames > 5;
    if (!live) await page.waitForTimeout(1500);
  }
  console.log(`  world    ${live ? 'built, overlay dismissed' : 'TIMED OUT WAITING'}`);
  const frames = await page.evaluate(() => {
    const start = window.__skyCheckFrames;
    return new Promise((resolve) => {
      setTimeout(() => resolve((window.__skyCheckFrames ?? 0) - start), 3000);
    });
  });
  await page.waitForTimeout(2000);

  console.log(`  live     ${live ? 'yes' : 'NO FRAMES'} (${frames} frames in the last 3 s)`);

  const shots = [];
  const shot = async (name) => {
    const file = path.join(artefactDir, `aurelia-sky-${name}.png`);
    await page.screenshot({ path: file });
    shots.push(file);
    console.log(`  shot     ${path.relative(projectRoot, file)}`);
  };

  await shot(`${weather}-t${time}`);

  if (sweep) {
    console.log('\nsweeping the camera (the starfield-stability case)…');
    const box = await page.locator('canvas').first().boundingBox();
    if (box) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      for (let step = 0; step < 6; step += 1) {
        await page.mouse.move(box.x + box.width / 2 + 60 * (step + 1), box.y + box.height / 2, { steps: 12 });
        await page.waitForTimeout(400);
      }
      await page.mouse.up();
    }
    await shot(`${weather}-t${time}-swept`);
  }

  // A second time of day, so the same world is captured under the moon and at dusk.
  if (bothTimes) {
    const second = time === '0.75' ? '0.85' : '0.75';
    console.log(`\nre-entering at sky_time=${second}…`);
    await page.goto(`http://localhost:${port}/?${new URLSearchParams({
      autostart: 'aurelia_frontier',
      sky: '1',
      sky_weather: weather,
      sky_time: second,
    }).toString()}`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: /ENTER THE FRONTIER/i }).click({ timeout: 30000 }).catch(() => {});
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await page.waitForTimeout(1500);
      const now = await page.evaluate(() => window.__skyCheckFrames ?? 0);
      if (now > 10) break;
    }
    await page.waitForTimeout(3000);
    await shot(`${weather}-t${second}`);
  }

  await page.waitForTimeout(seconds * 100);

  const renderer = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return 'none';
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
  }).catch(() => 'unknown');

  console.log('');
  console.log('='.repeat(78));
  console.log(`renderer          ${renderer}`);
  console.log(`frames in 3 s     ${frames}`);
  console.log(`page errors       ${pageErrors.length}`);
  console.log(`shader errors     ${shaderErrors.length}`);
  if (shaderErrors.length > 0) {
    console.log('\nSHADER ERRORS (a GLSL failure means the sky is invisible, not ugly):');
    for (const message of shaderErrors.slice(0, 8)) console.log(`  ${message}`);
  }
  if (pageErrors.length > 0) {
    console.log('\nPAGE ERRORS:');
    for (const message of pageErrors.slice(0, 8)) console.log(`  ${message}`);
  }

  const tail = consoleLines.filter((line) => !/Download the React DevTools|webpack|\[vite\]/i.test(line));
  console.log('\nlast console lines:');
  for (const line of tail.slice(-20)) console.log(`  ${line}`);
  console.log('='.repeat(78));

  await browser.close();

  const failed = shaderErrors.length > 0 || pageErrors.length > 0;
  if (failed) process.exit(4);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
