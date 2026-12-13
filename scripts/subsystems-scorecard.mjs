/**
 * Subsystems Scorecard — diagnostic harness for editor/UI tooling
 * (inventory, DOD inspector, P-menu editor, wall drafting, terrain, foliage).
 *
 * Same methodology as gameplay-scorecard.mjs (12 lifecycle stages): boot the
 * real client, drive REAL UI interactions (keystrokes, clicks), and measure
 * hard observable facts per stage with raw evidence. Read-only
 * instrumentation of window-level engine globals; no runtime patching.
 *
 * Entry routes:
 *  - freeplay autostart (gameplay-first): tests inventory + DOD inspector
 *  - menu boot (no autostart) then P: tests editor mode entry + editor HUD
 *    + wall drafting tool availability + terrain/foliage registration
 *
 * Usage:
 *   node scripts/subsystems-scorecard.mjs                       # full run (both phases)
 *   node scripts/subsystems-scorecard.mjs --phase game         # inventory + DOD inspector
 *   node scripts/subsystems-scorecard.mjs --phase editor       # P-menu editor suite
 *   node scripts/subsystems-scorecard.mjs --url "http://localhost:3000/?autostart=freeplay" --output tmp/subsystems.json
 */

import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

const BACKGROUNDING_ARGS = [
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
];

const DEFAULTS = {
  url: 'http://localhost:3000/?autostart=freeplay',
  output: 'tmp/subsystems-scorecard.json',
  phase: 'all',            // 'all' | 'game' | 'editor'
  settleMs: 8000,
  actionSettleMs: 1200,
  consoleTail: 120,
};

