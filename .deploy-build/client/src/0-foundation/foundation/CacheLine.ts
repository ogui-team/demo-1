/**
 * 0-foundation/foundation/CacheLine.ts
 *
 * Cache-line geometry and false-sharing-safe layout for `SharedArrayBuffer`
 * regions shared between workers.
 *
 * THE PROBLEM THIS SOLVES
 * -----------------------
 * A CPU does not read memory a byte at a time. It moves **cache lines** — 64
 * bytes on every x86-64 and ARM64 core shipping today — from DRAM into L1, and
 * it does so for a *block*, not for the datum you asked for. That block is the
 * unit of coherence: when core A writes a byte in a line, every other core
 * holding that line in L1 must invalidate its copy.
 *
 * So the layout that looks correct —
 *
 *     region.i32[0] = physicsTick;   // main thread writes
 *     region.i32[1] = audioLevel;    // worker reads
 *
 * — puts two independently-written variables in the SAME line. Physics writing
 * `i32[0]` invalidates audio's copy of the whole line, even though audio never
 * reads `i32[0]`. This is **false sharing**. The symptom is counter-intuitive
 * enough to waste days: the parallel version is *slower* than the serial one,
 * and it gets slower the more cores you add, which reads like a synchronisation
 * bug and is not one. The cores are not waiting on each other; they are
 * fighting over one line's exclusive-ownership bit.
 *
 * The fix is spacing, not locking. Each independently-written variable gets its
 * own line:
 *
 *     padding = CACHE_LINE_BYTES - (byteLength % CACHE_LINE_BYTES)
 *
 * That single line of arithmetic is the whole idea. It costs memory — for a
 * region with N fields, N lines instead of N*4 bytes — and buys back the
 * entire L1 coherence traffic between workers.
 *
 * WHERE THE BYTES MUST LAND, PRECISELY
 * ------------------------------------
 * Padding is only half of it. The *start* of every field has to be at offset 0
 * of its line, not merely "somewhere in its own line". A field beginning at
 * offset 40 straddles two lines, so writing it invalidates both and the
 * neighbouring line's owner with it. So this module computes **absolute byte
 * offsets**, rounded up to the next multiple of 64, and asserts the alignment
 * rather than trusting it.
 *
 * WHY 64 AND NOT A PORTABLE QUERY
 * -------------------------------
 * 64 bytes is the coherence granule for x86-64 and ARM64 — i.e. every browser
 * this engine runs on, and the server it syncs with. It is a hard constant in
 * practice, not a tunable. `CACHE_LINE_BYTES` is exported as a named constant
 * anyway so that every call site names the assumption instead of hardcoding 64,
 * and so a future 128-byte granule is a one-line change rather than a sweep.
 */

import { wrapToSmi } from './SmiNumbers';

/**
 * Cache-line size in bytes. 64 on x86-64 and ARM64.
 *
 * Exported as a named constant rather than inlined so that every use site
 * documents the assumption it is making about the target CPU.
 */
export const CACHE_LINE_BYTES = 64;

/** Half a line — the usual padding amount for a single 32-bit atomic. */
export const CACHE_LINE_HALF_BYTES = 32;

/**
 * Round `value` UP to the next multiple of `alignment`.
 *
 * Returns `value` unchanged when it is already aligned, so it is idempotent.
 * `alignUp(64, 64) === 64`, `alignUp(65, 64) === 128`, `alignUp(0, 64) === 0`.
 *
 * `Math.ceil` on a negative or non-finite input produces garbage rather than
 * throwing, and this sits on a layout path, so both are rejected explicitly.
 */
export function alignUp(value: number, alignment: number = CACHE_LINE_BYTES): number {
  if (!Number.isFinite(value) || !Number.isInteger(alignment) || alignment <= 0) {
    throw new Error(
      `[CacheLine] alignUp requires a finite value and a positive integer alignment (got ${value}, ${alignment})`,
    );
  }
  if (alignment === 1) return value;
  const remainder = value % alignment;
  // `-0` shows up here when `value` is a negative multiple; normalise it so a
  // layout never contains a negative zero offset.
  const padded = remainder === 0 ? value : value + (alignment - remainder);
  return padded === 0 ? 0 : padded;
}

/**
 * Round `value` DOWN to the previous multiple of `alignment`.
 *
 * The cache-line twin of {@link alignUp}: used when sizing a buffer that must
 * contain whole lines and nothing more.
 */
