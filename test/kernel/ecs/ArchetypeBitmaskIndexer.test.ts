import { describe, expect, it } from 'vitest';
import {
  ArchetypeBitmaskIndexer,
  archetypeBitmaskIndexer,
  type ComponentTypeId,
} from '../../../client/src/1-kernel/ecs/ArchetypeBitmaskIndexer';

const POSITION = 0 as ComponentTypeId;
const VELOCITY = 1 as ComponentTypeId;
const COMBAT = 2 as ComponentTypeId;
const RENDER = 3 as ComponentTypeId;

describe('ArchetypeBitmaskIndexer — registration / mask', () => {
  const idx = new ArchetypeBitmaskIndexer();

  beforeEach(() => idx.clear());

  it('starts empty', () => {
    expect(idx.entityCount).toBe(0);
    expect(idx.archetypeCount).toBe(0);
  });

  it('addComponent sets a bit and tracks the entity', () => {
    idx.addComponent(1, POSITION);
    expect(idx.has(1)).toBe(true);
    expect(idx.getMask(1)).toBe(1 << 0);
    expect(idx.hasAll(1, 1 << POSITION)).toBe(true);
    expect(idx.hasAny(1, 1 << POSITION)).toBe(true);
  });

  it('addComponent on same type is idempotent', () => {
    idx.addComponent(2, VELOCITY);
    idx.addComponent(2, VELOCITY);
    expect(idx.entityCount).toBe(1);
    expect(idx.getMask(2)).toBe(1 << 1);
  });

  it('multiple components combine into one mask', () => {
    idx.addComponent(3, POSITION);
    idx.addComponent(3, COMBAT);
    expect(idx.getMask(3)).toBe((1 << 0) | (1 << 2));
    expect(idx.hasAll(3, 1 << POSITION)).toBe(true);
    expect(idx.hasAll(3, 1 << COMBAT)).toBe(true);
    expect(idx.hasAll(3, 1 << VELOCITY)).toBe(false);
  });

  it('removeComponent clears the bit', () => {
    idx.addComponent(4, POSITION);
    idx.addComponent(4, COMBAT);
    idx.removeComponent(4, COMBAT);
    expect(idx.getMask(4)).toBe(1 << 0);
    expect(idx.hasAll(4, 1 << COMBAT)).toBe(false);
    expect(idx.hasAny(4, 1 << POSITION)).toBe(true);
  });

  it('removeEntity untracks the entity', () => {
    idx.addComponent(5, POSITION);
    expect(idx.removeEntity(5)).toBe(true);
    expect(idx.has(5)).toBe(false);
    expect(idx.entityCount).toBe(0);
    expect(idx.removeEntity(5)).toBe(false);
  });

  it('setMask replaces the whole archetype', () => {
    idx.addComponent(6, POSITION);
    idx.setMask(6, (1 << 1) | (1 << 3)); // VELOCITY | RENDER
    expect(idx.getMask(6)).toBe((1 << 1) | (1 << 3));
    expect(idx.hasAll(6, 1 << POSITION)).toBe(false);
    expect(idx.hasAll(6, 1 << VELOCITY)).toBe(true);
    expect(idx.hasAny(6, 1 << RENDER)).toBe(true);
  });

  it('rejects out-of-range typeIds', () => {
    expect(() => idx.addComponent(7, 32 as ComponentTypeId)).toThrow(/out of range/);
    expect(() => idx.addComponent(7, -1 as ComponentTypeId)).toThrow(/out of range/);
  });
});

describe('ArchetypeBitmaskIndexer — queries', () => {
  const idx = new ArchetypeBitmaskIndexer();

  beforeEach(() => {
    idx.clear();
    // ent 1: POSITION
    // ent 2: POSITION | COMBAT
    // ent 3: VELOCITY | RENDER
    // ent 4: POSITION | VELOCITY | COMBAT | RENDER (all)
    idx.addComponent(1, POSITION);
    idx.addComponent(2, POSITION);
    idx.addComponent(2, COMBAT);
    idx.addComponent(3, VELOCITY);
    idx.addComponent(3, RENDER);
    idx.addComponent(4, POSITION);
    idx.addComponent(4, VELOCITY);
    idx.addComponent(4, COMBAT);
    idx.addComponent(4, RENDER);
  });

  it('entitiesWithMask returns exact archetype match O(1)', () => {
    const posOnly = idx.entitiesWithMask(1 << 0);
    expect([...posOnly].sort()).toEqual([1]);

    const posCombat = idx.entitiesWithMask((1 << 0) | (1 << 2));
    expect([...posCombat].sort()).toEqual([2]);

    const all = idx.entitiesWithMask((1 << 0) | (1 << 1) | (1 << 2) | (1 << 3));
    expect([...all].sort()).toEqual([4]);
  });

  it('queryEntitiesWithAll returns superset matches', () => {
    // entities with POSITION: 1, 2, 4
    const pos = idx.queryEntitiesWithAll(1 << POSITION);
    expect([...pos].sort()).toEqual([1, 2, 4]);

    // entities with POSITION & COMBAT: 2, 4
    const posCombat = idx.queryEntitiesWithAll((1 << POSITION) | (1 << COMBAT));
    expect([...posCombat].sort()).toEqual([2, 4]);

    // entities with all four: 4
    const allFour = idx.queryEntitiesWithAll((1 << 0) | (1 << 1) | (1 << 2) | (1 << 3));
    expect([...allFour].sort()).toEqual([4]);
  });

  it('queryEntitiesWithAny returns partial matches', () => {
    // entities with RENDER: 3, 4
    const render = idx.queryEntitiesWithAny(1 << RENDER);
    expect([...render].sort()).toEqual([3, 4]);

    // entities with VELOCITY: 3, 4
    const vel = idx.queryEntitiesWithAny(1 << VELOCITY);
    expect([...vel].sort()).toEqual([3, 4]);
  });

  it('queryEntitiesWithNone returns complement', () => {
    // entities without COMBAT: 1, 3
    const noCombat = idx.queryEntitiesWithNone(1 << COMBAT);
    expect([...noCombat].sort()).toEqual([1, 3]);
  });

  it('queries return empty set when nothing matches', () => {
    expect(idx.queryEntitiesWithAll(1 << RENDER).size).toBe(2); // 3, 4
    expect(idx.queryEntitiesWithAll((1 << 0) | (1 << 1) | (1 << 2) | (1 << 3)).size).toBe(1);
    expect(idx.queryEntitiesWithAny(1 << 31).size).toBe(0); // no such bit set
  });

  it('masks lists distinct archetypes', () => {
    const masks = idx.masks.sort((a, b) => a - b);
    expect(masks).toHaveLength(4);
  });
});

describe('archetypeBitmaskIndexer singleton', () => {
  it('is an ArchetypeBitmaskIndexer', () => {
    expect(archetypeBitmaskIndexer).toBeInstanceOf(ArchetypeBitmaskIndexer);
  });
});
