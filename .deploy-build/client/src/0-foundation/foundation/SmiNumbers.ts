/**
 * 0-foundation/foundation/SmiNumbers.ts
 *
 * Small-Integer (SMI) discipline for V8.
 *
 * WHY THIS EXISTS
 * ---------------
 * JavaScript has exactly one numeric type: a 64-bit float. V8 does not use it
 * directly. Any integral `number` that fits in **31 bits signed**
 * (`-2147483648 .. 2147483647`) is tagged as a *Smi* and stored inline, with no
 * separate heap cell at all. The moment a value leaves that range, V8 has to
 * allocate a `HeapNumber` on the JavaScript heap:
 *
 *     id = 0x7fffffff;   // last Smi        -> one machine word, no indirection
 *     id = 0x80000000;   // 2^31, still "an integer number"
 *                        //                  -> HeapNumber allocated on the heap
 *
 * In a per-tick loop that is not a one-off cost, it is a per-iteration one. The
 * allocation shows up as GC pressure, the write to the heap replaces a
 * register-resident write, and the reader loses the cheap inline-field check
 * that keeps the load monomorphic. The frame drops, and the profile blames
 * "allocation" rather than "an integer that was 1 too large".
 *
 * So the rule is not "use SMI when you remember to". It is: **every identifier
 * that will be used as a typed-array index or compared in a hot loop is
 * constructed so it cannot escape the range, and the constructor is asserted at
 * the boundary.**
 *
 * WHAT `| 0` ACTUALLY DOES
 * ------------------------
 * `value | 0` performs `ToInt32`, which by specification produces a signed
 * 32-bit integer in `-2147483648 .. 2147483647`. That interval is a subset of
 * the Smi interval, so **`| 0` cannot produce a HeapNumber.** It is the
 * canonical, allocation-free way to force a value into Smi representation, and
 * it is exact bit-for-bit on the low 32 bits — which is why it is used here for
 * 32-bit hashes, where the wrap is a feature rather than a loss.
 *
 * `>>> 0` is the trap: it produces `0 .. 4294967295`, whose upper half is
 * entirely outside the Smi range. Code that reaches for `>>> 0` to "make it
 * unsigned" is making it *heap-allocating*.
 *
 * THIS IS NOT BIGINT
 * ------------------
 * Bit-packing a 64-bit value into a `BigUint64Array` is a pessimisation in V8,
 * for the same reason: every `bigint` is a boxed heap object. Where 64 bits are
 * genuinely needed, use two `Uint32Array` slots. See
 * `2-systems/gameplay/systems/frontier/FrontierCrowdSystem.ts`, which reached
 * the same conclusion independently.
 */

/** Smallest value V8 keeps as an inline Smi: `-2^31`. */
export const SMI_MIN = -2147483648;

/**
 * Largest value V8 keeps as an inline Smi: `2^31 - 1`.
 *
 * This is the hard ceiling every hot-loop identifier must respect. Anything
 * above it is a `HeapNumber`.
 */
export const SMI_MAX = 2147483647;

/** Number of distinct values in the Smi interval: `2^32`. */
export const SMI_RANGE = 4294967296;

/**
 * Bit mask that folds any 32-bit pattern into `0 .. SMI_MAX`.
 *
 * Equivalent to `value | 0` in effect, exposed as a mask so call sites that
 * already hold a `>>> 0` value can fold it without a second coercion.
 */


/**
 * True when V8 would store `value` inline as a Smi.
 *
 * The `Number.isInteger` half is not decoration: `NaN`, `Infinity` and every
 * fractional value are `HeapNumber`s even inside the interval, so a range check
 * alone would report a lie.
 */
export function isSmi(value: number): boolean {
  return Number.isInteger(value) && value >= SMI_MIN && value <= SMI_MAX;
}

/**
 * Force `value` into Smi representation via `ToInt32`.
 *
 * Bit-exact on the low 32 bits; the result is always in `SMI_MIN..SMI_MAX`.
 * Use it for 32-bit hashes and packed identifiers, where wrapping is intended.
 *
 * Do NOT use it to truncate a legitimate 64-bit network id — that would merge
 * distinct ids. That case is `clampToSmi`, which refuses instead of wrapping.
 */
export function wrapToSmi(value: number): number {
  return value | 0;
}

/**
 * Reinterpret a 32-bit pattern as a Smi, preserving the bit pattern.
 *
 * `value >>> 0` is the spelling that causes the problem: it returns
 * `0 .. 4294967295`, and everything at or above `0x80000000` is a `HeapNumber`.
 * `value | 0` returns the same 32 bits as a signed integer, which always fits an
 * Smi.
 *
 * **Distinctness is preserved; ordering is not.** Two different 32-bit patterns
 * give two different results, so this is safe for a hash used as a Map key or a
 * packed identifier. But a value above `0x7fffffff` comes back negative, so
 * `a < b` no longer means what it did before the conversion. Use it where bits
 * are the identity and the magnitude is not; use plain `wrapToSmi` where the
 * magnitude is already signed.
 *
 * What this cannot do is keep an unsigned 32-bit *magnitude* in a Smi. That is
 * not achievable: the two requirements are contradictory by one bit, and no
 * amount of cleverness closes the gap. A quantity that genuinely needs 32
 * unsigned bits needs two 32-bit fields — not one 32-bit field and a wish.
 */
export function unsigned32ToSmi(value: number): number {
  return value | 0;
}

/** Thrown when a value that must stay Smi-representable cannot be coerced. */
export class SmiOverflowError extends RangeError {
  readonly value: number;

  constructor(value: number, context: string) {
    super(
      `[SmiNumbers] ${context}: ${value} is not Smi-representable. `
        + `V8 allocates a HeapNumber for every integer outside `
        + `${SMI_MIN}..${SMI_MAX}, which moves a hot-loop value out of a CPU `
        + `register and onto the JavaScript heap. Use wrapToSmi() for 32-bit `
        + `identifiers, or widen the storage to two 32-bit slots instead of one 64-bit one.`,
    );
    this.name = 'SmiOverflowError';
    this.value = value;
  }
}

/**
 * Return `value` unchanged if it is already Smi, otherwise throw.
 *
 * For call sites where wrapping would be *wrong* rather than merely lossy, and
 * where a silent wrap would corrupt state instead of costing a few nanoseconds.
 * Not for per-tick code: the check costs a branch, so put it at construction
 * boundaries where a violation is a bug worth naming.
 */
export function assertSmi(value: number, context: string): number {
  if (!isSmi(value)) {
    throw new SmiOverflowError(value, context);
  }
  return value;
}
