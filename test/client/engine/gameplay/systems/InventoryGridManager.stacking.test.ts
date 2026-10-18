import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest'
import { InventoryGridManager, migrateInventory } from '@engine/gameplay/systems/inventory/InventoryGridManager'

const CATALOG = [
  {
    id: 'health_small', label: 'Medkit', type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 10, description: '', color: '#203040', symbol: 'MED',
  },
  {
    id: 'weapon_pistol', label: 'Pistol', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 1, maxStack: 1, description: '', color: '#101828', symbol: 'PST',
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

describe('M4 — inventory stacking', () => {
  beforeEach(() => { vi.restoreAllMocks() })
  afterEach(() => { vi.unstubAllGlobals() })

  it('tops up an existing partial stack instead of opening a new cell', async () => {
    const manager = await makeManager()
    ;(manager as unknown as { inventory: unknown }).inventory =
      migrateInventory({ version: 1, cols: 10, rows: 8, items: [
        { instanceId: 'a', itemId: 'health_small', gridX: 0, gridY: 0, quantity: 4, equipped: false },
      ], equipment: {} })

    const remainder = manager.addItemLocal('health_small', 3)
    expect(remainder).toBe(0)
    const items = manager.getInventory()!.items.filter((i) => i.itemId === 'health_small')
    expect(items).toHaveLength(1)
    expect(items[0]!.quantity).toBe(7)
  })

  it('opens a new stack when the first is full', async () => {
    const manager = await makeManager()
    ;(manager as unknown as { inventory: unknown }).inventory =
      migrateInventory({ version: 1, cols: 10, rows: 8, items: [
        { instanceId: 'a', itemId: 'health_small', gridX: 0, gridY: 0, quantity: 10, equipped: false },
      ], equipment: {} })

    const remainder = manager.addItemLocal('health_small', 4)
    expect(remainder).toBe(0)
    const items = manager.getInventory()!.items.filter((i) => i.itemId === 'health_small')
    expect(items).toHaveLength(2)
    expect(items.map((i) => i.quantity).sort((a, b) => a - b)).toEqual([4, 10])
  })

  it('caps each stack at maxStack', async () => {
    const manager = await makeManager()
    ;(manager as unknown as { inventory: unknown }).inventory =
      migrateInventory({ version: 1, cols: 10, rows: 8, items: [], equipment: {} })

    manager.addItemLocal('health_small', 25)
    const items = manager.getInventory()!.items.filter((i) => i.itemId === 'health_small')
    // 25 across stacks of 10 -> 3 stacks (10,10,5)
    expect(items).toHaveLength(3)
    expect(items.map((i) => i.quantity).sort((a, b) => a - b)).toEqual([5, 10, 10])
  })

  it('returns the remainder that did not fit', async () => {
    const manager = await makeManager()
    // Fill the grid with a single 1x1 blocker? Instead make a 1x1 grid by overriding cols/rows via migrateInventory with 1 cell.
    ;(manager as unknown as { inventory: unknown }).inventory =
      migrateInventory({ version: 1, cols: 1, rows: 1, items: [
        { instanceId: 'a', itemId: 'health_small', gridX: 0, gridY: 0, quantity: 10, equipped: false },
      ], equipment: {} })

    const remainder = manager.addItemLocal('health_small', 5)
    // no free slot -> all 5 remain
    expect(remainder).toBe(5)
  })

  it('countItem totals quantity across every stack', async () => {
    const manager = await makeManager()
    ;(manager as unknown as { inventory: unknown }).inventory =
      migrateInventory({ version: 1, cols: 10, rows: 8, items: [
        { instanceId: 'a', itemId: 'health_small', gridX: 0, gridY: 0, quantity: 4, equipped: false },
        { instanceId: 'b', itemId: 'health_small', gridX: 1, gridY: 0, quantity: 6, equipped: false },
      ], equipment: {} })

    expect(manager.countItem('health_small')).toBe(10)
  })

  it('does not stack items whose maxStack is 1', async () => {
    const manager = await makeManager()
    ;(manager as unknown as { inventory: unknown }).inventory =
      migrateInventory({ version: 1, cols: 10, rows: 8, items: [
        { instanceId: 'a', itemId: 'weapon_pistol', gridX: 0, gridY: 0, quantity: 1, equipped: false },
      ], equipment: {} })

    const remainder = manager.addItemLocal('weapon_pistol', 1)
    // pistol maxStack 1, no stacking; needs a new cell -> placed
    expect(remainder).toBe(0)
    const items = manager.getInventory()!.items.filter((i) => i.itemId === 'weapon_pistol')
    expect(items).toHaveLength(2)
  })

  it('removeItemLocal consumes stacks and drops empties', async () => {
    const manager = await makeManager()
    ;(manager as unknown as { inventory: unknown }).inventory =
      migrateInventory({ version: 1, cols: 10, rows: 8, items: [
        { instanceId: 'a', itemId: 'health_small', gridX: 0, gridY: 0, quantity: 4, equipped: false },
        { instanceId: 'b', itemId: 'health_small', gridX: 1, gridY: 0, quantity: 6, equipped: false },
      ], equipment: {} })

    expect(manager.removeItemLocal('health_small', 7)).toBe(true)
    expect(manager.countItem('health_small')).toBe(3)
    // one stack emptied and removed
    expect(manager.getInventory()!.items.filter((i) => i.itemId === 'health_small')).toHaveLength(1)
  })

  it('removeItemLocal returns false when not enough', async () => {
    const manager = await makeManager()
    ;(manager as unknown as { inventory: unknown }).inventory =
      migrateInventory({ version: 1, cols: 10, rows: 8, items: [
        { instanceId: 'a', itemId: 'health_small', gridX: 0, gridY: 0, quantity: 2, equipped: false },
      ], equipment: {} })

    expect(manager.removeItemLocal('health_small', 5)).toBe(false)
    // unchanged
    expect(manager.countItem('health_small')).toBe(2)
  })
})
