/**
 * Spawner evaluation: decides whether and where an enemy may be created.
 *
 * Extracted from DummyEnemySystem.processPrefabSpawners(). That method had
 * grown to ~170 lines mixing five independent concerns: nav-mesh bootstrapping,
 * marker visibility, distance-tier gating, zone gating, and the actual spawn
 * bookkeeping. Separating them makes each rule testable and keeps the spawn
 * policy legible without wading through the simulation.
 *
 * This class owns NO state of its own. All mutable bookkeeping (cooldowns,
 * cadence timestamps, the nav-mesh-applied set) lives in a plain
 * {@link SpawnerBookkeeping} record supplied by the caller, so `clearAll()` in
 * the owning system remains a single authoritative reset.
 */

import { time as engineTime, random as engineRandom } from '@engine/0-foundation/foundation/EngineGlobals';
// A VALUE import from the shared barrel, which is the one place a 2-systems
// file may take content from — not the `4-runtime/content` shell. That shell
// exists so the content module can be moved without touching eight import
// sites, and this file is not one of them: reaching up into `4-runtime` from
// `2-systems` would invert the layering the shell's own header describes.
import { resolveAureliaLeashRadius, type Vector3 as Vec3 } from '@shared/contracts';
import type { DummyEnemyVariantId } from './DummyEnemyVariants';
// The role vocabulary is the pack manifest's, not a second one invented here: a
// zone roster that says "3" and a template that says SUPPORT_SHAMAN have to
// mean the same thing, and two independent copies of that numbering is exactly
// how a healer silently becomes a flying harasser. The manifest is a leaf
// (type-only import of the variants, which themselves import nothing), so this
// introduces no cycle.
import { PACK_ROLE_COUNT } from '../frontier/FrontierPackManifest';

/** Mutable spawner bookkeeping, owned by the system and reset on teardown. */
export interface SpawnerBookkeeping {
  /** Per-spawner respawn cooldown in seconds. */
  spawnPointCooldowns: Map<string, number>;
  /** Per-spawner respawn cooldown in seconds (area spawners). */
  spawnerCooldowns: Map<string, number>;
  /** Last spawn attempt timestamp per spawner, for cadence gating. */
  spawnerCadenceByEntityId: Map<string, number>;
  /**
   * Earliest timestamp at which a rejected SPAWN POINT may try again, in
   * milliseconds — the same `REJECTION_RETRY_MS` budget the spawner path charges
   * into `spawnerCadenceByEntityId`.
   *
   * Separate from `spawnerCooldowns` because that one is in SECONDS and is
   * charged on a successful spawn; this is a wall-clock deadline in ms, and only
   * a rejection writes it. Merging them would mean either paying the respawn delay
   * for a spawn that never happened, or losing the retry bound entirely.
   *
   * Its own entry rather than the spawner path's map, despite the two sharing a
   * budget: the spawner map is written unconditionally on every attempt, so a
   * deadline parked there would be erased by the very next evaluation before it
   * could ever be read.
   */
  spawnPointRetryAt: Map<string, number>;
  /** Entity ids whose one-shot nav-mesh init has already run. */
  navMeshInitApplied: Set<string>;
}

/** Distance tiers, in metres-squared. */
export const ACTIVE_DISTANCE_SQUARED = 50 * 50;
export const REDUCED_DISTANCE_SQUARED = 100 * 100;
/** Minimum gap between spawn attempts from a reduced (50-100m) spawner. */
export const REDUCED_SPAWNER_CADENCE_MS = 8000;

/**
 * Floor between placement attempts that were REJECTED for standing too close to
 * the player, in milliseconds. Only applies in the 'active' band.
 *
 * A rejection writes no cooldown — per-spawner and zone cooldowns are only
 * charged on a real spawn — so without this a spawner the player is standing
 * next to re-rolls its roster and re-samples its disc every single frame. The
 * 'reduced' band is already bounded by `REDUCED_SPAWNER_CADENCE_MS`, whose stamp
 * is written before placement; this covers the band where `cadenceMs` is 0.
 *
 * 400 ms: long enough to bound the waste, short enough that a spawner in view
 * still repopulates without the player noticing a delay.
 */