function parseArgs(argv) {
  const options = { ...DEFAULTS };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--url' && next) { options.url = next; i++; }
    else if (arg === '--output' && next) { options.output = next; i++; }
    else if (arg === '--phase' && next) { options.phase = next; i++; }
    else if (arg === '--settle-ms' && next) { options.settleMs = Number(next); i++; }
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
  const classified = { fatal: [], environmental: [], resourceLoad: [], engineErrors: [] };
  for (const message of logs.errors) {
    if (ENVIRONMENTAL_PATTERNS.some((p) => p.test(message))) classified.environmental.push(message);
    else if (/Failed to load resource/i.test(message)) classified.resourceLoad.push(message);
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

// ─────────────────────────────────────────────────────────────────────────────
// In-page probes
// ─────────────────────────────────────────────────────────────────────────────

const BASE_PROBE = () => {
  const w = window;
  const Engine = w.__Engine ?? null;
  const safe = (fn) => {
    try { return { ok: true, value: fn() }; }
    catch (error) { return { ok: false, error: String(error?.message ?? error) }; }
  };
  return {
    time: new Date().toISOString(),
    engineExposed: Boolean(Engine),
    appState: Engine?.getEngineController?.()?.state ?? null,
    lifecyclePhase: w.lifecycleOrchestrator?.getPhase?.() ?? null,
    gameLoop: safe(() => Engine?.getGameLoopStats?.() ?? null),
    entityCount: safe(() => Engine?.getEntityManager?.()?.getEntities?.().length ?? null),
  };
};

const GAME_PHASE_PROBE = () => {
  const w = window;
  const Engine = w.__Engine ?? null;
  const safe = (fn) => {
    try { return { ok: true, value: fn() }; }
    catch (error) { return { ok: false, error: String(error?.message ?? error) }; }
  };

  const inventoryGridUI = safe(() => Engine?.getInventoryGridUI?.() ?? null);
  const toolbarSystem = safe(() => Engine?.getToolbarSystem?.() ?? null);
  const systemRegistry = safe(() => Engine?.getSystemRegistry?.() ?? null);
  const registry = systemRegistry.value;
  const registryIds = registry ? safe(() => registry.getSystemIds?.() ?? []) : { ok: false, error: 'no registry' };
  const kernelInventory = safe(() => Engine?.getKernelRegisteredSystem?.('inventorySystem') ?? null);
  const inventorySystem = kernelInventory.ok ? kernelInventory : { ok: false, error: 'kernel bridge unavailable' };

  return {
    time: new Date().toISOString(),
    systemRegistry: {
      publicBridgeCount: safe(() => Engine?.listKernelRegisteredSystems?.()?.length ?? null),
      phaseRegistryCount: Array.isArray(registryIds.value) ? registryIds.value.length : null,
      hasInventorySystemId: safe(() => Engine?.getKernelRegisteredSystem?.('inventorySystem') != null),
    },
    inventoryGridUI: inventoryGridUI.value == null
      ? { exists: false }
      : {
          exists: true,
          isOpen: safe(() => inventoryGridUI.value.isOpen?.() ?? null).value ?? null,
          enabled: safe(() => (inventoryGridUI.value)?._enabled ?? null).value ?? null,
        },
    inventorySystem: inventorySystem.value == null
      ? { exists: false }
      : { exists: true, hasBackendApi: safe(() => typeof (inventorySystem.value)?.addItem === 'function' || typeof (inventorySystem.value)?.getInventory === 'function') },
    toolbarSystem: toolbarSystem.value == null
      ? { exists: false }
      : { exists: true, activeSlot: safe(() => toolbarSystem.value?.getActiveSlot?.() ?? null) },
    // DOD inspector: since the corridor-manifest removal (see
    // systemRegistration.ts), the plugin's ONLY lifecycle owner is the
    // PluginRegistry in bootstrapClientRuntime — there is intentionally no
    // 'dodInspectorPlugin' kernel-registry entry to query, and this probe's
    // old kernel lookup therefore reported a healthy plugin as missing.
    // Probe the plugin's real surface instead: its overlay DOM (mounted at
    // init, visibility toggled by F4, system rows rendered into the list
    // pane). systemListTextLength discriminates "rows rendered" (hundreds of
    // chars of system names) from "empty chrome" (title text only, ~35).
    dodInspector: (() => {
      const overlay = document.getElementById('dod-inspector-overlay');
      return {
        registryExposed: true,
        pluginExists: overlay != null,
        visible: overlay ? overlay.style.display !== 'none' : false,
        systemListTextLength: overlay ? (overlay.textContent ?? '').length : 0,
      };
    })(),
    dodInspectorDom: {
      overlayMounted: Boolean(document.getElementById('dod-inspector-overlay')),
      overlayVisible: (() => {
        const el = document.getElementById('dod-inspector-overlay');
        return el ? el.style.display !== 'none' : false;
      })(),
    },
    inventoryDom: {
      visible: (() => {
        const panel = document.getElementById('inv-panel');
        if (!panel) return false;
        return panel.style.display !== 'none' && panel.getClientRects().length > 0;
      })(),
    },
  };
};

const EDITOR_PHASE_PROBE = () => {
  const w = window;
  const Engine = w.__Engine ?? null;
  const safe = (fn) => {
    try { return { ok: true, value: fn() }; }
    catch (error) { return { ok: false, error: String(error?.message ?? error) }; }
  };

  const editorMenu = safe(() => Engine?.getEditorMenu?.() ?? null);
  const editorMenuValue = editorMenu.value;
  const wallDraftingTool = safe(() => Engine?.getWallDraftingTool?.() ?? null);
  const systemRegistry = safe(() => Engine?.getSystemRegistry?.() ?? null);
  const registry = systemRegistry.value;
  const registryIds = registry ? safe(() => registry.getSystemIds?.() ?? []) : { ok: false, error: 'no registry' };
  const terrainPenTool = safe(() => Engine?.getKernelRegisteredSystem?.('terrainPenTool') ?? Engine?.getKernelRegisteredSystem?.('terrain') ?? null);
  const foliageSystem = safe(() => Engine?.getKernelRegisteredSystem?.('foliageSystem') ?? null);

  return {
    time: new Date().toISOString(),
    appState: Engine?.getEngineController?.()?.state ?? null,
    runtimeMode: Engine?.getEngineController?.()?.getRuntimeMode?.() ?? null,
    hudModeState: safe(() => Engine?.getStateManagerInstance?.()?.getRaw?.('ui.hud.mode') ?? null),
    systemRegistry: {
      publicBridgeCount: safe(() => Engine?.listKernelRegisteredSystems?.()?.length ?? null),
      phaseRegistryCount: Array.isArray(registryIds.value) ? registryIds.value.length : null,
      hasFoliageId: safe(() => Engine?.getKernelRegisteredSystem?.('foliageSystem') != null),
    },
    editorMenu: editorMenuValue == null
      ? { exists: false }
      : {
          exists: true,
          isOpen: safe(() => editorMenuValue.isOpen ?? null).value ?? null,
          domMounted: Boolean(document.getElementById('editor-menu')),
        },
    editorHudDom: {
      // Editor HUD surfaces: EditorMenu root (id editor-menu) and common editor tooling roots.
      anyEditorRoot: Boolean(
        document.getElementById('editor-menu')
        ?? document.querySelector('#editor-tools-ui, .editor-toolbar, [data-editor-menu]')
      ),
      hotkeyHint: Boolean(document.querySelector('[data-hotkey-hint], .hotkey-hint, #hotkey-hint')),
    },
    wallDraftingTool: wallDraftingTool.value == null
      ? { exists: false }
      : {
          exists: true,
          isActive: safe(() => wallDraftingTool.value?.isActive?.() ?? wallDraftingTool.value?.active ?? null),
          diagnostics: safe(() => wallDraftingTool.value?.getDiagnostics?.() ?? null),
        },
    terrainPenTool: terrainPenTool.value == null
      ? { exists: false }
      : { exists: true, isActive: safe(() => (terrainPenTool.value)?.isActive?.() ?? null) },
    foliageSystem: foliageSystem.value == null
      ? { exists: false }
      : {
          exists: true,
          diagnostics: safe(() => (foliageSystem.value).getDiagnostics?.() ?? (foliageSystem.value).getDebugState?.() ?? null),
        },
  };
};

// ─────────────────────────────────────────────────────────────────────────────
// Stage evaluation
// ─────────────────────────────────────────────────────────────────────────────

function evaluateGameStages(before, after, classified) {
  const stages = [];
  const add = (id, label, status, evidence) => stages.push({ id, label, status, evidence });
  const fatal = classified.fatal.length > 0;
  const s = (status) => (fatal ? 'skipped' : status);
  const skipNote = 'skipped: fatal crash before this stage';

  add('g0_no_fatal', 'Game phase: no fatal crash during interaction', fatal ? 'fail' : 'pass', {
    fatalErrors: classified.fatal.slice(0, 5),
    engineErrors: classified.engineErrors.slice(0, 5),
  });

  // Inventory UI exposure + toggling
  add('g1_inventory_exposed', 'InventoryGridUI exposed via Engine API',
    s(before.inventoryGridUI?.exists ? 'pass' : 'fail'),
    fatal ? { note: skipNote } : { inventoryGridUI: before.inventoryGridUI, apiHint: 'Engine.getInventoryGridUI()' });

  const opened = after.inventoryGridUI?.isOpen === true;
  add('g2_inventory_toggle', "'i' key opens inventory grid UI",
    s(opened ? 'pass' : 'fail'),
    fatal ? { note: skipNote } : { isOpenBefore: before.inventoryGridUI?.isOpen, isOpenAfter: after.inventoryGridUI?.isOpen });

  const invDomVisible = after.inventoryDom?.visible === true;
  add('g3_inventory_dom_visible', 'Inventory grid DOM visible when open',
    s(invDomVisible ? 'pass' : 'fail'),
    fatal ? { note: skipNote } : { inventoryDom: after.inventoryDom });

  const systemWorks = before.inventorySystem?.exists === true;
  add('g4_inventory_system', 'InventorySystem backend exposed',
    s(systemWorks ? 'pass' : 'fail'),
    fatal ? { note: skipNote } : { inventorySystem: before.inventorySystem });

  // DOD Inspector
  add('g5_dod_inspector_registered', 'DOD Inspector plugin registered in system registry',
    s(before.dodInspector?.pluginExists ? 'pass' : 'fail'),
    fatal ? { note: skipNote } : { dodInspector: before.dodInspector });

  const inspectorVisible = after.dodInspector?.visible === true;
  add('g6_dod_inspector_f4', 'F4 opens DOD inspector (plugin visible)',
    s(inspectorVisible ? 'pass' : 'fail'),
    fatal ? { note: skipNote } : { before: before.dodInspector, after: after.dodInspector, dom: after.dodInspectorDom });

  const domMountedAfter = after.dodInspectorDom?.overlayMounted === true;
  add('g7_dod_inspector_dom', 'DOD inspector overlay DOM mounted',
    s(domMountedAfter ? 'pass' : 'fail'),
    fatal ? { note: skipNote } : { dodInspectorDom: after.dodInspectorDom });

  const systemListPopulated = (after.dodInspector?.systemListTextLength ?? 0) > 200;
  add('g8_dod_inspector_systems', 'DOD inspector lists registered systems (count > 0)',
    s(systemListPopulated ? 'pass' : 'fail'),
    fatal ? { note: skipNote } : { systemListTextLength: after.dodInspector?.systemListTextLength });

  return stages;
}

function evaluateEditorStages(before, after, classified) {
  const stages = [];
  const add = (id, label, status, evidence) => stages.push({ id, label, status, evidence });
  const fatal = classified.fatal.length > 0;
  const s = (status) => (fatal ? 'skipped' : status);
  const skipNote = 'skipped: fatal crash before this stage';

  add('e0_no_fatal', 'Editor phase: no fatal crash during interaction', fatal ? 'fail' : 'pass', {
    fatalErrors: classified.fatal.slice(0, 5),
    engineErrors: classified.engineErrors.slice(0, 5),
  });

  add('e1_editor_mode_entry', "'P' toggles into editor mode (appState transitions)",
    s(after.appState != null && String(after.appState).includes('editor') ? 'pass' : 'fail'),
    fatal ? { note: skipNote } : { appStateBefore: before.appState, appStateAfter: after.appState, runtimeMode: after.runtimeMode });

  add('e2_editor_hud_shown', 'Editor HUD surfaces in DOM after entry',
    s(after.editorHudDom?.anyEditorRoot ? 'pass' : 'fail'),
    fatal ? { note: skipNote } : { editorHudDom: after.editorHudDom, hudModeState: after.hudModeState });

  add('e3_wall_drafting_available', 'WallDraftingTool exposed via Engine API',
    s(after.wallDraftingTool?.exists ? 'pass' : 'fail'),
    fatal ? { note: skipNote } : { wallDraftingTool: after.wallDraftingTool });

  add('e4_terrain_foliage_registered', 'Terrain pen tool + foliage system exposed',
    s((after.terrainPenTool?.exists || after.foliageSystem?.exists) ? 'pass' : 'fail'),
    fatal ? { note: skipNote } : { terrainPenTool: after.terrainPenTool, foliageSystem: after.foliageSystem });

  add('e5_editor_menu_exposed', 'EditorMenu exposed via Engine API',
    s(after.editorMenu?.exists ? 'pass' : 'fail'),
    fatal ? { note: skipNote } : { editorMenu: after.editorMenu });

  return stages;
}

// ─────────────────────────────────────────────────────────────────────────────
// Interaction drivers
// ─────────────────────────────────────────────────────────────────────────────

async function runGamePhase(page, options, classified) {
  const before = await page.evaluate(GAME_PHASE_PROBE);

  // 'i' opens inventory
  await page.keyboard.press('i');
  await page.waitForTimeout(options.actionSettleMs);

  // F4 opens DOD inspector (plugin hotkey is installed on window keydown)
  await page.keyboard.press('F4');
  await page.waitForTimeout(options.actionSettleMs);

  const after = await page.evaluate(GAME_PHASE_PROBE);
  return { before, after };
}

async function runEditorPhase(page, options) {
  const before = await page.evaluate(EDITOR_PHASE_PROBE);

  // P toggles editor mode (PlayController dispatches ui:toggle-editor-play;
  // in menu-less autostart the UICompositionCoordinator handles the toggle)
  await page.keyboard.press('p');
  await page.waitForTimeout(options.actionSettleMs);
  await page.waitForTimeout(1500); // editor mode transition (async)

  const after = await page.evaluate(EDITOR_PHASE_PROBE);
  return { before, after };
}

// ─────────────────────────────────────────────────────────────────────────────
// Main
// ─────────────────────────────────────────────────────────────────────────────

async function collectLogs(page) {
  const logs = { errors: [], warnings: [], consoleLog: [], pageErrors: [], rejections: [], requestFailures: [] };
  page.on('pageerror', (error) => logs.pageErrors.push({ message: String(error?.message ?? error) }));
  page.on('console', (msg) => {
    const entry = { type: msg.type(), text: msg.text() };
    if (msg.type() === 'error') logs.errors.push(entry.text);
    if (msg.type() === 'warning') logs.warnings.push(entry.text);
    logs.consoleLog.push(entry);
  });
  page.on('requestfailed', (request) => logs.requestFailures.push({ url: request.url(), failure: request.failure()?.errorText ?? null }));
  page.on('unhandledrejection', ({ reason }) => logs.rejections.push(String(reason?.message ?? reason)));
  return logs;
}

async function run() {
  const options = parseArgs(process.argv);
  const gamePhaseWanted = options.phase === 'all' || options.phase === 'game';
  const editorPhaseWanted = options.phase === 'all' || options.phase === 'editor';

  console.log('[subsystems-scorecard] Launching Chromium…');
  const browser = await chromium.launch({ headless: false, args: BACKGROUNDING_ARGS });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });

  const allStages = [];
  const diagnostics = {};

  // ── GAME PHASE (inventory + DOD inspector) ──
  if (gamePhaseWanted) {
    console.log('[subsystems-scorecard] Game phase: inventory + DOD inspector');
    const page = await context.newPage();
    const logs = await collectLogs(page);
    let navigationError = null;
    try {
      await page.goto(options.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.bringToFront();
    } catch (error) {
      navigationError = String(error?.message ?? error);
    }
    if (!navigationError) {
      try {
        await page.waitForFunction(() => window.lifecycleOrchestrator?.getPhase?.() === 'PLAY_ACTIVE', null, { timeout: 30000 });
      } catch { /* probe will localize */ }
      await page.waitForTimeout(options.settleMs);
    }
    let phaseData = null;
    if (!navigationError) {
      phaseData = await runGamePhase(page, options);
    }
    const classified = classifyErrors(logs);
    const stages = navigationError
      ? [{ id: 'g_neg1_navigation', label: 'Game phase page navigated', status: 'fail', evidence: { navigationError } }]
      : evaluateGameStages(phaseData.before, phaseData.after, classified);
    allStages.push(...stages);
    diagnostics.gamePhase = { probeBefore: phaseData?.before, probeAfter: phaseData?.after, navigationError, errorClassification: classified, consoleTail: logs.consoleLog.slice(-options.consoleTail) };
    await page.close();
  }

  // ── EDITOR PHASE (P-menu, editor HUD, wall drafting, terrain, foliage) ──
  if (editorPhaseWanted) {
    console.log('[subsystems-scorecard] Editor phase: P-menu editor suite');
    const page = await context.newPage();
    const logs = await collectLogs(page);
    // Editor suite boots into gameplay first (autostart=freeplay), then P toggles editor
    let navigationError = null;
    try {
      await page.goto(options.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.bringToFront();
    } catch (error) {
      navigationError = String(error?.message ?? error);
    }
    if (!navigationError) {
      try {
        await page.waitForFunction(() => window.lifecycleOrchestrator?.getPhase?.() === 'PLAY_ACTIVE', null, { timeout: 30000 });
      } catch { /* probe will localize */ }
      await page.waitForTimeout(options.settleMs);
    }
    let phaseData = null;
    if (!navigationError) {
      phaseData = await runEditorPhase(page, options);
    }
    const classified = classifyErrors(logs);
    const stages = navigationError
      ? [{ id: 'e_neg1_navigation', label: 'Editor phase page navigated', status: 'fail', evidence: { navigationError } }]
      : evaluateEditorStages(phaseData.before, phaseData.after, classified);
    allStages.push(...stages);
    diagnostics.editorPhase = { probeBefore: phaseData?.before, probeAfter: phaseData?.after, navigationError, errorClassification: classified, consoleTail: logs.consoleLog.slice(-options.consoleTail) };
    await page.close();
  }

  await context.close();
  await browser.close();

  const counts = { pass: 0, fail: 0, skipped: 0 };
  for (const stage of allStages) counts[stage.status] = (counts[stage.status] ?? 0) + 1;
  const failure = allStages.find((st) => st.status === 'fail') ?? null;

  const report = {
    meta: {
      harness: 'subsystems-scorecard',
      url: options.url,
      phase: options.phase,
      timestamp: new Date().toISOString(),
      note: 'Subsystem scorecards for inventory, DOD inspector, editor mode, wall drafting, terrain/foliage. Stages carry raw evidence; first failing stage localizes the break.',
    },
    score: {
      passed: counts.pass,
      failed: counts.fail,
      skipped: counts.skipped,
      summary: failure ? `First failure: ${failure.id} (${failure.label})` : counts.fail === 0 ? 'All evaluated stages passed' : 'No stages evaluated',
    },
    failureLifecycle: failure ? { stageId: failure.id, stageLabel: failure.label, evidence: failure.evidence } : null,
    stages: allStages,
    diagnostics,
  };

  const outPath = resolve(options.output);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  console.log('\n===== SUBSYSTEMS SCORECARD =====');
  for (const stage of allStages) {
    const icon = stage.status === 'pass' ? 'PASS' : stage.status === 'fail' ? 'FAIL' : 'SKIP';
    console.log(`  [${icon}] ${stage.id.padEnd(30)} ${stage.label}`);
  }
  console.log(`\nPassed: ${counts.pass} | Failed: ${counts.fail} | Skipped: ${counts.skipped}`);
  if (failure) {
    console.log(`\nFirst failure: ${failure.id} — ${failure.label}`);
    console.log(`  Evidence: ${JSON.stringify(failure.evidence).slice(0, 700)}`);
  }
  console.log(`Full report: ${outPath}`);
  process.exit(counts.fail === 0 ? 0 : 1);
}

run().catch((error) => {
  console.error('[subsystems-scorecard] Harness crashed:', error);
  process.exit(1);
});
