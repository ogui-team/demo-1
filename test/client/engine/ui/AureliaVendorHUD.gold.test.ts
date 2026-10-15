import { describe, expect, it } from 'vitest'
import { getAureliaGoldHudText } from '@engine/ui/AureliaVendorHUD'

/**
 * HUD-002: the top-right gold counter is an INTEGER currency. The tester read
 * "63.141333 HP" off it — a raw float wearing an HP-shaped slot. The readout
 * must round, and its leading "GOLD" label is what keeps it unambiguous. These
 * tests pin both halves so the float cannot silently return.
 */
describe('getAureliaGoldHudText (HUD-002)', () => {
  const economyWith = (gold: number) => (
    { getSnapshot: () => ({ gold, enemiesFarmed: 0, learnedSkillIds: [] }) } as unknown as Parameters<typeof getAureliaGoldHudText>[0]
  )

  it('rounds a fractional gold balance instead of printing the raw float', () => {
    // The exact shape the tester reported.
    expect(getAureliaGoldHudText(economyWith(63.141333))).toBe('GOLD 63')
  })

  it('leaves a whole balance untouched and leads with the unambiguous GOLD label', () => {
    expect(getAureliaGoldHudText(economyWith(250))).toBe('GOLD 250')
  })
})
