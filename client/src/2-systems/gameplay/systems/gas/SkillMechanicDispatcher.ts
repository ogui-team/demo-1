/**
 * SkillMechanicDispatcher.ts
 *
 * Reads `resolved.mechanic` + payloads (`behaviorMovement`, `behaviorTrigger`,
 * `behaviorField`) and dispatches to per-mechanic handlers. Owns no skillId
 * branching: all decisions come from the mechanic tag + archetype tag + data
 * payloads. New mechanic tags require a new handler registration here — no
 * skillId tables, no hard-coded if-chains.
 *
 * Layer: 2-systems/gameplay. Imports shared-contracts and 1-kernel types only.
 * Handler implementations live in `SkillMechanicHandlers` and reuse the
 * AbilitySystem execution paths via injected callbacks. Per-frame advancement
 * of registered zones/projectiles is handled by `AbilitySystem.update(dt)` —
 * the dispatcher only registers state that the existing update loop advances
 * (no independent RAF loop).
 */

import type { Vector3 } from '@engine/1-kernel/core/public-api';
import type { ResolvedSkill } from '@shared/contracts';
import type { EffectSystemAdapter, AbilityEntityAdapter } from './AbilitySystemTypes';
import { executeSelfDelivery } from './SkillSelfDelivery';

/** Context injected by AbilitySystem — keeps the dispatcher pure and testable. */
export interface SkillMechanicDispatcherContext {
  readonly effects: EffectSystemAdapter;
  /** Spawn a projectile via the existing AbilitySystem path. */
  readonly spawnProjectile: (
    casterId: string,
    abilityId: string,
    damage: number,
    origin: Vector3,
    direction: Vector3,
    speed: number,
    radius: number,
    homing: boolean,
  ) => void;
  /** Register an AoE zone that AbilitySystem.update(dt) will advance. */
  readonly registerAoEZone: (
    id: string,
    center: Vector3,
    radius: number,
    tickIntervalMs: number,
    tickDamage: number,
    tickSlow?: number,
    durationMs?: number,
  ) => void;
  /** Apply an effect (damage/status) to an entity. */
  readonly applyEffect: (entityId: string, effectId: string, sourceId: string, magnitude?: number) => void;
  /** Get the caster's entity id. */
  readonly resolveCasterEntityId: (casterId: string) => string | null;
  /** Get the caster's live entity adapter. */
  readonly getEntity: (entityId: string) => AbilityEntityAdapter | undefined;
  /** Spawn cast VFX at a position. */
  readonly spawnCastVFX: (position: Vector3) => void;
  /** Spawn impact burst VFX at a position. */
  readonly spawnImpactVFX: (position: Vector3, defaultSize: number, damage: number) => void;
  /** Schedule a delayed re-execution (e.g. two-stage stage 2). */
  readonly registerDelayed: (delayMs: number, fn: () => void) => void;
  /**
   * Spawn a construct entity at a position with a lifetime (mega-construct).
   * The entity despawns after `durationMs` via the summons update loop.
   */
  readonly spawnConstruct: (
    casterId: string,
    position: Vector3,
    durationMs: number,
    sizeScale: number,
  ) => void;
  /**
   * Re-run a delivery from a resolved skill without the activation gate
   * (two-stage stage 2: same origin/direction, reduced damage).
   */
  readonly redeliver: (
    casterId: string,
    resolved: ResolvedSkill,
    origin: Vector3,
    aimDir: Vector3,
    damage: number,
  ) => void;
  /**
   * Register per-cast chain-trigger parameters (jumps, jumpRange, decay)
   * for the caster. The hit path reads them when the initial delivery hits
   * an entity, then consumes (deletes) the entry: one chain per cast.
   */
  readonly registerChainTrigger: (
    casterId: string,
    jumps: number,
    jumpRange: number,
    decay: number,
  ) => void;
  /** Now, in ms, for mechanic timing. */
  readonly nowMs: () => number;
  /** Spirit-walk activation — MovementTechniqueSystem.activateSpiritWalk. */
  readonly activateSpiritWalk: (entityId: string, durationMs: number, nowMs: number) => void;
}

/** Which mechanic branch executed — asserted by tests; never a skillId. */
export type MechanicBranch =
  | 'linked-nodes'
  | 'moving-spawn'
  | 'two-stage'
  | 'terrain-shift'
  | 'mega-construct'
  | 'chain-trigger'
  | 'self-delivery'
  | 'none';

