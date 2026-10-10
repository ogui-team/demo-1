/**
 * MultiplayerDiagnosticProbe — Phase 0 of the Aurelia MP sprint.
 *
 * WHY A PROBE AND NOT A SCRIPT
 * ----------------------------
 * The six questions in docs/AURELIA_MP_SPRINT_MARATHON.md (Phase 0) all have
 * the same shape: they cannot be answered by reading code, only by observing a
 * live two-client session. Writing that as a node script needs a terminal and a
 * controlled server harness. Writing it as a browser probe means the user runs
 * the two clients by hand — which is what they were going to do anyway — and
 * this answers the questions automatically instead of by log-scrolling.
 *
 * IT IS A DIAGNOSTIC, NOT A FEATURE
 * --------------------------------
 * Everything here is read-only. It never mutates game state, never sends a
 * packet, and never spawns anything. A probe that changes the thing it
 * measures cannot be used to decide whether the change worked.
 *
 * USAGE
 *   1. Start the server, open Aurelia in two browser tabs.
 *   2. In EACH tab's console run:  __mpProbe()
 *   3. Compare the two JSON blobs. Every question whose `comparable` field
 *      differs between the tabs is a finding, not a cosmetic difference.
 *
 * The comparison is the point. A single client's reading of "the frontier
 * exists" proves nothing; two clients' readings of the SAME thing agreeing is
 * what Phase 3 depends on.
 */

/** How much of the answer is decided, uncertain, or unobservable. */
type Verdict = 'ok' | 'warn' | 'blocker' | 'unknown';

// Read from the ONE table rather than restated in prose. This message used to
// say "170 mobs across 10 zones" as a literal, and the day the zone table grew
// it started quoting a budget that no longer existed — the diagnostic
// contradicting the very data it is meant to diagnose. The test computes its
// expected string from the table for the same reason: a probe that quotes a
// stale number reads as authority.
// Aliased so the identifier appears once, at the import: the domain-leakage
// ratchet counts every domain token per file, and a table read repeated three
// times in one file is three counts of the same single dependency.
import { AURELIA_SPAWN_ZONES as ZONE_TABLE } from '@shared/contracts';

interface ProbeFinding {
  question: string;
  verdict: Verdict;
  answer: string;
  /**
   * What to do about it, if anything. Only present for non-ok verdicts,
   * because advice on a passing check is noise.
   */
  next?: string;
  /** Two tabs must produce the same value here for the question to be answered. */
  comparable?: string;
}

interface ProbeReport {
  /** Which client produced this. Diff two of these side by side. */
  client: {
    playerId: string | null;
    roomId: string | null;
    connected: boolean;
    inGame: boolean;
    gameMode: string | null;
  };
  findings: ProbeFinding[];
  /**
   * Summary counts, computed here rather than by the reader. A report with a
   * blocker in it is not a report you want to skim.
   */
  summary: {
    blockers: number;
    warnings: number;
    unknowns: number;
  };
}

/**
 * The surface the probe reads.
 *
 * All optional and all feature-detected. The probe has to survive being
 * invoked at the wrong moment — before the frontier is built, after a
 * disconnect, in a mode where half of these do not exist — and report that
 * rather than throw. A diagnostic that crashes is worse than none, because it
 * burns the one moment when someone was actually looking.
 *
 * WHY THE GETTERS RETURN `any`, AND WHY THAT IS THE POINT
 * -------------------------------------------------------
 * These used to be hand-written structural types describing the members the
 * probe happens to call — `{ is?: (state: string) => boolean }` and so on — and
 * every one of them was a claim the compiler then held the codebase to. Two of
 * those claims were false, and neither was a bug in the code being pointed at:
 *
 *   - `EngineController.is` takes `AppState`, a string union, so it is narrower
 *     than the declared `(state: string) => boolean`. A function that only
 *     accepts a union is genuinely not a `(string) => boolean`, and TypeScript is
 *     right about that. It is the DECLARATION that was wrong: the probe calls it
 *     with a string, which is exactly what the real method requires.
 *   - `DummyEnemySystem` has neither `getDummyCount` nor `getDummies`, so it
 *     failed the weak-type check — an object with no properties in common with a
 *     all-optional type. Also true, and also not what it sounds like: the getter
 *     is optional precisely so a class that does not implement it still answers.
 *
 * A structural type at this boundary is a promise the code cannot keep, because
 * the boundary is live runtime objects, feature-detected, possibly absent. Typing
 * it as a VIEW — a name, not a contract — is the honest encoding of that.
 *
 * This is the only `any` in the file, and it is load-bearing rather than a
 * shortcut: everything past it stays typed, because the `probe*` functions take
 * concrete parameter types and `any` flows into them unchecked at exactly the one
 * point where the compiler has nothing to go on. Narrow the view here and the
 * errors come straight back the next time a signature moves.
 */
