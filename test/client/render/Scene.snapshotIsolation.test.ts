import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { initScene, snapshotSceneRoot } from '../../../client/src/2-systems/render/Scene';

/**
 * E5 follow-up: a snapshot clone must OWN its geometries. Before this,
 * `Object3D.clone(true)` shared BufferGeometry with the live scene, so
 * disposing a play world's meshes deallocated the editor buffer's ground.
 */
describe('Scene snapshot geometry isolation', () => {
  it('snapshot mesh geometry is not the live geometry; disposing it spares the original', () => {
    const scene = initScene();
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const onDispose = vi.fn();
    geometry.addEventListener('dispose', onDispose);
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
    scene.add(mesh);

    const snapshot = snapshotSceneRoot();
    expect(snapshot).not.toBeNull();
    let snapshotMesh: THREE.Mesh | null = null;
    snapshot!.traverse((object) => {
      if (object instanceof THREE.Mesh) snapshotMesh = object;
    });
    expect(snapshotMesh).not.toBeNull();
    expect((snapshotMesh as unknown as THREE.Mesh).geometry).not.toBe(geometry);

    // Simulate play teardown disposing the snapshot/world copy.
    (snapshotMesh as unknown as THREE.Mesh).geometry.dispose();
    expect(onDispose).not.toHaveBeenCalled();
  });

  it('vertex edits on the snapshot do not move live vertices', () => {
    const scene = initScene();
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
    scene.add(mesh);

    const snapshot = snapshotSceneRoot();
    let snapshotMesh: THREE.Mesh | null = null;
    snapshot!.traverse((object) => {
      if (object instanceof THREE.Mesh) snapshotMesh = object;
    });
    const snapGeometry = (snapshotMesh as unknown as THREE.Mesh).geometry;
    const position = snapGeometry.attributes.position as THREE.BufferAttribute;
    position.setY(0, 99);

    const livePosition = geometry.attributes.position as THREE.BufferAttribute;
    expect(livePosition.getY(0)).not.toBe(99);
  });
});
