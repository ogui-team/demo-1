/**
 * SkillSelfDelivery.test.ts
 *
 * B2 regression guard for the 'self' delivery case.
 *
 * Before the fix, the AbilitySystem delivery switch had no `case 'self'`:
 * ~32 self-delivery skills (30 marathon portal skills + spirit-walk /
 * curse-of-one / illusionist) spent mana and cooldown and silently did
 * nothing. These tests drive executeSelfDelivery directly through its
 * injected context — the same context AbilitySystem wires.
 *
 * Mutation check: removing the portal branch fails test 1+2; removing the
 * spirit-walk branch fails test 3; removing the untargetable branch fails
 * test 4; removing the cursed branch fails test 5.
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { executeSelfDelivery, type SelfDeliveryContext } from '../../../client/src/2-systems/gameplay/systems/gas/SkillSelfDelivery';
import type { ResolvedSkill } from '../../../packages/shared-contracts/src/gameplay/skillBuild';
import type { Vector3 } from '../../../client/src/1-kernel/core/public-api';

function makeResolved(overrides: Partial<ResolvedSkill> = {}): ResolvedSkill {
  return {
    skillId: 'test-self-skill' as never,
    revision: 0,
    deliveryType: 'self',
    castTimeMs: 500,
    manaCost: 10,
    cooldownMs: 1000,
    damage: 30,
    range: 20,
    projectileSpeed: 0,
    projectileRadius: 0,
    projectileCount: 1,
    areaRadius: 0,
    durationMs: 0,
    behaviorIds: [],
    mechanic: null,
    archetype: null,
    behaviorMovement: [],
    behaviorTrigger: [],
    behaviorField: [],
    ...overrides,
  };
}

interface CtxSpy {
  entityPositions: Map<string, Vector3>;
  appliedEffects: Array<{ entityId: string; effectId: string; sourceId: string; magnitude?: number }>;
  spiritWalkCalls: Array<{ entityId: string; durationMs: number; nowMs: number }>;
  castVFX: Vector3[];
  impactVFX: Array<{ pos: Vector3; size?: number; damage?: number }>;
  nowMs: number;
  ctx: SelfDeliveryContext;
  lastPosition: Vector3;
}

function makeCtx(entityExists = true, startingPos: Vector3 = { x: 0, y: 0, z: 0 }): CtxSpy {
  const entityPositions = new Map<string, Vector3>();
  const appliedEffects: CtxSpy['appliedEffects'] = [];
  const spiritWalkCalls: CtxSpy['spiritWalkCalls'] = [];
  const castVFX: Vector3[] = [];
  const impactVFX: CtxSpy['impactVFX'] = [];
  let lastPosition = startingPos;

  const ctx: SelfDeliveryContext = {
    resolveCasterEntityId: (id: string) => (entityExists ? id : null),
    getEntity: (id: string) => ({
      id,
      addComponent: () => undefined,
      getComponent: () => undefined,
      setPosition: (p: Vector3) => {
        entityPositions.set(id, p);
        lastPosition = p;
      },
      getPosition: () => lastPosition,
    }),
    effects: {
      hasTag: () => false,
      apply: (entityId: string, effectId: string, sourceId: string, magnitude?: number) => {
        appliedEffects.push({ entityId, effectId, sourceId, magnitude });
      },
    },
    spawnCastVFX: (pos: Vector3) => castVFX.push(pos),
    spawnImpactVFX: (pos: Vector3, size?: number, damage?: number) => impactVFX.push({ pos, size, damage }),
    activateSpiritWalk: (entityId: string, durationMs: number, nowMs: number) => spiritWalkCalls.push({ entityId, durationMs, nowMs }),
    nowMs: () => 12345,
  };

  return { ctx, entityPositions, appliedEffects, spiritWalkCalls, castVFX, impactVFX, nowMs: 12345, lastPosition };
}

describe('SkillSelfDelivery.executeSelfDelivery', () => {
  it('portal archetype blinks the caster to the aim point at range (mutation check: removing the branch fails)', () => {
    const spy = makeCtx();
    const resolved = makeResolved({ archetype: 'portal', range: 20 });
    const origin: Vector3 = { x: 0, y: 0, z: 0 };
    const aim: Vector3 = { x: 1, y: 0, z: 0 };
    const result = executeSelfDelivery('caster-1', resolved, 42, origin, aim, spy.ctx);
    expect(result.branch).toBe('portal-blink');
    expect(result.blinkTarget).toEqual({ x: 20, y: 0, z: 0 });
    // The entity was moved to the blink target.
    expect(spy.entityPositions.get('caster-1')).toEqual({ x: 20, y: 0, z: 0 });
    // VFX at both ends so the blink reads as travel.
    expect(spy.impactVFX.length).toBe(2);
    expect(spy.impactVFX[0].pos).toEqual(origin);
    expect(spy.impactVFX[1].pos).toEqual({ x: 20, y: 0, z: 0 });
  });

  it('portal blink clamps to the fallback range when the build carries range 0', () => {
    const spy = makeCtx();
    const resolved = makeResolved({ archetype: 'portal', range: 0 });
    const result = executeSelfDelivery('caster-1', resolved, 10, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, spy.ctx);
    expect(result.branch).toBe('portal-blink');
    expect(result.blinkTarget!.z).toBe(15); // PORTAL_BLINK_FALLBACK_RANGE
  });

  it('spirit-walk behavior movement activates spirit walk with the payload durations', () => {
    const spy = makeCtx();
    const resolved = makeResolved({
      behaviorMovement: [{ type: 'spirit-walk', untargetableMs: 3000, moveSpeedBonus: 0.5 }],
    });
    const result = executeSelfDelivery('caster-1', resolved, 0, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, spy.ctx);
    expect(result.branch).toBe('spirit-walk');
    expect(spy.spiritWalkCalls).toEqual([{ entityId: 'caster-1', durationMs: 3000, nowMs: 12345 }]);
  });

  it('untargetable behavior movement applies the untargetable effect with durationMs magnitude', () => {
    const spy = makeCtx();
    const resolved = makeResolved({
      behaviorMovement: [{ type: 'untargetable', durationMs: 2000 }],
    });
    const result = executeSelfDelivery('caster-1', resolved, 0, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, spy.ctx);
    expect(result.branch).toBe('untargetable');
    expect(spy.appliedEffects).toEqual([
      { entityId: 'caster-1', effectId: 'untargetable', sourceId: 'caster-1', magnitude: 2000 },
    ]);
  });

  it('cursed behavior id applies the cursed effect to the caster', () => {
    const spy = makeCtx();
    const resolved = makeResolved({ behaviorIds: ['cursed'] });
    const result = executeSelfDelivery('caster-1', resolved, 0, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, spy.ctx);
    expect(result.branch).toBe('cursed');
    expect(spy.appliedEffects.length).toBe(1);
    expect(spy.appliedEffects[0].effectId).toBe('cursed');
  });

  it('a self skill without payloads falls through to cast-vfx-only and moves nothing', () => {
    const spy = makeCtx();
    const resolved = makeResolved();
    const result = executeSelfDelivery('caster-1', resolved, 0, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 }, spy.ctx);
    expect(result.branch).toBe('cast-vfx-only');
    expect(spy.entityPositions.size).toBe(0);
    expect(spy.appliedEffects.length).toBe(0);
    expect(spy.spiritWalkCalls.length).toBe(0);
  });

  it('never branches on skillId: two different portal skills take the identical branch', () => {
    const spyA = makeCtx();
    const spyB = makeCtx();
    const a = executeSelfDelivery('caster-a', makeResolved({ archetype: 'portal', skillId: 'cinder-gate' as never }), 5, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, spyA.ctx);
    const b = executeSelfDelivery('caster-b', makeResolved({ archetype: 'portal', skillId: 'duskveil-passage' as never }), 5, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, spyB.ctx);
    expect(a.branch).toBe(b.branch);
    expect(a.blinkTarget).toEqual(b.blinkTarget);
  });
});
