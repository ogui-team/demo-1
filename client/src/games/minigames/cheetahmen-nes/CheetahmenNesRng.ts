/**
 * client/src/games/minigames/cheetahmen-nes/CheetahmenNesRng.ts
 * Seeded xorshift32 PRNG + stage seed derivation. Deterministic, no Math.random.
 */

export interface NesRng {
  /** Next float in [0, 1). */
  next(): number;
  /** Next integer in [0, bound). */
  nextInt(bound: number): number;
  /** The seed this stream was created from. */
  readonly seed: number;
}

/** xorshift32 — the same seed yields the same sequence on every engine. */
export function createRng(seed: number): NesRng {
  let state = seed >>> 0 || 0x9e3779b9;
  const next = (): number => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x100000000;
  };
  return {
    seed,
    next,
    nextInt(bound: number): number {
      return Math.floor(next() * bound);
    },
  };
}

/** Derive a stable 32-bit stage seed from a run seed and a stage index. */
export function stageSeed(runSeed: number, stageIndex: number): number {
  let h = (runSeed ^ Math.imul(stageIndex + 1, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}