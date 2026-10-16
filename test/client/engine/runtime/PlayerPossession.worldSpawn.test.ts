/**
 * The editor→play handoff must hand the player a WORLD position.
 *
 * THE BUG, IN THREE MOVEMENTS
 * ---------------------------
 * `applyPlayerWorldSpawn` ran the same ground probe every other spawn path runs, and
 * that probe raycast from a world-space point at render-space geometry (§4b). On top of
 * that it routed the answer through `mapRoot.worldToLocal(...)`, which subtracts the
 * floating origin a SECOND time, and handed the result to consumers that all want world
 * space:
 *
 * - `player.setPosition` — the ECS entity
 * - `forceLocalState` — sent to the SERVER as authoritative
 * - `seedKernelPosition` — the kernel position buffer `MeshBindingTable` draws from
 *   and `MovementIntegrateSystem` integrates velocity into
 * - `stabilizePhysicsAfterPossession` — the Rapier body
 *
 * So the player was placed up to a whole origin away from the camera they were taking
 * over from, and the kernel buffer, the physics body and the server all agreed with
 * each other about the wrong number.
 *
 * WHY NOBODY SAW IT
 * -----------------
 * `origin` is the identity until the first rebase, so every fresh editor session and
 * every launch before a walk is unaffected. And the `localToWorld` applied a few lines
 * below — purely to draw the magenta debug line — meant the ONE thing in the method
 * that looked right was a debug overlay nobody looks at. The code read as though the
 * round trip were deliberate.
 *
 * The comment on `syncKernelPlayerPosition` made it worse. It promised that the entity
 * "is positioned correctly either way, so the worst case is the old visual bug". After
 * a rebase the worst case was a misplacement shared by the physics body and the server.
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import * as THREE from 'three';
import { PlayerPossessionService } from '@engine/4-runtime/runtime/PlayerPossessionService';
import { OriginRebaseSystem } from '@engine/2-systems/render/world/OriginRebaseSystem';
import { initScene, getScene, clearScene } from '@engine/2-systems/render/Scene';

type Vector3Like = { x: number; y: number; z: number };

/**
 * Install a REAL shift.
 *
 * `OriginRebaseSystem`'s CONSTRUCTOR claims the module-level handle (`activeSystem =
 * this`), so constructing one with an explicit initial origin is enough for
 * `currentOriginShift()` to answer it. That is a fact worth stating, because the
 * instance `bind(targets)` method is a different thing entirely — it wires the three
 * render entry points — and reaching for it in a test is a type error waiting to
 * happen.
 */
function installShift(x: number, y: number, z: number): OriginRebaseSystem {
  return new OriginRebaseSystem({
    initialX: x,
    initialY: y,
    initialZ: z,
    logRebases: false,
  });
}

/** A level group offset exactly the way `applyRenderOriginToLevelGroup` does. */
function installShiftedScene(
  shift: { x: number; y: number; z: number },
  groundWorldY: number,
): THREE.Group {
  initScene();
  const scene = getScene();
  if (!scene) throw new Error('initScene() did not produce a scene');

  const levelGroup = new THREE.Group();
  levelGroup.name = 'active-level';
  levelGroup.position.set(-shift.x, -shift.y, -shift.z);
  scene.add(levelGroup);

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.MeshBasicMaterial());
  ground.name = 'terrain';
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(0, groundWorldY, 0);
  levelGroup.add(ground);

  scene.updateMatrixWorld(true);
  return levelGroup;
}

interface Seen {
  entity: Vector3Like | null;
  forced: Vector3Like | null;
  kernel: Vector3Like | null;
}

function makeHarness(mapRoot: THREE.Object3D | null) {
  const seen: Seen = { entity: null, forced: null, kernel: null };

  const service = new PlayerPossessionService({
    networkSyncSystem: {
      forceLocalState: (p: Vector3Like) => { seen.forced = { ...p }; },
    },
    getMapRootNode: () => mapRoot,
    getLocalPlayerId: () => 'player-1',
    syncKernelPlayerPosition: (_id: string, p: Vector3Like) => { seen.kernel = { ...p }; },
  } as never);

  return { service, seen };
}

function applySpawn(
  service: PlayerPossessionService,
  cameraWorldPos: THREE.Vector3,
  seen: Seen,
): void {
  const player = {
    id: 'player-1',
    getRotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
    setPosition: (p: Vector3Like) => { seen.entity = { ...p }; },
    setRotation: () => {},
  };
  (service as unknown as {
    applyPlayerWorldSpawn(p: unknown, c: THREE.Vector3, yOffset: number): void;
  }).applyPlayerWorldSpawn(player, cameraWorldPos, -2);
}

