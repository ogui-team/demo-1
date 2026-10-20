// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  HUDSystem,
  computeHudScale,
  scaleCssText,
  isHudScalableStyleProp,
  HUD_SCALE_MIN,
  HUD_SCALE_MAX,
  HUD_REFERENCE_MIN_DIM,
} from '@engine/2-systems/gameplay/systems/HUDSystem'

/**
 * HUD auto-scale (HUD-005).
 *
 * The HUD is the one overlay that must not reflow — the health bar sits where
 * the player's thumb expects it — so it scales as a whole instead: phone
 * viewports get the same layout at the floor scale, desktop stays 1:1.
 *
 * These tests pin three things:
 *   1. the pure scale curve (including the degenerate viewports),
 *   2. that the geometry really is baked at the computed scale, and
 *   3. that a resize REBUILDS rather than duplicates or losing mode state.
 *
 * The desktop case is asserted at byte-equality with the pre-scale output,
 * because scale 1 must be a no-op: every existing pixel assertion in the HUD
 * suites depends on that identity.
 */

const makeStateManager = () => ({ subscribe: () => () => {}, get: () => undefined })

function mountHud(): HUDSystem {
  const hud = new HUDSystem({ stateManager: makeStateManager(), playerMode: 'play' })
  hud.mount()
  hud.show()
  return hud
}

function setViewport(width: number, height: number): void {
  // jsdom exposes these as writable properties; stubbing them is the only way
  // to give the real `computeHudScale` a phone-shaped viewport.
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true })
}

describe('computeHudScale', () => {
  it('is 1 at and above the reference dimension', () => {
    expect(computeHudScale(HUD_REFERENCE_MIN_DIM, 2000)).toBe(1)
    expect(computeHudScale(1024, 768)).toBe(1)
    expect(computeHudScale(3840, 2160)).toBe(1)
  })

  it('clamps small viewports to the floor so hit areas stay thumb-sized', () => {
    // 390 / 720 = 0.54 raw — below the floor, clamped.
    expect(computeHudScale(390, 844)).toBe(HUD_SCALE_MIN)
    expect(computeHudScale(844, 390)).toBe(HUD_SCALE_MIN)
    expect(computeHudScale(390, 844)).toBeGreaterThanOrEqual(HUD_SCALE_MIN)
  })

  it('interpolates between the floor and the reference', () => {
    const scale = computeHudScale(540, 1200)
    expect(scale).toBeCloseTo(540 / HUD_REFERENCE_MIN_DIM, 5)
    expect(scale).toBeGreaterThan(HUD_SCALE_MIN)
    expect(scale).toBeLessThan(HUD_SCALE_MAX)
  })

  it('never upscales past the design size', () => {
    expect(computeHudScale(4000, 3000)).toBe(HUD_SCALE_MAX)
  })

  it('returns 1 for a degenerate viewport rather than collapsing the HUD', () => {
    expect(computeHudScale(0, 0)).toBe(1)
    expect(computeHudScale(Number.NaN, 800)).toBe(1)
    expect(computeHudScale(800, Number.NaN)).toBe(1)
  })
})

describe('scaleCssText', () => {
  it('is the identity at scale 1 — every existing px assertion depends on this', () => {
    expect(scaleCssText('150px', 1)).toBe('150px')
    expect(scaleCssText('8px 12px 12px', 1)).toBe('8px 12px 12px')
    expect(scaleCssText('1px solid rgba(0, 0, 0, 0.5)', 1)).toBe('1px solid rgba(0, 0, 0, 0.5)')
    expect(scaleCssText('0 2px 10px rgba(0, 0, 0, 0.55)', 1)).toBe('0 2px 10px rgba(0, 0, 0, 0.55)')
    expect(scaleCssText('translateX(-50%)', 1)).toBe('translateX(-50%)')
  })

  it('multiplies every px token, including inside multi-token values', () => {
    expect(scaleCssText('150px', 0.62)).toBe('93px')
    expect(scaleCssText('8px 12px 12px', 0.5)).toBe('4px 6px 6px')
    expect(scaleCssText('2px solid rgba(0, 0, 0, 0.5)', 0.5)).toBe('1px solid rgba(0, 0, 0, 0.5)')
    expect(scaleCssText('0 2px 10px rgba(0, 0, 0, 0.55)', 0.5)).toBe('0 1px 5px rgba(0, 0, 0, 0.55)')
  })

  it('leaves non-px coordinates untouched', () => {
    expect(scaleCssText('translateX(-50%)', 0.5)).toBe('translateX(-50%)')
    expect(scaleCssText('min(520px, 60vw)', 0.5)).toBe('min(260px, 60vw)')
    expect(scaleCssText('13%', 0.5)).toBe('13%')
  })

  it('scales numbers as numbers', () => {
    expect(scaleCssText(16, 0.5)).toBe(8)
    expect(scaleCssText(16, 1)).toBe(16)
  })
})

