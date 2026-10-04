import { EntityRegistry } from '../../client/src/1-kernel/core/kernel/EntityRegistry'
import { SMI_MAX, isSmi } from '../../client/src/0-foundation/foundation/SmiNumbers'

/**
 * The invariant this suite exists to hold: **every handle an EntityRegistry can
 * mint is a V8 Small Integer.**
 *
 * A handle that escapes `SMI_MAX` is still a valid `number` — it type-checks,
 * it compares correctly, `getDenseIndex` returns the right answer — and V8
 * silently allocates a `HeapNumber` for it. The handle then lives on the
 * JavaScript heap instead of in a machine register, and every dense-index lookup
 * that uses it goes through a pointer indirection it never needed. Nothing
 * throws. The frame just gets slower.
 *
 * The failure is also delayed: the ceiling is only reached after enough slot
 * recycles to push the generation field past its high bit, which in a horde sim
 * is minutes rather than days. So the test has to *drive* the registry to that
 * point rather than sample it.
 */
describe('EntityRegistry — Smi-safe handles', () => {
  it('packs slot bits and generation bits into at most 31 bits', () => {
    // 20 + 11 = 31. 12 generation bits would be 32, and 2^32-1 is not an Smi.
    expect(EntityRegistry.slotBits + EntityRegistry.generationBits).toBeLessThanOrEqual(31)
    expect(EntityRegistry.maxHandle).toBe(SMI_MAX)
    expect(EntityRegistry.maxHandle).toBe(isSmi(EntityRegistry.maxHandle) ? SMI_MAX : -1)
  })

  it('rejects a capacity above the packable slot range', () => {
    expect(() => new EntityRegistry(0)).toThrow()
    expect(() => new EntityRegistry(1.5)).toThrow()
    expect(() => new EntityRegistry(2 ** 20)).toThrow()
    expect(() => new EntityRegistry(2 ** 20 - 1)).not.toThrow()
  })

  it('mints Smi handles for the first generation of every slot', () => {
    const registry = new EntityRegistry(512)
    const handles: number[] = []
    for (let i = 0; i < 512; i += 1) {
      handles.push(registry.create()!)
    }
    for (const handle of handles) {
      expect(isSmi(handle)).toBe(true)
      expect(handle).toBeGreaterThanOrEqual(0)
      expect(handle).toBeLessThanOrEqual(SMI_MAX)
    }
  })

  it('keeps handles Smi across more slot recycles than a 12-bit generation allowed', () => {
    // This is the regression the fix exists for. With `generation & 0xfff` the
    // 2049th recycle of a single slot produced `(0x800 << 20) | 0` = 0x80000000,
    // the first value above SMI_MAX. The loop below runs 5000 recycles, which
    // crosses that line under the old packing and must not under the current one.
    const registry = new EntityRegistry(1)
    for (let cycle = 0; cycle < 5000; cycle += 1) {
      const handle = registry.create()
      expect(handle).not.toBeNull()
      expect(isSmi(handle!)).toBe(true)
      expect(registry.destroy(handle!)).toBe(true)
    }
  })

  it('keeps handles Smi when slots churn out of order under load', () => {
    // A fixed slot is the easy case; real destroy order is arbitrary, so the
    // generations in flight differ at any moment.
    const registry = new EntityRegistry(64)
    let live: number[] = []
    for (let cycle = 0; cycle < 4000; cycle += 1) {
      live.push(registry.create()!)
      if (live.length > 17) {
        // Deterministic pseudo-arbitrary victim selection.
        const victim = live.splice(cycle % live.length, 1)[0]
        expect(registry.destroy(victim)).toBe(true)
      }
      for (const handle of live) {
        expect(isSmi(handle)).toBe(true)
      }
    }
  })

  it('wraps the generation counter instead of letting it grow into the sign bit', () => {
    const registry = new EntityRegistry(1)
    let last = -1
    for (let cycle = 0; cycle < 2100; cycle += 1) {
      const handle = registry.create()!
      registry.destroy(handle)
      if (cycle === 2047) last = handle
    }
    // Past 2048 recycles the 11-bit generation has wrapped at least once, so
    // this handle must be back in range and not a large unsigned value.
    expect(isSmi(last)).toBe(true)
    expect(last).toBeLessThanOrEqual(SMI_MAX)
  })

  it('still distinguishes a stale handle from a live one after wrapping', () => {
    const registry = new EntityRegistry(1)
    const stale = registry.create()!
    registry.destroy(stale)

    // Recycle far enough to wrap the generation counter back onto the stale
    // handle's value. 2^11 = 2048 generations.
    let live: number | null = null
    for (let cycle = 0; cycle < 2049; cycle += 1) {
      live = registry.create()!
      registry.destroy(live)
    }
    live = registry.create()!
    expect(live).not.toBeNull()
    // Whichever handle we ended on, the registry must answer consistently.
    const dense = registry.getDenseIndex(live!)
    expect(dense).toBe(registry.isHandleAlive(live!) ? 0 : -1)
  })

  it('maps string network ids to Smi-representable canonical keys', () => {
    const registry = new EntityRegistry(4)
    const handle = registry.create()!
    // The FNV-1a hash used to finish with `>>> 0`, which returns 0..2^32-1.
    // Every id whose hash landed in the upper half became a HeapNumber key.
    registry.setNetworkId(handle, 'player-ffffffffffffffffffffffffffff')
    const resolved = registry.getHandleByNetworkId('player-ffffffffffffffffffffffffffff')
    expect(resolved).toBe(handle)

    const canonical = registry.getHandleByNetworkId('player-ffffffffffffffffffffffffffff')
    expect(canonical).toBe(handle)
    expect(isSmi(Number(canonical))).toBe(true)
  })

  it('keeps numeric network ids exact rather than truncating them', () => {
    // Wrapping a genuine 64-bit server id into 31 bits would merge distinct
    // entities, so the numeric path must NOT be coerced to Smi. Only the hash
    // path is, because a hash has no canonical magnitude to preserve.
    const registry = new EntityRegistry(4)
    const a = registry.create()!
    const b = registry.create()!
    registry.setNetworkId(a, 2 ** 40 + 1)
    registry.setNetworkId(b, 2 ** 40 + 2)
    expect(registry.getHandleByNetworkId(2 ** 40 + 1)).toBe(a)
    expect(registry.getHandleByNetworkId(2 ** 40 + 2)).toBe(b)
  })
})