/**
 * WallOpeningComponent — a wall (box) with a rectangular opening cut out of it.
 *
 * The deterministic split lives in `wallOpening.ts`; this is the ECS data that
 * a `wall_with_opening` prefab carries. `WallOpeningSystem` reads it and builds
 * the solid segments + frame (+ optional door) at spawn. The wall is centred on
 * X, base at y=0; `opening.x` is measured from the wall's LEFT edge.
 */

export interface WallOpeningComponent {
  type: 'wallOpening';
  wall: { width: number; height: number; depth: number };
  opening: { x: number; width: number; height: number; sill: number };
  /** Build a frame around the opening (presence enables it). */
  frame?: { thickness?: number; margin?: number; color?: number };
}

export function createWallOpeningComponent(
  config: Omit<WallOpeningComponent, 'type'>,
): WallOpeningComponent {
  return { type: 'wallOpening', ...config };
}