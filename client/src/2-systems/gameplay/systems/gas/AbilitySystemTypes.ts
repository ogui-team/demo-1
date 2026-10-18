/**
 * AbilitySystemTypes.ts
 * ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
 *
 * All interfaces and types formerly defined inline in AbilitySystem.ts,
 * extracted so the simulation file is not a wall of type declarations. No
 * behaviour changes — every field, docblock and type member is identical.
 */

import type { Vector3 } from '@engine/1-kernel/core/public-api';
import type { EquipSlot, DamageType, ProjectileMotion } from './CombatTypes';
import type { DataRegistry } from './DataRegistry';
import type { EntityAttributeStore } from './AttributeContainer';

/** Server-authoritative gameplay command transport, injected by the runtime. */
export type GameplayCommandTransport = any;

/**
 * Runtime surface consumed by this system. Declared locally so the 2-systems
 * layer never imports from 4-runtime (unidirectional layering); the bootstrap
 * layer injects the concrete implementation at construction time.
 */
export interface AbilityRuntimeSurface {
  getEntityRenderer(): { syncEntity(entity: unknown): void } | null | undefined;
}

export interface AbilityEntityAdapter {
  id: string;
  addComponent(component: { name: string; data: unknown }): void;
  getComponent(componentName: string): { name: string; data: any } | undefined;
  setPosition(position: Vector3): void;
  getPosition(): Vector3;
}

export interface EntityManagerAdapter {
  createEntity(entityType: string, config: { position: Vector3; rotation: Vector3 }): AbilityEntityAdapter;
  getEntity(entityId: string): AbilityEntityAdapter | undefined;
  getEntities(): Iterable<AbilityEntityAdapter>;
  destroyEntity(entityId: string): void;
}

export interface PhysicsBodyAdapter {
  position: Vector3;
  velocity?: Vector3;
  gravityScale?: number;
  isStatic?: boolean;
}

export interface PhysicsSystemAdapter {
  raycastFirst(origin: Vector3, direction: Vector3, options: { maxDistance: number; layerMask?: string[]; ignore?: string[] }): { entityId: string; point: Vector3 } | null;
  addBody(id: string, config: { shape: 'aabb' | 'sphere'; halfExtents?: Vector3; radius?: number; layer?: string; isStatic?: boolean; isTrigger?: boolean; isSensor?: boolean }): void;
  getBody(id: string): PhysicsBodyAdapter | undefined;
  overlapSphere(center: Vector3, radius: number, layers: string[]): string[];
  overlapRing(center: Vector3, innerRadius: number, outerRadius: number, query: { layerMask: string[]; ignore?: string[] }): string[];
  overlapCone(center: Vector3, direction: Vector3, range: number, angleDeg: number, query: { layerMask: string[]; ignore?: string[] }): string[];
  overlapSphereFiltered(center: Vector3, radius: number, query: { layerMask: string[]; ignore?: string[] }): string[];
  removeBody(id: string): void;
}

export interface HealthSystemAdapter {
  /**
   * `isCrit` is the report of a crit roll the CALLER already made — see
   * `_applyCrit`, which is the only thing in this file that can produce one.
   * Optional here for the same reason it is optional on the concrete system:
   * a mount that predates crit reporting passes nothing, and absent means
   * "not a crit" rather than "unknown".
   */
  applyDamage(targetId: string, opts: { amount: number; type?: string; sourceId?: string; isCrit?: boolean }): number;
  get?(targetId: string): { hp: number; maxHp: number; isDead?: boolean } | undefined;
}

export interface EffectSystemAdapter {
  hasTag(entityId: string, tag: string): boolean;
  apply(entityId: string, effectId: string, sourceId: string, magnitude?: number): void;
}

