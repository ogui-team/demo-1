import { describe, expect, it, beforeEach } from 'vitest';
import { worldDeltaManager } from '../../../client/src/1-kernel/core/world/WorldDeltaManager';
import { WorldSeed } from '../../../client/src/0-foundation/public-api';
import type { Vector3 } from '../../../client/src/1-kernel/core/public-api';

beforeEach(() => {
  WorldSeed._resetForTesting();
  WorldSeed.setSeed(12345);
  worldDeltaManager.clear();
});

const position = (x: number, y: number, z: number): Vector3 => ({ x, y, z });

describe('WorldDeltaManager', () => {
  it('records a terrain edit and exposes it by id and by cell', () => {
    const deltaId = worldDeltaManager.recordTerrainEdit(10, 20, 3.5, 4);

    const delta = worldDeltaManager.getDelta(deltaId);
    expect(delta).toBeDefined();
    expect(delta?.kind).toBe('terrain_edit');
    expect((delta as { x: number; z: number }).x).toBe(10);
    expect((delta as { z: number }).z).toBe(20);
    expect((delta as { height: number }).height).toBe(3.5);

    const at = worldDeltaManager.terrainDeltasAt(10, 20);
    expect(at).toHaveLength(1);
    expect(at[0].deltaId).toBe(deltaId);
    expect(worldDeltaManager.count).toBe(1);
  });

  it('records an entity placement delta', () => {
    const deltaId = worldDeltaManager.recordEntityPlaced(
      'e_1',
      'tree',
      position(1, 2, 3),
      position(0, 0, 0),
      position(1, 1, 1),
    );

    const delta = worldDeltaManager.getDelta(deltaId);
    expect(delta?.kind).toBe('entity_placed');
    const placed = delta as { entityId: string; type: string; position: Vector3 };
    expect(placed.entityId).toBe('e_1');
    expect(placed.type).toBe('tree');
    expect(placed.position).toEqual(position(1, 2, 3));

    const byEntity = worldDeltaManager.entityDeltas('e_1');
    expect(byEntity).toHaveLength(1);
    expect(byEntity[0].kind).toBe('entity_placed');
  });

  it('records an entity deletion delta', () => {
    const deltaId = worldDeltaManager.recordEntityDeleted(
      'e_2',
      'rock',
      position(5, 0, 5),
    );

    const delta = worldDeltaManager.getDelta(deltaId);
    expect(delta?.kind).toBe('entity_deleted');
    const deleted = delta as { entityId: string; type: string };
    expect(deleted.entityId).toBe('e_2');
    expect(deleted.type).toBe('rock');

    const byEntity = worldDeltaManager.entityDeltas('e_2');
    expect(byEntity[0].kind).toBe('entity_deleted');
  });

  it('filters deltas by kind', () => {
    worldDeltaManager.recordTerrainEdit(0, 0, 0, 1);
    worldDeltaManager.recordEntityPlaced('a', 'tree', position(0, 0, 0), position(0, 0, 0), position(1, 1, 1));
    worldDeltaManager.recordEntityDeleted('b', 'rock', position(0, 0, 0));

    expect(worldDeltaManager.getTerrainDeltas()).toHaveLength(1);
    expect(worldDeltaManager.getPlacedEntities()).toHaveLength(1);
    expect(worldDeltaManager.getDeletedEntities()).toHaveLength(1);
    expect(worldDeltaManager.count).toBe(3);
  });

  it('terrainDeltasAt returns empty for a cell without deltas', () => {
    expect(worldDeltaManager.terrainDeltasAt(999, 999)).toHaveLength(0);
  });

  it('entityDeltas returns empty for an unknown entity', () => {
    expect(worldDeltaManager.entityDeltas('nope')).toHaveLength(0);
  });

  it('clear resets all deltas', () => {
    worldDeltaManager.recordTerrainEdit(0, 0, 0, 1);
    worldDeltaManager.clear();
    expect(worldDeltaManager.count).toBe(0);
    expect(worldDeltaManager.getDelta('whatever')).toBeUndefined();
  });

  it('allocates deterministic deltaIds for the same seed and operation order', () => {
    const first = worldDeltaManager.recordTerrainEdit(1, 2, 3, 4);
    worldDeltaManager.clear();
    WorldSeed._resetForTesting();
    WorldSeed.setSeed(12345);
    const second = worldDeltaManager.recordTerrainEdit(1, 2, 3, 4);
    expect(first).toBe(second);
  });

  it('allocates different deltaIds for different seeds', () => {
    const a = worldDeltaManager.recordTerrainEdit(1, 2, 3, 4);
    worldDeltaManager.clear();
    WorldSeed._resetForTesting();
    WorldSeed.setSeed(99999);
    const b = worldDeltaManager.recordTerrainEdit(1, 2, 3, 4);
    expect(a).not.toBe(b);
  });
});
