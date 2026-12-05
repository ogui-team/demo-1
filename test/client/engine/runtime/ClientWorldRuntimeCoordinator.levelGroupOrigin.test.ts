// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';

/**
 * The floating origin and the static level group.
 *
 * THE REGRESSION
 * ==============
 * The floating origin subtracts the origin from the CAMERA inside the render window and
 * restores it afterwards. Three consumers follow the camera into render space: the entity
 * meshes, the streamed terrain chunks (`TerrainChunkScheduler` re-applies on
 * `originShift.revision`), and the camera itself. The STATIC level group did not — it is
 * built once with absolute world-space vertices and was only ever mounted and unmounted.
 *
 * So after the first rebase past the band, the player was drawn over world origin (which
 * on the frontier map is the citadel) while the world stayed put. One cause, three
 * symptoms: a teleport into the middle of the castle, ground that appears to fall away,
 * and trees vanishing at particular camera angles because their world-space bounding
 * spheres were being tested against a camera sitting at render-space ~0.
 *
 * It is invisible until the first rebase, which is exactly why it survived: at spawn the
 * origin is (0,0,0) and render space IS world space.
 */

const mocks = vi.hoisted(() => ({
  originX: 0,
  originY: 0,
  originZ: 0,
  revision: 0,
  shifterPresent: true,
}));

vi.mock('@engine/2-systems/render/world/OriginRebaseSystem', () => ({
  OriginRebaseSystem: {
    currentOriginShift: () => {
      if (!mocks.shifterPresent) return null;
      return {
        revision: mocks.revision,
        getOriginX: () => mocks.originX,
        getOriginY: () => mocks.originY,
        getOriginZ: () => mocks.originZ,
      };
    },
  },
}));

vi.mock('@engine/4-runtime/runtime/foundation/Engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@engine/4-runtime/runtime/foundation/Engine')>()),
  getEntityManager: vi.fn(() => ({ getEntities: () => [] })),
}));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorHelpers', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getControllerGameModeHelper: () => null,
}));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorContextHelpers', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorPlayerRuntime', async (importOriginal) => ({ ...(await importOriginal<object>()) }));
vi.mock('@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinatorRuntimeInitialization', async (importOriginal) => ({ ...(await importOriginal<object>()) }));

import { ClientWorldRuntimeCoordinator } from '@engine/4-runtime/runtime/coordinators/ClientWorldRuntimeCoordinator';

/** A coordinator carrying only the state `update()` touches, per this repo's test convention. */
function harness(group: THREE.Group | null): ClientWorldRuntimeCoordinator {
  mocks.originX = 10;
  mocks.originY = 20;
  mocks.originZ = 30;
  mocks.revision = 0;
  mocks.shifterPresent = true;
  return Object.assign(Object.create(ClientWorldRuntimeCoordinator.prototype), {
    activeLevelGroup: group,
    levelGroupOriginRevision: -1,
    levelGroupOrigin: { x: 0, y: 0, z: 0 },
    pendingMultiplayerHordeAutostart: false,
    multiplayerHordeAutostartAccumulator: 0,
  });
}

/** A mesh carrying the build-time cull centre `AureliaInstancedProps` bakes onto it. */
function meshWithCullCentre(x: number, y: number, z: number): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
  mesh.userData.cullCenter = { x, y, z };
  mesh.userData.cullMaxDistance = 900;
  return mesh;
}

/**
 * `-0 + 0` is `+0`, and `toEqual` distinguishes the two — which matters because negating
 * a zero origin legitimately produces `-0`.
 */
function pos(group: THREE.Group): [number, number, number] {
  return [group.position.x + 0, group.position.y + 0, group.position.z + 0];
}

