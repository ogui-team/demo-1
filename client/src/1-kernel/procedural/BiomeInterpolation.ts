/**
 * BiomeInterpolation — Daggerfall's two-field climate blend.
 *
 * The terrain shader chose grass / dirt / rock / snow from HEIGHT and SLOPE
 * alone, so a cold wet valley and a cold dry one looked the same. Daggerfall's
 * chart is a rectangle of TEMPERATURE × MOISTURE: the same elevation can be
 * forest, desert or tundra depending on where it sits in that rectangle.
 *
 * Pure, deterministic, no DOM. Values are 0..1; the output weights are
 * normalised so they sum to 1 and can be used directly as splat weights.
 */

export interface BiomeClimate {
  /** 0 = frozen, 1 = tropical. */
  readonly temperature: number;
  /** 0 = desert, 1 = rainforest. */
  readonly moisture: number;
  /** 0 = flat, 1 = vertical. Optional: only sharpens the rock line. */
  readonly slope?: number;
}

export interface BiomeWeights {
  readonly grass: number;
  readonly dirt: number;
  readonly rock: number;
  readonly snow: number;
}

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

/** Neutral climate: the height/slope-only behaviour the shader had before. */
export const NEUTRAL_BIOME_CLIMATE: BiomeClimate = { temperature: 0.5, moisture: 0.5 };

/**
 * The four splat weights for a climate point.
 *
 * Thresholds are stated rather than hidden: snow below 0.45 temperature,
 * rock above 0.55 dryness, and the remainder split by warmth × moisture. A
 * caller that disagrees with the balance edits one number here.
 */
export function resolveBiomeWeights(climate: BiomeClimate): BiomeWeights {
  const temperature = clamp01(climate.temperature);
  const moisture = clamp01(climate.moisture);
  const slope = clamp01(climate.slope ?? 0);

  const snow = clamp01((0.45 - temperature) / 0.45);
  const dryness = clamp01((0.45 - moisture) / 0.45);
  // Slope sharpens rock but cannot exceed it: clamp BEFORE the remainder is
  // taken, or the four weights stop summing to 1 and the splat darkens.
  const rock = clamp01(dryness + slope * 0.35 * (1 - snow));
  const grass = clamp01(temperature * moisture) * (1 - snow) * (1 - rock);
  const dirt = Math.max(0, 1 - snow - rock - grass);

  // Normalise. Floating-point drift must never produce weights that sum to
  // 0.98: the splat would darken every texel.
  const total = snow + rock + grass + dirt;
  if (total <= 0) {
    return { grass: 1, dirt: 0, rock: 0, snow: 0 };
  }
  return {
    grass: grass / total,
    dirt: dirt / total,
    rock: rock / total,
    snow: snow / total,
  };
}

/** True when the climate is neutral, i.e. the shader keeps its authored lines. */
export function isNeutralBiomeClimate(climate: BiomeClimate): boolean {
  return clamp01(climate.temperature) === 0.5
    && clamp01(climate.moisture) === 0.5
    && clamp01(climate.slope ?? 0) === 0;
}