/**
 * DummyEnemySystem.ts
 * ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
 * 
 * v0.2.0 Gameplay: Spawn dummy enemies that take damage
 * 
 * - Call spawnDummy(position) to create individual dummies
 * - Call spawnArmyFromBlob(count) for FROSTBITE zero-allocation batch spawning
 * - Enemies have health backed by kernel buffer
 * - Enemies can be damaged via damage events
 * - Enemies die when health reaches 0
 * - Enemies are rendered as 3D placeholder meshes (primitives assembled in
 *   `EntityRenderer.createDummyPrefabObject` / `createFlyingMaskPrefabObject`)
 *   standing in for real authored models, selected via the render component's
 *   `meshType: 'dummyPrefab' | 'flyingMaskPrefab'`. See the note on
 *   {@link DummyEnemySystem.createVisualEntity} for how to swap in real models.
 */

import type * as THREE from 'three';
import { time as engineTime, random as engineRandom } from '@engine/0-foundation/foundation/EngineGlobals';
import { gameBus, setInvisible } from '@engine/1-kernel/core/public-api';
import type { EntityHandle, SimulationKernel } from '@engine/1-kernel/core/public-api';
// Value import, not `import type`: `FlinchTier.HardStumble` is compared at runtime
// in `onEntityHit`. The enum is already in this bundle through `SimulationKernel`,
// so this adds no module-graph edge that did not exist.
import { FlinchTier } from '@engine/1-kernel/core/kernel/PoiseStorage';
import { createAIControllerComponent } from '../../game/components/AIControllerComponent';
import { createBoxCollider } from '../../game/components/ColliderComponent';
import { BinaryEntityTemplate } from '@engine/2-systems/gameplay/systems/spawning/BinaryEntityTemplate';
import { dismemberLimb, resolveLimbAtHit, setDismembermentGround, updateDismemberments } from '@engine/2-systems/render/Dismemberment';
// `PHYSICS_CONSTANTS` for the player's collision radius, used to derive the mob
// contact floor. Value import from the shared barrel, which is the one place a
// 2-systems file may take content from — see the same note in
// `DummyEnemySpawnerEvaluator`.
import { PHYSICS_CONSTANTS, type Vector3 as Vec3 } from '@shared/contracts';
import { FlyingMaskBehavior } from './FlyingMaskBehavior';
// Variant stats and level curves live in their own module so balancing the
// roster does not require reading (or editing) the simulation.
import {
  clampEnemyLevel,
  getDummyEnemyVariant,
  levelDamageMultiplier,
  levelHealthMultiplier,
  levelSpeedMultiplier,
  type DummyEnemyVariantId,
} from './DummyEnemyVariants';
import { DummyEnemyVisualSync } from './DummyEnemyVisualSync';
import {
  DummyEnemySpawnerEvaluator,
  resolveDormantDistanceSquared,
  resolveZoneTier,
} from './DummyEnemySpawnerEvaluator';
export type { DummyEnemyVariantId } from './DummyEnemyVariants';

// -----------------------------------------------------------------------------
// Swing micro-cycle
// -----------------------------------------------------------------------------

/**
 * The swing cycle, per mob, on the frame clock.
 *
 * Separate from `FrontierAiState` on purpose � see {@link DummyEnemy.attackPhase}.
 * These are deliberately NOT an enum: they are module constants compared with
 * `===` on a field read once per mob per frame, and the alternative would be a
 * union type and a compiler-generated table for four integers.
 */
export const ATTACK_IDLE = 0;
export const ATTACK_WIND_UP = 1;
export const ATTACK_IMPACT = 2;
export const ATTACK_RECOVERY = 3;

/**
 * The ability cast cycle, per mob, on the frame clock.
 *
 * Identical SHAPE to the swing cycle above and deliberately a separate set of
 * constants. Reusing the swing's four values would be a false economy: the two
 * cycles are independent, and sharing the namespace would make `ATTACK_WIND_UP`
 * mean "winding up a fist" in one place and "winding up a cast" in the next.
 * See {@link DummyEnemy.castPhase} for why they cannot be one field either.
 */
export const CAST_IDLE = 0;
export const CAST_WIND_UP = 1;
export const CAST_IMPACT = 2;
export const CAST_RECOVERY = 3;

/**
 * The wind-up and recovery lengths, in seconds.
 *
 * These are FALLBACKS, not the authored values. The real numbers arrive with the
 * cast intent from the frontier content table (`FRONTIER_PACK_ABILITY`) and are
 * used whenever the pack surface is bound; these exist so a cast in a mode with
 * no pack system still has a finite, readable telegraph rather than dividing by
 * zero on an undefined duration.
 *
 * That asymmetry � content overrides, constants fall back � is why the two are
 * written as fallbacks and not removed. A single source of truth is the goal; a
 * second number that silently wins when the first is missing is not a fallback,
 * it is a race.
 */
export const CAST_WIND_UP_SECONDS = 0.55;
export const CAST_RECOVERY_SECONDS = 0.4;

/**
 * Squared reach TOLERANCE for a cast whose mob moved during the wind-up: 1.1�.
 *
 * A multiplier on the latched range rather than an absolute number, so the
 * check tightens for a point-blank cast and loosens for a long one. See
 * `isCastStillReachable`.
 */
const CAST_REACH_TOLERANCE_SQUARED = 1.1 * 1.1;

/**
 * Statuses that cancel a cast in progress, as GAS effect tags.
 *
 * These are the `tags` declared by the effect templates in `DataRegistry`:
 * `status_rooted` and `status_electrocuted` both carry `Crowd Control`, and the
 * stun additionally carries `Stunned`. Matching on the shared tag rather than on
 * the effect ids means a new crowd-control effect is covered by being TAGGED
 * correctly, not by being added to this list � and misses here when a new effect
 * is authored, which is the failure this avoids.
 */
const CAST_BLOCKING_TAGS: readonly string[] = ['Stunned', 'Rooted', 'Crowd Control'];

/**
 * Wind-up, in seconds. The reaction window the player is given.
 *
 * 420 ms reads as "a swing is coming" rather than "a swing is coming", and it is
 * long enough to back out of a 2.4 m reach at a normal strafe speed � which is
 * the acceptance test. Shorter and it stops being a dodge and becomes a tax.
 */
export const ATTACK_WIND_UP_SECONDS = 0.42;

/** Down-swing. One frame; the impact test runs here and the phase passes on. */
export const ATTACK_IMPACT_SECONDS = 0;

/**
 * Recovery, in seconds. Arms come back down and the mob is committed to not
 * swinging again.
 *
 * Exists so a miss is not free: a player who baits a whiff has bought the
 * recovery window, which is the difference between a mechanic and a free dodge.
 */
export const ATTACK_RECOVERY_SECONDS = 0.25;

/**
 * How wide the swing is, as the half-angle of the cone around the committed
 * facing.
 *
 * 60 degrees half-angle, i.e. a 120-degree arc. Wider and sidestepping is not a
 * dodge any more; narrower and a mob whose facing drifted a few degrees while
 * winding up whiffs against a player standing still, which reads as broken
 * rather than as narrow.
 */
const ATTACK_CONE_COS_HALF_ANGLE = Math.cos(Math.PI / 3);

/**
 * Mobs that may be in a wind-up at the same time, player-wide.
 *
 * This is an ATTACK budget and it is not the same thing as the pack's wake-up
 * tokens, which cost aggro and not damage. Those keep a horde from noticing you
 * all at once; this keeps a horde from landing all its hits in one frame. They
 * fail in opposite directions � an empty wake-up bucket makes the game too
 * forgiving, an empty swing budget makes it toothless � so they must never be
 * the same counter.
 *
 * Two, not one: enough that a mob in a pack still feels like it participates,
 * few enough that the player is never hit by more than they can attribute to a
 * direction.
 */
const MAX_CONCURRENT_SWINGS = 2;

/**
 * Seconds between one swing's recovery ending and the next one being allowed.
 *
 * The value the old code used, now named because it moved: it starts on RECOVERY
 * EXIT rather than on impact, so it is cooldown PLUS recovery rather than
 * cooldown instead of it.
 */
const MELEE_COOLDOWN_SECONDS = 1.2;

/**
 * Velocity scale during a wind-up.
 *
 * 0.15 rather than 0. A mob that stops dead in a crowd of fifty reads as a
 * simulation hiccup; one that visibly leans into the swing reads as weight. The
 * number is also what makes the whiff possible � the mob has to be slow enough
 * that a backstep genuinely outlasts the 420 ms.
 */
const SWING_WIND_UP_DAMPING = 0.15;

/** Velocity scale during recovery. Lighter than the wind-up: the follow-through. */
const SWING_RECOVERY_DAMPING = 0.35;

/**
 * How long a mob denied a swing slot holds off, in seconds.
 *
 * Long enough to make room, short enough that it is visibly waiting rather than
 * sulking. A denial does NOT consume the cooldown � the mob has to stay
 * available for the next slot, or a large pack spends its tail in a queue.
 */
const SWING_HOLD_SECONDS = 0.35;

/** Reach multiple inside which a holding mob backs off. */
const SWING_HOLD_REACH_SCALE = 1.6;

/** Speed scale of that back-off, relative to the variant's own move speed. */
const SWING_HOLD_SPEED_SCALE = 0.7;

// -----------------------------------------------------------------------------
// Circler archetype
// -----------------------------------------------------------------------------

/**
 * Distance at which a circler stops closing and starts orbiting.
 *
 * 4.5 m: outside a 1.8 m melee reach with room to sidestep in, and inside the
 * distance at which the player's own weapon reads as the answer. A circler that
 * orbits at 8 m never threatens and one that orbits at 2 m is just a husk.
 */
const CIRCLER_RADIUS = 4.5;

/**
 * Radius band the orbit corrects toward.
 *
 * A band rather than a radius so the orbit does not degenerate into a circle of
 * exactly constant radius, which is what a naive "set velocity to tangent at
 * exactly R" produces: the mob ends up on a rail, and a rail is the same
 * predictability the archetype exists to remove.
 */
const CIRCLER_BAND = 1.2;

/** Orbit speed as a fraction of the variant's own move speed. */
const CIRCLER_SPEED_SCALE = 0.85;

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

interface DummyHealthSystemAdapter {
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

interface DummyPathfindingAdapter {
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

interface DummyCollisionAuthorityAdapter {
  batchUpsertDynamicColliders(entries: Array<{ id: string; position: Vec3; halfExtents: Vec3 }>): void;
  removeDynamicCollider(id: string): void;
  /**
   * Optional terrain height query. When present, spawns are seated on the
   * ground instead of inheriting the spawner's own altitude.
   */
  getTerrainHeightAt?(x: number, z: number): number | null;
}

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
interface DeathFlight {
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

/** Seconds a corpse flies before it is released. Long enough to read, short enough to clear. */
const DEATH_FLIGHT_SECONDS = 1.35;

/** Seconds the corpse then takes to shrink away. The visible tail of the death. */
const DEATH_FADE_SECONDS = 0.35;

/** Total time `killDummy` hands to `updateDeathFeedback`. */
const DEATH_TOTAL_SECONDS = DEATH_FLIGHT_SECONDS + DEATH_FADE_SECONDS;

/**
 * How hard the body is thrown, m/s per unit of the mob's own top speed.
 *
 * Scaled by `moveSpeed` rather than a constant so a fast `canopy-stalker` and a slow
 * `decay-husk` do not fly identically. `moveSpeed` is the number the player already
 * reads as "how quick is this thing", so reusing it means the throw matches the mob
 * without a second table to keep in sync.
 */
const DEATH_LAUNCH_SCALE = 0.55;

/** Vertical pop at launch, m/s. Deliberately modest: this is a fall, not a jump. */
const DEATH_LAUNCH_UP = 1.9;

/**
 * Cap on the planar launch speed, m/s.
 *
 * A mob that was being shoved by a crowd impulse at the instant it died would
 * otherwise inherit that as its launch velocity, and the corpse would leave the
 * arena. Six is faster than anything that walks here.
 */
const DEATH_LAUNCH_MAX = 6;

/** Gravity for the corpse, m/s�. Kept below Earth's 9.81 so the arc reads as weightless debris. */
const DEATH_FLIGHT_GRAVITY = 7.4;

/** Bounce on landing. Low: a body that lands and pings reads as a rubber toy. */
const DEATH_FLIGHT_RESTITUTION = 0.18;

/** Ground friction applied to the planar velocity on every contact frame. */
const DEATH_FLIGHT_FRICTION = 0.72;

/** Below this planar speed the corpse is treated as settled and the integrator stops. */
const DEATH_FLIGHT_REST_SPEED = 0.25;

/** Below this vertical speed the body is treated as grounded, so gravity stops accumulating. */
const DEATH_FLIGHT_REST_VERTICAL = 0.4;

/**
 * Ceiling on the topple rate, rad/s.
 *
 * A body that went over at this rate is face-down in about a fifth of a second, so
 * this is the cap that keeps a long flight from turning into a slow-motion dive.
 */
const DEATH_FLIGHT_SPIN_MAX = 7.5;

/**
 * How hard the pitch is pulled toward the prone angle, per second.
 *
 * A PROPORTIONAL controller, not a constant angular velocity, and that is the whole
 * design. The body starts at zero pitch and has to arrive at a right angle, so a
 * constant rate has to be guessed and then either overshoots � a corpse spinning
 * past flat and wiggling back, which looks like a bug � or arrives so slowly that
 * the mob appears to kneel. Driving the rate off the remaining error gets both ends
 * for free: hard off the mark, easing in as it goes over, and it cannot overshoot
 * because the error itself goes to zero.
 *
 * Six is roughly a 0.17 s time constant, so a body is flat about half a second after
 * it dies: fast enough to read as a collapse, slow enough that the arc is visible.
 */
const DEATH_FLIGHT_PITCH_STIFFNESS = 6;

/**
 * How hard the roll is pulled back to level, per second. Stiffer than the pitch, so
 * the side axis settles out of the way and the body comes to rest face down rather
 * than lying on its side with its shoulder in the dirt.
 */
const DEATH_FLIGHT_ROLL_STIFFNESS = 10;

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

/**
 * The ONE place a {@link DummyEnemy} is constructed.
 *
 * WHY A SINGLE FACTORY
 * -------------------
 * There were three. `spawnDummy`, `spawnArmy` and `spawnArmyCircle` each built
 * their own object literal, and the two blob paths wrote a **shorter** shape than
 * the single-spawn path � no `packRole`, `visualScale`, `meleeCooldown`, `path`,
 * `pathIndex`, `pathRefreshTimer`. So one `Map` held at least two maps, and
 * `DummyEnemyVisualSync.ensurePoiseBudget` attached `__poiseInitFor` from
 * outside the literal, adding a third after construction.
 *
 * Every field read on the per-frame paths � `dummy.isDead`, `dummy.denseIndex`,
 * `dummy.position`, `dummy.hitFlashTimer`, `dummy.staggerTimer`, `dummy.leash`,
 * `dummy.spatialTier`,
 * the arm and leg pivots, `dummy.visualMesh` � is a property access on a
 * megamorphic receiver. V8 cannot inline the accessor, cannot use a monomorphic
 * inline cache, and emits a generic load. That is paid twice per mob per frame.
 *
 * ONE HIDDEN CLASS, BY CONSTRUCTION
 * ---------------------------------
 * Every field is written here, always, in one order. The shape is then a function
 * of this literal alone, and no assignment anywhere can change it.
 *
 * WHY EVERY OPTIONAL FIELD IS EXPLICITLY `undefined`
 * --------------------------------------------------
 * Not for tidiness. Writing `undefined` rather than a plausible-looking default
 * is what makes this refactor provably behaviour-preserving, and two fields prove
 * it:
 *
 *   `meleeCooldown` � read as `if (dummy.meleeCooldown !== 0) return;`. With the
 *   field absent, `undefined !== 0` is **true**, so the swing does not apply.
 *   Defaulting it to `0` would make `0 !== 0` false and let the hit land: a real
 *   gameplay change hiding inside a "cleanup".
 *
 *   `lastVisX` / `lastVisZ` � read as
 *   `if (dummy.lastVisX !== undefined && dummy.lastVisZ !== undefined)`. Those
 *   `!== undefined` comparisons are the "has this mob been seen before?" test.
 *   Defaulting them to `0` would make the guard true on the mob's FIRST frame,
 *   producing a `position - 0` distance and a bogus full-speed first step.
 *
 * Both are `!==`-style checks rather than truthiness checks, which is exactly the
 * kind of read that a "reasonable default" silently inverts. Anything in this
 * file that wants a default still says `??` at the read site, and `undefined`
 * satisfies it identically.
 */
export function createDummyRecord(init: {
  handle: EntityHandle;
  denseIndex: number;
  position: [number, number, number];
  baseY: number;
  createdAt: number;
  enemyType: 'default' | 'flyingMask';
  variantId: DummyEnemyVariantId;
  level: number;
  sourceSpawnerId?: string;
  packRole?: number;
  leash?: { x: number; z: number; radius: number } | null;
  visualScale?: number;
  orbitPhase?: number;
  orbitRadius?: number;
  shootTimer?: number;
}): DummyEnemy {
  return {
    // ?? Required: always supplied by the spawn site ??????????????????????????
    handle: init.handle,
    denseIndex: init.denseIndex,
    position: init.position,
    baseY: init.baseY,
    createdAt: init.createdAt,
    enemyType: init.enemyType,
    variantId: init.variantId,
    level: init.level,
    isDead: false,
    hitFlashTimer: 0,
    staggerTimer: 0,
    deathTimer: 0,
    // Explicit, not omitted. A live mob reserves nothing; `killDummy` sets this
    // and `updateDeathFeedback` clears it. A record that never carried the field
    // would be indistinguishable from a permanently released one.
    corpseBlockerTimer: 0,
    corpseReserved: false,

    // ?? Spawn-time inputs that are genuinely optional ????????????????????????
    // Present only when the spawn site has one, so their absence keeps its
    // meaning: no `packRole` is a zone spawn, which the pack system reads as
    // SWARMER; no `leash` is an unzoned mob; no orbit terms is not a flier.
    sourceSpawnerId: init.sourceSpawnerId,
    packRole: init.packRole,
    leash: init.leash ?? null,
    // A cache-line-visible distinction from `undefined`: every read site writes
    // `?? 1`, so 1 and undefined behave identically � and having it present means
    // the field cannot be forgotten by a future shape change.
    visualScale: init.visualScale ?? 1,
    orbitPhase: init.orbitPhase,
    orbitRadius: init.orbitRadius,
    shootTimer: init.shootTimer,
    // Last altitude written by a pack-driven flight. Distinct from `baseY` on
    // purpose: `baseY` is the GROUND line, and a flier's altitude is its
    // position above it. Read as `?? baseY`, so undefined is the correct
    // "not flying" answer.
    hoverY: undefined,

    // ?? Everything else: explicitly undefined, deliberately ??????????????????
    //
    // Grouped and commented by owner rather than alphabetically, so the next
    // person adding a field can see which system will write it.
    //
    // Pathing (owned by `spawnDummy`'s A* block).
    path: [],
    pathIndex: 0,
    pathRefreshTimer: 0,

    // Visual caches. Written by `createVisualEntity` and the visual synchroniser.
    visualEntityId: null,
    visualEntity: null,
    visualMesh: null,
    armL: null,
    armR: null,
    legL: null,
    legR: null,
    eyeMat: null,
    __eyeMatSearched: false,
    __armPivotsSearched: false,
    __legPivotsSearched: false,
    // -1 rather than 0: `ensurePoiseBudget` compares against a dense index, and
    // 0 is a real dense index � the first mob in the world would arrive already
    // budgeted and skip its first grant.
    __poiseInitFor: -1,
    shotEffectEntityId: null,
    lastVisX: undefined,
    lastVisZ: undefined,
    planarSpeed: undefined,
    // Declared here rather than left to the first `?? 0` at the read site, for the
    // reason `ensurePoiseBudget` documents: a property added to the object after
    // construction is a hidden-class TRANSITION in V8, so the map's shape changes
    // the first time it happens and every per-frame walk over `dummies` pays for it.
    speedWindowDistance: 0,
    speedWindowSeconds: 0,
    planarSamples: 0,
    lastLeanDt: 0,

    // Aggro pose (visual synchroniser).
    armPose: undefined,
    armPoseAt: undefined,

    // Melee swing micro-cycle. See the `meleeCooldown` note above: `undefined` is
    // load-bearing, not laziness.
    attackPhase: undefined,
    attackTimer: undefined,
    attackDamage: undefined,
    attackOriginX: undefined,
    attackOriginZ: undefined,
    attackFacing: undefined,
    attackSlotHeld: undefined,
    meleeCooldown: undefined,
    holdTimer: undefined,

    // Ability cast micro-cycle. A SEPARATE phase from the melee one; see the
    // interface for why.
    castPhase: undefined,
    castTimer: undefined,
    castAbilityId: undefined,
    castTargetX: undefined,
    castTargetZ: undefined,
    castRangeSq: undefined,
    castOriginY: undefined,
    castInFlight: undefined,
    castRecovery: undefined,

    // Archetype and steering (`setCirclerArchetype`, the blocked-mob slide).
    circler: undefined,
    edgeSlideSign: undefined,
    wanderTarget: undefined,
    wanderCooldown: undefined,
    stuckTimer: undefined,

    // Spatial dormancy (`updateSpatialTiers`). `'active'` rather than `undefined`
    // because the tier read is `?? 'active'`, and stating it here means the field
    // is never absent from a mob that has been through a refresh.
    spatialTier: 'active',
    spatialDistanceSquared: 0,
    reducedTickAccumulator: 0,
    terrainSeatTimer: 0,

    // Spawn bookkeeping.
    pendingCleanup: undefined,

    // Death. Absent means "not in flight", which is the answer to "is this body
    // still a mob?" � see the interface.
    deathFlight: undefined,
  };
}

/**
 * One row of the mob-pose census. Named and exported so there is exactly one copy.
 *
 * WHY IT IS NAMED NOW
 * ===================
 * This shape existed as three independent inline literals: the method's return type
 * in `DummyEnemySystem`, the structural type in `RuntimeOverlayCoordinator`, and the
 * adapter in `registerDeveloperConsoleCommands`. Two were widened when the walk-cycle
 * work added the sample diagnostics; the one on the method was not. The build
 * reported it as an unsatisfiable contract rather than as the real defect, which is
 * that a type copied three times has three places to forget.
 *
 * The method body already computed every field. Its declared return type was the only
 * stale part, so the census read as "six fields missing" when nothing was missing at
 * runtime - the shape this repo's doctrine calls a field that lies: a guarantee
 * asserted in a type and not provided by the code it describes.
 */
export interface ArmPoseDebugRow {
  handle: number;
  entityId: string | null;
  pivotL: boolean;
  pivotR: boolean;
  pose: number | null;
  /**
   * `boolean | null`, not a number.
   *
   * `resolveAggro` is declared `(entityId: string) => boolean` and optional, and the
   * call site is `resolveAggro?.(id) ?? null` - so the honest type is boolean-or-
   * unknown. The declaration this replaced said `number | null`, which was never true
   * of anything: no code path produced a number here. It survived because the row
   * object is built by inference at the push site and the declared type was only ever
   * checked against two structural copies that had drifted the same way.
   */
  aggro: boolean | null;
  legPivotL: boolean;
  legPivotR: boolean;
  planarSpeed: number | null;
  legAngleL: number | null;
  spatialTier: string | null;
  /**
   * The two gates `DummyEnemyVisualSync.sync()` applies BEFORE it reaches the
   * planar-speed sample and before it reaches `poseLegs`. Reported because their
   * failure is indistinguishable from each other and from a genuinely stationary
   * mob: all three report `planarSpeed: 0` and `legAngleL: 0`, because the same two
   * `continue`s at the top of that loop skip the speed sample AND the leg pose
   * together.
   *
   * A mob with neither is never simulated visually at all - no lean, no terrain
   * alignment, no walk cycle - even though it is very much on screen. That is the
   * shape of "the zombies float", and it has nothing to do with pivots, tiers or
   * tuning constants.
   *
   * DERIVED on demand rather than cached on the dummy: a stale flag that outlives its
   * entity is exactly how this class of question gets answered wrongly, and a
   * diagnostic is not worth a field that can go stale.
   */
  hasVisualEntity: boolean;
  hasKernelRow: boolean;
  /**
   * The last position the visual sync sampled off the mob's transform, and how many
   * times it actually differenced rather than taking its no-baseline branch.
   *
   * `lastVisX/Z` alone answers the question this census kept circling: if those are
   * constant while the mob is visibly moving, the transform is not what is moving on
   * screen and the walk cycle is reading the wrong object. If they DO move while
   * `planarSpeed` reads 0, then the difference itself is being discarded - which
   * points at the guard above the sample, not at the sample.
   *
   * `planarSamples` separates those two. A mob the sync samples every frame but never
   * differences has a clock problem; a mob it never differentiates has a
   * missing-baseline problem. Both report `planarSpeed: 0`, which is how this went
   * four rounds without an answer.
   */
  lastVisX: number | null;
  lastVisZ: number | null;
  planarSamples: number;
  /** The delta, in seconds, the visual sync last had to difference against. */
  lastLeanDt: number | null;
}

export interface ArmPoseDebugReport {
  override: number | null;
  packAiBound: boolean;
  total: number;
  rows: ArmPoseDebugRow[];
}

export class DummyEnemySystem {
  private kernel: SimulationKernel;
  private dummies: Map<EntityHandle, DummyEnemy> = new Map();
  private pendingKernelCleanupHandles: EntityHandle[] = [];
  private projectileEffects: Array<{
    entityId: string;
    age: number;
    lifetime: number;
    start: [number, number, number];
    end: [number, number, number];
    targetPlayerId: string | null;
    sourceId: string;
    impactRadius: number;
    /** Shooter's level, so the impact scales even though it lands later. */
    level: number;
    /**
     * Shooter's variant. The impact reads the damage base and the damage type
     * from here, so a ground spitter and a flying mask are not sharing one
     * hard-coded mask value.
     */
    variantId: DummyEnemyVariantId;
    /** Damage channel the impact is reported through. */
    damageType: string;
  }> = [];
  private idleBobTime: number = 0; // Accumulator for sine-wave bobbing
  private idleBobActive: boolean = false; // Enable/disable bobbing
  private readonly IDLE_BOB_FREQUENCY = 2.0; // Hz (cycles per second)
  private readonly IDLE_BOB_AMPLITUDE = 0.5; // World units vertical bob
  private readonly FLYING_MASK_ORBIT_SPEED = Math.PI * 0.16; // radians per second (slower, easier to track)
  private readonly FLYING_MASK_BASE_HEIGHT = 0.9; // closer to eye level, easier to hit
  private readonly FLYING_MASK_SHOOT_INTERVAL_MIN = 1.4;
  private readonly FLYING_MASK_SHOOT_INTERVAL_MAX = 2.0;
  private readonly FLYING_MASK_DAMAGE = 14;
  private readonly FLYING_MASK_PROJECTILE_LIFETIME = 0.92;
  /**
   * Seconds between terrain re-seats for pack mobs. 0.25 s is 5 Hz: slow enough
   * that a slope crossing is smoothed rather than stepped, fast enough that a
   * mob never sits visibly buried.
   */
  private static readonly TERRAIN_RESEAT_INTERVAL = 0.25;
  /**
   * Speed multiplier at the instant of impact, during a flinch.
   *
   * 0.25 rather than 0: a total stop for the whole window reads as the game
   * eating input � bullets land, nothing moves, and the mob appears to be
   * ignoring damage. A hard quarter-speed reads as a stagger the player caused.
   */
  private static readonly FLINCH_SPEED_SCALE = 0.25;
  /**
   * Length of the STAGGER -- the speed penalty -- in seconds.
   *
   * Equal to the `hitFlashTimer` a hit sets (0.16 s) so the two start and end
   * together and there is one number to retune rather than two that can drift.
   * They are no longer the same timer, though: the flash is raised by every hit,
   * the stagger only by a poise break (`onEntityHit`). Matching the durations is
   * what keeps a break reading as "the hit that got through" rather than as a
   * slower or faster event than the flash that announced it.
   */
  private static readonly FLINCH_FLASH_SECONDS = 0.16;
  /**
   * Distance at which a ground mob's melee swing connects, in meters.
   *
   * ONE constant for three decisions that must never disagree: where the pack
   * port's charge ends, where an A* chaser is promoted to ATTACKING, and where
   * melee damage is dealt. They were three independent `1.8` literals, and a
   * retune of any single one of them would have produced a mob that stops just
   * outside a swing it can still land, or one that is promoted to ATTACKING
   * without ever being close enough to hit anything.
   */
  private static readonly MELEE_REACH = 1.8;
  /**
   * How long the walkability gate may hold one mob at zero velocity before the
   * gate is bypassed for one frame.
   *
   * Not zero and not forever. A mob that is genuinely walled in should wait for
   * the player, and a mob standing on a cell the grid closed should walk out of
   * it � but "genuinely walled in" is a verdict about DERIVED state, and a level
   * change or a nav rebuild can invalidate that verdict under a mob that never
   * moved. One second of held position is long enough that a real wall still
   * reads as a wall, and short enough that no mob can be stuck for the rest of
   * the session.
   */
  private static readonly UNSTICK_ESCAPE_SECONDS = 1;
  /**
   * A waypoint this close counts as reached, and the index moves to the next.
   *
   * Must stay BELOW {@link WAYPOINT_STOP_METERS}. The two used to bracket the
   * movement threshold � advance at `< 0.6`, move only beyond `1.0` � which left
   * a 0.4 m band in which a waypoint was neither reached nor worth walking to.
   * A mob standing in that band, targeting its own cell, held position forever.
   */
  private static readonly WAYPOINT_REACH_METERS = 0.6;
  /**
   * A waypoint this close is not worth walking to; the mob targets the player.
   *
   * Above {@link WAYPOINT_REACH_METERS}, by construction � the gap between them
   * is the dead band that froze the horde, and the two conditions are now
   * complementary rather than overlapping, so every waypoint either advances or
   * stops being a target.
   */
  private static readonly WAYPOINT_STOP_METERS = 1.0;
  /**
   * Where mob-to-mob separation has faded back to full strength, as a multiple
   * of {@link MELEE_REACH}.
   *
   * Inside one reach the separation is gone entirely; between one and this it
   * ramps linearly. The band exists so the ring keeps its shape on approach
   * instead of the whole crowd arriving as one overlapping point � but it has to
   * end *below* the collision floor of `playerRadius + enemyHalfWidth`, or the
   * fade is invisible and the standoff survives it.
   */
  private static readonly SEPARATION_FADE_OUTER = 1.6;
  /**
   * How far a mob walks back after landing a hit, as a multiple of
   * {@link MELEE_REACH}, and how fast it does so as a fraction of its own speed.
   *
   * THE EXIT SCALE HAS A FLOOR OF 1.0, and it is not a taste question. At 1.0 the
   * mob stops exactly on the threshold where the melee test flips, so it parks
   * there with the swing on cooldown and no visible gap to react to � the recoil
   * becomes a pause instead of an opening. 1.15 is the tightest gap that still
   * reads from the outside, and the recoil cannot be halved from there: half of
   * the original 1.35 would be 0.675, which is INSIDE the reach, where the mob
   * never actually leaves.
   *
   * The SPEED is the knob that reads as "too much". At 0.55 a mob crossed the
   * gap in a couple of frames, and a crowd of them did it together, so the recoil
   * read as a coordinated retreat rather than as the follow-through of a swing.
   * 0.4 is a backstep rather than a hop, and the separation between mobs now
   * resolves before they have cleared the player.
   */
  private static readonly MELEE_RECOIL_EXIT_SCALE = 1.15;
  private static readonly MELEE_RECOIL_SPEED_SCALE = 0.4;
  private entityManager: any = null; // Reference to EntityManager for rendering
  private runtime: DummyEnemyRuntimeSurface | null = null;
  private healthSystem: DummyHealthSystemAdapter | null = null;
  private zoneRegistry: AureliaZoneRegistryLike | null = null;
  /**
   * Pack AI, when a frontier pack system is bound.
   *
   * Its presence is what switches this system off its built-in all-pairs
   * separation. The fallback is retained rather than deleted so a non-Aurelia
   * mode � or any build without the pack system � behaves exactly as before.
   */
  private packAiSurface: DummyPackAiSurface | null = null;
  /**
   * Caller-owned scratch for the two port calls. Preallocated because
   * `resolveSeparation` and `resolveWander` fire once per mob per frame; a
   * per-call literal here would be one object per mob per frame, which is the
   * exact allocation pattern the pack system exists to remove.
   */
  private readonly packScratch = { x: 0, z: 0 };
  /**
   * 3D scratch for the flight and ranged-fire ports. Same reasoning as
   * `packScratch`, and a SEPARATE object on purpose: the two ports are called
   * from different branches of the same loop iteration and a shared buffer
   * would let a value written by one be read by the other the moment a branch
   * order changed.
   */
  private readonly flyScratch = { x: 0, y: 0, z: 0 };
  private readonly rangedScratch = { x: 0, y: 0, z: 0 };
  /**
   * The GAS payload port. Null in every mode that has no ability system bound,
   * and null is a REAL state rather than a degraded one: without it the cast
   * cycle simply never starts, so a non-frontier level pays one null check per
   * mob per frame and nothing else.
   */
  private abilityCastPort: DummyAbilityCastPort | null = null;
  /**
   * Scratch for the ability latch and for the vectors handed to GAS.
   *
   * A FOURTH buffer rather than a reuse of `rangedScratch`, for the same reason
   * that one is separate from `flyScratch`: the cast reads the latch and then
   * builds an origin and a direction from it, and reusing a buffer another
   * branch of the same loop iteration also writes turns a branch reordering into
   * a silent aim bug. Preallocated, because this runs per mob per frame.
   */
  private readonly castScratch = {
    abilityId: '', x: 0, y: 0, z: 0, rangeSq: 0, windUp: 0, recovery: 0,
  };
  private readonly castOriginScratch = { x: 0, y: 0, z: 0 };
  private readonly castDirectionScratch = { x: 0, y: 0, z: 0 };
  /**
   * Cast telemetry. The three numbers the payload seam is verified with.
   *
   * `started` and `refused` are the pair that matters. If `refused` climbs
   * alongside `started`, GAS is rejecting every cast and the seam is dead while
   * the wind-ups keep playing � the one failure mode where the prototype still
   * LOOKS like it works, because the telegraph is this system's contribution and
   * it is unaffected by whether the payload ever fires.
   */
  private castsStarted = 0;
  private castsInterrupted = 0;
  private castsRefused = 0;
  private castsFired = 0;
  /** Presentation-only per-frame work, split out of update(). */
  private readonly visualSync: DummyEnemyVisualSync;
  /** Spawn policy, split out of processPrefabSpawners(). */
  private readonly spawnerEvaluator: DummyEnemySpawnerEvaluator;
  /**
   * Verbose per-spawn / per-update logging. Off by default: a busy zone spawns
   * and updates every frame, and unconditional console output dominated the log
   * during earlier debugging sessions. Toggled by the debug menu.
   */
  private devLoggingEnabled = false;
  /**
   * Hard cap on A* `findPath` calls per frame, across all enemies.
   *
   * Repathing used to be entirely per-agent and unsynchronised: every active
   * enemy ran its own 0.45-0.6s timer, so at 1000 enemies the system issued
   * ~2000 full nav-grid searches per second and rAF stopped firing entirely.
   * A budget keeps the frame bounded no matter how many enemies exist; agents
   * that miss the budget keep walking their current waypoints and retry next
   * frame, which is the standard trade (repath is a background concern).
   *
   * 24 comfortably covers real play (a busy zone holds ~20-30 actives) while
   * capping a 1000-enemy stress test at 24 searches/frame. Exposed so the
   * admin panel can raise it for nav-mesh profiling.
   */
  private maxPathRequestsPerFrame = 24;
  /** Setter for the admin panel / benchmarks. 0 disables repathing entirely. */
  setMaxPathRequestsPerFrame(n: number): void {
    this.maxPathRequestsPerFrame = Math.max(0, Math.floor(n));
  }
  getMaxPathRequestsPerFrame(): number {
    return this.maxPathRequestsPerFrame;
  }

