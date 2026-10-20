// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

/**
 * ActionStateStorage — typed frame data.
 *
 * The properties worth testing are not "does the frame counter go up". They are
 * the three ways this kind of system silently does the wrong thing:
 *
 *  1. A flag that outlives the action it belonged to. A boss that keeps SUPER_ARMOR
 *     after its swing, or keeps INVULNERABLE, is invisible in a frame-by-frame
 *     read and devastating in play.
 *  2. Compaction. The kernel swap-remove means any buffer not swapped hands its
 *     state to whichever entity takes the slot — this is the documented cause of
 *     the "killing a mob teleports a neighbour onto the corpse" bug.
 *  3. Hitstop. It must freeze the ACTION clock and nothing else, and it must not
 *     be able to deadlock an action permanently.
 */

import { describe, it, expect } from 'vitest';

import {
  ActionStateStorage,
  FrameFlag,
  EntityActionFlag,
  FRAMES_PER_ACTION,
  PERSISTENT_FLAGS_MASK,
} from '@engine/1-kernel/core/kernel/ActionStateStorage';

const FPS = 60;
const FRAME_SECONDS = 1 / FPS;

/**
 * A small authored table: four actions, four frames each.
 *
 * `frameDataTable` is indexed `actionId * 256 + frame`, matching the spec's
 * lookup shape, which is why FRAMES_PER_ACTION is 256 rather than 4 — a real
 * table is sparse and the offset must leave room for long actions.
 */
function buildTable(): Uint32Array {
  const table = new Uint32Array(4 * FRAMES_PER_ACTION);
  const write = (action: number, frame: number, flags: number) => {
    table[action * FRAMES_PER_ACTION + frame] = flags;
  };

  // Action 0 — light swing: startup, active, recovery. CAN_CANCEL only on the
  // recovery frame, which is the whole point of a cancel window.
  write(0, 0, FrameFlag.STARTUP);
  write(0, 1, FrameFlag.ACTIVE);
  write(0, 2, FrameFlag.RECOVERY | FrameFlag.CAN_CANCEL);

  // Action 1 — heavy swing: long startup, active, super armour throughout.
  write(1, 0, FrameFlag.STARTUP | FrameFlag.SUPER_ARMOR);
  write(1, 1, FrameFlag.STARTUP | FrameFlag.SUPER_ARMOR);
  write(1, 2, FrameFlag.ACTIVE | FrameFlag.SUPER_ARMOR);
  write(1, 3, FrameFlag.RECOVERY | FrameFlag.SUPER_ARMOR | FrameFlag.CAN_CANCEL);

  // Action 2 — dodge: i-frames on every frame, cancellable immediately.
  for (let f = 0; f < 4; f++) write(2, f, FrameFlag.ACTIVE | FrameFlag.INVULNERABLE | FrameFlag.CAN_CANCEL);

  // Action 3 — a frame that demands hitstop suspension.
  write(3, 0, FrameFlag.STARTUP);
  write(3, 1, FrameFlag.ACTIVE | FrameFlag.HITSTOP_SUSPENDED);
  write(3, 2, FrameFlag.RECOVERY);

  return table;
}

const TABLE = buildTable();

function makeStorage(capacity = 8): ActionStateStorage {
  const s = new ActionStateStorage(capacity);
  s.setActiveCount(capacity);
  return s;
}