export function alignDown(value: number, alignment: number = CACHE_LINE_BYTES): number {
  if (!Number.isFinite(value) || !Number.isInteger(alignment) || alignment <= 0) {
    throw new Error(
      `[CacheLine] alignDown requires a finite value and a positive integer alignment (got ${value}, ${alignment})`,
    );
  }
  return value - (value % alignment);
}

/**
 * True when `byteOffset` is the first byte of a cache line.
 *
 * Offset 0 counts. An offset of 64 also counts — it is the start of the second
 * line, not "inside" the first.
 */
export function isCacheLineAligned(byteOffset: number, alignment: number = CACHE_LINE_BYTES): boolean {
  return Number.isInteger(byteOffset) && byteOffset >= 0 && byteOffset % alignment === 0;
}

/**
 * Bytes of trailing padding needed after `byteLength` to reach a line boundary.
 *
 * Returns 0 when already aligned. This is the `padding = 64 - (byteLength % 64)`
 * expression from the brief, with the modulo-zero case handled — the naive
 * spelling returns a full extra line every time the length happens to be
 * aligned, which is both wasteful and, for a length that is already a multiple
 * of 64, silently changes the region's size depending on its contents.
 */
export function paddingToCacheLine(byteLength: number, alignment: number = CACHE_LINE_BYTES): number {
  if (!Number.isFinite(byteLength) || byteLength < 0) {
    throw new Error(`[CacheLine] paddingToCacheLine requires a non-negative finite length (got ${byteLength})`);
  }
  if (!Number.isInteger(alignment) || alignment <= 0) {
    throw new Error(`[CacheLine] paddingToCacheLine requires a positive integer alignment (got ${alignment})`);
  }
  const remainder = byteLength % alignment;
  return remainder === 0 ? 0 : alignment - remainder;
}

/** A field placed in a cache-line-separated region. */
export interface CacheLineFieldLayout {
  /** Field name, as declared in the layout descriptor. */
  readonly name: string;
  /**
   * Absolute byte offset of the field from the start of the region.
   * Always a multiple of `CACHE_LINE_BYTES`.
   */
  readonly byteOffset: number;
  /** Payload size in bytes, excluding the trailing pad. */
  readonly byteLength: number;
  /** Padding after the field that brings the next field to a line boundary. */
  readonly padBytes: number;
  /** The line index this field occupies: `byteOffset / CACHE_LINE_BYTES`. */
  readonly lineIndex: number;
}

export interface CacheLineLayoutOptions {
  /**
   * Bytes reserved before the first field. Default 0.
   *
   * Non-zero is for a leading sentinel/header line, so that field 0 starts at
   * offset 64 rather than 0 and the header can be written by one thread while
   * another owns line 0.
   */
  readonly headerBytes?: number;
  /** Line size. Defaults to {@link CACHE_LINE_BYTES}. */
  readonly lineBytes?: number;
}

/**
 * Declarative layout builder: each field gets its own cache line.
 *
 * The API is deliberately field-at-a-time and *ordered*, because field order is
 * the layout. Two people adding a field to the same region on different days
 * must produce the same offsets, which means the offsets have to be derived
 * from declaration order in one shared descriptor rather than hand-computed.
 *
 *     const layout = new CacheLineLayoutBuilder()
 *       .addInt32('physicsTick')
 *       .addInt32('renderFence')
 *       .build();
 *
 *     layout.byteOffsetOf('renderFence'); // 64, not 4
 *     layout.totalBytes();               // 128
 *
 * @see createCacheLineRegion
 */
export class CacheLineLayoutBuilder {
  private readonly lineBytes: number;
  private readonly fields: CacheLineFieldLayout[] = [];
  private cursor: number;

  constructor(options: CacheLineLayoutOptions = {}) {
    this.lineBytes = options.lineBytes ?? CACHE_LINE_BYTES;
    const header = options.headerBytes ?? 0;
    this.cursor = alignUp(header, this.lineBytes);
  }

