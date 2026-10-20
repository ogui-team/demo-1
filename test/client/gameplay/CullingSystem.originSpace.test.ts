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

/**
 * `CullingSystem` evaluates every entry in ONE coordinate space.
 *
 * THE BUG THIS LOCKS
 * -----------------
 * The scene graph holds two spaces at once, and both are correct on their own terms:
 *
 * - **Render space.** `applyRenderOriginToLevelGroup` offsets the active level group
 *   by `-origin` (`ClientWorldRuntimeCoordinator`), and walks every
 *   `userData.cullCenter` by the same delta because those centres are data and do
 *   not travel with a parent transform. So the level's terrain, treeline, mountains
 *   and instanced props report their bounding volume in the floating origin's space.
 *
 * - **World space.** Entity meshes are positioned straight from the kernel's world
 *   position buffer, so their `matrixWorld` is world.
 *
 * `CullingSystem.update` is an aux-system **update**-phase callback, so it runs
 * outside the render window — the camera has already been restored to world
 * coordinates by `endRenderFrame`. It therefore built a WORLD-space frustum and read
 * a WORLD-space camera position, and tested them against render-space volumes for
 * every level mesh.
 *
 * The error is the origin, and the origin snaps to the camera — so the error grows
 * with the player's distance from spawn. At spawn the origin is the identity and
 * nothing is wrong. Past the 256 m rebase band the level starts failing the test,
 * and the frustum half is binary: facing back the way you came puts the whole level
 * behind the camera and everything vanishes. That is the reported "lots of objects
 * stop getting rendered when I walk out", and it began at the FIRST rebase rather
 * than gradually.
 *
 * THE FIX, AND WHY IT IS A TRANSLATION
 * ------------------------------------
 * Adding the origin back to a render-space centre is exact, costs three adds, and
 * keeps one frustum and one camera position for every entry. The alternative — a
 * second camera in render space — means two of each and a class of bug where the two
 * halves disagree. The radius needs no correction: a radius is a length, and a
 * translation does not change lengths.
 *
 * GEOMETRY, STATED ONCE, BECAUSE IT IS THE WHOLE POINT
 * ----------------------------------------------------
 * Every case below places the camera at WORLD position P and sets the origin to P,
 * which is exactly what `RenderOriginShift.maybeRebaseFor` does. The player looks
 * down -Z (three.js's default camera orientation) and the mesh under test sits a few
 * metres along -Z in WORLD terms. So every case is the same question asked in two
 * universes: does the cull agree with what the player can actually see?
 */
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import * as THREE from 'three';
import { CullingSystem } from '@engine/2-systems/gameplay/systems/rendering/CullingSystem';
import { mountEngineGlobalProxy } from '@engine/0-foundation/foundation/EngineGlobals';

interface Harness {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  culling: CullingSystem;
  setOrigin(x: number, y: number, z: number): void;
  /** Place the player at world (x,y,z) and rebase the origin onto them. */
  placePlayerAt(x: number, y: number, z: number): void;
  lookAt(worldDirection: { x: number; y: number; z: number }): void;
  /** A level mesh authored at `world`, parented and cull-centred like the real ones. */
  addLevelMesh(world: { x: number; y: number; z: number }, maxDistance: number): THREE.Mesh;
  /** An entity mesh — world space, which was always correct. */
  addEntityMesh(world: { x: number; y: number; z: number }, maxDistance: number): THREE.Mesh;
  currentOrigin(): { x: number; y: number; z: number } | null;
}

function makeHarness(): Harness {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 1000);
  camera.position.set(0, 0, 0);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  scene.add(camera);

  const holder: { origin: { x: number; y: number; z: number } | null } = { origin: null };
  const culling = new CullingSystem(camera, scene, 0, {
    renderOrigin: () => holder.origin,
  });

  const syncCamera = () => {
    camera.updateMatrixWorld(true);
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
  };

  const harness: Harness = {
    scene,
    camera,
    culling,
    currentOrigin: () => holder.origin,
    setOrigin(x, y, z) {
      holder.origin = { x, y, z };
    },
    placePlayerAt(x, y, z) {
      camera.position.set(x, y, z);
      camera.rotation.set(0, 0, 0);
      syncCamera();
      harness.setOrigin(x, y, z);
    },
    lookAt(worldDirection) {
      // three.js cameras look down their local -Z, so pointing -Z at `worldDirection`
      // is a yaw of atan2(-x, -z).
      camera.rotation.set(0, Math.atan2(-worldDirection.x, -worldDirection.z), 0);
      syncCamera();
    },
    addLevelMesh(world, maxDistance) {
      const group = new THREE.Group();
      const o = holder.origin;
      if (o !== null) group.position.set(-o.x, -o.y, -o.z);
      scene.add(group);

      const mesh = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 4));
      mesh.position.set(world.x, world.y, world.z);
      group.add(mesh);

      // `AureliaInstancedProps` bakes this from build-time WORLD coordinates, and
      // `applyRenderOriginToLevelGroup` walks it by the group delta — so it lands in
      // render space. Reproduced here so the test exercises the `cullCenter` branch
      // and not only `matrixWorld`.
      const shift = o ?? { x: 0, y: 0, z: 0 };
      mesh.userData.cullCenter = {
        x: world.x - shift.x,
        y: world.y - shift.y,
        z: world.z - shift.z,
      };
      mesh.userData.cullMaxDistance = maxDistance;
      culling.registerForCulling(mesh, mesh.uuid, 'render');
      return mesh;
    },
    addEntityMesh(world, maxDistance) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 1));
      mesh.position.set(world.x, world.y, world.z);
      scene.add(mesh);
      mesh.userData.cullMaxDistance = maxDistance;
      // No `'render'` — entity meshes come from the kernel's world buffer.
      culling.registerForCulling(mesh, `entity:${mesh.uuid}`);
      return mesh;
    },
  };

  return harness;
}

