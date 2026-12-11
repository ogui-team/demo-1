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
 * M4 — toolbar cooldown per slot (decouple).
 *
 * One provider is shared by every slot, but it receives the slot and may return
 * a different fraction per slot. Two slots must be able to sit at different
 * cooldown fractions at the same time, and a slot that is not on cooldown stays
 * at 0 while its neighbour drains.
 */

function makeManager() {
  const manager = new InventoryGridManager()
  return manager
}

describe('M4 — toolbar per-slot cooldown', () => {
  let manager: InventoryGridManager
  let toolbar: ToolbarSystem

  const fills = () => document.querySelectorAll<HTMLDivElement>('.toolbar-cooldown-fill')
  const bars = () => document.querySelectorAll<HTMLElement>('.toolbar-cooldown-bar')

  beforeEach(() => {
    document.body.innerHTML = ''
    manager = makeManager()
    toolbar = new ToolbarSystem(manager)
    toolbar.enable()
    // Seed slots directly so _renderCells has items to draw without the atlas.
    const slots = toolbar as unknown as { slots: Array<{ index: number; instanceId: string | null; itemId: string | null }> }
    slots.slots[0].itemId = 'weapon_pistol'
    slots.slots[0].instanceId = 's_pistol'
    slots.slots[1].itemId = 'weapon_sniper_rifle'
    slots.slots[1].instanceId = 's_rifle'
    vi.spyOn(toolbar as unknown as { _renderCells: () => void }, '_renderCells').mockImplementation(() => {})
  })

  afterEach(() => {
    toolbar.destroy()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  it('draws different fractions for two slots at the same time', () => {
    toolbar.setCooldownProvider((slot) => (slot.itemId === 'weapon_pistol' ? 0.7 : 0.2))
    toolbar.update(0.016)

    expect(fills()[0].style.width).toBe('70%')
    expect(bars()[0].style.opacity).toBe('1')
    expect(fills()[1].style.width).toBe('20%')
    expect(bars()[1].style.opacity).toBe('1')
  })

  it('leaves a slot at 0 while its neighbour is on cooldown', () => {
    toolbar.setCooldownProvider((slot) => (slot.itemId === 'weapon_pistol' ? 0.6 : 0))
    toolbar.update(0.016)

    expect(fills()[0].style.width).toBe('60%')
    expect(fills()[1].style.width).toBe('0%')
    expect(bars()[1].style.opacity).toBe('0')
  })

  it('updates each slot independently on the next frame', () => {
    toolbar.setCooldownProvider((slot) => (slot.itemId === 'weapon_pistol' ? 0.9 : 0.1))
    toolbar.update(0.016)

    toolbar.setCooldownProvider((slot) => (slot.itemId === 'weapon_pistol' ? 0 : 0.4))
    toolbar.update(0.016)

    expect(fills()[0].style.width).toBe('0%')
    expect(bars()[0].style.opacity).toBe('0')
    expect(fills()[1].style.width).toBe('40%')
    expect(bars()[1].style.opacity).toBe('1')
  })

  it('hides the meter when the active slot holds a tool instead of a weapon', () => {
    // The gate that the per-frame suite's fixture depends on: a torch or a
    // physgun has no ability cooldown, so a provider that returns a fraction
    // for it must still draw nothing. Removing the gate makes this case fail
    // with 70%, which is what an armed-looking torch bar would show.
    const state = toolbar as unknown as { slots: Array<{ itemId: string | null; instanceId: string | null }> }
    state.slots[0].itemId = 'torch'
    state.slots[0].instanceId = 's_torch'

    toolbar.setCooldownProvider(() => 0.7)
    toolbar.update(0.016)

    expect(fills()[0].style.width).toBe('0%')
    expect(bars()[0].style.opacity).toBe('0')
  })

  it('activates the physgun only for physgun_tool, not for a torch or a tome', () => {
    // Selecting a torch or the Tome of Poison Seed put the PHYSGUN hint bar
    // on screen: `isToolItemId` meant "any misc item" (the torch fallback
    // type is literally 'misc'), and every tool activation fired
    // physGunActivate. Tool activation belongs to physgun_tool alone.
    const activate = vi.fn()
    const deactivate = vi.fn()
    toolbar.setPhysGunCallbacks(activate, deactivate)

    const state = toolbar as unknown as {
      slots: Array<{ itemId: string | null; instanceId: string | null }>
      activeIndex: number
      _activateSlot: (index: number) => void
    }
    state.slots[0].itemId = 'torch'
    state.slots[0].instanceId = 's_torch'
    state.slots[1].itemId = 'tome_poison_seed'
    state.slots[1].instanceId = 's_tome'
    state.slots[2].itemId = 'physgun_tool'
    state.slots[2].instanceId = 's_physgun'

    state.activeIndex = -1
    state._activateSlot(0)
    expect(activate).not.toHaveBeenCalled()

    state.activeIndex = -1
    state._activateSlot(1)
    expect(activate).not.toHaveBeenCalled()

    state.activeIndex = -1
    state._activateSlot(2)
    expect(activate).toHaveBeenCalledTimes(1)

    state.activeIndex = -1
    state._activateSlot(0)
    expect(deactivate).toHaveBeenCalledTimes(1)
  })

  it('releases the physgun when an inventory sync rebuilds the active slot without it', () => {
    // Regression: `_syncFromInventory` rebuilds every slot from the inventory.
    // Dropping the held physgun put a pistol in the active index, but nothing
    // re-derived the tool state — `activeToolItemId` stayed `physgun_tool`
    // while a weapon showed, LMB grabbed instead of firing, and the
    // post-rebuild `activeMissing` check could never fire because it read the
    // ALREADY-REBUILT slot. `_activateSlot` cannot repair a same-index change
    // (it early-returns), so the sync itself must re-derive tool state.
    const activate = vi.fn()
    const deactivate = vi.fn()
    toolbar.setPhysGunCallbacks(activate, deactivate)

    const state = toolbar as unknown as {
      slots: Array<{ itemId: string | null; instanceId: string | null }>
      activeIndex: number
      activeToolItemId: string | null
      _activateSlot: (index: number) => void
      _syncFromInventory: (inv: unknown) => void
    }
    state.slots[0].itemId = 'physgun_tool'
    state.slots[0].instanceId = 's_physgun'
    state.activeIndex = -1
    state._activateSlot(0)
    expect(activate).toHaveBeenCalledTimes(1)
    vi.clearAllMocks()

    state._syncFromInventory({
      items: [{ instanceId: 's_pistol', itemId: 'weapon_pistol' }],
      equippedWeapon: 's_pistol',
      toolbarPins: {},
    })

    expect(deactivate).toHaveBeenCalledTimes(1)
    expect(state.activeToolItemId).toBeNull()
    expect(state.slots[0].itemId).toBe('weapon_pistol')
  })
})
