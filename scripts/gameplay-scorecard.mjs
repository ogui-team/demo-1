/**
 * Gameplay Scorecard — zero-baseline diagnostic harness (Phase 1: measurement only).
 *
 * Boots the real client in headless Chromium against the webpack dev server,
 * drives the singleplayer `?autostart=freeplay` path, and records WHEN the boot
 * lifecycle breaks: Fatal crash → Canvas mount → Kernel boot → Runtime bootstrap
 * → Tick processing → Scene streaming → Player spawn → PLAY_ACTIVE → Input
 * ingestion → Movement → Camera look → GameMode active.
 *
 * Principles:
 *  - NO opaque score compression: every stage carries raw traces (console
 *    errors with fatal/environmental classification, unhandled rejections,
 *    WebGL context state, lifecycle phase, frameIndex, update vs render ms,
 *    input counters, player position from the deterministic transform).
 *  - Read-only instrumentation: this file never patches the render loop, the
 *    tick, or any runtime state. It only observes window-level engine globals.
 *  - Movement is measured on the entity transform (Entity.getPosition), NOT on
 *    camera/render state, so fixes that merely animate the camera cannot pass.
 *  - Player-realistic input: the harness clicks the canvas first (real users
 *    must click to focus + pointer-lock), then holds W and drag-looks. Known
 *    headless artifacts (pointer-lock user-gesture rejection, dev-server 404s
 *    for /api/diagnostics) are classified environmental, not fatal.
 *
 * Usage:
 *   node scripts/gameplay-scorecard.mjs
 *   node scripts/gameplay-scorecard.mjs --url "http://localhost:3000/?autostart=horde"
 *   node scripts/gameplay-scorecard.mjs --output tmp/scorecard-horde.json
 */

import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

// Backgrounding protections for both modes; GPU/compositor flags only for headless
// (software raster), because --disable-gpu + blocking compositor stages throttle
// presents to ~0.5 fps even in a headed window.
const BACKGROUNDING_ARGS = [
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
];
const HEADLESS_ARGS = [
  '--disable-gpu',
  '--run-all-compositor-stages-before-draw',
  '--enable-unsafe-swiftshader',
];

const DEFAULTS = {
  url: 'http://localhost:3000/?autostart=freeplay',
  output: 'tmp/gameplay-scorecard.json',
  lifecycleTimeoutMs: 25000,
  postBootSettleMs: 4000,
  movementProbeMs: 4000,
  consoleTail: 100,
  movementThreshold: 0.15,
  lookThresholdDeg: 2,
  headless: false,
};

function parseArgs(argv) {
  const options = { ...DEFAULTS };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--url' && next) { options.url = next; i++; }
    else if (arg === '--mode' && next) { options.url = `http://localhost:3000/?autostart=${encodeURIComponent(next)}`; i++; }
    else if (arg === '--output' && next) { options.output = next; i++; }
    else if (arg === '--lifecycle-timeout-ms' && next) { options.lifecycleTimeoutMs = Number(next); i++; }
    else if (arg === '--settle-ms' && next) { options.postBootSettleMs = Number(next); i++; }
    else if (arg === '--movement-probe-ms' && next) { options.movementProbeMs = Number(next); i++; }
    else if (arg === '--console-tail' && next) { options.consoleTail = Number(next); i++; }
    else if (arg === '--headless') { options.headless = true; }
    else if (arg === '--headed') { options.headless = false; }
  }
  return options;
}

/** Environmental (headless/dev-server) error patterns — not engine defects. */
const ENVIRONMENTAL_PATTERNS = [
  /user gesture is required to request Pointer Lock/i,
  /favicon/i,
  /api\/diagnostics/i,
];

/**
 * FATAL = boot- or loop-killing failures only:
 *  - uncaught exceptions (pageerror)
 *  - unhandled rejections
 *  - dev-server 500/Network failures on client code
 * console.error entries are genuine engine defects but are recorded as
 * engineError evidence — they do NOT gate later lifecycle stages (a component
 * logging an error mid-boot must not mask what the rest of the pipeline did).
 */
function isFatalPageLevel(message) {
  if (ENVIRONMENTAL_PATTERNS.some((p) => p.test(message))) return false;
  if (/Failed to load resource/i.test(message)) return false;
  return true;
}

