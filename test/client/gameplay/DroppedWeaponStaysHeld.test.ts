import { describe, expect, it, vi } from 'vitest'
import { WeaponSystem } from '@engine/2-systems/gameplay/systems/combat/WeaponSystem'
import { InventoryGridManager } from '@engine/gameplay/systems/inventory/InventoryGridManager'

/**
 * DROPPING THE LAST WEAPON LEFT IT IN THE PLAYER'S HAND
 * ═══════════════════════════════════════════════════
 *
 * `WeaponSystem` owns `equippedInstanceId`. Nothing on any path cleared it when
 * an item left the bag, so after dropping the pistol the combat layer still held
 * it — the view model stayed on screen AND the player could still fire it.
 *
 * Two independent defects had to be fixed, and fixing either alone leaves the
 * other intact:
 *
 *   1. `InventoryGridManager.dropItem` spliced the item out and called
 *      `_notify()`. `_notify` reaches the toolbar, which rebuilt its slots and
 *      cleared the active one — but `ToolbarSystem._activateSlot` REFUSES an
 *      empty slot (it warns "Cannot select empty slot" and returns), so
 *      `activeSlotCallbacks` never fired and the combat layer was never told.
 *   2. `WeaponPresentationSystem.resolveHeldModelKey` fell through to
 *      `weaponSystem.getEquipped()` whenever the toolbar's active slot was
 *      empty, because it could not tell "no toolbar" from "empty slot" — and the
 *      stale store answered.
 *
 * `WeaponSystem.removeWeapon` already existed for exactly this, and already
 * handled the awkward part (a surviving weapon is re-equipped through
 * `equipInstance`, so the HUD, the view model and the network all agree). It had
 * ZERO call sites — a correct function, never reached.
 *
 * The event it is now bound to is `onDropCommitted`, not `onChange`: `dropItem`
 * removes optimistically and RESTORES the previous inventory if the server
 * refuses, calling `_notify()` on the way out. A consumer acting on `onChange`
 * would unequip a weapon on a drop that was rejected, and the revert cannot put
 * it back because the consumer already acted destructively.
 */

const stubs = () => ({
  physics: {
    applyForce: () => {}, raycast: () => null, addBody: () => {}, removeBody: () => {},
    getBody: () => null, setPosition: () => {}, getPosition: () => ({ x: 0, y: 0, z: 0 }),
    sweep: () => null, teleport: () => {},
  } as never,
  health: { applyDamage: () => {}, getHealth: () => 100, isAlive: () => true } as never,
})

const newWeaponSystem = () => {
  const s = stubs()
  const weapons = new WeaponSystem(s.physics, s.health)
  // Explicit, because `registerPresets` is not called by the constructor — the
  // boot path calls it. Without it `registerInstance` returns false for every id
  // and the assertions below would be measuring an empty definition table.
  weapons.registerPresets()
  return weapons
}

describe('WeaponSystem — removeWeapon is reachable and clears the held weapon', () => {
  it('clears the held weapon when the last one is removed', () => {
    // The exact reported case: a pistol is the only thing in the loadout.
    const weapons = newWeaponSystem()
    weapons.ensurePlayer('p1')
    expect(weapons.registerInstance('p1', 'inst_pistol', 'pistol')).toBe(true)
    expect(weapons.equipInstance('p1', 'inst_pistol', true, true)).toBe(true)
    expect(weapons.getEquippedInstance('p1')).toBe('inst_pistol')

    weapons.removeWeapon('p1', 'inst_pistol')

    expect(weapons.getEquippedInstance('p1')).toBeUndefined()
    expect(weapons.getEquipped('p1')).toBeUndefined()
  })

  it('re-equips a survivor rather than dropping to empty hands', () => {
    // The reason `removeWeapon` routes through `equipInstance` instead of writing
    // `equippedInstanceId = null`: the replacement really is held now, so it owes
    // the player an equip animation and a network sync. A bare field write left
    // the view model on the deleted weapon while the HUD showed the new one.
    const weapons = newWeaponSystem()
    weapons.ensurePlayer('p1')
    weapons.registerInstance('p1', 'inst_pistol', 'pistol')
    weapons.registerInstance('p1', 'inst_rifle', 'rifle')
    weapons.equipInstance('p1', 'inst_pistol', true, true)

    weapons.removeWeapon('p1', 'inst_pistol')

    expect(weapons.getEquippedInstance('p1')).toBe('inst_rifle')
  })

  it('ignores a removal for an instance it does not own', () => {
    // The negative case that must stay clean: the drop subscriber calls this for
    // EVERY committed drop, including gold coins, so a no-op is load-bearing.
    const weapons = newWeaponSystem()
    weapons.ensurePlayer('p1')
    weapons.registerInstance('p1', 'inst_pistol', 'pistol')
    weapons.equipInstance('p1', 'inst_pistol', true, true)

    weapons.removeWeapon('p1', 'inst_gold')

    expect(weapons.getEquippedInstance('p1')).toBe('inst_pistol')
  })
})

