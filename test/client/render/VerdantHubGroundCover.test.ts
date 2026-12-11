// The hub ground cover, built headlessly.
//
// The point of this suite is twofold:
//
//   1. the rebuild — a moving patch that never rebuilds is a ring of grass
//      around the origin that the player leaves behind after ten metres; and
//   2. the quality tier actually thins it — the tufts are the one foliage
//      population that used to ignore `foliageDensityMultiplier`, so the forced
//      `low` tier (0.35) left the densest, most overdraw-heavy population in
//      the world untouched. A settings control whose value nothing reads is a
//      field that lies.
//
// The Sunwell is deliberately the test position: it is outside the old forest
// band and is the spawn the report named.

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildVerdantGroundCover, setVerdantZoneDensity } from '../../../client/src/4-runtime/runtime/verdant/VerdantHubGroundCover';
import {
  getQualityTierProfile,
  qualityTierController,
} from '../../../client/src/2-systems/render/QualityTier';

const TUFT_COUNT = 16_000;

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
    // The count is the authored maximum scaled by the active tier. The module
    // forces `low` at import, so this is ~5,600, not 16,000 — and that is the
    // point: the tier thins the grass.
    const expected = Math.max(1, Math.round(TUFT_COUNT * getQualityTierProfile().foliageDensityMultiplier));
    expect((grass as THREE.InstancedMesh).count).toBe(expected);
    const before = Array.from((grass as THREE.InstancedMesh).instanceMatrix.array).slice(0, 32);

    // Moving inside the same 330 m cell must NOT slide the grass: the patch is
    // world-cell anchored, which is what makes it identical across clients.
    camera.position.set(125, 5, -60);
    cover.update(camera, 1);
    expect(Array.from((grass as THREE.InstancedMesh).instanceMatrix.array).slice(0, 32)).toEqual(before);

    // A new cell generates a new deterministic patch.
    camera.position.set(400, 5, -60);
    cover.update(camera, 2);
    expect(Array.from((grass as THREE.InstancedMesh).instanceMatrix.array).slice(0, 32)).not.toEqual(before);

    cover.dispose();
    expect(cover.group.parent).toBeNull();
  });

  it('thins the grass with the quality tier (low < high)', () => {
    const previous = qualityTierController.getTier();
    try {
      qualityTierController.setTier('low');
      const lowCover = buildVerdantGroundCover();
      const lowGrass = lowCover.group.getObjectByName('verdant-grass') as THREE.InstancedMesh;
      const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 500);
      camera.position.set(120, 5, -60);
      lowCover.update(camera, 0);
      const lowCount = lowGrass.count;
      lowCover.dispose();

      qualityTierController.setTier('high');
      const highCover = buildVerdantGroundCover();
      const highGrass = highCover.group.getObjectByName('verdant-grass') as THREE.InstancedMesh;
      highCover.update(camera, 0);
      const highCount = highGrass.count;
      highCover.dispose();

      expect(lowCount).toBeLessThan(highCount);
      // High keeps the authored density; low is a real cut, not a token one.
      expect(highCount).toBe(TUFT_COUNT);
      expect(lowCount).toBe(Math.round(TUFT_COUNT * 0.35));
    } finally {
      qualityTierController.setTier(previous);
    }
  });

  it('thins the grass with the zone density (mountain = treeless)', () => {
    try {
      setVerdantZoneDensity(0.5);
      const cover = buildVerdantGroundCover();
      const grass = cover.group.getObjectByName('verdant-grass') as THREE.InstancedMesh;
      const camera = new THREE.PerspectiveCamera(62, 1, 0.1, 500);
      camera.position.set(120, 5, -60);
      cover.update(camera, 0);
      const half = grass.count;
      cover.dispose();
      expect(half).toBe(
        Math.max(1, Math.round(TUFT_COUNT * getQualityTierProfile().foliageDensityMultiplier * 0.5)),
      );
      expect(half).toBeLessThan(TUFT_COUNT);
    } finally {
      setVerdantZoneDensity(1);
    }
  });
});