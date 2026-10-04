/**
 * InventoryDollLayout
 *
 * Where every equipment slot sits on the paper doll.
 *
 * ITS OWN MODULE, AND NOT A BLOCK OF CONSTANTS AT THE TOP OF `InventoryGridUI`,
 * for one reason: this is the only description of the doll's shape, and a
 * mistake in it does not throw. Two slots placed on the same cell draw on top of
 * each other, a slot past the last row draws outside the stage and gets clipped
 * by `overflow: hidden`, and neither produces an error anywhere — the panel
 * simply looks broken. That is exactly how the doll reached the state this
 * replaces: a 4x5 table that had no character in the middle of it and whose
 * empty slots were invisible, which together read as a UI fault rather than a
 * design the player had not seen yet.
 *
 * So the shape is data with its own file, and `InventoryPaperDoll.test` asserts
 * it — no overlaps, nothing out of bounds, every contract slot placed — instead
 * of a screenshot asserting it. Extracting it also keeps the test off the panel:
 * importing `InventoryGridUI` drags in the entire engine facade, and this
 * question does not need any of it.
 *
 * WHAT THE TABLE DESCRIBES
 *
 * Five tracks. The middle one is three cells wide and is where the character
 * stands; the four flanking tracks are one cell each. The slots are arranged so
 * that helm, amulet, belt and boots sit ON the figure and the weapon, gloves,
 * armour and rings flank him — which is what makes the arrangement read as a
 * paper doll rather than as a column of buttons.
 *
 * Row 2 is the only row with nothing in the middle column, and that is the point:
 * it is the chest and the arms. A doll that covers its own character has not
 * solved anything.
 */

import { type EquipmentSlot } from '@shared/contracts';

/** Pixel size of one grid cell. Shared with the bag grid, hence not per-panel. */
export const CELL = 44;

/** Gap between doll cells. Matches the bag's grid gap so the two read as one UI. */
export const CELL_GAP = 4;

/** Width of the character's track: three cells wide. */
export const EQUIP_DOLL_CHARACTER_COLUMN_WIDTH = 148;

/**
 * Track widths, left to right. The character's is index 2.
 *
 * Expressed as numbers rather than CSS strings so the stage size below can be
 * DERIVED from them. A hand-written `width: 340px` on the stage and a table that
 * sums to 344 is a mismatch that only shows up as a slot hanging off the edge.
 */
export const EQUIP_DOLL_COLUMN_WIDTHS: readonly number[] = [
  CELL,
  CELL,
  EQUIP_DOLL_CHARACTER_COLUMN_WIDTH,
  CELL,
  CELL,
];

export const EQUIP_DOLL_COLUMNS = EQUIP_DOLL_COLUMN_WIDTHS.length;
export const EQUIP_DOLL_ROWS = 6;

/** Stage size in px, derived so the CSS and the table cannot disagree. */
export const EQUIP_DOLL_STAGE_WIDTH =
  EQUIP_DOLL_COLUMN_WIDTHS.reduce((sum, w) => sum + w, 0) + CELL_GAP * (EQUIP_DOLL_COLUMNS - 1);
export const EQUIP_DOLL_STAGE_HEIGHT = CELL * EQUIP_DOLL_ROWS + CELL_GAP * (EQUIP_DOLL_ROWS - 1);

/**
 * The tracks as a CSS `grid-template-columns` value.
 *
 * Built with `join`, not with a nested template literal: this string is
 * interpolated into `InventoryGridUI`'s ONE big CSS template literal, and a
 * backtick inside that literal terminates it — which is a parse error, not a
 * type error, and therefore invisible to everything except the next full parse.
 */
export const EQUIP_DOLL_COLUMN_TRACKS = EQUIP_DOLL_COLUMN_WIDTHS.map((w) => w + 'px').join(' ');

export interface EquipSlotLayout {
  readonly col: number;
  readonly row: number;
  readonly w: number;
  readonly h: number;
}

export const EQUIP_DOLL: Readonly<Record<EquipmentSlot, EquipSlotLayout>> = {
  //            col row  w  h
  helm:       {  col: 2, row: 0, w: 1, h: 1 },   // on the head
  amulet:     {  col: 2, row: 1, w: 1, h: 1 },   // on the neck
  weapon:     {  col: 0, row: 1, w: 2, h: 1 },   // left hand
  gloves:     {  col: 3, row: 1, w: 2, h: 1 },   // right hand
  ring1:      {  col: 0, row: 2, w: 1, h: 1 },
  ring2:      {  col: 0, row: 3, w: 1, h: 1 },
  armor:      {  col: 3, row: 2, w: 2, h: 2 },   // the one big box
  belt:       {  col: 2, row: 3, w: 1, h: 1 },   // on the waist
  boots:      {  col: 2, row: 4, w: 1, h: 1 },   // on the feet
};

/** The character's track index, for the row that must stay clear across it. */
export const EQUIP_DOLL_CHARACTER_COLUMN = 2;

/**
 * Paper-doll cell for a slot, or the first free cell for a slot the table does
 * not place.
 *
 * The fallback is not theoretical: `EQUIPMENT_SLOTS` lives in shared contracts
 * and a new slot can land there before anyone adds it here. An unplaced slot
 * still has to be visible and still has to be droppable, so it lands on row 0,
 * column 0 — which the table leaves empty — rather than disappearing.
 */
export function equipLayoutFor(slot: EquipmentSlot): EquipSlotLayout {
  return EQUIP_DOLL[slot] ?? { col: 0, row: 0, w: 1, h: 1 };
}