/**
 * DummyEnemyTypes.ts
 * ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
 *
 * All interfaces and structural adapter types formerly defined inline in
 * DummyEnemySystem.ts, extracted so the simulation file is not a wall of
 * type declarations. No behaviour changes: every field, docblock and optional
 * marker is identical.
 */

import type * as THREE from 'three';
import type { EntityHandle, SimulationKernel } from '@engine/1-kernel/core/public-api';
import type { Vector3 as Vec3 } from '@shared/contracts';
import type { DummyEnemyVariantId } from './DummyEnemyVariants';

// -----------------------------------------------------------------------------
// Runtime surface (injected by bootstrap, unidirectional layering)
// -----------------------------------------------------------------------------

/**
 * Runtime surface consumed by this system. Declared locally so the 2-systems
 * layer never imports from 4-runtime (unidirectional layering); the bootstrap
 * layer injects the concrete implementation at construction time.
 */
export interface DummyEnemyRuntimeSurface {
  getEntityManager(): DummyEnemyEntityManagerLike | null;
  getEntityRenderer(): DummyEnemyRendererLike | null;
  getStateManagerInstance?(): DummyEnemyStateStoreLike | null;
  isEngineInPlayMode?(): boolean;
}

/** Structural EntityManager surface used for local-player lookups. */
export interface DummyEnemyEntityManagerLike {
  getEntities(): Array<{ id: string; hasComponent(name: string): boolean; getPosition(): { x: number; y: number; z: number } }>;
  /**
   * Allocation-free single-entity lookup. Preferred over
   * `getEntities().find(...)`, which materialises an array of every live entity
   * on each call � see `EntityManager.findActiveByComponent`.
   *
   * Optional because this is a structural interface: a test double or an editor
   * shim may not implement it. Every call site falls back to the allocating
   * form, so an absent implementation is a slowdown rather than a break.
   */
  findActiveByComponent?(componentName: string): { id: string; hasComponent(name: string): boolean; getPosition(): { x: number; y: number; z: number } } | null;
  /** Full-fidelity creation. Mirrors into TransformSystem + SceneGraph. */
  createEntity(type: string, transform?: unknown): any;
  /**
   * Optional allocation-cheap creation. Preferred over `createEntity` for
   * dummies: the enemy transform is written straight onto the Three.js mesh
   * every frame by {@link DummyEnemyVisualSync}, so the entity never needs the
   * StateManager/SceneGraph mirror that makes `createEntity` cost ~50ms each.
   * Absent on older kernels � callers must fall back to `createEntity`.
   */
  createDetachedEntity?(type: string, transform?: unknown): any;
}

/** Structural EntityRenderer surface used for visual syncing. */
export interface DummyEnemyRendererLike {
  syncEntity(entity: unknown): void;
  getMeshForEntity(entityId: string): THREE.Object3D | null | undefined;
}

/** Structural StateManager surface used for marker visibility. */
export interface DummyEnemyStateStoreLike {
  get(path: string): unknown;
  set(path: string, value: unknown): boolean;
}

/**
 * Pack-AI surface, injected rather than imported.
 *
 * Declared structurally so the spawning layer never imports the frontier
 * systems, matching `DummyEnemyRuntimeSurface`. With no surface bound the
 * system behaves exactly as it did before packs existed, which is what keeps
 * every non-Aurelia mode unaffected.
 */
