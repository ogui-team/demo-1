// The hub ground cover, built headlessly.
//
// The point of this suite is the rebuild: a moving patch that never rebuilds is
// a ring of grass around the origin that the player leaves behind after ten
// metres. The Sunwell is deliberately the test position: it is outside the old
// forest band and is the spawn the report named.

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildVerdantGroundCover } from '../../../client/src/4-runtime/runtime/verdant/VerdantHubGroundCover';

describe('VerdantHubGroundCover', () => {
  it('builds a grass patch and recentres it when the player moves', () => {
    const cover = buildVerdantGroundCover();
    const grass = cover.group.getObjectByName('verdant-grass');
    expect(grass).toBeInstanceOf(THREE.InstancedMesh);
    expect(cover.group.getObjectByName('verdant-leaf-litter')).toBeInstanceOf(THREE.InstancedMesh);
    expect(cover.group.getObjectByName('verdant-saplings')).toBeInstanceOf(THREE.InstancedMesh);

    const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 500);
    camera.position.set(120, 5, -60); // Sunwell
    cover.update(camera, 0);
    expect((grass as THREE.InstancedMesh).count).toBe(16_000);
    const before = Array.from((grass as THREE.InstancedMesh).instanceMatrix.array.slice(0, 32));

    // Moving inside the same 110 m cell must NOT slide the grass: the patch is
    // world-cell anchored, which is what makes it identical across clients.
    camera.position.set(125, 5, -60);
    cover.update(camera, 1);
    expect(Array.from((grass as THREE.InstancedMesh).instanceMatrix.array.slice(0, 32))).toEqual(before);

    // A new cell generates a new deterministic patch.
    camera.position.set(240, 5, -60);
    cover.update(camera, 2);
    expect(Array.from((grass as THREE.InstancedMesh).instanceMatrix.array.slice(0, 32))).not.toEqual(before);

    cover.dispose();
    expect(cover.group.parent).toBeNull();
  });
});