#!/usr/bin/env node

/**
 * VERIFY — proves the instanced-indirect WebGPU path actually rasterises.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The bench's central claim ("1000 instances via drawIndirect") was previously
 * "verified" by: TypeScript compiled, `vite build` succeeded, and the dev server
 * served HTML. None of those three can fail for a black screen. This file is the
 * one that can.
 *
 * MEASURED ON THIS MACHINE (2026-10-10)
 * -------------------------------------
 * It cannot, here. Headless Chromium — bundled, system Chrome and system Edge,
 * across fourteen flag combinations — reports `navigator.gpu` present and
 * `requestAdapter()` returning null. So step 3 below never reaches a device, and
 * this script exits 3 ("environment cannot prove GPU", deliberately distinct
 * from 1 = "GPU present and the pipeline failed"). On a machine with an adapter
 * it exits 0 or 1 normally.
 *
 * The render path is therefore verified by test/experiments/WebgpuBenchRenderPath.test.ts,
 * which drives the same `createBench()` against a recording device double and
 * asserts the buffer sizes, the indirect parameters, the SoA-to-instance mapping
 * and the once-per-frame draw. That suite runs everywhere. This script is what
 * runs additionally, where a GPU exists.
 *
 * WHAT IT ASSERTS WHEN A GPU IS PRESENT
 * -------------------------------------
 *   1. the page is cross-origin isolated, without which SharedArrayBuffer does
 *      not exist and `createBuffers()` throws before a single frame;
 *   2. the probe published frames and indirect draws — the loop ran and the
 *      indirect buffer was bound rather than silently skipped;
 *   3. `sampleFrame()` returned a non-trivial count of pixels that are not the
 *      dominant background colour — the GPU wrote something.
 *
 * WHAT IT DELIBERATELY DOES NOT DO
 * ---------------------------------
 * It does not assert a frame rate. Even with an adapter, a headless renderer
 * under SwiftShader has no relationship to player hardware, and a performance
 * threshold in CI is a gate that trains people to disable gates. Frame counts
 * are reported, not judged.
 *
 * USAGE
 * -----
 *   node experiments/webgpu-bench/verify.mjs
 *   node experiments/webgpu-bench/verify.mjs --headed
 *   node experiments/webgpu-bench/verify.mjs --port=4321 --keep
 *
 * Builds first, serves the build with `vite preview`, launches Chromium, then
 * kills the server no matter how this exits.
 */
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDir, '..', '..');
const benchRoot = scriptDir;
const artefactDir = path.join(projectRoot, '.artifacts');

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit === undefined ? fallback : hit.slice(name.length + 3);
};
const headed = args.includes('--headed');
const keepServer = args.includes('--keep');
const port = Number.parseInt(flag('port', '4321'), 10);
const seconds = Number.parseFloat(flag('seconds', '6'), 10);
const minNonBackground = Number.parseInt(flag('min-pixels', '2000'), 10);

const LINE = '='.repeat(78);

function log(...parts) {
  console.log(...parts);
}

/** Spawns a server and resolves once the port accepts a connection.
 *
 *  `--host 127.0.0.1` matters: on Windows `localhost` may bind `::1` first, and
 *  an IPv4 probe against an IPv6-only listener fails for a server that is
 *  perfectly healthy. That reads as "preview never started", which is the
 *  opposite of what happened. */
function startServer() {
  const viteBin = path.join(benchRoot, 'node_modules', 'vite', 'bin', 'vite.js');
  const child = spawn(
    process.execPath,
    [viteBin, 'preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1'],
    { cwd: benchRoot, stdio: ['ignore', 'pipe', 'pipe'] }
  );
  child.stderr.on('data', (d) => process.env.VERIFY_VERBOSE === '1' && log(`  server: ${d}`));
  child.stdout.on('data', (d) => process.env.VERIFY_VERBOSE === '1' && log(`  server: ${d}`));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      killTree(child);
      reject(new Error('preview server did not start in 15s'));
    }, 15000);
    const poll = () => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('error', () => setTimeout(poll, 200));
      socket.once('connect', () => {
        socket.destroy();
        clearTimeout(timer);
        resolve(child);
      });
    };
    poll();
  });
}

/** Kills the server and its whole child tree. Windows needs taskkill for the
 *  latter; a bare `child.kill()` leaves the npm/node grandchildren behind,
 *  which is how a previous session ended up with 44 of these. */
function killTree(child) {
  if (child.killed || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    try {
      execSync(`taskkill /pid ${child.pid} /T /F`, { stdio: 'ignore' });
    } catch {
      /* already gone */
    }
    return;
  }
  child.kill('SIGTERM');
}

