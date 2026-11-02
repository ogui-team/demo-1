/**
 * 2-systems/gameplay/systems/score/RiskRewardScore.ts
 * Risk-reward scoring ledger — reward and penalty share one ledger with a floor.
 *
 * Used by: Lollipops (q3_lollipops) — reward and penalty scoring share one ledger.
 *
 * Tracks score with a floor at zero. Rewards add, penalties subtract but never
 * below zero. Also tracks a "risk multiplier" that increases with consecutive
 * rewards and resets on penalties.
 */

export interface RiskRewardScoreConfig {
  /** Starting score. */
  startScore: number;
  /** Floor — score never goes below this. Default 0. */
  floor: number;
  /** Multiplier applied to rewards. */
  rewardMultiplier: number;
  /** Multiplier applied to penalties. */
  penaltyMultiplier: number;
}

export const DEFAULT_RISK_REWARD_SCORE_CONFIG: RiskRewardScoreConfig = {
  startScore: 0,
  floor: 0,
  rewardMultiplier: 1,
  penaltyMultiplier: 1,
};

export interface RiskRewardScoreState {
  score: number;
  streak: number;
}

export class RiskRewardScore {
  private readonly config: Required<RiskRewardScoreConfig>;
  private score: number;
  private streak: number;

  constructor(config: RiskRewardScoreConfig = DEFAULT_RISK_REWARD_SCORE_CONFIG) {
    this.config = { ...DEFAULT_RISK_REWARD_SCORE_CONFIG, ...config };
    this.score = config.startScore;
    this.streak = 0;
  }

  /** Add a reward. Increases streak and score. */
  reward(amount: number): void {
    this.streak++;
    const gain = amount * this.config.rewardMultiplier * (1 + this.streak * 0.1);
    this.score = Math.max(this.config.floor, this.score + gain);
  }

  /** Apply a penalty. Resets streak and reduces score (not below floor). */
  penalty(amount: number): void {
    this.streak = 0;
    const loss = amount * this.config.penaltyMultiplier;
    this.score = Math.max(this.config.floor, this.score - loss);
  }

  /** Set score directly (respects floor). */
  setScore(value: number): void {
    this.score = Math.max(this.config.floor, value);
  }

  getState(): RiskRewardScoreState {
    return { score: this.score, streak: this.streak };
  }

  getScore(): number {
    return this.score;
  }

  getStreak(): number {
    return this.streak;
  }

  reset(): void {
    this.score = this.config.startScore;
    this.streak = 0;
  }
}