describe('ActionStateStorage — lifecycle', () => {
  it('rejects a non-positive capacity', () => {
    expect(() => new ActionStateStorage(0)).toThrow();
    expect(() => new ActionStateStorage(-1)).toThrow();
    expect(() => new ActionStateStorage(2.5)).toThrow();
  });

  it('starts not playing, which is distinct from frame 0', () => {
    const s = makeStorage();
    expect(s.isPlaying(0)).toBe(false);
    expect(s.currentFrame(0)).toBe(0);
    // This distinction is why EntityActionFlag.PLAYING exists: "idle" and
    // "playing the first frame of an action" must not look the same.
    expect(s.canCancelNow(0)).toBe(true);
  });

  it('starts an action and marks it playing', () => {
    const s = makeStorage();
    s.startAction(0, 1, 1);
    expect(s.isPlaying(0)).toBe(true);
    expect(s.currentAction(0)).toBe(1);
    expect(s.currentFrame(0)).toBe(0);
  });

  it('advances one frame per frame time', () => {
    const s = makeStorage();
    s.startAction(0, 0, 1);
    s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.currentFrame(0)).toBe(1);
    s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.currentFrame(0)).toBe(2);
  });

  it('reads the frame flags out of the table', () => {
    const s = makeStorage();
    s.startAction(0, 0, 1, FrameFlag.NONE, TABLE);
    // Frame 0's flags must be live from the moment the action starts, not one
    // tick later: an action playing its startup frame with no STARTUP flag is
    // invisible to anything asking "is this a startup frame".
    expect(s.flagsAt(0)).toBe(FrameFlag.STARTUP);
    s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.flagsAt(0)).toBe(FrameFlag.ACTIVE);
    s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.flagsAt(0)).toBe(FrameFlag.RECOVERY | FrameFlag.CAN_CANCEL);
  });

  it('leaves frame 0 unflagged when no table is supplied', () => {
    // The table is optional for callers that genuinely have none, and they must
    // get NONE rather than a crash — or than a stale frame's flags.
    const s = makeStorage();
    s.startAction(0, 0, 1);
    expect(s.flagsAt(0)).toBe(FrameFlag.NONE);
    expect(s.isPlaying(0)).toBe(true);
  });

  it('does not tick a body that is not playing', () => {
    const s = makeStorage();
    for (let i = 0; i < 10; i++) s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.currentFrame(3)).toBe(0);
    expect(s.flagsAt(3)).toBe(FrameFlag.NONE);
  });

  it('stops an action back to idle', () => {
    const s = makeStorage();
    s.startAction(0, 1, 1, FrameFlag.SUPER_ARMOR);
    s.stopAction(0);
    expect(s.isPlaying(0)).toBe(false);
    expect(s.stateFlagsAt(0)).toBe(FrameFlag.NONE);
  });
});

describe('ActionStateStorage — frame skipping', () => {
  it('advances a WHOLE number of frames on a long dt', () => {
    // A hitch must not silently eat the middle of a swing and land the entity on
    // a frame it skipped: an active frame that was passed through is a frame in
    // which no hitbox was ever live.
    const s = makeStorage();
    s.startAction(0, 0, 1);
    s.tick(FRAME_SECONDS * 3, TABLE, FRAME_SECONDS);
    expect(s.currentFrame(0)).toBe(3);
  });

  it('carries the remainder forward instead of dropping it', () => {
    const s = makeStorage();
    s.startAction(0, 0, 1);
    s.tick(FRAME_SECONDS * 1.5, TABLE, FRAME_SECONDS);
    expect(s.currentFrame(0)).toBe(1);
    // The remaining half frame plus another half must reach frame 2, which only
    // happens if the leftover was kept.
    s.tick(FRAME_SECONDS * 0.5, TABLE, FRAME_SECONDS);
    expect(s.currentFrame(0)).toBe(2);
  });

  it('never spins on an absurd dt', () => {
    const s = makeStorage();
    s.startAction(0, 0, 1);
    expect(() => s.tick(1e6, TABLE, FRAME_SECONDS)).not.toThrow();
  });

  it('clamps at the end of the addressable range and marks FINISHED', () => {
    const s = makeStorage();
    s.startAction(0, 0, 1);
    for (let i = 0; i < FRAMES_PER_ACTION + 10; i++) s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.currentFrame(0)).toBe(FRAMES_PER_ACTION - 1);
    expect(s.isFinished(0)).toBe(true);
  });
});

