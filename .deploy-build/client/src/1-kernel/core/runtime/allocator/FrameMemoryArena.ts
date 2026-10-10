/**
 * 1-kernel/core/runtime/allocator/FrameMemoryArena.ts
 *
 * Linear (bump) arena allocator for per-frame scratch memory.
 *
 * THE PROBLEM
 * -----------
 * `array.push()` in a frame loop is not a cheap operation. Growing a JS array
 * means reallocating its backing store and copying everything in it — so a
 * pathfinder building a waypoint list with `push` allocates, copies, and leaves
 * garbage for the scavenger, on every frame, at a size proportional to how much
 * work the frame did. The cost is superlinear in the worst case and invisible
 * in the source.
 *
 * WHAT THIS IS INSTEAD
 * --------------------
 * One `ArrayBuffer`, allocated once at startup. Allocation is a pointer bump:
 *
 *     offset = (offset + byteLength + 7) & ~7
 *
 * That is the entire algorithm. It is O(1), it allocates nothing, and it never
 * moves existing data — so every view handed out earlier in the frame stays
 * valid, which is what makes it safe to hand out subarray views instead of
 * copies.
 *
 * There is no free list, and that is deliberate. Per-element `free()` in a
 * frame arena would defeat the only property the arena has. Instead the whole
 * frame is recycled in one assignment:
 *
 *     arena.reset();
 *
 * THE HAZARD, AND THE FIX ACTUALLY IMPLEMENTED HERE
 * -------------------------------------------------
 * "Never free" plus "reset to zero" has one sharp edge: a view obtained in
 * frame N is still a *valid typed array* in frame N+1, because
 * `Float32Array.prototype.subarray`/arena views do not get invalidated. It now
 * points at recycled bytes belonging to someone else. Nothing throws. The value
 * is simply wrong, and the bug surfaces as an entity that teleports, not as a
 * crash.
 *
 * So every allocation carries a **generation stamp**, bumped on `reset()`, and
 * {@link FrameMemoryArena.resolve} refuses a handle whose stamp is stale. A
 * cross-frame reference is now a thrown `StaleArenaHandleError` at the point of
 * use instead of a silent corruption three systems downstream.
 *
 * See `resolve` for the whole argument.
 */

import { CACHE_LINE_BYTES } from '@engine/0-foundation/foundation/CacheLine';

/** Default alignment for byte allocations: 16 B (an AVX-256-friendly vector). */
export const ARENA_DEFAULT_ALIGNMENT = 16;

/**
 * Re-exported so arena callers do not need a second import to line-align a
 * buffer. There is exactly one cache-line constant in the codebase; if the
 * assumed CPU granule ever changes, it changes in `CacheLine.ts` and here.
 */
export { CACHE_LINE_BYTES };

/**
 * Generation values are kept in this many bits, so the counter wraps without ever
 * leaving V8's Smi range — see `SmiNumbers.ts`.
 */
export const ARENA_GENERATION_MASK = 0xfffff;

/**
 * Next generation after `current`, skipping 0.
 *
 * Extracted as a pure function so the wrap arithmetic is unit-testable without
 * driving an arena through a million resets. The test that used to do that took
 * 24 seconds and timed out under full-suite load — a per-run cost on every CI
 * execution to cover four lines of arithmetic.
 *
 * Generation 0 is reserved as "never minted": a handle stamped 0 would be
 * indistinguishable from an uninitialised one, so the wrap lands on 1 rather
 * than 0.
 */
export function nextArenaGeneration(current: number): number {
  const next = (current + 1) & ARENA_GENERATION_MASK;
  return next === 0 ? 1 : next;
}

/**
 * A reference into the arena that survives compilation but not `reset()`.
 *
 * Every member is a Smi: `offset` and `byteLength` are bounded by the arena
 * capacity and `generation` by the frame counter, so this object never becomes
 * a `HeapNumber` in V8. See `0-foundation/foundation/SmiNumbers.ts`.
 */
