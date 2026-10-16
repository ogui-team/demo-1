/**
 * ServerInventoryWriter — the switch that makes loot pickable.
 *
 * The test that matters is the stacking one. `InventoryManager.giveItem` merges
 * quantities, and the record it pushes has no `metadata`. Crediting a +12 sword
 * into an inventory already holding three +0 swords therefore produces ONE
 * quantity-4 sword with no enhancement level: the roll happened, the drop was
 * consumed, and the smith's result is gone. No error anywhere. That is a silent
 * economy bug, and it is invisible in a playtest because the player sees "I got
 * the sword".
 */

import { describe, expect, it } from 'vitest'
import {
  creditItem,
  MAX_ENHANCEMENT_LEVEL,
  type ServerInventoryWriterPorts,
} from '../../server/src/gameplay/ServerInventoryWriter'

interface Recorded {
  kind: 'plain' | 'instance'
  playerId: string
  itemId: string
  quantity: number
  metadata?: Record<string, unknown>
}

function makePorts(overrides: Partial<ServerInventoryWriterPorts> = {}) {
  const calls: Recorded[] = []
  const ports: ServerInventoryWriterPorts = {
    givePlain: (playerId, itemId, quantity) => {
      calls.push({ kind: 'plain', playerId, itemId, quantity })
      return { ok: true, inventory: {} as never }
    },
    giveInstance: (playerId, itemId, quantity, metadata) => {
      calls.push({
        kind: 'instance',
        playerId,
        itemId,
        quantity,
        metadata: metadata as unknown as Record<string, unknown>,
      })
      return { ok: true, inventory: {} as never }
    },
    ...overrides,
  }
  return { ports, calls }
}

describe('creditItem', () => {
  it('credits a plain item through the stacking path', () => {
    const { ports, calls } = makePorts()
    const ok = creditItem({ playerId: 'p1', itemId: 'ammo_9mm', quantity: 12 }, ports)

    expect(ok).toBe(true)
    // Ammunition has no per-instance state, so merging is correct and cheaper.
    expect(calls).toEqual([{ kind: 'plain', playerId: 'p1', itemId: 'ammo_9mm', quantity: 12 }])
  })

  it('NEVER stacks an item that carries an enhancement level', () => {
    // The whole reason this file exists. A stacked +12 becomes a +0.
    const { ports, calls } = makePorts()
    const ok = creditItem(
      { playerId: 'p1', itemId: 'weapon_pistol', quantity: 1, metadata: { enhancementLevel: 12 } },
      ports,
    )

    expect(ok).toBe(true)
    expect(calls[0].kind).toBe('instance')
    expect(calls[0].metadata).toMatchObject({ enhancementLevel: 12 })
  })

  it('gives a level-zero instance its own record', () => {
    // Absent level and level 0 mean different things: absent is "no metadata,
    // may stack", 0 is "a distinct +0 weapon". Collapsing them would make a
    // freshly rolled +0 sword stack into a pile of junk.
    const { ports, calls } = makePorts()
    creditItem(
      { playerId: 'p1', itemId: 'weapon_pistol', quantity: 1, metadata: { enhancementLevel: 0 } },
      ports,
    )

    expect(calls[0].kind).toBe('instance')
  })

  it('gives a corrupted item its own record', () => {
    const { ports, calls } = makePorts()
    creditItem(
      { playerId: 'p1', itemId: 'weapon_rifle', quantity: 1, metadata: { isCorrupted: true } },
      ports,
    )

    expect(calls[0].kind).toBe('instance')
  })

  it('gives an item with affixes its own record', () => {
    const { ports, calls } = makePorts()
    creditItem(
      { playerId: 'p1', itemId: 'weapon_rifle', quantity: 1, metadata: { affixes: ['cursed'] } },
      ports,
    )

    expect(calls[0].kind).toBe('instance')
  })

  it('gives an item carrying only a source table its own record', () => {
    // Provenance alone forces a distinct record. It is metadata that changes
    // what the item IS, and a merged stack would have one provenance for
    // several rolls.
    const { ports, calls } = makePorts()
    creditItem(
      { playerId: 'p1', itemId: 'weapon_pistol', quantity: 1, metadata: { sourceTableId: 'loot_high' } },
      ports,
    )

    expect(calls[0].kind).toBe('instance')
  })

  it('returns false and credits nothing when the level is out of range', () => {
    // Rejected, NOT clamped. A clamp would hide the bug; a rejection leaves the
    // drop on the ground where it can be re-rolled, and fails loudly.
    for (const level of [-1, MAX_ENHANCEMENT_LEVEL + 1, 12.5]) {
      const { ports, calls } = makePorts()
      const ok = creditItem(
        { playerId: 'p1', itemId: 'weapon_pistol', quantity: 1, metadata: { enhancementLevel: level } },
        ports,
      )

      expect(ok).toBe(false)
      expect(calls).toHaveLength(0)
    }
  })

  it('returns false when the inventory is full, so the drop survives', () => {
    // The caller consumes the drop only on true. Returning false here is what
    // leaves the loot on the ground to be retried after a slot frees up.
    const { ports } = makePorts({
      giveInstance: () => ({ ok: false, reason: 'Inventory full', inventory: {} as never }),
    })

    const ok = creditItem(
      { playerId: 'p1', itemId: 'weapon_pistol', quantity: 1, metadata: { enhancementLevel: 7 } },
      ports,
    )

    expect(ok).toBe(false)
  })

  it('returns false when the plain path fails', () => {
    const { ports } = makePorts({
      givePlain: () => ({ ok: false, reason: 'Inventory full', inventory: {} as never }),
    })

    expect(creditItem({ playerId: 'p1', itemId: 'ammo_9mm', quantity: 1 }, ports)).toBe(false)
  })

  it('normalises a fractional or negative quantity to at least one', () => {
    const { ports, calls } = makePorts()
    creditItem({ playerId: 'p1', itemId: 'ammo_9mm', quantity: 0 }, ports)
    creditItem({ playerId: 'p1', itemId: 'ammo_9mm', quantity: -5 }, ports)
    creditItem({ playerId: 'p1', itemId: 'ammo_9mm', quantity: 2.9 }, ports)

    expect(calls.map((call) => call.quantity)).toEqual([1, 1, 2])
  })

  it('rejects a non-finite quantity', () => {
    // `Math.max(1, Math.floor(NaN))` is NaN, and NaN quantity would be written
    // straight into the grid.
    const { ports, calls } = makePorts()
    const ok = creditItem({ playerId: 'p1', itemId: 'ammo_9mm', quantity: Number.NaN }, ports)

    expect(ok).toBe(false)
    expect(calls).toHaveLength(0)
  })

  it('accepts the maximum level the smith can roll', () => {
    const { ports, calls } = makePorts()
    const ok = creditItem(
      { playerId: 'p1', itemId: 'weapon_pistol', quantity: 1, metadata: { enhancementLevel: MAX_ENHANCEMENT_LEVEL } },
      ports,
    )

    expect(ok).toBe(true)
    expect(calls[0].kind).toBe('instance')
  })
})