describe('static level group follows the floating origin', () => {
  beforeEach(() => { vi.resetAllMocks(); });

  it('offsets the level group by the negated origin on the first frame', () => {
    // Revision 0 with a non-zero origin is a real state, and the cache starts at -1
    // precisely so it cannot be mistaken for "already applied".
    const group = new THREE.Group();
    harness(group).update(0.016);

    expect(pos(group)).toEqual([-10, -20, -30]);
  });

  it('re-offsets after a rebase bumps the revision', () => {
    const group = new THREE.Group();
    const coordinator = harness(group);
    coordinator.update(0.016);
    expect(group.position.x).toBe(-10);

    // The rebase: the origin snaps onto the camera.
    mocks.originX = 410;
    mocks.originY = 0;
    mocks.originZ = -260;
    mocks.revision = 1;
    coordinator.update(0.016);

    expect(pos(group)).toEqual([-410, 0, 260]);
  });

  it('does not touch the group on frames where the revision is unchanged', () => {
    // Guards against writing every frame: this is the common case, and a per-frame
    // write would dirty the matrix and re-run the shadow pass for nothing.
    const group = new THREE.Group();
    const coordinator = harness(group);
    mocks.revision = 3;
    coordinator.update(0.016);

    group.position.set(999, 999, 999);
    coordinator.update(0.016);

    expect(pos(group)).toEqual([999, 999, 999]);
  });

  it('is inert before the first rebase, when render space IS world space', () => {
    // The reason this survived: at spawn the origin is the world origin, so a group
    // left at zero is accidentally correct.
    const group = new THREE.Group();
    const coordinator = harness(group);
    mocks.originX = 0;
    mocks.originY = 0;
    mocks.originZ = 0;

    coordinator.update(0.016);

    expect(pos(group)).toEqual([0, 0, 0]);
  });

  it('is a no-op with no level group, and with no shifter wired', () => {
    expect(() => harness(null).update(0.016)).not.toThrow();

    // `harness` re-arms the mock, so the flag has to be cleared AFTER it.
    const group = new THREE.Group();
    const coordinator = harness(group);
    mocks.shifterPresent = false;
    expect(() => coordinator.update(0.016)).not.toThrow();
    expect(group.position.lengthSq()).toBe(0);
  });

  it('re-applies to a newly mounted level group even at an unchanged revision', () => {
    // `setActiveLevelGroup` resets the cached revision. Without that, a map loaded
    // after a rebase would sit at zero while the camera is already offset.
    const group = new THREE.Group();
    const coordinator = harness(group);
    mocks.revision = 7;
    coordinator.update(0.016);
    expect(group.position.x).toBe(-10);

    // Simulates exactly what `setActiveLevelGroup` does on mount. The revision
    // cache is private; the test names the one field it writes and crosses the
    // boundary through `unknown` rather than widening the production type.
    (coordinator as unknown as { levelGroupOriginRevision: number }).levelGroupOriginRevision = -1;
    coordinator.update(0.016);

    expect(group.position.x).toBe(-10);
  });

  // ── the cull centres ────────────────────────────────────────────────────
  //
  // `cullCenter` is data ON the mesh, not part of its transform, so moving the
  // parent does not move it. Left behind, the distance test compares a render-space
  // camera against world-space centres and the whole scene fails it at once.

  it('carries the baked cull centres along with the geometry', () => {
    const group = new THREE.Group();
    const mesh = meshWithCullCentre(400, 0, -260);
    group.add(mesh);
    harness(group).update(0.016);

    // Moved by the same delta as the group, so the two stay in the same space.
    expect([mesh.userData.cullCenter.x, mesh.userData.cullCenter.y, mesh.userData.cullCenter.z])
      .toEqual([400 - 10, 0 - 20, -260 - 30]);
  });

  it('applies the DELTA across consecutive rebases rather than the absolute origin', () => {
    // Reading `getOriginX()` afresh would give the absolute value, which is only right
    // on the FIRST rebase. The second one has to move the centres by the difference.
    const group = new THREE.Group();
    const mesh = meshWithCullCentre(400, 0, 0);
    group.add(mesh);
    const coordinator = harness(group);
    coordinator.update(0.016);

    mocks.originX = 410;
    mocks.originY = 0;
    mocks.originZ = 0;
    mocks.revision = 1;
    coordinator.update(0.016);

    expect(group.position.x).toBe(-410);
    expect(mesh.userData.cullCenter.x).toBe(400 - 410);

    // A third rebase, to catch accumulation rather than a single-step error.
    mocks.originX = 610;
    mocks.revision = 2;
    coordinator.update(0.016);

    expect(group.position.x).toBe(-610);
    expect(mesh.userData.cullCenter.x).toBe(400 - 610);
  });

  it('leaves a malformed cull centre exactly as the builder wrote it', () => {
    // `CullingSystem` already ignores a non-finite centre rather than reading it as the
    // origin, so repairing it here would invent data that was never produced.
    const group = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    mesh.userData.cullCenter = { x: Number.NaN, y: 0, z: 0 };
    group.add(mesh);
    harness(group).update(0.016);

    expect(Number.isNaN(mesh.userData.cullCenter.x)).toBe(true);
  });

  it('does not touch cull centres when no level group is mounted', () => {
    expect(() => harness(null).update(0.016)).not.toThrow();
  });
});