const REJECTION_RETRY_MS = 400;

/**
 * Float margin added to a district's own dormancy bound, in metres.
 *
 * Not a tuning value: it exists so that a mob sitting exactly on one edge of a
 * district and a player standing exactly on the opposite edge is a genuine
 * "still inside" case rather than a knife-edge comparison that can land either
 * way on the last bit of a float.
 */
export const DORMANT_DISTRICT_HEADROOM_METERS = 1;

/**
 * Squared player distance beyond which something bound to a district of
 * `districtRadius` metres is treated as dormant.
 *
 * WHY THIS IS NOT A FLAT 100m
 * --------------------------
 * `REDUCED_DISTANCE_SQUARED` is a hard cut at 100m, and the districts in
 * `AureliaSpawnZones` are 110-160m across. A mob therefore goes dormant while
 * it is still standing in the middle of its own district, if the player is on
 * the far side of that district — and a dormant mob is hidden AND frozen. It
 * keeps counting against the zone's `populationCap` (the cap is recomputed from
 * every non-dead dummy), so a zone whose far half is dormant looks empty to the
 * player while being, internally, full of mobs that can neither be seen nor
 * reached. That is the whole "the zone is empty" report.
 *
 * The bound is therefore the DIAMETER of the district, not a constant: a mob
 * clamped inside a district of radius R and a player standing anywhere inside
 * that same district are at most 2R apart, so with the threshold at 2R a mob
 * can never go dormant while the player is in the district it belongs to. The
 * far field still dormancies — a district the player has not walked into is
 * still 2R or further away — which is the whole point of the tier.
 *
 * `districtRadius` 0 (an un-zoned, hand-placed spawner or mob) keeps the
 * original 100m, so nothing outside Aurelia changes behaviour.
 */
export function resolveDormantDistanceSquared(districtRadius: number): number {
  if (!Number.isFinite(districtRadius) || districtRadius <= 0) return REDUCED_DISTANCE_SQUARED;
  const diameter = districtRadius * 2 + DORMANT_DISTRICT_HEADROOM_METERS;
  const bound = Math.max(Math.sqrt(REDUCED_DISTANCE_SQUARED), diameter);
  return bound * bound;
}

/**
 * Refuse to spawn within 14m of the player. Without this an enemy killed next
 * to the player was replaced within a frame at a point inside the player's own
 * view, which read as the corpse resurrecting in place.
 */
export const MIN_SPAWN_DISTANCE_SQ = 14 * 14;

/**
 * A corpse keeps its ground for this long, in metres-squared.
 *
 * Separate from `MIN_SPAWN_DISTANCE_SQ` and deliberately narrower. The 14m
 * guard stops a mob popping into the player's face, which is a spawn POLICY
 * question. This one stops a mob being laid on a body that is still collapsing
 * on screen, which is a LIFECYCLE question — the corpse exists for 0.42s after
 * the kill and a replacement laid inside it reads as the corpse standing back
 * up rather than as a new enemy arriving.
 *
 * 4m is a body plus a stride: far enough that the replacement is unmistakably a
 * different mob somewhere else, close enough that it does not open a hole in a
 * district's density either.
 */
export const CORPSE_RESERVATION_RADIUS_SQ = 4 * 4;

/**
 * A hard boundary that keeps an enemy inside the area it was spawned for.
 * `x`/`z` is the zone centre and `radius` is how far the enemy may stray from
 * it before it is steered back. This is what makes a zone feel like a
 * district rather than a spawning pool that drains into the rest of the map.
 */
export interface SpawnLeash {
  x: number;
  z: number;
  radius: number;
}

/** The subset of the zone registry this evaluator needs. */
export interface SpawnerZoneRegistryLike {
  getZone(zoneId: string): {
    id: string;
    label: string;
    x: number;
    z: number;
    radius: number;
    level: number;
    levelVariance: number;
    populationCap: number;
    locked: boolean;
    roster: ReadonlyArray<{ enemyType: 'default' | 'flyingMask'; variantId: DummyEnemyVariantId; weight: number; packRole?: number }>;
  } | null;
  isDiscovered(zoneId: string): boolean;
  isReadyToSpawn(zone: unknown): boolean;
  markSpawned(zone: unknown, respawnDelaySeconds: number): void;
  /**
   * Picks this zone's next enemy.
   *
   * `packRole` rides along with the pick rather than being a separate roll: a
   * role is a property of WHICH enemy was chosen, so splitting them would let
   * the registry hand back a shaman's body with a kiter's behaviour.
   */
  roll(zone: unknown, random01: number): { enemyType: 'default' | 'flyingMask'; variantId: DummyEnemyVariantId; level: number; packRole?: number };
  tick(dt: number): void;
}