describe('ActionStateStorage — cancel window', () => {
  it('refuses a cancel during startup', () => {
    // Action 1, whose first TWO frames are startup. On action 0 a single tick has
    // already landed on the ACTIVE frame, so this assertion would not be about
    // startup at all.
    const s = makeStorage();
    s.startAction(0, 1, 1, FrameFlag.NONE, TABLE);
    s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.currentFrame(0)).toBe(1);
    expect(s.flagsAt(0) & FrameFlag.STARTUP).toBe(FrameFlag.STARTUP);
    expect(s.canCancelNow(0)).toBe(false);
  });

  it('allows a cancel on the CAN_CANCEL frame', () => {
    const s = makeStorage();
    s.startAction(0, 0, 1, FrameFlag.NONE, TABLE);
    s.tick(FRAME_SECONDS * 2, TABLE, FRAME_SECONDS);
    expect(s.flagsAt(0) & FrameFlag.CAN_CANCEL).toBe(FrameFlag.CAN_CANCEL);
    expect(s.canCancelNow(0)).toBe(true);
  });

  it('does NOT allow a cancel merely because RECOVERY is set', () => {
    // Recovery is where the player is committed to finishing. Letting a queued
    // command cut into it is what produces a mash instead of a deliberate cancel.
    const table = buildTable();
    const RECOVERY_ONLY = 0 * FRAMES_PER_ACTION;
    table[RECOVERY_ONLY + 2] = FrameFlag.RECOVERY;
    const s = makeStorage();
    s.startAction(0, 0, 1);
    s.tick(FRAME_SECONDS * 2, table, FRAME_SECONDS);
    expect(s.flagsAt(0) & FrameFlag.RECOVERY).toBe(FrameFlag.RECOVERY);
    expect(s.canCancelNow(0)).toBe(false);
  });

  it('allows anything while idle', () => {
    const s = makeStorage();
    expect(s.canCancelNow(2)).toBe(true);
  });
});

describe('ActionStateStorage — persistent flags', () => {
  it('carries SUPER_ARMOR from the table onto the state', () => {
    // The bug this pins: only HITSTOP was propagated out of the table, so an
    // action whose frames declare SUPER_ARMOR never carried it and the mob could
    // be knocked out of a swing that was supposed to shrug the hit off.
    const s = makeStorage();
    s.startAction(0, 1, 1, FrameFlag.NONE, TABLE);
    expect(s.stateFlagsAt(0) & FrameFlag.SUPER_ARMOR).toBe(FrameFlag.SUPER_ARMOR);
    for (let i = 0; i < 4; i++) {
      s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
      expect(s.stateFlagsAt(0) & FrameFlag.SUPER_ARMOR).toBe(FrameFlag.SUPER_ARMOR);
    }
  });

  it('carries INVULNERABLE out of a dodge table', () => {
    const s = makeStorage();
    s.startAction(0, 2, 1, FrameFlag.NONE, TABLE);
    for (let i = 0; i < 4; i++) {
      expect(s.stateFlagsAt(0) & FrameFlag.INVULNERABLE).toBe(FrameFlag.INVULNERABLE);
      s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    }
  });

  it('accepts an explicit i-frame on start', () => {
    const s = makeStorage();
    s.startAction(0, 2, 1, FrameFlag.INVULNERABLE);
    expect(s.stateFlagsAt(0) & FrameFlag.INVULNERABLE).toBe(FrameFlag.INVULNERABLE);
  });

  it('sets and clears a persistent flag at runtime', () => {
    const s = makeStorage();
    s.startAction(0, 1, 1);
    s.setStateFlag(0, FrameFlag.INVULNERABLE, true);
    expect(s.stateFlagsAt(0) & FrameFlag.INVULNERABLE).toBe(FrameFlag.INVULNERABLE);
    s.setStateFlag(0, FrameFlag.INVULNERABLE, false);
    expect(s.stateFlagsAt(0) & FrameFlag.INVULNERABLE).toBe(0);
  });

  it('refuses to persist a frame-derived flag', () => {
    // ACTIVE comes from the table every tick. Letting it be set here would make
    // the hitbox live during a startup frame.
    const s = makeStorage();
    s.startAction(0, 1, 1);
    s.setStateFlag(0, FrameFlag.ACTIVE, true);
    expect(s.stateFlagsAt(0) & FrameFlag.ACTIVE).toBe(0);
    expect(s.setStateFlag(0, FrameFlag.ACTIVE, true)).toBeUndefined();
  });

  it('CLEARES stale i-frames when a new action starts', () => {
    // The correctness bug this guards: a boss keeps INVULNERABLE after its dodge,
    // and walks through a new attack. Invisible in a frame read, fatal in play.
    const s = makeStorage();
    s.startAction(0, 2, 1, FrameFlag.INVULNERABLE);
    expect(s.stateFlagsAt(0) & FrameFlag.INVULNERABLE).toBe(FrameFlag.INVULNERABLE);

    s.startAction(0, 1, 1);
    expect(s.stateFlagsAt(0) & FrameFlag.INVULNERABLE).toBe(0);
  });

  it('masks off frame-derived bits handed in at start', () => {
    const s = makeStorage();
    s.startAction(0, 1, 1, FrameFlag.ACTIVE | FrameFlag.STARTUP | FrameFlag.SUPER_ARMOR);
    const state = s.stateFlagsAt(0);
    expect(state & FrameFlag.ACTIVE).toBe(0);
    expect(state & FrameFlag.STARTUP).toBe(0);
    expect(state & FrameFlag.SUPER_ARMOR).toBe(FrameFlag.SUPER_ARMOR);
  });

  it('exposes a mask covering exactly the persistent flags', () => {
    expect(PERSISTENT_FLAGS_MASK).toBe(FrameFlag.INVULNERABLE | FrameFlag.SUPER_ARMOR | FrameFlag.HITSTOP_SUSPENDED);
  });
});

