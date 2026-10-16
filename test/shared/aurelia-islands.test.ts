/**
 * The floating islands, and the property that makes them islands.
 *
 * THE CONTRACT IS ONE LINE: inside the cap's footprint, the height function
 * returns the authored `y` and nothing else. Everything the player can observe
 * follows from that — where the mesh sits, where the capsule rests, whether the
 * spawn validator admits it, and whether the ocean check calls it land.
 *
 * The second half is the part that would otherwise be found in play: a cap that
 * resolves to its authored y but is BELOW the water plane is an island nobody
 * can stand on, because `isAureliaOceanAt` reads the same function and refuses
 * it.
 */

import { describe, expect, it } from 'vitest';
import {
  AURELIA_ISLANDS,
  AURELIA_TERRAIN_CONFIG,
  AURELIA_SEA_LEVEL,
  getAureliaSurfaceHeight,
  getDeterministicSurfaceHeight,
  isAureliaOceanAt,
} from '../../packages/shared-contracts/src/spatial/aurelia-terrain';

describe('the floating islands', () => {
  it('returns the authored cap height at every island centre', () => {
    for (const island of AURELIA_ISLANDS) {
      expect(getAureliaSurfaceHeight(island.x, island.z), island.id).toBeCloseTo(island.y, 6);
    }
  });

  it('returns it across the whole cap, not just at the centre', () => {
    // A cap is a flat disc, so the answer is the same at every radius inside it.
    // Measured on a 5 m grid because the terrain mesh is 19.5 m per quad and the
    // cap is smaller than that: a whole-disc assertion is the only way to catch
    // a height function that answers correctly at the centre and not elsewhere.
    for (const island of AURELIA_ISLANDS) {
      for (let dx = -island.radius; dx <= island.radius; dx += 5) {
        for (let dz = -island.radius; dz <= island.radius; dz += 5) {
          if (Math.hypot(dx, dz) > island.radius) continue;
          expect(
            getAureliaSurfaceHeight(island.x + dx, island.z + dz),
            `${island.id} at +${dx},${dz}`,
          ).toBeCloseTo(island.y, 6);
        }
      }
    }
  });

  it('leaves the ordinary terrain outside the cap untouched', () => {
    // The failure this guards is an island with a rim of influence: a cap that
    // feathered outward would drag the ground around it, and a player walking
    // away from an island would descend a slope the noise never authored.
    for (const island of AURELIA_ISLANDS) {
      for (let step = 0; step < 8; step += 1) {
        const angle = (step / 8) * Math.PI * 2;
        const x = island.x + Math.cos(angle) * (island.radius + 25);
        const z = island.z + Math.sin(angle) * (island.radius + 25);
        const bare = getDeterministicSurfaceHeight(x, z, {
          ...AURELIA_TERRAIN_CONFIG,
          islands: [],
        });
        expect(getAureliaSurfaceHeight(x, z), `${island.id} leaks outside its cap`).toBeCloseTo(bare, 6);
      }
    }
  });

  it('puts every cap above the water plane, so it is land and not a pond', () => {
    // `isAureliaOceanAt` reads this same function, so a cap that resolved below
    // the sea would be unwalkable ocean — an island you can see and not stand on.
    for (const island of AURELIA_ISLANDS) {
      expect(island.y, `${island.id} cap is under the sea`).toBeGreaterThan(AURELIA_SEA_LEVEL + 1);
      expect(isAureliaOceanAt(island.x, island.z), `${island.id} reads as ocean`).toBe(false);
    }
  });

  it('floats every cap above the terrain beneath it', () => {
    // The whole point. Measured as a clearance rather than an absolute, so the
    // assertion survives the relief being retuned: a cap that ever came within
    // 40 m of the ground below would be a hill, not an island.
    for (const island of AURELIA_ISLANDS) {
      const under = getAureliaSurfaceHeight(island.x, island.z + island.radius + 60);
      expect(island.y - under, `${island.id} is only ${(island.y - under).toFixed(1)} m up`)
        .toBeGreaterThan(40);
    }
  });

  it('declares the two islands in the table', () => {
    // A table with one row is a proof of concept; the second is what makes it a
    // map feature rather than a quest reward.
    expect(AURELIA_ISLANDS.length).toBeGreaterThanOrEqual(2);
    expect(new Set(AURELIA_ISLANDS.map((island) => island.id)).size).toBe(AURELIA_ISLANDS.length);
  });
});
