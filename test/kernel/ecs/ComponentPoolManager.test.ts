import { describe, expect, it } from 'vitest';
import {
  ComponentPoolManager,
  componentPoolManager,
  type ComponentField,
  type ComponentTypeId,
} from '../../../client/src/1-kernel/ecs/ComponentPoolManager';

const POSITION: ComponentField[] = [
  { name: 'x', type: 'f32' },
  { name: 'y', type: 'f32' },
  { name: 'z', type: 'f32' },
];
const COMBAT: ComponentField[] = [
  { name: 'hp', type: 'f32' },
  { name: 'maxHp', type: 'f32' },
  { name: 'armor', type: 'i32' },
];

describe('ComponentPoolManager — registration', () => {
  const mgr = new ComponentPoolManager();

  it('registers a component type and returns its pool', () => {
    const pool = mgr.registerComponent(1 as ComponentTypeId, POSITION);
    expect(pool.typeId).toBe(1);
    expect(pool.size).toBe(0);
    expect(mgr.getPool(1 as ComponentTypeId)).toBe(pool);
  });

  it('rejects duplicate registration', () => {
    mgr.registerComponent(2 as ComponentTypeId, POSITION);
    expect(() => mgr.registerComponent(2 as ComponentTypeId, POSITION)).toThrow(/already registered/);
  });

  it('getPool returns undefined for unregistered type', () => {
    expect(mgr.getPool(999 as ComponentTypeId)).toBeUndefined();
  });
});

describe('ComponentPool — set / get / has / remove', () => {
  const mgr = new ComponentPoolManager();
  const pool = mgr.registerComponent(10 as ComponentTypeId, POSITION);

  it('set then get returns the values', () => {
    pool.set(5, { x: 1, y: 2, z: 3 });
    expect(pool.has(5)).toBe(true);
    const got = pool.get(5);
    expect(got).toEqual({ x: 1, y: 2, z: 3 });
  });

  it('get returns undefined for absent entity', () => {
    expect(pool.get(42)).toBeUndefined();
    expect(pool.has(42)).toBe(false);
  });

  it('getInto reads into a supplied object (allocation-free)', () => {
    pool.set(6, { x: 7, y: 8, z: 9 });
    const out: Record<string, number> = {};
    expect(pool.getInto(6, out)).toBe(true);
    expect(out).toEqual({ x: 7, y: 8, z: 9 });
    expect(pool.getInto(999, out)).toBe(false);
  });

  it('overwriting updates values', () => {
    pool.set(5, { x: 1, y: 2, z: 3 });
    pool.set(5, { x: 100 });
    const got = pool.get(5)!;
    expect(got.x).toBe(100);
    expect(got.y).toBe(2);
    expect(got.z).toBe(3);
  });

  it('remove removes the entity', () => {
    pool.set(5, { x: 1, y: 2, z: 3 });
    expect(pool.remove(5)).toBe(true);
    expect(pool.has(5)).toBe(false);
    expect(pool.get(5)).toBeUndefined();
    expect(pool.remove(5)).toBe(false); // already gone
  });

  it('size reflects live entities', () => {
    pool.clear();
    expect(pool.size).toBe(0);
    pool.set(1, { x: 0, y: 0, z: 0 });
    pool.set(2, { x: 0, y: 0, z: 0 });
    expect(pool.size).toBe(2);
    pool.remove(1);
    expect(pool.size).toBe(1);
  });
});

describe('ComponentPool — entities iteration / forEach', () => {
  const mgr = new ComponentPoolManager();
  const pool = mgr.registerComponent(11 as ComponentTypeId, POSITION);

  beforeEach(() => {
    pool.clear();
    pool.set(10, { x: 1, y: 2, z: 3 });
    pool.set(20, { x: 4, y: 5, z: 6 });
    pool.set(30, { x: 7, y: 8, z: 9 });
  });

  it('entities returns live ids', () => {
    const ids = [...pool.entities].sort();
    expect(ids).toEqual([10, 20, 30]);
  });

  it('forEach invokes callback per entity', () => {
    const seen: number[] = [];
    pool.forEach((eid, vals) => {
      seen.push(eid);
      expect(vals.x).toBeGreaterThanOrEqual(0);
    });
    expect(seen.sort()).toEqual([10, 20, 30]);
  });

  it('entitiesWith on manager returns live ids', () => {
    const ids = [...mgr.entitiesWith(11 as ComponentTypeId)].sort();
    expect(ids).toEqual([10, 20, 30]);
  });
});

describe('ComponentPoolManager — cross-pool independence', () => {
  const mgr = new ComponentPoolManager();
  const pPos = mgr.registerComponent(20 as ComponentTypeId, POSITION);
  const pCombat = mgr.registerComponent(21 as ComponentTypeId, COMBAT);

  it('an entity can carry components in multiple pools', () => {
    pPos.set(5, { x: 1, y: 2, z: 3 });
    pCombat.set(5, { hp: 100, maxHp: 100, armor: 5 });
    expect(pPos.has(5)).toBe(true);
    expect(pCombat.has(5)).toBe(true);
    expect(pCombat.get(5)).toEqual({ hp: 100, maxHp: 100, armor: 5 });
  });

  it('removeEntityFromAllPools purges everywhere', () => {
    pPos.set(5, { x: 1, y: 2, z: 3 });
    pCombat.set(5, { hp: 100, maxHp: 100, armor: 5 });
    expect(mgr.removeEntityFromAllPools(5)).toBe(2);
    expect(pPos.has(5)).toBe(false);
    expect(pCombat.has(5)).toBe(false);
  });

  it('forEach on manager works per type', () => {
    pPos.set(1, { x: 1, y: 0, z: 0 });
    pPos.set(2, { x: 2, y: 0, z: 0 });
    let count = 0;
    mgr.forEach(20 as ComponentTypeId, (eid, vals) => {
      count += 1;
      expect(vals.x).toBeGreaterThanOrEqual(0);
    });
    expect(count).toBe(2);
  });

  it('clear empties all pools', () => {
    mgr.clear();
    expect(pPos.size).toBe(0);
    expect(pCombat.size).toBe(0);
  });
});

describe('componentPoolManager singleton', () => {
  it('is a ComponentPoolManager', () => {
    expect(componentPoolManager).toBeInstanceOf(ComponentPoolManager);
  });
});
