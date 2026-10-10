import {
  SMI_MAX,
  SMI_MIN,
  SMI_RANGE,
  SmiOverflowError,
  assertSmi,
  isSmi,
  unsigned32ToSmi,
  wrapToSmi,
} from '../../client/src/0-foundation/foundation/SmiNumbers'

describe('SmiNumbers', () => {
  describe('range constants', () => {
    it('states the 31-bit signed interval V8 keeps inline', () => {
      expect(SMI_MIN).toBe(-2147483648)
      expect(SMI_MAX).toBe(2147483647)
      expect(SMI_MAX - SMI_MIN + 1).toBe(SMI_RANGE)
    })

    it('places the first non-Smi integer exactly one above SMI_MAX', () => {
      // The whole point of the module: 2^31 is an ordinary integer and it is
      // the first one V8 cannot store without a heap allocation.
      expect(isSmi(SMI_MAX)).toBe(true)
      expect(isSmi(SMI_MAX + 1)).toBe(false)
      expect(isSmi(0x80000000)).toBe(false)
      expect(isSmi(0xffffffff)).toBe(false)
    })
  })

  describe('isSmi', () => {
    it('accepts integral values inside the interval', () => {
      expect(isSmi(0)).toBe(true)
      expect(isSmi(1)).toBe(true)
      expect(isSmi(-1)).toBe(true)
      expect(isSmi(SMI_MAX)).toBe(true)
      expect(isSmi(SMI_MIN)).toBe(true)
    })

    it('rejects integral values outside the interval', () => {
      expect(isSmi(SMI_MAX + 1)).toBe(false)
      expect(isSmi(-SMI_MAX - 2)).toBe(false)
      expect(isSmi(4294967295)).toBe(false)
    })

    it('rejects non-integral and non-finite values even inside the interval', () => {
      // A fractional value is a HeapNumber regardless of magnitude, so a range
      // check alone would report a lie here.
      expect(isSmi(1.5)).toBe(false)
      expect(isSmi(0.1)).toBe(false)
      expect(isSmi(NaN)).toBe(false)
      expect(isSmi(Infinity)).toBe(false)
      expect(isSmi(-Infinity)).toBe(false)
    })
  })

  describe('wrapToSmi', () => {
    it('produces Smi-representable results for out-of-range input', () => {
      const inputs = [0, 1, -1, SMI_MAX, SMI_MAX + 1, 4294967295, -4294967295, 1e18, -1e18, NaN, Infinity]
      for (const input of inputs) {
        expect(isSmi(wrapToSmi(input))).toBe(true)
      }
    })

    it('is bit-exact on the low 32 bits', () => {
      expect(wrapToSmi(5)).toBe(5)
      expect(wrapToSmi(4294967296 + 7)).toBe(7)
      expect(wrapToSmi(-1)).toBe(-1)
      expect(wrapToSmi(2147483648)).toBe(-2147483648)
    })
  })

  describe('unsigned32ToSmi', () => {
    it('keeps every 32-bit pattern distinct while always landing in the Smi range', () => {
      // The bug this guards: `value >>> 0` returns 0..2^32-1, so the whole
      // upper half of the range becomes a HeapNumber.
      const samples = [0, 1, 0x7fffffff, 0x80000000, 0xdeadbeef, 0xffffffff]
      for (const sample of samples) {
        expect(isSmi(unsigned32ToSmi(sample))).toBe(true)
        // Bit pattern preserved, read back unsigned.
        expect(unsigned32ToSmi(sample) >>> 0).toBe(sample >>> 0)
      }
      expect(isSmi(0xdeadbeef >>> 0)).toBe(false)
    })

    it('collapses nothing: distinct patterns stay distinct', () => {
      const seen = new Set<number>()
      for (let value = 0; value < 4096; value += 1) {
        seen.add(unsigned32ToSmi(value))
        seen.add(unsigned32ToSmi(value + 0x80000000))
      }
      // 4096 patterns in, 8192 distinct out — no collisions.
      expect(seen.size).toBe(8192)
    })

    it('is not order-preserving above 2^31, and says so in the docs', () => {
      // Documented limitation, asserted so the documentation cannot quietly
      // become wrong: a caller who sorts by the result is doing so wrong.
      expect(unsigned32ToSmi(0x7fffffff) < unsigned32ToSmi(0x80000000)).toBe(false)
      expect(unsigned32ToSmi(0x80000000)).toBeLessThan(0)
    })
  })

  describe('assertSmi', () => {
    it('passes Smi values through unchanged', () => {
      expect(assertSmi(0, 'test')).toBe(0)
      expect(assertSmi(SMI_MAX, 'test')).toBe(SMI_MAX)
    })

    it('throws SmiOverflowError carrying the offending value', () => {
      expect(() => assertSmi(0x80000000, 'entityId')).toThrow(SmiOverflowError)
      try {
        assertSmi(0x80000000, 'entityId')
        expect.unreachable('assertSmi should have thrown')
      } catch (error) {
        expect((error as SmiOverflowError).value).toBe(0x80000000)
        expect((error as SmiOverflowError).message).toContain('entityId')
      }
    })
  })
})