export interface ItemInstanceSystemAdapter {
  getActiveAbilityId(casterId: string, slot: EquipSlot): string | null;
  consumeAmmo(casterId: string, slot: EquipSlot, amount: number): boolean;
  /**
   * Every equipped item's grant set, flattened across the equip slots.
   *
   * OPTIONAL, and the system works without it: a build whose adapter predates
   * item-granted abilities has no granted abilities to register, and treating
   * an absent method as "none granted" keeps the mount working rather than
   * making it a hard dependency. It is optional precisely because the mount is
   * a structural interface and this file cannot see whether the concrete system
   * implements it.
   */
  getAllGrantedAbilities?(casterId: string): Array<{
    itemUuid: string;
    templateId: string;
    abilityIds: string[];
  }>;
  /**
   * Everything worn that should answer to a button — grants PLUS the item's own
   * active ability.
   *
   * OPTIONAL, and distinct from `getAllGrantedAbilities` on purpose. The grant
   * map asks what an item OWNS; the input map asks what a press DOES. A weapon
   * owns nothing and does everything, so reading the grants here would leave the
   * priority comparison with one participant and every ability beating every
   * weapon.
   *
   * Optional because an adapter without it degrades to "only granted abilities
   * are armable", which is the pre-existing behaviour rather than a crash.
   */
  getAllArmedAbilities?(casterId: string): Array<{
    itemUuid: string;
    templateId: string;
    abilityIds: string[];
  }>;
}

// ─── Internal state types ───────────────────────────────────────────────

export interface CooldownEntry {
  /** Seconds remaining until the ability can be used again. */
  remaining: number;
}

export interface ActiveProjectile {
  id:           string;
  casterId:     string;
  casterEntityId?: string | null;
  abilityId:    string;
  position:     Vector3;
  direction:    Vector3;
  speed:        number;
  damage:       number;
  damageType:   DamageType;
  splashRadius: number;
  splashDamage: number;
  lifetime:     number;
  age:          number;
  /**
   * Metres flown since spawn. Tracked separately from `age` because the
   * anti-sniping cap is a DISTANCE rule, not a time rule: a slow grenade and
   * a fast fireball must both despawn at 20 m, and a time cap would let the
   * slow one travel three times as far. Incremented by `speed * dt` in the
   * update loop, which is exact for the constant-speed integration used here.
   */
  distanceTravelled: number;
  visualEntityId: string | null;

  // ── Motion ────────────────────────────────────────────────────────────
  /**
   * Movement model. RESOLVED ONCE at spawn into a field, never re-read from the
   * template: the update loop runs this for every projectile on every frame, and
   * a registry lookup there would be the single hottest map access in the file.
   */
  motion:         ProjectileMotion;
  /** Collision/contact radius. Formerly hard-coded 0.2 for every projectile. */
  radius:         number;
  /**
   * `homing`: radians per second, pre-converted from the authored degrees.
   */
  turnRate:       number;
  /** `homing`: search radius in meters. */
  homingRadius:   number;
  /** `homing`: current steering target, or null when the missile is coasting. */
  targetId:       string | null;
  /**
   * `homing`: seconds of un-acquired flight still tolerated before giving up.
   * Counts UP while `targetId` is null and counts the missile's whole life when
   * it exceeds the budget, at which point the missile flies straight.
   */
  lostTargetAge:  number;
  /** `homing`: the budget `lostTargetAge` is compared against. */
  loseTargetBudget: number;
  /** `orbit`: current angle in radians, advanced every frame. */
  orbitAngle:     number;
  /** `orbit`: advance rate in radians per second, signed. */
  orbitRate:      number;
  /** `orbit`: radius in meters. */
  orbitRadius:    number;
  /** `orbit`: height above the caster, in meters. */
  orbitHeight:    number;
  /** `anchor`: offset in the caster's local frame. */
  anchorOffset:   { x: number; y: number; z: number };
  /** `anchor`: whether `anchorOffset` rotates with the caster's aim. */
  anchorFollowsFacing: boolean;

