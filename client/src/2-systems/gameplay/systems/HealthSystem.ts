/**
 * HealthSystem
 * Component-based health, damage, and death management.
 * Works identically for Player, Enemy, and any damageable Entity.
 * Syncs health values to StateManager for multiplayer consistency.
 *
 * Usage:
 *   import { HealthSystem } from './systems/HealthSystem';
 *
 *   const health = new HealthSystem(stateManager);
 *   health.register('player_01', { maxHp: 100, armor: 0.2 });
 *   health.applyDamage('player_01', { amount: 30, type: 'bullet', sourceId: 'enemy_02' });
 *   health.onDeath((evt) => { ... });
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import {
  emptyPhysicalArmor,
  physicalTotal,
  resolvePhysicalDamage,
  scalePhysicalSplit,
  type PhysicalArmorProfile,
  type PhysicalDamageSplit,
} from '@engine/1-kernel/gameplay/PhysicalDamage';
import { resolveHitLocationEffect, type HitLocation } from '@engine/1-kernel/combat/HitLocationEffects';

interface HealthStateStoreAdapter {
  set(path: string, value: unknown): void;
}

/**
 * Notified once per damage application that actually dealt something.
 *
 * WHY THIS EXISTS
 * ---------------
 * The combat-feel layer (camera shake, hitstop, audio ducking) had no feedback
 * at all when the player shot an enemy. The reason is that its only mount point
 * was `AbilitySystem.setShakeSink`, which is called from `_spawnImpactVFX` — a
 * GAS ability path. A plain weapon hit goes through `WeaponSystem` → this method
 * and never touches that code, so the most common kind of hit in the game was
 * the one kind with no impact feedback.
 *
 * `applyDamage` is the right chokepoint because all three damage paths funnel
 * through it: the GAS ability system, the ECS weapon system, and the
 * server-authoritative multiplayer hitscan path. One hook covers every source,
 * which is what a shake should react to, and it means a new weapon or ability
 * gets feedback for free instead of needing to remember to fire an event.
 *
 * A SINK and not a hard dependency: with nothing bound, `applyDamage` behaves
 * exactly as before. Health is a low-level system and should not have to know
 * that cameras exist.
 */
export type HealthImpactSink = (
  targetId: string,
  sourceId: string | undefined,
  effectiveDamage: number,
  isKill: boolean,
  isCrit: boolean,
) => void;

// ─── Types ────────────────────────────────────────────────────────────────────

export type DamageType = 'bullet' | 'explosion' | 'melee' | 'fire' | 'poison' | 'fall' | 'generic';

export interface HealthConfig {
  /** Maximum (and initial) hit points. Default 100. */
  maxHp?: number;
  /** Flat damage reduction applied before hp loss (0..1). Default 0. */
  armor?: number;
  /** Whether the entity can be revived after death. Default false. */
  revivable?: boolean;
  /** Invulnerability window in seconds after being hit. Default 0. */
  invulnerabilityDuration?: number;
  /** HP regeneration per second when not recently damaged. Default 0. */
  regenRate?: number;
  /** Seconds of no-damage before regen begins.  Default 5. */
  regenDelay?: number;
  /** Starting shield amount. Default 0. */
  shield?: number;
  /**
   * CDDA-style per-class physical protection.
   *
   * When a hit carries a `physical` split, THIS is the authority for mitigation
   * and the scalar `armor` fraction is ignored for that hit. Hits without a split
   * keep using `armor`, so the two paths coexist during migration instead of one
   * silently shadowing the other.
   */
  physicalArmor?: PhysicalArmorProfile;
  /** Max shield capacity. Default 0 (disabled). */
  maxShield?: number;
  /** Shield regeneration per second. Default 0. */
  shieldRegenRate?: number;
  /** Seconds before shield regen starts after damage. Default 5. */
  shieldRegenDelay?: number;
}

