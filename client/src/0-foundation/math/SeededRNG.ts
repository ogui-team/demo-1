/**
 * Deterministic, allocation-free pseudo-random number generator (xorshift32).
 *
 * PURPOSE
 * -------
 * World generation, scatter placement, loot drops and any procedural content
 * must be reproducible: the same seed must produce the same sequence on every
 * client and on the server. `Math.random()` is unsuitable because it is
 * seeded from wall-clock entropy and its sequence cannot be reset or forked.
 *
 * This generator answers both problems: it is fully deterministic (given a
 * seed it always emits the identical sequence), and it can be *forked* — a
 * cloned instance mid-sequence reproduces the exact same subsequent values,
 * which is how a chunk derives a stable sub-seed without disturbing the main
 * stream.
 *
 * The algorithm is xorshift32: 32-bit state, three shift/xor operations per
 * value, no allocations, period 2^32 - 1. It is not cryptographically secure
 * and must never be used for secrets or network nonces; it is exactly right
 * for procedural placement.
 *
 * Layer rule: this file lives in 0-foundation and imports nothing — it is the
 * bottom-most dependency of world generation.
 */

export class SeededRNG {
  private state: number;

  /**
   * Construct from any 32-bit seed. Zero is rejected because xorshift32 with
   * state 0 is a fixed point (emits 0 forever).
   */
  constructor(seed: number) {
    this.state = SeededRNG.normalizeSeed(seed);
  }

  /** Coerce an arbitrary number into a valid non-zero 32-bit seed. */
  static normalizeSeed(seed: number): number {
    let s = seed >>> 0;
    if (s === 0) s = 0x9e3779b9; // golden ratio, a non-zero default
    return s | 0;
  }

  /** Create an independent RNG from the same seed (fresh sequence). */
  static fromSeed(seed: number): SeededRNG {
    return new SeededRNG(seed);
  }

  /** The raw 32-bit state. Equal states produce equal sequences. */
  getState(): number {
    return this.state >>> 0;
  }

  /**
   * Fork this generator: returns a clone that continues from the SAME state.
   * Advancing the fork does not advance this instance, and vice versa — they
   * are independent copies of one moment in the stream.
   */
  fork(): SeededRNG {
    const clone = new SeededRNG(0); // 0 is replaced by normalizeSeed below
    clone.state = this.state;
    return clone;
  }

  /**
   * Advance one step and return the raw 32-bit value.
   *
   * xorshift32: x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
   */
  next(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x | 0;
    return this.state >>> 0;
  }

  /** A float in [0, 1). */
  nextFloat(): number {
    return this.next() / 0xffffffff;
  }

  /** An integer in [min, max] inclusive. */
  nextInt(min: number, max: number): number {
    if (min > max) [min, max] = [max, min];
    const range = max - min + 1;
    // Rejection sampling to avoid modulo bias for ranges that do not divide 2^32.
    const limit = 0xffffffff - (0xffffffff % range);
    let value: number;
    do {
      value = this.next();
    } while (value >= limit);
    return min + (value % range);
  }

  /** true with 50% probability. */
  nextBoolean(): boolean {
    return (this.next() & 0x80000000) !== 0;
  }

  /**
   * Reset the generator to a new seed, restarting the sequence.
   */
  reset(seed: number): void {
    this.state = SeededRNG.normalizeSeed(seed);
  }
}