function classifyErrors(logs) {
  const classified = { fatal: [], environmental: [], resourceLoad: [], engineErrors: [] };
  for (const message of logs.errors) {
    if (ENVIRONMENTAL_PATTERNS.some((p) => p.test(message))) classified.environmental.push(message);
    else if (/Failed to load resource/i.test(message)) classified.resourceLoad.push(message);
    else classified.engineErrors.push(message);
  }
  for (const pageError of logs.pageErrors) {
    const bucket = isFatalPageLevel(pageError.message) ? 'fatal' : 'environmental';
    classified[bucket].push(`pageerror: ${pageError.message}`);
  }
  for (const rejection of logs.rejections) {
    const bucket = isFatalPageLevel(rejection) ? 'fatal' : 'environmental';
    classified[bucket].push(`unhandledrejection: ${rejection}`);
  }
  return classified;
}

// ─────────────────────────────────────────────────────────────────────────────
// In-page probes. All engine access is defensive — every probe must survive a
// broken boot and report nulls instead of throwing, so the harness can localize
// the failure stage instead of crashing on it.
// ─────────────────────────────────────────────────────────────────────────────

const PROBE_A = () => {
  const w = window;
  const Engine = w.__Engine ?? null;
  const safe = (fn) => {
    try { return { ok: true, value: fn() }; }
    catch (error) { return { ok: false, error: String(error?.message ?? error) }; }
  };

  const glCanvas = document.querySelector('canvas[data-engine-canvas="true"]') ?? document.getElementById('canvas');
  let webgl = null;
  if (glCanvas instanceof HTMLCanvasElement) {
    const gl = glCanvas.getContext('webgl2') ?? glCanvas.getContext('webgl');
    if (gl) {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      webgl = {
        contextAlive: true,
        contextLost: gl.isContextLost(),
        vendor: String(dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR)),
        renderer: String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)),
      };
    } else {
      webgl = { contextAlive: false, contextLost: null, vendor: null, renderer: null };
    }
  }

  const playController = Engine?.getPlayController?.() ?? null;
  const entityManager = Engine?.getEntityManager?.() ?? null;
  const engineController = Engine?.getEngineController?.() ?? null;
  const inputRouter = Engine?.getInputRouter?.() ?? null;

  const localPlayer = (() => {
    try {
      const entities = entityManager?.getEntities?.() ?? [];
      return entities.find((e) => e.hasComponent?.('PlayerComponent'))
        ?? entities.find((e) => e.hasComponent?.('localPlayer'))
        ?? entities.find((e) => e.hasComponent?.('dodPlayerAvatar') && String(e.type ?? '').toLowerCase().includes('local'))
        ?? null;
    } catch { return null; }
  })();

  const bootloaderModal = document.querySelector('#bootloader-ui');
  const modalVisible = bootloaderModal
    ? bootloaderModal.textContent.includes('Failed to Load')
      && bootloaderModal.getClientRects().length > 0
    : false;

  return {
    time: new Date().toISOString(),
    engineExposed: Boolean(Engine),
    webgl,
    canvasInfo: glCanvas instanceof HTMLCanvasElement
      ? { exists: true, connected: glCanvas.isConnected, width: glCanvas.width, height: glCanvas.height, focused: document.activeElement === glCanvas }
      : { exists: false },
    bootMetrics: w.__boot_metrics ?? null,
    bootstrapStateExists: Boolean(w.__bootstrapState),
    runtimeSystemsRegistered: w.__engineRuntimeSystemsRegistered === true,
    lifecyclePhase: w.lifecycleOrchestrator?.getPhase?.() ?? null,
    appState: engineController?.state ?? null,
    runtimeMode: engineController?.getRuntimeMode?.() ?? null,
    controllerGameMode: engineController?.getGameMode?.() ?? null,
    gameModeState: safe(() => Engine?.getStateManagerInstance?.()?.getRaw?.('game.mode') ?? null),
    hudModeState: safe(() => Engine?.getStateManagerInstance?.()?.getRaw?.('ui.hud.mode') ?? null),
    stateHydrated: safe(() => Engine?.getStateManagerInstance?.()?.isHydrated ?? null),
    bootloaderCrashModalVisible: modalVisible,
    playController: playController
      ? { exists: true, diagnostics: safe(() => playController.getDiagnostics?.() ?? null) }
      : { exists: false },
    inputRouter: inputRouter
      ? {
          exists: true,
          diagnostics: safe(() => inputRouter.getDiagnostics?.() ?? null),
        }
      : { exists: false },
    gameLoop: safe(() => Engine?.getGameLoopStats?.() ?? null),
    entityCount: safe(() => entityManager?.getEntities?.().length ?? null),
    localPlayerEntity: localPlayer
      ? { exists: true, id: localPlayer.id ?? null, type: localPlayer.type ?? null, position: safe(() => localPlayer.getPosition?.() ?? null) }
      : { exists: false },
    sceneInfo: safe(() => {
      const scene = Engine?.getEngineScene?.();
      return scene ? { exists: true, children: scene.children.length } : { exists: false };
    }),
    visibilityState: document.visibilityState,
    hasFocus: document.hasFocus(),
  };
};

