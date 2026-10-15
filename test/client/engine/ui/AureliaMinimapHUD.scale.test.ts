import { describe, expect, it } from 'vitest'
import { computeMinimapSize } from '@engine/ui/AureliaMinimapHUD'

/**
 * The corner minimap used to be a fixed 190px on every screen, which is why the
 * live report said "nothing scales, especially the minimap". It now scales with the
 * shortest viewport dimension: the 190 design size on a desktop (never upscaled),
 * proportionally smaller on a phone, floored at a legible minimum.
 */
describe('computeMinimapSize', () => {
  it('holds the design 190 on a large/desktop viewport (never upscaled)', () => {
    expect(computeMinimapSize(1080)).toBe(190)
    expect(computeMinimapSize(760)).toBe(190) // 0.30*760 = 228 -> clamped to 190
    expect(computeMinimapSize(2000)).toBe(190)
  })

  it('shrinks proportionally on a small viewport', () => {
    expect(computeMinimapSize(500)).toBe(150) // floor(500 * 0.30)
    expect(computeMinimapSize(400)).toBe(120)
  })

  it('never drops below the legible minimum', () => {
    expect(computeMinimapSize(300)).toBe(112) // 0.30*300 = 90 -> floored at 112
    expect(computeMinimapSize(100)).toBe(112)
  })

  it('falls back to the design size on bad input', () => {
    expect(computeMinimapSize(NaN)).toBe(190)
    expect(computeMinimapSize(0)).toBe(190)
    expect(computeMinimapSize(-50)).toBe(190)
  })
})
