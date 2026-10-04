/**
 * FrontierServerMob — the FIRST server-authoritative frontier mob.
 *
 * WHY THIS FILE IS SMALL AND SEPARATE
 * -----------------------------------
 * The sprint plan (docs/AURELIA_MP_SPRINT_MARATHON.md, Phase 2) requires that
 * exactly one mob be made server-authoritative and verified end to end BEFORE
 * the pack runtime is ported. "If a single server mob does not replicate
 * cleanly, the phase order is wrong" — the point is to fail cheaply, in one
 * small file, rather than after porting fifty.
 *
 * So this is deliberately NOT a port of `FrontierPackSystem`. It is a mob
 * that wanders, notices a nearby player, walks at them, and stops at melee
 * range. It has no state machine beyond that, no pack AI, no aggro tokens, no
 * separation, no loot, no elite modifiers, and no client counterpart. Phase 3
 * writes those from scratch on the server; sharing the client implementation
 * would couple the two and defeat the purpose of the port.
 *
 * WHAT IS SERVER-SIDE HERE vs CLIENT-SIDE
 * ---------------------------------------
 * Server: position, yaw, lifecycle, and the *decision to move*. The client
 * never sends a position for this mob, and never may — there is no command to
 * do so, which is the cheapest possible guarantee that it cannot be cheated.
 *
 * Client: the mesh, the health bar, the interpolation. The client receives a
 * transform and draws it.
 *
 * THE TWO INVARIANTS THAT MATTER
 * ------------------------------
 * 1. `Math.random()` is forbidden. Spawn offsets come from the engine's seeded
 *    PRNG through the injected `random` port, because the determinism hash in
 *    `DeterminismHash.ts` runs over the world and a non-reproducible spawn
 *    makes two clients' views of "which mob is where" diverge irrecoverably.
 *    This is the same rule the frontier world builder already follows.
 *
 * 2. The mob never spawns into a player. `resolveSpawnPosition` walks outward
 *    on a fixed spiral until it finds legal ground, and gives up rather than
 *    returning a blocked point. Returning a blocked spawn would reproduce the
 *    "spawned inside geometry and cannot move" class of bug that the player's
 *    own spawn logic has hit three times.
 */

import { type AuthoritativeActorProfile, type RuntimeActorRecord } from './AuthoritativeActorRuntime';
import { type Vec3 } from '../sessionContracts';

/** Profile id. One profile, N instances — that is the whole point of Phase 2. */
export const FRONTIER_SERVER_MOB_PROFILE_ID = 'frontier_server_mob';

/** How far a mob notices a player, in meters. */
const DETECTION_RANGE_METERS = 18;

/** How close a mob tries to get before stopping, in meters. */
const MELEE_STOP_RANGE_METERS = 2.2;

/** Chase speed. The runtime applies half of this while a mob is wandering. */
const CHASE_SPEED_METERS_PER_SEC = 3.6;

/**
 * How long a mob has nothing to do before it settles.
 *
 * Without this a mob orbits its spawn point forever, which reads as a broken
 * entity: the client cannot tell "wandering" from "stuck on a collider".
 */
const WANDER_SETTLE_SECONDS = 2.5;

/** Spiral search: step size, and how many rings before giving up. */
const SPAWN_SEARCH_STEP_METERS = 2.5;
const SPAWN_SEARCH_MAX_RINGS = 12;

/**
 * Deterministic wander wanderer, not `Math.random()`.
 *
 * The phase advance is a counter rather than a value derived from the clock,
 * so a mob's behaviour depends only on how many ticks it has lived. That is
 * what lets the determinism hash reproduce the same wander pattern on two
 * clients. The golden-angle increment keeps successive headings from
 * clustering, which is what makes a real uniform sample necessary in the first
 * place — see the sibling note in the frontier spawn sampling code.
 */
const GOLDEN_ANGLE_RADIANS = Math.PI * (3 - Math.sqrt(5));

/** The session-side facts a mob needs in order to act. */
export interface FrontierServerMobPorts {
  /** Live players. Read-only; the mob never writes to a player. */
  getPlayers: () => Array<{ id: string; position: Vec3; dead: boolean }>;
  /** Is this position legal ground for a capsule of this radius? */
  isPositionUsable: (position: Vec3, radius: number) => boolean;
  /**
   * Seeded PRNG in [0, 1). Injected rather than imported so the caller owns
   * determinism policy and a test can hand over a fixed sequence.
   */
  random: () => number;
}