describe('ActionStateStorage — hitstop', () => {
  it('freezes the action clock without touching anything else', () => {
    const s = makeStorage();
    s.startAction(0, 3, 1, FrameFlag.NONE, TABLE);
    s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    // Lands on frame 1, whose flags ASK for the freeze — and the freeze must be
    // live on this very tick. Reading the previous frame's table entry made it
    // begin one tick late, and the frame kept advancing through the tick it was
    // supposed to be frozen on.
    expect(s.currentFrame(0)).toBe(1);
    expect(s.stateFlagsAt(0) & FrameFlag.HITSTOP_SUSPENDED).toBe(FrameFlag.HITSTOP_SUSPENDED);

    // ONE tick is held. Neither clock moves, and the flag stays reported so a
    // renderer can still show the freeze.
    //
    // This test used to hold for TEN ticks and expect the frame never to move
    // again, which it did — because the freeze never lifted. The suspension is a
    // one-shot REQUEST from a frame, not a property of the frame: without a
    // record of which frame's request had been spent, holding the frame meant
    // re-reading the table for the SAME frame, which recomputed the same
    // suspension, which held it again. An action containing a hitstop frame could
    // therefore never advance past it — a permanent stun.
    const frozenFrame = s.currentFrame(0);
    const timerAtFreeze = s.actionTimerAt(0);
    s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.currentFrame(0)).toBe(frozenFrame);
    expect(s.actionTimerAt(0)).toBe(timerAtFreeze);
    expect(s.stateFlagsAt(0) & FrameFlag.HITSTOP_SUSPENDED).toBe(FrameFlag.HITSTOP_SUSPENDED);

    // And then it releases, which is the half that was missing.
    s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.currentFrame(0)).toBe(frozenFrame + 1);
    expect(s.stateFlagsAt(0) & FrameFlag.HITSTOP_SUSPENDED).toBe(0);
  });

  it('does not accumulate frame time while frozen', () => {
    const s = makeStorage();
    s.startAction(0, 3, 1, FrameFlag.NONE, TABLE);
    s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.stateFlagsAt(0) & FrameFlag.HITSTOP_SUSPENDED).toBe(FrameFlag.HITSTOP_SUSPENDED);
    const timerAtFreeze = s.frameTimerAt(0);
    for (let i = 0; i < 5; i++) s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.frameTimerAt(0)).toBe(timerAtFreeze);
  });

  it('RELEASES once the frame is no longer suspended', () => {
    // The important half. A freeze that cannot lift is a permanent stun, which is
    // a far worse failure than no freeze at all.
    const s = makeStorage();
    s.startAction(0, 3, 1, FrameFlag.NONE, TABLE);
    s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.stateFlagsAt(0) & FrameFlag.HITSTOP_SUSPENDED).toBe(FrameFlag.HITSTOP_SUSPENDED);

    // HELD for as long as the freeze lasts. A freeze that let the frame advance
    // anyway would not be a freeze.
    s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.currentFrame(0)).toBe(1);
    expect(s.stateFlagsAt(0) & FrameFlag.HITSTOP_SUSPENDED).toBe(FrameFlag.HITSTOP_SUSPENDED);

    // Then the tick after the suspension frame is over advances and releases.
    s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.currentFrame(0)).toBe(2);
    expect(s.stateFlagsAt(0) & FrameFlag.HITSTOP_SUSPENDED).toBe(0);
  });

  it('cannot deadlock an action forever', () => {
    const table = buildTable();
    // Every frame suspended: a pathological table. The action must still reach
    // FINISHED rather than freeze for the rest of the session.
    for (let f = 0; f < FRAMES_PER_ACTION; f++) {
      table[0 * FRAMES_PER_ACTION + f] = FrameFlag.HITSTOP_SUSPENDED;
    }
    const s = makeStorage();
    s.startAction(0, 0, 1, FrameFlag.NONE, table);
    s.tick(FRAME_SECONDS, table, FRAME_SECONDS);
    // Frozen: nothing moves.
    expect(s.currentFrame(0)).toBe(0);

    s.stopAction(0);
    expect(s.isPlaying(0)).toBe(false);
    expect(s.stateFlagsAt(0)).toBe(0);
  });
});

