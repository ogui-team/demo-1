import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { WallOpeningSystem } from '@engine/2-systems/gameplay/systems/world/WallOpeningSystem';

function makeSystem(root: THREE.Object3D, opening: unknown, frame: unknown): WallOpeningSystem {
  const entity = {
    id: 'w1',
    getComponent: (name: string) =>
      name === 'wallOpening' ? { data: { type: 'wallOpening', wall: { width: 4, height: 3, depth: 0.2 }, opening, frame } } : undefined,
  };
  const entityManager = {
    getEntity: () => entity,
    getEntities: () => [entity],
    onEntityCreated: () => () => {},
    onEntityUpdated: () => () => {},
  };
  const entityRenderer = { getMeshForEntity: () => root };
  const system = new WallOpeningSystem({ entityManager: entityManager as never, entityRenderer: entityRenderer as never });
  system.init({} as never);
  return system;
}

describe('WallOpeningSystem', () => {
  it('cuts the opening (segments + frame) and hides the box placeholder', () => {
    const root = new THREE.Mesh(new THREE.BoxGeometry(4, 3, 0.2), new THREE.MeshLambertMaterial());
    makeSystem(root, { x: 1.5, width: 1, height: 2, sill: 0 }, { thickness: 0.15 });

    const group = root.getObjectByName('wall_opening');
    expect(group, 'no wall_opening group').toBeTruthy();
    // 3 solid segments + 3 frame meshes.
    expect(group!.children.length).toBe(6);
    // The prefab's own box is hidden.
    expect((root.material as THREE.Material).visible).toBe(false);
  });

  it('does nothing without a wallOpening component', () => {
    const root = new THREE.Mesh(new THREE.BoxGeometry(4, 3, 0.2), new THREE.MeshLambertMaterial());
    const entity = { id: 'w2', getComponent: () => undefined };
    const system = new WallOpeningSystem({
      entityManager: { getEntity: () => entity, getEntities: () => [entity], onEntityCreated: () => () => {}, onEntityUpdated: () => () => {} } as never,
      entityRenderer: { getMeshForEntity: () => root } as never,
    });
    system.init({} as never);
    expect(root.getObjectByName('wall_opening')).toBeUndefined();
    expect((root.material as THREE.Material).visible).toBe(true);
  });
});