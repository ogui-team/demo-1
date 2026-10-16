import { describe, expect, it } from 'vitest'

import { planTomeEnhance, getTomeEnhancementLevel, toTomeInstance } from '../../../server/src/gameplay/TomeEnhancement'
import type { GridInventory, GridItem } from '../../../server/src/system/InventoryManager'
import { SOULSTONE_ITEM_ID } from '@shared/contracts'

function makeItem(
  instanceId: string,
  itemId: string,
  metadata?: Record<string, unknown>,
  quantity = 1,
): GridItem {
  return {
    instanceId,
    itemId,
    gridX: 0,
    gridY: 0,
    quantity,
    equipped: false,
    metadata,
  } as GridItem
}

function makeInventory(items: GridItem[]): GridInventory {
  return { items, version: 1 } as unknown as GridInventory
}

describe('TomeEnhancement', () => {
  it('enhances a tome by +1 and plans soulstone consumption', () => {
    const tome = makeItem('tome_1', 'tome_fireball', { enhancementLevel: 0 })
    const soulstone = makeItem('ss_1', SOULSTONE_ITEM_ID, undefined, 3)
    const inv = makeInventory([tome, soulstone])

    const plan = planTomeEnhance(inv, 'tome_1')
    expect(plan.ok).toBe(true)
    expect(plan.instanceId).toBe('tome_1')
    expect(plan.previousLevel).toBe(0)
    expect(plan.nextLevel).toBe(1)
    expect(plan.metadata?.enhancementLevel).toBe(1)
    expect(plan.consumeSoulstones).toEqual(['ss_1'])
    expect(plan.refusal).toBeNull()
  })

  it('refuses when tome is already at max enhancement', () => {
    const tome = makeItem('tome_1', 'tome_fireball', { enhancementLevel: 12 })
    const soulstone = makeItem('ss_1', SOULSTONE_ITEM_ID, undefined, 1)
    const inv = makeInventory([tome, soulstone])

    const plan = planTomeEnhance(inv, 'tome_1')
    expect(plan.ok).toBe(false)
    expect(plan.refusal).toBe('already-maxed')
    expect(plan.previousLevel).toBe(12)
    expect(plan.nextLevel).toBeNull()
    expect(plan.consumeSoulstones).toBeNull()
  })

  it('refuses when no soulstone is available', () => {
    const tome = makeItem('tome_1', 'tome_fireball', { enhancementLevel: 0 })
    const inv = makeInventory([tome])

    const plan = planTomeEnhance(inv, 'tome_1')
    expect(plan.ok).toBe(false)
    expect(plan.refusal).toBe('no-soulstone')
    expect(plan.previousLevel).toBe(0)
  })

  it('refuses when tome instance does not exist', () => {
    const soulstone = makeItem('ss_1', SOULSTONE_ITEM_ID, undefined, 1)
    const inv = makeInventory([soulstone])

    const plan = planTomeEnhance(inv, 'nonexistent')
    expect(plan.ok).toBe(false)
    expect(plan.refusal).toBe('tome-not-found')
  })

  it('consumes the largest soulstone stack first', () => {
    const tome = makeItem('tome_1', 'tome_fireball', { enhancementLevel: 0 })
    const ss1 = makeItem('ss_1', SOULSTONE_ITEM_ID, undefined, 1)
    const ss2 = makeItem('ss_2', SOULSTONE_ITEM_ID, undefined, 5)
    const inv = makeInventory([tome, ss1, ss2])

    const plan = planTomeEnhance(inv, 'tome_1')
    expect(plan.ok).toBe(true)
    expect(plan.consumeSoulstones).toEqual(['ss_2'])
  })

  it('reads enhancement level from grid item', () => {
    const tome = makeItem('tome_1', 'tome_fireball', { enhancementLevel: 7 })
    expect(getTomeEnhancementLevel(tome)).toBe(7)
    expect(getTomeEnhancementLevel(null)).toBe(0)
  })

  it('converts grid item to TomeInstance view', () => {
    const tome = makeItem('tome_1', 'tome_fireball', {
      enhancementLevel: 3,
      affixes: ['fast-cast'],
      colorTint: '#ffd700',
      minCharacterLevel: 40,
      previousOwner: 'PlayerX',
      acquiredAt: 1234567890,
    })
    const inst = toTomeInstance(tome)
    expect(inst.instanceId).toBe('tome_1')
    expect(inst.itemId).toBe('tome_fireball')
    expect(inst.enhancementLevel).toBe(3)
    expect(inst.maxEnhancement).toBe(12)
    expect(inst.colorTint).toBe('#ffd700')
    expect(inst.minCharacterLevel).toBe(40)
    expect(inst.previousOwner).toBe('PlayerX')
    expect(inst.acquiredAt).toBe(1234567890)
  })
})
