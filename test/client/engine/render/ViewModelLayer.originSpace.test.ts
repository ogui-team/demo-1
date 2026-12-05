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
 * `ViewModelLayer` and the floating origin — POS-001, the weapon that vanishes.
 *
 * THE BUG THIS LOCKS
 * ------------------
 * The scene graph holds two spaces at once and both are correct (AGENTS.md §4b):
 * the render window (`RenderOriginShift.beginRenderFrame`) moves the camera into
 * RENDER space by `-origin`, and everything drawn inside the window must be in
 * that same space. The level group is rebased persistently, `entityRoot` is
 * translated by `-origin` for the duration of the window in both `Renderer.render()`
 * and `PS1RenderingPipeline.render()`.
 *
 * The first-person layer was the one pass inside the window with no translation.
 * Its roots are positioned by `WeaponPresentationSystem.updateViewModel` and
 * `ViewModelSystem` through `camera.localToWorld(offset)` during the UPDATE phase,
 * where the camera is back in WORLD space — so `viewModelRoot.position` is a
 * WORLD position, and the pass drew it against a RENDER-space camera. The weapon
 * was displaced from the camera by exactly `+origin`.
 *
 * At spawn the origin is the identity and nothing is wrong. The origin snaps onto
 * the camera on each rebase, so the error is the player's own distance from spawn:
 * walk 2 km out and the held weapon is drawn 2 km from the eye — outside the
 * frustum, and (past the far plane in a narrower configuration) outside the draw
 * range entirely. That is "the weapon model vanishes when I walk out", and it
 * begins at the FIRST rebase rather than gradually, exactly like the level-geometry
 * culling bug in `CullingSystem.originSpace.test.ts`.
 *
 * WHY THE FIX IS A SUBTRACTION HERE AND NOT A CAMERA FOLLOW
 * ---------------------------------------------------------
 * An earlier attempt made the layer ADD the camera position to each root, and the
 * weapon became a black slab filling the screen — see the header of
 * `ViewModelLayer.followsCamera.test.ts`. That attempt added the camera to a root
 * that was already camera-relative. This layer subtracts the ORIGIN from a root
 * that is in world space: same destination space, opposite direction, and the
 * mid-band case below (origin between spawn and camera) is what tells the two
 * implementations apart.
 *
 * The conversion runs at PASS time with the SAME shift instance the window used,
 * because `maybeRebaseFor` fires inside `beginRenderFrame` — the origin can move
 * AFTER the last update, so a conversion applied during the update would carry the
 * previous frame's origin across a rebase and be wrong by up to the band width.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setContext } from '@engine/1-kernel/core/public-api';
import * as THREE from 'three';
import {
  addToViewModelLayer,
  renderViewModelLayer,
  viewModelScene,
} from '@engine/2-systems/render/ViewModelLayer';
import { RenderOriginShift } from '@engine/2-systems/render/world/RenderOriginShift';

/** What the frame actually drew: the camera and every child's pose AT DRAW TIME. */
interface DrawnFrame {
  cameraPosition: THREE.Vector3;
  rootPositions: Map<THREE.Object3D, THREE.Vector3>;
  /** Every scene child, lights included — the rig is asserted where it was DRAWN. */
  allChildPositions: Map<THREE.Object3D, THREE.Vector3>;
}

/**
 * A renderer stand-in whose `render` records the pose the GPU would have seen.
 *
 * The capture is the whole point of this file: the conversion exists only for the
 * duration of the draw, so a pose read after `renderViewModelLayer` returns is the
 * RESTORED one and proves nothing. `renderer.render(viewModelScene, camera)` is
 * the one moment the drawn transform is observable without a GL context.
 */
function fakeRenderer() {
  const frames: DrawnFrame[] = [];
  const renderer = {
    autoClear: true,
    clearDepth: vi.fn(),
    render: vi.fn((_scene: THREE.Scene, camera: THREE.Camera) => {
      const rootPositions = new Map<THREE.Object3D, THREE.Vector3>();
      const allChildPositions = new Map<THREE.Object3D, THREE.Vector3>();
      for (const child of viewModelScene.children) {
        allChildPositions.set(child, child.position.clone());
        if ((child as THREE.Light).isLight === true) continue;
        rootPositions.set(child, child.position.clone());
      }
      frames.push({ cameraPosition: camera.position.clone(), rootPositions, allChildPositions });
    }),
  };
  return {
    renderer: renderer as unknown as THREE.WebGLRenderer & { autoClear: boolean },
    frames,
  };
}