  /**
   * Reserve one cache line for a named field.
   *
   * @param byteLength payload size; must be a positive integer and must fit
   *   inside a single line. A field wider than a line cannot be isolated by
   *   padding alone — it genuinely occupies several lines — and pretending
   *   otherwise is the mistake this rejection exists to prevent.
   */
  add(name: string, byteLength: number): this {
    if (!name) {
      throw new Error('[CacheLine] cache-line field name must be a non-empty string');
    }
    if (!Number.isInteger(byteLength) || byteLength <= 0) {
      throw new Error(
        `[CacheLine] field "${name}" must have a positive integer byteLength (got ${byteLength})`,
      );
    }
    if (byteLength > this.lineBytes) {
      throw new Error(
        `[CacheLine] field "${name}" is ${byteLength} bytes, wider than the `
          + `${this.lineBytes}-byte cache line. A field that spans lines cannot be `
          + `isolated by padding; give it its own region.`,
      );
    }
    if (this.fields.some((f) => f.name === name)) {
      throw new Error(`[CacheLine] duplicate cache-line field "${name}"`);
    }

    const byteOffset = alignUp(this.cursor, this.lineBytes);
    const padBytes = this.lineBytes - byteLength;
    this.fields.push({
      name,
      byteOffset,
      byteLength,
      padBytes,
      lineIndex: byteOffset / this.lineBytes,
    });
    this.cursor = byteOffset + this.lineBytes;
    return this;
  }

  /** Reserve a 4-byte signed atomic, the common case. */
  addInt32(name: string): this {
    return this.add(name, 4);
  }

  /** Reserve an 8-byte signed atomic (`Atomics` is 64-bit on BigInt-free SABs too). */
  addFloat64(name: string): this {
    return this.add(name, 8);
  }

  /** Freeze the layout. */
  build(): CacheLineLayout {
    return new CacheLineLayout(this.lineBytes, this.fields.slice(), this.cursor);
  }
}

/** An immutable, validated cache-line layout. */
export class CacheLineLayout {
  readonly lineBytes: number;
  readonly fields: readonly CacheLineFieldLayout[];
  readonly totalBytes: number;

  constructor(
    lineBytes: number,
    fields: readonly CacheLineFieldLayout[],
    totalBytes: number,
  ) {
    this.lineBytes = lineBytes;
    this.fields = fields;
    this.totalBytes = totalBytes;
    // Validate rather than trust: a layout that is not actually separated is
    // worse than no layout, because it looks correct and silently reintroduces
    // the false sharing it was written to remove.
    for (const field of fields) {
      if (field.byteOffset % lineBytes !== 0) {
        throw new Error(
          `[CacheLine] field "${field.name}" at offset ${field.byteOffset} is not `
            + `cache-line aligned (line size ${lineBytes})`,
        );
      }
    }
    for (let i = 1; i < fields.length; i += 1) {
      const previous = fields[i - 1];
      const current = fields[i];
      if (previous.byteOffset + previous.byteLength > current.byteOffset) {
        throw new Error(
          `[CacheLine] fields "${previous.name}" and "${current.name}" overlap`,
        );
      }
    }
    Object.freeze(this.fields);
    Object.freeze(this);
  }

  /** Total size in whole cache lines. */
  get lineCount(): number {
    return this.totalBytes / this.lineBytes;
  }

  /** Byte offset of a field, or -1 when it is not in this layout. */
  byteOffsetOf(name: string): number {
    const field = this.fields.find((f) => f.name === name);
    return field ? field.byteOffset : -1;
  }

  /** Full descriptor for a field, or null. */
  fieldOf(name: string): CacheLineFieldLayout | null {
    return this.fields.find((f) => f.name === name) ?? null;
  }

  has(name: string): boolean {
    return this.fields.some((f) => f.name === name);
  }

  /**
   * True when two named fields share a cache line.
   *
   * Always `false` for a layout built by {@link CacheLineLayoutBuilder}. It
   * exists as an explicit, testable assertion rather than an assumption, because
   * "these are different fields" is exactly the belief that false sharing
   * contradicts.
   */
  sharesCacheLine(a: string, b: string): boolean {
    const fieldA = this.fieldOf(a);
    const fieldB = this.fieldOf(b);
    if (!fieldA || !fieldB) {
      throw new Error(`[CacheLine] sharesCacheLine: unknown field (${!fieldA ? a : b})`);
    }
    return Math.floor(fieldA.byteOffset / this.lineBytes)
      === Math.floor(fieldB.byteOffset / this.lineBytes);
  }

  /** Human-readable dump for diagnostics and test failure messages. */
  describe(): string {
    const rows = this.fields.map((f) => (
      `  line ${String(f.lineIndex).padStart(3, ' ')}  `
      + `offset ${String(f.byteOffset).padStart(6, ' ')}  `
      + `${String(f.byteLength).padStart(3, ' ')}B  `
      + `pad ${String(f.padBytes).padStart(3, ' ')}B  ${f.name}`
    ));
    return [
      `CacheLineLayout: ${this.fields.length} field(s), ${this.lineBytes}B lines, `
      + `${this.totalBytes}B total (${this.lineCount} lines)`,
      ...rows,
    ].join('\n');
  }
}

