import { describe, expect, it, vi } from 'vitest'
import { InventoryGridManager } from '@engine/gameplay/systems/inventory/InventoryGridManager'

describe('InventoryGridManager class kits', () => {
  it('can seed the Frost Nova tome from the offline fallback catalog', async () => {
    const manager = new InventoryGridManager()

    await manager.initOffline('offline-arcanist', [
      'weapon_spiritSwarmStaff',
      'weapon_shotgun',
      'tome_frost_nova',
      'torch',
    ])

    expect(manager.getInventory()?.items.map((item) => item.itemId)).toEqual([
      'weapon_spiritSwarmStaff',
      'weapon_shotgun',
      'tome_frost_nova',
      'torch',
    ])
  })

  it('loads the selected character inventory through the connected socket', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))
    const manager = new InventoryGridManager()
    const inventory = {
      playerId: 'character-arcanist',
      cols: 10,
      rows: 6,
      items: [{
        instanceId: 'torch-character-arcanist',
        itemId: 'torch',
        gridX: 0,
        gridY: 0,
        quantity: 1,
        equipped: false,
      }],
      equipment: {},
      equippedWeapon: null,
      equippedArmor: null,
      toolbarPins: {},
      version: 1,
    }
    const sendRequest = vi.fn(() => {
      manager.handleMessage({ type: 'INVENTORY_SYNC', inventory })
      return true
    })
    manager.socket = {
      sendMove: () => true,
      sendEquip: () => true,
      sendDrop: () => true,
      sendRequest,
    }

    try {
      await manager.init('session-player')
      expect(sendRequest).toHaveBeenCalledOnce()
      expect(manager.getInventory()?.playerId).toBe('character-arcanist')
      expect(manager.getInventory()?.items.map((item) => item.itemId)).toEqual(['torch'])
      expect(manager.hasServerInventorySource()).toBe(true)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
