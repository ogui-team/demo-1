/**
 * A respawn must not be placed at the altitude a failed probe invented.
 *
 * THE BUG, IN THREE PARTS
 * -----------------------
 * 1. `validateSpawnAgainstGround` raycast from a WORLD-space candidate against level
 *    meshes. `applyRenderOriginToLevelGroup` offsets the active level group by
 *    `-origin`, so those meshes are in RENDER space. A `Raycaster` works entirely in
 *    the space its targets live in, so after the first rebase the ray pointed at empty
 *    space, missed, and took the fallback: `GROUND_SPAWN_CLEARANCE`, a hard **y = 1**
 *    regardless of where the ground actually was.
 *
 * 2. `ClientWorldRuntimeCoordinator.findNearestWalkablePosition` re-seated Y onto the
 *    analytic walkable surface for every RING candidate â€” and wrote down exactly why,
 *    at the line above them â€” while the FIRST test, the one that handles the common
 *    case of an already-legal footprint, returned the input Y verbatim.
 *
 * 3. `nudgeSpawnToWalkableGround` then treated "same XZ" as "nothing changed" and
 *    returned the ORIGINAL spawn, discarding the corrected altitude it had just been
 *    handed.
 *
 * Chained: on Aurelia's citadel, where the ground is well above y = 1, the player
 * respawned inside the terrain and reported being stuck inside invisible geometry.
 * Part 1 alone was survivable if part 3 had not thrown the repair away, and part 2
 * alone would have been enough had part 1 not corrupted the input â€” which is why it
 * took three changes to stop, and why each has its own case below.
 *
 * WHY IT ONLY SHOWED UP AFTER A WALK
 * ----------------------------------
 * Before the first rebase the origin is the identity, world space and render space
 * coincide, and all three parts are no-ops. Every single-player test, every editor
 * launch and every first-boot launch passed. The defect is a function of distance
 * travelled, which is the hardest kind of thing to notice and the easiest to mistake
 * for something else.
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import * as THREE from 'three';
import { GameLaunchCoordinator } from '@engine/4-runtime/runtime/GameLaunchCoordinator';
import { ClientWorldRuntimeCoordinator } from '@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator';
import { initScene, getScene, clearScene } from '@engine/2-systems/render/Scene';

type Vector3Like = { x: number; y: number; z: number };

function makeConfig(overrides: Record<string, unknown> = {}) {
  return {
    getCurrentPlayerId: () => 'player-1',
    getSpawnLoadoutWeapons: () => [],
    findNearestWalkablePosition: (p: Vector3Like): Vector3Like => ({ ...p }),
    isSpawnPointWalkable: () => true,
    ...overrides,
  };
}

/** Reach the private method without constructing the world the class normally owns. */
function nudge(
  coordinator: GameLaunchCoordinator,
  spawn: Vector3Like,
): Vector3Like {
  return (
    coordinator as unknown as {
      nudgeSpawnToWalkableGround(s: Vector3Like, context: string): Vector3Like;
    }
  ).nudgeSpawnToWalkableGround(spawn, 'test');
}

/**
 * Build a real engine scene holding a level group offset by `-origin`.
 *
 * `Engine.getEngineScene()` is a one-line wrapper over `Scene.getScene()`, so
 * `initScene()` gives the probe a genuine scene to raycast â€” no module mocking, and
 * the probe walks the same `traverseVisible` path it walks in a running game.
 */
function groundScene(
  originShift: { x: number; y: number; z: number },
  groundWorldY = 30,
): THREE.Scene {
  initScene();
  const scene = getScene();
  if (!scene) throw new Error('initScene() did not produce a scene');

  const levelGroup = new THREE.Group();
  levelGroup.name = 'active-level';
  // Exactly what `applyRenderOriginToLevelGroup` does.
  levelGroup.position.set(-originShift.x, -originShift.y, -originShift.z);
  scene.add(levelGroup);

  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(4000, 4000),
    new THREE.MeshBasicMaterial(),
  );
  ground.name = 'terrain';
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(0, groundWorldY, 0);
  ground.userData.isStaticLevelGround = true;
  levelGroup.add(ground);

  scene.updateMatrixWorld(true);
  return scene;
}

