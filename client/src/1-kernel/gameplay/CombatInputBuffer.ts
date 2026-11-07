/**
 * CombatInputBuffer — input buffer with configurable recovery windows and
 * ability queuing for responsive ARPG combat feel.
 *
 * Players tap abilities faster than the animation system can execute them.
 * Instead of dropping inputs, this buffer stores them up to `bufferWindowMs`
 * and releases them once the current `recoveryWindowMs` elapses. The result is
 * a snappy, forgiving combat loop where a press during recovery still counts.
 *
 * Model:
 *   press(abilityId, now)   — enqueue an input
 *   consume(now)            — pop the next executable input if recovery is over
 *   setRecovery(now, ms)    — begin/re-extend a recovery window (e.g. on swing)
 *   update(now)             — advance the clock, auto-consume when ready
 *
 * All times are caller-supplied milliseconds (monotonic), so the buffer is
 * deterministic and replay-friendly. No DOM, no wall-clock.
 *
 * Layer rule: imports only from 0-foundation and 1-kernel.
 */

export interface BufferedInput {
  readonly abilityId: string;
  /** Monotonic ms when the input was pressed. */
  readonly pressedAt: number;
  /** Optional source for debugging ('keyboard', 'gamepad', 'ai'). */
  readonly source?: string;
}

export interface CombatInputBufferOptions {
  /** How long an input stays valid after being pressed (ms). Default 300. */
  readonly bufferWindowMs?: number;
  /** How long after an execution the buffer is locked (ms). Default 400. */
  readonly recoveryWindowMs?: number;
  /** Maximum number of inputs held at once. Default 4. */
  readonly maxBuffer?: number;
}

export interface CombatInputBufferConfig {
  readonly bufferWindowMs: number;
  readonly recoveryWindowMs: number;
  readonly maxBuffer: number;
}

export class CombatInputBuffer {
  private readonly config: CombatInputBufferConfig;
  private readonly buffer: BufferedInput[] = [];
  /** Monotonic ms when the current recovery window ends. */
  private recoveryUntil = -Infinity;
  /** Monotonic ms of the last successful consume. */
  private lastConsumedAt = -Infinity;

  constructor(options: CombatInputBufferOptions = {}) {
    this.config = {
      bufferWindowMs: options.bufferWindowMs ?? 300,
      recoveryWindowMs: options.recoveryWindowMs ?? 400,
      maxBuffer: Math.max(1, options.maxBuffer ?? 4),
    };
  }

  /**
   * Record an input press. Returns true when accepted, false when the buffer
   * is full.
   */
  press(abilityId: string, pressedAt: number, source?: string): boolean {
    if (!abilityId || !Number.isFinite(pressedAt)) return false;
    if (this.buffer.length >= this.config.maxBuffer) return false;
    this.buffer.push({ abilityId, pressedAt, source });
    return true;
  }

  /**
   * Begin or extend a recovery window (e.g. when an ability animation starts).
   * Inputs arriving during recovery are buffered but not executable.
   */
  setRecovery(startAt: number, recoveryMs: number): void {
    const end = startAt + Math.max(0, recoveryMs);
    if (end > this.recoveryUntil) this.recoveryUntil = end;
  }

  /** Recovery window end time (ms). -Infinity when not recovering. */
  get recoveryEnd(): number {
    return this.recoveryUntil;
  }

  /** True when `now` is inside a recovery window. */
  isRecovering(now: number): boolean {
    return now < this.recoveryUntil;
  }

  /**
   * Consume the next buffered input if recovery is over and at least one input
   * is still fresh. Returns the input, or null when nothing can execute.
   * Consuming starts a fresh recovery window of `recoveryWindowMs`.
   */
  consume(now: number): BufferedInput | null {
    if (this.isRecovering(now)) return null;

    // Drop stale inputs (pressed too long ago to be valid).
    const cutoff = now - this.config.bufferWindowMs;
    while (this.buffer.length > 0 && this.buffer[0].pressedAt < cutoff) {
      this.buffer.shift();
    }

    const input = this.buffer.shift();
    if (!input) return null;

    this.lastConsumedAt = now;
    this.recoveryUntil = now + this.config.recoveryWindowMs;
    return input;
  }

  /** How many inputs are currently held (including stale ones awaiting sweep). */
  get pendingCount(): number {
    return this.buffer.length;
  }

  /** True when at least one input is waiting and recovery is over at `now`. */
  readyAt(now: number): boolean {
    return this.buffer.length > 0 && now >= this.recoveryUntil;
  }

  /** Clear all buffered inputs without consuming them. */
  clear(): void {
    this.buffer.length = 0;
  }

  /** Advance the clock and auto-consume when an input is ready. Returns the consumed input, if any. */
  update(now: number): BufferedInput | null {
    return this.consume(now);
  }

  /** Snapshot for debugging / replay. */
  snapshot(): {
    readonly pending: readonly BufferedInput[];
    readonly recoveryUntil: number;
    readonly lastConsumedAt: number;
  } {
    return {
      pending: [...this.buffer],
      recoveryUntil: this.recoveryUntil,
      lastConsumedAt: this.lastConsumedAt,
    };
  }
}