/** The weapon's authored camera-relative offset, as a length. */
const AUTHORED_OFFSET_METRES = Math.hypot(0.24, -0.21, -0.62);

/**
 * A mounted first-person root, posed the way `WeaponPresentationSystem.updateViewModel`
 * poses it (WeaponPresentationSystem.ts:2041-2048): the authored camera-relative
 * offset converted to WORLD space through `camera.localToWorld` during the update
 * phase, where the camera holds its world position.
 */
function weaponRootAtCameraOffset(camera: THREE.Camera): THREE.Group {
  const root = new THREE.Group();
  root.name = 'weapon_root';
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.6));
  mesh.visible = true;
  root.add(mesh);

  camera.updateMatrixWorld(true);
  const world = camera.localToWorld(new THREE.Vector3(0.24, -0.21, -0.62));
  root.position.copy(world);
  root.updateMatrixWorld(true);
  return root;
}

function emptyLayer(): void {
  for (const child of [...viewModelScene.children]) {
      if (!(child as unknown as { isLight?: boolean }).isLight) viewModelScene.remove(child);
  }
}

/** Distance from the drawn camera to the root in the frame the GPU would have drawn. */
function drawnOffset(frame: DrawnFrame, root: THREE.Object3D): number {
  const at = frame.rootPositions.get(root);
  if (!at) throw new Error('root was not in the drawn frame');
  return at.distanceTo(frame.cameraPosition);
}

