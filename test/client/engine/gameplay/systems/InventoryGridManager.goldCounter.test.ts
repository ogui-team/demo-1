import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest'
import { InventoryGridManager, migrateInventory } from '@engine/gameplay/systems/inventory/InventoryGridManager'
import { GOLD_ITEM_IDS, isGoldItemId } from '@shared/contracts'

/**
 * ECO-001 — gold is a COUNTER, never a cell.
 *
 * The shape this guards is the one that costs a session: the data was CORRECT and
 * the presentation silently ate it. Gold was a real stackable item, so every
 * payout opened a slot in a 60-cell bag. Nine kills of the frontier's cheapest
 * husk put nine one-cell gold stacks in the grid, and the one thing a currency
 * must never do is compete with loot for space.
 *
 * The failure mode was NOT a crash, NOT a wrong number, and NOT a type error.
 * `grantKillReward` worked, `getGold()` worked, the vendor priced correctly — and
 * the bag filled up with money. So the assertions below are all about WHERE the
 * money is, never about how much of it there is.
 *
 * Both halves are pinned, because fixing one without the other is the classic
 * way to lose a player's savings: a counter that is never seeded from the rows
 * the server still sends starts every session at zero, and a row that is removed
 * before it is counted vanishes.
 */

const CATALOG = [
  {
    id: 'gold_coin', label: 'Gold Coins', type: 'misc', equipment: null,
    gridW: 1, gridH: 1, maxStack: 999, description: '', color: '#8a6a1f', symbol: 'GLD',
  },
  {
    id: 'gold_elite', label: 'Elite Gold', type: 'misc', equipment: null,
    gridW: 1, gridH: 1, maxStack: 999, description: '', color: '#b08a2a', symbol: 'E9',
  },
  {
    id: 'health_small', label: 'Medkit', type: 'consumable',
    gridW: 1, gridH: 1, maxStack: 10, description: '', color: '#203040', symbol: 'MED',
  },
  {
    id: 'weapon_pistol', label: 'Pistol', type: 'weapon', equipment: 'weapon',
    gridW: 2, gridH: 1, maxStack: 1, description: '', color: '#101828', symbol: 'PST',
  },
]

/**
 * A manager whose catalog is the REAL one, fetched through the constructor's own
 * path. The private-map shortcut is not equivalent: `_fetchCatalog` is async and
 * calls `_seedFallbackCatalog()` when the response is unusable, so a short-cut
 * catalog is replaced under the test rather than read by it.
 */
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
  return { manager, fetchMock }
}

/** Hand the manager an inventory the way a server sync does. */
/** The gold rows currently sitting in the grid � the thing that must be empty. */
function goldRows(manager: InventoryGridManager) {
  return (manager.getInventory()?.items ?? []).filter((i) => isGoldItemId(i.itemId))
}

/** Hand the manager an inventory the way a server sync does. */
function sync(manager: InventoryGridManager, items: Array<Record<string, unknown>>) {
  ;(manager as unknown as { inventory: unknown }).inventory =
    migrateInventory({ version: 1, cols: 10, rows: 8, items, equipment: {} })
  ;(manager as unknown as { _notify: () => void })._notify()
}

const item = (over: Record<string, unknown>) => ({
  instanceId: 'i_1', gridX: 0, gridY: 0, quantity: 1, equipped: false, ...over,
})

