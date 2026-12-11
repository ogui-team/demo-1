// The hub's static-geometry cull distance.
//
// THE BUG THIS LOCKS: the world's buildings are registered for culling WITHOUT
// a `cullMaxDistance` (ClientWorldRuntimeCoordinator.registerStaticLevelGeometryForCulling),
// so the CullingSystem only frustum-culls them — every in-frustum building on the
// 10 km map draws every frame. Measured live in the hub: drawCalls 3942,
// render 48 ms, 15 fps on a GTX 1060. The hub's forest fog (FogExp2 density 0.012)
// is opaque past ~250 m, so a 500 m static cull removes draw calls the player
// cannot see. These cases pin the two halves: it sets a distance on a bare mesh,
// leaves an authored distance and an InstancedMesh's own data alone, and the
// restore deletes ONLY the value it set.

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  applyHubStaticCullDistance,
  restoreHubStaticCullDistance,
} from '../../../client/src/4-runtime/runtime/verdant/VerdantHubAtmosphere';

const HUB_CULL = 500;

function building(name: string): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  mesh.name = name;
  return mesh;
}

describe('hub static cull distance', () => {
  it('gives a bare building a 500 m cull distance', () => {
    const root = new THREE.Group();
    const house = building('house');
    root.add(house);

    applyHubStaticCullDistance(root);

    expect(house.userData.cullMaxDistance).toBe(HUB_CULL);
  });

  it('does not overwrite an authored distance, and skips InstancedMesh', () => {
    const root = new THREE.Group();
    const labelled = building('label_host');
    labelled.userData.cullMaxDistance = 200; // authored
    const instanced = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial(),
      1,
    );
    instanced.name = 'grass-batch';
    root.add(labelled, instanced);

    applyHubStaticCullDistance(root);

    expect(labelled.userData.cullMaxDistance).toBe(200); // untouched
    expect(instanced.userData.cullMaxDistance).toBeUndefined(); // skipped
  });

  it('restore deletes only the value it set', () => {
    const root = new THREE.Group();
    const house = building('house'); // gets 500
    const labelled = building('label_host');
    labelled.userData.cullMaxDistance = 200; // authored, must survive
    root.add(house, labelled);

    applyHubStaticCullDistance(root);
    restoreHubStaticCullDistance(root);

    expect(house.userData.cullMaxDistance).toBeUndefined();
    expect(labelled.userData.cullMaxDistance).toBe(200);
  });
});