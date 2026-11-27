// File: client/src/1-kernel/core/audio/AudioGraph.ts
//
// Milestone 17 — sound cue graph math: distance attenuation curves, weighted
// randomizer, mixer gain. Pure.

export type AttenuationCurve = 'linear' | 'logarithmic' | 'inverse' | 'custom';

export interface AttenuationParams {
  curve: AttenuationCurve;
  minDistance: number;
  maxDistance: number;
}

/** Gain in [0,1] at `distance` for the given curve. 1 at/below min, 0 at/above max. */
export function attenuationGain(distance: number, params: AttenuationParams): number {
  const { curve, minDistance, maxDistance } = params;
  if (distance <= minDistance) return 1;
  if (distance >= maxDistance) return 0;
  const t = (distance - minDistance) / (maxDistance - minDistance);
  switch (curve) {
    case 'linear': return 1 - t;
    case 'logarithmic': return 1 - Math.log10(1 + t * 9) / 1; // normalized-ish
    case 'inverse': return minDistance / Math.max(minDistance, distance);
    case 'custom': return 1 - t * t;
  }
}

export interface WeightedEntry<T> { item: T; weight: number }

/** Weighted random pick (deterministic when passed a seeded rng). */
export function weightedPick<T>(entries: WeightedEntry<T>[], rng: () => number = Math.random): T | null {
  const total = entries.reduce((sum, entry) => sum + Math.max(0, entry.weight), 0);
  if (total <= 0) return null;
  let roll = rng() * total;
  for (const entry of entries) {
    roll -= Math.max(0, entry.weight);
    if (roll <= 0) return entry.item;
  }
  return entries[entries.length - 1]?.item ?? null;
}

/** Mixer: sum of weighted gains, clamped to [0,1]. */
export function mixGains(gains: number[]): number {
  const sum = gains.reduce((a, b) => a + b, 0);
  return Math.max(0, Math.min(1, sum));
}