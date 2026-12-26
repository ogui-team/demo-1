/**
 * SkillSelfDelivery.ts
 *
 * `case 'self'` delivery for resolved skill builds.
 *
 * The AbilitySystem delivery switch (projectile / hitscan / area / beam /
 * summon) previously had NO 'self' case: ~32 self-delivery skills (30 marathon
 * portal skills plus spirit-walk / curse-of-one / illusionist) spent mana and
 * cooldown and then silently did nothing. This module restores intended
 * behaviour without altering tuning (see docs/tome-marathon-behavior-plan.md §5).
 *
 * Branches ONLY on `resolved.behaviorMovement` payloads + the archetype tag +
 * behavior ids — never on skillId (AGENTS.md §3: one mapping, one owner). The
 * archetype comes from the definition tags via `archetypeForDefinition`, which
 * means a new portal-like archetype needs no dispatcher change.
 *
 * Layer: 2-systems/gameplay. Imports shared-contracts and 1-kernel types only.
 */

import type { Vector3 } from '@engine/1-kernel/core/public-api';
import type { ResolvedSkill } from '@shared/contracts';
import type { AbilityEntityAdapter, EffectSystemAdapter } from './AbilitySystemTypes';

/** Fallback blink range (metres) when the build carries no positive range. */
const PORTAL_BLINK_FALLBACK_RANGE = 15;

/** Dependencies injected by AbilitySystem — keeps this module pure and testable. */
export interface SelfDeliveryContext {
  /** Resolves the caster's live entity id (null in headless tests). */
  readonly resolveCasterEntityId: (casterId: string) => string | null;
  readonly getEntity: (entityId: string) => AbilityEntityAdapter | undefined;
  readonly effects: EffectSystemAdapter;
  /** Cast telegraph VFX at a position. */
  readonly spawnCastVFX: (position: Vector3) => void;
  /** Impact burst VFX at a position. */
  readonly spawnImpactVFX: (position: Vector3, defaultSize?: number, damage?: number) => void;
  /** Spirit-walk activation — MovementTechniqueSystem.activateSpiritWalk. */
  readonly activateSpiritWalk: (entityId: string, durationMs: number, nowMs: number) => void;
  /** Monotonic engine time in ms. */
  readonly nowMs: () => number;
}

/** Which branch executed — asserted by tests; never carries a skillId. */
export type SelfDeliveryBranch =
  | 'portal-blink'
  | 'spirit-walk'
  | 'untargetable'
  | 'movement-recoil'
  | 'cursed'
  | 'cast-vfx-only';

export interface SelfDeliveryResult {
  readonly branch: SelfDeliveryBranch;
  /** Blink destination when branch === 'portal-blink', else null. */
  readonly blinkTarget: Vector3 | null;
}

/**
 * Executes the 'self' delivery for a resolved skill build.
 *
 * Order of checks (first match wins):
 * 1. behaviorMovement payload 'spirit-walk'    → activate spirit walk
 * 2. behaviorMovement payload 'untargetable'   → apply untargetable effect
 * 3. behaviorMovement payload 'movement-recoil' → NOT handled here yet; the
 *    existing movement-intent path is ability-id keyed and has no generic
 *    recoil consumer, so recoil payloads fall through to the VFX branch rather
 *    than silently doing a half-impulse (see §8 risks in the behavior plan).
 * 4. behaviorIds contains 'cursed' (cursed-one-hp build) → apply curse
 * 5. archetype 'portal' (marathon portal skills) → blink to aim point
 * 6. none → cast VFX only, matching pre-existing self-skill behaviour
 */
export function executeSelfDelivery(
  casterId: string,
  resolved: ResolvedSkill,
  scaledDamage: number,
  origin: Vector3,
  aimDir: Vector3,
  ctx: SelfDeliveryContext,
): SelfDeliveryResult {
  const entityId = ctx.resolveCasterEntityId(casterId);
  const entity = entityId != null ? ctx.getEntity(entityId) : undefined;

  // ── 1. Behavior movement payloads (highest precedence — they describe HOW
  //       the caster changes, not where an effect lands) ─────────────────────
  for (const mod of resolved.behaviorMovement ?? []) {
    if (mod.type === 'spirit-walk') {
      if (entityId != null) {
        ctx.activateSpiritWalk(entityId, mod.untargetableMs, ctx.nowMs());
      }
      ctx.spawnCastVFX(origin);
      return { branch: 'spirit-walk', blinkTarget: null };
    }
    if (mod.type === 'untargetable') {
      if (entityId != null) {
        ctx.effects.apply(entityId, 'untargetable', casterId, mod.durationMs);
      }
      ctx.spawnCastVFX(origin);
      return { branch: 'untargetable', blinkTarget: null };
    }
    // movement-recoil: no consumer in the self path yet — falls through.
  }

  // ── 2. Cursed build (curse-of-one death touch) ────────────────────────────
  if (resolved.behaviorIds.includes('cursed')) {
    if (entityId != null) {
      ctx.effects.apply(entityId, 'cursed', casterId, 1);
    }
    ctx.spawnCastVFX(origin);
    return { branch: 'cursed', blinkTarget: null };
  }

  // ── 3. Portal archetype → blink the caster toward the aim point ──────────
  if (resolved.archetype === 'portal' && entity) {
    const maxRange = resolved.range > 0 ? resolved.range : PORTAL_BLINK_FALLBACK_RANGE;
    const target: Vector3 = {
      x: origin.x + aimDir.x * maxRange,
      y: origin.y + aimDir.y * maxRange,
      z: origin.z + aimDir.z * maxRange,
    };
    entity.setPosition(target);
    // VFX at both ends so the blink reads as travel, not a teleport glitch.
    ctx.spawnImpactVFX(origin, 0, scaledDamage);
    ctx.spawnImpactVFX(target, 0, scaledDamage);
    return { branch: 'portal-blink', blinkTarget: target };
  }

  // ── 4. Self skill without payloads: cast VFX only ─────────────────────────
  // Cast VFX has already been spawned by activateResolvedSkill before the
  // delivery switch runs; nothing more to do, and that is correct — these
  // skills are buffs whose effect arrives via behaviorIds consumers elsewhere.
  return { branch: 'cast-vfx-only', blinkTarget: null };
}