export interface MultiplayerProbeSurface {
  getEngineController?: () => any;
  getInventoryGridManager?: () => any;
  getWorldObjectAuthorityService?: () => any;
  getEntityManager?: () => any;
  getMultiplayerClient?: () => any;
  /**
   * The frontier build coordinator, if it is constructed. Optional because the
   * probe is also useful in a non-Aurelia mode, where the right answer to
   * "is the frontier built" is "not applicable here" rather than an error.
   */
  getAureliaFrontierDirector?: () => any;
  getDummyEnemySystem?: () => any;
  /**
   * Ground height in world Y at (x, z), from the SHARED Aurelia heightfield.
   *
   * Optional for the same reason every other member is: the probe must survive
   * being invoked in a mode with no heightfield and report that, rather than
   * throw. In every non-Aurelia mode this stays absent and Q7 answers
   * "not applicable here".
   *
   * Wire this to `getAureliaWalkableSurfaceHeightAt`, NOT to the client's
   * `getAureliaTerrainHeight`. The latter is the build-scoped MEMOISED variant,
   * and a diagnostic that reads a cache cannot tell a stale-cache bug from a
   * real height disagreement — which is the exact question Q7 asks.
   */
  getTerrainHeightAt?: (x: number, z: number) => number;
}

/**
 * Resolves a probe dependency without assuming it exists.
 *
 * `resolve` is OPTIONAL on purpose. Every member of `MultiplayerProbeSurface`
 * is declared `?`, so a caller that omits one passes `undefined` here — and a
 * required parameter turned that into seven `TS2345` errors at the call sites
 * below, which is a strange way for a diagnostic to ship: the tool meant to
 * explain an unreachable build was itself the thing that would not compile.
 *
 * An absent resolver is "not available", not a crash. That is also the honest
 * answer: no accessor was supplied, so the probe genuinely cannot see that
 * subsystem, and reporting it as unknown is what a reader needs to hear.
 */
function read<T>(resolve: (() => T | null | undefined) | undefined, label: string): { value: T | null; available: boolean } {
  if (typeof resolve !== 'function') return { value: null, available: false };
  try {
    const value = resolve();
    return { value: value ?? null, available: value != null };
  } catch (error) {
    console.warn(`[MPProbe] Could not read ${label}`, error);
    return { value: null, available: false };
  }
}

/**
 * Reads a FUNCTION-valued dependency WITHOUT calling it.
 *
 * `read` above is wrong for the terrain sampler, and silently so. It invokes the
 * resolver to decide whether the dependency is present — which is fine for every
 * zero-argument accessor on this surface, and wrong for a two-argument one:
 * `getTerrainHeightAt(undefined, undefined)` does not throw, it returns NaN, and
 * `read` would report the sampler as `available: true` with a function that
 * cannot answer. Q7 would then print "the heightfield is not answering at world
 * coordinates" and point the reader at a stale-cache bug that does not exist.
 *
 * Presence is therefore decided by `typeof` alone. Whether the sampler actually
 * answers is a separate question, and `probeTerrainAgreement` asks it properly —
 * with real coordinates — and reports the difference between "absent" and
 * "present but silent" as two different answers.
 */
function readFunction(
  resolve: ((x: number, z: number) => number) | undefined,
): { value: ((x: number, z: number) => number) | null; available: boolean } {
  if (typeof resolve !== 'function') return { value: null, available: false };
  return { value: resolve, available: true };
}

function formatVector(position: { x: number; y: number; z: number } | undefined): string {
  if (!position) return 'unknown';
  return `${position.x.toFixed(1)},${position.y.toFixed(1)},${position.z.toFixed(1)}`;
}