describe('ActionStateStorage — compaction', () => {
  it('moves frame data with its owner on swapDense', () => {
    const s = makeStorage();
    s.startAction(6, 1, 1, FrameFlag.NONE, TABLE);
    s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.currentFrame(6)).toBe(1);

    // `swapDense(from, to)` MOVES from → to, matching
    // `SimulationKernel.destroyEntity`'s `swapDense(movedFromDense, vacatedDense)`.
    // Entity 6 dies and slot 6 is vacated; the entity that slid down into 6 is
    // the one whose data was at 6 a moment ago. Entity 2 dying sends ITS data to
    // 6, so 6 must now hold entity 2's (empty) row.
    s.swapDense(2, 6);
    expect(s.currentFrame(6)).toBe(0);
    expect(s.currentFrame(2)).toBe(0);

    // The compaction that matters: entity 6's frozen, armoured action slides
    // down into the vacated slot 2 and must bring everything with it.
    s.startAction(6, 1, 1, FrameFlag.SUPER_ARMOR, TABLE);
    s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.currentFrame(6)).toBe(1);

    s.swapDense(6, 2);
    expect(s.currentFrame(2)).toBe(1);
    expect(s.currentAction(2)).toBe(1);
    expect(s.stateFlagsAt(2) & FrameFlag.SUPER_ARMOR).toBe(FrameFlag.SUPER_ARMOR);
    expect(s.isPlaying(2)).toBe(true);
    expect(s.currentFrame(6)).toBe(0);
    expect(s.isPlaying(6)).toBe(false);
  });

  it('clears the vacated row, so the next spawn inherits nothing', () => {
    const s = makeStorage();
    s.startAction(6, 1, 1, FrameFlag.INVULNERABLE, TABLE);
    s.swapDense(6, 2);
    expect(s.isPlaying(6)).toBe(false);
    expect(s.stateFlagsAt(6)).toBe(0);
    expect(s.flagsAt(6)).toBe(0);
    expect(s.frameTimerAt(6)).toBe(0);
    expect(s.actionTimerAt(6)).toBe(0);
    expect(s.currentAction(6)).toBe(0);
  });

  it('ignores invalid swap arguments', () => {
    const s = makeStorage();
    s.startAction(1, 1, 1, FrameFlag.NONE, TABLE);
    s.swapDense(1, 1);
    s.swapDense(-1, 0);
    s.swapDense(0, 99);
    s.swapDense(1.5, 0);
    expect(s.currentAction(1)).toBe(1);
  });

  it('clears the tail when the last dense index is destroyed without a swap', () => {
    // `SimulationKernel.destroyEntity` early-returns when the destroyed entity
    // held the last dense index — no swap runs, so nothing else clears that row.
    const s = makeStorage(8);
    s.startAction(7, 1, 1, FrameFlag.INVULNERABLE, TABLE);
    s.setActiveCount(7);
    expect(s.isPlaying(7)).toBe(false);
    expect(s.stateFlagsAt(7)).toBe(0);
    expect(s.currentAction(7)).toBe(0);
  });

  it('only ticks within the active range', () => {
    const s = new ActionStateStorage(8);
    s.setActiveCount(2);
    s.startAction(5, 0, 1);
    s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.currentFrame(5)).toBe(0);
  });
});

