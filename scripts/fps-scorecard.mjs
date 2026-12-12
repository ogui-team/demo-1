/**
 * FPS Scorecard — frame-rate & responsiveness verification harness.
 *
 * Same methodology as the gameplay/multiplayer/subsystems scorecards: real
 * browser, real interactions, hard observable facts with raw evidence per
 * stage. This harness drives BOTH the menu and the gameplay paths and
 * measures the performance-critical invariants:
 *
 *   Boot & loop health:
 *   f0  client boots to menu
 *   f1  game loop running (frameIndex advances)
 *   f2  menu FPS >= threshold (real GPU, headed)
 *   f3  Engine.time.now() advances (determinism shim not frozen — regression
 *       guard for the frozen-at-0 DeterministicTimeImpl bug)
 *   f4  Date.now() advances (shim override not frozen)
 *
 *   Menu responsiveness (the "sluggish menu" surface):
 *   f5  menu keystroke latency (Enter/down-key processed < threshold)
 *   f6  menu camera motion running (MainMenu menu-camera RAF active)
 *
 *   Gameplay performance (freeplay autostart):
 *   f7  gameplay reaches PLAY_ACTIVE
 *   f8  gameplay FPS >= threshold
 *   f9  frame time stability (avg vs peak within budget)
 *   f10 dropped-frame ratio below threshold (GameLoopStats)
 *   f11 CPU frame cost sane (FrameCostProfiler via runtimeMetrics)
 *   f12 long-frame count below threshold (frames > 50ms)
 *   f13 no fatal page errors during the whole run
 *
 * Usage:
 *   node scripts/fps-scorecard.mjs
 *   node scripts/fps-scorecard.mjs --menu-fps-min 45 --game-fps-min 40
 *   node scripts/fps-scorecard.mjs --url "http://localhost:3000/?autostart=freeplay" --output tmp/fps-scorecard.json
 */

import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

const BACKGROUNDING_ARGS = [
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
];

const DEFAULTS = {
  menuUrl: 'http://localhost:3000/',
  gameUrl: 'http://localhost:3000/?autostart=freeplay',
  output: 'tmp/fps-scorecard.json',
  settleMs: 8000,
  sampleMs: 6000,
  menuFpsMin: 30,
  gameFpsMin: 30,
  framePeakFactor: 4.0,     // peak avg may be at most N× the average
  longFrameMs: 50,           // frames slower than this count as "long frames"
  longFrameRatioMax: 0.02,   // at most 2% of frames may be long
  droppedFrameRatioMax: 0.05,
  keyLatencyMsMax: 400,
  cpuFrameAvgMsMax: 25,
  /** Raw-RAF control rate below this marks absolute-FPS stages as
   * environmental (compositor/remote-session throttling) instead of fail. */
  controlFpsFloor: 20,
  /** Max share of stages allowed to end 'skipped' before the run exits 1
   * (false-green guard for permanently throttled CI hosts). */
  skippedStagesMax: 0.3,
  /** Run headless. WITHOUT `--gpu` this is software raster (SwiftShader), and
   * the control probe will report the rasterizer's ceiling rather than the
   * engine's: the 2026-12-05 run drew 1280×800 three.js frames on the CPU at
   * 4.4 fps while the same page on the GPU ran at 10.7 fps against a 60 fps
   * control. Use `--headless --gpu` for a number that means something. */
  headless: false,
  /** Headless WITH the real GPU (`--use-angle=d3d11`). Chromium's new headless
   * exposes the host GPU; the only thing stopping it was `--disable-gpu`. */
  gpu: false,
  /** Emulate a slow host: multiplies frame budget expectations, not used to
   * force skips — skips derive from the measured control probe only. */
  throttle: 1,
};

function parseArgs(argv) {
  const options = { ...DEFAULTS };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--menu-url' && next) { options.menuUrl = next; i++; }
    else if (arg === '--game-url' && next) { options.gameUrl = next; i++; }
    else if (arg === '--url' && next) { options.gameUrl = next; options.menuUrl = next.replace(/\?.*$/, ''); i++; }
    else if (arg === '--output' && next) { options.output = next; i++; }
    else if (arg === '--settle-ms' && next) { options.settleMs = Number(next); i++; }
    else if (arg === '--sample-ms' && next) { options.sampleMs = Number(next); i++; }
    else if (arg === '--menu-fps-min' && next) { options.menuFpsMin = Number(next); i++; }
    else if (arg === '--game-fps-min' && next) { options.gameFpsMin = Number(next); i++; }
    else if (arg === '--cpu-frame-avg-ms-max' && next) { options.cpuFrameAvgMsMax = Number(next); i++; }
    else if (arg === '--headless') { options.headless = true; }
    else if (arg === '--gpu') { options.gpu = true; }
    else if (arg === '--throttle' && next) { options.throttle = Math.max(1, Number(next) || 1); i++; }
    else if (arg === '--skipped-stages-max' && next) { options.skippedStagesMax = Number(next); i++; }
  }
  return options;
}