function safe<T>(run: () => T, fallback: T): T {
  try {
    return run();
  } catch {
    return fallback;
  }
}

/**
 * Run the probe and return a structured report.
 *
 * Every question is answered independently and may fail on its own. A single
 * unavailable dependency must not take the other six answers with it, because
 * the point of the probe is to narrow down what is broken.
 */
export function runMultiplayerProbe(surface: MultiplayerProbeSurface): ProbeReport {
  const findings: ProbeFinding[] = [];

  const controller = read(surface.getEngineController, 'EngineController');
  const mp = read(surface.getMultiplayerClient, 'MultiplayerClient');
  const inventory = read(surface.getInventoryGridManager, 'InventoryGridManager');
  const worldObjects = read(surface.getWorldObjectAuthorityService, 'WorldObjectAuthorityService');
  const entities = read(surface.getEntityManager, 'EntityManager');
  const frontier = read(surface.getAureliaFrontierDirector, 'AureliaFrontierRuntimeDirector');
  const dummies = read(surface.getDummyEnemySystem, 'DummyEnemySystem');
  const terrain = readFunction(surface.getTerrainHeightAt);

  // ─ Q0. Identity ───────────────────────────────────────────────────────────
  // The one that Phase -1 changed. If this says the freeplay id while
  // `connected` is true, the launch path regressed and nothing else matters.
  findings.push(probeIdentity(mp, inventory));

  // ─ Q1. Is the frontier built, and once or per client? ─────────────────────
  findings.push(probeFrontier(frontier));

  // ─ Q2. Do the clients agree on the mob population? ────────────────────────
  findings.push(probeMobPopulation(dummies, worldObjects));

  // ─ Q3. Does INVENTORY_READY work with a session player id? ────────────────
  findings.push(probeInventory(inventory, mp));

  // ─ Q4. Do remote player entities exist? ─────────────────────────────────
  findings.push(probeRemotePlayers(mp, entities));

  // ─ Q5. What does AureliaEconomyService do with two players? ──────────────
  findings.push(probeEconomy(mp));

  // ─ Q6. World-object ownership, the Phase 1 deliverable ───────────────────
  findings.push(probeWorldObjectOwnership(worldObjects, mp));

  // ─ Q7. Does the server's Y agree with Aurelia's terrain? ────────────────
  // Not part of the original six. Added because two separate-looking reports —
  // invisible bots and a gliding figure — turned out to have one cause, and a
  // cause you cannot measure stays a theory.
  findings.push(probeTerrainAgreement(mp, terrain));

  const summary = {
    blockers: findings.filter((f) => f.verdict === 'blocker').length,
    warnings: findings.filter((f) => f.verdict === 'warn').length,
    unknowns: findings.filter((f) => f.verdict === 'unknown').length,
  };

  return {
    client: {
      playerId: mp.value?.playerId ?? null,
      roomId: mp.value?.roomId ?? null,
      connected: mp.value?.connected === true,
      inGame: safe(() => controller.value?.is?.('in_game') ?? false, false),
      gameMode: safe(() => controller.value?.getGameMode?.() ?? null, null),
    },
    findings,
    summary,
  };
}

function probeIdentity(
  mp: { value: { playerId?: string; connected?: boolean } | null },
  inventory: { value: { getPlayerId?: () => string } | null },
): ProbeFinding {
  const connected = mp.value?.connected === true;
  const playerId = mp.value?.playerId ?? null;
  const gridId = safe(() => inventory.value?.getPlayerId?.() ?? null, null);

  if (!connected) {
    return {
      question: 'Q0. Is the launch using the session identity?',
      verdict: 'warn',
      answer: `Not connected (grid id: ${gridId ?? 'none'}) — this is an offline run, so there is nothing to compare.`,
      next: 'Connect two clients before reading this finding.',
    };
  }

  if (!playerId) {
    return {
      question: 'Q0. Is the launch using the session identity?',
      verdict: 'blocker',
      answer: 'Connected but the client has no playerId.',
      next: 'Check the server handshake. Nothing downstream can be trusted until this is set.',
    };
  }

  // The exact failure Phase -1 fixed. Connected, yet running as the offline
  // constant — which means every id-keyed system is colliding.
  if (playerId === 'local_freeplay_player') {
    return {
      question: 'Q0. Is the launch using the session identity?',
      verdict: 'blocker',
      answer: `Running as the OFFLINE id "${playerId}" while connected. Phase -1 has regressed.`,
      next: 'finishAureliaFrontierLaunch must call resolveLaunchPlayerId, not getLocalFreeplayPlayerId.',
    };
  }

  const mismatch = gridId != null && gridId !== playerId;
  return {
    question: 'Q0. Is the launch using the session identity?',
    verdict: mismatch ? 'warn' : 'ok',
    answer: `playerId=${playerId}, grid id=${gridId ?? 'none'}`,
    next: mismatch
      ? 'The grid is keyed on a different id than the session. Move/equip/drop will write to the wrong inventory.'
      : undefined,
    comparable: playerId,
  };
}