export interface DummyPackAiSurface {
  /**
   * Resolve the pack separation nudge for this mob, in m/s.
   *
   * @returns false when this mob has no crowd resolution, in which case the
   * caller falls back to its own separation.
   */
  resolveSeparation(entityId: string, x: number, z: number, out: { x: number; z: number }): boolean;
  /**
   * Wander velocity for this mob, in m/s, when it is milling rather than
   * hunting. @returns false when the mob should run its normal chase logic.
   */
  resolveWander(entityId: string, out: { x: number; z: number }): boolean;
  /**
   * Direct charge velocity at the player, for a committed chaser.
   *
   * Preferred over this system's own A* waypoint chase whenever it returns
   * true, because a waypoint path at engagement range makes a woken mob look
   * like it is milling: the repath timer means it can follow a stale waypoint
   * for a tenth of a second after it no longer needs one.
   *
   * @returns false for any state that is not committed to the chase, so the
   * caller falls back to its own pathfinding.
   */
  resolveChase?(entityId: string, playerX: number, playerZ: number, out: { x: number; z: number }): boolean;
  /** Promote this mob to ATTACKING once it is inside melee range. */
  markAttacking?(entityId: string): void;
  /**
   * Yaw the mob should face, or null to keep the default player-facing.
   *
   * Without this, the visual layer faces the local player unconditionally and a
   * mob that has not noticed you still stares straight at you � which makes a
   * dormant pack read as fifty statues rather than fifty sleepers.
   */
  resolveFacingYaw?(entityId: string): number | null;
  /**
   * True when the mob is airborne and must not be seated on terrain.
   *
   * Ground re-seating is the right behaviour for a walker and the wrong one for
   * a flier, so the authority for the distinction lives with the pack AI, not
   * with the movement code.
   */
  isAirborne?(entityId: string): boolean;
  /**
   * True when this mob is allowed to strike in melee.
   *
   * @returns true unless the pack AI explicitly says otherwise, so a mob with
   * no pack AI at all keeps its existing behaviour.
   *
   * This is a question the movement code cannot answer for itself, and it is not
   * the same question as "is this mob moving toward the player". Melee damage is
   * applied on distance alone, in the main integration path, so a mob that
   * stands perfectly still next to you still hits once per cooldown � a support
   * shaman that refuses to charge would still reach out and swing. The role owns
   * the answer, and the role lives on the other side of this port.
   */
  dealsMeleeDamage?(entityId: string): boolean;
  /**
   * "Has this mob noticed the player", as the owner of the AI state sees it.
   *
   * Distinct from `dealsMeleeDamage`, which asks whether a STRIKE is allowed. A
   * mob can be aggroed and unable to swing � a shaman that has noticed you and
   * is kiting � and it can also be neither, which is the interesting case: a
   * dormant mob that has not woken, and the walk home of one that lost the player
   * and is heading back to its anchor. Neither is answerable from movement code,
   * so the role owns it, and the role lives on the other side of this port.
   *
   * Purely presentational downstream: the answer moves arm pivots and nothing
   * else. A missing implementation is not a correctness problem, only a less
   * expressive one, which is why this is optional while `resolveFacingYaw` is
   * too and both fall back rather than defaulting to a lie.
   */
  resolveAggro?(entityId: string): boolean;
  /**
   * The flying unit's motion for this frame.
   *
   * SIGNATURE CONTRACT: `out.x` / `out.z` are VELOCITIES in m/s, while `out.y`
   * is an ABSOLUTE world Y. The asymmetry is deliberate � a flier's altitude is
   * a position the pack system owns outright, so it can hold a fixed height
   * above the terrain it is actually flying over. Handing back a vertical
   * velocity instead would force a second integration here, and the two would
   * drift apart within a few sweeps.
   *
   * @returns false for a grounded mob, so the caller keeps its own orbit path.
   * That is what lets a non-frontier level spawn a `flyingMask` through this same
   * entry point with no pack system bound at all.
   */
  resolveFlyMotion?(entityId: string, dt: number, out: { x: number; y: number; z: number }): boolean;
  /**
   * One-shot "fire a projectile now" intent for a ranged unit.
   *
   * The intent is LATCHED on the far side and consumed by the first call, so
   * the shot rate is independent of the frame rate. A cooldown tested here
   * instead would fire once per rendered frame rather than once per cooldown.
   *
   * `out.y` is a height ABOVE THE SHOOTER'S OWN GROUND LINE, not an absolute Y,
   * which is what makes a spitter on a slope aim at a chest rather than a
   * hillside.
   */
  resolveRangedFire?(entityId: string, out: { x: number; y: number; z: number }): boolean;
  /**
   * One-shot cast intent for a mob that has an ability, consumed by the first
   * call.
   *
   * The same latch contract as `resolveRangedFire`, and for the same reason: the
   * rate is owned by the 10 Hz pack sweep, and a cooldown tested here would be
   * evaluated once per rendered frame instead.
   *
   * The PORT deliberately carries no damage, no delivery and no effect list. It
   * hands over an ability ID and an aim point and nothing else, because the
   * payload is GAS's business: the moment this interface grows a damage number
   * or an effect id, the pack system and the GAS template have forked, and one
   * of them is now quietly wrong without saying which.
   *
   * `out.y` is a height ABOVE THE MOB'S OWN GROUND LINE, matching
   * `resolveRangedFire` � a caster on a slope must aim at a chest, not a hill.
   *
   * `out.rangeSq` is the latched distance, squared, so the caller can re-check
   * "is this mob still in range" after the wind-up without a sqrt in the 60 Hz
   * path.
   */
  resolveAbilityCast?(
    entityId: string,
    out: {
      abilityId: string;
      x: number;
      y: number;
      z: number;
      rangeSq: number;
      /**
       * Phase lengths, in seconds, carried with the intent.
       *
       * They are CONTENT and the far side is where content is read, so they
       * arrive here rather than being hard-coded in this file. The local
       * `CAST_WIND_UP_SECONDS` / `CAST_RECOVERY_SECONDS` are fallbacks for a
       * mode with no pack system bound; a value shipped in the latch is what
       * makes "one number, one owner" true rather than aspirational.
       */
      windUp: number;
      recovery: number;
    },
  ): boolean;
  /**
   * Reports a cast that was started and did not complete, so the pack can
   * rearm its reservation timer.
   *
   * @param rearmCooldown true when the mob was interrupted (stunned, rooted or
   *   otherwise unable to finish) rather than having simply whiffed. Only an
   *   interruption re-arms: a whiff already spent its cooldown when the intent
   *   was reserved, and rearming on a whiff would let a mob that misses
   *   repeatedly cycle faster than its authored cadence.
   */
  onAbilityCastEnded?(entityId: string, rearmCooldown: boolean): void;
  /**
   * Last resolved world altitude of an airborne mob, or 0 when unknown.
   *
   * Read by the spatial-dormant tier, which freezes the whole integration. A
   * flier parked in the dormant band with no memory of its height snaps down
   * onto the terrain and hovers there when it returns to range.
   */
  getAltitude?(entityId: string): number;
}

