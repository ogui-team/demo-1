/**
 * 2-systems/gameplay/systems/selection/PolarSelector.ts
 * Polar-coordinate wheel selection — compares colour at the selected angle.
 *
 * Used by: Crazy Shuffle (q3_crazy_shuffle) — wheel selection is polar state.
 *
 * Given a set of options arranged around a circle and a selector angle, returns
 * the option at that angle. Also supports colour comparison at the selected
 * position for match-based games.
 */

export interface PolarSelectorConfig {
  /** Number of options around the wheel. */
  optionCount: number;
  /** Radius of the selection wheel, in metres. */
  radius: number;
  /** Starting angle in radians (where option 0 is placed). */
  startAngle: number;
}

export const DEFAULT_POLAR_SELECTOR_CONFIG: PolarSelectorConfig = {
  optionCount: 4,
  radius: 1.6,
  startAngle: 0,
};

export interface PolarSelectorResult {
  /** Index of the selected option. */
  selectedIndex: number;
  /** Position of the selected option on the wheel. */
  position: { x: number; z: number };
  /** Angle of the selected option, in radians. */
  angle: number;
}

export class PolarSelector {
  private readonly config: Required<PolarSelectorConfig>;
  private angle: number;

  constructor(config: PolarSelectorConfig = DEFAULT_POLAR_SELECTOR_CONFIG) {
    this.config = { ...DEFAULT_POLAR_SELECTOR_CONFIG, ...config };
    this.angle = config.startAngle;
  }

  /** Set the selector angle directly. */
  setAngle(angle: number): void {
    this.angle = angle;
  }

  /** Rotate the selector by delta radians. */
  rotate(delta: number): void {
    this.angle += delta;
  }

  /** Get the current selection result. */
  select(): PolarSelectorResult {
    const optionAngle = (2 * Math.PI) / this.config.optionCount;
    const selectedIndex = Math.floor(
      (((this.angle - this.config.startAngle) % (2 * Math.PI)) + 2 * Math.PI) / optionAngle,
    ) % this.config.optionCount;

    const actualAngle = this.config.startAngle + selectedIndex * optionAngle;
    return {
      selectedIndex,
      position: {
        x: Math.cos(actualAngle) * this.config.radius,
        z: Math.sin(actualAngle) * this.config.radius,
      },
      angle: actualAngle,
    };
  }

  /** Get the position of an option by index. */
  getOptionPosition(index: number): { x: number; z: number } {
    const optionAngle = (2 * Math.PI) / this.config.optionCount;
    const actualAngle = this.config.startAngle + index * optionAngle;
    return {
      x: Math.cos(actualAngle) * this.config.radius,
      z: Math.sin(actualAngle) * this.config.radius,
    };
  }

  getAngle(): number {
    return this.angle;
  }

  reset(): void {
    this.angle = this.config.startAngle;
  }
}
