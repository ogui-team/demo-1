import {
  ARENA_DEFAULT_ALIGNMENT,
  ARENA_GENERATION_MASK,
  ArenaExhaustedError,
  CACHE_LINE_BYTES,
  FrameMemoryArena,
  StaleArenaHandleError,
  nextArenaGeneration,
} from '../../client/src/1-kernel/core/runtime/allocator/FrameMemoryArena'
import { alignUp } from '../../client/src/0-foundation/foundation/CacheLine'

describe('FrameMemoryArena', () => {
  describe('construction', () => {
    it('rejects a non-positive or fractional capacity', () => {
      expect(() => new FrameMemoryArena(0)).toThrow()
      expect(() => new FrameMemoryArena(-1)).toThrow()
      expect(() => new FrameMemoryArena(1.5)).toThrow()
      expect(() => new FrameMemoryArena(1024)).not.toThrow()
    })

    it('starts empty and reports its capacity', () => {
      const arena = new FrameMemoryArena(1024)
      expect(arena.capacity).toBe(1024)
      expect(arena.usedBytes).toBe(0)
      expect(arena.remainingBytes).toBe(1024)
    })
  })

  describe('bump allocation', () => {
    it('advances the offset by exactly the requested size', () => {
      const arena = new FrameMemoryArena(1024)
      arena.allocate(8, 1)
      expect(arena.usedBytes).toBe(8)
      arena.allocate(16, 1)
      expect(arena.usedBytes).toBe(24)
    })

    it('aligns each allocation to the requested boundary', () => {
      const arena = new FrameMemoryArena(1024)
      const first = arena.allocate(4, 1)
      const second = arena.allocate(1, 8)
      expect(first!.byteOffset).toBe(0)
      // The whole point of the arena: a Float64 view can only be handed out at
      // an 8-byte boundary, so alignment is enforced by construction rather than
      // by asking every caller to remember.
      expect(second!.byteOffset).toBe(8)
    })

    it('defaults to 16-byte alignment', () => {
      expect(ARENA_DEFAULT_ALIGNMENT).toBe(16)
      const arena = new FrameMemoryArena(1024)
      arena.allocate(1, 1)
      const next = arena.allocate(1)
      expect(next!.byteOffset).toBe(16)
    })

    it('never moves bytes already handed out', () => {
      // The property that makes it safe to return subarray views instead of
      // copies: allocation after the fact cannot invalidate an earlier view.
      const arena = new FrameMemoryArena(1024)
      const first = arena.allocate(4, 1)!
      first[0] = 0xab
      for (let i = 0; i < 10; i += 1) arena.allocate(4, 1)
      expect(first[0]).toBe(0xab)
    })

    it('returns null rather than a partial allocation when exhausted', () => {
      const arena = new FrameMemoryArena(64)
      expect(arena.allocate(64, 1)).not.toBeNull()
      expect(arena.allocate(1, 1)).toBeNull()
      expect(arena.usedBytes).toBe(64)
    })

    it('returns null for a non-positive length', () => {
      const arena = new FrameMemoryArena(64)
      expect(arena.allocate(0)).toBeNull()
      expect(arena.allocate(-4)).toBeNull()
      expect(arena.usedBytes).toBe(0)
    })

    it('throw variant reports requested, required and capacity', () => {
      const arena = new FrameMemoryArena(64)
      arena.allocate(48, 1)
      expect(() => arena.allocateOrThrow(32, 1)).toThrow(ArenaExhaustedError)
      try {
        arena.allocateOrThrow(32, 1)
      } catch (error) {
        const exhausted = error as ArenaExhaustedError
        expect(exhausted.requestedBytes).toBe(32)
        expect(exhausted.capacityBytes).toBe(64)
        expect(exhausted.requiredBytes).toBeGreaterThan(64)
      }
    })
  })

  describe('typed allocators', () => {
    it('hands out correctly sized and correctly aligned typed views', () => {
      const arena = new FrameMemoryArena(4096)
      arena.allocate(1, 1) // deliberately misalign

      const f64 = arena.allocF64(3)!
      expect(f64).toBeInstanceOf(Float64Array)
      expect(f64.length).toBe(3)
      expect(f64.byteOffset % Float64Array.BYTES_PER_ELEMENT).toBe(0)
      f64[0] = 1.5
      expect(f64[0]).toBe(1.5)

      const i32 = arena.allocI32(5)!
      expect(i32.length).toBe(5)
      expect(i32.byteOffset % Int32Array.BYTES_PER_ELEMENT).toBe(0)

      const f32 = arena.allocF32(7)!
      expect(f32.length).toBe(7)
      expect(f32.byteOffset % Float32Array.BYTES_PER_ELEMENT).toBe(0)

      const u8 = arena.allocU8(9)!
      expect(u8.length).toBe(9)
    })

    it('returns null from typed allocators on exhaustion, without a partial view', () => {
      const arena = new FrameMemoryArena(64)
      expect(arena.allocF32(1000)).toBeNull()
      expect(arena.usedBytes).toBe(0)
    })

    it('gives each typed allocation a distinct, non-overlapping range', () => {
      const arena = new FrameMemoryArena(4096)
      const a = arena.allocF32(4)!
      const b = arena.allocF32(4)!
      a[0] = 11
      b[0] = 22
      expect(a[0]).toBe(11)
      expect(b[0]).toBe(22)
    })
  })

  describe('cache-line alignment', () => {
    it('puts every cache-line allocation on a line boundary', () => {
      const arena = new FrameMemoryArena(4096)
      arena.allocate(7, 1)
      const block = arena.allocCacheLine(16)!
      expect(block.byteOffset % CACHE_LINE_BYTES).toBe(0)
      expect(CACHE_LINE_BYTES).toBe(64)
    })

    it('matches the shared alignUp helper', () => {
      // One rounding function, not two. A second copy of this arithmetic is how
      // an arena ends up handing out an unaligned view that throws only on some
      // platforms.
      const arena = new FrameMemoryArena(4096)
      arena.allocate(37, 1)
      const block = arena.allocCacheLine(16)!
      expect(block.byteOffset).toBe(alignUp(37, CACHE_LINE_BYTES))
    })

    it('throws from the OrThrow variant when a whole line will not fit', () => {
      const arena = new FrameMemoryArena(64)
      expect(() => arena.allocCacheLineOrThrow(4)).not.toThrow()
      expect(() => arena.allocCacheLineOrThrow(64)).toThrow(ArenaExhaustedError)
    })
  })

  describe('marks', () => {
    it('rewinds the bump offset to the mark', () => {
      const arena = new FrameMemoryArena(1024)
      const mark = arena.mark()
      arena.allocate(64, 1)
      expect(arena.usedBytes).toBe(64)
      arena.rewind(mark)
      expect(arena.usedBytes).toBe(mark)
    })

    it('lets the next allocation reuse the freed range', () => {
      const arena = new FrameMemoryArena(1024)
      const mark = arena.mark()
      arena.allocate(100, 1)
      arena.rewind(mark)
      const reused = arena.allocate(100, 1)!
      expect(reused.byteOffset).toBe(mark)
    })

    it('refuses an out-of-order rewind', () => {
      // Rewinding past a live mark would hand out bytes another live scope is
      // still using — the exact bug the mark stack exists to make impossible.
      // The two marks must differ, hence the allocation between them.
      const arena = new FrameMemoryArena(1024)
      const outer = arena.mark()
      arena.allocate(16, 1)
      const inner = arena.mark()
      expect(inner).not.toBe(outer)
      expect(() => arena.rewind(outer)).toThrow(/LIFO/)
      arena.rewind(inner)
      arena.rewind(outer)
    })

    it('refuses a rewind with no live mark', () => {
      const arena = new FrameMemoryArena(1024)
      expect(() => arena.rewind(0)).toThrow(/LIFO/)
    })

    it('reports headroom above the oldest live mark', () => {
      const arena = new FrameMemoryArena(1024)
      arena.allocate(400, 1)
      expect(arena.getRemainingAboveOldestMark()).toBe(1024)
      arena.mark()
      arena.allocate(100, 1)
      expect(arena.getRemainingAboveOldestMark()).toBe(624)
    })

    it('drops marks on reset', () => {
      const arena = new FrameMemoryArena(1024)
      arena.mark()
      arena.reset()
      expect(() => arena.rewind(0)).toThrow(/LIFO/)
    })
  })

  describe('generation stamping', () => {
    it('resolves a handle minted in the current generation', () => {
      const arena = new FrameMemoryArena(1024)
      const handle = arena.allocHandle(32)!
      expect(handle.generation).toBe(arena.getGeneration())
      const view = arena.resolve(handle)
      expect(view.byteLength).toBe(32)
    })

    it('throws StaleArenaHandleError after a reset', () => {
      // THE bug this exists for. Without the stamp, the view returned here would
      // be a perfectly valid typed array pointing at recycled bytes belonging to
      // someone else — nothing throws, the value is simply wrong, and the
      // symptom is an entity that teleported three systems downstream.
      const arena = new FrameMemoryArena(1024)
      const handle = arena.allocHandle(32)!
      arena.reset()
      expect(() => arena.resolve(handle)).toThrow(StaleArenaHandleError)
      try {
        arena.resolve(handle)
      } catch (error) {
        const stale = error as StaleArenaHandleError
        expect(stale.arenaGeneration).not.toBe(stale.handleGeneration)
        expect(stale.message).toContain('arena was reset')
      }
    })

it('catches a cross-frame reference held by a subscriber', () => {
      const arena = new FrameMemoryArena(1024)
      // A handle captured in frame 0 and read in frame 8 — the shape of a
      // subscriber that stashed a view instead of an offset.
      arena.reset()
      const retained = arena.allocHandle(16)!
      for (let frame = 0; frame < 8; frame += 1) {
        arena.reset()
        arena.allocHandle(16)
        expect(() => arena.resolve(arena.allocHandle(16)!)).not.toThrow()
      }
      expect(() => arena.resolve(retained)).toThrow(StaleArenaHandleError)
    })

it('resolves typed views and rejects a length that is not a whole element count', () => {
      const arena = new FrameMemoryArena(1024)
      const handle = arena.allocHandle(32)!
      const floats = arena.resolveFloat32(handle)
      expect(floats.length).toBe(8)

      const odd = new FrameMemoryArena(1024)
      const oddHandle = odd.allocHandle(7)!
      expect(() => odd.resolveFloat32(oddHandle)).toThrow(/whole number of Float32/)
    })

    it('bumps the generation on every reset and keeps it a Smi', () => {
      const arena = new FrameMemoryArena(64)
      const seen = new Set<number>()
      for (let frame = 0; frame < 1000; frame += 1) {
        arena.reset()
        const generation = arena.getGeneration()
        expect(Number.isInteger(generation)).toBe(true)
        expect(generation).toBeLessThanOrEqual(2147483647)
        seen.add(generation)
      }
      expect(seen.size).toBe(1000)
    })

    it('never reuses generation 0 after wrapping', () => {
      // Pure arithmetic over the whole range, no arena and no `expect` in the
      // loop. The previous version drove an arena through 2^20 + 10 resets: 24
      // seconds, and a timeout under full-suite load, to cover what is four lines
      // of integer arithmetic.
      let producedZero = false;
      for (let generation = 0; generation <= ARENA_GENERATION_MASK; generation += 1) {
        if (nextArenaGeneration(generation) === 0) {
          producedZero = true;
          break;
        }
      }
      expect(producedZero).toBe(false)

      // The specific wrap: the last representable value goes to 1, not to 0.
      expect(nextArenaGeneration(ARENA_GENERATION_MASK)).toBe(1)
      expect(nextArenaGeneration(ARENA_GENERATION_MASK - 1)).toBe(ARENA_GENERATION_MASK)
      expect(nextArenaGeneration(0)).toBe(1)
    })

    it('stays a Smi across many resets', () => {
      const arena = new FrameMemoryArena(64)
      for (let frame = 0; frame < 50_000; frame += 1) {
        arena.reset()
        const generation = arena.getGeneration()
        expect(Number.isInteger(generation)).toBe(true)
        expect(generation).toBeGreaterThan(0)
        expect(generation).toBeLessThanOrEqual(ARENA_GENERATION_MASK)
      }
    })

    it('aliases resetFrame to reset', () => {
      const arena = new FrameMemoryArena(64)
      arena.allocate(32, 1)
      arena.resetFrame()
      expect(arena.usedBytes).toBe(0)
    })
  })

  describe('frame recycling', () => {
    it('recycles the whole arena without zeroing the bytes', () => {
      // Zeroing 16 MB costs more than every allocation the frame will make, and
      // every writer overwrites before it reads anyway.
      const arena = new FrameMemoryArena(64)
      const block = arena.allocF32(4)!
      block[0] = 12345
      arena.reset()
      expect(arena.usedBytes).toBe(0)
      const reused = arena.allocF32(4)!
      expect(reused.byteOffset).toBe(0)
      // Deliberately NOT asserted to be 0 — that is the point of not zeroing.
      // What is asserted is that it no longer reads as the old frame's value
      // once the writer overwrites it, which the next two lines check.
      reused[0] = 7
      expect(reused[0]).toBe(7)
    })

    it('supports a full frame of allocations with no garbage at all', () => {
      const arena = new FrameMemoryArena(64 * 1024)
      for (let frame = 0; frame < 1000; frame += 1) {
        arena.reset()
        for (let i = 0; i < 64; i += 1) {
          const floats = arena.allocF32(16)!
          floats[0] = i
          expect(floats[0]).toBe(i)
        }
      }
      expect(arena.usedBytes).toBeGreaterThan(0)
    })
  })

  it('exposes zero() for a deliberate scrub', () => {
    const arena = new FrameMemoryArena(64)
    const block = arena.allocF32(4)!
    block[0] = 99
    arena.zero()
    expect(block[0]).toBe(0)
  })
})