/**
 * The GAS payload port: the ONE place a mob's ability actually becomes damage.
 *
 * SEPARATE FROM `DummyPackAiSurface` ON PURPOSE, and the separation is the
 * architecture. The pack surface answers "does this mob want to cast, and at
 * what"; this one answers "fire it". Folding the two together would put a
 * `castIgnoringCost` call behind a port the spawning layer already reaches into
 * for steering velocities, and then the question of who is allowed to fire a
 * GAS ability would stop being answerable from the type alone.
 *
 * It is `ignoringCost` because a mob has no mana pool: `executeAbility` would
 * check `attrs.Mana` against a defaulted container, refuse, and the cast would
 * silently never fire with nothing in the log. The COOLDOWN gate is still
 * enforced inside it � that is the whole reason the method exists rather than a
 * bare `executeAbility` � so a mob cannot be stun-locked into a faster cadence
 * by a player landing hits as fast as the weapon fires.
 */
export interface DummyAbilityCastPort {
  /**
   * Fires a GAS ability for a mob, skipping the resource gate.
   *
   * @param casterId the mob's `visualEntityId`. NOT the handle: that string is
   *   simultaneously the GAS cooldown key, the physics body id and the health
   *   system key, so using anything else would put the ability on a cooldown
   *   nothing reads and the `status_chilled` on an entity with no attributes.
   *
   * @returns false when GAS refused � cooldown still running, a required tag
   *   missing, or the ability is not in the registry. A false return is the
   *   signal the caller uses to count a refused cast, and it is NORMAL, not an
   *   error: it is exactly what a stun landing during the wind-up looks like.
   */
  castIgnoringCost(
    casterId: string,
    abilityId: string,
    origin: { x: number; y: number; z: number },
    direction: { x: number; y: number; z: number },
  ): boolean;
  /**
   * True when the mob currently carries a blocking status.
   *
   * Read during the wind-up so a cast can be interrupted BEFORE the impact,
   * which is the only version of interrupting that is a mechanic: cancelling at
   * the impact frame would let the player see a full telegraph, react, land a
   * stun, and eat the shard anyway.
   *
   * The blocked tags are passed in rather than hard-coded here, because the
   * answer is content: "does a stun stop this cast" is a question about a
   * specific ability, and the frontier content table is where abilities are
   * described.
   */
  hasBlockingStatus?(casterId: string, tags: readonly string[]): boolean;
}

// -----------------------------------------------------------------------------
// Internal adapters (not exported publicly, used by the system)
// -----------------------------------------------------------------------------

export interface DummyHealthSystemAdapter {
  get(entityId: string): { hp: number; maxHp: number; isDead?: boolean } | undefined;
  register(entityId: string, config?: { maxHp?: number; revivable?: boolean }): { hp: number; maxHp: number };
  syncVitals?(entityId: string, vitals: { hp?: number; maxHp?: number }): void;
  unregister?(entityId: string): void;
  applyDamage?(targetId: string, opts: { amount: number; type?: string; sourceId?: string }): number;
}

/** Exported so the visual synchroniser can read bodies without a cast. */
export interface DummyPhysicsBodyAdapter {
  position: { x: number; y: number; z: number };
}