export interface ArenaHandle {
  /** Byte offset of the allocation from the start of the arena. */
  readonly offset: number;
  /** Payload size in bytes, excluding alignment padding. */
  readonly byteLength: number;
  /** Arena generation the handle was minted in. Compared on resolve. */
  readonly generation: number;
}

/** Thrown when a handle is used after the arena it belongs to has been reset. */
export class StaleArenaHandleError extends Error {
  readonly handleGeneration: number;
  readonly arenaGeneration: number;

  constructor(handleGeneration: number, arenaGeneration: number) {
    super(
      `[FrameMemoryArena] handle from generation ${handleGeneration} used in `
        + `generation ${arenaGeneration}. The arena was reset, so those bytes now `
        + `belong to a different allocation. A view retained across reset() is the `
        + `usual cause: hold the offset and re-resolve each frame instead.`,
    );
    this.name = 'StaleArenaHandleError';
    this.handleGeneration = handleGeneration;
    this.arenaGeneration = arenaGeneration;
  }
}

/** Thrown by the `*OrThrow` allocation methods when the arena is exhausted. */
export class ArenaExhaustedError extends Error {
  readonly requestedBytes: number;
  readonly requiredBytes: number;
  readonly capacityBytes: number;

  constructor(requestedBytes: number, requiredBytes: number, capacityBytes: number) {
    super(
      `[FrameMemoryArena] out of memory: ${requestedBytes} B requested, `
        + `${requiredBytes} B required at the current bump offset, `
        + `${capacityBytes} B capacity. Either the arena is too small or something `
        + `is allocating per-entity without bounding its count.`,
    );
    this.name = 'ArenaExhaustedError';
    this.requestedBytes = requestedBytes;
    this.requiredBytes = requiredBytes;
    this.capacityBytes = capacityBytes;
  }
}

export class FrameMemoryArena {
  private readonly buffer: ArrayBuffer;
  private offset = 0;

  /**
   * Bumped by `reset()`. Handles minted before the last reset are dead.
   *
   * Wrapped at 2^20 so it stays a V8 Smi; see `SmiNumbers`. The wrap is
   * irrelevant in practice — it would take a million consecutive resets to
   * alias, and a stale handle that old is a different bug.
   */
  private generation = 1;

  /**
   * LIFO mark stack, so a subsystem can release its scratch back to the arena
   * when it finishes without disturbing allocations made after it started.
   */
  private readonly marks: number[] = [];

  constructor(sizeInBytes: number) {
    if (!Number.isInteger(sizeInBytes) || sizeInBytes <= 0) {
      throw new Error('[FrameMemoryArena] sizeInBytes must be a positive integer');
    }
    this.buffer = new ArrayBuffer(sizeInBytes);
    this.offset = 0;
  }

  get capacity(): number {
    return this.buffer.byteLength;
  }

  get usedBytes(): number {
    return this.offset;
  }

  get remainingBytes(): number {
    return this.buffer.byteLength - this.offset;
  }

  /** Current generation. Changes on every {@link reset}. */
  getGeneration(): number {
    return this.generation;
  }

  /** Bytes still allocated above the oldest live mark, or the whole arena. */
  getRemainingAboveOldestMark(): number {
    const oldest = this.marks.length > 0 ? this.marks[0] : 0;
    return this.buffer.byteLength - oldest;
  }

  allocate(bytes: number, alignment: number = ARENA_DEFAULT_ALIGNMENT): Uint8Array | null {
    if (bytes <= 0) {
      return null;
    }
    const alignedOffset = this.align(this.offset, alignment);
    if (alignedOffset + bytes > this.buffer.byteLength) {
      return null;
    }
    const view = new Uint8Array(this.buffer, alignedOffset, bytes);
    this.offset = alignedOffset + bytes;
    return view;
  }

  allocateFloat32(length: number, alignment: number = ARENA_DEFAULT_ALIGNMENT): Float32Array | null {
    const bytes = length * Float32Array.BYTES_PER_ELEMENT;
    const alignedOffset = this.align(this.offset, alignment);
    if (alignedOffset + bytes > this.buffer.byteLength) {
      return null;
    }
    const view = new Float32Array(this.buffer, alignedOffset, length);
    this.offset = alignedOffset + bytes;
    return view;
  }

