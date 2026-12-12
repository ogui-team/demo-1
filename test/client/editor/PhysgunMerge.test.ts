// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { gameBus } from '../../../client/src/1-kernel/core/public-api';
import { WorldBuildService } from '../../../client/src/4-runtime/runtime/WorldBuildService';

function makeService(liveEntities: unknown[]) {
  const service = new WorldBuildService({
    sceneSerializationSystem: {
      serializeScene: () => ({ version: 1, savedAt: 0, entityCount: 0, entities: [] }),
    } as never,
    saveLoadManager: {
      serializeWorld: () => ({ entities: liveEntities }),
    } as never,
    sceneGraph: null,
    entityManager: null,
    entityRenderer: null,
  } as never);
  return service;
}

function entityData(id: string, x: number, y: number, z: number) {
  return {
    id,
    type: 'prop',
    active: true,
    transform: {
      position: { x, y, z },
      rotation: { x: 0, y: 0, z: 0 },
      scale: { x: 1, y: 1, z: 1 },
    },
    components: {},
  };
}

describe('physgun touched-merge on play->edit restore', () => {
  it('merges ONLY physgun-dropped entity transforms into the editor buffer', () => {
    const live = [entityData('propA', 9, 9, 9), entityData('propB', 7, 7, 7)];
    const service = makeService(live);
    const s = service as never as {
      activeWorldBuffer: unknown;
      mergePhysgunTouchedIntoBuffer(): number;
      physgunTouchedEntityIds: Set<string>;
    };
    s.activeWorldBuffer = {
      version: 'active-world-v2',
      reason: 'test',
      builtAt: 0,
      includeLights: true,
      prunedNodeIds: [],
      scene: { version: 1, savedAt: 0, entityCount: 0, entities: [] },
      runtimeWorld: { entities: [entityData('propA', 1, 1, 1), entityData('propB', 2, 2, 2)] },
      sceneRoot: new THREE.Group(),
      hasMeshGround: false,
    };

    gameBus.emit('PHYSGUN_ENTITY_DROPPED', { entityId: 'propA' });
    expect(s.physgunTouchedEntityIds.has('propA')).toBe(true);

    const merged = service['mergePhysgunTouchedIntoBuffer']();
    expect(merged).toBe(1);
    const buffer = s.activeWorldBuffer as { runtimeWorld: { entities: Array<{ id: string; transform: { position: { x: number } } }> } };
    const byId = new Map(buffer.runtimeWorld.entities.map((e) => [e.id, e]));
    expect(byId.get('propA')?.transform.position.x).toBe(9); // physgunned: merged
    expect(byId.get('propB')?.transform.position.x).toBe(2); // untouched: baseline kept
    expect(s.physgunTouchedEntityIds.size).toBe(0); // consumed
  });

  it('no physgun drops -> merge is a no-op', () => {
    const service = makeService([entityData('propA', 9, 9, 9)]);
    const s = service as never as { activeWorldBuffer: unknown; mergePhysgunTouchedIntoBuffer(): number };
    s.activeWorldBuffer = {
      version: 'active-world-v2',
      reason: 'test',
      builtAt: 0,
      includeLights: true,
      prunedNodeIds: [],
      scene: { version: 1, savedAt: 0, entityCount: 0, entities: [] },
      runtimeWorld: { entities: [entityData('propA', 1, 1, 1)] },
      sceneRoot: new THREE.Group(),
      hasMeshGround: false,
    };
    expect(service['mergePhysgunTouchedIntoBuffer']()).toBe(0);
    const buffer = s.activeWorldBuffer as { runtimeWorld: { entities: Array<{ transform: { position: { x: number } } }> } };
    expect(buffer.runtimeWorld.entities[0].transform.position.x).toBe(1);
  });
});
