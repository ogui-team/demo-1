import { describe, expect, it } from 'vitest'
import { EQUIPMENT_SLOTS } from '@shared/contracts'
import {
  CELL,
  CELL_GAP,
  EQUIP_DOLL,
  EQUIP_DOLL_CHARACTER_COLUMN,
  EQUIP_DOLL_COLUMN_WIDTHS,
  EQUIP_DOLL_COLUMNS,
  EQUIP_DOLL_ROWS,
  EQUIP_DOLL_STAGE_HEIGHT,
  EQUIP_DOLL_STAGE_WIDTH,
  equipLayoutFor,
} from '@engine/ui/InventoryDollLayout'

/**
 * The paper doll's shape, asserted.
 *
 * Every failure here is one the panel CANNOT report: two slots on the same cell
 * draw on top of each other, and a slot past the last row draws outside the
 * stage and is clipped. Neither throws, neither logs, and both look like a broken
 * menu rather than like a layout bug — which is how the previous 4x5 table
 * shipped with an invisible row of empty slots and no character in the middle.
 */
describe('InventoryDollLayout', () => {
  const slots = EQUIPMENT_SLOTS

  it('places every slot in the equipment contract', () => {
    // A slot added to `@shared/contracts` and not to the doll renders through the
    // `equipLayoutFor` fallback instead, so this is the assertion that catches
    // it before a player sees a helm stacked on top of something else.
    const placed = Object.keys(EQUIP_DOLL).sort()
    expect(placed).toEqual([...slots].sort())
  })

  it('draws no two slots on the same cell', () => {
    const cells = new Map<string, string>()
    for (const slot of slots) {
      const { col, row, w, h } = equipLayoutFor(slot)
      for (let r = row; r < row + h; r += 1) {
        for (let c = col; c < col + w; c += 1) {
          const key = `${c},${r}`
          const owner = cells.get(key)
          expect(owner, `${slot} overlaps ${owner ?? ''} at ${key}`).toBeUndefined()
          cells.set(key, slot)
        }
      }
    }
  })

  it('keeps every slot inside the stage', () => {
    for (const slot of slots) {
      const { col, row, w, h } = equipLayoutFor(slot)
      expect(col, `${slot} starts left of the doll`).toBeGreaterThanOrEqual(0)
      expect(row, `${slot} starts above the doll`).toBeGreaterThanOrEqual(0)
      expect(col + w, `${slot} runs off the right edge`).toBeLessThanOrEqual(EQUIP_DOLL_COLUMNS)
      expect(row + h, `${slot} runs off the bottom edge`).toBeLessThanOrEqual(EQUIP_DOLL_ROWS)
    }
  })

  it('leaves the character visible between the head and the belt', () => {
    // The arrangement only reads as a paper doll if the figure is not behind a
    // slot for its whole height. The chest row is the one that has to be clear:
    // helm, amulet, belt and boots sit on the figure on purpose.
    const clearRows = new Set<number>()
    for (const slot of slots) {
      const { col, row, w, h } = equipLayoutFor(slot)
      const touchesCharacter =
        col <= EQUIP_DOLL_CHARACTER_COLUMN && col + w > EQUIP_DOLL_CHARACTER_COLUMN
      if (!touchesCharacter) continue
      for (let r = row; r < row + h; r += 1) clearRows.add(r)
    }
    // Row 2 is the chest. Row 5 is the margin under the boots.
    expect([...clearRows].sort((a, b) => a - b)).toEqual([0, 1, 3, 4])
  })

  it('sizes the stage from the same tracks the CSS grid uses', () => {
    const tracks = EQUIP_DOLL_COLUMN_WIDTHS.reduce((sum, w) => sum + w, 0)
    expect(EQUIP_DOLL_COLUMN_WIDTHS).toHaveLength(EQUIP_DOLL_COLUMNS)
    expect(EQUIP_DOLL_STAGE_WIDTH).toBeGreaterThan(tracks)
    expect(EQUIP_DOLL_STAGE_HEIGHT).toBe(CELL * EQUIP_DOLL_ROWS + CELL_GAP * (EQUIP_DOLL_ROWS - 1))
  })

  it('falls back to a cell the table leaves free', () => {
    // An unplaced slot has to land somewhere drawable, and that somewhere has to
    // be a cell nothing else claims — otherwise the "a new slot disappears"
    // failure becomes an "a new slot hides an existing one" failure.
    const fallback = equipLayoutFor('cloak' as never)
    expect(fallback).toEqual({ col: 0, row: 0, w: 1, h: 1 })
    for (const slot of slots) {
      const placed = equipLayoutFor(slot)
      const sharesCell = placed.col < fallback.col + fallback.w &&
        placed.col + placed.w > fallback.col &&
        placed.row < fallback.row + fallback.h &&
        placed.row + placed.h > fallback.row
      expect(sharesCell, `${slot} sits on the fallback cell`).toBe(false)
    }
  })
})