/**
 * 2-systems/gameplay/systems/combat/HitboxExpansion.ts
 * Time-windowed hitbox expansion for combat attacks.
 *
 * Used by: Ninja Assault (q4_ninja_assault) — slash widens hitbox for a window.
 *
 * Given a base hitbox and an expansion curve over the attack window, returns
 * the expanded bounds at a given time within the window. The expansion is
 * expressed as combat data (radius multiplier + duration), not inline logic.
 */

export interface HitboxExpansionConfig {
  /** Base radius of the hitbox, in metres. */
  baseRadius: number;
  /** Maximum expansion multiplier (e.g. 2 = double radius at peak). */
  maxMultiplier: number;
  /** Duration of the expansion window, in seconds. */
  windowDuration: number;
  /** Ease curve: 0 = linear, 1 = quadratic ease-in-out. */
  ease: number;
}

export const DEFAULT_HITBOX_EXPANSION_CONFIG: HitboxExpansionConfig = {
  baseRadius: 0.5,
  maxMultiplier: 2.0,
  windowDuration: 0.4,
  ease: 1.0,
};

export interface ExpandedHitbox {
  /** Expanded radius at this point in the window. */
  radius: number;
  /** Expansion progress [0,1]. */
  progress: number;
  /** Whether the window is still active. */
  active: boolean;
}

export class HitboxExpansion {
  private readonly config: Required<HitboxExpansionConfig>;
  private windowStart = 0;
  private active = false;

  constructor(config: HitboxExpansionConfig = DEFAULT_HITBOX_EXPANSION_CONFIG) {
    this.config = { ...DEFAULT_HITBOX_EXPANSION_CONFIG, ...config };
  }

  /** Start the expansion window. Call this when the attack begins. */
  begin(windowStartTime: number): void {
    this.windowStart = windowStartTime;
    this.active = true;
  }

  /** End the expansion window early. */
  end(): void {
    this.active = false;
  }

  /**
   * Get the expanded hitbox at the given time.
   * Returns null if the window is not active or the time is outside the window.
   */
  getAt(time: number): ExpandedHitbox | null {
    if (!this.active) return null;

    const elapsed = time - this.windowStart;
    if (elapsed < 0 || elapsed > this.config.windowDuration) {
      this.active = false;
      return null;
    }

    const progress = elapsed / this.config.windowDuration;
    // Ease: quadratic ease-in-out when ease >= 1, linear otherwise.
    const eased = this.config.ease >= 1
      ? progress < 0.5
        ? 2 * progress * progress
        : 1 - Math.pow(-2 * progress + 2, 2) / 2
      : progress;

    const multiplier = 1 + (this.config.maxMultiplier - 1) * eased;

    return {
      radius: this.config.baseRadius * multiplier,
      progress,
      active: true,
    };
  }

  isActive(): boolean {
    return this.active;
  }
}
