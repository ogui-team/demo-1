vi.mock('fs', () => ({
  existsSync: vi.fn(),
  mkdirSync: vi.fn(),
  writeFileSync: vi.fn(),
  readFileSync: vi.fn(),
}))

import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'fs'
import { InventoryManager } from '../../server/src/system/InventoryManager'

/**
 * The hotbar arrangement is a server fact.
 *
 * BEFORE: `ToolbarSystem` held a `Map` in client RAM. It was the last piece of
 * loadout state the server did not own, so the arrangement survived exactly as
 * long as the tab did — reconnect and the toolbar rebuilt itself from inventory
 * order, which quietly decides which slot your best gun is on when a fight starts.
 *
 * So this file is mostly about what the server REFUSES. A pin map is client input,
 * and a client input that names something the player does not own is the same class
 * of problem as the REST paths that took a player id from the URL.
 */

describe('InventoryManager toolbar pins', () => {
  let manager: InventoryManager
  let existsSpy: ReturnType<typeof vi.fn>
  let mkdirSpy: ReturnType<typeof vi.fn>
  let writeSpy: ReturnType<typeof vi.fn>
  let readSpy: ReturnType<typeof vi.fn>

  beforeEach(() => {
    manager = new InventoryManager()
    existsSpy = fs.existsSync as unknown as ReturnType<typeof vi.fn>
    mkdirSpy = fs.mkdirSync as unknown as ReturnType<typeof vi.fn>
    writeSpy = fs.writeFileSync as unknown as ReturnType<typeof vi.fn>
    readSpy = fs.readFileSync as unknown as ReturnType<typeof vi.fn>

    vi.clearAllMocks()
    existsSpy.mockReturnValue(false)
    mkdirSpy.mockImplementation(() => undefined)
    writeSpy.mockImplementation(() => undefined)
    readSpy.mockImplementation(() => '{}')
  })

  it('starts with no pins rather than no field', () => {
    const inventory = manager.getOrCreate('player-1')
    // A field that is sometimes missing is a field every reader has to guard.
    expect(inventory.toolbarPins).toEqual({})
  })

  it('stores a pin the player actually owns, and writes it to disk', () => {
    const inventory = manager.getOrCreate('player-1')
    const owned = inventory.items[0].instanceId

    manager.setToolbarPins('player-1', { '2': owned })

    expect(manager.get('player-1')!.toolbarPins).toEqual({ '2': owned })
    expect(writeSpy).toHaveBeenCalled()
  })

  it('refuses a pin on an item the player does not hold', () => {
    manager.getOrCreate('player-1')

    manager.setToolbarPins('player-1', { '0': 'usr_not_mine_1234' })

    // The point of the whole write path: a pin map is client input, and a slot
    // naming something the player does not own is a toolbar slot nobody can clear.
    expect(manager.get('player-1')!.toolbarPins).toEqual({})
  })

  it('drops slot keys that are not slot indices', () => {
    const inventory = manager.getOrCreate('player-1')
    const owned = inventory.items[0].instanceId

    manager.setToolbarPins('player-1', {
      '-1': owned,
      '1.5': owned,
      'weapon': owned,
      '3': owned,
    })

    expect(Object.keys(manager.get('player-1')!.toolbarPins)).toEqual(['3'])
  })

  it('keeps only the first slot when one instance is claimed twice', () => {
    const inventory = manager.getOrCreate('player-1')
    const owned = inventory.items[0].instanceId

    manager.setToolbarPins('player-1', { '5': owned, '2': owned })

    // The toolbar cannot represent one item in two slots — it deletes the old entry
    // when pinning — so accepting both would store a map the UI cannot draw. The
    // LOWER slot wins, matching what the client does.
    expect(manager.get('player-1')!.toolbarPins).toEqual({ '2': owned })
  })

  it('drops non-string and empty pin values instead of storing them', () => {
    const inventory = manager.getOrCreate('player-1')
    const owned = inventory.items[0].instanceId

    manager.setToolbarPins('player-1', {
      '0': 42,
      '1': '',
      '2': owned,
    })

    expect(manager.get('player-1')!.toolbarPins).toEqual({ '2': owned })
  })

  it('ignores a pin map that is not an object', () => {
    manager.getOrCreate('player-1')

    manager.setToolbarPins('player-1', null)
    manager.setToolbarPins('player-1', ['0', 'usr_1'])
    manager.setToolbarPins('player-1', 'nope')

    expect(manager.get('player-1')!.toolbarPins).toEqual({})
  })

  it('clears a pin when the item is dropped, rather than leaving it pointing at the floor', () => {
    const inventory = manager.getOrCreate('player-1')
    const owned = inventory.items[0].instanceId
    manager.setToolbarPins('player-1', { '1': owned })

    manager.dropItem('player-1', owned)

    expect(manager.get('player-1')!.toolbarPins).toEqual({})
  })

  it('migrates a save written before pins existed', () => {
    // No `toolbarPins` key at all, which is every file written before this change.
    // `Object.entries(undefined)` is the kind of crash that only ever happens to
    // the player who has played longest.
    readSpy.mockImplementation(() => JSON.stringify({
      playerId: 'player-legacy',
      cols: 10,
      rows: 6,
      items: [],
      equipment: {},
      equippedWeapon: null,
      equippedArmor: null,
      version: 3,
    }))
    existsSpy.mockReturnValue(true)

    const fresh = new InventoryManager()
    const loaded = fresh.getOrCreate('player-legacy')

    expect(loaded.toolbarPins).toEqual({})
  })

  it('drops a pin whose item vanished from a migrated save', () => {
    readSpy.mockImplementation(() => JSON.stringify({
      playerId: 'player-stale',
      cols: 10,
      rows: 6,
      items: [],
      equipment: {},
      equippedWeapon: null,
      equippedArmor: null,
      toolbarPins: { '0': 'usr_long_gone' },
      version: 3,
    }))
    existsSpy.mockReturnValue(true)

    const fresh = new InventoryManager()
    expect(fresh.getOrCreate('player-stale').toolbarPins).toEqual({})
  })

  it('reports a changed event so a listener can react to a pin change', () => {
    const inventory = manager.getOrCreate('player-1')
    const seen: string[] = []
    manager.onChanged((payload) => seen.push(payload.action))

    manager.setToolbarPins('player-1', { '0': inventory.items[0].instanceId })

    expect(seen).toContain('set_toolbar_pins')
  })
})