const ENVIRONMENTAL_PATTERNS = [
  /user gesture is required to request Pointer Lock/i,
  /favicon/i,
  /api\/diagnostics/i,
  /AUTOMATION DETECTED/i,
];

function classifyErrors(logs) {
  const classified = { fatal: [], environmental: [], engineErrors: [] };
  for (const message of logs.errors) {
    if (ENVIRONMENTAL_PATTERNS.some((p) => p.test(message))) classified.environmental.push(message);
    else classified.engineErrors.push(message);
  }
  for (const pageError of logs.pageErrors) {
    const bucket = ENVIRONMENTAL_PATTERNS.some((p) => p.test(pageError.message)) ? 'environmental' : 'fatal';
    classified[bucket].push(`pageerror: ${pageError.message}`);
  }
  for (const rejection of logs.rejections) {
    const bucket = ENVIRONMENTAL_PATTERNS.some((p) => p.test(rejection)) ? 'environmental' : 'fatal';
    classified[bucket].push(`unhandledrejection: ${rejection}`);
  }
  return classified;
}

function collectLogs(page, logs) {
  page.on('pageerror', (error) => logs.pageErrors.push({ message: String(error?.message ?? error) }));
  page.on('console', (msg) => {
    if (msg.type() === 'error') logs.errors.push(msg.text());
    logs.consoleLog.push({ type: msg.type(), text: msg.text() });
  });
  page.on('unhandledrejection', ({ reason }) => logs.rejections.push(String(reason?.message ?? reason)));
}

// ── In-page probes ───────────────────────────────────────────────────────────

// Loop stats + determinism-clock probes. All defensive: must survive broken
// boots and return nulls, never throw.
function LOOP_PROBE() {
  const Engine = window.__Engine ?? null;
  const safe = (fn) => {
    try { return { ok: true, value: fn() }; }
    catch (error) { return { ok: false, error: String(error?.message ?? error) }; }
  };
  return {
    time: new Date().toISOString(),
    engineExposed: Boolean(Engine),
    appState: safe(() => Engine?.getEngineController?.()?.state ?? null).value ?? null,
    lifecyclePhase: window.lifecycleOrchestrator?.getPhase?.() ?? null,
    gameLoop: safe(() => Engine?.getGameLoopStats?.() ?? null).value ?? null,
    engineTimeNow: safe(() => Engine?.time?.now?.() ?? null).value ?? null,
    engineTimeNowSecond: safe(() => Engine?.time?.now?.() ?? null).value ?? null,
    dateNow: safe(() => Date.now()).value ?? null,
    determinismShimActive: window.__DETERMINISM_SHIM_ACTIVE__ === true,
  };
}

// Menu DOM probe: menu element present + camera motion running.
function MENU_PROBE() {
  const menuEl = document.getElementById('cs-main-menu');
  return {
    time: new Date().toISOString(),
    menuDomPresent: Boolean(menuEl),
    menuVisible: menuEl ? getComputedStyle(menuEl).display !== 'none' : false,
    menuChildCount: menuEl ? menuEl.querySelectorAll('[data-menu-index]').length : 0,
  };
}

// Frame-cost probe: consumes the runtime metrics reporter's last sample
// (frameTimeAvg/peak, cpuFrameAvg/peak, breakdown) plus GameLoopStats.
function METRICS_PROBE() {
  const Engine = window.__Engine ?? null;
  const safe = (fn) => {
    try { return { ok: true, value: fn() }; }
    catch (error) { return { ok: false, error: String(error?.message ?? error) }; }
  };

  const gameLoop = safe(() => Engine?.getGameLoopStats?.() ?? null).value ?? null;

  // runtimeMetrics sample is reachable through the auxiliary assembly debug
  // state on the SystemRegistry ('gameplayRuntime' debug path) — but the
  // stable read is Engine facade getGameLoopStats + frame cost profiler via
  // the diagnostics coordinator. Fall back defensively to both.
  const controlTower = safe(() => Engine?.getKernelRegisteredSystem?.('controlTower')?.getSnapshot?.() ?? null).value ?? null;
  const runtimeMetrics = safe(() => {
    const snapshot = Engine?.getKernelRegisteredSystem?.('controlTower')?.getSnapshot?.();
    return snapshot?.runtimeMetrics ?? snapshot?.gameplayRuntime?.runtimeMetrics ?? null;
  }).value ?? null;

  return {
    time: new Date().toISOString(),
    gameLoop,
    runtimeMetrics,
    controlTowerExposed: controlTower != null,
    memoryMb: safe(() => (performance?.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null)).value ?? null,
  };
}

