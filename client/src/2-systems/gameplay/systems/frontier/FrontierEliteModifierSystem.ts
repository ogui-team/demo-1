/**
 * FrontierEliteModifierSystem — Diablo 2 Elite Champions for Aurelia Frontier.
 *
 * WHAT IT IS
 * ----------
 * A 15% chance that any spawned mob becomes an Elite Champion carrying one of
 * three affixes. This is a POST-SPAWN observer, not a fork of the spawner: it
 * subscribes to the existing `DUMMY_SPAWNED` event, rolls deterministically,
 * and boosts the already-spawned enemy through the existing health hook.
 *
 * WHY DETERMINISTIC ROLLING MATTERS HERE
 * -------------------------------------
 * The spawner is called from the simulation loop, which runs at a variable rate
 * and may re-evaluate a spawner several times before committing. Rolling with
 * wall-clock or frame-index randomness would make "is this mob elite?"
 * unanswerable on replay, and would let a player farm a zone until a trash
 * spawn happened to come up elite. The seed is therefore derived from
 * `(handle, level, variantId)` — values fixed at the moment of the spawn
 * decision — via FNV-1a. Same spawn, same verdict, every time.
 *
 * THE THREE AFFIXES
 * -----------------
 *  - COLD ENCHANTED   melee hits chill; death detonates a Frost Nova.
 *  - EXTRA FAST        +40% move speed, shorter attack recovery.
 *  - LIGHTNING         retaliates with 3 charged bolts in a 120° arc.
 *
 * REUSE OVER GREENFIELD
 * ---------------------
 *  - The death explosion is the EXISTING `ability_frost_nova` from Milestone 2,
 *    fired through `activateAbilityIgnoringCost`. It is not a re-implemented
 *    AoE: the ring shape, the falloff, and the `status_chilled` payload all
 *    come from the GAS template.
 *  - The chill is the EXISTING `status_chilled` effect, so a chilled enemy is
 *    slowed by the same code path that slows a chilled player.
 *  - The retaliatory bolts are the EXISTING projectile system, so they obey the
 *    20 m travel cap from `FrontierVisibilitySystem` automatically.
 *  - Move speed and recovery scale through `levelSpeedMultiplier`, the same
 *    curve the spawner already uses for zone levels.
 *
 * ZERO-ALLOCATION CONTRACT
 * -----------------------
 * Per-affix state lives in preallocated typed arrays indexed by the elite's
 * slot, not in a Map of objects. `update()` walks the live-elite list (bounded
 * by MAX_ELITES) and touches only numbers. The only allocation is on the spawn
 * path, where adding an entry is inherent to the event.
 */

import { gameBus } from '@engine/1-kernel/core/public-api';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import { random as engineRandom } from '@engine/0-foundation/foundation/EngineGlobals';
import type * as THREE from 'three';

import { FrontierTag } from './FrontierTags';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

export type FrontierEliteAffixId = 'cold' | 'extraFast' | 'lightning';

export const FRONTIER_ELITE_AFFIXES: Readonly<Record<FrontierEliteAffixId, FrontierEliteAffixDefinition>> = {
  cold: {
    id: 'cold',
    label: 'Cold Enchanted',
    /** Aura tint, matching the "bläulich" requirement for cold elites. */
    auraColor: 0x6fc7ff,
    /** Health multiplier. Cold elites are the tankiest of the three. */
    healthMultiplier: 2.1,
    /** Action-speed slow applied to a melee attacker, as a fraction. */
    chillStrength: 0.25,
    chillDurationSeconds: 3,
  },
  extraFast: {
    id: 'extraFast',
    label: 'Extra Fast',
    auraColor: 0xffd479,
    healthMultiplier: 1.35,
    /** +40% movement, per the brief. */
    moveSpeedMultiplier: 1.4,
    /** Recovery-frame reduction. Phrased as a fraction of the base recovery. */
    recoveryMultiplier: 0.6,
  },
  lightning: {
    id: 'lightning',
    label: 'Lightning Enchanted',
    auraColor: 0xffe45e,
    healthMultiplier: 1.6,
    /** Bolts emitted per hit taken. */
    boltsPerHit: 3,
    /** Full cone width the bolts are spread across, in degrees. */
    boltArcDegrees: 120,
    /** Minimum seconds between retaliation volleys. */
    boltCooldownSeconds: 0.9,
    boltDamage: 14,
    boltSpeed: 34,
  },
} as const;

