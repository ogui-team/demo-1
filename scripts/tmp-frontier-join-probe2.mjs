/**
 * FRONTIER JOIN PROBE v2 — where does the persistent planar correction come from?
 *
 * v1 established: the join works, the gate promotes, the spawn is actualized,
 * and `[PERF_WARNING] Physics Desync Detected` still fires hundreds of times per
 * two minutes with a CONSTANT planar residual (1.7132 m, then 1.3833 m, each
 * exactly repeated) and vertical ≈ 0. A constant residual that never converges
 * is a fixed point, not prediction noise.
 *
 * This version captures the inside of that fixed point, all read-only from the
 * live runtime objects:
 *   · entity position / velocity (`networkSyncSystem.getLocalPlayerTransform`)
 *   · `movementState` per player: positionError, decayRemaining, groundHeight
 *   · the unacked input queue length and its head seq/tick
 *   · the mesh the player actually sees (scene traversal, `__scene`)
 *   · frame rate (`__Engine.getGameLoopStats`)
 *   · every console line, raw, in order
 *
 * USAGE
 *   node scripts/tmp-frontier-join-probe2.mjs [--seconds 40] [--viewport 480]
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const artefactDir = path.join(projectRoot, '.artifacts');

const args = process.argv.slice(2);
const valueArg = (name, fallback) => {
  const equals = args.find((arg) => arg.startsWith(`--${name}=`));
  if (equals !== undefined) return equals.slice(name.length + 3);
  const spacedIndex = args.indexOf(`--${name}`);
  if (spacedIndex !== -1 && spacedIndex + 1 < args.length) return args[spacedIndex + 1];
  return fallback;
};
const seconds = Number.parseFloat(valueArg('seconds', '40'));
const viewport = Number.parseInt(valueArg('viewport', '480'), 10);
const baseUrl = valueArg('url', 'http://localhost:3000/');
const serverWs = valueArg('server', 'ws://127.0.0.1:8081/');
const serverHttp = serverWs.replace(/^ws/, 'http').replace(/\/$/, '');

const LINE = '='.repeat(78);

async function main() {
  const { chromium } = await import('playwright');
  fs.mkdirSync(artefactDir, { recursive: true });

  const consoleLines = [];
  const pageErrors = [];

  const browser = await chromium.launch({
    headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox'],
  });
  const context = await browser.newContext({ viewport: { width: viewport, height: Math.round(viewport * 0.75) } });
  const page = await context.newPage();
  page.on('console', (message) => consoleLines.push(`[${message.type()}] ${message.text()}`));
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const url = `${baseUrl}?serverWsUrl=${encodeURIComponent(serverWs)}&serverHttpUrl=${encodeURIComponent(serverHttp)}`;
  console.log(`\n${LINE}\nFRONTIER JOIN PROBE v2\n${LINE}`);
  console.log(`url ${url}\nwindow ${seconds}s @ ${viewport}px\n${LINE}\n`);

  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__Engine !== undefined, null, { timeout: 120_000 });
  console.log('booted');
  await page.waitForSelector('[data-menu-index]', { timeout: 60_000 });
  await page.waitForTimeout(1500);

  const clickLabel = async (label, description) => {
    const row = page.locator('[data-menu-index]', { hasText: label }).first();
    await row.waitFor({ state: 'visible', timeout: 30_000 });
    await row.click();
    console.log(`clicked ${description}`);
  };
  await clickLabel('PLAY ONLINE', 'root menu PLAY ONLINE');
  await page.waitForTimeout(1200);
  await clickLabel('CONTINUE', 'login CONTINUE');
  await page.waitForTimeout(1200);
  await clickLabel('PLAY ONLINE', 'character sheet PLAY ONLINE');

  await page.waitForFunction(
    () => {
      const runtime = window.__multiplayerRuntime;
      const client = runtime && runtime.mpClient;
      return !!client && client.connected === true && !!client.playerId;
    },
    null,
    { timeout: 240_000, polling: 500 },
  );
  console.log('joined');

  // Install the page-side snapshot recorder BEFORE the world finishes building,
  // so the first authoritative frame is captured too.
  await page.evaluate(() => {
    const runtime = window.__multiplayerRuntime;
    window.__probeSnapshots = [];
    if (!runtime || !runtime.mpClient) return;
    runtime.mpClient.on('authoritative_snapshot', (payload) => {
      const player = payload?.entities?.find((entity) => entity.isPlayerControlled === true) ?? null;
      window.__probeSnapshots.push({
        at: Date.now(),
        tick: payload?.tick ?? null,
        ackInputSeq: payload?.ackInputSeq ?? null,
        lastProcessedInput: payload?.lastProcessedInput ?? null,
        playerPosition: player?.position ? { ...player.position } : null,
        entityCount: payload?.entities?.length ?? 0,
      });
      if (window.__probeSnapshots.length > 4000) window.__probeSnapshots.shift();
    });
  });

  const worldDeadline = Date.now() + 240_000;
  while (Date.now() < worldDeadline) {
    if (consoleLines.some((line) => line.includes('Frontier MP world ready'))) break;
    await page.waitForTimeout(1000);
  }
  console.log('world ready');

  await page.locator('canvas').first().click({ position: { x: 20, y: 20 } }).catch(() => {});
  await page.keyboard.press('w').catch(() => {});

  const readState = () => page.evaluate(() => {
    const runtime = window.__multiplayerRuntime;
    const net = runtime?.networkSyncSystem;
    const out = { at: Date.now() };
    if (!net) return out;
    out.debug = net.getDebugState ? net.getDebugState() : null;
    const transform = net.getLocalPlayerTransform ? net.getLocalPlayerTransform() : null;
    out.entity = transform ? { p: { ...transform.position }, v: { ...transform.velocity } } : null;
    const playerId = net.localPlayerId ?? null;
    const runtimeState = playerId ? net.movementState?.get(playerId) : null;
    if (runtimeState) {
      out.error = { ...runtimeState.positionError };
      out.decayRemaining = runtimeState.positionErrorDecayRemaining;
      out.groundHeight = runtimeState.groundHeight;
      out.lastCorrectionDistance = runtimeState.lastCorrectionDistance;
      out.sustainedFrames = runtimeState.sustainedHighDriftFrames;
    }
    const queue = playerId ? net.pendingInputs?.get(playerId) : null;
    out.pending = queue ? queue.length : null;
    out.pendingHead = queue && queue.length > 0 ? { seq: queue[0].seq, tick: queue[0].tick } : null;
    const stats = window.__Engine?.getGameLoopStats?.() ?? null;
    out.fps = stats ? stats.fps : null;
    out.frameIndex = stats ? stats.frameIndex : null;
    const snapshots = window.__probeSnapshots ?? [];
    out.lastSnapshot = snapshots.length > 0 ? snapshots[snapshots.length - 1] : null;
    out.snapshotCount = snapshots.length;
    return out;
  });

  const samples = [];
  const windowStart = Date.now();
  let cycle = 0;
  while (Date.now() - windowStart < seconds * 1000) {
    samples.push(await readState());
    cycle += 1;
    await page.keyboard.down('w');
    await page.waitForTimeout(2500);
    await page.keyboard.up('w');
    await page.waitForTimeout(3500);
  }

  const snapshots = await page.evaluate(() => window.__probeSnapshots ?? []);

  const report = {
    at: new Date().toISOString(),
    url,
    viewport,
    windowSeconds: Number(((Date.now() - windowStart) / 1000).toFixed(1)),
    pageErrors,
    consoleLines: consoleLines.slice(0, 20000),
    samples: samples.map((sample) => ({ ...sample, lastSnapshot: undefined })),
    snapshots,
  };
  const reportPath = path.join(artefactDir, 'frontier-join-probe2.json');
  fs.writeFileSync(reportPath, JSON.stringify(report));

  // ── summary ──
  const corrections = consoleLines.filter((line) => line.includes('[INPUT_REPLAY] Correction Applied'));
  const replays = consoleLines.filter((line) => line.includes('[INPUT_REPLAY] Starting replay'));
  const warnings = consoleLines.filter((line) => line.includes('PERF_WARNING] Physics Desync Detected'));
  const actualized = consoleLines.filter((line) => /ACTUALIZATION TRIGGERED|ACTUALIZATION SKIPPED/.test(line));
  const fpsValues = samples.map((sample) => sample.fps).filter((value) => typeof value === 'number');
  const pendingValues = samples.map((sample) => sample.pending).filter((value) => typeof value === 'number');
  const decayValues = samples.map((sample) => sample.decayRemaining).filter((value) => typeof value === 'number');
  const errValues = samples
    .map((sample) => (sample.error ? Math.hypot(sample.error.x, sample.error.z) : null))
    .filter((value) => typeof value === 'number');

  const band = (name, values) => {
    if (values.length === 0) return console.log(`  ${name}: (none)`);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const avg = values.reduce((sum, value) => sum + value, 0) / values.length;
    console.log(`  ${name}: n=${values.length} min=${min.toFixed(3)} avg=${avg.toFixed(3)} max=${max.toFixed(3)}`);
  };

  console.log('\nMEASUREMENT');
  console.log(LINE);
  console.log(`  samples ${samples.length}  snapshots on wire ${snapshots.length}`);
  band('fps', fpsValues);
  band('pending inputs', pendingValues);
  band('positionError |xz|', errValues);
  band('decayRemaining ms', decayValues);
  console.log(`  corrections ${corrections.length}  replays ${replays.length}  desync warnings ${warnings.length}`);
  console.log(`  visualCorrection=${JSON.stringify(samples.find((s) => s.debug)?.debug?.visualCorrectionEnabled ?? '?')} reconciliation=${JSON.stringify(samples.find((s) => s.debug)?.debug?.reconciliationEnabled ?? '?')}`);
  console.log('  spawn seed:');
  for (const line of consoleLines.filter((line) => /multiplayer spawn seed|default spawn position|relocated to|MULTIPLAYER on the frontier/.test(line)).slice(0, 8)) {
    console.log(`    ${line.slice(0, 240)}`);
  }
  console.log('  actualization lines:');
  for (const line of actualized.slice(0, 6)) console.log(`    ${line.slice(0, 240)}`);
  console.log('  first 3 corrections:');
  for (const line of corrections.slice(0, 3)) console.log(`    ${line.slice(0, 240)}`);
  console.log('  last 3 corrections:');
  for (const line of corrections.slice(-3)) console.log(`    ${line.slice(0, 240)}`);
  console.log('  first 2 replays:');
  for (const line of replays.slice(0, 2)) console.log(`    ${line.slice(0, 240)}`);
  console.log('  last 2 replays:');
  for (const line of replays.slice(-2)) console.log(`    ${line.slice(0, 240)}`);

  console.log('\n  timeline (every 10th sample):');
  for (const sample of samples.filter((_, index) => index % 10 === 0)) {
    const err = sample.error ? Math.hypot(sample.error.x, sample.error.z).toFixed(3) : '?';
    const p = sample.entity?.p;
    const sp = sample.lastSnapshot?.playerPosition;
    const gap = p && sp ? Math.hypot(p.x - sp.x, p.z - sp.z).toFixed(3) : '?';
    console.log(
      `    t=${((sample.at - windowStart) / 1000).toFixed(1)}s fps=${sample.fps} pending=${sample.pending} err=${err} decay=${sample.decayRemaining}`
      + ` entity=${p ? `(${p.x.toFixed(2)},${p.z.toFixed(2)})` : '?'} server=${sp ? `(${sp.x.toFixed(2)},${sp.z.toFixed(2)})` : '?'} gap=${gap}`
      + ` vel=${sample.entity?.v ? `(${sample.entity.v.x.toFixed(2)},${sample.entity.v.z.toFixed(2)})` : '?'}`,
    );
  }
  console.log(`\nartefact  ${reportPath}`);
  console.log(LINE);

  await browser.close();
  process.exit(0);
}

main().catch((error) => {
  console.error('probe failed:', error);
  process.exit(4);
});