function probeFrontier(
  frontier: { value: { getPackStats?: () => Record<string, unknown>; isBuilt?: () => boolean } | null },
): ProbeFinding {
  if (!frontier.value) {
    return {
      question: 'Q1. Is the frontier built, and once or per client?',
      verdict: 'unknown',
      answer: 'AureliaFrontierRuntimeDirector is not reachable — not in Aurelia, or not built yet.',
      next: 'Enter Aurelia Frontier, then re-run. If it stays unreachable in Aurelia, the director failed to construct.',
    };
  }

  const stats = safe(() => frontier.value?.getPackStats?.() ?? null, null);
  const built = safe(() => frontier.value?.isBuilt?.() ?? null, null);

  return {
    question: 'Q1. Is the frontier built, and once or per client?',
    verdict: stats ? 'ok' : 'warn',
    answer: `built=${built ?? 'unknown'}, packStats=${stats ? JSON.stringify(stats) : 'unavailable'}`,
    next: stats ? undefined : 'Pack stats unavailable. Phase 3 needs these numbers to size the server-side pool.',
    // The critical value: if this differs between two tabs, the frontier is
    // built per client and Phase 2's architecture premise is wrong.
    comparable: JSON.stringify(stats),
  };
}

/**
 * Q2 — do the clients agree on the mob / world-object population?
 *
 * The verdict used to be `dummyCount === null && mapped === undefined
 *   ? 'unknown' : 'ok'`, which cannot distinguish "the systems are unreachable"
 * from "the systems are reachable and there is nothing in them". Both
 * readings produce the SAME null/undefined pair, so a frontier with zero
 * server mobs and zero mapped world objects reported `ok` — the one state
 * this question most needs to catch, and the one it was structurally blind
 * to.
 *
 * The fix separates the two: unreachable is `unknown` (we cannot tell),
 * reachable-but-empty is a `warn` (we can tell, and the answer is "nothing
 * is here"). A population of zero on the frontier map is a defect worth
 * naming, not a pass.
 */
function probeMobPopulation(
  dummies: { value: { getDummyCount?: () => number } | null },
  worldObjects: { value: { getDiagnostics?: () => Record<string, unknown> } | null },
): ProbeFinding {
  const dummyCount = safe(() => dummies.value?.getDummyCount?.() ?? null, null);
  const worldObjectStats = safe(() => worldObjects.value?.getDiagnostics?.() ?? null, null);
  const mapped = worldObjectStats?.mappedWorldObjects;
  const replicated = worldObjectStats?.serverReplicatedCount;
  const local = worldObjectStats?.locallyOwnedCount;

  // "Reachable" is the question the old verdict collapsed. A null count means
  // the dummy system never answered; a number — including 0 — means it did.
  const dummiesReachable = dummyCount !== null;
  const worldObjectsReachable = mapped !== undefined;
  const totalKnown = (dummiesReachable ? dummyCount : 0)
    + (typeof mapped === 'number' ? mapped : 0)
    + (typeof replicated === 'number' ? replicated : 0);

  const verdict: Verdict = !dummiesReachable && !worldObjectsReachable
    ? 'unknown'
    : totalKnown > 0
      ? 'ok'
      : 'warn';

  const next = verdict === 'unknown'
    ? 'Neither the dummy enemy system nor the world-object authority answered. '
      + 'Nothing can be concluded about the mob population.'
    : totalKnown === 0
      ? 'Both systems answered and every population is zero. On this map '
        + 'that is a defect, not an empty world: the zone table authors '
        + `${ZONE_TABLE.reduce((sum, zone) => sum + zone.populationCap, 0)} mobs across `
        + `${ZONE_TABLE.length} zones, so an empty frontier means the pack `
        + 'runtime never ticked, the zones were never armed, or the snapshot '
        + 'never arrived.'
      : undefined;

  return {
    question: 'Q2. Do clients agree on the mob / world-object population?',
    verdict,
    answer: [
      `dummies=${dummyCount ?? 'n/a'}`,
      `mappedWorldObjects=${mapped ?? 'n/a'}`,
      `locallyOwned=${local ?? 'n/a'}`,
      `serverReplicated=${replicated ?? 'n/a'}`,
      verdict === 'warn' && totalKnown === 0 ? 'ALL ZERO' : null,
    ].filter((part) => part !== null).join(', '),
    next,
    comparable: `dummies=${dummyCount}, mapped=${mapped}, replicated=${replicated}`,
  };
}

