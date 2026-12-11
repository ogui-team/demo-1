// The lake contents, built headlessly.
//
// The lake is the one place where "constructed" and "wired" can come apart: a
// builder can produce a beautiful kelp forest and never add it to the scene, or
// add it and never update the fish. This suite drives the real builder and the
// real update once, so a missing `group.add` or a dead closure fails here.

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildVerdantLake } from '../../../client/src/4-runtime/runtime/verdant/VerdantHubLake';
import { getQualityTierProfile } from '../../../client/src/2-systems/render/QualityTier';

describe('VerdantHubLake', () => {
  it('builds the kelp, fish, mantas, caustics, bubbles and landmarks', () => {
    const lake = buildVerdantLake();
    const kelp = lake.group.getObjectByName('verdant-lake-kelp');
    const fish = lake.group.getObjectByName('verdant-lake-fish');
    const bubbles = lake.group.getObjectByName('verdant-lake-bubbles');
    const caustics = lake.group.getObjectByName('verdant-lake-caustics');

    expect(kelp).toBeInstanceOf(THREE.InstancedMesh);
    // Tier-scaled: the kelp is `frustumCulled = false` DoubleSide fill, so the
    // forced `low` tier (0.35) thins it from 6,000 to ~2,100. See
    // `VerdantHubGroundCover` for the full rationale.
    expect((kelp as THREE.InstancedMesh).count).toBe(
      Math.max(1, Math.round(6_000 * getQualityTierProfile().foliageDensityMultiplier)),
    );
    expect(fish).toBeInstanceOf(THREE.InstancedMesh);
    expect(bubbles).toBeInstanceOf(THREE.Points);
    expect(caustics).toBeInstanceOf(THREE.Mesh);
    expect(lake.group.getObjectByName('verdant-sunken-ship')).toBeInstanceOf(THREE.Group);
    expect(lake.group.getObjectByName('verdant-whale-fluke')).toBeInstanceOf(THREE.Group);
    expect(lake.group.children.filter((child) => child.name.startsWith('verdant-manta-')).length).toBe(3);

    const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 500);
    camera.position.set(3000, 40, -1500);
    const fishMesh = fish as THREE.InstancedMesh;
    const before = Array.from(fishMesh.instanceMatrix.array).slice(0, 16);
    lake.update(1.5, 0.016, camera, 0, 0, 0);
    expect(Array.from(fishMesh.instanceMatrix.array).slice(0, 16)).not.toEqual(before);

    lake.dispose();
    expect(lake.group.parent).toBeNull();
  });
});