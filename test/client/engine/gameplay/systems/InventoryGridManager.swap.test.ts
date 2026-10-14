import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest'
import { InventoryGridManager, migrateInventory } from '@engine/gameplay/systems/inventory/InventoryGridManager'

/**
 * INV-001 — a drop onto an occupied cell SWAPS instead of doing nothing.
 *
 * The bug this guards is the silent one. `canPlace` answers "is this cell free",
 * and the drop handler used that answer as a decision: occupied cell → no move,
 * no swap, no error, no render change. The player dragged the item, let go, and
 * watched it stay exactly where it was. Nothing anywhere reported a failure
 * because from the system's point of view nothing was attempted.
 *
 * That failure is most common in exactly the case a player cares about (a bag
 * that is full and needs rearranging), so fixing it by refusing less would be
 * the wrong fix. `dropAtCell` makes the decision once, where both answers can be
 * computed, and a swap needs no free space at all.
 */

const CATALOG = [
  {
    id: 'weapon_pistol', label: 'Pistol', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 1, maxStack: 1, description: '', color: '#101828', symbol: 'PST',
  },
  {
    id: 'health_small', label: 'Medkit', type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 10, description: '', color: '#203040', symbol: 'MED',
  },
  {
    id: 'weapon_bow', label: 'Longbow', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 1, maxStack: 1, description: '', color: '#101828', symbol: 'BOW',
  },
]

