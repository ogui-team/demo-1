// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { PhysGunSystem } from '../../../client/src/2-systems/gameplay/systems/interaction/PhysGunSystem';

describe('Debug physgun raycast', () => {
  it('debug raycast hit', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 100);
    camera.position.set(0, 0, 0);
    camera.lookAt(0, 0, 5);
    camera.updateMatrixWorld(true);

    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5));
    mesh.position.set(0, 0, 5);
    mesh.updateMatrixWorld(true);
    mesh.userData.entityId = 'crate';
    scene.add(mesh);

    const entityManager = {
      getEntity: (id: string) => (id === 'crate' ? { id, type: 'WorldItem', getPosition: () => ({ x: 0, y: 0, z: 5 }), setPosition: () => {}, hasComponent: () => false } : null),
      getEntities: () => [{ id: 'crate', type: 'WorldItem', getPosition: () => ({ x: 0, y: 0, z: 5 }), setPosition: () => {}, hasComponent: () => false }],
    };
    const entityRenderer = { getMeshForEntity: (id: string) => (id === 'crate' ? mesh : null) };
    const stateManager = { set: () => {} };
    const interactionManager = { setOverride: () => {}, clearOverride: () => {} };
    const worldObjectAuthority = { isServerDropEntity: () => false };

    const pg = new PhysGunSystem({
      camera, scene,
      entityManager: entityManager as any,
      entityRenderer: entityRenderer as any,
      stateManager: stateManager as any,
      interactionManager: interactionManager as any,
      getCamera: () => camera,
    } as any);

    pg.setWorldObjectAuthority(worldObjectAuthority as any);
    pg.enable();
    pg.activate();

    console.log('_meshScratch length:', (pg as any)._meshScratch.length);
    console.log('_meshScratch[0].userData:', (pg as any)._meshScratch[0]?.userData);

    const result = pg.handlePointerDown(new MouseEvent('mousedown', { button: 0 }));
    console.log('handlePointerDown result:', result);
    console.log('isHolding:', pg.isHolding());

    expect(result).toBe(true);
    expect(pg.isHolding()).toBe(true);
  });
});
