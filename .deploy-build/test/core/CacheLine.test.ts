import {
  CACHE_LINE_BYTES,
  CacheLineLayout,
  CacheLineLayoutBuilder,
  CacheLineRegion,
  alignDown,
  alignUp,
  cacheLineStride,
  describeCacheLineLayout,
  findFalseSharingPairs,
  isCacheLineAligned,
  paddingToCacheLine,
} from '../../client/src/0-foundation/foundation/CacheLine'

describe('cache-line geometry', () => {
  it('uses the 64-byte coherence granule of every browser target', () => {
    expect(CACHE_LINE_BYTES).toBe(64)
    expect(CACHE_LINE_BYTES % 2).toBe(0)
  })

  describe('alignUp', () => {
    it('is idempotent on already-aligned values', () => {
      expect(alignUp(0)).toBe(0)
      expect(alignUp(64)).toBe(64)
      expect(alignUp(128)).toBe(128)
      expect(alignUp(alignUp(65))).toBe(alignUp(65))
    })

    it('rounds to the next line', () => {
      expect(alignUp(1)).toBe(64)
      expect(alignUp(63)).toBe(64)
      expect(alignUp(65)).toBe(128)
      expect(alignUp(100)).toBe(128)
    })

    it('never produces a negative zero offset', () => {
      expect(Object.is(alignUp(0), 0)).toBe(true)
      expect(Object.is(alignUp(-0), 0)).toBe(true)
    })

    it('is a no-op for alignment 1', () => {
      expect(alignUp(37, 1)).toBe(37)
    })

    it('rejects garbage rather than returning a garbage offset', () => {
      expect(() => alignUp(NaN)).toThrow()
      expect(() => alignUp(Infinity)).toThrow()
      expect(() => alignUp(10, 0)).toThrow()
      expect(() => alignUp(10, -64)).toThrow()
      expect(() => alignUp(10, 1.5)).toThrow()
    })
  })

  describe('alignDown', () => {
    it('rounds to the previous line', () => {
      expect(alignDown(0)).toBe(0)
      expect(alignDown(63)).toBe(0)
      expect(alignDown(64)).toBe(64)
      expect(alignDown(127)).toBe(64)
      expect(alignDown(200)).toBe(192)
    })
  })

  describe('isCacheLineAligned', () => {
    it('accepts line starts only', () => {
      expect(isCacheLineAligned(0)).toBe(true)
      expect(isCacheLineAligned(64)).toBe(true)
      expect(isCacheLineAligned(1)).toBe(false)
      expect(isCacheLineAligned(63)).toBe(false)
      expect(isCacheLineAligned(65)).toBe(false)
    })
  })

  describe('paddingToCacheLine', () => {
    it('implements the padding formula and handles the aligned case', () => {
      expect(paddingToCacheLine(4)).toBe(60)
      expect(paddingToCacheLine(8)).toBe(56)
      expect(paddingToCacheLine(0)).toBe(0)
      // The naive `64 - (len % 64)` returns a FULL extra line when the length is
      // already aligned, which changes the region's size depending on contents.
      expect(paddingToCacheLine(64)).toBe(0)
      expect(paddingToCacheLine(128)).toBe(0)
    })

    it('always pads to a whole line', () => {
      for (let length = 0; length < 200; length += 1) {
        expect((length + paddingToCacheLine(length)) % CACHE_LINE_BYTES).toBe(0)
      }
    })

    it('rejects invalid input', () => {
      expect(() => paddingToCacheLine(-1)).toThrow()
      expect(() => paddingToCacheLine(NaN)).toThrow()
      expect(() => paddingToCacheLine(10, 0)).toThrow()
    })
  })

  describe('cacheLineStride', () => {
    it('advances to the next line from the end of the current field', () => {
      expect(cacheLineStride(0, 4)).toBe(64)
      expect(cacheLineStride(4, 4)).toBe(64)
      expect(cacheLineStride(60, 4)).toBe(64)
      expect(cacheLineStride(64, 4)).toBe(128)
    })
  })
})

