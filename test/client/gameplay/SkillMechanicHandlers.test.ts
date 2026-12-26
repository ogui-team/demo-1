// @vitest-environment node

import { dispatchMechanic } from '../../../client/src/2-systems/gameplay/systems/gas/SkillMechanicDispatcher';

interface CallRecord {
  zones: Array<{
    id: string; center: any; radius: number; tickIntervalMs: number;
    tickDamage: number; tickSlow?: number; durationMs?: number;
  }>;
  projectiles: Array<{ direction: any; radius: number }>;
  delayed: Array<{ delayMs: number; fn: () => void }>;
  effects: Array<{ entityId: string; effectId: string; sourceId: string }>;
  constructs: Array<{ casterId: string; position: any; durationMs: number; sizeScale: number }>;
  redeliveries: Array<{ casterId: string; damage: number }>;
  chainRegistrations: Array<{ casterId: string; jumps: number; jumpRange: number; decay: number }>;
}

function makeCtx(rec: CallRecord) {
  return {
    effects: { hasTag: () => false, apply: () => {} },
    spawnProjectile: (cid: string, aid: string, damage: number, origin: any, dir: any, speed: number, radius: number, homing: boolean) => {
      rec.projectiles.push({ direction: dir, radius });
    },
    registerAoEZone: (id: string, center: any, radius: number, tickIntervalMs: number, tickDamage: number, tickSlow?: number, durationMs?: number) => {
      rec.zones.push({ id, center, radius, tickIntervalMs, tickDamage, tickSlow, durationMs });
    },
    applyEffect: (entityId: string, effectId: string, sourceId: string, magnitude?: number) => {
      rec.effects.push({ entityId, effectId, sourceId });
    },
    resolveCasterEntityId: (casterId: string) => casterId,
    getEntity: () => undefined,
    spawnCastVFX: () => {},
    spawnImpactVFX: () => {},
    registerDelayed: (delayMs: number, fn: () => void) => {
      rec.delayed.push({ delayMs, fn });
    },
    spawnConstruct: (casterId: string, position: any, durationMs: number, sizeScale: number) => {
      rec.constructs.push({ casterId, position, durationMs, sizeScale });
    },
    redeliver: (casterId: string, resolved: any, origin: any, aimDir: any, damage: number) => {
      rec.redeliveries.push({ casterId, damage });
    },
    registerChainTrigger: (casterId: string, jumps: number, jumpRange: number, decay: number) => {
      rec.chainRegistrations.push({ casterId, jumps, jumpRange, decay });
    },
    nowMs: () => 1000,
    activateSpiritWalk: () => {},
  } as any;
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
    damage: 40,
    range: 0,
    behaviorIds: [],
    behaviorMovement: [],
    behaviorTrigger: [],
    behaviorField: [],
    ...overrides,
  };
}

