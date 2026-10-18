/**
 * EntityRendererConstants.ts
 * ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
 *
 * Module-level constants formerly defined inline in EntityRenderer.ts.
 * No behaviour changes — every value is identical.
 */

import * as THREE from 'three';

/**
 * Role ids the primitive body knows how to dress.
 *
 * A frozen record rather than an enum: these are compared against a plain number
 * that arrived through the render component, and a local const enum would add
 * nothing but a cast at the one place the value enters this file.
 *
 * Mirrors `PackRole`'s numbering — see `RenderComponentData.enemyRole`.
 */
export const ENEMY_ROLE = {
  SWARMER: 0,
  TANK_BRUTE: 1,
  RANGED_KITER: 2,
  SUPPORT_SHAMAN: 3,
  FLYING_HARASSER: 4,
} as const;

/**
 * Reusable breadth-first queue for rig traversal.
 *
 * Module-level on purpose: `setOcclusionVisibility` runs per entity per frame,
 * and a fresh array per call would be exactly the garbage the occlusion pass is
 * built to avoid. One array, reset at entry.
 *
 * Not re-entrancy-safe by design — the sole caller walks one rig at a time and
 * never calls back into the renderer from inside the loop. A future caller that
 * does must pass its own queue; the parameter exists on the exported helpers in
 * `DriverOcclusionPass` for that reason.
 */
export const occlusionScanQueue: THREE.Object3D[] = [];
