import { describe, expect, it, beforeEach } from 'vitest';
import { proceduralEntitySuppression } from '../../../client/src/1-kernel/core/world/ProceduralEntitySuppression';
import { WorldSeed } from '../../../client/src/0-foundation/public-api';

beforeEach(() => {
  WorldSeed._resetForTesting();
  WorldSeed.setSeed(12345);
  proceduralEntitySuppression.clear();
});

describe('ProceduralEntitySuppression', () => {
  it('suppresses a coordinate and reports it suppressed', () => {
    const token = proceduralEntitySuppression.suppressAt(10, 20, 'tree');

    expect(proceduralEntitySuppression.isSuppressedAt(10, 20)).toBe(true);
    expect(proceduralEntitySuppression.isSuppressedAt(11, 21)).toBe(false);
    expect(proceduralEntitySuppression.count).toBe(1);

    const record = proceduralEntitySuppression.getSuppressionAt(10, 20);
    expect(record).toBeDefined();
    expect(record?.token).toBe(token);
    expect(record?.entityType).toBe('tree');
  });

  it('suppresses by entity id', () => {
    const token = proceduralEntitySuppression.suppressEntity('ent_1', 5, 5, 'mob');

    expect(proceduralEntitySuppression.isEntitySuppressed('ent_1')).toBe(true);
    expect(proceduralEntitySuppression.isSuppressedAt(5, 5)).toBe(true);
    expect(proceduralEntitySuppression.getSuppressionAt(5, 5)?.token).toBe(token);
  });

  it('unsuppresses a coordinate', () => {
    proceduralEntitySuppression.suppressAt(10, 20, 'tree');
    expect(proceduralEntitySuppression.isSuppressedAt(10, 20)).toBe(true);

    const removed = proceduralEntitySuppression.unsuppressAt(10, 20);
    expect(removed).toBe(true);
    expect(proceduralEntitySuppression.isSuppressedAt(10, 20)).toBe(false);
    expect(proceduralEntitySuppression.count).toBe(0);
  });

  it('unsuppresses by entity id', () => {
    proceduralEntitySuppression.suppressEntity('ent_1', 5, 5, 'mob');
    expect(proceduralEntitySuppression.isEntitySuppressed('ent_1')).toBe(true);

    const removed = proceduralEntitySuppression.unsuppressEntity('ent_1');
    expect(removed).toBe(true);
    expect(proceduralEntitySuppression.isEntitySuppressed('ent_1')).toBe(false);
    expect(proceduralEntitySuppression.isSuppressedAt(5, 5)).toBe(false);
  });

  it('unsuppress returns false for unknown coordinate / entity', () => {
    expect(proceduralEntitySuppression.unsuppressAt(1, 2)).toBe(false);
    expect(proceduralEntitySuppression.unsuppressEntity('nope')).toBe(false);
  });

  it('clear removes all suppressions', () => {
    proceduralEntitySuppression.suppressAt(1, 2, 'tree');
    proceduralEntitySuppression.suppressEntity('e', 3, 4, 'rock');
    expect(proceduralEntitySuppression.count).toBe(2);
    proceduralEntitySuppression.clear();
    expect(proceduralEntitySuppression.count).toBe(0);
    expect(proceduralEntitySuppression.getSuppressions()).toHaveLength(0);
  });

  it('allocates deterministic tokens for the same seed and order', () => {
    const a = proceduralEntitySuppression.suppressAt(10, 20, 'tree');
    proceduralEntitySuppression.clear();
    WorldSeed._resetForTesting();
    WorldSeed.setSeed(12345);
    const b = proceduralEntitySuppression.suppressAt(10, 20, 'tree');
    expect(a).toBe(b);
  });

  it('allocates different tokens for different seeds', () => {
    const a = proceduralEntitySuppression.suppressAt(10, 20, 'tree');
    proceduralEntitySuppression.clear();
    WorldSeed._resetForTesting();
    WorldSeed.setSeed(99999);
    const b = proceduralEntitySuppression.suppressAt(10, 20, 'tree');
    expect(a).not.toBe(b);
  });
});
