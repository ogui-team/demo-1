// File: client/src/4-runtime/editor/tools/MarqueeSelection.ts
//
// Milestone 2 — screen-space marquee (rectangular) selection. Pure: the caller
// supplies a projection (world → screen) and the rect; this decides inclusion.
// No three.js / DOM dependency, so it is unit-testable.

export interface ScreenPoint { x: number; y: number }
export interface Rect { minX: number; minY: number; maxX: number; maxY: number }

export function normalizeRect(a: ScreenPoint, b: ScreenPoint): Rect {
  return {
    minX: Math.min(a.x, b.x),
    minY: Math.min(a.y, b.y),
    maxX: Math.max(a.x, b.x),
    maxY: Math.max(a.y, b.y),
  };
}

export function rectContainsPoint(rect: Rect, p: ScreenPoint): boolean {
  return p.x >= rect.minX && p.x <= rect.maxX && p.y >= rect.minY && p.y <= rect.maxY;
}

export type SelectionTest = 'inclusive' | 'exclusive';

/**
 * Select items whose projected screen position falls in the rect.
 *  - inclusive: the item's point is inside the rect.
 *  - exclusive: the item's point is OUTSIDE the rect (deselect-in-rect).
 * `project` returns null for items behind the camera / off-screen — skipped.
 */
export function selectInRect<T>(
  items: readonly T[],
  rect: Rect,
  project: (item: T) => ScreenPoint | null,
  test: SelectionTest = 'inclusive',
): T[] {
  const out: T[] = [];
  for (const item of items) {
    const p = project(item);
    if (!p) continue;
    const inside = rectContainsPoint(rect, p);
    if (test === 'inclusive' ? inside : !inside) out.push(item);
  }
  return out;
}