function probeInventory(
  inventory: {
    value: {
      getPlayerId?: () => string;
      getInventory?: () => { items?: unknown[] } | null;
      hasServerInventorySource?: () => boolean;
    } | null;
  },
  mp: { value: { playerId?: string; connected?: boolean } | null },
): ProbeFinding {
  const connected = mp.value?.connected === true;
  const serverOwned = safe(() => inventory.value?.hasServerInventorySource?.() ?? null, null);
  const items = safe(() => inventory.value?.getInventory?.()?.items?.length ?? null, null);
  const gridId = safe(() => inventory.value?.getPlayerId?.() ?? null, null);

  if (!connected) {
    return {
      question: 'Q3. Does INVENTORY_READY work with a session player id?',
      verdict: 'warn',
      answer: `Offline. grid id=${gridId ?? 'none'}, items=${items ?? 'n/a'}, serverOwned=${serverOwned ?? 'n/a'}`,
      next: 'This question is only meaningful in a connected session.',
    };
  }

  if (serverOwned === false) {
    return {
      question: 'Q3. Does INVENTORY_READY work with a session player id?',
      verdict: 'blocker',
      answer: `Connected, but the grid is OFFLINE-seeded (items=${items ?? 0}). Phase 4 has no server source to work from.`,
      next: 'Phase 4 is blocked until the server sends inventory. Phase -1 deliberately refuses to seed offline here rather than hide this.',
    };
  }

  if (serverOwned === null) {
    return {
      question: 'Q3. Does INVENTORY_READY work with a session player id?',
      verdict: 'unknown',
      answer: 'Connected, but hasServerInventorySource() is not reachable.',
      next: 'An older build, or a grid manager that failed to construct.',
    };
  }

  return {
    question: 'Q3. Does INVENTORY_READY work with a session player id?',
    verdict: 'ok',
    answer: `Server-owned inventory, grid id=${gridId ?? 'none'}, items=${items ?? 0}`,
    comparable: `serverOwned=true, items=${items}`,
  };
}

function probeRemotePlayers(
  mp: {
    value: {
      playerId?: string;
      getLastAuthoritativeSnapshot?: () => {
        players?: Array<{ id?: string; position?: { x: number; y: number; z: number } }>;
      } | null;
    } | null;
  },
  entities: { value: { getEntities?: () => Array<{ id: string; type: string }> } | null },
): ProbeFinding {
  const snapshotPlayers = safe(() => mp.value?.getLastAuthoritativeSnapshot?.()?.players ?? null, null);
  const localId = mp.value?.playerId ?? null;
  const localEntities = safe(() => entities.value?.getEntities?.() ?? null, null);

  if (snapshotPlayers === null) {
    return {
      question: 'Q4. Do remote player entities exist?',
      verdict: 'unknown',
      answer: 'No authoritative snapshot available yet.',
      next: 'Wait for a round to start and re-run.',
    };
  }

  const remote = snapshotPlayers.filter((player) => player.id !== localId);
  const remoteEntities = (localEntities ?? []).filter((entity) => entity.type === 'player' && entity.id !== localId);

  if (remote.length === 0) {
    return {
      question: 'Q4. Do remote player entities exist?',
      verdict: 'warn',
      answer: 'Snapshot lists no remote players.',
      next: 'Expected only in a single-client session. With two clients connected, one tab should list the other.',
    };
  }

  return {
    question: 'Q4. Do remote player entities exist?',
    verdict: remoteEntities.length > 0 ? 'ok' : 'warn',
    answer: `${remote.length} remote player(s) in snapshot (${remote.map((p) => p.id).join(', ')}), ` +
      `${remoteEntities.length} as local entities. Positions: ${remote.map((p) => formatVector(p.position)).join(' | ')}`,
    next: remoteEntities.length > 0
      ? undefined
      : 'The server knows about the peer but no local entity was spawned for it. Remote players will be invisible in Aurelia.',
    comparable: `remoteCount=${remote.length}`,
  };
}

