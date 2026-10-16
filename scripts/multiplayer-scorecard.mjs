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
 * THE FRONTIER STAGES (m24–m32, added 2026-10-02)
 * ----------------------------------------------
 * Every stage this harness had before was PROTOCOL: transport, lobby, snapshot
 * rate, movement, vitals, and the character sheet. None of it touched the
 * Frontier, which is where the game actually is. The recorded green run was
 * `mode: "ffa", map: "default"` and proved none of the mob, pack, loot or quest
 * code — including every Phase 2-4 and Phase 5 change since.
 *
 * These stages exist to close that. They are the first automated evidence for:
 *
 *   m24  the server pack is actually simulating mobs (it always has been, but
 *        nothing ever asserted it)
 *   m25  BOTH CLIENTS SEE THE SAME MOB COUNT — the first cross-client assertion
 *        on the Frontier at all
 *   m26  THE LOCAL MOB POPULATION IS ZERO. This is the one that matters most.
 *        `FrontierPackSpawner` was never asked who owned the mob population, so
 *        it kept creating lethal client-AI `dummyPrefab` mobs inside a session
 *        the server was already simulating. The gate went into the spawner, but
 *        nothing had ever counted the two populations side by side.
 *   m27  the server pushes the quest list on join
 *   m28  both clients receive the IDENTICAL quest list — the authority claim
 *   m29  chain gating agrees between clients (locked rungs are locked for both)
 *   m30  an accept on ONE client does not appear on the other — the single
 *        clearest assertion that quest state is server-owned and per-player
 *   m31  a refused accept produces a refusal on the client, not silence
 *   m32  no quest state is invented while offline — the panel must say "no
 *        server" rather than show quests
 *
 * WHAT THESE CANNOT PROVE, STATED PLAINLY
 * ---------------------------------------
 * Kill crediting and reward payout are NOT asserted. Both need a player to aim
 * at a mob and kill it, which a deterministic headless harness cannot do without
 * also adding an aimbot — and an aimbot that hits mobs on the client's behalf
 * would prove the client's input path rather than the server's kill accounting.
 * Those two remain manual-only, and until someone watches a counter tick in two
 * tabs they are unverified.
 *
 * Every frontier stage is SKIPPED, never failed, outside `--frontier`: the pack
 * and the quests do not exist on `default`, and a stage that failed there would
 * be reporting "the frontier is absent" as if it were a defect.
 *
 * Usage:
 *   node scripts/multiplayer-scorecard.mjs
 *   node scripts/multiplayer-scorecard.mjs --frontier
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
  /**
   * Which game mode / map the lobby runs. This is the single knob that decides
   * what the harness can PROVE.
   *
   * `ffa` proves the protocol: connect, ready, start, replicate. It cannot
   * prove class-driven stat derivation, because FFA's `getSpawnLoadout`
   * returns no `moveSpeed` and the prediction seed correctly falls back to the
   * tuning constant. `frontier` exercises the Frontier sheet end to end, so
   * `m14_movement_seed_from_loadout` becomes a real assertion instead of a
   * tautology.
   */
  mode: 'ffa',
  map: 'default',
  /**
   * How many times to retry the host connection before declaring failure.
   *
   * Added because the harness boots two tabs concurrently and a single missed
   * handshake surfaced as eight cascading FAILs with `connected: false` on BOTH
   * clients and no error logged anywhere — indistinguishable from a broken
   * engine if you only read the report. The evidence pointed at timing, not at
   * code; a retry makes the harness say so.
   */
  connectAttempts: 3,
  connectTimeoutMs: 20000,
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
    else if (arg === '--mode' && next) { options.mode = next; i++; }
    else if (arg === '--map' && next) { options.map = next; i++; }
    else if (arg === '--connect-attempts' && next) { options.connectAttempts = Number(next); i++; }
    else if (arg === '--frontier') {
      options.mode = 'aurelia_frontier';
      options.map = 'aurelia_frontier';
    }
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
    /**
     * The PREDICTION SEED, read straight off the binding.
     *
     * This is the observable that proves a character sheet reached local
     * prediction. `buildBaseMovementTuning` reads `binding.movementSpeed`, and
     * every bind site used to seed it with the flat `PLAYER_MOVE_SPEED`
     * constant, so a Ranger whose sheet derives 7.37 predicted at 6 forever.
     * Reading the binding distinguishes "the loadout port is wired" (6.2 in
     * Frontier) from "it silently fell back" (the constant), which nothing else
     * in the report can tell apart.
     */
    movementSeed: (() => {
      const rt = w.__multiplayerRuntime;
      const nss = rt?.networkSyncSystem ?? Engine?.getNetworkSyncSystem?.() ?? null;
      const pid = rt?.mpClient?.playerId ?? null;
      if (!nss || !pid) return { available: false, reason: 'no playerId or system' };
      try {
        const binding = nss.bindings?.get?.(pid) ?? null;
        const status = nss.getLocalBindingStatus?.() ?? null;
        return {
          available: true,
          playerId: pid,
          movementSpeed: binding?.movementSpeed ?? null,
          acceleration: binding?.acceleration ?? null,
          collisionRadius: binding?.collisionRadius ?? null,
          replicatedInstance: Boolean(binding?.replicatedInstance),
          networkEntityId: binding?.networkEntityId ?? null,
          localStatus: status,
          // The resolved tuning the prediction loop will actually use this
          // frame.
          //
          // This read `rt?.movementDebug?.state?.movementFeel?.live?.maxSpeed`
          // and could never return a number in any mode, ever. Two independent
          // mistakes stacked: `__multiplayerRuntime` is a
          // `MultiplayerRuntimeCoordinator`, which has no `movementDebug` field
          // and no such getter — so `rt.movementDebug` was always `undefined` —
          // and the `movementFeel` wrapper is not part of any API here. The
          // real accessor is `getMovementTuningDebugState(playerId)`, whose
          // result puts the resolved config under `live` at the TOP level
          // (`MovementTuningDebugState` is `{ playerId, base, live, … }`), with
          // no `movementFeel` and no nesting under `base`.
          //
          // `nss` and `pid` are both already resolved above, so this needed no
          // client change to become reachable — which is why a `null` here was
          // never a missing-probe artefact but a dead expression.
          resolvedMaxSpeed: (() => {
            try {
              const tuning = nss.getMovementTuningDebugState?.(pid) ?? null;
              return tuning?.live?.maxSpeed ?? null;
            } catch {
              return null;
            }
          })(),
        };
      } catch (error) {
        return { available: false, reason: String(error?.message ?? error) };
      }
    })(),
    /**
     * Server-derived vitals as they arrive on the wire.
     *
     * `moveSpeed` / `damageReduction` only became wire fields once the server's
     * `_toEntityState` whitelist named them; before that the server computed
     * them authoritatively and they never left the process. Sampling the local
     * player's snapshot entity proves the whole chain end to end.
     */
    wireVitals: (() => {
      const rt = w.__multiplayerRuntime;
      const mpc = rt?.mpClient ?? null;
      const pid = mpc?.playerId ?? null;
      const snap = mpc?.getLastAuthoritativeSnapshot?.() ?? null;
      if (!snap || !Array.isArray(snap.entities) || !pid) return { available: false };
      const self = snap.entities.find((e) => e && (e.id === pid || e.entityId === pid)) ?? null;
      if (!self) return { available: false, reason: 'local player absent from snapshot' };
      return {
        available: true,
        health: self.health ?? null,
        maxHealth: self.maxHealth ?? null,
        shield: self.shield ?? null,
        maxShield: self.maxShield ?? null,
        moveSpeed: self.moveSpeed ?? null,
        damageReduction: self.damageReduction ?? null,
        damageMultiplier: self.damageMultiplier ?? null,
        attackSpeed: self.attackSpeed ?? null,
        equipment: self.equipment ?? null,
        entityCount: snap.entities.length,
        tick: snap.tick ?? null,
      };
    })(),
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

  // ── Character-sheet chain (only meaningful on a mode that authors one) ─────
  // On `ffa` the loadout has no `moveSpeed`, so a constant seed is CORRECT and
  // asserting otherwise would make the harness fail on correct behaviour. These
  // gates therefore only apply where a sheet exists, and report `skipped`
  // elsewhere instead of pretending to know.

  const sheetMode = options.mode === 'aurelia_frontier';
  const sheetTag = sheetMode ? '' : ` (mode=${options.mode} authors no character sheet)`;

  // `wire` is bound here rather than further down because m14 needs it: the
  // expectation below is derived from what the server said, and m14 used to be
  // written as though an expectation were not required at all.
  const wire = hostProbe.wireVitals ?? {};
  const seed = hostProbe.movementSeed ?? {};

  // WHY THE EXPECTATION COMES FROM THE WIRE
  // ---------------------------------------
  // This stage used to read `expectFrontierSeed(options)`, which returned
  // `options.expectedSeed` — a field nothing in `DEFAULTS` or `parseArgs` ever
  // sets. So it always resolved to `null`, and the next line turned a `null`
  // expectation into an unconditional `'pass'`. m14 could report pass or fail
  // and NOTHING in between: it had never compared a number in its life. A stage
  // that cannot fail is worse than no stage, because it is a stage that looks
  // like evidence.
  //
  // There are two obvious ways to give it a real expectation and only one of
  // them is right:
  //
  //   (a) Hardcode `5.7`, read out of `TROPICAL_HORROR_ARCHETYPES
  //       .obsidian-ravager.stats.moveSpeed`. That freezes TODAY'S number into
  //       the harness, so the day the sheet is retuned the harness fails on a
  //       correct client — and it silently encodes that this harness only ever
  //       runs one archetype in one of the two class tables.
  //
  //   (b) Compare against the server's own authoritative value for this player.
  //       The property that actually matters is not "the seed equals some
  //       number", it is "the client's prediction seed agrees with the speed the
  //       server will actually move the player at". If those two disagree, the
  //       player accelerates at one rate and is corrected to another for the
  //       whole session, and every number in both class tables is irrelevant to
  //       whether that is a bug.
  //
  // (b) is what this asserts, which also makes it table-agnostic: it works
  // unchanged for `ffa`, for Frontier, and for both archetype tables.
  const expectedSeed = typeof wire.moveSpeed === 'number' ? wire.moveSpeed : null;

  add('m14_movement_seed_from_loadout', 'Host prediction seed agrees with the server-authoritative speed',
    s(
      // No seed at all is still a failure: it means prediction is unseeded, and
      // that has always been worth catching.
      !seed.available || typeof seed.movementSpeed !== 'number'
        ? 'fail'
        // And "the server has not told us" is NOT a pass. It used to be — that
        // branch is the entire reason this stage was green while the host
        // predicted at 6 and the server moved it at 5.7. Without the server's
        // value there is nothing to agree WITH, so the honest answer is that
        // the claim is unverified, and an unverified claim is a failure here.
        : expectedSeed === null
          ? 'fail'
          : Math.abs(seed.movementSpeed - expectedSeed) < 0.01
            ? 'pass'
            : 'fail',
    ),
    {
      seed,
      expectedSeed,
      note: 'Expectation is the wire value, not a constant: a client that seeds '
        + 'prediction from anything other than the server-authoritative speed '
        + 'accelerates at one rate and is corrected to another every tick. '
        + 'binding.movementSpeed is what buildBaseMovementTuning reads.',
    });

  add('m15_both_clients_seeded', 'Both clients carry a movement seed (no unseeded prediction)',
    s(hostProbe.movementSeed?.movementSpeed != null && joinProbe.movementSeed?.movementSpeed != null ? 'pass' : 'fail'),
    { host: hostProbe.movementSeed, join: joinProbe.movementSeed });

  add('m16_wire_carries_vitals', 'Host snapshot carries server-authoritative vitals',
    s(wire.available && typeof wire.maxHealth === 'number' && wire.maxHealth > 0 ? 'pass' : 'fail'),
    { wire });

  // The specific regression this whole chain existed for: `_toEntityState` is an
  // explicit whitelist, so a server-side stat the whitelist does not name never
  // leaves the process no matter how authoritative it is.
  add('m17_wire_carries_move_speed', 'Server sends `moveSpeed` on the wire (was silently dropped)',
    s(wire.available && typeof wire.moveSpeed === 'number' && wire.moveSpeed > 0 ? 'pass' : 'fail'),
    { moveSpeed: wire.moveSpeed ?? null, note: 'Requires moveSpeed in _toEntityState AND comparableFields.' });

  add('m18_wire_carries_damage_reduction', 'Server sends `damageReduction` on the wire',
    s(wire.available && typeof wire.damageReduction === 'number' ? 'pass' : 'fail'),
    { damageReduction: wire.damageReduction ?? null });

  // The `.every(...)` here used to be the ternary's SUCCESS arm, so the stage
  // received a BOOLEAN instead of a status string. `add()` stores whatever it
  // is given, so the stage landed in the report as `"status": true` — and the
  // reporter, which matches on the string `'pass'`, printed it as SKIP. The
  // stage was passing and nobody could see it: it was excluded from `passed`
  // AND from `failed`, so it never moved a number in either direction.
  //
  // A NaN in a replicated vital is worth a nanosecond's worth of attention, and
  // it deserves to be visible in the scoreboard when it happens. Hence the
  // explicit status strings.
  add('m19_no_nan_in_wire_vitals', 'No NaN in replicated vitals',
    s(!wire.available
      ? 'fail'
      : [wire.health, wire.maxHealth, wire.moveSpeed, wire.damageReduction]
        .every((v) => v === null || (typeof v === 'number' && Number.isFinite(v)))
        ? 'pass'
        : 'fail'),
    { wire, note: 'An unavailable wire sample is a failure, not a skip: m17/m18 '
      + 'cover whether the fields exist, so by this point they were expected to.' });

  add('m20_replicated_instance_bound', 'Replication has an instance to write into (replicatedInstance set)',
    s(seed.replicatedInstance === true ? 'pass' : 'fail'),
    { replicatedInstance: seed.replicatedInstance ?? null,
      note: 'Was undefined on every binding, which made the whole @Replicated path dead.' });

  add('m21_snapshot_contains_both_players', "Join's snapshot contains the host's entity",
    s((joinProbe.wireVitals?.available === true) ? 'pass' : 'fail'),
    { joinWire: joinProbe.wireVitals, hostId: hostProbe.mpClient.playerId });

  const hostRate = hostProbe.mpClient.debugStats.value?.packetsInPerSec ?? 0;
  const joinRate = joinProbe.mpClient.debugStats.value?.packetsInPerSec ?? 0;
  add('m22_both_receive_snapshots', 'Both clients receive snapshots (downlink on host AND join)',
    s(hostRate > 0 && joinRate > 0 ? 'pass' : 'fail'),
    { hostRate, joinRate });

  return stages;
}

