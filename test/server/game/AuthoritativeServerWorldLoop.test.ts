// File: test/server/game/AuthoritativeServerWorldLoop.test.ts
// Unit tests for AuthoritativeServerWorldLoop

import { describe, expect, it } from 'vitest';
import { AuthoritativeServerWorldLoop } from '../../../server/src/game/AuthoritativeServerWorldLoop';
import { Vec3 } from '@shared/contracts';

// Mock Netcode
const mockNetcode = {
  broadcastBinary: vi.fn(),
};

const mockDb = {};

function createTestWorld() {
  return new AuthoritativeServerWorldLoop({
    netcode: mockNetcode as any,
    db: mockDb as any,
  });
}

describe('AuthoritativeServerWorldLoop', () => {
  it('should initialize with default values', () => {
    const world = createTestWorld();
    expect(world.currentTick).toBe(0);
    expect(world.entityCount).toBe(0);
    expect(world.tickRateHz).toBe(20);
  });

  it('should spawn entities', () => {
    const world = createTestWorld();
    const entityId = world.spawnEntity(
      'mob',
      { x: 100, y: 50, z: 200 },
      { x: 0, y: 0, z: 0 },
      { isMob: true, archetypeId: 'wolf' }
    );
    expect(entityId).toBe('entity_1');
    expect(world.entityCount).toBe(1);
    const entity = world.getEntity(entityId);
    expect(entity).toBeDefined();
    expect(entity!.type).toBe('mob');
    expect(entity!.isMob).toBe(true);
    expect(entity!.position).toEqual({ x: 100, y: 50, z: 200 });
    expect(entity!.health).toBe(100);
  });

  it('should destroy entities', () => {
    const world = createTestWorld();
    const id = world.spawnEntity('mob', { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { isMob: true });
    expect(world.entityCount).toBe(1);
    expect(world.destroyEntity(id)).toBe(true);
    expect(world.entityCount).toBe(0);
    expect(world.getEntity(id)).toBeUndefined();
  });

  it('should apply player input', () => {
    const world = createTestWorld();
    const id = world.spawnEntity(
      'player',
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: 0 },
      { isPlayer: true }
    );
    world.applyPlayerInput(id, {
      seq: 1,
      tick: 1,
      timestampSeconds: 0.016,
      forward: 1,
      right: 0,
      yaw: 0,
      pitch: 0,
      jump: false,
      fire: false,
    });
    const entity = world.getEntity(id)!;
    expect(entity.blackboard.get('lastInput')).toBeDefined();
    const input = entity.blackboard.get('lastInput') as any;
    expect(input.forward).toBe(1);
    expect(input.right).toBe(0);
  });

  it('should tick without errors', () => {
    const world = createTestWorld();
    world.spawnEntity('mob', { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { isMob: true });
    expect(() => world.tick(1000)).not.toThrow();
    expect(world.currentTick).toBe(1);
  });

  it('should broadcast snapshot on tick', () => {
    const world = createTestWorld();
    world.spawnEntity('mob', { x: 100, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { isMob: true });
    world.tick(1000);
    expect(mockNetcode.broadcastBinary).toHaveBeenCalled();
  });

  it('should handle empty world gracefully', () => {
    const world = createTestWorld();
    expect(() => world.tick(1000)).not.toThrow();
    expect(world.currentTick).toBe(1);
  });
});