export interface HealthComponent {
  entityId: string;
  hp: number;
  maxHp: number;
  armor: number;
  revivable: boolean;
  isAlive: boolean;
  isDead: boolean;
  /** Tracks invulnerability window, in seconds. */
  invulnerabilityTimer: number;
  invulnerabilityDuration: number;
  regenRate: number;
  regenDelay: number;
  /** Seconds since last damage. When > regenDelay, regen starts. */
  timeSinceLastDamage: number;
  /** Absorb layer — damage drains shield before HP. */
  shield: number;
  /** Per-class flat + percent physical absorption. See `HealthConfig.physicalArmor`. */
  physicalArmor: PhysicalArmorProfile;
  /** Maximum shield capacity (0 = no shield feature). */
  maxShield: number;
  /** Regen rate for shield per second (0 = no regen). */
  shieldRegenRate: number;
  /** Seconds of no-damage before shield regen begins. */
  shieldRegenDelay: number;
}

export interface DamageEvent {
  targetId: string;
  sourceId?: string;
  amount: number;
  /** Effective damage after armor reduction. */
  effectiveDamage: number;
  type: DamageType;
  /** Where on the body the hit landed, when the caller could tell. */
  hitLocation?: HitLocation;
  /** HP remaining after the hit. */
  hpAfter: number;
}

export interface DeathEvent {
  entityId: string;
  killedBy?: string;
  damageType: DamageType;
}

export interface HealEvent {
  entityId: string;
  amount: number;
  hpAfter: number;
}

export interface ShieldEvent {
  entityId: string;
  /** Positive = shield added, negative = shield absorbed damage. */
  delta: number;
  shieldAfter: number;
}

export type DamageCallback = (event: DamageEvent) => void;
export type DeathCallback  = (event: DeathEvent)  => void;
export type HealCallback   = (event: HealEvent)   => void;
export type ShieldCallback = (event: ShieldEvent) => void;

// ─── HealthSystem ─────────────────────────────────────────────────────────────

export class HealthSystem {
  private components: Map<string, HealthComponent> = new Map();
  private stateManager: HealthStateStoreAdapter | null;
  private systemContext: SystemContext | null = null;

  private damageCallbacks: DamageCallback[] = [];
  private deathCallbacks:  DeathCallback[]  = [];
  private healCallbacks:   HealCallback[]   = [];
  private shieldCallbacks: ShieldCallback[] = [];

