/**
 * A virtual clock with a timer queue, for tests that measure TIME.
 *
 * WHY IT EXISTS
 * -------------
 * A lag measurement that waits on wall time is slow, and a lag measurement
 * that uses `vi.advanceTimersByTime` against a module that calls the global
 * `setTimeout` directly is measuring the timer as much as the code. Both
 * the lag proxy and the client's own interpolation need a clock they can
 * drive, and they need the SAME one, or the two halves of the simulation
 * disagree about what time it is.
 *
 * `advanceTo` runs the timers in TIME ORDER, and timers scheduled for the
 * same instant fire in the order they were scheduled — which is what a
 * browser's timer queue does, and what the lag proxy's head-of-line
 * blocking property depends on.
 *
 * It is a TEST helper, not engine code: it deliberately has no dependency
 * on the determinism shim, because a network emulation is not a simulation
 * path and has to be steerable by the test that owns it.
 */
export class FakeClock {
  nowMs = 0
  private timers = new Map<number, { at: number; fn: () => void }>()
  private nextId = 1

  readonly now = (): number => this.nowMs

  readonly setTimeout = (fn: () => void, delayMs: number): any => {
    const id = this.nextId++
    this.timers.set(id, { at: this.nowMs + Math.max(0, delayMs), fn })
    return id
  }

  readonly clearTimeout = (id: any): void => {
    this.timers.delete(id)
  }

  /** Advance to an absolute time, firing every timer due at or before it. */
  advanceTo(target: number): void {
    if (target < this.nowMs) {
      throw new Error(`FakeClock cannot go backwards: ${target} < ${this.nowMs}`)
    }
    for (;;) {
      let bestId = -1
      let bestAt = Number.POSITIVE_INFINITY
      for (const [id, timer] of this.timers) {
        if (timer.at <= target && timer.at < bestAt) {
          bestAt = timer.at
          bestId = id
        }
      }
      if (bestId < 0) break
      const timer = this.timers.get(bestId)!
      this.timers.delete(bestId)
      this.nowMs = timer.at
      timer.fn()
    }
    this.nowMs = target
  }

  /** Advance by a duration. */
  advance(deltaMs: number): void {
    this.advanceTo(this.nowMs + deltaMs)
  }
}
