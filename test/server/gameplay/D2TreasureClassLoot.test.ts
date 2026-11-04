import { describe, expect, it } from 'vitest'

import {
  rollD2TreasureClassDrops,
  buildD2TreasureClassRegistry,
  isValidD2TreasureClass,
} from '../../../server/src/gameplay/D2TreasureClassLoot'
import type { D2TreasureClass } from '@shared/contracts'

function makeTC(id: string, entries: D2TreasureClass['entries'], noDrop = 0): D2TreasureClass {
  return { id, entries, noDrop }
}

describe('D2TreasureClassLoot', () => {
  it('returns empty drops for an unknown TC id', () => {
    const registry = buildD2TreasureClassRegistry([])
    const drops = rollD2TreasureClassDrops(
      'does_not_exist',
      registry,
      10,
      { superior: 10, magic: 5, rare: 2, set: 1, unique: 0.5 },
      { x: 1, y: 2, z: 3 },
      () => 'wo_1',
      () => 0.5,
    )
    expect(drops).toEqual([])
  })

  it('rolls a known TC and produces a drop with the rolled quality', () => {
    const tc = makeTC('tc_basic', [{ item: 'weapon_knife', probability: 100, tc: 0, level: 0 }], 0)
    const registry = buildD2TreasureClassRegistry([tc])
    const drops = rollD2TreasureClassDrops(
      'tc_basic',
      registry,
      10,
      { superior: 0, magic: 0, rare: 0, set: 0, unique: 0 },
      { x: 1, y: 2, z: 3 },
      () => 'wo_42',
      () => 0.5,
    )
    expect(drops).toHaveLength(1)
    expect(drops[0].itemId).toBe('weapon_knife')
    expect(drops[0].quantity).toBe(1)
    expect(drops[0].quality).toBe('normal')
    expect(drops[0].worldObjectId).toBe('wo_42')
    expect(drops[0].sourceTableId).toBe('tc_basic')
    expect(drops[0].position).toEqual({ x: 1, y: 2, z: 3 })
  })

  it('respects noDrop: returns empty when the noDrop roll hits', () => {
    const tc = makeTC('tc_nodrop', [{ item: 'weapon_knife', probability: 100, tc: 0, level: 0 }], 100)
    const registry = buildD2TreasureClassRegistry([tc])
    const drops = rollD2TreasureClassDrops(
      'tc_nodrop',
      registry,
      10,
      { superior: 0, magic: 0, rare: 0, set: 0, unique: 0 },
      { x: 0, y: 0, z: 0 },
      () => 'wo_1',
      () => 0.5,
    )
    expect(drops).toEqual([])
  })

  it('skips entries whose level exceeds the monster level', () => {
    const tc = makeTC('tc_level', [
      { item: 'weapon_knife', probability: 100, tc: 0, level: 100 },
    ], 0)
    const registry = buildD2TreasureClassRegistry([tc])
    const drops = rollD2TreasureClassDrops(
      'tc_level',
      registry,
      5,
      { superior: 0, magic: 0, rare: 0, set: 0, unique: 0 },
      { x: 0, y: 0, z: 0 },
      () => 'wo_1',
      () => 0.5,
    )
    expect(drops).toEqual([])
  })

  it('isValidD2TreasureClass rejects malformed input', () => {
    expect(isValidD2TreasureClass(null)).toBe(false)
    expect(isValidD2TreasureClass({})).toBe(false)
    expect(isValidD2TreasureClass({ id: 'x', entries: [], noDrop: 5 })).toBe(true)
  })

  it('buildD2TreasureClassRegistry rejects duplicate ids', () => {
    const tc1 = makeTC('dup', [{ item: 'a', probability: 50, tc: 0, level: 0 }], 0)
    const tc2 = makeTC('dup', [{ item: 'b', probability: 50, tc: 0, level: 0 }], 0)
    expect(() => buildD2TreasureClassRegistry([tc1, tc2])).toThrow()
  })
})