/** Everything the evaluator needs from the owning system. */
export interface SpawnerEvaluatorContext {
  bookkeeping: SpawnerBookkeeping;
  getZoneRegistry: () => SpawnerZoneRegistryLike | null;
  isSpatialDormancyEnabled: () => boolean;
  rebuildNavMesh: () => void;
  countAliveFromSource: (sourceSpawnerId: string) => number;
  /**
   * True when a corpse still lying on the ground is within `radiusSquared` of
   * (x, z).
   *
   * A port rather than a field because the corpse records live in the owning
   * system, not here. The evaluator is stateless by design; everything it needs
   * to know about the world arrives through this context.
   */
  isNearCorpse: (x: number, z: number, radiusSquared: number) => boolean;
  spawn: (
    x: number,
    y: number,
    z: number,
    enemyType: 'default' | 'flyingMask',
    variantId: DummyEnemyVariantId,
    sourceId: string,
    level: number,
    leash?: SpawnLeash | null,
    /**
     * What the mob is FOR, distinct from what it looks like. Position 9 to
     * match `DummyEnemySystem.spawnDummy`, which is where it lands.
     *
     * Omitted means swarmer, which is why this is optional: every zone spawner
     * that predates roles omits it and keeps behaving exactly as before.
     */
    packRole?: number,
  ) => void;
  applyMarkerVisibility: (entity: unknown, entityId: string, hideInPlay: boolean) => void;
  /**
   * True when somebody OTHER than this client owns the mob population, so every
   * spawner/spawn-point entity must be skipped for this frame.
   *
   * WHY THIS EXISTS — THE SECOND MOB POPULATION
   * -------------------------------------------
   * The Aurelia frontier runs two unrelated populations at once, and until this
   * port existed nothing told the local one to stand down:
   *
   *   - the offline pack (`DummyEnemySystem` + this evaluator), which simulates
   *     locally and draws `dummyPrefab` silhouettes, and
   *   - the server-authoritative pack (`FrontierPackPresenter` on the client,
   *     `FrontierPackRuntime` on the server), which arrives as 20 Hz snapshots
   *     and draws archetype-coloured boxes.
   *
   * Both create visible entities in the same scene, in the same zones, and a
   * player cannot tell them apart. So on a connected frontier session the local
   * spawner would keep topping up its own population next to the server's, and
   * the two would drift apart — the local mobs would still be there after the
   * server despawned theirs, and the player would be shooting something that no
   * longer exists anywhere but locally.
   *
   * It is a PORT and not a flag for one reason: the owning system must not know
   * what a multiplayer session is. This file is `2-systems`, which has no
   * business naming the network layer, and a boolean captured at boot would be
   * wrong twice over — `MultiplayerClient.connected` is false when the runtime is
   * constructed and true minutes later, so a captured value would suppress
   * nothing at all.
   *
   * OPTIONAL, and absent means "spawn locally". Every existing caller and test
   * double keeps working unchanged, which is the correct default: a mode with
   * no session owner is the offline case, and offline is where this spawner is
   * the authority.
   */
  isLocalSpawningSuppressed?: () => boolean;
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function readPositiveInt(value: unknown, fallback: number): number {
  return Math.max(1, Math.floor(readNumber(value, fallback)));
}

function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function readEnemyType(value: unknown): 'default' | 'flyingMask' {
  return value === 'flyingMask' ? 'flyingMask' : 'default';
}

function readVariantId(value: unknown, enemyType: 'default' | 'flyingMask'): DummyEnemyVariantId {
  if (value === 'decay-husk' || value === 'canopy-stalker' || value === 'rot-mask') return value;
  return enemyType === 'flyingMask' ? 'rot-mask' : 'decay-husk';
}

/**
 * Reads a pack role off a roster entry, or undefined for "just a mob".
 *
 * The upper bound is the role count, and a role outside it is DROPPED rather
 * than clamped: clamping would silently turn a typo'd `9` into the flying
 * harasser, which is a mob that ignores ground separation and hovers. Dropping
 * it produces a plain swarmer, which is visibly wrong for one spawn instead of
 * mysteriously floating.
 */
function readPackRole(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const role = Math.round(value);
  return role >= 0 && role < PACK_ROLE_COUNT ? role : undefined;
}

/**
 * Picks one entry from a hand-placed spawner's pool.
  *
  * `packRole` is part of the declared shape because the caller reads it here,
  * in the untagged branch of `evaluateSpawner`, and the roster type at the top
  * of this file carries `packRole?: number` on every entry. The declared type
  * had drifted to two of the three fields, so a hand-placed spawner's pool
  * silently dropped the role: `pick.packRole` did not exist, every mob from a
  * manually placed spawner came out a swarmer, and only zone-spawned packs ever
  * produced a shaman or kiter.
  *
 * The runtime value is always unvalidated `Record<string, unknown>`; the
 * `readPackRole` call at the call site is what validates it, including dropping
 * out-of-range roles rather than clamping them.
 */
function pickSpawnerEntry(pool: unknown): { enemyType?: unknown; variantId?: unknown; packRole?: unknown } {
  if (!Array.isArray(pool) || pool.length === 0) {
    return { enemyType: 'default', variantId: 'decay-husk' };
  }
  const index = Math.floor(engineRandom.next() * pool.length);
  const picked = pool[Math.max(0, Math.min(index, pool.length - 1))] as Record<string, unknown> | undefined;
  return picked ?? { enemyType: 'default', variantId: 'decay-husk' };
}

function randomPointAround(center: Vec3, radius: number): Vec3 {
  const angle = engineRandom.next() * Math.PI * 2;
  const distance = radius * Math.sqrt(engineRandom.next());
  return {
    x: center.x + Math.cos(angle) * distance,
    y: center.y,
    z: center.z + Math.sin(angle) * distance,
  };
}

function squaredDistanceXZ(a: { x: number; z: number }, b: { x: number; z: number } | null): number | null {
  if (!b) return null;
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  return dx * dx + dz * dz;
}

/**
 * Resolves a distance to a simulation tier.
 *
 * A null distance (no local player) resolves to 'active' rather than 'dormant',
 * which is why the caller must bail out entirely when there is no player:
 * without that guard every spawner in the scene runs at full rate, which is what
 * produced a ratcheting enemy count in the editor.
 *
 * `dormantDistanceSquared` is the caller's district-aware cut (see
 * {@link resolveDormantDistanceSquared}) and defaults to the flat 100m, so
 * every caller that has no district to reason about keeps the original
 * behaviour. The ACTIVE band is never widened: the coupling is one-directional
 * on purpose, because a mob standing in front of the player must be simulated
 * and drawn at full rate in a 160m district exactly as in a 12m one.
 */
export function resolveZoneTier(
  distanceSquared: number | null,
  spatialDormancyEnabled: boolean,
  dormantDistanceSquared: number = REDUCED_DISTANCE_SQUARED,
): 'active' | 'reduced' | 'dormant' {
  if (!spatialDormancyEnabled || distanceSquared === null) return 'active';
  if (distanceSquared < ACTIVE_DISTANCE_SQUARED) return 'active';
  if (distanceSquared < dormantDistanceSquared) return 'reduced';
  return 'dormant';
}

export class DummyEnemySpawnerEvaluator {
  private readonly ctx: SpawnerEvaluatorContext;