function probe(service: PlayerPossessionService, point: THREE.Vector3): number | null {
  return (service as unknown as {
    getGroundHeightAtWorldPosition(p: THREE.Vector3): number | null;
  }).getGroundHeightAtWorldPosition(point);
}

describe('editor-to-play possession spawn is world space', () => {
  let shift: OriginRebaseSystem | null = null;

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'info').mockImplementation(() => {});
  });

  afterEach(() => {
    // `dispose()` is what clears the module-level handle, so without this every
    // subsequent test file in this worker would read a leaked shift.
    shift?.dispose();
    shift = null;
    vi.restoreAllMocks();
    clearScene();
  });

  it('reports the WORLD ground height when no origin is installed', () => {
    // The pre-rebase path, pinned so the compensation cannot break it.
    installShiftedScene({ x: 0, y: 0, z: 0 }, 30);
    const { service } = makeHarness(null);

    expect(probe(service, new THREE.Vector3(10, 80, 10))).toBeCloseTo(30, 3);
  });

  it('reports the WORLD ground height after a rebase on elevated terrain', () => {
    // Non-zero origin Y, because that is the only case that can fail: with origin.y = 0
    // the two spaces share a vertical axis and an uncompensated probe is accidentally
    // right. A plateau is why this ever reached a player.
    const origin = { x: 400, y: 55, z: 400 };
    shift = installShift(origin.x, origin.y, origin.z);
    installShiftedScene(origin, 30);
    const { service } = makeHarness(null);

    // 30 in world terms. Uncompensated the hit is at render y = 30 - 55 = -25.
    expect(probe(service, new THREE.Vector3(origin.x, 90, origin.z))).toBeCloseTo(30, 3);
  });

  it('seeds the kernel buffer with world coordinates', () => {
    // THE assertion that matters. The kernel buffer is what the player's own mesh is
    // drawn from and what movement integrates velocity into, so a render-space value
    // here is a visible misplacement — and it is the consumer with the least excuse,
    // because a numeric buffer is not an object transform and so is covered by none of
    // the two-space compensation elsewhere.
    const origin = { x: 400, y: 55, z: 400 };
    shift = installShift(origin.x, origin.y, origin.z);
    installShiftedScene(origin, 30);
    const { service, seen } = makeHarness(null);

    applySpawn(service, new THREE.Vector3(origin.x, 90, origin.z), seen);

    expect(seen.kernel).not.toBeNull();
    // A surviving `worldToLocal` would have subtracted the origin, giving (0, -24, 0).
    expect(seen.kernel!.x).toBeCloseTo(origin.x, 3);
    expect(seen.kernel!.z).toBeCloseTo(origin.z, 3);
    expect(seen.kernel!.y).toBeCloseTo(31, 3);
  });

  it('sends the same world position to the server as to the kernel', () => {
    // `forceLocalState` is the authoritative upload. If the entity and the server
    // disagree about the space, the next snapshot silently corrects the local player
    // — which looks like being teleported a moment after pressing play.
    const origin = { x: 400, y: 55, z: 400 };
    shift = installShift(origin.x, origin.y, origin.z);
    installShiftedScene(origin, 30);
    const { service, seen } = makeHarness(null);

    applySpawn(service, new THREE.Vector3(origin.x, 90, origin.z), seen);

    expect(seen.forced).toEqual(seen.kernel);
    expect(seen.entity).toEqual(seen.kernel);
  });

  it('places the player at the camera column, even when a map root is supplied', () => {
    // The map root is the shifted level group, and it is exactly what the removed
    // `worldToLocal` was reaching through. Supplying one must not move the player.
    const origin = { x: 400, y: 55, z: 400 };
    shift = installShift(origin.x, origin.y, origin.z);
    const levelGroup = installShiftedScene(origin, 30);
    const { service, seen } = makeHarness(levelGroup);

    applySpawn(service, new THREE.Vector3(origin.x, 90, origin.z), seen);

    expect(seen.kernel!.x).toBeCloseTo(origin.x, 3);
    expect(seen.kernel!.z).toBeCloseTo(origin.z, 3);
    expect(seen.kernel!.y).toBeCloseTo(31, 3);
  });

  it('still falls back to camera altitude when there is genuinely no ground', () => {
    // The compensation must not turn "no ground" into "ground found". A probe that
    // returns null still has to produce a usable spawn.
    shift = installShift(0, 0, 0);
    initScene();
    const { service, seen } = makeHarness(null);

    applySpawn(service, new THREE.Vector3(0, 42, 0), seen);

    expect(seen.kernel).not.toBeNull();
    // Fallback is `cameraWorldPos.y + yOffset`, i.e. 42 - 2.
    expect(seen.kernel!.y).toBeCloseTo(40, 3);
  });
});