describe('isHudScalableStyleProp', () => {
  it('scales geometry but never a transform or a gradient coordinate', () => {
    expect(isHudScalableStyleProp('width')).toBe(true)
    expect(isHudScalableStyleProp('fontSize')).toBe(true)
    expect(isHudScalableStyleProp('border')).toBe(true)
    expect(isHudScalableStyleProp('boxShadow')).toBe(true)
    // A transform in the whitelist would de-centre the crosshair.
    expect(isHudScalableStyleProp('transform')).toBe(false)
    expect(isHudScalableStyleProp('background')).toBe(false)
    expect(isHudScalableStyleProp('opacity')).toBe(false)
  })
})

describe('HUDSystem auto-scale (HUD-005)', () => {
  const originalWidth = window.innerWidth
  const originalHeight = window.innerHeight

  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    document.body.innerHTML = ''
    Object.defineProperty(window, 'innerWidth', { value: originalWidth, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: originalHeight, configurable: true })
  })

  it('keeps the design size byte-identical on a desktop viewport', () => {
    setViewport(1024, 768)
    const hud = mountHud()

    const roster = document.querySelector<HTMLElement>('#_hud_playerlist')
    expect(roster!.style.right).toBe('14px')
    expect(roster!.style.maxWidth).toBe('150px')
    expect(hud.getHudScale()).toBe(1)

    hud.unmount()
  })

  it('bakes the floor scale into the geometry on a phone viewport', () => {
    setViewport(390, 844)
    const hud = mountHud()

    expect(hud.getHudScale()).toBe(HUD_SCALE_MIN)
    const roster = document.querySelector<HTMLElement>('#_hud_playerlist')
    expect(roster!.style.right).toBe('9px')          // 14 * 0.62 = 8.68 → 9
    expect(roster!.style.maxWidth).toBe('93px')      // 150 * 0.62
    // The panel interiors scale with the panels, not around them.
    const health = document.querySelector<HTMLElement>('[data-hud="health"]')
    expect(health!.style.minWidth).toBe('104px')     // 168 * 0.62 = 104.16 → 104
    const ammo = document.querySelector<HTMLElement>('[data-hud="ammo"]')
    expect(ammo!.style.minWidth).toBe('82px')        // 132 * 0.62 = 81.84 → 82

    hud.unmount()
  })

  it('rebuilds — never duplicates — when the viewport crosses a scale step', async () => {
    setViewport(1024, 768)
    const hud = mountHud()
    hud.setRoundState(65_000, 10, 3, 2)

    setViewport(390, 844)
    window.dispatchEvent(new Event('resize'))
    await new Promise((resolve) => setTimeout(resolve, 250))

    expect(hud.getHudScale()).toBe(HUD_SCALE_MIN)
    // Exactly one roster in the document: the old root was REMOVED, not
    // orphaned underneath the new one (two rosters would draw as ghost text).
    expect(document.querySelectorAll('#_hud_playerlist')).toHaveLength(1)
    const roster = document.querySelector<HTMLElement>('#_hud_playerlist')
    expect(roster!.style.maxWidth).toBe('93px')
    // Mode state survives the rebuild: still play, still visible, timer live.
    expect(hud.getPlayerMode()).toBe('play')
    expect(hud.isVisible()).toBe(true)
    const timer = document.querySelector<HTMLElement>('#_hud_timer')
    expect(timer).not.toBeNull()
    // The XP bar from HUD-003 is rebuilt too, not lost with the old root.
    expect(document.querySelector<HTMLElement>('div[style*="translateX(-50%)"]')).not.toBeNull()

    hud.unmount()
  })

  it('ignores sub-epsilon viewport nudges', async () => {
    setViewport(1024, 768)
    const hud = mountHud()

    setViewport(1030, 774)
    window.dispatchEvent(new Event('resize'))
    await new Promise((resolve) => setTimeout(resolve, 250))

    // 774 / 720 clamps to 1 either side — no rebuild, and no state loss.
    expect(hud.getHudScale()).toBe(1)
    expect(document.querySelectorAll('#_hud_playerlist')).toHaveLength(1)

    hud.unmount()
  })

  it('removes its resize listener on unmount (disposal)', async () => {
    setViewport(1024, 768)
    const hud = mountHud()
    hud.unmount()

    setViewport(390, 844)
    expect(() => window.dispatchEvent(new Event('resize'))).not.toThrow()
    await new Promise((resolve) => setTimeout(resolve, 250))
    // Nothing rebuilt after unmount; the document holds no HUD root at all.
    expect(document.querySelector('#_hud_playerlist')).toBeNull()
  })
})