  constructor(stateManager?: HealthStateStoreAdapter) {
    this.stateManager = stateManager ?? null;
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: true,
      exposesDebug: true,
      deterministic: true,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      registeredEntities: this.components.size,
      aliveEntities: [...this.components.values()].filter((component) => component.isAlive).length,
      deadEntities: [...this.components.values()].filter((component) => component.isDead).length,
      shieldedEntities: [...this.components.values()].filter((component) => component.maxShield > 0).length,
      hasSystemContext: this.systemContext !== null,
      replicatedStateRoot: 'health.*',
      sampleEntityIds: [...this.components.keys()].slice(0, 12),
    };
  }

  // ─── Registration ──────────────────────────────────────────────────────────

  register(entityId: string, config: HealthConfig = {}): HealthComponent {
    const maxHp = config.maxHp ?? 100;
    const comp: HealthComponent = {
      entityId,
      hp: maxHp,
      maxHp,
      armor: Math.max(0, Math.min(1, config.armor ?? 0)),
      revivable: config.revivable ?? false,
      isAlive: true,
      isDead: false,
      invulnerabilityTimer: 0,
      invulnerabilityDuration: config.invulnerabilityDuration ?? 0,
      regenRate: config.regenRate ?? 0,
      regenDelay: config.regenDelay ?? 5,
      timeSinceLastDamage: 9999,
      shield:           Math.min(config.shield ?? 0, config.maxShield ?? 0),
      physicalArmor:    config.physicalArmor ?? emptyPhysicalArmor(),
      maxShield:        config.maxShield ?? 0,
      shieldRegenRate:  config.shieldRegenRate ?? 0,
      shieldRegenDelay: config.shieldRegenDelay ?? 5,
    };

    this.components.set(entityId, comp);
    this._syncToState(entityId);
    return comp;
  }

  /**
   * Register many entities at once, mirroring to state in ONE pass.
   *
   * WHY
   * ---
   * `register()` ends in `_syncToState`, which issues SIX `stateManager.set`
   * calls, and each one publishes a `stateMutation` on the game bus. Measured
   * on the stress-test scene that is ~31ms per entity, so a 500-enemy wave
   * spent ~15 seconds doing nothing but health bookkeeping. The same O(n·k)
   * state-mirror pattern in TransformSystem was the other half of the cost.
   *
   * This method keeps every semantic that gameplay depends on (the component
   * map, the `healthChanged` bus event, the vitals) but does the state mirror
   * in a single batched call, so listeners see one mutation for the whole wave
   * instead of six per enemy. That is both ~100x faster and semantically what a
   * batch spawn wants: a state subscriber should reconcile 500 new health
   * records once, not diff 3000 separate keys.
   *
   * `revivable` is fixed for the batch because the state mirror cannot encode
   * it anyway — it lives only on the in-memory component.
   */
  registerBatch(
    entityIds: readonly string[],
    config: HealthConfig = {},
  ): void {
    const maxHp = config.maxHp ?? 100;
    const base: Omit<HealthComponent, 'entityId'> = {
      hp: maxHp,
      maxHp,
      armor: Math.max(0, Math.min(1, config.armor ?? 0)),
      revivable: config.revivable ?? false,
      isAlive: true,
      isDead: false,
      invulnerabilityTimer: 0,
      invulnerabilityDuration: config.invulnerabilityDuration ?? 0,
      regenRate: config.regenRate ?? 0,
      regenDelay: config.regenDelay ?? 5,
      timeSinceLastDamage: 9999,
      shield: Math.min(config.shield ?? 0, config.maxShield ?? 0),
      physicalArmor: config.physicalArmor ?? emptyPhysicalArmor(),
      maxShield: config.maxShield ?? 0,
      shieldRegenRate: config.shieldRegenRate ?? 0,
      shieldRegenDelay: config.shieldRegenDelay ?? 5,
    };

    for (const entityId of entityIds) {
      this.components.set(entityId, { ...base, entityId });
    }

    if (entityIds.length === 0) return;

    // One bus event carrying the whole wave, so subscribers that only need
    // "these are alive now" do not run 500 times.
    gameBus.emit('healthChanged', { entityId: entityIds[0], hp: maxHp, maxHp, batch: entityIds.length } as never);

    if (!this.stateManager) return;

    // One deep-clone of the whole state tree instead of six per entity. See
    // StateManager.setMany — the per-key cost is O(|state|), which is what
    // made a 500-enemy wave spend ~15s in health bookkeeping.
    const updates: Record<string, unknown> = {};
    for (const entityId of entityIds) {
      const prefix = `health.${entityId}`;
      updates[`${prefix}.hp`] = maxHp;
      updates[`${prefix}.maxHp`] = maxHp;
      updates[`${prefix}.shield`] = base.shield;
      updates[`${prefix}.maxShield`] = base.maxShield;
      updates[`${prefix}.armor`] = base.armor;
      updates[`${prefix}.isAlive`] = true;
    }
    const setter = this.stateManager as { setMany?: (u: Record<string, unknown>) => unknown };
    if (typeof setter.setMany === 'function') {
      setter.setMany(updates);
    } else {
      for (const [path, value] of Object.entries(updates)) {
        this.stateManager.set(path, value as never);
      }
    }
  }

  unregister(entityId: string): void {
    this.components.delete(entityId);
  }

  clearAll(): void {
    this.components.clear();
  }

  get(entityId: string): HealthComponent | undefined {
    return this.components.get(entityId);
  }

  /**
   * Sets flat damage reduction on a registered entity.
   *
   * `armor` used to be register-only, which meant a player who put on a vest
   * mid-session kept whatever fraction they spawned with — the number was right
   * in the component and wrong in the game. Equipment changes after spawn, so
   * this has to be writable.
   *
   * Clamped here rather than at the call site on purpose. Every caller will
   * eventually get this wrong, and "100% damage reduction" is a bug that looks
   * exactly like a very good armor drop.
   *
   * @returns false when the entity is not registered — a silent no-op here would
   *   leave the player wearing armour that does nothing and saying so nowhere.
   */
  setArmor(entityId: string, armor: number): boolean {
    const comp = this.components.get(entityId);
    if (!comp) return false;
    const clamped = Math.max(0, Math.min(1, armor));
    if (comp.armor === clamped) return true;
    comp.armor = clamped;
    this._syncToState(entityId);
    return true;
  }

  isAlive(entityId: string): boolean {
    return this.components.get(entityId)?.isAlive ?? false;
  }

  /**
   * Replace an entity's per-class physical armour.
   *
   * Equipment changes mid-session, exactly like `setArmor`, and the reason that
   * one is writable applies here too: armour that exists only at spawn reads as
   * a working stat while doing nothing after the first pickup.
   *
   * @returns false when the entity is not registered.
   */
  setPhysicalArmor(entityId: string, profile: PhysicalArmorProfile): boolean {
    const comp = this.components.get(entityId);
    if (!comp) return false;
    comp.physicalArmor = profile;
    return true;
  }

  // ─── Damage ────────────────────────────────────────────────────────────────

  private impactSink: HealthImpactSink | null = null;

  /**
   * Bind the combat-feel impact listener. Pass null to unbind.
   *
   * See `HealthImpactSink` for why this is a sink rather than a direct call.
   */
  setImpactSink(sink: HealthImpactSink | null): void {
    this.impactSink = sink;
  }

  /**
   * Apply damage to an entity.
   * Shield absorbs damage first, then HP is reduced by any remainder.
   * Returns the effective damage dealt (after armor + shield), or 0 if immune/dead.
   */
  applyDamage(
    targetId: string,
    opts: {
      amount: number;
      type?: DamageType;
      sourceId?: string;
      /**
       * Whether the CALLER already rolled a critical for this hit.
       *
       * Optional because most callers have nothing to say: `HealthSystem` does
       * not roll crits and must not — the multiplier has to be decided by
       * whoever owns the damage, because a crit that changes the number is a
       * balance fact and a balance fact the client invents on its own is a
       * desync. What travels here is a REPORT of a roll that already happened
       * upstream (`AbilitySystem._applyCrit`), so the combat-feel layer can
       * classify the impact. Absent means false, which is what every caller
       * that rolls no crit passes by passing nothing.
       */
      isCrit?: boolean;
      /**
       * Physical damage split by class (blunt / pierce / slash).
       *
       * When present, `amount` is ignored as the pre-mitigation number — the split
       * is the packet — and `comp.physicalArmor` replaces the scalar `armor`
       * fraction for this hit. See `PhysicalDamage.ts` for the order (flat first,
       * then percent) and why that order is load-bearing.
       */
      physical?: PhysicalDamageSplit;
      /** Where on the body the hit landed, when the caller could tell. */
      hitLocation?: HitLocation;
    },
  ): number {
    const comp = this.components.get(targetId);
    if (!comp || comp.isDead) return 0;
    if (comp.invulnerabilityTimer > 0) return 0;

    const type: DamageType = opts.type ?? 'generic';

    // Zone is a DAMAGE fact, not feedback: the head row multiplies and the limb
    // row reduces. The SAME multiplier applies to the scalar amount and to every
    // class of a physical split, and this method is its only owner — a caller
    // that pre-scales would have it applied twice.
    const zoneMultiplier = opts.hitLocation
      ? resolveHitLocationEffect(opts.hitLocation).damageMultiplier
      : 1;
    const baseAmount = opts.physical ? physicalTotal(opts.physical) : Math.max(0, opts.amount);
    const rawAmount = baseAmount * zoneMultiplier;

    // Armour. The split path is per-class (flat then percent); the scalar path is
    // the legacy fraction. They are deliberately exclusive, not stacked.
    const armorReduced = opts.physical
      ? resolvePhysicalDamage(scalePhysicalSplit(opts.physical, zoneMultiplier), comp.physicalArmor).final
      : rawAmount * (1 - comp.armor);

    // Shield absorbs before HP
    let shieldAbsorbed = 0;
    if (comp.shield > 0) {
      shieldAbsorbed = Math.min(comp.shield, armorReduced);
      comp.shield = Math.max(0, comp.shield - shieldAbsorbed);
      this.shieldCallbacks.forEach((cb) => cb({ entityId: targetId, delta: -shieldAbsorbed, shieldAfter: comp.shield }));
    }

    const effective = armorReduced - shieldAbsorbed;
    comp.hp = Math.max(0, comp.hp - effective);
    comp.timeSinceLastDamage = 0;

    // Start invulnerability window
    if (comp.invulnerabilityDuration > 0) {
      comp.invulnerabilityTimer = comp.invulnerabilityDuration;
    }

    const evt: DamageEvent = {
      targetId,
      sourceId: opts.sourceId,
      amount: rawAmount,
      effectiveDamage: effective + shieldAbsorbed,
      type,
      hitLocation: opts.hitLocation,
      hpAfter: comp.hp,
    };
    this.damageCallbacks.forEach((cb) => cb(evt));
    this._syncToState(targetId);

    const dealt = effective + shieldAbsorbed;
    const killed = comp.hp <= 0;
    if (killed) {
      this._triggerDeath(comp, opts.sourceId, type);
    }

    // Fired AFTER the death trigger, and only for damage that actually landed.
    // An immune target or an i-frame hit returns early at the top of this
    // method, so neither can reach here — which is what stops a shielded or
    // invulnerable target from shaking the camera for a hit that never existed.
    if (dealt > 0) {
      this.impactSink?.(targetId, opts.sourceId, dealt, killed, opts.isCrit === true);
    }

    return dealt;
  }

  // ─── Healing ───────────────────────────────────────────────────────────────

  heal(entityId: string, amount: number): number {
    const comp = this.components.get(entityId);
    if (!comp || comp.isDead) return 0;
    const before = comp.hp;
    comp.hp = Math.min(comp.maxHp, comp.hp + Math.max(0, amount));
    const healed = comp.hp - before;
    if (healed > 0) {
      const evt: HealEvent = { entityId, amount: healed, hpAfter: comp.hp };
      this.healCallbacks.forEach((cb) => cb(evt));
      this._syncToState(entityId);
    }
    return healed;
  }

  setHp(entityId: string, hp: number): void {
    const comp = this.components.get(entityId);
    if (!comp) return;
    comp.hp = Math.max(0, Math.min(comp.maxHp, hp));
    this._syncToState(entityId);
  }

  // ─── Shield ────────────────────────────────────────────────────────────────

  /** Set shield directly (clamped to [0, maxShield]). */
  setShield(entityId: string, amount: number): void {
    const comp = this.components.get(entityId);
    if (!comp) return;
    const prev = comp.shield;
    comp.shield = Math.max(0, Math.min(comp.maxShield, amount));
    const delta = comp.shield - prev;
    if (delta !== 0) {
      this.shieldCallbacks.forEach((cb) => cb({ entityId, delta, shieldAfter: comp.shield }));
      gameBus.emit('shieldChanged', { entityId, shield: comp.shield, maxShield: comp.maxShield });
      this._syncToState(entityId);
    }
  }

  /** Add (or subtract with negative) shield, clamped. Returns actual delta. */
  addShield(entityId: string, amount: number): number {
    const comp = this.components.get(entityId);
    if (!comp) return 0;
    const prev = comp.shield;
    comp.shield = Math.max(0, Math.min(comp.maxShield, comp.shield + amount));
    const delta = comp.shield - prev;
    if (delta !== 0) {
      this.shieldCallbacks.forEach((cb) => cb({ entityId, delta, shieldAfter: comp.shield }));
      gameBus.emit('shieldChanged', { entityId, shield: comp.shield, maxShield: comp.maxShield });
      this._syncToState(entityId);
    }
    return delta;
  }

  /** Update shield capacity and clamp current shield to the new range. */
  setMaxShield(entityId: string, maxShield: number): void {
    const comp = this.components.get(entityId);
    if (!comp) return;
    comp.maxShield = Math.max(0, maxShield);
    comp.shield = Math.max(0, Math.min(comp.shield, comp.maxShield));
    gameBus.emit('shieldChanged', { entityId, shield: comp.shield, maxShield: comp.maxShield });
    this._syncToState(entityId);
  }

  /**
   * Safe channel-sync helper for bridging external stat systems (e.g. GAS)
   * into HealthSystem without recreating components.
   */
  syncVitals(
    entityId: string,
    vitals: {
      hp?: number;
      maxHp?: number;
      shield?: number;
      maxShield?: number;
      armor?: number;
    },
  ): void {
    const comp = this.components.get(entityId);
    if (!comp) return;
    const wasDead = comp.isDead;

    if (typeof vitals.maxHp === 'number') {
      comp.maxHp = Math.max(1, vitals.maxHp);
    }
    if (typeof vitals.hp === 'number') {
      comp.hp = Math.max(0, Math.min(comp.maxHp, vitals.hp));
      if (comp.hp > 0) {
        comp.isDead = false;
        comp.isAlive = true;
        if (wasDead) {
          comp.invulnerabilityTimer = 0;
          comp.timeSinceLastDamage = 0;
        }
      }
      if (comp.hp <= 0 && !comp.isDead) {
        this._triggerDeath(comp, undefined, 'generic');
      }
    }
    if (typeof vitals.maxShield === 'number') {
      comp.maxShield = Math.max(0, vitals.maxShield);
    }
    if (typeof vitals.shield === 'number') {
      comp.shield = Math.max(0, Math.min(comp.maxShield, vitals.shield));
    }
    if (typeof vitals.armor === 'number') {
      comp.armor = Math.max(0, Math.min(1, vitals.armor));
    }

    gameBus.emit('shieldChanged', { entityId, shield: comp.shield, maxShield: comp.maxShield });
    this._syncToState(entityId);
  }

  getShield(entityId: string): number {
    return this.components.get(entityId)?.shield ?? 0;
  }

  getMaxShield(entityId: string): number {
    return this.components.get(entityId)?.maxShield ?? 0;
  }

  /** Shield as 0..1 fraction. */
  getShieldFraction(entityId: string): number {
    const comp = this.components.get(entityId);
    if (!comp || comp.maxShield === 0) return 0;
    return comp.shield / comp.maxShield;
  }

  // ─── Death / Revival ───────────────────────────────────────────────────────

  kill(entityId: string, killedBy?: string): void {
    const comp = this.components.get(entityId);
    if (!comp || comp.isDead) return;
    comp.hp = 0;
    this._triggerDeath(comp, killedBy, 'generic');
  }

  revive(entityId: string, hpPercent: number = 1): boolean {
    const comp = this.components.get(entityId);
    if (!comp || !comp.revivable) return false;
    comp.hp = Math.max(1, Math.floor(comp.maxHp * hpPercent));
    comp.isAlive = true;
    comp.isDead  = false;
    comp.invulnerabilityTimer = comp.invulnerabilityDuration;
    this._syncToState(entityId);
    return true;
  }

  // ─── Per-frame update ──────────────────────────────────────────────────────

  update(deltaTime: number): void {
    const dt = Math.min(deltaTime, 0.1);
    this.components.forEach((comp) => {
      if (comp.isDead) return;

      // Invulnerability countdown
      if (comp.invulnerabilityTimer > 0) {
        comp.invulnerabilityTimer = Math.max(0, comp.invulnerabilityTimer - dt);
      }

      comp.timeSinceLastDamage += dt;

      // HP regeneration
      if (comp.regenRate > 0 && comp.timeSinceLastDamage >= comp.regenDelay && comp.hp < comp.maxHp) {
        const regen = comp.regenRate * dt;
        this.heal(comp.entityId, regen);
      }

      // Shield regeneration
      if (comp.shieldRegenRate > 0 && comp.timeSinceLastDamage >= comp.shieldRegenDelay && comp.shield < comp.maxShield) {
        this.addShield(comp.entityId, comp.shieldRegenRate * dt);
      }
    });
  }

  // ─── Events ────────────────────────────────────────────────────────────────

  onDamage(cb: DamageCallback): () => void {
    this.damageCallbacks.push(cb);
    return () => { this.damageCallbacks = this.damageCallbacks.filter((c) => c !== cb); };
  }

  onDeath(cb: DeathCallback): () => void {
    this.deathCallbacks.push(cb);
    return () => { this.deathCallbacks = this.deathCallbacks.filter((c) => c !== cb); };
  }

  onHeal(cb: HealCallback): () => void {
    this.healCallbacks.push(cb);
    return () => { this.healCallbacks = this.healCallbacks.filter((c) => c !== cb); };
  }

  onShield(cb: ShieldCallback): () => void {
    this.shieldCallbacks.push(cb);
    return () => { this.shieldCallbacks = this.shieldCallbacks.filter((c) => c !== cb); };
  }

  // ─── Queries ───────────────────────────────────────────────────────────────

  getHp(entityId: string): number {
    return this.components.get(entityId)?.hp ?? 0;
  }

  getMaxHp(entityId: string): number {
    return this.components.get(entityId)?.maxHp ?? 0;
  }

  /** Health as 0..1 fraction. */
  getHpFraction(entityId: string): number {
    const comp = this.components.get(entityId);
    if (!comp || comp.maxHp === 0) return 0;
    return comp.hp / comp.maxHp;
  }

  getAllComponents(): IterableIterator<HealthComponent> {
    return this.components.values();
  }

  // ─── Private ───────────────────────────────────────────────────────────────

  private _triggerDeath(comp: HealthComponent, killedBy: string | undefined, type: DamageType): void {
    comp.hp     = 0;
    comp.isAlive = false;
    comp.isDead  = true;
    this._syncToState(comp.entityId);
    const evt: DeathEvent = { entityId: comp.entityId, killedBy, damageType: type };
    this.deathCallbacks.forEach((cb) => cb(evt));
  }

  private _syncToState(entityId: string): void {
    const comp = this.components.get(entityId);
    if (!comp) return;
    // Always emit the bus event so subscribers (e.g. DummyEnemySystem) receive it
    // even when no StateManager is wired (offline / horde mode).
    gameBus.emit('healthChanged', { entityId, hp: comp.hp, maxHp: comp.maxHp });
    if (!this.stateManager) return;
    const base = `health.${entityId}`;
    this.stateManager.set(`${base}.hp`,      comp.hp);
    this.stateManager.set(`${base}.maxHp`,   comp.maxHp);
    this.stateManager.set(`${base}.shield`,  comp.shield);
    this.stateManager.set(`${base}.maxShield`, comp.maxShield);
    this.stateManager.set(`${base}.armor`,   comp.armor);
    this.stateManager.set(`${base}.isAlive`, comp.isAlive);
  }
}
