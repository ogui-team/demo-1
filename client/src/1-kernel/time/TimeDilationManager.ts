// File: client/src/1-kernel/time/TimeDilationManager.ts
// Phase 4 — Deterministic Time & Task Scheduler Core.
//
// Time-dilation modifiers for gameplay flow: slow-motion, pause and arbitrary
// time-scale multipliers. The manager applies a scale to incoming real-time
// deltas BEFORE they reach the fixed-step loop, so the physics integrator
// always sees constant `fixedDeltaTime` steps — mathematical stability is
// preserved because the accumulator still advances in whole fixed steps.
//
// Design rules:
//  - Data-driven only: pure number math, no DOM / UI imports.
//  - Deterministic: same scale sequence → same dilated deltas.
//  - timeScale is clamped to [minTimeScale, maxTimeScale]; 0 == paused.
//  - The dilated delta is what feeds DeterministicTimeLoop.advance, so the
//    fixed-step backbone is never fed fractional or variable steps.

export type TimeDilationOptions = {
  /** Default time scale (1.0 = normal speed). */
  timeScale?: number;
  /** Minimum allowed time scale. Default 0 (pause allowed). */
  minTimeScale?: number;
  /** Maximum allowed time scale. Default 8 (8x fast-forward). */
  maxTimeScale?: number;
};

/**
 * Time-dilation manager.
 *
 * `dilate(realDeltaSeconds)` returns `realDeltaSeconds * timeScale`, clamped
 * so the fixed-step loop never receives more than one maxFrameSkip worth of
 * accumulated time per call (caller is responsible for chunking large frames).
 *
 * pause() sets timeScale to 0 so the accumulator stops growing; resume()
 * restores the previous scale.
 */
export class TimeDilationManager {
  private _timeScale: number;
  private readonly minTimeScale: number;
  private readonly maxTimeScale: number;
  private _paused = false;
  private _scaleBeforePause: number;

  constructor(options: TimeDilationOptions = {}) {
    const min = options.minTimeScale ?? 0;
    const max = options.maxTimeScale ?? 8;
    if (!Number.isFinite(min) || min < 0) {
      throw new RangeError('TimeDilationManager: minTimeScale must be >= 0');
    }
    if (!Number.isFinite(max) || max <= 0 || max < min) {
      throw new RangeError('TimeDilationManager: maxTimeScale must be > 0 and >= minTimeScale');
    }
    this.minTimeScale = min;
    this.maxTimeScale = max;

    const initial = options.timeScale ?? 1;
    this._timeScale = this._clamp(initial);
    this._scaleBeforePause = this._timeScale;
  }

  /** Current time scale (0 == paused). */
  get timeScale(): number {
    return this._paused ? 0 : this._timeScale;
  }

  /** True when paused (timeScale == 0). */
  get isPaused(): boolean {
    return this._paused;
  }

  /** Minimum allowed time scale. */
  get minTimeScaleValue(): number {
    return this.minTimeScale;
  }

  /** Maximum allowed time scale. */
  get maxTimeScaleValue(): number {
    return this.maxTimeScale;
  }

  private _clamp(value: number): number {
    return Math.max(this.minTimeScale, Math.min(this.maxTimeScale, value));
  }

  /**
   * Set the time scale. 0 pauses; values < 1 slow-motion; > 1 fast-forward.
   * Clamped to [minTimeScale, maxTimeScale].
   *
   * When already paused, the scale is recorded for a later `resume()` but the
   * manager stays paused — setting a non-zero scale does not auto-resume.
   */
  setTimeScale(scale: number): void {
    const clamped = this._clamp(scale);
    this._timeScale = clamped;
    this._scaleBeforePause = clamped;
    if (clamped <= 0) {
      this._paused = true;
    }
    // If already paused, stay paused; don't auto-resume on a non-zero scale.
  }

  /** Pause the flow of time (scale -> 0). */
  pause(): void {
    if (this._paused) return;
    this._scaleBeforePause = this._timeScale;
    this._timeScale = 0;
    this._paused = true;
  }

  /** Resume time at the scale active before pause (or 1 if never set). */
  resume(): void {
    if (!this._paused) return;
    this._timeScale = this._scaleBeforePause;
    this._paused = false;
  }

  /** Toggle pause state. Returns the new paused state. */
  togglePause(): boolean {
    if (this._paused) {
      this.resume();
      return false;
    }
    this.pause();
    return true;
  }

  /**
   * Dilate a real-time delta by the current time scale.
   *
   * Returns the dilated delta in seconds. When paused, returns 0 so the
   * fixed-step loop advances nothing.
   */
  dilate(realDeltaSeconds: number): number {
    if (!Number.isFinite(realDeltaSeconds) || realDeltaSeconds < 0) return 0;
    const delta = realDeltaSeconds;
    return this._paused ? 0 : delta * this._timeScale;
  }

  /** Dilate and snap to a whole number of fixed steps (quantized time). */
  dilateToFixedSteps(realDeltaSeconds: number, fixedDeltaTime: number): {
    readonly dilatedSeconds: number;
    readonly fixedSteps: number;
    readonly remainderSeconds: number;
  } {
    const dilated = this.dilate(realDeltaSeconds);
    const steps = Math.floor(dilated / fixedDeltaTime);
    const used = steps * fixedDeltaTime;
    const remainder = dilated - used;
    return { dilatedSeconds: dilated, fixedSteps: steps, remainderSeconds: remainder };
  }

  /** Reset to the initial time scale, un-paused. */
  reset(): void {
    this._timeScale = this._clamp(1);
    this._paused = false;
    this._scaleBeforePause = this._timeScale;
  }
}

export const defaultTimeDilationManager = new TimeDilationManager();