export interface DummyPhysicsSystemAdapter {
  addBody(id: string, config: { shape: 'aabb' | 'sphere'; halfExtents?: { x: number; y: number; z: number }; radius?: number; layer?: string; isStatic?: boolean; isTrigger?: boolean; isSensor?: boolean }): void;
  getBody(id: string): DummyPhysicsBodyAdapter | undefined;
  removeBody(id: string): void;
}

export interface DummyPathfindingAdapter {
  findPath(start: Vec3, end: Vec3): Vec3[];
  isWalkableWorld?(position: Vec3): boolean;
  /**
   * Whether a world position lies inside the grid, blocked or not.
   *
   * Optional because a caller may legitimately be handed a grid that only
   * answers walkability. It is NOT optional in practice: the only thing ever
   * injected is a concrete `PathfindingSystem`, which implements it.
   *
   * The movement step needs this because `isWalkableWorld` conflates "outside
   * the grid" with "blocked" � and an agent that reads out-of-bounds as
   * "boxed in" freezes at the edge of the world permanently. Absent, callers
   * must assume every position is in bounds, which is exactly the behaviour
   * before this member existed.
   */
  isInBoundsWorld?(position: Vec3): boolean;
}

export interface DummyCollisionAuthorityAdapter {
  batchUpsertDynamicColliders(entries: Array<{ id: string; position: Vec3; halfExtents: Vec3 }>): void;
  removeDynamicCollider(id: string): void;
  /**
   * Optional terrain height query. When present, spawns are seated on the
   * ground instead of inheriting the spawner's own altitude.
   */
  getTerrainHeightAt?(x: number, z: number): number | null;
}

// -----------------------------------------------------------------------------
// Zone registry surface
// -----------------------------------------------------------------------------

/**
 * Structural surface of the zone registry. Declared here rather than imported
 * so the gameplay layer does not take a dependency on runtime content, which
 * would invert the intended layering.
 */
export interface AureliaZoneRegistryLike {
  getZone(zoneId: string): AureliaSpawnZoneLike | null;
  isDiscovered(zoneId: string): boolean;
  getAliveCount(zoneId: string): number;
  isReadyToSpawn(zone: AureliaSpawnZoneLike): boolean;
  markSpawned(zone: AureliaSpawnZoneLike, respawnDelaySeconds: number): void;
  roll(zone: AureliaSpawnZoneLike, random01: number): {
    zoneId: string;
    enemyType: 'default' | 'flyingMask';
    variantId: DummyEnemyVariantId;
    level: number;
  };
  tick(dt: number): void;
  reset(): void;
  discoverNear(playerX: number, playerZ: number): string[];
}

/** Structural view of one authored zone, as the spawn system needs it. */
export interface AureliaSpawnZoneLike {
  id: string;
  label: string;
  /** Zone centre on the XZ plane. */
  x: number;
  z: number;
  /** District radius; enemies spawned here are leashed to it. */
  radius: number;
  level: number;
  levelVariance: number;
  populationCap: number;
  locked: boolean;
  roster: ReadonlyArray<{ enemyType: 'default' | 'flyingMask'; variantId: DummyEnemyVariantId; weight: number }>;
}

// -----------------------------------------------------------------------------
// Spawn options
// -----------------------------------------------------------------------------

/**
 * Optional per-batch switches for {@link DummyEnemySystem.spawnArmy}.
 *
 * The blob spawn itself is genuinely O(1) per enemy, but the surrounding
 * per-enemy bookkeeping is not: each dummy gets a scene-graph node, four
 * components, a Rapier body and a terrain sample. At stress-test scale that
 * bookkeeping � not the blob � is what takes seconds. These flags let a
 * benchmark measure the simulation in isolation, and let a content pass pay
 * the visual cost only for the enemies it actually needs to see.
 */
export interface DummyEnemySpawnArmyOptions {
  /**
   * Skip the entire per-enemy scene-graph / component / combat / physics
   * backfill. The kernel entities, health and positions are still real, so
   * the AI update loop, health checks and the admin panel's enemy monitor
   * all still work � the enemies are simply not drawn and cannot be shot.
   * This is the "how many agents does the sim hold" benchmark.
   */
  skipVisuals?: boolean;
  /** Keep health registration but skip Rapier body creation. */
  skipPhysics?: boolean;
  /** Skip the per-enemy terrain height sample (flat Y). */
  skipTerrainSnap?: boolean;
  /** Skip health-system registration but keep physics bodies. */
  skipCombat?: boolean;
}

// -----------------------------------------------------------------------------
// Death flight state
// -----------------------------------------------------------------------------