async function makeManager() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/inventory/catalog')) {
      return { ok: true, headers: { get: () => 'application/json' }, json: async () => ({ catalog: CATALOG }) }
    }
    throw new Error(`unexpected REST call: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)

  const manager = new InventoryGridManager()
  await new Promise<void>((resolve) => { manager.onCatalogReady(resolve) })
  ;(manager as unknown as { playerId: string }).playerId = 'p_test'
  return manager
}

function seed(manager: InventoryGridManager, items: Array<Record<string, unknown>>) {
  ;(manager as unknown as { inventory: unknown }).inventory =
    migrateInventory({ version: 1, cols: 10, rows: 8, items, equipment: {} })
}

const item = (over: Record<string, unknown>) => ({
  instanceId: 'i_1', gridX: 0, gridY: 0, quantity: 1, equipped: false, ...over,
})

describe('INV-001 — dropping onto an occupied cell swaps', () => {
  beforeEach(() => { vi.restoreAllMocks() })
  afterEach(() => { vi.unstubAllGlobals() })

  it('exchanges two items when the target cell is occupied', async () => {
    const manager = await makeManager()
    seed(manager, [
      item({ instanceId: 'a', itemId: 'weapon_pistol', gridX: 0, gridY: 0 }),
      item({ instanceId: 'b', itemId: 'health_small', gridX: 6, gridY: 0 }),
    ])

    expect(manager.dropAtCell('a', 6, 0)).toBe(true)

    const inv = manager.getInventory()!
    const a = inv.items.find((i) => i.instanceId === 'a')!
    const b = inv.items.find((i) => i.instanceId === 'b')!
    expect([a.gridX, a.gridY]).toEqual([6, 0])
    expect([b.gridX, b.gridY]).toEqual([0, 0])
    // Both are still in the bag. A swap is not a trade with the void.
    expect(inv.items).toHaveLength(2)
  })

  it('moves when the target cell is free, so the free-cell path still works', async () => {
    const manager = await makeManager()
    seed(manager, [
      item({ instanceId: 'a', itemId: 'weapon_pistol', gridX: 0, gridY: 0 }),
      item({ instanceId: 'b', itemId: 'health_small', gridX: 6, gridY: 0 }),
    ])

    expect(manager.dropAtCell('a', 2, 4)).toBe(true)

    const a = manager.getInventory()!.items.find((i) => i.instanceId === 'a')!
    expect([a.gridX, a.gridY]).toEqual([2, 4])
  })

  it('refuses a drop onto the dragged item own footprint (no swap with itself)', async () => {
    const manager = await makeManager()
    // The pistol occupies (0,0) and (1,0). Dropping on its own second cell is a
    // no-op, and reporting success would be a lie the UI reads as a confirmed drag.
    seed(manager, [
      item({ instanceId: 'a', itemId: 'weapon_pistol', gridX: 0, gridY: 0 }),
      item({ instanceId: 'b', itemId: 'health_small', gridX: 6, gridY: 0 }),
    ])

    expect(manager.dropAtCell('a', 1, 0)).toBe(false)

    const inv = manager.getInventory()!
    const a = inv.items.find((i) => i.instanceId === 'a')!
    const b = inv.items.find((i) => i.instanceId === 'b')!
    expect([a.gridX, a.gridY]).toEqual([0, 0])
    expect([b.gridX, b.gridY]).toEqual([6, 0])
  })

  it('refuses a cell the item would not fit into', async () => {
    const manager = await makeManager()
    // A 2-wide pistol cannot have its origin at the last column.
    seed(manager, [item({ instanceId: 'a', itemId: 'weapon_pistol', gridX: 0, gridY: 0 })])

    expect(manager.dropAtCell('a', 9, 0)).toBe(false)
    const a = manager.getInventory()!.items.find((i) => i.instanceId === 'a')!
    expect([a.gridX, a.gridY]).toEqual([0, 0])
  })

  it('refuses a drop for an item the grid does not hold', async () => {
    const manager = await makeManager()
    seed(manager, [item({ instanceId: 'a', itemId: 'health_small', gridX: 0, gridY: 0 })])

    expect(manager.dropAtCell('nope', 3, 3)).toBe(false)
  })

  it('keeps both items intact through a swap (quantity, itemId, equipped)', async () => {
    const manager = await makeManager()
    // A stack of 5 and a stack of 2, swapped. Neither quantity is touched: a
    // swap is a change of ORIGIN, not a merge.
    seed(manager, [
      item({ instanceId: 'a', itemId: 'health_small', quantity: 5, gridX: 0, gridY: 0 }),
      item({ instanceId: 'b', itemId: 'health_small', quantity: 2, gridX: 6, gridY: 0 }),
    ])

    expect(manager.dropAtCell('a', 6, 0)).toBe(true)

    const inv = manager.getInventory()!
    expect(inv.items.find((i) => i.instanceId === 'a')!.quantity).toBe(5)
    expect(inv.items.find((i) => i.instanceId === 'b')!.quantity).toBe(2)
  })

  it('swap() by instance pair, and it refuses a no-op', async () => {
    const manager = await makeManager()
    seed(manager, [
      item({ instanceId: 'a', itemId: 'weapon_pistol', gridX: 0, gridY: 0 }),
      item({ instanceId: 'b', itemId: 'health_small', gridX: 6, gridY: 0 }),
    ])

    // Unknown pair, and same origin: both are "nothing happened", and a caller
    // that cannot tell the difference would report a drag that did not land.
    expect(manager.swap('a', 'nope')).toBe(false)
    expect(manager.swap('a', 'a')).toBe(false)

    expect(manager.swap('a', 'b')).toBe(true)
    const inv = manager.getInventory()!
    expect(inv.items.find((i) => i.instanceId === 'a')!.gridX).toBe(6)
    expect(inv.items.find((i) => i.instanceId === 'b')!.gridX).toBe(0)
  })

  it('itemAtCell reads the occupant by footprint, not by origin', async () => {
    const manager = await makeManager()
    // The pistol spans two cells, so (1,0) is occupied even though no item's
    // ORIGIN is there. A cell-only lookup would report the cell free and the
    // drop would write "free" over a pistol half.
    seed(manager, [item({ instanceId: 'a', itemId: 'weapon_pistol', gridX: 0, gridY: 0 })])

    expect(manager.itemAtCell(1, 0)?.instanceId).toBe('a')
    expect(manager.itemAtCell(0, 0)?.instanceId).toBe('a')
    expect(manager.itemAtCell(2, 0)).toBe(null)
  })

  it('tells the socket about both halves of a swap', async () => {
    const manager = await makeManager()
    const moves: string[] = []
    manager.socket = {
      sendMove: (_id, x, y) => { moves.push(`${_id}@${x},${y}`); return true },
      sendEquip: () => true,
      sendDrop: () => true,
      sendRequest: () => true,
    }
    seed(manager, [
      item({ instanceId: 'a', itemId: 'weapon_pistol', gridX: 0, gridY: 0 }),
      item({ instanceId: 'b', itemId: 'health_small', gridX: 6, gridY: 0 }),
    ])

    manager.swap('a', 'b')

    // A connected session is told about a swap as the two moves it is made of:
    // the server has no swap message, and sending nothing would leave it
    // believing the arrangement it last knew for the rest of the session.
    expect(moves).toEqual(['a@6,0', 'b@0,0'])
  })

  it('unpinInstance takes a toolbar arrangement off without touching the grid', async () => {
    const manager = await makeManager()
    ;(manager as unknown as { inventory: unknown }).inventory = migrateInventory({
      version: 1, cols: 10, rows: 8,
      items: [
        item({ instanceId: 'a', itemId: 'weapon_pistol', gridX: 0, gridY: 0 }),
        item({ instanceId: 'b', itemId: 'health_small', gridX: 6, gridY: 0 }),
      ],
      equipment: {},
      toolbarPins: { '0': 'a', '2': 'b' },
    })

    expect(manager.unpinInstance('a')).toBe(true)
    expect(manager.getToolbarPins()).toEqual({ '2': 'b' })
    // The item never left the grid: a toolbar slot is an arrangement, so
    // removing one is a pin removal and not a move.
    expect(manager.getInventory()!.items).toHaveLength(2)
    expect(manager.unpinInstance('a')).toBe(false)
  })
})
