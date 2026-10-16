/// <reference types="vitest" />
/**
 * @vitest-environment happy-dom
 */

/**
 * `requestAnimationFrame` does not fire in a hidden tab, and two awaits in the
 * launch path were built on nothing else.
 *
 * THE BUG, IN TWO PLACES
 * ----------------------
 * 1. `AureliaLoadingScreen.yieldToFrame` — awaited between EVERY stage of the
 *    staged frontier world build. A backgrounded tab parked the build on stage
 *    one: the progress bar sat at "5 % Carving the coastline" indefinitely, with
 *    no error, no rejection and no log line.
 * 2. `WorldBuildService.nextFrame` — awaited up to FOUR times by
 *    `waitForWorldStabilization`, which `buildActiveWorldBuffer` awaits, which
 *    sits directly between the finished build and the player's spawn. This one
 *    produced the nastier symptom: the world was fully built (129 scene nodes),
 *    the runtime state said `in_game`, and there were ZERO entities — not even
 *    a player — with the overlay frozen on "Ready 100%".
 *
 * Both were confirmed by instrumenting the launch with `__launchTrace()`: the
 * trace ended at `aurelia:buffer:start` and never reached `aurelia:buffer:done`.
 *
 * WHAT THESE TESTS ACTUALLY CHECK
 * -------------------------------
 * That the promise RESOLVES when the browser will not paint. Not that it
 * resolves quickly, and not how often — only that it terminates. A hang here is
 * a silent, permanent freeze of a multi-second operation, which is exactly the
 * failure mode that no error reporting catches.
 *
 * The guards are 250 ms; these tests allow well over that so they do not become
 * a performance assertion by accident.
 */

import { describe, expect, it, vi, afterEach } from 'vitest';
import { yieldToFrame } from '@engine/4-runtime/ui/AureliaLoadingScreen';
import { readSnapshotMovementSpeed } from '@engine/3-network/network/NetworkSyncReconciliation';

/** Swallow the overlay DOM the loading screen mounts, so the suite stays clean. */
afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  // `restoreAllMocks` does NOT undo `stubGlobal`, so without this the final test's
  // `requestAnimationFrame = undefined` would outlive the file's own cleanup.
  vi.unstubAllGlobals();
});

/** Make `requestAnimationFrame` a callback that is never invoked. */
function freezeAnimationFrame(): void {
  vi.stubGlobal('requestAnimationFrame', (() => 0) as unknown as typeof requestAnimationFrame);
  vi.stubGlobal('cancelAnimationFrame', (() => {}) as unknown as typeof cancelAnimationFrame);
}

/**
 * Let queued promise callbacks run without moving any clock.
 *
 * Deliberately not `vi.advanceTimersByTime(0)` — that would also fire the 250 ms
 * guard, which is the thing under test. Only microtask turns are wanted.
 */
async function flushMicrotasks(): Promise<void> {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
}

