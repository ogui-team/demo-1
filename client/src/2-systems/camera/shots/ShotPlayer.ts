// File: client/src/2-systems/camera/shots/ShotPlayer.ts
//
// ONE SHOT, PLAYING ON GAME TIME
// ==============================
// The whole point of this class is one decision: it advances by a delta the CALLER
// supplies, and it has no idea where that delta came from.
//
// The fly-through demo needed a wall clock and said so at length, because it stops
// the simulation: `Engine.time.now()` stops when the demo freezes the scene, so a
// camera driven from it would freeze on the same frame — which is the entire reason
// the demo has its own `onRender` hook. That reasoning is correct there and exactly
// wrong here. A dialogue camera that reads a wall clock keeps moving while the game
// is paused, moves at the wrong speed under `setEngineTimeScale(0.5)`, and moves at
// a different speed on a 30 Hz laptop than a 165 Hz one. Nobody notices any of those
// individually; together they are why "the cutscene feels wrong" is so hard to fix.
//
// So: no clock, no `Engine`, no `performance`, no imports.

import {
  sampleShot,
  scaleSample,
  shotWeight,
  type CinematicShot,
  type ShotSample,
} from './CinematicShot';

export interface ShotPlayerOptions {
  /**
   * Seconds of cross-fade at each end, total. 0 starts and ends at full strength,
   * which pops — see `shotWeight`.
   */
  readonly blendSeconds?: number;
  /** Start paused. For a shot assembled before it is allowed to move. */
  readonly startPaused?: boolean;
  /** Called once when a non-looping shot reaches its end. Not on `seek` past it. */
  readonly onFinish?: () => void;
}

export class ShotPlayer {
  private readonly shot: CinematicShot;
  private readonly blendSeconds: number;
  private readonly onFinish: (() => void) | undefined;
  private elapsedSeconds = 0;
  private running: boolean;
  private ended = false;

  constructor(shot: CinematicShot, options: ShotPlayerOptions = {}) {
    this.shot = shot;
    this.blendSeconds = options.blendSeconds ?? 0.6;
    this.onFinish = options.onFinish;
    this.running = options.startPaused !== true;
  }

  get id(): string {
    return this.shot.id;
  }

  get durationSeconds(): number {
    return this.shot.durationSeconds;
  }

  get timeSeconds(): number {
    return this.elapsedSeconds;
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** True once a non-looping shot has reached its end. A loop never ends. */
  get isFinished(): boolean {
    return this.ended;
  }

  play(): void {
    if (this.ended) return;
    this.running = true;
  }

  pause(): void {
    this.running = false;
  }

  toggle(): void {
    if (this.running) this.pause();
    else this.play();
  }

  /**
   * Jump to a time. Does NOT fire `onFinish`.
   *
   * Seeking is a scrub, and a scrubber that fires "finished" every time the handle
   * crosses the end turns the finish callback into something a preview cannot use.
   */
  seek(seconds: number): void {
    this.elapsedSeconds = Math.max(0, seconds);
    this.ended = false;
  }

  /** Back to the start, not finished, still paused if it was paused. */
  restart(): void {
    this.elapsedSeconds = 0;
    this.ended = false;
  }

  /**
   * Advance by a GAME delta, in seconds. Negative deltas are ignored rather than
   * clamped to zero: a negative delta means the caller has a bug, and silently
   * treating it as "no time passed" hides it until the shot plays backwards.
   */
  advance(deltaSeconds: number): void {
    if (!this.running || this.ended || !(deltaSeconds > 0)) return;
    this.elapsedSeconds += deltaSeconds;
    if (!this.shot.loop && this.elapsedSeconds >= this.shot.durationSeconds) {
      this.elapsedSeconds = this.shot.durationSeconds;
      this.ended = true;
      this.running = false;
      this.onFinish?.();
      return;
    }
    if (this.shot.loop) {
      // Wrapped, not accumulated: at 30 fps a 7 s shot would otherwise drift by up
      // to a third of a second per wrap, and a login vista that visibly jumps is
      // the one thing a login screen cannot afford.
      this.elapsedSeconds %= this.shot.durationSeconds;
    }
  }

  /** The blended sample for the CURRENT time. Blend weight included. */
  sample(): ShotSample {
    const raw = sampleShot(this.shot, this.elapsedSeconds);
    return scaleSample(raw, shotWeight(this.elapsedSeconds, this.shot.durationSeconds, this.blendSeconds));
  }
}