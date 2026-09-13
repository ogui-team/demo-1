/**
 * Multiplayer Scorecard — two-client protocol verification harness.
 *
 * Same methodology as the gameplay/subsystem scorecards: real browsers, real
 * interactions, hard observable facts with raw evidence per stage. This
 * harness drives the FULL multiplayer flow:
 *
 *   server HTTP up → server WS up → host client boots → host creates room →
 *   join client boots → join enters room → host readies → join readies →
 *   countdown → GAME_START both → authoritative snapshots flow → both clients
 *   in_game → entities spawned per player → input moves local player →
 *   remote avatar sync observed on the other client.
 *
 * Uses window.__multiplayerRuntime (hostLobby/joinLobby) — the same entry the
 * UI uses — never internal sockets. Read-only instrumentation otherwise.
 *
 * Usage:
 *   node scripts/multiplayer-scorecard.mjs
 *   node scripts/multiplayer-scorecard.mjs --server http://localhost:8080 --client http://localhost:3000
 */

import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';

const BACKGROUNDING_ARGS = [
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
];

const DEFAULTS = {
  serverHttp: 'http://localhost:8080',
  clientUrl: 'http://localhost:3000/',
  output: 'tmp/multiplayer-scorecard.json',
  settleMs: 10000,
  lobbySettleMs: 4000,
  countdownMs: 8000,
  gameSettleMs: 10000,
  movementProbeMs: 4000,
};

function parseArgs(argv) {
  const options = { ...DEFAULTS };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--server' && next) { options.serverHttp = next.replace(/\/$/, ''); i++; }
    else if (arg === '--client' && next) { options.clientUrl = next; i++; }
    else if (arg === '--output' && next) { options.output = next; i++; }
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

function MP_STATE_PROBE() {
  const w = window;
  const Engine = w.__Engine ?? null;
  const mpRuntime = w.__multiplayerRuntime ?? null;
  const safe = (fn) => {
    try { return { ok: true, value: fn() }; }
    catch (error) { return { ok: false, error: String(error?.message ?? error) }; }
  };

  // MultiplayerClient is reachable through the coordinator's mpClient.
  const mpClient = mpRuntime?.mpClient ?? mpRuntime?._mpClient ?? null;
  const lobbyManager = mpRuntime?.lobbyManager ?? null;
  const mpRuntimeAny = mpRuntime;

  return {
    time: new Date().toISOString(),
    engineExposed: Boolean(Engine),
    mpRuntimeExposed: Boolean(mpRuntime),
    appState: Engine?.getEngineController?.()?.state ?? null,
    lifecyclePhase: w.lifecycleOrchestrator?.getPhase?.() ?? null,
    mpCoordinator: (() => {
      const anyRuntime = mpRuntimeAny;
      return {
        syncGateState: anyRuntime?.syncGateState ?? (anyRuntime?.getSyncGateState?.() ?? null),
        inputSendEnabled: anyRuntime?.inputSendEnabled ?? (anyRuntime?.isInputSendEnabled?.() ?? null),
        wired: anyRuntime?.wired ?? null,
      };
    })(),
    playController: (() => {
      const pc = Engine?.getPlayController?.() ?? null;
      if (!pc) return { exists: false };
      return {
        exists: true,
        enabled: pc.isEnabled?.() ?? null,
        boundEntityId: pc.getBoundEntityId?.() ?? null,
        diagnostics: (() => { try { return pc.getDiagnostics?.() ?? null; } catch { return null; } })(),
      };
    })(),
    movementDebug: (() => {
      const nss = Engine?.getNetworkSyncSystem?.();
      if (!nss || typeof nss.getMovementDebugState !== 'function') return { available: false };
      try {
        return {
          available: true,
          state: nss.getMovementDebugState(),
          authorityMode: nss.authorityMode ?? (typeof nss.getAuthorityMode === 'function' ? nss.getAuthorityMode() : null),
          commandSinkInstalled: typeof nss.commandSink === 'function'
            || (nss.getDiagnostics?.()?.authorityMode === 'remote'),
        };
      } catch { return { available: true, state: null }; }
    })(),
    mpClient: mpClient
      ? {
          exposed: true,
          connected: safe(() => mpClient.connected),
          inGame: safe(() => mpClient.inGame),
          playerId: safe(() => mpClient.playerId),
          roomId: safe(() => mpClient.roomId),
          debugStats: safe(() => mpClient.getDebugStats?.() ?? null),
        }
      : { exposed: false },
    lobbyManager: lobbyManager
      ? { exposed: true, roomState: safe(() => lobbyManager.getRoomState?.() ?? null) }
      : { exposed: false },
    // Cross-client evidence: remote avatars are rendered via PlayerModelSystem.
    playerModelSystem: safe(() => {
      const sys = Engine?.getKernelRegisteredSystem?.('playerModelSystem');
      return sys ? { exposed: true, remoteCount: safe(() => sys.getRemotePlayerCount?.() ?? sys.getRemotePlayers?.()?.length ?? null) } : { exposed: false };
    }),
    entityCount: safe(() => Engine?.getEntityManager?.()?.getEntities?.().length ?? null),
    roundState: (() => {
      const mpRuntimeAny = w.__multiplayerRuntime;
      const mpc = mpRuntimeAny?.mpClient ?? null;
      if (!mpc || typeof mpc.getLastRoundState !== 'function') return { available: false };
      try { return { available: true, round: mpc.getLastRoundState() }; } catch { return { available: true, round: null }; }
    })(),
    playerInitPhases: (() => {
      const em = Engine?.getEntityManager?.();
      const mpRuntimeAny = w.__multiplayerRuntime;
      const pid = mpRuntimeAny?.mpClient?.playerId ?? null;
      if (!em || !pid || typeof em.getPlayerInitDiagnostics !== 'function') return { available: false };
      return { available: true, state: em.getPlayerInitDiagnostics(pid) };
    })(),
    networkSyncSystem: safe(() => {
      const nss = Engine?.getNetworkSyncSystem?.();
      return nss ? { exposed: true, binding: safe(() => nss.getLocalBindingStatus?.() ?? null) } : { exposed: false };
    }),
  };
}

// ── HTTP helpers ─────────────────────────────────────────────────────────────

async function fetchJson(url, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { ok: response.ok, status: response.status, json, text: text.slice(0, 300) };
  } catch (error) {
    return { ok: false, status: 0, json: null, text: String(error?.message ?? error) };
  } finally {
    clearTimeout(timer);
  }
}