  // --- Pack AI surface -----------------------------------------------------
  /*
   * A separation spatial hash used to live here (`rebuildSeparationHash` +
   * `nearbySeparationPeers`, over a `Map<number, number[]>`). It was written,
   * commented as "this replaced an all-pairs scan", and then never called from
   * anywhere � the all-pairs `liveDummyPositions` loop stayed the live path.
   *
   * It is removed rather than left in place because the next reader would
   * reasonably assume the hash was the active implementation, and a
   * never-called O(1)-claimed optimisation is worse than none. Separation is
   * now supplied by `FrontierPackBridge` when a pack surface is bound, and by
   * the all-pairs loop otherwise. Do not reintroduce a second implementation
   * here: pick one and wire it.
   */
  private physicsSystem: DummyPhysicsSystemAdapter | null = null;
  private kernelInitialized: boolean = false; // WATCHDOG: Track kernel readiness
  localPlayerId: string | null = null; // Authoritative playerId key used by HealthSystem (public for debug menu)
  private localPlayerIdResolver: (() => string | null) | null = null; // Fallback resolver for active player ID
  private pathfindingSystem: DummyPathfindingAdapter | null = null;
  private collisionAuthoritySystem: DummyCollisionAuthorityAdapter | null = null;
  private spawnPointCooldowns: Map<string, number> = new Map();
  private spawnerCooldowns: Map<string, number> = new Map();
  private navMeshInitApplied: Set<string> = new Set();
  private markerVisibilityByEntityId: Map<string, boolean> = new Map();
  private readonly spawnerCadenceByEntityId = new Map<string, number>();
  /**
   * Retry deadlines for rejected spawn-POINT placements, in ms since epoch.
   *
   * Its own field rather than a second use of `spawnerCooldowns`, which is in
   * SECONDS and charged only on a successful spawn. This one is a wall-clock
   * deadline written only when a placement was REJECTED, and it exists because a
   * rejected placement otherwise re-ran the full policy � including the corpse
   * scan over every live dummy � every frame, for a point that could not be
   * anywhere but the spot it had just rejected.
   */
  private readonly spawnPointRetryAt = new Map<string, number>();
  private spatialDormancyEnabled = false;
  private spatialUpdateAccumulator = 0;

  /**
   * Hit-flash state handed to {@link hitFeedbackTraverse} by
   * {@link applyHitFeedback}, immediately before calling it.
   *
   * Instance fields rather than closure captures: the callback used to be a fresh
   * arrow per mob per frame, which allocated a function object *and* gave
   * `Object3D.traverse` a new callee identity every call � so V8 kept no stable
   * feedback for the hottest loop in the visual sync.
   */
  private hitFeedbackFlashAlpha = 0;
  private hitFeedbackHitFlash = 0;

  /**
   * Scratch for the built-in all-pairs separation fallback, in struct-of-arrays.
   *
   * Reused every frame and grown on demand. Two `Float32Array`s rather than an
   * `Array<[number, number]>` because the tuple version allocated one array per
   * live mob per frame � see the build site for the full argument.
   *
   * `Float32Array` also matches the precision of the positions it copies out of,
   * which the tuple version did not: storing an X coordinate in a JS number kept
   * full double precision, storing it here rounds to float32. For world
   * coordinates in metres that is far below any meaningful threshold, but it is a
   * real difference and it is why these are floats rather than being kept as a
   * `Float64Array`.
   */
  private separationX: Float32Array = new Float32Array(0);
  private separationZ: Float32Array = new Float32Array(0);

  /**
   * Ensure the separation scratch holds at least `required` entries.
   *
   * Grows to the next power of two rather than to exactly `required`, so a
   * population that grows one mob at a time does not reallocate every frame.
   * Shrinking is deliberately not implemented: the peak is what matters, and a
   * shrink-and-regrow allocates exactly when the peak is being sustained.
   */
  private ensureSeparationCapacity(required: number): void {
    if (this.separationX.length >= required) {
      return;
    }
    let capacity = Math.max(64, this.separationX.length);
    while (capacity < required) {
      capacity *= 2;
    }
    const grownX = new Float32Array(capacity);
    const grownZ = new Float32Array(capacity);
    grownX.set(this.separationX);
    grownZ.set(this.separationZ);
    this.separationX = grownX;
    this.separationZ = grownZ;
  }
  /**
   * Set by the bootstrap layer; null means "this client owns the mob population".
   *
   * The ONLY thing it gates is spawner/spawn-point EVALUATION. It deliberately
   * does not kill mobs that already exist: a mob created before a session
   * connected should finish its life rather than vanish mid-fight, and the
   * launch path already clears the population through
   * `hardResetRuntimeStateHelper` ? `clearAll()` at the match boundary, so the
   * next session starts from nothing.
   */
  private localSpawningSuppressed: (() => boolean) | null = null;
  /**
   * Update interval for enemies in a 'reduced' (50-100m) zone. They integrate
   * at half speed and at half the tick rate, so the CPU saving is real without
   * the enemy appearing to be a stationary prop.
   */
  private static readonly REDUCED_TICK_INTERVAL = 0.2;
  private static readonly SPATIAL_REFRESH_INTERVAL = 0.25;

  constructor(kernel: SimulationKernel, entityManager?: any) {
    this.kernel = kernel;
    this.entityManager = entityManager || null;
    this.kernelInitialized = !!kernel && !!kernel.positions && !!kernel.velocities; // WATCHDOG CHECK

    this.visualSync = new DummyEnemyVisualSync({
      kernel,
      // Read through a getter rather than capturing the field: the physics
      // system is injected after construction via setPhysicsSystem().
      getPhysicsSystem: () => this.physicsSystem,
      applyHitFeedback: (dummy) => this.applyHitFeedback(dummy),
      // Read through a CLOSURE, not the field. `setPackAiSurface` is called on
      // every mode change � the surface must NOT be bound permanently, because
      // binding it switches this system off its built-in separation in every
      // mode � so a captured reference would keep a detached surface alive and
      // read stale state after the frontier closed.
      //
      // This is also what stops fifty sleepers from staring at the player. With
      // no resolver supplied the visual layer falls back to "face the local
      // player" unconditionally, which is correct for a chaser and is the single
      // most obvious tell that a dormant pack is not thinking.
      resolveFacingYaw: (entityId) => this.packAiSurface?.resolveFacingYaw?.(entityId) ?? null,
      // Same closure rule as `resolveFacingYaw`, and for the same reason: the
      // surface is rebound on every mode change and a captured reference would
      // answer from a pack system that no longer owns this mob.
      //
      // `null` is not "not aggro". It is "nobody knows", which sends the visual
      // layer to its proximity fallback rather than to a hard-coded answer � the
      // distinction that keeps a mode with no pack AI from rendering a sleeping
      // pack as permanently dormant.
      resolveAggro: (entityId) => this.packAiSurface?.resolveAggro?.(entityId) ?? null,
      getArmPoseOverride: () => this.armPoseOverride,
      // The ground the bodies stand on, read through the SAME late closure as
      // `getPhysicsSystem`: the collision authority is injected after construction
      // by `setCollisionAuthoritySystem`, so a captured reference would be null for
      // the whole first session.
      //
      // `NaN` rather than a fallback height, because "no authority yet" must not
      // become "flat ground at zero": the alignment helper treats a non-finite
      // sample as no sample and leaves the body level, which is what the mobs did
      // before this existed and is always a safe pose.
      //
      // `getTerrainHeightAt` is declared `number | null` on the adapter, so the
      // null case has to be folded in here rather than leaked into the sampler.
      terrainHeightAt: (x, z) => {
        const height = this.collisionAuthoritySystem?.getTerrainHeightAt?.(x, z);
        return typeof height === 'number' && Number.isFinite(height) ? height : NaN;
      },
    });

    this.spawnerEvaluator = new DummyEnemySpawnerEvaluator({
      // The maps and set are the system's own fields, shared by reference so
      // clearAll() remains the single authoritative reset.
      bookkeeping: {
        spawnPointCooldowns: this.spawnPointCooldowns,
        spawnerCooldowns: this.spawnerCooldowns,
        spawnerCadenceByEntityId: this.spawnerCadenceByEntityId,
        spawnPointRetryAt: this.spawnPointRetryAt,
        navMeshInitApplied: this.navMeshInitApplied,
      },
      getZoneRegistry: () => this.zoneRegistry,
      isSpatialDormancyEnabled: () => this.spatialDormancyEnabled,
      rebuildNavMesh: () => this.rebuildNavMeshForSpawner(),
      countAliveFromSource: (sourceId) => this.countAliveFromSource(sourceId),
      isNearCorpse: (x, z, radiusSquared) => this.isNearCorpse(x, z, radiusSquared),
      spawn: (x, y, z, enemyType, variantId, sourceId, level, leash, packRole) => {
        this.spawnDummy(x, y, z, enemyType, variantId, sourceId, level, leash ?? null, packRole);
      },
      applyMarkerVisibility: (entity, entityId, hideInPlay) => {
        this.applyMarkerVisibility(entity, entityId, hideInPlay);
      },
      // A CLOSURE, not a captured value, for the reason the pack-AI surface uses
      // the same shape: this is rebound on every launch, and a boolean read
      // once would keep answering for whichever session was current at the time.
      isLocalSpawningSuppressed: () => this.localSpawningSuppressed?.() === true,
    });

    // CRITICAL: Expose system globally so EntityRenderer can discover the kernel
    // This enables lazy-loading of kernel reference in the render loop
    (globalThis as any).__dummyEnemySystem = this;

    // Capture the authoritative player ID as soon as the local player is actualized.
    // HealthSystem registers entities under playerId, not entityId, so we must use this key.
    gameBus.on('LOCAL_PLAYER_ACTUALIZED', ({ playerId }) => {
      if (playerId) this.localPlayerId = playerId;
    });

    // Subscribe to damage events to track deaths
    (gameBus as any).on('ENTITY_TOOK_DAMAGE', (payload: any) => {
      this.onEntityTookDamage(payload);
    });
    (gameBus as any).on('healthChanged', (payload: any) => {
      this.onHealthChanged(payload);
    });
    (gameBus as any).on('ENTITY_HIT', (payload: any) => {
      this.onEntityHit(payload);
    });
    (gameBus as any).on('hordeClearEnemiesRequested', () => {
      this.clearAll();
    });

    console.log('[DummyEnemySystem] Initialized', { kernelInitialized: this.kernelInitialized });
  }

  setEntityManager(entityManager: any): void {
    this.entityManager = entityManager || null;
    if (!this.entityManager) {
      return;
    }

    for (const dummy of this.dummies.values()) {
      if (!dummy.visualEntity) {
        // Resolved live, not from the cache. A dense index is not a stable
        // identifier � releasing an entity compacts the array � so a value
        // cached before a compaction names a different entity by the time this
        // runs. Harmless while `createVisualEntity` ignores the argument, which
        // is exactly why it must not stay that way by accident.
        this.createVisualEntity(dummy, dummy.handle, this.resolveDenseIndex(dummy));
      }
    }
  }

  /** Inject the runtime surface (bootstrap layer provides the concrete EngineRuntimeApi bindings). */
  setRuntimeSurface(runtime: DummyEnemyRuntimeSurface): void {
    this.runtime = runtime;
  }

  private resolveEntityManager(): DummyEnemyEntityManagerLike | null {
    return this.runtime?.getEntityManager?.() ?? (this.entityManager as DummyEnemyEntityManagerLike | null) ?? null;
  }

  setHealthSystem(healthSystem: DummyHealthSystemAdapter | null): void {
    this.healthSystem = healthSystem ?? null;
    if (!this.healthSystem) {
      return;
    }

    for (const dummy of this.dummies.values()) {
      this.registerDummyCombatState(dummy);
    }
  }

  setPhysicsSystem(physicsSystem: DummyPhysicsSystemAdapter | null): void {
    this.physicsSystem = physicsSystem ?? null;
    if (!this.physicsSystem) {
      return;
    }

    for (const dummy of this.dummies.values()) {
      this.ensureDummyPhysicsBody(dummy);
    }
  }

  setPathfindingSystem(ps: DummyPathfindingAdapter | null): void {
    this.pathfindingSystem = ps ?? null;
  }

  setCollisionAuthoritySystem(cas: DummyCollisionAuthorityAdapter | null): void {
    this.collisionAuthoritySystem = cas ?? null;
    // The ground severed limbs bounce off, handed to the dismemberment module as a
    // plain sampler. Bound HERE, at the injection point, rather than at the hit
    // site: the authority arrives after construction, so a call made from
    // `onEntityHit` would read a null field for the first session � which is exactly
    // when a player shoots their first mob in the arm and concludes the feature is
    // broken.
    //
    // `NaN` for "no answer", and the module treats that as "no ground", so a terrain
    // function that has not been wired cannot put a limb in the sky.
    setDismembermentGround((x, z) => {
      const height = this.collisionAuthoritySystem?.getTerrainHeightAt?.(x, z);
      return typeof height === 'number' && Number.isFinite(height) ? height : Number.NaN;
    });
  }

  /**
   * Zone registry driving locked/unlocked regions, per-zone population caps,
   * and level rolls. Absent for non-zoned worlds, in which case every spawner
   * behaves exactly as it did before zones existed.
   */
  setZoneRegistry(registry: AureliaZoneRegistryLike | null): void {
    this.zoneRegistry = registry ?? null;
  }

  /**
   * Hands over the question "does anybody else own the mob population right
   * now?" � a function, not a boolean.
   *
   * A function because the answer changes while the page stays open: a client
   * connects, disconnects and reconnects without any of it constructing a new
   * `DummyEnemySystem`. A `boolean` parameter would have been read once and then
   * disagree with the session for the rest of the page's life, and the failure
   * is silent in the worst direction � a stale `true` leaves a frontier session
   * with no mobs at all, and nothing in the log says the gate is why.
   *
   * Pass `null` to hand ownership back to this system.
   */
  setLocalSpawningSuppressed(isSuppressed: (() => boolean) | null): void {
    this.localSpawningSuppressed = isSuppressed;
  }

  /**
   * Is another authority supposed to own the mob population right now?
   *
   * Exists because the answer is needed in two places and only one of them was
   * able to ask. The spawner evaluator reads the predicate privately to stop
   * zone/spawn-point evaluation, but the frontier pack spawner sits on the other
   * side of the spawning layer and had no way to find out � so it kept creating
   * local `dummyPrefab` mobs inside a session the server was already simulating.
   * Two lethal populations in one world, neither able to see the other.
   *
   * The predicate is re-invoked per call rather than cached: it closes over live
   * session state, and a cached answer would disagree with the session from the
   * frame it was taken. Never throws � a port that cannot answer reports
   * `false`, which is the pre-multiplayer behaviour and therefore the safe
   * direction to fail in.
   */
  isLocalSpawningSuppressed(): boolean {
    return this.localSpawningSuppressed?.() === true;
  }

  /**
   * Toggle verbose logging. Off by default so a populated zone does not flood
   * the console every frame; the debug menu turns it on when diagnosing AI.
   */
  setDevLoggingEnabled(enabled: boolean): void {
    this.devLoggingEnabled = enabled;
  }

  getZoneRegistry(): AureliaZoneRegistryLike | null {
    return this.zoneRegistry;
  }

  clearAll(): void {
    for (const dummy of this.dummies.values()) {
      this.destroyDummy(dummy);
    }

    for (const effect of this.projectileEffects) {
      this.entityManager?.destroyEntity?.(effect.entityId);
    }

    this.projectileEffects = [];
    this.pendingKernelCleanupHandles = [];
    this.dummies.clear();
    // Belt and braces alongside the per-dummy removal: `destroyDummy` already
    // clears each entry, and this guarantees the map is empty even if a future
    // teardown path skips visual disposal.
    this.dummyByVisualEntityId.clear();
    this.spawnPointCooldowns.clear();
    this.spawnerCooldowns.clear();
    this.navMeshInitApplied.clear();
    this.markerVisibilityByEntityId.clear();
    this.spawnerCadenceByEntityId.clear();
    // Retry deadlines are wall-clock, so a stale one from the previous session
    // would silently delay a spawn point by up to `REJECTION_RETRY_MS` on entry.
    // Small, but it is exactly the sort of thing that looks like a mystery the
    // first time it is noticed.
    this.spawnPointRetryAt.clear();
    this.spatialUpdateAccumulator = 0;
    // Zone unlocks belong to a single play session. Carrying them across the
    // editor <-> play cycle would mean the second entry into Aurelia started
    // with the whole map already discovered, skipping the progression.
    this.zoneRegistry?.reset();
  }

  /**
   * Debug override for every arm pose, or null.
   *
   * Set through {@link setArmPoseOverride}. Read by the visual synchroniser
   * through a getter so the two classes never have to hold references to each
   * other � the synchroniser is extracted precisely so the cycle between them
   * stays type-only.
   */
  private armPoseOverride: number | null = null;

  // -- Swing budget and Milestone-0 telemetry ------------------------------
  /** Mobs currently in a wind-up. The budget this spends against. */
  private concurrentSwings = 0;
  private swingsStarted = 0;
  private swingsLanded = 0;
  private swingsWhiffed = 0;
  /** Wind-ups refused because the budget was full. */
  private swingSlotsDenied = 0;
  private statsWindUp = 0;
  private statsRecovery = 0;
  private swingPeak = 0;
  private swingSamples = 0;
  private swingHistogramAccumulator = 0;

  /**
   * Runs one mob's swing cycle for this frame.
   *
   * REPLACES the old `meleeCooldown === 0` gate, which applied the hit on the
   * frame the mob entered range and gave the player no window at all � every
   * mob in reach landed simultaneously, and the log line the player could see
   * ("Melee hit -> target: local_freeplay_player") was repeating with nothing
   * between the repetitions to react to.
   *
   * The damage numbers are unchanged. Only the TIMING and the test that has to
   * pass for the damage to be applied are new.
   *
   * @param mobX / mobZ the mob's position after integration this frame, used for
   *   nothing but the idle entry test � the impact test deliberately uses the
   *   latched origin instead.
   * @returns true if the swing landed this frame.
   */
  private advanceSwing(
    dummy: DummyEnemy,
    dt: number,
    mobX: number,
    mobZ: number,
    localPlayerPosition: { x: number; y: number; z: number } | null,
  ): void {
    const phase = dummy.attackPhase ?? ATTACK_IDLE;

    // -- In flight ---------------------------------------------------------
    if (phase === ATTACK_WIND_UP || phase === ATTACK_IMPACT) {
      const left = (dummy.attackTimer ?? 0) - dt;
      if (left > 0) {
        dummy.attackTimer = left;
        return;
      }
      if (phase === ATTACK_WIND_UP) {
        this.resolveSwingImpact(dummy, mobX, mobZ, localPlayerPosition);
        dummy.attackTimer = ATTACK_RECOVERY_SECONDS;
        dummy.attackPhase = ATTACK_RECOVERY;
        return;
      }
      // A zero-length impact phase cannot be entered, because the wind-up branch
      // above advances straight to recovery. Kept explicit rather than relying on
      // that: a later archetype with a non-zero impact frame would otherwise
      // silently skip straight through it.
      this.resolveSwingImpact(dummy, mobX, mobZ, localPlayerPosition);
      dummy.attackTimer = ATTACK_RECOVERY_SECONDS;
      dummy.attackPhase = ATTACK_RECOVERY;
      return;
    }

    if (phase === ATTACK_RECOVERY) {
      const left = (dummy.attackTimer ?? 0) - dt;
      if (left > 0) {
        dummy.attackTimer = left;
        return;
      }
      // The cooldown starts on RECOVERY EXIT, not on the swing. Starting it at
      // impact would make the recovery frame dead time that the player pays for
      // and gets nothing back.
      dummy.attackPhase = ATTACK_IDLE;
      dummy.meleeCooldown = MELEE_COOLDOWN_SECONDS;
      return;
    }

    // -- Idle: may we start one? -------------------------------------------
    if (dummy.meleeCooldown !== 0) return;
    if (!localPlayerPosition) return;

    const dx = localPlayerPosition.x - mobX;
    const dz = localPlayerPosition.z - mobZ;
    if (dx * dx + dz * dz >= DummyEnemySystem.MELEE_REACH * DummyEnemySystem.MELEE_REACH) return;

    const mayStrike = dummy.visualEntityId == null
      ? true
      : this.packAiSurface?.dealsMeleeDamage?.(dummy.visualEntityId) ?? true;
    if (!mayStrike) return;

    // Out of swing slots. Deliberately NOT a cooldown: the mob must stay
    // available and take the next slot that frees up, so a mob that lost the
    // race stays in the fight rather than walking out of its own reach.
    if (this.concurrentSwings >= MAX_CONCURRENT_SWINGS) {
      this.swingSlotsDenied += 1;
      dummy.holdTimer = SWING_HOLD_SECONDS;
      return;
    }

    dummy.attackPhase = ATTACK_WIND_UP;
    dummy.attackTimer = ATTACK_WIND_UP_SECONDS;
    dummy.attackSlotHeld = true;
    this.concurrentSwings += 1;
    dummy.attackOriginX = mobX;
    dummy.attackOriginZ = mobZ;
    dummy.attackFacing = Math.atan2(dx, dz);
    const variantBase = getDummyEnemyVariant(dummy.variantId).meleeDamage ?? 8;
    dummy.attackDamage = Math.max(1, Math.round(variantBase * levelDamageMultiplier(dummy.level)));
    this.swingsStarted += 1;
  }

  /**
   * The impact test. This is the whole point of the feature.
   *
   * Distance AND cone, both measured from the position and facing the mob
   * COMMITTED to when it started winding up. A player who backs off or sidesteps
   * during the wind-up is outside one or both, and takes nothing � a visible
   * miss, which is what makes the wind-up read as a threat rather than as a
   * delay before the same unavoidable hit.
   */
  private resolveSwingImpact(
    dummy: DummyEnemy,
    mobX: number,
    mobZ: number,
    localPlayerPosition: { x: number; y: number; z: number } | null,
  ): void {
    // Release the slot first: whatever the outcome, this mob is no longer
    // winding up, and a slot held through a whiff would throttle the rest of
    // the pack behind a mob that is standing in recovery.
    this.releaseSwingSlot(dummy);

    if (!localPlayerPosition) {
      this.swingsWhiffed += 1;
      return;
    }

    const originX = dummy.attackOriginX ?? mobX;
    const originZ = dummy.attackOriginZ ?? mobZ;
    const facing = dummy.attackFacing ?? 0;

    const dx = localPlayerPosition.x - originX;
    const dz = localPlayerPosition.z - originZ;
    const distSq = dx * dx + dz * dz;
    if (distSq >= DummyEnemySystem.MELEE_REACH * DummyEnemySystem.MELEE_REACH) {
      this.swingsWhiffed += 1;
      return;
    }

    // Cone. Skipped at point-blank, where "which way is it facing" is
    // meaningless and a dot product near zero would whiff a player the mob is
    // literally touching.
    if (distSq > 0.5) {
      const sin = Math.sin(facing);
      const cos = Math.cos(facing);
      const length = Math.sqrt(distSq);
      const dot = (dx * sin + dz * cos) / length;
      if (dot < ATTACK_CONE_COS_HALF_ANGLE) {
        this.swingsWhiffed += 1;
        return;
      }
    }

    // The health system's key for the local player. This is `localPlayer.id`
    // upstream, but the identity branch that binds `localPlayer` does not reach
    // this method, and the player id is what `resolveLocalPlayerId` already
    // answers for every other caller on this path.
    const healthTarget = this.resolveLocalDamageTarget(this.resolveLocalPlayerId());
    const targetId = healthTarget ?? this.resolveLocalPlayerId();

    const damage = dummy.attackDamage ?? 8;

    let dealt = 0;
    if (healthTarget && this.healthSystem?.applyDamage) {
      dealt = this.healthSystem.applyDamage(healthTarget, {
        amount: damage,
        type: 'melee',
        sourceId: dummy.visualEntityId ?? 'enemy_zombie',
      });
    } else {
      (gameBus as any).emit('APPLY_DAMAGE_REQUESTED', {
        targetId,
        damageAmount: damage,
        damageType: 'melee',
        sourceId: dummy.visualEntityId ?? 'enemy_zombie',
      });
      dealt = damage;
    }

    this.swingsLanded += 1;
    if (dealt > 0 || !healthTarget) {
      gameBus.emit('ENEMY_MELEE_HIT', {
        sourceId: dummy.visualEntityId ?? 'enemy_zombie',
        targetId: healthTarget,
        damage: dealt,
        position: { x: mobX, y: dummy.baseY, z: mobZ },
      });
    }
  }

  /**
   * Marks a mob as no longer winding up.
   *
   * Only clears the flag. The COUNT is derived by {@link advanceSwingCounters},
   * which recomputes it from the mob states every frame � see the comment there
   * for why a maintained counter is the wrong shape for this number.
   */
  private releaseSwingSlot(dummy: DummyEnemy): void {
    dummy.attackSlotHeld = false;
  }

  // -- Ability cast: the frame-accurate wind-up, and the GAS payload ---------

  /**
   * Binds (or clears) the GAS payload port.
   *
   * A SETTER rather than a second constructor argument because this port is
   * bound by the director at mode start, alongside `setPackAiSurface` and for the
   * same lifetime reason: a reference held across a mode change is the
   * dangling-listener class of leak the runtime teardown gate checks for. Both
   * sides of the seam are wired together or not at all, and a cast cycle with a
   * pack latch but no payload port would sit in wind-up forever waiting for a
   * GAS that is not there.
   */
  setAbilityCastPort(port: DummyAbilityCastPort | null): void {
    this.abilityCastPort = port;
  }

