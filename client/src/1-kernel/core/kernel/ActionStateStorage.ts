/**
 * ActionStateStorage — typed frame data, in the kernel's own SoA idiom.
 *
 * WHAT THIS IS FOR
 * ---------------
 * Two things in the combat-feel layer are blocked without it:
 *
 *  1. Input buffering can only fire on a COOLDOWN today, because there is no way
 *     to ask "is this action cancellable right now". The spec wants a queued
 *     command to execute the moment the animation reaches CAN_CANCEL or its
 *     final frame, and that question needs frame data to answer.
 *  2. Hitstop needs to freeze an ACTION, not a world clock, and the flag that
 *     says "this entity is frozen" has to live next to the frame it froze on.
 *
 * WHY BINARY FLAGS AND NOT AN ENUM OF STATES
 * -------------------------------------------
 * Because a swing is several things at once — it can be in ACTIVE and INVULNERABLE
 * and SUPER_ARMOR simultaneously, and which of those is true changes frame to
 * frame. An enum forces a single label and loses the combinations. A bitmask in
 * one `Uint32Array` answers every one of those questions with a mask test and no
 * branch, and it composes: `flags & (STARTUP | ACTIVE) !== 0` is "can this hit
 * anything", which no enum can express without a switch that has to be edited
 * every time a new flag is added.
 *
 * WHY Uint16 FOR FRAMES
 * --------------------
 * 65535 frames at 60 Hz is 18 minutes of continuous animation in one action.
 * Beyond that the action should be split, and the `Uint16` wrap it produces on
 * overflow is a loud failure rather than a silent one — which is the right way to
 * find out.
 *
 * MEMORY LAYOUT, PER DENSE INDEX
 * -----------------------------
 *  actionIds:   Uint16Array  action currently playing (index into the table)
 *  frames:      Uint16Array  frame within that action
 *  frameFlags:  Uint32Array  FrameFlag bitmask FOR THE CURRENT FRAME
 *  stateFlags:  Uint32Array  persistent flags for the whole action
 *  frameTimers: Float32Array seconds spent on the current frame
 *  actionTimers: Float32Array seconds elapsed in the current ACTION
 *  durations:   Float32Array authored length of the current action, 0 = unknown
 *
 * `frameFlags` is written every tick from the table; `stateFlags` persists and is
 * what CANCEL and SUPER_ARMOR live in. Splitting them is the point — reloading
 * the frame table must not clear a SUPER_ARMOR the action set.
 */

/**
 * `as const` object + union type (legacy-core audit M5 conversion from TS
 * `enum`): unlike `const enum` it is a real value that `isolatedModules`
 * builds can import across files, and it tree-shakes to the literal.
 */
export const FrameFlag = {
  NONE: 0,
  /** Frame runs, but no hitbox is live yet. */
  STARTUP: 1 << 0,
  /** Hitbox is sharp. */
  ACTIVE: 1 << 1,
  /** Swing is over and the entity is actionable. */
  RECOVERY: 1 << 2,
  /** This frame may be interrupted by a roll or a dash. */
  CAN_CANCEL: 1 << 3,
  /** i-frames: incoming damage is ignored. */
  INVULNERABLE: 1 << 4,
  /** Damage lands but does not interrupt the action. */
  SUPER_ARMOR: 1 << 5,
  /** Entity is visually frozen. Set by hitstop, never by frame data. */
  HITSTOP_SUSPENDED: 1 << 6,
} as const;
export type FrameFlag = (typeof FrameFlag)[keyof typeof FrameFlag];

/** Flags that persist for the whole action rather than coming from the table. */
export const PERSISTENT_FLAGS_MASK =
  FrameFlag.INVULNERABLE | FrameFlag.SUPER_ARMOR | FrameFlag.HITSTOP_SUSPENDED;

/** Frames of addressable frame data per action in the lookup table. */
export const FRAMES_PER_ACTION = 256;

/** Bit layout of the per-entity scratch flags field. */
export const EntityActionFlag = {
  NONE: 0,
  /** An action is playing at all. Distinguishes "idle" from "frame 0". */
  PLAYING: 1 << 0,
  /** The action has reached its final frame. */
  FINISHED: 1 << 1,
} as const;
export type EntityActionFlag = (typeof EntityActionFlag)[keyof typeof EntityActionFlag];

