/**
 * Runs `StarfieldStability.selftest` under vitest, and ties the selftest's mirror
 * to the shader source it mirrors.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The starfield bug was a *rendering* bug: sweeping the camera popped stars in and
 * out at cell edges. No unit test could have caught it without either a GPU or a
 * mirror, and a mirror alone cannot tell you the shader still matches it — the
 * mirror could be perfect while the GLSL quietly drifts back to the jitter range
 * that caused the pop. So this test does both:
 *
 *   1. run the mirror's cases (containment, zero-at-the-face, sweep, twinkle),
 *      each of which also carries the LEGACY variant so a reverted shader is
 *      caught by comparison rather than by the fixed code passing happily;
 *   2. read `AtmosphericSkyShader.ts` and assert the tier parameters and the
 *      containment expression are the ones the mirror models.
 *
 * The second half is what makes the first half mean anything. It follows the
 * `AureliaInstancedProps.cullBudget.test.ts` convention: a source scan that
 * silently matches nothing is a guard that passes on any input, so every scan
 * here throws rather than defaulting.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  STAR_TIERS,
  runStarfieldSelfTest,
} from '@engine/2-systems/render/sky/StarfieldStability.selftest';

// This file lives at `test/client/engine/render/sky/`, so five levels up is the
// repo root (sky -> render -> engine -> client -> test -> root).
const ROOT = resolve(__dirname, '../../../../../');
const SHADER = resolve(ROOT, 'client/src/2-systems/render/sky/AtmosphericSkyShader.ts');

function shaderSource(): string {
  return readFileSync(SHADER, 'utf8');
}

/** Every `starTier(dir, ...)` call in the fragment shader, arguments parsed. */
function readShaderTierCalls(): number[][] {
  const source = shaderSource();
  const calls: number[][] = [];
  // `starTier(dir, 360.0, 0.006, 0.12, 0.26, 1.00, timeSec)` — the last argument is
  // the elapsed time, not a tier parameter, so it is not captured.
  const pattern = /starTier\(\s*dir\s*,([^)]*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    const args = match[1]
      .split(',')
      .map((raw) => Number(raw.trim()))
      .filter((value) => Number.isFinite(value));
    calls.push(args);
  }
  return calls;
}

const result = runStarfieldSelfTest();
const byName = new Map(result.cases.map((entry) => [entry.name, entry]));

describe('StarfieldStability.selftest', () => {
  it('runs to completion without throwing', () => {
    expect(result.cases.length).toBeGreaterThan(0);
  });

  it.each(result.cases.map((entry) => entry.name))('case: %s', (name) => {
    const entry = byName.get(name);
    expect(entry, `the case "${name}" is missing — a self-test that lost a case is not a narrowed one`).toBeDefined();
    expect(entry?.passed, entry?.detail).toBe(true);
  });
});

describe('the shader agrees with the mirror', () => {
  it('draws the same four magnitude tiers, in the same order', () => {
    const calls = readShaderTierCalls();
    expect(calls.length, 'expected exactly four `starTier(dir, ...)` calls').toBe(STAR_TIERS.length);
    calls.forEach((args, index) => {
      const tier = STAR_TIERS[index];
      expect(args.length, `tier ${tier.label} has the wrong argument count`).toBe(5);
      expect(args[0], `tier ${tier.label} cellSize`).toBeCloseTo(tier.cellSize, 6);
      expect(args[1], `tier ${tier.label} chance`).toBeCloseTo(tier.chance, 6);
      expect(args[2], `tier ${tier.label} radiusMin`).toBeCloseTo(tier.radiusMin, 6);
      expect(args[3], `tier ${tier.label} radiusMax`).toBeCloseTo(tier.radiusMax, 6);
      expect(args[4], `tier ${tier.label} brightness`).toBeCloseTo(tier.tierBrightness, 6);
    });
  });

  it('keeps the centre CONTAINED in the cell (cell + local centre)', () => {
    const source = shaderSource();
    // Without the `cell +` the local centre is subtracted from the global sample
    // point and no star is ever within its own radius — the field renders empty.
    const contained = /vec3\s+center\s*=\s*cell\s*\+\s*mix\(\s*vec3\(\s*radius\s*\)\s*,\s*vec3\(\s*1\.0\s*-\s*radius\s*\)\s*,\s*jitter\s*\)/.test(source);
    expect(contained, 'the star centre must be cell-global and jittered into [radius, 1 - radius]').toBe(true);
    // And the jitter range must not revert to the legacy [0.1, 0.9] spread.
    expect(source).not.toMatch(/0\.5\s*\+\s*\(\s*rnd\s*-\s*0\.5\s*\)\s*\*\s*0\.8/);
  });

  it('sizes the support radius with the pixel arc, clamped away from zero', () => {
    const source = shaderSource();
    const sized = /radius\s*=\s*clamp\(\s*max\(\s*radiusBase\s*,\s*uPixelArc\s*\*\s*cellSize\s*\)\s*,\s*0\.02\s*,\s*0\.45\s*\)/.test(source);
    expect(sized, 'the support radius must widen to at least one pixel and stay under 0.5').toBe(true);
  });

  it('reaches exactly zero at the support radius (the continuity guarantee)', () => {
    const source = shaderSource();
    const falloff = /float\s+t\s*=\s*clamp\(\s*1\.0\s*-\s*d\s*\/\s*radius\s*,\s*0\.0\s*,\s*1\.0\s*\)/.test(source);
    expect(falloff, 'the profile must be a clamped ramp that is 0 at `radius`').toBe(true);
  });

  it('declares the pixel-arc uniform the support radius reads', () => {
    const source = shaderSource();
    expect(source).toMatch(/uniform\s+float\s+uPixelArc\s*;/);
  });
});
