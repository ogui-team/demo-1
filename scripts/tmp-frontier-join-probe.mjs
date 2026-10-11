/**
 * FRONTIER JOIN PROBE — does joining the shared frontier produce the reported
 * spawn/desync symptom, and at which step does the spawn go wrong?
 *
 * WHAT IT DRIVES
 *   A real headless Chromium against the real dev server, through the real
 *   front door: menu → PLAY ONLINE → CONTINUE → character screen → PLAY ONLINE.
 *   The room is hosted beforehand by `scripts/tmp-frontier-room.mjs`, so this
 *   join is a LATE join — the state the report describes.
 *
 * WHAT IT COLLECTS
 *   Every console line, then reports:
 *     · which spawn the client seeded at launch (`GameLaunch … default spawn`)
 *     · how the local player was actualized (source + latency)
 *     · every `INPUT_REPLAY Correction Applied` with planar / vertical split
 *     · every `PERF_WARNING Physics Desync Detected`
 *     · the client transform vs the server's authoritative position, sampled
 *       from the live runtime objects (`window.__multiplayerRuntime`)
 *
 * USAGE
 *   node scripts/tmp-frontier-join-probe.mjs [--seconds 120] [--url http://localhost:3000/]
 *        [--server ws://127.0.0.1:8081/] [--headed]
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
const headed = args.includes('--headed');
const seconds = Number.parseFloat(valueArg('seconds', '120'));
const baseUrl = valueArg('url', 'http://localhost:3000/');
const serverWs = valueArg('server', 'ws://127.0.0.1:8081/');
const serverHttp = serverWs.replace(/^ws/, 'http').replace(/\/$/, '');

const LINE = '='.repeat(78);

async function main() {
  let chromium;
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    console.error('playwright is not installed');
    process.exit(2);
  }

  fs.mkdirSync(artefactDir, { recursive: true });

  const consoleLines = [];
  const pageErrors = [];

  const browser = await chromium.launch({
    headless: !headed,
    args: [
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--enable-unsafe-swiftshader',
      '--disable-gpu-sandbox',
    ],
  });
  // A small viewport on purpose: the probe renders through SwiftShader, and the
  // frontier world's fill rate is not what is under measurement. The join, the
  // spawn seed and the reconciliation numbers are.
  const context = await browser.newContext({ viewport: { width: 800, height: 600 } });
  const page = await context.newPage();
  page.on('console', (message) => {
    consoleLines.push(`[${message.type()}] ${message.text()}`);
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const url = `${baseUrl}?serverWsUrl=${encodeURIComponent(serverWs)}&serverHttpUrl=${encodeURIComponent(serverHttp)}`;
  console.log(`\n${LINE}`);
  console.log('FRONTIER JOIN PROBE');
  console.log(LINE);
  console.log(`url        ${url}`);
  console.log(`window     ${seconds}s`);
  console.log(LINE + '\n');

  const pageStart = Date.now();
  await page.goto(url, { waitUntil: 'domcontentloaded' });

  // ── Boot ────────────────────────────────────────────────────────────────
  const booted = await page
    .waitForFunction(() => window.__Engine !== undefined, null, { timeout: 120_000 })
    .then(() => true)
    .catch(() => false);
  if (!booted) {
    console.error('the engine never published __Engine');
    for (const message of pageErrors) console.error(`  pageerror: ${message}`);
    for (const line of consoleLines.slice(-30)) console.error(`  ${line}`);
    await browser.close();
    process.exit(3);
  }
  console.log(`booted in ${((Date.now() - pageStart) / 1000).toFixed(1)}s`);

  // Wait for the menu's DOM list, then click through the real flow.
  await page.waitForSelector('[data-menu-index]', { timeout: 60_000 });
  await page.waitForTimeout(1500);

  const clickLabel = async (label, description) => {
    const row = page.locator('[data-menu-index]', { hasText: label }).first();
    await row.waitFor({ state: 'visible', timeout: 30_000 });
    const text = (await row.innerText()).replace(/\s+/g, ' ').slice(0, 60);
    await row.click();
    console.log(`clicked ${description}: "${text}"`);
  };

  await clickLabel('PLAY ONLINE', 'root menu PLAY ONLINE');
  await page.waitForTimeout(1200);
  await clickLabel('CONTINUE', 'login CONTINUE');
  await page.waitForTimeout(1200);
  await clickLabel('PLAY ONLINE', 'character sheet PLAY ONLINE');

  // ── Join + world build ──────────────────────────────────────────────────
  const joinDeadline = Date.now() + 240_000;
  const joined = await page
    .waitForFunction(
      () => {
        const runtime = window.__multiplayerRuntime;
        const client = runtime && runtime.mpClient;
        return !!client && client.connected === true && !!client.playerId;
      },
      null,
      { timeout: 240_000, polling: 500 },
    )
    .then(() => true)
    .catch(() => false);
  if (!joined) {
    console.error('never joined the shared frontier');
    for (const line of consoleLines.slice(-40)) console.error(`  ${line}`);
    await browser.close();
    process.exit(3);
  }
  console.log(`joined in ${((Date.now() - pageStart) / 1000).toFixed(1)}s (deadline budget ${((joinDeadline - pageStart) / 1000).toFixed(0)}s)`);

  // The world build is async and staged; its own line is the completion signal.
  // Polled on the Node side because the console stream lives here.
  const worldBuildDeadline = Date.now() + 240_000;
  while (Date.now() < worldBuildDeadline) {
    if (consoleLines.some((line) => line.includes('Frontier MP world ready'))) break;
    if (consoleLines.some((line) => line.includes('Frontier build failed'))) break;
    await page.waitForTimeout(1000);
  }
  const worldReady = consoleLines.some((line) => line.includes('Frontier MP world ready'));
  console.log(`world ready: ${worldReady} (join→ready ${((Date.now() - pageStart) / 1000).toFixed(1)}s)`);
  const buildFailure = consoleLines.find((line) => line.includes('Frontier build failed'));
  if (buildFailure) console.log(`  !! ${buildFailure}`);

  // ── Sampled window ──────────────────────────────────────────────────────
  // Real pointer input: the engine reads keys off the window, and a context-less
  // page swallows the first one.
  await page.locator('canvas').first().click({ position: { x: 40, y: 40 } }).catch(() => {});
  await page.keyboard.press('w').catch(() => {});

  const samples = [];
  const sample = async () => {
    const reading = await page.evaluate(() => {
      const runtime = window.__multiplayerRuntime;
      if (!runtime) return null;
      const client = runtime.mpClient;
      const net = runtime.networkSyncSystem;
      const transform = typeof net?.getLocalPlayerTransform === 'function' ? net.getLocalPlayerTransform() : null;
      const snapshot = typeof client?.getLastAuthoritativeSnapshot === 'function' ? client.getLastAuthoritativeSnapshot() : null;
      const serverPlayer = snapshot?.entities?.find((entity) => entity.isPlayerControlled === true) ?? null;
      const bootstrap = runtime.worldRuntime?.getLocalPlayerBootstrapCoordinator?.();
      return {
        at: Date.now(),
        connected: client?.connected === true,
        playerId: client?.playerId ?? null,
        gate: runtime.syncGateState ?? null,
        awaitingSpawn: bootstrap ? bootstrap.isAwaitingAuthoritativeSpawn() : null,
        actualizationState: bootstrap ? bootstrap.getActualizationState() : null,
        clientPosition: transform ? { ...transform.position } : null,
        clientVelocity: transform ? { ...transform.velocity } : null,
        serverPosition: serverPlayer?.position ? { ...serverPlayer.position } : null,
        serverTick: snapshot?.tick ?? null,
      };
    });
    return reading;
  };

  const walk = async (ms) => {
    await page.keyboard.down('w');
    await page.waitForTimeout(ms);
    await page.keyboard.up('w');
  };

  const windowStart = Date.now();
  let walkCycles = 0;
  while (Date.now() - windowStart < seconds * 1000) {
    const reading = await sample();
    if (reading) samples.push(reading);
    // 4 s of forward input every 10 s: walking is the state the report
    // describes ("player walks forward, gets snapped back").
    walkCycles += 1;
    await walk(4000);
    await page.waitForTimeout(6000);
  }

  // ── Report ──────────────────────────────────────────────────────────────
  const spawnSeed = consoleLines.filter((line) => /using default spawn position|using pinned PlayerSpawnPoint/.test(line));
  const actualizations = consoleLines.filter((line) => /ACTUALIZATION TRIGGERED|ACTUALIZATION SKIPPED|PLAYER SPAWN REQUEST|LOCAL PLAYER FOUND/.test(line));
  const corrections = consoleLines.filter((line) => line.includes('[INPUT_REPLAY] Correction Applied'));
  const desyncs = consoleLines.filter((line) => line.includes('PERF_WARNING] Physics Desync Detected'));
  const replays = consoleLines.filter((line) => line.includes('[INPUT_REPLAY] Starting replay'));
  const adopts = consoleLines.filter((line) => line.includes('DESYNC_CRITICAL'));
  const warnings = consoleLines.filter((line) => line.startsWith('[warning]'));

  const numeric = (pattern) => (text) => {
    const match = text.match(pattern);
    return match === null ? null : Number.parseFloat(match[1]);
  };
  const planarOf = numeric(/planar:\s*([0-9.]+)/);
  const verticalOf = numeric(/vertical:\s*(-?[0-9.]+)/);
  const distanceOf = numeric(/correctionDistance:\s*([0-9.]+)/);

  const parsedCorrections = corrections.map((line) => ({
    line,
    distance: distanceOf(line),
    planar: planarOf(line),
    vertical: verticalOf(line),
  }));

  const planarValues = parsedCorrections.map((entry) => entry.planar).filter((value) => value !== null);

  const report = {
    at: new Date().toISOString(),
    url,
    serverWs,
    walkCycles,
    windowSeconds: Number(((Date.now() - windowStart) / 1000).toFixed(1)),
    pageErrors,
    spawnSeedLines: spawnSeed.slice(0, 20),
    actualizationLines: actualizations.slice(0, 20),
    counts: {
      consoleLines: consoleLines.length,
      corrections: corrections.length,
      replays: replays.length,
      desyncWarnings: desyncs.length,
      criticalAdoptions: adopts.length,
      warnings: warnings.length,
    },
    corrections: parsedCorrections.slice(0, 400),
    desyncs: desyncs.slice(0, 40),
    samples: samples.slice(-400),
  };

  const reportPath = path.join(artefactDir, 'frontier-join-probe.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));

  console.log('\nMEASUREMENT');
  console.log(LINE);
  console.log(`  window             ${report.windowSeconds}s (${walkCycles} walk cycles)`);
  console.log(`  console lines      ${report.counts.consoleLines}`);
  console.log(`  corrections        ${report.counts.corrections}`);
  console.log(`  replays started    ${report.counts.replays}`);
  console.log(`  desync warnings    ${report.counts.desyncWarnings}`);
  console.log(`  critical adoptions ${report.counts.criticalAdoptions}`);
  if (planarValues.length > 0) {
    const sorted = [...planarValues].sort((a, b) => a - b);
    console.log(`  planar correction  min ${sorted[0].toFixed(2)}  median ${sorted[Math.floor(sorted.length / 2)].toFixed(2)}  max ${sorted[sorted.length - 1].toFixed(2)} m`);
  }
  console.log('\n  spawn seed:');
  for (const line of report.spawnSeedLines) console.log(`    ${line.slice(0, 200)}`);
  console.log('\n  actualization:');
  for (const line of report.actualizationLines) console.log(`    ${line.slice(0, 220)}`);

  // The client-vs-server distance over the window, from the live runtime.
  console.log('\n  sampled client vs server:');
  for (const reading of samples.filter((_, index) => index % 6 === 0).slice(-12)) {
    if (!reading.clientPosition || !reading.serverPosition) {
      console.log(`    gate=${reading.gate} awaiting=${reading.awaitingSpawn} state=${reading.actualizationState} client=${JSON.stringify(reading.clientPosition)} server=${JSON.stringify(reading.serverPosition)}`);
      continue;
    }
    const gap = Math.hypot(
      reading.clientPosition.x - reading.serverPosition.x,
      reading.clientPosition.y - reading.serverPosition.y,
      reading.clientPosition.z - reading.serverPosition.z,
    );
    console.log(
      `    gate=${reading.gate} client=(${reading.clientPosition.x.toFixed(1)}, ${reading.clientPosition.y.toFixed(1)}, ${reading.clientPosition.z.toFixed(1)})`
      + ` server=(${reading.serverPosition.x.toFixed(1)}, ${reading.serverPosition.y.toFixed(1)}, ${reading.serverPosition.z.toFixed(1)})`
      + ` gap=${gap.toFixed(2)}m tick=${reading.serverTick}`,
    );
  }

  if (report.pageErrors.length > 0) {
    console.log('\n  PAGE ERRORS:');
    for (const message of report.pageErrors.slice(0, 10)) console.log(`    ${message}`);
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
