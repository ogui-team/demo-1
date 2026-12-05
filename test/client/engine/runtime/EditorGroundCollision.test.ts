//
// The 500 m editor world used to enter play with the `freeplay_test` collision
// layout, which is a 28 m arena with walls at ±14 m. Two separate failures came
// out of that single naming, and this file pins both against the REAL collision
// authority and the REAL ground builder:
//
//   1. past 14 m there was no floor, so the player fell, and
//   2. the four walls fenced a player who could see the whole valley.
//
// Both are asserted from the state BEFORE the fix first, so a future regression
// cannot pass by simply never reproducing the bug.

import { describe, expect, it } from 'vitest';

import { CollisionAuthoritySystem } from '@engine/3-network/network/CollisionAuthoritySystem';
import {
  createEditorGroundGroup,
  editorTerrainHeight,
} from '@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorLevelBuilders';
import { publishEditorGroundCollision } from '@engine/4-runtime/runtime/coordinators/EditorGroundCollision';

const RADIUS = 0.4;
const HEIGHT = 2; // full player height; the authority halves it for the feet

/** The play path's own layout, installed exactly as `GameLaunchCoordinator` does. */
function withPlayLayout(): CollisionAuthoritySystem {
  const collision = new CollisionAuthoritySystem();
  collision.setStaticLayout('freeplay_test', 'freeplay_test');
  return collision;
}

/** A standing pose on the world's surface at (x, z). */
function standingAt(x: number, z: number): { x: number; y: number; z: number } {
  return { x, y: editorTerrainHeight(x, z) + HEIGHT / 2, z };
}

describe('the authored world publishes its own collision floor', () => {
  it('reproduces the bug: the freeplay arena refuses ground that is visible', () => {
    const collision = withPlayLayout();

    // A prop placed in the middle of the valley the user can see.
    expect(collision.isPositionValid(standingAt(181, 128), RADIUS, { height: HEIGHT })).toBe(false);
    expect(collision.findFloorY({ ...standingAt(181, 128), y: 40 }, RADIUS, HEIGHT / 2)).toBeNull();
  });

  it('stands the player anywhere on the world, at the height the mesh was displaced by', () => {
    const collision = withPlayLayout();
    publishEditorGroundCollision(collision, createEditorGroundGroup());

    for (const [x, z] of [[0, 0], [100, 0], [181, 128], [-240, 30]] as const) {
      const pose = standingAt(x, z);
      expect(collision.isPositionValid(pose, RADIUS, { height: HEIGHT })).toBe(true);
      const floor = collision.findFloorY({ ...pose, y: pose.y + 20 }, RADIUS, HEIGHT / 2);
      expect(floor).toBeCloseTo(editorTerrainHeight(x, z), 6);
    }
  });

  it('removes the arena walls instead of fencing the valley', () => {
    const collision = withPlayLayout();
    publishEditorGroundCollision(collision, createEditorGroundGroup());

    // The old wall at z = +14 is 28 m long and 3.5 m tall; walking through where
    // it used to be must be legal, and so must a lap of the flat centre.
    expect(collision.isPositionValid(standingAt(0, 20), RADIUS, { height: HEIGHT })).toBe(true);
    expect(collision.isPositionValid(standingAt(60, -60), RADIUS, { height: HEIGHT })).toBe(true);
    // `hasStaticLayout` is private; name the one field the assertion reads and
    // cross the boundary through `unknown` instead of widening the production type.
    expect((collision as unknown as { hasStaticLayout: boolean }).hasStaticLayout).toBe(false);
  });

  it('holds the player at the rim rather than letting them walk off the world', () => {
    const collision = withPlayLayout();
    const footprint = publishEditorGroundCollision(collision, createEditorGroundGroup());

    // The group is 500 m across: the walkable region is the mesh, not a guess.
    expect(footprint).toEqual({ halfWidth: 250, halfDepth: 250 });

    const outside = 250 + 1;
    expect(collision.isPositionValid(standingAt(outside, 0), RADIUS, { height: HEIGHT })).toBe(false);
    expect(collision.isPositionValid(standingAt(0, -outside), RADIUS, { height: HEIGHT })).toBe(false);
    // And no floor is offered out there, so nothing can stand on a phantom plane.
    expect(collision.findFloorY({ x: outside, y: 20, z: 0 }, RADIUS, HEIGHT / 2)).toBeNull();
  });
});