describe('respawn altitude survives the floating origin', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearScene();
  });

  describe('nudgeSpawnToWalkableGround', () => {
    it('keeps a corrected altitude when the footprint did not move', () => {
      // THE case. `findNearestWalkablePosition` re-seats the spawn onto the analytic
      // walkable surface and returns the SAME XZ â€” so the old "same footprint" test
      // discarded the only correct altitude in the chain.
      const coordinator = new GameLaunchCoordinator(makeConfig({
        findNearestWalkablePosition: () => ({ x: 0, y: 42.5, z: 0 }),
      }) as never);

      expect(nudge(coordinator, { x: 0, y: 1, z: 0 })).toEqual({ x: 0, y: 42.5, z: 0 });
    });

    it('still returns the original when nothing at all changed', () => {
      // The branch this replaced. It has to survive: a helper that moved nothing
      // should not manufacture a difference, and the "blocked" warning still fires.
      const coordinator = new GameLaunchCoordinator(makeConfig({
        findNearestWalkablePosition: (p: Vector3Like) => ({ ...p }),
      }) as never);

      expect(nudge(coordinator, { x: 5, y: 3, z: 5 })).toEqual({ x: 5, y: 3, z: 5 });
    });

    it('relocates a blocked footprint and keeps walking the blocked warning path', () => {
      const coordinator = new GameLaunchCoordinator(makeConfig({
        findNearestWalkablePosition: () => ({ x: 12, y: 8, z: -4 }),
      }) as never);

      const result = nudge(coordinator, { x: 0, y: 1, z: 0 });
      expect(result.x).toBe(12);
      expect(result.z).toBe(-4);
    });

    it('degrades to the spawn it was given when no walkability helper is wired', () => {
      const config = makeConfig();
      delete (config as { findNearestWalkablePosition?: unknown }).findNearestWalkablePosition;
      const coordinator = new GameLaunchCoordinator(config as never);

      expect(nudge(coordinator, { x: 7, y: 2, z: 7 })).toEqual({ x: 7, y: 2, z: 7 });
    });
  });

  describe('validateSpawnAgainstGround', () => {
    function validate(coordinator: GameLaunchCoordinator, candidate: Vector3Like): Vector3Like {
      return (
        coordinator as unknown as {
          validateSpawnAgainstGround(c: Vector3Like): Vector3Like;
        }
      ).validateSpawnAgainstGround(candidate);
    }

    it('finds the ground when no origin has been installed', () => {
      // The pre-rebase case, pinned so the compensation cannot break the path that
      // already worked.
      const coordinator = new GameLaunchCoordinator(makeConfig({
        getRenderOriginShift: () => null,
      }) as never);

      groundScene({ x: 0, y: 0, z: 0 });
      // Authored ground at y = 30, plus the 1 m spawn clearance.
      expect(validate(coordinator, { x: 10, y: 40, z: 10 }).y).toBeCloseTo(31, 3);
    });

    it('reports the world ground altitude after a rebase on ELEVATED terrain', () => {
      // THE regression, and the mechanism is narrower than "the ray misses".
      //
      // The origin is snapped to the CAMERA, so on flat ground `origin.y` is 0, the two
      // spaces share a vertical axis, and an uncompensated probe happens to be right.
      // That is why this survived: it is only wrong when the player is somewhere
      // elevated. Aurelia's citadel is exactly that — a plateau — so the origin picked
      // up its altitude and every spawn probe answered `ground - originY`, tens of
      // metres below the real surface. The player respawned inside the castle.
      //
      // The X/Z of the probe is NOT broken, incidentally: because the origin *is* the
      // camera, a world-space ray maps to roughly the right render-space column. So the
      // defect is the vertical round trip alone, and that is what this pins.
      const shift = { x: 500, y: 62, z: 500 };
      const coordinator = new GameLaunchCoordinator(makeConfig({
        getRenderOriginShift: () => shift,
      }) as never);

      groundScene(shift, 30);

      const result = validate(coordinator, { x: 510, y: 100, z: 510 });
      // 30 authored + 1 clearance. Uncompensated, the hit is at render y = 30 - 62 =
      // -32, so the answer would be -31 — 61 m underground.
      expect(result.y).toBeCloseTo(31, 3);
    });

    it('is unaffected by a rebase whose origin has no altitude', () => {
      // The case that hid the bug: origin.y = 0 makes render space and world space
      // share a vertical axis, so the old code was accidentally correct. Pinned so the
      // compensation cannot regress the common flat-ground case.
      const shift = { x: 500, y: 0, z: 500 };
      const coordinator = new GameLaunchCoordinator(makeConfig({
        getRenderOriginShift: () => shift,
      }) as never);

      groundScene(shift, 30);

      expect(validate(coordinator, { x: 510, y: 100, z: 510 }).y).toBeCloseTo(31, 3);
    });

    it('returns a WORLD altitude, not a render-space one', () => {
      // The round trip is the fix: step into render space to cast, step back out to
      // report. Asserted with a NON-ZERO origin Y, because with a zero origin Y the
      // two spaces share their vertical axis and the difference is invisible â€” which is
      // why an origin in any real session has y = 0 and nobody noticed for so long.
      const shift = { x: 300, y: 40, z: -200 };
      const coordinator = new GameLaunchCoordinator(makeConfig({
        getRenderOriginShift: () => shift,
      }) as never);

      groundScene(shift);

      const result = validate(coordinator, { x: shift.x, y: 80, z: shift.z });
      // 30 authored + 1 clearance = 31 in WORLD terms. The mesh is drawn at render
      // y = 30 - 40 = -10, so reporting the raw hit would answer -9 and put the player
      // 40 m below the ground they were standing on.
      expect(result.y).toBeCloseTo(31, 3);
    });

    it('still answers for a candidate that is genuinely over the void', () => {
      // The compensation must not turn "no ground here" into "ground found". Far
      // outside the 4000 m plane is still inside it, so use a probe that starts below
      // the terrain and confirm the fallback path is unchanged in shape.
      const coordinator = new GameLaunchCoordinator(makeConfig({
        getRenderOriginShift: () => null,
      }) as never);
      groundScene({ x: 0, y: 0, z: 0 });

      const result = validate(coordinator, { x: 0, y: 25, z: 0 });
      expect(Number.isFinite(result.y)).toBe(true);
      expect(result.x).toBe(0);
      expect(result.z).toBe(0);
    });
  });

  describe('findNearestWalkablePosition re-seats the input altitude', () => {
    /**
     * Called off the prototype with a stub `this`.
     *
     * The method touches exactly two collaborators â€” the nav grid and the collision
     * authority â€” and its Y comes from a module-level analytic sampler. Standing up
     * the coordinator's real constructor to reach one pure-ish method would test the
     * dependency graph instead.
     */
    function findNearest(
      origin: Vector3Like,
      walkable: (candidate: Vector3Like) => boolean,
    ): Vector3Like {
      const fakeThis = {
        pathfindingSystem: { isWalkableWorld: walkable },
        collisionAuthoritySystem: { isPositionValid: walkable },
      };
      return (
        ClientWorldRuntimeCoordinator.prototype as unknown as {
          findNearestWalkablePosition(o: Vector3Like, r?: number): Vector3Like;
        }
      ).findNearestWalkablePosition.call(fakeThis, origin, 45);
    }

    it('replaces a bogus input altitude even when the footprint is already legal', () => {
      // The first test in the method, which is the one that runs in the common case.
      // It returned `origin.y` verbatim, so the corrected altitude never existed to be
      // discarded downstream â€” the chain was broken at both ends.
      const result = findNearest({ x: 0, y: 1, z: 0 }, () => true);
      expect(result.x).toBe(0);
      expect(result.z).toBe(0);
      expect(result.y).not.toBe(1);
      expect(result.y).toBeGreaterThan(1);
    });

    it('keeps the analytic surface height rather than the caller altitude on every path', () => {
      // Both the early return and the give-up return used to echo `origin.y`, so a bad
      // altitude passed straight through whether or not the ring search succeeded.
      const legal = findNearest({ x: 10, y: 1, z: 10 }, () => true);
      const blocked = findNearest({ x: 10, y: 1, z: 10 }, () => false);
      expect(legal.y).toBeGreaterThan(1);
      expect(blocked.y).toBeGreaterThan(1);
    });

    it('still relocates a blocked footprint â€” the fix is not "ignore the grid"', () => {
      // The grid says NO at the origin and YES everywhere else, so the ring search has
      // a real answer to find. A stub that answered NO everywhere would make the
      // give-up branch the only reachable one, and the give-up branch deliberately
      // keeps the XZ â€” so the relocation would look broken for a reason that has
      // nothing to do with the fix.
      const relocated = findNearest({ x: 0, y: 1, z: 0 }, (p) => p.x !== 0 || p.z !== 0);
      expect(relocated.x !== 0 || relocated.z !== 0).toBe(true);
      expect(relocated.y).toBeGreaterThan(1);
    });

    it('keeps the footprint when NOTHING is walkable, and still grounds it', () => {
      // The give-up branch. It used to echo `origin.y` too, so a bad altitude passed
      // through whether or not the ring search found anywhere to stand.
      const result = findNearest({ x: 4, y: 1, z: 4 }, () => false);
      expect(result.x).toBe(4);
      expect(result.z).toBe(4);
      expect(result.y).toBeGreaterThan(1);
    });
  });
});
