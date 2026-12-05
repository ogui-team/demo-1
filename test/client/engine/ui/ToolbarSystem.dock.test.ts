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

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { ToolbarSystem } from '@engine/gameplay/systems/inventory/ToolbarSystem'
import { InventoryGridManager } from '@engine/gameplay/systems/inventory/InventoryGridManager'

/**
 * Docking the live hotbar into the inventory panel.
 *
 * The panel does not build a toolbar — it borrows the one the game already
 * renders over the HUD, so that there is exactly one source of truth for the
 * loadout. That makes the move a piece of state with real failure modes, none of
 * which throw: a bar left on `position: fixed` while its element sits inside the
 * panel draws over the bottom of the SCREEN, and a bar built before the dock was
 * requested mounts to `body` and stays there.
 */
describe('ToolbarSystem per-frame path', () => {
  let manager: InventoryGridManager
  let toolbar: ToolbarSystem

  const bar = () => document.getElementById('ogui-toolbar') as HTMLElement | null
  const fill = (i: number) => document.querySelectorAll<HTMLDivElement>('.toolbar-cooldown-fill')[i]
  const track = (i: number) => document.querySelectorAll<HTMLElement>('.toolbar-cooldown-bar')[i]

  /**
   * Put a weapon in slot 0.
   *
   * The meter is scoped to weapons: `_writeCooldown` hides it when the active
   * slot holds a tool or nothing at all, because a torch has no ability
   * cooldown. These cases were written against an empty bar and passed until
   * that gate landed; the fixture has held a weapon ever since the gate is the
   * thing being measured, not an empty slot.
   */
  const armWeapon = () => {
    const state = toolbar as unknown as {
      slots: Array<{ index: number; instanceId: string | null; itemId: string | null }>
    }
    state.slots[0].itemId = 'weapon_pistol'
    state.slots[0].instanceId = 's_pistol'
  }

  beforeEach(() => {
    document.body.innerHTML = ''
    manager = new InventoryGridManager()
    toolbar = new ToolbarSystem(manager)
    armWeapon()
  })

  afterEach(() => {
    toolbar.destroy()
    document.body.innerHTML = ''
  })

  it('moves the cooldown meters from a clock, which no event carries', () => {
    // The bug: the fraction comes from the ability system and changes on time
    // alone, so an event-driven repaint could never animate it. `update` is what
    // the engine tick calls.
    toolbar.enable()
    let fraction = 0.75
    toolbar.setCooldownProvider(() => fraction)

    toolbar.update(0.016)
    expect(fill(0).style.width).toBe('75%')
    expect(track(0).style.opacity).toBe('1')

    fraction = 0.25
    toolbar.update(0.016)
    expect(fill(0).style.width).toBe('25%')

    fraction = 0
    toolbar.update(0.016)
    expect(fill(0).style.width).toBe('0%')
    expect(track(0).style.opacity).toBe('0')
  })

  it('leaves the rest of the cell alone', () => {
    // The reason the per-frame path is separate rather than a full repaint: the
    // border, box-shadow and 2px lift only change on events, and rewriting them
    // sixty times a second invalidates paint for values that never differ.
    toolbar.enable()
    const cell = document.querySelector<HTMLElement>('.ogui-hotbar-cell')!
    const before = {
      border: cell.style.border,
      boxShadow: cell.style.boxShadow,
      transform: cell.style.transform,
    }

    toolbar.setCooldownProvider(() => 0.5)
    toolbar.update(0.016)

    expect(cell.style.border).toBe(before.border)
    expect(cell.style.boxShadow).toBe(before.boxShadow)
    expect(cell.style.transform).toBe(before.transform)
    expect(fill(0).style.width).toBe('50%')
  })

  it('writes nothing at all when the fraction has not moved', () => {
    // An idle hotbar is the common case, and 60 Hz of identical style
    // assignments still has to be compared and style-recalculated by the
    // browser. The memo is what makes the tick free.
    toolbar.enable()
    toolbar.setCooldownProvider(() => 0.4)

    toolbar.update(0.016)
    const written = fill(0).style.width
    fill(0).style.width = ''

    // COUNT THE WRITES instead of spying on a setter.
    //
    // `vi.spyOn(el.style, 'width', 'set')` cannot work here: happy-dom's
    // `style` is a Proxy whose `defineProperty` trap returns falsish, so the
    // spy cannot be installed and the test failed with "'defineProperty' on
    // proxy: trap returned falsish for property 'width'" - a broken MOCK,
    // reported as a broken feature.
    //
    // The seam that does work is the ELEMENT, because the toolbar writes
    // `fill.style.width` - it reads `.style` at write time. Shadowing the
    // element's own `style` with a counting proxy intercepts exactly those
    // writes and nothing else, and it counts WRITES rather than checking
    // whether one particular setter was called.
    const element = fill(0)
    const realStyle = element.style
    let writes = 0
    const countingStyle = new Proxy(realStyle, {
      set(target, property, value) {
        writes += 1
        return Reflect.set(target, property, value)
      },
    })
    Object.defineProperty(element, 'style', {
      configurable: true,
      get: () => countingStyle,
    })

    toolbar.update(0.016)
    toolbar.update(0.016)

    expect(writes, 'the per-frame path wrote the meter again').toBe(0)
    expect(fill(0).style.width).toBe('')
    expect(written).toBe('40%')
  })

  it('does nothing without a cooldown provider', () => {
    toolbar.enable()
    toolbar.setCooldownProvider(null as never)
    const cell = document.querySelector<HTMLElement>('.ogui-hotbar-cell')!
    const before = cell.getAttribute('style')

    toolbar.update(0.016)

    expect(cell.getAttribute('style')).toBe(before)
  })

  it('resets the memo when the DOM is torn down and rebuilt', () => {
    // Otherwise the next build's meters compare against numbers from bars that
    // no longer exist and skip their first real write — a cooldown that does not
    // appear until it moves again.
    toolbar.enable()
    toolbar.setCooldownProvider(() => 0.6)
    toolbar.update(0.016)
    expect(fill(0).style.width).toBe('60%')

    toolbar.disable()
    toolbar.enable()
    // `disable()` is the teardown and empties every slot, so the rebuilt bar
    // starts weaponless — the gate would hide the meter this case is about.
    armWeapon()

    toolbar.setCooldownProvider(() => 0.3)
    toolbar.update(0.016)
    expect(bar()).not.toBeNull()
    expect(fill(0).style.width).toBe('30%')
  })

  it('clamps a provider that reports out of range', () => {
    toolbar.enable()
    toolbar.setCooldownProvider(() => 1.8)
    toolbar.update(0.016)
    expect(fill(0).style.width).toBe('100%')

    toolbar.setCooldownProvider(() => -0.4)
    toolbar.update(0.016)
    expect(fill(0).style.width).toBe('0%')
  })
})

