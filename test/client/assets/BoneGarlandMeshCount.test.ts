import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { registerBuiltinModelAssets } from '../../../client/src/assets/models';
import { createInstance } from '../../../client/src/2-systems/gameplay/systems/assets/AssetRegistry';

/**
 * B1 — `prop_bone_garland` renders as several copies mashed together.
 *
 * The model builder (`createBoneGarland` in assets/models/fetish.ts) is a
 * single catenary garland: 2 posts + 11 bone segments + 4 beads = 17 meshes,
 * all direct children of one group. If this test ever reports more than 17
 * meshes (or an LOD with several visible levels), the duplication is in the
 * model/registry, not the editor render path — and this test fails first.
 */
describe('model_bone_garland mesh count', () => {
  it('builds exactly one garland (17 meshes, no LOD, no duplication)', () => {
    registerBuiltinModelAssets();
    const instance = createInstance('model_bone_garland');
    expect(instance).not.toBeNull();

    const root = instance as THREE.Object3D;
    expect(root).toBeInstanceOf(THREE.Group);
    expect(root).not.toBeInstanceOf(THREE.LOD);

    let meshes = 0;
    root.traverse((object) => {
      if (object instanceof THREE.Mesh) meshes += 1;
    });

    // 2 posts + 11 bones + 4 beads (i % 3 === 0 → i = 0,3,6,9).
    expect(meshes).toBe(17);
    // Every part is a direct child of the one group — no nested duplicate tree.
    expect(root.children.length).toBe(17);

    // The body must have real DEPTH. A flat (all z=0) garland is a 2-D cutout
    // that reads as overlapping copies edge-on from the editor's high camera;
    // the fix gives the rope a gentle S in Z. A regression to a flat plane
    // fails this assertion.
    const bounds = new THREE.Box3().setFromObject(root);
    const size = bounds.getSize(new THREE.Vector3());
    expect(size.z).toBeGreaterThan(0.2);
  });
});