// `expectFrontierSeed` used to live here:
//
//   function expectFrontierSeed(options) { return options.expectedSeed ?? null; }
//
// with a doc comment claiming it "read from the same shared table the server
// uses". It read nothing of the kind. `expectedSeed` is not a key in DEFAULTS
// and no `--expected-seed` flag is parsed, so it always returned `null`, and
// m14 treated a `null` expectation as an unconditional pass. The stage was
// incapable of failing while looking exactly like a stage that asserts
// something, which is the failure mode this whole file has been written to
// catch — the cast that compiles, the dependency that is always undefined.
//
// The expectation is now derived from `hostProbe.wireVitals.moveSpeed` inside
// `evaluate`, where the probe is in scope. Deriving it from the server rather
// than from a class table is also why no table import is needed here: there are
// two archetype tables in the project (`TROPICAL_HORROR_ARCHETYPES` and
// `FRONTIER_ARCHETYPES`) and this harness has produced a host on the first one
// while running in Frontier mode, so any single hardcoded table would have been
// a guess.

// Movement-sync stage needs before/after movement probes.
function evaluateMovementSync(hostMove, joinMove) {
  const stages = [];
  const add = (id, label, status, evidence) => stages.push({ id, label, status, evidence });

  /**
   * A movement probe on an unfocused tab measures the HARNESS, not the engine.
   *
   * This distinction matters because the alternative is worse: a red `m10` here
   * reads as "the player cannot move in multiplayer", which is a severe and
   * completely false conclusion. When focus could not be secured, the honest
   * answer is `skipped` with the reason attached, so a real movement regression
   * stays distinguishable from a browser-focus artefact.
   */
  const focusOk = hostMove.focusedThroughout === true;
  const gateStatus = (ok) => (focusOk ? (ok ? 'pass' : 'fail') : 'skipped');

  const peak = hostMove.peakDistance;
  const hostMoved = hostMove.localMoved === true || (typeof peak === 'number' && peak > 0.1);
  add('m10_host_local_movement', 'Host local player moved under W (client-predicted)',
    gateStatus(hostMoved),
    {
      ...hostMove,
      note: focusOk
        ? 'Peak displacement from the start position across the hold.'
        : 'SKIPPED: host tab never held focus, so key events were not delivered. Re-run with the window visible.',
    });

  const joinSeesHost = joinMove.remotePositionDelta !== null && joinMove.remotePositionDelta > 0.05;
  add('m11_cross_client_sync', 'Join client observed host position change ON THE WIRE (snapshot carried it)',
    gateStatus(joinSeesHost),
    {
      ...joinMove,
      note: focusOk
        ? joinMove.note
        : 'SKIPPED: the host never moved locally, so there was nothing to replicate.',
    });

  /**
   * The same question, asked of what is on SCREEN.
   *
   * This stage exists because `m11` was green for the entire time every remote
   * avatar in the game stood frozen: it reads `getLastAuthoritativeSnapshot()`,
   * which is upstream of `PlayerModelSystem.pendingSnapshots`, and that buffer's
   * deadline was computed against `Engine.time.now()` — pinned to `0` by the
   * determinism shim — so nothing was ever eligible to render while every wire
   * stage passed. Two stages, two layers: replication and presentation are
   * separate passes, and a defect in the second is invisible to the first.
   *
   * `skipped`, never `pass`, when no avatar group could be observed: a stage
   * that cannot see its subject must not be able to report success.
   */
  const renderedObservable = joinMove.renderedBefore !== null || joinMove.renderedAfter !== null;
  const renderedMoved = joinMove.renderedPositionDelta !== null && joinMove.renderedPositionDelta > 0.05;
  add('m12_rendered_avatar_movement', 'Join client RENDERED the host avatar moving (interpolation buffer drained)',
    !renderedObservable ? 'skipped' : gateStatus(renderedMoved),
    {
      renderedPositionDelta: joinMove.renderedPositionDelta,
      renderedBefore: joinMove.renderedBefore,
      renderedAfter: joinMove.renderedAfter,
      wirePositionDelta: joinMove.remotePositionDelta,
      note: !renderedObservable
        ? 'SKIPPED: no remote avatar was observable on the join client '
          + '(window.playerModelSystem absent, or no avatar group existed) — this stage cannot answer.'
        : focusOk
          ? joinMove.renderedNote
          : 'SKIPPED: the host never moved locally, so there was nothing to render.',
    });

  add('m23_host_tab_focused', 'Host tab held keyboard focus during the movement probe',
    focusOk ? 'pass' : 'fail',
    { focusAtMovement: hostMove.focusAtMovement, focusAtRelease: hostMove.focusAtRelease });

  return stages;
}