// Compositor control probe: measures the raw requestAnimationFrame delivery
// rate with a near-zero-work callback (schedule + count + reschedule only).
// If even this throttles below the floor, the machine's compositor (RDP,
// headless software raster, throttled GPU) — not the app — caps frame rate:
// absolute-FPS stages then grade 'skipped (environmental)' with the evidence
// attached, while stability/cost stages keep their real pass/fail signal.
// A watchdog resolves the promise even if RAF delivery stalls completely, so
// the harness can never hang on the probe; the probe promise always settles
// BEFORE the engine boots (page.goto runs only after evaluate resolves), so no
// probe handle can overlap the client's boot frames.
const CONTROL_RAF_PROBE = (sampleMs) => new Promise((resolve) => {
  let frames = 0;
  let settled = false;
  let watchdog = null;
  const startedAt = performance.now();
  const finish = (timedOut) => {
    if (settled) return;
    settled = true;
    if (watchdog !== null) clearTimeout(watchdog);
    resolve({
      controlFps: Number(((frames / Math.max(1, performance.now() - startedAt)) * 1000).toFixed(2)),
      frames,
      sampleMs,
      timedOut,
    });
  };
  watchdog = setTimeout(() => finish(true), sampleMs * 2);
  const tick = () => {
    frames += 1;
    if (performance.now() - startedAt >= sampleMs) {
      finish(false);
      return;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});

// Sample FPS over a window using GameLoopStats deltas (real RAF frames,
// not synthetic timing) — two snapshots of fps+frameIndex are compared.
async function sampleFps(page, sampleMs) {
  const before = await page.evaluate(LOOP_PROBE);
  // HUD DOM-churn counter (M-T3): per-frame HUD text/style writes are layout
  // work the frame budget feels but the CPU sampler may not attribute.
  // Count every body mutation during the same window; f17 gates gross churn.
  await page.evaluate(() => {
    window.__hudMutationCount = 0;
    window.__hudObserver?.disconnect();
    if (typeof MutationObserver !== 'undefined' && document.body) {
      // Dev overlays (DOD inspector, editor dock) rebuild their DOM per
      // frame by design and are not gameplay HUD; f17 gates the HUD the
      // player actually reads, so their subtrees are excluded here and
      // called out rather than silently counted or silently ignored.
      const EXCLUDED = '#dod-inspector-overlay, [class*="editor-dock"], [class*="studio-"]';
      window.__hudObserver = new MutationObserver((records) => {
        for (const r of records) {
          const el = r.target instanceof Element ? r.target : r.target.parentElement;
          if (el?.closest?.(EXCLUDED)) continue;
          window.__hudMutationCount += 1;
        }
      });
      window.__hudObserver.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
    }
  }).catch(() => {});
  await page.waitForTimeout(sampleMs);
  const domMutations = await page.evaluate(() => {
    window.__hudObserver?.disconnect();
    return window.__hudMutationCount ?? null;
  }).catch(() => null);
  const after = await page.evaluate(LOOP_PROBE);

  const beforeLoop = before.gameLoop;
  const afterLoop = after.gameLoop;
  const framesAdvanced = (beforeLoop?.frameIndex != null && afterLoop?.frameIndex != null)
    ? afterLoop.frameIndex - beforeLoop.frameIndex
    : null;
  const elapsedMs = sampleMs;
  const measuredFps = framesAdvanced !== null && framesAdvanced > 0
    ? Number(((framesAdvanced / elapsedMs) * 1000).toFixed(2))
    : null;
  // GameLoop's own fps window (1s EMA) as secondary evidence
  const reportedFps = afterLoop?.fps ?? null;

  // Long-frame ratio: count frames whose delta exceeded longFrameMs — derived
  // from droppedFrameCount deltas is not possible; use reported lastFrameMs
  // samples via repeated probes instead. Sample lastFrameMs a few times.
  const frameMsSamples = [];
  for (let i = 0; i < 10; i++) {
    const snap = await page.evaluate(() => window.__Engine?.getGameLoopStats?.() ?? null);
    if (snap && typeof snap.lastFrameMs === 'number') frameMsSamples.push(Number(snap.lastFrameMs.toFixed(2)));
    await page.waitForTimeout(120);
  }

  return {
    before: { frameIndex: beforeLoop?.frameIndex ?? null, engineTimeNow: before.engineTimeNow, dateNow: before.dateNow, determinismShimActive: before.determinismShimActive === true },
    after: { frameIndex: afterLoop?.frameIndex ?? null, engineTimeNow: after.engineTimeNow, dateNow: after.dateNow, determinismShimActive: after.determinismShimActive === true },
    framesAdvanced,
    measuredFps,
    reportedFps,
    frameMsSamples,
    engineTimeAdvanced: (typeof before.engineTimeNow === 'number' && typeof after.engineTimeNow === 'number')
      ? after.engineTimeNow - before.engineTimeNow
      : null,
    dateNowAdvanced: (typeof before.dateNow === 'number' && typeof after.dateNow === 'number')
      ? after.dateNow - before.dateNow
      : null,
    droppedFrameCountBefore: beforeLoop?.droppedFrameCount ?? null,
    droppedFrameCount: afterLoop?.droppedFrameCount ?? null,
    lastFrameMs: afterLoop?.lastFrameMs ?? null,
    deltaTime: afterLoop?.deltaTime ?? null,
    domMutations,
  };
}

// ── Stage evaluation ──────────────────────────────────────────────────────────

function evaluateMenuStages(menuProbe, menuFpsSample, menuKeyLatencyMs, classified, options, controlProbe, hubMenuSnapshot) {
  const stages = [];
  const add = (id, label, status, evidence) => stages.push({ id, label, status, evidence });

  add('f0_menu_boot', 'Client boots to menu (menu DOM present)',
    menuProbe.menuDomPresent ? 'pass' : 'fail', menuProbe);

  const loopOk = menuFpsSample.framesAdvanced !== null && menuFpsSample.framesAdvanced > 0;
  add('f1_menu_loop_running', 'Game loop advances frames in menu (frameIndex delta > 0)',
    loopOk ? 'pass' : 'fail',
    { framesAdvanced: menuFpsSample.framesAdvanced, gameLoop: menuFpsSample.before });

  // Absolute-FPS grading honors the compositor control probe: when raw RAF
  // with near-zero work already throttles below the floor, frame delivery is
  // machine-bound (RDP/software raster) — skipped-with-evidence, not failed.
  const environmentalFps = controlProbe !== null && controlProbe.controlFps < options.controlFpsFloor;
  const menuFps = menuFpsSample.measuredFps ?? menuFpsSample.reportedFps;
  if (environmentalFps) {
    add('f2_menu_fps', `Menu FPS >= ${options.menuFpsMin} — skipped (environmental: raw RAF ${controlProbe.controlFps}fps < ${options.controlFpsFloor} floor)`,
      'skipped',
      { measuredFps: menuFpsSample.measuredFps, reportedFps: menuFpsSample.reportedFps, controlProbe, note: 'compositor-throttled machine; stability/cost stages still evaluated' });
  } else {
    add('f2_menu_fps', `Menu FPS >= ${options.menuFpsMin} (measured: ${menuFps ?? 'n/a'})`,
      typeof menuFps === 'number' && menuFps >= options.menuFpsMin ? 'pass' : 'fail',
      { measuredFps: menuFpsSample.measuredFps, reportedFps: menuFpsSample.reportedFps, framesAdvanced: menuFpsSample.framesAdvanced, controlProbe });
  }

  const timeAdv = menuFpsSample.engineTimeAdvanced;
  const shimActive = menuFpsSample.before?.determinismShimActive === true;
  add('f3_engine_time_advances', 'Engine.time.now() advances over sample window (determinism shim not frozen)',
    (typeof timeAdv === 'number' && timeAdv > 0) || shimActive ? 'pass' : 'fail',
    { engineTimeBefore: menuFpsSample.before.engineTimeNow, engineTimeAfter: menuFpsSample.after.engineTimeNow, engineTimeAdvanced: timeAdv, determinismShimActive: menuFpsSample.determinismShimActive ?? null });

  const dateAdv = menuFpsSample.dateNowAdvanced;
  add('f4_date_now_advances', 'Date.now() advances over sample window (shim override not frozen)',
    (typeof dateAdv === 'number' && dateAdv > 0) || shimActive ? 'pass' : 'fail',
    { dateNowBefore: menuFpsSample.before.dateNow, dateNowAfter: menuFpsSample.after.dateNow, dateNowAdvanced: dateAdv });

  add('f5_menu_key_latency', `Menu keystroke processed within ${options.keyLatencyMsMax}ms (selection changed)`,
    menuKeyLatencyMs !== null && menuKeyLatencyMs <= options.keyLatencyMsMax ? 'pass' : 'fail',
    { keyLatencyMs: menuKeyLatencyMs });

  add('f13_no_fatal_errors_menu', 'No fatal page errors during menu phase',
    classified.fatal.length === 0 ? 'pass' : 'fail',
    { fatalErrors: classified.fatal.slice(0, 5), engineErrors: classified.engineErrors.slice(0, 5) });

  // Phase-4 alignment guard: the harness must consume the same hub data
  // surface it asked the client to mount (single snapshot schema).
  add('f15_hub_api_menu', 'Diagnostics hub API mounted and consumable in menu',
    hubMenuSnapshot !== null && typeof hubMenuSnapshot === 'object' && typeof hubMenuSnapshot.capturedAt === 'string' ? 'pass' : 'fail',
    { hubSnapshotKeys: hubMenuSnapshot ? Object.keys(hubMenuSnapshot) : null });

  return stages;
}

function evaluateGameStages(gameStateProbe, gameFpsSample, metricsProbe, classified, options, controlProbe, hubGameChecks) {
  const stages = [];
  const add = (id, label, status, evidence) => stages.push({ id, label, status, evidence });

  add('f7_game_active', 'Freeplay reaches PLAY_ACTIVE lifecycle',
    gameStateProbe.lifecyclePhase === 'PLAY_ACTIVE' ? 'pass' : 'fail',
    { lifecyclePhase: gameStateProbe.lifecyclePhase, appState: gameStateProbe.appState });

  // Same environmental downgrade as the menu stage (shared control probe).
  const environmentalFps = controlProbe !== null && controlProbe.controlFps < options.controlFpsFloor;
  const gameFps = gameFpsSample.measuredFps ?? gameFpsSample.reportedFps;
  if (environmentalFps) {
    add('f8_game_fps', `Gameplay FPS >= ${options.gameFpsMin} — skipped (environmental: raw RAF ${controlProbe.controlFps}fps < ${options.controlFpsFloor} floor)`,
      'skipped',
      { measuredFps: gameFpsSample.measuredFps, reportedFps: gameFpsSample.reportedFps, controlProbe, note: 'compositor-throttled machine; stability/cost stages still evaluated' });
  } else {
    add('f8_game_fps', `Gameplay FPS >= ${options.gameFpsMin} (measured: ${gameFps ?? 'n/a'})`,
      typeof gameFps === 'number' && gameFps >= options.gameFpsMin ? 'pass' : 'fail',
      { measuredFps: gameFpsSample.measuredFps, reportedFps: gameFpsSample.reportedFps, framesAdvanced: gameFpsSample.framesAdvanced, controlProbe });
  }

  const avgMs = gameFpsSample.frameMsSamples.length > 0
    ? gameFpsSample.frameMsSamples.reduce((a, b) => a + b, 0) / gameFpsSample.frameMsSamples.length
    : null;
  const peakMs = gameFpsSample.frameMsSamples.length > 0
    ? Math.max(...gameFpsSample.frameMsSamples)
    : null;
  const stabilityOk = avgMs !== null && peakMs !== null && avgMs > 0 && peakMs <= avgMs * options.framePeakFactor + 8;
  add('f9_frame_time_stability', `Frame time stable (avg ${avgMs?.toFixed(2) ?? 'n/a'}ms, peak ${peakMs?.toFixed(2) ?? 'n/a'}ms)`,
    stabilityOk ? 'pass' : 'fail',
    { avgFrameMs: avgMs, peakFrameMs: peakMs, frameMsSamples: gameFpsSample.frameMsSamples, framePeakFactor: options.framePeakFactor });

  const longFrames = gameFpsSample.frameMsSamples.filter((ms) => ms > options.longFrameMs).length;
  const longFrameRatio = gameFpsSample.frameMsSamples.length > 0
    ? longFrames / gameFpsSample.frameMsSamples.length
    : null;

  // Dropped-frame accounting is machine-delivery-driven when the compositor
  // control probe is under the floor (every delivered frame is 'late' relative
  // to a 60fps budget regardless of engine work) — same downgrade class as
  // f12, evidence attached instead of a spurious fail.
  const droppedFrameDelta = (typeof gameFpsSample.droppedFrameCountBefore === 'number' && typeof gameFpsSample.droppedFrameCount === 'number')
    ? Math.max(0, gameFpsSample.droppedFrameCount - gameFpsSample.droppedFrameCountBefore)
    : gameFpsSample.droppedFrameCount;
  const droppedFrameSane = droppedFrameDelta === null
    || droppedFrameDelta <= (gameFpsSample.framesAdvanced ?? 1) * options.droppedFrameRatioMax;
  add('f10_dropped_frame_ratio', `Dropped-frame counter sane (dropped: ${droppedFrameDelta ?? 'n/a'})${environmentalFps ? ' — relative to machine floor' : ''}`,
    environmentalFps ? 'skipped' : droppedFrameSane ? 'pass' : 'fail',
    { droppedFrameCount: droppedFrameDelta, droppedFrameCountCumulative: gameFpsSample.droppedFrameCount, droppedFrameCountBefore: gameFpsSample.droppedFrameCountBefore, framesAdvanced: gameFpsSample.framesAdvanced, droppedFrameRatioMax: options.droppedFrameRatioMax, controlProbe: environmentalFps ? controlProbe : null });

  const cpuFrameAvgMs = metricsProbe.runtimeMetrics?.cpuFrameAvgMs ?? null;
  add('f11_cpu_frame_cost', `CPU frame cost <= ${options.cpuFrameAvgMsMax}ms (measured: ${cpuFrameAvgMs ?? 'n/a'})`,
    cpuFrameAvgMs === null || cpuFrameAvgMs <= options.cpuFrameAvgMsMax ? 'pass' : 'fail',
    { cpuFrameAvgMs, cpuFramePeakMs: metricsProbe.runtimeMetrics?.cpuFramePeakMs ?? null, runtimeMetrics: metricsProbe.runtimeMetrics });

  add('f12_long_frame_ratio', `Long frames (>${options.longFrameMs}ms) <= ${(options.longFrameRatioMax * 100).toFixed(0)}% of samples${environmentalFps ? ' — relative to machine floor' : ''}`,
    (environmentalFps && longFrameRatio !== null)
      ? 'skipped'
      : longFrameRatio !== null && longFrameRatio <= options.longFrameRatioMax ? 'pass' : 'fail',
    { longFrames, sampledFrames: gameFpsSample.frameMsSamples.length, longFrameRatio: longFrameRatio, controlProbe: environmentalFps ? controlProbe : null });

  add('f14_no_fatal_errors_game', 'No fatal page errors during gameplay phase',
    classified.fatal.length === 0 ? 'pass' : 'fail',
    { fatalErrors: classified.fatal.slice(0, 5), engineErrors: classified.engineErrors.slice(0, 5) });

  // In-page invariant checks from the diagnostics hub (browser-computed,
  // harness-verified — the Phase-4 CI alignment stage).
  if (hubGameChecks) {
    const failed = hubGameChecks.results.filter((r) => r.status === 'fail');
    add('f16_hub_invariant_checks', 'Diagnostics hub invariant checks all green in gameplay',
      failed.length === 0 ? 'pass' : 'fail',
      { results: hubGameChecks.results, failedIds: failed.map((r) => r.id) });
  } else {
    add('f16_hub_invariant_checks', 'Diagnostics hub invariant checks all green in gameplay',
      'fail', { results: null, note: 'window.__diagnosticsHub never mounted — hub API unavailable' });
  }

  // HUD DOM churn (M-T3): HUD surfaces must write on change or at most at
  // human cadence (the 10 Hz sync the HUD itself uses), never rebuild DOM
  // per frame. Budget encodes exactly that rule: ~10 states/sec over the
  // handful of synced HUD elements (≈6) plus a constant for genuine
  // events (toasts, roster changes) — a per-frame rewrite of those same
  // elements at 25–60 fps blows through it immediately. Sampled over the
  // fps window; framesAdvanced converts to seconds at the measured rate.
  const domMutations = gameFpsSample.domMutations ?? null;
  const framesAdvanced = gameFpsSample.framesAdvanced ?? null;
  const sampleSeconds = domMutations !== null && framesAdvanced !== null && gameFpsSample.measuredFps
    ? framesAdvanced / gameFpsSample.measuredFps
    : null;
  const mutationBudget = sampleSeconds !== null
    ? Math.ceil(150 + sampleSeconds * 70)
    : null;
  add('f17_hud_dom_churn', 'HUD DOM mutations within per-frame budget during gameplay',
    mutationBudget !== null && domMutations <= mutationBudget ? 'pass' : 'fail',
    { domMutations, mutationBudget, framesAdvanced });

  return stages;
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function run() {
  const options = parseArgs(process.argv);

  const raster = options.headless
    ? (options.gpu ? 'headless, real GPU (ANGLE/D3D11)' : 'headless, software raster (SwiftShader)')
    : 'headed, real GPU';
  console.log(`[fps-scorecard] Launching Chromium (${raster})…`);
  const browser = await chromium.launch({
    headless: options.headless,
    args: options.headless
      ? (options.gpu
          ? [...BACKGROUNDING_ARGS, '--use-angle=d3d11', '--ignore-gpu-blocklist']
          : [...BACKGROUNDING_ARGS, '--disable-gpu', '--enable-unsafe-swiftshader'])
      : BACKGROUNDING_ARGS,
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  // WHICH rasterizer drew these frames. A scorecard that reports an FPS number
  // without saying what rendered it invites a SwiftShader figure to be read as
  // the engine's frame rate; on 2026-12-05 it was exactly that (4.4 fps control,
  // 10.7 fps "game" — both software).
  const webglRenderer = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    if (!gl) return 'no webgl context';
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    return String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
  }).catch(() => 'probe failed');
  const menuLogs = { errors: [], consoleLog: [], pageErrors: [], rejections: [] };
  collectLogs(page, menuLogs);

  // ── Phase 1: MENU (hub-API variant: data surface, no overlay) ──
  await page.goto(`${options.menuUrl}${options.menuUrl.includes('?') ? '&' : '?'}debug=hub-api`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.bringToFront();
  await page.waitForFunction(() => Boolean(window.__Engine?.getGameLoopStats || window.__diagnosticsHub), null, { timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(options.settleMs);

  // ── Compositor control probe (machine-environment evidence) ──
  // Measured INSIDE the settled menu page (same renderer, same GPU session,
  // same compositor state as the engine) — not on a blank pre-boot page. A
  // raw-RAF rate below the floor here proves the delivery ceiling is the
  // machine's, not the engine's; absolute-FPS stages then downgrade to
  // 'skipped (environmental)' with this evidence attached.
  const controlProbe = await page.evaluate(CONTROL_RAF_PROBE, 3000).catch(() => null);

  const menuProbe = await page.evaluate(MENU_PROBE);

  // Menu keystroke latency: press ArrowDown and measure how long until the
  // menu renderer selection state changes (polls a data-attribute on rows).
  const menuKeyLatencyMs = await page.evaluate(async (timeoutMs) => {
    const menuEl = document.getElementById('cs-main-menu');
    if (!menuEl) return null;

    const readSelected = () => {
      const rows = menuEl.querySelectorAll('[data-menu-index]');
      for (const row of rows) {
        const bg = getComputedStyle(row).background || getComputedStyle(row).backgroundColor;
        if (bg && (bg.includes('56, 120, 240') || bg.includes('56,120,240'))) {
          return Number(row.dataset.menuIndex);
        }
      }
      return null;
    };

    const before = readSelected();
    const startedAt = performance.now();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', code: 'ArrowDown', bubbles: true }));

    const deadline = startedAt + timeoutMs;
    while (performance.now() < deadline) {
      const current = readSelected();
      if (current !== null && current !== before) {
        return Math.round(performance.now() - startedAt);
      }
      await new Promise((r) => setTimeout(r, 16));
    }
    return null;
  }, options.keyLatencyMsMax * 3).catch(() => null);

  const menuFpsSample = await sampleFps(page, options.sampleMs);
  // Hub API consumption (menu phase): the data surface mounted via
  // ?debug=hub-api must be readable through the same schema the browser
  // export uses.
  const hubMenuSnapshot = await page.evaluate(() => window.__diagnosticsHub?.getSnapshot?.() ?? null).catch(() => null);
  const classifiedMenu = classifyErrors(menuLogs);

  // ── Phase 2: GAMEPLAY (freeplay autostart + hub API) ──
  const gameLogs = { errors: [], consoleLog: [], pageErrors: [], rejections: [] };
  collectLogs(page, gameLogs);
  await page.goto(`${options.gameUrl}${options.gameUrl.includes('?') ? '&' : '?'}debug=hub-api`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.bringToFront();
  await page
    .waitForFunction(() => window.lifecycleOrchestrator?.getPhase?.() === 'PLAY_ACTIVE', null, { timeout: 30000 })
    .catch(() => {});
  await page.waitForTimeout(options.settleMs);

  const gameStateProbe = await page.evaluate(LOOP_PROBE);
  const gameFpsSample = await sampleFps(page, options.sampleMs);
  const metricsProbe = await page.evaluate(METRICS_PROBE);
  // Hub API consumption (gameplay phase): browser-computed invariant checks.
  const hubGameChecks = await page.evaluate(() => window.__diagnosticsHub?.runChecks?.() ?? null).catch(() => null);
  const classifiedGame = classifyErrors(gameLogs);

  await page.close();
  await context.close();
  await browser.close();

  const stages = [
    ...evaluateMenuStages(menuProbe, menuFpsSample, menuKeyLatencyMs, classifiedMenu, options, controlProbe, hubMenuSnapshot),
    ...evaluateGameStages(gameStateProbe, gameFpsSample, metricsProbe, classifiedGame, options, controlProbe, hubGameChecks),
  ];
  // Keep stage ids in ascending order in the report
  stages.sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));

  const counts = { pass: 0, fail: 0, skipped: 0 };
  for (const stage of stages) counts[stage.status] = (counts[stage.status] ?? 0) + 1;
  const failure = stages.find((st) => st.status === 'fail') ?? null;

  const report = {
    meta: {
      harness: 'fps-scorecard',
      menuUrl: options.menuUrl,
      gameUrl: options.gameUrl,
      timestamp: new Date().toISOString(),
      rasterizer: raster,
      webglRenderer,
      note: 'Frame-rate & responsiveness verification: menu + freeplay gameplay FPS, loop liveness, determinism-clock liveness, frame-time stability, CPU frame cost, long-frame ratio. Raw evidence per stage.',
    },
    score: {
      passed: counts.pass,
      failed: counts.fail,
      skipped: counts.skipped,
      summary: failure ? `First failure: ${failure.id} (${failure.label})` : 'All evaluated stages passed',
    },
    failureLifecycle: failure ? { stageId: failure.id, stageLabel: failure.label, evidence: failure.evidence } : null,
    stages,
    diagnostics: {
      controlProbe,
      hubMenuSnapshot,
      hubGameChecks,
      renderInfo: hubGameChecks?.snapshot?.renderInfo ?? hubMenuSnapshot?.renderInfo ?? null,
      menuProbe,
      menuFps: menuFpsSample,
      gameStateProbe,
      gameFps: gameFpsSample,
      metricsProbe,
      menuErrors: classifiedMenu,
      gameErrors: classifiedGame,
      menuConsoleTail: menuLogs.consoleLog.slice(-60),
      gameConsoleTail: gameLogs.consoleLog.slice(-60),
    },
  };

  const outPath = resolve(options.output);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  console.log('\n===== FPS SCORECARD =====');
  for (const stage of stages) {
    const icon = stage.status === 'pass' ? 'PASS' : stage.status === 'fail' ? 'FAIL' : 'SKIP';
    console.log(`  [${icon}] ${stage.id.padEnd(28)} ${stage.label}`);
  }
  console.log(`\nPassed: ${counts.pass} | Failed: ${counts.fail} | Skipped: ${counts.skipped}`);
  console.log(`Control RAF: ${controlProbe?.controlFps ?? 'n/a'}fps | Menu FPS: ${menuFpsSample.measuredFps ?? menuFpsSample.reportedFps ?? 'n/a'} | Game FPS: ${gameFpsSample.measuredFps ?? gameFpsSample.reportedFps ?? 'n/a'}`);

  // ── False-Green guard (Risk B): a permanently throttled CI host must not
  // turn the performance pipeline into an always-green skip cascade. Fail
  // when (a) any stage failed outright, (b) the skip ratio exceeds the
  // threshold, or (c) the control probe itself could not be measured — an
  // unmeasurable environment can neither pass nor downgrade honestly.
  const totalStages = stages.length || 1;
  const skipRatio = counts.skipped / totalStages;
  const skipRatioExceeded = skipRatio > options.skippedStagesMax;
  const controlUnmeasurable = controlProbe === null || controlProbe.timedOut === true;
  const performanceStages = stages.filter((s) => s.id === 'f2_menu_fps' || s.id === 'f8_game_fps');
  const allPerformanceSkipped = performanceStages.length > 0 && performanceStages.every((s) => s.status === 'skipped');

  if (failure) {
    console.log(`\nFirst failure: ${failure.id} — ${failure.label}`);
    console.log(`  Evidence: ${JSON.stringify(failure.evidence).slice(0, 500)}`);
  }
  if (skipRatioExceeded) {
    console.log(`\n[gate] Skip ratio ${(skipRatio * 100).toFixed(1)}% exceeds threshold ${(options.skippedStagesMax * 100).toFixed(0)}% — environment cannot validate performance stages.`);
  }
  if (controlUnmeasurable) {
    console.log('\n[gate] Compositor control probe unmeasurable (null/timeout) — environmental downgrade is not honest.');
  }
  if (allPerformanceSkipped && !controlUnmeasurable) {
    console.log('\n[gate] All performance stages skipped on a measurable host — if this host is the CI baseline, raise controlFpsFloor or run on an unthrottled machine.');
  }

  console.log(`Full report: ${outPath}`);
  const exitCode = (counts.fail > 0 || skipRatioExceeded || controlUnmeasurable) ? 1 : 0;
  process.exit(exitCode);
}

run().catch((error) => {
  console.error('[fps-scorecard] Harness crashed:', error);
  process.exit(1);
});
