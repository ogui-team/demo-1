/**
 * HitstopStorage — per-entity freeze ticks, in the kernel's own SoA idiom.
 *
 * WHAT THIS IS NOT
 * ----------------
 * This is deliberately NOT the global `timeScale` in
 * `4-runtime/runtime/foundation/GameLoop.ts:32`. That scalar is a single number
 * with no notion of who asked for it, so two overlapping hits would fight over
 * it and the second one to release would restore full speed while the first hit
 * was still meant to be frozen. It also has no caller today.
 *
 * What a hit actually needs is PER-ENTITY: a two-handed axe crit freezes the
 * attacker and the victim for 3–6 ticks, the world keeps running at 60 Hz,
 * particles keep flying, and a third entity standing next to them is unaffected.
 * That is a per-entity counter, not a world clock, and that is what lives here.
 *
 * WHY IT LIVES HERE AND NOT IN THE FEEL LAYER
 * ------------------------------------------
 * It has to be swapped during `SimulationKernel.destroyEntity`, and 1-kernel
 * cannot import from 2-systems without breaking the unidirectional layering
 * that `npm run validate:architecture` enforces. The taxonomy of "a crit is
 * five ticks" therefore also lives upstream: this storage takes a tick COUNT,
 * and `FeelCoordinator` (2-systems) is what turns an impact kind into one.
 *
 * MEMORY LAYOUT (per dense index)
 * ------------------------------
 *  - ticksBuffer: Uint8Array[capacity]   remaining frozen ticks, 0..MAX_HITSTOP_TICKS
 *  - flagsBuffer: Uint32Array[capacity]
 *      bits [0-7]   : ACTIVE (frozen this tick)
 *      bits [8-15]  : ticks requested by the last freeze (diagnostics)
 *      bits [16-31] : freeze generation, incremented per accepted freeze
 */

/** 6 ticks at 60 Hz is 100 ms — the upper bound the combat-feel spec allows. */
export const MAX_HITSTOP_TICKS = 6;

const FLAG_ACTIVE_MASK = 0xff;
const FLAG_ACTIVE_SHIFT = 0;
const REQUESTED_MASK = 0xff;
const REQUESTED_SHIFT = 8;
const GENERATION_SHIFT = 16;

export class HitstopStorage {
  private readonly capacity: number;
  private readonly ticksBuffer: Uint8Array;
  private readonly flagsBuffer: Uint32Array;
  private activeCount = 0;