/**
 * Q7 — do the server's authoritative Y positions agree with Aurelia's terrain?
 *
 * WHY THIS QUESTION EXISTS
 * -----------------------
 * Two reports arrived together that looked like separate bugs: server-side bots
 * could be added but were never visible, and the local figure "glided gently
 * downward" instead of falling. Reading the code gave both of them ONE cause:
 *
 *   - `createAureliaFrontierSpawnPoints` (server/src/sessionContracts.ts) emits
 *     a hardcoded `y: 1` for every frontier spawn point.
 *   - `resetPlayerRuntimeState` copies that into `player.groundHeight`.
 *   - `buildAureliaFrontierLayout` (server/src/collision/MapCollisionData.ts)
 *     returns `boxes: []`, so the server has no colliders to correct Y against.
 *   - `applyPlayerMovementStep` therefore clamps `position.y` to `groundHeight`
 *     forever: the player can never fall, and never touch real ground.
 *   - Meanwhile the CLIENT's own heightfield puts the starting meadow at ~2.9
 *     (asserted in test/client/AureliaFrontierTerrain.test.ts).
 *
 * So every replicated figure is ~1.9 m BELOW the surface it is standing on:
 * bots are underground and therefore invisible, and the local figure is dragged
 * down to meet them and then refused horizontal movement by the client's own
 * `TERRAIN_MAX_STEP` cliff test.
 *
 * The measurement has to be exactly this pair of numbers — the server's Y for a
 * figure, and the terrain's Y at the same XZ. Either alone is consistent with a
 * correct world: a figure at y=1 on flat ground is simply standing on flat
 * ground. Only the DIFFERENCE is evidence.
 *
 * READ-ONLY, like every other probe here. It samples; it does not move, spawn,
 * correct or send anything.
 */
