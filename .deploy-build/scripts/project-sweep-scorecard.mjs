/**
 * Project Sweep Scorecard — full-system census.
 *
 * Enumerates every system declared in the corridor manifest
 * (client/src/4-runtime/runtime/bootstrap/systemRegistration.ts) and verifies,
 * per system, three layers of exposure:
 *   1. kernel public registry (listSystems() from 1-kernel PublicSystemRegistry)
 *   2. Engine.getSystemRegistry() phase registry (getSystemIds/getSystem)
 *   3. Engine facade getters where they exist (spot-checked core set)
 *
 * The output is one row per system with raw evidence — a machine-checkable
 * map of what the "second registry / binding gap" still hides. This is the
 * project-wide extension of the subsystems scorecard methodology.
 *
 * Usage:
 *   node scripts/project-sweep-scorecard.mjs
 *   node scripts/project-sweep-scorecard.mjs --url "http://localhost:3000/?autostart=freeplay" --output tmp/project-sweep.json
 */

import { chromium } from 'playwright';
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

const BACKGROUNDING_ARGS = [
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
];

const DEFAULTS = {
  url: 'http://localhost:3000/?autostart=freeplay',
  output: 'tmp/project-sweep-scorecard.json',
  manifestPath: 'client/src/4-runtime/runtime/bootstrap/systemRegistration.ts',
  settleMs: 8000,
};

function parseArgs(argv) {
  const options = { ...DEFAULTS };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--url' && next) { options.url = next; i++; }
    else if (arg === '--output' && next) { options.output = next; i++; }
    else if (arg === '--manifest' && next) { options.manifestPath = next; i++; }
  }
  return options;
}

/** Extract system ids from the corridor manifest source. */
function extractManifestIds(manifestPath) {
  const source = readFileSync(resolve(manifestPath), 'utf8');
  const ids = [];
  const re = /id:\s*'([a-zA-Z0-9_-]+)'/g;
  let match;
  while ((match = re.exec(source)) !== null) {
    ids.push(match[1]);
  }
  return [...new Set(ids)];
}

// Plain function taking ids as its parameter: page.evaluate(fn, arg) passes
// the argument through serialization (closures do NOT transfer).
function CENSUS_PROBE(declaredIds) {
  const w = window;
  const Engine = w.__Engine ?? null;
  const safe = (fn) => {
    try { return { ok: true, value: fn() }; }
    catch (error) { return { ok: false, error: String(error?.message ?? error) }; }
  };

  // Kernel public registry (module singleton — where corridor registers),
  // accessed through the Engine facade read-only bridge.
  const engineList = safe(() => Engine?.listKernelRegisteredSystems?.() ?? null);
  const publicIds = Array.isArray(engineList.value)
    ? engineList.value.map((s) => s?.name).filter(Boolean)
    : null;

  // Phase registry (bindEngineContext's systemRegistry)
  const phaseRegistry = Engine?.getSystemRegistry?.() ?? null;
  const phaseIds = phaseRegistry ? safe(() => phaseRegistry.getSystemIds?.() ?? null) : { ok: false, error: 'no phase registry' };

  // Engine facade getters (spot-check the core set)
  const facadeProbe = {
    playController: safe(() => Boolean(Engine?.getPlayController?.())),
    inputRouter: safe(() => Boolean(Engine?.getInputRouter?.())),
    inputManager: safe(() => Boolean(Engine?.getInputManager?.())),
    inventoryGridUI: safe(() => Boolean(Engine?.getInventoryGridUI?.())),
    toolbarSystem: safe(() => Boolean(Engine?.getToolbarSystem?.())),
    wallDraftingTool: safe(() => Boolean(Engine?.getWallDraftingTool?.())),
    editorMenu: safe(() => Boolean(Engine?.getEditorMenu?.())),
    entityManager: safe(() => Boolean(Engine?.getEntityManager?.())),
    stateManager: safe(() => Boolean(Engine?.getStateManagerInstance?.())),
    networkSyncSystem: safe(() => Boolean(Engine?.getNetworkSyncSystem?.())),
  };

  const rows = {};
  for (const id of declaredIds) {
    rows[id] = {
      inPublicRegistry: publicIds ? publicIds.includes(id) : null,
      inPhaseRegistry: Array.isArray(phaseIds.value) ? phaseIds.value.includes(id) : null,
      phaseGetSystem: phaseRegistry ? safe(() => Boolean(phaseRegistry.getSystem?.(id))) : { ok: false, error: 'no registry' },
    };
  }

  return {
    time: new Date().toISOString(),
    publicRegistryCount: publicIds ? publicIds.length : null,
    phaseRegistryCount: Array.isArray(phaseIds.value) ? phaseIds.value.length : null,
    facadeProbe,
    rows,
    rawPublicIds: publicIds,
    rawPhaseIds: Array.isArray(phaseIds.value) ? phaseIds.value : null,
  };
}

