import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest'
import { InventoryGridManager } from '@engine/gameplay/systems/inventory/InventoryGridManager'

/**
 * INV-002 — "Use" consumes one of a consumable stack.
 *
 * The menu had Equip and Drop, and a medkit was offered exactly those two. So the
 * one action the player opens a slot menu for was the one action it did not have.
 *
 * What this pins is the manager's half: the grid emits `INVENTORY_ITEM_USED`
 * AFTER the item has actually left, and a stack that empties is REMOVED rather
 * than left at 0. Both matter to a subscriber, and both are the kind of thing a
 * correct-looking implementation gets backwards:
 *
 *  - an event fired before the removal tells a healer to heal on an item that is
 *    still there, and a rollback then restores the item with the heal applied;
 *  - a `quantity: 0` row is a cell that renders nothing, collects nothing and can
 *    never be dropped.
 */

const CATALOG = [
  {
    id: 'health_small', label: 'Medkit', type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 10, description: '', color: '#203040', symbol: 'MED',
  },
  {
    id: 'weapon_pistol', label: 'Pistol', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 1, maxStack: 1, description: '', color: '#101828', symbol: 'PST',
  },
  {
    id: 'gold_elite', label: 'Elite Gold', type: 'misc',
    gridW: 1, gridH: 1, maxStack: 999, description: '', color: '#8a6a1f', symbol: 'E9',
  },
]

async function makeManager() {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/inventory/catalog')) {
      return { ok: true, headers: { get: () => 'application/json' }, json: async () => ({ catalog: CATALOG }) }
    }
    throw new Error(`unexpected REST call: ${url}`)
  }))

  const manager = new InventoryGridManager()
  await new Promise<void>((resolve) => { manager.onCatalogReady(resolve) })
  ;(manager as unknown as { playerId: string }).playerId = 'p_test'
  return manager
}

function seed(manager: InventoryGridManager, items: Array<Record<string, unknown>>) {
  ;(manager as unknown as { inventory: unknown }).inventory = {
    version: 1, cols: 10, rows: 8, items, equipment: {}, toolbarPins: {},
  }
}

const item = (over: Record<string, unknown>) => ({
  instanceId: 'i_1', gridX: 0, gridY: 0, quantity: 1, equipped: false, ...over,
})

describe('INV-002 — Use', () => {
  beforeEach(() => { vi.restoreAllMocks() })
  afterEach(() => { vi.unstubAllGlobals() })

  it('takes one out of the stack and reports what remains', async () => {
    const manager = await makeManager()
    seed(manager, [item({ instanceId: 'h_1', itemId: 'health_small', quantity: 5 })])

    expect(manager.useItem('h_1')).toBe('health_small')

    const row = manager.getInventory()!.items.find((i) => i.instanceId === 'h_1')!
    expect(row.quantity).toBe(4)
  })

  it('removes an emptied stack rather than leaving a zero row', async () => {
    const manager = await makeManager()
    seed(manager, [item({ instanceId: 'h_1', itemId: 'health_small', quantity: 1 })])

    expect(manager.useItem('h_1')).toBe('health_small')

    // A `quantity: 0` row is a cell that renders nothing and can never be
    // dropped, and it survives a reload because the server stores it as-is.
    expect(manager.getInventory()!.items).toEqual([])
  })

  it('refuses a non-consumable, and changes nothing', async () => {
    const manager = await makeManager()
    seed(manager, [item({ instanceId: 'w_1', itemId: 'weapon_pistol', gridX: 4, gridY: 0 })])

    expect(manager.useItem('w_1')).toBeNull()
    expect(manager.isConsumable('w_1')).toBe(false)
    // Refusal must not spend the stack, and this is the difference between "not
    // allowed" and "used one".
    const row = manager.getInventory()!.items.find((i) => i.instanceId === 'w_1')!
    expect(row.quantity).toBe(1)
    expect([row.gridX, row.gridY]).toEqual([4, 0])
  })

  it('refuses an item the grid does not hold', async () => {
    const manager = await makeManager()
    seed(manager, [item({ instanceId: 'h_1', itemId: 'health_small', quantity: 2 })])

    expect(manager.useItem('ghost')).toBeNull()
    expect(manager.getInventory()!.items[0].quantity).toBe(2)
  })

  it('isConsumable and useItem agree — the menu cannot offer an action that refuses', async () => {
    const manager = await makeManager()
    // The two readings of "is this a consumable" used to be able to drift: the
    // menu could show Use for a weapon whose category is not consumable, and the
    // click would be a silent no-op the player had to discover.
    seed(manager, [
      item({ instanceId: 'h_1', itemId: 'health_small', quantity: 3 }),
      item({ instanceId: 'w_1', itemId: 'weapon_pistol', gridX: 4, gridY: 0 }),
      item({ instanceId: 'g_1', itemId: 'gold_elite', gridX: 8, gridY: 0 }),
    ])

    expect(manager.isConsumable('h_1')).toBe(true)
    expect(manager.isConsumable('w_1')).toBe(false)
    expect(manager.isConsumable('g_1')).toBe(false)
  })

  it('emits INVENTORY_ITEM_USED with the stack as it stands afterwards', async () => {
    const manager = await makeManager()
    seed(manager, [item({ instanceId: 'h_1', itemId: 'health_small', quantity: 2 })])
    const seen: unknown[] = []
    const bus = await import('@engine/1-kernel/core/public-api');
    bus.gameBus.on('INVENTORY_ITEM_USED', (payload: unknown) => { seen.push(payload) });

    manager.useItem('h_1');

    // AFTER the removal, so a subscriber can assume the item is gone. `remaining`
    // is 1 here and 0 would mean "that was the last one" — the two numbers a
    // heal actually needs, delivered without the subscriber recounting the grid.
    expect(seen).toEqual([{ itemId: 'health_small', instanceId: 'h_1', remaining: 1 }]);
  })
})