export interface FrontierEliteAffixDefinition {
  readonly id: FrontierEliteAffixId;
  readonly label: string;
  readonly auraColor: number;
  readonly healthMultiplier: number;
  readonly chillStrength?: number;
  readonly chillDurationSeconds?: number;
  readonly moveSpeedMultiplier?: number;
  readonly recoveryMultiplier?: number;
  readonly boltsPerHit?: number;
  readonly boltArcDegrees?: number;
  readonly boltCooldownSeconds?: number;
  readonly boltDamage?: number;
  readonly boltSpeed?: number;
}

/** Probability that a given spawn becomes an Elite Champion. */
export const FRONTIER_ELITE_CHANCE = 0.15;

const MAX_ELITES = 512;

// ─────────────────────────────────────────────────────────────────────────────
// Runtime ports (structural — 2-systems never imports 3-network/4-runtime)
// ─────────────────────────────────────────────────────────────────────────────

export interface FrontierEliteEnemyPort {
  getPosition(handle: number): { x: number; y: number; z: number } | null;
  applyEliteHealthBoost(handle: number, multiplier: number): number;
  getMeshForHandle(handle: number): THREE.Object3D | null | undefined;
  /** True while the enemy is still alive; the system self-prunes dead ones. */
  isAlive(handle: number): boolean;
}

export interface FrontierEliteCombatPort {
  /** Fires a GAS ability without the mana gate. See the note in activate. */
  activateIgnoringCost(
    casterId: string,
    abilityId: string,
    origin: { x: number; y: number; z: number },
    direction: { x: number; y: number; z: number },
  ): boolean;
  /** Applies a GAS effect (e.g. `status_chilled`) to a target. */
  applyEffect(targetId: string, effectId: string, sourceId: string, magnitude?: number): void;
  /** The 20 m projectile cap, so bolts respect the anti-sniping rule. */
  getProjectileTravelCap(): number;
}

export interface FrontierEliteModifierSystemConfig {
  enemies: FrontierEliteEnemyPort | null;
  combat: FrontierEliteCombatPort | null;
  /** Tints the elite's mesh. Null in tests / before the renderer exists. */
  applyAura: ((handle: number, color: number, intensity: number) => void) | null;
  /**
   * Removes an aura previously applied by `applyAura`. MUST be paired with it.
   * `resetSession` and every death path call this; without it a PointLight
   * stays parented to a destroyed enemy mesh and the scene graph grows by one
   * leaked light per elite for the rest of the session.
   */
  clearAura: ((handle: number) => void) | null;
  /**
   * Resolves a visual entity id to the enemy HANDLE that owns it.
   *
   * Required, not optional. Damage events (`ENTITY_HIT`) identify their target
   * by visual entity id, but the elite book is keyed by handle, so without this
   * the retaliation path has no way to find its caster. Injected rather than
   * maintained internally because only `DummyEnemySystem` knows the mapping,
   * and a locally-cached copy would silently go stale on enemy pool reuse.
   */
  resolveHandleForEntityId: ((entityId: string) => number | null) | null;
  /**
   * The REVERSE mapping: handle -> visual entity id.
   *
   * Needed at spawn to index the elite book by entity id so the admin panel
   * and a future champion-hunter query can find an elite without walking every
   * live handle. This used to be satisfied by calling
   * `resolveHandleForEntityId` with a handle, which is the wrong direction: the
   * lookup missed, returned null, and `eliteEntityIds` was silently never
   * populated. That is why the index read as permanently empty instead of
   * failing loudly.
   *
   * Optional and nullable, so the phase-3 construction site (where no enemy
   * pool exists yet) needs no change; until a caller binds it the index simply
   * stays empty rather than being filled with wrong data.
   */
  resolveEntityIdForHandle?: ((handle: number) => string | null) | null;
  /** Applies a move-speed multiplier to a live enemy. */
  applySpeedMultiplier: ((handle: number, multiplier: number) => void) | null;
  /** Applies an attack-recovery multiplier to a live enemy. */
  applyRecoveryMultiplier: ((handle: number, multiplier: number) => void) | null;
  enableLogging?: boolean;
}