  /**
   * Cast telemetry for the F12 surface and the slice verification.
   *
   * `started` vs `fired` is the number that decides whether the seam works, and
   * it is deliberately the loudest field here. The wind-up is this system's
   * contribution and it plays perfectly whether or not the payload ever fires, so
   * a prototype whose GAS half is dead still LOOKS correct on screen � the only
   * evidence is `started` climbing while `fired` does not.
   *
   * `refused` is expected and is not an error: it is what an interrupt looks
   * like, and it is also what a Cooldown-Reduction stat on a chilled caster would
   * look like. It is a rate, not a verdict.
   */
  getAbilityCastStats(): Record<string, unknown> {
    const started = this.castsStarted;
    return {
      started,
      fired: this.castsFired,
      refused: this.castsRefused,
      interrupted: this.castsInterrupted,
      hasCastPort: this.abilityCastPort !== null,
      hasPackSurface: this.packAiSurface !== null,
      /**
       * The muzzle height the last cast used, and the ground it was measured
       * from.
       *
       * Both numbers, because the question is not "is the muzzle above zero" but
       * "is the muzzle above the TERRAIN". `baseY + aimChestMeters` reads as a
       * safe height in isolation and is only meaningful against the ground it
       * was derived from � and if `baseY` is a stale default instead of a sampled
       * height, the shot spawns underground, the environment query kills it on
       * frame zero, and every other counter here reads as healthy.
       */
      lastMuzzleY: this.castMuzzleY === 0 ? null : Math.round(this.castMuzzleY * 1000) / 1000,
      // Null rather than 0 while nothing has been cast: "no cast has ever been
      // refused" and "no cast has ever been attempted" are different states and
      // must not print the same number.
      fireRate: started === 0 ? null : Math.round((this.castsFired / started) * 100) / 100,
    };
  }

  /**
   * The muzzle height of the most recent cast, for the diagnostic hook.
   *
   * A separate accessor rather than reading `getAbilityCastStats` from the hook,
   * because that one is a REPORT and this is a VALUE, and a report that grows a
   * diagnostic field is how the diagnostic stops matching what the system says.
   */
  getLastCastMuzzleY(): number | null {
    return this.castMuzzleY === 0 ? null : this.castMuzzleY;
  }

  /**
   * Advances one mob's ability cast by one frame, and fires the payload on the
   * impact frame.
   *
   * THE MIDDLE LAYER. The pack system (10 Hz) has already decided this mob may
   * cast and latched where it would aim; this runs the visible telegraph on the
   * frame clock and hands the payload to GAS exactly once, on impact. Nothing
   * here decides WHETHER to cast and nothing here decides WHAT the cast does �
   * both of those belong to the layers on either side, which is what keeps the
   * three of them from disagreeing.
   *
   * Note what is NOT here: a second place that DECIDES a cast length, an ability
   * lookup, a damage number, or an effect id. The phase durations are read but
   * not chosen � they arrive in the latch from the frontier content table, and
   * the local `CAST_WIND_UP_SECONDS` / `CAST_RECOVERY_SECONDS` exist only as
   * fallbacks for a mode with no pack bound. The ability is carried as an id that
   * GAS resolves. What makes "the mob's lance does 12 and the player's does 55"
   * impossible is that only `DataRegistry` ever holds a damage number, and what
   * makes two systems waiting on each other impossible is that only the content
   * table ever holds a phase length.
   *
   * @param mobX / mobZ the mob's position AFTER integration, used as the cast
   *   ORIGIN. The AIM was latched upstream, so a mob that walks during the
   *   wind-up throws from where it stands rather than from where it stood.
   */
  private advanceAbilityCast(dummy: DummyEnemy, dt: number, mobX: number, mobZ: number): void {
    const port = this.abilityCastPort;
    if (port === null) {
      // A mob caught mid-wind-up when the port was unbound would otherwise sit in
      // CAST_WIND_UP forever: the state machine below is the only thing that
      // advances it, and the only thing that advances it needs the port. The
      // two are bound and cleared together, so this is the mode-change race and
      // not a normal state � but "clear the port" is exactly the moment a
      // half-finished cast is most likely, and a mob frozen mid-telegraph is
      // visible on screen for as long as the mode lasts.
      //
      // Returned to IDLE without notifying the pack: the pack's own port is
      // unbound at the same moment, so there is nothing to notify, and calling
      // into a torn-down pack is the worse of the two.
      if ((dummy.castPhase ?? CAST_IDLE) !== CAST_IDLE) {
        dummy.castPhase = CAST_IDLE;
        dummy.castInFlight = false;
        dummy.castTimer = 0;
      }
      return;
    }
    const phase = dummy.castPhase ?? CAST_IDLE;

    // -- In flight ---------------------------------------------------------
    if (phase === CAST_WIND_UP) {
      // The interrupt check, and the reason this cycle reads the status port on
      // every frame rather than only at the impact. Cancelling AT the impact
      // would mean the player watched a full telegraph, reacted correctly, and
      // still ate the shard � which does not read as being interrupted, it
      // reads as the dodge being ignored. This is the one branch in the system
      // that has to be cheap, because it is the one that runs for every caster
      // for the whole 0.55 s.
      if (this.isCastBlocked(dummy, port)) {
        this.finishCast(dummy, CAST_IDLE, true);
        return;
      }

      const left = (dummy.castTimer ?? 0) - dt;
      if (left > 0) {
        dummy.castTimer = left;
        return;
      }
      // The mob has had 0.55 s to walk. A caster that has closed to melee range
      // or been pulled out by the leash would otherwise throw a shard at a point
      // it can no longer meaningfully reach, from a pose that reads as
      // threatening you. The range test is against the MOB, not the player: the
      // point it is throwing at was latched and does not move, so what can have
      // changed is only how far the thrower now is from it.
      if (!this.isCastStillReachable(dummy, mobX, mobZ)) {
        this.finishCast(dummy, CAST_IDLE, false);
        return;
      }
      // Impact frame. The payload fires HERE and nowhere else: not on the
      // reservation, not on a swept tick, not on the frame the latch was read.
      dummy.castPhase = CAST_IMPACT;
      dummy.castTimer = 0;
      this.fireAbilityCast(dummy, port, mobX, mobZ);
      dummy.castPhase = CAST_RECOVERY;
      // Stash the latched recovery before the scratch is overwritten by the next
      // mob's `resolveAbilityCast` call in the same loop iteration.
      //
      // `?? 0` rather than a truthiness test, so an author who writes a
      // deliberate 0.4 is not distinguishable from one who wrote nothing � and
      // `NaN`, which survives a truthiness test and would leave this timer `NaN`
      // and the cast cycle permanently stuck, fails the comparison here and
      // falls back to the constant.
      const latchedRecovery = dummy.castRecovery ?? 0;
      dummy.castTimer = latchedRecovery > 0 ? latchedRecovery : CAST_RECOVERY_SECONDS;
      return;
    }

    if (phase === CAST_RECOVERY) {
      const left = (dummy.castTimer ?? 0) - dt;
      if (left > 0) {
        dummy.castTimer = left;
        return;
      }
      // Back to idle. NOT a cooldown: the pack-side reservation timer is the
      // cooldown and it has been running since the intent was reserved, so
      // adding one here would stack the two and silently halve the cast rate.
      this.finishCast(dummy, CAST_IDLE, false);
      return;
    }

    // -- Idle: may we begin one? --------------------------------------------
    if (phase !== CAST_IDLE) return;
    const entityId = dummy.visualEntityId;
    if (entityId === null || entityId === undefined) return;

    // Asking whether there is anything to consume is the cheap guard, and it is
    // why this can sit unconditionally in the per-mob loop: for every mob in a
    // pack that is not casting, this is one port call that returns false on the
    // first field read.
    if (!this.packAiSurface?.resolveAbilityCast?.(entityId, this.castScratch)) return;
    // A mob that has been asked to cast and cannot � because its status just
    // changed, or the pack port was unbound between the latch and this frame �
    // must not sit on the latch. Draining it here through the ended-callback is
    // what stops a caster from freezing in wind-up forever on a dead port.
    if (this.isCastBlocked(dummy, port)) {
      this.finishCast(dummy, CAST_IDLE, true);
      return;
    }

    dummy.castPhase = CAST_WIND_UP;
    // The latch's own phase lengths, with the local constants as the fallback for
    // an unbound port. `> 0` rather than `??`, deliberately: a zero or NaN length
    // falls back to the constant instead of being honoured.
    //
    // The reason is that a caster with no wind-up fires on the frame it latches,
    // which is the SAME frame the pack sweep runs on � so one sweep would produce
    // a full volley with no telegraph at all, and the pack's own cast budget would
    // have nothing to stagger. Reading an absent value as "instant" is also the
    // reading that makes a typo silently remove a reaction window rather than
    // visibly restore one.
    //
    // The `?? 0` on the read is load-bearing for the same reason: a bare
    // `dummy.castTimer > 0` does not narrow `number | undefined` and fails to
    // compile, which is the only reason it is written this way at all.
    const latchedWindUp = this.castScratch.windUp || 0;
    dummy.castTimer = latchedWindUp > 0 ? latchedWindUp : CAST_WIND_UP_SECONDS;
    dummy.castInFlight = true;
    dummy.castAbilityId = this.castScratch.abilityId;
    dummy.castTargetX = this.castScratch.x;
    dummy.castTargetZ = this.castScratch.z;
    dummy.castRangeSq = this.castScratch.rangeSq;
    dummy.castOriginY = dummy.baseY + this.castScratch.y;
    dummy.castRecovery = this.castScratch.recovery;
    this.castsStarted += 1;
    // The muzzle, recorded so the probe can compare it against the terrain.
    //
    // `baseY + aimChestMeters` is an ASSUMPTION about what `baseY` is � it is the
    // mob's ground line, and the whole ability rests on that being true. If it is
    // a stale default rather than a sampled height, the shot spawns underground
    // and the environment query kills it on frame zero, and every other counter in
    // this chain reads as healthy: reserved, started, and then nothing.
    this.castMuzzleY = dummy.castOriginY;
  }

  /** The most recent cast's muzzle height, for the diagnostic hook. */
  private castMuzzleY = 0;

  /**
   * Fires the payload through GAS, once, on the impact frame.
   *
   * The direction is computed from the LATCHED aim point to the mob's CURRENT
   * position � not to the player. That is what makes a sidestep during the
   * wind-up a genuine dodge: the shard is aimed at where the player was, and
   * the player's body is simply not on that line any more. Recomputing the
   * target here would silently convert every telegraph into a homing shot and
   * make the whole 0.55 s decorative.
   *
   * The shot is PLANAR, at the caster's own ground line plus the content's
   * chest height, which is the same aiming contract `resolveRangedFire` uses
   * and for the same reason: it is the one rule both casters in the codebase
   * agree on, so "why does the husk throw differently from the spitter" has no
   * answer. It also means a caster on a slope throws over the player's head
   * rather than into the hillside, which is a real and visible limitation �
   * accepted here rather than fixed, because fixing it means inventing a
   * terrain-aware aim rule that the spitter would then also need.
   */
  private fireAbilityCast(dummy: DummyEnemy, port: DummyAbilityCastPort, mobX: number, mobZ: number): void {
    const abilityId = dummy.castAbilityId;
    if (abilityId === undefined || abilityId.length === 0) return;
    const casterId = dummy.visualEntityId;
    if (casterId === null || casterId === undefined) {
      this.castsRefused += 1;
      return;
    }
    const targetX = dummy.castTargetX ?? mobX;
    const targetZ = dummy.castTargetZ ?? mobZ;

    const dx = targetX - mobX;
    const dz = targetZ - mobZ;
    const length = planarDistance(dx, dz);
    if (length <= 1e-4) {
      // Degenerate aim: the mob is standing on the point it latched. There is
      // no direction to throw in, and normalising would hand GAS a NaN that
      // propagates into the projectile's velocity component.
      this.castsRefused += 1;
      return;
    }

    const origin = this.castOriginScratch;
    const direction = this.castDirectionScratch;
    origin.x = mobX;
    origin.y = dummy.castOriginY ?? dummy.baseY;
    origin.z = mobZ;
    direction.x = dx / length;
    direction.y = 0;
    direction.z = dz / length;

let fired = false;
    let thrownMessage: string | null = null;
    try {
      fired = port.castIgnoringCost(casterId, abilityId, origin, direction);
    } catch (error) {
      // A port that throws must not take the mob loop down with it � but it must
      // LEAVE A MARK either.
      //
      // This catch used to be bare, and a bare catch here is indistinguishable
      // from a clean refusal: `castIgnoringCost` returns false for four different
      // reasons and records each one, but an exception never gets that far, so a
      // throwing port produced the SAME counter value as a cooldown. Two rounds of
      // diagnosis went looking at cooldowns because a stack trace was thrown away
      // four lines below the place that counted the failure.
      //
      // `console.warn`, not `console.error`: this is not fatal, the mob loop
      // continues, and a stack trace per cast would drown the log. Once per
      // caster per ability would be nicer and is not worth a Set on the hot path.
      thrownMessage = error instanceof Error ? error.message : String(error);
      console.warn(
        `[DummyEnemySystem] cast port threw for ${abilityId} (caster ${casterId}): ${thrownMessage}`,
      );
      fired = false;
    }
    if (thrownMessage !== null) {
      this.lastCastPortError = { abilityId, casterId, message: thrownMessage };
    } else if (!fired) {
      // A clean refusal. Cleared so a stale error cannot be read as the reason
      // for a LATER refusal that had none.
      this.lastCastPortError = null;
    }
    if (fired) this.castsFired += 1;
    else this.castsRefused += 1;
  }

  /**
   * The last exception thrown by the cast port, or null when the last cast was
   * refused cleanly.
   *
   * Separate from the ability system's own `lastRefusal` because they answer
   * different questions. That one says which GATE closed; this one says whether
   * the call ever completed. `fired: 0` with both null means the mob never
   * reached the ability system at all, which is a fault in the SEAM and not in
   * either system behind it.
   */
  lastCastPortError: { abilityId: string; casterId: string; message: string } | null = null;

  getLastCastPortError(): Record<string, unknown> | null {
    return this.lastCastPortError === null ? null : { ...this.lastCastPortError };
  }

  /**
   * True when the latched aim point is still within throwing distance of the mob.
   *
   * Compared against the LATCHED distance, not a fresh one to the player. The
   * shard is aimed at where the player was; if the mob itself has moved out of
   * range of that point the throw is now a lob at nothing, and cancelling it is
   * the honest outcome. Comparing against the player's CURRENT position instead
   * would silently re-aim the cast at impact, which is the tracking telegraph
   * the latched aim exists to prevent.
   *
   * The tolerance is a MARGIN ON THE LATCHED RANGE, not an absolute distance.
   * An absolute ceiling would let a caster that latched at 4 m walk out to 19 m
   * and still throw, which is the case the check exists to catch. A margin of
   * `1.1�` absorbs the couple of steps a mob takes during a 0.55 s wind-up
   * without turning a legitimately long throw into a cancelled one.
   *
   * A mob with no latched range � a cast started before this field existed, or
   * through a port that did not supply it � is allowed through. Refusing on
   * missing data would make the check a hard dependency on a field the port
   * interface only recently grew.
   */
  private isCastStillReachable(dummy: DummyEnemy, mobX: number, mobZ: number): boolean {
    const targetX = dummy.castTargetX;
    const targetZ = dummy.castTargetZ;
    const latchedRangeSq = dummy.castRangeSq;
    if (targetX === undefined || targetZ === undefined) return true;
    if (latchedRangeSq === undefined || !(latchedRangeSq > 0)) return true;
    const dx = targetX - mobX;
    const dz = targetZ - mobZ;
    return dx * dx + dz * dz <= latchedRangeSq * CAST_REACH_TOLERANCE_SQUARED;
  }

  /**
   * True when the mob carries a status that forbids completing a cast.
   *
   * The blocked tags are content, so they are asked for from the ability
   * definition rather than hard-coded. A hard-coded `['Stunned', 'Rooted']` here
   * would make the question "what interrupts a cast" unanswerable from the data
   * and would silently apply the same answer to every ability, including the
   * knockback a boss is supposed to be able to walk out of.
   *
   * Optional on the port: an implementation that cannot answer reports false
   * rather than blocking every cast in the game, which is the same
   * "absent answer means keep your existing behaviour" contract the rest of
   * `DummyPackAiSurface` uses.
   */
  private isCastBlocked(dummy: DummyEnemy, port: DummyAbilityCastPort): boolean {
    if (port.hasBlockingStatus === undefined) return false;
    const casterId = dummy.visualEntityId;
    if (casterId === null || casterId === undefined) return false;
    try {
      return port.hasBlockingStatus(casterId, CAST_BLOCKING_TAGS) === true;
    } catch {
      return false;
    }
  }

  /**
   * Ends a cast and tells the pack side whether it needs to rearm.
   *
   * `interrupted` is forwarded, never decided here: whether an early exit spent
   * the mob's cooldown is the PACK's question, because the pack owns the
   * reservation timer. This system only knows what happened to the cast.
   */
  private finishCast(dummy: DummyEnemy, nextPhase: number, interrupted: boolean): void {
    // A cast that never started cannot be "interrupted" � nothing was in flight
    // to cancel. Counting one would make `interrupted` on this side mean "any
    // early exit" while the pack side counts the same event as a spent cooldown,
    // and the two numbers are meant to be compared against each other when
    // verifying the seam.
    const wasInFlight = dummy.castInFlight === true;
    dummy.castPhase = nextPhase;
    dummy.castInFlight = false;
    if (interrupted && wasInFlight) this.castsInterrupted += 1;
    if (interrupted) dummy.castTimer = 0;
    const entityId = dummy.visualEntityId;
    if (entityId === null || entityId === undefined) return;
    // Forwarded even for an abort-before-start. The pack still handed over a
    // reservation, and the pack is the only side that knows its timer now needs
    // rearming; not telling it would leave a mob that consumed an intent and
    // cast nothing with no cooldown at all, i.e. able to re-cast immediately.
    this.packAiSurface?.onAbilityCastEnded?.(entityId, interrupted);
  }

  private advanceSwingCounters(): void {
    // -- Milestone-0 telemetry -----------------------------------------------
    //
    // The budget counter is RECOMPUTED here rather than maintained by
    // increment/decrement. An incrementally-maintained counter leaks the moment
    // one mob dies or despawns mid-wind-up, and the symptom of that leak is not
    // a wrong number in a debug panel � it is a permanently shrunken attack
    // budget for the rest of the session, with nothing on screen to explain why
    // the horde went quiet. Recomputing once per frame over a map that is
    // already being walked cannot drift.
    let inFlight = 0;
    let inRecovery = 0;
    for (const dummy of this.dummies.values()) {
      const phase = dummy.attackPhase ?? ATTACK_IDLE;
      if (phase === ATTACK_WIND_UP || phase === ATTACK_IMPACT) inFlight += 1;
      else if (phase === ATTACK_RECOVERY) inRecovery += 1;
      else dummy.attackSlotHeld = false;
    }
    this.concurrentSwings = inFlight;
    this.statsWindUp = inFlight;
    this.statsRecovery = inRecovery;

    // Peak concurrency over the last second, sampled once a second. The MEAN is
    // useless here � a pack that swings one at a time and a pack that swings six
    // at once both average about one, and they are the difference between a fight
    // and a wall.
    this.swingHistogramAccumulator += 1;
    if (this.swingHistogramAccumulator >= 60) {
      this.swingHistogramAccumulator = 0;
      if (inFlight > this.swingPeak) this.swingPeak = inFlight;
      this.swingSamples += 1;
      if (this.swingSamples >= 60) {
        this.swingPeak = 0;
        this.swingSamples = 0;
      }
    }
  }

  /**
   * Swing telemetry for the debug overlay and F12.
   *
   * `peakConcurrent` is the number the sprint actually needs. The mean is close
   * to useless here: a pack that swings one at a time and a pack that swings six
   * at once average about the same, and they are the difference between a fight
   * and a wall. `slotsDenied` is the counter-pressure � if it climbs while the
   * peak stays at the budget, the choreography is working and the pack is
   * simply larger than the budget; if the peak ever exceeds the budget, the
   * accounting above is wrong and the budget is not being enforced at all.
   */
  getSwingStats(): Record<string, unknown> {
    const started = this.swingsStarted;
    return {
      concurrent: this.concurrentSwings,
      peakConcurrent: this.swingPeak,
      budget: MAX_CONCURRENT_SWINGS,
      inRecovery: this.statsRecovery,
      started,
      landed: this.swingsLanded,
      whiffed: this.swingsWhiffed,
      slotsDenied: this.swingSlotsDenied,
      // Null while nothing has swung yet, rather than 0 � a dodge rate of 0 and
      // a dodge rate nobody has measured yet are different states and should not
      // print the same.
      whiffRate: started === 0 ? null : Math.round((this.swingsWhiffed / started) * 100) / 100,
      landRate: started === 0 ? null : Math.round((this.swingsLanded / started) * 100) / 100,
    };
  }

  /**
   * Turns the circler archetype on or off for every mob, and reports how many
   * it reached.
   *
   * Exists as a switch rather than as a spawn parameter because the archetype is
   * being judged on feel, and feel is judged by toggling it mid-fight and
   * watching the same twenty husks change shape. Rebuilding the pack to turn it
   * off would make every comparison a different fight.
   *
   * Applied to living AND dead records, so a mob that respawns during the test
   * does not quietly revert.
   */
  setCirclerArchetype(enabled: boolean): number {
    for (const dummy of this.dummies.values()) {
      dummy.circler = enabled;
    }
    return this.dummies.size;
  }

  setSpatialDormancyEnabled(enabled: boolean): void {
    this.spatialDormancyEnabled = enabled;    this.spatialUpdateAccumulator = 0;
    if (!enabled) {
      for (const dummy of this.dummies.values()) {
        dummy.spatialTier = 'active';
        dummy.spatialDistanceSquared = 0;
        dummy.reducedTickAccumulator = 0;
        this.setDummyMeshVisible(dummy, true);
      }
    }
  }

  isSpatialDormancyEnabled(): boolean {
    return this.spatialDormancyEnabled;
  }

  /**
   * Forces every arm pose to a fixed value, ignoring the aggro source.
   *
   * `null` hands control back. This exists to separate two failures that look
   * identical from outside: "the arm pivots are not being written at all" and
   * "the pivots move perfectly and the aggro answer is always yes". Forcing a
   * pose answers the first question in one keypress.
   *
   * Deliberately a field on the system rather than a console patch, so it
   * survives a respawn and cannot be half-applied to a stale set of dummies.
   */
  setArmPoseOverride(pose: number | null): void {
    this.armPoseOverride = pose === null ? null : Math.max(0, Math.min(1, pose));
  }

  /**
   * Per-dummy arm AND leg census for the console.
   *
   * Reports the numbers that decide both pose features in one call: whether the
   * pivot reference was ever resolved, the blended arm pose, what the aggro source
   * answered, and � for the walk cycle � the measured planar speed and the spatial
   * tier the mob is in. A row with `pivotL: false` is a mob whose mesh never exposed
   * `leftArmPivot` � a different bug entirely, and one this table makes impossible
   * to confuse with "the pose is just always 1".
   *
   * The four leg columns exist because "the zombies glide at me" has three
   * indistinguishable causes and reading them apart is a five-second job with this
   * table and an archaeological dig without it:
   *
   *   legPivot false  ? the mesh never exposed `leftLegPivot`; nothing was ever
   *                     going to animate.
   *   speed 0, active ? the mob genuinely is not moving; the simulation is the story.
   *   speed 0, reduced? the tier integrates once per 0.2 s, so this frame just did
   *                     not happen to be one of them.
   *   speed > 0.12, legAngle still 0 ? `poseLegs` is not being reached at all.
   */
  getArmPoseDebug(): ArmPoseDebugReport {
    const rows: ArmPoseDebugRow[] = [];
    let live = 0;

    for (const dummy of this.dummies.values()) {
      if (dummy.isDead) continue;
      live += 1;
      const entityId = dummy.visualEntityId ?? null;
      const legL = dummy.legL as { rotation?: { x?: number } } | null | undefined;
      rows.push({
        handle: dummy.handle,
        entityId,
        pivotL: !!dummy.armL,
        pivotR: !!dummy.armR,
        pose: dummy.armPose ?? null,
        aggro: entityId ? (this.packAiSurface?.resolveAggro?.(entityId) ?? null) : null,
        legPivotL: !!dummy.legL,
        legPivotR: !!dummy.legR,
        planarSpeed: dummy.planarSpeed ?? null,
        legAngleL: typeof legL?.rotation?.x === 'number' ? legL.rotation.x : null,
        spatialTier: dummy.spatialTier ?? null,
        hasVisualEntity: dummy.visualEntity != null,
        hasKernelRow: this.kernel.entities.getDenseIndex(dummy.handle) >= 0,
        lastVisX: typeof dummy.lastVisX === 'number' ? dummy.lastVisX : null,
        lastVisZ: typeof dummy.lastVisZ === 'number' ? dummy.lastVisZ : null,
        planarSamples: dummy.planarSamples ?? 0,
        lastLeanDt: typeof dummy.lastLeanDt === 'number' ? dummy.lastLeanDt : null,
      });
    }

    return {
      override: this.armPoseOverride,
      packAiBound: this.packAiSurface !== null,
      total: live,
      rows: rows.slice(0, 24),
    };
  }

  /**
   * Provide a fallback resolver for the active player ID.
   * Called when LOCAL_PLAYER_ACTUALIZED has not yet fired (e.g. early frames).
   */
  setLocalPlayerIdResolver(resolver: () => string | null): void {
    this.localPlayerIdResolver = resolver;
  }

  /** Resolve the health-system key for the local player. */
  private resolveLocalPlayerId(): string | null {
    return this.localPlayerId ?? this.localPlayerIdResolver?.() ?? null;
  }

  private resolveLocalDamageTarget(localPlayerEntityId: string | null): string | null {
    const candidates = [this.resolveLocalPlayerId(), localPlayerEntityId];

    for (const candidate of candidates) {
      if (candidate && this.healthSystem?.get(candidate)) {
        return candidate;
      }
    }

    return candidates.find((candidate): candidate is string => typeof candidate === 'string' && candidate.length > 0) ?? null;
  }

  getVisualEntityId(handle: EntityHandle): string | null {
    return this.dummies.get(handle)?.visualEntityId ?? null;
  }

  private getKernelPosition(denseIndex: number, fallbackY = 1): [number, number, number] {
    const readBuffer = this.kernel.positions?.getReadBuffer?.();
    if (!readBuffer) {
      return [0, fallbackY, 0];
    }

    const baseIndex = denseIndex * 3;
    return [
      readBuffer[baseIndex] ?? 0,
      readBuffer[baseIndex + 1] ?? fallbackY,
      readBuffer[baseIndex + 2] ?? 0,
    ];
  }

  /**
   * Spawn a dummy enemy at world position
   */
  spawnDummy(
    x: number,
    y: number,
    z: number,
    enemyType: 'default' | 'flyingMask' = 'default',
    variantId: DummyEnemyVariantId = enemyType === 'flyingMask' ? 'rot-mask' : 'decay-husk',
    sourceSpawnerId?: string,
    level: number = 1,
    leash: { x: number; z: number; radius: number } | null = null,
    packRole?: number,
    scaleMultiplier: number = 1,
  ): EntityHandle | null {
    // LOCAL SPAWNING IS SUPPRESSED � checked HERE, at the single choke point.
    //
    // The gate also lives in `DummyEnemySpawnerEvaluator`, which is where a
    // gameplay-driven spawner decides whether to spawn. That is the wrong place to
    // put it alone: `spawnFlyingMask`, `spawnRandomDummy` and any direct caller
    // bypass the evaluator entirely, so a connected frontier session could grow a
    // SECOND mob population next to the server-authoritative pack � the local one
    // drawn as an articulated zombie, the server's as a box, both lethal, and the
    // player unable to tell which is real.
    //
    // Checked at the entry rather than at each caller because a guard that has to
    // be remembered at every call site is a guard that will be forgotten at one.
    // The evaluator's copy stays: it also suppresses MARKER visibility, which this
    // cannot, and skipping the walk is cheaper than creating and dropping.
    //
    // Singleplayer is unaffected � `setLocalSpawningSuppressed` is only wired in
    // multiplayer, and the predicate answers false there.
    if (this.localSpawningSuppressed?.() === true) {
      return null;
    }

    // Seat the enemy on the ground at its chosen XZ. Spawners sit at
    // `groundY + 0.2` but sample a point on a slope, and `randomPointAround`
    // can land 15m away where the terrain is metres lower, so inheriting the
    // spawner's altitude buried enemies underground (observed at y = -0.29).
    // The terrain query is optional: without it the caller's Y is authoritative.
    const groundY = this.collisionAuthoritySystem?.getTerrainHeightAt?.(x, z);
    const spawnY = typeof groundY === 'number' && Number.isFinite(groundY) ? groundY : y;
    // WATCHDOG: Safety check for kernel readiness
    if (!this.kernelInitialized || !this.kernel.positions || !this.kernel.velocities) {
      console.error('[DummyEnemySystem] Kernel not initialized');
      return null;
    }

    // Create entity in kernel
    const handle = this.kernel.createEntity(x, spawnY, z);
    if (handle === null) {
      console.error('[DummyEnemySystem] Failed to create entity');
      return null;
    }

    const denseIndex = this.kernel.entities.getDenseIndex(handle);
    const variant = getDummyEnemyVariant(variantId);
    const effectiveLevel = clampEnemyLevel(level);
    const levelMaxHealth = Math.round(variant.maxHealth * levelHealthMultiplier(effectiveLevel));
    // Normalised once here so every downstream consumer (render component, mesh
    // scale, ECS collider, physics radius, CAS half-extents) reads the same
    // validated number instead of each re-deriving and re-validating it.
    const visualScale = Number.isFinite(scaleMultiplier) && scaleMultiplier > 0 ? scaleMultiplier : 1;

    // Setup dummy health using the selected tropical horror variant.
    this.kernel.healths.setMaxHealth(denseIndex, levelMaxHealth);
    this.kernel.healths.setHealth(denseIndex, levelMaxHealth);

        const dummy: DummyEnemy = createDummyRecord({
      handle,
      denseIndex,
      position: [x, spawnY, z],
      // baseY is the ground line the idle-bob oscillates around, so it must be
      // the terrain height at THIS enemy's XZ, never the spawner's altitude.
      baseY: spawnY,
      createdAt: engineTime.now(),
      enemyType,
      variantId,
      packRole,
      // The caller's values, and ONLY here. An earlier version of this block
      // also wrote `leash: null` and `sourceSpawnerId: undefined` above, which is
      // a duplicate-key error (TS1117) AND, under `transpileOnly`, would have
      // silently won the last-wins race over the real arguments.
      sourceSpawnerId,
      leash,
      visualScale,
      level: effectiveLevel,
      orbitPhase: enemyType === 'flyingMask' ? engineRandom.next() * Math.PI * 2 : undefined,
      orbitRadius: enemyType === 'flyingMask' ? 3.0 + engineRandom.next() * 1.2 : undefined,
      shootTimer: enemyType === 'flyingMask' ? 0.8 + engineRandom.next() * 0.8 : undefined,
    });

    this.dummies.set(handle, dummy);

    // Per-spawn logging is noisy in a busy zone, so it is dev-only. The
    // `DummyDiag` channel that used to sit here was a temporary repro aid for
    // "zombies stand still" and has served its purpose.
    if (this.devLoggingEnabled) {
      console.log('[DummyEnemySystem] Dummy spawned:', {
        handle,
        position: [x, spawnY, z],
        baseY: spawnY,
        health: levelMaxHealth,
        variantId,
        level: effectiveLevel,
        source: sourceSpawnerId ?? null,
        leash: leash ?? null,
      });
    }

    // Emit event for visualization
    // The payload is ADDITIVE: existing listeners destructure only `handle`
    // and `position` and are unaffected. The extra fields exist so a
    // post-spawn subscriber (Aurelia's elite modifier system) can make a
    // DETERMINISTIC roll without re-reading mutable state � `handle` and
    // `level` together are a stable seed for a given spawn, whereas
    // `createdAt` or the position would drift between replays.
    (gameBus as any).emit('DUMMY_SPAWNED', {
      handle,
      position: [x, spawnY, z],
      enemyType,
      variantId,
      level: effectiveLevel,
      maxHealth: levelMaxHealth,
      sourceSpawnerId: sourceSpawnerId ?? null,
      // Additive, like everything else on this payload. A subscriber that wants
      // to tint, scale or difficulty-scale by role would otherwise have to look
      // the mob up in this system's own census, which is not a public surface.
      // Undefined for a zone spawn, which the pack system reads as SWARMER.
      packRole: dummy.packRole,
      visualScale: dummy.visualScale,
    });

    if (this.entityManager) {
      this.createVisualEntity(dummy, handle, denseIndex);
    }

    return handle;
  }

