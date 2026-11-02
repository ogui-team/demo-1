/**
 * 2-systems/gameplay/systems/timing/CatchWindow.ts
 * Timing window for catch mechanics — a miss is possible.
 *
 * Used by: Sombreros (q3_sombreros) — catching is a timing window.
 *
 * Given a target time and a window half-width, reports whether an action at a
 * given time is "early", "on time" (caught), or "late" (missed).
 */

export interface CatchWindowConfig {
  /** Half-width of the catch window, in seconds. */
  windowHalfWidth: number;
}

export const DEFAULT_CATCH_WINDOW_CONFIG: CatchWindowConfig = {
  windowHalfWidth: 0.15,
};

export type CatchResult = 'early' | 'caught' | 'missed';

export interface CatchWindowResult {
  result: CatchResult;
  /** How far off the target time the action was, in seconds (negative = early). */
  offset: number;
}

export class CatchWindow {
  private readonly config: Required<CatchWindowConfig>;
  private targetTime: number;

  constructor(config: CatchWindowConfig = DEFAULT_CATCH_WINDOW_CONFIG) {
    this.config = { ...DEFAULT_CATCH_WINDOW_CONFIG, ...config };
    this.targetTime = 0;
  }

  /** Set the target catch time. */
  setTarget(targetTime: number): void {
    this.targetTime = targetTime;
  }

  /** Evaluate an action at the given time. */
  evaluate(actionTime: number): CatchWindowResult {
    const offset = actionTime - this.targetTime;
    const absOffset = Math.abs(offset);

    let result: CatchResult;
    if (absOffset <= this.config.windowHalfWidth) {
      result = 'caught';
    } else if (offset < 0) {
      result = 'early';
    } else {
      result = 'missed';
    }

    return { result, offset };
  }

  getTargetTime(): number {
    return this.targetTime;
  }

  reset(): void {
    this.targetTime = 0;
  }
}
