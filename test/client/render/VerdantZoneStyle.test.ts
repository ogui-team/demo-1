// The zone-keyed foliage resolver (S3a).
//
// THE POINT: the castle is sparse, the mountains have no grass, the deep forest
// is dense, and an UNRECOGNISED biome is observable (`known: false`) rather than
// silently rendered as meadow (a catch-all black hole, AGENTS §3).
//
// Mutation-checked: a catch-all `return meadow` for unknown fails the last case.

import { describe, expect, it } from 'vitest';
import { resolveZoneStyle } from '../../../client/src/4-runtime/runtime/verdant/VerdantZoneStyle';

describe('resolveZoneStyle', () => {
  it('gives each known biome a distinct, known profile', () => {
    const biomes = ['lowland', 'downs', 'coast', 'road', 'citadel', 'mountain', 'deepwood', 'marsh', 'shore'];
    const densities = new Set<number>();
    for (const biome of biomes) {
      const profile = resolveZoneStyle(biome);
      expect(profile.known, biome).toBe(true);
      expect(profile.biome, biome).toBe(biome);
      densities.add(profile.density);
    }
    expect(densities.size).toBeGreaterThan(3);
  });

  it('makes the castle sparse and the mountains treeless', () => {
    expect(resolveZoneStyle('citadel').density).toBeLessThan(resolveZoneStyle('deepwood').density);
    expect(resolveZoneStyle('mountain').density).toBe(0);
  });

  it('marks an unknown biome observable, not a silent meadow', () => {
    const profile = resolveZoneStyle('atlantis');
    expect(profile.known).toBe(false);
    expect(profile.biome).toBe('atlantis');
  });
});