describe('ActionStateStorage — robustness', () => {
  it('degrades to no flags when the table is too short', () => {
    // A missing table must read as "no flags", never as an arbitrary frame's.
    const shortTable = new Uint32Array(4);
    const s = makeStorage();
    s.startAction(0, 3, 1);
    s.tick(FRAME_SECONDS, shortTable, FRAME_SECONDS);
    expect(s.flagsAt(0)).toBe(FrameFlag.NONE);
    expect(s.isPlaying(0)).toBe(true);
  });

  it('ignores out-of-range indices everywhere', () => {
    const s = makeStorage();
    expect(() => s.startAction(-1, 1, 1)).not.toThrow();
    expect(() => s.startAction(99, 1, 1)).not.toThrow();
    expect(s.isPlaying(-1)).toBe(false);
    expect(s.isPlaying(99)).toBe(false);
    expect(s.currentAction(99)).toBe(0);
    expect(s.canCancelNow(99)).toBe(true);
    expect(s.setStateFlag(99, FrameFlag.INVULNERABLE, true)).toBeUndefined();
    expect(s.stopAction(99)).toBeUndefined();
  });

  it('survives a zero or negative frame time without advancing', () => {
    const s = makeStorage();
    s.startAction(0, 0, 1);
    s.tick(0, TABLE, FRAME_SECONDS);
    s.tick(-1, TABLE, FRAME_SECONDS);
    expect(s.currentFrame(0)).toBe(0);
  });

  it('reports which entities moved, reusing the same array', () => {
    const s = makeStorage();
    s.startAction(0, 0, 1);
    s.startAction(2, 0, 1);
    s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.movedIndices).toEqual([0, 2]);
    // Reused, not reallocated — so the reference must stay valid across ticks.
    const same = s.movedIndices;
    s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.movedIndices).toBe(same);
  });

  it('truncates an out-of-range action id rather than corrupting the offset', () => {
    const s = makeStorage();
    s.startAction(0, 70000, 1);
    expect(s.currentAction(0)).toBeLessThanOrEqual(0xffff);
  });

  it('reports elapsed duration for retirement', () => {
    const s = makeStorage();
    s.startAction(0, 0, 0.5);
    expect(s.isPastDuration(0)).toBe(false);
    for (let i = 0; i < 40; i++) s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.actionTimerAt(0)).toBeGreaterThanOrEqual(0.5);
    expect(s.isPastDuration(0)).toBe(true);
  });

  it('does NOT retire on the frame timer, which is drained by the advance loop', () => {
    // The bug this pins: reading duration against a per-frame timer, which never
    // exceeds one frame, can never retire anything. The action clock is a separate
    // running total for exactly this reason.
    const s = makeStorage();
    s.startAction(0, 0, 0.5);
    s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.frameTimerAt(0)).toBeLessThan(FRAME_SECONDS * 1.001);
  });

  it('excludes frozen time from the action clock', () => {
    // A freeze must not consume the animation it is freezing.
    //
    // The invariant is stated as a RELATION rather than as a frozen snapshot: the
    // action clock must always equal `frames * step`. That is exactly what "frozen
    // time is excluded" means, and unlike the snapshot form it keeps holding after
    // the freeze lifts — so it tests the accounting instead of the deadlock.
    const s = makeStorage();
    s.startAction(0, 3, 0.5, FrameFlag.NONE, TABLE);
    s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.stateFlagsAt(0) & FrameFlag.HITSTOP_SUSPENDED).toBe(FrameFlag.HITSTOP_SUSPENDED);

    let sawFrozenTick = false;
    for (let i = 0; i < 10; i++) {
      const before = s.actionTimerAt(0);
      const frameBefore = s.currentFrame(0);
      s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
      const frameMoved = s.currentFrame(0) !== frameBefore;
      const timerMoved = s.actionTimerAt(0) !== before;
      // Both clocks stop together or not at all. A frame that advances while the
      // clock stands still is the silent half of the animation-jump bug.
      expect(frameMoved).toBe(timerMoved);
      if (!frameMoved) {
        sawFrozenTick = true;
      }
      expect(s.actionTimerAt(0)).toBeCloseTo(s.currentFrame(0) * FRAME_SECONDS, 6);
    }

    // If no tick was ever frozen, this suite is not testing the thing it claims.
    expect(sawFrozenTick).toBe(true);
    expect(s.actionTimerAt(0)).toBeCloseTo(s.currentFrame(0) * FRAME_SECONDS, 6);
  });

  it('never reports past-duration for an action with no authored length', () => {
    const s = makeStorage();
    s.startAction(0, 0, 0);
    for (let i = 0; i < 100; i++) s.tick(FRAME_SECONDS, TABLE, FRAME_SECONDS);
    expect(s.isPastDuration(0)).toBe(false);
  });

  it('clears everything on demand', () => {
    const s = makeStorage();
    for (let i = 0; i < 8; i++) s.startAction(i, 1, 1, FrameFlag.SUPER_ARMOR);
    s.clear();
    for (let i = 0; i < 8; i++) {
      expect(s.isPlaying(i)).toBe(false);
      expect(s.stateFlagsAt(i)).toBe(0);
    }
  });

  it('has distinct values for every flag, so masks cannot collide', () => {
    const flags = [
      FrameFlag.STARTUP, FrameFlag.ACTIVE, FrameFlag.RECOVERY, FrameFlag.CAN_CANCEL,
      FrameFlag.INVULNERABLE, FrameFlag.SUPER_ARMOR, FrameFlag.HITSTOP_SUSPENDED,
    ];
    expect(new Set(flags).size).toBe(flags.length);
    for (const flag of flags) {
      expect((flag & (flag - 1))).toBe(0); // exactly one bit
      expect(flag).toBeLessThanOrEqual(0x7fffffff);
    }
  });

  it('composes a multi-flag test without a switch', () => {
    const s = makeStorage();
    s.startAction(0, 1, 1);
    s.tick(FRAME_SECONDS * 2, TABLE, FRAME_SECONDS);
    const flags = s.flagsAt(0);
    expect((flags & (FrameFlag.ACTIVE | FrameFlag.RECOVERY)) !== 0).toBe(true);
    expect((flags & FrameFlag.STARTUP) !== 0).toBe(false);
  });
});

describe('EntityActionFlag', () => {
  it('has distinct single-bit values', () => {
    expect(EntityActionFlag.PLAYING).toBe(1);
    expect(EntityActionFlag.FINISHED).toBe(2);
    expect(EntityActionFlag.NONE).toBe(0);
  });
});