describe('CacheLineLayoutBuilder', () => {
  it('gives every field its own line, starting at the line boundary', () => {
    const layout = new CacheLineLayoutBuilder()
      .addInt32('physicsTick')
      .addInt32('renderFence')
      .addFloat64('tickMs')
      .build()

    // The whole point: not 0 and 4.
    expect(layout.byteOffsetOf('physicsTick')).toBe(0)
    expect(layout.byteOffsetOf('renderFence')).toBe(64)
    expect(layout.byteOffsetOf('tickMs')).toBe(128)
    expect(layout.totalBytes).toBe(192)
    expect(layout.lineCount).toBe(3)
  })

  it('reserves a header line so field 0 does not sit on it', () => {
    const layout = new CacheLineLayoutBuilder({ headerBytes: 64 })
      .addInt32('firstField')
      .build()
    expect(layout.byteOffsetOf('firstField')).toBe(64)
    expect(layout.totalBytes).toBe(128)
  })

  it('reports the false-sharing relationship the fields were built to avoid', () => {
    const layout = new CacheLineLayoutBuilder().addInt32('a').addInt32('b').build()
    expect(layout.sharesCacheLine('a', 'b')).toBe(false)
    expect(() => layout.sharesCacheLine('a', 'missing')).toThrow()
  })

  it('rejects a field wider than one line', () => {
    // Padding cannot isolate something that genuinely spans lines; pretending
    // otherwise is the mistake the rejection exists to stop.
    expect(() => new CacheLineLayoutBuilder().add('huge', 65)).toThrow(/wider than/)
    expect(() => new CacheLineLayoutBuilder().add('exact', 64)).not.toThrow()
  })

  it('rejects duplicate names and empty names', () => {
    const builder = new CacheLineLayoutBuilder().addInt32('dup')
    expect(() => builder.addInt32('dup')).toThrow(/duplicate/)
    expect(() => new CacheLineLayoutBuilder().addInt32('')).toThrow()
  })

  it('rejects non-positive and non-integer lengths', () => {
    const builder = new CacheLineLayoutBuilder()
    expect(() => builder.add('zero', 0)).toThrow()
    expect(() => builder.add('neg', -4)).toThrow()
    expect(() => builder.add('frac', 4.5)).toThrow()
  })

  it('produces a describe() that names every offset', () => {
    const layout = new CacheLineLayoutBuilder().addInt32('alpha').addInt32('beta').build()
    const text = layout.describe()
    expect(text).toContain('alpha')
    expect(text).toContain('beta')
    expect(text).toContain('128B total')
  })
})

describe('CacheLineLayout validation', () => {
  it('refuses a layout whose fields are not line-aligned', () => {
    expect(() => new CacheLineLayout(64, [
      { name: 'misaligned', byteOffset: 4, byteLength: 4, padBytes: 60, lineIndex: 0 },
    ], 64)).toThrow(/not cache-line aligned/)
  })

  it('refuses overlapping fields', () => {
    // With 64-byte lines and fields that fit a line, overlap is impossible —
    // which is the point. The guard is reachable only under a smaller line size,
    // so it is exercised there.
    expect(() => new CacheLineLayout(32, [
      { name: 'a', byteOffset: 0, byteLength: 64, padBytes: 0, lineIndex: 0 },
      { name: 'b', byteOffset: 32, byteLength: 64, padBytes: 0, lineIndex: 1 },
    ], 128)).toThrow(/overlap/)
  })

  it('accepts a valid hand-built layout', () => {
    const layout = new CacheLineLayout(64, [
      { name: 'a', byteOffset: 0, byteLength: 4, padBytes: 60, lineIndex: 0 },
      { name: 'b', byteOffset: 64, byteLength: 4, padBytes: 60, lineIndex: 1 },
    ], 128)
    expect(layout.lineCount).toBe(2)
    expect(layout.has('b')).toBe(true)
    expect(layout.fieldOf('nope')).toBeNull()
    expect(layout.byteOffsetOf('nope')).toBe(-1)
  })
})

describe('describeCacheLineLayout', () => {
  it('builds and freezes a layout from plain descriptors', () => {
    const layout = describeCacheLineLayout([
      { name: 'physicsTickAtomic', byteLength: 4 },
      { name: 'renderFenceAtomic', byteLength: 4 },
    ])
    expect(layout.totalBytes).toBe(128)
    expect(Object.isFrozen(layout)).toBe(true)
  })
})

describe('findFalseSharingPairs', () => {
  it('reports nothing for the naive layout and something for the packed one', () => {
    // The classic bug: two independently-written words 4 bytes apart. They do
    // not overlap — that is exactly why an interval-overlap check misses them —
    // and they are still in the same cache line, so one core's write invalidates
    // the other's copy on every other core.
    const naive = findFalseSharingPairs([
      { name: 'physicsTick', byteOffset: 0, byteLength: 4 },
      { name: 'audioLevel', byteOffset: 4, byteLength: 4 },
    ])
    expect(naive).toHaveLength(1)
    expect(naive[0].a).toBe('physicsTick')
    expect(naive[0].b).toBe('audioLevel')
    expect(naive[0].lineIndex).toBe(0)

    // The fix: one line each.
    const packed = findFalseSharingPairs([
      { name: 'physicsTick', byteOffset: 0, byteLength: 4 },
      { name: 'audioLevel', byteOffset: 64, byteLength: 4 },
    ])
    expect(packed).toHaveLength(0)
  })

  it('detects a straddling field, which padding alone does not fix', () => {
    // Bytes 60..67 touch the tail of line 0 and the head of line 1, so it is in
    // conflict with a neighbour on either side.
    const pairs = findFalseSharingPairs([
      { name: 'straddles', byteOffset: 60, byteLength: 8 },
      { name: 'inFirstLine', byteOffset: 0, byteLength: 4 },
      { name: 'inSecondLine', byteOffset: 64, byteLength: 4 },
    ])
    const partners = pairs
      .filter((pair) => pair.a === 'straddles' || pair.b === 'straddles')
      .map((pair) => (pair.a === 'straddles' ? pair.b : pair.a))
    expect(partners).toContain('inFirstLine')
    expect(partners).toContain('inSecondLine')
    // And the two well-formed fields do not accuse each other.
    expect(pairs.some((pair) => pair.a === 'inFirstLine' && pair.b === 'inSecondLine')).toBe(false)
  })
})

