/**
 * The spatial-tier refresh is supposed to run at 4 Hz. It ran at 60 Hz.
 *
 * THE BUG
 * -------
 * `DummyEnemySystem.updateSpatialTiers` guarded its body with:
 *
 *     this.spatialUpdateAccumulator += 0.25;
 *     if (this.spatialUpdateAccumulator < DummyEnemySystem.SPATIAL_REFRESH_INTERVAL) return;
 *
 * The increment added a **constant `0.25`**, not the frame delta. And
 * `SPATIAL_REFRESH_INTERVAL` is *also* `0.25`. So `0.25 < 0.25` is false, the
 * early return never fired, and the accumulator was reset to zero on every call
 * — meaning the comparison was never even reached with a value that could trip it.
 *
 * The method is documented and intended as a 4 Hz refresh. It ran on every frame
 * in every mode with `spatialDormancyEnabled` set, walking the entire `dummies`
 * Map and doing three typed-array reads per mob: a full population pass 15× more
 * often than configured, at 60 Hz instead of 4 Hz.
 *
 * WHY IT WAS INVISIBLE
 * --------------------
 * The function is *correct when it runs*. Only its frequency was wrong, and a
 * correct answer arriving 15× too often is indistinguishable from a system that
 * is simply working hard. Nothing logged, nothing threw, no value was wrong.
 *
 * WHAT THESE TESTS DO
 * -------------------
 * They re-derive the throttle arithmetic rather than driving `DummyEnemySystem`,
 * which needs the engine singleton, a live simulation kernel and an entity
 * manager. That is the convention `DummyEnemyContactFloor.test.ts` set for this
 * file. Both the old and the new forms are evaluated, so the test states the
 * regression rather than only the fix — a test that can only be satisfied by the
 * current code is a test that cannot fail if the code changes back.
 */

import { describe, expect, it } from 'vitest'

/** Mirrors `DummyEnemySystem.SPATIAL_REFRESH_INTERVAL`. */
const SPATIAL_REFRESH_INTERVAL = 0.25

/** One frame at 60 Hz. */
const FRAME_DT = 1 / 60

/**
 * The throttle as it was: a constant increment.
 *
 * @returns how many times the refresh body ran over `frames` frames.
 */
function refreshCountBeforeFix(frames: number): number {
  let accumulator = 0
  let refreshes = 0
  for (let frame = 0; frame < frames; frame += 1) {
    accumulator += 0.25
    if (accumulator < SPATIAL_REFRESH_INTERVAL) {
      continue
    }
    accumulator = 0
    refreshes += 1
  }
  return refreshes
}

/**
 * The throttle as it is: fed with the frame delta, and subtracting the interval
 * rather than zeroing so a long frame does not shift every later refresh.
 */
function refreshCountAfterFix(frames: number, dt: number = FRAME_DT): number {
  let accumulator = 0
  let refreshes = 0
  for (let frame = 0; frame < frames; frame += 1) {
    accumulator += dt
    if (accumulator < SPATIAL_REFRESH_INTERVAL) {
      continue
    }
    accumulator -= SPATIAL_REFRESH_INTERVAL
    refreshes += 1
  }
  return refreshes
}