  constructor(ctx: SpawnerEvaluatorContext) {
    this.ctx = ctx;
  }

  /**
   * Evaluate every spawner/spawn-point entity for this frame.
   *
   * `localPlayerPosition` is required. Without a player there is nothing to
   * spawn around and no way to zone by distance, so the whole pass is skipped.
   */
  update(dt: number, entities: readonly unknown[], localPlayerPosition: { x: number; y: number; z: number }): void {
    // AUTHORITY GATE — before anything else, including the zone tick.
    //
    // Ahead of `getZoneRegistry().tick(dt)` on purpose: that call charges
    // respawn delays and advances zone cooldowns, so running it while the
    // population belongs to the server would spend the local zones' budgets on
    // a population that is never drawn. A gate that suppressed only the final
    // `spawn()` call would still let the bookkeeping run, and the zone would
    // come back ready to populate the instant the session dropped.
    //
    // Marker visibility is skipped with it on purpose too. The markers are the
    // spawner's own in-world gizmo, and a frontier session shows the pack the
    // server sent — leaving the spawner columns standing would advertise a
    // population this client is no longer responsible for.
    if (this.ctx.isLocalSpawningSuppressed?.() === true) return;

    // Zone cooldowns share the frame clock with the per-spawner ones.
    this.ctx.getZoneRegistry()?.tick(dt);
    const dormancy = this.ctx.isSpatialDormancyEnabled();

    for (const raw of entities) {
      const entity = raw as {
        id?: unknown;
        getComponent?: (name: string) => { data?: Record<string, unknown> } | undefined;
        getPosition?: () => Vec3;
      };
      const entityId = typeof entity?.id === 'string' ? entity.id : null;
      if (!entityId) continue;

      this.applyNavMeshInit(entity, entityId);

      const spawnPoint = entity.getComponent?.('enemySpawnPoint')?.data as Record<string, unknown> | undefined;
      const spawner = entity.getComponent?.('enemySpawner')?.data as Record<string, unknown> | undefined;
      const navMeshInit = entity.getComponent?.('navMeshInit')?.data as Record<string, unknown> | undefined;
      if (spawnPoint || spawner || navMeshInit) {
        this.ctx.applyMarkerVisibility(
          entity,
          entityId,
          readBoolean(spawnPoint?.hideInPlay ?? spawner?.hideInPlay ?? navMeshInit?.hideInPlay, true),
        );
      }

      if (spawnPoint) this.evaluateSpawnPoint(entity, entityId, spawnPoint, localPlayerPosition, dormancy, dt);
      if (spawner) this.evaluateSpawner(entity, entityId, spawner, localPlayerPosition, dormancy, dt);
    }
  }