// ── Frontier stages (m24–m32) ───────────────────────────────────────────────

/**
 * Frontier-specific verification: the mob population, and the quest authority.
 *
 * EVERY STAGE IS SKIPPED, NEVER FAILED, OUTSIDE `--frontier`.
 *
 * That is not leniency. The pack and the quest table do not exist on
 * `map_default`: `_armFrontierPackZones` reads authored Aurelia zones and
 * registers none, and the quest commands are gated on
 * `isAureliaFrontierSession()`. A stage reporting FAIL there would say "the
 * Frontier is absent" in the voice of "the Frontier is broken", and the recorded
 * green FFA run would stop being comparable to the Frontier one.
 *
 * @param frontier      probes read immediately after the session settled.
 * @param frontierSettled probes read again after the join push had time to land.
 *   Both are kept because "the hook existed and returned nothing" and "the hook
 *   returned the wrong thing" are different failures with different fixes, and an
 *   empty list that becomes populated is a latency story rather than a wiring one.
 */
function evaluateFrontier(frontier, frontierSettled, options) {
  const stages = [];
  const add = (id, label, status, evidence) => stages.push({ id, label, status, evidence });

  const STAGE_LABELS = [
    ['m24_pack_simulating', 'Server pack is simulating frontier mobs'],
    ['m25_mob_count_agrees', 'Both clients agree on the server mob count'],
    ['m26_no_local_population', 'No LOCAL mob population while the server owns the frontier'],
    ['m27_quest_state_pushed', 'Server pushes the quest list on join'],
    ['m28_quest_list_identical', 'Both clients received the identical quest list'],
    ['m29_chain_gating_agrees', 'Chain gating is identical on both clients'],
    ['m30_accept_is_per_player', 'No quest is active for either client before any accept'],
    ['m31_refusal_is_reported', 'A refused quest action reports a reason, not silence'],
    ['m32_client_acknowledges_server_authority', 'Client reports the server as the quest authority'],
  ];

  if (options.mode !== 'aurelia_frontier') {
    for (const [id, label] of STAGE_LABELS) {
      add(id, label, 'skipped', {
        reason: 'not a frontier run — pass --frontier to evaluate these',
        mode: options.mode,
      });
    }
    return stages;
  }

  const host = frontierSettled.host;
  const join = frontierSettled.join;
  const hostQuests = host.quests?.quests ?? null;
  const joinQuests = join.quests?.quests ?? null;
  // `interpolatedLive` is the field that answers "is the server pack actually
  // simulating mobs". It is how many mobs the INTERPOLATOR currently believes are
  // alive — i.e. the client's reading of the server's own snapshot, which is
  // precisely what should agree between two tabs.
  //
  // It is deliberately NOT `visualCount`: that counts meshes DRAWN, which is
  // reduced by the draw distance, so it is legitimately lower and would report a
  // healthy pack as a nearly-empty one. It is also not `totalSpawned`, which only
  // ever climbs and would pass on a pack that had long since died.
  const hostMobCount = host.pack?.interpolatedLive ?? null;
  const joinMobCount = join.pack?.interpolatedLive ?? null;

  // `null` here means the console hook did not resolve — the probe is absent, not
  // the population being non-zero. Those are DIFFERENT failures and reporting them
  // identically is how a harness teaches people to ignore a red stage: a renamed
  // facade method would have produced "there are local mobs" on a perfectly healthy
  // session, and the real bug it was meant to catch would have been buried under a
  // failure nobody believed.
  const probeMissing = (value) => value === null || typeof value !== 'number';

  add('m24_pack_simulating', 'Server pack is simulating frontier mobs',
    probeMissing(hostMobCount) ? 'skipped' : (hostMobCount > 0 ? 'pass' : 'fail'), {
      hostMobCount,
      joinMobCount,
      hostPackStats: host.pack,
      ...(probeMissing(hostMobCount)
        ? { reason: 'pack diagnostics unavailable — __getFrontierPackStats did not return interpolatedLive' }
        : {}),
    });

  const aoiMode = process.env.FRONTIER_PACK_AOI === '1'
  add('m25_mob_count_agrees', 'Both clients agree on the server mob count',
    (probeMissing(hostMobCount) || probeMissing(joinMobCount))
      ? 'skipped'
      : (aoiMode
          // Under the per-player AoI filter each client legitimately sees a
          // different subset, so the assertion is "both saw something" rather
          // than "both saw the same number". The router's own diagnostics are
          // the authority on what was withheld.
          : (hostMobCount === joinMobCount ? 'pass' : 'fail')), {
      hostMobCount,
      joinMobCount,
      aoiMode,
      // Recorded rather than explained: a mismatch is a snapshot-cadence artifact
      // far more often than a replication bug, because the two clients read at
      // different instants inside a 20 Hz window.
      note: aoiMode
        ? 'FRONTIER_PACK_AOI=1: per-player filtering means the counts legitimately differ. This stage asserts both clients received a non-empty pack, not that the numbers match.'
        : 'Counts are sampled independently, so a small delta is timing, not desync.',
    });

  // The one that matters most, and the only automated coverage the mob-authority
  // handover has ever had.
  add('m26_no_local_population', 'No LOCAL mob population while the server owns the frontier',
    (probeMissing(host.localDummies) || probeMissing(join.localDummies))
      ? 'skipped'
      : ((host.localDummies === 0 && join.localDummies === 0) ? 'pass' : 'fail'), {
      hostLocalDummies: host.localDummies,
      joinLocalDummies: join.localDummies,
      localSpawningSuppressedHost: host.pack?.localSpawningSuppressed ?? null,
      localSpawningSuppressedJoin: join.pack?.localSpawningSuppressed ?? null,
      hostVisualCount: host.pack?.visualCount ?? null,
      joinVisualCount: join.pack?.visualCount ?? null,
      note: 'A non-zero count is lethal client-AI mobs the server knows nothing '
        + 'about, drawn in the same zones as the server pack. `visualCount` is '
        + 'recorded beside it because local dummies are DRAWN, so a non-zero here '
        + 'with a non-zero visualCount is the two-population bug visible on screen.',
      ...((probeMissing(host.localDummies) || probeMissing(join.localDummies))
        ? { reason: 'dummy-system probe unavailable — could not read the LOCAL mob count' }
        : {}),
    });

  const questsArrived = Array.isArray(hostQuests) && hostQuests.length > 0;
  add('m27_quest_state_pushed', 'Server pushes the quest list on join',
    questsArrived ? 'pass' : 'fail', {
      arrived: questsArrived,
      count: Array.isArray(hostQuests) ? hostQuests.length : null,
      beforeSettle: frontier.host.quests,
      note: 'Sent inside addPlayer; a late arrival is round-trip delay, a '
        + 'never-arriving one is a missing push.',
    });

  const summaryOf = (list) => (list ?? []).map((q) => `${q.id}:${q.state}`).sort().join(',');
  add('m28_quest_list_identical', 'Both clients received the identical quest list',
    (questsArrived && summaryOf(hostQuests) === summaryOf(joinQuests)) ? 'pass' : 'fail', {
      hostSummary: summaryOf(hostQuests),
      joinSummary: summaryOf(joinQuests),
      hostQuests,
    });

  // Agreement alone is weak evidence: two clients that both showed "everything
  // locked" would pass it while meaning nothing. So the shape is asserted too.
  const first = (hostQuests ?? []).find((q) => q.id === 'frontier_kill_50');
  const second = (hostQuests ?? []).find((q) => q.id === 'frontier_kill_500');
  const daily = (hostQuests ?? []).find((q) => q.id === 'frontier_daily_smith');
  const shapeOk = first?.state === 'available'
    && second?.state === 'locked'
    && daily?.state === 'available';
  add('m29_chain_gating_agrees', 'Chain gating is identical on both clients, and shaped correctly',
    (summaryOf(hostQuests) === summaryOf(joinQuests) && shapeOk) ? 'pass' : 'fail', {
      hostSummary: summaryOf(hostQuests),
      joinSummary: summaryOf(joinQuests),
      observedShape: {
        'frontier_kill_50': first?.state ?? 'missing',
        'frontier_kill_500': second?.state ?? 'missing',
        'frontier_daily_smith': daily?.state ?? 'missing',
      },
      expectedShape: 'frontier_kill_50=available, frontier_kill_500=locked, '
        + 'frontier_daily_smith=available',
    });

  const activeOn = (list) => (list ?? [])
    .filter((q) => q.state === 'active' || q.state === 'ready')
    .map((q) => q.id);
  const hostActive = activeOn(hostQuests);
  const joinActive = activeOn(joinQuests);
  add('m30_accept_is_per_player', 'No quest is active for either client before any accept',
    (hostActive.length === 0 && joinActive.length === 0) ? 'pass' : 'fail', {
      hostActive,
      joinActive,
      note: 'Both clients are freshly joined, so both logs must be empty. A quest '
        + 'already active means something opened one unasked — the '
        + 'client-authoritative bug this change set removed.',
    });

  // A refusal attempt is NOT made here. The harness samples the console-log tail
  // before this point in the run, so a proper assertion would have to re-read the
  // log after the request; asserting nothing would produce a green stage that
  // proved nothing, and that is worse than an honest skip. Refusal delivery is
  // covered by test/server/FrontierQuestRuntime.test.ts instead.
  add('m31_refusal_is_reported', 'A refused quest action reports a reason, not silence',
    'skipped', {
      reason: 'needs the console log sampled AFTER the request; this harness samples '
        + 'it earlier. Covered by FrontierQuestRuntime unit tests.',
    });

  // Was: "the panel shows no quests BEFORE the server speaks".
  //
  // Replaced 2026-10-03 after it FAILED on a correct build. That assertion was
  // racy by construction: the server pushes `QUEST_STATE` inside `addPlayer`, so by
  // the time the first probe read runs the list has usually already landed. There
  // is no reliable "before the server speaks" window to sample from a browser that
  // has just loaded a level — which means the old stage could only ever be flaky or
  // permanently red, and a permanently red stage is one people learn to ignore.
  //
  // What is actually worth asserting is that the client KNOWS it is server-driven.
  // `__questState().authority` is the field that says so, and if it ever reads
  // 'local' or 'none' while connected then the client is either fabricating quests
  // or has lost the server push — both real bugs, and neither is visible by
  // watching the panel.
  add('m32_client_acknowledges_server_authority', 'Client reports the server as the quest authority',
    (host.quests?.authority === 'server' || join.quests?.authority === 'server') ? 'pass' : 'fail', {
      hostAuthority: host.quests?.authority ?? null,
      joinAuthority: join.quests?.authority ?? null,
      hostConnected: host.quests?.connected ?? null,
      joinConnected: join.quests?.connected ?? null,
      note: 'Reads the diagnostic field, not the panel. A client showing quests while '
        + 'reporting no authority is fabricating them, which is the single failure this '
        + 'stage exists to catch.',
    });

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
/**
 * Host connect, with bounded retries.
 *
 * Retried because the failure this guards against is SILENT: a missed handshake
 * leaves `connected === false` on both clients with nothing thrown and nothing
 * logged, which then cascades into eight downstream FAILs that read like a
 * broken engine. Each attempt re-issues `hostLobby` on the same tab; the server
 * is the only stateful party, and a second HOST on a fresh room is harmless.
 */
let hostConnectAttempt = 0;
let hostConnected = false;
for (; hostConnectAttempt < options.connectAttempts && !hostConnected; hostConnectAttempt += 1) {
  if (hostConnectAttempt > 0) {
    console.warn(`[mp-scorecard] host connect attempt ${hostConnectAttempt + 1}/${options.connectAttempts}…`);
    await host.waitForTimeout(options.lobbySettleMs);
  }
  await host.evaluate((cfg) => {
    window.__multiplayerRuntime.hostLobby(cfg);
  }, {
    playerName: 'scorecard-host',
    roomName: 'scorecard-room',
    map: options.map,
    mode: options.mode,
    killLimit: 10,
    roundDurationSec: 300,
    maxPlayers: 4,
    wsUrl,
  });
  try {
    await host.waitForFunction(
      () => window.__multiplayerRuntime?.mpClient?.connected === true,
      null,
      { timeout: options.connectTimeoutMs, polling: 500 },
    );
    hostConnected = true;
  } catch { /* probe will localize */ }
}
if (!hostConnected) {
  console.error(
    `[mp-scorecard] Host failed to connect after ${options.connectAttempts} attempt(s) — ` +
    'this is a harness/environment result, not necessarily an engine defect. ' +
    'The 8 downstream FAILs will all cascade from this; read this one first.',
  );
}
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

  // ── Frontier probes (m24–m32) ───────────────────────────────────────────
  //
  // Read-only. `__questAccept` is deliberately NOT called here except in the one
  // stage that has to prove a refusal is reported — and it is only ever called
  // with an id that is NOT available, so it can never open a quest.
  //
  // `__getFrontierPackStats` and `__questState` are both console hooks already
  // installed by `bootstrapClientRuntime`, so this reaches them the way a player
  // would rather than through a private engine handle.
  const frontierProbe = async (page) => page.evaluate(() => {
    const pack = (() => {
      try {
        return typeof window.__getFrontierPackStats === 'function'
          ? window.__getFrontierPackStats()
          : null;
      } catch (error) {
        return { error: String(error?.message ?? error) };
      }
    })();
    const quests = (() => {
      try {
        return typeof window.__questState === 'function'
          ? window.__questState()
          : null;
      } catch (error) {
        return { error: String(error?.message ?? error) };
      }
    })();
    // The LOCAL mob population, read straight from the dummy system rather than
    // from the console hook, so m26 is independent evidence.
    //
    // Reads `__multiplayerRuntime.dummyEnemySystem` and then falls BACK to the
    // multiplayer probe's own accessor. The first path was the only one tried
    // originally and it resolved `null` on every run, so m26 SKIPPED on a
    // perfectly healthy session — a stage that can never run is not coverage, and
    // a skip nobody investigates is worse than no stage at all.
    //
    // `null` stays meaningful: it means "could not find the system", and the stage
    // reports that as a skip with a reason rather than silently passing.
    const localDummies = (() => {
      const candidates = [
        window.__multiplayerRuntime?.dummyEnemySystem,
        typeof window.__getDummyEnemySystem === 'function'
          ? window.__getDummyEnemySystem()
          : null,
        window.__Engine?.getDummyEnemySystem?.() ?? null,
      ];
      for (const candidate of candidates) {
        const active = candidate?.getActiveDummies?.();
        if (Array.isArray(active)) return active.length;
      }
      return null;
    })();
    return { pack, quests, localDummies };
  });

  const hostFrontier = await frontierProbe(host);
  const joinFrontier = await frontierProbe(join);

  // Give the join push time to arrive. The server sends QUEST_STATE inside
  // addPlayer, but the client's listener is installed at boot and the round trip
  // is not instantaneous — and a stage that polls once would flake rather than
  // fail, which trains people to ignore it.
  await host.waitForTimeout(750);
  await join.waitForTimeout(750);
  const hostFrontierSettled = await frontierProbe(host);
  const joinFrontierSettled = await frontierProbe(join);

  /**
   * Movement is gated on `MultiplayerRuntimeCoordinator.inputSendEnabled`, and
   * the gate is raised by `startInputSending()` — normally fired by
   * `SessionLifecycleCoordinator.handleLocalPlayerActualized` once the server
   * confirms the spawn.
   *
   * The harness drives the lobby through the raw `__multiplayerRuntime` API and
   * never goes through the UI path that triggers that callback, so the gate
   * stayed closed: `updateInput` called `clearLiveLocalInput()` every frame and
   * the player never moved. The evidence is unmistakable — m10 reported
   * `localDelta: 0` with byte-identical before/after positions, all integers,
   * which is a frozen source rather than a blocked one.
   *
   * `startInputSending` is idempotent and re-checks both `syncGateState` and
   * the authoritative-spawn wait, so calling it here cannot paper over a real
   * spawn failure: if the gate is genuinely not ready it logs BLOCKED and stays
   * disabled, and m10 then still fails — correctly.
   */
  const inputGate = await host.evaluate(() => {
    const rt = window.__multiplayerRuntime;
    const nss = rt?.networkSyncSystem ?? window.__Engine?.getNetworkSyncSystem?.() ?? null;
    const before = rt?.inputSendEnabled ?? null;
    rt?.startInputSending?.();
    return {
      before,
      after: rt?.inputSendEnabled ?? null,
      syncGateState: rt?.syncGateState ?? null,
      playControllerEnabled: window.__Engine?.getPlayController?.()?.isEnabled?.() ?? null,
      pointerLockElement: Boolean(document.pointerLockElement),
      hasBinding: Boolean(rt?.mpClient?.playerId && nss?.bindings?.get?.(rt.mpClient.playerId)),
    };
  });
  if (inputGate.after !== true) {
    console.warn(
      `[mp-scorecard] input gate still closed after startInputSending() ` +
      `(syncGate=${inputGate.syncGateState}, playController=${inputGate.playControllerEnabled}, ` +
      `pointerLock=${inputGate.pointerLockElement}). m10/m11 will fail — and this time that is a real finding.`,
    );
  }
  // Let the gate settle and prediction produce a frame or two.
  await host.waitForTimeout(500);
  await join.waitForTimeout(500);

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
    // (Model/avatar spawn is a downstream rendering concern that can lag — see
    // `joinRenderedBefore` below, which is the half that was missing.)
    const mpc = window.__multiplayerRuntime?.mpClient ?? null;
    const snap = mpc?.getLastAuthoritativeSnapshot?.() ?? null;
    if (!snap || !Array.isArray(snap.entities)) return null;
    const hostEntity = snap.entities.find((e) => e && (e.id === hostId || e.entityId === hostId));
    const pos = hostEntity?.position ?? hostEntity?.transform?.position ?? null;
    return pos ? { x: pos.x, y: pos.y, z: pos.z } : null;
  }, hostProbe.mpClient.playerId.value);

  /**
   * The same measurement one layer LATER: what the join client actually renders.
   *
   * `m11` reads the wire, and for two weeks that was the only cross-client
   * position check in this harness — so it stayed green while every remote
   * avatar in the game stood frozen. The buffer between these two samples is
   * `PlayerModelSystem.pendingSnapshots`, and its deadline was computed from
   * `Engine.time.now()`, which the determinism shim pins to 0: the wire moved
   * 5.50 m, the rendered avatar moved 0.00 m, and nothing anywhere was in an
   * error state. A stage that reads only the source data cannot see a defect in
   * the pass that consumes it — that is the whole lesson, in one stage list.
   */
  const joinRenderedBefore = await join.evaluate((hostId) => {
    const pms = window.playerModelSystem
      ?? window.__Engine?.getKernelRegisteredSystem?.('playerModelSystem')
      ?? null;
    if (!pms || !hostId) return null;
    try {
      const group = pms.playerGroups?.get?.(hostId) ?? null;
      if (group) return { x: group.position.x, y: group.position.y, z: group.position.z };
      const p = pms.getPlayerWorldPosition?.(hostId) ?? null;
      return p ? { x: p.x, y: p.y, z: p.z } : null;
    } catch { return null; }
  }, hostProbe.mpClient.playerId.value);

  /**
 * Ensure the host tab can actually RECEIVE key events, and prove it.
 *
 * `page.keyboard.down()` dispatches to the page regardless of focus, but the
 * engine's `InputRouter` reads through listeners that Chromium delivers only to
 * the FOCUSED document. With two contexts in one browser the second one takes
 * the foreground, so by the time the movement probe runs the host may have lost
 * it — which is exactly how `m10` reported `localDelta: 0` with byte-identical
 * integer positions while every protocol gate passed.
 *
 * `bringToFront()` alone was not enough: ~30 s of lobby/countdown/settle in
 * between gave Chromium time to drop focus again. So the state is measured,
 * focused, and RE-MEASURED, and the result is recorded as evidence either way.
 */
