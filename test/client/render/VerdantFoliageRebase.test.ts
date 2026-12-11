// The hub atmosphere's world-space mount (S1a — the rebase fix).
//
// THE BUG: the level group is moved by `RenderOriginShift` (-origin), so anything
// under it is render-space. The foliage is world-anchored (fixed world x/z, like
// the player mesh), so under the level group it rendered at `world − origin` and
// drifted as the origin snapped — "the little trees get rebased weirdly".
//
// The fix is one mechanism: mount to the SCENE root (never shifted), fall back to
// the level group only when there is no scene. Mutation-checked: mounting to the
// parent instead of the scene fails the first case.

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { mountAtmosphereGroup } from '../../../client/src/4-runtime/runtime/verdant/VerdantHubAtmosphere';

describe('mountAtmosphereGroup', () => {
  it('mounts to the scene (world space), not the level group', () => {
    const scene = new THREE.Scene();
    const levelGroup = new THREE.Group();
    scene.add(levelGroup);
    const group = new THREE.Group();

    mountAtmosphereGroup(group, scene, levelGroup);

    expect(group.parent).toBe(scene);
    expect(group.parent).not.toBe(levelGroup);
  });

  it('falls back to the level group when there is no scene', () => {
    const levelGroup = new THREE.Group();
    const group = new THREE.Group();

    mountAtmosphereGroup(group, null, levelGroup);

    expect(group.parent).toBe(levelGroup);
  });
});