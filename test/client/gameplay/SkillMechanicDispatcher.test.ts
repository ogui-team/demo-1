// @vitest-environment node

import { dispatchMechanic } from '../../../client/src/2-systems/gameplay/systems/gas/SkillMechanicDispatcher';

function makeCtx() {
  return {
    effects: { hasTag: () => false, apply: () => {} },
    spawnProjectile: () => {},
    registerAoEZone: () => {},
    applyEffect: () => {},
    resolveCasterEntityId: (casterId: string) => casterId,
    getEntity: () => undefined,
    spawnCastVFX: () => {},
    spawnImpactVFX: () => {},
    registerDelayed: () => {},
    spawnConstruct: () => {},
    redeliver: () => {},
    registerChainTrigger: () => {},
    nowMs: () => 1000,
    activateSpiritWalk: () => {},
  };
}

const origin = { x: 0, y: 0, z: 0 };
const aimDir = { x: 1, y: 0, z: 0 };

function makeResolved(overrides: Record<string, unknown> = {}): any {
  return {
    id: 'skill-test',
    skillId: 'skill_test_id',
    name: 'test',
    deliveryType: 'projectile',
    effectIds: [],
    castTimeMs: 0,
    manaCost: 0,
    cooldownMs: 1000,
    damage: 10,
    range: 0,
    behaviorIds: [],
    width: 0,
    height: 0,
    color: 0xffffff,
    projectileSpeed: 10,
    projectileRadius: 0.5,
    autoFire: false,
    behaviorMovement: [] as const,
    behaviorTrigger: [] as const,
    behaviorField: [] as const,
    ...overrides,
  };
}

describe('SkillMechanicDispatcher', () => {
  it('routes linked-nodes mechanic to its handler', () => {
    const ctx = makeCtx();
    const resolved = makeResolved({ mechanic: 'linked-nodes', areaRadius: 8 });
    const result = dispatchMechanic('caster', resolved, origin, aimDir, 20, ctx as any);
    expect(result.branch).toBe('linked-nodes');
    expect(result.blinkTarget).toBeNull();
  });

  it('routes moving-spawn mechanic to its handler', () => {
    const ctx = makeCtx();
    const resolved = makeResolved({ mechanic: 'moving-spawn' });
    const result = dispatchMechanic('caster', resolved, origin, aimDir, 30, ctx as any);
    expect(result.branch).toBe('moving-spawn');
  });

  it('routes two-stage mechanic to its handler', () => {
    const ctx = makeCtx();
    const resolved = makeResolved({ mechanic: 'two-stage' });
    const result = dispatchMechanic('caster', resolved, origin, aimDir, 40, ctx as any);
    expect(result.branch).toBe('two-stage');
  });

  it('routes terrain-shift mechanic to its handler', () => {
    const ctx = makeCtx();
    const resolved = makeResolved({ mechanic: 'terrain-shift' });
    const result = dispatchMechanic('caster', resolved, origin, aimDir, 50, ctx as any);
    expect(result.branch).toBe('terrain-shift');
  });

  it('routes mega-construct mechanic to its handler', () => {
    const ctx = makeCtx();
    const resolved = makeResolved({ mechanic: 'mega-construct' });
    const result = dispatchMechanic('caster', resolved, origin, aimDir, 60, ctx as any);
    expect(result.branch).toBe('mega-construct');
  });

  it('routes chain-trigger mechanic to its handler', () => {
    const ctx = makeCtx();
    const resolved = makeResolved({ mechanic: 'chain-trigger' });
    const result = dispatchMechanic('caster', resolved, origin, aimDir, 70, ctx as any);
    expect(result.branch).toBe('chain-trigger');
  });

  it('returns none for unrecognised mechanic', () => {
    const ctx = makeCtx();
    const resolved = makeResolved({ mechanic: 'unknown-mechanic' });
    const result = dispatchMechanic('caster', resolved, origin, aimDir, 10, ctx as any);
    expect(result.branch).toBe('none');
  });

  it('self-delivery runs first when deliveryType is self', () => {
    const ctx = makeCtx();
    const resolved = makeResolved({
      deliveryType: 'self',
      mechanic: 'linked-nodes',
    });
    const result = dispatchMechanic('caster', resolved, origin, aimDir, 10, ctx as any);
    expect(result.branch).toBe('self-delivery');
  });

  it('routes the same way for different skills sharing a mechanic tag', () => {
    const resolvedA = makeResolved({ skillId: 'skill_a', mechanic: 'moving-spawn' });
    const resolvedB = makeResolved({ skillId: 'skill_b', mechanic: 'moving-spawn' });
    const ctxA = makeCtx();
    const ctxB = makeCtx();
    const rA = dispatchMechanic('caster', resolvedA, origin, aimDir, 10, ctxA as any);
    const rB = dispatchMechanic('caster', resolvedB, origin, aimDir, 999, ctxB as any);
    expect(rA.branch).toBe(rB.branch);
    expect(rA.branch).toBe('moving-spawn');
  });
});