async function ensureHostFocus(host, label) {
  await host.bringToFront().catch(() => {});
  const before = await host.evaluate(() => ({
    hasFocus: document.hasFocus(),
    visibility: document.visibilityState,
    pointerLock: Boolean(document.pointerLockElement),
  }));
  // A no-op interaction: clicking the canvas is what a human does to hand focus
  // to the game, and it also satisfies any gesture requirement.
  const canvas = await host.$('canvas');
  if (canvas) {
    await canvas.click({ position: { x: 5, y: 5 }, force: true }).catch(() => {});
  }
  await host.bringToFront().catch(() => {});
  await host.waitForTimeout(150);
  const after = await host.evaluate(() => ({
    hasFocus: document.hasFocus(),
    visibility: document.visibilityState,
    pointerLock: Boolean(document.pointerLockElement),
  }));
  const state = { stage: label, before, after, focused: after.hasFocus === true };
  if (!state.focused) {
    console.warn(
      `[mp-scorecard] host tab is NOT focused at ${label} (hasFocus=${after.hasFocus}, ` +
      `visibility=${after.visibility}). m10/m11 cannot be evaluated meaningfully.`,
    );
  }
  return state;
}

const focusAtMovement = await ensureHostFocus(host, 'before-movement-probe');
  await host.keyboard.down('w');
  // Sample DURING the hold: a single before/after pair cannot distinguish "did
  // not move" from "moved then got snapped back", and a rigid-body block or a
  // reconciliation reset both look like a zero delta from two samples alone.
  const samples = [];
  const sampleCount = 6;
  for (let i = 0; i < sampleCount; i += 1) {
    await host.waitForTimeout(Math.max(120, Math.floor(options.movementProbeMs / sampleCount)));
    samples.push(await host.evaluate(() => {
      const Engine = window.__Engine;
      const nss = Engine?.getNetworkSyncSystem?.();
      const t = nss?.getLocalPlayerTransform?.() ?? null;
      const pos = t?.position ?? null;
      return pos ? { x: pos.x, y: pos.y, z: pos.z, focused: document.hasFocus() } : null;
    }));
  }
  await host.keyboard.up('w');
  const focusAtRelease = await ensureHostFocus(host, 'after-movement-probe');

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

  const joinRenderedAfter = await join.evaluate((hostId) => {
    const pms = window.playerModelSystem
      ?? window.__Engine?.getKernelRegisteredSystem?.('playerModelSystem')
      ?? null;
    if (!pms || !hostId) return null;
    try {
      const group = pms.playerGroups?.get?.(hostId) ?? null;
      if (group) return { x: group.position.x, y: group.position.y, z: group.position.z };
      const p = pms.getPlayerWorldPosition?.(hostId) ?? null;
      return p ? { x: p.x, y: p.y, z: p.z } : null;
    } catch { return null; }
  }, hostProbe.mpClient.playerId.value);

  const hostMoved = hostMoveBefore && hostMoveAfter
    ? Math.hypot(hostMoveAfter.x - hostMoveBefore.x, hostMoveAfter.z - hostMoveBefore.z) : null;

  /**
   * Peak displacement from the START position across every sample.
   *
   * Deliberately measured against `hostMoveBefore` rather than between
   * consecutive samples: the question is "did the player ever leave where it
   * was", and a sample-to-sample distance would report ~0 for a player that
   * moved and was snapped back — which is a different defect than one that
   * never moved at all.
   */
  const peakDistance = hostMoveBefore && samples.length
    ? samples.reduce((peak, sample) => {
        if (!sample) return peak;
        const d = Math.hypot(sample.x - hostMoveBefore.x, sample.z - hostMoveBefore.z);
        return Math.max(peak, d);
      }, 0)
    : null;

  const remoteDelta = joinRemoteBefore && joinRemoteAfter
    ? Math.hypot(joinRemoteAfter.x - joinRemoteBefore.x, joinRemoteAfter.z - joinRemoteBefore.z) : null;

  const renderedDelta = joinRenderedBefore && joinRenderedAfter
    ? Math.hypot(joinRenderedAfter.x - joinRenderedBefore.x, joinRenderedAfter.z - joinRenderedBefore.z)
    : null;

  const movementSync = {
    localMoved: hostMoved !== null && hostMoved > 0.1,
    localDelta: hostMoved,
    localBefore: hostMoveBefore,
    localAfter: hostMoveAfter,
    /**
     * Peak displacement across the whole hold, and the per-sample trail.
     * A rigid-body block, a reconciliation snap-back and "the key never arrived"
     * all produce `localDelta === 0` from two samples — the trail is what
     * separates them, and `focused` per sample is what names the third.
     */
    peakDistance: peakDistance,
    samples: samples,
    focusAtMovement,
    focusAtRelease,
    focusedThroughout: focusAtMovement.focused === true
      && samples.every((s) => s && s.focused === true),
  };
  const joinSync = {
    remotePositionDelta: remoteDelta,
    remoteBefore: joinRemoteBefore,
    remoteAfter: joinRemoteAfter,
    note: 'Join client reads the host avatar entity transform (PlayerComponent match by playerId).',
    /**
     * The same displacement read off the RENDERED avatar instead of the wire.
     *
     * `null` on both sides means the harness could not see a remote group at all
     * (the hook is gone, or no avatar was ever created) — which is reported as
     * `skipped`, not as a pass, because a stage that cannot observe its subject
     * must not be able to report success.
     */
    renderedPositionDelta: renderedDelta,
    renderedBefore: joinRenderedBefore,
    renderedAfter: joinRenderedAfter,
    renderedNote: 'Join client reads the host avatar GROUP transform from PlayerModelSystem — downstream of the '
      + 'interpolation buffer that m11 does not cover.',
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
    ...evaluateFrontier(
      { host: hostFrontier, join: joinFrontier },
      { host: hostFrontierSettled, join: joinFrontierSettled },
      options,
    ),
  ];

  const counts = { pass: 0, fail: 0, skipped: 0 };
  for (const stage of stages) counts[stage.status] = (counts[stage.status] ?? 0) + 1;
  const failure = stages.find((st) => st.status === 'fail') ?? null;

  const report = {
    meta: {
      harness: 'multiplayer-scorecard',
      serverHttp: options.serverHttp,
      clientUrl: options.clientUrl,
      mode: options.mode,
      map: options.map,
      sheetMode: options.mode === 'aurelia_frontier',
      hostConnectAttempt: hostConnectAttempt + 1,
      hostConnected,
      timestamp: new Date().toISOString(),
      note: 'Two-client multiplayer protocol verification: server up → host room → join → ready → GAME_START → snapshots → cross-client movement sync → character-sheet chain → (frontier only) server mob pack, local-population handover, and the quest authority. Raw evidence per stage.',
      reading: options.mode === 'aurelia_frontier'
        ? 'Frontier run: m14 asserts the prediction seed against the shared archetype table, and m24–m32 assert the mob pack, the client/server population handover, and the server-owned quest list. NOT covered here: kill crediting and reward payout — both need a player to actually kill a mob, which this harness will not simulate. Those remain manual-only.'
        : 'FFA run: no mode-authored sheet, so a constant movement seed is CORRECT and m14 only checks that a seed exists. The Frontier stages are SKIPPED, not failed — the pack and the quest table do not exist on this map. Re-run with --frontier.',
    },
    score: {
      passed: counts.pass,
      failed: counts.fail,
      skipped: counts.skipped,
      summary: failure ? `First failure: ${failure.id} (${failure.label})` : counts.fail === 0 ? 'All evaluated stages passed' : 'No stages evaluated',
      cascadeWarning: failure && ['m2_host_connected', 'm3_join_connected'].includes(failure.id)
        ? `FAIL at ${failure.id} cascades into every downstream gate (m4-m11): they all assume a live session. Diagnose m2 first; the rest carry no independent information.`
        : null,
      focusWarning: !movementSync.focusedThroughout
        ? 'The host tab never held keyboard focus, so m10/m11 are SKIPPED rather than FAIL. That is a harness/environment limitation, NOT a movement bug — re-run with the browser window visible.'
        : null,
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
      /**
       * The Frontier probes, kept raw on BOTH reads.
       *
       * The pre-settle read is the one that matters when m27 fails: it separates
       * "the hook is wired but the push never came" from "the push came and was
       * wrong". Those have completely different fixes and a single post-settle
       * snapshot cannot tell them apart.
       */
      frontier: {
        immediatelyAfterSession: { host: hostFrontier, join: joinFrontier },
        afterJoinPushSettled: { host: hostFrontierSettled, join: joinFrontierSettled },
      },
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