  spawnFlyingMask(x: number, y: number, z: number, variantId: DummyEnemyVariantId = 'rot-mask'): EntityHandle | null {
    return this.spawnDummy(x, y, z, 'flyingMask', variantId);
  }

  /**
   * Scales a freshly spawned enemy's max health, preserving the current ratio.
   *
   * Exists because `spawnDummy` finalises health BEFORE it emits DUMMY_SPAWNED,
   * so a post-spawn subscriber cannot influence it. An elite champion that
   * looked identical to a trash mob in health would be a visual lie.
   *
   * The ratio is preserved rather than refilling, so calling this on an enemy
   * that has already taken damage does not heal it.
   *
   * @returns the applied multiplier, or 1 when the handle is unknown.
   */
  applyEliteHealthBoost(handle: EntityHandle, multiplier: number): number {
    if (!Number.isFinite(multiplier) || multiplier <= 1) return 1;
    const denseIndex = this.kernel.entities.getDenseIndex(handle);
    if (denseIndex < 0) return 1;
    const currentMax = this.kernel.healths.getMaxHealth(denseIndex);
    if (!(currentMax > 0)) return 1;
    const ratio = this.kernel.healths.getHealth(denseIndex) / currentMax;
    const boosted = Math.round(currentMax * multiplier);
    this.kernel.healths.setMaxHealth(denseIndex, boosted);
    this.kernel.healths.setHealth(denseIndex, Math.max(1, Math.round(boosted * ratio)));
    return multiplier;
  }

  /**
   * Current hp as a fraction of max, or -1 when the entity is unknown.
   *
   * Part of the SUPPORT_SHAMAN heal port. The `-1` sentinel is the load-bearing
   * part: a mob that died between the shaman's grid query and this call must be
   * SKIPPED, and a `0` default would read as "fully dead, heal it up", turning
   * a corpse into a live target for free.
   */
  getEnemyHealthRatio(entityId: string): number {
    const dummy = this.dummyByVisualEntityId.get(entityId);
    if (!dummy || dummy.isDead) return -1;
    return this.getDummyHealthRatio(dummy);
  }

  /**
   * Heals a dummy by its visual entity id, clamped to max.
   *
   * @returns the amount actually applied, so a caller can tell a real heal from
   * a no-op on a full-health target.
   */
  healEnemyByVisualEntityId(entityId: string, amount: number): number {
    if (!Number.isFinite(amount) || amount <= 0) return 0;
    const dummy = this.dummyByVisualEntityId.get(entityId);
    if (!dummy || dummy.isDead) return 0;
    // Resolved live, not from the cache `update` maintains: this port is called
    // from the shaman's grid query, outside the frame loop, and a dense index
    // read stale now belongs to a different entity after any compaction.
    const denseIndex = this.resolveDenseIndex(dummy);
    if (denseIndex < 0) return 0;
    const max = this.kernel.healths.getMaxHealth(denseIndex);
    if (!(max > 0)) return 0;
    const current = this.kernel.healths.getHealth(denseIndex);
    if (current >= max) return 0;
    const applied = Math.min(amount, max - current);
    const healed = current + applied;

    // Routed through the same vitals sync the damage path uses, which writes
    // the kernel record AND the visual `health` component AND the external
    // health-system adapter. Doing only the kernel would heal a mob whose
    // health bar stayed down � a tank that looks untouched and behaves
    // undying, which reads as the heal being broken rather than as a bar bug.
    this.syncDummyVitals(dummy, healed, max);
    this.healthSystem?.syncVitals?.(entityId, { hp: healed, maxHp: max });
    return applied;
  }

  /**
   * Ground height at a world XZ, for the pack system's hover band.
   *
   * Exposed rather than re-implemented on the frontier side: the flier's hover
   * has to agree with the query `spawnDummy` seats mobs with, or a mask hovers a
   * fixed height above a DIFFERENT heightfield than the one its pack is standing
   * on and visibly sinks into or floats over a hill.
   *
   * @returns undefined when no collision authority is bound, so the caller can
   * fall back rather than seat a flier at 0.
   */
  getTerrainHeightAt(x: number, z: number): number | undefined {
    const sampled = this.collisionAuthoritySystem?.getTerrainHeightAt?.(x, z);
    return typeof sampled === 'number' && Number.isFinite(sampled) ? sampled : undefined;
  }

  /**
   * Allocation-free iteration over every living dummy.
   *
   * `getActiveDummies()` materialises and filters an array, which is fine for a
   * debug hook and wrong for anything on the frame path. The health-bar overlay
   * needs to walk every mob every frame, so it walks the map directly instead.
   *
   * @param visit called once per living dummy. The callback MUST NOT retain the
   * dummy: the map is live and the entry can be reclaimed at the end of the
   * sweep the visitor is running inside.
   */
  forEachLivingDummy(visit: (dummy: DummyEnemy) => void): void {
    for (const dummy of this.dummies.values()) {
      if (dummy.isDead) continue;
      visit(dummy);
    }
  }

  /**
   * Live hp as a fraction of max for one dummy.
   *
   * Reads the kernel record rather than the visual `health` component: the kernel
   * is written first and is the authority the damage path uses, so a bar driven
   * from it can never show more health than the mob actually has. Returns 1 for a
   * mob whose record is gone, which draws a full bar rather than an empty one �
   * a mob that is being torn down should not flash a health bar at zero.
   */
  getDummyHealthRatio(dummy: DummyEnemy): number {
    const denseIndex = this.resolveDenseIndex(dummy);
    if (denseIndex < 0) return 1;
    const max = this.kernel.healths.getMaxHealth(denseIndex);
    if (!(max > 0)) return 1;
    return Math.max(0, Math.min(1, this.kernel.healths.getHealth(denseIndex) / max));
  }

  /**
   * The dummy's LIVE dense index, or -1 once its kernel entity is gone.
   *
   * `dummy.denseIndex` is a cache refreshed once per `update`, which is fine for
   * the frame path but wrong for anything called from outside it: the shaman
   * heal port, the health-bar overlay, a post-spawn subscriber. A dense index
   * is not a stable identifier � releasing an entity compacts the array and
   * moves whoever held the last slot, so a cached index is not merely stale but
   * now resolves to a DIFFERENT entity's row.
   */
  private resolveDenseIndex(dummy: DummyEnemy): number {
    const resolved = this.kernel.entities.getDenseIndex(dummy.handle);
    if (resolved >= 0) {
      dummy.denseIndex = resolved;
      return resolved;
    }
    dummy.denseIndex = -1;
    return -1;
  }

  /**
   * Visible body height of a mob, in world units.
   *
   * Typed against the one field it reads rather than against `DummyEnemy`, so
   * the health-bar overlay can ask for a height from a structural target without
   * the frontier layer having to import this system's private enemy record.
   *
   * The bar anchors to this rather than to a constant, so a 4.4 m brute gets its
   * bar above its own head instead of buried in its shoulders � a bar inside the
   * silhouette is worse than no bar, because it reads as damage to the mob rather
   * than as a readout.
   */
  getDummyHeight(target: { visualScale?: number; variantId?: DummyEnemyVariantId }): number {
    // From the VARIANT, not from a constant. The bar anchors above the body the
    // player can actually see, and the renderer builds that body from
    // `variant.geometry.height` � so a constant here put the bar a metre above a
    // 1 m husk and slightly too low on a tall brute. Falls back to the standard
    // 2.04 m body for a target with no variant (hand-built callers, the editor).
    const variant = target.variantId ? getDummyEnemyVariant(target.variantId) : null;
    const bodyHeight = variant
      ? variant.geometry.height * variant.scale.y
      : ENEMY_HALF_HEIGHT * 2;
    return bodyHeight * (target.visualScale ?? 1);
  }

  /**
   * Reverse index from visual entity id to dummy, for the heal port.
   *
   * Maintained at spawn and cleared at destroy rather than being derived from
   * `this.dummies` on demand: a heal pulse resolves up to 12 targets per shaman
   * per pulse, and each one asking "which dummy is this?" must not walk a Map
   * of every living enemy to find out.
   */
  private readonly dummyByVisualEntityId = new Map<string, DummyEnemy>();

