import { describe, expect, it, beforeEach } from 'vitest';
import {
  subMeshSwapRegistry,
  type RaceTierKey,
  NO_SUB_MESH,
} from '../../../client/src/1-kernel/entity/SubMeshSwapRegistry';

describe('SubMeshSwapRegistry', () => {
  const registry = subMeshSwapRegistry;
  const key: RaceTierKey = { raceId: 'human', tierId: 1 };

  beforeEach(() => {
    registry.clear();
  });

  it('registers and looks up default slots', () => {
    expect(registry.slotIdByName('helm')).toBe(0);
    expect(registry.slotIdByName('chest')).toBe(1);
    expect(registry.slotNameById(0)).toBe('helm');
    expect(registry.slotNameById(999)).toBeNull();
    expect(registry.slotCount).toBeGreaterThanOrEqual(8);
  });

  it('allocates fresh slots for new names', () => {
    const a = registry.allocateSlot('cape');
    const b = registry.allocateSlot('cape'); // idempotent by name
    expect(a).toBe(b);
    expect(registry.slotNameById(a)).toBe('cape');
  });

  it('authored sub-mesh index is per (race, tier, slot)', () => {
    registry.authorSubMeshIndex(key, 0, 5); // helm -> sub-mesh 5
    expect(registry.authoredSubMeshIndex(key, 0)).toBe(5);
    expect(registry.authoredSubMeshIndex(key, 1)).toBe(NO_SUB_MESH); // chest not authored
    // Different tier is independent.
    expect(registry.authoredSubMeshIndex({ raceId: 'human', tierId: 2 }, 0)).toBe(NO_SUB_MESH);
    // Different race is independent.
    expect(registry.authoredSubMeshIndex({ raceId: 'orc', tierId: 1 }, 0)).toBe(NO_SUB_MESH);
  });

  it('equip/unequip per entity per slot', () => {
    registry.equipSubMesh(1000, 0, 5);
    expect(registry.equippedSubMeshIndex(1000, 0)).toBe(5);
    expect(registry.equippedSubMeshIndex(1000, 1)).toBe(NO_SUB_MESH);
    // Other entities unaffected.
    expect(registry.equippedSubMeshIndex(1001, 0)).toBe(NO_SUB_MESH);

    registry.unequipSubMesh(1000, 0);
    expect(registry.equippedSubMeshIndex(1000, 0)).toBe(NO_SUB_MESH);
  });

  it('clearing an entity removes all its swaps', () => {
    registry.equipSubMesh(1000, 0, 5);
    registry.equipSubMesh(1000, 1, 3);
    registry.clearEntity(1000);
    expect(registry.equippedSubMeshIndex(1000, 0)).toBe(NO_SUB_MESH);
    expect(registry.equippedSubMeshIndex(1000, 1)).toBe(NO_SUB_MESH);
  });

  it('clearing all resets entity swap state', () => {
    registry.equipSubMesh(1000, 0, 5);
    expect(registry.entityCount).toBe(1);
    registry.clear();
    expect(registry.entityCount).toBe(0);
    expect(registry.equippedSubMeshIndex(1000, 0)).toBe(NO_SUB_MESH);
  });

  it('getEntitySwaps returns the entity map', () => {
    registry.equipSubMesh(1000, 0, 5);
    registry.equipSubMesh(1000, 2, 7);
    const swaps = registry.getEntitySwaps(1000);
    expect(swaps).toBeDefined();
    expect(swaps!.get(0)).toBe(5);
    expect(swaps!.get(2)).toBe(7);
    expect(registry.getEntitySwaps(999)).toBeUndefined();
  });

  it('getAuthoredKeys returns all authored race/tier combos', () => {
    registry.authorSubMeshIndex({ raceId: 'human', tierId: 1 }, 0, 1);
    registry.authorSubMeshIndex({ raceId: 'orc', tierId: 2 }, 1, 2);
    const keys = registry.getAuthoredKeys();
    expect(keys).toHaveLength(2);
    expect(keys.some((k) => k.raceId === 'human' && k.tierId === 1)).toBe(true);
    expect(keys.some((k) => k.raceId === 'orc' && k.tierId === 2)).toBe(true);
  });

  it('throws on unregistered slot id', () => {
    expect(() =>
      registry.authorSubMeshIndex(key, 99999, 1),
    ).toThrow(/not registered/);
  });

  it('rejects non-Smi ids', () => {
    expect(() =>
      registry.equipSubMesh(NaN as unknown as number, 0, 1),
    ).toThrow();
  });
});
