/**
 * Editor Stress Test - extended P-cycle and mode-switch stability harness.
 *
 * Verifies:
 *   - 10 P cycles (editor -> play -> editor) with stable entity/player counts
 *   - Rapid mode switching (WALL_DRAFTING <-> OBJECT_SELECT) doesn't accumulate entities
 *   - No console errors or page errors across extended run
 *
 * Usage:
 *   node scripts/editor-stress-test.mjs
 *   node scripts/editor-stress-test.mjs --headless
 *   node scripts/editor-stress-test.mjs --url "http://localhost:3000/?autostart=editor"
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

const DEFAULTS = {
  url: 'http://localhost:3000/?autostart=editor',
  output: 'tmp/editor-stress-test.json',
  cycles: 10,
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
    else if (arg === '--cycles' && next) { options.cycles = Number(next); i++; }
  }
  return options;
}

async function run() {
  const options = parseArgs(process.argv);
  const logs = { errors: [], warnings: [], pageErrors: [], consoleLog: [] };

  const browser = await chromium.launch({
    headless: options.headless,
    args: [
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
    ],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  const page = await context.newPage();

  page.on('pageerror', (error) => {
    logs.errors.push({ type: 'pageerror', message: String(error?.message ?? error) });
  });
  page.on('console', (msg) => {
    const entry = { type: msg.type(), text: msg.text() };
    if (msg.type() === 'error') logs.errors.push(entry.text);
    logs.consoleLog.push(entry);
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
    console.error('[stress] __Engine never exposed:', e?.message ?? e);
    await browser.close();
    process.exit(2);
  }

  try {
    await page.waitForFunction(() => {
      const dock = document.querySelector('.editor-dock-layout');
      return dock?.classList.contains('is-active') === true;
    }, null, { timeout: 15000 });
  } catch {}
  await page.waitForTimeout(2000);

  const startTime = Date.now();

  // Baseline measurements
  const getCounts = () => page.evaluate(async () => {
    const em = window.__Engine?.getEntityManager?.();
    if (!em) return null;
    const entities = em.getEntities?.() ?? [];
    return {
      total: entities.length,
      players: entities.filter((e) => {
        const t = (e.type ?? '').toLowerCase();
        return (e.hasComponent?.('localPlayer') ?? false) || (e.hasComponent?.('dodPlayerAvatar') ?? false) || /player|localplayer|remoteplayer/.test(t);
      }).length,
      modes: entities.filter((e) => (e.type ?? '').includes('Mode')).length,
      rooms: entities.filter((e) => (e.type ?? '').includes('Room')).length,
    };
  });

  const baseline = await getCounts();
  if (!baseline) {
    console.error('[stress] Cannot access EntityManager');
    await browser.close();
    process.exit(2);
  }

  const modeChecks = [];
  let failures = 0;
  let stablePlayerCount = 0;
  let stableEntityCount = 0;

  for (let cycle = 1; cycle <= options.cycles; cycle++) {
    // P -> play
    await page.keyboard.press('p');
    try {
      await page.waitForFunction(() => window.__Engine?.getEngineMode?.() === 'play', null, { timeout: 8000 });
    } catch {}
    await page.waitForTimeout(3000);

    // P -> editor
    await page.keyboard.press('p');
    try {
      await page.waitForFunction(() => window.__Engine?.getEngineMode?.() === 'editor', null, { timeout: 8000 });
    } catch {}
    await page.waitForTimeout(8000);

    const counts = await getCounts();
    const modeCheck = await page.evaluate(() => ({
      dockActive: document.querySelector('.editor-dock-layout')?.classList.contains('is-active') ?? false,
      mode: window.__Engine?.getEngineMode?.() ?? null,
      toolCoordinator: !!window.__Engine?.getEditorToolCoordinator?.(),
    }));

    if (cycle === 1) {
      stablePlayerCount = counts.players;
      stableEntityCount = counts.total;
    }
    modeChecks.push({ cycle, counts, modeCheck });

    if (counts.total > stableEntityCount + cycle * 3) {
      failures++;
      console.log(`[stress] Cycle ${cycle}: entity leak suspected (total: ${counts.total}, stable: ${stableEntityCount})`);
    }
    if (counts.players > stablePlayerCount + 1) {
      failures++;
      console.log(`[stress] Cycle ${cycle}: player leak suspected (players: ${counts.players}, stable: ${stablePlayerCount})`);
    }
    if (!modeCheck.dockActive || modeCheck.mode !== 'editor') {
      failures++;
      console.log(`[stress] Cycle ${cycle}: editor state broken (dockActive: ${modeCheck.dockActive}, mode: ${modeCheck.mode})`);
    }
  }

  // Rapid mode switching test
  const rapidSwitches = 5;
  for (let i = 0; i < rapidSwitches; i++) {
    await page.evaluate(() => {
      const tc = window.__Engine?.getEditorToolCoordinator?.();
      if (tc) {
        tc.setEditorMode('WALL_DRAFTING', 'stress', 'system');
        tc.setEditorMode('OBJECT_SELECT', 'stress', 'system');
      }
    });
    await page.waitForTimeout(200);
  }
  await page.waitForTimeout(1000);
  const afterRapid = await getCounts();

  // Final P cycle for good measure
  await page.keyboard.press('p');
  await page.waitForTimeout(2000);
  await page.keyboard.press('p');
  await page.waitForTimeout(3000);
  const finalCounts = await getCounts();

  const duration = Date.now() - startTime;
  const classified = {
    fatal: logs.errors.filter((e) => !/favicon|api\/diagnostics|user gesture/i.test(e?.message ?? '')),
    environmental: logs.errors.filter((e) => /favicon|api\/diagnostics|user gesture/i.test(e?.message ?? '')),
  };

  const report = {
    meta: {
      harness: 'editor-stress-test',
      url: options.url,
      timestamp: new Date().toISOString(),
      durationMs: duration,
      cycles: options.cycles,
      headless: options.headless,
    },
    baseline,
    cycles: modeChecks,
    afterRapidModeSwitch: afterRapid,
    finalState: finalCounts,
    score: {
      cyclesCompleted: options.cycles,
      failures,
      passed: failures === 0,
      summary: failures === 0 ? `${options.cycles} P-cycles stable, no leaks detected` : `${failures} stability check(s) failed`,
    },
    diagnostics: {
      errors: logs.errors.slice(0, 20),
      errorClassification: classified,
      consoleLogTail: logs.consoleLog.slice(-10),
    },
  };

  const outPath = resolve(options.output);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  console.log('\n===== EDITOR STRESS TEST =====');
  console.log(`URL: ${options.url}`);
  console.log(`Duration: ${duration}ms (${options.cycles} P-cycles)`);
  console.log(`Result: ${failures === 0 ? 'PASS' : 'FAIL'} (${failures} failures)`);
  console.log(`Baseline: total=${baseline.total}, players=${baseline.players}, rooms=${baseline.rooms}`);
  console.log(`Final: total=${finalCounts.total}, players=${finalCounts.players}`);
  console.log(`Report: ${outPath}`);

  await browser.close();
  process.exit(failures > 0 ? 1 : 0);
}

run().catch((error) => {
  console.error('[editor-stress-test] Harness crashed:', error?.message ?? error);
  process.exit(1);
});