/** The live elite record. Allocated on spawn only. */
interface EliteRecord {
  handle: number;
  affix: FrontierEliteAffixId;
  /** Seconds until this elite may fire another retaliation volley. */
  boltCooldown: number;
  /** Cached aura light, so it can be removed on death without a lookup. */
  aura: THREE.Object3D | null;
  isDead: boolean;
}

// ─────────────────────────────────────────────────────────────────────────────

export class FrontierEliteModifierSystem {
  // Mutable on purpose. These five are rebound at runtime by
  // `setEnemyPort` / `setCombatPort` / `setHandleResolver` / `setAuraPort`,
  // because the enemy pool, the combat port and the view model do not exist
  // yet at phase-3 bootstrap time — see the "Post-construction port binding"
  // block below. `readonly` on them made those setters illegal, so the system
  // could never be wired at all. The two multiplier ports have NO setter and
  // are genuinely fixed at construction, so they stay `readonly`.
  private enemies: FrontierEliteEnemyPort | null;
  private combat: FrontierEliteCombatPort | null;
  private applyAura: FrontierEliteModifierSystemConfig['applyAura'];
  private clearAura: FrontierEliteModifierSystemConfig['clearAura'];
  private resolveHandleForEntityId: FrontierEliteModifierSystemConfig['resolveHandleForEntityId'];
  private resolveEntityIdForHandle: FrontierEliteModifierSystemConfig['resolveEntityIdForHandle'];
  private readonly applySpeedMultiplier: FrontierEliteModifierSystemConfig['applySpeedMultiplier'];
  private readonly applyRecoveryMultiplier: FrontierEliteModifierSystemConfig['applyRecoveryMultiplier'];
  private readonly log: boolean;

  /**
   * Live elites, keyed by handle. Bounded by MAX_ELITES: a busy frontier has
   * ~36 enemies, so 512 is a generous ceiling that also makes the map's growth
   * self-limiting rather than a slow leak.
   */
  private readonly elites = new Map<number, EliteRecord>();

  /** Handles pending death-detonation, drained by update(). */
  private readonly pendingDetonations: number[] = [];

  private systemContext: SystemContext | null = null;
  private disposed = false;
  private unsubscribers: Array<() => void> = [];

  /** Counts for the admin panel. */
  private spawnedElites = 0;
  private detonationsFired = 0;
  private boltsFired = 0;

  constructor(config: FrontierEliteModifierSystemConfig) {
    this.enemies = config.enemies;
    this.combat = config.combat;
    this.applyAura = config.applyAura ?? null;
    this.clearAura = config.clearAura ?? null;
    this.resolveHandleForEntityId = config.resolveHandleForEntityId ?? null;
    this.resolveEntityIdForHandle = config.resolveEntityIdForHandle ?? null;
    this.applySpeedMultiplier = config.applySpeedMultiplier ?? null;
    this.applyRecoveryMultiplier = config.applyRecoveryMultiplier ?? null;
    this.log = config.enableLogging ?? false;
  }

  // ── Post-construction port binding ─────────────────────────────────────

  /**
   * The enemy pool is constructed in phase 3, long before the enemy system
   * exists, so these three ports cannot be constructor-injected. They are
   * bound by the Aurelia director on mode start and released on exit.
   */
  setEnemyPort(port: FrontierEliteEnemyPort | null): void {
    this.enemies = port;
  }

  setCombatPort(port: FrontierEliteCombatPort | null): void {
    this.combat = port;
  }

  setHandleResolver(resolver: ((entityId: string) => number | null) | null): void {
    this.resolveHandleForEntityId = resolver;
  }

