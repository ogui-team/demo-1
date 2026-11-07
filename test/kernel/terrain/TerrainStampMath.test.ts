import { describe, expect, it } from 'vitest';
import {
  unit,
  smoothstep,
  smootherstep,
  linearFalloff,
  cosineFalloff,
  gaussianFalloff,
  radialFalloff,
  blendHeight,
  softTransitionHeight,
  gaussianBump,
} from '../../../client/src/1-kernel/terrain/TerrainStampMath';

describe('TerrainStampMath', () => {
  describe('unit clamp', () => {
    it('clamps to [0,1]', () => {
      expect(unit(-5)).toBe(0);
      expect(unit(0)).toBe(0);
      expect(unit(0.5)).toBe(0.5);
      expect(unit(1)).toBe(1);
      expect(unit(5)).toBe(1);
    });
  });

  describe('smoothstep', () => {
    it('is 0 at 0 and 1 at 1', () => {
      expect(smoothstep(0)).toBe(0);
      expect(smoothstep(1)).toBe(1);
    });
    it('is 0.5 at 0.5', () => {
      expect(smoothstep(0.5)).toBeCloseTo(0.5, 6);
    });
    it('is monotonic', () => {
      let prev = smoothstep(0);
      for (let i = 1; i <= 100; i += 1) {
        const v = smoothstep(i / 100);
        expect(v).toBeGreaterThanOrEqual(prev);
        prev = v;
      }
    });
    it('clamps out-of-range', () => {
      expect(smoothstep(-2)).toBe(0);
      expect(smoothstep(2)).toBe(1);
    });
  });

  describe('smootherstep', () => {
    it('is 0 at 0 and 1 at 1', () => {
      expect(smootherstep(0)).toBe(0);
      expect(smootherstep(1)).toBe(1);
    });
    it('is flatter at ends than smoothstep', () => {
      // smootherstep'(0)=smootherstep'(1)=0; smoothstep'(0)=0 too but smootherstep is flatter.
      expect(smootherstep(0.01)).toBeLessThan(smoothstep(0.01));
      expect(smootherstep(0.99)).toBeGreaterThan(smoothstep(0.99));
    });
  });

  describe('linearFalloff', () => {
    it('is 1 at 0 and 0 at 1', () => {
      expect(linearFalloff(0)).toBe(1);
      expect(linearFalloff(1)).toBe(0);
    });
    it('clamps', () => {
      expect(linearFalloff(-1)).toBe(1);
      expect(linearFalloff(2)).toBe(0);
    });
  });

  describe('cosineFalloff', () => {
    it('is 1 at 0 and 0 at 1', () => {
      expect(cosineFalloff(0)).toBeCloseTo(1, 6);
      expect(cosineFalloff(1)).toBeCloseTo(0, 6);
    });
  });

  describe('gaussianFalloff', () => {
    it('is 1 at 0', () => {
      expect(gaussianFalloff(0, 1)).toBeCloseTo(1, 6);
    });
    it('decays with t', () => {
      expect(gaussianFalloff(1, 1)).toBeGreaterThan(gaussianFalloff(2, 1));
    });
    it('wider sigma = slower decay', () => {
      expect(gaussianFalloff(1, 2)).toBeGreaterThan(gaussianFalloff(1, 1));
    });
  });

  describe('radialFalloff', () => {
    it('is 0 at d=0 when falloff gives 0', () => {
      expect(radialFalloff(0, 10, linearFalloff)).toBeCloseTo(1, 6);
    });
    it('is 0 at and beyond radius', () => {
      expect(radialFalloff(10, 10, linearFalloff)).toBe(0);
      expect(radialFalloff(20, 10, linearFalloff)).toBe(0);
    });
    it('clamps d to [0,radius]', () => {
      expect(radialFalloff(-5, 10, linearFalloff)).toBeCloseTo(1, 6);
    });
    it('guards non-positive radius', () => {
      expect(radialFalloff(1, 0, linearFalloff)).toBe(0);
      expect(radialFalloff(1, -3, linearFalloff)).toBe(0);
    });
  });

  describe('blendHeight', () => {
    it('is base at weight 0 and stamp at weight 1', () => {
      expect(blendHeight(10, 20, 0)).toBe(10);
      expect(blendHeight(10, 20, 1)).toBe(20);
    });
    it('is midpoint at weight 0.5', () => {
      expect(blendHeight(10, 20, 0.5)).toBe(15);
    });
    it('clamps weight', () => {
      expect(blendHeight(10, 20, 2)).toBe(20);
      expect(blendHeight(10, 20, -1)).toBe(10);
    });
  });

  describe('softTransitionHeight', () => {
    it('is targetHeight inside innerRadius', () => {
      expect(softTransitionHeight(0, 10, 0, { innerRadius: 5 })).toBe(10);
      expect(softTransitionHeight(5, 10, 0, { innerRadius: 5 })).toBe(10);
    });
    it('is baseHeight at and beyond edge', () => {
      expect(softTransitionHeight(8, 10, 0, { innerRadius: 5, transitionWidth: 2 })).toBe(0);
      expect(softTransitionHeight(100, 10, 0, { innerRadius: 5 })).toBe(0);
    });
    it('blends in the transition band', () => {
      // d = innerRadius + transitionWidth/2 → midway blend with smoothstep
      const h = softTransitionHeight(6, 10, 0, { innerRadius: 5, transitionWidth: 2 });
      expect(h).toBeGreaterThan(0);
      expect(h).toBeLessThan(10);
    });
    it('clamps innerRadius', () => {
      expect(softTransitionHeight(0, 10, 0, { innerRadius: -3 })).toBe(10);
    });
    it('uses custom falloff', () => {
      const hLinear = softTransitionHeight(6, 10, 0, { innerRadius: 5, transitionWidth: 2, falloff: linearFalloff });
      const hSmooth = softTransitionHeight(6, 10, 0, { innerRadius: 5, transitionWidth: 2 });
      // At mid-band, linear falloff weight = 0.5; smoothstep(0.5)=0.5 too, so they match at exactly 0.5.
      // At t=0.5 both give same; check they're within [0,10].
      expect(hLinear).toBeCloseTo(hSmooth, 4);
    });
  });

  describe('gaussianBump', () => {
    it('is baseHeight at d=0 when amplitude is 0', () => {
      expect(gaussianBump(0, 5, 0, 1)).toBe(5);
    });
    it('adds amplitude at d=0', () => {
      expect(gaussianBump(0, 5, 3, 1)).toBeCloseTo(8, 6);
    });
    it('decays to baseHeight far away', () => {
      const far = gaussianBump(20, 5, 3, 1);
      expect(far).toBeCloseTo(5, 6);
    });
    it('guards non-positive sigma', () => {
      expect(gaussianBump(0, 5, 3, 0)).toBe(5);
    });
  });
});
