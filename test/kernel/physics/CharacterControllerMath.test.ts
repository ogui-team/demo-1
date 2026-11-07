import { describe, expect, it } from 'vitest';
import {
  slideVector,
  detectGround,
  slopeSlide,
  stepUp,
  snapToGround,
  clampVertical,
  type GroundResult,
  type SlideResult,
} from '../../../client/src/1-kernel/physics/CharacterControllerMath';

describe('slideVector', () => {
  it('slides motion along a wall (removes normal component)', () => {
    const res = slideVector({ x: 1, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
    expect(res.slide).toEqual({ x: 0, y: 0, z: 0 });
    expect(res.dotWithNormal).toBeCloseTo(1, 6);
  });

  it('leaves motion unchanged when parallel to the wall', () => {
    const res = slideVector({ x: 0, y: 0, z: 1 }, { x: 1, y: 0, z: 0 });
    expect(res.slide).toEqual({ x: 0, y: 0, z: 1 });
    expect(res.dotWithNormal).toBeCloseTo(0, 6);
  });

  it('slides diagonally against a floor normal', () => {
    const res = slideVector({ x: 1, y: -1, z: 0 }, { x: 0, y: 1, z: 0 });
    expect(res.slide.y).toBeCloseTo(0, 6);
    expect(res.slide.x).toBeCloseTo(1, 6);
  });

  it('normalises the returned normal', () => {
    const res = slideVector({ x: 1, y: 0, z: 0 }, { x: 3, y: 0, z: 0 });
    expect(res.normal).toEqual({ x: 1, y: 0, z: 0 });
  });
});

describe('detectGround', () => {
  it('flat ground is grounded', () => {
    const r = detectGround({ x: 0, y: 1, z: 0 }, 45);
    expect(r.grounded).toBe(true);
    expect(r.slopeAngleDeg).toBeCloseTo(0, 6);
    expect(r.slopeCosine).toBeCloseTo(1, 6);
    expect(r.tooSteep).toBe(false);
  });

  it('a 30° slope is grounded below a 45° limit', () => {
    // normal for 30° slope: (sin30, cos30, 0) = (0.5, 0.866, 0)
    const r = detectGround({ x: 0.5, y: 0.8660254, z: 0 }, 45);
    expect(r.grounded).toBe(true);
    expect(r.slopeAngleDeg).toBeCloseTo(30, 2);
    expect(r.tooSteep).toBe(false);
  });

  it('a 60° slope is too steep for a 45° limit', () => {
    // normal for 60° slope: (sin60, cos60, 0) = (0.866, 0.5, 0)
    const r = detectGround({ x: 0.8660254, y: 0.5, z: 0 }, 45);
    expect(r.grounded).toBe(false);
    expect(r.tooSteep).toBe(true);
    expect(r.slopeAngleDeg).toBeCloseTo(60, 2);
  });

  it('a ceiling (normal pointing down) is not grounded', () => {
    const r = detectGround({ x: 0, y: -1, z: 0 }, 90);
    expect(r.grounded).toBe(false);
  });

  it('exactly at the limit counts as grounded', () => {
    const r = detectGround({ x: 0.7071068, y: 0.7071068, z: 0 }, 45); // 45°
    expect(r.grounded).toBe(true);
    expect(r.tooSteep).toBe(false);
  });
});

describe('slopeSlide', () => {
  it('returns zero on flat ground', () => {
    const s = slopeSlide({ x: 0, y: 1, z: 0 }, 45);
    expect(s).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('returns zero below the slope limit', () => {
    const s = slopeSlide({ x: 0.5, y: 0.8660254, z: 0 }, 45); // 30° slope
    expect(s).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('slides downhill above the limit', () => {
    const s = slopeSlide({ x: 0.8660254, y: 0.5, z: 0 }, 45); // 60° slope
    // Downhill direction is +x (down the slope), negative y removed.
    expect(s.x).toBeGreaterThan(0);
    expect(s.y).toBeLessThan(0);
  });
});

describe('stepUp', () => {
  it('steps up when the ledge is within stepHeight', () => {
    const r = stepUp({ x: 1, y: 0, z: 0 }, 0.5, 1.0, 0.5);
    expect(r.stepped).toBe(true);
    expect(r.motion.y).toBeCloseTo(0.5, 6);
    expect(r.motion.x).toBeCloseTo(1, 6);
  });

  it('does not step when the ledge exceeds stepHeight', () => {
    const r = stepUp({ x: 1, y: 0, z: 0 }, 0.5, 1.0, 1.5);
    expect(r.stepped).toBe(false);
    expect(r.motion.y).toBeCloseTo(0, 6);
  });

  it('does not step when there is no ledge', () => {
    const r = stepUp({ x: 1, y: 0, z: 0 }, 0.5, 1.0, 0);
    expect(r.stepped).toBe(false);
    expect(r.motion.y).toBeCloseTo(0, 6);
  });
});

describe('snapToGround', () => {
  it('snaps position to the hit point with skin offset', () => {
    const p = snapToGround(
      { x: 0, y: 10, z: 0 },
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 1, z: 0 },
      0.01,
    );
    expect(p.y).toBeCloseTo(0.01, 6);
    expect(p.x).toBeCloseTo(0, 6);
    expect(p.z).toBeCloseTo(0, 6);
  });
});

describe('clampVertical', () => {
  it('clamps upward motion', () => {
    const m = clampVertical({ x: 1, y: 10, z: 0 }, 3);
    expect(m.y).toBeCloseTo(3, 6);
    expect(m.x).toBeCloseTo(1, 6);
  });

  it('clamps downward motion', () => {
    const m = clampVertical({ x: 0, y: -10, z: 0 }, 3);
    expect(m.y).toBeCloseTo(-3, 6);
  });

  it('leaves in-range vertical motion unchanged', () => {
    const m = clampVertical({ x: 1, y: 2, z: 0 }, 3);
    expect(m.y).toBeCloseTo(2, 6);
  });
});