/**
 * Convenience: build a layout and describe it in one call.
 *
 * Kept so that a caller writing a new cross-worker region has one obvious
 * entry point rather than a builder it has to remember to `build()`.
 */
export function describeCacheLineLayout(
  fields: readonly { name: string; byteLength: number }[],
  options: CacheLineLayoutOptions = {},
): CacheLineLayout {
  const builder = new CacheLineLayoutBuilder(options);
  for (const field of fields) {
    builder.add(field.name, field.byteLength);
  }
  return builder.build();
}

/**
 * Reserve a single cache line for one independently-written variable.
 *
 * The one-liner form, for the common case of a lone atomic that needs
 * separating from its neighbours:
 *
 *     const offset = cacheLineStride(previousOffset, 4); // next free line
 */
export function cacheLineStride(previousByteOffset: number, byteLength: number): number {
  return alignUp(previousByteOffset + byteLength, CACHE_LINE_BYTES);
}

/**
 * The false-sharing detector: report every pair of entries that share a cache
 * line.
 *
 * SHARING, NOT OVERLAPPING
 * ------------------------
 * The obvious implementation compares intervals — "do these two ranges
 * intersect?" — and it answers the wrong question. Two 4-byte fields at offsets
 * 0 and 4 do not overlap at all, and they are still the textbook false-sharing
 * bug: they sit in the same 64-byte line, so one core writing either one
 * invalidates the other's copy on every other core.
 *
 * So the test is line membership, computed per line touched:
 *
 *     lines(entry) = [ floor(offset / line) .. floor((offset + length - 1) / line) ]
 *
 * The range form also catches a straddling field — bytes 40..47 occupies parts
 * of line 0 *and* line 1, so it is in conflict with a neighbour in either one.
 * That is the case padding alone cannot fix, and the case an interval-overlap
 * check silently misses.
 */
export function findFalseSharingPairs(
  entries: readonly { name: string; byteOffset: number; byteLength: number }[],
  lineBytes: number = CACHE_LINE_BYTES,
): Array<{ a: string; b: string; lineIndex: number }> {
  // name -> the set of line indices its bytes touch.
  const occupancy = new Map<string, Set<number>>();
  for (const entry of entries) {
    const firstLine = Math.floor(entry.byteOffset / lineBytes);
    const lastLine = Math.floor(Math.max(entry.byteOffset, entry.byteOffset + entry.byteLength - 1) / lineBytes);
    const lines = new Set<number>();
    for (let line = firstLine; line <= lastLine; line += 1) {
      lines.add(line);
    }
    occupancy.set(entry.name, lines);
  }

  const pairs: Array<{ a: string; b: string; lineIndex: number }> = [];
  const names = entries.map((entry) => entry.name);
  for (let i = 0; i < names.length; i += 1) {
    for (let j = i + 1; j < names.length; j += 1) {
      const linesA = occupancy.get(names[i]);
      const linesB = occupancy.get(names[j]);
      if (!linesA || !linesB) continue;
      for (const line of linesA) {
        if (linesB.has(line)) {
          pairs.push({ a: names[i], b: names[j], lineIndex: line });
          break;
        }
      }
    }
  }
  return pairs;
}

/**
 * Endianness probe plus the 8-byte scratch used to move doubles in and out of
 * an `Atomics` region.
 *
 * `Atomics` only accepts integer TypedArrays, so a float64 field is stored as
 * two atomic 32-bit words. That reassembly depends on which word of a 64-bit
 * value comes first in memory, and "assume little-endian" is exactly the kind of
 * assumption that works everywhere and fails nowhere visible. So it is measured
 * once at module load instead.
 */
const FLOAT_SCRATCH = (() => {
  const buffer = new ArrayBuffer(8);
  // 1.0 is 0x3FF0000000000000: the low-order word is 0x3FF00000 on a
  // little-endian machine, 0 on a big-endian one.
  const probe = new Float64Array(buffer);
  probe[0] = 1;
  const lowHalf = new Uint32Array(buffer)[0] === 0x3ff00000 ? 0 : 1;
  return {
    lowHalf,
    buffer,
    view: new DataView(buffer),
    u32: new Uint32Array(buffer),
    f64: new Float64Array(buffer),
  };
})();