  /**
   * Update all dummy entities with Idle-Bob animation.
   * 
   * ZERO-ALLOCATION DATA FLUX: Direct TypedArray manipulation for 500 XOR-diffs per frame.
   * Applies sine-wave Y-offset and Y-velocity to all entities, forcing position/velocity buffer updates.
   * 
   * This is the "data flux" workload: every frame, every entity's position/velocity changes,
   * triggering maximum BITE buffer churn and reconciliation deltas.
   * 
   * Time Complexity: O(N) where N = active dummy count (max 500)
   * Space Complexity: O(1) - no allocations, direct buffer writes
   * 
   * CRITICAL FIX: Sets FULL position (X, Y, Z) not just Y, preserving spawn grid location
   * 
   * @param dt Delta time in seconds
   */
  update(dt: number): void {
    // WATCHDOG GUARD: Safety check before accessing buffers
    if (!this.kernelInitialized || !this.kernel.positions || !this.kernel.velocities) {
      return;
    }

    // Spawner processing must run even when no dummies exist yet, otherwise the
    // first enemy can never be created: the spawner loop lives behind the
    // kernel-buffer work below, which is guarded by a dummies.size === 0 check.
    this.processPrefabSpawners(dt);

// Severed limbs, ticked HERE � above the `dummies.size === 0` guard, not inside the
    // visual synchroniser below.
    //
    // It was here once, then in `visualSync.sync()`, then gone, and it is here again
    // for the same reason it left: a severed limb outlives the mob it came off, and
    // `sync()` sits behind the early return below, so it runs on every frame that
    // HAS a mob and on none that has not. A body that no longer exists does not stop
    // its own arm from falling.
    //
    // It went away because the death path stopped detaching anything, which left
    // nothing to tick. It is back because a HIT takes the limb now, and a living mob
    // with one arm is a state the corpse-timer does not own.
    if (this.kernelInitialized && this.kernel.positions && this.kernel.velocities) {
      updateDismemberments(dt);
    }

    if (this.dummies.size === 0) {
      return;
    }

    if (this.idleBobActive) {
      this.idleBobTime += dt;
    }

    const posBuffer = this.kernel.positions.getWriteBuffer();
    const readBuffer = this.kernel.positions.getReadBuffer(); // Read previous positions to preserve X/Z
    const velBuffer = this.kernel.velocities.getBuffer();

    const waveFreq = this.IDLE_BOB_FREQUENCY;
    const waveAmp = this.IDLE_BOB_AMPLITUDE;
    const phase = this.idleBobTime * Math.PI * 2 * waveFreq;

    const yOffset = this.idleBobActive ? Math.sin(phase) * waveAmp : 0;
    const yVelocity = this.idleBobActive ? Math.cos(phase) * waveAmp * 2 * Math.PI * waveFreq : 0;
    const localPlayer = this.resolveLocalPlayerEntity();
    const localPlayerPosition = localPlayer?.getPosition() ?? null;
    if (this.spatialDormancyEnabled) {
      this.updateSpatialTiers(localPlayerPosition, dt);
    }

    // Build a snapshot of all living dummy positions for separation calculations.
    // All-pairs neighbour list for the built-in separation fallback.
    //
    // Skipped entirely when a pack AI surface is bound: the grid-backed surface
    // replaces the only consumer, and the cost here is quadratic in the mob count.
    //
    // TWO `Float32Array`s, NOT AN ARRAY OF TUPLES. The original pushed one
    // `[x, z]` array per live mob per frame � at 500 mobs that is 500 allocations
    // a second of pure garbage � and then read them back through a destructuring
    // `for (const [ox, oz] of �)`, which allocates an iterator and a two-element
    // binding per step on top. Struct-of-arrays is also the layout the inner loop
    // wants: two linear streams instead of N two-element objects.
    //
    // WHAT IS DELIBERATELY *NOT* FIXED HERE
    // ---------------------------------------
    // The inner loop is still all-pairs, and at 500 mobs it is 250 000 iterations
    // a frame. A spatial hash would make it linear, and this codebase already has
    // a grid-backed implementation to borrow.
    //
    // It is not applied here because the push is SUMMED, and floating-point
    // addition is not associative: `a + b + c` and `a + (b + c)` differ in the
    // last bits. A grid walk visits neighbours in spatial order rather than
    // insertion order, so every mob's accumulated velocity would shift slightly,
    // and frame-exact determinism replay would stop matching. That is a worse
    // failure than a slow frame, and it is the trade the determinism-trace
    // validator exists to protect. It wants its own pass, with a determinism
    // check attached � not a quiet change to a physics summation order.
    this.ensureSeparationCapacity(this.dummies.size);
    let separationCount = 0;
    if (!this.packAiSurface) {
      const sepX = this.separationX;
      const sepZ = this.separationZ;
      for (const d of this.dummies.values()) {
        if (!d.isDead || (d.corpseBlockerTimer ?? 0) > 0) {
          const di = this.kernel.entities.getDenseIndex(d.handle);
          if (di >= 0) {
            const bp = di * 3;
            sepX[separationCount] = readBuffer[bp];
            sepZ[separationCount] = readBuffer[bp + 2];
          } else {
            sepX[separationCount] = d.position[0];
            sepZ[separationCount] = d.position[2];
          }
          separationCount += 1;
        }
      }
    }

    // Batch collision-authority updates (player can't walk through enemies).
    //
    // Reused across frames: `length = 0` keeps the array's backing store, and the
    // entries themselves come from {@link casEntrySlot}. This used to build an
    // entry object plus a `position` and a `halfExtents` literal per mob per
    // frame � three allocations each, unguarded, on the main update loop. At 50
    // mobs that is 9000 objects a second to hand three numbers to a callee that
    // copies all three anyway.
    casEntries.length = 0;

    let updateCount = 0;
    for (const dummy of this.dummies.values()) {
      if (dummy.isDead) {
        this.updateDeathFeedback(dummy, dt, localPlayerPosition);
        continue;
      }

      const denseIndex = this.kernel.entities.getDenseIndex(dummy.handle);
      if (denseIndex < 0) {
        continue;
      }

      dummy.denseIndex = denseIndex;
      const basePos = denseIndex * 3;
      const baseVel = denseIndex * 3;

      // SUPER ARMOUR. This is the only write site for it in the game.
      //
      // `PoiseStorage.setSuperArmor` shipped with a single caller, and that caller
      // was a test. `applyDamagePoise` could already return 'ignored' for an
      // armoured row, but nothing in production ever set the flag, so the branch
      // was unreachable and every mob in the game was interruptible mid-swing.
      // A guard that can never be raised is not a guard.
      //
      // WHY ONE DERIVATION PER FRAME RATHER THAN A SETTER PER TRANSITION
      // -----------------------------------------------------------------
      // The attack and cast cycles below have eight exits between them
      // (wind-up to impact, wind-up to recovery, recovery to idle, both cast
      // exits, the packet-driven cast exit, and the reset on death). A setter
      // placed at each entry is a setter someone eventually forgets at one exit,
      // and the failure is not a crash: the mob keeps its armour forever, can
      // never be staggered again, and the only symptom is a player reporting that
      // a particular enemy is unkillable. Deriving the flag from the phase each
      // frame makes it structurally impossible to be wrong on the frame after an
      // exit, which is the only place the stale version would show.
      //
      // WIND-UP ONLY -- not impact, not recovery. The docblock on
      // `setSuperArmor` is the specification: "the swing it is winding up must not
      // be cancelled by a jab". Armour held through recovery would also cover the
      // window the player earned by surviving the swing, so the punish would be
      // impossible and the telegraph would be pure downside. The telegraph exists
      // so the stagger can be timed for the frame after it.
      //
      // Both cycles, because they are two independent state machines sharing one
      // record. `PoiseTaxonomy` already refuses to let a caster be knocked out of
      // its cast by ordinary damage; without this line the refusal lasted only
      // until the cast actually started, which is the moment it mattered.
      //
      // Written BEFORE the spatial-tier branches, so a parked or reduced mob has a
      // correct flag when it wakes. This also makes dense-slot reuse safe:
      // `setPoise` does not clear `superArmorBuffer`, so a row inherited from a
      // mob that died mid-wind-up would otherwise outlive its tenant. Every live
      // dummy is rewritten here on its first frame back.
      this.kernel.poise.setSuperArmor(
        denseIndex,
        dummy.attackPhase === ATTACK_WIND_UP || dummy.castPhase === CAST_WIND_UP,
      );

      const spatialTier = dummy.spatialTier ?? 'active';
      if (spatialTier === 'dormant') {
        // A parked flier is held at its LAST FLIGHT ALTITUDE, not on the
        // terrain. Seating it at `baseY` is what makes a mask that hovered at
        // 3 m over a hill sink to the ground while it was off-screen and then
        // pop up out of the dirt when it came back into range.
        const parkY = dummy.hoverY !== undefined ? dummy.hoverY : dummy.baseY;
        posBuffer[basePos] = readBuffer[basePos];
        posBuffer[basePos + 1] = parkY;
        posBuffer[basePos + 2] = readBuffer[basePos + 2];
        velBuffer[baseVel] = 0;
        velBuffer[baseVel + 1] = 0;
        velBuffer[baseVel + 2] = 0;
        this.setDummyMeshVisible(dummy, false);
        continue;
      }

      if (spatialTier === 'reduced') {
        // A 'reduced' zone (50-100m) is supposed to be cheaper, not frozen.
        // The previous implementation skipped two frames in three and then
        // applied a sub-metre step scaled by `dt * 2`, which at 60fps resolves
        // to under two centimetres per tick: the enemy was visually a statue
        // and its path was never consulted, so `path` stayed at length 0.
        // Reduced enemies now run the same integration as active ones at a
        // reduced update rate, which keeps the CPU saving without producing
        // the frozen statue the old branch caused.
        dummy.reducedTickAccumulator = (dummy.reducedTickAccumulator ?? 0) + dt;
        if ((dummy.reducedTickAccumulator ?? 0) < DummyEnemySystem.REDUCED_TICK_INTERVAL) {
          // Hold position, but leave the velocity buffer alone. Zeroing it made
          // the entity read as stationary to replication and interpolation,
          // which produced visible micro-stutter even while it did move.
          continue;
        }
        const reducedDt = dummy.reducedTickAccumulator;
        dummy.reducedTickAccumulator = 0;

        // Refresh an A* path on the reduced cadence so the enemy commits to a
        // route across several ticks instead of jittering toward a waypoint
        // that is recomputed before it is ever reached.
        if (localPlayerPosition && this.pathfindingSystem) {
          dummy.pathRefreshTimer = (dummy.pathRefreshTimer ?? 0) - reducedDt;
          if ((dummy.pathRefreshTimer ?? 0) <= 0) {
            dummy.path = this.pathfindingSystem.findPath(
              { x: readBuffer[basePos], y: dummy.baseY, z: readBuffer[basePos + 2] },
              localPlayerPosition,
            );
            dummy.pathIndex = 0;
            dummy.pathRefreshTimer = 0.9 + engineRandom.next() * 0.4;
          }
        }

        const curRX = readBuffer[basePos];
        const curRZ = readBuffer[basePos + 2];
        let targetRX = localPlayerPosition ? localPlayerPosition.x : curRX;
        let targetRZ = localPlayerPosition ? localPlayerPosition.z : curRZ;
        const rPath = dummy.path;
        if (rPath && rPath.length > 0 && (dummy.pathIndex ?? 0) < rPath.length) {
          const wp = rPath[dummy.pathIndex ?? 0];
          if (planarDistance(wp.x - curRX, wp.z - curRZ) < 1.2) {
            dummy.pathIndex = (dummy.pathIndex ?? 0) + 1;
          }
          const safeIdx = Math.min(dummy.pathIndex ?? 0, rPath.length - 1);
          targetRX = rPath[safeIdx].x;
          targetRZ = rPath[safeIdx].z;
        }
        const rToX = targetRX - curRX;
        const rToZ = targetRZ - curRZ;
        const rDist = planarDistance(rToX, rToZ);
        let rVelX = 0;
        let rVelZ = 0;
        if (rDist > 1.2) {
          // Half speed: a reduced enemy should read as a distant, less
          // committed threat, not as a full-speed hunter.
          const rSpd = getDummyEnemyVariant(dummy.variantId).moveSpeed
            * levelSpeedMultiplier(dummy.level) * 0.5;
          rVelX = (rToX / rDist) * rSpd;
          rVelZ = (rToZ / rDist) * rSpd;
          if (this.pathfindingSystem?.isWalkableWorld) {
            const cand = { x: curRX + rVelX * reducedDt, y: dummy.baseY, z: curRZ + rVelZ * reducedDt };
            if (!this.pathfindingSystem.isWalkableWorld(cand)) {
              // Same escape as the active tier: a mob whose own cell is already
              // invalid is not boxed in, it is standing somewhere the grid says
              // does not exist, and stopping there is permanent. See the active
              // tier's blocked-step branch for the full argument.
              const rStandingLegally = this.pathfindingSystem.isWalkableWorld(
                { x: curRX, y: dummy.baseY, z: curRZ },
              );
              // Inside the grid only � see the active tier for why out-of-bounds
              // must not be treated as "trapped and free to move".
              const rInBounds = this.pathfindingSystem.isInBoundsWorld
                ? this.pathfindingSystem.isInBoundsWorld({ x: curRX, y: dummy.baseY, z: curRZ })
                : true;
              if (rStandingLegally || !rInBounds) {
                rVelX = 0;
                rVelZ = 0;
                // Boxed in for real: the route is useless, throw it away.
                // An escaping mob keeps its timer � see the active tier for why
                // zeroing it every frame would cost an A* query per mob per
                // frame, and why a mob that is moving does not need one.
                dummy.pathRefreshTimer = 0;
              }
            }
          }
        }
        const rLeashed = this.applyLeash(dummy, curRX + rVelX * reducedDt, curRZ + rVelZ * reducedDt);
        // Same reasoning as the dormant tier: a flier is held at its flight
        // altitude, not on the terrain, or it visibly drops out of the sky as it
        // crosses from the active band into the reduced one.
        const rParkY = dummy.hoverY !== undefined ? dummy.hoverY : dummy.baseY;
        posBuffer[basePos] = rLeashed.x;
        posBuffer[basePos + 1] = rParkY;
        posBuffer[basePos + 2] = rLeashed.z;
        velBuffer[baseVel] = rLeashed.clamped ? (rLeashed.x - curRX) / (reducedDt || 1) : rVelX;
        velBuffer[baseVel + 1] = 0;
        velBuffer[baseVel + 2] = rLeashed.clamped ? (rLeashed.z - curRZ) / (reducedDt || 1) : rVelZ;
        dummy.position[0] = rLeashed.x;
        dummy.position[1] = rParkY;
        dummy.position[2] = rLeashed.z;
        this.setDummyMeshVisible(dummy, true);
        updateCount++;
        continue;
      }

      this.setDummyMeshVisible(dummy, true);
      if (dummy.enemyType === 'flyingMask') {
        this.updateFlyingMask(dummy, dt, localPlayerPosition, posBuffer, readBuffer, velBuffer, basePos, baseVel, yVelocity);
        // Flying masks still block the player. Scaled with the template
        // multiplier like the ground case: a coven's elite mask is the size the
        // template said it was, and a hitbox that ignored that would let shots
        // pass through the largest thing in the sky.
        if (dummy.visualEntityId) {
          const maskScale = dummy.visualScale ?? 1;
          const maskEntry = casEntrySlot(casEntries.length);
          maskEntry.id = dummy.visualEntityId;
          maskEntry.position.x = dummy.position[0];
          maskEntry.position.y = dummy.position[1];
          maskEntry.position.z = dummy.position[2];
          maskEntry.halfExtents.x = 0.45 * maskScale;
          maskEntry.halfExtents.y = 0.9 * maskScale;
          maskEntry.halfExtents.z = 0.45 * maskScale;
          casEntries.push(maskEntry);
        }
        updateCount++;
        continue;
      }

      const aiController = dummy.visualEntity?.getComponent?.('aiController')?.data as { targetPosition?: { x: number; y: number; z: number } } | undefined;

      // AI-driven movement: use pathfinding when available, otherwise direct
      const curX = readBuffer[basePos];
      const curZ = readBuffer[basePos + 2];
      let moveVelX = 0;
      let moveVelZ = 0;
      let chaseVelX = 0;
      let chaseVelZ = 0;

      if (localPlayerPosition) {
        if (aiController) aiController.targetPosition = { ...localPlayerPosition };
        const variant = getDummyEnemyVariant(dummy.variantId);

        // -- Pack gate ---------------------------------------------------
        // A mob the pack system has classified as milling must NOT run any of
        // the chase below � no A* query, no target, no pursuit. It gets a
        // wander velocity instead, and nothing in this branch is evaluated.
        //
        // This is the branch that turns a fifty-mob zone into a pack instead of
        // a wall. Everything after it is the pre-existing chase behaviour, so
        // an untracked mob (no pack system bound) is completely unaffected.
        const entityId = dummy.visualEntityId;
        if (this.packAiSurface && entityId && this.packAiSurface.resolveWander(entityId, this.packScratch)) {
          moveVelX = this.packScratch.x;
          moveVelZ = this.packScratch.z;
          chaseVelX = moveVelX;
          chaseVelZ = moveVelZ;
          // Fall through to separation and integration, but skip pathfinding
          // entirely: a wanderer must never spend a graph query.
        } else if (this.packAiSurface
          && entityId
          && this.packAiSurface.resolveChase?.(entityId, localPlayerPosition.x, localPlayerPosition.z, this.packScratch)) {
          // Committed. A straight line at full chase speed, no waypoints.
          //
          // This does NOT bypass obstacle handling: the walkability test below
          // still runs on this velocity and falls back to the edge slide, so a
          // charger still cannot walk through a wall. It only skips the graph.
          moveVelX = this.packScratch.x;
          moveVelZ = this.packScratch.z;
          chaseVelX = moveVelX;
          chaseVelZ = moveVelZ;
          // -- Stop & swing -----------------------------------------------
          // Inside the melee reach the charge ENDS. The pack port contributes
          // nothing from here on; only the separation nudge below acts.
          //
          // WHY THE ARRIVAL RAMP ALONE IS NOT ENOUGH.
          // `FRONTIER_PACK.chaseArrivalRadius` already scales the charge down
          // to zero as a mob closes, and that removed the FIRST version of this
          // bug: a mob that sprinted at full speed until it was literally on top
          // of the player and was then held off by separation. But the ramp
          // reaches zero only AT the player � at the melee reach it is still
          // around 70 % of full charge, and there is a floor under it for as
          // long as the mob is not touching the player.
          //
          // The force it has to beat is not small. `captureSeparation` turns
          // the crowd solver's 0.45 m displacement clamp into up to ~2.5 m/s,
          // and that nudge is held constant for every frame between two 10 Hz
          // sweeps. So a mob inside a dense pack still meets a separation that
          // can out-run its remaining charge, and the two balance somewhere
          // BETWEEN the melee reach and the arrival radius: a visible ring of
          // enemies circling just out of the player's reach, unable to swing
          // and � because nothing is ever in reach � impossible to fight.
          //
          // Zeroing the intent here deletes the equilibrium instead of
          // out-tuning it. Inside the reach there is no inward force left for
          // separation to balance against, so the mob is inside reach and
          // swinging. The nudge can still shove it back out; when it does, the
          // charge resumes and walks it in again. That is a limit cycle on the
          // reach boundary rather than a stable ring outside it, which is the
          // difference between "the pack is annoying" and "the pack cannot be
          // killed".
          //
          // `chaseVel` is zeroed too, on purpose. It is the no-separation
          // fallback the walkability test below prefers over the combined
          // step, so leaving it loaded would restore the inward force exactly
          // when the mob is pressed against geometry.
          const reachX = localPlayerPosition.x - curX;
          const reachZ = localPlayerPosition.z - curZ;
          if (reachX * reachX + reachZ * reachZ
            <= DummyEnemySystem.MELEE_REACH * DummyEnemySystem.MELEE_REACH) {
            moveVelX = 0;
            moveVelZ = 0;
            chaseVelX = 0;
            chaseVelZ = 0;
            // Promoted here as well, for the same reason the A* branch below
            // promotes. A committed mob never reaches that branch � the pack
            // port answers first � so before this, ATTACKING was only ever
            // entered by pathfinding chasers, and `countAttacking` read zero
            // while an entire pack was swinging at the player.
            this.packAiSurface?.markAttacking?.(entityId);
          }
        } else {
          // Refresh A* path periodically.
          dummy.pathRefreshTimer = (dummy.pathRefreshTimer ?? 0) - dt;
          if ((dummy.pathRefreshTimer ?? 0) <= 0 && this.pathfindingSystem) {
            dummy.path = this.pathfindingSystem.findPath(
              { x: curX, y: dummy.baseY, z: curZ },
              localPlayerPosition,
            );
            // `path[0]` IS THE CELL THE MOB IS STANDING IN, never a destination.
            //
            // `PathfindingSystem._gridToWorld` returns cell CENTRES, so the first
            // element is up to 1.41 m away on a 2 m grid � it is where the mob
            // roughly is, not where it is going. Starting the index at 0 made
            // that cell the movement target, and the two thresholds below then
            // bracketed each other with a dead band between them: the waypoint
            // only advanced at `< 0.6 m`, and only a target beyond `1.0 m`
            // produced any velocity at all. A mob between 0.6 m and 1.0 m from
            // its own cell centre therefore neither advanced nor moved, which is
            // where every stationary mob lands. It was permanent, not a stutter,
            // because the repath timer reset the index to 0 again every 0.45 s.
            //
            // This is why the whole horde stood in its spawn ring: A* was
            // working, the paths existed, and every mob was faithfully walking to
            // the cell it was already in.
            dummy.pathIndex = dummy.path && dummy.path.length > 1 ? 1 : 0;
            dummy.pathRefreshTimer = 0.45 + engineRandom.next() * 0.15;
          }

          // Choose movement target: next waypoint (if path exists) or direct line.
          let targetX = localPlayerPosition.x;
          let targetZ = localPlayerPosition.z;
          const path = dummy.path;
          if (path && path.length > 0) {
            // Walk the waypoint index forward until it names somewhere the mob
            // has actually got to go. A bounded loop rather than a single
            // `if`, because a repath can hand back several waypoints the mob is
            // already standing on, and one step per frame would re-introduce the
            // same stall one waypoint later.
            let index = Math.min(Math.max(dummy.pathIndex ?? 0, 0), path.length - 1);
            let wp = path[index];
            let wpDist = Math.sqrt((wp.x - curX) ** 2 + (wp.z - curZ) ** 2);
            let advanceGuard = 0;
            while (wpDist < DummyEnemySystem.WAYPOINT_REACH_METERS
              && index < path.length - 1
              && advanceGuard < 8) {
              index += 1;
              wp = path[index];
              wpDist = Math.sqrt((wp.x - curX) ** 2 + (wp.z - curZ) ** 2);
              advanceGuard += 1;
            }
            dummy.pathIndex = index;
            // Only follow a waypoint that is genuinely somewhere to go. A
            // waypoint the mob is already on is not a target, and adopting it as
            // one is what froze the horde � so when the last waypoint is reached,
            // fall through to the player rather than standing on it.
            //
            // Between the two there is no distance band in which the mob declines
            // to advance AND declines to move, which is the entire defect: the
            // old code had one, and it was 0.4 m wide on a 2 m grid.
            if (wpDist > DummyEnemySystem.WAYPOINT_STOP_METERS) {
              targetX = wp.x;
              targetZ = wp.z;
            }
          }

          const toX = targetX - curX;
          const toZ = targetZ - curZ;
          const dist = Math.sqrt(toX * toX + toZ * toZ);
          // The waypoint stop distance, by its own name. It used to be a bare
          // `1.0` with the comment "stop within melee range", which is what it
          // never was � see the contact floor below.
          if (dist > DummyEnemySystem.WAYPOINT_STOP_METERS) {
            const spd = variant.moveSpeed * levelSpeedMultiplier(dummy.level);
            chaseVelX = (toX / dist) * spd;
            chaseVelZ = (toZ / dist) * spd;
            moveVelX = chaseVelX;
            moveVelZ = chaseVelZ;
          }

          // ATTACKING is promoted on the distance to the PLAYER, not to
          // whatever waypoint happened to be active. Promoting on the
          // waypoint distance made a mob 40 m down a corridor "attacking"
          // while its waypoint sat next to it, and left a mob that had walked
          // to the end of its path un-promoted while standing on the player.
          //
          // Moved OUT of the movement branch above, which is what that comment
          // already claimed it did. Nested inside it, a mob that had stopped
          // advancing was by definition never promoted � and stopping is
          // exactly what happens at the contact floor, so the one mob closest
          // enough to swing was the one mob that could not register as
          // attacking.
          const playerDx = localPlayerPosition.x - curX;
          const playerDz = localPlayerPosition.z - curZ;
          const playerDistanceSq = playerDx * playerDx + playerDz * playerDz;
          if (playerDistanceSq
            <= DummyEnemySystem.MELEE_REACH * DummyEnemySystem.MELEE_REACH) {
            this.packAiSurface?.markAttacking?.(entityId ?? '');
          }

          // -- Contact floor ------------------------------------------------
          // The mob's body may not overlap the player's.
          //
          // `1.0` was the only stop distance in this file below the contact
          // floor. A 1x mob contributes a collision half-width of
          // `0.595 * 0.88 = 0.5236 m` and the player a radius of `0.8 m`, so
          // their centres cannot come closer than `1.3236 m` � the player is
          // blocked by the mob, because the mob is registered as a dynamic
          // collider. A chaser that stopped at `1.0 m` therefore drove its own
          // torso 32 cm inside the player and stood there, one-sided: the
          // player could not walk through the mob and the mob could not be
          // kept out of the player. That is the "zombies walk into me" report.
          //
          // The floor is DERIVED, not typed in. `MELEE_REACH` exists precisely
          // so that three decisions which must not disagree share one number;
          // adding a fourth stop distance as a literal is how the disagreement
          // got in. Both radii come from the constants that already define the
          // colliders, so a change to either one moves this floor with it.
          //
          // It is an OVERRIDE rather than a fourth threshold on the branch
          // above, because that branch's distance is measured to a waypoint
          // when a waypoint is active and to the player otherwise. Raising it
          // to the contact floor unconditionally would stall a mob 1.32 m
          // short of its waypoint forever � the waypoint is then further than
          // `WAYPOINT_STOP_METERS`, so it keeps being the target, and it is
          // never reached. Overriding only when the PLAYER is the one being
          // overlapped keeps waypoint following intact.
          //
          // And it pushes OUTWARD. A mob that starts inside the floor �
          // spawned overlapping, shoved in by separation, or left there by an
          // earlier frame � must walk back out. Zeroing the velocity instead
          // would freeze it inside the player permanently, because the chase
          // branch would keep re-asserting itself the moment the mob drifted a
          // centimetre clear.
          const mobHalfWidth = enemyCollisionBox(dummy.visualScale ?? 1).halfWidth;
          const contactFloor = PHYSICS_CONSTANTS.PLAYER_COLLISION_RADIUS + mobHalfWidth;
          if (playerDistanceSq < contactFloor * contactFloor) {
            const playerDistance = Math.sqrt(playerDistanceSq);
            const spd = variant.moveSpeed * levelSpeedMultiplier(dummy.level);
            if (playerDistance > 0.0001) {
              moveVelX = -(playerDx / playerDistance) * spd;
              moveVelZ = -(playerDz / playerDistance) * spd;
              // `chaseVel` is the walkability gate's no-separation fallback.
              // Leaving it pointing at the player while `moveVel` points away
              // makes the two disagree, and the gate prefers `chaseVel` � which
              // is how a mob walks itself back in.
              chaseVelX = moveVelX;
              chaseVelZ = moveVelZ;
            } else {
              // Dead centre: no direction to leave in, and the chase branch
              // cannot be allowed to keep the mob pinned there.
              moveVelX = 0;
              moveVelZ = 0;
              chaseVelX = 0;
              chaseVelZ = 0;
            }
          }
        }
      } else {
        // No player in the world (or none in range): pace around the spawn area
        // instead of standing like a statue. A short, cheap wander beats a full
        // path query per enemy per frame.
        const variant = getDummyEnemyVariant(dummy.variantId);
        dummy.wanderCooldown = (dummy.wanderCooldown ?? 0) - dt;
        const target = dummy.wanderTarget;
        const reachedTarget = !target
          || planarDistance(target.x - curX, target.z - curZ) < 1.6;
        if (reachedTarget && (dummy.wanderCooldown ?? 0) <= 0) {
          // Random point on a ring around the spawn, biased away from the
          // current heading so the enemy actually turns instead of jittering.
          const angle = engineRandom.next() * Math.PI * 2;
          const radius = 3 + engineRandom.next() * 9;
          dummy.wanderTarget = {
            x: dummy.position[0] + Math.cos(angle) * radius,
            z: dummy.position[2] + Math.sin(angle) * radius,
          };
          dummy.wanderCooldown = 1.4 + engineRandom.next() * 2.6;
          dummy.path = [];
        }
        if (dummy.wanderTarget && !reachedTarget) {
          const wx = dummy.wanderTarget.x - curX;
          const wz = dummy.wanderTarget.z - curZ;
          const wDist = planarDistance(wx, wz);
          if (wDist > 0.001) {
            // Wander at a fraction of chase speed so patrolling reads as casual
            // rather than as an enemy hunting with no target.
            const spd = variant.moveSpeed * 0.35;
            moveVelX = (wx / wDist) * spd;
            moveVelZ = (wz / wDist) * spd;
            chaseVelX = moveVelX;
            chaseVelZ = moveVelZ;
          }
        }
      }

      // -- Flinch ---------------------------------------------------------
      // A poise BREAK staggers the mob: it decelerates hard, then recovers over
      // the stagger window. Without it a mob walks through fire at full
      // sprint speed and reads as bulletproof, because the only feedback a
      // player gets is a colour change on a model moving at constant velocity.
      //
      // POSITIONED HERE, between locomotion and separation, deliberately:
      //
      //  - It scales the mob's OWN intent (wander or chase, whether that came
      //    from the pack port or from A* waypoints), so BOTH chase paths are
      //    covered by one hook. Scaling inside the A* branch alone would have
      //    left the pack-port sprint � the path that actually runs in the
      //    frontier � completely unaffected.
      //  - It does NOT scale separation, because separation is added below.
      //    A staggered mob still gets pushed out of an overlap, otherwise a
      //    flinch would let a hit freeze a mob inside a crowd it is standing in.
      //
      // `chaseVel` is scaled too: it is the fallback used when the separated
      // step is blocked, and leaving it at full speed would cancel the flinch
      // exactly when the mob is pressed against geometry.
      // DRIVEN BY `staggerTimer`, NOT `hitFlashTimer`: the flash belongs on every
      // hit, the slowdown only on a poise break. `onEntityHit` is the one place
      // that raises it, from `PoiseStorage.consumeFlinchTier`, so the cost table
      // in `FeelCoordinator` decides whether a click stalls a mob and this block
      // never has to know what a hit cost.
      if (dummy.staggerTimer > 0) {
        // Ramps from FLINCH_SPEED_SCALE at the moment of the break back to 1 as
        // the timer decays, so the stagger eases off instead of snapping back
        // to full speed at a fixed instant.
        const recover = Math.min(1, dummy.staggerTimer / DummyEnemySystem.FLINCH_FLASH_SECONDS);
        const flinchScale = DummyEnemySystem.FLINCH_SPEED_SCALE
          + (1 - DummyEnemySystem.FLINCH_SPEED_SCALE) * recover;
        moveVelX *= flinchScale;
        moveVelZ *= flinchScale;
        chaseVelX *= flinchScale;
        chaseVelZ *= flinchScale;
      }

      // -- Post-swing recoil -----------------------------------------------
      // A mob that has just landed a hit steps back, then closes again.
      //
      // Without this the mob is glued to the player permanently. The mob's own
      // collider (0.524 m half-width) plus the player's radius (0.8 m) mean their
      // centres can never come closer than 1.324 m, and the melee reach is 1.8 m
      // � so "in range" and "in contact" are the same state forever. The mob
      // never creates space, never recovers from the swing, and the player never
      // gets a moment in which stepping away actually buys anything. Every
      // encounter degenerates into a shoving match at contact range.
      //
      // `meleeCooldown` IS the retreat window, not a second timer beside it. It
      // is already set to 1.2 s on a landed swing and already counted down every
      // frame, and a swing is exactly the event that should buy recovery. Adding
      // a parallel timer would be one more piece of state that has to be kept in
      // step with the cooldown for no gain.
      //
      // Deliberately a RECOIL, not a reposition: the mob keeps facing the player
      // (the visual layer's default) and only its translation reverses, so the
      // retreat reads as the follow-through of a swing rather than as the mob
      // wandering off. It also stops at a real distance instead of at the reach
      // boundary, because stopping exactly at `MELEE_REACH` would leave the mob
      // hovering on the threshold where the melee test flips, with no visible gap
      // for the player to read.
      //
      // Placed after the flinch so a hit that lands mid-recoil is not undone, and
      // before separation so the retreating mob is still pushed out of its
      // neighbours and still cannot walk backwards into geometry.
      if (localPlayerPosition && (dummy.meleeCooldown ?? 0) > 0) {
        // From the mob's CURRENT position, not a post-gate one: the walkability
        // gate and the leash have not run yet at this point in the frame, so
        // there is no settled next position to read.
        const ox = curX - localPlayerPosition.x;
        const oz = curZ - localPlayerPosition.z;
        const oDist = planarDistance(ox, oz);
        const exit = DummyEnemySystem.MELEE_REACH * DummyEnemySystem.MELEE_RECOIL_EXIT_SCALE;
        if (oDist > 1e-4 && oDist < exit) {
          const recoilSpeed = getDummyEnemyVariant(dummy.variantId).moveSpeed
            * levelSpeedMultiplier(dummy.level)
            * DummyEnemySystem.MELEE_RECOIL_SPEED_SCALE;
          const inv = 1 / oDist;
          moveVelX = ox * inv * recoilSpeed;
          moveVelZ = oz * inv * recoilSpeed;
          // `chaseVel` too, not just `moveVel`. It is the no-separation fallback
          // the walkability gate falls back to, and leaving it loaded with the
          // INWARD charge would cancel the recoil exactly when the retreating mob
          // is pressed against a wall � which is the one moment the retreat has to
          // work.
          chaseVelX = moveVelX;
          chaseVelZ = moveVelZ;
        }
      }

      // -- Circler archetype -----------------------------------------------
      // Replaces the straight charge with an orbit, once the mob is inside the
      // band. A pack of circlers stops being a queue of bodies trying to occupy
      // one point and becomes a ring around it, which is the shape a player can
      // read and pick a side of.
      //
      // Orbit direction comes from the HANDLE PARITY, not from a random value:
      // deterministic, so two peers fed the same spawns agree, and free, so it
      // costs nothing on the tick. Half the ring goes each way, which is what
      // stops the pack collapsing into a single-file queue along one tangent.
      if (localPlayerPosition && dummy.circler) {
        const cx = localPlayerPosition.x - curX;
        const cz = localPlayerPosition.z - curZ;
        const cDist = planarDistance(cx, cz);
        if (cDist > 1e-4 && cDist < CIRCLER_RADIUS + CIRCLER_BAND) {
          const inv = 1 / cDist;
          // Radial component: push OUT when inside the band, pull IN when beyond
          // it, so the orbit holds a ring instead of spiralling.
          const radialTarget = cDist - CIRCLER_RADIUS;
          const radial = Math.max(-1, Math.min(1, radialTarget / CIRCLER_BAND));
          const dir = (dummy.handle & 1) === 0 ? 1 : -1;
          // Tangent is the radial rotated 90 degrees. Written out rather than
          // rotated by a matrix so the zero-GC rule holds without a scratch.
          const tx = -cz * inv * dir;
          const tz = cx * inv * dir;
          const orbitSpeed = getDummyEnemyVariant(dummy.variantId).moveSpeed
            * levelSpeedMultiplier(dummy.level)
            * CIRCLER_SPEED_SCALE;
          moveVelX = (tx + cx * inv * radial) * orbitSpeed;
          moveVelZ = (tz + cz * inv * radial) * orbitSpeed;
          chaseVelX = moveVelX;
          chaseVelZ = moveVelZ;
        }
      }

      // -- Swing commitment damping -----------------------------------------
      // A mob that has committed to a swing is PLANTED. Without this it keeps
      // charging during its own wind-up, so a player who backsteps the full
      // 420 ms is still run over by the mob that was visibly winding up beside
      // them � the telegraph reads as a lie, and the whiff test below can never
      // pass because the reach closes before the impact frame arrives.
      //
      // Damping rather than a freeze. A hard zero makes the mob stop dead, which
      // in a crowd of fifty reads as a hiccup in the simulation; a heavy scale
      // keeps it leaning into the swing, which is what sells the weight.
      //
      // Applied to BOTH velocity pairs, for the reason the recoil block above
      // gives: `chaseVel` is the no-separation fallback, and leaving it loaded
      // with the inward charge would undo the damping exactly when the mob is
      // pressed against something.
      const swingPhase = dummy.attackPhase ?? ATTACK_IDLE;
      if (swingPhase === ATTACK_WIND_UP || swingPhase === ATTACK_RECOVERY) {
        const scale = swingPhase === ATTACK_WIND_UP ? SWING_WIND_UP_DAMPING : SWING_RECOVERY_DAMPING;
        moveVelX *= scale; moveVelZ *= scale;
        chaseVelX *= scale; chaseVelZ *= scale;
      }

      // -- Slot denial: hold, do not push ----------------------------------
      // A mob that wanted a swing slot and did not get one backs off to the edge
      // of reach for a moment instead of continuing to press into the player.
      //
      // This is the difference between "the pack is taking turns" and "the pack
      // is standing in your face waiting for its turn" � a queue of twenty mobs
      // all at contact range is still a wall, because the space they occupy is
      // the space the player needs to move out of.
      if (localPlayerPosition && (dummy.holdTimer ?? 0) > 0) {
        dummy.holdTimer = Math.max(0, (dummy.holdTimer ?? 0) - dt);
        const hx = curX - localPlayerPosition.x;
        const hz = curZ - localPlayerPosition.z;
        const hDist = planarDistance(hx, hz);
        if (hDist > 1e-4 && hDist < DummyEnemySystem.MELEE_REACH * SWING_HOLD_REACH_SCALE) {
          const inv = 1 / hDist;
          const holdSpeed = getDummyEnemyVariant(dummy.variantId).moveSpeed
            * levelSpeedMultiplier(dummy.level)
            * SWING_HOLD_SPEED_SCALE;
          moveVelX = hx * inv * holdSpeed;
          moveVelZ = hz * inv * holdSpeed;
          chaseVelX = moveVelX;
          chaseVelZ = moveVelZ;
        }
      }

      // -- Separation ----------------------------------------------------
      // Two paths. The pack surface supplies an asymmetric, grid-backed nudge
      // and is O(neighbours-in-cell); the fallback is the original all-pairs
      // loop, kept for every mode that has no pack system bound.
      //
      // The nudge is added to the VELOCITY, never to the position. That ordering
      // is what keeps CollisionAuthoritySystem authoritative: the walkability
      // check and leash below still run on the combined step, so a mob shoved
      // by its neighbours still cannot be pushed into geometry.
      let separationResolved = false;
      if (this.packAiSurface && dummy.visualEntityId) {
        separationResolved = this.packAiSurface.resolveSeparation(
          dummy.visualEntityId,
          curX,
          curZ,
          this.packScratch,
        );
        if (separationResolved) {
          moveVelX += this.packScratch.x;
          moveVelZ += this.packScratch.z;
        }
      }

      if (!separationResolved) {
        // Boid-style separation: push away from nearby dummies to prevent stacking.
        const SEP_RADIUS = 1.62;
        const SEP_STRENGTH = 3.5;

        // SEPARATION IS FADED OUT INSIDE THE MELEE REACH.
        //
        // The numbers make this unavoidable rather than a tuning choice. A 1x mob
        // contributes a collision half-width of 0.524 m and the player a radius of
        // 0.8 m, so the collision resolver will not let their centres come closer
        // than 1.324 m � whatever the mob's own intent says. The melee reach is
        // 1.8 m. That leaves 0.48 m of margin between "physically as close as it
        // can possibly get" and "able to swing", and separation spends it.
        //
        // A mob on the front of the ring is pushed outward by every neighbour
        // behind and beside it, so the ring settles wherever the outward sum
        // balances the inward chase � past the reach. The mob then presses in
        // forever against a collision box it can never pass, while the melee test
        // says it is out of range. From the player's side that is an invisible
        // wall with enemies behind it, and walking up to one is the only way to
        // make it attack.
        //
        // Inside the reach, contact IS the goal and the player's own collider is
        // the boundary that enforces it, so separation has nothing useful to
        // contribute there � it only holds the mob at exactly the one distance
        // where it cannot hit. Faded rather than switched off, so the ring still
        // keeps its shape while it approaches.
        //
        // Outward-only: a mob in reach can only ever be pushed further out, and
        // the neighbours nearest the player are the ones pushing hardest.
        const playerDx = localPlayerPosition ? localPlayerPosition.x - curX : 0;
        const playerDz = localPlayerPosition ? localPlayerPosition.z - curZ : 0;
        const playerDistSq = playerDx * playerDx + playerDz * playerDz;
        const reachSq = DummyEnemySystem.MELEE_REACH * DummyEnemySystem.MELEE_REACH;
        const fadeOuter = DummyEnemySystem.MELEE_REACH * DummyEnemySystem.SEPARATION_FADE_OUTER;
        const fadeBandSq = fadeOuter * fadeOuter;
        let separationScale = 1;
        if (localPlayerPosition && playerDistSq < fadeBandSq) {
          separationScale = Math.max(0, (playerDistSq - reachSq) / (fadeBandSq - reachSq));
        }

        if (separationScale > 0) {
          const sepX = this.separationX;
          const sepZ = this.separationZ;
          // Indexed, not destructured: `for (const [ox, oz] of liveDummyPositions)`
          // allocated an iterator and a two-element binding per step on top of the
          // tuple that had already been allocated when the array was built.
          for (let neighbour = 0; neighbour < separationCount; neighbour += 1) {
            const dx = curX - sepX[neighbour];
            const dz = curZ - sepZ[neighbour];
            const d2 = dx * dx + dz * dz;
            if (d2 > 0.0001 && d2 < SEP_RADIUS * SEP_RADIUS) {
              const d = Math.sqrt(d2);
              const push = (SEP_RADIUS - d) / SEP_RADIUS * SEP_STRENGTH * separationScale;
              moveVelX += (dx / d) * push;
              moveVelZ += (dz / d) * push;
            }
          }
        }
      }

      // -- Terrain re-seat -----------------------------------------------
      // `baseY` is the ground line the bob rides on, sampled once at spawn. A
      // pack mob that wanders across a slope would keep its spawn altitude and
      // visibly sink into rising ground, so it is refreshed on an interval.
      //
      // Gated on the pack surface so this is a frontier-mode behaviour: without
      // it, existing levels keep the single-sample ground line they have always
      // used, and no mode changes as a side effect of a terrain fix.
      if (this.packAiSurface) {
        // An airborne mob's altitude is its own business. Re-seating it to a
        // ground sample is exactly what makes a flier appear to walk through
        // the floor, so it is excluded here rather than corrected downstream.
        const airborne = dummy.visualEntityId
          ? this.packAiSurface.isAirborne?.(dummy.visualEntityId) === true
          : false;
        if (airborne) {
          dummy.terrainSeatTimer = 0;
        } else {
          const timer = (dummy.terrainSeatTimer ?? 0) - dt;
          if (timer <= 0) {
            const groundY = this.collisionAuthoritySystem?.getTerrainHeightAt?.(curX, curZ);
            if (typeof groundY === 'number' && Number.isFinite(groundY)) {
              dummy.baseY = groundY;
            }
            dummy.terrainSeatTimer = DummyEnemySystem.TERRAIN_RESEAT_INTERVAL;
          } else {
            dummy.terrainSeatTimer = timer;
          }
        }
      }

      const nextX = curX + moveVelX * dt;
      const nextY = dummy.baseY + yOffset;
      const nextZ = curZ + moveVelZ * dt;

      // Set only by the walkability gate when it overrides the mob's velocity
      // with zero. The integration tail below reads it so the unstick escape
      // timer survives the frame that armed it, instead of being cleared by the
      // very block that needs it.
      let gateHeldMob = false;

      if (this.pathfindingSystem?.isWalkableWorld) {
        const separatedCandidate = { x: nextX, y: dummy.baseY, z: nextZ };
        if (!this.pathfindingSystem.isWalkableWorld(separatedCandidate)) {
          const chaseOnlyCandidate = { x: curX + chaseVelX * dt, y: dummy.baseY, z: curZ + chaseVelZ * dt };
          if (this.pathfindingSystem.isWalkableWorld(chaseOnlyCandidate)) {
            moveVelX = chaseVelX;
            moveVelZ = chaseVelZ;
          } else {
            // Both the chase step and the separated step are blocked, so the
            // enemy has nowhere to go toward the player. Steer along the
            // obstacle edge instead of standing still forever: pick whichever
            // perpendicular heading is walkable and keep moving that way. Only
            // if both are blocked does the enemy genuinely hold position.
            const variantSpeed = getDummyEnemyVariant(dummy.variantId).moveSpeed
              * levelSpeedMultiplier(dummy.level);
            // THE PROBE LENGTH IS THE WHOLE POINT.
            //
            // It used to be `chaseVel / speed * dt`, which works out to roughly
            // `dt` � about 1.6 cm at 60 fps. A 1.6 cm probe is the same cell as
            // the mob standing in it, so the test answered "is my own cell
            // walkable", which is a question the block below already asks, and
            // the perpendicular escape could essentially never fail. The real
            // question is "can I take my NEXT step this way", so the probe is
            // one frame of travel at the mob's own speed: a mob within one step
            // of a boundary now genuinely gets asked about the cell it would
            // enter.
            const safeDt = dt > 0 && Number.isFinite(dt) ? dt : 1 / 60;
            const reach = Math.max(0.25, variantSpeed * safeDt);
            // Unit heading of the chase intent, falling back to +X when the mob
            // has no chase velocity at all (a wanderer with a null step target).
            let dirX = 1;
            let dirZ = 0;
            if (variantSpeed > 1e-6) {
              dirX = chaseVelX / variantSpeed;
              dirZ = chaseVelZ / variantSpeed;
              const headingLength = planarDistance(dirX, dirZ);
              if (headingLength > 1e-6) {
                dirX /= headingLength;
                dirZ /= headingLength;
              } else {
                dirX = 1;
                dirZ = 0;
              }
            }
            const sideSign = dummy.edgeSlideSign ?? (engineRandom.next() < 0.5 ? -1 : 1);
            const slideA = { x: curX - dirZ * reach * sideSign, y: dummy.baseY, z: curZ + dirX * reach * sideSign };
            const slideB = { x: curX + dirZ * reach * sideSign, y: dummy.baseY, z: curZ - dirX * reach * sideSign };
            const slide = this.pathfindingSystem.isWalkableWorld(slideA) ? slideA
              : this.pathfindingSystem.isWalkableWorld(slideB) ? slideB
                : null;
            if (slide) {
              // KEEP THE MOB'S SPEED ALONG THE SLIDE.
              //
              // The old line was `(slide - cur) / dt`. The slide is built from
              // a `dt`-scaled offset, so that division cancels `dt` and leaves
              // a UNIT vector: a mob with `moveSpeed` 4 slid sideways at
              // 1 m/s, a quarter of its own pace, for as long as it stayed
              // blocked. A ring of those reads as a crowd shuffling in place.
              // Normalising the direction and re-scaling by the real speed is
              // the one line that makes the slide a slide.
              const slideDirX = (slide.x - curX) / reach;
              const slideDirZ = (slide.z - curZ) / reach;
              const slideLength = planarDistance(slideDirX, slideDirZ);
              if (slideLength > 1e-6) {
                const slideScale = variantSpeed / slideLength;
                moveVelX = slideDirX * slideScale;
                moveVelZ = slideDirZ * slideScale;
              }
              dummy.edgeSlideSign = sideSign;
              dummy.stuckTimer = 0;
            } else {
              // Nothing next to this mob is walkable. Before concluding it is
              // boxed in, ask whether IT is standing somewhere legal � because if
              // it is not, "every candidate is blocked" is not a wall around it
              // but a statement that its own cell does not exist, and freezing
              // there is permanent and absolute.
              //
              // The nav grid blocks a cell when the terrain steps more than
              // 0.9 m across a 2 m cell, and a blocked terrain SAMPLE expands to
              // a whole 2x2 block � so a mob that walks a few metres up a ramp
              // can end up standing inside a region the grid has declared
              // un navigable. From there every candidate is blocked, the
              // perpendicular slides are blocked too, and the mob is stuck for
              // the rest of the session: it does not jitter, it does not slide,
              // it simply never moves again, and it never even reaches the leash
              // check because the freeze short-circuits upstream of it.
              //
              // A mob whose own cell IS walkable, on the other hand, is really
              // boxed in by geometry. Freezing it is correct � the player has to
              // come to it � and letting it drift would walk it through walls.
              const standingLegally = this.pathfindingSystem.isWalkableWorld(
                { x: curX, y: dummy.baseY, z: curZ },
              );
              // The escape is only for a mob standing on a cell the grid has
              // CLOSED, not for one standing outside the grid entirely. Both
              // report `isWalkableWorld === false`, but they need opposite
              // answers: a closed cell means "walk out of it", whereas outside
              // the grid there is no navigation data at all, and unfreezing the
              // mob there would let it move with no geometry test whatsoever �
              // bounded only by its leash and the collider.
              //
              // That case is reachable rather than theoretical: a district leash
              // is up to 160 m and the grid is a fixed rectangle around the
              // origin, so a leashed mob at the far side of a district near the
              // world edge can stand past the last cell. See
              // `PathfindingSystem.isInBoundsWorld`.
              const inBounds = this.pathfindingSystem.isInBoundsWorld
                ? this.pathfindingSystem.isInBoundsWorld({ x: curX, y: dummy.baseY, z: curZ })
                : true;
              // A genuinely boxed-in mob still gets a bounded escape. The verdict
              // is a judgement about the GRID, and the grid is derived state
              // that a level change can invalidate under a standing mob � so
              // treating it as permanent converts one stale cell into a session
              // long soft-lock. After the timeout the mob walks out on its own
              // steering, exactly as the invalid-cell case does, and the gate
              // resumes the moment it is somewhere legal again.
              const stuck = (dummy.stuckTimer ?? 0) + safeDt;
              dummy.stuckTimer = stuck;
              if ((standingLegally || !inBounds) && stuck < DummyEnemySystem.UNSTICK_ESCAPE_SECONDS) {
                moveVelX = 0;
                moveVelZ = 0;
                gateHeldMob = true;
                // Genuinely boxed in, so the route it is holding is useless and
                // is thrown away.
                dummy.pathRefreshTimer = 0;
              } else {
                dummy.stuckTimer = 0;
              }
              // Otherwise `moveVel` keeps whatever separation and steering
              // produced, ignoring the gate for as long as it is needed. The mob
              // walks out of the invalid region on its own within a few frames,
              // and the gate resumes the moment it is somewhere legal again.
              //
              // `pathRefreshTimer` is deliberately NOT reset in this branch. The
              // escaping mob is moving, so its route is not what is guiding it �
              // and zeroing the timer here would issue an A* query EVERY frame
              // for EVERY escaping mob. A frozen mob was free; the fix must not
              // quietly trade a visible stall for a graph query per mob per
              // frame, which is a much more expensive way to hide the same
              // symptom.
            }
          }
        }
      }

      const resolvedNextX = curX + moveVelX * dt;
      const resolvedNextZ = curZ + moveVelZ * dt;

      const leashed = this.applyLeash(dummy, resolvedNextX, resolvedNextZ);
      const clampedNextX = leashed.x;
      const clampedNextZ = leashed.z;

      posBuffer[basePos] = clampedNextX;
      posBuffer[basePos + 1] = nextY;
      posBuffer[basePos + 2] = clampedNextZ;

      // Recompute velocity from the clamped delta. Reporting the *requested*
      // velocity while writing a clamped position desynchronises the entity
      // from its physics body, which is what made separated enemies jitter
      // against a wall.
      velBuffer[baseVel] = leashed.clamped ? (clampedNextX - curX) / (dt || 1) : moveVelX;
      velBuffer[baseVel + 1] = yVelocity;
      velBuffer[baseVel + 2] = leashed.clamped ? (clampedNextZ - curZ) / (dt || 1) : moveVelZ;

      dummy.position[0] = clampedNextX;
      dummy.position[1] = nextY;
      dummy.position[2] = clampedNextZ;
      dummy.hitFlashTimer = Math.max(0, dummy.hitFlashTimer - dt);
      dummy.staggerTimer = Math.max(0, dummy.staggerTimer - dt);
      dummy.meleeCooldown = Math.max(0, (dummy.meleeCooldown ?? 0) - dt);
      // The walkability gate is not holding this mob, so the unstick escape timer
      // restarts. It is cleared here rather than in each of the gate's own exits
      // so that every way out of the gate � the plain step, the chase-only
      // fallback, the edge slide, the no-gate-at-all case, the pack port � resets
      // it, and the timer can therefore only accumulate across consecutive frames
      // the gate genuinely refused.
      if (!gateHeldMob) {
        dummy.stuckTimer = 0;
      }

      // Register as a solid obstacle so the player can't walk through this dummy.
      if (dummy.visualEntityId) {
        const box = enemyCollisionBox(dummy.visualScale ?? 1);
        // The CAS treats `position` as the box CENTRE, so the body centre is
        // computed explicitly. The previous call passed the FEET and a symmetric
        // 1.53 half-extent, which buried half the box under the floor � harmless
        // for one mob, and the reason a scaled-up brute ended up with 3.4 m of
        // invisible solid below the ground.
        const casEntry = casEntrySlot(casEntries.length);
        casEntry.id = dummy.visualEntityId;
        casEntry.position.x = clampedNextX;
        casEntry.position.y = nextY + box.halfHeight;
        casEntry.position.z = clampedNextZ;
        casEntry.halfExtents.x = box.halfWidth;
        casEntry.halfExtents.y = box.halfHeight;
        casEntry.halfExtents.z = box.halfWidth;
        casEntries.push(casEntry);
        // Keep physics body in sync so projectile overlap checks find this enemy.
        const physBody = this.physicsSystem?.getBody(dummy.visualEntityId);
        if (physBody) {
          // Torso height, scaled with the silhouette: 0.38 belonged to a 1.19 m
          // body, and a projectile aimed at the chest would now pass under the
          // 2.0 m mob's arms.
          const height = box.halfHeight * 2;
          physBody.position = { x: clampedNextX, y: nextY + height * TORSO_HEIGHT_FRACTION, z: clampedNextZ };
        }
      }

      // -- Melee: the swing cycle ---------------------------------------
      //
      // Replaces the old `meleeCooldown === 0` gate, which applied the hit on
      // the frame the mob entered range. Every mob in reach landed on the same
      // frame and the player had no window to answer any of them.
      if (localPlayerPosition) {
        this.advanceSwing(dummy, dt, clampedNextX, clampedNextZ, localPlayerPosition);
      }

      // -- Ranged fire ---------------------------------------------------
      // Deliberately AFTER integration, so the shot leaves from where the mob
      // actually ended up this frame rather than from where it started.
      //
      // The rate is owned by the pack system, which latches the intent on its
      // 10 Hz sweep and lets this consume it. The alternative � a cooldown
      // checked here � would be evaluated once per RENDERED frame and turn a
      // 1.6 s spitter into a 60-round-per-second minigun.
      //
      // `resolveRangedFire` returns false for every non-ranged mob, so a pack of
      // husks pays one property read per mob per frame and nothing else.
      if (localPlayerPosition && dummy.visualEntityId
        && this.packAiSurface?.resolveRangedFire?.(dummy.visualEntityId, this.rangedScratch)) {
        this.fireRangedShot(
          dummy,
          this.rangedScratch.x,
          dummy.baseY + this.rangedScratch.y,
          this.rangedScratch.z,
        );
      }

      // -- Ability cast: the visible wind-up and the GAS payload ----------
      // SECOND of the three layers, and the one that owns the TIMING. The pack
      // system decided above whether this mob may cast; this runs the 0.55 s
      // telegraph frame-accurately and fires the payload on the impact frame.
      //
      // Deliberately AFTER integration for the same reason the ranged shot is:
      // the shard leaves from where the mob actually ended up, not from where
      // it was when the sweep ran. Deliberately AFTER the swing, and
      // independent of it, because a cast and a melee swing are separate cycles
      // that may both be in flight on the same mob.
      this.advanceAbilityCast(dummy, dt, clampedNextX, clampedNextZ);

      updateCount++;
    }

    // Publish position changes for BITE recording
    this.advanceSwingCounters();
    this.kernel.positions.publish();

    // Flush solid-collision entries so the player can't walk through enemies.
    if (this.collisionAuthoritySystem && casEntries.length > 0) {
      this.collisionAuthoritySystem.batchUpsertDynamicColliders(casEntries);
    }

    this.updateProjectileEffects(dt);

    // Status sampling is dev-only for the same reason as spawn logging: in a
    // busy zone this fires roughly once a second and was drowning the console.
    if (this.devLoggingEnabled && engineRandom.next() < 0.016 && updateCount > 0) {
      console.log(`[DummyEnemySystem] Updated ${updateCount}/${this.dummies.size} dummies with idle-bob (offset: ${yOffset.toFixed(3)})`);
    }

    // Presentation only: ECS transform, Three.js mesh, physics body, and the
    // procedural arm cycle. Lives in a collaborator because it is roughly 90
    // lines that have nothing to do with simulating movement.
    this.visualSync.sync(this.dummies.values(), localPlayerPosition);

    this.flushPendingKernelCleanupHandles();
  }

