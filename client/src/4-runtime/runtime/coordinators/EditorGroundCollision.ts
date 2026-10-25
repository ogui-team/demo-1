import * as THREE from 'three';

import type { TerrainHeightSampler } from '@engine/3-network/network/CollisionAuthoritySystem';
import { editorTerrainHeight } from './ClientWorldRuntimeCoordinatorLevelBuilders';

/**
 * The slice of the collision authority this module needs.
 *
 * Structural on purpose: the caller passes the live `CollisionAuthoritySystem`,
 * and a test can pass the real one without the module having to know how it is
 * constructed. Two methods is the whole contract.
 */
export interface EditorGroundCollisionPort {
  clearStaticLayout(sessionId?: string): void;
  setTerrainHeightSampler(sampler: TerrainHeightSampler | null): void;
}

/**
 * Publishes an authored ground group as the world's collision floor.
 *
 * THE BUG THIS EXISTS FOR
 * -----------------------
 * The editor's default world is 500 m across. Entering play installed the
 * `freeplay_test` collision layout — a 28 m arena with walls at ±14 m — because
 * that is the layout the freeplay branch has always named. Two separate ways for
 * that to be wrong, and both were live:
 *
 *   - the floor was 28 m wide, so past 14 m the player had nothing under them and
 *     fell; and
 *   - the four walls at ±14 m fenced a player who could see the whole valley into
 *     a box in its middle.
 *
 * A LAYOUT IS A TABLE ENTRY, A WORLD IS GEOMETRY. The floor of an authored world
 * is the ground mesh itself, and the ground mesh is a displaced plane whose
 * height came from a pure function — `editorTerrainHeight`. So the honest answer
 * to "where do I stand" is that function, not a box that has to guess how big the
 * world is. Registering it as the terrain sampler gives the capsule the SAME
 * surface the renderer drew, from the same source, which is what keeps the two in
 * step when the terrain constants change.
 *
 * The static layout is cleared rather than patched: its boxes were baked for
 * another map, its walls are the ones that fenced the player in, and there is no
 * subset of a 28 m arena that describes a 500 m valley. Clearing also drops
 * `staticLayout.bounds`, which is the OTHER thing that would still have refused
 * to let the player leave ±14 m (see `CollisionAuthoritySystem.isPositionValid`).
 *
 * The walkable region is the ground mesh's own footprint, so a player who walks
 * to the rim is stopped by the edge of the world instead of stepping off it.
 */
export function publishEditorGroundCollision(
  collision: EditorGroundCollisionPort,
  ground: THREE.Object3D,
): { halfWidth: number; halfDepth: number } {
  const bounds = new THREE.Box3().setFromObject(ground);
  const minX = bounds.min.x;
  const maxX = bounds.max.x;
  const minZ = bounds.min.z;
  const maxZ = bounds.max.z;
  const halfWidth = (maxX - minX) / 2;
  const halfDepth = (maxZ - minZ) / 2;

  collision.clearStaticLayout('editor_world');
  collision.setTerrainHeightSampler({
    sample: (x, z) => editorTerrainHeight(x, z),
    // Exactly the mesh's extent, not a padded guess: outside it there is no
    // ground to stand on, and "no ground" has to be a refusal rather than a
    // fall. A player who reaches the rim is held at the rim.
    isWalkable: (x, z) => x >= minX && x <= maxX && z >= minZ && z <= maxZ,
  });

  return { halfWidth, halfDepth };
}