  // ── Contact and lifecycle ─────────────────────────────────────────────
  /**
   * Remaining contacts before this projectile expires.
   *
   * `Number.POSITIVE_INFINITY` for an unbounded-contact projectile (an orbiting
   * ward), which is what makes the decrement in the update loop safe without a
   * branch: `Infinity - 1` is still `Infinity`. The authored `maxHits: 0` is
   * therefore NOT stored here as 0, because every consumer treats 0 as "spent"
   * and a ward would die on the first touch.
   */
  hitsRemaining:  number;
  /**
   * True when contact never expires this projectile. Carried separately from
   * `hitsRemaining` because the update loop uses it to decide whether to spawn
   * impact VFX, and a `Infinity` check there would read as a clever trick rather
   * than as the intent it is.
   */
  maxHitsUnbounded: boolean;
  /** Resolved travel-cap policy; `false` exempts loop and anchor motions. */
  obeyTravelCap:  boolean;

  // ── Emit ──────────────────────────────────────────────────────────────
  /**
   * Seconds until the next emitted shot, or 0 when this projectile does not
   * emit. NOT -1: the emit step gates on `emitAbilityId === null` first, and a
   * 0 here would read as "due now" to any code that checked the timer alone.
   */
  emitTimer:      number;
  emitInterval:   number;
  emitAbilityId:  string | null;
  emitRemaining:  number;
  emitDirection:  { x: number; y: number; z: number };

  /**
   * The item that granted the ability that made this projectile, or null.
   *
   * The cleanup key: `releaseItemAbilities(itemId)` despawns every projectile
   * carrying this string, in the same frame the unequip is observed, so an
   * orbiting ward cannot outlive the item that spawned it.
   */
  sourceItemId:   string | null;
  /**
   * Why this projectile is being despawned, set at the despawn site.
   *
   * Diagnostics only, and it exists because the candidates all push the same id
   * into the same `expiredProj` array. Reading afterwards cannot tell a shard that
   * found its target from a shard that spawned inside a wall, and those two need
   * completely different fixes. `probeProjectiles` reads it.
   */
  expiredBy:      string | null;
}

export interface ActiveAoEZone {
  id:          string;
  casterId:    string;
  casterEntityId?: string | null;
  abilityId:   string;
  center:      Vector3;
  radius:      number;
  shape:       'sphere' | 'ring' | 'cone';
  innerRadius: number;
  coneRange:    number;
  coneAngleDeg:number;
  direction:   Vector3;
  damage:      number;
  damageType:  DamageType;
  duration:    number;     // -1 = instant (already applied)
  age:         number;
  tickInterval:number;
  tickTimer:   number;
  onHitEffectIds: string[];
  falloff:     'linear' | 'none';
  /**
   * The item that granted the ability, or null. Set for authored zones and, via
   * the ability that spawned them, for reaction-made hazards.
   */
  sourceItemId: string | null;
}

export interface ActiveSummon {
  entityId:    string;
  casterId:    string;
  abilityId:   string;
  lifetime:    number;    // -1 = permanent until killed
  age:         number;
  /**
   * The item that granted the ability, or null.
   *
   * Present because `releaseItemWorldObjects` cleans projectiles and AoE zones
   * but would otherwise pass straight over a summon: an item-granted golem
   * standing in the room after the item was unequipped is the same leak the
   * whole field exists to close, and leaving it out would make the guarantee
   * read as complete while being true for two of three world-object kinds.
   */
  sourceItemId: string | null;
}

// ─── Public surface ───────────────────────────────────────────────────

export interface AbilitySystemConfig {
  registry:      DataRegistry;
  attributes:    EntityAttributeStore;
  effects:       EffectSystemAdapter;
  items:         ItemInstanceSystemAdapter;
  physics:       PhysicsSystemAdapter;
  health:        HealthSystemAdapter;
  entityManager: EntityManagerAdapter;
  multiplayer?:  GameplayCommandTransport;
  enableLogging?: boolean;
  runtime?:      AbilityRuntimeSurface;
}

export type AbilityAnimationSink = (casterId: string, abilityId: string, clip: string) => void;

export interface AbilityMovementIntent {
  horizontalImpulse: number;
  direction: Vector3;
}

export type AbilityMovementIntentSink = (casterId: string, abilityId: string, intent: AbilityMovementIntent) => void;
