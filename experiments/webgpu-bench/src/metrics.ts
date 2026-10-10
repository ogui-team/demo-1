/**
 * Memory Sentinel — Canary guard words around every SoA region.
 *
 * A SharedArrayBuffer does not fault on an out-of-bounds write from a
 * neighbouring view; it silently corrupts the next region. This module is the
 * one place that owns the guard words and the one place that may read them, so
 * a corruption has to be *detected* to be *visible*.
 *
 * Both constants are uint32 literals above 2^31 — they are written into a
 * Uint32Array, so the numeric value is the point, not a bitwise operand.
 */
export const GUARD_HEAD = 0xdeadbeef;
export const GUARD_TAIL = 0xbeefdead;

/** Number of uint32 guard words: one head + one tail per region. */
export const GUARD_WORDS_PER_REGION = 2;

/** Bytes of one uint32 guard word. */
export const GUARD_WORD_BYTES = 4;

/** Bytes reserved around one region: head + tail. */
export const GUARD_BYTES_PER_REGION = GUARD_WORDS_PER_REGION * GUARD_WORD_BYTES;

/** The guard that precedes a region. */
export const GUARD_HEAD_BYTES = GUARD_WORD_BYTES;

/** The guard that follows a region. */
export const GUARD_TAIL_BYTES = GUARD_WORD_BYTES;

/**
 * Writes both guard words for the region that starts at `regionWordOffset`.
 *
 * The head guard occupies the word immediately before the region and the tail
 * guard the word immediately after it, so every region must be preceded and
 * followed by one free 4-byte slot. All layout arithmetic is in *bytes* at the
 * call site and converted here, so an off-by-one lane is a compile-time number
 * and not a runtime mystery.
 */
export function writeRegionGuards(
  view: Uint32Array,
  regionWordOffset: number,
  regionWordLength: number
): void {
  const headIndex = regionWordOffset - 1;
  const tailIndex = regionWordOffset + regionWordLength;
  if (headIndex < 0 || tailIndex >= view.length) {
    throw new RangeError(
      `canary out of range: head=${headIndex} tail=${tailIndex} view.length=${view.length}`
    );
  }
  view[headIndex] = GUARD_HEAD;
  view[tailIndex] = GUARD_TAIL;
}

/**
 * Throws when either guard word of the region has been overwritten.
 *
 * This is the frame audit's leaf. It deliberately reads specific indices rather
 * than scanning the whole buffer: a scan cannot tell a guard word from data
 * that happens to equal one, and a false positive in a per-frame audit is a
 * fire alarm nobody disables but everybody ignores.
 */
export function assertRegionCanaryValid(
  view: Uint32Array,
  regionWordOffset: number,
  regionWordLength: number,
  regionName: string
): void {
  const headIndex = regionWordOffset - 1;
  const tailIndex = regionWordOffset + regionWordLength;
  const head = view[headIndex];
  const tail = view[tailIndex];
  if (head !== GUARD_HEAD || tail !== GUARD_TAIL) {
    throw new Error(
      `CRITICAL MEMORY CORRUPTION in "${regionName}": ` +
        `head=0x${(head ?? 0).toString(16)} (expected 0x${GUARD_HEAD.toString(16)}) ` +
        `tail=0x${(tail ?? 0).toString(16)} (expected 0x${GUARD_TAIL.toString(16)}) — ` +
        `a write escaped the region bounds.`
    );
  }
}