export class ActionStateStorage {
  private readonly capacity: number;
  private readonly actionIds: Uint16Array;
  private readonly frames: Uint16Array;
  private readonly frameFlags: Uint32Array;
  private readonly stateFlags: Uint32Array;
  private readonly frameTimers: Float32Array;
  /**
   * Separate from `frameTimers` on purpose. The frame timer is drained by the
   * advance loop and therefore never exceeds one frame, which makes it useless
   * for "has this action run its course" — a question that needs a running total
   * of the ACTION, not of the frame.
   */
  private readonly actionTimers: Float32Array;
  private readonly durations: Float32Array;
  private readonly actionFlags: Uint8Array;
  /**
   * Frame index whose hitstop suspension has already been spent, or -1.
   *
   * WHY THIS EXISTS — A PERMANENT STUN
   * ---------------------------------
   * `tick` used to derive the freeze from the state flag alone:
   *
   *     const frozen = (this.stateFlags[i] & HITSTOP_SUSPENDED) !== 0;
   *     ...
   *     state = (stateFlags | (tableFlags & PERSISTENT)) & ~HITSTOP;
   *     if (tableFlags & HITSTOP) state |= HITSTOP;
   *
   * Read that twice and the loop closes on itself. The frame is held, so the
   * table is read for the SAME frame on the next tick, so the same suspension is
   * recomputed, so the frame is held again — **forever**. An action containing a
   * hitstop frame never advanced past it again.
   *
   * In game terms: a mob that took an action with a hitstop frame was
   * **permanently stunned**. Not slow, not visually odd — unable to act for the
   * rest of the session, standing there taking hits. And the comment in `tick`
   * claimed the opposite, that recomputing every tick "is what guarantees a
   * freeze always releases".
   *
   * A suspension is a one-shot REQUEST, not a property of the frame. Recording
   * which frame's request has been spent is what makes it one-shot: the frame
   * stays frozen for the tick after it is discovered, then the action moves on
   * and the flag clears with it.
   *
   * `Int32Array` rather than `Int8Array`: -1 is the "nothing spent" sentinel and
   * `FRAMES_PER_ACTION` is 256, so a signed byte cannot hold every frame index.
   */
  private readonly honouredHitstopFrame: Int32Array;
  private activeCount = 0;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new Error('ActionStateStorage capacity must be a positive integer');
    }
    this.capacity = capacity;
    this.actionIds = new Uint16Array(capacity);
    this.frames = new Uint16Array(capacity);
    this.frameFlags = new Uint32Array(capacity);
    this.stateFlags = new Uint32Array(capacity);
    this.frameTimers = new Float32Array(capacity);
    this.actionTimers = new Float32Array(capacity);
    this.durations = new Float32Array(capacity);
    this.actionFlags = new Uint8Array(capacity);
    // Filled with -1, not left at 0: frame 0 is a real frame index and a frame 0
    // suspension must read as "unspent", so zero-init would silently pre-arm it.
    this.honouredHitstopFrame = new Int32Array(capacity);
    this.honouredHitstopFrame.fill(-1);
  }

  get maxCapacity(): number { return this.capacity; }
  getFlagsBuffer(): Uint32Array { return this.frameFlags; }
  getStateFlagsBuffer(): Uint32Array { return this.stateFlags; }
  getFramesBuffer(): Uint16Array { return this.frames; }

  setActiveCount(count: number): void {
    const next = Math.max(0, Math.min(this.capacity, Math.floor(count)));
    // Same tail-clearing reason as `HitstopStorage`: `tick()` reads every active
    // row, so a row left dirty by a destroy would be inherited by whichever
    // entity takes that dense slot next.
    for (let i = next; i < this.activeCount; i++) this.clearRow(i);
    this.activeCount = next;
  }

  private clearRow(index: number): void {
    this.actionIds[index] = 0;
    this.frames[index] = 0;
    this.frameFlags[index] = 0;
    this.stateFlags[index] = 0;
    this.frameTimers[index] = 0;
    this.actionTimers[index] = 0;
    this.durations[index] = 0;
    this.actionFlags[index] = 0;
    this.honouredHitstopFrame[index] = -1;
  }

  // ─── Queries ────────────────────────────────────────────────────────────────

  private inRange(index: number): boolean {
    return index >= 0 && index < this.capacity;
  }

  isPlaying(index: number): boolean {
    if (!this.inRange(index)) return false;
    return (this.actionFlags[index] & EntityActionFlag.PLAYING) !== 0;
  }

  isFinished(index: number): boolean {
    if (!this.inRange(index)) return false;
    return (this.actionFlags[index] & EntityActionFlag.FINISHED) !== 0;
  }

  currentAction(index: number): number {
    return this.inRange(index) ? this.actionIds[index] : 0;
  }

  currentFrame(index: number): number {
    return this.inRange(index) ? this.frames[index] : 0;
  }

  /** The frame-derived flags for the current frame. */
  flagsAt(index: number): number {
    return this.inRange(index) ? this.frameFlags[index] : FrameFlag.NONE;
  }

  /** Flags that persist across the action. */
  stateFlagsAt(index: number): number {
    return this.inRange(index) ? this.stateFlags[index] : FrameFlag.NONE;
  }

  frameTimerAt(index: number): number {
    return this.inRange(index) ? this.frameTimers[index] : 0;
  }

  /**
   * The single question the input buffer needs: may a new action start now?
   *
   * True while nothing is playing, or on a frame that permits cancelling, or once
   * the action has finished. Deliberately NOT true merely because RECOVERY is set:
   * recovery is the part of the swing where the player is committed to finishing,
   * and letting a queued command cut into it is what produces a mash instead of a
   * deliberate cancel.
   */
  canCancelNow(index: number): boolean {
    if (!this.inRange(index)) return true;
    if (!this.isPlaying(index)) return true;
    if (this.isFinished(index)) return true;
    return (this.frameFlags[index] & FrameFlag.CAN_CANCEL) !== 0;
  }

  // ─── Mutations ──────────────────────────────────────────────────────────────

  /**
   * Start an action.
   *
   * `persistentFlags` is OR-ed into `stateFlags`, and any frame-derived flag is
   * cleared — a stale `INVULNERABLE` left over from the previous action would let
   * a boss walk through a new attack, and that is a correctness bug no amount of
   * frame data fixes.
   *
   * `frameDataTable` is OPTIONAL but should be passed. Without it frame 0's flags
   * stay NONE until the first `tick`, which leaves a window in which the action
   * is playing its startup frame with no STARTUP flag — so anything reading
   * "is this a startup frame" would see false for exactly one tick, on exactly the
   * frame where it matters.
   */
  startAction(
    index: number,
    actionId: number,
    durationSeconds: number,
    persistentFlags: number = FrameFlag.NONE,
    frameDataTable?: Uint32Array,
  ): void {
    if (!this.inRange(index)) return;
    const action = actionId & 0xffff;
    this.actionIds[index] = action;
    this.frames[index] = 0;
    this.frameTimers[index] = 0;
    this.actionTimers[index] = 0;
    this.durations[index] = Math.max(0, durationSeconds);
    this.stateFlags[index] = persistentFlags & PERSISTENT_FLAGS_MASK;
    this.actionFlags[index] = EntityActionFlag.PLAYING;
    // A new action starts with nothing spent, or it would inherit the previous
    // one's freeze and skip a tick it never asked to skip.
    this.honouredHitstopFrame[index] = -1;

    let frame0: number = FrameFlag.NONE;
    if (frameDataTable) {
      const offset = action * FRAMES_PER_ACTION;
      if (offset < frameDataTable.length) frame0 = frameDataTable[offset];
    }
    this.frameFlags[index] = frame0;
    // Frame 0's persistent bits are live immediately, for the same reason.
    this.stateFlags[index] |= frame0 & PERSISTENT_FLAGS_MASK;
  }

  stopAction(index: number): void {
    if (!this.inRange(index)) return;
    this.actionFlags[index] = 0;
    this.frames[index] = 0;
    this.frameTimers[index] = 0;
    this.actionTimers[index] = 0;
    this.stateFlags[index] = 0;
    this.frameFlags[index] = 0;
  }

  /** Add or clear a persistent flag on the current action. */
  setStateFlag(index: number, flag: FrameFlag, enabled: boolean): void {
    if (!this.inRange(index)) return;
    const mask = flag & PERSISTENT_FLAGS_MASK;
    if (mask === 0) return;
    if (enabled) this.stateFlags[index] |= mask;
    else this.stateFlags[index] &= ~mask;
  }

  /**
   * Advance one fixed tick.
   *
   * Returns the dense indices this call actually moved, so a caller that needs to
   * drive animation or spawn a hitbox can avoid re-testing every entity. The
   * returned index list is reused between calls — read it before the next tick.
   */
  readonly movedIndices: number[] = [];

  tick(dt: number, frameDataTable: Uint32Array, secondsPerFrame: number): void {
    // Cleared, not reallocated: this runs once per tick for every entity.
    this.movedIndices.length = 0;
    const limit = this.activeCount;
    const step = Math.max(1e-6, secondsPerFrame);

    for (let i = 0; i < limit; i++) {
      if (!this.isPlaying(i)) continue;

      // Hitstop is evaluated from the PREVIOUS tick's state, which is the only
      // place the freeze decision can live without a one-tick lag: the freeze is
      // requested by the frame the entity is currently on, and that frame's flags
      // were written at the end of the last call.
      //
      // `honourPending` — not just "is the flag set" — is what makes the freeze
      // terminate. The flag alone closes the loop: hold the frame, re-read the
      // table for the same frame, recompute the same suspension, hold again,
      // forever. A suspension is a one-shot REQUEST, spent once per frame index.
      // See `honouredHitstopFrame`.
      const suspended = (this.stateFlags[i] & FrameFlag.HITSTOP_SUSPENDED) !== 0;
      const honourPending = suspended && this.honouredHitstopFrame[i] !== this.frames[i];

      if (!honourPending) {
        // BOTH clocks stop. Advancing the frame timer during a freeze would look
        // harmless and is not: the moment the freeze lifts, all that accumulated
        // time is spent in one go and the animation jumps forward by the entire
        // frozen duration. A freeze has to hold the frame it froze ON, and an
        // elapsed-time query has to not count frozen time either.
        this.frameTimers[i] += dt;
        this.actionTimers[i] += dt;

        // Advance a WHOLE number of frames, so a long dt cannot silently eat the
        // middle of a swing and land the entity on a frame it skipped.
        let advanced = 0;
        while (this.frameTimers[i] >= step) {
          this.frameTimers[i] -= step;
          this.frames[i] += 1;
          advanced++;
          if (this.frames[i] >= FRAMES_PER_ACTION) {
            this.frames[i] = FRAMES_PER_ACTION - 1;
            this.actionFlags[i] = EntityActionFlag.PLAYING | EntityActionFlag.FINISHED;
            break;
          }
          if (advanced >= 255) break; // hard cap: never spin on a dt of hours
        }
      }

      // Read the table for the frame we LANDED on, not the one we left.
      //
      // Reading the old frame first was the original bug, and it cost two things:
      // every frame's flags were one tick stale, and HITSTOP_SUSPENDED took a full
      // extra tick to take effect — so the frame that asked to be frozen kept
      // advancing through it and the freeze began late.
      const offset = this.actionIds[i] * FRAMES_PER_ACTION + this.frames[i];
      // A table shorter than the action is a data error, not a runtime one: read
      // nothing rather than reading past the end, so a missing table degrades to
      // "no flags" instead of to an arbitrary frame's flags.
      const tableFlags = offset < frameDataTable.length ? frameDataTable[offset] : FrameFlag.NONE;
      this.frameFlags[i] = tableFlags;

      // Persistent flags come from the TABLE as well as from `startAction`.
      //
      // Only HITSTOP was propagated before, so an action whose frames declare
      // SUPER_ARMOR never carried it: the mob could be knocked out of a swing
      // that was supposed to shrug the hit off. Explicit flags are OR-ed in and
      // therefore survive.
      //
      // HITSTOP is recomputed from the table every tick, and it is the frame's
      // own suspension that re-arms it after the action MOVES ON — landing on a
      // suspended frame always arms a fresh one. What it must not do is re-arm the
      // suspension of a frame the action is still sitting on, which is what made
      // the freeze permanent. Hence `honourPending`: the flag is set on arrival
      // and while the freeze is being honoured, and it clears the moment the frame
      // index moves off the suspended frame.
      let state = (this.stateFlags[i] | (tableFlags & PERSISTENT_FLAGS_MASK))
        & ~FrameFlag.HITSTOP_SUSPENDED;
      if (tableFlags & FrameFlag.HITSTOP_SUSPENDED) {
        state |= FrameFlag.HITSTOP_SUSPENDED;
      }
      this.stateFlags[i] = state;

      // Spent on the tick the freeze is honoured; cleared the moment it is not, so
      // returning to a previously suspended frame arms it again.
      this.honouredHitstopFrame[i] = honourPending ? this.frames[i] : -1;

      this.movedIndices.push(i);
    }
  }

  /** Seconds elapsed in the current ACTION. Frozen time is excluded. */
  actionTimerAt(index: number): number {
    return this.inRange(index) ? this.actionTimers[index] : 0;
  }

  /**
   * Actions that have run past their authored duration and can be retired.
   *
   * Reads the ACTION timer, not the frame timer. The frame timer is drained by the
   * advance loop and stays under one frame, so a comparison against an authored
   * duration could never be true.
   */
  isPastDuration(index: number): boolean {
    if (!this.inRange(index) || !this.isPlaying(index)) return false;
    const duration = this.durations[index];
    if (duration <= 0) return false;
    return this.actionTimers[index] >= duration;
  }

  /**
   * Moves one dense index's data onto another, after a registry swap-remove.
   * REQUIRED: register this in `SimulationKernel.destroyEntity`.
   */
  swapDense(from: number, to: number): void {
    if (from === to) return;
    if (!Number.isInteger(from) || !Number.isInteger(to)) return;
    if (from < 0 || to < 0 || from >= this.capacity || to >= this.capacity) return;

    this.actionIds[to] = this.actionIds[from];
    this.frames[to] = this.frames[from];
    this.frameFlags[to] = this.frameFlags[from];
    this.stateFlags[to] = this.stateFlags[from];
    this.frameTimers[to] = this.frameTimers[from];
    this.actionTimers[to] = this.actionTimers[from];
    this.durations[to] = this.durations[from];
    this.actionFlags[to] = this.actionFlags[from];

    this.clearRow(from);
  }

  clear(): void {
    for (let i = 0; i < this.capacity; i++) this.clearRow(i);
  }
}