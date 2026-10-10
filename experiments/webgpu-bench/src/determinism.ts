/**
 * Determinism primitives.
 *
 * A state hash is only meaningful if the thing being hashed is produced by a
 * process that can be repeated. That has two requirements the brief names and
 * this experiment previously met neither: a seeded RNG, and a hash over the
 * state itself rather than over a summary of it.
 *
 * `mulberry32` is chosen over `Math.random()` for one reason beyond seeding:
 * `Math.random` is not stable across engines or versions, so a replay between
 * two builds of the same code would diverge for a reason that is not a bug.
 * mulberry32 is a specified sequence; two runs with the same seed produce the
 * same numbers everywhere.
 */

/** A mulberry32 PRNG: seeded, self-contained, no dependence on engine state. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * FNV-1a over the bytes of one or more Float32Arrays, as a 64-bit-safe pair of
 * 32-bit halves.
 *
 * Returned as two numbers rather than a single number because a 32-bit hash over
 * 100k floats collides far too easily to be a drift detector: the point of the
 * check is that it *cannot* pass when the state differs, and a 32-bit fold
 * passes whenever the difference happens to be in the low bits.
 *
 * The pair is ordered `[high, low]` so it reads as the 64-bit value it
 * represents rather than as two unrelated hashes.
 */
export function hashFloats(...arrays: Float32Array[]): [number, number] {
  let high = 0x811c9dc5 >>> 0;
  let low = 0x01000193 >>> 0;

  for (const array of arrays) {
    const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i]!;
      high ^= b;
      high = Math.imul(high, 0x01000193) >>> 0;
      low ^= b;
      low = Math.imul(low, 0x85ebca6b) >>> 0;
      low = (low << 13 | low >>> 19) >>> 0;
    }
  }

  return [high >>> 0, low >>> 0];
}

/** Renders a hash pair as the fixed-width hex a CI log can diff. */
export function formatHash([high, low]: [number, number]): string {
  return `${(high >>> 0).toString(16).padStart(8, "0")}${(low >>> 0).toString(16).padStart(8, "0")}`;
}