describe('CacheLineRegion', () => {
  const layout = () => describeCacheLineLayout([
    { name: 'physicsTickAtomic', byteLength: 4 },
    { name: 'renderFenceAtomic', byteLength: 4 },
    { name: 'tickMs', byteLength: 8 },
  ])

  it('round-trips atomics through separated fields', () => {
    const region = CacheLineRegion.create(layout())
    region.storeInt32('physicsTickAtomic', 1234)
    region.storeInt32('renderFenceAtomic', -7)
    expect(region.loadInt32('physicsTickAtomic')).toBe(1234)
    expect(region.loadInt32('renderFenceAtomic')).toBe(-7)
  })

  it('keeps neighbouring fields independent under Atomics', () => {
    const region = CacheLineRegion.create(layout())
    region.storeInt32('physicsTickAtomic', 0)
    region.storeInt32('renderFenceAtomic', 0)
    // Hammer one field; the other must not move. With a packed layout they would
    // share a line and this is the kind of check that would need a real second
    // thread to fail — the state assertion here is the cheap half.
    for (let i = 1; i <= 1000; i += 1) {
      region.storeInt32('physicsTickAtomic', i)
    }
    expect(region.loadInt32('renderFenceAtomic')).toBe(0)
    expect(region.loadInt32('physicsTickAtomic')).toBe(1000)
  })

  it('converts byte offsets to Atomics element indices without a factor-of-four slip', () => {
    const region = CacheLineRegion.create(layout())
    expect(region.offsetOf('renderFenceAtomic')).toBe(64)
    expect(region.elementIndexOf('renderFenceAtomic')).toBe(16)
    expect(region.elementIndexOf('tickMs')).toBe(32)
  })

  it('round-trips float64 fields through two atomic 32-bit halves', () => {
    const region = CacheLineRegion.create(layout())
    const values = [0, 1, -1, 16.666666666666668, 1e-9, 1234.5678, -0.125]
    for (const value of values) {
      region.storeFloat64('tickMs', value)
      expect(region.loadFloat64('tickMs')).toBe(value)
    }
  })

  it('rejects a float access on a 4-byte field instead of reading its neighbour', () => {
    const region = CacheLineRegion.create(layout())
    expect(() => region.loadFloat64('physicsTickAtomic')).toThrow(/byteLength 8/)
  })

  it('rejects unknown field names with the layout printed', () => {
    const region = CacheLineRegion.create(layout())
    expect(() => region.loadInt32('nope')).toThrow(/unknown field/)
    expect(() => region.loadInt32('nope')).toThrow(/physicsTickAtomic/)
  })

  it('falls back to a plain ArrayBuffer when SharedArrayBuffer is unavailable', () => {
    const region = CacheLineRegion.create(layout(), false)
    expect(region.isShared).toBe(false)
    expect(region.buffer).toBeInstanceOf(ArrayBuffer)
    // Same layout, same API — the fallback is a degraded transport, not a
    // different code path.
    expect(region.layout.totalBytes).toBe(192)
    region.storeInt32('physicsTickAtomic', 9)
    expect(region.loadInt32('physicsTickAtomic')).toBe(9)
  })

  it('uses SharedArrayBuffer by default when the host provides it', () => {
    const region = CacheLineRegion.create(layout())
    expect(region.isShared).toBe(typeof SharedArrayBuffer !== 'undefined')
    expect(region.describe()).toMatch(/backing:/)
  })

  it('builds straight from field descriptors', () => {
    const region = CacheLineRegion.createFromFields([
      { name: 'a', byteLength: 4 },
      { name: 'b', byteLength: 4 },
    ])
    expect(region.offsetOf('b')).toBe(64)
    expect(region.layout.totalBytes).toBe(128)
  })

  it('exposes a single-element Int32 view for batch writes', () => {
    const region = CacheLineRegion.create(layout())
    const view = region.int32ViewOf('physicsTickAtomic')
    expect(view).toHaveLength(1)
    view[0] = 77
    expect(region.loadInt32('physicsTickAtomic')).toBe(77)
  })

  it('names the acquire/release intent without changing the primitive', () => {
    const region = CacheLineRegion.create(layout())
    region.storeRelease('renderFenceAtomic', 5)
    expect(region.loadAcquire('renderFenceAtomic')).toBe(5)
  })
})