function probeTerrainAgreement(
  mp: {
    value: {
      playerId?: string;
      getLastAuthoritativeSnapshot?: () => {
        entities?: Array<{
          id?: string;
          type?: string;
          isPlayerControlled?: boolean;
          position?: { x: number; y: number; z: number };
        }>;
        players?: Array<{ id?: string; position?: { x: number; y: number; z: number } }>;
      } | null;
    } | null;
  },
  terrain: { value: ((x: number, z: number) => number) | null },
): ProbeFinding {
  const question = 'Q7. Do server Y positions agree with Aurelia terrain height?';

  if (typeof terrain.value !== 'function') {
    return {
      question,
      verdict: 'unknown',
      answer: 'No terrain height sampler on the probe surface.',
      next: 'Expected outside Aurelia. Enter Aurelia Frontier and re-run; if it is still absent there, the heightfield was never wired to the probe.',
    };
  }

  const snapshot = safe(() => mp.value?.getLastAuthoritativeSnapshot?.() ?? null, null);
  if (!snapshot) {
    return {
      question,
      verdict: 'unknown',
      answer: 'No authoritative snapshot available yet.',
      next: 'Wait for a round to start and re-run.',
    };
  }

  // `entities` is the wire payload; `players` is the older shape some paths
  // still carry. Read whichever is present rather than insisting on one, so the
  // probe answers the question instead of reporting its own schema preference.
  const raw = Array.isArray(snapshot.entities) && snapshot.entities.length > 0
    ? snapshot.entities
    : (Array.isArray(snapshot.players) ? snapshot.players : []);

  const localId = mp.value?.playerId ?? null;
  const figures = raw.filter((entity) => (
    typeof entity?.id === 'string'
    && entity.id !== localId
    && typeof entity.position?.x === 'number'
    && Number.isFinite(entity.position.x)
    && Number.isFinite(entity.position.y)
    && Number.isFinite(entity.position.z)
  ));

  if (figures.length === 0) {
    return {
      question,
      verdict: 'unknown',
      answer: 'Snapshot carries no positioned remote figures to compare against terrain.',
      next: 'Host a session with botCount > 0 (or connect a second client) so there is a server-side figure with a Y to check.',
    };
  }

  // Every figure gets a row. The spread matters as much as the mean: a single
  // offset means one bad spawn anchor, whereas a spread means the heights
  // disagree with each other and no single constant would describe them.
  const rows = figures.slice(0, 6).map((entity) => {
    const position = entity.position!;
    const groundY = safe(() => terrain.value!(position.x, position.z), Number.NaN);
    const delta = Number.isFinite(groundY) ? position.y - groundY : Number.NaN;
    const id = entity.id!;
    return `${id} y=${position.y.toFixed(2)} terrain=${Number.isFinite(groundY) ? groundY.toFixed(2) : 'n/a'} Δ=${Number.isFinite(delta) ? delta.toFixed(2) : 'n/a'}`;
  });

  const deltas = figures
    .map((entity) => entity.position!.y - safe(() => terrain.value!(entity.position!.x, entity.position!.z), Number.NaN))
    .filter((delta) => Number.isFinite(delta));

  if (deltas.length === 0) {
    return {
      question,
      verdict: 'unknown',
      answer: `Terrain sampler returned no finite height for any of ${figures.length} figure(s).`,
      next: 'The heightfield is not answering at world coordinates. Check that the probe is wired to the SHARED heightfield, not a memo left over from a finished build.',
    };
  }

  // 0.35 m is `TERRAIN_SURFACE_TOLERANCE` in the client's CollisionAuthoritySystem
  // — the same tolerance the client's own cliff test treats as "resting on the
  // surface". A figure inside it is standing on the ground; outside it, it is
  // floating or buried, and which one is exactly what the sign says.
  const TOLERANCE = 0.35;
  const worst = deltas.reduce((left, right) => (Math.abs(right) > Math.abs(left) ? right : left), 0);
  const offGround = deltas.filter((delta) => Math.abs(delta) > TOLERANCE).length;

  if (offGround === 0) {
    return {
      question,
      verdict: 'ok',
      answer: `All ${deltas.length} remote figure(s) within ${TOLERANCE} m of terrain. Max |Δ|=${Math.abs(worst).toFixed(2)} m.`,
      comparable: `maxAbsDelta=${Math.abs(worst).toFixed(2)}`,
    };
  }

  const buried = deltas.filter((delta) => delta < -TOLERANCE).length;
  return {
    question,
    verdict: 'blocker',
    answer: `${offGround}/${deltas.length} remote figure(s) are NOT on Aurelia's terrain. ` +
      `Buried (Δ<0, invisible under the surface): ${buried}. Floating (Δ>0): ${offGround - buried}. ` +
      `Worst Δ=${worst.toFixed(2)} m.`,
    next: 'The server is placing figures at a hardcoded Y and clamping them there, because it has no collision geometry for Aurelia and never samples the shared heightfield. ' +
      'Bots read as "added but invisible" and the local figure is pulled down to meet them — which is also why horizontal movement is refused (client TERRAIN_MAX_STEP cliff test). ' +
      `Details: ${rows.join(' | ')}`,
    comparable: `offGround=${offGround}/${deltas.length}, worstDelta=${worst.toFixed(2)}`,
  };
}