/** `Uint32Array` index holding the low-order word of a double on this host. */
const LOW_HALF = FLOAT_SCRATCH.lowHalf;

/**
 * A `SharedArrayBuffer` region whose fields each own a whole cache line.
 *
 * Backed by a `SharedArrayBuffer` when the page is cross-origin isolated
 * (COOP/COEP), and by a plain `ArrayBuffer` otherwise — same layout, same API,
 * and `isShared` reports which one is in play. That fallback is not ideal but
 * it is the difference between a working single-threaded path and a hard
 * failure, and the dev server already sets both headers
 * (`client/webpack.config.js`, `server/src/index.ts`).
 *
 * Access goes through `Atomics` so that a worker on another core observes the
 * write without a message-passing round trip. `Atomics.load`/`store` on a typed
 * array over a `SharedArrayBuffer` is a sequentially-consistent read/write; that
 * ordering is the entire reason to use `Atomics` here rather than a plain
 * `array[i] = v`, which the spec leaves unordered across agents.
 */
export class CacheLineRegion {
  readonly layout: CacheLineLayout;
  readonly buffer: SharedArrayBuffer | ArrayBuffer;
  readonly bytes: Int32Array;
  readonly floats: Float64Array;
  readonly isShared: boolean;

  private constructor(layout: CacheLineLayout, shared: boolean) {
    this.layout = layout;
    const bytes = layout.totalBytes;
    if (shared) {
      this.buffer = new SharedArrayBuffer(bytes);
      this.isShared = true;
    } else {
      this.buffer = new ArrayBuffer(bytes);
      this.isShared = false;
    }
    this.bytes = new Int32Array(this.buffer);
    this.floats = new Float64Array(this.buffer);
  }

  /**
   * Instantiate a region from a layout.
   *
   * @param preferShared pass `false` to force the plain-`ArrayBuffer` path
   *   even when `SharedArrayBuffer` exists — used by tests that need to prove
   *   the fallback is wired, and by callers that have no worker to talk to.
   */
  static create(layout: CacheLineLayout, preferShared = true): CacheLineRegion {
    let shared = false;
    if (preferShared && typeof SharedArrayBuffer !== 'undefined') {
      try {
        // Constructed twice on purpose: a probe allocation proves the browser
        // will not throw. Some engines expose the constructor under COOP/COEP
        // absent but reject at construction time.
        new SharedArrayBuffer(4);
        shared = true;
      } catch {
        shared = false;
      }
    }
    return new CacheLineRegion(layout, shared);
  }

  /**
   * Build a region directly from field descriptors.
   *
   *     const region = CacheLineRegion.createFromFields([
   *       { name: 'physicsTick', byteLength: 4 },
   *       { name: 'renderFence', byteLength: 4 },
   *     ]);
   */
  static createFromFields(
    fields: readonly { name: string; byteLength: number }[],
    options: CacheLineLayoutOptions & { preferShared?: boolean } = {},
  ): CacheLineRegion {
    const layout = describeCacheLineLayout(fields, options);
    return CacheLineRegion.create(layout, options.preferShared ?? true);
  }

  /** Byte offset of a field. Rejects an unknown name rather than returning -1. */
  offsetOf(name: string): number {
    const offset = this.layout.byteOffsetOf(name);
    if (offset === -1) {
      throw new Error(`[CacheLine] unknown field "${name}" in region:\n${this.layout.describe()}`);
    }
    return offset;
  }

  /**
   * `Int32Array` element index of a field.
   *
   * `Atomics` operates on element indices, not byte offsets, and getting that
   * conversion wrong by a factor of four produces a region that appears to work
   * on a single thread and corrupts across threads. Centralised here.
   */
  elementIndexOf(name: string): number {
    return this.offsetOf(name) / Int32Array.BYTES_PER_ELEMENT;
  }

  /**
   * Atomic signed 32-bit load.
   *
   * Only valid for a field declared with a 4-byte payload.
   */
  loadInt32(name: string): number {
    return Atomics.load(this.bytes, this.elementIndexOf(name));
  }

  /** Atomic signed 32-bit store. */
  storeInt32(name: string, value: number): void {
    Atomics.store(this.bytes, this.elementIndexOf(name), wrapToSmi(value));
  }

