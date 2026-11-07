import { describe, expect, it, beforeEach } from 'vitest';
import { terrainFlattenZoneRegistry } from '../../../client/src/1-kernel/core/world/TerrainFlattenZoneRegistry';
import { WorldSeed } from '../../../client/src/0-foundation/public-api';

beforeEach(() => {
  WorldSeed._resetForTesting();
  WorldSeed.setSeed(12345);
  terrainFlattenZoneRegistry.clear();
});

describe('TerrainFlattenZoneRegistry', () => {
  it('registers a box flatten zone and reports points inside/outside', () => {
    const zoneId = terrainFlattenZoneRegistry.registerFlattenZone({
      type: 'box',
      centerX: 10,
      centerZ: 10,
      halfSizeX: 5,
      halfSizeZ: 5,
      targetHeight: 2,
    });

    expect(terrainFlattenZoneRegistry.isFlattenedAt(10, 10)).toBe(true);
    expect(terrainFlattenZoneRegistry.isFlattenedAt(5, 5)).toBe(true);
    expect(terrainFlattenZoneRegistry.isFlattenedAt(15, 15)).toBe(true);
    expect(terrainFlattenZoneRegistry.isFlattenedAt(16, 10)).toBe(false);
    expect(terrainFlattenZoneRegistry.count).toBe(1);

    const zone = terrainFlattenZoneRegistry.getFlattenZoneAt(10, 10);
    expect(zone).toBeDefined();
    expect(zone?.zoneId).toBe(zoneId);
    expect(zone?.targetHeight).toBe(2);
  });

  it('registers a radius flatten zone', () => {
    const zoneId = terrainFlattenZoneRegistry.registerFlattenZone({
      type: 'radius',
      centerX: 0,
      centerZ: 0,
      radius: 3,
      targetHeight: 1,
    });

    expect(terrainFlattenZoneRegistry.isFlattenedAt(0, 0)).toBe(true);
    expect(terrainFlattenZoneRegistry.isFlattenedAt(2, 0)).toBe(true);
    expect(terrainFlattenZoneRegistry.isFlattenedAt(3, 0)).toBe(true);
    expect(terrainFlattenZoneRegistry.isFlattenedAt(4, 0)).toBe(false);
    expect(terrainFlattenZoneRegistry.getFlattenHeightAt(0, 0)).toBe(1);
    expect(terrainFlattenZoneRegistry.getFlattenHeightAt(100, 100)).toBeUndefined();
  });

  it('getFlattenZoneAt returns undefined outside all zones', () => {
    expect(terrainFlattenZoneRegistry.getFlattenZoneAt(999, 999)).toBeUndefined();
  });

  it('unregisterFlattenZone removes a zone', () => {
    const zoneId = terrainFlattenZoneRegistry.registerFlattenZone({
      type: 'box',
      centerX: 0,
      centerZ: 0,
      halfSizeX: 2,
      halfSizeZ: 2,
      targetHeight: 0,
    });
    expect(terrainFlattenZoneRegistry.isFlattenedAt(0, 0)).toBe(true);

    const removed = terrainFlattenZoneRegistry.unregisterFlattenZone(zoneId);
    expect(removed).toBe(true);
    expect(terrainFlattenZoneRegistry.isFlattenedAt(0, 0)).toBe(false);
    expect(terrainFlattenZoneRegistry.count).toBe(0);
  });

  it('unregister returns false for unknown zone', () => {
    expect(terrainFlattenZoneRegistry.unregisterFlattenZone('nope')).toBe(false);
  });

  it('clear removes all zones', () => {
    terrainFlattenZoneRegistry.registerFlattenZone({
      type: 'box',
      centerX: 0,
      centerZ: 0,
      halfSizeX: 2,
      halfSizeZ: 2,
      targetHeight: 0,
    });
    terrainFlattenZoneRegistry.clear();
    expect(terrainFlattenZoneRegistry.count).toBe(0);
    expect(terrainFlattenZoneRegistry.getZones()).toHaveLength(0);
  });

  it('allocates deterministic zoneIds for the same seed and order', () => {
    const a = terrainFlattenZoneRegistry.registerFlattenZone({
      type: 'box',
      centerX: 1,
      centerZ: 2,
      halfSizeX: 1,
      halfSizeZ: 1,
      targetHeight: 0,
    });
    terrainFlattenZoneRegistry.clear();
    WorldSeed._resetForTesting();
    WorldSeed.setSeed(12345);
    const b = terrainFlattenZoneRegistry.registerFlattenZone({
      type: 'box',
      centerX: 1,
      centerZ: 2,
      halfSizeX: 1,
      halfSizeZ: 1,
      targetHeight: 0,
    });
    expect(a).toBe(b);
  });

  it('allocates different zoneIds for different seeds', () => {
    const a = terrainFlattenZoneRegistry.registerFlattenZone({
      type: 'box',
      centerX: 1,
      centerZ: 2,
      halfSizeX: 1,
      halfSizeZ: 1,
      targetHeight: 0,
    });
    terrainFlattenZoneRegistry.clear();
    WorldSeed._resetForTesting();
    WorldSeed.setSeed(99999);
    const b = terrainFlattenZoneRegistry.registerFlattenZone({
      type: 'box',
      centerX: 1,
      centerZ: 2,
      halfSizeX: 1,
      halfSizeZ: 1,
      targetHeight: 0,
    });
    expect(a).not.toBe(b);
  });
});
