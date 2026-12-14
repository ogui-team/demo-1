vi.mock('fs', () => ({
  existsSync: vi.fn(),
  mkdirSync: vi.fn(),
  writeFileSync: vi.fn(),
  readFileSync: vi.fn(),
  unlinkSync: vi.fn(),
}))

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import { InventoryManager, makeDeterministicInstanceId } from '../../server/src/system/InventoryManager'
import { CATALOG_MAP } from '../../server/src/data/itemCatalog'

/**
 * A cell in the inventory grid that NOTHING occupies, and that the item being
 * moved FITS in.
 *
 * WHY A HELPER AND NOT A COORDINATE
 * ---------------------------------
 * These cases used to name a cell outright, and they broke the moment the
 * starter kit's LAYOUT changed - which it did, when the class kit started
 * being laid out BELOW the potion row instead of on top of it. (That was a real
 * fix: the old layout put a weapon inside a health potion.) But a test that
 * names a cell has stopped testing the RULE and started testing the LAYOUT:
 * it fails on a correct change, and passes on a wrong one that happens to keep
 * the same numbers.
 *
 * So the destination is derived from the inventory the manager ACTUALLY built,
 * using the catalog's real footprints - a health potion is 1x2, and a free
 * cell for it has to be free for two rows.
 */
function findFreeCell(
  inventory: {
    cols: number
    rows: number
    items: Array<{ instanceId: string; itemId: string; gridX: number; gridY: number }>
  },
  moving?: { instanceId: string; itemId: string },
): { x: number; y: number } | null {
  const movingDef = moving ? CATALOG_MAP.get(moving.itemId) : undefined
  const width = movingDef?.gridW ?? 1
  const height = movingDef?.gridH ?? 1

  const isOccupied = (x: number, y: number): boolean =>
    inventory.items.some((item) => {
      if (moving && item.instanceId === moving.instanceId) return false
      const def = CATALOG_MAP.get(item.itemId)
      const itemWidth = def?.gridW ?? 1
      const itemHeight = def?.gridH ?? 1
      return (
        x >= item.gridX && x < item.gridX + itemWidth && y >= item.gridY && y < item.gridY + itemHeight
      )
    })

  for (let y = 0; y < inventory.rows; y += 1) {
    for (let x = 0; x < inventory.cols; x += 1) {
      let fits = true
      for (let dy = 0; dy < height && fits; dy += 1) {
        for (let dx = 0; dx < width; dx += 1) {
          if (isOccupied(x + dx, y + dy)) {
            fits = false
            break
          }
        }
      }
      if (fits) return { x, y }
    }
  }
  return null
}

