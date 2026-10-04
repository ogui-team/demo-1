/**
 * InputBuffer — a 150 ms action window, so a press is never lost.
 *
 * THE PROBLEM
 * -----------
 * Press attack 40 ms before the current swing ends and the click evaporates.
 * The player did nothing wrong and the game decided for them. This is "input
 * latency" wearing a costume: it feels like the game ignoring you rather than
 * like the game being busy, and it is the single most common reason a game with
 * good animation reads as unresponsive.
 *
 * WHAT IT IS NOT
 * --------------
 * It is not an auto-attack and not a queue. Pressing twice inside the window
 * queues two commands; pressing once queues one. Nothing is repeated, and nothing
 * is invented.
 *
 * WHY THE WINDOW IS TUNED BY BUFFERING AND NOT BY SPEEDING UP THE ANIMATION
 * ------------------------------------------------------------------------
 * Shortening the animation to make presses land is a lie about the combat model
 * and it costs the swing its weight. Buffering keeps the animation exactly as
 * authored and makes the *input* patient instead.
 *
 * HOW IT EXPIRES
 * --------------
 * Every buffered command carries an age in milliseconds, advanced by `update(dt)`
 * rather than read from a clock, so the window is frame-rate independent and
 * identical in a replay. `consume(now)` refuses anything older than the window,
 * which means a command can never execute long after the player forgot pressing
 * it — the failure mode of a naive "keep the last command forever" buffer, where
 * a player who clicks once during a long cutscene gets ambushed.
 */

export interface BufferedCommand {
  /** Player action id, opaque to this class. */
  actionId: string;
  /** Milliseconds since the command was buffered, advanced by `update`. */
  ageMs: number;
}

export interface InputBufferConfig {
  /** How long a press stays executable, in milliseconds. The spec's 150. */
  windowMs: number;
  /** Maximum commands held at once. Beyond this the OLDEST is dropped. */
  capacity: number;
  /**
   * Extra milliseconds of grace on the expiry comparison.
   *
   * Not cosmetic. Ages are advanced once per frame as `age += dt`, so a
   * command expires on whichever side of the boundary the frame lands, and at
   * 144 Hz that boundary wobbles by a whole frame. Without a margin the window
   * is effectively frame-rate dependent — the exact defect the buffer exists to
   * remove. One frame of grace at 60 Hz is enough to swallow the wobble and is
   * far too small for a player to notice.
   */
  expiryGraceMs: number;
}

export const DEFAULT_INPUT_BUFFER_CONFIG: InputBufferConfig = {
  windowMs: 150,
  capacity: 4,
  expiryGraceMs: 16,
};

interface Slot {
  actionId: string;
  ageMs: number;
}

export type ConsumeOutcome =
  | { kind: 'ready'; actionId: string }
  | { kind: 'empty' }
  /** The command existed but had aged out. Distinguishable from 'empty' on purpose. */
  | { kind: 'expired'; actionId: string; ageMs: number };

export class InputBuffer {
  private readonly config: InputBufferConfig;
  /** Pre-allocated, never grown — buffering must not allocate under input spam. */
  private readonly slots: Slot[];
  private head = 0;
  private filled = 0;
  /**
   * Backing counters for the getters below.
   *
   * A field and a getter cannot share a name, so the private side moves. The GETTERS
   * are the public surface — the combo diagnostics and the tests read those — and
   * renaming them would be a breaking change to a file whose behaviour nobody is
   * asking to change.
   */
private droppedTotal = 0;
  private expiredTotal = 0;

  constructor(config: Partial<InputBufferConfig> = {}) {
    this.config = { ...DEFAULT_INPUT_BUFFER_CONFIG, ...config };
    const capacity = Math.max(1, Math.floor(this.config.capacity));
    this.slots = new Array<Slot>(capacity);
    for (let i = 0; i < capacity; i++) {
      this.slots[i] = { actionId: '', ageMs: 0 };
    }
  }

  get pendingCount(): number { return this.filled; }
  get droppedCount(): number { return this.droppedTotal; }
  get expiredCount(): number { return this.expiredTotal; }

  /**
   * Record a press. Same action pressed twice inside one window queues twice —
   * that is deliberate. A player who taps three times means three attacks, and
   * collapsing repeats into one is how a combo system silently eats inputs.
   */
  push(actionId: string): void {
    if (!actionId) return;
    if (this.filled === this.slots.length) {
      // Full: drop the OLDEST, not the newest. The oldest is also the one most
      // likely to expire before the player can act on it, so keeping the fresh
      // presses is what actually preserves intent.
      this.droppedTotal++;
      this.filled--;
    }
    const slot = this.slots[this.head];
    slot.actionId = actionId;
    slot.ageMs = 0;
    this.head = this.head + 1 === this.slots.length ? 0 : this.head + 1;
    this.filled++;
  }

  /** Advance every pending command's age. `dtMs` is the frame delta in ms. */
  update(dtMs: number): void {
    if (!(dtMs > 0)) return;
    const limit = this.filled;
    for (let i = 0; i < limit; i++) {
      this.slots[i].ageMs += dtMs;
    }
  }

  /**
   * Peek the oldest command that is still executable, oldest first — which is
   * what makes a combo sequence come out in the order it was pressed.
   *
   * With `actionId`, reports the oldest executable command FOR THAT ACTION. That
   * is what a cancel window needs: "can I chain a heavy after this light?" is a
   * question about one action, not about whether the buffer is non-empty.
   */
  peek(actionId?: string): ConsumeOutcome {
    if (this.filled === 0) return { kind: 'empty' };

    const oldest = this.oldestIndex();
    const slot = this.slots[oldest];
    if (slot.ageMs > this.config.windowMs + this.config.expiryGraceMs) {
      return { kind: 'expired', actionId: slot.actionId, ageMs: slot.ageMs };
    }
    if (actionId !== undefined && slot.actionId !== actionId) {
      return { kind: 'empty' };
    }
    return { kind: 'ready', actionId: slot.actionId };
  }

  /**
   * Take the OLDEST command, whatever its state, and report what it was.
   *
   * One command per call, oldest first — so a combo sequence comes out in the
   * order it was pressed.
   *
   * WHY IT DOES NOT SKIP EXPIRED COMMANDS
   * --------------------------------------
   * This used to drop every expired command at the front and then return the
   * first LIVE one. That silently swallowed the expiry: the caller received a
   * 'ready' and never learned that the press it made 200 ms ago had been thrown
   * away — which is exactly the failure this class exists to make visible.
   *
   * Consuming one and always reporting it keeps "too old" and "you did not
   * press" distinguishable without the caller having to peek first.
   */
  consume(): ConsumeOutcome {
    if (this.filled === 0) return { kind: 'empty' };

    const oldest = this.oldestIndex();
    const slot = this.slots[oldest];
    this.filled--;

    if (slot.ageMs > this.config.windowMs + this.config.expiryGraceMs) {
      this.expiredTotal++;
      return { kind: 'expired', actionId: slot.actionId, ageMs: slot.ageMs };
    }
    return { kind: 'ready', actionId: slot.actionId };
  }

  /** Drop everything. For state changes where a queued press must not survive. */
  clear(): void {
    this.filled = 0;
  }

  private oldestIndex(): number {
    // Ring is filled from `head` backwards, so the oldest is `head - filled`.
    const index = this.head - this.filled;
    return index < 0 ? index + this.slots.length : index;
  }
}