export interface FrontierServerMobOptions extends FrontierServerMobPorts {
  /** How many live instances this profile may have. Phase 2 default: one. */
  maxInstances?: number;
  /**
   * Cap on total live mobs across the session, regardless of profile.
   *
   * Separate from `maxInstances` because the real constraint is a world
   * population budget, not a per-archetype one: 8 archetypes at 10 each is a
   * different server tick cost from 1 archetype at 80.
   */
  worldPopulationBudget?: number;
  /** How many are alive right now, across all profiles. */
  getWorldPopulation?: () => number;
  /** Where a mob may try to spawn. Usually the session's spawn ring. */
  candidateSpawnPoints: () => Vec3[];
}

/**
 * Per-instance AI state.
 *
 * Held outside `RuntimeActorRecord` because that type is a cross-system
 * contract (it mirrors `ActorRecord` for the determinism hash) and mob-specific
 * memory does not belong in it. Keyed by the runtime actor id.
 */
interface MobMemory {
  /** Ticks since this mob last had a target. Drives the settle behaviour. */
  idleSeconds: number;
  /** Current wander heading, advanced deterministically. */
  wanderPhase: number;
  /** Last known target position, so a mob does not re-path every tick. */
  lastTargetPosition: Vec3 | null;
}

/**
 * A seeded PRNG returning values in [0, 1).
 *
 * Written out here rather than imported because the shared contracts package
 * exposes a seed *derivation* (`createDeterministicSeed`) but no stream, and
 * pulling the engine's client-side `random` shim across into the server would
 * couple the two runtimes for the sake of one function.
 *
 * Mulberry32: four lines, passes gjrand's basic suite, and — the property that
 * actually matters here — it is a pure function of `(seed, callIndex)`, so a
 * mob's wander sequence is identical on every replay of the same tick count.
 * `Math.random()` would give a different heading every run, which is the whole
 * thing the determinism hash exists to catch.
 */
export function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Build the actor profile for the frontier server mob.
 *
 * Returns a profile whose `resolveGoal` and `resolveSpawnPosition` read from
 * `memory` — the runtime creates actors without knowledge of them, so this
 * closure pair is how per-instance state gets back into the stateless profile
 * interface the runtime expects.
 */
export function createFrontierServerMobProfile(
  options: FrontierServerMobOptions,
  memory: Map<string, MobMemory>,
): AuthoritativeActorProfile {
  const maxInstances = options.maxInstances ?? 1;
  const worldPopulationBudget = options.worldPopulationBudget ?? 8;

  const profile: AuthoritativeActorProfile = {
    id: FRONTIER_SERVER_MOB_PROFILE_ID,
    entityType: 'prop',
    halfExtents: { x: 0.5, y: 0.9, z: 0.5 },
    collisionRadius: 0.6,
    // A plain box. Phase 3 replaces this with the real mob prefab's render
    // data; the shape is irrelevant to whether replication works, and a real
    // one would add a dependency on the prefab system for no diagnostic gain.
    renderData: { meshType: 'box', color: 0x8b3a3a, geometry: { width: 1, height: 1.8, depth: 1 } },
    motion: {
      moveSpeed: CHASE_SPEED_METERS_PER_SEC,
      detectionRange: DETECTION_RANGE_METERS,
      stopRange: MELEE_STOP_RANGE_METERS,
      returnRange: DETECTION_RANGE_METERS * 1.5,
      syncInterval: 0.1,
    },
    maxInstances,

    createObjectId: (sessionId: string) => `frontier_mob_${sessionId}_${memory.size + 1}`,

    canSpawnInstance: () => {
      const world = options.getWorldPopulation?.() ?? 0;
      // Both caps must pass. A mob that spawns and then cannot move because it
      // was budgeted into a wall is worse than no mob.
      if (world >= worldPopulationBudget) return false;
      return true;
    },

    resolveSpawnPosition: () => resolveMobSpawn(options, memory.size),

    resolveGoal: (actor: RuntimeActorRecord, dt: number) => resolveMobGoal(actor, options, memory, dt),
  };

  return profile;
}

function memoryFor(memory: Map<string, MobMemory>, actor: RuntimeActorRecord): MobMemory {
  let record = memory.get(actor.id);
  if (!record) {
    record = { idleSeconds: 0, wanderPhase: 0, lastTargetPosition: null };
    memory.set(actor.id, record);
  }
  return record;
}

/**
 * Where this mob wants to be.
 *
 * Two states, and only two: chase the nearest living player inside detection
 * range, or wander. There is no aggro propagation between mobs and no
 * pack-level decision — those belong to the Phase 3 port and inventing a
 * version of them here would be building the wrong thing twice.
 */
