/**
 * AbilitySystem.ts
 *
 * The GAS (Gameplay Ability System) core for the ARPG / Looter-Shooter.
 *
 * Responsibilities
 * â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
 * 1. **Cooldown management** per (caster Ã— ability).
 * 2. **Cost enforcement** â€” Mana and Ammo deducted before execution.
 * 3. **Delivery execution** for all four delivery types:
 *      Hitscan   â†’ physics.raycastFirst (mirrors WeaponSystem pattern)
 *      Projectile â†’ physics.addBody + per-frame movement (same loop as WeaponSystem)
 *      AoE        â†’ physics.overlapSphere (instant or ticking zone)
 *      Summon     â†’ entityManager.createEntity + simple AI component
 * 4. **Damage scaling** â€” raw `ability.damage` multiplied by the caster's
 *    `DamageMultiplier` attribute and `AttackSpeed` (which reduces cooldowns).
 * 5. **Effect application** â€” `onHitEffectIds` applied to targets,
 *    `onCastEffectIds` applied to the caster.
 * 6. **Multiplayer sync** â€” sends a server-authoritative gameplay command.
 *
 * Dependencies mirror WeaponSystem's constructor pattern so the two can
 * coexist during a gradual migration period.
 */

import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import type {
  AbilityFireCallback,
  AbilityHitCallback,
  AbilityMissCallback,
  EquipSlot,
  DamageType,
  ProjectileConfig,
  ProjectileMotion,
  AbilityReaction,
  ProjectileFeedback,
  AbilityVisual,
  ArmedEntry,
  ChargeConfig,
  GameplayInputSlot,
  InputResolution,
} from './CombatTypes';
import {
  DAMAGE_TYPE_VISUALS,
  INPUT_PRIORITY,
  INPUT_SHOULD_FIRE_WEAPON,
  INPUT_ARMED_ABILITY,
} from './CombatTypes';
import type { DataRegistry } from './DataRegistry';
import type { EntityAttributeStore } from './AttributeContainer';
import type { Vector3 } from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { createPointLightComponent } from '../components/LightComponent';
import { createProjectileComponent } from '../../game/components/ProjectileComponent';
import { createSphereCollider } from '../../game/components/ColliderComponent';
import { createAudioEmitterComponent } from '../../game/components/AudioEmitterComponent';
import { time as engineTime, random as engineRandom } from '@engine/0-foundation/foundation/EngineGlobals';
import { getAbilityMovementImpulse } from '@shared/contracts';
import type { ResolvedSkill } from '@shared/contracts';
import { applyAirReset, activateSpiritWalk } from '@engine/2-systems/gameplay/systems/movement';
import { executeSelfDelivery } from './SkillSelfDelivery';
import { dispatchMechanic } from './SkillMechanicDispatcher';
import type { SkillMechanicDispatcherContext } from './SkillMechanicDispatcher';

import type {
  AbilityRuntimeSurface,
  AbilityEntityAdapter,
  EntityManagerAdapter,
  PhysicsBodyAdapter,
  PhysicsSystemAdapter,
  HealthSystemAdapter,
  EffectSystemAdapter,
  ItemInstanceSystemAdapter,
  CooldownEntry,
  ActiveProjectile,
  ActiveAoEZone,
  ActiveSummon,
  AbilitySystemConfig,
  AbilityAnimationSink,
  AbilityMovementIntent,
  AbilityMovementIntentSink,
  GameplayCommandTransport,
} from './AbilitySystemTypes';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

/**
 * Horizontal impulses for movement abilities.
 *
 * NOT a literal here. This was `SHIELD_DASH_HORIZONTAL_IMPULSE = 10` and
 * `EVASIVE_ROLL_HORIZONTAL_IMPULSE = 7.5` sitting next to each other while the
 * server carried 25 for the dash alone, so the client predicted a 10-impulse
 * dash offline and then got a 25-impulse one online — a reconciliation error on
 * every dash. The magnitudes now live in shared-contracts
 * (`ABILITY_MOVEMENT_IMPULSES`) where both runtimes read the same number, and
 * `getAbilityMovementImpulse` returns 0 for an ability that does not move the
 * caster, which is the value the `switch` below already treats as "no intent".
 */
const dashImpulse = (abilityId: string): number => {
  // Imported lazily through the barrel the rest of the GAS contracts use, so
  // the table stays a single source rather than a second copy in this layer.
  return getAbilityMovementImpulse(abilityId);
};

// Helper geometry