async function run() {
  const options = parseArgs(process.argv);
  if (!existsSync(resolve(options.manifestPath))) {
    console.error(`[project-sweep] Manifest not found: ${options.manifestPath}`);
    process.exit(1);
  }
  const declaredIds = extractManifestIds(options.manifestPath);
  console.log(`[project-sweep] ${declaredIds.length} systems declared in manifest`);

  console.log('[project-sweep] Launching Chromium…');
  const browser = await chromium.launch({ headless: false, args: BACKGROUNDING_ARGS });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const logs = { errors: [], consoleLog: [] };
  page.on('console', (msg) => {
    if (msg.type() === 'error') logs.errors.push(msg.text());
    logs.consoleLog.push({ type: msg.type(), text: msg.text() });
  });
  page.on('pageerror', (error) => logs.errors.push(`pageerror: ${String(error?.message ?? error)}`));

  let navigationError = null;
  try {
    await page.goto(options.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.bringToFront();
    try {
      await page.waitForFunction(() => window.lifecycleOrchestrator?.getPhase?.() === 'PLAY_ACTIVE', null, { timeout: 30000 });
    } catch { /* probe localizes */ }
    await page.waitForTimeout(options.settleMs);
  } catch (error) {
    navigationError = String(error?.message ?? error);
  }

  const census = navigationError
    ? null
    : await page.evaluate(CENSUS_PROBE, declaredIds);
  await page.close();
  await context.close();
  await browser.close();

  // ── Build per-system stage rows ──
  const stages = [];
  if (navigationError) {
    stages.push({ id: 'sweep_navigation', label: 'Page navigated', status: 'fail', evidence: { navigationError } });
  } else if (census) {
    for (const id of declaredIds) {
      const row = census.rows[id] ?? {};
      const inPublic = row.inPublicRegistry === true;
      const inPhase = row.inPhaseRegistry === true;
      const status = inPublic || inPhase ? 'pass' : 'fail';
      stages.push({
        id: `sys_${id}`,
        label: `System "${id}" registered (public: ${inPublic ? '✓' : '✗'} / phase: ${inPhase ? '✓' : '✗'})`,
        status,
        evidence: {
          inPublicRegistry: row.inPublicRegistry,
          inPhaseRegistry: row.inPhaseRegistry,
          phaseGetSystem: row.phaseGetSystem,
        },
      });
    }
  }

  const counts = { pass: 0, fail: 0 };
  for (const stage of stages) counts[stage.status] = (counts[stage.status] ?? 0) + 1;

  const report = {
    meta: {
      harness: 'project-sweep-scorecard',
      url: options.url,
      manifest: options.manifestPath,
      declaredSystemCount: declaredIds.length,
      timestamp: new Date().toISOString(),
      note: 'Census sweep: every corridor-manifest system checked against both registries (kernel public singleton + Engine phase registry) with raw evidence. Facade getter spot-check included.',
    },
    score: {
      passed: counts.pass,
      failed: counts.fail,
      summary: `${counts.pass}/${stages.length} manifest systems reachable via a registry`,
    },
    registrySummary: {
      publicRegistryCount: census?.publicRegistryCount ?? null,
      phaseRegistryCount: census?.phaseRegistryCount ?? null,
      facadeProbe: census?.facadeProbe ?? null,
      rawPublicIds: census?.rawPublicIds ?? null,
      rawPhaseIds: census?.rawPhaseIds ?? null,
    },
    missingFromBothRegistries: stages.filter((s) => s.status === 'fail').map((s) => s.id.replace(/^sys_/, '')),
    stages,
    diagnostics: {
      navigationError,
      engineErrors: logs.errors.slice(0, 20),
      consoleTail: logs.consoleLog.slice(-80),
    },
  };

  const outPath = resolve(options.output);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  console.log('\n===== PROJECT SWEEP SCORECARD =====');
  console.log(`Declared systems: ${declaredIds.length}`);
  console.log(`Public registry: ${census?.publicRegistryCount ?? '?'} | Phase registry: ${census?.phaseRegistryCount ?? '?'}`);
  const missing = report.missingFromBothRegistries;
  console.log(`\nRegistered (either registry): ${counts.pass}/${stages.length}`);
  if (missing.length > 0) {
    console.log(`\nMISSING from both registries (${missing.length}):`);
    for (const id of missing) console.log(`  - ${id}`);
  }
  console.log(`\nFacade getters exposed: ${JSON.stringify(census?.facadeProbe ?? null)}`);
  console.log(`\nFull report: ${outPath}`);
  process.exit(missing.length === 0 ? 0 : 1);
}

run().catch((error) => {
  console.error('[project-sweep] Harness crashed:', error);
  process.exit(1);
});