  /**
   * Refresh each mob's spatial tier � `active` / `reduced` / `dormant` � from
   * its distance to the player.
   *
   * THROTTLED, AND THE ACCUMULATOR IS FED WITH `dt`
   * --------------------------------------------
   * This used to read `this.spatialUpdateAccumulator += 0.25`, adding a
   * **constant** rather than the frame delta. The interval it guards against is
   * also `0.25`, so `0.25 < 0.25` is false and the early return **never fired**:
   * a method documented and intended as a 4 Hz refresh ran at 60 Hz, walking the
   * whole `dummies` Map and doing three typed-array reads per mob, every frame,
   * in every mode with dormancy on.
   *
   * The bug was invisible because the function is correct when it runs � it is
   * the frequency that was wrong, and a correct answer arriving 15� too often
   * looks exactly like a system that is simply working hard.
   *
   * @param dt the frame delta in seconds. Feeds the throttle.
   */
  private updateSpatialTiers(
    localPlayerPosition: { x: number; y: number; z: number } | null,
    dt: number,
  ): void {
    this.spatialUpdateAccumulator += dt;
    if (this.spatialUpdateAccumulator < DummyEnemySystem.SPATIAL_REFRESH_INTERVAL) return;
    // Subtract rather than zero, so a long frame does not shift every subsequent
    // refresh by its own duration � the drift accumulates otherwise and the
    // refresh rate slowly diverges from the configured interval.
    this.spatialUpdateAccumulator -= DummyEnemySystem.SPATIAL_REFRESH_INTERVAL;
    const readBuffer = this.kernel.positions.getReadBuffer();
    for (const dummy of this.dummies.values()) {
      const denseIndex = this.kernel.entities.getDenseIndex(dummy.handle);
      if (denseIndex < 0 || !localPlayerPosition) {
        dummy.spatialTier = 'active';
        continue;
      }
      const base = denseIndex * 3;
      const dx = readBuffer[base] - localPlayerPosition.x;
      const dz = readBuffer[base + 2] - localPlayerPosition.z;
      const distanceSquared = dx * dx + dz * dz;
      dummy.spatialDistanceSquared = distanceSquared;
      // The dormant cut is the DIAMETER of the district this mob is leashed
      // to, not a flat 100m. Aurelia's districts are 110-160m across, so a
      // mob standing in the middle of its own district was being hidden and
      // frozen whenever the player was on the far side of it � and it kept
      // counting against the district's population cap, which is what made a
      // district look empty while being full.
      //
      // A leashed mob and a player inside the same leash are at most `radius`
      // apart, so it cannot go dormant while the player is in its district, in
      // a 160m district exactly as in a 12m one. A mob with no leash (a
      // hand-placed spawn outside any zone) keeps the original 100m.
      const nextTier = resolveZoneTier(
        distanceSquared,
        this.spatialDormancyEnabled,
        resolveDormantDistanceSquared(dummy.leash?.radius ?? 0),
      );
      if (dummy.spatialTier !== nextTier) {
        dummy.spatialTier = nextTier;
        dummy.reducedTickAccumulator = 0;
        dummy.pathRefreshTimer = 0;
        dummy.path = [];
        this.setDummyMeshVisible(dummy, nextTier !== 'dormant');
      }
    }
  }

  private setDummyMeshVisible(dummy: DummyEnemy, visible: boolean): void {
    const mesh = dummy.visualEntityId
      ? this.runtime?.getEntityRenderer()?.getMeshForEntity(dummy.visualEntityId)
      : null;
    if (mesh) {
      mesh.visible = visible;
      mesh.userData.forceHidden = !visible;
    }
  }

  /**
   * Binds the pack AI surface. Pass null to fall back to the built-in
   * all-pairs separation, which is what a non-frontier mode wants.
   */
  setPackAiSurface(surface: DummyPackAiSurface | null): void {
    this.packAiSurface = surface;
  }

  getPackAiSurface(): DummyPackAiSurface | null {
    return this.packAiSurface;
  }

  /**
   * Alive/dead census, for the debug panel and the F12 status hook.
   *
   * A dedicated accessor rather than two filters over `getActiveDummies()`:
   * that method materialises an array, and the status hook is polled often
   * enough that an allocation per poll would show up in a heap snapshot as
   * exactly the kind of noise it is meant to explain.
   */
  getDummyCounts(): { alive: number; dead: number } {
    let alive = 0;
    let dead = 0;
    for (const dummy of this.dummies.values()) {
      if (dummy.isDead) dead += 1;
      else alive += 1;
    }
    return { alive, dead };
  }

  /**
   * Force-hides every prefab spawner / spawn-point / nav-mesh marker mesh.
   *
   * WHY THIS EXISTS INSTEAD OF `applyMarkerVisibility`
   * ------------------------------------------------
   * `applyMarkerVisibility` is the correct mechanism but it is conditional in
   * two ways that both fail closed here:
   *
   *   - it only acts when `isEngineInPlayMode()` is true, and
   *   - it returns early when the runtime has no state-manager instance.
   *
   * The marker pass runs from `processPrefabSpawners`, which is itself skipped
   * whenever there is no local player, so the beacons were still on screen the
   * moment a frontier world loaded. This writes `mesh.visible` and the
   * `userData.forceHidden` flag directly � the same two properties
   * `setDummyMeshVisible` uses � so it does not depend on play mode, on the
   * state manager, or on the entity-manager walk order.
   *
   * The marker set matches the evaluator's own criterion exactly: an entity
   * carrying `enemySpawnPoint`, `enemySpawner` or `navMeshInit`.
   *
   * @returns how many marker meshes were hidden, for the caller's diagnostics.
   */
  hideAllSpawnerMarkers(): number {
    const entities = this.entityManager?.getEntities?.();
    if (!entities) return 0;
    const renderer = this.runtime?.getEntityRenderer?.();
    let hidden = 0;

    for (const raw of entities as readonly unknown[]) {
      const entity = raw as {
        id?: unknown;
        getComponent?: (name: string) => unknown;
      };
      const entityId = typeof entity?.id === 'string' ? entity.id : null;
      if (!entityId) continue;

      const isMarker =
        entity.getComponent?.('enemySpawnPoint') !== undefined
        || entity.getComponent?.('enemySpawner') !== undefined
        || entity.getComponent?.('navMeshInit') !== undefined;
      if (!isMarker) continue;

      const mesh = renderer?.getMeshForEntity?.(entityId);
      if (mesh) {
        mesh.visible = false;
        mesh.userData.forceHidden = true;
        hidden += 1;
      }
      // Record the intent too, so the evaluator's own pass does not re-show the
      // marker on its next frame from a stale bookkeeping entry.
      this.markerVisibilityByEntityId.set(entityId, true);
    }
    return hidden;
  }

  /**
   * Removes every living dummy spawned from a source, immediately and silently.
   *
   * DELIBERATELY NOT `killDummy`
   * ---------------------------
   * `killDummy` emits `DUMMY_ENEMY_KILLED`, which the frontier director listens
   * to for loot rolls and Thief infamy. Despawning a fifty-mob pack on a zone
   * change through that path would award fifty sets of loot and fifty infamy
   * for enemies the player never fought. This path tears the same resources
   * down and emits nothing.
   *
   * Released per dummy: the collision collider, the physics body, the health
   * component, the ECS visual entity, the `this.dummies` entry, and the kernel
   * entity (deferred to the existing cleanup flush, which runs at the end of
   * every update).
   *
   * @returns how many dummies were removed.
   */
  despawnDummiesBySource(sourceSpawnerId: string): number {
    let removed = 0;

    for (const dummy of this.dummies.values()) {
      if (dummy.sourceSpawnerId !== sourceSpawnerId || dummy.isDead) continue;
      dummy.isDead = true;
      dummy.pendingCleanup = true;
      this.dummies.delete(dummy.handle);

      const visualId = dummy.visualEntityId;
      if (visualId) {
        this.collisionAuthoritySystem?.removeDynamicCollider(visualId);
        this.physicsSystem?.removeBody(visualId);
        this.healthSystem?.unregister?.(visualId);
        const mesh = this.runtime?.getEntityRenderer?.()?.getMeshForEntity(visualId);
        // The mesh is removed rather than merely hidden: a despawned mob has no
        // entity behind it, so a hidden-but-present mesh would leak one
        // Three.js object per mob per zone change.
        mesh?.parent?.remove(mesh);
        this.markerVisibilityByEntityId.delete(visualId);
        // The heal port's reverse index MUST be cleared here. A stale entry
        // would let a shaman's next aura pulse resolve to a destroyed dummy,
        // read a dead entity's health record, and resurrect a mob that the zone
        // change just removed.
        this.dummyByVisualEntityId.delete(visualId);
        this.entityManager?.destroyEntity?.(visualId);
      }

      this.pendingKernelCleanupHandles.push(dummy.handle);
      removed += 1;
    }

    return removed;
  }

  /** Narrowed nav-mesh rebuild for the spawner's one-shot init hook. */
  private rebuildNavMeshForSpawner(): void {
    const rebuild = (this.pathfindingSystem as { rebuildNavMesh?: () => void } | null)?.rebuildNavMesh;
    if (typeof rebuild === 'function') rebuild.call(this.pathfindingSystem);
  }

  /**
   * The entity carrying `localPlayer`, or null.
   *
   * FOUR CALL SITES, ONE LOOKUP, AND IT USED TO ALLOCATE TWICE A FRAME
   * ---------------------------------------------------------------
   * The expression this replaces appeared verbatim four times:
   *
   *     this.resolveEntityManager()?.getEntities()
   *       .find((entity) => entity.hasComponent('localPlayer'))
   *
   * `getEntities()` is `Array.from(this.activeEntities.values())` � it
   * materialises an array of **every live entity**. One of these ran from
   * `update()` itself and a second from `processPrefabSpawners`, which `update()`
   * calls *above* the `dummies.size === 0` early return. So an **empty world**
   * still paid for two full entity arrays and two `find` closures every frame, at
   * 60 Hz, to find a player who is usually one entity among hundreds.
   *
   * `EntityManager.findActiveByComponent` walks the map directly and stops at the
   * first match, allocating nothing, and preserves iteration order so it returns
   * the same entity the old expression did.
   *
   * The fallback is not ceremony: `DummyEnemyEntityManagerLike` is structural, so
   * a test double or editor shim may not implement the fast path. An absent
   * implementation is then a slowdown, never a break.
   */
  private resolveLocalPlayerEntity(): {
    id: string;
    hasComponent(name: string): boolean;
    getPosition(): { x: number; y: number; z: number };
  } | null {
    const manager = this.resolveEntityManager();
    if (!manager) {
      return null;
    }
    const fast = manager.findActiveByComponent;
    if (typeof fast === 'function') {
      return fast.call(manager, 'localPlayer');
    }
    return manager.getEntities().find((entity: any) => entity.hasComponent('localPlayer')) ?? null;
  }

  private processPrefabSpawners(dt: number): void {
    const entities = this.entityManager?.getEntities?.();
    if (!entities) {
      return;
    }

    const localPlayer = this.resolveLocalPlayerEntity();
    const localPlayerPosition = localPlayer?.getPosition() ?? null;
    // Without a local player there is nothing to spawn AROUND and no way to
    // zone by distance. resolveZoneTier() maps a null distance to 'active',
    // so every spawner in the scene would run at full rate. That is what made
    // editor scene spawners keep producing enemies with a ratcheting count.
    // Zone-based spawning is meaningless without an anchor, so skip it.
    if (!localPlayerPosition) {
      return;
    }

    this.spawnerEvaluator.update(dt, entities as readonly unknown[], localPlayerPosition);
  }

  /**
   * Keep an enemy inside the zone that spawned it.
   *
   * A zone is a district, not a spawning pool: enemies should populate an area
   * the player can walk through, not drain out of it and leave the zone empty
   * behind them. A hard radius does that cheaply and with no nav-mesh cost.
   *
   /**
   * Clamp `nextX`/`nextZ` into the mob's leash circle.
   *
   * Returns {@link leashResultScratch}, shared across calls � read `x`, `z` and
   * `clamped` before calling again. See that declaration for why.
   *
   * A pure clamp is not enough on its own. An enemy pinned against the boundary
   * while chasing a player standing on the far side would grind against the
   * edge forever, so a clamped move also cancels the path, which makes the next
   * tick fall back to wander and turn the enemy back inward.
   */
  private applyLeash(dummy: DummyEnemy, nextX: number, nextZ: number): { x: number; z: number; clamped: boolean } {
    const leash = dummy.leash;
    if (!leash || leash.radius <= 0) {
      leashResultScratch.x = nextX;
      leashResultScratch.z = nextZ;
      leashResultScratch.clamped = false;
      return leashResultScratch;
    }

    const dx = nextX - leash.x;
    const dz = nextZ - leash.z;
    const distanceSq = dx * dx + dz * dz;
    const radius = leash.radius;
    if (distanceSq <= radius * radius) {
      leashResultScratch.x = nextX;
      leashResultScratch.z = nextZ;
      leashResultScratch.clamped = false;
      return leashResultScratch;
    }

    const distance = Math.sqrt(distanceSq);
    // Place the enemy exactly on the boundary, facing inward.
    const scale = radius / distance;
    dummy.path = [];
    dummy.pathIndex = 0;
    // Re-path soon so the next tick re-evaluates against the player rather
    // than resuming the aborted route.
    dummy.pathRefreshTimer = 0;
    leashResultScratch.x = leash.x + dx * scale;
    leashResultScratch.z = leash.z + dz * scale;
    leashResultScratch.clamped = true;
    return leashResultScratch;
  }

  private countAliveFromSource(sourceSpawnerId: string): number {
    let count = 0;
    for (const dummy of this.dummies.values()) {
      if (!dummy.isDead && dummy.sourceSpawnerId === sourceSpawnerId) {
        count += 1;
      }
    }
    return count;
  }

  private applyMarkerVisibility(entity: any, entityId: string, hideInPlay: boolean): void {
    const shouldBeInvisible = hideInPlay && (this.runtime?.isEngineInPlayMode?.() ?? false);
    const previous = this.markerVisibilityByEntityId.get(entityId);
    if (previous === shouldBeInvisible) {
      return;
    }

    const stateManager = this.runtime?.getStateManagerInstance?.();
    if (!stateManager) {
      return;
    }

    try {
      setInvisible(entity as any, stateManager as any, shouldBeInvisible);
      this.markerVisibilityByEntityId.set(entityId, shouldBeInvisible);
    } catch {
      // Marker visibility is optional; ignore failures.
    }
  }

  /**
   * Enable/disable Idle-Bob animation
   */
  setIdleBobActive(active: boolean): void {
    this.idleBobActive = active;
    if (!active) {
      this.idleBobTime = 0;
    }
  }

  /**
   * Check if Idle-Bob is active
   */
  isIdleBobActive(): boolean {
    return this.idleBobActive;
  }

  /**
   * Called when entity takes damage
   */
  private onEntityTookDamage(payload: any): void {
    const { entityHandle, newHealth } = payload;

    const dummy = this.dummies.get(entityHandle);
    if (!dummy) return; // Not a dummy

    const denseIndex = this.kernel.entities.getDenseIndex(entityHandle);
    const maxHealth = denseIndex >= 0 ? this.kernel.healths.getMaxHealth(denseIndex) : 50;
    this.syncDummyVitals(dummy, Math.max(0, Number(newHealth) || 0), maxHealth);

    // Check if dead
    if (newHealth <= 0) {
      this.killDummy(entityHandle);
    }
  }

  private onHealthChanged(payload: any): void {
    const targetId = typeof payload?.entityId === 'string' ? payload.entityId : null;
    if (!targetId) {
      return;
    }

    const dummy = this.findDummyByVisualEntityId(targetId);
    if (!dummy) {
      return;
    }

    const hp = Math.max(0, Number(payload.hp) || 0);
    const maxHp = Math.max(1, Number(payload.maxHp) || 50);
    this.syncDummyVitals(dummy, hp, maxHp);

    if (hp <= 0) {
      this.killDummy(dummy.handle);
    }
  }

  /**
   * A hit landed. Flash the mob, and take the limb the shot actually found.
   *
   * THIS IS THE CALL THAT USED NOT EXIST. The body detaches nothing in the death
   * path � a corpse leaves whole, flies, and fades � so this is the only place in
   * the codebase where a part leaves a living mob, and it is the whole feature.
   *
   * `payload.position` used to be read and thrown away. It is the impact point in
   * world space, and `resolveLimbAtHit` turns it into a limb id by asking each
   * tagged mesh whether the point is inside its own bounds. Nothing here knows what
   * a leg is; the art owns that, and the geometry owns the bounds.
   *
   * WHY A MISS IS SILENT
   * --------------------
   * A shot into the chest resolves to nothing, because the torso, the waist and the
   * yoke carry no limb id. That is the correct answer and it is left alone: inventing
   * a "the nearest limb" would take a random arm off a mob that was shot in the
   * sternum, which is worse than a mob with all its parts and no feedback that its
   * chest is not a weak point.
   *
   * WHY A PELLET CANNOT REPEAT THE CUT
   * ----------------------------------
   * `fireHitscan` runs once per pellet, and a scatter gun has nine of them, so this
   * runs up to nine times for one trigger pull. That is harmless, and not by
   * accident: `dismemberLimb` skips meshes that are already invisible, and taking a
   * limb sets them invisible. So the first pellet to find the left arm removes it and
   * pellets two through nine find nothing left to remove. The pool is 32 parts and a
   * limb is five meshes, so a full horde engagement is nowhere near exhausting it.
   *
   * That is also why a second hit on the same limb does nothing rather than growing
   * a second arm: an arm has one shoulder.
   */
  private onEntityHit(payload: any): void {
    const targetId = typeof payload?.targetId === 'string' ? payload.targetId : null;
    if (!targetId) {
      return;
    }

    const dummy = this.findDummyByVisualEntityId(targetId);
    if (!dummy || dummy.isDead) {
      return;
    }

    // A LETHAL BLOW MUST NOT TAKE A LIMB WITH IT.
    //
    // The design is that "the body detaches nothing in the death path � a corpse
    // leaves whole, flies, and fades" (see this method's header). The killing shot,
    // though, arrives through this same handler, and it very often hits the head. So
    // the head came off a living mob, and one frame later the corpse flew away
    // whole � leaving a severed head lying where the mob had been standing, which is
    // what the player reported and, reasonably, did not want.
    //
    // Reading `dummy.isDead` is not enough, because that flag is set by
    // `killDummy`, which is reached from `ENTITY_TOOK_DAMAGE` / `healthChanged`. Those
    // are different bus events from `ENTITY_HIT`, and for the horde's kernel-owned
    // mobs the damage never goes through the path that emits them � so on the killing
    // shot `isDead` is still false and the guard above waves the detaching hand
    // straight through.
    //
    // Hence the kernel read. It asks the question that actually matters � "is this
    // mob's health already spent?" � and health is written by every damage route
    // before the hit that caused it is announced, so it is true for the hitscan path,
    // the projectile path and the ability path alike. Deliberately NOT cached on the
    // dummy: a stale copy of "alive" is the bug being fixed here.
    //
    // Both checks, because they cover opposite orderings: `isDead` for a mob already
    // through `killDummy`, the health read for one whose kernel value has gone but
    // whose death has not been processed yet.
    const denseIndex = this.kernel.entities.getDenseIndex(dummy.handle);
    if (denseIndex >= 0 && this.kernel.healths.getHealth(denseIndex) <= 0) {
      return;
    }

    // THE FLASH AND THE SLOWDOWN ARE NOT THE SAME EVENT.
    //
    // The flash is unconditional: a shot that landed has to be seen to land, it
    // is pure presentation, and it costs the target nothing. What it must NOT do
    // any more is carry the movement stagger with it -- see `staggerTimer`.
    dummy.hitFlashTimer = 0.16;

    // POISE ANSWERS "IS THIS HIT ALLOWED TO INTERRUPT?".
    //
    // The ordering that makes this the current hit rather than a stale one:
    // `WeaponSystem` and `AbilitySystem` call `HealthSystem.applyDamage` FIRST,
    // which fires the impact sink -> `FeelCoordinator.publishImpact` ->
    // `applyDamagePoise`, and only afterwards emit `ENTITY_HIT` into this
    // handler. So by the time we read, the hit being reacted to has already
    // spent from the budget and, if it broke, written its tier.
    //
    // `consumeFlinchTier` clears as it reads, which is what stops a break being
    // replayed every frame -- and it also means an out-of-range index, an
    // unbudgeted mob, super armour and a held posture all report `None`. Every
    // one of those must yield NO stagger. A fallback that slowed the mob anyway
    // would reinstate the exact bug this wiring removes, and quietly, because
    // the flash would still say the hit landed.
    const tier = this.kernel.poise.consumeFlinchTier(denseIndex);
    if (tier >= FlinchTier.HardStumble) {
      dummy.staggerTimer = DummyEnemySystem.FLINCH_FLASH_SECONDS;
    }

    const mesh = dummy.visualMesh ?? (
      dummy.visualEntityId
        ? this.runtime?.getEntityRenderer()?.getMeshForEntity(dummy.visualEntityId)
        : null
    );
    if (!mesh) return;

    const hit = payload?.position;
    const hasPoint = !!hit
      && Number.isFinite(hit.x) && Number.isFinite(hit.y) && Number.isFinite(hit.z);
    if (!hasPoint) return;

    const limb = resolveLimbAtHit(mesh, hit.x, hit.y, hit.z);
    if (!limb) return;

    // WHICH WAY THE LIMB GOES, and why the impact point answers it.
    //
    // The payload has no shooter position. It does have the impact point, and that
    // is better: the point is ON the surface the bullet reached, so the direction
    // from the body's centre to that point is the side the shot came from � which
    // is the local normal of the hit, for free, without asking the raycast for a
    // normal it was never asked to produce. The limb is knocked the other way,
    // which `dismemberLimb` applies, so what is passed here is the INCOMING side.
    //
    // The first version of this used the body's own heading instead. That is
    // deterministic and cheap and it is wrong in the one way that is visible: it
    // sends the limb out through the mob's front no matter where it was shot, so a
    // point-blank headshot sends the skull forward through the head of anyone
    // standing where the mob was facing.
    let dirX: number;
    let dirZ: number;
    const outwardX = hit.x - mesh.position.x;
    const outwardZ = hit.z - mesh.position.z;
    if (planarDistance(outwardX, outwardZ) > 1e-3) {
      dirX = outwardX;
      dirZ = outwardZ;
    } else {
      // Shot exactly down the body's own axis, so the plan-view direction is
      // meaningless. Any consistent direction is as good; the facing is the one the
      // player can predict.
      dirX = Math.sin(mesh.rotation.y);
      dirZ = Math.cos(mesh.rotation.y);
    }

    dismemberLimb(mesh, mesh.parent, dirX, dirZ, mesh.position.y, limb);
  }

  /**
   * Kill dummy (health reached 0)
   */
  private killDummy(handle: EntityHandle): void {
    const dummy = this.dummies.get(handle);
    if (!dummy || dummy.isDead) return;

    dummy.isDead = true;
    dummy.pendingCleanup = false;
    // WAS `0.42`, the length of the shrink-to-nothing animation this used to be.
    // The corpse now falls over and is thrown before it fades, so the timer is the
    // flight plus the fade.
    //
    // `corpseBlockerTimer` is derived from the SAME number rather than written as a
    // second literal, because the two are a matched pair and were not: `deathTimer`
    // is what releases the visual, `corpseBlockerTimer` is what finally deletes the
    // record, and `flushPendingKernelCleanupHandles` only deletes when the blocker
    // has run out. Two independent literals meant the record's lifetime was decided
    // by whichever number was smaller, which is not a fact anyone could read off the
    // code. Equal is the correct relation: the corpse blocks its ground for exactly as
    // long as it is drawn there.
    dummy.deathTimer = DEATH_TOTAL_SECONDS;
    dummy.corpseBlockerTimer = DEATH_TOTAL_SECONDS;
    // Set here, released in `updateDeathFeedback` when the death animation
    // hands the body back. Until then the spawner refuses to place a new mob
    // within `CORPSE_RESERVATION_RADIUS_SQ` of this position � that is the
    // whole difference between "the corpse clears and the district refills" and
    // "a replacement stands up off the body while it is still falling".
    dummy.corpseReserved = true;
    dummy.hitFlashTimer = 0.2;

    // A corpse must not finish what it was doing. The wind-up is abandoned here
    // rather than left to run: the corpse stays in the dummy table for the whole
    // `DEATH_TOTAL_SECONDS` flight, and a mob that had been winding up a cast would
    // complete that wind-up out of the death animation and fire a shard at a player
    // who just killed it. The window got longer when the collapse became a flight,
    // which makes the abort more necessary rather than less � a cast that survived
    // 0.42 s of animation used to be merely wrong, and one that survives 1.7 s of a
    // body tumbling across the floor is a shard landing after the kill.
    //
    // The pack is NOT told. `onAbilityCastEnded` rearms a reservation timer, and
    // arming a cooldown on a slot the pack is about to recycle in `endMobSync`
    // is pointless work � the recycle resets it on the way out anyway. Reporting
    // the abort is what matters, and the counter that a designer reads is
    // `castsStarted` vs `castsFired`, both of which already reflect this.
    dummy.castPhase = CAST_IDLE;
    dummy.castInFlight = false;
    dummy.castTimer = 0;

    // The source spawner and its remaining cooldown are logged because they
    // distinguish "a replacement appeared where the last one died" (a cooldown
    // or cap bug) from a genuinely new spawn elsewhere. Dev-only.
    if (this.devLoggingEnabled) {
      console.log('[DummyEnemySystem] Dummy died:', {
        handle,
        type: dummy.enemyType,
        source: dummy.sourceSpawnerId ?? null,
        aliveFromSourceNow: dummy.sourceSpawnerId
          ? this.countAliveFromSource(dummy.sourceSpawnerId)
          : 'n/a',
        cooldownLeft: dummy.sourceSpawnerId
          ? +(this.spawnerCooldowns.get(dummy.sourceSpawnerId) ?? 0).toFixed(2)
          : 'n/a',
      });
    }

    // Announce the kill so world rules (e.g. the Aurelia gold economy) can pay
    // out a loot reward exactly once per enemy.
    (gameBus as any).emit('DUMMY_ENEMY_KILLED', {
      handle,
      variantId: dummy.variantId,
      enemyType: dummy.enemyType,
      position: { x: dummy.position[0], y: dummy.position[1], z: dummy.position[2] },
    });

    const denseIndex = this.kernel.entities.getDenseIndex(handle);
    if (denseIndex >= 0) {
      this.kernel.healths.setHealth(denseIndex, 0);
      const velocityBuffer = this.kernel.velocities.getBuffer();
      const baseVelocity = denseIndex * 3;
      velocityBuffer[baseVelocity] = 0;
      velocityBuffer[baseVelocity + 1] = 0;
      velocityBuffer[baseVelocity + 2] = 0;
    }
    if (dummy.visualEntityId) {
      this.physicsSystem?.removeBody(dummy.visualEntityId);
      this.healthSystem?.syncVitals?.(dummy.visualEntityId, { hp: 0 });
      this.collisionAuthoritySystem?.removeDynamicCollider(dummy.visualEntityId);
    }

    (gameBus as any).emit('DUMMY_DIED', {
      handle,
    });
  }