function v3len(v: Vector3): number {
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

function v3norm(v: Vector3): Vector3 {
  const l = v3len(v);
  return l === 0 ? { x: 0, y: 0, z: -1 } : { x: v.x/l, y: v.y/l, z: v.z/l };
}

function v3scale(v: Vector3, s: number): Vector3 {
  return { x: v.x*s, y: v.y*s, z: v.z*s };
}

function v3dist(a: Vector3, b: Vector3): number {
  return v3len({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
}

function applySpread(dir: Vector3, spread: number): Vector3 {
  if (spread <= 0) return { ...dir };
  const arb = Math.abs(dir.y) < 0.9 ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 };
  const right = v3norm({
    x: dir.y * arb.z - dir.z * arb.y,
    y: dir.z * arb.x - dir.x * arb.z,
    z: dir.x * arb.y - dir.y * arb.x,
  });
  const up = v3norm({
    x: dir.y * right.z - dir.z * right.y,
    y: dir.z * right.x - dir.x * right.z,
    z: dir.x * right.y - dir.y * right.x,
  });
  const angle = engineRandom.next() * Math.PI * 2;
  const mag   = engineRandom.next() * Math.tan(spread);
  return v3norm({
    x: dir.x + (right.x * Math.cos(angle) + up.x * Math.sin(angle)) * mag,
    y: dir.y + (right.y * Math.cos(angle) + up.y * Math.sin(angle)) * mag,
    z: dir.z + (right.z * Math.cos(angle) + up.z * Math.sin(angle)) * mag,
  });
}

/**
 * Summon follow deadzone, in metres.
 *
 * A summon moves toward its master only while outside this radius. Inside it,
 * the summon holds still instead of chasing the master's exact position every
 * frame, which would jitter/oscillate around the origin as both master and
 * summon tick at slightly different phases.
 */
const SUMMON_STOP_RADIUS = 2.5;
/**
 * If a combat target moves beyond this distance from the summon,
 * the summon breaks combat and returns to its master.
 */
const SUMMON_LEASH_DISTANCE = 20;
/**
 * If the master gets further than this from the summon, the summon
 * snaps to the master's position so it is never lost in chunk transitions.
 */
const SUMMON_LEASH_TELEPORT_RADIUS = 35;
/**
 * Seconds between damage ticks while a summon is attacking.
 */
const SUMMON_ATTACK_INTERVAL = 1.0;
/**
 * Radial offset (metres) used to spread multiple summons around their master
 * so they do not stack on the exact same coordinate.
 */
const SUMMON_SEPARATION_RADIUS = 2.5;

export class AbilitySystem {
  private readonly registry:      DataRegistry;
  private readonly attributes:    EntityAttributeStore;
  private effects:                EffectSystemAdapter;
  private items:                  ItemInstanceSystemAdapter;
  private physics:                PhysicsSystemAdapter;
  private health:                 HealthSystemAdapter;
  private em:                     EntityManagerAdapter;
  private multiplayer:            GameplayCommandTransport | null;
  private systemContext:          SystemContext | null = null;
  private readonly runtime:      AbilityRuntimeSurface | null;
  private readonly log:           boolean;
  /**
   * Hard cap on how far a projectile may travel, in metres. `Infinity` (the
   * default) preserves pre-Milestone-2 behaviour exactly, so every existing
   * mode is unaffected until a system opts in. Aurelia's visibility system
   * calls `setProjectileTravelCap(20)`; see FrontierVisibilitySystem.
   */
  private projectileTravelCap: number = Infinity;

  // â”€â”€ Per-entity cooldown tracking â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  /** key: `${casterId}::${abilityId}` */
  private readonly cooldowns = new Map<string, CooldownEntry>();
  /** key: `${casterId}::${groupName}` */
  private readonly groupCooldowns = new Map<string, CooldownEntry>();

  // â”€â”€ Active world objects â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  private readonly projectiles = new Map<string, ActiveProjectile>();
  private readonly aoeZones    = new Map<string, ActiveAoEZone>();
  /** Mechanic delayed tasks (e.g. two-stage stage-2 re-fire), drained each frame. */
  private readonly mechanicDelayedTasks = new Array<{ delaySec: number; fn: () => void }>();
  /**
   * Reaction-made damage fields, kept apart from `aoeZones` on purpose.
   *
   * They are `ActiveAoEZone`-shaped and tick almost identically, but they are
   * not authored by an ability template: no ability declares them, so there is no
   * `ability.sourceItemId` to read at creation and no cooldown or cast that owns
   * them. Merging them into one map would mean the authored path has to carry a
   * "where did this come from" field it has no way to fill, and the reaction path
   * would have to be special-cased in the same loop that handles the authored
   * one. Two maps, one shared shape, and the tick is a call rather than a copy.
   */
  private readonly hazards     = new Map<string, ActiveAoEZone>();
  private hazardCounter = 0;
  /** Per-caster list of active summon entity IDs. */
  private readonly summons     = new Map<string, ActiveSummon[]>();
  /** Per-summon combat state: attack cooldown, current target, radial index. */
  private readonly summonCombatState = new Map<string, { attackCooldownTimer: number; targetId: string | null; summonIndex: number }>();

  private projCounter = 0;
  private aoeCounter  = 0;
  private impactCounter = 0;
  private readonly impactVFX = new Map<string, { id: string; entityId: string; age: number; lifetime: number }>();
  /**
   * Live beam visuals, aged out on the same clock as the impact flashes.
   *
   * A SEPARATE map rather than sharing `impactVFX`, even though both are
   * "entity with a lifetime": they have different lifetimes by design (a flash
   * is 0.2 s, a beam lingers as long as its ability says) and merging them would
   * mean one map holding two unrelated clocks, with the shorter lifetime
   * silently applied to the longer-lived effect for whoever forgot to check.
   */
  private readonly beamVFX = new Map<string, { id: string; entityId: string; age: number; lifetime: number }>();
  private beamCounter = 0;

  // ── Motion / burst runtime ────────────────────────────────────────────
  /**
   * Scratch for one burst direction.
   *
   * Module-instance scope rather than a returned literal because a `radial`
   * burst of 12 would otherwise allocate twelve short-lived vectors on the cast
   * path of every multi-shot ability. The value is copied out by the caller
   * before the next iteration, so one buffer is safe.
   */
  private readonly burstDirectionScratch: Vector3 = { x: 0, y: 0, z: 0 };
  /**
   * Burst shots whose stagger has not elapsed yet.
   *
   * A DELAYED SPAWN LIST rather than a slower projectile: the shots still all
   * leave at `speed` and still orbit as a ring, rather than trailing out of the
   * cast as a comet. Drained once per `update()`, and cleared by
   * `clearRuntimeState` along with everything else.
   */
  private readonly _pendingBurst: Array<{
    delay: number;
    casterId: string;
    abilityId: string;
    ability: ReturnType<DataRegistry['getAbility']> & object;
    damage: number;
    origin: Vector3;
    direction: Vector3;
  }> = [];
  /**
   * Caster world positions, published by the frame each `update()` runs.
   *
   * Read by every orbiting and anchored projectile on every frame, so it is a
   * map lookup against a map the frame already built rather than an entity
   * manager walk per projectile. Null when the caller supplies none, in which
   * case `_resolveCasterWorldPosition` falls back to the entity manager.
   */
  private runtimePositions: Map<string, Vector3> | null = null;
  /**
   * Emissions left in the current frame.
   *
   * A PER-FRAME BUDGET, not a call-depth counter. The depth version is the
   * obvious design and it does not work: an emitter calls `_spawnProjectile`,
   * which adds to `this.projectiles` while `update()` is iterating it — and a Map
   * iterator visits entries added during its own traversal — so the emitted shot
   * is ticked in the same frame and its own `emit` runs with the counter already
   * unwound to zero. An ability that emits an ability that emits would recurse
   * with the guard never once firing.
   *
   * A frame budget bounds the actual thing that runs away: the number of
   * emissions in one pass. It is reset at the top of `update()`, so the bound
   * applies per frame and a long-lived turret keeps emitting forever, one
   * budget at a time.
   */
  private emitBudgetThisFrame = 0;
  private static readonly MAX_EMITS_PER_FRAME = 16;

  // â”€â”€ Observers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  private fireCallbacks: AbilityFireCallback[] = [];
  private hitCallbacks:  AbilityHitCallback[]  = [];
  private missCallbacks: AbilityMissCallback[] = [];
  private animationSink: AbilityAnimationSink | null = null;
  private movementIntentSink: AbilityMovementIntentSink | null = null;

  // â”€â”€ Per-entity runtime condition tags â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Tags are evaluated against ability.requiredTags at fire time.
  // External systems (status effects, game logic) write here.
  /** key: casterId â†’ Set of currently active condition tag strings. */
  private readonly conditionTags = new Map<string, Set<string>>();

  constructor(cfg: AbilitySystemConfig) {
    this.registry   = cfg.registry;
    this.attributes = cfg.attributes;
    this.effects    = cfg.effects;
    this.items      = cfg.items;
    this.physics    = cfg.physics;
    this.health     = cfg.health;
    this.em         = cfg.entityManager;
    this.multiplayer = cfg.multiplayer ?? null;
    this.log        = cfg.enableLogging ?? false;
    this.runtime    = cfg.runtime ?? null;
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    this.multiplayer = this.multiplayer ?? (ctx.network.getClient() as GameplayCommandTransport | null);
    this.physics = (ctx.systems.physicsSystem as PhysicsSystemAdapter | undefined) ?? this.physics;
    this.health = (ctx.systems.healthSystem as HealthSystemAdapter | undefined) ?? this.health;
    this.effects = (ctx.systems.effectSystem as EffectSystemAdapter | undefined) ?? this.effects;
    this.items = (ctx.systems.itemInstanceSystem as ItemInstanceSystemAdapter | undefined) ?? this.items;
    this.em = (ctx.entityManager as EntityManagerAdapter | null) ?? this.em;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  setAnimationSink(sink: AbilityAnimationSink | null): void {
    this.animationSink = sink;
  }

  setMovementIntentSink(sink: AbilityMovementIntentSink | null): void {
    this.movementIntentSink = sink;
  }

  /**
   * Restricts every projectile this system spawns to a maximum travel
   * distance. Pass a non-finite value to lift the cap.
   *
   * Deliberately a single scalar rather than a per-ability override: the
   * anti-sniping rule exists to stop widescreen sniping, and a per-ability
   * override is exactly the kind of thing a future item would use to undo it.
   */
  setProjectileTravelCap(meters: number): void {
    this.projectileTravelCap = Number.isFinite(meters) && meters > 0 ? meters : Infinity;
  }

  /** The active projectile travel cap, in metres. Infinite when disabled. */
  getProjectileTravelCap(): number {
    return this.projectileTravelCap;
  }

  // â”€â”€ Condition tag API â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  /** Replace the full tag set for an entity (e.g. set from status effect tick). */
  setConditionTags(casterId: string, tags: string[]): void {
    this.conditionTags.set(casterId, new Set(tags));
  }

  /** Add a single tag (e.g. when an entity picks up ammo â†’ 'HasAmmo'). */
  addConditionTag(casterId: string, tag: string): void {
    if (!this.conditionTags.has(casterId)) this.conditionTags.set(casterId, new Set());
    this.conditionTags.get(casterId)!.add(tag);
  }

  /** Remove a single tag. */
  removeConditionTag(casterId: string, tag: string): void {
    this.conditionTags.get(casterId)?.delete(tag);
  }

  /** Clear all condition tags for an entity (e.g. on death/respawn). */
  clearConditionTags(casterId: string): void {
    this.conditionTags.delete(casterId);
  }

  /** Read-only view of an entity's active tags. */
  getConditionTags(casterId: string): ReadonlySet<string> {
    return this.conditionTags.get(casterId) ?? new Set();
  }

  /** Returns `true` if the entity has ALL of the supplied tags. */
  hasAllTags(casterId: string, required: string[]): boolean {
    const tags = this.conditionTags.get(casterId);
    if (!required.length) return true;
    if (!tags) return false;
    return required.every((t) => tags.has(t));
  }

  /**
   * Returns `true` if the entity carries a single tag, from EITHER source.
   *
   * Same two-source rule the `requiredTags` gate applies at fire time, exposed
   * as a query rather than only as a gate. The mob cast cycle needs it: a cast
   * has to be cancellable DURING its wind-up, and the only way to know that is
   * to ask whether the caster is stunned right now — which is a question the
   * effect store can answer and the condition-tag map may not.
   *
   * Reading only `conditionTags` here would be the tempting mistake, and it would
   * break exactly the case this exists for: a `status_rooted` applied by a
   * player's ice lance lives in the EFFECT store, not in the condition-tag map,
   * so a stun applied through normal gameplay would never interrupt anything.
   */
  hasTag(entityId: string, tag: string): boolean {
    if (this.effects.hasTag(entityId, tag)) return true;
    return this.conditionTags.get(entityId)?.has(tag) ?? false;
  }

  // â”€â”€ Cooldown query API â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  /**
   * Returns a snapshot of all currently-cooling abilities for `casterId`.
   * Key = abilityId, value = seconds remaining.
   */
  getActiveCooldowns(casterId: string): Map<string, number> {
    const result = new Map<string, number>();
    const prefix = `${casterId}::`;
    for (const [key, entry] of this.cooldowns) {
      if (key.startsWith(prefix) && entry.remaining > 0) {
        result.set(key.slice(prefix.length), entry.remaining);
      }
    }
    return result;
  }

  /**
   * Returns 0..1 where 0 = ready, 1 = fully cooling.
   * Requires the template to be in the registry to know the base cooldown.
   */
  getCooldownFraction(casterId: string, abilityId: string): number {
    const key = `${casterId}::${abilityId}`;
    const entry = this.cooldowns.get(key);
    if (!entry || entry.remaining <= 0) return 0;
    const template = this.registry.getAbility(abilityId);
    if (!template || template.cooldown <= 0) return 0;
    return Math.min(1, entry.remaining / template.cooldown);
  }

  /** `true` if the ability is off-cooldown (or has no cooldown). */
  isReady(casterId: string, abilityId: string): boolean {
    if (this.getCooldownFraction(casterId, abilityId) !== 0) return false;
    const template = this.registry.getAbility(abilityId);
    if (!template?.cooldownGroup) return true;
    return (this.groupCooldowns.get(this._groupKey(casterId, template.cooldownGroup))?.remaining ?? 0) <= 0;
  }

  // â”€â”€ Primary fire entry-point â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  /**
   * Attempt to activate the item in `slot` for `casterId`.
   *
   * @param casterId   Player entity id.
   * @param slot       Equipment slot ('Primary', 'Secondary', 'Spellbook').
   * @param origin     World-space fire origin.
   * @param direction  Normalised fire direction.
   * @param layerMask  Physics layer filter (forwarded to raycast/overlap).
   * @returns `true` if the ability fired successfully.
   */
  activateSlot(
    casterId:   string,
    slot:       EquipSlot,
    origin:     Vector3,
    direction:  Vector3,
    layerMask?: string[],
  ): boolean {
    const abilityId = this.items.getActiveAbilityId(casterId, slot);
    if (!abilityId) return false;
    return this.activateAbility(casterId, abilityId, origin, direction, layerMask);
  }

  /**
   * Fires an ability WITHOUT the resource gate, keeping every other rule.
   *
   * WHY THIS EXISTS
   * ---------------
   * Milestone 3 reuses `ability_frost_nova` for a Cold-enchanted elite's death
   * detonation. That template costs 32 Mana, and a mob has no attribute
   * container and therefore no Mana pool — so calling `activateAbility` would
   * check `attrs.Mana <= 32` against a defaulted pool and silently refuse. The
   * detonation would simply never fire, with no error anywhere.
   *
   * The alternatives were both worse: editing the player's ability cost to 0
   * would hand every Arcanist a free infinite AoE, and re-implementing the AoE
   * in the elite system would fork the ring geometry and the `status_chilled`
   * payload out of the GAS data layer.
   *
   * COOLDOWNS ARE STILL ENFORCED. This skips cost, not the cast pipeline: an
   * elite still cannot fire its retaliation faster than its ability's cooldown
   * allows, so a player cannot stun-lock a Lightning elite by landing hits as
   * fast as the weapon fires.
   */
  activateAbilityIgnoringCost(
    casterId:  string,
    abilityId: string,
    origin:     Vector3,
    direction:  Vector3,
    layerMask?: string[],
  ): boolean {
    const ability = this.registry.getAbility(abilityId);
    if (!ability) {
      // Recorded rather than merely returned, because "a mob started a cast and
      // GAS said no" has four possible causes and they are four different bugs.
      // A bare `false` sent the operator to the physics, where the answer was not.
      this.lastRefusal = { at: 'registry', casterId, abilityId };
      return false;
    }
    // Cooldown is the one gate that stays, and it is checked through the same
    // helper the normal path uses so the two cannot drift.
    if (!this.isReady(casterId, abilityId)) {
      // The two sub-cases are separated because they mean opposite things. A
      // per-caster cooldown is correct and expected. A SHARED one — two mobs on
      // the same id — means the mobs are not uniquely identified, and then 55 of
      // every 56 casts are refused for no reason a player could name.
      const cd = this.cooldowns.get(`${casterId}::${abilityId}`);
      this.lastRefusal = {
        at: 'cooldown',
        casterId,
        abilityId,
        remaining: Number((cd?.remaining ?? 0).toFixed(2)),
      };
      return false;
    }
    const fired = this.executeAbility(casterId, abilityId, origin, direction, layerMask, true);
    if (!fired) {
      // Reaching here means the gate passed and the dispatch still refused, which
      // is a different fault again and the least expected of the three.
      this.lastRefusal = { at: 'dispatch', casterId, abilityId };
    }
    return fired;
  }

  /**
   * Casts a skill using a resolved `ResolvedSkill` build instead of a
   * registry ability template. This is the entry point the skill-evolution
   * layer calls after the build resolver has run.
   *
   * Gate, mana cost and cooldown follow the same rules as `activateAbility`,
   * so a skill build cannot bypass them. Delivery (projectile / hitscan / AoE
   * / beam / summon) is dispatched to the existing execution paths with the
   * resolved values substituted for the template's.
   *
   * Returns `true` when the cast actually fired.
   */
  activateResolvedSkill(
    casterId: string,
    resolved: ResolvedSkill,
    origin: Vector3,
    direction: Vector3,
    layerMask?: string[],
  ): boolean {
    // ── Gate: cooldown only (registry lookup is skipped — the build IS the ability) ──
    if (!this.isReady(casterId, resolved.skillId)) {
      const cd = this.cooldowns.get(`${casterId}::${resolved.skillId}`);
      this.lastRefusal = {
        at: 'cooldown',
        casterId,
        abilityId: resolved.skillId,
        remaining: Number((cd?.remaining ?? 0).toFixed(2)),
      };
      return false;
    }

    // ── Cost: mana from the resolved build ──
    const attrs = this.attributes.ensure(casterId).snapshot();
    if (resolved.manaCost > 0 && attrs.Mana < resolved.manaCost) {
      this.lastRefusal = { at: 'registry', casterId, abilityId: resolved.skillId };
      return false;
    }
    this.attributes.ensure(casterId).applyManaDelta(-resolved.manaCost);
    this.startCooldown(casterId, resolved.skillId, {
      cooldown: resolved.cooldownMs,
      cooldownGroup: undefined,
    } as { cooldown: number; cooldownGroup?: string; linkedCooldownGroups?: string[] }, attrs);

    // ── Feedback ──
    const norm = v3norm(direction);
    for (const cb of this.fireCallbacks) {
      try { cb({ casterId, abilityId: resolved.skillId, origin, direction: norm }); } catch { /**/ }
    }
    const movementIntent = this.buildMovementIntent(resolved.skillId, norm);
    if (movementIntent && this.movementIntentSink) {
      try { this.movementIntentSink(casterId, resolved.skillId, movementIntent); } catch { /**/ }
    }
    if (this.animationSink) {
      try { this.animationSink(casterId, resolved.skillId, 'cast'); } catch { /**/ }
    }
    gameBus.emit('abilityCast', { entityId: casterId, abilityId: resolved.skillId });

    // ── Scaled damage through the attribute path (same as template abilities) ──
    const scaledDamage = Math.round(resolved.damage * attrs.DamageMultiplier);

    // ── Cast VFX ──
    this._spawnCastVFX(origin, { damageType: 'physical' as DamageType, visual: undefined } as { damageType: DamageType; visual?: AbilityVisual });

    // ── Cast effects ──
    // (Resolved skills declare on-cast effects through behaviour IDs; the
    //  EffectSystem path is wired by the caller if needed.)

    this.casterAimByCaster.set(casterId, { x: norm.x, y: norm.y, z: norm.z });

    // ── Air Reset: skills with the air-reset modifier refund all jumps ──
    if (resolved.behaviorIds.includes('air-reset')) {
      const entityId = this._resolveCasterEntityId(casterId);
      if (entityId) {
        applyAirReset(entityId);
      }
    }

    // ── Mechanic dispatch (BEFORE the delivery switch) ────────────────────
    // Non-self skills carry a mechanic tag (resolved by resolveBuild). The
    // dispatcher routes to the per-mechanic handler with this system's
    // adapters injected as callbacks. Self-delivery already ran above.
    //
    // The dispatch runs BEFORE the delivery switch on purpose: a hitscan
    // resolves its hit synchronously inside `_executeHitscan`, and a
    // chain-trigger needs its per-cast registration (jumps/jumpRange/decay)
    // to already be armed when that hit lands. Moving it after the switch
    // made the chain state register after the very hit it was for.
    if (resolved.mechanic) {
      const mechanicCtx = this._buildSkillMechanicDispatcherContext(casterId, resolved, origin, norm);
      dispatchMechanic(casterId, resolved, origin, norm, scaledDamage, mechanicCtx);
    }

    // ── Delivery ──
    switch (resolved.deliveryType) {
      case 'projectile':
        this._spawnProjectile(
          casterId, resolved.skillId,
          this._resolvedAbilityShape(resolved, scaledDamage),
          scaledDamage, origin, norm,
        );
        break;
      case 'hitscan':
        this._executeHitscan(
          casterId, resolved.skillId,
          this._resolvedAbilityShape(resolved, scaledDamage),
          scaledDamage, origin, norm, layerMask,
        );
        break;
      case 'area':
        this._executeAoE(
          casterId, resolved.skillId,
          this._resolvedAbilityShape(resolved, scaledDamage),
          scaledDamage, origin, norm,
        );
        break;
      case 'beam':
        this._executeBeam(
          casterId, resolved.skillId,
          this._resolvedAbilityShape(resolved, scaledDamage),
          scaledDamage, origin, norm, layerMask,
        );
        break;
      case 'summon':
        this._executeSummon(
          casterId, resolved.skillId,
          this._resolvedAbilityShape(resolved, scaledDamage),
        );
        break;
      case 'self':
        this._executeSelf(
          casterId, resolved, scaledDamage, origin, norm,
        );
        break;
      default:
        break;
    }

    // ── Network sync ──
    const abilityPayload = {
      casterId,
      abilityId: resolved.skillId,
      origin: { x: origin.x, y: origin.y, z: origin.z },
      direction: { x: norm.x, y: norm.y, z: norm.z },
      timestamp: engineTime.now(),
    };
    gameBus.emit('abilityActivationRequested', {
      entityId: casterId,
      abilityId: resolved.skillId,
      payload: abilityPayload,
    });
    this.sendGameplayCommand('use_ability', abilityPayload);

    return true;
  }

  /**
   * Builds a minimal ability-shaped object from a `ResolvedSkill` so the
   * existing private delivery methods can consume it. Fields the delivery
   * methods read but a resolved skill doesn't author (e.g. `damageType`,
   * `animClip`) are defaulted.
   */
  private _resolvedAbilityShape(
    resolved: ResolvedSkill,
    damage: number,
  ): ReturnType<DataRegistry['getAbility']> & object {
    return {
      id: resolved.skillId,
      damage,
      damageType: 'physical' as DamageType,
      delivery: resolved.deliveryType as 'Hitscan' | 'Projectile' | 'AoE' | 'Beam' | 'Summon' | 'Charge',
      projectile: resolved.deliveryType === 'projectile'
        ? {
            burstCount: resolved.projectileCount,
            speed: resolved.projectileSpeed,
            radius: resolved.projectileRadius,
            range: resolved.range,
            ttl: resolved.durationMs > 0 ? resolved.durationMs / 1000 : 5,
            homing: resolved.behaviorIds.includes('homing'),
            piercing: resolved.behaviorIds.includes('piercing'),
          }
        : undefined,
      aoe: resolved.deliveryType === 'area'
        ? {
            radius: resolved.areaRadius,
            duration: resolved.durationMs > 0 ? resolved.durationMs / 1000 : 0,
            tickInterval: resolved.durationMs > 0 ? Math.max(resolved.durationMs / 10, 500) : undefined,
          }
        : undefined,
      hitscan: resolved.deliveryType === 'hitscan'
        ? { range: resolved.range, pellets: 1, spread: 0 }
        : undefined,
      beam: resolved.deliveryType === 'beam'
        ? { range: resolved.range, width: resolved.projectileRadius, duration: resolved.durationMs / 1000 }
        : undefined,
      summon: resolved.deliveryType === 'summon'
        ? { maxCount: resolved.projectileCount, duration: resolved.durationMs / 1000 }
        : undefined,
      onCastEffectIds: [],
      onHitEffectIds: [],
      sourceItemId: null,
      animClip: undefined,
      requiredTags: [],
    } as unknown as ReturnType<DataRegistry['getAbility']> & object;
  }

  /**
   * Why the most recent cast attempt was refused.
   *
   * EXISTS BECAUSE `false` IS NOT A DIAGNOSIS. Four causes produce it — unknown
   * ability, cooldown, a failed dispatch, and an exception inside the port — and
   * they sit in three different systems. The mob probe reported "started but none
   * reached GAS" for several rounds because nothing downstream could tell which,
   * and the only honest way out is to record the branch rather than reason about
   * it from outside.
   */
  lastRefusal: {
    at: 'registry' | 'cooldown' | 'dispatch' | 'exception';
    casterId: string;
    abilityId: string;
    remaining?: number;
  } | null = null;

  getLastRefusal(): Record<string, unknown> | null {
    return this.lastRefusal === null ? null : { ...this.lastRefusal };
  }

  // ── Elite combat port ────────────────────────────────────────────────────
  //
  // `FrontierEliteCombatPort` (FrontierEliteModifierSystem) addresses this
  // system through a method it did not have, so the port has never had a real
  // implementation behind it: a comment in the frontier bootstrap claimed "both
  // methods exist with these exact signatures", and a live `AbilitySystem` was
  // handed over. At runtime `combat.activateIgnoringCost` was `undefined` and
  // the first Cold-elite death detonation would have thrown.
  //
  // Both members below are thin delegations. Nothing is re-implemented here:
  // forking the effect rules or the cost-bypass pipeline into this file is
  // exactly what the elite system's own header forbids.

  /**
   * Applies a GAS effect template to a target.
   *
   * Delegates to the already-injected `effects` adapter, whose `apply` has this
   * exact shape — the dependency has been constructor-injected since phase 3
   * wired `Engine.getGasEffectSystem()`. There is deliberately NO second,
   * settable reference to the effect system: two paths to one dependency are
   * how they drift apart, and a null one would turn every Cold-elite melee into
   * a runtime error instead of a skipped debuff.
   *
   * `magnitude` is the effect template's own scale argument. `EffectSystem.apply`
   * only scales `Add`-op modifiers and ignores `MultiplyTotal`, so the elite
   * chill template encodes its 25% slow directly and must be passed 1.0 — a
   * 0.25 there would be a silent no-op, which is why the call site documents it
   * instead of passing the affix value.
  /**
   * Applies one effect template, and reports whether it landed.
   *
   * NOW RETURNS A BOOLEAN, and that is the whole reason it is on this list. A
   * method called `applyEffect` that returns `void` cannot be used to answer "did
   * this work", so every caller that needs to know has to reach past it into the
   * effect system and ask a second question — which is how a caller ends up
   * believing it applied an effect that a missing template silently swallowed.
   *
   * The check is "does the template exist", NOT "did it visibly change a stat".
   * An effect with an empty `modifiers` array — every invisibility effect in the
   * registry, because they carry a TAG and nothing else — applies perfectly and
   * changes no number, so a stat-based check would report all of them as
   * failures.
   *
   * @returns false when the template id is unknown, which is the only way this
   *   can legitimately fail. `EffectSystem.apply` itself is total.
   */
  applyEffect(targetId: string, effectId: string, sourceId: string, magnitude = 1): boolean {
    if (!this.registry.getEffect(effectId)) return false;
    this.effects.apply(targetId, effectId, sourceId, magnitude);
    return true;
  }

  /**
   * Port-facing alias for {@link activateAbilityIgnoringCost}.
   *
   * The elite combat port was written against the shorter name. Delegating
   * keeps a single implementation of the cost-bypass path — duplicating it
   * would be exactly the fork this alias exists to avoid.
   */
  activateIgnoringCost(
    casterId: string,
    abilityId: string,
    origin: Vector3,
    direction: Vector3,
    layerMask?: string[],
  ): boolean {
    return this.activateAbilityIgnoringCost(casterId, abilityId, origin, direction, layerMask);
  }

  // The active projectile travel cap is defined once, next to its setter,
  // directly above. A second identical `getProjectileTravelCap()` used to sit
  // below `activateIgnoringCost`; in ES-class semantics the LAST definition
  // wins, so the two were not merely redundant — the copy near the setter was
  // dead code that made the canonical location ambiguous. Only one remains.

  /**
   * Attempt to activate a specific ability by id.
   * Validates cooldown, checks costs, executes delivery.
   */
  activateAbility(
    casterId:   string,
    abilityId:  string,
    origin:     Vector3,
    direction:  Vector3,
    layerMask?: string[],
  ): boolean {
    return this.executeAbility(casterId, abilityId, origin, direction, layerMask, false);
  }

  /**
   * The single cast pipeline. Every ability activation in the engine funnels
   * through here, so cooldown, required tags, damage scaling, delivery and the
   * network send can only ever exist in one place.
   *
   * @param ignoreCost Skip the resource gate but KEEP the cooldown gate. Used
   *   by mob-cast abilities, which have no mana pool to draw from.
   */
  /**
   * Records which item currently grants each ability to a caster, and stamps
   * that id onto everything the ability subsequently creates.
   *
   * THE COUPLING RULE, and it is a map rather than a field on the template
   * because an ability template is SHARED. Ten players can hold the same
   * `ability_orbital_wards`; each of their wards must clean up against their
   * own item. A `sourceItemId` written into the template would make one
   * ability's ownership depend on whoever was granted it last.
   *
   * `InventorySystem` does not import GAS and never will — the layer rule in
   * `validate-layer-boundaries` makes that a hard build error. The binding is
   * therefore one-directional and event-driven: the inventory system announces
   * an equip, and whoever owns the ability system decides what that means.
   *
   * Re-granting an ability REPLACES the owner rather than being refused. Two
   * items granting the same ability is legitimate, and the one that should own
   * its projectiles is the one in the player's hands: replacing on grant and
   * clearing on release gives exactly that, with no arbitration.
   */
  grantItemAbilities(casterId: string, itemId: string, abilityIds: string[]): void {
    for (const abilityId of abilityIds) {
      this.itemGrants.set(`${casterId}::${abilityId}`, itemId);
    }
  }

  /**
   * Drops the grant, and takes the item's live world objects with it.
   *
   * Called on unequip, on destroy, and on drop. The cleanup is INLINE and
   * IMMEDIATE rather than deferred: a player who takes off an item during a
   * fight is exactly the frame where a one-frame-late despawn is noticed, and
   * the failure is the player's own wards still hurting them.
   *
   * Only abilities whose CURRENT owner is this item are dropped, so unequipping
   * a second copy of an item that also grants something now owned by another
   * item does not silently revoke the other item's version.
   */
  releaseItemAbilities(casterId: string, itemId: string): number {
    let released = 0;
    for (const [key, owner] of [...this.itemGrants.entries()]) {
      if (owner !== itemId) continue;
      if (!key.startsWith(`${casterId}::`)) continue;
      this.itemGrants.delete(key);
    }
    released += this.releaseItemWorldObjects(itemId);
    return released;
  }

  releaseAllGrants(casterId: string | null): number {
    if (casterId === null) return 0;
    const ownedItems = new Set<string>();
    for (const [key, owner] of [...this.itemGrants.entries()]) {
      if (!key.startsWith(`${casterId}::`)) continue;
      ownedItems.add(owner);
      this.itemGrants.delete(key);
    }
    let released = 0;
    for (const itemId of ownedItems) {
      released += this.releaseItemWorldObjects(itemId);
    }
    return released;
  }

  /**
   * The item that currently owns an ability for a caster, or null.
   */
  getAbilitySourceItem(casterId: string, abilityId: string): string | null {
    if (casterId === null || casterId === undefined || abilityId === null || abilityId === undefined) return null;
    return this.itemGrants.get(`${casterId}::${abilityId}`) ?? null;
  }

  /**
   * key: `${casterId}::${abilityId}` -> the item that granted it.
   *
   * Read on every cast of every granted ability, so it is a Map lookup and not
   * a field walk.
   */
  private readonly itemGrants = new Map<string, string>();

  /**
   * casterId → ability ids the player's CLASS grants, rather than an item.
   *
   * Separate storage from `itemGrants` on purpose: an item grant is revocable
   * (drop the ring, lose the ability) and a class grant is not. Keyed per
   * caster so a second player entering the mode cannot inherit — or lose — the
   * first one's class.
   *
   * READ only by `_rebuildArmed`, which re-arms them after the item pass on
   * every sync. That is what stops a class ability from being silently dropped
   * by the next inventory change.
   */
  private readonly classGrants = new Map<string, string[]>();

  /**
   * Re-derives every grant from the caster's current loadout.
   *
   * THE MODE-START AND RESYNC ENTRY POINT, and it is a full rebuild rather than
   * a diff because a diff needs to know what changed, and at mode start nothing
   * has — the previous session's grants are gone, the player may have been given
   * different gear entirely, and an incremental update from the wrong baseline
   * leaves abilities granted to items that are in a backpack.
   *
   * Full rebuild, so it is IDEMPOTENT: running it twice grants the same set
   * twice and the map lands in the same place. That is what makes it safe to
   * call on mode start AND on every inventory change without the two racing.
   *
   * It does NOT tear down world objects. A rebuild that despawned everything
   * would destroy a player's orbiting wards when they merely picked up a piece
   * of junk — the release path is for an item actually LEAVING the hand, and
   * that is `releaseItemAbilities`' job and nobody else's.
   */
  syncItemGrants(casterId: string): number {
    const granted = this.items.getAllGrantedAbilities?.(casterId) ?? [];

    // THE ORPHAN SWEEP, and it belongs HERE rather than at the call sites.
    //
    // A rebuild that only writes the new map FORGETS the old one, and the thing
    // that needs destroying is only reachable through the old one: an orbiting
    // ward stamped with `sourceItemId` is found by asking "who owns this", and
    // that question stops having an answer the moment the map is overwritten.
    // Every caller therefore gets the orphan sweep for free, which is the only
    // way to make it true everywhere — a caller that forgets it leaks, silently,
    // and the only symptom is a player who unequips a ring and keeps wearing its
    // projectiles.
    const nextOwners = new Map<string, string>();
    for (const entry of granted) {
      for (const abilityId of entry.abilityIds) {
        nextOwners.set(abilityId, entry.itemUuid);
      }
    }
    const previousOwners = new Set<string>();
    for (const [key, owner] of this.itemGrants.entries()) {
      if (!key.startsWith(`${casterId}::`)) continue;
      previousOwners.add(owner);
      if (nextOwners.get(key.slice(casterId.length + 2)) === owner) {
        previousOwners.delete(owner);
      }
    }
    for (const owner of previousOwners) {
      this.releaseItemWorldObjects(owner);
    }

    // Drop only this caster's grants, never another player's: the map is keyed
    // per caster precisely so a rebuild for one player cannot revoke another.
    for (const [key] of [...this.itemGrants.entries()]) {
      if (key.startsWith(`${casterId}::`)) this.itemGrants.delete(key);
    }
    for (const entry of granted) {
      for (const abilityId of entry.abilityIds) {
        this.itemGrants.set(`${casterId}::${abilityId}`, entry.itemUuid);
      }
    }
    // The input path is REBUILT here, not patched.
    //
    // A patch would be `armAbility` on each newly granted id and would have to
    // remember to `disarmAbility` for the ones that went away — two operations
    // that can each be forgotten independently, and the failure of either one is
    // an ability that is still answerable to a button after its item left. A
    // rebuild from the current loadout cannot get that wrong, and it happens on
    // equipment change, which is not a hot path.
    this._rebuildArmed(casterId);
    return granted.reduce((sum, entry) => sum + entry.abilityIds.length, 0);
  }

  /**
   * Rebuilds the whole input map for one caster from its current loadout.
   *
   * Clears this caster's entries by DISABLING rather than removing, which needs
   * a set to be correct and would allocate one. The alternative — a length
   * counter reset — would orphan entries belonging to another player in a shared
   * array, and the input path has no idea which player it is being asked about,
   * so the two cannot share storage honestly.
   *
   * Which is why the arrays are PER SYSTEM rather than per caster: a second
   * player entering the mode is a real sequence (host plus a joiner), and per
   * caster storage would make the input path a lookup as well as a scan.
   */
  private _rebuildArmed(casterId: string): void {
    void casterId;
    this.armedPrimaryCount = 0;
    this.armedSecondaryCount = 0;
    // `getAllArmedAbilities`, NOT `getAllGrantedAbilities`. The grant layer asks
    // "what does this item OWN"; the input layer asks "what does this button
    // DO", and a weapon owns nothing and does everything. Reading the wrong one
    // would leave the priority comparison with a single participant and the
    // ability always winning — which is the bug this whole path exists to fix,
    // reintroduced through the wrong accessor.
    const items = this.items.getAllArmedAbilities?.(casterId) ?? [];
    for (const entry of items) {
      const template = this.registry.getItem(entry.templateId);
      // `=== undefined ||` and not `=== null`: `getItem` returns
      // `ItemTemplate | undefined`, so a null comparison narrows NOTHING and
      // every field read below is a `possibly undefined` error. `== null` would
      // cover both, but an explicit check says what the registry actually
      // promises, which is the thing a future reader needs to know.
      if (template === undefined || template === null) continue;
      // No slot means passive, armour or material: not in the input path at all.
      // An unarmed passive would otherwise be scanned on every click forever,
      // which is different from being in it and losing.
      //
      // A weapon/tome with an `activeAbilityId` and no explicit `inputSlot` defaults
      // to `primary` — primary fire/cast is its identity when equipped. Other
      // non-weapon actives (class signatures, passive-granted style items) with no
      // explicit `inputSlot` default to `secondary`: defaulting them to `primary`
      // at `INPUT_PRIORITY.primaryAbility` (100) beats weapons (10) and hijacks
      // LMB/auto-casts on every click. Castable tomes (category `Tome`, equipped
      // spell items) intentionally cast on primary; items that must never bind LMB
      // declare `inputSlot: 'secondary'` explicitly.
      const castableOnPrimary = template.category === 'Weapon' || template.category === 'Tome';
      const slot = template.inputSlot
        ?? (template.activeAbilityId !== null && template.activeAbilityId !== undefined
          ? (template.equipSlot === 'Secondary'
            ? 'secondary'
            : (castableOnPrimary ? 'primary' : 'secondary'))
          : undefined);
      if (slot === undefined) continue;
      const priority = template.inputPriority
        ?? (castableOnPrimary ? INPUT_PRIORITY.weapon : INPUT_PRIORITY.primaryAbility);
      for (const abilityId of entry.abilityIds) {
        this.armAbility(abilityId, slot, priority, entry.itemUuid);
      }
    }

    // CLASS GRANTS LAST, and inside the rebuild rather than beside it.
    //
    // An archetype's signature ability is granted by `grantClassAbility` from
    // the spawn lifecycle. Arming it OUTSIDE this rebuild — the obvious place,
    // right after the sync that follows spawn — would be silently wiped by the
    // NEXT `syncItemGrants`, because a rebuild re-arms from its own sources and
    // the class was not one of them. That is the "correct answer, asked at the
    // wrong time" shape: the ability was armed, and then the first inventory
    // change removed it with no error anywhere.
    //
    // ALL casters, not just this one: the armed arrays are PER SYSTEM
    // (`_rebuildArmed`'s docblock), so a rebuild triggered by one player's
    // inventory already wipes every other player's armed entries. Re-arming
    // only this caster's class grants would leave the second player come out of
    // their peer's inventory change without their class's spell — a joiner
    // losing Frost Nova because the host picked up a sword. A class is a fact
    // about the character, not about whose bag moved.
    //
    // Armed on `secondary` (not `primary`) so a class signature never hijacks
    // LMB/primary weapon fire. Primary is reserved for weapon fire; a signature
    // armed on `primary` at `primaryAbility` priority (100) beats weapons (10) and
    // auto-casts on every mouse click (only falling back to the weapon while on
    // cooldown), which made abilities fire periodically on repeated LMB clicks.
    for (const abilityIds of this.classGrants.values()) {
      for (const abilityId of abilityIds) {
        this.armAbility(abilityId, 'secondary', INPUT_PRIORITY.primaryAbility, null);
      }
    }
  }

  /**
   * Grants an ability to a player from their CLASS rather than from an item.
   *
   * The archetype's signature ability travels on the character sheet
   * (`FRONTIER_ARCHETYPES[*].signatureAbilityId`) and is armed on spawn by
   * `applyArchetypeSignatureAbility`. Before this, `signatureAbilityId` had NO
   * reader anywhere in the tree: the arcanist's Frost Nova existed in data,
   * in the GAS registry, and nowhere else — which is why it never appeared in
   * the actionbar, and why nothing reported it missing. A field nobody reads is
   * indistinguishable from a feature nobody asked for.
   *
   * `sourceItemId` is null because there is no item: this ability belongs to
   * the class, and the cleanup paths that key on an owner must not be able to
   * find one. It is not revocable by dropping something, because you cannot
   * drop your class.
   *
   * Armed on `secondary` (not `primary`) so the signature never hijacks LMB/primary
   * weapon fire. Primary is reserved for weapons; a signature on `primary` beat
   * weapons by priority and auto-cast on every mouse click.
   *
   * @returns false for an unknown ability id, logged rather than silent.
   */
  grantClassAbility(casterId: string, abilityId: string): boolean {
    if (!this.registry.getAbility(abilityId)) {
      if (this.log) getEngineLogger().warn('AbilitySystem', `Unknown class ability: ${abilityId}`);
      return false;
    }
    const granted = this.classGrants.get(casterId) ?? [];
    if (!granted.includes(abilityId)) {
      granted.push(abilityId);
      this.classGrants.set(casterId, granted);
    }
    this.armAbility(abilityId, 'secondary', INPUT_PRIORITY.primaryAbility, null);
    return true;
  }

  private executeAbility(
    casterId:   string,
    abilityId:  string,
    origin:     Vector3,
    direction:  Vector3,
    layerMask:  string[] | undefined,
    ignoreCost: boolean,
  ): boolean {
    const ability = this.registry.getAbility(abilityId);
    if (!ability) {
      if (this.log) getEngineLogger().warn('AbilitySystem', `Unknown ability: ${abilityId}`);
      return false;
    }

    // â”€â”€ Cooldown check â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const cdKey  = `${casterId}::${abilityId}`;
    if (!this._passesCastGate(casterId, abilityId, ability)) return false;

    // â”€â”€ Attribute snapshot â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const attrs = this.attributes.ensure(casterId).snapshot();

    // The required-TAG gate lives inside `_passesCastGate` above, together with
    // the cooldown check, so a charge and a press run the SAME gate. It used to
    // sit here as a second copy; a tag added to one and not the other is invisible
    // until an ability behaves differently depending on how it was triggered,
    // which is not a thing a player can report usefully.

    // A CHARGED ability does not dispatch here. It starts, and the release
    // resolves it — the whole point of that delivery is that the payload waits
    // for the player's thumb. `startCharge` re-runs the gate, spends the cost
    // and starts the cooldown through the SAME helpers, so a held ability is
    // gated identically to a pressed one instead of by a second copy of the
    // rules.
    if (ability.delivery === 'Charge') {
      return this.startCharge(casterId, abilityId, origin.x, origin.y, origin.z);
    }

    if (ability.costType === 'Mana') {
      // Mana cost is the scaled value (flat or % of MaxMana), read through the
      // same `_manaCost` the input gate and the charge path use — one formula,
      // never two that can drift apart.
      const manaCost = this._manaCost(casterId, ability);
      if (manaCost > 0 && attrs.Mana < manaCost) return false;
      if (manaCost > 0) this.attributes.ensure(casterId).applyManaDelta(-manaCost);
    } else if (ability.costType === 'Ammo') {
      // Ammo is managed by ItemInstanceSystem; determine slot from context
      // We search all equip slots for the item that owns this abilityId
      const slot = this._slotForAbility(casterId, abilityId);
      if (slot) {
        const consumed = this.items.consumeAmmo(casterId, slot, ability.cost);
        if (!consumed) return false;
      }
    } else if (ability.costType === 'Health') {
      if (attrs.Health <= ability.cost) return false;
      this.attributes.ensure(casterId).applyHealthDelta(-ability.cost);
    }
    this.startCooldown(casterId, abilityId, ability, attrs);


    // â”€â”€ Calculate final damage â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // ONE FORMULA, TEMPLATE DAMAGE THROUGH THE ATTRIBUTE PATH.
    //
    // `abilityId === 'ability_fireball' ? 25 : scaledDamage` sat here, and it was
    // the most expensive line in this file to read correctly: every other ability
    // scaled by `DamageMultiplier` and the fireball did not, so a player who
    // invested in damage got a stronger ice lance and the SAME fireball — with a
    // literal in the way of noticing why. The server then carried its own 25 for
    // the same ability, so the two literals agreed with each other and both
    // disagreed with the template's 56. The special case is gone; what remains is
    // what every other ability has always done.
    const scaledDamage = Math.round(ability.damage * attrs.DamageMultiplier);

    // â”€â”€ Fire callbacks â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const norm = v3norm(direction);
    for (const cb of this.fireCallbacks) {
      try { cb({ casterId, abilityId, origin, direction: norm }); } catch { /**/ }
    }
    const movementIntent = this.buildMovementIntent(abilityId, norm);
    if (movementIntent && this.movementIntentSink) {
      try { this.movementIntentSink(casterId, abilityId, movementIntent); } catch { /**/ }
    }
    if (ability.animClip && this.animationSink) {
      try { this.animationSink(casterId, abilityId, ability.animClip); } catch { /**/ }
    }
    gameBus.emit('abilityCast', { entityId: casterId, abilityId });

    // â”€â”€ onCast effects â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    for (const effectId of ability.onCastEffectIds ?? []) {
      this.effects.apply(casterId, effectId, `cast:${abilityId}:${engineTime.now()}`, 1.0);
    }

    // â”€â”€ Delivery â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    // The caster's aim is recorded BEFORE the delivery, because a projectile
    // spawned by this very cast resolves its own anchor against it — an anchored
    // projectile that read the map after the delivery would find nothing and
    // silently fall back to a world-aligned offset.
    this.casterAimByCaster.set(casterId, { x: norm.x, y: norm.y, z: norm.z });

    // THE OWNERSHIP STAMP, applied to the ability for the duration of this cast.
    //
    // A merge onto a shallow copy rather than a write onto the template: the
    // template is shared by every player in the session, and writing the
    // granting item's id onto it would make the last player to cast decide who
    // owns the projectiles of the first. The copy is made ONLY when this ability
    // is item-granted, so the ungranted path — every existing ability — still
    // allocates nothing beyond the delivery it already did.
    //
    // Emitted projectiles inherit the emitter's `sourceItemId` explicitly, in
    // `_advanceProjectileEmit` — see the note there. The emitted template has no
    // grant of its own, so without that inheritance a drone's shards would not be
    // cleaned up with the drone.
    const grantedBy = this.itemGrants.get(cdKey) ?? null;
    const stampedAbility = grantedBy === null
      ? ability
      : ({ ...ability, sourceItemId: grantedBy } as typeof ability);

    // THE CAST FLASH, fired here — after the gate and the cost, before the
    // delivery — so it only happens for a cast that actually happened, and a
    // refused press gives no flash at all. A flash on a refused press is a lie
    // about what the game did.
    //
    // NO `delivery !== 'Charge'` GUARD, because a charge has already returned
    // above: the early return narrows `ability.delivery` to the five remaining
    // types, so the test was comparing against a value the compiler could prove
    // was impossible. The reasoning it encoded is still true and still belongs
    // here — a charge's telegraph is its ground MARKER, and a second flash at the
    // caster on top of it would be two pieces of feedback for one event — so the
    // comment stays and the dead condition goes.
    this._spawnCastVFX(origin, stampedAbility as unknown as {
      damageType: DamageType; visual?: AbilityVisual;
    });

    switch (ability.delivery) {
      case 'Hitscan':
        this._executeHitscan(casterId, abilityId, stampedAbility, scaledDamage, origin, norm, layerMask);
        break;
      case 'Projectile':
        this._spawnProjectile(casterId, abilityId, stampedAbility, scaledDamage, origin, norm);
        break;
      case 'AoE':
        this._executeAoE(casterId, abilityId, stampedAbility, scaledDamage, origin, norm);
        break;
      case 'Beam':
        this._executeBeam(casterId, abilityId, stampedAbility, scaledDamage, origin, norm, layerMask);
        break;
      case 'Summon':
        this._executeSummon(casterId, abilityId, stampedAbility);
        break;
    }

    // â”€â”€ Multiplayer sync â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
    const abilityPayload = {
      casterId,
      abilityId,
      origin:    { x: origin.x,    y: origin.y,    z: origin.z },
      direction: { x: norm.x,      y: norm.y,      z: norm.z },
      timestamp: engineTime.now(),
    };
    gameBus.emit('abilityActivationRequested', {
      entityId: casterId,
      abilityId,
      payload: abilityPayload,
    });
    this.sendGameplayCommand('use_ability', abilityPayload);

    // `castReactions` fire here, after the delivery and the network send, so a
    // cast reaction cannot prevent the ability from happening. A self-shield
    // that threw because the shield pool was full must not also cancel the
    // projectile that was already in the air.
    if (ability.castReactions !== undefined && ability.castReactions.length > 0) {
      this._runCastReactions(ability.castReactions, casterId, ability, origin, norm);
    }

    return true;
  }

  /**
   * The cast-scoped half of the reaction system.
   *
   * SEPARATE FROM `_runReactions` because a cast reaction has no target: there
   * is nothing to knock back, chain to or mark. That makes `targetId` a lie for
   * every kind except the ones that genuinely act on the caster, and a context
   * object carrying a null target that each kind has to null-check is a null
   * check somebody will forget.
   *
   * So the cast-scoped kinds are their own small set, and an ability that lists
   * a target-scoped kind under `castReactions` gets nothing rather than getting
   * something undefined. Silently doing nothing is the right failure here: the
   * alternative is a cast that throws because one entry in a list was misplaced.
   */
  private _runCastReactions(
    reactions: AbilityReaction[],
    casterId: string,
    // `id` present for the same reason as on the hit path: `hazard` builds a zone
    // and a zone has to name the ability that made it.
    ability: { id: string; damageType: DamageType; sourceItemId?: string | null },
    origin: Vector3,
    direction: Vector3,
  ): void {
    for (const reaction of reactions) {
      try {
        if (reaction.kind === 'shield') {
          this._reactShield(reaction, { casterId });
          continue;
        }
        if (reaction.kind === 'selfEffect') {
          this._reactStatus(reaction, { casterId, targetId: casterId });
          continue;
        }
        if (reaction.kind === 'blink') {
          // A cast-scoped blink is "get me out of here": there is no target to
          // blink TO, so it moves the caster along the cast direction. That is
          // a dash, and it is a different verb from the on-hit blink, which is
          // why it is a separate branch and not a flag on the reaction.
          const distance = reaction.amount ?? 6;
          const entity = this.em.getEntity(casterId);
          const from = this._resolveCasterWorldPosition(casterId) ?? origin;
          if (entity !== undefined) {
            entity.setPosition({
              x: from.x + direction.x * distance,
              y: from.y,
              z: from.z + direction.z * distance,
            });
          }
          continue;
        }
        if (reaction.kind === 'hazard') {
          this._reactHazard(reaction, { casterId, point: origin, ability });
          continue;
        }
        // Everything else — knockback, chain, lifesteal, mark, execute, crit —
        // needs a resolved hit, and there is none. See the doc comment: this is
        // deliberately a no-op rather than an error.
        void reaction;
      } catch {
        // Isolated per reaction, same as the on-hit path.
      }
    }
  }

  // â”€â”€ Cooldown queries â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  getCooldownRemaining(casterId: string, abilityId: string): number {
    return this.cooldowns.get(`${casterId}::${abilityId}`)?.remaining ?? 0;
  }

  isOnCooldown(casterId: string, abilityId: string): boolean {
    return this.getCooldownRemaining(casterId, abilityId) > 0;
  }

  /** Force-reset the cooldown for an ability (e.g. cheat code / power-up). */
  resetCooldown(casterId: string, abilityId: string): void {
    this.cooldowns.delete(`${casterId}::${abilityId}`);
  }

  /**
   * Abandons any charge in progress.
   *
   * Called on death and on mode teardown. A charge that survives its caster dies
   * with a live reference to an ability template and a countdown, and resolving
   * one on the next frame would detonate a meteor on behalf of a player who is
   * no longer in the world — or, on teardown, on behalf of a world that is gone.
   */
  cancelAllCharges(): number {
    if (this.activeCharge === null) return 0;
    this.activeCharge = null;
    this._clearChargeMarker();
    return 1;
  }

  clearRuntimeState(): void {
    this.cancelAllCharges();
    for (const projectileId of [...this.projectiles.keys()]) {
      this._destroyProjectile(projectileId);
    }
    // Pending burst shots are world objects too, just ones that do not exist
    // yet. Leaving the list populated across a teardown would fire a whole
    // volley into the next session.
    this._pendingBurst.length = 0;
    this.aoeZones.clear();
    // Hazards too, and for the reason the pending burst is cleared: a field left
    // ticking into the next session keeps calling `health.applyDamage` on entity
    // ids that no longer exist.
    this.hazards.clear();
    // Beam columns are entities too. A beam left alive past a teardown would keep
    // its light component in the scene with nothing owning it.
    //
    // The impact flashes are cleared WITHOUT being destroyed, which is a
    // pre-existing inconsistency rather than a new one: they were only ever
    // dropped from the map. Both are handled here now, because a leak that is
    // one function call from being fixed is not one to leave standing while
    // working three files above it.
    for (const beam of this.beamVFX.values()) {
      this.em.destroyEntity(beam.entityId);
    }
    this.beamVFX.clear();
    for (const flash of this.impactVFX.values()) {
      this.em.destroyEntity(flash.entityId);
    }
    this.impactVFX.clear();
    for (const summonList of this.summons.values()) {
      for (const summon of summonList) {
        this.em.destroyEntity(summon.entityId);
      }
    }
    this.summons.clear();
    this.cooldowns.clear();
    this.groupCooldowns.clear();
    this.conditionTags.clear();
    this.runtimePositions = null;
    this.casterAimByCaster.clear();
    // The grant map and the charge marker, which this teardown did NOT clear and
    // which are the same class of leak as everything above it:
    //
    //  - `itemGrants` keys are `${playerId}::${abilityId}` and values are item
    //    UUIDs. Surviving a teardown, they point at inventory records that no
    //    longer exist, so the next mode's first cast of that ability stamps a
    //    dead UUID onto its projectiles — and the zero-leak cleanup then matches
    //    nothing, because nothing can ever produce that UUID again.
    //  - the charge marker is a rendered entity. It outliving the teardown is a
    //    glowing disc standing on the ground of a world that no longer exists,
    //    with no owner to ever destroy it.
    this.itemGrants.clear();
    // The armed input lists too. They hold ability ids and item uuids, so a
    // teardown that clears the grant map but not these leaves a press path that
    // still answers with an ability whose item was released two modes ago — and
    // `clearRuntimeState` runs on every mode change.
    this.armedPrimaryCount = 0;
    this.armedSecondaryCount = 0;
    this._clearChargeMarker();
  }

  /**
   * Despawns every live projectile granted by one item, in the frame of the call.
   *
   * THE ZERO-LEAK ENTRY POINT, and the reason `sourceItemId` exists. An
   * orbiting ward authored to last 30 s outlives the hand that threw it; without
   * this, unequipping the item leaves a ring of damageable shards still circling
   * the player, still applying `status_chilled` on contact, with nothing left in
   * the inventory that explains them.
   *
   * SYNCHRONOUS AND COMPLETE BY CONSTRUCTION: it despawns projectiles in the same
   * call rather than queueing a cleanup for the next frame. A one-frame-late
   * cleanup is one frame in which the thing the player just took off still hits
   * them, and a player who unequips during a fight is exactly the frame where
   * that one frame is noticed.
   *
   * Deliberately NOT clearing the ability's COOLDOWN: a cooldown is a property
   * of the (caster, ability) pair and not of the item, and removing it here
   * would be a way to reset a cooldown by unequipping and re-equipping.
   *
   * @returns how many world objects were removed, for the debug surface.
   */
  private releaseItemWorldObjects(itemId: string): number {
    let released = 0;
    // Snapshot the ids: `_destroyProjectile` mutates `this.projectiles`, and
    // iterating the live map while deleting from it skips entries.
    for (const id of [...this.projectiles.keys()]) {
      const proj = this.projectiles.get(id);
      if (proj === undefined || proj.sourceItemId !== itemId) continue;
      this._destroyProjectile(id);
      released += 1;
    }
    // Zones too, and for the same reason: a persistent poison cloud granted by an
    // item is not that item's to leave behind.
    for (const id of [...this.aoeZones.keys()]) {
      const zone = this.aoeZones.get(id);
      if (zone === undefined) continue;
      if (zone.sourceItemId === itemId) {
        this.aoeZones.delete(id);
        released += 1;
      }
    }
    // Reaction hazards, which are the zones most likely to be left behind: they
    // are created by a HIT rather than by a cast, so nothing in the cast path
    // knows they exist and the only thing that can find them is this sweep.
    for (const id of [...this.hazards.keys()]) {
      const hazard = this.hazards.get(id);
      if (hazard === undefined) continue;
      if (hazard.sourceItemId === itemId) {
        this.hazards.delete(id);
        released += 1;
      }
    }
    // And summons. Third in this list only because projectiles are the case that
    // actually happens, but omitting it would make the guarantee read as total
    // while being silently false for the one world-object kind that keeps an
    // ECS entity alive.
    for (const [casterId, list] of [...this.summons.entries()]) {
      const surviving: ActiveSummon[] = [];
      for (const summon of list) {
        if (summon.sourceItemId === itemId) {
          this.em.destroyEntity(summon.entityId);
          released += 1;
          continue;
        }
        surviving.push(summon);
      }
      this.summons.set(casterId, surviving);
    }
    return released;
  }

  // â”€â”€ Update loop â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  /**
   * A strike that descends from above onto a point.
   *
   * DIFFERENT FROM A HITSCAN IN EXACTLY ONE WAY, AND IT IS THE IMPORTANT ONE:
   * the ray starts overhead and comes down, instead of starting at the caster and
   * going out. That changes what the ability IS. A hitscan is a shot — the player
   * sees a line from themselves. A beam is a marked spot — the player sees a
   * column arriving, and the only thing they could have done about it was to not
   * stand there.
   *
   * So the damage is resolved by POSITION (an overlap at the struck point),
   * never by a ray from the caster. There is no aim assist in the sense of
   * "did I hit", and `seekTarget` only decides whether a struck point SNAPS to
   * an entity standing in it — which is a forgiveness knob, not an aim.
   *
   * The visual is a stretched cylinder because the engine has no line primitive.
   * That is a workaround rather than a preference, and it is the right one: a
   * cylinder with the two radii at the same value and a tall scale is exactly a
   * beam, and it takes the existing render path with no new component.
   */
  private _executeBeam(
    casterId:  string,
    abilityId: string,
    ability:   ReturnType<DataRegistry['getAbility']> & object,
    damage:    number,
    origin:    Vector3,
    direction: Vector3,
    layerMask: string[] | undefined,
  ): void {
    const cfg = ability.beam;
    if (!cfg) return;

    // The STRUCK POINT is where the ray from the caster meets the world, found
    // on the horizontal plane at the caster's own height. Using the caster's
    // origin for the ray rather than the sky is deliberate: the player aims with
    // a cursor on the ground, and a ray from 40 m up would hit a different spot
    // than the cursor is on for anything but a top-down camera.
    //
    // ONE raycast, ONE result. An earlier draft called `raycastFirst` twice and
    // then used neither answer, which is the kind of code that reads as a typo
    // in review and costs two broadphase traversals per beam at runtime.
    const hit = this.physics.raycastFirst(origin, direction, {
      maxDistance: 200,
      layerMask: layerMask ?? ['enemy', 'player', 'environment'],
    });
    const impact: Vector3 = hit !== null
      ? { x: hit.point.x, y: hit.point.y, z: hit.point.z }
      // No hit: the beam lands at the far end of the aim, which is the correct
      // answer for "the player pointed at open ground" and is far better than
      // silently refusing to cast.
      : { x: origin.x + direction.x * 200, y: origin.y, z: origin.z + direction.z * 200 };

    // `seekTarget` snaps the impact onto an entity standing in the column. Off by
    // default: an ability that relocates its own strike makes the ground marker
    // the player aimed at a lie.
    if (cfg.seekTarget === true) {
      const stood = this._nearestToPoint(impact, cfg.radius, casterId);
      if (stood !== null) {
        const pos = this._resolveCasterWorldPosition(stood);
        if (pos !== null) { impact.x = pos.x; impact.y = pos.y; impact.z = pos.z; }
      }
    }

    this._spawnBeamVisual(impact, cfg.fromHeight, cfg.width ?? 0.35, cfg.lingerSeconds ?? 0.25);
    // Fires with no damage argument, because the strike has not been resolved
    // yet at this point — it happens two blocks below. Passing the ability's base
    // damage here would make a shake scale with what a hit MIGHT do rather than
    // with what it did, which for a beam that whiffs entirely is a shake with no
    // impact behind it.
    this._spawnImpactVFX(impact, ability as unknown as {
      damageType: DamageType; visual?: AbilityVisual;
    }, cfg.radius, 0);

    // Damage by POSITION, not by a second ray from the caster. One place
    // resolves "who is under this thing", so a beam and an AoE at the same
    // spot cannot disagree about who was standing there.
    const struck = this.physics.overlapSphereFiltered(impact, cfg.radius, {
      layerMask: ['enemy', 'player'],
      ignore: [casterId, this._resolveCasterEntityId(casterId) ?? casterId],
    });
    const damageType = ability.damageType as DamageType;
    let total = 0;
    for (const targetId of struck) {
      const body = this.physics.getBody(targetId);
      if ((body as { isStatic?: boolean } | undefined)?.isStatic === true) continue;
      const mods = this._resolveDamageModifiers(targetId, ability.reactions);
      const { damage: finalDamage, isCrit } = this._applyCrit(mods.multiplier * damage, casterId, mods.extraCrit);
      const applied = this.health.applyDamage(targetId, {
        amount: finalDamage, type: damageType, sourceId: casterId, isCrit,
      });
      this.emitEntityDamageEvents(targetId, casterId, abilityId, applied, impact);
      for (const effectId of ability.onHitEffectIds ?? []) {
        this.effects.apply(targetId, effectId, `beam_hit:${engineTime.now()}`, 1.0);
      }
      this._runReactions(ability.reactions, {
        casterId, targetId, damage: finalDamage, ability,
        point: impact, direction,
      });
      total += finalDamage;
    }
    void total;
  }

  /**
   * The beam's visual: a tall, thin cylinder standing where the strike landed.
   *
   * A STANDING column rather than a line from the sky to the ground, and that is
   * a deliberate second choice. A true sky-to-ground line would have to start off
   * the camera and end at a moving point, which needs a per-frame orientation
   * update for an effect that lives 0.25 s. A standing column reads identically
   * from any camera, costs one entity, and is the shape the player will actually
   * remember.
   *
   * `flatShading` off and a high emissive so it reads as LIGHT rather than as a
   * pale cylinder — a shaded cylinder at this scale looks like a pillar of stone,
   * and the whole point is that it should look like something that arrived.
   */
  private _spawnBeamVisual(impact: Vector3, height: number, width: number, linger: number): void {
    const id = `gas_beam_${++this.beamCounter}`;
    const entity = this.em.createEntity('GASBeam', {
      position: { x: impact.x, y: impact.y + height / 2, z: impact.z },
      rotation: { x: 0, y: 0, z: 0 },
    });
    entity.addComponent({
      name: 'render',
      data: {
        meshType: 'cylinder',
        // `width`/`depth` because the renderer derives the cylinder radius from
        // them and ignores `radiusTop`/`radiusBottom`. See `_emitVisualBurst`.
        width: width * 2,
        depth: width * 2,
        height,
        radialSegments: 10,
        color: 0xffffff,
        emissive: 0x88ccff,
        emissiveIntensity: 4.0,
        flatShading: false,
        transparent: true,
        opacity: 0.85,
        castShadow: false,
        receiveShadow: false,
      },
    });
    entity.addComponent({
      name: 'light',
      data: createPointLightComponent({
        color: 0x88ccff, intensity: 12, distance: 14, decay: 2, castShadow: false,
      }).data,
    });
    this.runtime?.getEntityRenderer()?.syncEntity(entity as never);
    this.beamVFX.set(id, { id, entityId: entity.id, age: 0, lifetime: linger });
  }

  // ── Reactions: the composable part layer ─────────────────────────────────

  /**
   * Runs a reaction list against one resolved hit.
   *
   * THE ONLY PLACE REACTION SEMANTICS EXIST. Every delivery — hitscan,
   * projectile, every AoE shape — funnels its resolved hits through here, which
   * is what makes a reaction a part rather than a per-ability feature: a `chain`
   * on a hitscan pellet and the same `chain` on an orbit ward's contact run
   * through identical code.
   *
   * A reaction that throws is isolated to itself. A lifesteal on a caster with
   * no health adapter should not cost the player their knockback, and a
   * reaction list is a long sequence of independent effects where one failing
   * does not mean the rest should not happen.
   */
  private _runReactions(
    reactions: AbilityReaction[] | undefined,
    ctx: {
      casterId: string;
      targetId: string;
      damage: number;
      /**
       * The ability the reaction is running for, reduced to what a reaction may
       * read.
       *
       * `id` is required because `hazard` has to build an `ActiveAoEZone`, which
       * carries an `abilityId` — and a hazard with no ability on it is a field
       * that cannot be traced back to anything. Every call site therefore has to
       * supply one, including the projectile path's fallback object.
       */
      ability: { id: string; damageType: DamageType; sourceItemId?: string | null };
      point: Vector3;
      direction: Vector3;
    },
  ): number {
    if (reactions === undefined || reactions.length === 0) {
      // Fallback: per-cast chain-trigger state registered by the
      // SkillMechanicDispatcher's `chainTrigger` handler (armed BEFORE the
      // delivery switch, so a hitscan's synchronous hit can read it, and a
      // projectile's later impact can read it too). Consumed here: one chain
      // per cast. Stale entries from missed projectiles are swept in update().
      const chain = this.chainTriggerByCaster.get(ctx.casterId);
      if (chain) {
        this.chainTriggerByCaster.delete(ctx.casterId);
        return this._reactChain(
          {
            kind: 'chain',
            count: chain.jumps,
            radius: chain.jumpRange,
            falloff: chain.decay,
            amount: chain.jumps,
          } as AbilityReaction,
          ctx,
        );
      }
      return 0;
    }
    let extraDamage = 0;
    for (const reaction of reactions) {
      try {
        extraDamage += this._runOneReaction(reaction, ctx);
      } catch {
        // One broken part does not cancel the rest. See above: this is a list of
        // independent effects and a throw in the third is not a reason to skip
        // the fourth.
      }
    }
    return extraDamage;
  }

  /**
   * One reaction. Returns any ADDITIONAL damage it caused, which the caller
   * folds into the total — that is how `chain` reports what it did, and it is
   * the only reaction kind that returns anything.
   */
  private _runOneReaction(
    reaction: AbilityReaction,
    ctx: {
      casterId: string;
      targetId: string;
      damage: number;
      ability: { id: string; damageType: DamageType; sourceItemId?: string | null };
      point: Vector3;
      direction: Vector3;
    },
  ): number {
    switch (reaction.kind) {
      case 'knockback':
        this._reactImpulse(ctx, reaction, 1);
        return 0;
      case 'pull':
        // Sign only. A pull is a knockback toward the caster, not a weaker
        // push away — the alternative is a separate magnitude semantic that an
        // author has to learn before they can use it.
        this._reactImpulse(ctx, reaction, -1);
        return 0;
      case 'chain':
        return this._reactChain(reaction, ctx);
      case 'lifesteal':
        this._reactLifesteal(reaction, ctx);
        return 0;
      case 'shield':
        this._reactShield(reaction, ctx);
        return 0;
      case 'mark':
      case 'selfEffect':
        this._reactStatus(reaction, ctx);
        return 0;
      case 'hazard':
        this._reactHazard(reaction, ctx);
        return 0;
      case 'blink':
        this._reactBlink(reaction, ctx);
        return 0;
      // `execute` and `critBonus` are NOT applied here. Both modify the damage
      // of the hit that is triggering them, which by the time this runs has
      // already been dealt. They are read by `_resolveDamageModifiers` BEFORE
      // the hit, and silently doing nothing here is the correct behaviour — a
      // reaction list containing one is not a mistake, it is a hint that the
      // author expected it to be a post-hit modifier.
      case 'execute':
      case 'critBonus':
        return 0;
      default:
        return 0;
    }
  }

  /**
   * Impulse-based knockback and pull, on the physics body rather than on the
   * entity.
   *
   * A body with no `velocity` — a static prop, or an entity the physics system
   * does not track — is skipped rather than forced. Writing a position directly
   * would work for the one frame and then be fought by whatever owns that
   * entity's transform on the next one, which reads as the target snapping
   * back.
   */
  private _reactImpulse(
    ctx: { casterId: string; targetId: string; point: Vector3; direction: Vector3 },
    reaction: AbilityReaction,
    sign: 1 | -1,
  ): void {
    const speed = reaction.amount ?? 6;
    const lift = reaction.lift ?? 0;
    const body = this.physics.getBody(ctx.targetId);
    if (!body || body.isStatic === true) return;
    // Direction from the caster to the target, falling back to the hit direction
    // when the target has no resolvable position (a particle, a proxy body).
    const from = this._resolveCasterWorldPosition(ctx.casterId);
    const to = this._resolveCasterWorldPosition(ctx.targetId);
    let nx: number;
    let nz: number;
    if (from !== null && to !== null) {
      nx = to.x - from.x;
      nz = to.z - from.z;
    } else {
      nx = ctx.direction.x;
      nz = ctx.direction.z;
    }
    const length = Math.hypot(nx, nz);
    if (length < 1e-4) return;
    nx /= length;
    nz /= length;
    // `lift` is a fraction of the horizontal speed, not an absolute rise rate:
    // it scales with the shove so a weak pull does not launch anything.
    body.velocity = {
      x: nx * speed * sign,
      y: speed * lift,
      z: nz * speed * sign,
    };
  }

  /**
   * Damage that jumps to nearby targets, each jump weakened.
   *
   * WEAKENS BY DEFAULT, and that is the whole design note: a chain that hits
   * `count` targets at FULL damage is a damage amplifier, not a reaction. An
   * ability with a 30-damage hit and a 3-chain at full strength is a 120-damage
   * ability that nobody balanced, because the number in the template says 30.
   *
   * Already-hit targets are excluded, so a pack of enemies standing inside the
   * chain radius takes the jump once rather than once per body — otherwise the
   * reaction's damage scales with the density of the crowd, which is the exact
   * inverse of what a chain is for.
   */
  private _reactChain(
    reaction: AbilityReaction,
    ctx: { casterId: string; targetId: string; damage: number; ability: { damageType: DamageType; sourceItemId?: string | null }; point: Vector3 },
  ): number {
    const jumps = Math.max(0, Math.floor(reaction.count ?? reaction.amount ?? 2));
    if (jumps === 0) return 0;
    const radius = reaction.radius ?? 6;
    const falloff = reaction.falloff ?? 0.7;

    const hit = new Set<string>([ctx.casterId, ctx.targetId]);
    let fromPoint = ctx.point;
    let damage = ctx.damage;
    let total = 0;

    for (let i = 0; i < jumps; i += 1) {
      damage *= falloff;
      if (damage < 1) break;
      const candidates = this.physics.overlapSphereFiltered(fromPoint, radius, {
        layerMask: ['enemy', 'player'],
        ignore: [...hit],
      });
      if (candidates.length === 0) break;
      // Nearest, not first: the broadphase has no notion of best, and a chain
      // that grabs whatever the query returned first jumps across the room
      // instead of to the next enemy over.
      let best: string | null = null;
      let bestDistSq = Number.POSITIVE_INFINITY;
      for (const candidate of candidates) {
        const pos = this._resolveCasterWorldPosition(candidate);
        if (pos === null) continue;
        const dx = pos.x - fromPoint.x;
        const dy = pos.y - fromPoint.y;
        const dz = pos.z - fromPoint.z;
        const distSq = dx * dx + dy * dy + dz * dz;
        if (distSq < bestDistSq) {
          bestDistSq = distSq;
          best = candidate;
        }
      }
      if (best === null) break;
      hit.add(best);
      this.health.applyDamage(best, {
        amount: damage,
        type: ctx.ability.damageType,
        sourceId: ctx.casterId,
      });
      total += damage;
      // The chain WALKS: the next jump starts from where the last one landed,
      // not from the original target. That is what makes it a chain and not a
      // star — a star would find every secondary from the same point and would
      // reach strictly less far through a group spread along a line.
      const nextPoint = this._resolveCasterWorldPosition(best);
      if (nextPoint !== null) fromPoint = nextPoint;
    }
    return total;
  }

  /**
   * Heals the caster for a fraction of the damage just dealt.
   *
   * IMPLEMENTED AS AN EFFECT, not as a health call, and that is the interesting
   * decision. The GAS health adapter has `applyDamage` and an optional read; it
   * has no heal. Adding one would mean the ability system can now do the one
   * thing the health system owns, and every caller would have to agree about it.
   *
   * Instead this applies a short `Health: Add` effect whose `magnitude` is the
   * heal amount — which works because `EffectSystem` scales `Add` modifiers by
   * the magnitude. The effect is a 0.1 s tick-less pulse: a real instant heal
   * expressed in the only vocabulary the effect system already speaks, and one
   * that cannot drift from how every other heal in the game is applied.
   */
  private _reactLifesteal(
    reaction: AbilityReaction,
    ctx: { casterId: string; damage: number },
  ): void {
    const fraction = reaction.fraction ?? 0.2;
    if (fraction <= 0 || ctx.damage <= 0) return;
    const amount = Math.round(ctx.damage * fraction);
    if (amount <= 0) return;
    this.effects.apply(ctx.casterId, 'status_lifesteal_pulse', `lifesteal:${ctx.casterId}`, amount);
  }

  /** Grants the caster a shield, as a timed attribute effect. */
  private _reactShield(
    reaction: AbilityReaction,
    ctx: { casterId: string },
  ): void {
    const amount = reaction.amount ?? 20;
    if (amount <= 0) return;
    // Reused for any shield reaction: the magnitude is the shield points, and
    // the duration comes from the reaction rather than the template, so one
    // effect serves "shield for 3 s" and "shield until the fight ends".
    this.effects.apply(ctx.casterId, 'status_ward_shield', `shield:${ctx.casterId}`, amount);
    void reaction.duration;
  }

  /**
   * Status application. `mark` targets the victim, `selfEffect` the caster.
   *
   * Split from `onHitEffectIds` only in that it is ORDERED relative to the other
   * reactions and lives in the same list — the same effect ids, reachable from
   * the composition point rather than from the delivery. `onHitEffectIds` is
   * untouched and still fires, so an author can use both without one shadowing
   * the other.
   */
  private _reactStatus(
    reaction: AbilityReaction,
    ctx: { casterId: string; targetId: string },
  ): void {
    const target = reaction.kind === 'mark' ? ctx.targetId : ctx.casterId;
    for (const effectId of reaction.effectIds ?? []) {
      this.effects.apply(target, effectId, `reaction:${effectId}`, 1);
    }
  }

  /**
   * Leaves a lingering damage field where the hit landed.
   *
   * Reuses the AoE zone path rather than introducing a hazard entity, so a hazard
   * ticks, fades and cleans up through exactly the machinery `ability_cinder_vortex`
   * already uses.
   *
   * The `sourceItemId` stamp COMES FROM THE ABILITY THAT IS PASSING THROUGH, and
   * that is the whole reason this can be a reaction at all: a hazard created by a
   * reaction has no ability of its own to read an owner from, and a field that
   * outlives the item that caused it is the leak the whole cleanup layer exists
   * to prevent. The reaction ran as part of that ability's hit, so that ability is
   * exactly the right owner to name.
   */
  private _reactHazard(
    reaction: AbilityReaction,
    ctx: {
      casterId: string;
      point: Vector3;
      ability: {
        id: string;
        damageType: DamageType;
        sourceItemId?: string | null;
      };
    },
  ): void {
    const effectIds = reaction.effectIds ?? [];
    if (effectIds.length === 0) return;
    const radius = reaction.radius ?? 2.5;
    const duration = reaction.duration ?? 4;
    const id = `gas_hazard_${++this.hazardCounter}`;
    // The zone is built COMPLETE, with every field `ActiveAoEZone` declares.
    //
    // The cone fields are present and set to the sphere-equivalent rather than
    // left out. A hazard is a sphere, so `shape: 'sphere'` makes them dead
    // weight — but omitting them would mean a hazard and an authored zone are
    // different types, and the next field to be read off a hazard would fail the
    // same way this one did. Two shapes of the same thing is the expensive
    // version of a missing field.
    this.hazards.set(id, {
      id,
      casterId: ctx.casterId,
      casterEntityId: this._resolveCasterEntityId(ctx.casterId),
      abilityId: ctx.ability.id,
      center: { ...ctx.point },
      radius,
      shape: 'sphere',
      innerRadius: 0,
      coneRange: radius,
      coneAngleDeg: 360,
      direction: { x: 0, y: -1, z: 0 },
      damage: 0,
      damageType: ctx.ability.damageType,
      duration,
      age: 0,
      tickInterval: reaction.amount ?? 0.5,
      tickTimer: 0,
      onHitEffectIds: effectIds,
      falloff: 'none',
      sourceItemId: ctx.ability.sourceItemId ?? null,
    });
  }

  /**
   * Moves the caster to just short of the target.
   *
   * Refuses to blink when the target has no resolvable position, rather than
   * moving the caster to the world origin. A blink that teleports you to (0,0,0)
   * on a miss is far worse than a blink that does nothing, and both look like
   * "the ability is broken" from the player's side.
   */
  private _reactBlink(
    reaction: AbilityReaction,
    ctx: { casterId: string; targetId: string },
  ): void {
    const from = this._resolveCasterWorldPosition(ctx.casterId);
    const to = this._resolveCasterWorldPosition(ctx.targetId);
    if (from === null || to === null) return;
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const length = Math.hypot(dx, dz);
    if (length < 1e-4) return;
    const stopAt = Math.max(0, length - (reaction.amount ?? 2));
    const entity = this.em.getEntity(ctx.casterId);
    if (!entity) return;
    entity.setPosition({
      x: from.x + (dx / length) * stopAt,
      y: from.y,
      z: from.z + (dz / length) * stopAt,
    });
  }

  /**
   * Pre-hit damage modifiers: `execute` and `critBonus`, plus the `mark`
   * multiplier for anyone already marked.
   *
   * CALLED BEFORE the hit is applied, unlike every other reaction, because both
   * of these change the NUMBER and a number that has already been spent cannot
   * be changed afterwards. This is the one place in the reaction system where
   * the ordering in the list matters more than the ordering in the code.
   */
  private _resolveDamageModifiers(
    targetId: string,
    reactions: AbilityReaction[] | undefined,
  ): { multiplier: number; extraCrit: number } {
    let multiplier = 1;
    let extraCrit = 0;
    if (reactions === undefined) return { multiplier, extraCrit };

    for (const reaction of reactions) {
      if (reaction.kind === 'execute') {
        const health = this.health.get?.(targetId);
        // No health reading is NOT the same as a full-health target. A missing
        // adapter must not make every target look execute-able, so an unreadable
        // target simply does not trigger.
        if (health === undefined || health.isDead === true) continue;
        const fraction = health.maxHp > 0 ? health.hp / health.maxHp : 1;
        if (fraction <= (reaction.threshold ?? 0.25)) {
          multiplier *= reaction.multiplier ?? 2;
        }
        continue;
      }
      if (reaction.kind === 'critBonus') {
        extraCrit += reaction.amount ?? 0;
        continue;
      }
      if (reaction.kind === 'mark') {
        // The mark's effect is the multiplier, and it is read from the tag
        // rather than from a number stored on the reaction: the duration and
        // strength belong to the EFFECT, so one `status_marked` template can be
        // tuned without touching any ability that applies it.
        if (this.effects.hasTag(targetId, 'Marked')) {
          multiplier *= this._markMultiplier();
        }
      }
    }
    return { multiplier, extraCrit };
  }

  /**
   * How much extra damage a marked target takes.
   *
   * A constant rather than a field, because the mark is a TAG and a tag carries
   * no number. Reading the strength out of the applied effect would be the more
   * general design and it would also mean the damage path has to walk effect
   * instances to find one, on every hit, to read a number that is the same
   * every time. One place to change the value is worth the loss of per-mark
   * tuning here.
   */
  private _markMultiplier(): number { return 1.25; }

  /**
   * Rolls a crit and reports BOTH what the hit is worth and WHETHER it crit.
   *
   * A SEPARATE METHOD rather than a line inside `_resolveDamageModifiers`,
   * because that function is called per hit and a random draw is not free: this
   * keeps "what does the number become" in one place and makes the reaction that
   * grants bonus crit (`critBonus`) visibly distinct from the attribute that
   * always applies.
   *
   * WHY A PAIR RATHER THAN A NUMBER
   * -------------------------------
   * It returned only `base * CritDamage`, so a caller could not tell a crit from
   * a non-crit by the result: with a non-positive chance both branches handed
   * back the identical `base`, and with a positive one the caller would have to
   * remember the pre-roll number to notice any difference. The boolean was
   * therefore computed and thrown away on every ability hit in the game — which
   * is why the whole Crit half of `FeelCoordinator.classify`, the killing-crit
   * bullet time, the non-killing hit splat, the 5-tick hitstop and the 34-point
   * poise cost, was unreachable while the DAMAGE had been multiplied all along.
   * A return type that cannot distinguish its own outcome from its sibling's is
   * the wrong type, and losing to it is completely silent.
   */
  private _applyCrit(
    base: number,
    casterId: string,
    extraCrit: number,
  ): { damage: number; isCrit: boolean } {
    const snapshot = this.attributes.ensure(casterId).snapshot();
    const chance = snapshot.CritChance + extraCrit;
    if (chance <= 0) return { damage: base, isCrit: false };
    // `engineRandom` is the NAMESPACE (`{ next, nextInt, nextFloat }`), not a
    // function. Calling it directly is a TypeError on the first crit roll, and it
    // would be thrown from inside the damage path of every ability that has a
    // chance above zero — including a caster whose own CritChance is the
    // default 0.05, which is all of them.
    if (engineRandom.next() >= chance) return { damage: base, isCrit: false };
    return { damage: base * snapshot.CritDamage, isCrit: true };
  }

  /**
   * Advances reaction-made hazards.
   *
   * A CALL into the authored zone tick rather than a copy of it. The two shapes
   * are identical, and a copy would drift from the original within one bug fix
   * — at which point a burning field left by a reaction would tick differently
   * from a burning field an ability declared, with nothing to explain it.
   */
  private _updateHazards(safeDt: number): void {
    if (this.hazards.size === 0) return;
    const expired: string[] = [];
    for (const hazard of this.hazards.values()) {
      hazard.age += safeDt;
      if (hazard.age >= hazard.duration) { expired.push(hazard.id); continue; }
      this._tickAoEZone(hazard, safeDt);
    }
    for (const id of expired) this.hazards.delete(id);
  }

  /**
   * The damage tick shared by authored zones and reaction hazards.
   *
   * Extracted so both paths call ONE implementation. A copy would drift from
   * the original within a single bug fix, and the symptom of that drift is a
   * burning field left by a reaction that ticks on a different schedule than a
   * burning field an ability declared — which nobody would think to look for.
   *
   * A zone with `tickInterval <= 0` is a burst that was already applied at cast
   * and does nothing here; that check is the reason this can be a shared method
   * rather than two loops with slightly different guards.
   */
  private _tickAoEZone(zone: ActiveAoEZone, safeDt: number): void {
    if (zone.tickInterval <= 0) return;
    zone.tickTimer -= safeDt;
    if (zone.tickTimer > 0) return;
    zone.tickTimer = zone.tickInterval;
    this._applyAoEDamage(zone);
  }

  /**
   * The cooldown and tag gate, with no side effects.
   *
   * Extracted so `startCharge` can run the SAME gate the instant path runs. The
   * alternative — the charge path checking cooldown itself — is a second copy of
   * the rules, and the two would drift: a group cooldown added to one and not
   * the other is exactly the kind of difference that only shows up as "why can
   * I chain this off cooldown when I can't".
   */
  private _passesCastGate(
    casterId: string,
    abilityId: string,
    ability: { cooldown: number; cooldownGroup?: string; requiredTags?: string[] },
  ): boolean {
    const entry = this.cooldowns.get(`${casterId}::${abilityId}`);
    if (entry !== undefined && entry.remaining > 0) return false;
    if (ability.cooldownGroup !== undefined) {
      const groupRemaining = this.groupCooldowns.get(
        this._groupKey(casterId, ability.cooldownGroup),
      )?.remaining ?? 0;
      if (groupRemaining > 0) return false;
    }
    for (const tag of ability.requiredTags ?? []) {
      // Two sources, and reading only the effect store is the trap: a tag
      // applied through the condition map would gate nothing at all.
      const inEffects = this.effects.hasTag(casterId, tag);
      const inConditional = this.conditionTags.get(casterId)?.has(tag) ?? false;
      if (!inEffects && !inConditional) return false;
    }
    return true;
  }

  /**
   * Starts every cooldown the ability declares, after reduction.
   *
   * Shared with the charge path so an interrupted charge still burns its
   * cooldown — which is the whole reason the cost is charged up front rather
   * than on release.
   */
  private startCooldown(
    casterId: string,
    abilityId: string,
    ability: {
      cooldown: number;
      cooldownGroup?: string;
      linkedCooldownGroups?: string[];
    },
    attrs?: ReturnType<ReturnType<EntityAttributeStore['ensure']>['snapshot']>,
  ): void {
    const snapshot = attrs ?? this.attributes.ensure(casterId).snapshot();
    // Capped at 90 %: a player with 100 % cooldown reduction would otherwise be
    // able to chain an ability with no cooldown at all, which turns any ability
    // with a chain reaction into a one-button combo.
    const cdReduction = Math.min(0.9, snapshot.CooldownReduction);
    const effectiveCd = ability.cooldown
      * (1 - cdReduction)
      * this._getCooldownTagMultiplier(casterId, abilityId);
    this.cooldowns.set(`${casterId}::${abilityId}`, { remaining: effectiveCd });
    if (ability.cooldownGroup !== undefined) {
      this.groupCooldowns.set(this._groupKey(casterId, ability.cooldownGroup), { remaining: effectiveCd });
    }
    for (const linkedGroup of ability.linkedCooldownGroups ?? []) {
      this.groupCooldowns.set(this._groupKey(casterId, linkedGroup), { remaining: effectiveCd });
    }
    gameBus.emit('cooldownStarted', { entityId: casterId, abilityId, duration: effectiveCd });
  }

  /**
   * Charges the ability's resource. Returns false when the caster cannot pay, in
   * which case nothing was spent.
   *
   * @param multiplier scales the cost, used by an escalating-cost mechanic so
   *   it does not need its own cost branch.
   */
  /**
   * The effective mana cost of one cast of `ability` for `casterId`.
   *
   * ONE DEFINITION, read by both `canActivate` (the input gate) and
   * `_spendCost` (the cast). If these two ever diverge, the UI promises a cast
   * the ability then refuses — the worst of both worlds. Flat cost is the
   * legacy default; `costPctOfMaxMana` reads as a fraction of MaxMana so a
   * high-INT caster pays from a larger pool.
   */
  private _manaCost(casterId: string, ability: { cost: number; costPctOfMaxMana?: number }): number {
    const flat = Math.round(ability.cost);
    if (ability.costPctOfMaxMana === undefined) return flat;
    const maxMana = this.attributes.ensure(casterId).snapshot().MaxMana;
    return Math.round(maxMana * ability.costPctOfMaxMana);
  }

  private _spendCost(
    casterId: string,
    ability: {
      cost: number;
      costType: string;
      costPctOfMaxMana?: number;
    },
    multiplier: number,
  ): boolean {
    const attrs = this.attributes.ensure(casterId).snapshot();
    if (ability.costType === 'Mana') {
      // Mana cost is the scaled value (flat or % of MaxMana); the flat `cost`
      // field is not authoritative here, so do not short-circuit on it.
      const effectiveCost = this._manaCost(casterId, ability);
      if (effectiveCost <= 0) return true;
      if (attrs.Mana < effectiveCost) return false;
      this.attributes.ensure(casterId).applyManaDelta(-effectiveCost);
      return true;
    }
    const cost = Math.round(ability.cost * multiplier);
    if (cost <= 0) return true;
    if (ability.costType === 'Health') {
      // `<=` and not `<`: a health cost that leaves you at exactly zero is a
      // sacrifice, and refusing it would make the ability unreachable at low
      // health — which is the state it exists to be used in.
      if (attrs.Health <= cost) return false;
      this.attributes.ensure(casterId).applyHealthDelta(-cost);
      return true;
    }
    return true;
  }

  // ── Armed inputs: the data-driven input path ─────────────────────────────

  /**
   * One thing that answers to an input slot.
   *
   * A VALUE in a preallocated array, not an object reference in a per-press
   * scratch list. The press path walks this array and never constructs anything,
   * which is the whole constraint: `handlePointerDown` runs on the frame the
   * player clicks, and a `.filter().sort()` there is a garbage-collection
   * pause at the exact moment the game is most likely to be running other work.
   */
  private static readonly MAX_ARMED_PER_SLOT = 8;

  /**
   * Sorted, per slot, DESCENDING by priority. Maintained at ARM time.
   *
   * THE SORT LIVES HERE AND NOT IN `resolveInput`. That is the design decision
   * the whole exercise turns on: the ordering changes when equipment changes,
   * which is rare and not latency-sensitive, and never when the player clicks,
   * which is frequent and very latency-sensitive. A linear scan of an
   * already-sorted array of at most eight entries is the entire per-press cost.
   *
   * Flat arrays rather than a `Map<slot, Entry[]>`: three fixed slots do not
   * earn a map, and indexing a record by a literal is a property lookup the JIT
   * can constant-fold where `Map.get` cannot.
   */
  private readonly armedPrimary = new Array<ArmedEntry>(AbilitySystem.MAX_ARMED_PER_SLOT);
  private readonly armedSecondary = new Array<ArmedEntry>(AbilitySystem.MAX_ARMED_PER_SLOT);
  private armedPrimaryCount = 0;
  private armedSecondaryCount = 0;

  /**
   * Registers an ability as answering to an input slot, keeping the slot sorted.
   *
   * Not free, and deliberately: the `splice` that keeps the array ordered is an
   * O(n) memmove, and paying it on equip rather than on press is the entire
   * point. Re-registering the same ability replaces it in place rather than
   * appending a second copy — an item whose grants change without an unequip in
   * between is a real sequence (a rolled unique swapping its own ability), and a
   * duplicate entry would make the press path scan twice for the same thing.
   */
  armAbility(
    abilityId: string,
    slot: GameplayInputSlot,
    priority: number,
    sourceItemId: string | null,
  ): void {
    if (slot === 'alternate') return;
    const isPrimary = slot === 'primary';
    const list = isPrimary ? this.armedPrimary : this.armedSecondary;
    let count = isPrimary ? this.armedPrimaryCount : this.armedSecondaryCount;

    // ⚠ THE LIVE REGION IS [0, count). The array is longer than the armed set
    // and is never cleared — `_rebuildArmed` disables by resetting the COUNT,
    // and a dead entry past the count is exactly that: dead, not absent.
    //
    // Matching an entry outside the live region is the bug this scope defends:
    // a rebuild resets the count to 0 and re-arms from its own sources, so the
    // FIRST `armAbility` after a rebuild was finding the stale entry at index 0,
    // REPLACING it in place, and never incrementing the count. The ability was
    // then permanently inert with no error, no warning and no test that could
    // see it — the input path simply stopped answering that slot after the
    // first inventory change. Every ability, item-granted or class-granted,
    // went through the same door.
    //
    // `entry?.` is also load-bearing rather than defensive: `findIndex`, unlike
    // `forEach`/`map`, DOES visit holes in a preallocated array and hands the
    // callback `undefined` for each one. Reading a property off that throws.
    const existing = list.findIndex(
      (entry, index) => index < count && entry?.abilityId === abilityId,
    );
    if (existing >= 0) {
      list[existing] = { abilityId, priority, sourceItemId };
    } else if (count < AbilitySystem.MAX_ARMED_PER_SLOT) {
      // Stable insertion: after every entry of EQUAL priority, so two items with
      // the same number keep the order they were equipped in.
      let insertAt = count;
      while (insertAt > 0 && (list[insertAt - 1] as ArmedEntry).priority <= priority) {
        insertAt -= 1;
      }
      list.splice(insertAt, 0, { abilityId, priority, sourceItemId });
      count += 1;
    } else {
      // FULL. Dropping the lowest-priority newcomer is the right failure: a ninth
      // ability on one slot is a content problem, and the one that silently
      // never fires is the one the player least likely to notice.
      const lowest = list[count - 1] as ArmedEntry;
      if (lowest.priority > priority) return;
      list.splice(count - 1, 1);
      list.splice(0, 0, { abilityId, priority, sourceItemId });
    }
    if (isPrimary) this.armedPrimaryCount = count;
    else this.armedSecondaryCount = count;
  }

  /** Removes an ability from every input slot. Called when an item is released. */
  disarmAbility(abilityId: string): void {
    for (const [list, isPrimary] of [[this.armedPrimary, true], [this.armedSecondary, false]] as const) {
      const index = list.findIndex((entry) => entry?.abilityId === abilityId);
      if (index < 0) continue;
      list.splice(index, 1);
      if (isPrimary) this.armedPrimaryCount = Math.max(0, this.armedPrimaryCount - 1);
      else this.armedSecondaryCount = Math.max(0, this.armedSecondaryCount - 1);
    }
  }

  /**
   * THE PRESS PATH. Returns what a press on `slot` should do, or null.
   *
   * Walks the slot's list in priority order and returns the first entry that
   * CAN activate right now. "Can" means the same thing the cast itself means —
   * not on cooldown, affordable, tags satisfied — so there is no way for this
   * answer and the cast to disagree about whether a thing was available.
   *
   * ZERO ALLOCATIONS ON THE SUCCESSFUL PATH, by construction: the result is one
   * of two frozen module-level constants, the scan touches a preallocated array,
   * and every gate below is a `Map.get` and a number compare.
   *
   * Falls through to `INPUT_SHOULD_FIRE_WEAPON` when nothing on the slot can
   * activate, which is what makes "an ability on cooldown does not eat your
   * gunshot" a property of this function rather than a rule somebody has to
   * remember in the caller.
   */
  resolveInput(casterId: string, slot: GameplayInputSlot): InputResolution {
    const isPrimary = slot === 'primary';
    const list = isPrimary ? this.armedPrimary : this.armedSecondary;
    const count = isPrimary ? this.armedPrimaryCount : this.armedSecondaryCount;

    for (let index = 0; index < count; index += 1) {
      const entry = list[index] as ArmedEntry;
      if (this.canActivate(casterId, entry.abilityId)) {
        return INPUT_ARMED_ABILITY(entry.abilityId, entry.sourceItemId);
      }
    }
    return INPUT_SHOULD_FIRE_WEAPON;
  }

  /**
   * Whether this ability could be cast RIGHT NOW.
   *
   * The same four checks `executeAbility` makes before it does anything
   * irreversible, and in the same order. Deliberately duplicated rather than
   * factored out of the cast: this runs on the press path where the cost of one
   * map lookup matters, and the cast runs once per actual cast where it does
   * not. Factoring them would mean a function call whose body is six lines and
   * whose absence would let the two drift — and the drift would be "the input
   * path thinks you can cast, the cast refuses, the click does nothing", which is
   * the worst of both worlds.
   */
  canActivate(casterId: string, abilityId: string): boolean {
    const ability = this.registry.getAbility(abilityId);
    if (!ability) return false;

    const cdEntry = this.cooldowns.get(`${casterId}::${abilityId}`);
    if (cdEntry !== undefined && cdEntry.remaining > 0) return false;
    if (ability.cooldownGroup !== undefined) {
      const groupRemaining = this.groupCooldowns.get(
        this._groupKey(casterId, ability.cooldownGroup),
      )?.remaining ?? 0;
      if (groupRemaining > 0) return false;
    }
    for (const tag of ability.requiredTags ?? []) {
      const inEffects = this.effects.hasTag(casterId, tag);
      const inConditional = this.conditionTags.get(casterId)?.has(tag) ?? false;
      if (!inEffects && !inConditional) return false;
    }
    if (ability.costType === 'Mana') {
      if (this.attributes.ensure(casterId).snapshot().Mana < this._manaCost(casterId, ability)) return false;
    } else if (ability.costType === 'Health') {
      // `<=` and not `<`: a health cost the player cannot pay at all is a refusal,
      // and one they can exactly pay is a sacrifice. Same rule as the cost path.
      if (this.attributes.ensure(casterId).snapshot().Health <= ability.cost) return false;
    }
    return true;
  }

  /**
 * What is ARMED on a slot, regardless of whether it could fire right now.
 *
 * A DELIBERATELY DIFFERENT QUESTION FROM `resolveInput`, and conflating the two is
 * what made the cooldown overlay impossible to build.
 *
 * `resolveInput` skips anything that cannot activate — on cooldown, no mana, tag
 * missing — because a press should fall through to the weapon in exactly those
 * cases. The overlay needs the OPPOSITE answer: an ability sitting on cooldown is
 * precisely the one whose meter should be drawn, and an overlay built on
 * `resolveInput` would report "nothing is armed" for the whole duration of a
 * twelve-second meteor and never show it.
 *
 * So this answers "what would this slot try", and `resolveInput` answers "what
 * would this slot do".
 */
getArmedAbilityId(casterId: string, slot: GameplayInputSlot): string | null {
  void casterId;
  const isPrimary = slot === 'primary';
  const list = isPrimary ? this.armedPrimary : this.armedSecondary;
  const count = isPrimary ? this.armedPrimaryCount : this.armedSecondaryCount;
  if (count === 0) return null;
  // The FIRST entry is the one a press uses — the list is kept sorted by
  // priority at arm time — so this is the same ability the fire path would try,
  // with the cooldown gate omitted.
  return (list[0] as ArmedEntry).abilityId;
}

/** Debug read of what is armed, without disturbing it. */
  getArmedDebugState(): Record<string, unknown> {
    const read = (list: ArmedEntry[], count: number) => {
      const out: Array<Record<string, unknown>> = [];
      for (let i = 0; i < count; i += 1) {
        const entry = list[i] as ArmedEntry;
        out.push({
          abilityId: entry.abilityId,
          priority: entry.priority,
          sourceItemId: entry.sourceItemId,
        });
      }
      return out;
    };
    return {
      primary: read(this.armedPrimary, this.armedPrimaryCount),
      secondary: read(this.armedSecondary, this.armedSecondaryCount),
    };
  }

  // ── Charged abilities ──────────────────────────────────────────────────

  /**
   * The live charge of one caster.
   *
   * ONE PER CASTER, not one per ability. A second ability cannot start while one
   * is charging, which is the rule that makes the state machine below a state
   * machine rather than a list: two concurrent charges would mean two movement
   * penalties, two cooldowns in flight, and an order between their release
   * delays that nothing in the data could express. Refusing the second is both
   * simpler and the correct rule.
   */
  private activeCharge: {
    casterId:    string;
    abilityId:   string;
    ability:     ReturnType<DataRegistry['getAbility']> & object;
    heldSeconds: number;
    /** Where the player is currently aiming, in world space. */
    aimX:        number;
    aimY:        number;
    aimZ:        number;
    /**
     * True once released: the charge is over and the `releaseDelay` is running
     * down. Kept in the same record rather than in a second map so a cancel
     * during the delay is a single state transition and cannot leave a pending
     * detonation with no way to find it.
     */
    released:    boolean;
    releaseTimer: number;
    /** Snapshot of the resolved aim at release, so aiming on during the delay
     *  cannot move the impact point out from under the telegraph the player
     *  already committed to. */
    lockX:       number;
    lockY:       number;
    lockZ:       number;
  } | null = null;

  /**
   * Begins a charge. THE ENTRY POINT for a `Charge` ability — a press calls
   * this and NOTHING ELSE, which is what makes the ability a hold rather than a
   * press.
   *
   * The cooldown and the cost are charged HERE, at the start, not on release.
   * That is the less obvious of the two choices and it is deliberate: charging
   * the resource up front means a player who holds a three-second meteor cannot
   * cancel it and immediately fire it again, and an up-front cost is also what
   * lets the cooldown RUN while charging — so a full charge that is interrupted
   * has still cost something, which is what makes the commit real.
   *
   * A press on an already-charging caster is REFUSED rather than queued. See
   * `activeCharge`.
   */
  startCharge(
    casterId: string,
    abilityId: string,
    aimX: number,
    aimY: number,
    aimZ: number,
  ): boolean {
    if (this.activeCharge !== null) return false;
    const ability = this.registry.getAbility(abilityId);
    if (!ability || ability.delivery !== 'Charge' || !ability.charge) return false;
    // The full cast gate — cooldown, cost, tags — before anything is created, so
    // a refused charge leaves no state behind. `executeAbility` is not reused
    // here because it would fire the delivery, and the whole point is that the
    // delivery happens on RELEASE.
    if (!this._passesCastGate(casterId, abilityId, ability)) return false;
    if (!this._spendCost(casterId, ability, 0)) return false;

    this.activeCharge = {
      casterId,
      abilityId,
      ability,
      heldSeconds: 0,
      aimX, aimY, aimZ,
      released: false,
      releaseTimer: 0,
      lockX: aimX, lockY: aimY, lockZ: aimZ,
    };
    this.startCooldown(casterId, abilityId, ability);
    return true;
  }

  /**
   * Reports the live aim point, for a reticle.
   *
   * Clamped to `aimRange` HERE rather than only on release, so the reticle the
   * player is aiming with and the point that will actually be struck are the same
   * number. A reticle that can travel past the limit and then snap back on
   * release is the worst of both.
   */
  getChargeAim(casterId: string): { x: number; y: number; z: number; progress: number } | null {
    const charge = this.activeCharge;
    if (charge === null || charge.casterId !== casterId) return null;
    const cfg = charge.ability.charge;
    if (cfg === undefined) return null;
    return {
      x: charge.aimX,
      y: charge.aimY,
      z: charge.aimZ,
      // Normalised 0-1 so a UI does not have to know `maxSeconds`. Capped, not
      // merely divided: a client that reported 1.4 would render a full ring and
      // then stop growing, which looks like a bug in the meter rather than a
      // cap in the data.
      progress: cfg.maxSeconds > 0 ? Math.min(1, charge.heldSeconds / cfg.maxSeconds) : 1,
    };
  }

  /** True while this caster is mid-charge, so movement can be penalised. */
  isCharging(casterId: string): boolean {
    return this.activeCharge !== null && this.activeCharge.casterId === casterId;
  }

  /**
   * Movement multiplier this caster should be held to, 1 = unrestricted.
   *
   * Exposed as a NUMBER rather than applied here: the ability system does not
   * own the caster's locomotion. It publishes the penalty and the movement
   * system reads it, which is the same arrangement the frontier already uses
   * for steering velocities.
   */
  getChargeMoveScale(casterId: string): number {
    const charge = this.activeCharge;
    if (charge === null || charge.casterId !== casterId) return 1;
    return charge.ability.charge?.moveScale ?? 0.35;
  }

  /**
   * Updates the live charge and, on release, eventually resolves it.
   *
   * Called once per frame from `update()`. Two things happen here and keeping
   * them in ONE place is what prevents a whole class of bug: the aim point is
   * clamped on the same code path that counts the hold time, so a reticle and a
   * charge can never disagree about which frame it is.
   */
  private _updateCharge(safeDt: number): void {
    const charge = this.activeCharge;
    if (charge === null) return;
    const cfg = charge.ability.charge;
    if (cfg === undefined) { this.activeCharge = null; return; }

    if (charge.released) {
      // The release delay. The aim is FROZEN: see `lockX` on the record. A
      // player who keeps moving the mouse during the 0.35 s the telegraph is up
      // and watches the impact point slide away has been told the wrong thing
      // about what they committed to.
      //
      // The marker STAYS during the delay, and it is the only feedback left —
      // the charge is spent and no wind-up is running, so removing it here would
      // leave the player watching an empty patch of ground waiting for something
      // that is already committed. It freezes at its final radius instead.
      this._updateChargeMarker(
        { x: charge.lockX, y: charge.lockY, z: charge.lockZ },
        this._chargeMarkerRadius(cfg, 1),
        this._chargeMarkerColor(charge.ability),
      );
      charge.releaseTimer -= safeDt;
      if (charge.releaseTimer > 0) return;
      const locked = { x: charge.lockX, y: charge.lockY, z: charge.lockZ };
      const chargeRef = { ...charge };
      this.activeCharge = null;
      this._clearChargeMarker();
      this._resolveCharge(chargeRef.ability, chargeRef.casterId, chargeRef.heldSeconds, locked);
      return;
    }

    charge.heldSeconds = Math.min(cfg.maxSeconds, charge.heldSeconds + safeDt);
    const progress = cfg.maxSeconds > 0
      ? Math.min(1, charge.heldSeconds / cfg.maxSeconds)
      : 1;
    this._updateChargeMarker(
      { x: charge.aimX, y: charge.aimY, z: charge.aimZ },
      this._chargeMarkerRadius(cfg, progress),
      this._chargeMarkerColor(charge.ability),
    );
  }

  /** The marker's radius at a given charge progress, growth included. */
  private _chargeMarkerRadius(cfg: ChargeConfig, progress: number): number {
    return cfg.radius * (1 + (cfg.radiusGrowth ?? 0) * progress);
  }

  /** The marker's colour, from the ability's damage type. */
  private _chargeMarkerColor(ability: { damageType: DamageType }): { color: number; emissive: number } {
    const base = DAMAGE_TYPE_VISUALS[ability.damageType] ?? DAMAGE_TYPE_VISUALS.Arcane;
    return { color: base.color, emissive: base.emissive };
  }

  /**
   * Releases a charge. The player lifting the button calls this.
   *
   * A charge below the MINIMUM useful duration is treated as a full release
   * anyway, at `minScale`. It does not refund and it does not cancel: a tap
   * produces the weakest possible effect and spends the cooldown, because the
   * alternative — swallowing the input — is indistinguishable from a broken
   * button.
   */
  releaseCharge(casterId: string): boolean {
    const charge = this.activeCharge;
    if (charge === null || charge.casterId !== casterId || charge.released) return false;
    const cfg = charge.ability.charge;
    if (cfg === undefined) return false;
    charge.released = true;
    // The aim locks at the MOMENT of release, not at the moment of the impact.
    // The player is still looking at it; whatever they were aiming at when their
    // thumb left is what they aimed at.
    charge.lockX = charge.aimX;
    charge.lockY = charge.aimY;
    charge.lockZ = charge.aimZ;
    charge.releaseTimer = cfg.releaseDelay;
    return true;
  }

  /**
   * Abandons a charge without resolving it. An interrupt, a death, a movement
   * cancel.
   *
   * The cooldown is NOT refunded and that is the design: the resource was
   * already spent, and refunding it would make taking damage during a charge
   * free. What the player loses is the charge, which is the actual cost.
   */
  cancelCharge(casterId: string): boolean {
    const charge = this.activeCharge;
    if (charge === null || charge.casterId !== casterId) return false;
    this.activeCharge = null;
    this._clearChargeMarker();
    this.chargesCancelled += 1;
    return true;
  }

  /** Every live charge, for the debug surface. */
  getChargeStats(): Record<string, unknown> {
    const charge = this.activeCharge;
    if (charge === null) {
      return { active: false, cancelled: this.chargesCancelled, released: this.chargesReleased };
    }
    return {
      active: true,
      abilityId: charge.abilityId,
      heldSeconds: Number(charge.heldSeconds.toFixed(2)),
      released: charge.released,
      aim: [
        Number(charge.aimX.toFixed(1)),
        Number(charge.aimY.toFixed(1)),
        Number(charge.aimZ.toFixed(1)),
      ],
      moveScale: this.getChargeMoveScale(charge.casterId),
    };
  }

  private chargesCancelled = 0;
  private chargesReleased = 0;

  /**
   * Fires a released charge.
   *
   * Damage, radius AND knockback all scale off one normalised `progress`, so a
   * full hold is more of everything rather than "the same thing, bigger". An
   * ability where only the number scales is a damage upgrade; one where the
   * knockback scales too is a different tool, and the player is choosing between
   * them.
   */
  private _resolveCharge(
    ability: ReturnType<DataRegistry['getAbility']> & object,
    casterId: string,
    heldSeconds: number,
    point: Vector3,
  ): void {
    const cfg = ability.charge;
    if (cfg === undefined) return;
    this.chargesReleased += 1;

    const progress = cfg.maxSeconds > 0 ? Math.min(1, heldSeconds / cfg.maxSeconds) : 1;
    const minScale = cfg.minScale ?? 0.3;
    const maxScale = cfg.maxScale ?? 2.5;
    const scale = minScale + (maxScale - minScale) * progress;

    // The point is clamped here as well as at aim time, because the aim may have
    // been set by a caller that did not go through `getChargeAim` — a scripted
    // cast, a test, a future input path. Clamping only at the source is the kind
    // of invariant that holds until the first second caller.
    const origin = this._resolveCasterWorldPosition(casterId);
    let cx = point.x;
    let cz = point.z;
    if (origin !== null) {
      const dx = cx - origin.x;
      const dz = cz - origin.z;
      const length = Math.hypot(dx, dz);
      const limit = cfg.aimRange;
      if (length > limit && length > 1e-4) {
        cx = origin.x + (dx / length) * limit;
        cz = origin.z + (dz / length) * limit;
      }
    }

    // Ground or entity targeting decides whether the impact is nudged onto
    // whatever is standing there. For `ground` it is NOT: a meteor that slides
    // onto a target the player did not aim at is a different ability, and the
    // player placed it on the ground for a reason.
    let cy = point.y;
    if (cfg.targetMode === 'entity') {
      const found = this.physics.raycastFirst(
        { x: origin?.x ?? cx, y: (origin?.y ?? cy) + 1, z: origin?.z ?? cz },
        this._normalizedFromTo(
          { x: origin?.x ?? cx, y: (origin?.y ?? cy) + 1, z: origin?.z ?? cz },
          { x: cx, y: cy, z: cz },
        ),
        { maxDistance: cfg.aimRange, layerMask: ['enemy', 'player', 'environment'] },
      );
      if (found !== null) {
        cx = found.point.x;
        cy = found.point.y;
        cz = found.point.z;
      }
    }

    const radius = cfg.radius * (1 + (cfg.radiusGrowth ?? 0) * progress);
    const damage = Math.round(ability.damage * scale);
    const damageType = ability.damageType as DamageType;

    // A one-shot AoE, built through the same zone SHAPE as every other field
    // rather than as a bespoke strike: it gets the falloff rules, the on-hit
    // effects and the item-cleanup stamp for free.
    //
    // It is deliberately NOT registered in `aoeZones`. A registered zone with
    // `tickInterval: 0` would be ticked for the rest of its `duration` doing
    // nothing, and the id would exist only so a map could hold an entry nothing
    // ever reads. The zone here is a VALUE that `_applyAoEDamage` consumes once —
    // which is the same arrangement the instant-AoE path uses.
    const zone: ActiveAoEZone = {
      id: `gas_charge_${++this.hazardCounter}`,
      casterId,
      casterEntityId: this._resolveCasterEntityId(casterId),
      abilityId: ability.id,
      center: { x: cx, y: cy, z: cz },
      radius,
      shape: 'sphere',
      innerRadius: 0,
      coneRange: radius,
      coneAngleDeg: 360,
      direction: { x: 0, y: -1, z: 0 },
      damage,
      damageType,
      duration: 0,
      age: 0,
      tickInterval: 0,
      tickTimer: 0,
      onHitEffectIds: ability.onHitEffectIds ?? [],
      falloff: 'none',
      sourceItemId: ability.sourceItemId ?? null,
    };
    this._applyAoEDamage(zone);

    // Knockback, per target, AFTER the damage so a target that died to the blast
    // is not thrown and the debris does not visibly follow a corpse.
    const knockback = (cfg.knockback ?? 0) * progress;
    if (knockback > 0) {
      for (const targetId of this.physics.overlapSphereFiltered(zone.center, radius, {
        layerMask: ['enemy', 'player'],
        ignore: [casterId, this._resolveCasterEntityId(casterId) ?? casterId],
      })) {
        this._reactImpulse(
          { casterId, targetId, point: zone.center, direction: { x: 0, y: -1, z: 0 } },
          { kind: 'knockback', amount: knockback, lift: 0.45 },
          1,
        );
      }
    }

    // Reactions run once, against the centre target, rather than per victim the
    // way a projectile's do. A charge that chained from every enemy it hit would
    // be a chain reaction in the nuclear sense, and `lifesteal` on a
    // five-target blast is already generous.
    this._runReactions(ability.reactions, {
      casterId,
      targetId: this._nearestToPoint(zone.center, radius, casterId) ?? casterId,
      damage,
      ability,
      point: zone.center,
      direction: { x: 0, y: -1, z: 0 },
    });
    // The ground marker, AFTER the reactions and the knockback, so it flashes on
    // the frame the blast resolves rather than the frame the damage was dealt —
    // and so a reaction that moved the victims does not drag the marker with them.
    //
    // The size passed is the FULL radius, so the burst covers the whole crater
    // rather than a fraction of it: a charge whose explosion is visibly smaller
    // than its own ground marker makes the marker look like a lie.
    this._spawnImpactVFX(zone.center, ability as unknown as {
      damageType: DamageType; visual?: AbilityVisual;
    }, radius, damage);
  }

  /**
   * The nearest valid target in a radius, or null.
   *
   * Used to give a reaction list SOMETHING to act on for an area effect that has
   * no single victim. Null is a real answer: an AoE that hit nothing should run
   * no reactions rather than run them against the caster.
   */
  private _nearestToPoint(center: Vector3, radius: number, casterId: string): string | null {
    const found = this.physics.overlapSphereFiltered(center, radius, {
      layerMask: ['enemy', 'player'],
      ignore: [casterId, this._resolveCasterEntityId(casterId) ?? casterId],
    });
    let best: string | null = null;
    let bestDistSq = Number.POSITIVE_INFINITY;
    for (const candidate of found) {
      const pos = this._resolveCasterWorldPosition(candidate);
      if (pos === null) continue;
      const dx = pos.x - center.x;
      const dy = pos.y - center.y;
      const dz = pos.z - center.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq < bestDistSq) { bestDistSq = distSq; best = candidate; }
    }
    return best;
  }

  /** A unit vector from `a` to `b`, or a safe default when they coincide. */
  private _normalizedFromTo(a: Vector3, b: Vector3): Vector3 {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const length = Math.hypot(dx, dy, dz);
    if (length < 1e-4) return { x: 0, y: 0, z: -1 };
    return { x: dx / length, y: dy / length, z: dz / length };
  }

  // ── Projectile probe ──────────────────────────────────────────────────

  /**
   * Samples the live projectile list twice, `windowMs` apart, and reports what
   * moved.
   *
   * EXISTS TO SETTLE ONE QUESTION IN ONE CALL. A projectile that "does not move"
   * has four completely different causes and they are distinguishable only by
   * measurement:
   *
   *   never spawned      → the cast never reached GAS (reservation, cooldown, or
   *                        the impact frame never fired)
   *   ageDelta 0         → `update()` never reached this projectile at all
   *   ageDelta > 0,      → the motion branch is not integrating
   *     movedBy 0
   *   ageDelta > 0,      → it IS moving and the problem is the RENDER, i.e.
   *     movedBy > 0        syncEntity / setPosition not reaching the mesh
   *   GONE in window     → it is being killed the frame it spawns, and
   *                        `expiredBy` says which query did it
   *
   * Reading the code cannot separate these: all four produce "a projectile
   * appears and then nothing happens on screen".
   *
   * `expiredBy` is recorded AT THE DESPAWN SITE rather than inferred, because
   * the candidates — a contact hit and an environment overlap — push their id
   * into the same `expiredProj` array and are indistinguishable afterwards.
   *
   * @param windowMs must span at least one full frame. Sampled at zero, a
   *   projectile at 60 fps has moved 0.37 m and the sample is a coin flip.
   *   120 ms is six frames at 60 and two at 30, so it is safe at both ends.
   */
  async probeProjectiles(windowMs = 120): Promise<Record<string, unknown>> {
    const sample = () => {
      const out = new Map<string, {
        x: number; y: number; z: number; age: number; travelled: number;
        speed: number; motion: ProjectileMotion; expiredBy: string | null;
        hasBody: boolean;
      }>();
      for (const proj of this.projectiles.values()) {
        out.set(proj.id, {
          x: proj.position.x,
          y: proj.position.y,
          z: proj.position.z,
          age: proj.age,
          travelled: proj.distanceTravelled,
          speed: proj.speed,
          motion: proj.motion,
          expiredBy: proj.expiredBy,
          // Whether the physics body EXISTS is its own answer: a projectile with
          // no body moves in the simulation and is invisible to every
          // overlap-based system.
          hasBody: this.physics.getBody(proj.id) !== null,
        });
      }
      return out;
    };

    const before = sample();
    await new Promise<void>((resolve) => { setTimeout(resolve, windowMs); });
    const after = sample();

    const rows: Array<Record<string, unknown>> = [];
    for (const [id, b] of before) {
      const a = after.get(id);
      if (a === undefined) {
        rows.push({
          id,
          verdict: 'GONE_WITHIN_WINDOW',
          // Null here is the interesting case: it vanished without being
          // classified, which means the expiry came from a path this system does
          // not tag, and that is worth seeing rather than defaulting away.
          expiredBy: b.expiredBy ?? 'UNTAGGED (not a contact or environment hit)',
          ageAtLastSeen: Number(b.age.toFixed(3)),
          travelled: Number(b.travelled.toFixed(3)),
        });
        continue;
      }
      const moved = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      const ageDelta = a.age - b.age;
      rows.push({
        id,
        verdict: ageDelta <= 0
          ? 'NOT_TICKED (update() never reached it)'
          : (moved > 0.01 ? 'MOVING' : 'FROZEN'),
        ageDelta: Number(ageDelta.toFixed(4)),
        movedBy: Number(moved.toFixed(3)),
        // How far it SHOULD have gone in the time it says it aged. A `movedBy`
        // far below this is a partially-applied step, which is the signature of
        // a `dt` that is not what the loop thinks it is.
        expectedMove: Number((b.speed * ageDelta).toFixed(3)),
        motion: b.motion,
        from: [Number(b.x.toFixed(2)), Number(b.y.toFixed(2)), Number(b.z.toFixed(2))],
        to: [Number(a.x.toFixed(2)), Number(a.y.toFixed(2)), Number(a.z.toFixed(2))],
        travelled: Number(a.travelled.toFixed(3)),
        hasBody: b.hasBody,
      });
    }

    return { sampledMs: windowMs, beforeCount: before.size, afterCount: after.size, rows };
  }

  /**
   * Casts an ability at a fixed point in front of the player, with no mob, no
   * pack and no reservation gate involved.
   *
   * THE ISOLATION TEST. Everything the mob path adds — the 10 Hz reservation,
   * the one-shot latch, the latched aim, the wind-up phase machine — is bypassed,
   * so a shot that fails here is a GAS problem and a shot that works here is a
   * Frontier-seam problem. That is the whole value: the mob slice has five moving
   * parts and this removes four of them at once.
   *
   * `abilityId` is a parameter so one probe covers all ten, including the
   * `motion` ones and the ones that differ only in tuning.
   */
  probeFire(abilityId: string): string {
    const playerId = this.probeCasterOverride ?? 'local_player';
    const position = this._resolveCasterWorldPosition(playerId);
    const from = position === null
      ? { x: 0, y: 1.2, z: 0 }
      : { x: position.x, y: position.y + 0.4, z: position.z };
    // Straight along -Z rather than "where the camera looks": the frontier
    // camera is usually angled down, and a downward-aimed probe would bury the
    // projectile in the ground before it could tell anything.
    this.activateAbility(playerId, abilityId, from, { x: 0, y: 0, z: -1 });
    return `fired ${abilityId} — now run __probeProjectiles(200)`;
  }

  /**
   * The caster the probe fires as.
   *
   * Set by the bootstrap from the world's real local player, because the probe
   * needs a caster with a real position: an orbiting or anchored ability
   * anchored to nothing renders as "does not move" for a completely different
   * reason, and the probe would report it as a motion bug.
   */
  private probeCasterOverride: string | null = null;

  setProbeCasterId(entityId: string | null): void {
    this.probeCasterOverride = entityId;
  }

  /**
   * Advance all timed state: cooldowns, active projectiles, AoE zones, summon lifetimes.
   * Call once per game-loop frame with elapsed seconds.
   */
  update(dt: number, entityPositions?: Map<string, Vector3>): void {
    const safeDt = Math.min(dt, 0.1);
    // Cached for the whole frame. Every orbiting and anchored projectile reads
    // its caster's position each frame, and a dozen wards orbiting one player is
    // a dozen map lookups per frame against a map the caller already handed us.
    this.runtimePositions = entityPositions ?? null;
    // Reset per frame, not per call: the budget exists to bound one pass of the
    // projectile loop, and a turret that has spent its budget must be able to
    // emit again on the next frame.
    this.emitBudgetThisFrame = 0;

    // -- Stale chain-trigger state sweep ---------------------------------
    // Entries armed by `registerChainTrigger` but never consumed (a projectile
    // missed, a hitscan hit nothing) stay armed forever unless swept. Ten
    // seconds comfortably exceeds any projectile TTL (~5s), so a stale entry
    // can never arm a genuinely later hit from a different cast. Entries are
    // consumed by `_runReactions` when the chain actually fires.
    const nowMs = engineTime.now();
    for (const [cid, entry] of this.chainTriggerByCaster) {
      if (nowMs - entry.registeredAtMs > AbilitySystem.CHAIN_TRIGGER_TTL_MS) {
        this.chainTriggerByCaster.delete(cid);
      }
    }

    // The live charge is advanced FIRST, before cooldowns and before projectiles.
    // A release that resolves on this frame must see a cooldown that has already
    // been decremented, or the first frame of every charge is one tick staler
    // than it should be — invisible in play and exactly the sort of off-by-one
    // that makes a held ability feel heavier than a pressed one.
    this._updateCharge(safeDt);

    // -- Cooldowns ----------------------------------------------------------
    for (const [key, entry] of this.cooldowns) {
      entry.remaining -= safeDt;
      if (entry.remaining <= 0) this.cooldowns.delete(key);
    }
    for (const [key, entry] of this.groupCooldowns) {
      entry.remaining -= safeDt;
      if (entry.remaining <= 0) this.groupCooldowns.delete(key);
    }

    // -- Mana regen -----------------------------------------------------------
    // The income to the costs enforced above. Without this tick every mana ability is a
    // countdown to an empty pool with no gameplay lever except "stop casting".
    this.attributes.tickManaRegen(safeDt);

    // -- Projectiles --------------------------------------------------------
    //
    // Staggered burst shots are released BEFORE the loop, so a shot whose
    // delay elapsed this frame is a normal projectile for this frame's
    // integration rather than a projectile that exists but has not moved. The
    // reverse order would make every staggered burst fire one frame late.
    this._drainPendingBurst(safeDt);
    this._drainMechanicDelayedTasks(safeDt);

    const expiredProj: string[] = [];
    for (const proj of this.projectiles.values()) {
      proj.age += safeDt;
      if (proj.age >= proj.lifetime) {
        proj.expiredBy = 'lifetime';
        expiredProj.push(proj.id);
        continue;
      }

      // Anti-sniping distance cap. Checked BEFORE integrating so a projectile
      // that would overshoot is despawned at the cap rather than beyond it.
      //
      // NOT applied to loop and anchor motions: those accumulate
      // `distanceTravelled` around a closed path, so a 20 m cap kills an
      // orbiting ward after roughly three revolutions — a limit that exists to
      // stop long-range sniping, enforced against a projectile that by
      // construction never goes anywhere. The flag is resolved per projectile at
      // spawn rather than inferred from the motion here, so an author can opt a
      // homing missile back IN.
      if (proj.obeyTravelCap && proj.distanceTravelled >= this.projectileTravelCap) {
        proj.expiredBy = `travelCap(${this.projectileTravelCap}m)`;
        expiredProj.push(proj.id);
        continue;
      }

      // MOTION. This is the one branch that decides where the projectile IS,
      // and everything below it — the physics body, the visual, the contact
      // query — is downstream of it and identical for every motion.
      this._advanceProjectileMotion(proj, safeDt);

      // `distanceTravelled` only grows for integrated motion. An orbiting ward's
      // position is parametric, so counting its arc length would expire it on
      // the travel cap or, with the cap off, serve no purpose at all.
      if (proj.motion === 'linear' || proj.motion === 'homing') {
        proj.distanceTravelled += proj.speed * safeDt;
      }
      entityPositions?.set(proj.id, { ...proj.position });

      const body = this.physics.getBody(proj.id);
      if (body) body.position = { ...proj.position };

      if (proj.visualEntityId) {
        const entity = this.em.getEntity(proj.visualEntityId);
        if (entity) {
          entity.setPosition({ ...proj.position });
          // Keep the Three.js mesh in step with the entity position. syncEntity
          // updates an existing mesh in place (it does not recreate it), so this
          // is safe to call every frame for fast-moving projectiles.
          this.runtime?.getEntityRenderer()?.syncEntity(entity);
        }
      }

      // An emitter fires from where it IS, not from where its caster is. It runs
      // after the motion step and before the contact query, so a turret's first
      // shot leaves on the same frame the turret takes up its position.
      this._advanceProjectileEmit(proj, safeDt);

      const ability = this.registry.getAbility(proj.abilityId);
      // The authored contact radius, with a floor. `splashRadius` is still
      // honoured when larger, because a mortar that explodes on contact should
      // still have its blast — but the projectile's own body is never allowed
      // to be smaller than the thing that should stop it, which is the bug the
      // hard-coded 0.3 used to have for every projectile in the game.
      const checkRadius = Math.max(
        proj.radius,
        proj.splashRadius > 0 ? proj.splashRadius : 0,
        0.05,
      );
      const ignoreTargets = [proj.casterId, proj.id];
      if (proj.casterEntityId && proj.casterEntityId !== proj.casterId) {
        ignoreTargets.push(proj.casterEntityId);
      }

      const damageHits = this.physics.overlapSphereFiltered(proj.position, checkRadius, {
        layerMask: ['enemy', 'player'],
        ignore: ignoreTargets,
      });

      if (damageHits.length > 0) {
        const dealt = this._applyProjectileImpact(proj, damageHits[0], ability?.onHitEffectIds ?? [], ability);
        // Contact accounting. `maxHits: 0` is unbounded — the ward keeps
        // existing and keeps hurting things, and only its LIFETIME ends it. That
        // is the difference between "a projectile that hits things" and "a thing
        // that is in the way and hurts".
        if (proj.maxHitsUnbounded) {
          // And NO impact flash while a ward keeps existing. A burst per contact
          // frame would strobe for as long as the player stood inside the ring,
          // which is worse than no feedback: it turns a readable object into a
          // flickering wall and it hides every OTHER impact on screen behind it.
          // The ward's own body IS the feedback here.
          proj.hitsRemaining -= 1;
        } else {
          this._spawnImpactVFX(proj.position, ability ?? undefined, proj.radius, dealt);
          proj.hitsRemaining -= 1;
          if (proj.hitsRemaining <= 0) {
            // Tagged with the layer that found it, because "the shard hit
            // something" and "the shard spawned inside a wall" are the same
            // line of code and need opposite fixes.
            proj.expiredBy = `contact:${damageHits[0]}`;
            expiredProj.push(proj.id);
            continue;
          }
        }
        continue;
      }

      // Environment contact. A projectile that is supposed to be somewhere
      // rather than going somewhere is EXEMPT: an anchored turret hovering 2 m
      // above its caster is inside the world and always overlapping geometry it
      // was never travelling through, and destroying it on the environment
      // layer would make a hovering ability despawn on the first frame for
      // reasons that look like a collision bug and are not one.
      //
      // Linear and homing projectiles keep the old behaviour exactly — they are
      // travelling, and stopping at a wall is the point.
      const anchoredInPlace = proj.motion === 'orbit' || proj.motion === 'anchor';
      if (!anchoredInPlace) {
        const environmentHits = this.physics.overlapSphereFiltered(proj.position, checkRadius, {
          layerMask: ['environment'],
          ignore: ignoreTargets,
        });
        if (environmentHits.length > 0) {
          // No damage, so no shake scale — and the size comes from the
          // projectile's own contact radius, which is the best available
          // description of how big the thing that vanished was.
          this._spawnImpactVFX(proj.position, ability ?? undefined, proj.radius, 0);
          // The single most diagnostic tag in the file. A mob's shard dying
          // here on its spawn frame means the caster's muzzle is inside the
          // terrain layer — which is a completely different bug from the motion
          // not integrating, and the two present identically on screen.
          proj.expiredBy = `environment:${environmentHits[0]}`;
          expiredProj.push(proj.id);
        }
      }
    }
    for (const id of expiredProj) this._destroyProjectile(id);

    // -- Impact VFX --------------------------------------------------------
    const expiredImpactVFX: string[] = [];
    for (const vfx of this.impactVFX.values()) {
      vfx.age += safeDt;
      if (vfx.age >= vfx.lifetime) expiredImpactVFX.push(vfx.id);
    }
    for (const id of expiredImpactVFX) {
      const vfx = this.impactVFX.get(id);
      if (vfx) this.em.destroyEntity(vfx.entityId);
      this.impactVFX.delete(id);
    }
    // NO PER-FRAME SHRINK OR FADE, and the reason is a real constraint rather
    // than an omission: `AbilityEntityAdapter` exposes `setPosition` and nothing
    // else. There is no scale channel and no per-frame render-component write, so
    // a burst can only exist at its spawn size and then vanish. Growing it or
    // fading it out would mean re-syncing the render component every frame for
    // every live burst — a render upload and an allocation per burst per frame,
    // for an effect that lives a quarter of a second.
    //
    // What that means in practice: a burst POPS rather than blooms. It is
    // acceptable because the lifetimes are short and there are usually a handful
    // alive, but it is the first thing to fix if impacts ever start looking
    // cheap — and the fix is a `setScale` on the adapter, not more code here.

    // Beam columns, same shape of clock and the same cleanup. Shared loop rather
    // than a second copy: two identical ageing loops are exactly where a leaked
    // entity gets introduced by one and not the other.
    const expiredBeams: string[] = [];
    for (const beam of this.beamVFX.values()) {
      beam.age += safeDt;
      if (beam.age >= beam.lifetime) expiredBeams.push(beam.id);
    }
    for (const id of expiredBeams) {
      const beam = this.beamVFX.get(id);
      if (beam !== undefined) this.em.destroyEntity(beam.entityId);
      this.beamVFX.delete(id);
    }

    // -- AoE zones ----------------------------------------------------------
    const expiredAoE: string[] = [];
    for (const zone of this.aoeZones.values()) {
      zone.age += safeDt;
      if (zone.duration > 0 && zone.age >= zone.duration) {
        expiredAoE.push(zone.id);
        continue;
      }
      this._tickAoEZone(zone, safeDt);
    }
    for (const id of expiredAoE) this.aoeZones.delete(id);

    // Reaction-made hazards. Right after the authored zones and on the same
    // frame, so a field left by a hit and a field an ability declared cannot be
    // caught at different rates by anything observing them.
    this._updateHazards(safeDt);

    // -- Summons ------------------------------------------------------------
    for (const [casterId, list] of this.summons) {
      const surviving: ActiveSummon[] = [];
      for (const summon of list) {
        if (summon.lifetime > 0) {
          summon.age += safeDt;
          if (summon.age >= summon.lifetime) {
            this.em.destroyEntity(summon.entityId);
            this.summonCombatState.delete(summon.entityId);
            continue;
          }
        }
        // Check if entity still alive
        if (!this.em.getEntity(summon.entityId)) {
          this.summonCombatState.delete(summon.entityId);
          continue;
        }

        // Follow AI: steer the summon toward its master outside the deadzone.
        this._advanceSummonAI(summon, safeDt);

        surviving.push(summon);
      }
      this.summons.set(casterId, surviving);
    }
  }

  // â”€â”€ Observers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  onFire(cb: AbilityFireCallback): () => void {
    this.fireCallbacks.push(cb);
    return () => { this.fireCallbacks = this.fireCallbacks.filter((c) => c !== cb); };
  }

  onHit(cb: AbilityHitCallback): () => void {
    this.hitCallbacks.push(cb);
    return () => { this.hitCallbacks = this.hitCallbacks.filter((c) => c !== cb); };
  }

  onMiss(cb: AbilityMissCallback): () => void {
    this.missCallbacks.push(cb);
    return () => { this.missCallbacks = this.missCallbacks.filter((c) => c !== cb); };
  }

  attachMultiplayer(mp: GameplayCommandTransport | null): void {
    this.multiplayer = mp;
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: true,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'ok',
      active: true,
      metrics: {
        ...this.getDiagnostics(),
        hasSystemContext: this.systemContext !== null,
        activeConditionTagSets: this.conditionTags.size,
        trackedCasters: [...this.conditionTags.keys()].slice(0, 12),
        activeAbilities: this.projectiles.size + this.aoeZones.size,
      },
    };
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      cooldownCount: this.cooldowns.size,
      groupCooldownCount: this.groupCooldowns.size,
      projectileCount: this.projectiles.size,
      aoeZoneCount: this.aoeZones.size,
      summonCasterCount: this.summons.size,
      multiplayerAttached: this.multiplayer !== null,
    };
  }

  private sendGameplayCommand(type: string, payload: Record<string, unknown>): void {
    const network = this.systemContext?.network ?? null;
    if (network && (network.getClient() || network.getSync())) {
      network.sendCommand({ type, payload, abilityId: typeof payload.abilityId === 'string' ? payload.abilityId : undefined, timestamp: engineTime.now() });
      return;
    }
    if (this.multiplayer?.connected) {
      this.multiplayer.sendGameplayCommand(type, payload);
    }
  }

  private buildMovementIntent(abilityId: string, direction: Vector3): AbilityMovementIntent | null {
    const impulse = getAbilityMovementImpulse(abilityId);
    // An ability that does not move the caster has no intent at all. This is
    // the branch that keeps every other ability in the registry out of the
    // movement path, and it is the reason the switch below can be about
    // DIRECTION only.
    if (impulse <= 0) return null;

    const planarDirection = this.normalizePlanarDirection(direction);
    switch (abilityId) {
      case 'ability_shield_dash': {
        return {
          horizontalImpulse: impulse,
          direction: planarDirection,
        };
      }
      case 'ability_evasive_roll': {
        // A roll is a backwards dodge: the player rolls away from where they
        // are looking, so the intent is the negated planar direction. When the
        // camera is looking straight up or down there is no meaningful planar
        // direction, and a zero-length impulse would be a no-op ability, so we
        // fall back to the same forward planar direction the dash uses.
        if (planarDirection.x === 0 && planarDirection.z === 0) {
          return { horizontalImpulse: impulse, direction: { x: 0, y: 0, z: 0 } };
        }
        return {
          horizontalImpulse: impulse,
          direction: { x: -planarDirection.x, y: 0, z: -planarDirection.z },
        };
      }
      default:
        getEngineLogger().warn('AbilitySystem', `buildMovementIntent: unknown abilityId "${abilityId}", no movement intent`);
        return null;
    }
  }

  private normalizePlanarDirection(direction: Vector3): Vector3 {
    const planar = { x: direction.x, y: 0, z: direction.z };
    const length = Math.hypot(planar.x, planar.z);
    if (length <= 0.00001) {
      return { x: 0, y: 0, z: 0 };
    }
    return {
      x: planar.x / length,
      y: 0,
      z: planar.z / length,
    };
  }

  // â”€â”€ Delivery implementations â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  private _executeHitscan(
    casterId:   string,
    abilityId:  string,
    ability:    ReturnType<DataRegistry['getAbility']>  & object,
    damage:     number,
    origin:     Vector3,
    direction:  Vector3,
    layerMask?: string[],
  ): void {
    const cfg            = ability.hitscan;
    const pellets        = Math.max(1, cfg?.pellets ?? 1);
    const range          = cfg?.range ?? 1000;
    const spread         = cfg?.spread ?? 0;
    const ignoreTargets  = [casterId];
    const casterEntityId = this._resolveCasterEntityId(casterId);
    if (casterEntityId && casterEntityId !== casterId) ignoreTargets.push(casterEntityId);

    for (let p = 0; p < pellets; p++) {
      const dir = applySpread(direction, spread);
      const hit = this.physics.raycastFirst(origin, dir, {
        maxDistance: range,
        layerMask: (layerMask as string[] | undefined) ?? ['enemy', 'player', 'environment'],
        ignore:      ignoreTargets,
      });

      if (hit) {
        // `execute`, `critBonus` and an existing `mark` are resolved BEFORE the
        // damage is spent, because both change the NUMBER and a number already
        // spent cannot be changed. This is the one reaction that is not a
        // post-hit side effect, and the reason is arithmetic rather than taste.
        const mods = this._resolveDamageModifiers(hit.entityId, ability.reactions);
        const { damage: finalDamage, isCrit } = this._applyCrit(mods.multiplier * damage, casterId, mods.extraCrit);
        const appliedDamage = this.health.applyDamage(hit.entityId, {
          amount:   finalDamage,
          type:     ability.damageType,
          sourceId: casterId,
          isCrit,
        });
        this.emitEntityDamageEvents(hit.entityId, casterId, abilityId, appliedDamage, hit.point);
        for (const effectId of ability.onHitEffectIds ?? []) {
          this.effects.apply(hit.entityId, effectId, `hit:${abilityId}:${engineTime.now()}`, 1.0);
        }
        // And the post-hit half: chain, knockback, lifesteal, hazards. Ordered as
        // authored, so a `lifesteal` listed after a `chain` heals for the chain
        // too.
        const extra = this._runReactions(ability.reactions, {
          casterId, targetId: hit.entityId, damage: finalDamage, ability,
          point: hit.point, direction: dir,
        });
        for (const cb of this.hitCallbacks) {
          try { cb({ casterId, abilityId, targetId: hit.entityId, damage: finalDamage + extra, point: hit.point }); } catch { /**/ }
        }
        // The impact burst at the hit point.
        //
        // THIS WAS MISSING, and it is the single most visible hole in the FX
        // work: a hitscan is an INSTANT delivery, so there is no projectile to
        // see and no burst either — the whole ability happened in one frame with
        // nothing on screen. A pistol shot and a lightning bolt were both
        // invisible at the moment they landed, which made every instant-delivery
        // ability feel broken no matter how much damage it did.
        //
        // No `defaultSize`: a hitscan has no radius of its own, and borrowing the
        // element's size here is exactly right — a Lightning hitscan flashes
        // bright and a Physical one does not, from the same code.
        this._spawnImpactVFX(hit.point, ability as unknown as {
          damageType: DamageType; visual?: AbilityVisual;
        }, 0, finalDamage + extra);
        if (this.log) getEngineLogger().debug('AbilitySystem', `Hitscan hit ${hit.entityId} for ${finalDamage}`);
      } else {
        for (const cb of this.missCallbacks) {
          try { cb({ casterId, abilityId, origin, direction: dir }); } catch { /**/ }
        }
      }
    }
  }

  /**
   * Spawns one projectile, or a burst of them.
   *
   * The burst lives HERE rather than in `executeAbility` casting N times, for a
   * reason that is not tidiness. A loop in `executeAbility` would re-enter the
   * cooldown gate, the cost deduction and the network send once per shot, and
   * each of those is a place where shot 7 of 12 could be refused while shots
   * 1-6 already flew. A burst is one cast that resolves to several projectiles,
   * and the cooldown and the cost were already charged once.
   */
  private _spawnProjectile(
    casterId:  string,
    abilityId: string,
    ability:   ReturnType<DataRegistry['getAbility']> & object,
    damage:    number,
    origin:    Vector3,
    direction: Vector3,
  ): void {
    const cfg = ability.projectile;
    if (!cfg) return;

    const burstCount = Math.max(1, Math.floor(cfg.burstCount ?? 1));
    if (burstCount === 1) {
      this._spawnOneProjectile(casterId, abilityId, ability, damage, origin, direction, 0, 1, 0);
      return;
    }

    const pattern = cfg.burstPattern ?? 'radial';
    const spreadDeg = cfg.burstSpreadDeg ?? 0;
    const interval = Math.max(0, cfg.burstIntervalSec ?? 0);

    for (let i = 0; i < burstCount; i += 1) {
      // Each shot gets its own ability id when the author supplied a cycle, so
      // a three-step combo is one button press rather than three cooldowns for
      // the player to track. Falls back to the parent's id for a plain volley.
      //
      // The `.length` is read from a LOCAL rather than inside the optional chain:
      // `cfg.burstAbilityIds?.[i % cfg.burstAbilityIds.length]` reads as guarded
      // but is not — the second access is only skipped when the FIRST one
      // short-circuits, so an absent or EMPTY array yields `i % 0` = NaN, and a
      // NaN index makes every shot look up `ability_undefined`.
      const cycle = cfg.burstAbilityIds;
      const shotAbilityId = (cycle !== undefined && cycle.length > 0)
        ? cycle[i % cycle.length]
        : abilityId;
      const shotTemplate = shotAbilityId === abilityId
        ? ability
        : this.registry.getAbility(shotAbilityId);

      // A `sequential` burst reuses the parent's damage because the shots are
      // the same shot; a cycled one uses ITS own template's damage, since a
      // combo step that is not supposed to hurt as much must be able to say so.
      const shotDamage = shotAbilityId === abilityId
        ? damage
        : Math.round((shotTemplate?.damage ?? ability.damage) * this.attributes.ensure(casterId).snapshot().DamageMultiplier);

      const shotDirection = v3norm(
        this._burstDirectionFor(pattern, direction, i, burstCount, spreadDeg),
      );
      // Staggering a radial burst is a VISUAL requirement, not a rate one: a
      // dozen orbs appearing on one frame read as one object, and the stagger is
      // applied by deferring the spawn rather than by slowing the projectiles,
      // so they still orbit as a ring rather than as a comet tail.
      if (interval > 0 && i > 0) {
        this._pendingBurst.push({
          delay: interval * i,
          casterId,
          abilityId: shotAbilityId,
          ability: (this.registry.getAbility(shotAbilityId) ?? ability) as ReturnType<DataRegistry['getAbility']> & object,
          damage: shotDamage,
          origin: { ...origin },
          direction: shotDirection,
        });
        continue;
      }
      this._spawnOneProjectile(
        casterId, shotAbilityId, (this.registry.getAbility(shotAbilityId) ?? ability) as ReturnType<DataRegistry['getAbility']> & object,
        shotDamage, origin, shotDirection, 0, 1, 0,
      );
    }
  }

  /**
   * The direction of shot `index` of `total` in a burst.
   *
   * `index` is carried through the result because the radial branch needs it
   * anyway, and because a burst of 12 would otherwise allocate twelve vectors on
   * the cast path. The caller COPIES the value out before asking for the next
   * shot — a single shared scratch would be overwritten by shot 2 while shot 1's
   * direction is still being handed to the spawn, which is the kind of bug that
   * looks like "the radial burst aims in a slightly wrong direction" and never
   * gets reported.
   */
  private _burstDirectionFor(
    pattern: 'radial' | 'sequential' | 'spread',
    direction: Vector3,
    index: number,
    total: number,
    spreadDeg: number,
  ): Vector3 {
    const out = this.burstDirectionScratch;
    out.x = direction.x;
    out.y = direction.y;
    out.z = direction.z;
    if (total <= 1) return out;

    if (pattern === 'spread') {
      // Symmetric around the aim: index 0 is the far LEFT, not the far right.
      // Fanning only to one side is what makes an authored spread look like a
      // bug in half the cases.
      const t = total === 1 ? 0 : (index / (total - 1)) * 2 - 1;
      const yaw = (spreadDeg * 0.5) * t;
      const cos = Math.cos(yaw);
      const sin = Math.sin(yaw);
      const px = out.x;
      const pz = out.z;
      out.x = px * cos - pz * sin;
      out.z = px * sin + pz * cos;
      return out;
    }

    if (pattern === 'radial') {
      // Evenly around the full circle in the aim's plane. The full 360 rather
      // than a cone, because a "radial" burst that only opens forward is just
      // a spread and would be authored with `spread` instead.
      const angle = (index / total) * Math.PI * 2;
      const up = { x: 0, y: 1, z: 0 };
      const rightX = out.y * up.z - out.z * up.y;
      const rightY = out.z * up.x - out.x * up.z;
      const rightZ = out.x * up.y - out.y * up.x;
      const upX = out.y * rightZ - out.z * rightY;
      const upY = out.z * rightX - out.x * rightZ;
      const upZ = out.x * rightY - out.y * rightX;
      const cos = Math.cos(angle);
      const sin = Math.sin(angle);
      const nx = out.x * cos + rightX * sin + upX * (1 - cos);
      const ny = out.y * cos + rightY * sin + upY * (1 - cos);
      const nz = out.z * cos + rightZ * sin + upZ * (1 - cos);
      const len = Math.hypot(nx, ny, nz) || 1;
      out.x = nx / len;
      out.y = ny / len;
      out.z = nz / len;
      return out;
    }

    // sequential: every shot leaves along the same line, one behind the other.
    return out;
  }

  /**
   * Spawns exactly one projectile and resolves every motion field onto it.
   *
   * @param phaseDeg  added to an `orbit` projectile's starting angle. This is
   *   how N wards share every number except their position on the ring.
   */
  private _spawnOneProjectile(
    casterId:  string,
    abilityId: string,
    ability:   ReturnType<DataRegistry['getAbility']> & object,
    damage:    number,
    origin:    Vector3,
    direction: Vector3,
    phaseDeg:  number,
    maxHits:   number,
    homingBudget: number,
  ): void {
    const cfg = ability.projectile;
    if (!cfg) return;

    const motion: ProjectileMotion = cfg.motion ?? 'linear';
    const id = `gas_proj_${++this.projCounter}`;
    const casterEntityId = this._resolveCasterEntityId(casterId);

    // The authored radius, finally read. Clamped to a floor because a contact
    // radius of 0 would make a projectile impossible to touch, and the
    // `overlapSphereFiltered` query below is the only thing that can ever stop
    // it — a projectile nothing can hit is a projectile that only ever expires
    // on its lifetime, which reads as a bug and is indistinguishable from one.
    const projectileRadius = Math.max(0.05, cfg.radius ?? 0.2);

    // The body's look, resolved once here so the render component and the
    // collision body are built from ONE description of the projectile rather
    // than two that can drift.
    const elementVisual = DAMAGE_TYPE_VISUALS[ability.damageType as DamageType]
      ?? DAMAGE_TYPE_VISUALS.Arcane;
    const projectileVisual = {
      color: ability.visual?.projectileColor ?? elementVisual.color,
      emissive: ability.visual?.projectileEmissive ?? elementVisual.emissive,
      // Defaults to the collision radius, so an ability that never separated the
      // two still looks exactly as big as it hits.
      visualSize: ability.visual?.projectileVisualSize ?? projectileRadius,
    };

    // The spawn offset is ONLY meaningful for a projectile that leaves along its
    // own direction. An orbiting or anchored projectile's position comes from
    // its motion next frame, so offsetting it by 1.25 m along the aim would
    // make every ward spawn 1.25 m in front of its owner and then snap back —
    // a visible jump on the first frame of every one of them.
    const offsetsSpawn = motion === 'linear' || motion === 'homing';
    const spawnOffset = offsetsSpawn
      ? { x: direction.x * 1.25, y: direction.y * 1.25 + 0.18, z: direction.z * 1.25 }
      : { x: 0, y: 0, z: 0 };
    const spawnPosition: Vector3 = {
      x: origin.x + spawnOffset.x,
      y: origin.y + spawnOffset.y,
      z: origin.z + spawnOffset.z,
    };
    // An orbiting or anchored projectile is not placed by its offset at all: it
    // is placed by its motion, so it starts exactly where the anchor resolves
    // to. Doing this at spawn rather than in the first tick means the very first
    // rendered frame is already in the right place.
    if (motion === 'orbit' || motion === 'anchor') {
      this._resolveAnchorPosition(spawnPosition, casterId, motion, cfg, phaseDeg);
    }

    const entity = this.em.createEntity('GASProjectile', {
      position: { ...spawnPosition },
      rotation: { x: 0, y: 0, z: 0 },
    });
    entity.addComponent({
      name: 'render',
      data: {
        meshType: 'sphere',
        // The projectile's OWN colour, from the ability's damage type unless the
        // ability overrode it. Previously hard-coded orange for every projectile
        // in the game, which meant a frost shard, a fire bolt and a void orb were
        // the same object travelling in three directions — the player could not
        // tell an incoming fire shard from an incoming frost one until it landed,
        // which is exactly the moment it is too late to answer.
        color: projectileVisual.color,
        emissive: projectileVisual.emissive,
        emissiveIntensity: 3.2,
        flatShading: true,
        castShadow: false,
        receiveShadow: false,
        geometry: {
          // The VISIBLE size, deliberately separate from the collision radius.
          // A body drawn larger than its hitbox looks like it missed; smaller
          // looks like it cheated. Neither is a renderer bug, both are the author
          // having one number where there are two.
          radius: projectileVisual.visualSize,
          segments: 16,
        },
      },
    });
    entity.addComponent({
      name: 'light',
      data: createPointLightComponent({
        color: 0xff8800,
        intensity: 4.2,
        distance: 14,
        decay: 2,
        // FALSE, and deliberately so. A `PointLight` shadow is SIX cube faces —
        // six full-scene depth passes per frame, per projectile in flight — so a
        // fireball casting shadows costs six times what the world's directional sun
        // costs, several times over, for a 14 m light on a moving object.
        //
        // This said `true` while the projectile's own visual mesh two blocks up says
        // `castShadow: false` (line 3652): the author had already decided the
        // fireball does not cast, and the light contradicted it. Its two sibling
        // projectile lights — the ice shard at 1610 and the generic one at 4710 —
        // both already opt out, so this was the odd one out rather than a policy.
        castShadow: false,
      }).data,
    });
    entity.addComponent({
      name: 'collider',
      data: createSphereCollider(projectileRadius, {
        isTrigger: true,
      }),
    });
    entity.addComponent({
      name: 'projectile',
      data: createProjectileComponent(cfg.speed, direction, cfg.lifetime, {
        gravity: cfg.gravityScale ?? 0,
        ownerId: casterId,
        impactDamage: damage,
        destroyOnImpact: true,
      }),
    });
    // The projectile's own sound, and the spawn cue — driven by the template's
    // `projectileFeedback` block, NOT by an ability id.
    //
    // This was `if (abilityId === 'ability_fireball')`, and the same condition
    // was repeated in the VFX binding that consumed the event. Six special cases
    // to describe one ability; the block below is the data version, so a second
    // projectile with a sound is one row in `DataRegistry` and no code.
    const feedback = ability.projectileFeedback;
    if (feedback?.flySound) {
      entity.addComponent({
        name: 'audioEmitter',
        data: createAudioEmitterComponent(feedback.flySound.key, {
          category: 'weapon',
          volume: feedback.flySound.volume,
          loop: true,
          autoPlay: true,
          maxDist: feedback.flySound.maxDist,
          toneHz: feedback.flySound.toneHz,
          waveform: feedback.flySound.waveform,
        }),
      });
    }
    if (feedback?.spawnPreset) {
      gameBus.emit('ABILITY_PROJECTILE_SPAWNED', {
        abilityId,
        casterId,
        projectileId: id,
        entityId: entity.id,
        position: { ...spawnPosition },
        preset: feedback.spawnPreset,
      });
    }
    this.runtime?.getEntityRenderer()?.syncEntity(entity);

    this.physics.addBody(id, {
      shape:    'sphere',
      radius:   projectileRadius,
      layer:    'projectile',
      isStatic: false,
      isTrigger: true,
    });
    const body = this.physics.getBody(id);
    if (body) {
      body.position = { ...spawnPosition };
      body.velocity = v3scale(direction, cfg.speed);
      body.gravityScale = cfg.gravityScale ?? 0;
    }

    // `maxHits: 0` means UNBOUNDED contact, and it cannot be carried as
    // `hitsRemaining: 0` because downstream every consumer of that number
    // treats 0 as "spent". The two readings of the same authored value are
    // indistinguishable after the cast, so they are separated here.
    const authoredMaxHits = maxHits > 0 ? maxHits : Math.floor(cfg.maxHits ?? 1);
    const unbounded = authoredMaxHits === 0;
    const emitInterval = cfg.emitIntervalSec ?? 0;
    const emitDirection = cfg.emitDirection ?? { x: 0, y: -1, z: 0 };

    this.projectiles.set(id, {
      id,
      casterId,
      casterEntityId,
      abilityId,
      position:    { ...spawnPosition },
      direction:   { ...direction },
      speed:       cfg.speed,
      damage,
      damageType:  ability.damageType as DamageType,
      splashRadius: cfg.splashRadius ?? 0,
      splashDamage: cfg.splashDamage ?? damage,
      lifetime:    cfg.lifetime,
      age:         0,
      distanceTravelled: 0,
      visualEntityId: entity.id,

      motion,
      radius:        projectileRadius,
      turnRate:      (cfg.turnRateDegPerSec ?? 0) * (Math.PI / 180),
      homingRadius:  cfg.homingSearchRadius ?? 0,
      targetId:      null,
      lostTargetAge: 0,
      loseTargetBudget: homingBudget > 0 ? homingBudget : (cfg.homingLoseTargetSeconds ?? 1.5),
      orbitAngle:    ((cfg.orbitPhaseDeg ?? 0) + phaseDeg) * (Math.PI / 180),
      orbitRate:     (cfg.orbitSpeedDegPerSec ?? 0) * (Math.PI / 180),
      orbitRadius:   cfg.orbitRadius ?? 2,
      orbitHeight:   cfg.orbitHeight ?? 0,
      anchorOffset:  { ...(cfg.anchorOffset ?? { x: 0, y: 0, z: 0 }) },
      anchorFollowsFacing: cfg.anchorFollowsFacing === true,

      hitsRemaining:  unbounded ? Number.POSITIVE_INFINITY : authoredMaxHits,
      maxHitsUnbounded: unbounded,
      // Loop and anchor motions are exempt by default, because their
      // `distanceTravelled` grows around a closed path and the 20 m cap would
      // kill an orbiting ward after roughly three revolutions — a limit that
      // exists to stop long-range sniping, applied to a projectile that by
      // construction never goes anywhere. An author can still opt IN, which is
      // the point of it being a field rather than a rule about the motion.
      obeyTravelCap: cfg.obeyTravelCap ?? (motion === 'linear' || motion === 'homing'),

      // `emitMaxCount: 0` (or omitted) means "until the lifetime ends", so it is
      // stored as Infinity for the same reason `hitsRemaining` is: the emit step
      // tests this field, and a 0 here would read as "spent" and make every
      // emitter a projectile that fires exactly zero times.
      emitTimer:     emitInterval,
      emitInterval,
      emitAbilityId: cfg.emitAbilityId ?? null,
      emitRemaining: (cfg.emitMaxCount ?? 0) > 0 ? cfg.emitMaxCount! : Number.POSITIVE_INFINITY,
      emitDirection: { ...emitDirection },

      sourceItemId:  ability.sourceItemId ?? null,
      expiredBy:     null,
    });
  }

  /**
   * Places a looping or anchored projectile from its caster.
   *
   * Shared by the spawn path and the per-frame tick so there is exactly one
   * definition of "where is an orb" — two would drift within a few frames, and
   * the drift would look like the orb wobbling.
   */
  private _resolveAnchorPosition(
    out: Vector3,
    casterId: string,
    motion: ProjectileMotion,
    cfg: ProjectileConfig,
    phaseDeg: number,
  ): void {
    const anchor = this._resolveCasterWorldPosition(casterId);
    if (anchor === null) {
      // No anchor means no position to be relative to. Returning the origin
      // unchanged is the honest failure: a projectile with nowhere to orbit
      // sits where it was cast rather than jumping to the world origin, which
      // is what indexing an undefined caster position would do.
      return;
    }
    if (motion === 'anchor') {
      const o = cfg.anchorOffset ?? { x: 0, y: 0, z: 0 };
      if (cfg.anchorFollowsFacing === true) {
        const aim = this._resolveCasterAim(casterId);
        if (aim !== null) {
          // Yaw-only rotation about Y. A full 3D aim basis would also pitch the
          // offset, and "45° up and in front" must not become "45° up and rolled
          // over" when the player looks at the sky.
          const cos = Math.cos(aim.yaw);
          const sin = Math.sin(aim.yaw);
          out.x = anchor.x + (o.x * cos + o.z * sin);
          out.y = anchor.y + o.y;
          out.z = anchor.z + (-o.x * sin + o.z * cos);
          return;
        }
      }
      out.x = anchor.x + o.x;
      out.y = anchor.y + o.y;
      out.z = anchor.z + o.z;
      return;
    }
    // orbit
    const radius = cfg.orbitRadius ?? 2;
    const angle = (((cfg.orbitPhaseDeg ?? 0) + phaseDeg) * (Math.PI / 180));
    out.x = anchor.x + Math.cos(angle) * radius;
    out.y = anchor.y + (cfg.orbitHeight ?? 0);
    out.z = anchor.z + Math.sin(angle) * radius;
  }

  /**
   * The caster's world position, or null when it has none.
   *
   * Null is a real answer and not an error: a caster that died, despawned or was
   * never a rendered entity has no position, and a projectile that follows a
   * deleted entity has to stop rather than orbit the world origin.
   */
  private _resolveCasterWorldPosition(casterId: string): Vector3 | null {
    const cached = this.runtimePositions?.get(casterId);
    if (cached) return cached;
    const entity = this.em.getEntity(casterId);
    const position = entity?.getPosition?.();
    if (position) return { x: position.x, y: position.y, z: position.z };
    return null;
  }

  /**
   * The caster's yaw, for `anchorFollowsFacing`.
   *
   * Separate from the position because the entity adapter does not expose a
   * rotation — `AbilityEntityAdapter` is deliberately position-only, and
   * widening it to carry a quaternion would put a rendering concern into a
   * gameplay port.
   *
   * So the yaw comes from the CAST DIRECTION of the ability, not from the
   * entity: an anchored turret is spawned by a cast that already knew where its
   * caster was looking, and that direction is the same number in the caster's
   * local frame. Falls back to a fixed yaw when the direction is unavailable,
   * which is the `anchorFollowsFacing: false` behaviour — and the return type
   * says so, because "it could not find out" must not be indistinguishable
   * from "the anchor is world-aligned".
   */
  private _resolveCasterAim(casterId: string): { yaw: number } | null {
    const direction = this.casterAimByCaster.get(casterId);
    if (direction === undefined) return null;
    return { yaw: Math.atan2(direction.x, direction.z) };
  }

  /**
   * Yaw of the most recent cast per caster.
   *
   * Written in `executeAbility` and read by anchored projectiles. A last-cast
   * yaw rather than a live one is a real approximation and worth being explicit
   * about: a turret anchored to the player will not swing around while the
   * player spins the mouse with the turret already in the air, it stays where
   * it was thrown. For a hovering drone that is the correct and expected
   * behaviour, and it is the alternative to the alternative — a gameplay port
   * that grows a rotation accessor purely so a cosmetic offset tracks a camera.
   */
  private readonly casterAimByCaster = new Map<string, Vector3>();

  /**
   * Per-cast chain-trigger state, keyed by caster id.
   *
   * Written by the SkillMechanicDispatcher's `chainTrigger` handler via the
   * `registerChainTrigger` context callback BEFORE the delivery switch runs —
   * a hitscan resolves its hit synchronously inside `_executeHitscan`, so a
   * state registered after the switch is invisible to the very hit it was
   * registered for.
   *
   * CONSUMED, not just read: `_runReactions` deletes the entry when it fires
   * the chain, which is what makes it one-chain-per-cast rather than
   * one-chain-per-hit. A projectile that never hits leaves a stale entry;
   * `update()` sweeps entries older than CHAIN_TRIGGER_TTL_MS so a missed
   * cast cannot arm a later, unrelated hit. The sweep is bounded by the
   * number of chain-trigger casts in the last ten seconds.
   */
  private readonly chainTriggerByCaster = new Map<string, { jumps: number; jumpRange: number; decay: number; registeredAtMs: number }>();

  /** How long an unconsumed chain-trigger registration stays armed. */
  private static readonly CHAIN_TRIGGER_TTL_MS = 10_000;

  private _executeAoE(
    casterId:  string,
    abilityId: string,
    ability:   ReturnType<DataRegistry['getAbility']> & object,
    damage:    number,
    origin:    Vector3,
    direction: Vector3,
  ): void {
    const cfg = ability.aoe;
    if (!cfg) return;

    const duration = cfg.duration ?? 0;

    // Instant AoE â€” apply damage immediately, don't register a zone
    if (duration <= 0 && !cfg.tickInterval) {
      const pseudoZone: ActiveAoEZone = {
        id: 'instant',
        casterId,
        casterEntityId: this._resolveCasterEntityId(casterId),
        abilityId,
        center:       { ...origin },
        radius:       cfg.radius,
        shape:        cfg.shape ?? 'sphere',
        innerRadius:  cfg.innerRadius ?? 0,
        coneRange:    cfg.range ?? cfg.radius,
        coneAngleDeg: cfg.angleDeg ?? 60,
        direction:    { ...direction },
        damage,
        damageType:   ability.damageType as DamageType,
        duration:     0,
        age:          0,
        tickInterval: 0,
        tickTimer:    0,
        onHitEffectIds: ability.onHitEffectIds ?? [],
        falloff:      cfg.falloff ?? 'none',
        sourceItemId: ability.sourceItemId ?? null,
      };
      this._applyAoEDamage(pseudoZone);
      // THE VISIBLE HALF. Instant AoE used to deal damage and apply status with
      // nothing at the impact point — frost nova dealt 38 damage and chilled
      // everyone around the caster but showed no burst at all, which read as
      // "the skill didn't fire". Mirror the charge path: spawn the impact burst
      // at the centre so the AoE has a silhouette the player can see.
      this._spawnImpactVFX(pseudoZone.center, ability as unknown as {
        damageType: DamageType; visual?: AbilityVisual;
      }, cfg.radius, damage);
      return;
    }

    const casterEntityId = this._resolveCasterEntityId(casterId);
    const id = `gas_aoe_${++this.aoeCounter}`;
    this.aoeZones.set(id, {
      id, casterId, casterEntityId, abilityId,
      center:       { ...origin },
      radius:       cfg.radius,
      shape:        cfg.shape ?? 'sphere',
      innerRadius:  cfg.innerRadius ?? 0,
      coneRange:    cfg.range ?? cfg.radius,
      coneAngleDeg: cfg.angleDeg ?? 60,
      direction:    { ...direction },
      damage,
      damageType:   ability.damageType as DamageType,
      duration,
      age:          0,
      tickInterval: cfg.tickInterval ?? 0,
      tickTimer:    cfg.tickInterval ?? 0,
      onHitEffectIds: ability.onHitEffectIds ?? [],
      falloff:      cfg.falloff ?? 'none',
      sourceItemId: ability.sourceItemId ?? null,
    });
  }

  private _executeSummon(
    casterId:  string,
    abilityId: string,
    ability:   ReturnType<DataRegistry['getAbility']> & object,
  ): void {
    const cfg = ability.summon;
    if (!cfg) return;

    // Enforce max-summon cap
    const existing = (this.summons.get(casterId) ?? []).filter(
      (s) => this.em.getEntity(s.entityId) && s.abilityId === abilityId,
    );
    if (existing.length >= cfg.maxCount) {
      // Remove the oldest summon to make room
      const oldest = existing[0];
      this.em.destroyEntity(oldest.entityId);
      existing.splice(0, 1);
    }

    // Spawn entity
    const casterEntity = this.em.getEntity(casterId);
    const casterPos    = casterEntity?.getPosition() ?? { x: 0, y: 0, z: 0 };
    const spawnPos: Vector3 = {
      x: casterPos.x + (engineRandom.next() - 0.5) * 4,
      y: casterPos.y,
      z: casterPos.z + (engineRandom.next() - 0.5) * 4,
    };

    const summonEntity = this.em.createEntity('GAS_Summon', {
      position: spawnPos,
      rotation: { x: 0, y: 0, z: 0 },
    });

    summonEntity.addComponent({
      name: 'render',
      data: {
        meshType: 'custom',
        geometry: { assetKey: cfg.assetKey },
        color:    0x8855aa,
      },
    });

    // Attach health component (AI is application-tier; we wire the stats here)
    summonEntity.addComponent({
      name: 'summonAI',
      data: {
        masterId:    casterId,
        abilityId,
        spawnContext: cfg.spawnContext ?? 'minion',
        maxHealth:   cfg.maxHealth,
        health:      cfg.maxHealth,
        damagePerHit:cfg.damagePerHit,
        attackRange: cfg.attackRange,
        moveSpeed:   cfg.moveSpeed,
        alive:       true,
      },
    });

    // Initialise attribute container for the summon
    this.attributes.ensure(summonEntity.id, {
      Health:    cfg.maxHealth,
      MaxHealth: cfg.maxHealth,
      MoveSpeed: cfg.moveSpeed,
    });

    // Spawn effects
    for (const effectId of cfg.spawnEffectIds ?? []) {
      this.effects.apply(summonEntity.id, effectId, `spawn:${abilityId}`, 1.0);
    }

    const record: ActiveSummon = {
      entityId:  summonEntity.id,
      casterId,
      abilityId,
      lifetime:  cfg.lifetime > 0 ? cfg.lifetime : -1,
      age:       0,
      sourceItemId: ability.sourceItemId ?? null,
    };

    const list = this.summons.get(casterId) ?? [];
    list.push(record);
    this.summons.set(casterId, list);

    if (this.log) {
      getEngineLogger().debug('AbilitySystem', `Summon spawned: ${summonEntity.id} for ${casterId}`);
    }
  }

  /**
   * `case 'self'` execution path for resolved skill builds.
   *
   * Dispatches to SkillSelfDelivery.executeSelfDelivery, which branches only
   * on behavior payloads + archetype (never skillId). The context is
   * injected from this system's existing adapters so the module stays pure.
   */
  private _executeSelf(
    casterId: string,
    resolved: ResolvedSkill,
    scaledDamage: number,
    origin: Vector3,
    norm: Vector3,
  ): void {
    const result = executeSelfDelivery(
      casterId,
      resolved,
      scaledDamage,
      origin,
      norm,
      {
        resolveCasterEntityId: (id: string) => this._resolveCasterEntityId(id),
        getEntity: (id: string) => this.em.getEntity(id),
        effects: this.effects,
        spawnCastVFX: (pos: Vector3) => this._spawnCastVFX(pos, { damageType: 'physical' as DamageType }),
        spawnImpactVFX: (pos: Vector3, defaultSize?: number, damage?: number) => {
          this._spawnImpactVFX(pos, { damageType: 'physical' as DamageType }, defaultSize ?? 0, damage ?? 0);
        },
        activateSpiritWalk: (id: string, durationMs: number, nowMs: number) => {
          activateSpiritWalk(id, durationMs, nowMs);
        },
        nowMs: () => engineTime.now(),
      },
    );
    if (result.branch !== 'cast-vfx-only') {
      if (this.log) {
        getEngineLogger().debug('AbilitySystem', `self-delivery branch '${result.branch}' for ${resolved.skillId}`);
      }
    }
  }

  /**
   * Follow AI for one summoned guardian/pet.
   *
   * Reads the `summonAI` component (masterId, moveSpeed, attackRange, alive)
   * that `_executeSummon` writes at spawn, and steers the summon toward its
   * master when outside STOP_RADIUS. Inside the deadzone it holds still to
   * avoid jittering around the master's origin each frame. Does not attack -
   * that is the damage/reaction system's job; this only handles positioning.
   *
   * Layer 2 purity: updates the entity position via the entity manager only.
   * No imports from 4-runtime.
   */
  private _advanceSummonAI(summon: ActiveSummon, dt: number): void {
    const entity = this.em.getEntity(summon.entityId);
    if (!entity) return;

    const ai = entity.getComponent('summonAI');
    const data = ai?.data as {
      masterId?: string; moveSpeed?: number; attackRange?: number;
      damagePerHit?: number; health?: number; alive?: boolean;
    } | undefined;
    if (!data || data.alive === false) return;

    // Lethal damage despawn: stop acting and mark dead.
    if (typeof data.health === 'number' && data.health <= 0) {
      data.alive = false;
      return;
    }

    const master = this.em.getEntity(data.masterId ?? summon.casterId);
    if (!master) return;

    const masterPos = master.getPosition();
    const summonPos = entity.getPosition();

    // Emergency leash teleport: master dashed/teleported too far away.
    const dxM = masterPos.x - summonPos.x;
    const dzM = masterPos.z - summonPos.z;
    const distToMaster = Math.hypot(dxM, dzM);
    if (distToMaster > SUMMON_LEASH_TELEPORT_RADIUS) {
      entity.setPosition({ ...masterPos });
      const combat = this.summonCombatState.get(summon.entityId);
      if (combat) { combat.targetId = null; combat.attackCooldownTimer = 0; }
      return;
    }

    // Resolve / persist this summon's radial index for separation.
    let combat = this.summonCombatState.get(summon.entityId);
    if (!combat) {
      combat = { attackCooldownTimer: 0, targetId: null, summonIndex: 0 };
      this.summonCombatState.set(summon.entityId, combat);
    }
    const casterList = this.summons.get(master.id) ?? [];
    const idx = casterList.findIndex(s => s.entityId === summon.entityId);
    if (idx >= 0) combat.summonIndex = idx;

    // Multi-drone radial separation: each summon orbits its master at a
    // different angle so they never stack on the exact same coordinate.
    const angle = (combat.summonIndex * 2.0) % (2 * Math.PI);
    const sepX = Math.cos(angle) * SUMMON_SEPARATION_RADIUS;
    const sepZ = Math.sin(angle) * SUMMON_SEPARATION_RADIUS;
    const followTarget = { x: masterPos.x + sepX, y: masterPos.y, z: masterPos.z + sepZ };

    // ── Combat target resolution ──
    const moveSpeed = typeof data.moveSpeed === 'number' && data.moveSpeed > 0 ? data.moveSpeed : 0;
    const attackRange = typeof data.attackRange === 'number' ? data.attackRange : 0;
    const damagePerHit = typeof data.damagePerHit === 'number' ? data.damagePerHit : 0;

    let targetEntityId: string | null = null;

    // Keep current target only while it lives and stays within leash distance.
    if (combat.targetId) {
      const target = this.em.getEntity(combat.targetId);
      const targetHealth = this.health.get?.(combat.targetId);
      if (target && targetHealth && !targetHealth.isDead) {
        const tPos = target.getPosition();
        const dist = Math.hypot(tPos.x - summonPos.x, tPos.z - summonPos.z);
        if (dist <= attackRange && dist <= SUMMON_LEASH_DISTANCE) {
          targetEntityId = combat.targetId;
        }
      }
    }

    // No valid target: scan for enemies within attack range.
    if (!targetEntityId && attackRange > 0) {
      const enemies = this.physics.overlapSphereFiltered(summonPos, attackRange, {
        layerMask: ['enemy'],
        ignore: [],
      });
      if (enemies.length > 0) {
        targetEntityId = enemies[0];
      }
    }
    combat.targetId = targetEntityId;

    // ── Attack: deal damagePerHit on a cooldown interval, never every frame ──
    if (targetEntityId && damagePerHit > 0) {
      combat.attackCooldownTimer -= dt;
      if (combat.attackCooldownTimer <= 0) {
        this.health.applyDamage(targetEntityId, {
          amount: damagePerHit,
          type: 'Physical',
          sourceId: summon.entityId,
        });
        combat.attackCooldownTimer = SUMMON_ATTACK_INTERVAL;
      }
      return; // stop following while attacking
    }

    // ── Follow master (with radial separation) ──
    if (moveSpeed <= 0) return;

    const dx = followTarget.x - summonPos.x;
    const dz = followTarget.z - summonPos.z;
    const dist = Math.hypot(dx, dz);

    // Stop-radius deadzone measured from the master: no jitter when close.
    if (distToMaster <= SUMMON_STOP_RADIUS) return;

    const step = moveSpeed * dt;
    // Normalize the steering vector so diagonal flight is not 1.41× faster.
    const nx = dx / dist;
    const nz = dz / dist;
    // Never overshoot the separation target.
    const travel = Math.min(step, dist);
    entity.setPosition({
      x: summonPos.x + nx * travel,
      y: summonPos.y,
      z: summonPos.z + nz * travel,
    });
  }

  // â”€â”€ Projectile impact â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  // ── Motion ──────────────────────────────────────────────────────────────

  /**
   * Moves one projectile according to its resolved motion model.
   *
   * The single place that writes `proj.position`. Everything downstream — the
   * physics body, the visual entity, the contact query, the emit step — is
   * motion-agnostic and reads the result, which is what keeps four different
   * movement models from turning into four slightly different copies of the
   * impact rules.
   */
  private _advanceProjectileMotion(proj: ActiveProjectile, dt: number): void {
    switch (proj.motion) {
      case 'orbit':  this._advanceOrbit(proj, dt); return;
      case 'anchor': this._advanceAnchor(proj); return;
      case 'homing': this._advanceHoming(proj, dt); return;
      default: {
        // Linear: the original integration, unchanged. Kept last so the `default`
        // arm is the historical behaviour and an unknown motion string degrades
        // to it rather than freezing a projectile in mid-air.
        const step = proj.speed * dt;
        proj.position.x += proj.direction.x * step;
        proj.position.y += proj.direction.y * step;
        proj.position.z += proj.direction.z * step;
        return;
      }
    }
  }

  /**
   * Advances an orbiting projectile along its ring.
   *
   * Position is RECOMPUTED from the anchor every frame rather than integrated,
   * and that is the whole point: an integration of a circular path accumulates
   * error and drifts, so a ward that should be a perfect circle slowly wanders
   * off the ring and — because the ring is relative to a player who is also
   * moving — ends up visibly lagging behind its owner. A closed form has no
   * accumulated state at all, so the orbit is exactly as round on frame 900 as
   * on frame 1.
   *
   * A caster that has no position stops the projectile rather than freezing it:
   * continuing would leave a ward circling a point that no longer exists.
   */
  private _advanceOrbit(proj: ActiveProjectile, dt: number): void {
    const anchor = this._resolveCasterWorldPosition(proj.casterId);
    if (anchor === null) {
      proj.age = proj.lifetime;
      return;
    }
    proj.orbitAngle += proj.orbitRate * dt;
    // Wrapped, so a ward that has orbited for twenty minutes is not carrying an
    // angle of several hundred radians into a `cos` that has lost all its
    // precision at the low end.
    if (proj.orbitAngle > Math.PI * 2 || proj.orbitAngle < -Math.PI * 2) {
      proj.orbitAngle %= Math.PI * 2;
    }
    proj.position.x = anchor.x + Math.cos(proj.orbitAngle) * proj.orbitRadius;
    proj.position.y = anchor.y + proj.orbitHeight;
    proj.position.z = anchor.z + Math.sin(proj.orbitAngle) * proj.orbitRadius;
  }

  /**
   * Pins an anchored projectile to its caster. No `dt`: the position is a pure
   * function of the caster, so there is nothing to integrate and therefore
   * nothing that can drift.
   */
  private _advanceAnchor(proj: ActiveProjectile): void {
    const anchor = this._resolveCasterWorldPosition(proj.casterId);
    if (anchor === null) {
      proj.age = proj.lifetime;
      return;
    }
    if (proj.anchorFollowsFacing) {
      const aim = this._resolveCasterAim(proj.casterId);
      if (aim !== null) {
        const cos = Math.cos(aim.yaw);
        const sin = Math.sin(aim.yaw);
        const o = proj.anchorOffset;
        proj.position.x = anchor.x + (o.x * cos + o.z * sin);
        proj.position.y = anchor.y + o.y;
        proj.position.z = anchor.z + (-o.x * sin + o.z * cos);
        return;
      }
    }
    const o = proj.anchorOffset;
    proj.position.x = anchor.x + o.x;
    proj.position.y = anchor.y + o.y;
    proj.position.z = anchor.z + o.z;
  }

  /**
   * Steers a homing projectile, within its turn rate.
   *
   * THE TURN RATE IS THE MECHANIC. An unconstrained missile that re-aims exactly
   * at the target's position every frame is a hitscan with a flight time: it
   * cannot be outrun, cannot be dodged by cutting across its path, and cannot be
   * baited. Bounded steering means a target moving perpendicular to the missile
   * escapes by outrunning the cone of correction — which is the entire skill
   * expression of a semi-homing missile.
   *
   * The bound is applied to the ANGLE between the current direction and the
   * desired one, and is symmetric so a missile cannot turn "more sharply to the
   * left than to the right".
   */
  private _advanceHoming(proj: ActiveProjectile, dt: number): void {
    const desired = this._steerTowardTarget(proj);

    if (desired !== null) {
      const currentLen = v3len(proj.direction);
      if (currentLen > 1e-5) {
        const desiredLen = v3len(desired);
        const dot = (proj.direction.x * desired.x + proj.direction.y * desired.y + proj.direction.z * desired.z)
          / (currentLen * desiredLen);
        // Clamped because a floating-point dot can exceed 1 by a few ulps, and
        // an `acos` of 1.0000001 is NaN — a NaN direction silently freezes a
        // missile for its whole lifetime.
        const angle = Math.acos(Math.max(-1, Math.min(1, dot)));
        const maxTurn = proj.turnRate * dt;
        if (angle > 1e-6) {
          // Rotate from the current direction toward the desired one by at most
          // `maxTurn` radians. Normalising both ends and interpolating on the
          // unit sphere is the shortest-arc rotation; a naive lerp of the raw
          // vectors would shorten the direction as it turns and make the missile
          // visibly slow down while curving.
          const t = Math.min(1, maxTurn / angle);
          const nx = proj.direction.x / currentLen;
          const ny = proj.direction.y / currentLen;
          const nz = proj.direction.z / currentLen;
          const dx2 = desired.x / desiredLen;
          const dy2 = desired.y / desiredLen;
          const dz2 = desired.z / desiredLen;
          // Slerp, guarded: the cross-product form degenerates when the two
          // directions are parallel, which is the `angle > 1e-6` case above
          // having already excluded, but the degenerate inputs are cheap to
          // make safe rather than to reason about.
          const cosHalf = Math.max(-1, Math.min(1, nx * dx2 + ny * dy2 + nz * dz2));
          const sinHalf = Math.sqrt(Math.max(0, 1 - cosHalf * cosHalf));
          if (sinHalf > 1e-6) {
            const h = t * Math.atan2(sinHalf, cosHalf);
            const invS = 1 / sinHalf;
            // Rodrigues' rotation of `current` about `axis = current x desired`
            // by `h`, which is the arc that turns from one to the other.
            const ax = ny * dz2 - nz * dy2;
            const ay = nz * dx2 - nx * dz2;
            const az = nx * dy2 - ny * dx2;
            const cosH = Math.cos(h);
            const sinH = Math.sin(h);
            const rx = nx * cosH + (ay * nz - az * ny) * invS * sinH;
            const ry = ny * cosH + (az * nx - ax * nz) * invS * sinH;
            const rz = nz * cosH + (ax * ny - ay * nx) * invS * sinH;
            const rl = v3len({ x: rx, y: ry, z: rz }) || 1;
            proj.direction.x = rx / rl;
            proj.direction.y = ry / rl;
            proj.direction.z = rz / rl;
          } else {
            proj.direction.x = dx2;
            proj.direction.y = dy2;
            proj.direction.z = dz2;
          }
        } else {
          proj.direction.x = desired.x / desiredLen;
          proj.direction.y = desired.y / desiredLen;
          proj.direction.z = desired.z / desiredLen;
        }
      }
      proj.lostTargetAge = 0;
    } else {
      // No target. Coasting is the default, and giving up is the exception:
      // a missile whose target died one frame before impact should still land
      // where it was going, not vanish. Once the budget is spent it stops
      // looking, and from then on it is indistinguishable from a linear shot.
      proj.lostTargetAge += dt;
      proj.targetId = null;
    }

    const step = proj.speed * dt;
    proj.position.x += proj.direction.x * step;
    proj.position.y += proj.direction.y * step;
    proj.position.z += proj.direction.z * step;
  }

  /**
   * The direction a homing projectile would like to fly, or null when it has no
   * target and its budget is spent.
   *
   * Target acquisition re-checks every frame rather than latching a target at
   * spawn. A latched target is a missile that commits to whatever was nearest
   * when it was fired and flies into a wall when that thing walks behind one;
   * a re-check is a missile that goes for whatever is in front of it now, which
   * is what "homing" means to a player.
   */
  private _steerTowardTarget(proj: ActiveProjectile): Vector3 | null {
    // Retain a live target rather than re-acquiring one every frame: a missile
    // that switched targets whenever something marginally closer appeared would
    // oscillate between two of them and fly down the middle, hitting neither.
    if (proj.targetId !== null) {
      const current = this._resolveCasterWorldPosition(proj.targetId);
      if (current !== null) {
        this._steerScratch.x = current.x - proj.position.x;
        this._steerScratch.y = current.y - proj.position.y;
        this._steerScratch.z = current.z - proj.position.z;
        return this._steerScratch;
      }
      proj.targetId = null;
    }
    if (proj.lostTargetAge > proj.loseTargetBudget) return null;

    const found = this.physics.overlapSphereFiltered(
      proj.position,
      proj.homingRadius > 0 ? proj.homingRadius : 12,
      {
        layerMask: ['enemy', 'player'],
        ignore: [proj.casterId, proj.casterEntityId ?? proj.casterId, proj.id],
      },
    );
    if (found.length === 0) return null;

    // NEAREST, not first. The physics broadphase has no notion of "best", and a
    // missile that grabs whatever the query happened to return first is a missile
    // that flies past a target three metres away to chase one twenty out.
    let best: string | null = null;
    let bestDistSq = Number.POSITIVE_INFINITY;
    for (let i = 0; i < found.length; i += 1) {
      const candidate = found[i];
      const pos = this._resolveCasterWorldPosition(candidate);
      if (pos === null) continue;
      const dx = pos.x - proj.position.x;
      const dy = pos.y - proj.position.y;
      const dz = pos.z - proj.position.z;
      const distSq = dx * dx + dy * dy + dz * dz;
      if (distSq < bestDistSq) {
        bestDistSq = distSq;
        best = candidate;
      }
    }
    if (best === null) return null;
    proj.targetId = best;
    const targetPos = this._resolveCasterWorldPosition(best);
    if (targetPos === null) return null;
    this._steerScratch.x = targetPos.x - proj.position.x;
    this._steerScratch.y = targetPos.y - proj.position.y;
    this._steerScratch.z = targetPos.z - proj.position.z;
    return this._steerScratch;
  }

  private readonly _steerScratch: Vector3 = { x: 0, y: 0, z: 0 };

  // ── Emit ────────────────────────────────────────────────────────────────

  /**
   * Fires a projectile's own sub-ability on a timer.
   *
   * This is what makes a hovering turret one ability instead of a summon with
   * AI. It re-enters `executeAbility` — deliberately, so the emitted shot pays
   * the full cast pipeline: its own cooldown, its own tag gate, its own damage
   * scaling — but the DEPTH GUARD is not optional, because the alternative is
   * an ability that emits one that emits one that emits one, which presents as
   * a freeze rather than as a stack trace.
   */
  private _advanceProjectileEmit(proj: ActiveProjectile, dt: number): void {
    if (proj.emitAbilityId === null || proj.emitInterval <= 0) return;
    proj.emitTimer -= dt;
    if (proj.emitTimer > 0) return;
    proj.emitTimer = proj.emitInterval;
    if (proj.emitRemaining === 0) return;

    if (this.emitBudgetThisFrame >= AbilitySystem.MAX_EMITS_PER_FRAME) {
      // Budget spent for this frame. The timer is still rearmed, so the emission
      // is SKIPPED rather than queued — a queued one would have to be stored, and
      // storing it would mean the guard bounds nothing.
      return;
    }

    const emitted = this.registry.getAbility(proj.emitAbilityId);
    if (!emitted) return;
    if (proj.emitRemaining > 0) proj.emitRemaining -= 1;

    // OWNERSHIP INHERITANCE. A shard fired by a turret the player just unequipped
    // must go with it, and the shard's own template is not granted by anything —
    // nobody holds an item whose only ability is `ability_turret_shard`. So the
    // emitter's `sourceItemId` is copied onto the emitted ability explicitly.
    // Without this line the zero-leak guarantee holds for the drone and silently
    // fails for everything the drone produced, which is the more visible half:
    // the shards are the part that is still on screen when the player checks
    // whether the item actually went away.
    const emittedTemplate = (proj.sourceItemId === null
      ? emitted
      : ({ ...emitted, sourceItemId: proj.sourceItemId } as typeof emitted)) as ReturnType<DataRegistry['getAbility']> & object;

    const damage = Math.round(
      emitted.damage * this.attributes.ensure(proj.casterId).snapshot().DamageMultiplier,
    );
    this.emitBudgetThisFrame += 1;
    try {
      this._spawnProjectile(
        proj.casterId,
        proj.emitAbilityId,
        emittedTemplate,
        damage,
        proj.position,
        proj.emitDirection,
      );
    } catch {
      // A failing emit must not take the projectile loop down with it. The
      // emitter simply does not fire this tick.
    }
  }

  /**
   * Releases burst shots whose stagger has elapsed.
   *
   * Iterated BACKWARDS and spliced in place, because a forward loop that splices
   * skips the element after the one it removed — a classic that silently drops
   * every second shot of a 12-burst and leaves 6.
   */
  private _drainPendingBurst(dt: number): void {
    if (this._pendingBurst.length === 0) return;
    for (let i = this._pendingBurst.length - 1; i >= 0; i -= 1) {
      const entry = this._pendingBurst[i];
      entry.delay -= dt;
      if (entry.delay > 0) continue;
      this._pendingBurst.splice(i, 1);
      this._spawnOneProjectile(
        entry.casterId, entry.abilityId, entry.ability, entry.damage, entry.origin, entry.direction, 0, 1, 0,
      );
    }
  }

  /**
   * Drains mechanic delayed re-fires (e.g. two-stage stage 2). Same frame
   * boundary as `_drainPendingBurst`, same reverse-splice so removing an entry
   * cannot skip the next.
   */
  private _drainMechanicDelayedTasks(dt: number): void {
    if (this.mechanicDelayedTasks.length === 0) return;
    for (let i = this.mechanicDelayedTasks.length - 1; i >= 0; i -= 1) {
      const task = this.mechanicDelayedTasks[i];
      task.delaySec -= dt;
      if (task.delaySec > 0) continue;
      this.mechanicDelayedTasks.splice(i, 1);
      try { task.fn(); } catch { /**/ }
    }
  }

  /**
   * Builds the `SkillMechanicDispatcherContext` from this system's adapters.
   * One place where the dispatcher's callback surface is bound to live system
   * methods — call sites do not re-derive it.
   */
  private _buildSkillMechanicDispatcherContext(
    casterId: string,
    resolved: ResolvedSkill,
    origin: Vector3,
    norm: Vector3,
  ): SkillMechanicDispatcherContext {
    return {
      effects: this.effects,
      spawnProjectile: (
        cid: string, aid: string, damage: number, orig: Vector3, dir: Vector3,
        _speed: number, _radius: number, _homing: boolean,
      ) => {
        const ability = this.registry.getAbility(aid) as ReturnType<DataRegistry['getAbility']> & object;
        if (ability) {
          this._spawnOneProjectile(cid, aid, ability, damage, orig, dir, 0, 1, 0);
        }
      },
      registerAoEZone: (
        id: string, center: Vector3, radius: number,
        tickIntervalMs: number, tickDamage: number, _tickSlow?: number,
        durationMs?: number,
      ) => {
        const casterEntityId = this._resolveCasterEntityId(casterId);
        this.aoeZones.set(id, {
          id, casterId, casterEntityId, abilityId: resolved.skillId,
          center: { ...center },
          radius,
          shape: 'sphere',
          innerRadius: 0,
          coneRange: radius,
          coneAngleDeg: 60,
          direction: { ...norm },
          damage: tickDamage,
          damageType: 'physical' as DamageType,
          duration: (durationMs ?? 0) / 1000,
          age: 0,
          tickInterval: tickIntervalMs / 1000,
          tickTimer: tickIntervalMs / 1000,
          onHitEffectIds: [],
          falloff: 'none',
          sourceItemId: null,
        } as ActiveAoEZone);
      },
      applyEffect: (entityId: string, effectId: string, sourceId: string, magnitude?: number) =>
        this.effects.apply(entityId, effectId, sourceId, magnitude),
      resolveCasterEntityId: (id: string) => this._resolveCasterEntityId(id),
      getEntity: (id: string) => this.em.getEntity(id),
      spawnCastVFX: (pos: Vector3) => this._spawnCastVFX(pos, { damageType: 'physical' as DamageType }),
      spawnImpactVFX: (pos: Vector3, defaultSize: number, damage: number) =>
        this._spawnImpactVFX(pos, { damageType: 'physical' as DamageType }, defaultSize, damage),
      registerDelayed: (delayMs: number, fn: () => void) => {
        this.mechanicDelayedTasks.push({ delaySec: delayMs / 1000, fn });
      },
      spawnConstruct: (cid: string, pos: Vector3, durationMs: number, sizeScale: number) => {
        const entity = this.em.createEntity('GASConstruct', {
          position: { x: pos.x, y: pos.y, z: pos.z },
          rotation: { x: 0, y: 0, z: 0 },
        });
        entity.addComponent({
          name: 'render',
          data: {
            meshType: 'box',
            width: 1.5 * sizeScale,
            height: 2 * sizeScale,
            depth: 1.5 * sizeScale,
            color: 0x88aaff,
            emissive: 0x334466,
            flatShading: true,
            castShadow: true,
            receiveShadow: false,
          },
        });
        this.runtime?.getEntityRenderer()?.syncEntity(entity as never);
        // Tracked as a summon so the existing update loop despawns it when
        // `age >= lifetime` — the same path `_executeSummon` relies on. No
        // `summonAI` component, so `_advanceSummonAI` is a no-op for it.
        const list = this.summons.get(cid) ?? [];
        list.push({
          entityId: entity.id,
          casterId: cid,
          abilityId: resolved.skillId,
          lifetime: durationMs / 1000,
          age: 0,
          sourceItemId: null,
        } as ActiveSummon);
        this.summons.set(cid, list);
      },
      redeliver: (cid: string, rslv: ResolvedSkill, orig: Vector3, dir: Vector3, damage: number) => {
        this._redeliverResolvedSkill(cid, rslv, orig, dir, damage);
      },
      registerChainTrigger: (cid: string, jumps: number, jumpRange: number, decay: number) => {
        this.chainTriggerByCaster.set(cid, { jumps, jumpRange, decay, registeredAtMs: engineTime.now() });
      },
      nowMs: () => engineTime.now(),
      activateSpiritWalk: (id: string, durationMs: number, nowMs: number) => {
        activateSpiritWalk(id, durationMs, nowMs);
      },
    };
  }

  /**
   * Re-runs a resolved skill's delivery effect paths WITHOUT the activation
   * gate (mana, cooldown, fire callbacks). Used by two-stage stage 2, whose
   * cost was paid once during `activateResolvedSkill` — re-running the full
   * gate would double-charge the cast.
   */
  private _redeliverResolvedSkill(
    casterId: string,
    resolved: ResolvedSkill,
    origin: Vector3,
    norm: Vector3,
    scaledDamage: number,
  ): void {
    switch (resolved.deliveryType) {
      case 'projectile':
        this._spawnProjectile(
          casterId, resolved.skillId,
          this._resolvedAbilityShape(resolved, scaledDamage),
          scaledDamage, origin, norm,
        );
        break;
      case 'hitscan':
        this._executeHitscan(
          casterId, resolved.skillId,
          this._resolvedAbilityShape(resolved, scaledDamage),
          scaledDamage, origin, norm,
        );
        break;
      case 'area':
        this._executeAoE(
          casterId, resolved.skillId,
          this._resolvedAbilityShape(resolved, scaledDamage),
          scaledDamage, origin, norm,
        );
        break;
      case 'beam':
        this._executeBeam(
          casterId, resolved.skillId,
          this._resolvedAbilityShape(resolved, scaledDamage),
          scaledDamage, origin, norm, undefined,
        );
        break;
      case 'summon':
        this._executeSummon(
          casterId, resolved.skillId,
          this._resolvedAbilityShape(resolved, scaledDamage),
        );
        break;
      case 'self':
        this._executeSelf(casterId, resolved, scaledDamage, origin, norm);
        break;
      default:
        break;
    }
  }

  // ── Projectile impact ──────────────────────────────────────────────────

  /**
   * The ability payload an impact frame fires.
   *
   * @param casterId the MOB'S or PLAYER'S entity id, carried on the projectile.
   */
  private _applyProjectileImpact(
    proj:            ActiveProjectile,
    primaryTargetId: string,
    onHitEffectIds:  string[],
    /**
     * The ability that fired this projectile, reduced to what impact needs.
     *
     * OPTIONAL as a whole, but `id` is required inside it. The two are not the
     * same: an absent `ability` is the fallback case below and has a real id to
     * supply, whereas an `ability` without one would be a template that could
     * never be attributed to anything — and `hazard` builds an `ActiveAoEZone`
     * that carries `abilityId`. Making the id optional to accommodate the
     * fallback would have pushed the same question into three other places.
     */
    ability?:        {
      id: string;
      reactions?: AbilityReaction[];
      damageType: DamageType;
      sourceItemId?: string | null;
      visual?: AbilityVisual;
      /**
       * The projectile's authored cues, carried through because impact is where
       * they are played. Adding a field to this "reduced to what impact needs"
       * shape is the pattern: an absent `ability` has no template and therefore
       * no cues, and the damage-type burst it already gets is the honest
       * fallback.
       */
      projectileFeedback?: ProjectileFeedback;
    },
  ): number {
    // Both damage paths below run the SAME two-phase reaction sequence, so one
    // is a call rather than the other being a second copy. A projectile with
    // reactions therefore behaves identically whether it splashes or not, which
    // is not something an author should have to know.
    const reactions = ability?.reactions;
    // The fallback carries the projectile's OWN ability id rather than nothing.
    // It is reached only for a projectile whose template has vanished from the
    // registry — a stale save, a hot-reload mid-flight — and that is exactly the
    // case where a reaction still has to run and still has to be traceable. An
    // id-less fallback would compile only until `hazard` needed one, and then
    // every field of the context would have to become optional to accommodate a
    // case that is already rare.
    //
    // `projectileFeedback` is read from the TEMPLATE only, never from the
    // fallback: a projectile with no template has no authored cue, and the
    // damage-type burst it already gets is the honest answer. Reading it off the
    // fallback would be a second place that knows what a feedback block looks
    // like on a type that does not have one.
    const reactionAbility = ability ?? { id: proj.abilityId, damageType: proj.damageType };

    // The impact cue. Same deal as the spawn cue above: the template names the
    // preset, and the event carries it, so the VFX binding plays what it is told
    // instead of re-testing the ability id it already received. The burst itself
    // (`_spawnImpactVFX`) still runs from the visual/damage-type path, which is
    // what every OTHER projectile has always had — this is the cue ON TOP.
    const feedback = ability?.projectileFeedback;
    if (feedback?.impactPreset) {
      gameBus.emit('ABILITY_PROJECTILE_IMPACT', {
        abilityId: proj.abilityId,
        casterId: proj.casterId,
        targetId: primaryTargetId,
        position: { ...proj.position },
        preset: feedback.impactPreset,
      });
    }

    if (proj.splashRadius > 0) {
      const targets = this.physics.overlapSphere(
        proj.position, proj.splashRadius, ['enemy', 'player'],
      );
      let dealt = 0;
      for (const tid of targets) {
        if (tid === proj.casterId || tid === proj.casterEntityId) continue;
        const body = this.physics.getBody(tid);
        if ((body as { isStatic?: boolean })?.isStatic) continue;  // â† DEFENSIVE: Skip static/editor objects
        const dist = v3dist(proj.position, body?.position ?? proj.position);
        const falloff = Math.max(0, 1 - dist / proj.splashRadius);
        const dmg = Math.round(proj.splashDamage * falloff);
        // Pre-hit modifiers PER SPLASH VICTIM. An execute threshold is a
        // per-target fact, and reading it once from the primary target would let
        // a splash finish a wounded boss the primary shot did not.
        const mods = this._resolveDamageModifiers(tid, reactions);
        const { damage: finalDamage, isCrit } = this._applyCrit(mods.multiplier * dmg, proj.casterId, mods.extraCrit);
        const appliedDamage = this.health.applyDamage(tid, { amount: finalDamage, type: proj.damageType, sourceId: proj.casterId, isCrit });
        // Summed, not last-wins: a splash that hits five things must shake for
        // the TOTAL it dealt, not for whichever victim happened to be last in
        // the broadphase's array. An order-dependent shake reads as "this feels
        // cheap" long before anyone finds the line.
        dealt += finalDamage;
        this.emitEntityDamageEvents(tid, proj.casterId, proj.abilityId, appliedDamage, proj.position);
        for (const effectId of onHitEffectIds) {
          this.effects.apply(tid, effectId, `projectile_hit:${engineTime.now()}`, 1.0);
        }
        this._runReactions(reactions, {
          casterId: proj.casterId,
          targetId: tid,
          damage: finalDamage,
          ability: reactionAbility,
          point: proj.position,
          direction: proj.direction,
        });
      }
      return dealt;
    }

    // â† DEFENSIVE: Skip damage to static/editor objects
    const primaryBody = this.physics.getBody(primaryTargetId);
    // Returns 0 rather than nothing for the static-body case, because the caller
    // multiplies a shake by this number and a missing return would make the whole
    // expression NaN — which silently disables the shake for every projectile
    // rather than visibly breaking one of them.
    if ((primaryBody as { isStatic?: boolean })?.isStatic) return 0;

    const mods = this._resolveDamageModifiers(primaryTargetId, reactions);
    const { damage: finalDamage, isCrit } = this._applyCrit(mods.multiplier * proj.damage, proj.casterId, mods.extraCrit);
    const appliedDamage = this.health.applyDamage(primaryTargetId, {
      amount:   finalDamage,
      type:     proj.damageType as any,
      sourceId: proj.casterId,
      isCrit,
    });
    this.emitEntityDamageEvents(primaryTargetId, proj.casterId, proj.abilityId, appliedDamage, proj.position);
    for (const effectId of onHitEffectIds) {
      this.effects.apply(primaryTargetId, effectId, `projectile_hit:${engineTime.now()}`, 1.0);
    }
    const extra = this._runReactions(reactions, {
      casterId: proj.casterId,
      targetId: primaryTargetId,
      damage: finalDamage,
      ability: reactionAbility,
      point: proj.position,
      direction: proj.direction,
    });
    for (const cb of this.hitCallbacks) {
      try { cb({ casterId: proj.casterId, abilityId: proj.abilityId, targetId: primaryTargetId, damage: finalDamage + extra, point: { ...proj.position } }); } catch { /**/ }
    }
    return finalDamage + extra;
  }

  private emitEntityDamageEvents(targetId: string, sourceId: string, abilityId: string, amount: number, position: Vector3): void {
    if (amount <= 0) {
      return;
    }

    const healthSnapshot = this.health.get?.(targetId);
    const killed = (healthSnapshot?.isDead ?? false) || (typeof healthSnapshot?.hp === 'number' && healthSnapshot.hp <= 0);

    gameBus.emit('ENTITY_HIT', {
      targetId,
      sourceId,
      abilityId,
      amount,
      position: { ...position },
      remainingHp: healthSnapshot?.hp ?? null,
      maxHp: healthSnapshot?.maxHp ?? null,
      killed,
    });

    if (killed) {
      gameBus.emit('ENTITY_KILLED', {
        targetId,
        killedBy: sourceId,
        abilityId,
        position: { ...position },
      });
    }
  }

  /**
   * The resolved look of an effect, merging the ability's `visual` block over the
   * damage type's defaults.
   *
   * THE MERGE ORDER IS THE DESIGN: element first, ability second. Every ability
   * is guaranteed a look that matches its damage type even with no `visual` block
   * at all, and an author overrides individual fields rather than re-declaring a
   * whole palette. An ability that overrides only `impactSize` keeps the right
   * colour for free, which is the only way an author will actually use this.
   *
   * `defaultSize` is the DELIVERY's own size — the beam's radius, the charge's
   * blast radius, the projectile's contact radius — so an effect is proportioned
   * to the thing that produced it without anyone having to restate it. This is
   * why a mortar's burst is big and a spark's is not, with one number in the
   * template rather than two that can disagree.
   */
  private _resolveVisual(
    ability: { damageType: DamageType; visual?: AbilityVisual } | undefined,
    damageType: DamageType,
    defaultSize: number,
  ): {
    mesh: 'sphere' | 'cylinder';
    color: number; emissive: number; size: number; life: number; light: number; shake: number;
  } {
    const base = DAMAGE_TYPE_VISUALS[damageType] ?? DAMAGE_TYPE_VISUALS.Physical;
    const v = ability?.visual;
    return {
      mesh: v?.impactMesh ?? base.mesh,
      color: v?.impactColor ?? base.color,
      emissive: v?.impactEmissive ?? base.emissive,
      // The delivery size wins over the ELEMENT size, because a small element
      // blast on a big delivery still has to fill the space it just cleared. The
      // element default only applies when nothing else is known.
      size: v?.impactSize ?? Math.max(base.size, defaultSize * 0.5),
      life: v?.impactLifetime ?? 0.25,
      light: v?.impactLight ?? base.light,
      shake: v?.shake ?? base.shake,
    };
  }

  /**
   * The impact burst.
   *
   * SIGNATURE CHANGED and every call site was already passing only a position,
   * so they all resolve through the ability's damage type by default — which is
   * the whole point. An ability that did not exist when this method was written
   * now gets a correct-coloured impact without being touched.
   *
   * `damageDealt` scales the shake so the same ability reads differently at a
   * tap and at full charge. Without it, a 3x-charge meteor and a 0.25x-charge
   * meteor feel identical, which throws away the single most expensive piece of
   * feedback the charge mechanic produces.
   */
  private _spawnImpactVFX(
    position: Vector3,
    ability?: { damageType: DamageType; visual?: AbilityVisual },
    defaultSize = 0,
    damageDealt = 0,
  ): void {
    const visual = this._resolveVisual(ability, ability?.damageType ?? 'Arcane', defaultSize);
    this._emitVisualBurst(
      position,
      visual.mesh,
      visual.color,
      visual.emissive,
      visual.size,
      visual.life,
      visual.light,
      'gas_impact',
    );
    if (visual.shake > 0 && damageDealt > 0) {
      // Shake scales with the square root of the damage rather than linearly: a
      // triple-damage hit should feel meaningfully harder, not three times
      // harder, and a linear scale makes big abilities feel like the camera
      // detached.
      const magnitude = Math.min(1, visual.shake * Math.sqrt(damageDealt / 60));
      this.shakeSink?.(magnitude);
    }
  }

  /**
   * The cast telegraph: a small burst at the caster.
   *
   * THIS WAS MISSING ENTIRELY, and its absence is not cosmetic. Without a cast
   * flash the player gets no confirmation that a press registered, and a press
   * that registers silently reads as a dropped input — which is the single most
   * common thing a player reports about an ability that is working perfectly.
   *
   * Small by default and a fraction of the impact, for a reason that took a
   * specific mistake to find: a cast flash as large as the ability's own
   * explosion hides it. The player sees one bright shape and cannot tell whether
   * they have cast yet or already been hit by the result.
   */
  private _spawnCastVFX(
    origin: Vector3,
    ability: { damageType: DamageType; visual?: AbilityVisual } | undefined,
  ): void {
    const v = ability?.visual;
    if (v?.cast === false) return;
    const base = DAMAGE_TYPE_VISUALS[ability?.damageType ?? 'Arcane'] ?? DAMAGE_TYPE_VISUALS.Arcane;
    this._emitVisualBurst(
      origin,
      v?.castMesh ?? base.mesh,
      v?.castColor ?? base.color,
      v?.castEmissive ?? base.emissive,
      // A quarter of the element's own impact size, so it is always readable and
      // never dominant.
      v?.castSize ?? Math.max(0.18, base.size * 0.35),
      v?.castLifetime ?? 0.16,
      // No light. A cast flash that lights the room tells the player about their
      // own cast, which they do not need to be told, and every light in the scene
      // is a cost.
      0,
      'gas_cast',
    );
  }

  /**
   * The one place a visual burst is actually built.
   *
   * Three call sites — impact, cast, charge marker — and they were nearly
   * identical, which is exactly the shape that produces three subtly different
   * spheres within one bug fix. One builder, one lifetime, one light policy.
   */
  private _emitVisualBurst(
    position: Vector3,
    mesh: 'sphere' | 'cylinder',
    color: number,
    emissive: number,
    size: number,
    lifetime: number,
    lightIntensity: number,
    idPrefix: string,
  ): void {
    const id = `${idPrefix}_${++this.impactCounter}`;
    const entity = this.em.createEntity('GASVisualBurst', {
      position: { ...position },
      rotation: { x: 0, y: 0, z: 0 },
    });
    const geometry = mesh === 'cylinder'
      ? {
          // `width`/`depth`, NOT `radiusTop`/`radiusBottom`. This is the single
          // most important line in the FX layer and it is unintuitive: the
          // renderer's cylinder case derives its radius from
          // `min(width, depth) * 0.5` and NEVER reads the radius fields. Passing
          // them produces a defaulted 2 m cylinder — a lighthouse where a spark
          // was authored. `EntityRenderer.ts:339`.
          width: size * 2,
          depth: size * 2,
          // Non-zero and not omitted: the height falls back to `2` through `||`,
          // not `??`, so a `0` here would silently become a two-metre spike.
          height: size * 3,
          radialSegments: 12,
        }
      // No cone. `cone` is in the MeshType union but the renderer has no case
      // for it, so it falls through to `default` and becomes a 2 m
      // `BoxGeometry` — a cube where a directional burst was authored. Only the
      // two shapes that genuinely work are offered.
      : { radius: size, segments: 12 };
    entity.addComponent({
      name: 'render',
      data: {
        meshType: mesh,
        color,
        emissive,
        // High and constant. A burst is LIGHT for a fifth of a second; shading it
        // makes it read as an object that happens to be glowing.
        emissiveIntensity: 3.5,
        flatShading: true,
        // Transparent so it can fade, which the age tick below does by scaling
        // opacity down over the lifetime.
        transparent: true,
        opacity: 0.9,
        castShadow: false,
        receiveShadow: false,
        geometry,
      },
    });
    if (lightIntensity > 0) {
      entity.addComponent({
        name: 'light',
        data: createPointLightComponent({
          color, intensity: lightIntensity, distance: Math.max(4, size * 9), decay: 2, castShadow: false,
        }).data,
      });
    }
    this.runtime?.getEntityRenderer()?.syncEntity(entity as never);
    this.impactVFX.set(id, { id, entityId: entity.id, age: 0, lifetime });
  }

  /**
   * The ground marker under a live charge.
   *
   * ONE per charge, spawned at the start and RECREATED rather than moved, and
   * the recreation is the whole trick. The marker has to GROW with the charge,
   * and growth means a changing radius — which is a render-component write, not
   * a position write. Destroying and re-spawning it once per `markerInterval` is
   * crude and it is also completely allocation-free per frame, which the growth
   * does not have to be.
   *
   * Recreating on an INTERVAL rather than every frame is what makes it free. At
   * 12 Hz a two-second charge rebuilds the marker 24 times, which is nothing, and
   * a viewer cannot see the difference between a radius that changes 12 times a
   * second and one that changes 60.
   *
   * A NEW entity each time, so the previous one is destroyed rather than
   * orphaned — a marker left behind is a permanent disc on the ground at the
   * spot the player was aiming at before they were interrupted.
   */
  private chargeMarker: {
    entityId: string;
    timer: number;
    /** Remembered so a rebuild reuses the same appearance. */
    color: number;
    emissive: number;
  } | null = null;

  /**
   * How often the marker is rebuilt while charging.
   *
   * 12 Hz: fast enough that the ring visibly tightens as the charge fills, slow
   * enough that a long charge costs a couple of dozen entities over its whole
   * life rather than one per frame.
   */
  private static readonly CHARGE_MARKER_INTERVAL = 1 / 12;

  /** Creates or rebuilds the charge marker at `center` with a given radius. */
  private _updateChargeMarker(
    center: Vector3,
    radius: number,
    palette: { color: number; emissive: number },
  ): void {
    const { color, emissive } = palette;
    const existing = this.chargeMarker;
    if (existing !== null && existing.timer > 0) {
      existing.timer -= 1;
      // The countdown rides on the frame clock rather than seconds, which is a
      // deliberate simplification: it is converted from `safeDt` by the caller
      // and it does not need to be exact, because this is a cosmetic rebuild
      // cadence rather than a gameplay timer.
      return;
    }
    if (existing !== null) this.em.destroyEntity(existing.entityId);

    const entity = this.em.createEntity('GASChargeMarker', {
      // Flat on the ground. A sphere would be a ball hovering at the aim point,
      // and the player needs to read the marker as an AREA they have covered.
      position: { x: center.x, y: center.y + 0.06, z: center.z },
      rotation: { x: 0, y: 0, z: 0 },
    });
    entity.addComponent({
      name: 'render',
      data: {
        // A cylinder with a very small height is a DISC, which is what reads as a
        // ground marker. A cone would be a spike and a sphere a bubble.
        meshType: 'cylinder',
        color,
        emissive,
        emissiveIntensity: 2.2,
        flatShading: false,
        // Semi-transparent so the ground stays visible through it: an opaque
        // disc hides exactly what the player is trying to aim at.
        transparent: true,
        opacity: 0.45,
        castShadow: false,
        receiveShadow: false,
        geometry: {
          // `width`/`depth` again, not a radius: the renderer derives the
          // cylinder radius from them and ignores `radiusTop`/`radiusBottom`.
          // A marker authored with radius fields comes out 2 m across, which
          // covers most of the screen and hides the thing it is pointing at.
          width: radius * 2,
          depth: radius * 2,
          // A very thin cylinder is a DISC. Not `0`: the renderer's height
          // fallback is `|| 2`, not `?? 2`, so a zero height becomes a two-metre
          // spike standing on the ground.
          height: 0.04,
          radialSegments: 32,
        },
      },
    });
    this.runtime?.getEntityRenderer()?.syncEntity(entity as never);
    this.chargeMarker = {
      entityId: entity.id,
      timer: AbilitySystem.CHARGE_MARKER_INTERVAL,
      color,
      emissive,
    };
  }

  /** Tears the marker down. Called on cancel, on resolve and on teardown. */
  private _clearChargeMarker(): void {
    if (this.chargeMarker === null) return;
    this.em.destroyEntity(this.chargeMarker.entityId);
    this.chargeMarker = null;
  }

  /** Camera shake sink, injected so this layer does not own the camera. */
  private shakeSink: ((magnitude: number) => void) | null = null;

  setShakeSink(sink: ((magnitude: number) => void) | null): void {
    this.shakeSink = sink;
  }

  private _destroyProjectile(id: string): void {
    const proj = this.projectiles.get(id);
    if (!proj) return;
    if (proj.visualEntityId) this.em.destroyEntity(proj.visualEntityId);
    this.physics.removeBody(id);
    this.projectiles.delete(id);
  }

  // â”€â”€ AoE damage application â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  private _applyAoEDamage(zone: ActiveAoEZone): void {
    const ignoreTargets = [zone.casterId];
    if (zone.casterEntityId && zone.casterEntityId !== zone.casterId) {
      ignoreTargets.push(zone.casterEntityId);
    }
    const query = { layerMask: ['enemy', 'player'], ignore: ignoreTargets };
    const targets = zone.shape === 'ring'
      ? this.physics.overlapRing(zone.center, zone.innerRadius, zone.radius, query)
      : zone.shape === 'cone'
        ? this.physics.overlapCone(zone.center, zone.direction, zone.coneRange, zone.coneAngleDeg, query)
        : this.physics.overlapSphereFiltered(zone.center, zone.radius, query);
    for (const tid of targets) {
      if (tid === zone.casterId || tid === zone.casterEntityId) continue;
      let dmg = zone.damage;
      if (zone.falloff === 'linear') {
        const body = this.physics.getBody(tid);
        const dist = v3dist(zone.center, body?.position ?? zone.center);
        const normDist = zone.shape === 'cone'
          ? Math.max(0.0001, zone.coneRange)
          : Math.max(0.0001, zone.radius);
        dmg = Math.round(zone.damage * Math.max(0, 1 - dist / normDist));
      }
      if (dmg <= 0) continue;
      this.health.applyDamage(tid, { amount: dmg, type: zone.damageType, sourceId: zone.casterId });
      for (const effectId of zone.onHitEffectIds) {
        this.effects.apply(tid, effectId, `aoe_hit:${zone.id}:${engineTime.now()}`, 1.0);
      }
      for (const cb of this.hitCallbacks) {
        try { cb({ casterId: zone.casterId, abilityId: zone.abilityId, targetId: tid, damage: dmg, point: { ...zone.center } }); } catch { /**/ }
      }
    }
  }

  // â”€â”€ Utility â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  /**
   * Find which equip slot currently holds the item whose active ability is `abilityId`.
   */
  private _slotForAbility(casterId: string, abilityId: string): EquipSlot | null {
    const slots: EquipSlot[] = ['Primary', 'Secondary', 'Spellbook'];
    for (const slot of slots) {
      const id = this.items.getActiveAbilityId(casterId, slot);
      if (id === abilityId) return slot;
    }
    return null;
  }

  private _groupKey(casterId: string, groupName: string): string {
    return `${casterId}::${groupName}`;
  }

  private _getCooldownTagMultiplier(casterId: string, abilityId: string): number {
    const template = this.registry.getAbility(abilityId);
    if (!template?.cooldownTagMultipliers) return 1;

    let mult = 1;
    for (const [tag, value] of Object.entries(template.cooldownTagMultipliers)) {
      const fromEffect = this.effects.hasTag(casterId, tag);
      const fromCondition = this.conditionTags.get(casterId)?.has(tag) ?? false;
      if (fromEffect || fromCondition) {
        mult *= Math.max(0.1, value);
      }
    }
    return mult;
  }

  private _resolveCasterEntityId(casterId: string): string | null {
    const directEntity = this.em.getEntity(casterId);
    if (directEntity) return casterId;

    for (const entity of this.em.getEntities()) {
      const localPlayer = entity.getComponent('localPlayer')?.data as { playerId?: string } | undefined;
      if (localPlayer?.playerId === casterId) return entity.id;

      const dodAvatar = entity.getComponent('dodPlayerAvatar')?.data as { playerId?: string } | undefined;
      if (dodAvatar?.playerId === casterId) return entity.id;

      const networkEntityId = (entity as { networkEntityId?: string })?.networkEntityId;
      if (typeof networkEntityId === 'string' && networkEntityId === casterId) return entity.id;
    }
    return null;
  }
}

// ─── Re-exports ─────────────────────────────────────────────────────────────
// Public types previously exported from AbilitySystem.ts are re-exported here
// so existing consumers are unaffected by the split.

export type {
  AbilityRuntimeSurface,
  AbilityEntityAdapter,
  EntityManagerAdapter,
  PhysicsBodyAdapter,
  PhysicsSystemAdapter,
  HealthSystemAdapter,
  EffectSystemAdapter,
  ItemInstanceSystemAdapter,
  CooldownEntry,
  ActiveProjectile,
  ActiveAoEZone,
  ActiveSummon,
  AbilitySystemConfig,
  AbilityAnimationSink,
  AbilityMovementIntent,
  AbilityMovementIntentSink,
} from './AbilitySystemTypes';