/**
 * Per-corpse ballistic state, allocated once when the mob dies and integrated
 * every frame after that.
 *
 * WHY A CORPSE IS A SIMULATED BODY AGAIN
 * --------------------------------------
 * A mob stops being a simulation subject the moment `killDummy` runs: its kernel
 * velocity is zeroed, its physics body and collider are removed, and
 * `DummyEnemyVisualSync.sync()` skips dead records outright. Nothing writes to the
 * mesh except `updateDeathFeedback`, which means this struct's integrator owns that
 * mesh completely for the whole death and does not have to fight anyone for it.
 * That is why this is a plain object on the record and not a kernel buffer � there
 * is no horde walk reading it, and only the dying mob has one.
 */
export interface DeathFlight {
  /** Planar launch speed away from the killer, m/s. */
  vx: number;
  vz: number;
  /** Vertical launch speed, m/s. Positive pops the body off the ground first. */
  vy: number;
  /**
   * Current topple angle about the forward axis, radians. Driven toward
   * `pronePitch` rather than integrated at a constant rate � see
   * `DEATH_FLIGHT_PITCH_STIFFNESS`.
   */
  pitch: number;
  /** Current topple angle about the side axis. Driven back to level. */
  roll: number;
  /** The angle this body comes to rest at: face down, or face up. Fixed at launch. */
  pronePitch: number;
  /** Ground plane the body settles on. */
  groundY: number;
  /**
   * True once the body is on the ground and slow, so the position integration can
   * retire. Deliberately NOT about the rotation: a body that stops being rotated
   * when it stops sliding freezes at whatever angle it happened to be at, which is
   * how a corpse ends up standing at forty degrees.
   */
  resting: boolean;
}

// -----------------------------------------------------------------------------
// DummyEnemy record
// -----------------------------------------------------------------------------