  /** Diagnostics: how many freeze requests were clamped at the ceiling. */
  private saturatedCount = 0;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new Error('HitstopStorage capacity must be a positive integer');
    }
    this.capacity = capacity;
    this.ticksBuffer = new Uint8Array(capacity);
    this.flagsBuffer = new Uint32Array(capacity);
  }

  get maxCapacity(): number { return this.capacity; }

  /** Exposed for the kernel's CRC32 state hash — see KernelStateHash. */
  getFlagsBuffer(): Uint32Array { return this.flagsBuffer; }
  getTicksBuffer(): Uint8Array { return this.ticksBuffer; }

  setActiveCount(count: number): void {
    const next = Math.max(0, Math.min(this.capacity, Math.floor(count)));
    // Clear the rows that just fell out of the active range.
    //
    // `PositionStorage.swapDense` deliberately leaves the vacated row dirty,
    // because its justification is "beyond activeCount, and every writer
    // overwrites its row before it is read". That justification does NOT hold
    // here: `tick()` READS every active row once per tick, long before any
    // writer touches it. So a row left dirty by a destroy would be inherited by
    // whichever entity the registry hands that slot to next — the new mob spawns
    // frozen, with no impact anywhere near it.
    //
    // This is also the only place that covers the tail case which
    // `destroyEntity` skips entirely: destroying the LAST dense index performs
    // no swap at all, so nothing else would ever clear that row.
    for (let i = next; i < this.activeCount; i++) {
      this.ticksBuffer[i] = 0;
      this.flagsBuffer[i] = 0;
    }
    this.activeCount = next;
  }

  /**
   * Ask for `ticks` frozen ticks. Requests COMBINE by taking the maximum, never
   * by summing: a light hit landing during a crit freeze should not extend the
   * crit into a five-frame slush. `MAX_HITSTOP_TICKS` is a hard ceiling for the
   * same reason — an unbounded sum is how a crowd stun-locks the whole screen.
   */
  requestFreeze(denseIndex: number, ticks: number): void {
    if (denseIndex < 0 || denseIndex >= this.capacity) return;
    let requested = Math.floor(ticks);
    if (requested <= 0) return;
    if (requested > MAX_HITSTOP_TICKS) {
      requested = MAX_HITSTOP_TICKS;
      this.saturatedCount++;
    }

    const current = this.ticksBuffer[denseIndex];
    if (requested <= current) return;

    this.ticksBuffer[denseIndex] = requested;
    const packed = this.flagsBuffer[denseIndex];
    const nextGeneration = ((packed >>> GENERATION_SHIFT) + 1) & 0xffff;
    this.flagsBuffer[denseIndex] =
      (1 << FLAG_ACTIVE_SHIFT) |
      (requested << REQUESTED_SHIFT) |
      (nextGeneration << GENERATION_SHIFT);
  }

  isFrozen(denseIndex: number): boolean {
    if (denseIndex < 0 || denseIndex >= this.capacity) return false;
    return this.ticksBuffer[denseIndex] > 0;
  }

  remainingTicks(denseIndex: number): number {
    if (denseIndex < 0 || denseIndex >= this.capacity) return 0;
    return this.ticksBuffer[denseIndex];
  }

  ticksRequestedLast(denseIndex: number): number {
    if (denseIndex < 0 || denseIndex >= this.capacity) return 0;
    return (this.flagsBuffer[denseIndex] >>> REQUESTED_SHIFT) & REQUESTED_MASK;
  }

  generation(denseIndex: number): number {
    if (denseIndex < 0 || denseIndex >= this.capacity) return 0;
    return this.flagsBuffer[denseIndex] >>> GENERATION_SHIFT;
  }

  /**
   * Advance the freeze by exactly one tick. Returns the number of entities that
   * were still frozen at the START of this tick, which is what an animation
   * system needs: it must skip the frame advance for those entities while the
   * world, particles and camera keep running.
   */
  tick(): number {
    let frozenCount = 0;
    const limit = this.activeCount;
    for (let i = 0; i < limit; i++) {
      const remaining = this.ticksBuffer[i];
      if (remaining === 0) continue;
      frozenCount++;
      const next = remaining - 1;
      this.ticksBuffer[i] = next;
      if (next === 0) {
        this.flagsBuffer[i] &= ~(FLAG_ACTIVE_MASK << FLAG_ACTIVE_SHIFT);
      }
    }
    return frozenCount;
  }

  /**
   * Moves one dense index's data onto another, after a registry swap-remove.
   * REQUIRED: registered in `SimulationKernel.destroyEntity`, or a frozen entity
   * that dies hands its freeze to whichever entity slides into the vacated slot.
   */
  swapDense(from: number, to: number): void {
    if (from === to) return;
    if (!Number.isInteger(from) || !Number.isInteger(to)) return;
    if (from < 0 || to < 0 || from >= this.capacity || to >= this.capacity) return;

    this.ticksBuffer[to] = this.ticksBuffer[from];
    this.flagsBuffer[to] = this.flagsBuffer[from];
    this.ticksBuffer[from] = 0;
    this.flagsBuffer[from] = 0;
  }

  clear(): void {
    this.ticksBuffer.fill(0);
    this.flagsBuffer.fill(0);
    this.saturatedCount = 0;
  }

  get frozenEntityCount(): number {
    let n = 0;
    for (let i = 0; i < this.activeCount; i++) {
      if (this.ticksBuffer[i] > 0) n++;
    }
    return n;
  }

  get saturationCount(): number { return this.saturatedCount; }
}