  /** One-shot nav-mesh rebuild hook carried by some marker entities. */
  private applyNavMeshInit(entity: { getComponent?: (n: string) => { data?: Record<string, unknown> } | undefined }, entityId: string): void {
    const { bookkeeping } = this.ctx;
    const navMeshInit = entity.getComponent?.('navMeshInit')?.data as Record<string, unknown> | undefined;
    if (!navMeshInit || bookkeeping.navMeshInitApplied.has(entityId)) return;
    if (navMeshInit.rebuildOnLoad !== false) this.ctx.rebuildNavMesh();
    if (navMeshInit.once !== false) bookkeeping.navMeshInitApplied.add(entityId);
  }

  private evaluateSpawnPoint(
    entity: { getPosition?: () => Vec3 },
    entityId: string,
    spawnPoint: Record<string, unknown>,
    playerPos: { x: number; y: number; z: number },
    dormancy: boolean,
    dt: number,
  ): void {
    const { bookkeeping } = this.ctx;
    const center = entity.getPosition?.() ?? { x: 0, y: 1, z: 0 };
    if (resolveZoneTier(squaredDistanceXZ(center, playerPos), dormancy) === 'dormant') return;

    // A pending rejection budget blocks before anything is read, decremented or
    // sampled. Deliberately ahead of the cooldown decrement, because the cost this
    // guards is the policy evaluation further down and none of the bookkeeping
    // above it is worth touching.
    if (engineTime.now() < (bookkeeping.spawnPointRetryAt.get(entityId) ?? -Infinity)) return;

    const cooldown = Math.max(0, (bookkeeping.spawnPointCooldowns.get(entityId) ?? 0) - dt);
    bookkeeping.spawnPointCooldowns.set(entityId, cooldown);
    const maxAlive = readPositiveInt(spawnPoint.maxAlive, 1);
    if (this.ctx.countAliveFromSource(entityId) >= maxAlive || cooldown > 0) return;

    const position = randomPointAround(center, readNumber(spawnPoint.spawnRadius, 0));
    // The same POLICY `evaluateSpawner` runs, for the same reasons: a guard that
    // exists on one spawn path and not the other is a guard that is not real.
    // `spawnRadius` defaults to 0 here, which makes the spawn point the spawn
    // point's own position on every cycle — so without the player-distance test
    // this path would pop a mob into the player's face on a 5 s timer.
    if (!this.placementIsAllowed(position, playerPos, null)) {
      // Charged a retry budget too, and it matters MORE here than on the spawner
      // path. A rejected placement writes no cooldown — the respawn delay below
      // is only set on a real spawn — so a spawn point the player is standing on
      // would re-run the full policy, including `isNearCorpse`, which walks every
      // live dummy record, sixty times a second, for a point that cannot be
      // anywhere but the one place it already rejected.
      bookkeeping.spawnPointRetryAt.set(entityId, engineTime.now() + REJECTION_RETRY_MS);
      return;
    }
    const enemyType = readEnemyType(spawnPoint.enemyType);
    const variantId = readVariantId(spawnPoint.variantId, enemyType);
    this.ctx.spawn(position.x, position.y, position.z, enemyType, variantId, entityId, 1);
    bookkeeping.spawnPointCooldowns.set(entityId, Math.max(0.25, readNumber(spawnPoint.respawnDelaySec, 5)));
  }

