/**
 * QA types for minigame quality control.
 *
 * Every game across all 4 quadrants (52 games) is scored on a 0-10 scale
 * across four dimensions. A discriminator loop feeds per-game feedback back
 * to the implementing agent until each game reaches the target threshold.
 */

export type QADimension = 'lifecycle' | 'disposal' | 'playability' | 'contract';

/**
 * Per-dimension score and rationale. 0 = missing/broken, max = fully compliant.
 */
export interface QADimensionScore {
  dimension: QADimension;
  score: number;
  max: number;
  rationale: string;
}

/**
 * Full QA result for a single game.
 */
export interface QAResult {
  gameId: string;
  label: string;
  quadrant: number;
  index: number;
  total: number;
  maxTotal: number;
  dimensions: QADimensionScore[];
  feedback: string[];
  passed: boolean;
}

/**
 * Threshold a game must reach to be considered "shippable".
 */
export const QA_PASS_THRESHOLD = 8;

/**
 * Max score per dimension.
 */
export const QA_DIMENSION_MAX: Record<QADimension, number> = {
  lifecycle: 3,
  disposal: 3,
  playability: 2,
  contract: 2,
};
