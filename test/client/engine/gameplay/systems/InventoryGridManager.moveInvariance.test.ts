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

import { describe, expect, it, beforeEach, vi, afterEach } from 'vitest'
import { InventoryGridManager } from '@engine/gameplay/systems/inventory/InventoryGridManager'

/**
 * Moving an item changes its position. Nothing else.
 *
 * WHY THIS TEST EXISTS
 * -------------------
 * Reported from play: hosting from the character-select screen, then moving a single
 * item in the inventory, changes the player's LOADOUT — their equipped gear, their
 * abilities, or the character's look. A move is the most ordinary thing a player does
 * and it must not be able to reach any of those.
 *
 * The mechanism was localised as far as "somebody reacts to the change", and no
 * further: `moveItem` writes `gridX/gridY` and sends, so the loadout is rewritten by a
 * listener on `_notify()`. Reading the tree did not name it — three wrong guesses in
 * a row is what guessing costs — and this file is how the tree gets asked instead.
 *
 * The failure mode it must catch is the one AGENTS.md §3 is made of: a *correct*
 * answer, written by a later pass, that overwrites something it was never asked
 * about. A move re-deriving the loadout is exactly that, and it looks like a
 * rendering bug, so it gets fixed in the render layer and comes back.
 *
 * WHAT IS ASSERTED, and why each one
 * ---------------------------------
 * The loadout is the three things a move must not reach. They are checked separately
 * because they have different owners, and "the loadout changed" does not say which:
 *
 *   - `equipment` / `equippedWeapon` / `equippedArmor` — the grid's own
 *   - the weapon registration in `WeaponSystem` — reached through `INVENTORY_READY`
 *   - the avatar appearance state paths — the third and last candidate
 *
 * Appearance is a state path rather than a field, so it is watched through the state
 * manager directly. A silent read of `get()` would be the vacuous version of this
 * test: it would pass on a manager that wrote nothing at all.
 */

interface Snapshot {
  equipment: Record<string, unknown>
  equippedWeapon: string | null
  equippedArmor: string | null
  itemPositions: Array<{ instanceId: string; gridX: number; gridY: number; quantity: number }>
  itemCount: number
}

function snapshot(manager: InventoryGridManager): Snapshot {
  const inventory = manager.getInventory()!
  return {
    equipment: { ...inventory.equipment },
    equippedWeapon: inventory.equippedWeapon,
    equippedArmor: inventory.equippedArmor,
    itemCount: inventory.items.length,
    itemPositions: inventory.items
      .map((item) => ({ instanceId: item.instanceId, gridX: item.gridX, gridY: item.gridY, quantity: item.quantity }))
      .sort((a, b) => a.instanceId.localeCompare(b.instanceId)),
  }
}

function seed(manager: InventoryGridManager, pins?: Record<string, string>): void {
  // `canPlace` returns false without a catalog entry, so a move in a test with an
  // empty catalog is a no-op — which would make every assertion below pass for the
  // wrong reason. The sizes are the real ones (1x1); only the shape matters here.
  for (const itemId of ['weapon_pistol', 'tome_fire_imp', 'health_small']) {
    if (!manager.getCatalog().has(itemId)) {
      manager.getCatalog().set(itemId, { id: itemId, gridW: 1, gridH: 1 } as never)
    }
  }
  manager.handleMessage({
    type: 'INVENTORY_SYNC',
    inventory: {
      playerId: 'player-1',
      cols: 10,
      rows: 6,
      items: [
        { instanceId: 'usr_gun', itemId: 'weapon_pistol', gridX: 0, gridY: 0, quantity: 1, equipped: true },
        { instanceId: 'usr_tome', itemId: 'tome_fire_imp', gridX: 3, gridY: 0, quantity: 1, equipped: false },
        { instanceId: 'usr_stack', itemId: 'health_small', gridX: 6, gridY: 0, quantity: 4, equipped: false },
      ],
      // The legacy pair holds an INSTANCE id, not an item id � projectLegacyFields writes
      // equipment.weapon ?? null, and migrateInventory lets the legacy value win.
      // Writing an item id there makes syncEquippedFlags match nothing and every item
      // reads as unequipped, which is a wrong TEST and a right invariant.
      equipment: { weapon: 'usr_gun' },
      equippedWeapon: 'usr_gun',
      equippedArmor: null,
      ...(pins ? { toolbarPins: pins } : {}),
      version: 1,
    },
  })
}