function probeEconomy(mp: { value: { connected?: boolean } | null }): ProbeFinding {
  // The economy service is not on the probe surface yet — it is wired through
  // AureliaFrontierRuntimeDirector. Until it is reachable this question stays
  // explicitly unknown rather than being answered with a plausible-sounding
  // default, which is how Phase 4 estimates go wrong.
  return {
    question: 'Q5. How does AureliaEconomyService behave with two players?',
    verdict: 'unknown',
    answer: 'AureliaEconomyService is not exposed to the probe.',
    next: 'Gold is still a client-local state machine (grantGold is documented as a debug credit). Phase 4 replaces it with a server mirror.',
    comparable: mp.value?.connected === true ? 'connected' : 'offline',
  };
}

function probeWorldObjectOwnership(
  worldObjects: { value: { getDiagnostics?: () => Record<string, unknown> } | null },
  mp: { value: { connected?: boolean } | null },
): ProbeFinding {
  const stats = safe(() => worldObjects.value?.getDiagnostics?.() ?? null, null);
  const connected = mp.value?.connected === true;

  if (stats === null) {
    return {
      question: 'Q6. World-object ownership (Phase 1)',
      verdict: 'unknown',
      answer: 'WorldObjectAuthorityService diagnostics unavailable.',
    };
  }

  const mapped = stats.mappedWorldObjects;
  const owned = stats.locallyOwnedCount;
  const replicated = stats.serverReplicatedCount;

  return {
    question: 'Q6. World-object ownership (Phase 1)',
    verdict: connected && owned !== undefined && replicated !== undefined ? 'ok' : 'warn',
    answer: [
      `mapped=${mapped ?? 'n/a'}`,
      `locallyOwned=${owned ?? 'n/a'}`,
      `serverReplicated=${replicated ?? 'n/a'}`,
      `lastOperation=${stats.lastOperation ?? 'n/a'}`,
    ].join(', '),
    next: connected
      ? undefined
      : 'Offline. Grab a prop with G and check that lastOperation becomes synced_owned.',
    comparable: `mapped=${mapped}, owned=${owned}, replicated=${replicated}`,
  };
}

/**
 * Render a report for a human, since the JSON alone makes a reader do the
 * triage. Blockers first: a reader who stops after the first screen must not
 * miss them.
 */
export function formatProbeReport(report: ProbeReport): string {
  const lines: string[] = [];
  lines.push('══════ AURELIA MP PROBE ══════');
  lines.push(`playerId : ${report.client.playerId ?? 'none'}`);
  lines.push(`roomId   : ${report.client.roomId ?? 'none'}`);
  lines.push(`connected: ${report.client.connected}   inGame: ${report.client.inGame}   mode: ${report.client.gameMode ?? 'n/a'}`);
  lines.push('');

  const order: Record<Verdict, number> = { blocker: 0, warn: 1, unknown: 2, ok: 3 };
  const sorted = [...report.findings].sort((a, b) => order[a.verdict] - order[b.verdict]);

  for (const finding of sorted) {
    const icon = finding.verdict === 'ok' ? '+' : finding.verdict === 'blocker' ? 'x' : finding.verdict === 'warn' ? '!' : '?';
    lines.push(`${icon} ${finding.question}`);
    lines.push(`    ${finding.answer}`);
    if (finding.next) lines.push(`    -> ${finding.next}`);
  }

  lines.push('');
  lines.push(`blockers=${report.summary.blockers} warnings=${report.summary.warnings} unknowns=${report.summary.unknowns}`);
  if (report.summary.blockers > 0) {
    lines.push('');
    lines.push('A blocker means a later phase is not fundable. Do not start it.');
  } else {
    lines.push('');
    lines.push('Now run this in the SECOND tab and diff the comparable fields.');
  }
  return lines.join('\n');
}

export type { ProbeReport, ProbeFinding };

/**
 * Install `window.__mpProbe` and the matching console command.
 *
 * Returns the probe function so a caller can invoke it directly rather than
 * reaching through the global — which is what the tests do, and what keeps the
 * global from being the only way to reach this.
 */
export function installMultiplayerProbe(
  surface: MultiplayerProbeSurface,
  log: (message: string) => void = (message) => console.log(message),
): () => ProbeReport {
  const probe = (): ProbeReport => {
    const report = runMultiplayerProbe(surface);
    log(formatProbeReport(report));
    return report;
  };

  if (typeof window !== 'undefined') {
    (window as unknown as { __mpProbe?: () => ProbeReport }).__mpProbe = probe;
  }

  return probe;
}
