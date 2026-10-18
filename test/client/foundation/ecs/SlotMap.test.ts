import { describe, expect, it } from 'vitest'
import { SlotMap } from '@engine/0-foundation/ecs/SlotMap'
import {
  packHandle,
  handleSlot,
  handleGeneration,
  INVALID_HANDLE,
} from '@engine/0-foundation/ecs/GenerationalHandle'

describe('GenerationalHandle packing', () => {
  it('packs and unpacks slot/generation', () => {
    const h = packHandle(42, 3)
    expect(handleSlot(h)).toBe(42)
    expect(handleGeneration(h)).toBe(3)
    expect(h).not.toBe(INVALID_HANDLE)
  })
})

describe('SlotMap', () => {
  it('spawns handles and resolves them', () => {
    const map = new SlotMap(64)
    const a = map.spawn()
    const b = map.spawn()
    expect(a).not.toBe(INVALID_HANDLE)
    expect(b).not.toBe(INVALID_HANDLE)
    expect(a).not.toBe(b)
    expect(map.resolve(a)).toBeGreaterThanOrEqual(0)
    expect(map.resolve(b)).toBeGreaterThanOrEqual(0)
    expect(map.count).toBe(2)
  })

  it('fails stale handle after despawn+reuse', () => {
    const map = new SlotMap(4)
    const a = map.spawn() // slot 0
    map.despawn(a)
    const b = map.spawn() // reuse slot 0, gen incremented
    expect(map.isAlive(a)).toBe(false)
    expect(map.resolve(a)).toBe(-1)
    expect(map.isAlive(b)).toBe(true)
    expect(map.count).toBe(1)
  })

  it('returns INVALID_HANDLE when full', () => {
    const map = new SlotMap(2)
    map.spawn(); map.spawn()
    expect(map.spawn()).toBe(INVALID_HANDLE)
  })

  it('supports swap-and-pop contraction', () => {
    const map = new SlotMap(8)
    const ids = [map.spawn(), map.spawn(), map.spawn()]
    map.despawn(ids[1])
    expect(map.count).toBe(2)
    expect(map.isAlive(ids[0])).toBe(true)
    expect(map.isAlive(ids[2])).toBe(true)
  })
})