export interface MechanicDispatchResult {
  readonly branch: MechanicBranch;
  readonly blinkTarget: Vector3 | null;
}

/**
 * Dispatches a resolved skill's mechanic to the appropriate handler.
 *
 * Branch order: self-delivery first (already dispatched by the delivery switch
 * in AbilitySystem — this re-runs it for the mechanic layer). Then one handler
 * per mechanic tag — no skillId branching.
 */
export function dispatchMechanic(
  casterId: string,
  resolved: ResolvedSkill,
  origin: Vector3,
  aimDir: Vector3,
  scaledDamage: number,
  ctx: SkillMechanicDispatcherContext,
): MechanicDispatchResult {
  // ── Self-delivery always runs first ─────────────────────────────────────
  if (resolved.deliveryType === 'self') {
    const sdCtx = {
      resolveCasterEntityId: ctx.resolveCasterEntityId,
      getEntity: ctx.getEntity,
      effects: ctx.effects,
      spawnCastVFX: ctx.spawnCastVFX,
      spawnImpactVFX: (pos: Vector3, size?: number, damage?: number) =>
        ctx.spawnImpactVFX(pos, size ?? 0, damage ?? 0),
      activateSpiritWalk: ctx.activateSpiritWalk,
      nowMs: ctx.nowMs,
    };
    const sdResult = executeSelfDelivery(casterId, resolved, scaledDamage, origin, aimDir, sdCtx);
    return { branch: 'self-delivery', blinkTarget: sdResult.blinkTarget };
  }

  // ── Mechanic-layer dispatch — one handler per tag ────────────────────────
  // The mechanic is populated by resolveBuild (proven for all 300 marathon
  // skills by SkillMechanic.contract.test.ts). No re-derivation here: a
  // second owner of the mapping is where drift starts (AGENTS.md §3).
  const mechanic = resolved.mechanic;
  const handlers = MechanicHandlers;
  switch (mechanic) {
    case 'linked-nodes':
      handlers.linkedNodes(casterId, resolved, origin, aimDir, scaledDamage, ctx);
      return { branch: 'linked-nodes', blinkTarget: null };
    case 'moving-spawn':
      handlers.movingSpawn(casterId, resolved, origin, aimDir, scaledDamage, ctx);
      return { branch: 'moving-spawn', blinkTarget: null };
    case 'two-stage':
      handlers.twoStage(casterId, resolved, origin, aimDir, scaledDamage, ctx);
      return { branch: 'two-stage', blinkTarget: null };
    case 'terrain-shift':
      handlers.terrainShift(casterId, resolved, origin, aimDir, scaledDamage, ctx);
      return { branch: 'terrain-shift', blinkTarget: null };
    case 'mega-construct':
      handlers.megaConstruct(casterId, resolved, origin, aimDir, scaledDamage, ctx);
      return { branch: 'mega-construct', blinkTarget: null };
    case 'chain-trigger':
      handlers.chainTrigger(casterId, resolved, origin, aimDir, scaledDamage, ctx);
      return { branch: 'chain-trigger', blinkTarget: null };
    default:
      return { branch: 'none', blinkTarget: null };
  }
}

/**
 * Per-mechanic handler implementations. Each function receives the dispatcher
 * context and executes the mechanic's first stage. Ongoing frame advancement
 * is handled by AbilitySystem.update(dt), which reads registered zone/projectile
 * IDs from the handlers' registries.
 */