describe('InventoryManager', () => {
  let manager: InventoryManager
  let existsSpy: ReturnType<typeof vi.fn>
  let mkdirSpy: ReturnType<typeof vi.fn>
  let writeSpy: ReturnType<typeof vi.fn>
  let readSpy: ReturnType<typeof vi.fn>
  let unlinkSpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    manager = new InventoryManager()
    existsSpy = fs.existsSync as unknown as ReturnType<typeof vi.fn>
    mkdirSpy = fs.mkdirSync as unknown as ReturnType<typeof vi.fn>
    writeSpy = fs.writeFileSync as unknown as ReturnType<typeof vi.fn>
    readSpy = fs.readFileSync as unknown as ReturnType<typeof vi.fn>
    unlinkSpy = fs.unlinkSync as unknown as ReturnType<typeof vi.fn>

    vi.clearAllMocks()
    existsSpy.mockReturnValue(false)
    mkdirSpy.mockImplementation(() => undefined)
    writeSpy.mockImplementation(() => undefined)
    readSpy.mockImplementation(() => '{}')
    unlinkSpy.mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('creates a default inventory when none exists', () => {
    const inventory = manager.getOrCreate('player-1')

    expect(inventory.playerId).toBe('player-1')
    expect(inventory.items.length).toBeGreaterThan(0)
    expect(manager.get('player-1')).toBe(inventory)

    manager.savePlayer('player-1')
    expect(writeSpy).toHaveBeenCalled()
  })

  it('transfers an account-scoped legacy inventory to a character without replacing its id', () => {
    const legacyInventory = {
      playerId: 'account-1',
      cols: 10,
      rows: 6,
      items: [{ instanceId: 'saved-item', itemId: 'torch', gridX: 0, gridY: 0, quantity: 1, equipped: false }],
      equipment: {},
      equippedWeapon: null,
      equippedArmor: null,
      toolbarPins: {},
      version: 7,
    }
    existsSpy.mockImplementation((filePath: unknown) =>
      String(filePath).endsWith('account-1_inventory.json'),
    )
    readSpy.mockReturnValue(JSON.stringify(legacyInventory))

    expect(manager.migrateLegacyInventory('account-1', 'character-1')).toBe(true)

    expect(manager.get('account-1')).toBeNull()
    expect(manager.get('character-1')).toMatchObject({
      playerId: 'character-1',
      version: 7,
      items: [{ instanceId: 'saved-item', itemId: 'torch' }],
    })
    expect(writeSpy).toHaveBeenCalledWith(
      expect.stringMatching(/character-1_inventory\.json$/),
      expect.stringContaining('"playerId": "character-1"'),
      'utf-8',
    )
    expect(unlinkSpy).toHaveBeenCalledWith(expect.stringMatching(/account-1_inventory\.json$/))
  })

  it('does not overwrite a character inventory with a legacy account save', () => {
    existsSpy.mockImplementation((filePath: unknown) =>
      String(filePath).endsWith('account-1_inventory.json')
      || String(filePath).endsWith('character-1_inventory.json'),
    )

    expect(manager.migrateLegacyInventory('account-1', 'character-1')).toBe(false)
    expect(readSpy).not.toHaveBeenCalled()
    expect(writeSpy).not.toHaveBeenCalled()
    expect(unlinkSpy).not.toHaveBeenCalled()
  })

  it('rejects unknown items and keeps the inventory intact', () => {
    const inventory = manager.getOrCreate('player-2')
    const result = manager.giveItem('player-2', 'unknown_item', 1)

    expect(result.ok).toBe(false)
    expect(result.reason).toContain('Unknown item id')
    expect(result.inventory).toBe(inventory)
  })

  it('stacks a stackable item into an existing stack', () => {
    const result = manager.giveItem('player-3', 'health_potion_sm', 2)
    const stacked = result.inventory.items.find((item) => item.itemId === 'health_potion_sm')

    expect(result.ok).toBe(true)
    expect(stacked).toBeDefined()
    expect(stacked?.quantity).toBe(3)
    // Overflow beyond the first stack's cap now spills into a second stack
    // instead of being silently discarded (giveItem used to clamp the whole
    // grant to one maxStack — a 1,313-gold bonus landed as 999).
    expect(result.inventory.items.filter((item) => item.itemId === 'health_potion_sm')).toHaveLength(2)
    expect(writeSpy).toHaveBeenCalled()
  })

  it('moves an item to a valid destination and rejects invalid placement', () => {
    const inventory = manager.getOrCreate('player-4')
    const item = inventory.items.find((entry) => entry.itemId === 'health_potion_sm')!

    // THE DESTINATION IS COMPUTED, NOT HARD-CODED.
    //
    // These two cases used to name a cell - (1,1) for the valid move and
    // (3,0) for the overlapping one - and they broke the moment the starter
    // kit's LAYOUT changed. Which is what happened: the class kit used to be
    // laid out on row 0, ON TOP OF the health potions, and it now starts below
    // them. That was a real fix (the old layout put a weapon inside a
    // potion), and it moved two cells out from under a hard-coded coordinate.
    //
    // A test that names a cell has stopped testing the RULE and started
    // testing the LAYOUT: it will fail on a correct change and pass on an
    // incorrect one that happens to keep the same coordinates. So the
    // destination is derived from the inventory the manager actually built.
    const free = findFreeCell(inventory, item)
    expect(free).not.toBeNull()

    const validMove = manager.moveItem('player-4', item.instanceId, free!.x, free!.y)
    expect(validMove.ok).toBe(true)
    expect(item.gridX).toBe(free!.x)
    expect(item.gridY).toBe(free!.y)

    const invalidMove = manager.moveItem('player-4', item.instanceId, 100, 100)
    expect(invalidMove.ok).toBe(false)
    expect(invalidMove.reason).toContain('Invalid placement')
  })

  it('toggles equipment state and preserves weapon equip semantics', () => {
    const inventory = manager.getOrCreate('player-5')
    const pistol = inventory.items.find((entry) => entry.itemId === 'weapon_pistol')!

    const unequip = manager.toggleEquip('player-5', pistol.instanceId, 'weapon')
    expect(unequip.ok).toBe(true)
    expect(unequip.inventory.equippedWeapon).toBeNull()
    expect(pistol.equipped).toBe(false)

    const equip = manager.toggleEquip('player-5', pistol.instanceId, 'weapon')
    expect(equip.ok).toBe(true)
    expect(equip.inventory.equippedWeapon).toBe(pistol.instanceId)
    expect(pistol.equipped).toBe(true)
  })

  it('drops an item and removes it from the inventory', () => {
    const inventory = manager.getOrCreate('player-6')
    const knife = inventory.items.find((entry) => entry.itemId === 'weapon_knife')!

    const drop = manager.dropItem('player-6', knife.instanceId)
    expect(drop.ok).toBe(true)
    expect(drop.inventory.items.some((item) => item.instanceId === knife.instanceId)).toBe(false)
  })

  it('evicts a cached inventory and reports diagnostics', () => {
    manager.getOrCreate('player-7')
    manager.evict('player-7')

    expect(manager.get('player-7')).toBeNull()
    expect(manager.getDiagnostics()).toEqual(
      expect.objectContaining({
        status: 'ok',
        active: true,
        metrics: expect.objectContaining({ cachedInventories: 0 }),
      }),
    )
  })

  it('emits change events for inventory mutations', () => {
    const listener = vi.fn()
    manager.onChanged(listener)

    manager.giveItem('player-8', 'health_potion_sm', 1)
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ action: 'stack', playerId: 'player-8' }))
  })

  it('loads inventory from disk when present', () => {
    existsSpy.mockReturnValue(true)
    readSpy.mockReturnValue(JSON.stringify({
      playerId: 'player-9',
      cols: 10,
      rows: 6,
      items: [],
      equippedWeapon: null,
      equippedArmor: null,
      version: 1,
    }))

    const inventory = manager.getOrCreate('player-9')

    expect(inventory.playerId).toBe('player-9')
    expect(inventory.items).toEqual([])
    expect(manager.get('player-9')).toBe(inventory)
  })

  it('falls back to a default inventory when disk data is invalid', () => {
    existsSpy.mockReturnValue(true)
    readSpy.mockReturnValue('not valid json')

    const inventory = manager.getOrCreate('player-23')

    expect(inventory.playerId).toBe('player-23')
    expect(inventory.items.length).toBeGreaterThan(0)
    expect(manager.get('player-23')).toBe(inventory)
  })

  it('does not save an uncached player inventory', () => {
    manager.savePlayer('missing-player')
    expect(writeSpy).not.toHaveBeenCalled()
  })

  it('saves a cached inventory and updates disk write diagnostics', () => {
    manager.getOrCreate('player-21')
    manager.savePlayer('player-21')

    expect(writeSpy).toHaveBeenCalledTimes(1)
    expect(manager.getDiagnostics()).toEqual(
      expect.objectContaining({
        metrics: expect.objectContaining({ diskWriteCount: 1 }),
      }),
    )
  })

  it('emits an evict event when a cached inventory is removed', () => {
    const listener = vi.fn()
    manager.onChanged(listener)

    manager.getOrCreate('player-22')
    manager.evict('player-22')

    expect(manager.get('player-22')).toBeNull()
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ action: 'evict', playerId: 'player-22' }))
  })

  it('gives a non-stackable item into the first available slot', () => {
    const inventory = manager.getOrCreate('player-10')
    const initialCount = inventory.items.length

    const result = manager.giveItem('player-10', 'weapon_smg', 1)
    const added = result.inventory.items.find((item) => item.itemId === 'weapon_smg')

    expect(result.ok).toBe(true)
    expect(result.inventory.items).toHaveLength(initialCount + 1)
    expect(added).toBeDefined()
    expect(added?.gridX).toBeGreaterThanOrEqual(0)
    expect(added?.gridY).toBeGreaterThanOrEqual(0)
  })

  it('rejects move requests for unknown item instances', () => {
    manager.getOrCreate('player-11')
    const result = manager.moveItem('player-11', 'nonexistent-instance', 1, 1)

    expect(result.ok).toBe(false)
    expect(result.reason).toContain('Item instance not found')
  })

  it('rejects move requests that overlap another item', () => {
    const inventory = manager.getOrCreate('player-17')
    const pistol = inventory.items.find((item) => item.itemId === 'weapon_pistol')!
    // The OTHER item's own cell, read from the inventory - not a coordinate
    // that a layout change can move out from under the test. See the note in
    // 'moves an item to a valid destination' above.
    const other = inventory.items.find((item) => item.instanceId !== pistol.instanceId)!

    const result = manager.moveItem('player-17', pistol.instanceId, other.gridX, other.gridY)

    expect(result.ok).toBe(false)
    expect(result.reason).toContain('Invalid placement')
  })

  it('rejects equip toggles for unknown item instances', () => {
    manager.getOrCreate('player-18')
    const result = manager.toggleEquip('player-18', 'missing-instance', 'weapon')

    expect(result.ok).toBe(false)
    expect(result.reason).toContain('Item instance not found')
  })

  it('rejects drops for unknown item instances', () => {
    manager.getOrCreate('player-19')
    const result = manager.dropItem('player-19', 'missing-instance')

    expect(result.ok).toBe(false)
    expect(result.reason).toContain('Item instance not found')
  })

  it('creates a second stack when a stackable item is already full', () => {
    const inventory = manager.getOrCreate('player-16')
    const basePotion = inventory.items.find((item) => item.itemId === 'health_potion_sm')!

    const fillStack = manager.giveItem('player-16', 'health_potion_sm', 1)
    expect(fillStack.ok).toBe(true)
    expect(fillStack.inventory.items.find((item) => item.instanceId === basePotion.instanceId)?.quantity).toBe(3)

    const secondStack = manager.giveItem('player-16', 'health_potion_sm', 1)
    const potionStacks = secondStack.inventory.items.filter((item) => item.itemId === 'health_potion_sm')
    expect(secondStack.ok).toBe(true)
    expect(potionStacks).toHaveLength(2)
    expect(potionStacks.find((item) => item.instanceId !== basePotion.instanceId)?.quantity).toBe(1)
  })

  it('equips armor and replaces a previously equipped armor item', () => {
    const initial = manager.getOrCreate('player-12')
    const vestResult = manager.giveItem('player-12', 'armor_vest', 1)
    const vest = vestResult.inventory.items.find((item) => item.itemId === 'armor_vest')!

    const equipVest = manager.toggleEquip('player-12', vest.instanceId, 'armor')
    expect(equipVest.ok).toBe(true)
    expect(equipVest.inventory.equippedArmor).toBe(vest.instanceId)
    expect(vest.equipped).toBe(true)

    // The displaced item is a SECOND VEST, not the helmet this used to use,
    // and that is the point of the change. `toggleEquip` runs
    // `kindFitsSlot(kind, slot)` against the two-axis equipment contract, and a
    // helmet is kind `helm` with slots `['helm']` — so putting one in the
    // `armor` slot is a cross-slot write the contract now refuses on purpose.
    // `armor_vest` is the only catalog entry whose equipment kind is `armor`,
    // which also makes it the only thing that can displace one.
    const spareResult = manager.giveItem('player-12', 'armor_vest', 1)
    const spare = spareResult.inventory.items.find(
      (item) => item.itemId === 'armor_vest' && item.instanceId !== vest.instanceId,
    )!
    const equipSpare = manager.toggleEquip('player-12', spare.instanceId, 'armor')

    expect(equipSpare.ok).toBe(true)
    expect(equipSpare.inventory.equippedArmor).toBe(spare.instanceId)
    expect(spare.equipped).toBe(true)
    expect(vest.equipped).toBe(false)
  })

  it('drops an equipped item and clears the equip slot', () => {
    const inventory = manager.getOrCreate('player-13')
    const pistol = inventory.items.find((entry) => entry.itemId === 'weapon_pistol')!

    expect(inventory.equippedWeapon).toBe(pistol.instanceId)

    const drop = manager.dropItem('player-13', pistol.instanceId)
    expect(drop.ok).toBe(true)
    expect(drop.inventory.equippedWeapon).toBeNull()
    expect(drop.inventory.items.some((item) => item.instanceId === pistol.instanceId)).toBe(false)
  })

  it('unsubscribes event listeners when the returned callback is called', () => {
    const listener = vi.fn()
    const unsubscribe = manager.onChanged(listener)
    unsubscribe()

    manager.giveItem('player-14', 'weapon_smg', 1)
    expect(listener).not.toHaveBeenCalled()
  })

  it('reports diagnostics with mutation and disk write counts', () => {
    manager.giveItem('player-15', 'weapon_smg', 1)
    manager.savePlayer('player-15')

    expect(manager.getDiagnostics()).toEqual(
      expect.objectContaining({
        metrics: expect.objectContaining({
          mutationCount: 1,
          diskWriteCount: 2,
        }),
      }),
    )
  })

  it('generates deterministic instance IDs from the helper', () => {
    const idA = makeDeterministicInstanceId('player-16', 0, 'weapon_pistol')
    const idB = makeDeterministicInstanceId('player-16', 0, 'weapon_pistol')
    const idC = makeDeterministicInstanceId('player-16', 1, 'weapon_pistol')

    expect(idA).toBe(idB)
    expect(idA).not.toBe(idC)
  })
})
