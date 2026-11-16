// @vitest-environment happy-dom
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { HUDSystem } from '@engine/2-systems/gameplay/systems/HUDSystem'
import { StateManager } from '@engine/4-runtime/runtime/foundation/state/StateManager'

/**
 * The reticle as an instrument, and the gap it is HANDED.
 *
 * The gap is read back out of the DOM rather than through a getter alone: the
 * getter can be right while the element nobody looks at is left where it was,
 * which is the same "wired is not rendered" gap the rest of the HUD has hit.
 */

function ticks(hud: HUDSystem): { top: HTMLElement; bottom: HTMLElement; left: HTMLElement; right: HTMLElement } {
  const root = document.querySelector<HTMLElement>('#_hud_crosshair')
  expect(root).not.toBeNull()
  const [top, bottom, left, right] = Array.from(root!.children) as HTMLElement[]
  expect(top).toBeDefined()
  expect(bottom).toBeDefined()
  expect(left).toBeDefined()
  expect(right).toBeDefined()
  return { top, bottom, left, right }
}

function offsetOf(el: HTMLElement, prop: 'top' | 'bottom' | 'left' | 'right'): number {
  return parseFloat(el.style[prop] || '0')
}

describe('HUDSystem crosshair spread', () => {
  let hud: HUDSystem

  beforeEach(() => {
    document.body.innerHTML = ''
    const stateManager = new StateManager()
    hud = new HUDSystem({ stateManager })
    hud.mount()
    stateManager.set('ui.hud.mode', 'play')
    stateManager.set('hud.visible', true)
    hud.show()
  })

  afterEach(() => {
    hud?.unmount()
  })

  it('draws the original fixed gap at rest', () => {
    hud.update(0.016)

    expect(hud.getCrosshairSpreadPx()).toBeCloseTo(4, 5)
    // offset = 11 (half the 22 px box) - gap - 7 (tick length)
    expect(offsetOf(ticks(hud).top, 'top')).toBeCloseTo(0, 5)
  })

  it('writes a pushed gap onto the ticks, outward', () => {
    hud.setCrosshairGapPx(12)
    hud.update(0.016)

    expect(offsetOf(ticks(hud).top, 'top')).toBeCloseTo(-8, 5)
    expect(offsetOf(ticks(hud).bottom, 'bottom')).toBeCloseTo(-8, 5)
    expect(offsetOf(ticks(hud).left, 'left')).toBeCloseTo(-8, 5)
    expect(offsetOf(ticks(hud).right, 'right')).toBeCloseTo(-8, 5)
  })

  it('writes a tightened gap inward', () => {
    hud.setCrosshairGapPx(2)
    hud.update(0.016)

    expect(offsetOf(ticks(hud).top, 'top')).toBeCloseTo(2, 5)
    expect(hud.getCrosshairSpreadPx()).toBeCloseTo(2, 5)
  })

  it('clamps a broken (negative) gap to zero rather than inverting the ticks', () => {
    hud.setCrosshairGapPx(-5)
    hud.update(0.016)

    expect(hud.getCrosshairSpreadPx()).toBe(0)
  })

  it('keeps the last gap when no update has run yet', () => {
    hud.setCrosshairGapPx(9)
    expect(hud.getCrosshairSpreadPx()).toBe(9)
  })
})