const PROBE_B = () => {
  const w = window;
  const Engine = w.__Engine ?? null;
  const safe = (fn) => {
    try { return { ok: true, value: fn() }; }
    catch (error) { return { ok: false, error: String(error?.message ?? error) }; }
  };
  const entityManager = Engine?.getEntityManager?.() ?? null;
  let localPlayer = null;
  try {
    const entities = entityManager?.getEntities?.() ?? [];
    localPlayer = entities.find((e) => e.hasComponent?.('PlayerComponent'))
      ?? entities.find((e) => e.hasComponent?.('localPlayer'))
      ?? entities.find((e) => e.hasComponent?.('dodPlayerAvatar') && String(e.type ?? '').toLowerCase().includes('local'))
      ?? null;
  } catch { localPlayer = null; }
  const playController = Engine?.getPlayController?.() ?? null;
  const inputRouter = Engine?.getInputRouter?.() ?? null;
  return {
    time: new Date().toISOString(),
    lifecyclePhase: w.lifecycleOrchestrator?.getPhase?.() ?? null,
    gameLoop: safe(() => Engine?.getGameLoopStats?.() ?? null),
    localPlayerPosition: localPlayer ? safe(() => localPlayer.getPosition?.() ?? null) : null,
    localPlayerExists: Boolean(localPlayer),
    playControllerExists: Boolean(playController),
    playControllerDiagnostics: playController ? safe(() => playController.getDiagnostics?.() ?? null) : null,
    inputRouterExists: Boolean(inputRouter),
    inputRouterDiagnostics: inputRouter ? safe(() => inputRouter.getDiagnostics?.() ?? null) : null,
    cameraPosition: safe(() => {
      const cam = Engine?.getEngineCamera?.();
      return cam ? { x: cam.position.x, y: cam.position.y, z: cam.position.z } : null;
    }),
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// Stage evaluation: ordered by boot lifecycle; first failing stage localizes
// the break. Stages after a FATAL crash are "skipped" (not failed) so the
// report pinpoints exactly where boot died.
// ─────────────────────────────────────────────────────────────────────────────

function evaluateStages(probeA, probeB, classified, options) {
  const stages = [];
  const add = (id, label, status, evidence) => stages.push({ id, label, status, evidence });

  const fatal = classified.fatal;
  const bootDead = fatal.length > 0 || probeA.bootloaderCrashModalVisible === true;

  add('s0_fatal_crash', 'Boot: no fatal crash (uncaught exception / crash modal)', bootDead ? 'fail' : 'pass', {
    fatalErrorCount: fatal.length,
    fatalErrors: fatal.slice(0, 10),
    engineErrorCount: classified.engineErrors.length,
    engineErrors: classified.engineErrors.slice(0, 10),
    environmentalErrorCount: classified.environmental.length,
    environmentalErrors: classified.environmental.slice(0, 10),
    resourceLoadErrorCount: classified.resourceLoad.length,
    bootloaderCrashModalVisible: probeA.bootloaderCrashModalVisible,
    note: 'engineErrors = console.error entries from engine code (recorded, non-gating). Environmental = known headless artifacts. Only page-level crashes gate later stages.',
  });

  const s = (status) => (bootDead ? 'skipped' : status);
  const skipNote = 'skipped: fatal crash occurred before this stage could be validated';

  // Stage 1: Canvas + WebGL context.
  const ctx = probeA.webgl;
  add('s1_canvas_webgl', 'Canvas mounted + WebGL context alive',
    s(ctx?.contextAlive && !ctx?.contextLost ? 'pass' : 'fail'),
    bootDead ? { note: skipNote } : { canvas: probeA.canvasInfo, webgl: ctx });

  // Stage 2: Kernel boot metrics.
  const bm = probeA.bootMetrics ?? [];
  add('s2_kernel_boot', 'Kernel init completed (kernel_init_end metric)',
    s(bm.some((m) => m.key === 'kernel_init_end') ? 'pass' : 'fail'),
    bootDead ? { note: skipNote } : { bootMetrics: bm });

  // Stage 3: Runtime bootstrap.
  add('s3_runtime_bootstrap', 'Extended runtime bootstrap completed (__bootstrapState exposed)',
    s(bm.some((m) => m.key === 'extended_init_end') && probeA.bootstrapStateExists ? 'pass' : 'fail'),
    bootDead ? { note: skipNote } : {
      extendedInitEnd: bm.some((m) => m.key === 'extended_init_end'),
      bootstrapStateExposed: probeA.bootstrapStateExists,
      runtimeSystemsRegistered: probeA.runtimeSystemsRegistered,
    });

  // Stage 4: Tick processing — frameIndex advances AND update executes.
  const glA = probeA.gameLoop?.value ?? null;
  const glB = probeB?.gameLoop?.value ?? null;
  const framesAdvanced = glA && glB ? glB.frameIndex - glA.frameIndex > 0 : false;
  const updateRunning = glA ? glA.lastUpdateMs !== null && glA.lastUpdateMs >= 0 : false;
  const fpsB = glB?.fps ?? null;
  add('s4_tick_processing', 'Game loop ticking (frameIndex advances, update executes)',
    s(framesAdvanced && updateRunning ? 'pass' : 'fail'),
    bootDead ? { note: skipNote } : {
      before: glA,
      after: glB,
      framesAdvanced,
      updateRunning,
      fpsNote: fpsB !== null && fpsB < 2
        ? `DEGRADED: ${fpsB} fps in SwiftShader headless — frame-driven systems (streaming, physics) run slow; not a stage failure but movement thresholds may need longer probes.`
        : null,
    });

  // Stage 5: Scene/map populated.
  const sceneChildren = probeA.sceneInfo?.value?.children ?? null;
  const entityCount = probeA.entityCount?.value ?? null;
  add('s5_scene_populated', 'Map/streaming populated the scene (entities > 0)',
    s((sceneChildren ?? 0) > 0 && (entityCount ?? 0) > 0 ? 'pass' : 'fail'),
    bootDead ? { note: skipNote } : { sceneChildren, entityCount });

  // Stage 6: Local player spawned.
  add('s6_player_spawned', 'Local player entity exists (PlayerComponent/localPlayer)',
    s(probeA.localPlayerEntity?.exists ? 'pass' : 'fail'),
    bootDead ? { note: skipNote } : { localPlayerEntity: probeA.localPlayerEntity });

  // Stage 7: PLAY_ACTIVE.
  const phaseA = probeA.lifecyclePhase;
  const phaseB = probeB?.lifecyclePhase ?? null;
  const phaseReached = phaseA === 'PLAY_ACTIVE' || phaseB === 'PLAY_ACTIVE';
  add('s7_lifecycle_play_active', 'LifecycleOrchestrator reached PLAY_ACTIVE (input unblocked)',
    s(phaseReached ? 'pass' : 'fail'),
    bootDead ? { note: skipNote } : {
      phaseAtProbeA: phaseA,
      phaseAtProbeB: phaseB,
      bootLockGuards: {
        stateHydrated: probeA.stateHydrated?.value ?? null,
        appState: probeA.appState,
      },
      note: !phaseReached && (phaseA || phaseB)
        ? `Boot stopped at ${phaseA ?? phaseB}: SPAWN_READY requires state hydration + network sync; PLAY_ACTIVE binds input.`
        : null,
    });

  // Stage 8: Input ingestion — PlayController exists, router active, keys registered.
  // `totalKeyDownCount` is the ingestion gate (lifetime counter — survives key-up);
  // `pressedKeyCount` is recorded as evidence (naturally 0 after key release).
  const pcdA = probeA.playController?.diagnostics?.value ?? null;
  const pcdB = probeB?.playControllerDiagnostics?.value ?? null;
  const irdA = probeA.inputRouter?.diagnostics?.value ?? null;
  const irdB = probeB?.inputRouterDiagnostics?.value ?? null;
  const totalKeyDowns = pcdB?.metrics?.totalKeyDownCount ?? 0;
  const keysHeldDuringProbe = (pcdB?.metrics?.pressedKeyCount ?? 0) > 0;
  const routerMissing = !probeA.inputRouter?.exists && probeB?.inputRouterExists !== true;
  const playControllerMissing = !probeA.playController?.exists && probeB?.playControllerExists === false;
  const ingestedOk = totalKeyDowns > 0 || keysHeldDuringProbe;
  add('s8_input_ingestion', 'Keyboard input ingested (PlayController exists + keydowns registered)',
    s(!playControllerMissing && !routerMissing && ingestedOk ? 'pass' : 'fail'),
    bootDead ? { note: skipNote } : {
      playControllerExists: probeA.playController?.exists ?? probeB?.playControllerExists ?? null,
      inputRouterExists: probeA.inputRouter?.exists ?? probeB?.inputRouterExists ?? null,
      inputRouterDiagnosticsBefore: irdA,
      inputRouterDiagnosticsAfter: irdB,
      routerContext: irdB?.context ?? irdA?.context ?? null,
      routerHasPlayController: irdB?.hasPlayController ?? irdA?.hasPlayController ?? null,
      totalKeyDownCount: pcdB?.metrics?.totalKeyDownCount ?? null,
      diagnosticsBefore: pcdA,
      diagnosticsAfter: pcdB,
      canvasFocused: probeA.canvasInfo?.focused ?? null,
      note: routerMissing
        ? 'Engine.getInputRouter() returned null — no InputRouter was constructed on the minimal-bootstrap path; window key events have no route into the engine. Input pipeline broken before controller routing.'
        : playControllerMissing
          ? 'Engine.getPlayController() returned null — input router has no play controller to route WASD to. Input pipeline broken at controller acquisition, before key routing.'
          : null,
    });

  // Stage 9: Movement — deterministic entity transform delta.
  const posA = probeA.localPlayerEntity?.position?.value ?? null;
  const posB = probeB?.localPlayerPosition?.value ?? null;
  const movedDistance = posA && posB
    ? Math.hypot(posB.x - posA.x, posB.y - posA.y, posB.z - posA.z)
    : null;
  add('s9_movement', `WASD moves player entity (transform delta > ${options.movementThreshold})`,
    s(movedDistance !== null && movedDistance > options.movementThreshold ? 'pass' : 'fail'),
    bootDead ? { note: skipNote } : {
      positionBefore: posA,
      positionAfter: posB,
      movedDistance,
      cameraPositionAfter: probeB?.cameraPosition?.value ?? null,
      note: 'Measured via Entity.getPosition() (deterministic tick state), NOT camera/render position. Fixes that only move the camera will not pass this stage.',
    });

  // Stage 10: Camera look — PlayController lookRotation delta under held-button drag.
  // lookRotation is in RADIANS; the threshold constant is degrees — convert.
  const rotA = pcdA?.metrics?.lookRotation ?? null;
  const rotB = pcdB?.metrics?.lookRotation ?? null;
  const lookThresholdRad = options.lookThresholdDeg * Math.PI / 180;
  const lookDelta = rotA && rotB
    ? Math.hypot(rotB.x - rotA.x, rotB.y - rotA.y, rotB.z - rotA.z)
    : null;
  add('s10_camera_look', `Mouse look rotates view (lookRotation delta > ${options.lookThresholdDeg}°)`,
    s(lookDelta !== null && lookDelta > lookThresholdRad ? 'pass' : 'fail'),
    bootDead ? { note: skipNote } : {
      before: rotA,
      after: rotB,
      lookDeltaRad: lookDelta,
      lookThresholdRad,
      note: 'Probed with held left button (drag-look path) because pointer lock requires a user gesture; drag-look is the engine fallback.',
    });

  // Stage 11: GameMode active — controller reports it AND state mirrors it.
  const controllerGameMode = probeA.controllerGameMode;
  const stateGameMode = probeA.gameModeState?.value ?? null;
  const appState = probeA.appState;
  const modeActive = (controllerGameMode && controllerGameMode !== 'none')
    || (stateGameMode && stateGameMode !== 'none');
  const inGame = appState === 'in_game' || appState === 'play_in_editor';
  add('s11_gamemode_active', 'GameMode active (mode resolved, appState in_game)',
    s(modeActive && inGame ? 'pass' : 'fail'),
    bootDead ? { note: skipNote } : {
      controllerGameMode,
      stateGameMode,
      appState,
      hudModeState: probeA.hudModeState?.value ?? null,
      note: controllerGameMode !== stateGameMode
        ? `DIVERGENCE: EngineController reports '${controllerGameMode}' but StateManager path game.mode reports '${stateGameMode}'.`
        : null,
    });

  return stages;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main run
// ─────────────────────────────────────────────────────────────────────────────

async function run() {
  const options = parseArgs(process.argv);
  const logs = {
    errors: [],
    warnings: [],
    consoleLog: [],
    pageErrors: [],
    rejections: [],
    requestFailures: [],
  };

  console.log('[scorecard] Launching Chromium…');
  const browser = await chromium.launch({
    headless: options.headless,
    args: options.headless ? [...BACKGROUNDING_ARGS, ...HEADLESS_ARGS] : BACKGROUNDING_ARGS,
  });
  const context = await browser.newContext({
    // Headless + SwiftShader software WebGL throttles presents to ~0.5 fps, which
    // starves frame-driven streaming/physics and makes movement unmeasurable.
    // Default is HEADED (real GPU). Use --headless only with that tradeoff known.
    viewport: { width: 800, height: 600 },
  });
  const page = await context.newPage();

  page.on('pageerror', (error) => {
    logs.pageErrors.push({ type: 'pageerror', message: String(error?.message ?? error) });
  });
  page.on('console', (msg) => {
    const entry = { type: msg.type(), text: msg.text() };
    if (msg.type() === 'error') logs.errors.push(entry.text);
    if (msg.type() === 'warning') logs.warnings.push(entry.text);
    logs.consoleLog.push(entry);
  });
  page.on('requestfailed', (request) => {
    logs.requestFailures.push({ url: request.url(), failure: request.failure()?.errorText ?? null });
  });
  page.on('unhandledrejection', ({ reason }) => {
    logs.rejections.push(String(reason?.message ?? reason));
  });

  const startedAt = Date.now();
  let navigationError = null;
  try {
    await page.goto(options.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.bringToFront();
  } catch (error) {
    navigationError = String(error?.message ?? error);
  }

  // Wait (bounded, non-fatal) for runtime exposure.
  let lifecycleWaitResult = 'timeout';
  if (!navigationError) {
    try {
      await page.waitForFunction(() => Boolean(window.__Engine), null, { timeout: 30000 });
      try {
        await page.waitForFunction(
          () => window.lifecycleOrchestrator?.getPhase?.() === 'PLAY_ACTIVE',
          null,
          { timeout: options.lifecycleTimeoutMs },
        );
        lifecycleWaitResult = 'reached PLAY_ACTIVE';
      } catch {
        lifecycleWaitResult = `timeout after ${options.lifecycleTimeoutMs}ms`;
      }
    } catch {
      lifecycleWaitResult = 'timeout waiting for __Engine';
    }
  }

  // Post-boot settle: let streaming/possession finish after PLAY_ACTIVE.
  if (!navigationError) {
    await page.waitForTimeout(options.postBootSettleMs);
  }

  // Probe A: full snapshot before input.
  const probeA = navigationError ? null : await page.evaluate(PROBE_A);

  // Player-realistic input sequence:
  //  1. Click canvas center — real players must click to focus + pointer lock.
  //  2. Hold W (movement probe window).
  //  3. Drag-look: hold left button and move (pointer-lock fallback path).
  const inputProbe = { clickOk: false, keyDownOk: false, keyUpOk: false, mouseMovesOk: 0, errors: [] };
  if (!navigationError) {
    try {
      const canvasBox = await page.evaluate(() => {
        const c = document.querySelector('canvas[data-engine-canvas="true"]') ?? document.getElementById('canvas');
        if (!c) return null;
        const r = c.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      if (canvasBox) {
        await page.mouse.click(canvasBox.x, canvasBox.y);
        inputProbe.clickOk = true;
      }
    } catch (e) {
      inputProbe.errors.push(`click: ${String(e?.message ?? e)}`);
    }
    await page.waitForTimeout(300);

    try { await page.keyboard.down('w'); inputProbe.keyDownOk = true; }
    catch (e) { inputProbe.errors.push(`keyDown: ${String(e?.message ?? e)}`); }

    try { await page.mouse.down(); } catch (e) { inputProbe.errors.push(`mouseDown: ${String(e?.message ?? e)}`); }
    for (let i = 0; i < 10; i++) {
      try {
        await page.mouse.move(400 + i * 14, 300 + i * 8);
        inputProbe.mouseMovesOk++;
      } catch (e) {
        inputProbe.errors.push(`mouseMove: ${String(e?.message ?? e)}`);
        break;
      }
    }
    await page.waitForTimeout(options.movementProbeMs);
    try { await page.mouse.up(); } catch (e) { inputProbe.errors.push(`mouseUp: ${String(e?.message ?? e)}`); }
    try { await page.keyboard.up('w'); inputProbe.keyUpOk = true; }
    catch (e) { inputProbe.errors.push(`keyUp: ${String(e?.message ?? e)}`); }
  }

  // Probe B: post-input snapshot.
  const probeB = navigationError ? null : await page.evaluate(PROBE_B);

  const durationMs = Date.now() - startedAt;
  await page.close();
  await context.close();
  await browser.close();

  // ── Report ──
  const classified = classifyErrors(logs);
  const stages = navigationError
    ? [{ id: 's_neg1_navigation', label: 'Page navigated', status: 'fail', evidence: { navigationError } }]
    : evaluateStages(probeA, probeB, classified, options);

  const counts = { pass: 0, fail: 0, skipped: 0 };
  for (const stage of stages) counts[stage.status] = (counts[stage.status] ?? 0) + 1;
  const failure = stages.find((s) => s.status === 'fail') ?? null;
  const evaluated = stages.filter((s) => s.status !== 'skipped').length;

  const report = {
    meta: {
      harness: 'gameplay-scorecard',
      phase: 'zero-baseline-diagnostic',
      url: options.url,
      timestamp: new Date().toISOString(),
      durationMs,
      lifecycleWaitResult,
      postBootSettleMs: options.postBootSettleMs,
      movementProbeMs: options.movementProbeMs,
      note: 'Diagnostic baseline only — no fixes applied. Stages are ordered by boot lifecycle; the first failing stage localizes the break. Skipped stages mean boot died earlier.',
    },
    score: {
      passed: counts.pass,
      failed: counts.fail,
      skipped: counts.skipped,
      evaluated,
      summary: failure
        ? `First failure: ${failure.id} (${failure.label})`
        : counts.fail === 0 && evaluated > 0 ? 'All evaluated stages passed' : 'No stages evaluated',
    },
    failureLifecycle: failure ? { stageId: failure.id, stageLabel: failure.label, evidence: failure.evidence } : null,
    stages,
    diagnostics: {
      probePreInput: probeA,
      probePostInput: probeB,
      inputProbe,
      navigationError,
      errorClassification: {
        fatal: classified.fatal,
        environmental: classified.environmental,
        resourceLoad: classified.resourceLoad,
        engineErrors: classified.engineErrors,
      },
      consoleWarnings: logs.warnings.slice(0, 30),
      requestFailures: logs.requestFailures.slice(0, 10),
      consoleTail: logs.consoleLog.slice(-options.consoleTail),
    },
  };

  const outPath = resolve(options.output);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  console.log('\n===== GAMEPLAY SCORECARD (zero baseline) =====');
  console.log(`URL: ${options.url}`);
  console.log(`Duration: ${durationMs}ms | Lifecycle wait: ${lifecycleWaitResult}`);
  for (const stage of report.stages) {
    const icon = stage.status === 'pass' ? 'PASS' : stage.status === 'fail' ? 'FAIL' : 'SKIP';
    console.log(`  [${icon}] ${stage.id.padEnd(28)} ${stage.label}`);
  }
  console.log(`\nPassed: ${counts.pass}/${evaluated} evaluated (${counts.skipped} skipped after fatal crash)`);
  if (failure) {
    console.log(`\nFirst failure: ${failure.id} — ${failure.label}`);
    console.log(`  Evidence: ${JSON.stringify(failure.evidence).slice(0, 800)}`);
  }
  console.log(`\nFatal errors: ${classified.fatal.length} | Engine console.errors: ${classified.engineErrors.length} | Environmental: ${classified.environmental.length} | Resource 404s: ${classified.resourceLoad.length}`);
  console.log(`Full report: ${outPath}`);

  process.exit(counts.fail === 0 ? 0 : 1);
}

run().catch((error) => {
  console.error('[scorecard] Harness crashed:', error);
  process.exit(1);
});