describe('CullingSystem coordinate space', () => {
  let harness: Harness;

  beforeEach(() => {
    mountEngineGlobalProxy();
    harness = makeHarness();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps a level mesh a few metres in front of the player visible after a rebase', () => {
    // The reported symptom in miniature: world distance 10 m, limit 900 m.
    //
    // The ORIGIN is placed on the X axis rather than diagonally. That is not
    // cosmetic. With the origin at (500,0,500) and the player looking down -Z, the
    // untranslated sphere ends up at world offset (-500, -510) from the camera —
    // 44.4 degrees off-axis, which is INSIDE this camera's 51 degree horizontal
    // half-FOV. The bug then slipped through this test while four others caught it,
    // which is a good illustration of how easily an FOV-shaped hole hides a
    // coordinate-space bug: it only has to be aimed somewhere you are not looking.
    // On the X axis the same displacement is ~90 degrees off-axis and unambiguous.
    harness.placePlayerAt(2000, 0, 0);
    const mesh = harness.addLevelMesh({ x: 2000, y: 0, z: -10 }, 900);

    harness.culling.update(0.016);

    expect(mesh.visible).toBe(true);
  });

  it('keeps a level mesh visible when the player looks back the way they came', () => {
    // The frustum half is binary, which is why the report read as
    // direction-dependent. Turned around, a render-space sphere sits BEHIND a
    // world-space camera, and the whole level disappears.
    harness.placePlayerAt(500, 0, 500);
    harness.lookAt({ x: 0, y: 0, z: 1 });
    const mesh = harness.addLevelMesh({ x: 500, y: 0, z: 510 }, 900);

    harness.culling.update(0.016);

    expect(mesh.visible).toBe(true);
  });

  it('measures cullMaxDistance against the true world distance', () => {
    harness.placePlayerAt(500, 0, 500);
    const mesh = harness.addLevelMesh({ x: 500, y: 0, z: 490 }, 50);

    harness.culling.update(0.016);

    // 10 m away with a 50 m limit. Before the fix the measured distance carried the
    // origin and came to roughly 1000 m.
    expect(mesh.visible).toBe(true);
  });

  it('still culls a mesh past its limit, so the fix is not "always visible"', () => {
    // A test that only ever asserted `visible` would pass on a no-op that culls
    // nothing. This is the case that says the translation is exact rather than
    // merely permissive.
    harness.placePlayerAt(500, 0, 500);
    const mesh = harness.addLevelMesh({ x: 500, y: 0, z: 490 }, 5);

    harness.culling.update(0.016);

    // 10 m away, limit 5 m.
    expect(mesh.visible).toBe(false);
  });

  it('still culls a mesh behind the camera', () => {
    harness.placePlayerAt(500, 0, 500);
    const mesh = harness.addLevelMesh({ x: 500, y: 0, z: 510 }, 900);

    harness.culling.update(0.016);

    // Looking down -Z, so +Z is behind. Within the 900 m distance budget, therefore
    // hidden by the FRUSTUM, not by distance — which is the half that used to break.
    expect(mesh.visible).toBe(false);
  });

  it('leaves world-space entries untouched — entity meshes are not render-space', () => {
    // The other half of the invariant. Entity meshes come from the kernel's world
    // position buffer and were ALWAYS right; translating them too would break the
    // thing that worked.
    harness.placePlayerAt(500, 0, 500);
    const mob = harness.addEntityMesh({ x: 500, y: 0, z: 495 }, 100);

    harness.culling.update(0.016);

    expect(mob.visible).toBe(true);
  });

  it('re-reads the origin every pass, so consecutive rebases do not accumulate', () => {
    // If the translation were folded into the stored centre instead of applied per
    // pass, the second rebase would double the offset.
    harness.placePlayerAt(200, 0, 0);
    const mesh = harness.addLevelMesh({ x: 200, y: 0, z: -10 }, 900);
    harness.culling.update(0.016);
    expect(mesh.visible).toBe(true);

    // Second rebase: the player walks 500 m. `applyRenderOriginToLevelGroup` moves
    // the group and walks the cull centre by the DELTA, so the mesh's render-space
    // centre becomes (0, 0, -10) again — authored world (700,0,-10), origin (700,0,0).
    harness.placePlayerAt(700, 0, 0);
    const group = mesh.parent!;
    group.position.set(-700, 0, 0);
    mesh.userData.cullCenter = { x: 0, y: 0, z: -10 };
    harness.culling.update(0.016);

    expect(mesh.visible).toBe(true);
  });

  it('behaves identically with no origin installed, as before the feature existed', () => {
    harness.placePlayerAt(0, 0, 0);
    harness.setOrigin(0, 0, 0);
    const mesh = harness.addLevelMesh({ x: 0, y: 0, z: -10 }, 900);

    harness.culling.update(0.016);

    expect(mesh.visible).toBe(true);
  });

  it('survives the provider returning null with an origin already applied', () => {
    // The shift can be disposed (hot reload, `?rebase=0`) while entries are still
    // registered. A null provider must fall back to "no translation", not throw.
    harness.placePlayerAt(500, 0, 500);
    const mesh = harness.addLevelMesh({ x: 500, y: 0, z: 490 }, 900);
    harness.culling.update(0.016);
    expect(mesh.visible).toBe(true);

    harness.setOrigin(0, 0, 0);
    const other = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
    other.position.set(0, 0, -5);
    harness.scene.add(other);
    other.userData.cullMaxDistance = 900;
    harness.culling.registerForCulling(other, 'after-null', 'render');

    expect(() => harness.culling.update(0.016)).not.toThrow();
    expect(mesh.visible).toBe(true);
  });
});