  private evaluateSpawner(
    entity: { getPosition?: () => Vec3 },
    entityId: string,
    spawner: Record<string, unknown>,
    playerPos: { x: number; y: number; z: number },
    dormancy: boolean,
    dt: number,
  ): void {
    const { bookkeeping } = this.ctx;
    const center = entity.getPosition?.() ?? { x: 0, y: 1, z: 0 };
    const distanceSquared = squaredDistanceXZ(center, playerPos);
    let tier = resolveZoneTier(distanceSquared, dormancy);
    if (tier === 'dormant') {
      // Re-tested against the district this spawner belongs to before giving up.
      // The flat 100m cut is wrong for a district that is bigger than the cut:
      // a spawner 150m out in `verdant-hollow` is dormant by the constant but
      // is standing in the middle of the district the player is walking
      // through, and silencing it is what leaves that district empty.
      //
      // Done as a second test rather than an unconditional lookup because the
      // zone scan is the only allocation-free work in here that scales with
      // the number of zones, and the overwhelming majority of spawners are
      // dormant by the flat cut and never need it.
      const zoneId = typeof spawner.aureliaZoneId === 'string' ? spawner.aureliaZoneId : null;
      const registry = this.ctx.getZoneRegistry();
      const districtRadius = readNumber(zoneId && registry ? registry.getZone(zoneId)?.radius : 0, 0);
      tier = resolveZoneTier(distanceSquared, dormancy, resolveDormantDistanceSquared(districtRadius));
      if (tier === 'dormant') return;
    }

    // A 'reduced' zone (50-100m) must still spawn, just sparingly. Gating
    // spawning on the 'active' tier only (50m) silenced the world almost
    // everywhere: Aurelia spreads its spawners across a 500m map, so the player
    // was essentially always beyond 50m of every zone and nothing spawned at
    // all. Dormancy keeps far-field zones quiet; a slow top-up keeps the world
    // populated.
    const cadenceMs = tier === 'active' ? 0 : REDUCED_SPAWNER_CADENCE_MS;
    const lastTick = bookkeeping.spawnerCadenceByEntityId.get(entityId) ?? -Infinity;
    if (engineTime.now() < lastTick + cadenceMs) return;
    bookkeeping.spawnerCadenceByEntityId.set(entityId, engineTime.now());

    const cooldown = Math.max(0, (bookkeeping.spawnerCooldowns.get(entityId) ?? 0) - dt);
    bookkeeping.spawnerCooldowns.set(entityId, cooldown);
    if (this.ctx.countAliveFromSource(entityId) >= readPositiveInt(spawner.maxAlive, 6) || cooldown > 0) return;

    // No player-distance check here, deliberately.
    //
    // One used to sit at this line and it tested the SPAWNER's centre, which is
    // the wrong point: a spawner 20 m away with an 8 m radius passes such a test
    // and then drops a mob 12 m from the player — inside the very view the check
    // claims to protect. And it was not merely redundant next to the correct test
    // further down; it was strictly coarser, so it silenced a whole spawner for
    // a cycle instead of rejecting only the samples that landed too close. Every
    // zone spawner is rejection-sampled across its district, so a spawner whose
    // site happens to fall within 14 m of where the player is standing produced
    // nothing at all until they walked away — a district that looks empty for
    // reasons that have nothing to do with its population.
    //
    // The real test is `placementIsAllowed`, on the point that will contain a mob.

    const zoneId = typeof spawner.aureliaZoneId === 'string' ? spawner.aureliaZoneId : null;
    const registry = this.ctx.getZoneRegistry();
    let enemyType: 'default' | 'flyingMask';
    let variantId: DummyEnemyVariantId;
    let level = 1;
    let respawnDelay: number;
    let leash: SpawnLeash | null = null;
    let packRole: number | undefined;
    let zone: ReturnType<SpawnerZoneRegistryLike['getZone']> = null;

    if (zoneId && registry) {
      // A spawner tagged with `aureliaZoneId` is owned by that zone, which
      // decides whether it is unlocked yet, how many enemies the zone may have
      // alive in total, and what roster/level to use. Untagged spawners
      // (hand-placed in the editor, other game modes) skip all of this.
      zone = registry.getZone(zoneId);
      if (!zone) return;
      // A locked zone produces nothing at all, even with the player standing
      // next to it. This is the "unlock the map by walking" gate.
      if (zone.locked && !registry.isDiscovered(zoneId)) return;
      if (!registry.isReadyToSpawn(zone)) return;

      const roll = registry.roll(zone, engineRandom.next());
      enemyType = roll.enemyType;
      variantId = roll.variantId;
      level = roll.level;
      // The role comes back WITH the pick, because "which mesh" and "what it
      // does" are one decision. Without this line every enemy a district ever
      // produced was a swarmer: the shaman and kiter AI existed and was
      // reachable only from the single pack that spawns once at mode start.
      packRole = readPackRole(roll.packRole);
      respawnDelay = Math.max(0.25, readNumber(spawner.spawnIntervalSec, 9));
      // The zone bounds its enemies. A spawner can widen this locally, but it
      // can never exceed the zone's own radius, so a hand-placed spawner
      // cannot punch a hole in the district boundary.
      //
      // AND the zone's own radius is itself clamped to the world: a leash disc
      // centred on a zone near the map edge would otherwise reach past the level
      // barrier, and the mob path runs no bounds test to catch it. Verdant Hollow
      // is centred 356 m from the origin, so its leash is limited by the coast,
      // not by its authored radius. See `resolveAureliaLeashRadius` for why this
      // has to be a radius clamp and not a position clamp.
      const zoneRadius = readNumber(zone.radius, 0);
      const localRadius = readNumber(spawner.leashRadius, zoneRadius);
      const leashX = readNumber(zone.x, center.x);
      const leashZ = readNumber(zone.z, center.z);
      // A zone with no radius keeps the original meaning — "the spawner's own
      // leash, unconstrained by a district" — rather than collapsing to the
      // 2 m floor. The world clamp only has an opinion when the zone actually
      // declares a radius to clamp.
      const leashLimit = zoneRadius > 0
        ? resolveAureliaLeashRadius({ x: leashX, z: leashZ, radius: zoneRadius })
        : localRadius;
      leash = {
        x: leashX,
        z: leashZ,
        radius: Math.max(2, Math.min(localRadius, leashLimit)),
      };
    } else {
      const pick = pickSpawnerEntry(spawner.enemyPool);
      enemyType = readEnemyType(pick.enemyType);
      variantId = readVariantId(pick.variantId, enemyType);
      packRole = readPackRole(pick.packRole);
      respawnDelay = Math.max(0.25, readNumber(spawner.spawnIntervalSec, 3));
    }

    const position = randomPointAround(center, readNumber(spawner.spawnRadius, 8));
    // Shared placement POLICY. Both spawn paths decide the same three questions
    // here, so they can never answer them differently again — which is how
    // `evaluateSpawnPoint` shipped its whole life without a player-distance check
    // while the constant sat in the same file looking global.
    //
    // The RETRY budget is still per-path, and deliberately so: this one is
    // chargeable, because it is the only path whose rejection is caused by where
    // the player is standing. See the rejection branch below.
    if (!this.placementIsAllowed(position, playerPos, leash)) {
      // Stamped only on rejection, and only in the 'active' band.
      //
      // A rejection writes no cooldown — `spawnerCooldowns` and the zone cooldown
      // are charged further down, on a real spawn only. So without this, a
      // spawner the player is standing next to re-rolls its roster and re-samples
      // its disc EVERY FRAME while its zone is under cap.
      //
      // The reduced band is already bounded: `cadenceMs` is 8000 there, and the
      // stamp above is written before placement, so it never reaches this branch
      // with a zero budget. That is why the `cadenceMs === 0` test is a real
      // condition and not a redundant one.
      //
      // It reuses the same map the cadence gate reads, and needs no second read
      // here: with `cadenceMs` at 0 that gate is `now() < lastTick`, so a future
      // stamp blocks on its own next frame. An earlier version added a local
      // read-back of this same entry, which was dead on arrival — the entry had
      // been written earlier in the very same call, so the comparison was
      // `now() < now()`. A guard that cannot be true is worse than no guard.
      //
      // Milliseconds, matching `Engine.time.now()` and `REDUCED_SPAWNER_CADENCE_MS`.
      // Both halves of that pairing are load-bearing: were this seconds, the
      // reduced band would be an 8000-second gap between spawn attempts.
      if (cadenceMs === 0) {
        bookkeeping.spawnerCadenceByEntityId.set(entityId, engineTime.now() + REJECTION_RETRY_MS);
      }
      return;
    }

    this.ctx.spawn(position.x, position.y, position.z, enemyType, variantId, entityId, level, leash, packRole);
    bookkeeping.spawnerCooldowns.set(entityId, respawnDelay);
    if (zone) registry?.markSpawned(zone, respawnDelay);
  }

