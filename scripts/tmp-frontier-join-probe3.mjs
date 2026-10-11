/**
 * FRONTIER JOIN PROBE v3 — the per-frame dynamics inside one snapshot interval.
 *
 * v1/v2 established: a CONSTANT planar residual (1.500000000000003 m, exactly,
 * for hundreds of snapshots) between client entity and server position while
 * the player walks, vertical 0, gate promoted, spawn actualized, fps 4-7 under
 * SwiftShader. `positionError` is armed per snapshot and decayed per frame, so
 * the residual only stays constant if something re-advances the client by exactly
 * what the decay pulls back.
 *
 * This probe installs a rAF recorder in the page BEFORE the world finishes
 * building, so every frame's full picture is captured: entity position and
 * velocity, the whole `movementState` runtime (positionError, decay, ground),
 * the unacked input queue, and the frame's own stats. Snapshots are recorded
 * from the mpClient event stream with their arrival timestamps, so the two
 * streams can be aligned to the millisecond.
 *
 * USAGE
 *   node scripts/tmp-frontier-join-probe3.mjs [--seconds 30] [--viewport 400]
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
const seconds = Number.parseFloat(valueArg('seconds', '30'));
const viewport = Number.parseInt(valueArg('viewport', '400'), 10);
const serverWs = valueArg('server', 'ws://127.0.0.1:8081/');
const serverHttp = serverWs.replace(/^ws/, 'http').replace(/\/$/, '');

const LINE = '='.repeat(78);

async function main() {
  const { chromium } = await import('playwright');
  fs.mkdirSync(artefactDir, { recursive: true });

  const consoleLines = [];
  const browser = await chromium.launch({
    headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-gpu-sandbox'],
  });
  const context = await browser.newContext({ viewport: { width: viewport, height: Math.round(viewport * 0.75) } });
  const page = await context.newPage();
  page.on('console', (message) => consoleLines.push(`[${message.type()}] ${message.text()}`));

  const url = `http://localhost:3000/?serverWsUrl=${encodeURIComponent(serverWs)}&serverHttpUrl=${encodeURIComponent(serverHttp)}`;
  console.log(`\n${LINE}\nFRONTIER JOIN PROBE v3 (per-frame dynamics)\n${LINE}`);
  console.log(`url ${url}\nwindow ${seconds}s @ ${viewport}px\n${LINE}\n`);

  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__Engine !== undefined, null, { timeout: 120_000 });
  await page.waitForSelector('[data-menu-index]', { timeout: 60_000 });
  await page.waitForTimeout(1500);

  // Keyboard, not clicks: the auth HUD panel is an overlay that can appear at
  // any moment and intercept pointer events on the menu rows (observed: the
  // CONTINUE row became unclickable for 30 s straight). The menu's own key
  // handler is on window and the flow is Enter, Enter, Enter from the root.
  const blurAndEnter = async () => {
    await page.locator('canvas').first().click({ position: { x: 20, y: 20 } }).catch(() => {});
    await page.keyboard.press('Enter');
    await page.waitForTimeout(1500);
  };
  console.log('navigating: root PLAY ONLINE → CONTINUE → character PLAY ONLINE');
  await blurAndEnter();
  await blurAndEnter();
  await blurAndEnter();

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

  await page.evaluate(() => {
    const runtime = window.__multiplayerRuntime;
    const net = runtime?.networkSyncSystem;
    if (!net) return;
    window.__probeFrames = [];
    window.__probeSnapshots = [];
    runtime.mpClient.on('authoritative_snapshot', (payload) => {
      const player = payload?.entities?.find((entity) => entity.isPlayerControlled === true) ?? null;
      window.__probeSnapshots.push({
        at: Date.now(),
        tick: payload?.tick ?? null,
        ackInputSeq: payload?.ackInputSeq ?? null,
        lastProcessedInput: payload?.lastProcessedInput ?? null,
        playerPosition: player?.position ? { ...player.position } : null,
      });
    });
    // Record the frame BEFORE the render, and again AFTER, so a decay that runs
    // inside the engine update is visible as a move between two samples of the
    // same frame index.
    const record = (mark) => {
      const playerId = net.localPlayerId ?? null;
      const transform = net.getLocalPlayerTransform ? net.getLocalPlayerTransform() : null;
      const runtimeState = playerId ? net.movementState?.get(playerId) : null;
      const queue = playerId ? net.pendingInputs?.get(playerId) : null;
      const stats = window.__Engine?.getGameLoopStats?.() ?? null;
      window.__probeFrames.push({
        at: Date.now(),
        mark,
        frameIndex: stats?.frameIndex ?? null,
        fps: stats?.fps ?? null,
        p: transform ? { ...transform.position } : null,
        v: transform ? { ...transform.velocity } : null,
        err: runtimeState ? { ...runtimeState.positionError } : null,
        decay: runtimeState?.positionErrorDecayRemaining ?? null,
        pending: queue ? queue.length : null,
        grounded: runtimeState?.isAirborne === false,
        lastCorrectionTick: runtimeState?.lastCorrectionTick ?? null,
      });
      if (window.__probeFrames.length > 8000) window.__probeFrames.shift();
    };
    const loop = () => {
      record('pre');
      requestAnimationFrame(() => {
        record('post');
        requestAnimationFrame(loop);
      });
    };
    requestAnimationFrame(loop);
  });

  const worldDeadline = Date.now() + 240_000;
  while (Date.now() < worldDeadline) {
    if (consoleLines.some((line) => line.includes('Frontier MP world ready'))) break;
    await page.waitForTimeout(1000);
  }
  console.log('world ready');

  await page.locator('canvas').first().click({ position: { x: 20, y: 20 } }).catch(() => {});
  await page.keyboard.press('w').catch(() => {});

  const windowStart = Date.now();
  while (Date.now() - windowStart < seconds * 1000) {
    await page.keyboard.down('w');
    await page.waitForTimeout(2000);
    await page.keyboard.up('w');
    await page.waitForTimeout(1500);
  }

  const frames = await page.evaluate(() => window.__probeFrames ?? []);
  const snapshots = await page.evaluate(() => window.__probeSnapshots ?? []);
  const report = { at: new Date().toISOString(), url, viewport, frames, snapshots, consoleLines: consoleLines.slice(0, 8000) };
  const reportPath = path.join(artefactDir, 'frontier-join-probe3.json');
  fs.writeFileSync(reportPath, JSON.stringify(report));

  const corrections = consoleLines.filter((line) => line.includes('[INPUT_REPLAY] Correction Applied'));
  console.log('\nMEASUREMENT');
  console.log(LINE);
  console.log(`  frames ${frames.length}  snapshots ${snapshots.length}  corrections ${corrections.length}`);
  const dists = corrections.map((line) => {
    const match = line.match(/correctionDistance:\s*([0-9.e+-]+)/);
    return match ? Number.parseFloat(match[1]) : null;
  }).filter((value) => value !== null);
  const uniq = [...new Set(dists.map((value) => value.toFixed(6)))];
  console.log(`  distinct correction distances: ${uniq.length} → ${uniq.slice(0, 12).join(', ')}`);

  console.log('\n  aligned timeline (every 15th frame + every 6th snapshot):');
  const merged = [
    ...frames.filter((_, index) => index % 15 === 0).map((frame) => ({ kind: 'frame', ...frame })),
    ...snapshots.filter((_, index) => index % 6 === 0).map((snapshot) => ({ kind: 'snap', ...snapshot })),
  ].sort((left, right) => left.at - right.at);
  for (const entry of merged.slice(0, 90)) {
    if (entry.kind === 'frame') {
      const err = entry.err ? Math.hypot(entry.err.x, entry.err.z).toFixed(3) : '?';
      console.log(
        `    f#${String(entry.frameIndex).padStart(5)} ${entry.mark} fps=${entry.fps} p=${entry.p ? `(${entry.p.x.toFixed(2)},${entry.p.z.toFixed(2)})` : '?'} v=${entry.v ? `(${entry.v.x.toFixed(2)},${entry.v.z.toFixed(2)})` : '?'} err=${err} decay=${entry.decay} pend=${entry.pending}`,
      );
    } else {
      console.log(
        `    SNAP tick=${entry.tick} ack=${entry.ackInputSeq} lp=${entry.lastProcessedInput} server=${entry.playerPosition ? `(${entry.playerPosition.x.toFixed(2)},${entry.playerPosition.z.toFixed(2)})` : '?'}`,
      );
    }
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