describe('SkillMechanicHandlers behavior specs', () => {
  it('linked-nodes registers 4 node zones with tick 1000ms, duration 8000ms, tickDamage = damage/4', () => {
    const rec: CallRecord = { zones: [], projectiles: [], delayed: [], effects: [], constructs: [], redeliveries: [], chainRegistrations: [] };
    const ctx = makeCtx(rec);
    const resolved = makeResolved({ mechanic: 'linked-nodes', areaRadius: 8, damage: 40 });
    const result = dispatchMechanic('caster', resolved, origin, aimDir, 40, ctx);
    expect(result.branch).toBe('linked-nodes');
    expect(rec.zones.length).toBe(4);
    for (const z of rec.zones) {
      expect(z.tickIntervalMs).toBe(1000);
      expect(z.durationMs).toBe(8000);
      expect(z.tickDamage).toBe(10); // 40/4
    }
  });

  it('linked-nodes falls back to radius 8 when areaRadius absent', () => {
    const rec: CallRecord = { zones: [], projectiles: [], delayed: [], effects: [], constructs: [], redeliveries: [], chainRegistrations: [] };
    const ctx = makeCtx(rec);
    const resolved = makeResolved({ mechanic: 'linked-nodes' });
    dispatchMechanic('caster', resolved, origin, aimDir, 20, ctx);
    expect(rec.zones.length).toBe(4);
    for (const z of rec.zones) {
      expect(z.radius).toBe(8);
    }
  });

  it('moving-spawn spawns 3 projectiles', () => {
    const rec: CallRecord = { zones: [], projectiles: [], delayed: [], effects: [], constructs: [], redeliveries: [], chainRegistrations: [] };
    const ctx = makeCtx(rec);
    const resolved = makeResolved({ mechanic: 'moving-spawn', damage: 30 });
    const result = dispatchMechanic('caster', resolved, origin, aimDir, 30, ctx);
    expect(result.branch).toBe('moving-spawn');
    expect(rec.projectiles.length).toBe(3);
  });

  it('two-stage schedules stage 2 after 1500ms and re-delivers with reduced damage', () => {
    const rec: CallRecord = { zones: [], projectiles: [], delayed: [], effects: [], constructs: [], redeliveries: [], chainRegistrations: [] };
    const ctx = makeCtx(rec);
    const resolved = makeResolved({ mechanic: 'two-stage', damage: 40 });
    const result = dispatchMechanic('caster', resolved, origin, aimDir, 40, ctx);
    expect(result.branch).toBe('two-stage');
    expect(rec.delayed.length).toBe(1);
    expect(rec.delayed[0].delayMs).toBe(1500);
    // Execute the delayed callback to advance stage 2
    rec.delayed[0].fn();
    expect(rec.redeliveries.length).toBe(1);
    expect(rec.redeliveries[0].damage).toBe(28); // 40 * 0.7
  });

  it('terrain-shift registers a zone with duration 10000ms, tick 1000ms, tickDamage = damage*0.4, slow 0.5', () => {
    const rec: CallRecord = { zones: [], projectiles: [], delayed: [], effects: [], constructs: [], redeliveries: [], chainRegistrations: [] };
    const ctx = makeCtx(rec);
    const resolved = makeResolved({ mechanic: 'terrain-shift', damage: 40 });
    const result = dispatchMechanic('caster', resolved, origin, aimDir, 40, ctx);
    expect(result.branch).toBe('terrain-shift');
    expect(rec.zones.length).toBe(1);
    const z = rec.zones[0];
    expect(z.durationMs).toBe(10000);
    expect(z.tickIntervalMs).toBe(1000);
    expect(z.tickDamage).toBe(16); // 40*0.4
    expect(z.tickSlow).toBe(0.5);
  });

  it('mega-construct spawns a construct with duration 30000ms and registers aura zone', () => {
    const rec: CallRecord = { zones: [], projectiles: [], delayed: [], effects: [], constructs: [], redeliveries: [], chainRegistrations: [] };
    const ctx = makeCtx(rec);
    const resolved = makeResolved({ mechanic: 'mega-construct', areaRadius: 8, damage: 40 });
    const result = dispatchMechanic('caster', resolved, origin, aimDir, 40, ctx);
    expect(result.branch).toBe('mega-construct');
    expect(rec.zones.length).toBe(1);
    const z = rec.zones[0];
    expect(z.durationMs).toBe(30000);
    expect(z.tickIntervalMs).toBe(2000);
    expect(z.tickDamage).toBe(16); // 40*0.4
    expect(rec.constructs.length).toBe(1);
    expect(rec.constructs[0].durationMs).toBe(30000);
    expect(rec.constructs[0].sizeScale).toBeGreaterThan(0);
  });

  it('chain-trigger registers chain state with 3 jumps, jumpRange 8, decay 0.7', () => {
    const rec: CallRecord = { zones: [], projectiles: [], delayed: [], effects: [], constructs: [], redeliveries: [], chainRegistrations: [] };
    const ctx = makeCtx(rec);
    const resolved = makeResolved({ mechanic: 'chain-trigger', damage: 50 });
    const result = dispatchMechanic('caster', resolved, origin, aimDir, 50, ctx);
    expect(result.branch).toBe('chain-trigger');
    expect(rec.chainRegistrations.length).toBe(1);
    const reg = rec.chainRegistrations[0];
    expect(reg.jumps).toBe(3);
    expect(reg.jumpRange).toBe(8);
    expect(reg.decay).toBe(0.7);
  });

  it('unknown mechanic returns none', () => {
    const rec: CallRecord = { zones: [], projectiles: [], delayed: [], effects: [], constructs: [], redeliveries: [], chainRegistrations: [] };
    const ctx = makeCtx(rec);
    const resolved = makeResolved({ mechanic: 'unknown' as unknown as string });
    const result = dispatchMechanic('caster', resolved, origin, aimDir, 10, ctx);
    expect(result.branch).toBe('none');
  });
});
