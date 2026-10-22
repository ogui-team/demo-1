import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { TerrainHeightProvider } from '@engine/0-foundation/foundation/TerrainHeightProvider';
import { GroundCursorDecal } from '@engine/2-systems/render/GroundCursorDecal';

describe('GroundCursorDecal', () => {
  afterEach(() => {
    TerrainHeightProvider.setBaseProvider(null);
    TerrainHeightProvider.setActiveMesh(null);
  });

  it('aligns the RingGeometry normal with the flat ground normal', () => {
    TerrainHeightProvider.setBaseProvider(() => 0);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 100);
    camera.position.set(0, 4, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);

    const decal = new GroundCursorDecal(scene, camera);
    decal.update(0, 0);

    const mesh = scene.getObjectByName('GroundCursorDecal') as THREE.Mesh;
    const worldNormal = new THREE.Vector3(0, 0, 1).applyQuaternion(mesh.quaternion);
    expect(decal.isHitting).toBe(true);
    expect(mesh.position.y).toBeCloseTo(0.02, 6);
    expect(worldNormal.dot(new THREE.Vector3(0, 1, 0))).toBeCloseTo(1, 6);

    decal.dispose();
  });
});
