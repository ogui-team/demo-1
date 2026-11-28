/**
 * wallOpening — the deterministic core of the modular opening tool.
 *
 * Given a wall (a box) and a rectangular opening, split the wall into the
 * solid segments that remain: left, right, top (lintel) and, if the opening has
 * a sill, bottom. No CSG, no deps — just arithmetic, so it is deterministic and
 * testable. The caller turns each segment into a box mesh (static) and drops a
 * door frame + door into the opening.
 *
 * Convention: the wall is centred on X (x ∈ [-W/2, +W/2]), its base at y = 0,
 * and `opening.x` is measured from the wall's LEFT edge (0..W). All returned
 * positions are local to the wall's origin (centre-X, base-Y).
 */

export interface WallBounds {
  width: number;
  height: number;
  depth: number;
}

export interface OpeningRect {
  /** Offset of the opening's left edge from the wall's left edge (0..width). */
  x: number;
  width: number;
  height: number;
  /** Height of the opening's bottom above the wall base (0 = a doorway to the floor). */
  sill: number;
}

export interface WallSegment {
  name: 'wall_left' | 'wall_right' | 'wall_top' | 'wall_bottom';
  size: { width: number; height: number; depth: number };
  /** Local position of the segment's centre (wall centred on X, base at y=0). */
  position: { x: number; y: number; z: number };
}

const EPS = 1e-6;

export function computeWallSegments(wall: WallBounds, opening: OpeningRect): WallSegment[] {
  const W = wall.width;
  const H = wall.height;
  const D = wall.depth;
  const left = opening.x;
  const right = opening.x + opening.width;
  const bottom = opening.sill;
  const top = opening.sill + opening.height;

  const segments: WallSegment[] = [];
  const push = (
    name: WallSegment['name'],
    x0: number,
    x1: number,
    y0: number,
    y1: number,
  ): void => {
    const w = x1 - x0;
    const h = y1 - y0;
    if (w <= EPS || h <= EPS) return; // nothing solid here
    segments.push({
      name,
      size: { width: w, height: h, depth: D },
      position: { x: (x0 + x1) / 2 - W / 2, y: (y0 + y1) / 2, z: 0 },
    });
  };

  push('wall_left', 0, left, 0, H);
  push('wall_right', right, W, 0, H);
  push('wall_top', left, right, top, H);
  push('wall_bottom', left, right, 0, bottom);

  return segments;
}