  /**
   * Get all active dummies
   */
  getActiveDummies(): DummyEnemy[] {
    return Array.from(this.dummies.values()).filter((d) => !d.isDead);
  }

  /**
   * Is a corpse still reserving its ground within `radiusSquared` of (x, z)?
   *
   * Read by the spawner evaluator through a port, because the corpse records
   * live here and the evaluator is deliberately stateless.
   *
   * Scans the live dummy records rather than the kernel positions buffer on
   * purpose. A corpse's kernel entity is destroyed the moment its death
   * animation ends, so a position-buffer scan would find nothing exactly when
   * the answer matters, and `dummy.position` is the last place the body was
   * standing � which is the place a replacement would land on top of.
   *
   * The reservation flag is what narrows this, not `isDead`: a dead mob stops
   * counting against its district's population cap the instant it dies, so it
   * must NOT keep reserving ground past the corpse's own lifetime or a
   * hard-killed district would refuse to refill.
   */
  private isNearCorpse(x: number, z: number, radiusSquared: number): boolean {
    for (const dummy of this.dummies.values()) {
      if (!dummy.corpseReserved) continue;
      const dx = dummy.position[0] - x;
      const dz = dummy.position[2] - z;
      if (dx * dx + dz * dz < radiusSquared) return true;
    }
    return false;
  }

  /**
   * Spawn a dummy at a random position near the player.
   *
   * Takes the player's Z as well, and uses it. It did not before: the signature
   * had no `playerZ`, the computed `offsetX` was added to `playerX` and then the
   * Z argument was passed the bare offset. So every call dropped the mob into a
   * 10 m band around the WORLD ORIGIN on the Z axis no matter where the player
   * was standing � which is invisible in a test arena centred on the origin and
   * very much not invisible anywhere else. Both the missing parameter and the
   * unused offset are fixed here rather than left for the next reader, because
   * the computed value was the thing that made the call look correct.
   *
   * The +1 on Y is a deliberate nudge off the floor sample so a mob spawned
   * exactly under the player's feet does not intersect the camera rig on frame
   * one.
   */
  spawnRandomDummy(playerX: number, playerY: number, playerZ: number): EntityHandle | null {
    const offsetX = (engineRandom.next() - 0.5) * 10;
    const offsetZ = (engineRandom.next() - 0.5) * 10;
    return this.spawnDummy(playerX + offsetX, playerY + 1, playerZ + offsetZ);
  }

  /**
   * Spawn N dummy enemies in grid formation (COMBAT & GEOMETRY SUPREMACY: The Dummy Army)
   * 
   * FROSTBITE ZERO-ALLOCATION: Uses binary blob spawning for maximum performance.
   * Pre-computes all entity data into a single buffer, then passes to kernel.spawnFromBlob().
   * All entities initialized with Transform + Health in O(N) time, zero intermediate objects.
   * 
   * Grid Distribution:
   * - Arranges dummies in sqrt(N) × sqrt(N) grid around origin
   * - Spacing: 2.0 world units per cell
   * - Health: 50 HP per dummy (matching single-spawn logic)
   * 
   * Returns: Array of spawned EntityHandles for tracking/visualization
   */
  spawnArmy(
    count: number,
    origin: { x: number; y: number; z: number } = { x: 16, y: 1, z: 16 },
    spacing: number = 2.0
  ): EntityHandle[] {
    // WATCHDOG: Safety check before batch spawn
    if (!this.kernelInitialized || !this.kernel.spawnFromBlob) {
      console.error('[DummyEnemySystem] Cannot spawn army: kernel not initialized');
      return [];
    }

    const startTime = performance.now();

    // FROSTBITE: Create binary blob with all entity data pre-computed
    const blob = BinaryEntityTemplate.createGridBlob(
      count,
      origin.x,
      origin.z,
      spacing,
      50 // health
    );

    // ZERO-ALLOCATION SPAWN: Pass entire blob to kernel
    const spawnedHandles = this.kernel.spawnFromBlob(blob);

    // Register all spawned entities for tracking
    for (const handle of spawnedHandles) {
      const denseIndex = this.kernel.entities.getDenseIndex(handle);
      if (denseIndex >= 0) {
        const [spawnX, kernelY, spawnZ] = this.getKernelPosition(denseIndex, origin.y);
        // The blob path writes a FLAT Y, so on sloped or elevated terrain the
        // whole grid floats or sinks � visibly "legs in the ground". spawnDummy
        // already samples the terrain per enemy; do the same here so batch and
        // single spawn agree on ground placement.
        const groundY = this.collisionAuthoritySystem?.getTerrainHeightAt?.(spawnX, spawnZ);
        const spawnY = typeof groundY === 'number' && Number.isFinite(groundY) ? groundY : kernelY;
        if (spawnY !== kernelY && this.kernel.positions?.setWriteXYZ) {
          this.kernel.positions.setWriteXYZ(denseIndex, spawnX, spawnY, spawnZ);
        }
        // ONE shape for every mob, whatever built it. See `createDummyRecord` for
        // why the blob paths going their own way was a per-frame cost on every mob.
        const dummy: DummyEnemy = createDummyRecord({
          handle,
          denseIndex,
          position: [spawnX, spawnY, spawnZ],
          baseY: spawnY, // CRITICAL FIX: Track base Y for idle-bob
          createdAt: engineTime.now(),
          enemyType: 'default',
          variantId: 'decay-husk',
          // Debug/bench blob spawn: unlevelled by design, so the baseline
          // stats are preserved exactly.
          level: 1,
        });
        this.dummies.set(handle, dummy);
        
        // Create visual entity for rendering if entityManager is available
        if (this.entityManager) {
          this.createVisualEntity(dummy, handle, denseIndex);
        }
      }
    }

    const elapsedMs = (performance.now() - startTime).toFixed(2);

    console.log('[DummyEnemySystem] Army spawned (FROSTBITE):', {
      requested: count,
      actual: spawnedHandles.length,
      grid: `${Math.ceil(Math.sqrt(count))}x${Math.ceil(Math.sqrt(count))}`,
      origin,
      spacing,
      elapsedMs: `${elapsedMs}ms`,
      blobSizeBytes: blob.byteLength,
    });

    // Emit batch event for UI/recorder coordination
    (gameBus as any).emit('DUMMY_ARMY_SPAWNED', {
      count: spawnedHandles.length,
      handles: spawnedHandles,
      origin,
      spacing,
      timestamp: engineTime.now(),
    });

    return spawnedHandles;
  }

  private updateFlyingMask(
    dummy: DummyEnemy,
    dt: number,
    localPlayerPosition: { x: number; y: number; z: number } | null,
    posBuffer: Float32Array,
    readBuffer: Float32Array,
    velBuffer: Float32Array,
    basePos: number,
    baseVel: number,
    yVelocity: number,
  ): void {
    // -- Pack-driven flight ---------------------------------------------
    // Consulted FIRST and given priority over the legacy player-orbit. The
    // pack system owns the mask's whole behaviour in a template � it hovers
    // over its own pack anchor and dives at the player � and the legacy orbit
    // centres on the PLAYER, which would drag a coven's masks off their horde
    // the moment the player moved.
    //
    // Returning false (a mask spawned by a zone, or a mode with no pack system
    // bound at all) falls through to the original orbit untouched, so the
    // pre-existing flying-mask behaviour is still reachable and unchanged.
    const visualEntityId = dummy.visualEntityId;
    if (visualEntityId
      && this.packAiSurface?.resolveFlyMotion?.(visualEntityId, dt, this.flyScratch) === true) {
      const motion = this.flyScratch;
      // The pack system resolved a VELOCITY on X/Z and an ABSOLUTE ALTITUDE on
      // Y. Integrating only the two horizontal axes here is what keeps the
      // double-integration drift out of the flier's height: a second vertical
      // integration on top of the pack's absolute altitude would fight it every
      // sweep and either sink the mask or launch it.
      const nextX = readBuffer[basePos] + motion.x * dt;
      const nextZ = readBuffer[basePos + 2] + motion.z * dt;

      posBuffer[basePos] = nextX;
      posBuffer[basePos + 1] = motion.y;
      posBuffer[basePos + 2] = nextZ;
      velBuffer[baseVel] = motion.x;
      // Reported as a real vertical velocity, not zero: the position is absolute
      // but replication and interpolation both read this buffer, and a flier
      // reporting a constant zero Y velocity while its altitude changes reads
      // as a teleport to every consumer downstream.
      velBuffer[baseVel + 1] = dt > 0 ? (motion.y - dummy.position[1]) / dt : 0;
      velBuffer[baseVel + 2] = motion.z;

      dummy.position[0] = nextX;
      dummy.position[1] = motion.y;
      dummy.position[2] = nextZ;
      // Cached for the spatial-dormant tier, which freezes the whole
      // integration and would otherwise park the mask on the terrain.
      dummy.hoverY = motion.y;
      // The pack's RANGED_KITER role is what a ground spitter uses; a mask is
      // FLYING_HARASSER and shoots on its own clock below, so the two cannot
      // double up and lay a stream of projectiles from one entity.
      dummy.hitFlashTimer = Math.max(0, dummy.hitFlashTimer - dt);
      dummy.staggerTimer = Math.max(0, dummy.staggerTimer - dt);
      if (dummy.shootTimer !== undefined) {
        dummy.shootTimer -= dt;
        if (dummy.shootTimer <= 0 && localPlayerPosition) {
          this.fireRangedShot(
            dummy,
            localPlayerPosition.x,
            localPlayerPosition.y + 0.4,
            localPlayerPosition.z,
          );
          dummy.shootTimer = this.FLYING_MASK_SHOOT_INTERVAL_MIN + engineRandom.next() * (this.FLYING_MASK_SHOOT_INTERVAL_MAX - this.FLYING_MASK_SHOOT_INTERVAL_MIN);
        }
      }
      return;
    }

    const orbitPhase = (dummy.orbitPhase ?? 0) + dt * this.FLYING_MASK_ORBIT_SPEED;
    dummy.orbitPhase = orbitPhase;
    const radius = dummy.orbitRadius ?? 3.2;

    const targetCenter = localPlayerPosition ?? { x: dummy.position[0], y: dummy.baseY, z: dummy.position[2] };
    const orbitX = targetCenter.x + Math.cos(orbitPhase) * radius;
    const orbitZ = targetCenter.z + Math.sin(orbitPhase) * radius;
    const orbitY = targetCenter.y + this.FLYING_MASK_BASE_HEIGHT + Math.sin(this.idleBobTime * 1.7) * 0.16;

    posBuffer[basePos] = orbitX;
    posBuffer[basePos + 1] = orbitY;
    posBuffer[basePos + 2] = orbitZ;

    // Velocity is DERIVED from the position it just wrote, not zeroed.
    //
    // This path places the mask absolutely, by orbit maths, so the entity is
    // genuinely moving while reporting "stationary". The pack-driven path above
    // already does it correctly, and the reduced tier had the same bug reported
    // and fixed once already � this copy was left behind.
    //
    // It matters beyond tidiness: anything reading the velocity buffer rather
    // than the position � replication, interpolation, a physics consumer � sees
    // a motionless mask that visibly circles the player. Derived BEFORE
    // `dummy.position` is overwritten below, which is what supplies the previous
    // frame's value.
    const maskInvDt = dt > 0 ? 1 / dt : 0;
    velBuffer[baseVel] = (orbitX - dummy.position[0]) * maskInvDt;
    velBuffer[baseVel + 1] = (orbitY - dummy.position[1]) * maskInvDt;
    velBuffer[baseVel + 2] = (orbitZ - dummy.position[2]) * maskInvDt;

    dummy.position[0] = orbitX;
    dummy.position[1] = orbitY;
    dummy.position[2] = orbitZ;
    dummy.hoverY = orbitY;
    dummy.hitFlashTimer = Math.max(0, dummy.hitFlashTimer - dt);
    dummy.staggerTimer = Math.max(0, dummy.staggerTimer - dt);

    if (dummy.shootTimer !== undefined) {
      dummy.shootTimer -= dt;
      if (dummy.shootTimer <= 0 && localPlayerPosition) {
        this.fireRangedShot(
          dummy,
          localPlayerPosition.x,
          localPlayerPosition.y + 0.4,
          localPlayerPosition.z,
        );
        dummy.shootTimer = this.FLYING_MASK_SHOOT_INTERVAL_MIN + engineRandom.next() * (this.FLYING_MASK_SHOOT_INTERVAL_MAX - this.FLYING_MASK_SHOOT_INTERVAL_MIN);
      }
    }
  }

  /**
   * Fires a projectile from a dummy at a world point.
   *
   * Generalised from the flying mask's own shot so a GROUNDED spitter reuses the
   * exact same effect, trajectory and impact path rather than growing a second
   * one. A ground spitter that has its own projectile implementation would drift
   * from the mask's in lifetime, impact radius and damage type, and the first
   * divergence would be a one-frame difference in when the bolt vanishes.
   *
   * @param targetY ABSOLUTE world Y. The caller has already resolved whether
   * that means "the player's chest" or "the shooter's ground line plus a chest
   * offset"; this layer does not second-guess it.
   */
  private fireRangedShot(dummy: DummyEnemy, targetX: number, targetY: number, targetZ: number): void {
    const shooterX = dummy.position[0];
    const shooterY = dummy.position[1];
    const shooterZ = dummy.position[2];
    const shooterPosition = { x: shooterX, y: shooterY, z: shooterZ };
    const localPlayer = this.resolveLocalPlayerEntity();
    const targetPlayerId = this.resolveLocalDamageTarget(localPlayer?.id ?? null);
    const variant = getDummyEnemyVariant(dummy.variantId);
    const isMask = dummy.enemyType === 'flyingMask';

    if (!this.entityManager) {
      if (targetPlayerId) {
        this.applyRangedImpact(
          targetPlayerId,
          dummy.visualEntityId ?? 'enemy_flying_mask',
          dummy.level,
          dummy.variantId,
          isMask ? 'magic' : 'ranged',
        );
      }
      return;
    }

    const effectEntity = this.entityManager.createEntity('FlyingMaskShot', {
      position: { ...shooterPosition },
      rotation: { x: 0, y: 0, z: 0 },
    });
    effectEntity.addComponent({
      name: 'render',
      data: {
        meshType: 'sphere',
        color: variant.projectileColor ?? 0xd0dc78,
        emissive: variant.projectileEmissive ?? 0x7ea84b,
        emissiveIntensity: 1.8,
        transparent: true,
        opacity: 0.92,
        flatShading: true,
        // Scaled with the shooter: a 2x brute's bolt is visibly its own size,
        // which is the cheapest way to make a projectile read as belonging to
        // the thing that fired it.
        geometry: { radius: 0.12 * (dummy.visualScale ?? 1), segments: 10 },
      },
    });

    this.runtime?.getEntityRenderer()?.syncEntity(effectEntity as any);

    const effectId = effectEntity.id;
    this.projectileEffects.push({
      entityId: effectId,
      age: 0,
      lifetime: this.FLYING_MASK_PROJECTILE_LIFETIME,
      start: [shooterX, shooterY, shooterZ],
      end: [targetX, targetY, targetZ],
      targetPlayerId,
      sourceId: dummy.visualEntityId ?? 'enemy_flying_mask',
      impactRadius: 1.05,
      level: dummy.level,
      // The impact has to know WHICH variant fired it, because the damage base
      // and the damage type both come from the shooter. Hard-coding rot-mask
      // here would make every future ranged variant fire a mask's bolt.
      variantId: dummy.variantId,
      damageType: isMask ? 'magic' : 'ranged',
    });
  }

  /**
   * Applies a ranged projectile's damage on arrival.
   *
   * Damage base comes from the SHOOTER's variant rather than a hard-coded mask,
   * so a ground spitter and a flying mask hit for what their own variant says
   * they hit for.
   */
  private applyRangedImpact(
    targetPlayerId: string,
    sourceId: string,
    level: number = 1,
    variantId: DummyEnemyVariantId = 'rot-mask',
    damageType: string = 'magic',
  ): number {
    const variantBase = getDummyEnemyVariant(variantId).rangedDamage ?? this.FLYING_MASK_DAMAGE;
    const damage = Math.max(1, Math.round(variantBase * levelDamageMultiplier(clampEnemyLevel(level))));
    if (this.healthSystem?.applyDamage) {
      return this.healthSystem.applyDamage(targetPlayerId, {
        amount: damage,
        type: damageType,
        sourceId,
      });
    }

    (gameBus as any).emit('APPLY_DAMAGE_REQUESTED', {
      targetId: targetPlayerId,
      damageAmount: damage,
      damageType,
      sourceId,
    });
    return damage;
  }

  private updateProjectileEffects(dt: number): void {
    if (!this.entityManager || this.projectileEffects.length === 0) {
      return;
    }

    const remaining: typeof this.projectileEffects = [];

    for (const effect of this.projectileEffects) {
      effect.age += dt;
      const t = Math.min(1, effect.age / effect.lifetime);
      const entity = this.entityManager.getEntity(effect.entityId);
      if (!entity) {
        continue;
      }

      const position = {
        x: effect.start[0] + (effect.end[0] - effect.start[0]) * t,
        y: effect.start[1] + (effect.end[1] - effect.start[1]) * t,
        z: effect.start[2] + (effect.end[2] - effect.start[2]) * t,
      };
      entity.setPosition(position);

      if (t >= 1 || effect.age >= effect.lifetime) {
        if (effect.targetPlayerId) {
          const localPlayer = this.resolveLocalPlayerEntity();
          const currentPlayerPosition = localPlayer?.getPosition() ?? null;
          const impactRadius = Math.max(0.25, effect.impactRadius);
          const didImpact = currentPlayerPosition
            ? ((currentPlayerPosition.x - effect.end[0]) ** 2 + (currentPlayerPosition.y + 0.4 - effect.end[1]) ** 2 + (currentPlayerPosition.z - effect.end[2]) ** 2) <= impactRadius * impactRadius
            : false;

          if (didImpact) {
            const dealt = this.applyRangedImpact(
              effect.targetPlayerId,
              effect.sourceId,
              effect.level,
              effect.variantId,
              effect.damageType,
            );
            console.log('[DummyEnemySystem] Ranged impact hit → targetId:', effect.targetPlayerId, 'damage dealt:', dealt);
          } else {
            console.log('[DummyEnemySystem] Ranged impact missed');
          }
        }

        this.entityManager.destroyEntity(effect.entityId);
        continue;
      }

      remaining.push(effect);
    }

    this.projectileEffects = remaining;
  }
  /**
   * Create the visual half of an enemy.
   *
   * This is the seam where real authored models replace the current
   * placeholders. Today `meshType` selects a primitive-assembled group from
   * `EntityRenderer`; to move to real models, either
   *
   *   a) add new entries to the render `meshType` union in `EntityRenderer` and
   *      build the scene object from a loaded GLTF, keyed by
   *      `variantId`, or
   *   b) keep the prefab case and have it delegate to a `GltfModelCache`.
   *
   * Two contracts the model must honour, because the simulation depends on
   * them and will break silently otherwise:
   *
   *   1. The returned object must expose `userData.leftArmPivot` and
   *      `userData.rightArmPivot` as shoulder-joint `Object3D`s, or procedural
   *      arm animation degrades to no-op (it is cached defensively below).
   *   2. The model's origin must sit at its feet. `dummy.baseY` is the terrain
   *      height at the enemy's XZ and the position buffer is written from it
   *      directly, so a model authored around its centre will sink or float.
   *
   * Variant-driven colour/emissive/scale on the render component should be
   * applied by the model factory, not left to a shared material, so variants
   * do not mutate each other.
   */
  private createVisualEntity(dummy: DummyEnemy, handle: EntityHandle, denseIndex: number): void {
    try {
      if (!this.entityManager) return;
      const variant = getDummyEnemyVariant(dummy.variantId);

      const visualEntity = this.entityManager.createEntity('DummyEnemy_Visual', {
        position: { x: dummy.position[0], y: dummy.position[1], z: dummy.position[2] },
        rotation: { x: 0, y: 0, z: 0 }
      });

      // The template's scale multiplier is folded into the VARIANT's own scale
      // rather than replacing it, so `dummy.visualScale = 2.2` on a husk yields
      // the tank silhouette and not a husk-sized mesh with a 2.2x offset. Every
      // axis is scaled independently: a non-uniform body would be a
      // differently-shaped enemy, which is a different variant.
      const scale = dummy.visualScale ?? 1;
      // The pack role, passed to the render layer as a plain number.
      //
      // The renderer's body table mirrors this numbering rather than importing
      // `PackRole`, so the two enums are joined HERE � the one place that holds
      // both sides. That is deliberate, not an oversight: the dev server runs
      // ts-loader with `transpileOnly`, so a const-enum import across the layer
      // boundary would survive into the bundle as a real runtime dependency from
      // gameplay onto render. See `RenderComponentData.enemyRole`.
      //
      // Clamped rather than passed through, so a malformed role renders as a
      // plain mob instead of producing a body with no role tell at all.
      const bodyRole = typeof dummy.packRole === 'number' && Number.isFinite(dummy.packRole)
        ? Math.max(0, Math.min(4, Math.round(dummy.packRole)))
        : 0;
      visualEntity.addComponent({
        name: 'render',
        data: {
          meshType: dummy.enemyType === 'flyingMask' ? 'flyingMaskPrefab' : 'dummyPrefab',
          color: variant.renderColor,
          emissive: variant.emissive,
          emissiveIntensity: variant.emissiveIntensity,
          enemyRole: bodyRole,
          // The SPECIES, alongside the role. `enemyRole` says what this mob does
          // in its pack and is chosen per spawn; this says what it is, and comes
          // from the zone's content. The render layer uses it to pick a
          // silhouette, which is the only cue that survives distance
          // desaturation � the three variants differ by only a few percent of
          // height and were otherwise near-indistinguishable at 30 m.
          //
          // Forwarded as the plain id, not as the `DummyEnemyVariantId` type,
          // for the same reason `bodyRole` is a plain number: the render layer
          // must not acquire a content dependency. The renderer treats an
          // unknown string as "no variant tells" rather than failing, so a
          // variant added to `DummyEnemyVariants` without a matching silhouette
          // spawns normally and merely looks generic.
          enemyVariant: dummy.variantId,
          // Authored-model override, when the variant declares one. Absent for
          // every roster entry today, so this is `undefined` and the renderer
          // takes its normal procedural path � unchanged behaviour until a
          // `.glb` is actually authored. See `GltfModelCache` for the two
          // contracts the file must honour and the fallback order.
          authoredAssetKey: variant.authoredModel,
          scale: {
            x: variant.scale.x * scale,
            y: variant.scale.y * scale,
            z: variant.scale.z * scale,
          },
          // The body height the renderer builds the silhouette from. It is the
          // same number the collider below and `getDummyHeight()` use, which is
          // what keeps the mesh, the hitbox and the health bar agreeing � the
          // renderer used to discard this field and build a fixed 0.98 m body
          // against a 2.04 m collider, so every mob was half the size of its own
          // hitbox.
          geometry: {
            width: variant.geometry.width,
            height: variant.geometry.height,
            depth: variant.geometry.depth,
          }
        }
      });
      visualEntity.addComponent({
        name: 'health',
        data: {
          current: variant.maxHealth,
          max: variant.maxHealth,
        },
      });
      // The collider is built from the VARIANT's own dimensions, not from a
      // 1.19 x 2.04 constant. That constant described a 2.04 m body while the
      // renderer drew a 0.98 m one, so for years the hitbox was twice the size of
      // the thing it was supposed to be hitting; and once the model was rebuilt
      // from the real variant height, a hardcoded 2.04 would have been a THIRD
      // independent answer to "how tall is this mob", disagreeing with the model
      // and the health bar by up to 13 % on the two shorter variants.
      //
      // One number now decides all three: `variant.geometry`. Mesh, hitbox and
      // bar height are all that number times the variant scale times the role
      // scale, so a retune of the roster cannot desynchronise them.
      visualEntity.addComponent({
        name: 'collider',
        data: createBoxCollider(
          variant.geometry.width * variant.scale.x * scale,
          variant.geometry.height * variant.scale.y * scale,
          variant.geometry.depth * variant.scale.z * scale,
          {
            // Half the height, so the box sits ON the feet rather than through
            // them. The model's origin is the soles (see
            // `EntityRenderer.createDummyPrefabObject`), and a box centred on the
            // origin would be half underground.
            offset: {
              x: 0,
              y: variant.geometry.height * variant.scale.y * scale * 0.5,
              z: 0,
            },
          },
        ),
      });
      visualEntity.addComponent({
        name: 'aiController',
        data: createAIControllerComponent(
          { x: dummy.position[0], y: dummy.position[1], z: dummy.position[2] },
          {
            speed: variant.moveSpeed,
            repathIntervalMs: 200,
          },
        ),
      });

      this.runtime?.getEntityRenderer()?.syncEntity(visualEntity as any);

      dummy.visualEntity = visualEntity;
      dummy.visualEntityId = visualEntity.id;
      // Reverse index for the heal port, which resolves a grid target straight
      // to its dummy. Registered here � the only place a visual id is ever
      // minted � and cleared in `destroyDummy`, so it cannot outlive the entity.
      this.dummyByVisualEntityId.set(visualEntity.id, dummy);
      this.registerDummyCombatState(dummy);
      this.ensureDummyPhysicsBody(dummy);

      // Cache limb pivot refs for procedural animation
      const mesh = this.runtime?.getEntityRenderer()?.getMeshForEntity(dummy.visualEntityId ?? '');
      if (mesh) {
        const data = (mesh as any).userData;
        dummy.armL = data?.leftArmPivot ?? null;
        dummy.armR = data?.rightArmPivot ?? null;
        // Legs, same lookup. `null` rather than absent when the prefab has no leg
        // pivots � an authored `.glb` has none, and the walk cycle has to leave
        // such a mesh alone rather than assume a pivot it was never given.
        dummy.legL = data?.leftLegPivot ?? null;
        dummy.legR = data?.rightLegPivot ?? null;
      }
      // Cache the scene object for the per-frame transform push.
      dummy.visualMesh = mesh ?? null;
    } catch (error) {
      console.warn('[DummyEnemySystem] Failed to create visual entity:', error);
    }
  }

  /**
   * EXPERIMENTAL: Spawn army using circle formation (for variety)
   */
  spawnArmyCircle(
    count: number,
    centerX: number = 0,
    centerZ: number = 0,
    radius: number = 10
  ): EntityHandle[] {
    const blob = BinaryEntityTemplate.createCircleBlob(count, centerX, centerZ, radius, 50);
    const spawnedHandles = this.kernel.spawnFromBlob(blob);

    for (const handle of spawnedHandles) {
      const denseIndex = this.kernel.entities.getDenseIndex(handle);
      if (denseIndex >= 0) {
        const [spawnX, spawnY, spawnZ] = this.getKernelPosition(denseIndex, 1);
        const dummy: DummyEnemy = createDummyRecord({
          handle,
          denseIndex,
          position: [spawnX, spawnY, spawnZ],
          baseY: spawnY, // CRITICAL FIX: Track base Y for idle-bob
          createdAt: engineTime.now(),
          enemyType: 'default',
          variantId: 'decay-husk',
          // Debug/bench blob spawn: unlevelled by design, so the baseline
          // stats are preserved exactly.
          level: 1,
        });
        this.dummies.set(handle, dummy);

        if (this.entityManager) {
          this.createVisualEntity(dummy, handle, denseIndex);
        }
      }
    }

    console.log('[DummyEnemySystem] Army spawned (circle):', {
      count: spawnedHandles.length,
      center: [centerX, centerZ],
      radius,
    });

    return spawnedHandles;
  }

  private registerDummyCombatState(dummy: DummyEnemy): void {
    if (!this.healthSystem || !dummy.visualEntityId) {
      return;
    }

    const denseIndex = this.kernel.entities.getDenseIndex(dummy.handle);
    const kernelHealth = denseIndex >= 0 ? this.kernel.healths.getHealth(denseIndex) : 50;
    const kernelMaxHealth = denseIndex >= 0 ? this.kernel.healths.getMaxHealth(denseIndex) : 50;

    if (!this.healthSystem.get(dummy.visualEntityId)) {
      this.healthSystem.register(dummy.visualEntityId, {
        maxHp: kernelMaxHealth,
        revivable: false,
      });
    }
    this.healthSystem.syncVitals?.(dummy.visualEntityId, {
      hp: kernelHealth,
      maxHp: kernelMaxHealth,
    });
    this.syncDummyHealthComponent(dummy, kernelHealth, kernelMaxHealth);
  }

  private ensureDummyPhysicsBody(dummy: DummyEnemy): void {
    if (!this.physicsSystem || !dummy.visualEntityId) {
      return;
    }

    if (!this.physicsSystem.getBody(dummy.visualEntityId)) {
      this.physicsSystem.addBody(dummy.visualEntityId, {
        shape: 'sphere',
        radius: 0.42,
        layer: 'enemy',
        isStatic: false,
        isTrigger: false,
      });
    }

    const body = this.physicsSystem.getBody(dummy.visualEntityId);
    if (body) {
      body.position = {
        x: dummy.position[0],
        y: dummy.position[1] + 0.38,
        z: dummy.position[2],
      };
    }
  }

  private syncDummyVitals(dummy: DummyEnemy, hp: number, maxHp: number): void {
    const denseIndex = this.kernel.entities.getDenseIndex(dummy.handle);
    if (denseIndex >= 0) {
      dummy.denseIndex = denseIndex;
      this.kernel.healths.setMaxHealth(denseIndex, maxHp);
      this.kernel.healths.setHealth(denseIndex, hp);
    }

    this.syncDummyHealthComponent(dummy, hp, maxHp);
  }

  private syncDummyHealthComponent(dummy: DummyEnemy, hp: number, maxHp: number): void {
    const healthComponent = dummy.visualEntity?.getComponent?.('health');
    if (!healthComponent) {
      return;
    }

    healthComponent.data.current = hp;
    healthComponent.data.max = maxHp;
  }