describe('yieldToFrame resolves in a hidden tab', () => {
  it('settles even though requestAnimationFrame never fires', async () => {
    freezeAnimationFrame();

    // The old implementation never settled here. This await hanging is the
    // failure: the test framework reports a timeout, which is a far better
    // failure mode than a frozen game with a progress bar at 5 %.
    await expect(
      Promise.race([
        yieldToFrame().then(() => 'resolved'),
        new Promise((resolve) => setTimeout(() => resolve('hung'), 2000)),
      ]),
    ).resolves.toBe('resolved');
  });

  it('settles repeatedly, because a build yields between every stage', async () => {
    freezeAnimationFrame();

    // A frontier build calls this between stages. Resolving once and hanging on
    // the second call would still strand the world, so the loop is the real
    // assertion.
    for (let stage = 0; stage < 8; stage += 1) {
      const outcome = await Promise.race([
        yieldToFrame().then(() => 'resolved'),
        new Promise((resolve) => setTimeout(() => resolve('hung'), 2000)),
      ]);
      expect(outcome, `stage ${stage} hung`).toBe('resolved');
    }
  });

  it('still prefers a real frame when the browser is painting', async () => {
    // The guard must not REPLACE the frame request — it only decides the outcome
    // when no frame is coming. On a live tab the real callback must win, or the
    // staged build stops actually yielding to the compositor and the overlay it
    // exists to animate stops animating.
    //
    // WHY THIS TEST USES FAKE TIMERS AND NO CLOCK
    // -------------------------------------------
    // It used to stub rAF to drain on a 5 ms `setTimeout` and assert
    // `elapsed < 200`. That made correctness depend on the event loop: under a
    // full parallel suite two macrotask hops can take longer than 200 ms, so the
    // test failed on load while asserting nothing about the code. It passed 5/5 in
    // isolation and failed in CI — a flake, not a defect.
    //
    // The wall clock was never the property. The property is WHICH PATH RESOLVED
    // IT, and that is observable without any clock at all: fake timers never fire
    // unless advanced, so if the promise settles while the clock has not moved,
    // the 250 ms guard provably did not decide the outcome — the frame did.
    //
    // This also pins something the old version could not see at all: that it takes
    // TWO frames. One frame is scheduled, not painted, and the caller would return
    // before the compositor ever showed its progress.
    vi.useFakeTimers();
    try {
      // A hand-driven queue. Nothing auto-drains, so every frame in this test is
      // delivered by this file at a moment it chooses.
      const queue: FrameRequestCallback[] = [];
      vi.stubGlobal('requestAnimationFrame', ((cb: FrameRequestCallback) => {
        queue.push(cb);
        return queue.length;
      }) as unknown as typeof requestAnimationFrame);
      vi.stubGlobal('cancelAnimationFrame', (() => {}) as unknown as typeof cancelAnimationFrame);

      const settled = vi.fn();
      void yieldToFrame().then(settled);

      await flushMicrotasks();
      expect(settled, 'resolved before the browser painted anything').not.toHaveBeenCalled();
      // Exactly one pending timer: the 250 ms guard, still armed and never run.
      expect(vi.getTimerCount(), 'the hidden-tab guard should be armed, not yet fired').toBe(1);

      const first = queue.shift();
      expect(first, 'no frame was requested at all').toBeTypeOf('function');
      first!(0);
      await flushMicrotasks();
      expect(settled, 'one frame is not two frames — the caller has not seen its paint yet').not.toHaveBeenCalled();

      const second = queue.shift();
      expect(second, 'the nested frame was never requested').toBeTypeOf('function');
      second!(16);
      await flushMicrotasks();

      expect(settled, 'the real frame path resolved it, not the 250 ms guard').toHaveBeenCalledTimes(1);
      expect(queue, 'a third frame was requested; the nesting is unbounded').toHaveLength(0);
      expect(vi.getTimerCount(), 'the guard timer outlived the frame it was racing').toBe(0);

      // ── The guard's own distance, pinned exactly ────────────────────────
      // A guard shortened toward 0 is the failure this second phase catches, and
      // it is invisible to the frame path above: on a real browser a `setTimeout`
      // of 0 beats `requestAnimationFrame`, so the build would stop yielding to
      // the compositor and the overlay it exists to animate would freeze — the
      // exact bug the nested rAF was introduced to prevent.
      //
      // Faking the clock makes the boundary a fact instead of a measurement.
      // Nothing here reads the wall clock, so this holds under any load.
      const guarded = vi.fn();
      queue.length = 0;
      void yieldToFrame().then(guarded);

      vi.advanceTimersByTime(249);
      await flushMicrotasks();
      expect(guarded, 'the guard fired early; a visible tab would never reach it').not.toHaveBeenCalled();
      expect(queue, 'the frame was still requested alongside the guard').toHaveLength(1);

      vi.advanceTimersByTime(1);
      await flushMicrotasks();
      expect(guarded, 'the guard never fired, so a hidden tab would hang again').toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('still falls back to a macrotask when there is no rAF at all', async () => {
    // Non-browser environments (the test runner without a DOM, a worker) have no
    // `requestAnimationFrame` at all. That branch predates the guard and must
    // keep working.
    vi.stubGlobal('requestAnimationFrame', undefined);
    await expect(yieldToFrame()).resolves.toBeUndefined();
  });
});

describe('the movement seed, restated where the freeze was', () => {
  it('is read from the snapshot and never defaulted to the constant', async () => {
    // Included here only so this file fails loudly if the launch-path change is
    // ever reverted alongside the frame guards — the two were part of the same
    // incident and the same diff. The detailed coverage lives in
    // `LocalPlayerMovementSpeed.test.ts`.
    expect(readSnapshotMovementSpeed({ replicated: { moveSpeed: 5.7 } } as never)).toBe(5.7);
    expect(readSnapshotMovementSpeed({ replicated: {} } as never)).toBeUndefined();
  });
});
