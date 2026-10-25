/**
 * Prop variation is arithmetic, so it can be tested as arithmetic.
 *
 * The inspector's sliders are thin: they build a `PropVariation`, and
 * `variationToScale` / `variationToYawRadians` turn it into a transform write.
 * The parts that can be wrong without looking wrong are here instead:
 *
 *  - **Determinism.** A re-roll must be a pure function of its seed, or the same
 *    seed produces a different forest and nothing can be reproduced.
 *  - **Channel independence.** Girth, height and yaw come from one seed. If the
 *    hash correlated them, every tall prop would also be a fat one, which reads
 *    as "the variation is broken" long after it is merely correlated.
 *  - **Girth is X AND Z.** Scaling one horizontal axis shears the model instead
 *    of widening it, and a shear on a tree is very visible.
 *  - **Yaw normalisation.** The transform stores radians and can hold negatives
 *    from a gizmo drag; a slider whose range starts at 0 must not be handed
 *    −90° and silently clamp.
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PROP_VARIATION_BOUNDS,
  NEUTRAL_PROP_VARIATION,
  randomPropVariation,
  variationFromTransform,
  variationToScale,
  variationToYawRadians,
} from '../../../client/src/assets/props/propVariation';

describe('randomPropVariation', () => {
  it('is a pure function of the seed', () => {
    const first = randomPropVariation(1337);
    const second = randomPropVariation(1337);
    expect(second).toEqual(first);
  });

  it('produces different variation for different seeds', () => {
    const seeds = [1, 2, 3, 99, 4242, 987654];
    const girths = new Set(seeds.map((seed) => randomPropVariation(seed).girth));
    // Six seeds landing on one value would mean the seed is being ignored.
    expect(girths.size).toBeGreaterThan(1);
  });

  it('draws every value inside its bound', () => {
    for (let seed = 0; seed < 200; seed += 1) {
      const variation = randomPropVariation(seed);
      expect(variation.girth).toBeGreaterThanOrEqual(DEFAULT_PROP_VARIATION_BOUNDS.girth[0]);
      expect(variation.girth).toBeLessThanOrEqual(DEFAULT_PROP_VARIATION_BOUNDS.girth[1]);
      expect(variation.height).toBeGreaterThanOrEqual(DEFAULT_PROP_VARIATION_BOUNDS.height[0]);
      expect(variation.height).toBeLessThanOrEqual(DEFAULT_PROP_VARIATION_BOUNDS.height[1]);
      expect(variation.yawDeg).toBeGreaterThanOrEqual(0);
      expect(variation.yawDeg).toBeLessThanOrEqual(360);
    }
  });

  it('does not correlate the three channels', () => {
    // With independent draws over 200 seeds, girth and height must disagree on
    // essentially all of them. A shared hash pointer would make them equal.
    let identical = 0;
    for (let seed = 0; seed < 200; seed += 1) {
      const variation = randomPropVariation(seed);
      if (variation.girth === variation.height) identical += 1;
    }
    expect(identical).toBeLessThan(10);
  });

  it('respects custom bounds, so the band can be re-tuned in one place', () => {
    for (let seed = 0; seed < 50; seed += 1) {
      const variation = randomPropVariation(seed, {
        girth: [2, 3],
        height: [0.5, 0.6],
        yawDeg: [90, 180],
      });
      expect(variation.girth).toBeGreaterThanOrEqual(2);
      expect(variation.girth).toBeLessThanOrEqual(3);
      expect(variation.height).toBeGreaterThanOrEqual(0.5);
      expect(variation.height).toBeLessThanOrEqual(0.6);
      expect(variation.yawDeg).toBeGreaterThanOrEqual(90);
      expect(variation.yawDeg).toBeLessThanOrEqual(180);
    }
  });
});

describe('variation -> transform', () => {
  it('applies girth to X and Z together, never to one axis', () => {
    const scale = variationToScale({ girth: 1.4, height: 0.8, yawDeg: 30 });
    expect(scale.x).toBeCloseTo(1.4, 6);
    expect(scale.z).toBeCloseTo(1.4, 6);
    expect(scale.y).toBeCloseTo(0.8, 6);
  });

  it('the neutral variation is the identity', () => {
    expect(variationToScale(NEUTRAL_PROP_VARIATION)).toEqual({ x: 1, y: 1, z: 1 });
    expect(variationToYawRadians(NEUTRAL_PROP_VARIATION)).toBe(0);
  });

  it('converts degrees to radians', () => {
    expect(variationToYawRadians({ girth: 1, height: 1, yawDeg: 90 })).toBeCloseTo(Math.PI / 2, 9);
    expect(variationToYawRadians({ girth: 1, height: 1, yawDeg: 180 })).toBeCloseTo(Math.PI, 9);
  });

  it('reads a negative gizmo yaw back into the slider range instead of clamping it', () => {
    const variation = variationFromTransform({ x: 1.25, y: 0.9, z: 1.25 }, -Math.PI / 2);
    expect(variation.girth).toBeCloseTo(1.25, 6);
    expect(variation.height).toBeCloseTo(0.9, 6);
    expect(variation.yawDeg).toBeCloseTo(270, 6);
  });

  it('round-trips a variation through the transform', () => {
    const original = randomPropVariation(2024);
    const scale = variationToScale(original);
    const yawRadians = variationToYawRadians(original);
    const read = variationFromTransform(scale, yawRadians);

    expect(read.girth).toBeCloseTo(original.girth, 6);
    expect(read.height).toBeCloseTo(original.height, 6);
    expect(read.yawDeg).toBeCloseTo(original.yawDeg, 6);
  });
});