export interface DummyEnemy {
  handle: EntityHandle;
  denseIndex: number;
  position: [number, number, number];
  baseY: number; // Base Y position for idle-bob calculations (CRITICAL FIX)
  isDead: boolean;
  createdAt: number;
  hitFlashTimer: number;
  /**
   * Seconds left in the movement STAGGER -- the speed penalty, not the flash.
   *
   * SPLIT FROM {@link DummyEnemy.hitFlashTimer} on purpose, and the split is the
   * whole of poise. The two used to be one timer, which meant every hit both
   * flashed AND slowed the mob to `FLINCH_SPEED_SCALE`, and a player could hold a
   * mob at quarter speed by clicking -- precisely the "trivial stun-lock garbage"
   * `PoiseStorage` exists to prevent. The FLASH still belongs on every hit (a hit
   * that lands must be seen to land), but the SLOWDOWN is only ever raised by a
   * poise BREAK, read through `PoiseStorage.consumeFlinchTier` in `onEntityHit`.
   *
   * Zero is the state of a mob whose posture held, and also of one whose hit
   * never reached the poise system. Those two are indistinguishable from here and
   * must both mean "no stagger" -- a fallback that slowed the mob anyway would
   * quietly reinstate the bug this field removes. `PoiseWiring.guard.test.ts` is
   * what stops that going unnoticed.
   */
  staggerTimer: number;
  deathTimer: number;
  /**
   * Ballistic state for the corpse, created by `updateDeathFeedback` on the first
   * frame of the death and integrated there for the rest of it. Absent while the
   * mob lives � the field is the record saying "this body is in flight", so its
   * absence is the answer to "is it still a mob?".
   */
  deathFlight?: DeathFlight;
  /** Vertical fall velocity, m/s. Positive = falling. Applied to ground mobs
   *  so they drop when walking off ledges instead of hovering at spawn altitude. */
  fallVelocity?: number;
  corpseBlockerTimer?: number;
  /**
   * Whether this corpse still reserves its ground against a new spawn.
   *
   * A separate flag from {@link corpseBlockerTimer} because the two answer
   * different questions and expire at different times. The blocker is a
   * SIMULATION question � "is this body still in the way of living mobs" � and
   * it outlives the visual. The reservation is a SPAWN question � "would a new
   * mob standing here look like this one standing back up" � and it only has to
   * outlive the body the player can SEE.
   *
   * Collapses to false the moment the death animation releases the visual, so
   * the district's population recovers on the same frame the corpse stops being
   * drawn, never earlier.
   */
  corpseReserved?: boolean;
  visualEntityId?: string | null;
  visualEntity?: any; // Reference to entityManager entity
  /**
   * Cached scene object for {@link visualEntityId}. Resolved once at spawn so
   * the per-frame visual sync is a direct property write with no map lookup or
   * allocation. Mirrors the existing armL/armR pivot caching.
   */
  visualMesh?: THREE.Object3D | null;
  enemyType: 'default' | 'flyingMask';
  variantId: DummyEnemyVariantId;
  /**
   * Template role this enemy was spawned as, from `FrontierPackManifest`.
   *
   * Recorded here rather than re-derived from the variant because the same
   * variant legitimately plays more than one role: `rot-mask` is the ground
   * shaman in one shipped template and the flying harasser in another. What it
   * is is a spawn-time decision; what it does is the pack system's.
   *
   * Undefined for a zone spawn, which the pack system reads as SWARMER � the
   * behaviour every Aurelia zone had before templates existed.
   */
  packRole?: number;
  /**
   * Override the authored model key used for this mob's visual, independent of
   * the variant's own `authoredModel`. When set, `createVisualEntity` renders
   * this key instead of the variant's, while stats come from the variant.
   */
  modelKeyOverride?: string | null;
  /**
   * Silhouette multiplier actually applied to the visual and the collider.
   *
   * Cached because the crowd solver needs a contact radius that follows the
   * real body, and the pack system reads this rather than re-deriving it from a
   * role table it would otherwise have to duplicate.
   */
  visualScale?: number;
  /**
   * Last altitude written by a pack-driven flight, in world units.
   *
   * Distinct from `baseY` on purpose: `baseY` is the GROUND line, and a flier's
   * altitude is its position above it. Collapsing the two would make the
   * spatial-dormant tier seat a parked mask on the terrain.
   */
  hoverY?: number;
  /**
   * Zone-assigned difficulty level (1..30). Drives health, outgoing damage, and
   * speed. Defaults to 1 so a spawner that does not opt into levels keeps the
   * original behaviour exactly.
   */
  level: number;
  orbitPhase?: number;
  orbitRadius?: number;
  shootTimer?: number;
  shotEffectEntityId?: string | null;
  meleeCooldown?: number; // seconds until next melee hit
  armL?: any;            // left arm pivot (THREE.Object3D) for animation
  armR?: any;            // right arm pivot (THREE.Object3D) for animation
  /**
   * Hip pivots, same purpose as `armL`/`armR` and the same `any`, because a leg is
   * animated by writing one Euler field on a `THREE.Object3D` and nothing here
   * needs to know which.
   *
   * A separate pair rather than a reused one because the arm pivots are written by
   * the aggro pose and the leg pivots by the walk cycle, and both writes happen
   * every frame. Sharing an object would mean the walk cycle fighting the aggro
   * pose over one rotation field, and the symptom would be legs that jitter
   * whenever a mob noticed the player.
   */
  legL?: any;
  legR?: any;
  /** The eye meshes' shared material, resolved once by the visual synchroniser. */
  eyeMat?: THREE.MeshBasicMaterial | null;
  __eyeMatSearched?: boolean;
  /**
   * Last position the visual synchroniser saw this mob at, for its planar speed.
   *
   * A finite difference is the only honest way to get a mob's speed here: the
   * authoritative buffer is a snapshot per frame, there is no velocity field on a
   * dummy, and an AI target velocity would be what the mob INTENDS to do rather
   * than what it is doing � which would march a mob stuck against a wall.
   */
  lastVisX?: number;
  lastVisZ?: number;
  planarSpeed?: number;
  /**
   * The averaging window `planarSpeed` is published from.
   *
   * `DummyEnemyVisualSync` accumulates DISTANCE and SECONDS here and publishes one
   * average per `LEG_SPEED_WINDOW` instead of a per-frame reading that is then
   * smoothed, because a staircase cannot be corrected after the fact � the spike has
   * to be averaged into the sum, not filtered out of the result.
   *
   * Both are optional and read as `?? 0` at every use, so a record that never enters
   * the branch needs no initialiser and a mob cannot inherit a half-filled window
   * across a respawn: the no-baseline branch zeroes both.
   */
  speedWindowDistance?: number;
  speedWindowSeconds?: number;
  /**
   * How many frames the visual sync has actually differenced this mob's position,
   * as opposed to taking its no-baseline branch. Diagnostics only.
   *
   * Added because `planarSpeed: 0` is what a mob looks like when it has never moved
   * AND when the difference is being discarded every frame, and those need different
   * fixes. Without this counter the two are the same number.
   */
  planarSamples?: number;
  /**
   * The delta, in seconds, that the visual sync last had available to difference
   * against. Diagnostics only.
   *
   * This is the number that answers "is the clock running". `planarSpeed: 0` with
   * `planarSamples: 0` means the sample never opened, and the only two things that
   * can stop it are a missing baseline or a zero delta � so without this, a frozen
   * clock and an unobserved mob are the same observation.
   */
  lastLeanDt?: number;
  /**
   * Arm pose, 0 = hanging, 1 = reaching toward the player.
   *
   * Blended rather than switched, so a mob raising its arms is a visible event
   * rather than a state the player could not have caught. Stored here, on the
   * entity, instead of in a side table in the visual synchroniser: it is the
   * same kind of per-enemy animation state as `armL`/`armR` and has to survive
   * exactly the same lifecycle.
   */
  armPose?: number;
  /**
   * When `armPose` was last advanced, in engine seconds.
   *
   * Separate from `armPose` because a lerp needs the elapsed time, and reading
   * the clock twice per mob per frame to discover that a frame is a frame is
   * both wasteful and jittery when the frame rate is not steady.
   */
  armPoseAt?: number;
  /**
   * The swing micro-cycle: idle -> wind-up -> impact -> recovery -> idle.
   *
   * NOT a `FrontierAiState`. That enum is the pack's MACRO intent � committed,
   * broken off, holding a standoff ring � and it ticks at 10 Hz on the sweep.
   * A swing needs frame-exact timing, because the whole point of the wind-up is
   * a reaction window, and a 400 ms window quantised to a 100 ms grid is a
   * 400 +/- 100 ms window. Adding a ninth member to that enum would also have
   * dragged `FRONTIER_AI_STATE_COUNT`, `FRONTIER_PACK.separationWeight` and the
   * contract test along with it, for a state that belongs to no pack at all.
   *
   * Numeric rather than a string union: read every frame for every mob, and the
   * state machine must not be a place where a per-frame switch can allocate.
   */
  attackPhase?: number;
  /** Seconds left in the current phase. */
  attackTimer?: number;
  /** Damage latched at wind-up start, so a level change mid-swing cannot rescale it. */
  attackDamage?: number;
  /**
   * Where this mob was standing when it committed to the swing.
   *
   * The impact test is run against THIS, not against the mob's position at
   * impact. A mob that shuffles forward while winding up would otherwise
   * "catch" a player who had already stepped back, which reads as the dodge
   * being ignored rather than as a hit.
   */
  attackOriginX?: number;
  attackOriginZ?: number;
  /** Yaw the swing was committed along, for the cone test. */
  attackFacing?: number;
  /**
   * True while this mob holds one of the system-wide concurrent swing slots.
   */
  attackSlotHeld?: boolean;
  /**
   * The ability cast micro-cycle: idle -> wind-up -> impact -> recovery -> idle.
   *
   * A SEPARATE phase from {@link attackPhase}, and the separation is the whole
   * design. The melee swing owns `MAX_CONCURRENT_SWINGS` and a global budget;
   * a GAS cast owns neither, because a cast is not a body swinging a fist � it
   * is a projectile, and throttling projectiles by the melee budget would mean a
   * pack in a fight has fewer ice shards because a tank happened to be in
   * recovery. Sharing the field would also make the two mutually exclusive: a
   * mob could not wind up a cast while a swing was pending, which is precisely
   * the behaviour a swarmer needs at 8 m.
   *
   * Separate for the same reason the melee phases are numeric and not a
   * `FrontierAiState`: this runs at 60 Hz and a per-frame switch here must not
   * be able to allocate.
   */
  castPhase?: number;
  /** Seconds left in the current cast phase. */
  castTimer?: number;
  /**
   * GAS ability id latched at wind-up start.
   *
   * Latched, not re-read: the id is what makes the payload a snapshot of the
   * mob's decision, and re-reading it at impact would mean a registry hot-patch
   * landing mid-wind-up silently retargets a cast the player already reacted to.
   */
  castAbilityId?: string;
  /**
   * Aim point latched at wind-up start, in world XZ.
   *
   * The mob fires at where the player WAS, not where the player is. This is the
   * same contract as `attackOriginX/Z` on the melee side and for the same
   * reason � a telegraph the player cannot beat is a delivery delay.
   */
  castTargetX?: number;
  castTargetZ?: number;
  /** Distance squared the reservation was made at, for the post-wind-up range re-check. */
  castRangeSq?: number;
  /** Absolute Y the caster's own ground line contributes, resolved at impact. */
  castOriginY?: number;
  /** True while this mob is committed to a cast that has not resolved yet. */
  castInFlight?: boolean;
  /**
   * The latched recovery length, in seconds, copied off the scratch at
   * wind-up start.
   *
   * It has to be COPIED rather than read from `castScratch` on the impact frame:
   * that scratch is shared by every mob in the loop, and the next mob's
   * `resolveAbilityCast` overwrites it before this one resolves. Reading it here
   * would hand every caster in a pack the recovery length of whichever mob was
   * latched last.
   */
  castRecovery?: number;
  /**
   * Seconds of "hold at the edge of reach" left, set when a swing slot was
   * denied. Separate from the cooldown on purpose � the cooldown says "not yet",
   * this says "make room", and a mob needing the second must not have to serve
   * the first.
   */
  holdTimer?: number;
  /**
   * Orbit the player instead of charging it. Set by
   * {@link setCirclerArchetype}, not per spawn.
   *
   * Built here rather than through `FrontierPackSystem`'s `steeringDelegate`
   * seam, and the reason is worth recording: the delegate is documented as the
   * extension point for exactly this, and its contract implies the tick consults
   * it � but that was not verified, and a steering override that is never
   * consulted produces an archetype that does nothing while every test of it
   * "passes", because there is nothing to observe. This is the one place the
   * velocity is demonstrably written, so the archetype lives here until the seam
   * is confirmed and this can be moved behind it.
   */
  circler?: boolean;
  /**
   * Latch for the lazy arm-pivot resolution in the visual synchroniser.
   *
   * Without it, a mob whose mesh turned out to carry no pivots would re-read
   * `userData` on every mob on every frame, forever, to keep discovering the same
   * nothing.
   */
  __armPivotsSearched?: boolean;
  /**
   * Latch for the lazy leg-pivot resolution, same contract as
   * `__armPivotsSearched`.
   *
   * It exists because the two resolutions were asymmetric for a session: the arms
   * adopted their pivots on the first frame they were needed, the legs had no
   * adoption path at all. A mob that missed both at spawn therefore reached for the
   * player and slid along the floor with rigid box legs, which is indistinguishable
   * from a working walk cycle on a mob that happens to be standing still.
   */
  __legPivotsSearched?: boolean;
  path?: Vec3[];         // current A* waypoints
  pathIndex?: number;    // index into path array
  pathRefreshTimer?: number; // countdown until next path recalculation
  /**
   * Which way the enemy tries to slide around a blocking obstacle (+1/-1).
   * Persisted so it hugs an obstacle instead of jittering between both sides.
   */
  edgeSlideSign?: number;
  /** Wander target used when no player is in range; drives idle pacing. */
  wanderTarget?: { x: number; z: number };
  wanderCooldown?: number;
  /**
   * How long this mob has been held at zero velocity by the walkability gate.
   *
   * The gate's "genuinely boxed in" verdict used to be terminal: `moveVel` was
   * zeroed and nothing ever put it back, so one mob that clipped a blocked cell
   * corner stopped moving for the rest of the session while still facing the
   * player. The timer turns that soft-lock into a bounded one � see the
   * `UNSTICK_ESCAPE_SECONDS` branch in `update`.
   */
  stuckTimer?: number;
  pendingCleanup?: boolean;
  sourceSpawnerId?: string;
  /**
   * Hard boundary keeping this enemy inside the zone that spawned it. Set once
   * at spawn from the zone registry; `null` for hand-placed spawners that do
   * not opt into zones, which keeps the original unbounded behaviour.
   */
  leash?: { x: number; z: number; radius: number } | null;
  spatialTier?: 'active' | 'reduced' | 'dormant';
  spatialDistanceSquared?: number;
  reducedTickAccumulator?: number;
  /**
   * Countdown to the next terrain re-seat, in seconds.
   *
   * `baseY` is the ground line the idle-bob oscillates around, and it is sampled
   * once at spawn. A pack mob that walks several metres over a slope keeps the
   * altitude of its spawn point, so it sinks into rising ground or floats above
   * falling ground. Re-seating on an interval rather than per frame keeps the
   * height query off the hot path.
   *
   * Only maintained when a pack AI surface is bound.
   */
  terrainSeatTimer?: number;

  /**
   * The dense index this mob's poise budget was last granted for, by
   * `DummyEnemyVisualSync.ensurePoiseBudget`.
   *
   * Declared HERE, on the gameplay type, even though the synchroniser owns it.
   * Two of its siblings already are � `__eyeMatSearched`, `__armPivotsSearched`,
   * `__legPivotsSearched` � so this follows the established precedent rather than
   * inventing one.
   *
   * It was previously attached from OUTSIDE the object literal, by a
   * `dummy as unknown as { __poiseInitFor?: number }` cast. That is a property
   * added after construction, which in V8 means a hidden-class TRANSITION: the
   * mob's map changes the first time the synchroniser grants it a budget, and the
   * per-frame walks over `dummies` then see a second map. The reason the cast
   * existed was to keep bookkeeping off the gameplay type, and that reason is
   * better served by a `__`-prefixed field than by a hidden map transition.
   */
  __poiseInitFor?: number;
}