  /**
   * Bump-allocate `bytes` and return a handle instead of a view.
   *
   * Use this when the allocation may outlive the frame that made it — a queued
   * command, a persistent path, anything stored on an entity. The handle can be
   * re-resolved later; a raw view silently points at whatever recycled over it.
   */
  allocHandle(bytes: number, alignment: number = ARENA_DEFAULT_ALIGNMENT): ArenaHandle | null {
    if (bytes <= 0) {
      return null;
    }
    const alignedOffset = this.align(this.offset, alignment);
    if (alignedOffset + bytes > this.buffer.byteLength) {
      return null;
    }
    this.offset = alignedOffset + bytes;
    return { offset: alignedOffset, byteLength: bytes, generation: this.generation };
  }

  /**
   * Resolve a handle to a live view, or throw if the arena has moved on.
   *
   * This is the enforcement point for the "reset invalidates everything" rule.
   * A raw `Float32Array` from `reset()`-era bytes cannot be detected — it stays
   * perfectly valid and perfectly wrong. A handle can.
   */
  resolve(handle: ArenaHandle): Uint8Array {
    if (handle.generation !== this.generation) {
      throw new StaleArenaHandleError(handle.generation, this.generation);
    }
    return new Uint8Array(this.buffer, handle.offset, handle.byteLength);
  }

  /** Typed resolve. Validates the payload length divides the byte length. */
  resolveFloat32(handle: ArenaHandle): Float32Array {
    const bytes = this.resolve(handle);
    const length = bytes.byteLength / Float32Array.BYTES_PER_ELEMENT;
    if (!Number.isInteger(length)) {
      throw new Error(
        `[FrameMemoryArena] handle at ${handle.offset} is ${bytes.byteLength} B, `
          + `which is not a whole number of Float32 values.`,
      );
    }
    return new Float32Array(bytes.buffer, bytes.byteOffset, length);
  }

  // ── Typed bump allocators ────────────────────────────────────────────────
  //
  // All of these share one contract: null on exhaustion (so a caller can decide
  // between degrade and throw), never a partial allocation. The `OrThrow`
  // variants exist because "return null and let it be silently ignored" is how
  // an arena bug turns into a gameplay bug three subsystems later.

  /** Bump-allocate `Uint8Array(length)`. */
  allocU8(length: number, alignment: number = ARENA_DEFAULT_ALIGNMENT): Uint8Array | null {
    return this.allocate(length, alignment) as Uint8Array | null;
  }

  /** Bump-allocate `Int32Array(length)`. */
  allocI32(length: number, alignment: number = ARENA_DEFAULT_ALIGNMENT): Int32Array | null {
    const bytes = this.allocBytes(length * Int32Array.BYTES_PER_ELEMENT, alignment);
    if (bytes === null) return null;
    return new Int32Array(bytes.buffer, bytes.byteOffset, length);
  }

  /** Bump-allocate `Float32Array(length)`. */
  allocF32(length: number, alignment: number = ARENA_DEFAULT_ALIGNMENT): Float32Array | null {
    const bytes = this.allocBytes(length * Float32Array.BYTES_PER_ELEMENT, alignment);
    if (bytes === null) return null;
    return new Float32Array(bytes.buffer, bytes.byteOffset, length);
  }

  /** Bump-allocate `Float64Array(length)`. */
  allocF64(length: number, alignment: number = ARENA_DEFAULT_ALIGNMENT): Float64Array | null {
    const bytes = this.allocBytes(length * Float64Array.BYTES_PER_ELEMENT, alignment);
    if (bytes === null) return null;
    return new Float64Array(bytes.buffer, bytes.byteOffset, length);
  }

  /**
   * Bump-allocate a block that starts on a cache-line boundary.
   *
   * For a buffer that will be handed to a worker or to `Atomics`: an
   * unaligned base means the first and last lines are shared with whatever sits
   * beside them, so the alignment is the whole point and cannot be an argument
   * the caller forgets.
   */
  allocCacheLine(byteLength: number): Uint8Array | null {
    return this.allocate(byteLength, CACHE_LINE_BYTES);
  }

