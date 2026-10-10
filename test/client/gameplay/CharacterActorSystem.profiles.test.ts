import { describe, expect, it, vi } from 'vitest'
import { CharacterActorSystem, type CharacterActorProfile } from '@engine/gameplay/game/CharacterActorSystem'
import type { Vector3 } from '@engine/1-kernel/core/public-api'

/**
 * Punkt 2's residual gap, closed: the bootstrap wires
 * `CharacterActorSystem` with `profiles: []`, and the
 * candidate collection answered that with a full
 * all-entities iteration — every entity fetched and
 * discarded at `resolveProfile`, every frame. A system
 * with nothing to match must cost nothing.
 *
 * These tests pin the three behaviours: the empty case
 * touches neither the world nor the partition, the wired
 * case queries the partition instead of the world, and
 * the actor motion itself (approach, stop, return) is
 * unchanged by the guard.
 */

interface FakeEntity {
  id: string;
  isActive: boolean;
  getPosition(): Vector3;
  setPosition(position: Vector3): void;
  getRotation(): Vector3;
  setRotation(rotation: Vector3): void;
}

function fakeEntity(id: string, x: number, z: number, yaw = 0): FakeEntity {
  let position = { x, y: 0, z };
  let rotation = { x: 0, y: yaw, z: 0 };
  return {
    id,
    isActive: true,
    getPosition: () => position,
    setPosition: (next) => { position = { ...next }; },
    getRotation: () => rotation,
    setRotation: (next) => { rotation = { ...next }; },
  };
}

function fakeManager(entities: FakeEntity[]) {
  return {
    getEntities: vi.fn(() => entities),
    getEntity: vi.fn((id: string) => entities.find((entity) => entity.id === id)),
  };
}

function fakePartition(relevantIds: string[] = []) {
  return {
    getRelevantEntityIds: vi.fn(() => relevantIds),
    markUsed: vi.fn(),
  };
}

function makeSystem(options: {
  entities: FakeEntity[];
  profiles?: CharacterActorProfile[];
  player?: FakeEntity | null;
  relevantIds?: string[];
}) {
  const manager = fakeManager(options.entities);
  const partition = fakePartition(options.relevantIds ?? []);
  const renderer = { syncEntity: vi.fn() };
  const system = new CharacterActorSystem({
    entityManager: manager,
    entityRenderer: renderer,
    getPlayerEntity: () => options.player ?? null,
    isEnabled: () => true,
    worldObjectAuthority: null,
    spatialPartition: partition,
    profiles: options.profiles ?? [],
  });
  return { system, manager, partition, renderer };
}

const PROFILE: CharacterActorProfile = {
  id: 'test_actor',
  moveSpeed: 1,
  detectionRange: 10,
  stopRange: 1,
  returnRange: 2,
  syncInterval: 0.5,
  matches: () => true,
};