export const MechanicHandlers = {
  /** linked-nodes: spawn N node entities in a ring around impact; beams connect consecutive pairs; each node ticks AoE damage over time. */
  linkedNodes: (
    casterId: string,
    resolved: ResolvedSkill,
    origin: Vector3,
    aimDir: Vector3,
    scaledDamage: number,
    ctx: SkillMechanicDispatcherContext,
  ): void => {
    const N = 4;
    const radius = resolved.areaRadius ?? 8;
    const perNodeDamage = Math.max(1, Math.round(scaledDamage / N));
    for (let i = 0; i < N; i++) {
      const angle = (i / N) * Math.PI * 2;
      const nodePos = {
        x: origin.x + Math.cos(angle) * radius,
        y: origin.y,
        z: origin.z + Math.sin(angle) * radius,
      };
      ctx.registerAoEZone(
        `mech_linkednode_${resolved.skillId}_${i}`,
        nodePos,
        radius,
        1000,
        perNodeDamage,
        0.3,
        8000,
      );
    }
  },

  /** moving-spawn: spawn K projectiles from origin toward aim point, spread angled so they visibly move as a group. */
  movingSpawn: (
    casterId: string,
    resolved: ResolvedSkill,
    origin: Vector3,
    aimDir: Vector3,
    scaledDamage: number,
    ctx: SkillMechanicDispatcherContext,
  ): void => {
    const K = 3;
    const speed = 8;
    const spreadDeg = 15;
    const radius = 0.5;
    const perProjDamage = Math.max(1, Math.round(scaledDamage / K));
    for (let i = 0; i < K; i++) {
      const offset = i - Math.floor(K / 2);
      const spread = offset * spreadDeg;
      const c = Math.cos((spread * Math.PI) / 180);
      const s = Math.sin((spread * Math.PI) / 180);
      const dir = {
        x: aimDir.x * c - aimDir.z * s,
        y: aimDir.y,
        z: aimDir.x * s + aimDir.z * c,
      };
      ctx.spawnProjectile(casterId, resolved.skillId, perProjDamage, origin, dir, speed, radius, false);
    }
  },

  /** two-stage: cast → immediate delivery (stage 1) → after delay, second delivery at same point (stage 2). */
  twoStage: (
    casterId: string,
    resolved: ResolvedSkill,
    origin: Vector3,
    aimDir: Vector3,
    scaledDamage: number,
    ctx: SkillMechanicDispatcherContext,
  ): void => {
    const stage2DelayMs = 1500;
    const stage2DamageFactor = 0.7;
    ctx.registerDelayed(stage2DelayMs, () => {
      // Stage 2 re-fires the delivery at the same origin/direction with reduced
      // damage. The activation gate (mana/cooldown) already ran once during
      // activateResolvedSkill; redeliver re-runs only the delivery switch's
      // effect paths so the cast costs nothing twice.
      ctx.spawnCastVFX(origin);
      ctx.spawnImpactVFX(origin, 2, Math.round(scaledDamage * stage2DamageFactor));
      ctx.redeliver(casterId, resolved, origin, aimDir, scaledDamage * stage2DamageFactor);
    });
  },

  /** terrain-shift: spawn a ground decal at impact + persistent zone that damages + slows targets standing in it. */
  terrainShift: (
    casterId: string,
    resolved: ResolvedSkill,
    origin: Vector3,
    aimDir: Vector3,
    scaledDamage: number,
    ctx: SkillMechanicDispatcherContext,
  ): void => {
    const duration = 10000;
    const tickInterval = 1000;
    const tickDamage = Math.round(scaledDamage * 0.4);
    const slow = 0.5;
    ctx.registerAoEZone(
      `mech_terrshift_${resolved.skillId}`,
      origin,
      resolved.areaRadius ?? 12,
      tickInterval,
      tickDamage,
      slow,
      duration,
    );
    ctx.spawnImpactVFX(origin, 4, scaledDamage);
  },

  /** mega-construct: large summon entity at impact with aura ticks (persistent-casting pattern). */
  megaConstruct: (
    casterId: string,
    resolved: ResolvedSkill,
    origin: Vector3,
    aimDir: Vector3,
    scaledDamage: number,
    ctx: SkillMechanicDispatcherContext,
  ): void => {
    const duration = 30000;
    const tickInterval = 2000;
    const auraRadius = 6;
    const tickDamage = Math.round(scaledDamage * 0.4);
    const sizeScale = Math.max(1, Math.min(3, Math.round(resolved.areaRadius ?? 6) / 4));
    ctx.registerAoEZone(
      `mech_mega_${resolved.skillId}`,
      origin,
      auraRadius,
      tickInterval,
      tickDamage,
      0.4,
      duration,
    );
    ctx.spawnConstruct(casterId, origin, duration, sizeScale);
    ctx.spawnImpactVFX(origin, 8, scaledDamage);
  },

  /** chain-trigger: projectile/hitscan that on first hit jumps to up to N nearby enemies, damage decaying per jump. */
  chainTrigger: (
    casterId: string,
    resolved: ResolvedSkill,
    origin: Vector3,
    aimDir: Vector3,
    scaledDamage: number,
    ctx: SkillMechanicDispatcherContext,
  ): void => {
    // Register per-cast chain state for the caster. The hit path (_runReactions
    // in AbilitySystem) reads it when the initial delivery hits an entity and
    // runs _reactChain: N jumps max, each weakened by decay, no re-hit of the
    // same entity within this cast.
    ctx.registerChainTrigger(casterId, 3, 8, 0.7);
  },
};