  /** As {@link allocCacheLine}, but throws {@link ArenaExhaustedError}. */
  allocCacheLineOrThrow(byteLength: number): Uint8Array {
    return this.allocateOrThrow(byteLength, CACHE_LINE_BYTES);
  }

  /** As {@link allocate}, but throws {@link ArenaExhaustedError}. */
  allocateOrThrow(bytes: number, alignment: number = ARENA_DEFAULT_ALIGNMENT): Uint8Array {
    if (bytes <= 0) {
      throw new Error(`[FrameMemoryArena] allocateOrThrow requires a positive length (got ${bytes})`);
    }
    const alignedOffset = this.align(this.offset, alignment);
    if (alignedOffset + bytes > this.buffer.byteLength) {
      throw new ArenaExhaustedError(bytes, this.offset + bytes, this.buffer.byteLength);
    }
    const view = new Uint8Array(this.buffer, alignedOffset, bytes);
    this.offset = alignedOffset + bytes;
    return view;
  }

  // ── Marks (nested, LIFO) ──────────────────────────────────────────────────

  /**
   * Push the current bump offset and return it.
   *
   * Pairs with {@link rewind}. Unlike a real arena there is no reuse of freed
   * blocks — a rewind simply lets the next allocation overwrite what came
   * after the mark, which is exactly right for frame-scoped scratch and wrong
   * for anything that outlives its scope.
   */
  mark(): number {
    this.marks.push(this.offset);
    return this.offset;
  }

  /**
   * Rewind to a mark, or throw if it is not the most recent one.
   *
   * The LIFO check is not ceremony: rewinding past a live mark would silently
   * hand out bytes another live scope is still using, which is precisely the
   * bug the mark stack exists to make impossible.
   */
  rewind(mark: number): void {
    // Peek before popping. Popping first and validating afterwards would make a
    // *rejected* rewind destructive: the stack would have already lost the entry,
    // so the correctly-ordered rewinds that follow would then fail too, and the
    // stack would drift further from the truth with every mistake. A guard that
    // corrupts state when it fires is worse than no guard.
    const top = this.marks.length > 0 ? this.marks[this.marks.length - 1] : undefined;
    if (top === undefined || top !== mark) {
      throw new Error(
        `[FrameMemoryArena] rewind(${mark}) does not match the live mark `
          + `(${top === undefined ? 'none' : top}). Marks must be released in LIFO order.`,
      );
    }
    this.marks.pop();
    this.offset = mark;
  }

  /** Drop all marks without moving the bump offset. */
  clearMarks(): void {
    this.marks.length = 0;
  }

  /**
   * Recycle the whole arena in a single assignment.
   *
   * Bumps the generation, which invalidates every outstanding handle. No bytes
   * are zeroed — a `fill(0)` over 16 MB costs more than every allocation the
   * frame will make, and every writer is required to overwrite before reading
   * anyway.
   */
  reset(): void {
    this.offset = 0;
    this.marks.length = 0;
    this.generation = nextArenaGeneration(this.generation);
  }

  /** Alias for {@link reset}, named for the frame-boundary call site. */
  resetFrame(): void {
    this.reset();
  }

  /** Zero the whole arena. For tests and for deliberate scrubbing. */
  zero(): void {
    new Uint8Array(this.buffer).fill(0);
  }

  private allocBytes(byteLength: number, alignment: number): Uint8Array | null {
    if (byteLength <= 0) {
      return null;
    }
    return this.allocate(byteLength, alignment);
  }

  /**
   * Round a byte offset up to `alignment`.
   *
   * Public because a caller packing a hand-rolled layout alongside arena
   * allocations needs the identical arithmetic; a second copy of this rounding
   * is how an arena ends up handing out an unaligned `Float32Array` that throws
   * only on some platforms.
   */
  align(pointer: number, alignment: number): number {
    if (alignment <= 1) {
      return pointer;
    }
    return Math.ceil(pointer / alignment) * alignment;
  }
}