async function main() {
  fs.mkdirSync(artefactDir, { recursive: true });

  log(`\n${LINE}`);
  log('WEBGPU BENCH VERIFY');
  log(LINE);
  log(`port           ${port}`);
  log(`sample window  ${seconds}s`);

  log('\n[1/5] building…');
  execSync('npx vite build', { cwd: benchRoot, stdio: 'inherit' });

  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    log('FAIL: playwright is not installed (`npm i -D playwright`).');
    process.exit(2);
  }

  log('[2/5] starting preview server…');
  const server = await startServer();
  const url = `http://127.0.0.1:${port}/`;
  log(`       ${url}`);

  const failures = [];
  const consoleLines = [];
  const pageErrors = [];

  try {
    log('[3/5] launching Chromium (software WebGPU)…');
    const browser = await chromium.launch({
      headless: !headed,
      args: [
        // WebGL/WebGPU on a machine without an exposed GPU comes from
        // SwiftShader. Without these the page loads, navigator.gpu exists, and
        // the first draw produces nothing — which reads as a bench bug and is
        // not one.
        '--enable-unsafe-swiftshader',
        '--use-angle=swiftshader',
        '--use-webgpu-adapter=swiftshader',
        '--enable-features=Vulkan,WebGPU',
        '--disable-gpu-sandbox',
        '--disable-dev-shm-usage',
      ],
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const page = await context.newPage();
    page.on('console', (m) => {
      consoleLines.push(`[${m.type()}] ${m.text()}`);
      if (process.env.VERIFY_VERBOSE === '1') log(`  ${m.type()}: ${m.text()}`);
    });
    page.on('pageerror', (e) => pageErrors.push(e.message));

    log('[4/5] loading page…');
    await page.goto(url, { waitUntil: 'domcontentloaded' });

    const isolation = await page.evaluate(() => ({
      crossOriginIsolated: globalThis.crossOriginIsolated === true,
      hasGpu: typeof navigator.gpu !== 'undefined',
      hasSab: typeof SharedArrayBuffer !== 'undefined',
      coop: 'n/a (see response headers)',
    }));
    log(`       crossOriginIsolated=${isolation.crossOriginIsolated} navigator.gpu=${isolation.hasGpu} SharedArrayBuffer=${isolation.hasSab}`);

    if (!isolation.hasSab) {
      failures.push('SharedArrayBuffer is not exposed — COOP/COEP did not reach the page.');
    }
    if (!isolation.hasGpu) {
      failures.push('navigator.gpu is undefined in this browser build with these flags.');
    }

    // A `requestAdapter()` that returns null is an environment limit, not a
    // bench failure. Collapsing the two into one exit code is the first thing
    // that would happen to a green CI badge, so they are separate.
    const canReachDevice = await page.evaluate(async () => {
      if (typeof navigator.gpu === 'undefined') return { stage: 'no-navigator-gpu' };
      const adapter = await navigator.gpu.requestAdapter();
      return adapter ? { stage: 'adapter' } : { stage: 'adapter-null' };
    });
    log(`       device reach: ${canReachDevice.stage}`);

    if (canReachDevice.stage === 'adapter-null') {
      log(`\n${LINE}`);
      log('RESULT: UNPROVABLE HERE — no WebGPU adapter in this browser build.');
      log('This is an environment limit, not a bench failure. Exit code 3.');
      log('The render path is verified instead by');
      log('test/experiments/WebgpuBenchRenderPath.test.ts (recording device double).');
      log(LINE);
      process.exitCode = 3;
      await browser.close();
      return;
    }

    const probeAppeared = await page
      .waitForFunction(() => window.__webgpuBenchProbe !== undefined, null, { timeout: 20000 })
      .then(() => true)
      .catch(() => false);

    if (!probeAppeared) {
      failures.push('the probe never published — main() threw before the loop started.');
    } else {
      log(`[5/5] sampling ${seconds}s of frames…`);
      await page.waitForTimeout(seconds * 1000);

      const state = await page.evaluate(() => window.__webgpuBenchProbe.read());
      log(`       entities      ${state.entities}`);
      log(`       canvas        ${state.canvas.width}x${state.canvas.height}`);
      log(`       frames        ${state.frames}`);
      log(`       indirectDraws ${state.indirectDraws}`);
      log(`       canary audits ${state.audits}`);
      log(`       lastError     ${state.lastError ?? 'none'}`);

      if (state.lastError) failures.push(`probe reports an error: ${state.lastError}`);
      if (state.frames < 30) failures.push(`only ${state.frames} frames rendered; expected a steady loop.`);
      if (state.indirectDraws !== state.frames) {
        failures.push(`frames (${state.frames}) and indirect draws (${state.indirectDraws}) disagree — the draw is conditional.`);
      }
      if (state.audits === 0) failures.push('the canary audit never ran.');

      const nonBackground = await page.evaluate(() => window.__webgpuBenchProbe.sampleFrame());
      const totalPixels = state.canvas.width * state.canvas.height;
      log(`       non-background pixels  ${nonBackground} / ${totalPixels}`);
      log(`       coverage              ${((nonBackground / totalPixels) * 100).toFixed(2)}%`);

      if (nonBackground < minNonBackground) {
        failures.push(
          `only ${nonBackground} non-background pixels (< ${minNonBackground}) — the instances did not rasterise.`
        );
      }
    }

    const screenshotPath = path.join(artefactDir, 'webgpu-bench-verify.png');
    await page.screenshot({ path: screenshotPath });
    log(`\nscreenshot    ${screenshotPath}`);

    await browser.close();

    const report = {
      url,
      viewport: { width: 1280, height: 720 },
      isolation,
      failures,
      pageErrors,
      consoleTail: consoleLines.slice(-25),
      generatedAt: new Date().toISOString(),
    };
    const reportPath = path.join(artefactDir, 'webgpu-bench-verify.json');
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    log(`report        ${reportPath}`);

    if (pageErrors.length > 0) failures.push(`${pageErrors.length} uncaught page error(s).`);

    log(`\n${LINE}`);
    if (failures.length === 0) {
      log('RESULT: PASS — cross-origin isolated, loop running, instanced indirect draw rasterised.');
    } else {
      log('RESULT: FAIL');
      for (const f of failures) log(`  - ${f}`);
      for (const e of pageErrors) log(`  page error: ${e}`);
      for (const l of consoleLines.slice(-12)) log(`  console: ${l}`);
    }
    log(LINE);
    process.exitCode = failures.length === 0 ? 0 : 1;
  } finally {
    if (!keepServer) killTree(server);
    else log(`\n(preview server left running on ${port} — --keep)`);
  }
}

main().catch((error) => {
  console.error('verify failed:', error);
  process.exit(2);
});
