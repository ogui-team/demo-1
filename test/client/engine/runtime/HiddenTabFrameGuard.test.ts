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
});

/** Make `requestAnimationFrame` a callback that is never invoked. */
function freezeAnimationFrame(): void {
  vi.stubGlobal('requestAnimationFrame', (() => 0) as unknown as typeof requestAnimationFrame);
  vi.stubGlobal('cancelAnimationFrame', (() => {}) as unknown as typeof cancelAnimationFrame);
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
    // TWO frames are requested, not one: `yieldToFrame` nests `rAF` inside
    // `rAF` on purpose, because the first callback runs at the START of the next
    // frame — before that frame is painted — so a single frame would not
    // guarantee the caller sees its progress. This mock has to honour that, or
    // it tests a shape the real function never has.
    let pending: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', ((cb: FrameRequestCallback) => {
      pending.push(cb);
      // Drive the queue the way a browser would: drain whatever is queued now,
      // on a macrotask, exactly once per "frame".
      if (pending.length === 1) {
        setTimeout(() => {
          const batch = pending;
          pending = [];
          for (const callback of batch) callback(performance.now());
        }, 5);
      }
      return pending.length;
    }) as unknown as typeof requestAnimationFrame);

    const started = performance.now();
    await yieldToFrame();
    const elapsed = performance.now() - started;

    // Two macrotask hops at ~5 ms each. The assertion is deliberately loose:
    // what it must catch is the guard FIRING (250 ms), not jitter. A tight
    // bound here would be a performance test that fails on a loaded machine
    // and tells us nothing about correctness.
    expect(elapsed, 'the frame path resolved it, not the 250 ms guard').toBeLessThan(200);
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
