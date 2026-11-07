// File: client/src/1-kernel/terrain/TerrainStampMath.ts
// Phase 2 / P1 — Terrain Editing Tools Core.
//
// Mathematical building blocks for terrain stamps and smoothings:
//   - smoothstep / smootherstep ease curves
//   - linear, gaussian, cosine falloffs for stamp influence
//   - soft transition zones between stamped and untouched terrain
//
// All functions are pure, operate on [0,1] normalised t, and clamp inputs so
// they never produce NaN or out-of-range results. Used by the editor terrain
// pen and building-platform flattening to carve soft edges into the heightfield.
//
// Design rules:
//  - Data-driven only: pure number math, no render / DOM / three.js imports.
//  - Deterministic: same input → same output, no Math.random, no globals.

/** Clamp `v` into [0, 1]. */
export function unit(v: number): number {
  return Math.max(0, Math.min(1, v));
}

/** Classic smoothstep: 3t² − 2t³. C¹ continuous (value and first derivative match at ends). */
export function smoothstep(t: number): number {
  const x = unit(t);
  return x * x * (3 - 2 * x);
}

/** Smootherstep: 6t⁵ − 15t⁴ + 10t³. C² continuous (first two derivatives match at ends). */
export function smootherstep(t: number): number {
  const x = unit(t);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

/** Linear falloff: 1 − t. Full influence at t=0, none at t=1. */
export function linearFalloff(t: number): number {
  return 1 - unit(t);
}

/** Cosine falloff: 0.5 × (1 + cos(πt)). Smooth ease-out to zero. */
export function cosineFalloff(t: number): number {
  const x = unit(t);
  return 0.5 * (1 + Math.cos(Math.PI * x));
}

/**
 * Gaussian falloff centred at 0 with standard deviation `sigma`.
 *
 *   g(t) = exp(−(t / sigma)²)
 *
 * Full influence at t=0, asymptotic to zero. Use `sigma` to control how
 * quickly influence drops off: larger sigma = broader, softer stamp.
 */
export function gaussianFalloff(t: number, sigma: number): number {
  const x = Math.abs(t);
  const s = sigma <= 0 ? 1e-6 : sigma;
  return Math.exp(-(x * x) / (s * s));
}

/**
 * Radial falloff at distance `d` from a stamp centre, over `radius`.
 *
 * Normalises `t = d / radius` (clamped to [0,1]) and applies `falloff`.
 * Returns 0 when `d >= radius` (outside the stamp footprint).
 */
export function radialFalloff(
  d: number,
  radius: number,
  falloff: (t: number) => number,
): number {
  if (radius <= 0) return 0;
  const t = unit(d / radius);
  if (t >= 1) return 0;
  return falloff(t);
}

/**
 * Blend two height values with a falloff weight.
 *
 *   result = base * (1 − weight) + stamp * weight
 *
 * `weight` is typically `radialFalloff(d, radius, falloffCurve)`.
 */
export function blendHeight(
  base: number,
  stamp: number,
  weight: number,
): number {
  const w = unit(weight);
  return base * (1 - w) + stamp * w;
}

/**
 * Parameters for a soft building-platform transition zone.
 *
 * A platform is stamped at `targetHeight` inside `innerRadius`, then fades
 * to the surrounding terrain over `transitionWidth`. Beyond
 * `innerRadius + transitionWidth` the terrain is untouched.
 */
export interface SoftTransitionParams {
  /** Radius of the fully-flattened inner platform (metres). */
  innerRadius: number;
  /** Width of the soft fade band outside the platform (metres). Default 2. */
  transitionWidth?: number;
  /** Falloff curve for the fade band. Default `smoothstep`. */
  falloff?: (t: number) => number;
}

/**
 * Compute the stamped height at distance `d` from a platform centre.
 *
 *   - d <= innerRadius        → targetHeight (full platform)
 *   - innerRadius < d < edge  → blend from targetHeight down to baseHeight
 *   - d >= edge               → baseHeight (untouched terrain)
 *
 * The blend uses the falloff curve over the normalised transition distance,
 * so `smoothstep` gives a C¹ edge and `smootherstep` gives a C² edge.
 *
 * @param d            Distance from platform centre (metres).
 * @param targetHeight Flattened platform height (metres).
 * @param baseHeight   Surrounding terrain height (metres).
 * @param params       Transition-zone parameters.
 * @returns The stamped height at distance `d`.
 */
export function softTransitionHeight(
  d: number,
  targetHeight: number,
  baseHeight: number,
  params: SoftTransitionParams,
): number {
  const innerRadius = Math.max(0, params.innerRadius);
  const transitionWidth = params.transitionWidth ?? 2;
  const falloff = params.falloff ?? smoothstep;
  const edge = innerRadius + transitionWidth;

  if (d <= innerRadius) return targetHeight;
  if (d >= edge) return baseHeight;

  // Normalised distance through the transition band: 0 at innerRadius, 1 at edge.
  const t = (d - innerRadius) / transitionWidth;
  // Influence of the stamp fades from 1 → 0 across the band.
  const weight = 1 - unit(falloff(t));
  return blendHeight(baseHeight, targetHeight, weight);
}

/**
 * Gaussian bump (positive) or dent (negative) centred at `d = 0`.
 *
 *   result = baseHeight + amplitude × exp(−(d / sigma)²)
 *
 * Useful for small terrain stamps (boulders, molehills, craters).
 */
export function gaussianBump(
  d: number,
  baseHeight: number,
  amplitude: number,
  sigma: number,
): number {
  if (sigma <= 0) return baseHeight;
  return baseHeight + amplitude * Math.exp(-(d * d) / (sigma * sigma));
}