describe('InventoryGridManager — onDropCommitted fires only for drops that stuck', () => {
  /** The private helpers `dropItem` reaches for when it commits locally. */
  type LocalDropInternals = {
    offlineMode: boolean
    resolveDropPosition(instanceId: string): { x: number; y: number; z: number }
    spawnLocalDropEntity(itemId: string, position: unknown): void
    _notifyDropCommitted(instanceId: string): void
  }

  /**
   * A grid manager wired for a player, with `fetch` stubbed so each branch of
   * `dropItem` can be reached deliberately.
   *
   * `mode` names the SERVER'S ANSWER, because that is the variable under test:
   *   'confirm' — 200, agreeing (echoes the manager's own post-drop inventory)
   *   'reject'  — 500, refusing (the optimistic removal is rolled back)
   *
   * Online/offline is a SEPARATE call, made after seeding, and it has to be:
   * both `init()` and `addItemLocal()` flip `offlineMode` to true when their own
   * fetches fail, and under test they do. Setting it inside this factory would
   * be silently undone by the seeding call that follows, and
   * "does not announce a rejected drop" would quietly end up asserting against
   * the offline-ACCEPT path — which does announce. A test that cannot fail is
   * worse than no test.
   */
  function makeGrid(opts: { mode: 'confirm' | 'reject' }) {
    const manager = new InventoryGridManager()
    manager.init('p1')

    const internals = manager as unknown as LocalDropInternals
    internals.resolveDropPosition = vi.fn(() => ({ x: 0, y: 0, z: 0 }))
    internals.spawnLocalDropEntity = vi.fn()

    const committed: string[] = []
    manager.onDropCommitted((id) => { committed.push(id) })

    const previousFetch = (globalThis as { fetch?: unknown }).fetch
    ;(globalThis as { fetch?: unknown }).fetch = vi.fn(async () => {
      if (opts.mode === 'reject') return { ok: false, status: 500, json: async () => ({}) }
      // Echo the manager's own inventory back as the server's answer.
      //
      // `dropItem` splices the item out BEFORE it asks, so by the time this runs
      // the inventory is already the post-drop one — returning it verbatim models
      // a server that agreed. A fixed empty inventory instead would replace the
      // whole grid on the first drop and make every later `dropItem` a no-op,
      // which reads as "the second drop was never announced" rather than as a
      // broken harness.
      return { ok: true, json: async () => ({ inventory: manager.getInventory() }) }
    })

    return {
      manager,
      committed,
      /** Call AFTER seeding. See the note above. */
      goOnline: () => { internals.offlineMode = false },
      goOffline: () => { internals.offlineMode = true },
      restore: () => { (globalThis as { fetch?: unknown }).fetch = previousFetch },
    }
  }

  /** Give the player one pistol, then hand back its instance id. */
  function seedPistol(manager: InventoryGridManager): string {
    manager.addItemLocal('weapon_pistol', 1)
    const item = manager.getInventory()?.items.find((i) => i.itemId === 'weapon_pistol')
    if (!item) throw new Error('seed failed: no pistol in the grid')
    return item.instanceId
  }

  it('announces a drop the server confirms', async () => {
    const g = makeGrid({ mode: 'confirm' })
    const instanceId = seedPistol(g.manager)
    g.goOnline()

    const accepted = await g.manager.dropItem(instanceId)

    expect(accepted).toBe(true)
    // This is the signal the weapon layer consumes to let go of the weapon.
    expect(g.committed).toEqual([instanceId])
    g.restore()
  })

  it('does NOT announce a drop the server rejects', async () => {
    // THE REASON THIS EVENT EXISTS INSTEAD OF `onChange`. The item goes back in
    // the bag; a consumer that already unequipped on the optimistic removal has
    // nothing to restore from, because the weapon state was destroyed, not marked.
    const g = makeGrid({ mode: 'reject' })
    const instanceId = seedPistol(g.manager)
    g.goOnline()

    const accepted = await g.manager.dropItem(instanceId)

    expect(accepted).toBe(false)
    expect(g.committed).toEqual([])
    // And the item is genuinely back, which is what makes the silence correct.
    expect(g.manager.getInventory()?.items.some((i) => i.instanceId === instanceId)).toBe(true)
    g.restore()
  })

  it('announces an offline drop the client accepts for itself', async () => {
    // Offline mode accepts the removal and spawns the ground entity locally, so
    // the drop DID happen and the combat layer must hear about it. This is the
    // case a naive "did fetch succeed?" check would get backwards.
    const g = makeGrid({ mode: 'reject' })
    const instanceId = seedPistol(g.manager)
    g.goOffline()

    const accepted = await g.manager.dropItem(instanceId)

    expect(accepted).toBe(true)
    expect(g.committed).toEqual([instanceId])
    g.restore()
  })

  it('keeps firing for every committed drop, not just the first', async () => {
    const g = makeGrid({ mode: 'confirm' })
    g.manager.addItemLocal('weapon_pistol', 1)
    g.manager.addItemLocal('health_small', 1)
    const ids = (g.manager.getInventory()?.items ?? []).map((i) => i.instanceId)
    expect(ids.length).toBe(2)
    g.goOnline()

    await g.manager.dropItem(ids[0])
    await g.manager.dropItem(ids[1])

    expect(g.committed).toEqual(ids)
    g.restore()
  })

  it('stops notifying after unsubscribe', () => {
    const manager = new InventoryGridManager()
    manager.init('p1')
    const internals = manager as unknown as LocalDropInternals
    const heard: string[] = []
    const off = manager.onDropCommitted((id) => { heard.push(id) })
    off()

    internals._notifyDropCommitted('inst_x')

    expect(heard).toEqual([])
  })

  it('survives a subscriber that throws', () => {
    const manager = new InventoryGridManager()
    manager.init('p1')
    const internals = manager as unknown as LocalDropInternals
    const heard: string[] = []
    manager.onDropCommitted(() => { throw new Error('subscriber exploded') })
    manager.onDropCommitted((id) => { heard.push(id) })

    expect(() => internals._notifyDropCommitted('inst_x')).not.toThrow()
    // A listener that throws must not stop the next one from hearing the drop, or
    // the weapon stays in hand for a reason nobody can see.
    expect(heard).toEqual(['inst_x'])
  })
})