describe('CharacterActorSystem profile wiring', () => {
  it('costs nothing without profiles: neither the world nor the partition is read', () => {
    const entities = [fakeEntity('a', 0, 0), fakeEntity('b', 1, 1), fakeEntity('c', 2, 2)];
    const { system, manager, partition, renderer } = makeSystem({
      entities,
      player: fakeEntity('player', 5, 5),
    });

    system.update(1 / 60);

    // The mutation this guards: the old code iterated every
    // entity and discarded it at resolveProfile.
    expect(manager.getEntities).not.toHaveBeenCalled();
    expect(partition.getRelevantEntityIds).not.toHaveBeenCalled();
    expect(renderer.syncEntity).not.toHaveBeenCalled();

    const diagnostics = system.getDiagnostics();
    expect(diagnostics.profileCount).toBe(0);
    expect(diagnostics.lastSpatialCandidates).toBe(0);
    expect(diagnostics.lastSpatialQueries).toBe(0);

    // And nothing moved.
    for (const entity of entities) {
      expect(entity.getPosition()).toEqual({ x: entity.id === 'a' ? 0 : entity.id === 'b' ? 1 : 2, y: 0, z: entity.id === 'a' ? 0 : entity.id === 'b' ? 1 : 2 });
    }
  });

  it('queries the spatial partition, not the world, when a profile exists', () => {
    const entity = fakeEntity('a', 0, 0);
    const player = fakeEntity('player', 5, 0);
    const { system, manager, partition } = makeSystem({
      entities: [entity],
      profiles: [PROFILE],
      player,
      relevantIds: ['a'],
    });

    system.update(1 / 60);

    // detectionRange 10 → the query reach is 10 + 4.
    expect(partition.getRelevantEntityIds).toHaveBeenCalledTimes(1);
    const [center, radius] = partition.getRelevantEntityIds.mock.calls[0];
    expect(center).toEqual({ x: 5, y: 0, z: 0 });
    expect(radius).toBe(14);
    // The spatial path replaced the all-entities iteration.
    expect(manager.getEntities).not.toHaveBeenCalled();
  });

  it('walks an in-range actor toward the player one move-speed step per update', () => {
    const entity = fakeEntity('a', 0, 0);
    const player = fakeEntity('player', 5, 0);
    const { system, renderer, partition } = makeSystem({
      entities: [entity],
      profiles: [PROFILE],
      player,
      relevantIds: ['a'],
    });

    // `update` clamps dt to 0.1 s (safeDt), so a dt of 1 still
    // moves one moveSpeed * 0.1 = 0.1 m step: dx = 5, distance = 5,
    // step = min(1 * 0.1, 5 - 1) = 0.1.
    system.update(1);

    expect(entity.getPosition()).toEqual({ x: 0.1, y: 0, z: 0 });
    // Facing the movement: yaw = atan2(-dx, -dz) = atan2(-5, 0).
    expect(entity.getRotation().y).toBeCloseTo(-Math.PI / 2, 10);
    expect(renderer.syncEntity).toHaveBeenCalledTimes(1);
    expect(partition.markUsed).toHaveBeenCalledWith('a');

    // And it converges to the stop range, then stops: 500 more
    // updates close the remaining 3.9 m at 0.1 m each and halt
    // one stopRange from the player.
    for (let i = 0; i < 500; i += 1) system.update(1);
    const finalPosition = entity.getPosition();
    expect(finalPosition.x).toBeCloseTo(4, 5);
    const distance = Math.hypot(5 - finalPosition.x, finalPosition.z);
    expect(distance).toBeCloseTo(1, 5);

    const before = entity.getPosition();
    system.update(1);
    expect(entity.getPosition()).toEqual(before);
  });

  it('stops at the stop range and leaves a player out of detection range alone', () => {
    // Already at the stop range AND facing the player (yaw =
    // atan2(-1, 0)): neither a step nor a turn is left to do.
    const atStop = fakeEntity('a', 4, 0, -Math.PI / 2);
    const player = fakeEntity('player', 5, 0);
    const atStopSystem = makeSystem({
      entities: [atStop],
      profiles: [PROFILE],
      player,
      relevantIds: ['a'],
    });
    atStopSystem.system.update(1);
    expect(atStop.getPosition()).toEqual({ x: 4, y: 0, z: 0 });
    expect(atStopSystem.renderer.syncEntity).not.toHaveBeenCalled();
    expect(atStopSystem.partition.markUsed).not.toHaveBeenCalled();

    // Player beyond detectionRange: the goal is home, and the
    // actor is already home — nothing to do.
    const far = fakeEntity('b', 0, 0);
    const farPlayer = fakeEntity('player', 50, 0);
    const farSystem = makeSystem({
      entities: [far],
      profiles: [PROFILE],
      player: farPlayer,
      relevantIds: ['b'],
    });
    farSystem.system.update(1);
    expect(far.getPosition()).toEqual({ x: 0, y: 0, z: 0 });
    expect(farSystem.renderer.syncEntity).not.toHaveBeenCalled();
  });
});