describe('ViewModelLayer render-space conversion (POS-001)', () => {
  let camera: THREE.PerspectiveCamera;
  let shift: RenderOriginShift;

  beforeEach(() => {
    emptyLayer();
    setContext('game');
    // The engine's default projection: 5000 m far (ProjectionPolicy.CLASSIC_FAR),
    // so a 2 km displacement is a frustum miss rather than a far-plane clip — the
    // drawn-distance assertion below is the invariant that survives either.
    camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 5000);
    camera.position.set(0, 0, 0);
    camera.rotation.set(0, 0, 0);
    camera.updateMatrixWorld(true);
    // Hysteresis disabled: the probe drives the rebase itself so each hop is the
    // same deterministic question.
    shift = new RenderOriginShift({ initialX: 0, initialY: 0, initialZ: 0, hysteresisMetres: 0 });
  });

  afterEach(() => {
    shift.dispose();
    emptyLayer();
    vi.restoreAllMocks();
  });

  it('keeps the weapon at its authored offset through a 2 km walk', () => {
    // THE PROBE THE TICKET ASKED FOR: walk out ~2 km in 250 m hops. At every hop,
    // place the camera at WORLD (x, y, z), rebase the origin onto it — exactly what
    // `RenderOriginShift.maybeRebaseFor` does inside `beginRenderFrame` — pose the
    // weapon in world space as the system does, then open the window and draw the
    // pass. What the player SEES is the root's pose at `renderer.render` time,
    // measured against the camera's render-space position.
    const hopReports: Array<{ metresOut: number; seenOffset: number; originMagnitude: number }> = [];
    for (let hop = 1; hop <= 8; hop += 1) {
      const worldX = hop * 250;
      const worldY = hop * 0.5; // a gentle rise, so Y is not accidentally zero
      const worldZ = -hop * 90;
      camera.position.set(worldX, worldY, worldZ);
      camera.rotation.set(0, Math.atan2(-worldX, -worldZ), 0);
      camera.updateMatrixWorld(true);
      shift.rebaseTo(worldX, worldY, worldZ);

      emptyLayer();
      const root = weaponRootAtCameraOffset(camera);
      addToViewModelLayer(root);

      const { renderer, frames } = fakeRenderer();
      shift.beginRenderFrame(camera);
      try {
        renderViewModelLayer(renderer, camera, shift);
      } finally {
        shift.endRenderFrame(camera);
      }

      expect(frames).toHaveLength(1);
      const frame = frames[0]!;
      hopReports.push({
        metresOut: Math.hypot(worldX, worldY, worldZ),
        seenOffset: drawnOffset(frame, root),
        originMagnitude: Math.hypot(shift.getOriginX(), shift.getOriginY(), shift.getOriginZ()),
      });

      // Before the fix `seenOffset` equalled `originMagnitude` at every hop —
      // 250, 547, 823, … 2000 m out and a weapon nowhere in front of the eye.
      expect(frame.rootPositions.size).toBe(1);
      expect(drawnOffset(frame, root)).toBeCloseTo(AUTHORED_OFFSET_METRES, 5);
    }
    // The probe really did walk the full 2 km, so a pass that only happens to work
    // near the origin cannot satisfy it.
    expect(hopReports[7]!.metresOut).toBeGreaterThan(1900);
    expect(hopReports[7]!.originMagnitude).toBeGreaterThan(1900);
    expect(hopReports[7]!.seenOffset).toBeLessThan(2);
  });

  it('converts by -origin and not by +camera, mid-band between rebases', () => {
    // THE DISCRIMINATOR between the two implementations. The origin has NOT been
    // snapped onto the camera: the player has drifted 200 m past the last rebase,
    // which is every frame inside the 512 m band. Subtracting the origin lands the
    // weapon at the authored offset; adding the camera position lands it 1.2 km
    // away (world 1200 + render-space camera 200), which is the black-slab bug
    // wearing a different hat.
    camera.position.set(1200, 40, -300);
    camera.rotation.set(0, 0.3, 0);
    camera.updateMatrixWorld(true);
    shift.rebaseTo(1000, 40, -300); // 200 m behind the camera, inside the band
    const root = weaponRootAtCameraOffset(camera);
    addToViewModelLayer(root);

    const { renderer, frames } = fakeRenderer();
    shift.beginRenderFrame(camera);
    try {
      renderViewModelLayer(renderer, camera, shift);
    } finally {
      shift.endRenderFrame(camera);
    }

    expect(frames).toHaveLength(1);
    expect(drawnOffset(frames[0]!, root)).toBeCloseTo(AUTHORED_OFFSET_METRES, 5);
    // And it is in FRONT of the eye, not merely nearby: the authored offset has a
    // negative Z in camera space, and the drawn separation must match that sign,
    // which a magnitude-only check could not tell from the displaced position.
    const separation = frames[0]!.rootPositions.get(root)!.clone().sub(frames[0]!.cameraPosition);
    expect(separation.dot(new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion))).toBeGreaterThan(0.3);
  });

  it('restores the world-space pose after the pass — it borrows, it does not own', () => {
    // The systems overwrite `root.position` every frame, so the restore is not
    // load-bearing for them; it is load-bearing for everything that reads the root
    // OUTSIDE the window (`getViewModelAnchor` parents the frontier smith's glow to
    // it). A pass that left the root in render space would walk the anchor into
    // the ground as the player travels.
    camera.position.set(700, 12, -400);
    camera.updateMatrixWorld(true);
    shift.rebaseTo(700, 12, -400);
    const root = weaponRootAtCameraOffset(camera);
    addToViewModelLayer(root);
    const worldPose = root.position.clone();

    const { renderer, frames } = fakeRenderer();
    shift.beginRenderFrame(camera);
    try {
      renderViewModelLayer(renderer, camera, shift);
      // DURING the window the root is in render space — that is the fix.
      expect(drawnOffset(frames[0]!, root)).toBeCloseTo(AUTHORED_OFFSET_METRES, 5);
    } finally {
      shift.endRenderFrame(camera);
    }
    // AFTER the window it is the world pose again, exactly as the system left it.
    expect(root.position.x).toBeCloseTo(worldPose.x, 9);
    expect(root.position.y).toBeCloseTo(worldPose.y, 9);
    expect(root.position.z).toBeCloseTo(worldPose.z, 9);
  });

  it('converts every mounted root, not one special-cased root', () => {
    // The layer holds more than the weapon: `ViewModelSystem` mounts the fireball
    // orb and the held-item preview into the same scene. A conversion that only
    // knew about the weapon would leave those displaced by the origin — the same
    // bug, reported as a separate symptom months later.
    camera.position.set(1500, 8, 900);
    camera.updateMatrixWorld(true);
    shift.rebaseTo(1500, 8, 900);

    const weapon = weaponRootAtCameraOffset(camera);
    const fireball = new THREE.Group();
    fireball.name = 'fireball_root';
    const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(0.12, 1));
    orb.visible = true;
    fireball.add(orb);
    camera.updateMatrixWorld(true);
    fireball.position.copy(camera.localToWorld(new THREE.Vector3(0.31, -0.24, -0.42)));
    addToViewModelLayer(weapon);
    addToViewModelLayer(fireball);

    const { renderer, frames } = fakeRenderer();
    shift.beginRenderFrame(camera);
    try {
      renderViewModelLayer(renderer, camera, shift);
    } finally {
      shift.endRenderFrame(camera);
    }

    expect(frames[0]!.rootPositions.size).toBe(2);
    expect(drawnOffset(frames[0]!, weapon)).toBeCloseTo(AUTHORED_OFFSET_METRES, 5);
    expect(drawnOffset(frames[0]!, fireball)).toBeCloseTo(Math.hypot(0.31, -0.24, -0.42), 5);
  });

  it('leaves the light rig where it is — a directional light is direction, not place', () => {
    // `initViewModelLayer` copies the world rig's key light position. A
    // DirectionalLight's direction is `position - target`, and both rigs aim at the
    // origin; translating the light with the roots would swing the weapon's
    // lighting by the full origin offset as the player walks out.
    camera.position.set(800, 6, -600);
    camera.updateMatrixWorld(true);
    shift.rebaseTo(800, 6, -600);
    const root = weaponRootAtCameraOffset(camera);
    addToViewModelLayer(root);

    const lights = viewModelScene.children.filter((child) => (child as THREE.Light).isLight === true);
    expect(lights.length).toBeGreaterThan(0);
    const before = lights.map((light) => light.position.clone());

    const { renderer, frames } = fakeRenderer();
    shift.beginRenderFrame(camera);
    try {
      renderViewModelLayer(renderer, camera, shift);
    } finally {
      shift.endRenderFrame(camera);
    }

    // The weapon WAS converted — so this is not a pass that quietly did nothing.
    expect(drawnOffset(frames[0]!, root)).toBeCloseTo(AUTHORED_OFFSET_METRES, 5);
    // Asserted AT DRAW TIME, not after the restore: a pass that translated the rig
    // with the roots would restore it too, and only the drawn pose shows the swing.
    lights.forEach((light, index) => {
      const drawn = frames[0]!.allChildPositions.get(light)!;
      expect(drawn.x).toBe(before[index]!.x);
      expect(drawn.y).toBe(before[index]!.y);
      expect(drawn.z).toBe(before[index]!.z);
    });
  });

  it('does nothing at the identity origin — the disabled path is byte-identical', () => {
    // `?rebase=0` disables the floating origin. With the origin at the identity the
    // pass must touch nothing, so the pre-feature behaviour is preserved exactly
    // rather than approximately.
    camera.position.set(178, 3.9, 128);
    camera.updateMatrixWorld(true);
    const root = weaponRootAtCameraOffset(camera);
    addToViewModelLayer(root);
    const before = root.position.clone();

    const { renderer, frames } = fakeRenderer();
    shift.beginRenderFrame(camera);
    try {
      renderViewModelLayer(renderer, camera, shift);
    } finally {
      shift.endRenderFrame(camera);
    }

    expect(frames).toHaveLength(1);
    const drawn = frames[0]!.rootPositions.get(root)!;
    expect(drawn.x).toBe(before.x);
    expect(drawn.y).toBe(before.y);
    expect(drawn.z).toBe(before.z);
  });

  it('does nothing when no origin is bound at all', () => {
    // A level built before the rebase is installed, or a mode that never binds one:
    // there is no second space, so there is nothing to convert.
    camera.position.set(178, 3.9, 128);
    camera.updateMatrixWorld(true);
    const root = weaponRootAtCameraOffset(camera);
    addToViewModelLayer(root);
    const before = root.position.clone();

    const { renderer, frames } = fakeRenderer();
    renderViewModelLayer(renderer, camera, null);

    expect(frames).toHaveLength(1);
    const drawn = frames[0]!.rootPositions.get(root)!;
    expect(drawn.x).toBe(before.x);
    expect(drawn.y).toBe(before.y);
    expect(drawn.z).toBe(before.z);
  });
});