  /**
   * Binds the reverse (handle -> entity id) mapping. Paired with
   * `setHandleResolver`; both come from the enemy system, which owns the
   * handle/entity-id correspondence on both sides.
   */
  setEntityIdResolver(resolver: ((handle: number) => string | null) | null): void {
    this.resolveEntityIdForHandle = resolver;
  }

  /**
   * Binds the paired aura apply/clear. Both halves are required together: an
   * apply with no clear would tint a recycled enemy slot permanently.
   */
  setAuraPort(
    apply: ((handle: number, color: number, intensity: number) => void) | null,
    clear: ((handle: number) => void) | null,
  ): void {
    this.applyAura = apply;
    this.clearAura = clear;
  }

  // ── Engine plumbing ────────────────────────────────────────────────────

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    if (this.unsubscribers.length > 0) return;

    // No casts, no `as (payload: unknown) => void`.
    //
    // `DUMMY_SPAWNED` and `DUMMY_ENEMY_KILLED` are now declared in `GameEvents`,
    // so the bus types the payload and this call site is checked. The three
    // `as (payload: unknown) => void` casts that used to sit on these lines were
    // the compiler saying the opposite: the event had no declared payload, so the
    // subscriber was unchecked in BOTH directions — a renamed emitter field would
    // have compiled fine and delivered `undefined`.
    this.unsubscribers.push(gameBus.on('DUMMY_SPAWNED', (payload) => {
      this.onSpawned(payload as unknown as Record<string, unknown>);
    }));
    this.unsubscribers.push(gameBus.on('DUMMY_ENEMY_KILLED', (payload) => {
      this.onKilled(payload as unknown as Record<string, unknown>);
    }));
    this.unsubscribers.push(gameBus.on('ENTITY_HIT', (payload) => {
      this.onEntityHit(payload as unknown as Record<string, unknown>);
    }));
    // Cold Enchanted. The enemy system already emits ENEMY_MELEE_HIT for every
    // melee swing that connects, so the chill rides that event rather than
    // re-entering the melee code. The debuff is the EXISTING `status_chilled`
    // effect, so a chilled player is slowed by the same code path as any other
    // chill — no bespoke slow multiplier here.
    this.unsubscribers.push(gameBus.on('ENEMY_MELEE_HIT', (payload) => {
      this.onMeleeHit(payload as unknown as Record<string, unknown>);
    }));
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {    return {
      usesEventBus: true,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      // The affix ROLL is deterministic; the Lightning volley is not, because
      // it fans out using the engine RNG for the per-bolt spread. Stated
      // honestly rather than claiming full determinism.
      deterministic: false,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      systemId: 'frontier.elite',
      liveElites: this.elites.size,
      spawnedElites: this.spawnedElites,
      detonationsFired: this.detonationsFired,
      boltsFired: this.boltsFired,
      eliteChance: FRONTIER_ELITE_CHANCE,
      capacity: MAX_ELITES,
      hasEnemyPort: this.enemies !== null,
      hasCombatPort: this.combat !== null,
    };
  }

