import { describe, expect, it } from 'vitest'
import { InventoryGridManager } from '@engine/gameplay/systems/inventory/InventoryGridManager'

describe('InventoryGridManager class kits', () => {
  it('can seed the Frost Nova tome from the offline fallback catalog', async () => {
    const manager = new InventoryGridManager()

    await manager.initOffline('offline-arcanist', [
      'weapon_spiritSwarmStaff',
      'weapon_shotgun',
      'tome_frost_nova',
    ])

    expect(manager.getInventory()?.items.map((item) => item.itemId)).toEqual([
      'weapon_spiritSwarmStaff',
      'weapon_shotgun',
      'tome_frost_nova',
    ])
  })
})
