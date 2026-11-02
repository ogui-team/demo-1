/**
 * 1-kernel/core/kernel/TimeScale.ts
 * Global time scale — one engine time scale instead of private speed fields.
 *
 * Used by: Time Warp Tickers (q4_time_warp_tickers) — clocks raise one engine time scale.
 *
 * A single mutable time scale multiplier. All game clocks should multiply their
 * dt by this value instead of maintaining private speed fields. Changing the
 * time scale affects every clock uniformly — slow motion, fast forward, pause.
 */

export class TimeScale {
  private scale = 1.0;
  private readonly listeners: Array<(scale: number) => void> = [];

  /** Get the current time scale. */
  get(): number {
    return this.scale;
  }

  /** Set the time scale. Notifies all listeners. */
  set(scale: number): void {
    this.scale = Math.max(0, scale);
    for (const listener of this.listeners) {
      listener(this.scale);
    }
  }

  /** Multiply the current scale by a factor. */
  multiply(factor: number): void {
    this.set(this.scale * Math.max(0, factor));
  }

  /** Apply the time scale to a dt value. Returns scaled dt. */
  scaleDt(dt: number): number {
    return dt * this.scale;
  }

  /** Subscribe to time scale changes. Returns an unsubscribe function. */
  subscribe(listener: (scale: number) => void): () => void {
    this.listeners.push(listener);
    return () => {
      const idx = this.listeners.indexOf(listener);
      if (idx >= 0) this.listeners.splice(idx, 1);
    };
  }

  reset(): void {
    this.set(1.0);
  }
}

export const globalTimeScale = new TimeScale();
