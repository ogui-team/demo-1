import { describe, expect, it } from 'vitest';
import {
  EntityLifecycleManager,
  entityLifecycleManager,
  type EntityId,
} from '../../../client/src/1-kernel/ecs/EntityLifecycleManager';

describe('EntityLifecycleManager — construction', () => {
  it('defaults to 65536 capacity and zero alive', () => {
    const mgr = new EntityLifecycleManager();
    expect(mgr.maxEntities).toBe(65536);
    expect(mgr.aliveCountValue).toBe(0);
    expect(mgr.pendingDestructionCount).toBe(0);
  });

  it('accepts custom capacity', () => {
    const mgr = new EntityLifecycleManager({ maxEntities: 100 });
    expect(mgr.maxEntities).toBe(100);
  });

  it('rejects invalid capacity', () => {
    expect(() => new EntityLifecycleManager({ maxEntities: 0 })).toThrow();
    expect(() => new EntityLifecycleManager({ maxEntities: -5 })).toThrow();
  });
});

describe('EntityLifecycleManager — create / destroy / alive', () => {

  it('createEntity returns increasing ids', () => {
    const mgr = new EntityLifecycleManager();
    const a = mgr.createEntity();
    const b = mgr.createEntity();
    expect(typeof a).toBe('number');
    expect(b).toBeGreaterThan(a);
    expect(mgr.aliveCountValue).toBe(2);
    expect(mgr.isAlive(a)).toBe(true);
    expect(mgr.isAlive(b)).toBe(true);
  });

  it('destroyEntity marks dead and decrements alive count', () => {
    const mgr = new EntityLifecycleManager();
    const id = mgr.createEntity();
    expect(mgr.isAlive(id)).toBe(true);
    expect(mgr.destroyEntity(id)).toBe(true);
    expect(mgr.isAlive(id)).toBe(false);
    expect(mgr.aliveCountValue).toBe(0);
    expect(mgr.destroyEntity(id)).toBe(false); // already dead
  });

  it('destroyEntity rejects unknown / stale ids', () => {
    const mgr = new EntityLifecycleManager();
    expect(mgr.destroyEntity(99999)).toBe(false);
    expect(mgr.destroyEntity(0)).toBe(false);
  });

  it('getIndex / getGeneration split the packed id', () => {
    const mgr = new EntityLifecycleManager();
    const id = mgr.createEntity();
    expect(EntityLifecycleManager.indexOf(id)).toBe(mgr.getIndex(id));
    expect(EntityLifecycleManager.generationOf(id)).toBe(mgr.getGeneration(id));
    expect(id).toBe(EntityLifecycleManager.indexOf(id) | (EntityLifecycleManager.generationOf(id) << 20));
  });
});

describe('EntityLifecycleManager — generational recycling', () => {
  const mgr = new EntityLifecycleManager();

  it('destroying then recreating reuses the index with a bumped generation', () => {
    const id1 = mgr.createEntity(); // index 0, gen 0
    const index1 = EntityLifecycleManager.indexOf(id1);
    const gen1 = EntityLifecycleManager.generationOf(id1);
    mgr.destroyEntity(id1);
    mgr.processDeferredDestructions(() => {}); // recycle index
    expect(mgr.isAlive(id1)).toBe(false);

    const id2 = mgr.createEntity(); // reuses index 0, gen 1
    expect(EntityLifecycleManager.indexOf(id2)).toBe(index1);
    expect(EntityLifecycleManager.generationOf(id2)).toBe(gen1 + 1);
    expect(id2).not.toBe(id1);
    expect(mgr.isAlive(id2)).toBe(true);
    expect(mgr.isAlive(id1)).toBe(false); // stale
  });

  it('multiple destroy/create cycles keep bumping generation', () => {
    const id1 = mgr.createEntity();
    mgr.destroyEntity(id1);
    mgr.processDeferredDestructions(() => {});
    const id2 = mgr.createEntity();
    mgr.destroyEntity(id2);
    mgr.processDeferredDestructions(() => {});
    const id3 = mgr.createEntity();
    expect(EntityLifecycleManager.generationOf(id3)).toBe(
      EntityLifecycleManager.generationOf(id1) + 2,
    );
    expect(mgr.isAlive(id1)).toBe(false);
    expect(mgr.isAlive(id2)).toBe(false);
    expect(mgr.isAlive(id3)).toBe(true);
  });
});

describe('EntityLifecycleManager — deferred destruction', () => {
  const mgr = new EntityLifecycleManager();

  it('processDeferredDestructions invokes callback per queued entity', () => {
    const a = mgr.createEntity();
    const b = mgr.createEntity();
    const destroyed: EntityId[] = [];
    mgr.destroyEntity(a);
    mgr.destroyEntity(b);
    expect(mgr.pendingDestructionCount).toBe(2);
    // isAlive false immediately even before processing
    expect(mgr.isAlive(a)).toBe(false);
    expect(mgr.isAlive(b)).toBe(false);

    const count = mgr.processDeferredDestructions((eid) => destroyed.push(eid));
    expect(count).toBe(2);
    expect([...destroyed].sort()).toEqual([a, b]);
    expect(mgr.pendingDestructionCount).toBe(0);
    // Indices recycled: alive count back to 0
    expect(mgr.aliveCountValue).toBe(0);
  });

  it('recycled index is reusable after deferred processing', () => {
    const id = mgr.createEntity();
    mgr.destroyEntity(id);
    mgr.processDeferredDestructions(() => {});
    const id2 = mgr.createEntity();
    expect(EntityLifecycleManager.indexOf(id2)).toBe(EntityLifecycleManager.indexOf(id));
    expect(EntityLifecycleManager.generationOf(id2)).toBe(
      EntityLifecycleManager.generationOf(id) + 1,
    );
  });
});

describe('EntityLifecycleManager — aliases / clear', () => {
  const mgr = new EntityLifecycleManager();

  it('spawnEntity / retireEntity are aliases', () => {
    const id = mgr.spawnEntity();
    expect(mgr.isAlive(id)).toBe(true);
    expect(mgr.retireEntity(id)).toBe(true);
    expect(mgr.isAlive(id)).toBe(false);
  });

  it('clear removes all entities', () => {
    mgr.createEntity();
    mgr.createEntity();
    expect(mgr.aliveCountValue).toBe(2);
    mgr.clear();
    expect(mgr.aliveCountValue).toBe(0);
    expect(mgr.pendingDestructionCount).toBe(0);
  });

  it('ids created after clear are fresh (generation reset)', () => {
    mgr.clear();
    const id = mgr.createEntity();
    expect(EntityLifecycleManager.generationOf(id)).toBe(0);
    expect(mgr.isAlive(id)).toBe(true);
  });
});

describe('EntityLifecycleManager — SMI safety', () => {
  it('ids are SMI integers (31-bit signed range)', () => {
    const mgr = new EntityLifecycleManager();
    const id = mgr.createEntity();
    expect(Number.isInteger(id)).toBe(true);
    expect(id).toBeGreaterThanOrEqual(0);
    expect(id).toBeLessThan(1 << 30);
  });
});

describe('entityLifecycleManager singleton', () => {
  it('is an EntityLifecycleManager', () => {
    expect(entityLifecycleManager).toBeInstanceOf(EntityLifecycleManager);
  });
});