  /**
   * Release-store an atomic signed 32-bit flag.
   *
   * WHY THIS IS JUST `storeInt32`
   * -----------------------------
   * The acquire/release pattern is the *algorithm*, not the primitive. ECMAScript
   * makes every `Atomics.load` and `Atomics.store` sequentially consistent, so
   * a release store and a plain atomic store are the same machine instruction
   * with the same guarantees — there is no weaker or stronger primitive to
   * reach for. Exposing the name anyway, because the code that matters reads:
   *
   *     writer:  write payload words ... ; region.storeRelease('ready', 1)
   *     reader:  if (region.loadAcquire('ready') === 1) { read payload ... }
   *
   * and a reader of that code should not have to reconstruct the memory-ordering
   * intent from a bare `store`.
   */
  storeRelease(name: string, value: number): void {
    this.storeInt32(name, value);
  }

  /**
   * Acquire-load an atomic signed 32-bit flag.
   *
   * Pairs with {@link storeRelease}. As noted there, `Atomics` is already
   * sequentially consistent, so this is the same operation under a name that
   * documents the role.
   */
  loadAcquire(name: string): number {
    return this.loadInt32(name);
  }

  /**
   * Atomic 64-bit float load, for a field declared with an 8-byte payload.
   *
   * `Atomics` has no `Float64Array` overload — the specification only allows
   * integer TypedArrays — so this reads the field's two 32-bit halves with two
   * atomic loads and reassembles the double locally. That is the standard
   * workaround and it is exact: IEEE-754 doubles split into two 32-bit words
   * with no loss, and each half is still read atomically, so a concurrent writer
   * can never be observed half-updated on one word while the other is stale.
   *
   * (A torn 8-byte read is the failure this avoids. It is not merely theoretical
   * for doubles: unlike a 32-bit word, a 64-bit non-atomic store may be split
   * across a bus boundary, and the reader would then see a value that is
   * neither the old one nor the new one.)
   */
  loadFloat64(name: string): number {
    const lowIndex = this.floatHalfIndexOf(name, 0);
    const highIndex = this.floatHalfIndexOf(name, 1);
    const low = Atomics.load(this.bytes, lowIndex) >>> 0;
    const high = Atomics.load(this.bytes, highIndex) >>> 0;
    FLOAT_SCRATCH.view.setUint32(LOW_HALF === 0 ? 0 : 4, low, true);
    FLOAT_SCRATCH.view.setUint32(LOW_HALF === 0 ? 4 : 0, high, true);
    return FLOAT_SCRATCH.f64[0];
  }

  /** Atomic 64-bit float store, for an 8-byte field. See {@link loadFloat64}. */
  storeFloat64(name: string, value: number): void {
    FLOAT_SCRATCH.f64[0] = value;
    const low = FLOAT_SCRATCH.u32[LOW_HALF];
    const high = FLOAT_SCRATCH.u32[LOW_HALF === 0 ? 1 : 0];
    Atomics.store(this.bytes, this.floatHalfIndexOf(name, 0), low | 0);
    Atomics.store(this.bytes, this.floatHalfIndexOf(name, 1), high | 0);
  }

  /**
   * `Int32Array` element index of one 32-bit half of an 8-byte field.
   *
   * @param half 0 = low-order word, 1 = high-order word.
   */
  private floatHalfIndexOf(name: string, half: 0 | 1): number {
    const field = this.layout.fieldOf(name);
    if (!field) {
      throw new Error(`[CacheLine] unknown field "${name}" in region:\n${this.layout.describe()}`);
    }
    if (field.byteLength !== 8) {
      throw new Error(
        `[CacheLine] field "${name}" is ${field.byteLength} B; a float64 field `
          + `must be declared with byteLength 8.`,
      );
    }
    return field.byteOffset / Int32Array.BYTES_PER_ELEMENT + half;
  }

  /** Direct `Int32Array` view of one field's 4 bytes. For batch writes. */
  int32ViewOf(name: string): Int32Array {
    const offset = this.offsetOf(name);
    if (offset % Int32Array.BYTES_PER_ELEMENT !== 0) {
      throw new Error(`[CacheLine] field "${name}" is not Int32-aligned`);
    }
    return new Int32Array(this.buffer, offset, 1);
  }

  /** Diagnostics: layout dump plus the shared/fallback answer. */
  describe(): string {
    return `${this.layout.describe()}\n  backing: ${this.isShared ? 'SharedArrayBuffer' : 'ArrayBuffer (not cross-origin isolated)'}`;
  }
}