  /**
   * The one place a spawn position is allowed or rejected.
   *
   * Both `evaluateSpawnPoint` and `evaluateSpawner` end with these three tests,
   * and they are the same three for both: not on top of the player, not on top
   * of a corpse, not outside the boundary it would then be clamped to. They were
   * written out separately, which is why one of them shipped missing a check
   * while the constant sat in the same file looking global.
   *
   * Order matters and is fixed here rather than at each call site: a corpse check
   * before a player check would reject a legal spawn near the player for the
   * wrong reason, and the boundary check is last because it is the only one that
   * needs `leash`, which an unzoned spawner does not have.
   */
  private placementIsAllowed(
    position: Vec3,
    playerPos: Vec3,
    leash: SpawnLeash | null,
  ): boolean {
    // Tested against the SPAWN POINT, never the spawner. Testing the spawner
    // measures the wrong thing: a spawner 20 m from the player with a 15 m spawn
    // radius passes such a check and then drops a mob 5 m from them.
    if ((squaredDistanceXZ(position, playerPos) ?? 0) < MIN_SPAWN_DISTANCE_SQ) return false;

    // A corpse reserves its ground until the body stops being drawn, so a
    // replacement cannot be laid on top of one.
    if (this.ctx.isNearCorpse(position.x, position.z, CORPSE_RESERVATION_RADIUS_SQ)) return false;

    // Inside the leash. The leash is a circle at the ZONE centre, but the spawn
    // point is a disc around the SPAWNER, and spawner sites are rejection-sampled
    // anywhere up to the full `zone.radius` from that centre — so the worst case
    // is `zone.radius + spawnRadius`, a mob born 12-16 m outside its own boundary.
    // `applyLeash` would then snap it onto the edge on its first frame and clear
    // its path, and it would oscillate there forever: the reported "spawned
    // stuck, then it teleports".
    //
    // Rejected rather than pulled inward: pulling toward the centre would stack
    // rim-spawner mobs on one spot, which is the corpse problem wearing a hat.
    if (leash && leash.radius > 0) {
      const dx = position.x - leash.x;
      const dz = position.z - leash.z;
      if (dx * dx + dz * dz > leash.radius * leash.radius) return false;
    }

    return true;
  }
}
