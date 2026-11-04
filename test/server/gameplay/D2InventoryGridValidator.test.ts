import { describe, expect, it } from 'vitest'

import {
  d2ValidatePlacement,
  d2ValidateMove,
  d2OccupiedCells,
  d2GridSizeFromInventory,
} from '../../../server/src/gameplay/D2InventoryGridValidator'
import type { D2InventoryLike, D2PlacedItem } from '../../../server/src/gameplay/D2InventoryGridValidator'
import type { D2ItemFootprint } from '@shared/contracts'

function makeInv(cols: number, rows: number, items: D2PlacedItem[] = []): D2InventoryLike {
  return { cols, rows, items }
}

const fp1x1: D2ItemFootprint = { w: 1, h: 1 }
const fp2x2: D2ItemFootprint = { w: 2, h: 2 }

describe('D2InventoryGridValidator', () => {
  it('allows placement in an empty grid', () => {
    const inv = makeInv(4, 4)
    expect(d2ValidatePlacement(inv, fp1x1, 0, 0)).toBe(true)
    expect(d2ValidatePlacement(inv, fp2x2, 0, 0)).toBe(true)
  })

  it('rejects out-of-bounds placement', () => {
    const inv = makeInv(4, 4)
    expect(d2ValidatePlacement(inv, fp1x1, 4, 0)).toBe(false)
    expect(d2ValidatePlacement(inv, fp2x2, 3, 3)).toBe(false)
    expect(d2ValidatePlacement(inv, fp1x1, -1, 0)).toBe(false)
  })

  it('rejects overlapping placement', () => {
    const items: D2PlacedItem[] = [{ instanceId: 'a', x: 0, y: 0, footprint: fp2x2 }]
    const inv = makeInv(4, 4, items)
    expect(d2ValidatePlacement(inv, fp1x1, 0, 0)).toBe(false)
    expect(d2ValidatePlacement(inv, fp1x1, 1, 1)).toBe(false)
    expect(d2ValidatePlacement(inv, fp1x1, 2, 0)).toBe(true)
  })

  it('excludes the moved item from occupancy', () => {
    const items: D2PlacedItem[] = [{ instanceId: 'a', x: 0, y: 0, footprint: fp2x2 }]
    const inv = makeInv(4, 4, items)
    // Moving 'a' to (2,2) must not collide with itself.
    expect(d2ValidatePlacement(inv, fp2x2, 2, 2, 'a')).toBe(true)
    expect(d2ValidatePlacement(inv, fp2x2, 0, 0, 'a')).toBe(true)
  })

  it('d2ValidateMove returns false for unknown instance', () => {
    const inv = makeInv(4, 4)
    expect(d2ValidateMove(inv, 'nope', fp1x1, 0, 0)).toBe(false)
  })

  it('d2ValidateMove validates a real move', () => {
    const items: D2PlacedItem[] = [{ instanceId: 'a', x: 0, y: 0, footprint: fp1x1 }]
    const inv = makeInv(4, 4, items)
    expect(d2ValidateMove(inv, 'a', fp1x1, 1, 1)).toBe(true)
    expect(d2ValidateMove(inv, 'a', fp1x1, 0, 0)).toBe(true)
  })

  it('d2OccupiedCells excludes the given instance', () => {
    const items: D2PlacedItem[] = [{ instanceId: 'a', x: 0, y: 0, footprint: fp2x2 }]
    const inv = makeInv(4, 4, items)
    const occ = d2OccupiedCells(inv, 'a')
    expect(occ.size).toBe(0)
    const occ2 = d2OccupiedCells(inv, null)
    expect(occ2.size).toBe(4)
  })

  it('d2GridSizeFromInventory maps cols/rows', () => {
    const inv = makeInv(10, 6)
    expect(d2GridSizeFromInventory(inv)).toEqual({ w: 10, h: 6 })
  })
})