describe('ECO-001 — gold is a counter, not a slot', () => {
  beforeEach(() => { vi.restoreAllMocks() })
  afterEach(() => { vi.unstubAllGlobals() })

  it('credits a gold grant to the balance and NOT to the grid', async () => {
    const { manager } = await makeManager()
    const remainder = manager.addItemLocal('gold_coin', 12)

    // The remainder is the "did it all fit" return: a currency grant always fits.
    expect(remainder).toBe(0)
    expect(manager.getGold()).toBe(12)
    // THE POINT OF THE TICKET: no row, no cell, no slot.
    expect(goldRows(manager)).toEqual([])
    expect(manager.getInventory()?.items ?? []).toHaveLength(0)
  })

  it('is one currency across every denomination', async () => {
    const { manager } = await makeManager()
    manager.addItemLocal('gold_coin', 10)
    manager.addItemLocal('gold_elite', 90)

    expect(manager.getGold()).toBe(100)
    // Any gold id reads the SAME number. Reading each in a loop is the split
    // brain that made a 100-coin player bill as 500.
    for (const id of GOLD_ITEM_IDS) {
      expect(manager.countItem(id)).toBe(100)
    }
  })

  it('floors a fractional grant, so no fractional remainder accumulates', async () => {
    const { manager } = await makeManager()
    expect(manager.addItemLocal('gold_coin', 8.9)).toBe(0)
    expect(manager.getGold()).toBe(8)
    // 12.7 more: the balance stays an integer rather than drifting toward a
    // price check that fails for a reason no log can explain.
    expect(manager.addItemLocal('gold_coin', 12.7)).toBe(0)
    expect(manager.getGold()).toBe(20)
    expect(Number.isInteger(manager.getGold())).toBe(true)
  })

  it('refuses to spend more than the balance, all or nothing', async () => {
    const { manager } = await makeManager()
    manager.addItemLocal('gold_coin', 50)

    expect(manager.hasGold(50)).toBe(true)
    expect(manager.hasGold(51)).toBe(false)
    expect(manager.spendGold(80)).toBe(false)
    // A refused spend changes NOTHING — the half-debit is the bug this pins.
    expect(manager.getGold()).toBe(50)
    expect(manager.spendGold(30)).toBe(true)
    expect(manager.getGold()).toBe(20)
  })

  it('sweeps gold rows the SERVER still sends into the balance', async () => {
    const { manager } = await makeManager()
    // The wire form is still a row: the server credits `gold_elite` on a kill,
    // and a client that only understood a counter would read that as nothing.
    sync(manager, [item({ instanceId: 'g_1', itemId: 'gold_elite', quantity: 40 })])

    expect(manager.getGold()).toBe(40)
    expect(manager.getInventory()?.items ?? []).toHaveLength(0)
  })

  it('does not double-pay: a second notify on the same grid adds nothing', async () => {
    const { manager } = await makeManager()
    sync(manager, [item({ instanceId: 'g_1', itemId: 'gold_elite', quantity: 40 })])

    // A second pass over the SAME inventory object. This is not hypothetical:
    // `_notify` runs the sweep before its own callbacks, and a callback that
    // mutates anything else reaches `_notify` again with the grid unchanged.
    ;(manager as unknown as { _notify: () => void })._notify()
    ;(manager as unknown as { _notify: () => void })._notify()

    expect(manager.getGold()).toBe(40)
  })

  it('pays a ROW that arrives again, because that is a new payout', async () => {
    const { manager } = await makeManager()
    sync(manager, [item({ instanceId: 'g_1', itemId: 'gold_elite', quantity: 40 })])
    // The server credited a second kill. Same instance id, new money � a
    // "seen this row already" guard would silently swallow the second payout,
    // which is the other way to get this wrong.
    sync(manager, [item({ instanceId: 'g_1', itemId: 'gold_elite', quantity: 40 })])

    expect(manager.getGold()).toBe(80)
  })

  it('floors a fractional gold ROW arriving from the server', async () => {
    const { manager } = await makeManager()
    // A roll that produced 6.4 coins, persisted as 6.4, must pay 6.
    sync(manager, [item({ instanceId: 'g_2', itemId: 'gold_coin', quantity: 6.4 })])

    expect(manager.getGold()).toBe(6)
    expect(Number.isInteger(manager.getGold())).toBe(true)
  })

  it('drops the equipment and pin a gold row was holding, so no slot names an item nobody owns', async () => {
    const { manager } = await makeManager()
    // A grid written before the sweep exists: the gold row was the equipped
    // weapon slot AND a toolbar pin.
    ;(manager as unknown as { inventory: unknown }).inventory = migrateInventory({
      version: 1, cols: 10, rows: 8,
      items: [
        item({ instanceId: 'g_1', itemId: 'gold_elite', quantity: 40 }),
        item({ instanceId: 'w_1', itemId: 'weapon_pistol', gridX: 4, gridY: 0 }),
      ],
      equipment: { weapon: 'g_1' },
      toolbarPins: { '0': 'g_1', '1': 'w_1' },
    })
    ;(manager as unknown as { _notify: () => void })._notify()

    expect(manager.getGold()).toBe(40)
    const inv = manager.getInventory()!
    expect(inv.items.map((i) => i.instanceId)).toEqual(['w_1'])
    // A pin naming a removed row is a slot the player can never clear.
    expect(inv.toolbarPins).toEqual({ '1': 'w_1' })
    expect(inv.equipment.weapon).toBeUndefined()
  })

  it('leaves every non-gold item exactly where it was', async () => {
    const { manager } = await makeManager()
    sync(manager, [
      item({ instanceId: 'g_1', itemId: 'gold_elite', quantity: 40 }),
      item({ instanceId: 'w_1', itemId: 'weapon_pistol', gridX: 4, gridY: 0 }),
      item({ instanceId: 'h_1', itemId: 'health_small', quantity: 3, gridX: 8, gridY: 3 }),
    ])

    expect(manager.getGold()).toBe(40)
    const inv = manager.getInventory()!
    expect(inv.items.map((i) => i.instanceId)).toEqual(['w_1', 'h_1'])
    expect(manager.countItem('health_small')).toBe(3)
    // The pistol is still at the cell it was placed at, not shuffled by the sweep.
    expect(manager.getInventory()!.items.find((i) => i.instanceId === 'w_1')!.gridX).toBe(4)
  })

  it('a gold bag that is thrown, carried and thrown again never opens a slot', async () => {
    const { manager } = await makeManager()
    // FEAT-001's whole premise: the coin bag IS the counter. A toss pays out and
    // must not create grid rows on either side of the trip.
    const before = manager.getGold()
    manager.addItemLocal('gold_coin', 30)
    expect(manager.getGold()).toBe(before + 30)

    // The throw resolves at 100% charge and pays the full bag.
    expect(manager.removeItemLocal('gold_coin', 30)).toBe(true)
    expect(manager.getGold()).toBe(before)
    expect(goldRows(manager)).toEqual([])
  })
})