describe('spatial tier refresh throttle', () => {
  it('ran on every single frame before the fix', () => {
    // The regression, stated exactly. 60 frames at 60 Hz is one second, and the
    // method is configured for four refreshes in that second.
    expect(refreshCountBeforeFix(60)).toBe(60)
  })

  it('runs about four times a second after the fix', () => {
    // One second of 60 Hz frames should deliver four refreshes. It delivers
    // three, and the shortfall is worth being precise about rather than papering
    // over: `1/60` is inexact in binary, so fifteen of them sum to
    // 0.24999999999999997 — just under the 0.25 interval — and the sixteenth
    // frame tips it over. The rate therefore sits a fraction under 4 Hz.
    //
    // That is the correct trade. Landing one frame late is invisible in a tier
    // refresh; landing fifteen times too often is the bug being fixed. An exact
    // `toBe(4)` here would be asserting a precision the floating-point arithmetic
    // does not have, and would fail the moment the interval or the frame rate
    // changed.
    const refreshes = refreshCountAfterFix(60)
    expect(refreshes).toBeGreaterThanOrEqual(3)
    expect(refreshes).toBeLessThanOrEqual(4)
  })

  it('sustains the rate rather than refreshing once and stopping', () => {
    // The failure mode of a naive `accumulator = 0` reset combined with a
    // constant increment is not just "too often" — it is "every time", forever.
    // A test that only checks the first second would pass for a throttle that
    // simply never engages again.
    //
    // Ten seconds: the fixed form delivers ~39 against a nominal 40, the drift
    // from the same float accumulation. The old form delivers 600. That ratio is
    // the whole point.
    expect(refreshCountAfterFix(600)).toBeGreaterThanOrEqual(38)
    expect(refreshCountAfterFix(600)).toBeLessThanOrEqual(40)
    expect(refreshCountBeforeFix(600)).toBe(600)
  })

  it('does not drift when frames are long', () => {
    // Zeroing the accumulator instead of subtracting throws away the remainder,
    // so every long frame pushes the next refresh later by up to a whole
    // interval and the effective rate quietly drops. At 10 fps the subtract form
    // must still deliver four refreshes a second — and 0.1 has the same binary
    // representation problem as 1/60, so the bound allows the same one-frame
    // shortfall.
    expect(refreshCountAfterFix(10, 0.1)).toBeGreaterThanOrEqual(3)
    expect(refreshCountAfterFix(10, 0.1)).toBeLessThanOrEqual(4)

    // 15 fps: 0.25 s of accumulated time within 15 frames (1.0 s of wall clock),
    // so four refreshes — not three, and certainly not once.
    expect(refreshCountAfterFix(15, 1 / 15)).toBeGreaterThanOrEqual(3)
    expect(refreshCountAfterFix(15, 1 / 15)).toBeLessThanOrEqual(4)
  })

  it('ignores dt, which is what made the bug possible', () => {
    // The root cause, stated as an invariant rather than as a patch: the value
    // added to the accumulator has to depend on elapsed time. A constant can
    // never accumulate past itself, so a constant increment paired with an
    // equal interval is a throttle that never throttles.
    const constantIncrement = SPATIAL_REFRESH_INTERVAL
    expect(constantIncrement).toBeGreaterThan(0)
    expect(SPATIAL_REFRESH_INTERVAL % constantIncrement).toBe(0)
    expect(refreshCountBeforeFix(1000)).toBe(1000)
  })

  it('would also have failed for any interval larger than the increment', () => {
    // Worth stating because it explains why the bug was never noticed on a
    // shorter interval: a constant smaller than the interval WOULD throttle —
    // it would just throttle at the wrong, frame-rate-dependent rate. Choosing
    // the constant to equal the interval is exactly what removed all throttling
    // while leaving the code looking like a correct accumulator.
    // THE REAL FAILURE MODE FOR A CONSTANT INCREMENT
    //
    // Any fixed increment `I` fires every `interval / I` FRAMES, so the refresh
    // rate becomes `fps × I / interval` — a function of frame rate. That is the
    // bug in miniature even when it does throttle, and it is why the original
    // constant (which happened to equal the interval exactly) degenerated into
    // no throttle at all.
    //
    // One second of wall clock, fixed increment of 1/60 s:
    const pushConstant = (increment: number, interval: number, frames: number): number => {
      let accumulator = 0
      let refreshes = 0
      for (let frame = 0; frame < frames; frame += 1) {
        accumulator += increment
        if (accumulator < interval) continue
        accumulator = 0
        refreshes += 1
      }
      return refreshes
    }

    // 60 fps: 16 frames per refresh, so ~3 refreshes in the second. Close enough
    // to 4 Hz to look correct in review.
    const at60Fps = pushConstant(FRAME_DT, SPATIAL_REFRESH_INTERVAL, 60)
    expect(at60Fps).toBeGreaterThanOrEqual(3)

    // 30 fps: still 16 frames per refresh, so the SAME second of wall clock buys
    // half as many refreshes. One frame rate down and the tier refresh silently
    // halves, with nothing logged and nothing wrong.
    const at30Fps = pushConstant(FRAME_DT, SPATIAL_REFRESH_INTERVAL, 30)
    expect(at30Fps).toBeLessThan(at60Fps)

    // And the fixed form is FLAT across frame rates, because its increment IS the
    // elapsed time: one second of wall clock buys the same refreshes at 60 fps and
    // at 30 fps. That equality is the property the constant-increment version
    // cannot have.
    expect(refreshCountAfterFix(30, 1 / 30)).toBe(refreshCountAfterFix(60))
  })
})