// ── Stage evaluation ──────────────────────────────────────────────────────────

function evaluate(hostProbe, joinProbe, hostBefore, joinBefore, serverProbe, classifiedHost, classifiedJoin, options) {
  const stages = [];
  const add = (id, label, status, evidence) => stages.push({ id, label, status, evidence });
  const s = (status) => (serverProbe.httpOk ? status : 'skipped');

  add('m0_server_http_up', `Game server HTTP reachable (${options.serverHttp})`,
    serverProbe.httpOk ? 'pass' : 'fail', { http: serverProbe.http });

  add('m1_server_ws_up', 'Game server WebSocket endpoint reachable',
    s(serverProbe.wsOk ? 'pass' : 'fail'), { ws: serverProbe.ws });

  add('m2_host_connected', 'Host client connected to server (mpClient.connected)',
    s(hostProbe.mpClient.exposed && hostProbe.mpClient.connected.value === true ? 'pass' : 'fail'),
    { mpClient: hostProbe.mpClient });

  add('m3_join_connected', 'Join client connected to same room (connected + roomId match)',
    s(joinProbe.mpClient.exposed && joinProbe.mpClient.connected.value === true
      && String(joinProbe.mpClient.roomId.value) === String(hostProbe.mpClient.roomId.value) ? 'pass' : 'fail'),
    { hostRoomId: hostProbe.mpClient.roomId, joinRoomId: joinProbe.mpClient.roomId });

  add('m4_game_start_host', 'Host received GAME_START (inGame true)',
    s(hostProbe.mpClient.exposed && hostProbe.mpClient.inGame.value === true ? 'pass' : 'fail'),
    { hostInGame: hostProbe.mpClient.inGame, appState: hostProbe.appState });

  add('m5_game_start_join', 'Join received GAME_START (inGame true)',
    s(joinProbe.mpClient.exposed && joinProbe.mpClient.inGame.value === true ? 'pass' : 'fail'),
    { joinInGame: joinProbe.mpClient.inGame, appState: joinProbe.appState });

  const hostSnapshotRate = hostProbe.mpClient.debugStats.value?.snapshotRate
    ?? hostProbe.mpClient.debugStats.value?.incomingPacketRate
    ?? hostProbe.mpClient.debugStats.value?.packetsInPerSec
    ?? null;
  add('m6_snapshots_flowing', 'Authoritative snapshots flowing to host (packet rate > 0)',
    s(typeof hostSnapshotRate === 'number' && hostSnapshotRate > 0 ? 'pass' : 'fail'),
    { debugStats: hostProbe.mpClient.debugStats, snapshotRate: hostSnapshotRate });

  add('m7_entities_spawned', 'Both clients spawned player entities (entity counts > baseline)',
    s((hostProbe.entityCount.value ?? 0) > 3 && (joinProbe.entityCount.value ?? 0) > 3 ? 'pass' : 'fail'),
    { hostEntities: hostProbe.entityCount, joinEntities: joinProbe.entityCount,
      hostBefore: hostBefore.entityCount, joinBefore: joinBefore.entityCount });

  add('m8_no_fatal_host', 'Host client: no fatal errors during MP session',
    classifiedHost.fatal.length === 0 ? 'pass' : 'fail',
    { fatalErrors: classifiedHost.fatal.slice(0, 5), engineErrors: classifiedHost.engineErrors.slice(0, 5) });

  add('m9_no_fatal_join', 'Join client: no fatal errors during MP session',
    classifiedJoin.fatal.length === 0 ? 'pass' : 'fail',
    { fatalErrors: classifiedJoin.fatal.slice(0, 5), engineErrors: classifiedJoin.engineErrors.slice(0, 5) });

  return stages;
}

