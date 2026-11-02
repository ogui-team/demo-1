/**
 * 2-systems/gameplay/systems/controls/AxisLock.ts
 * Axis-locked input — one axis of intent, the other scripted.
 *
 * Used by: French Baker (q2_french_baker) — tray movement is one axis.
 *
 * Given raw input on both axes, locks one axis to a scripted value and passes
 * the other through. The locked axis can be a fixed value or a function of time.
 */

export interface AxisLockConfig {
  /** Which axis is locked: 'x' or 'z'. */
  lockedAxis: 'x' | 'z';
  /** The locked value, or a function of time returning the value. */
  lockedValue: number | ((time: number) => number);
  /** Whether input on the locked axis is ignored. */
  ignoreInputOnLocked: boolean;
}

export const DEFAULT_AXIS_LOCK_CONFIG: AxisLockConfig = {
  lockedAxis: 'z',
  lockedValue: 0,
  ignoreInputOnLocked: true,
};

export interface AxisLockResult {
  /** The resolved x input. */
  x: number;
  /** The resolved z input. */
  z: number;
}

export class AxisLock {
  private readonly config: Required<AxisLockConfig>;

  constructor(config: AxisLockConfig = DEFAULT_AXIS_LOCK_CONFIG) {
    this.config = { ...DEFAULT_AXIS_LOCK_CONFIG, ...config };
  }

  /**
   * Resolve input with the axis lock applied.
   * @param inputX Raw input on x axis, in [-1, 1].
   * @param inputZ Raw input on z axis, in [-1, 1].
   * @param time Current time in seconds (used if lockedValue is a function).
   */
  resolve(inputX: number, inputZ: number, time: number): AxisLockResult {
    const locked = typeof this.config.lockedValue === 'function'
      ? this.config.lockedValue(time)
      : this.config.lockedValue;

    if (this.config.lockedAxis === 'x') {
      return {
        x: this.config.ignoreInputOnLocked ? locked : inputX,
        z: inputZ,
      };
    } else {
      return {
        x: inputX,
        z: this.config.ignoreInputOnLocked ? locked : inputZ,
      };
    }
  }
}