describe('ToolbarSystem dock', () => {
  let manager: InventoryGridManager
  let toolbar: ToolbarSystem

  const bar = () => document.getElementById('ogui-toolbar') as HTMLElement | null
  const firstCell = () => document.querySelector('.ogui-hotbar-cell') as HTMLElement | null

  beforeEach(() => {
    document.body.innerHTML = ''
    manager = new InventoryGridManager()
    toolbar = new ToolbarSystem(manager)
  })

  afterEach(() => {
    toolbar.destroy()
    toolbar = null as unknown as ToolbarSystem
    manager = null as unknown as InventoryGridManager
    document.body.innerHTML = ''
  })

  it('floats over the HUD by default', () => {
    toolbar.enable()
    const el = bar()
    expect(el).not.toBeNull()
    expect(el!.parentElement).toBe(document.body)
    expect(el!.style.position).toBe('fixed')
    expect(el!.style.bottom).toBe('26px')
    expect(el!.style.transform).toBe('translateX(-50%)')
    expect(toolbar.isDocked()).toBe(false)
  })

  it('moves into the dock and hands placement to the host layout', () => {
    const dock = document.createElement('div')
    dock.id = 'inv-toolbar-dock'
    document.body.appendChild(dock)

    toolbar.enable()
    toolbar.setDockHost(dock)

    const el = bar()
    expect(el!.parentElement).toBe(dock)
    // The whole point: `fixed` resolves against the viewport, and no ancestor of
    // the inventory panel establishes a containing block, so a docked bar left
    // on it hovers over the bottom of the screen while claiming to be in the
    // panel.
    expect(el!.style.position).toBe('static')
    expect(el!.style.bottom).toBe('auto')
    expect(el!.style.left).toBe('auto')
    expect(el!.style.transform).toBe('none')
    expect(el!.style.zIndex).toBe('auto')
    expect(toolbar.isDocked()).toBe(true)
  })

  it('restores the floating placement on undock', () => {
    toolbar.enable()
    toolbar.setDockHost(document.createElement('div'))
    toolbar.setDockHost(null)

    const el = bar()
    expect(el!.parentElement).toBe(document.body)
    expect(el!.style.position).toBe('fixed')
    expect(el!.style.bottom).toBe('26px')
    expect(el!.style.left).toBe('50%')
    expect(el!.style.transform).toBe('translateX(-50%)')
    expect(toolbar.isDocked()).toBe(false)
  })

  it('builds straight into a dock requested before enable', () => {
    // The panel docks before `ensureGameplayUiActive()` has necessarily created
    // the toolbar, so the host has to be remembered rather than applied to a
    // container that does not exist yet. Without this the bar mounts to body,
    // appears over the HUD for a frame, and — if `setDockHost` was only ever
    // called once — never moves.
    const dock = document.createElement('div')
    dock.id = 'inv-toolbar-dock'
    document.body.appendChild(dock)

    toolbar.setDockHost(dock)
    toolbar.enable()

    expect(bar()!.parentElement).toBe(dock)
    expect(bar()!.style.position).toBe('static')
  })

  it('does not re-append when the host has not changed', () => {
    toolbar.enable()
    const dock = document.createElement('div')
    document.body.appendChild(dock)
    toolbar.setDockHost(dock)
    const el = bar()

    // A re-append resets scroll and can drop a pointer capture mid-drag.
    const spy = vi.spyOn(dock, 'appendChild')
    toolbar.setDockHost(dock)
    expect(spy).not.toHaveBeenCalled()
    expect(bar()).toBe(el)
  })

  it('keeps hit-testing its cells after docking', () => {
    // `getSlotIndexAtPoint` is a viewport-rectangle test, so re-parenting should
    // be invisible to it — but that is the assumption the drag-and-drop from the
    // bag onto a hotbar slot rests on, so it is asserted rather than trusted.
    const dock = document.createElement('div')
    document.body.appendChild(dock)
    toolbar.enable()
    toolbar.setDockHost(dock)

    const cell = firstCell()!
    cell.getBoundingClientRect = () =>
      ({ left: 10, top: 20, right: 62, bottom: 72, width: 52, height: 52 }) as DOMRect

    expect(toolbar.getSlotIndexAtPoint(30, 40)).toBe(0)
    expect(toolbar.getSlotIndexAtPoint(500, 500)).toBeNull()
  })
})