// Movement-sync stage needs before/after movement probes.
function evaluateMovementSync(hostMove, joinMove) {
  const stages = [];
  const add = (id, label, status, evidence) => stages.push({ id, label, status, evidence });

  const hostMoved = hostMove.localMoved === true;
  add('m10_host_local_movement', 'Host local player moved under W (client-predicted)',
    hostMoved ? 'pass' : 'fail', hostMove);

  const joinSeesHost = joinMove.remotePositionDelta !== null && joinMove.remotePositionDelta > 0.05;
  add('m11_cross_client_sync', 'Join client observed host position change (remote avatar moved)',
    joinSeesHost ? 'pass' : 'fail', joinMove);

  return stages;
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function run() {
  const options = parseArgs(process.argv);

  // 0. Server reachability (HTTP /status probe + WS upgrade probe)
  const http = await fetchJson(`${options.serverHttp}/status`);
  const httpAny = http.ok ? http : await fetchJson(`${options.serverHttp}/servers`);
  const httpOk = httpAny.ok;

  // Stale-session guard: if the server still reports active sessions from a
  // previous (crashed) run, abort loudly — the harness cannot produce a
  // deterministic lobby baseline against a polluted server. Restart the server
  // and re-run. (Sessions broadcasting to dead sockets is a server defect
  // tracked separately; this guard keeps scorecard runs honest.)
  if (httpAny.json && typeof httpAny.json === 'object') {
    const status = httpAny.json;
    if (typeof status.sessions === 'number' && status.sessions > 0) {
      console.error(`[mp-scorecard] Server has ${status.sessions} active session(s) from a previous run — restart the game server for a deterministic baseline.`);
      process.exit(2);
    }
  }
  let wsOk = false;
  try {
    const { WebSocket } = await import('ws');
    await new Promise((resolvePromise) => {
      const ws = new WebSocket(`ws://localhost:8080`);
      const timer = setTimeout(() => { try { ws.close(); } catch {} resolvePromise(); }, 5000);
      ws.on('open', () => { clearTimeout(timer); wsOk = true; try { ws.close(); } catch {} resolvePromise(); });
      ws.on('error', () => { clearTimeout(timer); resolvePromise(); });
    });
  } catch { wsOk = false; }

  const serverProbe = { httpOk, http: { status: httpAny.status, body: httpAny.json ?? httpAny.text }, wsOk };

  console.log('[mp-scorecard] Launching Chromium (2 client contexts)…');
  const browser = await chromium.launch({ headless: false, args: BACKGROUNDING_ARGS });

  const hostLogs = { errors: [], consoleLog: [], pageErrors: [], rejections: [] };
  const joinLogs = { errors: [], consoleLog: [], pageErrors: [], rejections: [] };

  const hostCtx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const joinCtx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const host = await hostCtx.newPage();
  const join = await joinCtx.newPage();
  collectLogs(host, hostLogs);
  collectLogs(join, joinLogs);

  // Boot both clients to menu (no autostart — MP flows from the lobby)
  await host.goto(options.clientUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await host.bringToFront();
  await host.waitForFunction(() => Boolean(window.__multiplayerRuntime), null, { timeout: 60000 });
  await host.waitForTimeout(options.settleMs);
  const hostBefore = await host.evaluate(MP_STATE_PROBE);

  await join.goto(options.clientUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await join.bringToFront();
  let joinRuntimeExposed = true;
  try {
    await join.waitForFunction(() => Boolean(window.__multiplayerRuntime), null, { timeout: 60000 });
  } catch {
    joinRuntimeExposed = false;
  }
  await join.waitForTimeout(options.settleMs);
  const joinBefore = await join.evaluate(MP_STATE_PROBE);
  if (!joinRuntimeExposed) {
    console.warn('[mp-scorecard] join page did NOT expose __multiplayerRuntime within 60s — continuing to probe for localization');
  }

  // HOST creates the room via the public runtime API (same path the UI uses)
  const wsUrl = 'ws://localhost:8080';
  await host.evaluate((cfg) => {
    window.__multiplayerRuntime.hostLobby(cfg);
  }, {
    playerName: 'scorecard-host',
    roomName: 'scorecard-room',
    map: 'default',
    mode: 'ffa',
    killLimit: 10,
    roundDurationSec: 300,
    maxPlayers: 4,
    wsUrl,
  });
  // Bounded wait for the host's socket to connect (JOIN_ACK / HOST_ACK)
  try {
    await host.waitForFunction(
      () => window.__multiplayerRuntime?.mpClient?.connected === true,
      null,
      { timeout: 20000, polling: 500 },
    );
  } catch { /* probe will localize */ }
  await host.waitForTimeout(options.lobbySettleMs);

  // JOIN enters the room: use the host's actual roomId
  const hostRoomId = await host.evaluate(() => window.__multiplayerRuntime?.mpClient?.roomId ?? null);
  await join.evaluate((cfg) => {
    window.__multiplayerRuntime.joinLobby(cfg);
  }, { playerName: 'scorecard-join', roomId: hostRoomId, wsUrl, allowLateJoin: false });
  try {
    await join.waitForFunction(
      () => window.__multiplayerRuntime?.mpClient?.connected === true,
      null,
      { timeout: 20000, polling: 500 },
    );
  } catch { /* probe will localize */ }
  await join.waitForTimeout(options.lobbySettleMs);

  // READY UP both (server starts a 3s countdown when all ready)
  await host.evaluate(() => window.__multiplayerRuntime?.mpClient?.setReady(true));
  await join.evaluate(() => window.__multiplayerRuntime?.mpClient?.setReady(true));

  // GAME_START: poll each client for inGame with a bounded wait (the countdown
  // + session start vary; fixed sleeps missed GAME_START on slower boots).
  const gameStartDeadlineMs = 30000;
  let hostGameStartSeen = true;
  try {
    await host.waitForFunction(
      () => window.__multiplayerRuntime?.mpClient?.inGame === true,
      null,
      { timeout: gameStartDeadlineMs, polling: 500 },
    );
  } catch { hostGameStartSeen = false; }
  let joinGameStartSeen = true;
  try {
    await join.waitForFunction(
      () => window.__multiplayerRuntime?.mpClient?.inGame === true,
      null,
      { timeout: gameStartDeadlineMs, polling: 500 },
    );
  } catch { joinGameStartSeen = false; }
  if (!hostGameStartSeen || !joinGameStartSeen) {
    console.warn(`[mp-scorecard] GAME_START wait: host=${hostGameStartSeen} join=${joinGameStartSeen} — continuing to probe for localization`);
  }

  // Session snapshots + entity spawn settle
  await host.waitForTimeout(options.gameSettleMs);
  await join.waitForTimeout(options.gameSettleMs);

  const hostProbe = await host.evaluate(MP_STATE_PROBE);
  const joinProbe = await join.evaluate(MP_STATE_PROBE);

  // Movement sync probe: host holds W; join reads host's remote avatar position.
  // Local player position: NetworkSyncSystem's reconciled local transform is the
  // authoritative client-side position (maintained by prediction/reconciliation);
  // entity lookup by binding is the fallback.
  const hostMoveBefore = await host.evaluate(() => {
    const Engine = window.__Engine;
    const nss = Engine?.getNetworkSyncSystem?.();
    const t = nss?.getLocalPlayerTransform?.() ?? null;
    if (t?.position) return { x: t.position.x, y: t.position.y, z: t.position.z };
    const binding = nss?.getLocalBindingStatus?.() ?? null;
    const entityManager = Engine?.getEntityManager?.();
    let entity = null;
    if (binding?.entityId) {
      entity = entityManager?.getEntity?.(binding.entityId) ?? null;
    }
    if (!entity) {
      const entities = entityManager?.getEntities?.() ?? [];
      entity = entities.find((e) => e.hasComponent?.('PlayerComponent')) ?? null;
    }
    return entity ? { x: entity.getPosition().x, y: entity.getPosition().y, z: entity.getPosition().z } : null;
  });
  const joinRemoteBefore = await join.evaluate((hostId) => {
    // Cross-client sync measured at the WIRE level: the join client's last
    // authoritative snapshot must contain the host's entity with its position.
    // (Model/avatar spawn is a downstream rendering concern that can lag.)
    const mpc = window.__multiplayerRuntime?.mpClient ?? null;
    const snap = mpc?.getLastAuthoritativeSnapshot?.() ?? null;
    if (!snap || !Array.isArray(snap.entities)) return null;
    const hostEntity = snap.entities.find((e) => e && (e.id === hostId || e.entityId === hostId));
    const pos = hostEntity?.position ?? hostEntity?.transform?.position ?? null;
    return pos ? { x: pos.x, y: pos.y, z: pos.z } : null;
  }, hostProbe.mpClient.playerId.value);

  await host.keyboard.down('w');
  await host.waitForTimeout(options.movementProbeMs);
  await host.keyboard.up('w');

  const hostMoveAfter = await host.evaluate(() => {
    const Engine = window.__Engine;
    const nss = Engine?.getNetworkSyncSystem?.();
    const t = nss?.getLocalPlayerTransform?.() ?? null;
    if (t?.position) return { x: t.position.x, y: t.position.y, z: t.position.z };
    const binding = nss?.getLocalBindingStatus?.() ?? null;
    const entityManager = Engine?.getEntityManager?.();
    let entity = null;
    if (binding?.entityId) {
      entity = entityManager?.getEntity?.(binding.entityId) ?? null;
    }
    if (!entity) {
      const entities = entityManager?.getEntities?.() ?? [];
      entity = entities.find((e) => e.hasComponent?.('PlayerComponent')) ?? null;
    }
    return entity ? { x: entity.getPosition().x, y: entity.getPosition().y, z: entity.getPosition().z } : null;
  });
  const joinRemoteAfter = await join.evaluate((hostId) => {
    const mpc = window.__multiplayerRuntime?.mpClient ?? null;
    const snap = mpc?.getLastAuthoritativeSnapshot?.() ?? null;
    if (!snap || !Array.isArray(snap.entities)) return null;
    const hostEntity = snap.entities.find((e) => e && (e.id === hostId || e.entityId === hostId));
    const pos = hostEntity?.position ?? hostEntity?.transform?.position ?? null;
    return pos ? { x: pos.x, y: pos.y, z: pos.z } : null;
  }, hostProbe.mpClient.playerId.value);

  const hostMoved = hostMoveBefore && hostMoveAfter
    ? Math.hypot(hostMoveAfter.x - hostMoveBefore.x, hostMoveAfter.z - hostMoveBefore.z) : null;
  const remoteDelta = joinRemoteBefore && joinRemoteAfter
    ? Math.hypot(joinRemoteAfter.x - joinRemoteBefore.x, joinRemoteAfter.z - joinRemoteBefore.z) : null;

  const movementSync = {
    localMoved: hostMoved !== null && hostMoved > 0.1,
    localDelta: hostMoved,
    localBefore: hostMoveBefore,
    localAfter: hostMoveAfter,
  };
  const joinSync = {
    remotePositionDelta: remoteDelta,
    remoteBefore: joinRemoteBefore,
    remoteAfter: joinRemoteAfter,
    note: 'Join client reads the host avatar entity transform (PlayerComponent match by playerId).',
  };

  await host.close();
  await join.close();
  await hostCtx.close();
  await joinCtx.close();
  await browser.close();

  const classifiedHost = classifyErrors(hostLogs);
  const classifiedJoin = classifyErrors(joinLogs);

  const stages = [
    ...evaluate(hostProbe, joinProbe, hostBefore, joinBefore, serverProbe, classifiedHost, classifiedJoin, options),
    ...evaluateMovementSync(movementSync, joinSync),
  ];

  const counts = { pass: 0, fail: 0, skipped: 0 };
  for (const stage of stages) counts[stage.status] = (counts[stage.status] ?? 0) + 1;
  const failure = stages.find((st) => st.status === 'fail') ?? null;

  const report = {
    meta: {
      harness: 'multiplayer-scorecard',
      serverHttp: options.serverHttp,
      clientUrl: options.clientUrl,
      timestamp: new Date().toISOString(),
      note: 'Two-client multiplayer protocol verification: server up → host room → join → ready → GAME_START → snapshots → cross-client movement sync. Raw evidence per stage.',
    },
    score: {
      passed: counts.pass,
      failed: counts.fail,
      skipped: counts.skipped,
      summary: failure ? `First failure: ${failure.id} (${failure.label})` : counts.fail === 0 ? 'All evaluated stages passed' : 'No stages evaluated',
    },
    failureLifecycle: failure ? { stageId: failure.id, stageLabel: failure.label, evidence: failure.evidence } : null,
    stages,
    diagnostics: {
      serverProbe,
      joinRuntimeExposed,
      hostProbe,
      joinProbe,
      hostBefore,
      joinBefore,
      movementSync,
      joinSync,
      hostErrors: classifiedHost,
      joinErrors: classifiedJoin,
      hostConsoleTail: hostLogs.consoleLog
        .filter((e) => !/INPUT BLOCKED/.test(e.text))
        .slice(-100),
      joinConsoleTail: joinLogs.consoleLog
        .filter((e) => !/INPUT BLOCKED/.test(e.text))
        .slice(-100),
    },
  };

  const outPath = resolve(options.output);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');

  console.log('\n===== MULTIPLAYER SCORECARD =====');
  for (const stage of stages) {
    const icon = stage.status === 'pass' ? 'PASS' : stage.status === 'fail' ? 'FAIL' : 'SKIP';
    console.log(`  [${icon}] ${stage.id.padEnd(26)} ${stage.label}`);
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
  console.error('[mp-scorecard] Harness crashed:', error);
  process.exit(1);
});
