// The hub style switch, without a live engine.
//
// The style is a save/restore contract: if the original tone mapping or pipeline
// look is lost, the hub's night/rain biomes inherit the forest's grade forever.
// A fake renderer is enough to prove the contract because the pipeline calls are
// no-ops without a registered pipeline.

import { afterEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  applyVerdantWorldStyle,
  isVerdantWorldStyleActive,
  restoreVerdantWorldStyle,
} from '../../../client/src/2-systems/render/world/VerdantWorldStyle';

function fakeRenderer(): THREE.WebGLRenderer {
  return {
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1,
  } as unknown as THREE.WebGLRenderer;
}

describe('VerdantWorldStyle', () => {
  afterEach(() => {
    // The module is a singleton; a leaked save would make the next test's
    // "original" the previous test's verdant values.
    restoreVerdantWorldStyle(fakeRenderer());
  });

  it('applies ACES and records the original', () => {
    const renderer = fakeRenderer();
    expect(applyVerdantWorldStyle(renderer)).toBe(true);
    expect(renderer.toneMapping).toBe(THREE.ACESFilmicToneMapping);
    expect(renderer.toneMappingExposure).toBeCloseTo(1.12, 5);
    expect(isVerdantWorldStyleActive()).toBe(true);
  });

  it('restores the exact original values', () => {
    const renderer = fakeRenderer();
    renderer.toneMapping = THREE.ReinhardToneMapping;
    renderer.toneMappingExposure = 0.77;
    applyVerdantWorldStyle(renderer);
    restoreVerdantWorldStyle(renderer);
    expect(renderer.toneMapping).toBe(THREE.ReinhardToneMapping);
    expect(renderer.toneMappingExposure).toBeCloseTo(0.77, 5);
    expect(isVerdantWorldStyleActive()).toBe(false);
  });

  it('is idempotent while active', () => {
    const renderer = fakeRenderer();
    renderer.toneMapping = THREE.NoToneMapping;
    applyVerdantWorldStyle(renderer);
    // A second launch must not capture the verdant values as "original".
    applyVerdantWorldStyle(renderer);
    restoreVerdantWorldStyle(renderer);
    expect(renderer.toneMapping).toBe(THREE.NoToneMapping);
  });

  it('returns false without a renderer', () => {
    expect(applyVerdantWorldStyle(null)).toBe(false);
  });
});