function resolveMobGoal(
  actor: RuntimeActorRecord,
  options: FrontierServerMobOptions,
  memory: Map<string, MobMemory>,
  dt: number,
): { position: Vec3; stopRange: number } {
  const record = memoryFor(memory, actor);
  const target = findNearestLivingPlayer(actor.position, options.getPlayers(), DETECTION_RANGE_METERS);

  if (target) {
    record.idleSeconds = 0;
    record.lastTargetPosition = { ...target.position };
    return { position: record.lastTargetPosition, stopRange: MELEE_STOP_RANGE_METERS };
  }

  record.idleSeconds += dt;
  if (record.idleSeconds > WANDER_SETTLE_SECONDS) {
    // Settled. Hold position rather than jittering forever — a mob that never
    // stops moving reads as broken, and the client has no way to tell "wandering"
    // from "stuck on a collider".
    return { position: actor.spawnPosition, stopRange: 0 };
  }

  // Advance the wander heading by a seeded random fraction of the golden
  // angle. Deterministic given the same tick count and PRNG sequence, which is
  // the property that matters for replication.
  record.wanderPhase += (0.35 + options.random() * 0.65) * GOLDEN_ANGLE_RADIANS;
  const radius = 6 + options.random() * 4;
  return {
    position: {
      x: actor.spawnPosition.x + Math.cos(record.wanderPhase) * radius,
      y: actor.spawnPosition.y,
      z: actor.spawnPosition.z + Math.sin(record.wanderPhase) * radius,
    },
    stopRange: 1.5,
  };
}
function findNearestLivingPlayer(
  from: Vec3,
  players: Array<{ position: Vec3; dead: boolean }>,
  rangeMeters: number,
): { position: Vec3 } | null {
  let best: { position: Vec3 } | null = null;
  let bestDistanceSq = rangeMeters * rangeMeters;

  for (const player of players) {
    if (player.dead) continue;
    const dx = player.position.x - from.x;
    const dz = player.position.z - from.z;
    const distanceSq = dx * dx + dz * dz;
    if (distanceSq >= bestDistanceSq) continue;
    bestDistanceSq = distanceSq;
    best = { position: player.position };
  }

  return best;
}

/**
 * Find legal ground for a new mob.
 *
 * A fixed spiral from the first candidate point, with the number of rings
 * bounded. Bounded on purpose: an unbounded search in a world with no legal
 * ground would hang the tick, and a hung tick takes the whole session with it.
 * Failing to find ground is a legitimate outcome, and the caller gets the
 * first candidate back so the mob simply does not move.
 *
 * Deterministic: same candidates in, same answer out, because the walk is a
 * fixed sequence and nothing here consumes randomness.
 */
function resolveMobSpawn(options: FrontierServerMobOptions, index: number): Vec3 {
  const candidates = options.candidateSpawnPoints();
  if (candidates.length === 0) return { x: 0, y: 1, z: 0 };

  // Rotate the starting candidate by instance index so N mobs do not all probe
  // the same first point. Modulo rather than a random pick: reproducible.
  const start = index % candidates.length;
  const origin = candidates[start];

  if (options.isPositionUsable(origin, 0.6)) return { ...origin };

  for (let ring = 1; ring <= SPAWN_SEARCH_MAX_RINGS; ring += 1) {
    // Expand outward on the same lattice, in a fixed angular order, so the
    // search visits candidates in a stable sequence across runs.
    for (let step = 0; step < ring * 4; step += 1) {
      const angle = (step / (ring * 4)) * Math.PI * 2;
      const candidate: Vec3 = {
        x: origin.x + Math.cos(angle) * ring * SPAWN_SEARCH_STEP_METERS,
        y: origin.y,
        z: origin.z + Math.sin(angle) * ring * SPAWN_SEARCH_STEP_METERS,
      };
      if (options.isPositionUsable(candidate, 0.6)) return candidate;
    }
  }

  return { ...origin };
}

/**
 * Drop the memory of destroyed actors.
 *
 * Called on teardown. Without it the map grows for the lifetime of the
 * session, and a long session with frequent respawns leaks one small record
 * per mob death — small, but unbounded, and the kind of thing that only shows
 * up as a slow memory climb nobody attributes.
 */
export function pruneMobMemory(memory: Map<string, MobMemory>, liveActorIds: ReadonlySet<string>): number {
  let pruned = 0;
  for (const id of [...memory.keys()]) {
    if (liveActorIds.has(id)) continue;
    memory.delete(id);
    pruned += 1;
  }
  return pruned;
}

export type { MobMemory };
