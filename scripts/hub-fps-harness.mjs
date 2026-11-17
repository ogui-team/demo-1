#!/usr/bin/env node
/**
 * HUB FPS HARNESS — the Aurelia Hub multiplayer gamemode, measured on the real
 * player path.
 *
 * ROUTE (all real pointer clicks, no dev shortcuts):
 *
 *   LEG 1 — boot the extended runtime the only way a player can:
 *     phase-1 menu → AURELIA HUB → (create character, first run only) →
 *     ENTER AURELIA HUB → the SOLO frontier builds and boots the full runtime.
 *     (The phase-1 menu's hub entry launches the solo frontier by design; its
 *     only job here is to get the runtime and the runtime menu on screen.)
 *
 *   LEG 2 — the real multiplayer hub:
 *     Escape → runtime pause menu (the SECOND #cs-main-menu — two menus share
 *     the id, so everything is scoped to the visible one) → AURELIA HUB →
 *     ENTER AURELIA HUB → joinCharacterFrontier → playOnline → the persistent
 *     room 'Aurelia Frontier' → server game_start → staged MP frontier build →
 *     spawn fanfare → in game.
 *
 * RELOAD RESILIENCE: this dev tree is worked on by several agents at once; a
 * concurrent client file save rebuilds the bundle and webpack live-reloads the
 * tab, killing whatever leg was running. The harness detects main-frame
 * navigations, restarts the route from a clean goto, and only ever scans
 * console markers emitted AFTER the leg started (a stale line from a previous
 * attempt must not count as progress).
 *
 * Then it samples the live frame loop and reports:
 *   - measured fps over the window (frameIndex delta AND rAF-delta census)
 *   - frame-time census: avg / median / p95 / max, and frames over 20/33/50 ms
 *   - update vs render split (GameLoopStats lastUpdateMs/lastRenderMs)
 *   - GPU frame time (EXT_disjoint_timer_query_webgl2, when the driver offers it)
 *   - draw calls + triangles for the last frame (accumulated across all passes)
 *   - multiplayer connection state — a disconnected run is not a hub measurement
 *   - the WebGL renderer string (a SwiftShader run is software and is not a
 *     verdict on the engine)
 *
 * This is a measurement, not a gate (same doctrine as browser-harness.mjs):
 * machines vary by an order of magnitude, so it writes evidence and a human
 * decides.
 *
 * USAGE
 *   node scripts/hub-fps-harness.mjs                       # headed, 20 s window
 *   node scripts/hub-fps-harness.mjs --headless            # software raster
 *   node scripts/hub-fps-harness.mjs --sample-ms=30000
 *   node scripts/hub-fps-harness.mjs --fresh-profile       # recreate character
 *
 * Requires the dev environment: npm run dev (server :8080 + client :3000).
 */

import { writeFileSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const artefactDir = path.join(projectRoot, '.artifacts');
const profileDir = path.join(artefactDir, 'hub-fps-profile');

const args = process.argv.slice(2);
// `--name=value`: the value starts after the two dashes, the name and the `=`.
// (An earlier `slice(name.length + 2)` cut one character short and handed
// `Number()` the string "=480000" — NaN — which made every `--boot-timeout-ms`
// run give up instantly without ever waiting for the build.)
const argValue = (name, fallback) => {
  const match = args.find((a) => a.startsWith(`--${name}=`));
  return match === undefined ? fallback : match.slice(name.length + 3);
};
const flag = (name) => args.includes(`--${name}`);
const argNumber = (name, fallback) => {
  const value = Number(argValue(name, fallback));
  return Number.isFinite(value) ? value : fallback;
};

const url = argValue('url', 'http://localhost:3000/');
const sampleMs = argNumber('sample-ms', 20000);
const settleMs = argNumber('settle-ms', 12000);
// 8 min: the multiplayer leg legitimately spends minutes in an auth refresh +
// retry and the full staged world build; the old 270 s default was tighter
// than the path it measured.
const bootTimeoutMs = argNumber('boot-timeout-ms', 480000);
const width = argNumber('width', 1920);
const height = argNumber('height', 1080);
const headed = !flag('headless');
const maxRouteAttempts = argNumber('attempts', 3);
const output = argValue('output', path.join(artefactDir, 'hub-fps.json'));

// The solo frontier's own completion lines (leg 1). The build logs progress
// while it works; these are the lines that say the player is standing in it.
const SOLO_READY = /(you arrive at Sunwell Meadow|\[AureliaBuild\] 100% Ready|Aurelia world buffer snapshotted|multiplayer spawn seed)/i;
// The multiplayer launch's exact END marker: logged after the 6 s fanfare and
// onSceneLoadComplete('multiplayer:…'), so the world is built AND playable.
const MP_READY = /MULTIPLAYER on the frontier/i;
const MP_EARLY = /(Starting MULTIPLAYER|Frontier MP world ready|multiplayer spawn seed|playOnline|Lobby attempt|persistent|GAME_START|game_start)/i;
const MP_FAILED = /(play_online_failed|Failed to start Aurelia online session|join.*failed)/i;

const LINE = '='.repeat(78);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

class ReloadError extends Error {
  constructor() { super('the page reloaded mid-leg (concurrent webpack rebuild?)'); }
}

/** In-page: exact rAF census for one window. One closure per frame, nothing else. */
const RAF_CENSUS = (durationMs) => new Promise((resolve) => {
  const deltas = [];
  let last = performance.now();
  const start = last;
  const tick = (t) => {
    deltas.push(t - last);
    last = t;
    if (t - start >= durationMs) {
      resolve({ deltas, elapsed: t - start });
      return;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});

/** In-page: engine loop + multiplayer + render stats, defensive. */
const STATE_PROBE = () => {
  const Engine = window.__Engine ?? null;
  const safe = (fn) => { try { return fn(); } catch { return null; } };
  const mp = window.__multiplayerRuntime ?? null;
  const mpClient = mp?.mpClient ?? null;
  const stats = mpClient?.getDebugStats?.() ?? null;
  const diagnostics = safe(() => Engine?.getEngineDiagnostics?.()?.getDiagnostics?.()) ?? null;
  return {
    loop: safe(() => Engine?.getGameLoopStats?.()) ?? null,
    frameCost: safe(() => Engine?.getFrameCostBreakdown?.()) ?? null,
    gpu: safe(() => Engine?.getGpuTimerReading?.()) ?? null,
    engineDiagnostics: diagnostics,
    mp: {
      exposed: Boolean(mpClient),
      connected: typeof mpClient?.connected === 'boolean' ? mpClient.connected : null,
      inGame: typeof mpClient?.inGame === 'boolean' ? mpClient.inGame : null,
      playerId: mpClient?.playerId ?? null,
      roomId: mpClient?.roomId ?? null,
      pingMs: stats?.pingMs ?? null,
      packetsInPerSec: stats?.packetsInPerSec ?? null,
      packetsOutPerSec: stats?.packetsOutPerSec ?? null,
    },
    appState: safe(() => Engine?.getEngineController?.()?.state) ?? null,
    heapMb: safe(() => Math.round(performance.memory.usedJSHeapSize / 1048576)) ?? null,
  };
};

/** In-page: which WebGL implementation is actually driving the frames. */
const GPU_PROBE = () => {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    if (!gl) return { renderer: null, vendor: null };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    const vendor = ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
    return { renderer: String(renderer), vendor: String(vendor) };
  } catch (error) {
    return { renderer: null, vendor: null, error: String(error?.message ?? error) };
  }
};

function summarizeFrameCensus(deltas, elapsedMs) {
  const sorted = [...deltas].sort((a, b) => a - b);
  const pick = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
  const avg = deltas.reduce((s, d) => s + d, 0) / Math.max(1, deltas.length);
  return {
    frames: deltas.length,
    windowSeconds: Number((elapsedMs / 1000).toFixed(2)),
    rafFps: Number(((deltas.length / elapsedMs) * 1000).toFixed(2)),
    avgFrameMs: Number(avg.toFixed(2)),
    medianFrameMs: Number(pick(0.5).toFixed(2)),
    p95FrameMs: Number(pick(0.95).toFixed(2)),
    maxFrameMs: Number(sorted[sorted.length - 1].toFixed(2)),
    over20Ms: deltas.filter((d) => d > 20).length,
    over33Ms: deltas.filter((d) => d > 33.4).length,
    over50Ms: deltas.filter((d) => d > 50).length,
  };
}

function loopSplitSummary(snapshots) {
  const nums = (key) => snapshots
    .map((s) => s.loop?.[key])
    .filter((v) => typeof v === 'number');
  const avg = (arr) => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : null);
  return {
    avgUpdateMs: Number((avg(nums('lastUpdateMs')) ?? 0).toFixed(2)),
    avgRenderMs: Number((avg(nums('lastRenderMs')) ?? 0).toFixed(2)),
    peakUpdateMs: Math.max(0, ...nums('lastUpdateMs')),
    peakRenderMs: Math.max(0, ...nums('lastRenderMs')),
  };
}

async function main() {
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    console.error('playwright is not installed. `npm i -D playwright && npx playwright install chromium`');
    process.exit(2);
  }

  mkdirSync(artefactDir, { recursive: true });
  if (flag('fresh-profile')) {
    rmSync(profileDir, { recursive: true, force: true });
  }

  const consoleLines = [];
  const pageErrors = [];

  const context = await chromium.launchPersistentContext(profileDir, {
    headless: !headed,
    viewport: { width, height },
    args: [
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-gpu-sandbox',
      `--window-size=${width},${height}`,
    ],
  });
  const page = context.pages()[0] ?? await context.newPage();

  page.on('console', (message) => {
    consoleLines.push(`[${message.type()}] ${message.text()}`);
  });
  page.on('close', () => {
    console.error('[harness] page closed unexpectedly — exiting');
    try { writeFileSync(path.join(artefactDir, 'hub-fps-console.log'), consoleLines.join('\n')); } catch { /* best effort */ }
    process.exit(3);
  });

  // Main-frame navigation count. goto() + menu-ready resets the baseline, so
  // anything past the baseline while a leg is running is a webpack live-reload.
  let navCount = 0;
  let navBaseline = 0;
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) navCount += 1;
  });
  const reloaded = () => navCount > navBaseline;
  const assertNotReloaded = () => {
    if (reloaded()) throw new ReloadError();
  };

  async function openApp() {
    let lastError = null;
    for (let i = 0; i < 3; i += 1) {
      try {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForSelector('#cs-main-menu', { state: 'visible', timeout: 60000 });
        navBaseline = navCount;
        return;
      } catch (error) {
        lastError = error;
        console.log(`[harness] openApp attempt ${i + 1}/3 failed: ${String(error?.message ?? error).slice(0, 120)}`);
        await wait(3000);
      }
    }
    throw lastError;
  }

  /** Click a menu item by text inside the VISIBLE #cs-main-menu. Two menus
   * (phase-1 + runtime) share the id; `:visible` is the only honest scope.
   * Retries on transient failures (element detached, click intercepted). */
  async function clickMenuItem(text, timeoutMs = 20000) {
    let lastError = null;
    for (let i = 0; i < 3; i += 1) {
      assertNotReloaded();
      try {
        const item = page
          .locator('#cs-main-menu:visible li, #cs-main-menu:visible button, #cs-main-menu:visible [data-menu-index]')
          .filter({ hasText: text })
          .first();
        await item.waitFor({ state: 'visible', timeout: timeoutMs });
        assertNotReloaded();
        await item.click({ timeout: 10000 });
        return;
      } catch (error) {
        lastError = error;
        if (error instanceof ReloadError) throw error;
        console.log(`[harness] clickMenuItem("${text}") attempt ${i + 1}/3 failed: ${String(error?.message ?? error).slice(0, 120)}`);
        await wait(1500);
      }
    }
    throw lastError;
  }

  /** Dump the visible menu items (failure evidence). */
  async function dumpVisibleMenu() {
    try {
      const rows = await page.evaluate(() => {
        const menus = [...document.querySelectorAll('#cs-main-menu')];
        const out = [];
        for (const menu of menus) {
          const rect = menu.getBoundingClientRect();
          const visible = rect.width > 0 && rect.height > 0
            && getComputedStyle(menu).display !== 'none'
            && getComputedStyle(menu).visibility !== 'hidden';
          const items = [];
          if (visible) {
            for (const el of menu.querySelectorAll('li, button, [data-menu-index]')) {
              const r = el.getBoundingClientRect();
              if (r.width === 0 || r.height === 0) continue;
              const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
              if (text) items.push(text);
            }
          }
          out.push({ visible, items });
        }
        return out;
      });
      for (const menu of rows) {
        console.log(`  menu visible=${menu.visible} items: ${menu.items.slice(0, 12).join(' | ') || '(none)'}`);
      }
    } catch (error) {
      console.log(`  (menu dump failed: ${String(error?.message ?? error)})`);
    }
  }

  /**
   * Scan ONLY the console lines emitted after `from` for `regex`.
   * `assertNotReloaded` (when given) runs every poll so a mid-leg reload
   * surfaces as a ReloadError instead of a timeout against a page that no
   * longer contains the run.
   */
  async function waitForConsoleMarker(regex, from, timeoutMs, onTick) {
    const start = Date.now();
    let lastBeat = 0;
    while (Date.now() - start < timeoutMs) {
      assertNotReloaded();
      const hits = consoleLines.slice(from).filter((l) => regex.test(l));
      if (hits.length > 0) return hits;
      // Stall heartbeat: every 10 s ask the page whether its main thread still
      // answers and how far the launch got. A hang that produces no console
      // output is otherwise indistinguishable from a slow build; this records
      // which it is (and survives into the failure evidence).
      if (Date.now() - lastBeat >= 10000) {
        lastBeat = Date.now();
        const beat = await Promise.race([
          page.evaluate(() => ({
            readyState: document.readyState,
            pendingLaunch: Boolean(window.__pendingAureliaLaunch),
            launchCoordinator: Boolean(window.__gameLaunchCoordinator),
            menus: document.querySelectorAll('#cs-main-menu').length,
          })).catch((error) => ({ error: String(error?.message ?? error).slice(0, 120) })),
          new Promise((resolve) => setTimeout(() => resolve({ hung: true }), 5000)),
        ]);
        console.log(`  [beat ${((Date.now() - start) / 1000).toFixed(0)}s] ${JSON.stringify(beat)}`);
      }
      if (onTick) onTick();
      await wait(1000);
    }
    return null;
  }

  console.log(`\n${LINE}`);
  console.log('HUB FPS HARNESS — Aurelia Hub multiplayer, real player path');
  console.log(LINE);
  console.log(`url          ${url}`);
  console.log(`viewport     ${width}x${height}`);
  console.log(`sample       ${sampleMs} ms after ${settleMs} ms settle`);
  console.log(`mode         ${headed ? 'HEADED (real GPU, real vsync)' : 'HEADLESS (software raster)'}`);
  console.log(`profile      ${path.relative(projectRoot, profileDir)}`);
  console.log(`${LINE}\n`);

  await openApp();

  let result = null;
  let lastFailure = null;

  for (let attempt = 1; attempt <= maxRouteAttempts && result === null; attempt += 1) {
    if (attempt > 1) {
      console.log(`[harness] route attempt ${attempt}/${maxRouteAttempts}`);
    }
    try {
      // ── LEG 1: phase-1 menu → AURELIA HUB → character → solo frontier ─────
      const leg1Start = consoleLines.length;
      await clickMenuItem('AURELIA HUB');
      console.log('[harness] leg1: clicked AURELIA HUB');
      assertNotReloaded();

      const enterItem = page
        .locator('#cs-main-menu:visible li, #cs-main-menu:visible button, #cs-main-menu:visible [data-menu-index]')
        .filter({ hasText: 'ENTER AURELIA HUB' })
        .first();
      const hasCharacter = await enterItem
        .waitFor({ state: 'visible', timeout: 4000 })
        .then(() => true)
        .catch(() => false);
      assertNotReloaded();

      if (!hasCharacter) {
        console.log('[harness] leg1: no committed character — creating one');
        await clickMenuItem('CREATE NEW CHARACTER');
        // The sheet's own confirm button. Exact text match so the menu's
        // 'CREATE NEW CHARACTER' item and the hidden map-editor SAVE button
        // cannot shadow it. The label is read BEFORE the click: committing
        // rebuilds the character screen and may detach the node.
        const confirm = page.locator('button:visible').filter({ hasText: /^CREATE CHARACTER$/ }).first();
        await confirm.waitFor({ state: 'visible', timeout: 20000 });
        assertNotReloaded();
        const confirmLabel = ((await confirm.textContent()) ?? '').trim();
        await confirm.click();
        console.log(`[harness] leg1: clicked sheet confirm "${confirmLabel}"`);
      }

      await clickMenuItem('ENTER AURELIA HUB');
      console.log('[harness] leg1: clicked ENTER AURELIA HUB — solo frontier build starts');

      const soloHits = await waitForConsoleMarker(SOLO_READY, leg1Start, bootTimeoutMs);
      if (!soloHits) {
        console.error('LEG 1 FAILED: the solo frontier never reported ready. Console tail:');
        for (const line of consoleLines.slice(-50)) console.error(`  ${line}`);
        lastFailure = 'leg1: no solo-ready marker';
        break;
      }
      console.log(`[harness] leg1: solo frontier ready — ${(soloHits[soloHits.length - 1] ?? '').trim().slice(0, 120)}`);

      console.log(`[harness] leg1: settling ${settleMs} ms (spawn fanfare 6 s + camera settle)…`);
      await wait(settleMs);
      assertNotReloaded();

      // ── LEG 2: Escape → runtime pause menu → the real multiplayer hub ────
      const leg2Start = consoleLines.length;
      await page.keyboard.press('Escape');
      console.log('[harness] leg2: pressed Escape');
      try {
        await page.locator('#cs-main-menu:visible').first().waitFor({ state: 'visible', timeout: 10000 });
        assertNotReloaded();
      } catch (error) {
        if (error instanceof ReloadError) throw error;
        console.log('[harness] leg2: menu not visible after Escape — retrying once');
        await page.keyboard.press('Escape');
        await page.locator('#cs-main-menu:visible').first().waitFor({ state: 'visible', timeout: 10000 });
        assertNotReloaded();
      }

      await clickMenuItem('AURELIA HUB');
      console.log('[harness] leg2: clicked AURELIA HUB (runtime menu)');
      await clickMenuItem('ENTER AURELIA HUB');
      console.log('[harness] leg2: clicked ENTER AURELIA HUB — joining the shared frontier (playOnline)…');

      // MP progress evidence while the connection + staged build run.
      const mpWaitStart = Date.now();
      let lastEarlyCount = 0;
      const mpHits = await waitForConsoleMarker(MP_READY, leg2Start, bootTimeoutMs, () => {
        const early = consoleLines.slice(leg2Start).filter((l) => MP_EARLY.test(l));
        if (early.length > lastEarlyCount) {
          lastEarlyCount = early.length;
          console.log(`  [mp] ${((Date.now() - mpWaitStart) / 1000).toFixed(0)}s ${(early[early.length - 1] ?? '').trim().slice(0, 120)}`);
        }
        if (early.some((l) => MP_FAILED.test(l))) {
          console.error('LEG 2 FAILED: the multiplayer join reported a failure. Console tail:');
          for (const line of consoleLines.slice(-60)) console.error(`  ${line}`);
          lastFailure = 'leg2: join failure marker';
        }
      });

      if (lastFailure) break;
      if (!mpHits) {
        console.error('LEG 2 FAILED: the multiplayer hub never reached its end marker. Console tail:');
        for (const line of consoleLines.slice(-60)) console.error(`  ${line}`);
        await dumpVisibleMenu();
        lastFailure = 'leg2: no MP-ready marker';
        break;
      }
      console.log(`[harness] leg2: multiplayer hub ready — ${(mpHits[mpHits.length - 1] ?? '').trim().slice(0, 120)}`);

      // The end marker fires after the fanfare; give the camera/first frames a beat.
      console.log('[harness] leg2: settling 6000 ms…');
      await wait(6000);
      assertNotReloaded();

      const before = await page.evaluate(STATE_PROBE);
      const gpu = await page.evaluate(GPU_PROBE);
      console.log(`[harness] WebGL: ${gpu.renderer ?? '(unknown)'} / ${gpu.vendor ?? '(unknown)'}`);
      console.log(`[harness] multiplayer: connected=${before.mp.connected} inGame=${before.mp.inGame} roomId=${before.mp.roomId ?? '(none)'} ping=${before.mp.pingMs ?? '?'}ms`);

      // ── The measurement window ────────────────────────────────────────────
      const loopSnapshots = [];
      const censusPromise = page.evaluate(RAF_CENSUS, sampleMs);
      const pollStart = Date.now();
      while (Date.now() - pollStart < sampleMs) {
        await wait(1000);
        assertNotReloaded();
        loopSnapshots.push(await page.evaluate(STATE_PROBE));
      }
      const census = await censusPromise;
      const after = await page.evaluate(STATE_PROBE);

      const rafSummary = summarizeFrameCensus(census.deltas, census.elapsed);
      const loopSplit = loopSplitSummary(loopSnapshots);

      const framesAdvanced = (before.loop?.frameIndex != null && after.loop?.frameIndex != null)
        ? after.loop.frameIndex - before.loop.frameIndex
        : null;
      const loopFps = framesAdvanced != null
        ? Number(((framesAdvanced / sampleMs) * 1000).toFixed(2))
        : null;

      result = {
        capturedAt: new Date().toISOString(),
        url,
        viewport: { width, height },
        headed,
        webgl: gpu,
        multiplayer: after.mp,
        appState: after.appState,
        engineDiagnostics: after.engineDiagnostics,
        frameCost: after.frameCost,
        gpuTimer: after.gpu,
        heapMb: after.heapMb,
        framesAdvanced,
        loopFps,
        rafCensus: rafSummary,
        loopSplit,
        pageErrors,
      };
    } catch (error) {
      if (error instanceof ReloadError) {
        console.log(`[harness] ${error.message} — restarting the route (attempt ${attempt}/${maxRouteAttempts})`);
        await openApp().catch(() => {});
        await wait(3000);
        continue;
      }
      // Transient failures (detached element, navigation race, context destroyed)
      // get one retry per attempt instead of aborting the whole run.
      const transient = /detached|navigation|context was destroyed|Target page|Timeout|waiting for selector/i.test(String(error?.message ?? error));
      if (transient && attempt < maxRouteAttempts) {
        console.log(`[harness] transient error on attempt ${attempt}/${maxRouteAttempts}: ${String(error?.message ?? error).slice(0, 160)}`);
        await openApp().catch(() => {});
        await wait(5000);
        continue;
      }
      throw error;
    }
  }

  if (!result) {
    console.error(`HARNESS GAVE UP (${lastFailure ?? 'unknown'}). Console tail:`);
    for (const line of consoleLines.slice(-50)) console.error(`  ${line}`);
    writeFileSync(path.join(artefactDir, 'hub-fps-console.log'), consoleLines.join('\n'));
    await context.close();
    process.exit(4);
  }

  const rafSummary = result.rafCensus;
  const loopSplit = result.loopSplit;

  console.log(`\n${LINE}`);
  console.log('RESULT — Aurelia Hub (persistent multiplayer room)');
  console.log(LINE);
  console.log(`loop fps        ${result.loopFps ?? '?'}`);
  console.log(`rAF census      ${rafSummary.rafFps} fps over ${rafSummary.frames} frames / ${rafSummary.windowSeconds}s`);
  console.log(`frame ms        avg ${rafSummary.avgFrameMs} | median ${rafSummary.medianFrameMs} | p95 ${rafSummary.p95FrameMs} | max ${rafSummary.maxFrameMs}`);
  console.log(`over-budget     >20ms: ${rafSummary.over20Ms}  >33ms: ${rafSummary.over33Ms}  >50ms: ${rafSummary.over50Ms}`);
  console.log(`loop split      update avg ${loopSplit.avgUpdateMs} ms (peak ${loopSplit.peakUpdateMs}) | render avg ${loopSplit.avgRenderMs} ms (peak ${loopSplit.peakRenderMs})`);
  const draw = result.engineDiagnostics;
  if (draw) {
    console.log(`draw calls      ${draw.drawCalls} (last frame, all passes) | entities ${draw.entityCount} | heap ${draw.memoryUsageMB} MB`);
  }
  if (result.gpuTimer?.supported) {
    console.log(`gpu frame time  avg ${result.gpuTimer.gpuMs} ms over ${result.gpuTimer.sampleCount} samples (recent window)`);
  }
  console.log(`multiplayer     connected=${result.multiplayer.connected} inGame=${result.multiplayer.inGame} ping=${result.multiplayer.pingMs ?? '?'}ms in=${result.multiplayer.packetsInPerSec ?? '?'}/s out=${result.multiplayer.packetsOutPerSec ?? '?'}/s`);
  console.log(`frame cost      wall avg ${result.frameCost?.frameWallAvgMs ?? '?'} ms | cpu avg ${result.frameCost?.cpuFrameAvgMs ?? '?'} ms`);

  writeFileSync(output, JSON.stringify(result, null, 2));
  console.log(`\nartefact       ${path.relative(projectRoot, output)}`);

  const errors = consoleLines.filter((l) => l.startsWith('[error]'));
  if (errors.length > 0) {
    console.log(`\nconsole errors (${errors.length}, first 12):`);
    for (const line of errors.slice(0, 12)) console.log(`  ${line}`);
  }
  if (pageErrors.length > 0) {
    console.log(`\npage errors (${pageErrors.length}):`);
    for (const line of pageErrors.slice(0, 12)) console.log(`  ${line}`);
  }

  writeFileSync(path.join(artefactDir, 'hub-fps-console.log'), consoleLines.join('\n'));

  await context.close();
}

main().catch((error) => {
  console.error(error);
  try {
    writeFileSync(path.join(artefactDir, 'hub-fps-console.log'), consoleLines.join('\n'));
  } catch { /* best effort */ }
  process.exit(1);
});