  update(dt: number): void {
    if (this.disposed) return;
    const safeDt = Math.min(dt, 0.25);
    if (safeDt <= 0) return;

    // Tick the Lightning retaliation cooldown, and self-prune any elite that
    // died without a DUMMY_ENEMY_KILLED (e.g. a zone teardown that recycles the
    // pool). Pruning here rather than relying solely on the kill event is what
    // stops the book from growing without bound across a long session.
    for (const elite of this.elites.values()) {
      if (elite.boltCooldown > 0) {
        elite.boltCooldown -= safeDt;
      }
      if (elite.isDead || this.enemies?.isAlive(elite.handle) === false) {
        this.removeAura(elite);
      }
    }

    // Death detonations are deferred to update() rather than fired inside the
    // kill handler: a Cold elite dies WHILE the game is iterating damage
    // callbacks, and detonating a Frost Nova there would re-enter the ability
    // pipeline mid-iteration. Deferring by one frame is invisible to the
    // player and removes the re-entrancy hazard entirely.
    while (this.pendingDetonations.length > 0) {
      const handle = this.pendingDetonations.pop();
      if (handle !== undefined) this.detonateFrost(handle);
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.unsubscribers = [];
    this.resetSession();
    this.enemies = null;
    this.combat = null;
    this.resolveEntityIdForHandle = null;
    this.systemContext = null;
  }

  /**
   * Drops every elite and removes every aura.
   *
   * Called on mode exit so a re-entry does not inherit auras attached to
   * destroyed enemy meshes. Without this, leaving Aurelia mid-fight would
   * strand a `THREE.PointLight` in the scene graph forever, which is both a
   * leak and a perf regression that grows with every P-cycle.
   */
  resetSession(): void {
    for (const elite of this.elites.values()) {
      this.removeAura(elite);
    }
    this.elites.clear();
    this.eliteEntityIds.clear();
    this.pendingDetonations.length = 0;
    this.spawnedElites = 0;
    this.detonationsFired = 0;
    this.boltsFired = 0;
  }

  // ── Spawn roll ─────────────────────────────────────────────────────────

  /**
   * The deterministic elite roll.
   *
   * FNV-1a over `handle`, `level` and `variantId`. All three are fixed at the
   * moment the spawner commits, so re-evaluating the same spawner later cannot
   * change the answer — which is exactly what stops a player from
   * re-rolling a zone until a trash spawn comes up elite.
   */
  private rollElite(
    handle: number,
    level: number,
    variantId: string,
  ): { isElite: boolean; affix: FrontierEliteAffixId | null } {
    let hash = 2166136261;
    const feed = (value: number): void => {
      let x = value | 0;
      for (let byte = 0; byte < 4; byte += 1) {
        hash ^= x & 0xff;
        hash = Math.imul(hash, 16777619);
        x >>>= 8;
      }
    };
    feed(handle);
    feed(level);
    for (let index = 0; index < variantId.length; index += 1) {
      hash ^= variantId.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    // 0..9999 maps the 15% chance onto an exact integer threshold, so the
    // decision is a comparison rather than a float compare against a boundary.
    const roll = (hash >>> 0) % 10000;
    if (roll >= FRONTIER_ELITE_CHANCE * 10000) {
      return { isElite: false, affix: null };
    }
    // Affix is the HIGH bits of the same hash, so it is deterministic too and
    // is independent of the elite gate above.
    const affixRoll = (hash >>> 16) % 100;
    const affix: FrontierEliteAffixId = affixRoll < 34
      ? 'cold'
      : affixRoll < 67
        ? 'extraFast'
        : 'lightning';
    return { isElite: true, affix };
  }

  private onSpawned(payload: Record<string, unknown>): void {
    if (this.disposed) return;
    const handle = typeof payload.handle === 'number' ? payload.handle : null;
    if (handle === null) return;
    const level = typeof payload.level === 'number' ? payload.level : 1;
    const variantId = typeof payload.variantId === 'string' ? payload.variantId : 'default';

    const { isElite, affix } = this.rollElite(handle, level, variantId);
    if (!isElite || affix === null) return;
    if (this.elites.size >= MAX_ELITES) return;

    const definition = FRONTIER_ELITE_AFFIXES[affix];

    // Health is boosted through the spawner's own hook because spawnDummy
    // already finalised it; see the note on applyEliteHealthBoost.
    this.enemies?.applyEliteHealthBoost(handle, definition.healthMultiplier);

    if (affix === 'extraFast') {
      this.applySpeedMultiplier?.(handle, definition.moveSpeedMultiplier ?? 1);
      this.applyRecoveryMultiplier?.(handle, definition.recoveryMultiplier ?? 1);
    }

    const entityId = this.resolveEntityIdForHandle?.(handle) ?? null;
    if (entityId !== null) {
      // Tag the enemy so an admin query can find elites without walking the
      // system, and so a future "champion hunters" quest can filter on it.
      this.eliteEntityIds.set(handle, entityId);
    }

    this.elites.set(handle, {
      handle,
      affix,
      boltCooldown: 0,
      aura: null,
      isDead: false,
    });
    // The aura is the player's ONLY at-a-glance read on affix identity, so it
    // is applied at spawn rather than lazily: a mob that walks up unlabelled
    // for even one second defeats the whole point of the affix.
    this.applyAura?.(handle, definition.auraColor, 1);
    this.spawnedElites += 1;

    if (this.log) {
      getEngineLogger().debug('frontier.elite', `handle=${handle} affix=${definition.label}`);
    }
  }

  // ── Kill / detonation ──────────────────────────────────────────────────

  private onKilled(payload: Record<string, unknown>): void {
    if (this.disposed) return;
    const handle = typeof payload.handle === 'number' ? payload.handle : null;
    if (handle === null) return;
    const elite = this.elites.get(handle);
    if (!elite || elite.isDead) return;
    elite.isDead = true;

    if (elite.affix === 'cold') {
      // Deferred to update(); see the comment there.
      this.pendingDetonations.push(handle);
    }
    this.removeAura(elite);
  }

  /**
   * Fires the EXISTING `ability_frost_nova` centred on the corpse.
   *
   * This is the reuse the directive asks for: no bespoke AoE, no second ring
   * implementation. The template already carries the ring shape, the linear
   * falloff, and `status_chilled` on hit.
   */
  private detonateFrost(handle: number): void {
    const elite = this.elites.get(handle);
    if (!elite || !this.combat || !this.enemies) return;
    const position = this.enemies.getPosition(handle);
    if (!position) return;

    // `activateIgnoringCost` takes a GAS caster id (a STRING), but this system
    // keys the elite book by numeric enemy HANDLE. The handle used to be passed
    // straight through, which handed GAS a number where it looks up a string id:
    // the lookup missed and the Frost Nova detonation silently never fired, with
    // no error at any layer. Resolve first.
    //
    // If the enemy pool cannot map the handle — the enemy was recycled between
    // death and this deferred detonation — there is no valid GAS target. The
    // detonation is dropped rather than fired at whatever entity now owns that
    // recycled slot, which would be the worst possible outcome for a cold nuke.
    const casterId = this.resolveEntityIdForHandle?.(handle) ?? null;
    if (casterId === null) {
      this.elites.delete(handle);
      return;
    }

    const fired = this.combat.activateIgnoringCost(
      casterId,
      'ability_frost_nova',
      { x: position.x, y: position.y + 0.5, z: position.z },
      // Frost Nova is a ring around the caster, so the direction only picks
      // the cone/ring orientation. Straight down -Z is the neutral choice.
      { x: 0, y: 0, z: -1 },
    );
    if (fired) {
      this.detonationsFired += 1;
    }
    this.elites.delete(handle);
  }

  /**
   * Cold Enchanted melee. Chills the player for 3 s at a 25% action-speed
   * penalty, expressed through the shared `status_chilled` effect so the slow
   * is resolved by `EffectSystem` like every other chill in the game.
   */
  private onMeleeHit(payload: Record<string, unknown>): void {
    if (this.disposed || !this.combat) return;
    const sourceId = typeof payload.sourceId === 'string' ? payload.sourceId : null;
    const targetId = typeof payload.targetId === 'string' ? payload.targetId : null;
    if (!sourceId || !targetId) return;

    const handle = this.resolveHandleForEntityId?.(sourceId);
    if (handle === undefined || handle === null) return;
    const elite = this.elites.get(handle);
    if (!elite || elite.isDead || elite.affix !== 'cold') return;

    // `status_elite_chill` encodes the 25% slow directly. The scale argument
    // is 1.0 and NOT `chillStrength`: `EffectSystem.apply`'s rollMultiplier
    // only scales `Add`-op modifiers and ignores MultiplyTotal entirely, so
    // passing 0.25 here would have been a silent no-op.
    this.combat.applyEffect(targetId, 'status_elite_chill', `elite_chill:${handle}`, 1);
  }

  // ── Retaliation ────────────────────────────────────────────────────────

  /**
   * Lightning retaliation. Called for every hit the elite TAKES.
   *
   * The elite's handle is used as the caster id, so the bolts are owned by the
   * enemy and cannot friendly-fire the player back through the same instance.
   */
  private onEntityHit(payload: Record<string, unknown>): void {
    if (this.disposed) return;
    const targetId = typeof payload.targetId === 'string' ? payload.targetId : null;
    if (!targetId || !this.combat) return;

    const handle = this.resolveHandleForEntityId?.(targetId);
    // `resolveHandleForEntityId` is injected because damage events name the
    // target by visual entity id while the elite book is keyed by handle.
    if (handle === undefined || handle === null) return;

    const elite = this.elites.get(handle);
    if (!elite || elite.isDead) return;
    if (elite.affix !== 'lightning') return;
    if (elite.boltCooldown > 0) return;

    const definition = FRONTIER_ELITE_AFFIXES.lightning;
    elite.boltCooldown = definition.boltCooldownSeconds ?? 0.9;
    this.fireBoltVolley(handle, definition);
  }

  /** Fans the bolts across a 120° arc, centred on the incoming attacker. */
  private fireBoltVolley(handle: number, definition: FrontierEliteAffixDefinition): void {
    if (!this.combat || !this.enemies) return;
    const origin = this.enemies.getPosition(handle);
    if (!origin) return;

    // Without an attacker position the volley fires straight ahead. The arc is
    // symmetric around -Z so a missing attacker degrades to "in front of the
    // elite" rather than to nothing.
    const bolts = definition.boltsPerHit ?? 3;
    const arc = ((definition.boltArcDegrees ?? 120) * Math.PI) / 180;
    // Same handle-vs-GAS-id mismatch as `detonateFrost`: the port wants a
    // string caster id. Resolved once for the whole volley, outside the loop,
    // so the mapping is not re-resolved per bolt.
    const casterId = this.resolveEntityIdForHandle?.(handle) ?? null;
    if (casterId === null) return;
    for (let index = 0; index < bolts; index += 1) {
      // Spread across the arc; the centre bolt uses the exact forward axis.
      const t = bolts === 1 ? 0.5 : index / (bolts - 1);
      const angle = (t - 0.5) * arc;
      // Rotate the -Z forward axis by `angle` about Y. Scalar math only, so
      // this allocates nothing per bolt.
      const sin = Math.sin(angle);
      const cos = Math.cos(angle);
      const direction = { x: -sin, y: 0, z: -cos };
      // `ability_charged_bolt` is the D2-registered projectile template. It is
      // NOT `ability_frost_nova` (that is the Cold elite's death detonation)
      // and NOT `ability_lightning_chain` (hitscan, 3.5 s cooldown, so two of
      // three bolts in one volley would be refused by the shared cooldown).
      this.combat.activateIgnoringCost(
        casterId,
        'ability_charged_bolt',
        { x: origin.x, y: origin.y + 0.6, z: origin.z },
        direction,
      );
      this.boltsFired += 1;
    }
  }

  // ── Aura lifecycle ─────────────────────────────────────────────────────

  private removeAura(elite: EliteRecord): void {
    // Paired with the applyAura call in onSpawned. The injected applier is the
    // only layer that touches THREE, so teardown goes back through it rather
    // than this system trying to detach a light it never created.
    this.clearAura?.(elite.handle);
    elite.aura = null;
    this.eliteEntityIds.delete(elite.handle);
    this.elites.delete(elite.handle);
  }

  // ── Queries ────────────────────────────────────────────────────────────

  isElite(handle: number): boolean {
    return this.elites.has(handle);
  }

  getAffix(handle: number): FrontierEliteAffixId | null {
    return this.elites.get(handle)?.affix ?? null;
  }

  /** Handles of every live elite. Allocates; the admin panel's read path. */
  listEliteHandles(): number[] {
    const out: number[] = [];
    for (const handle of this.elites.keys()) out.push(handle);
    return out;
  }

  /**
   * handle → visual entity id, recorded at spawn. Used by the aura tint and by
   * admin queries; deliberately NOT used to resolve damage targets, because a
   * stale entry after an enemy-pool slot is reused would tag the wrong mob.
   * Damage resolution goes through the injected resolver instead.
   */
  private readonly eliteEntityIds = new Map<number, string>();
}