  /**
 * Visual entity id ? live enemy record.
 *
 * WAS a linear walk over `dummies`, and that was an O(n) scan on every landed
 * hit: `onEntityHit` and `onHealthChanged` both call this, and a shotgun blast
 * that connects with six mobs in one frame did six full-Map traversals.
 *
 * The reverse `Map` already existed and was already maintained � `getEnemyHealthRatio`
 * and `healEnemyByVisualEntityId` were already using it � so the codebase had two
 * implementations of one lookup and the slower one happened to be on the combat
 * path.
 *
 * WHY THE MAP IS EQUIVALENT, NOT A DIFFERENT ANSWER
 * -------------------------------------------------
 * `visualEntityId` is assigned in exactly one place, `createVisualEntity`, which
 * writes the map on the following line; and cleared in exactly one place, the
 * despawn path, which deletes from the map on the line before. There is no
 * reassignment anywhere else, so `dummy.visualEntityId === id` and
 * `map.get(id)` cannot disagree.
 *
 * Kept as a named method rather than inlining `.get()` at the four call sites, so
 * the invariant above has one place to be documented and one place to be checked.
 */
private findDummyByVisualEntityId(entityId: string): DummyEnemy | null {
  return this.dummyByVisualEntityId.get(entityId) ?? null;
}

  /**
   * Public reverse lookup: visual entity id ? enemy HANDLE.
   *
   * Needed by `FrontierEliteModifierSystem`, which books its elites by handle
   * but receives damage events keyed by visual entity id. Exposed as a method
   * rather than by widening `findDummyByVisualEntityId` because that private
   * helper returns the whole mutable `DummyEnemy` record, and handing that to
   * another system would let it desync the kernel.
   *
   * @returns the handle, or null when the id is not a live enemy.
   */
  getHandleForVisualEntityId(entityId: string): number | null {
    return this.findDummyByVisualEntityId(entityId)?.handle ?? null;
  }

  /** True while the handle refers to a living enemy. Used for elite pruning. */
  isHandleAlive(handle: EntityHandle): boolean {
    const dummy = this.dummies.get(handle);
    return !!dummy && !dummy.isDead;
  }

  /** World position of a live enemy, or null. */
  getEnemyPosition(handle: EntityHandle): { x: number; y: number; z: number } | null {
    const dummy = this.dummies.get(handle);
    if (!dummy || dummy.isDead) return null;
    return { x: dummy.position[0], y: dummy.position[1], z: dummy.position[2] };
  }

  /**
   * The scene object backing an enemy's visual, used to parent the elite aura
   * light. Null before the visual entity exists or after the enemy is culled.
   */
  getEnemyMesh(handle: EntityHandle): THREE.Object3D | null {
    const dummy = this.dummies.get(handle);
    if (!dummy?.visualEntityId) return null;
    return this.runtime?.getEntityRenderer()?.getMeshForEntity(dummy.visualEntityId) ?? null;
  }

  private applyHitFeedback(dummy: DummyEnemy): void {
    if (!dummy.visualEntityId) {
      return;
    }

    const mesh = this.runtime?.getEntityRenderer()?.getMeshForEntity(dummy.visualEntityId);
    if (!mesh) {
      return;
    }

    const baseScale = mesh.userData.baseScale ?? UNIT_SCALE;
    const flashAlpha = Math.max(0, Math.min(1, dummy.hitFlashTimer / 0.16));
    const pulse = flashAlpha * 0.18;
    const variant = getDummyEnemyVariant(dummy.variantId);

    // The traverse callback reads these from instance fields rather than closing
    // over locals. The callback was a fresh arrow per mob per frame, which is both
    // an allocation and a fresh function object � so `traverse` saw a different
    // callee identity every call and V8 could keep no feedback for it.
    this.hitFeedbackFlashAlpha = flashAlpha;
    this.hitFeedbackHitFlash = variant.hitFlash;

    mesh.scale.set(
      baseScale.x * (1 + pulse),
      baseScale.y * (1 + pulse * 0.8),
      baseScale.z * (1 + pulse),
    );

    mesh.traverse(this.hitFeedbackTraverse);
  }

  /**
   * `traverse` callback for {@link applyHitFeedback}, bound once.
   *
   * Reads `hitFeedbackFlashAlpha` / `hitFeedbackHitFlash`, which the caller sets
   * immediately before invoking `traverse`. `traverse` is synchronous and
   * depth-first, so there is no re-entrancy to worry about and no reason for the
   * values to travel as arguments.
   */
  private readonly hitFeedbackTraverse = (child: any): void => {
    const material = child?.material;
    if (!material) {
      return;
    }

    let materials: readonly unknown[];
    if (Array.isArray(material)) {
      // Already an array � iterate it directly. Wrapping it would allocate a
      // second array to hold one array.
      materials = material;
    } else {
      singleMaterialScratch[0] = material;
      materials = singleMaterialScratch;
    }

    const flashAlpha = this.hitFeedbackFlashAlpha;
    const hitFlash = this.hitFeedbackHitFlash;
    for (const currentMaterial of materials as any[]) {
      if (!('emissive' in currentMaterial)) {
        continue;
      }

      const baseEmissive = child.userData.baseEmissive ?? 0x000000;
      currentMaterial.emissive.setHex(flashAlpha > 0 ? hitFlash : baseEmissive);
      currentMaterial.emissiveIntensity = flashAlpha > 0
        ? 0.7 + flashAlpha * 2.2
        : (child.userData.baseEmissiveIntensity ?? currentMaterial.emissiveIntensity ?? 0);
    }
  };

  /**
   * The death: the body is thrown, topples, settles, and goes away with its head
   * still attached.
   *
   * WHAT THIS REPLACED, AND WHY THE REPLACEMENT IS NOT OPTIONAL
   * ----------------------------------------------------------
   * It used to detach the head into a pooled grey copy and shrink the body to
   * nothing over 0.42 s. Two things were wrong with that, and only one of them was
   * a bug.
   *
   * The colour: the pool head is `0x8c7a63` with no emissive, because the mob's own
   * `headMaterial` is `perEntityMaterial` and dies with the mob � a detached head
   * holding it renders with a disposed material. So the pool was given its own
   * material, and the price of that fix is that the head lying on the floor is a
   * different colour from the body it came off. That is not a shading bug; it is
   * the documented consequence of the ownership rule.
   *
   * The feature itself. Cutting the head off on every kill, whether or not the
   * player hit it there, was never what was asked for � and the leftover is the one
   * thing left on screen after the body has gone, so it is the only part of the
   * death anyone sees. A player reads it as "the model is broken", not as gore.
   *
   * So the death detaches NOTHING. The head now comes off when a shot resolves to
   * the head, along with the arms and legs, in `onEntityHit` � which is the version
   * of this that answers a question the player asked.
   *
   * WHY A FLIGHT AND NOT JUST A SHRINK
   * ----------------------------------
   * Scaling to zero from a standing start reads as a deletion, and the player is
   * looking straight at the mob they just killed. The mob has a physics body and a
   * collider that `killDummy` has already removed, and the visual synchroniser skips
   * dead records, so nothing else is writing this mesh � the integrator below owns
   * it outright and does not have to fight the ECS transform for it.
   *
   * The launch direction is away from the local player, taken from the mesh's own
   * world position, which is the position the body is actually drawn at. With no
   * player � an editor preview, a spectator session � it falls back to the body's
   * own facing rather than inventing a random one.
   *
   * The rotation pivot is the prefab origin, which sits at the SOLE. That is not
   * an approximation here, it is the right answer: a body that topples pivots on
   * its ankles. A corpse that levitated about its own centre would read as a
   * physics prop being shaken, not as something that fell over.
   */
  private updateDeathFeedback(
    dummy: DummyEnemy,
    dt: number,
    localPlayerPosition: { x: number; y: number; z: number } | null,
  ): void {
    // ONE delta for the whole death, and it is clamped.
    //
    // The clamp existed only on the flight integrator at first, while the two timers
    // ran on the raw frame delta. After a hitch � a tab switch, a long GC � the
    // timers would have advanced by the full hitch while the body had integrated a
    // tenth of it, so the corpse would be picked up mid-fade while still in the
    // air. Clamping both means the timer and the animation stay in lockstep and the
    // death always plays out in full, at the cost of a hitch stretching a 1.7 s
    // death a little. That is the right trade: a body that fades early is a visible
    // glitch, and a death that takes slightly longer is not.
    const step = Math.min(dt, 0.1);

    dummy.hitFlashTimer = Math.max(0, dummy.hitFlashTimer - step);
    dummy.staggerTimer = Math.max(0, dummy.staggerTimer - step);
    dummy.deathTimer -= step;
    dummy.corpseBlockerTimer = Math.max(0, (dummy.corpseBlockerTimer ?? 0) - step);

    if (dummy.visualEntityId) {
      const mesh = this.runtime?.getEntityRenderer()?.getMeshForEntity(dummy.visualEntityId);
      if (mesh) {
        this.stepDeathFlight(dummy, mesh, step, localPlayerPosition);

        // The fade is the LAST `DEATH_FADE_SECONDS` of the timer and runs on the
        // root, so the head � a child of it � shrinks with the body instead of
        // outliving it. Scale is read from `baseScale` because the prefab is built
        // at the mob's visual scale and a bare `1 - t` would snap a scaled mob to
        // full size on its last frame.
        const fade = Math.min(1, Math.max(0, dummy.deathTimer / DEATH_FADE_SECONDS));
        const baseScale = mesh.userData.baseScale ?? { x: 1, y: 1, z: 1 };
        if (fade < 1) {
          mesh.scale.set(baseScale.x * fade, baseScale.y * fade, baseScale.z * fade);
        }
      }
    }

    if (dummy.deathTimer > 0) {
      return;
    }

    // The body has finished its fade and the visual is about to be released.
    // The ground is freed HERE, on the same frame the corpse stops being drawn,
    // rather than at the moment of death: a reservation that expired earlier
    // would let a replacement stand on a corpse that is still on screen, and
    // one that expired later would just be a district that stays empty. With the
    // corpse now flying, that window is `DEATH_TOTAL_SECONDS` rather than 0.42 s,
    // so the reservation is held for as long as there is a body in the way.
    //
    // Ahead of the `pendingCleanup` bail so a body that was already handed to
    // cleanup on an earlier frame still drops the reservation.
    dummy.corpseReserved = false;

    if (dummy.pendingCleanup) {
      // The body is still a separation blocker, but its KERNEL entity is already
      // gone and its visual is released � so this record is now pure bookkeeping
      // that nobody will ever read again.
      //
      // The guard used to be permanently false, and corpses accumulated in this map
      // for the whole life of the system: `deathTimer` was 0.42 and
      // `corpseBlockerTimer` was 0.75, so the flush popped the handle on the frame
      // the collapse finished while the blocker still had a third of a second to
      // run, `flushPendingKernelCleanupHandles` deleted only on
      // `corpseBlockerTimer <= 0`, and the record stayed in `this.dummies` forever �
      // dead, inert, and still counted by `getDummyCounts()`. A player killing
      // things in a horde watched the dead tally climb and never fall.
      //
      // `killDummy` now sets both timers from the same constant, so the blocker
      // reaches zero on exactly the frame the fade ends and this branch fires.
      if ((dummy.corpseBlockerTimer ?? 0) <= 0) {
        this.dummies.delete(dummy.handle);
      }
      return;
    }

    dummy.pendingCleanup = true;
    this.disposeDummyVisuals(dummy);
    this.pendingKernelCleanupHandles.push(dummy.handle);
  }

  /**
   * The launch, and then every frame of the fall after it.
   *
   * One method rather than a separate initialiser because the first call IS the
   * launch: `deathFlight` being absent is what distinguishes frame one from the rest,
   * and there is no other state to keep in step with it.
   *
   * SEMI-IMPLICIT EULER, in this order: velocity is integrated against gravity
   * BEFORE it moves the position. The explicit form would evaluate the fall against
   * the position the body has already left, which makes the height of the first
   * bounce a function of where in the frame the integration happens � the same
   * argument `FrontierGroundDropSystem` uses for the same reason.
   *
   * The planar velocity is taken from the direction only, never accumulated from
   * the body's live momentum. `killDummy` has already zeroed the kernel velocity,
   * so there is no honest momentum left to inherit, and a corpse that inherited the
   * separation impulses it died inside would be flung across the arena.
   *
   * POSITION AND ROTATION DECIDE SEPARATELY, and they must. Position is a
   * simulation that ends when the body stops moving. Rotation is a controller
   * running to a target � the prone angle � and it keeps running after the position
   * integrator has retired. Tying them together was the obvious first cut and it is
   * wrong: a body whose sliding stopped first would freeze mid-topple and stand in
   * the arena at forty degrees, which is the one image this whole feature must not
   * produce.
   */
  private stepDeathFlight(
    dummy: DummyEnemy,
    mesh: THREE.Object3D,
    dt: number,
    localPlayerPosition: { x: number; y: number; z: number } | null,
  ): void {
    // Already clamped by `updateDeathFeedback` � the clamp lives at the top of the
    // death so that the timers and this integrator cannot disagree about how much
    // time a frame was worth.
    const step = dt;

    let flight = dummy.deathFlight;
    if (!flight) {
      flight = this.launchDeathFlight(dummy, mesh, localPlayerPosition);
      dummy.deathFlight = flight;
    }

    this.stepDeathRotation(mesh, flight, step);

    if (flight.resting) {
      return;
    }

    // Gravity first, then the move � see the method header.
    flight.vy -= DEATH_FLIGHT_GRAVITY * step;

    mesh.position.x += flight.vx * step;
    mesh.position.y += flight.vy * step;
    mesh.position.z += flight.vz * step;

    if (mesh.position.y <= flight.groundY) {
      mesh.position.y = flight.groundY;
      if (flight.vy < -DEATH_FLIGHT_REST_VERTICAL) {
        flight.vy = -flight.vy * DEATH_FLIGHT_RESTITUTION;
      } else {
        flight.vy = 0;
      }
      flight.vx *= DEATH_FLIGHT_FRICTION;
      flight.vz *= DEATH_FLIGHT_FRICTION;

      // Grounded and slow: the body has stopped sliding and there is nothing left
      // to integrate. This is what keeps a corpse that outlives its flight from
      // paying for the position integrator on every remaining frame of its fade.
      if (planarDistance(flight.vx, flight.vz) <= DEATH_FLIGHT_REST_SPEED && flight.vy === 0) {
        flight.resting = true;
      }
    }

    // A NaN that reaches the mesh is not recoverable by continuing: the body has no
    // position any more, so the integrator has nothing left to integrate from. It is
    // recoverable by REPAIRING, which is what this does � park the corpse back on
    // the ground it already knows about and stop.
    //
    // The first version of this handler did `dummy.deathFlight = undefined`, on the
    // reasoning that dropping the record would drop the problem. It does the exact
    // opposite: `undefined` is what `stepDeathFlight` reads as "first frame", so the
    // corpse was relaunched from the ground with a fresh impulse and full pop, and
    // flew a second time. A recovery path that fires the thing it is recovering from
    // is worse than no recovery path, because it also looks like it worked.
    if (!Number.isFinite(mesh.position.x) || !Number.isFinite(mesh.position.y) || !Number.isFinite(mesh.position.z)) {
      mesh.position.set(mesh.position.x || 0, flight.groundY, mesh.position.z || 0);
      flight.vx = 0;
      flight.vy = 0;
      flight.vz = 0;
      flight.pitch = flight.pronePitch;
      flight.roll = 0;
      flight.resting = true;
    }
  }

  /**
   * The topple. One controller per axis, each pulling its angle toward a fixed
   * target, each rate capped so the start of the fall is fast and the end of it
   * decelerates.
   *
   * Why the pitch target is �90� and not 180�: the prefab's origin is at the sole,
   * so a quarter turn about the forward axis lays the body face down along the
   * ground with its feet still at the pivot. A half turn would put the feet at head
   * height and the head where the feet were � a body standing on its head, which is
   * a different and much less restful image.
   *
   * `mesh.rotation.order` is 'YXZ' so this composes in the body's own frame: the
   * yaw is the facing it died with and neither fall axis rotates the body away from
   * the direction it was thrown. The live visual synchroniser sets the same order,
   * with the same reason, on the same field.
   */
  private stepDeathRotation(mesh: THREE.Object3D, flight: DeathFlight, step: number): void {
    // `Math.min`/`Math.max` rather than a named clamp helper: this file has no
    // local one, and a one-line clamp is not worth an import that would have to
    // resolve to the same two functions.
    const pitchRate = Math.max(
      -DEATH_FLIGHT_SPIN_MAX,
      Math.min(DEATH_FLIGHT_SPIN_MAX, (flight.pronePitch - flight.pitch) * DEATH_FLIGHT_PITCH_STIFFNESS),
    );
    flight.pitch += pitchRate * step;

    const rollRate = Math.max(
      -DEATH_FLIGHT_SPIN_MAX,
      Math.min(DEATH_FLIGHT_SPIN_MAX, -flight.roll * DEATH_FLIGHT_ROLL_STIFFNESS),
    );
    flight.roll += rollRate * step;

    mesh.rotation.order = 'YXZ';
    mesh.rotation.x = flight.pitch;
    mesh.rotation.z = flight.roll;
  }

  /**
   * Builds the flight record: where the body goes, how hard, and which way it falls.
   *
   * The ground is the collision authority when one is bound and the body's own Y
   * when one is not. That is two sources rather than three on purpose. The severed
   * head module also consulted `TerrainHeightProvider`, but the split there was
   * needed because a head flies far from where its body was � it can cross a height
   * cell boundary and needs the terrain under the point it is over, not the point it
   * left from. A corpse stays where it fell: over the spot it was standing, where the
   * authority answer and its own feet agree. The mode that has terrain is the mode
   * that binds the authority, and the mode with neither has a flat arena floor, so
   * the third source would never have answered anything this one does not.
   */
  private launchDeathFlight(
    dummy: DummyEnemy,
    mesh: THREE.Object3D,
    localPlayerPosition: { x: number; y: number; z: number } | null,
  ): DeathFlight {
    let dirX = 0;
    let dirZ = 0;
    if (localPlayerPosition) {
      dirX = mesh.position.x - localPlayerPosition.x;
      dirZ = mesh.position.z - localPlayerPosition.z;
    } else {
      // No player to be pushed away from, so it falls the way it was looking. The
      // prefab's forward is +Z at yaw 0, which is the same convention
      // `sync()`'s `atan2(dx, dz)` facing resolves to.
      const yaw = mesh.rotation.y;
      dirX = Math.sin(yaw);
      dirZ = Math.cos(yaw);
    }

    const length = planarDistance(dirX, dirZ);
    if (length > 1e-4) {
      dirX /= length;
      dirZ /= length;
    } else {
      // Exactly on top of the player: any direction is as good as any other, and
      // dividing by a near-zero length would produce a launch at infinity.
      dirX = 1;
      dirZ = 0;
    }

    // The variant's own walk speed, so the throw matches the mob. Read through the
    // same resolver the spawner used rather than a second table of speeds.
    const variant = getDummyEnemyVariant(dummy.variantId);
    const speed = Math.min(DEATH_LAUNCH_MAX, (variant.moveSpeed || 2) * DEATH_LAUNCH_SCALE);

    // Which way it goes over. The sign is the handle's parity rather than a random
    // number, so a wave dying on the same frame does not fall as one organism �
    // which is the same reason the arm swing and the walk cycle both scatter their
    // phase off the handle. Half fall forward and half fall backward, and both land
    // flat, because the roll axis brings the sideways axis back to level on its own.
    const pronePitch = (dummy.handle % 2 === 0 ? 1 : -1) * (Math.PI * 0.5);

    const sampled = this.collisionAuthoritySystem?.getTerrainHeightAt?.(mesh.position.x, mesh.position.z);
    const groundY = typeof sampled === 'number' && Number.isFinite(sampled)
      ? sampled
      : mesh.position.y;

    return {
      vx: dirX * speed,
      vz: dirZ * speed,
      vy: DEATH_LAUNCH_UP,
      pitch: 0,
      roll: 0,
      pronePitch,
      groundY,
      resting: false,
    };
  }

  private disposeDummyVisuals(dummy: DummyEnemy): void {
    // Drop the cached scene object so the per-frame visual sync can never
    // write into a disposed mesh.
    dummy.visualMesh = null;
    if (dummy.visualEntityId) {
      this.physicsSystem?.removeBody(dummy.visualEntityId);
      this.collisionAuthoritySystem?.removeDynamicCollider(dummy.visualEntityId);
      this.healthSystem?.unregister?.(dummy.visualEntityId);
      // Cleared BEFORE `visualEntityId` is nulled, and in the same place the
      // entity is destroyed: the heal port's reverse index has exactly one
      // removal site per visual id, so it cannot outlive the entity it names.
      this.dummyByVisualEntityId.delete(dummy.visualEntityId);
      this.entityManager?.destroyEntity?.(dummy.visualEntityId);
      dummy.visualEntityId = null;
      dummy.visualEntity = null;
    }

    if (dummy.shotEffectEntityId) {
      this.entityManager?.destroyEntity?.(dummy.shotEffectEntityId);
      dummy.shotEffectEntityId = null;
    }
  }

  private destroyDummy(dummy: DummyEnemy): void {
    this.disposeDummyVisuals(dummy);
    if (this.kernel.entities.getDenseIndex(dummy.handle) >= 0) {
      this.kernel.destroyEntity(dummy.handle);
    }
  }

  private flushPendingKernelCleanupHandles(): void {
    if (this.pendingKernelCleanupHandles.length === 0) {
      return;
    }

    const handles = this.pendingKernelCleanupHandles;
    this.pendingKernelCleanupHandles = [];

    for (const handle of handles) {
      // The kernel entity is released INDEPENDENTLY of the bookkeeping record.
      //
      // The `if (!dummy) continue` that used to sit above this line meant that a
      // handle whose record had already been removed never reached
      // `destroyEntity` � and the kernel dense slot leaked for the rest of the
      // session. `despawnDummiesBySource` removes the record on its way out and
      // then queues the handle, so that is not a hypothetical branch: it is the
      // zone-change path, and it leaked one kernel entity per mob, per zone
      // change, for the entire life of the system.
      //
      // The two lifetimes are genuinely different and were conflated into one
      // guard. The kernel slot is a hard, bounded resource � a leak there is
      // unrecoverable � while the dummy record is a convenience map that the
      // corpse-blocker window is entitled to keep for a while.
      //
      // That window is no longer the hazard it used to be. `deathTimer` was 0.42
      // and `corpseBlockerTimer` was 0.75, so the handle was queued on the frame the
      // collapse finished while the blocker still had a third of a second left � a
      // guard reading `corpseBlockerTimer <= 0` was false on the only frame this
      // code ever runs for that handle. `killDummy` now derives both from
      // `DEATH_TOTAL_SECONDS`, so they expire together and the record is collected
      // on the same frame it is queued. The kernel-slot guard below is the one that
      // matters; this comment is here because the mismatch it describes is exactly
      // the kind of thing that gets re-introduced by someone tidying the timers.
      if (this.kernel.entities.getDenseIndex(handle) >= 0) {
        this.kernel.destroyEntity(handle);
      }
      const dummy = this.dummies.get(handle);
      if (dummy) {
        dummy.denseIndex = -1;
        // The record is deleted by `updateDeathFeedback` once the corpse-blocker
        // window closes, NOT here. This flush runs on the frame the death
        // animation ends (0.42 s) and the blocker runs to 0.75 s, so a guard here
        // is false on the only frame this code ever executes for that handle �
        // which is how corpses piled up in `this.dummies` for the entire life of
        // the system. The handle is popped from the pending list above regardless,
        // so there is no second chance at it here.
      }
    }
  }
}

// -- Enemy collision geometry -----------------------------------------------

/**
 * Visual half-width of a 1x mob, in meters.
 *
 * Taken from the ECS collider `createVisualEntity` builds
 * (`createBoxCollider(1.19, 2.04, 1.19)`), so the collision box and the mesh
 * collider are derived from ONE number. Two independent literals is how they
 * drift apart in the first place.
 */
const ENEMY_HALF_WIDTH = 0.595;

/**
 * Visual half-height of a 1x mob, in meters. The body spans 0 .. 2.04 from the
 * feet, so the centre sits at half this.
 */
const ENEMY_HALF_HEIGHT = 1.02;

/**
 * How much of the silhouette multiplier a mob's WIDTH follows.
 *
 * 0.45, and the damping is the point. Scaling width by the full multiplier turns
 * a 2.2x brute into a 3.4 m wide box, and a ring of those is a wall: the tanks
 * stop each other from ever reaching the player and the pack grinds in place.
 * A brute should read as taller and bulkier, not as a bus.
 */
const WIDTH_SCALE_DAMPING = 0.45;

/**
 * How much the collision box is INSET from the mesh, as a fraction of width.
 *
 * Slightly under 1 so a mob stops being solid a few centimetres BEFORE it looks
 * like it is touching you. The old 0.77 half-extent sat ~30 % OUTSIDE the 0.595
 * mesh, so every mob pushed the player from a visible distance; fifty of those
 * is a constant shove with no attacker attached to it, which is exactly the
 * "the pack is shoving me, not hitting me" report.
 */
const WIDTH_INSET = 0.88;

/**
 * Where along the body's height the projectile-overlap sphere sits, as a
 * fraction. Mid-chest: a sphere at the feet misses bolts aimed at the body, and
 * one at the head misses bolts aimed at the legs.
 */
const TORSO_HEIGHT_FRACTION = 0.5;

/**
 * Result of {@link DummyEnemySystem.applyLeash}, written into a shared scratch
 * instead of returned.
 *
 * `applyLeash` returns on three paths, and all three were object literals. It is
 * called twice per mob per frame � once on the reduced tier, once on the active
 * tier � so that was one to two allocations per mob per frame, which at 50 mobs
 * is up to 6000 a second for a three-number result.
 *
 * Same trade as `enemyCollisionBox` below: the caller reads `x`, `z` and
 * `clamped` before the next call, so one shared object is sufficient. Both call
 * sites already consume the value immediately � see `:2986` and `:3746`.
 */
const leashResultScratch: { x: number; z: number; clamped: boolean } = {
  x: 0,
  z: 0,
  clamped: false,
};

/**
 * Reusable collision-authority entries, one per live mob.
 *
 * Grows on demand and never shrinks: the population peaks at some frame and then
 * fluctuates, so a shrink-and-regrow would allocate exactly when the peak is
 * being sustained. A `Vec3` here is a plain `{ x, y, z }` triple � the callee
 * spreads both fields into its own persistent Map value, so it never retains
 * these objects and reuse cannot alias.
 */
const casEntryPool: Array<{ id: string; position: Vec3; halfExtents: Vec3 }> = [];

/**
 * This frame's collision-authority entries, cleared with `length = 0` so the
 * backing store survives.
 *
 * Module scope, matching {@link leashResultScratch} and
 * {@link collisionBoxScratch}. Two `DummyEnemySystem` instances cannot interleave
 * inside one synchronous `update()`, and the array is always drained by
 * `batchUpsertDynamicColliders` before `update()` returns.
 */
const casEntries: Array<{ id: string; position: Vec3; halfExtents: Vec3 }> = [];

/**
 * Neutral scale, used when a mesh carries no recorded `baseScale`.
 *
 * A literal here was one object per mob per frame for every prefab that never
 * sets one. Frozen because it is shared and should never be written.
 */
const UNIT_SCALE: Readonly<{ x: number; y: number; z: number }> = Object.freeze({ x: 1, y: 1, z: 1 });

/**
 * Reusable single-material wrapper for `applyHitFeedback`.
 *
 * `THREE.Object3D.material` is `Material | Material[]`, so the single-material
 * case has to be turned into something iterable. Wrapping it in a fresh
 * `[material]` allocated **one array per child node per mob per frame** � and a
 * dummy prefab is a procedurally assembled group of roughly ten nodes, so 50
 * mobs is ~500 arrays a frame, 30 000 a second, to iterate exactly one element.
 */
const singleMaterialScratch: unknown[] = [null];

/**
 * The reusable entry record at `index`, created on first use.
 *
 * Field writes happen at the call site rather than through a helper that takes
 * the numbers, because a helper taking 7 arguments and returning the record it
 * just wrote saves nothing over inlining the writes.
 */
function casEntrySlot(index: number): { id: string; position: Vec3; halfExtents: Vec3 } {
  const existing = casEntryPool[index];
  if (existing !== undefined) {
    return existing;
  }
  const created = {
    id: '',
    position: { x: 0, y: 0, z: 0 } as Vec3,
    halfExtents: { x: 0, y: 0, z: 0 } as Vec3,
  };
  casEntryPool[index] = created;
  return created;
}

/**
 * Planar (XZ) distance between two offsets.
 *
 * WHY NOT `Math.hypot`
 * --------------------
 * `Math.hypot` is **variadic**: it accepts any number of arguments and is
 * specified to be overflow- and underflow-safe, which it achieves by scaling its
 * inputs by the largest magnitude before squaring and unscaling afterwards. That
 * is genuinely more work than the arithmetic it replaces � it is a builtin call
 * with a loop and two divisions in it, not a multiply-add and a square root.
 *
 * The engine called it 13 times, several of them per mob per frame on the chase,
 * wander, circler, hold, walkability-slide and death-flight branches. That is a
 * few million variadic builtin calls a second at pack sizes.
 *
 * WHAT IS GIVEN UP, AND WHY IT DOES NOT MATTER HERE
 * -------------------------------------------------
 * The safety `hypot` provides is real: for `x` near `1e308`,
 * `Math.sqrt(x * x + y * y)` is `Infinity` where `hypot` is `1e308`. Squaring
 * overflows above roughly `1e154`.
 *
 * Every argument at all 13 sites is a planar world offset or a velocity delta �
 * metres, in a world a few kilometres across. The largest conceivable magnitude is
 * orders of magnitude below `1e154`, so the overflow case is unreachable and the
 * underflow case (values below `1e-162`) is equally unreachable. Paying for
 * protection against inputs the engine cannot produce is not free robustness; it
 * is just cost.
 *
 * A three-dimensional distance somewhere in this file WOULD need `hypot`, or at
 * least an explicit overflow argument. This helper is planar-only so that the
 * next caller cannot reach for it by accident and get a silently different
 * overflow behaviour than the line it replaced.
 */
function planarDistance(dx: number, dz: number): number {
  return Math.sqrt(dx * dx + dz * dz);
}

/**
 * Half-width and half-height of an enemy's collision box, in meters.
 */
interface EnemyCollisionBox {
  halfWidth: number;
  halfHeight: number;
}

/**
 * The collision box a mob occupies, derived from its VISUAL collider.
 *
 * Zero allocation: a shared scratch is returned and the call site reads both
 * fields before the next call. This runs once per mob per frame, so an object
 * literal here would be one allocation per mob per frame.
 */
const collisionBoxScratch: EnemyCollisionBox = { halfWidth: 0, halfHeight: 0 };

function enemyCollisionBox(visualScale: number): EnemyCollisionBox {
  const scale = Number.isFinite(visualScale) && visualScale > 0 ? visualScale : 1;
  const widthScale = 1 + (scale - 1) * WIDTH_SCALE_DAMPING;
  collisionBoxScratch.halfWidth = ENEMY_HALF_WIDTH * widthScale * WIDTH_INSET;
  collisionBoxScratch.halfHeight = ENEMY_HALF_HEIGHT * scale;
  return collisionBoxScratch;
}
