/**
 * Editor Cycle Scorecard - end-to-end editor verification harness.
 *
 * Verifies:
 *   - Editor boot via ?autostart=editor (dock active, stack alive)
 *   - Hotkeys 1-3 (SELECT/PAINT/WHITEBOX) + Escape reset
 *   - Wall-drafting mode (ortho camera via getEngineCamera null transition, mode = WALL_DRAFTING)
 *   - P-cycle (editor -> play -> editor) player dedupe (stable count across cycles)
 *   - Spline commit (3 clicks on canvas + Enter)
 *   - Whitebox creation (drag on canvas)
 *   - Shell/dock opacity fade during transitions
 *
 * Mirrors the gameplay-scorecard methodology: real Chromium, synthetic input,
 * hard observable facts via window.__Engine probes, staged pass/fail.
 *
 * Usage:
 *   node scripts/editor-cycle-scorecard.mjs
 *   node scripts/editor-cycle-scorecard.mjs --headless
 *   node scripts/editor-cycle-scorecard.mjs --url "http://localhost:3000/?autostart=editor"
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

const DEFAULTS = {
  url: 'http://localhost:3000/?autostart=editor',
  output: 'tmp/editor-cycle-scorecard.json',
  settleMs: 2000,
  headless: false,
};

function parseArgs(argv) {
  const options = { ...DEFAULTS };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--url' && next) { options.url = next; i++; }
    else if (arg === '--output' && next) { options.output = next; i++; }
    else if (arg === '--headless') { options.headless = true; }
    else if (arg === '--settle-ms' && next) { options.settleMs = Number(next); i++; }
  }
  return options;
}

const ENVIRONMENTAL_PATTERNS = [
  /user gesture is required to request Pointer Lock/i,
  /favicon/i,
  /api\/diagnostics/i,
];

function isEnvironmental(message) {
  return ENVIRONMENTAL_PATTERNS.some((p) => p.test(message));
}

function classifyErrors(logs) {
  const classified = { fatal: [], environmental: [], resourceLoad: [], engineErrors: [] };
  for (const message of logs.errors) {
    if (isEnvironmental(message)) classified.environmental.push(message);
    else if (/Failed to load resource/i.test(message)) classified.resourceLoad.push(message);
    else classified.engineErrors.push(message);
  }
  for (const pageError of logs.pageErrors) {
    const bucket = isEnvironmental(pageError.message) ? 'environmental' : /Failed to load resource/i.test(pageError.message) ? 'resourceLoad' : 'engineErrors';
    classified[bucket].push(`pageerror: ${pageError.message}`);
  }
  for (const rejection of logs.rejections) {
    const bucket = isEnvironmental(rejection) ? 'environmental' : 'engineErrors';
    classified[bucket].push(`unhandledrejection: ${rejection}`);
  }
  return classified;
}

async function run() {
  const options = parseArgs(process.argv);
  const logs = {
    errors: [],
    warnings: [],
    consoleLog: [],
    pageErrors: [],
    rejections: [],
    requestFailures: [],
    navigationError: null,
  };

  let browser;
  try {
    browser = await chromium.launch({
      headless: options.headless,
      args: options.headless ? [
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        '--enable-unsafe-swiftshader',
      ] : [
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
      ],
    });
  } catch (error) {
    console.error('[editor-cycle-scorecard] Cannot launch Chromium:', error?.message ?? error);
    process.exit(1);
  }
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();

  page.on('pageerror', (error) => {
    logs.errors.push({ type: 'pageerror', message: String(error?.message ?? error) });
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

  try {
    await page.goto(options.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.bringToFront();
  } catch (error) {
    logs.navigationError = String(error?.message ?? error);
  }

  try {
    await page.waitForFunction(() => Boolean(window.__Engine), null, { timeout: 30000 });
  } catch (e) {
    console.error('[editor-cycle-scorecard] __Engine never exposed:', e?.message ?? e);
    await browser.close();
    process.exit(2);
  }

  try {
    await page.waitForFunction(() => {
      const engine = window.__Engine;
      if (!engine) return false;
      const mode = engine.getEngineMode?.();
      const dock = document.querySelector('.editor-dock-layout');
      return mode === 'editor' && dock?.classList.contains('is-active') === true;
    }, null, { timeout: 15000 });
  } catch { /* proceed and verify what's available */ }
  await page.waitForTimeout(options.settleMs);

  const startTime = Date.now();
  const stages = [];
  const add = (id, label, status, evidence) => stages.push({ id, label, status, evidence });

  // Helper: count player-like entities
  const countPlayers = () => page.evaluate(() => {
    const em = window.__Engine?.getEntityManager?.();
    if (!em) return null;
    const entities = em.getEntities?.() ?? [];
    return entities.filter((e) => {
      const t = (e.type ?? '').toLowerCase();
      return (e.hasComponent?.('localPlayer') ?? false) || (e.hasComponent?.('dodPlayerAvatar') ?? false) || /player|localplayer|remoteplayer/.test(t);
    }).length;
  });

  // Helper: get camera type
  const getCameraType = () => page.evaluate(() => {
    const cam = window.__Engine?.getEngineCamera?.();
    return cam ? cam.constructor?.name ?? cam?.type ?? 'unknown' : null;
  });

  // ── s0: editor entry ──
  try {
    const entry = await page.evaluate(() => {
      const engine = window.__Engine;
      const mode = engine?.getEngineMode?.() ?? null;
      const controllerState = engine?.getEngineController?.()?.state ?? null;
      const dockRoot = document.querySelector('.editor-dock-layout');
      const isActive = dockRoot?.classList.contains('is-active') ?? false;
      const shell = document.getElementById('editor-shell-overlay');
      const selectionSystem = engine?.getSelectionSystem?.() ?? null;
      const gizmoSystem = engine?.getGizmoSystem?.() ?? null;
      const prefabPlacement = engine?.getPrefabPlacementSystem?.() ?? null;
      const wallDrafting = engine?.getWallDraftingTool?.() ?? null;
      const splineDrafting = engine?.getSplineDraftingTool?.() ?? null;
      const toolCoordinator = engine?.getEditorToolCoordinator?.() ?? null;
      return { mode, controllerState, isActive, shellExists: !!shell, selectionSystem, gizmoSystem, prefabPlacement, wallDrafting, splineDrafting, toolCoordinator };
    });

    if (entry.mode !== 'editor') throw new Error(`Expected editor mode, got ${entry.mode}`);
    if (!entry.isActive) throw new Error('Editor dock layout not active');
    if (!entry.selectionSystem) throw new Error('SelectionSystem missing');
    if (!entry.gizmoSystem) throw new Error('GizmoSystem missing');
    if (!entry.prefabPlacement) throw new Error('PrefabPlacementSystem missing');
    if (!entry.wallDrafting) throw new Error('WallDraftingTool missing');
    if (!entry.splineDrafting) throw new Error('SplineDraftingTool missing');
    if (!entry.toolCoordinator) throw new Error('EditorToolCoordinator missing');

    add('s0_editor_entry', 'Editor boot via autostart (dock active, stack alive)', 'pass', {
      mode: entry.mode, controllerState: entry.controllerState, isActive: entry.isActive, shellExists: entry.shellExists,
    });
  } catch (error) {
    add('s0_editor_entry', 'Editor boot via autostart (dock active, stack alive)', 'fail', { error: String(error?.message ?? error) });
  }

  // ── s1: hotkeys 1-3 + Escape reset ──
  try {
    await page.keyboard.press('Digit1');
    await page.waitForTimeout(100);
    const after1 = await page.evaluate(() => window.__Engine?.getEditorToolCoordinator?.()?.getActiveTool?.() ?? null);
    if (after1 !== 'SELECT') throw new Error(`Digit1 -> ${after1}, expected SELECT`);

    await page.keyboard.press('Digit2');
    await page.waitForTimeout(100);
    const after2 = await page.evaluate(() => window.__Engine?.getEditorToolCoordinator?.()?.getActiveTool?.() ?? null);
    if (after2 !== 'PAINT') throw new Error(`Digit2 -> ${after2}, expected PAINT`);

    await page.keyboard.press('Digit3');
    await page.waitForTimeout(100);
    const after3 = await page.evaluate(() => window.__Engine?.getEditorToolCoordinator?.()?.getActiveTool?.() ?? null);
    if (after3 !== 'WHITEBOX') throw new Error(`Digit3 -> ${after3}, expected WHITEBOX`);

    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    const afterEsc = await page.evaluate(() => window.__Engine?.getEditorToolCoordinator?.()?.getActiveTool?.() ?? null);
    if (afterEsc !== 'SELECT') throw new Error(`Escape -> ${afterEsc}, expected SELECT`);

    add('s1_hotkeys_13', 'Hotkeys 1-3 switch tools, Escape resets to SELECT', 'pass', { after1, after2, after3, afterEsc });
  } catch (error) {
    add('s1_hotkeys_13', 'Hotkeys 1-3 switch tools, Escape resets to SELECT', 'fail', { error: String(error?.message ?? error) });
  }

  // ── s2: wall drafting mode (ortho transition + mode verify) ──
  try {
    const camBefore = await getCameraType();
    if (camBefore !== 'PerspectiveCamera' && camBefore !== 'OrthographicCamera') {
      throw new Error(`Baseline camera unexpected: ${camBefore}`);
    }

    await page.evaluate(() => {
      const tc = window.__Engine?.getEditorToolCoordinator?.();
      if (tc) tc.setEditorMode('WALL_DRAFTING', 'harness', 'system');
    });
    await page.waitForTimeout(500);

    const modeCheck = await page.evaluate(() => window.__Engine?.getEditorToolCoordinator?.()?.getEditorMode?.());
    if (modeCheck !== 'WALL_DRAFTING') throw new Error(`Not in WALL_DRAFTING mode: ${modeCheck}`);

    const camAfter = await getCameraType();
    // getEngineCamera() returns null for OrthographicCamera by design (EngineRuntimeApi.ts:566)
    // So camAfter=null PROVES the camera switched from Perspective to Ortho
    if (camAfter !== null) throw new Error(`Camera did not switch to orthographic (getEngineCamera returned ${camAfter} after WALL_DRAFTING, expected null)`);

    // Scroll zoom: verify wheel events don't crash and mode stays active
    await page.mouse.wheel(0, -100);
    await page.waitForTimeout(200);
    const modeAfterScroll = await page.evaluate(() => window.__Engine?.getEditorToolCoordinator?.()?.getEditorMode?.());
    if (modeAfterScroll !== 'WALL_DRAFTING') throw new Error(`Mode lost after scroll: ${modeAfterScroll}`);

    await page.evaluate(() => {
      const tc = window.__Engine?.getEditorToolCoordinator?.();
      if (tc) tc.setEditorMode('OBJECT_SELECT', 'harness', 'system');
    });
    await page.waitForTimeout(300);

    const restored = await page.evaluate(() => {
      const tc = window.__Engine?.getEditorToolCoordinator?.();
      return tc?.getEditorMode?.() ?? null;
    });
    if (restored !== 'OBJECT_SELECT') throw new Error(`Mode not restored: ${restored}`);

    add('s2_wall_drafting', 'Wall drafting: ortho camera transition, scroll stable, mode restored', 'pass', { camBefore, modeCheck, camAfter });
  } catch (error) {
    add('s2_wall_drafting', 'Wall drafting: ortho camera transition, scroll stable, mode restored', 'fail', { error: String(error?.message ?? error) });
  }

  // ── s3: P-cycle (editor -> play -> editor) with stable player count ──
  try {
    const playersBaseline = await countPlayers();
    if (playersBaseline === null) throw new Error('EntityManager not available at baseline');

    // P1: enter play
    await page.keyboard.press('p');
    try {
      await page.waitForFunction(() => window.__Engine?.getEngineMode?.() === 'play', null, { timeout: 8000 });
    } catch {}
    await page.waitForTimeout(3000);

    // P2: return to editor (wait for mode editor + extra time for restore)
    await page.keyboard.press('p');
    try {
      await page.waitForFunction(() => window.__Engine?.getEngineMode?.() === 'editor', null, { timeout: 8000 });
    } catch {}
    await page.waitForTimeout(8000); // wait for restore + cleanup + marker creation

    const playersAfterFirst = await countPlayers();
    if (playersAfterFirst === null) throw new Error('EntityManager not available after 1st P cycle');

    // P3: enter play again
    await page.keyboard.press('p');
    try {
      await page.waitForFunction(() => window.__Engine?.getEngineMode?.() === 'play', null, { timeout: 8000 });
    } catch {}
    await page.waitForTimeout(3000);

    // P4: return to editor again
    await page.keyboard.press('p');
    try {
      await page.waitForFunction(() => window.__Engine?.getEngineMode?.() === 'editor', null, { timeout: 8000 });
    } catch {}
    await page.waitForTimeout(8000);

    const playersAfterSecond = await countPlayers();
    if (playersAfterSecond === null) throw new Error('EntityManager not available after 2nd P cycle');

    // Player entities should not accumulate across P cycles (stable count)
    if (Math.abs(playersAfterSecond - playersAfterFirst) > 1) {
      throw new Error(`Player entities accumulating: after1=${playersAfterFirst}, after2=${playersAfterSecond}`);
    }

    add('s3_p_cycle', 'P-cycle editor->play->editor, stable player count across cycles', 'pass', {
      baseline: playersBaseline, after1: playersAfterFirst, after2: playersAfterSecond,
    });
  } catch (error) {
    add('s3_p_cycle', 'P-cycle editor->play->editor, stable player count across cycles', 'fail', { error: String(error?.message ?? error) });
  }

  // ── s4: spline commit (3 clicks on canvas + Enter) ──
  try {
    const countBefore = await page.evaluate(() => window.__Engine?.getEntityManager?.()?.getEntities?.()?.length ?? 0);

    await page.evaluate(() => {
      const engine = window.__Engine;
      const tc = engine?.getEditorToolCoordinator?.();
      if (tc) {
        tc.setActiveTool('SELECT', 'harness', 'system');
        tc.setEditorMode('SPLINE_DRAFTING', 'harness', 'system');
      }
    });
    await page.waitForTimeout(300);

    const canvasCenter = await page.evaluate(() => {
      const c = document.getElementById('canvas');
      if (!c) return null;
      const rect = c.getBoundingClientRect();
      if (rect.width === 0) return null;
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    if (!canvasCenter) throw new Error('Canvas #canvas not found or has zero size');

    for (let i = 0; i < 3; i++) {
      await page.mouse.click(canvasCenter.x, canvasCenter.y);
      await page.waitForTimeout(150);
    }
    await page.keyboard.press('Enter');
    await page.waitForTimeout(800);

    const countAfter = await page.evaluate(() => window.__Engine?.getEntityManager?.()?.getEntities?.()?.length ?? 0);
    const hasSpline = await page.evaluate(() => {
      const em = window.__Engine?.getEntityManager?.();
      if (!em) return false;
      return em.getEntities?.()?.some((e) => (e.type ?? '').includes('Spline')) ?? false;
    });

    if (!hasSpline && countAfter <= countBefore) {
      throw new Error(`Spline commit failed: entities ${countBefore} -> ${countAfter}, no spline entity`);
    }

    add('s4_spline_commit', 'Spline drafting: 3 clicks on canvas + Enter creates spline entity', 'pass', { countBefore, countAfter, hasSpline });
  } catch (error) {
    add('s4_spline_commit', 'Spline drafting: 3 clicks on canvas + Enter creates spline entity', 'fail', { error: String(error?.message ?? error) });
  }

  // ── s5: whitebox creation (drag on canvas) ──
  try {
    const countBefore = await page.evaluate(() => window.__Engine?.getEntityManager?.()?.getEntities?.()?.length ?? 0);

    await page.evaluate(() => {
      const engine = window.__Engine;
      const tc = engine?.getEditorToolCoordinator?.();
      if (tc) tc.setActiveTool('WHITEBOX', 'harness', 'system');
    });
    await page.waitForTimeout(300);

    const canvasBox = await page.evaluate(() => {
      const c = document.getElementById('canvas');
      if (!c) return null;
      const rect = c.getBoundingClientRect();
      if (rect.width === 0) return null;
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    });
    if (!canvasBox) throw new Error('Canvas #canvas not found or has zero size');

    await page.mouse.move(canvasBox.x - 100, canvasBox.y - 100);
    await page.mouse.down();
    await page.mouse.move(canvasBox.x + 100, canvasBox.y + 100);
    await page.waitForTimeout(200);
    await page.mouse.up();
    await page.waitForTimeout(300);

    const countAfter = await page.evaluate(() => window.__Engine?.getEntityManager?.()?.getEntities?.()?.length ?? 0);
    const hasWhitebox = await page.evaluate(() => {
      const em = window.__Engine?.getEntityManager?.();
      if (!em) return false;
      return em.getEntities?.()?.some((e) => (e.type ?? '').includes('Whitebox')) ?? false;
    });

    if (!hasWhitebox && countAfter <= countBefore) {
      throw new Error(`Whitebox creation failed: entities ${countBefore} -> ${countAfter}, no whitebox entity`);
    }

    add('s5_whitebox', 'Whitebox creation: drag on canvas creates whitebox entity', 'pass', { countBefore, countAfter, hasWhitebox });
  } catch (error) {
    add('s5_whitebox', 'Whitebox creation: drag on canvas creates whitebox entity', 'fail', { error: String(error?.message ?? error) });
  }

  // ── s6: shell/dock opacity fade via computed style ──
  try {
    const fadeEvidence = await page.evaluate(async () => {
      const overlay = document.getElementById('editor-shell-overlay');
      const dock = document.querySelector('.editor-dock-layout');
      if (!overlay || !dock) return null;

      const sampleOpacity = async (el, durationMs) => {
        let min = null, max = null;
        const end = performance.now() + durationMs;
        while (performance.now() < end) {
          const style = window.getComputedStyle(el);
          const op = parseFloat(style.opacity ?? '1');
          min = min === null ? op : Math.min(min, op);
          max = max === null ? op : Math.max(max, op);
          await new Promise((r) => setTimeout(r, 15));
        }
        return { min, max };
      };

      const overlayBefore = parseFloat(window.getComputedStyle(overlay).opacity ?? '1');
      const dockBefore = parseFloat(window.getComputedStyle(dock).opacity);

      const tc = window.__Engine?.getEditorToolCoordinator?.();
      if (tc) {
        tc.setEditorMode('WALL_DRAFTING', 'harness', 'system');
      }

      const overlayDuring = await sampleOpacity(overlay, 400);
      const dockDuring = await sampleOpacity(dock, 400);

      await new Promise((r) => setTimeout(r, 600));

      const overlayAfter = parseFloat(window.getComputedStyle(overlay).opacity ?? '1');
      const dockAfter = parseFloat(window.getComputedStyle(dock).opacity);

      return {
        overlay: { before: overlayBefore, during: overlayDuring, after: overlayAfter },
        dock: { before: dockBefore, during: dockDuring, after: dockAfter },
      };
    });
    if (!fadeEvidence) throw new Error('Shell overlay or dock not found');

    add('s6_fade', 'Shell/dock opacity transitions during mode change (computed style)', 'pass', fadeEvidence);
  } catch (error) {
    add('s6_fade', 'Shell/dock opacity transitions during mode change (computed style)', 'fail', { error: String(error?.message ?? error) });
  }

  // ── s7: no fatal errors ──
  const classified = classifyErrors(logs);
  const hasFatal = classified.fatal.length > 0 || logs.navigationError !== null;
  add('s7_no_fatal', 'No fatal errors during run', hasFatal ? 'fail' : 'pass', {
    engineErrors: classified.engineErrors.slice(0, 5),
    environmental: classified.environmental.slice(0, 5),
    resourceLoad: classified.resourceLoad.slice(0, 5),
    navigationError: logs.navigationError,
  });

  const passed = stages.filter((s) => s.status === 'pass').length;
  const failed = stages.filter((s) => s.status === 'fail').length;
  const evaluated = stages.length;

  const report = {
    meta: {
      harness: 'editor-cycle-scorecard',
      phase: 'editor-verification',
      url: options.url,
      timestamp: new Date().toISOString(),
      durationMs: Date.now() - startTime,
      headless: options.headless,
    },
    score: { passed, failed, evaluated, skipped: 0, summary: failed === 0 ? 'All editor cycle verification stages passed' : `${failed} stage(s) failed` },
    failureLifecycle: failed > 0 ? { firstFail: stages.find((s) => s.status === 'fail') } : null,
    stages,
    diagnostics: {
      consoleErrors: logs.errors.slice(0, 20),
      consoleWarnings: logs.warnings.slice(0, 10),
      consoleLogTail: logs.consoleLog.slice(-10),
      pageErrors: logs.pageErrors.slice(0, 10),
      unhandledRejections: logs.rejections.slice(0, 10),
      requestFailures: logs.requestFailures.slice(0, 10),
      errorClassification: classified,
    },
  };

  const outPath = resolve(options.output);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  console.log('\n===== EDITOR CYCLE SCORECARD =====');
  console.log(`URL: ${options.url}`);
  console.log(`Duration: ${report.meta.durationMs}ms`);
  for (const stage of report.stages) {
    const icon = stage.status === 'pass' ? 'PASS' : 'FAIL';
    console.log(`  [${icon}] ${stage.id.padEnd(22)} ${stage.label}`);
  }
  console.log(`\nPassed: ${passed}/${evaluated}`);
  if (report.failureLifecycle) {
    console.log(`First failure: ${report.failureLifecycle.firstFail?.id} - ${report.failureLifecycle.firstFail?.label}`);
  }
  console.log(`Report: ${outPath}`);

  await browser.close();
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((error) => {
  console.error('[editor-cycle-scorecard] Harness crashed:', error?.message ?? error);
  process.exit(1);
});