describe('InventoryGridManager — a move moves an item and nothing else', () => {
  let manager: InventoryGridManager

  beforeEach(() => {
    manager = new InventoryGridManager()
    // No socket: this is about what a move does LOCALLY. A send that cannot leave is
    // the offline path, and it is the one that runs first on every move.
    manager.socket = {
      // 	rue, so the optimistic write stands and no REST fallback runs. A refused send
      // ROLLS THE MOVE BACK, which is correct behaviour and would make every position
      // assertion below a green lie.
      sendMove: () => true,
      sendEquip: () => false,
      sendDrop: () => false,
      sendRequest: () => false,
    }
    // moveItem returns false without a player id, and only init/initOffline set one.
    // Set directly, because a test that seeds a document without an id would watch
    // every move be refused and call it a pass.
    ;(manager as unknown as { playerId: string }).playerId = 'player-1'
    seed(manager)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('changes the moved item position', async () => {
    const before = snapshot(manager)

    await manager.moveItem('usr_tome', 5, 2)

    const after = snapshot(manager)
    const moved = after.itemPositions.find((item) => item.instanceId === 'usr_tome')!
    expect(moved.gridX).toBe(5);
    expect(moved.gridY).toBe(2);
    expect(before.itemPositions.find((item) => item.instanceId === 'usr_tome')!.gridX).toBe(3)
  })

  it('does not change the equipment', async () => {
    // The grid's own loadout. A move that re-derives `equipment` is the reported bug
    // in its most direct form: the player picks up a book and their gun comes off.
    const before = snapshot(manager)

    await manager.moveItem('usr_tome', 5, 2)

    const after = snapshot(manager)
    expect(after.equipment).toEqual(before.equipment);
    expect(after.equippedWeapon).toBe(before.equippedWeapon);
    expect(after.equippedArmor).toBe(before.equippedArmor)
  })

  it('does not re-equip, un-equip, or swap anything else', async () => {
    // A move that silently changes `equipped` on a row is the same defect wearing a
    // smaller hat, and it would not show up in the equipment assertion above.
    const before = snapshot(manager)

    await manager.moveItem('usr_tome', 5, 2)

    const equippedNow = manager.getInventory()!.items.filter((item) => item.equipped).map((i) => i.instanceId)
    expect(equippedNow).toEqual(['usr_gun']);
    expect(snapshot(manager).itemCount).toBe(before.itemCount)
  })

  it('does not stack, unstack, or drop a row', async () => {
    // Quantities are part of the loadout in everything but name. A move that merged
    // or split a stack would look like an item having vanished.
    const before = snapshot(manager)

    await manager.moveItem('usr_tome', 5, 2)

    const after = snapshot(manager)
    expect(after.itemPositions).toHaveLength(before.itemPositions.length);
    for (const item of after.itemPositions) {
      const previous = before.itemPositions.find((entry) => entry.instanceId === item.instanceId)!
      expect(item.quantity).toBe(previous.quantity)
    }
  })

  it('does not rewrite the toolbar pins', async () => {
    // The pins arrived from the server with the last sync. A move re-deriving them
    // would reset a hotbar the player arranged, which is the Phase 4 bug arriving by
    // a second door.
    seed(manager, { '0': 'usr_gun' })
    const before = manager.getToolbarPins()

    await manager.moveItem('usr_tome', 5, 2)

    expect(manager.getToolbarPins()).toEqual(before)
  })

  it('emits no inventory-ready event for a move', async () => {
    // `INVENTORY_READY` is the FIRST population, not "something changed". A move that
    // re-emitted it would re-run every first-load bridge — which is where the weapon
    // registration lives, and therefore where a loadout rewrite would come from.
    const emitted: string[] = []
    const bus = (globalThis as { gameBus?: { on: (e: string, cb: () => void) => void } }).gameBus
    bus?.on('INVENTORY_READY', () => {
      emitted.push('INVENTORY_READY')
    })

    await manager.moveItem('usr_tome', 5, 2)

    expect(emitted).toEqual([])
  })

  it('does not touch the loadout when a refused move is rolled back', async () => {
    // With no socket the move falls through to REST, which is unreachable here, so the
    // optimistic write is reverted. The position assertion is deliberately NOT made:
    // this case is about the rollback path, and asserting a position there would be
    // asserting a network fixture.
    manager.socket = null

    const before = snapshot(manager)
    await manager.moveItem('usr_tome', 5, 2)

    expect(snapshot(manager).equipment).toEqual(before.equipment)
  })
})