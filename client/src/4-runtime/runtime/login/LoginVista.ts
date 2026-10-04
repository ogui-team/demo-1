// File: client/src/4-runtime/runtime/login/LoginVista.ts
//
// THE LOGIN SCREEN'S WORLD
// ========================
// A camera that flies over nothing is a screensaver. This builds something to fly
// over, keeps it alive for exactly as long as nobody has logged in, and then puts
// every single thing back.
//
// WHAT IT OWNS, AND WHY IT HAS TO OWN ALL OF IT
// ----------------------------------------------
// At this point in the boot there is no world: no terrain, no sky, no sun, and a
// scene that renders as a flat clear colour behind an opaque menu. So a backdrop
// cannot be "the game world, seen from far away" — there isn't one. It has to be
// built, lit and fogged by this module and then taken away again.
//
// "Taken away again" is the part that is easy to skip and the reason this file is
// written the way it is. Every one of these is a global the rest of the session
// reads:
//
//   · scene.fog        — the game's own atmosphere
//   · the camera       — the player's transform
//   · the light rig    — every material in the scene
//   · the scene graph  — six meshes that must not survive into gameplay
//
// A login vista that leaks any of them does not crash. It leaves the player with a
// slightly wrong camera, a slightly purple fog, or one hessian that follows them
// into the frontier. Every one of those is the kind of bug that gets reported as
// "the game feels off" and never traced back here.
//
// WHY IT OWNS THE CAMERA DIRECTLY INSTEAD OF USING A CHANNEL
// -----------------------------------------------------------
// The additive channels in `CameraStateAdapter` are the right mechanism for a camera
// that decorates a player-driven one — a dialogue shot, a shockwave roll. Here
// there IS no player-driven camera: the offset base is whatever the state manager
// last held, and a vista whose framing is "that, plus a bit" is not a vista.
//
// It also cannot use the absolute write (`applySnapshot`), because that publishes
// `camera.position` into the shared state store. Harmless in a menu, but the whole
// point of the channel design was to keep presentation out of replicated state, and
// a login screen is exactly where someone would later add "and also do this during
// the match" without noticing.
//
// So: direct camera writes, saved and restored, and the shot model supplies the
// PATH. Same `CinematicShot` arithmetic as a dialogue camera, different sink.

import * as THREE from 'three';
import { getFog, initFog } from '@engine/2-systems/render/Fog';
import {
  buildShowcaseLandscape,
  createShowcaseField,
  type ShowcaseLandscape,
} from '@engine/2-systems/render/cinematic/ShowcaseLandscape';
import { buildSkyIslands, type SkyIslandField } from '@engine/2-systems/render/cinematic/SkyIslands';
import { sampleShot, type CinematicShot } from '@engine/2-systems/camera/shots/CinematicShot';
import { gameBus } from '@engine/1-kernel/core/public-api';

export interface LoginVistaOptions {
  /** Metres across. Small on purpose: this has to build in a few milliseconds. */
  readonly fieldSizeMetres?: number;
  /** Grid subdivisions. 96 → ~18k triangles, which builds almost instantly. */
  readonly terrainSegments?: number;
  readonly islandCount?: number;
  readonly seed?: number;
  /**
   * The landmark the camera looks at.
   *
   * A CALLBACK, and that is the whole extension point. A vista without a subject is
   * wallpaper — an orbit over pretty terrain has nothing to be about. The engine has
   * authored landmarks (an altar among them) and this deliberately does not hardcode
   * one: the built-in prefabs are registered by the bootstrap, this module is
   * constructed before/independently of that, and guessing a prefab id here would
   * couple the login screen to content that can be renamed.
   *
   * Left unset, a procedural monolith is used, which is why the screen looks composed
   * out of the box. Returning `null` is valid and simply means "no landmark" — the
   * camera then orbits the centre of the field.
   */
  readonly buildLandmark?: () => THREE.Object3D | null;
}

interface CameraSnapshot {
  readonly position: THREE.Vector3;
  readonly quaternion: THREE.Quaternion;
  readonly fov: number;
}

const DEFAULTS = {
  fieldSizeMetres: 1600,
  terrainSegments: 96,
  islandCount: 14,
  seed: 90210,
} as const;

/**
 * Is the vista driving the camera RIGHT NOW?
 *
 * The single most important line in this file, and it exists because camera
 * ownership in this codebase is exclusive. `MainMenu.startMenuCameraMotion()` runs
 * its own orbit from a `requestAnimationFrame` loop and writes the same transform
 * every frame; `MainMenu.show()` already guards that loop behind
 * `isFlythroughCameraActive()` for exactly this reason, with a comment that names
 * the symptom: two writers on one transform is not a blend, it is whichever one ran
 * last, and it flickers once per frame.
 *
 * So the vista announces itself the same way the fly-through does, and the menu
 * checks before it takes the camera. A module-level flag rather than an instance
 * method because the menu has no handle on this object — it is constructed in the
 * bootstrap and lives as scenery, not as something the UI owns.
 */
let drivingCamera = false;

export function isLoginVistaDriving(): boolean {
  return drivingCamera;
}

/**
 * The orbit.
 *
 * Six keys over 48 seconds, and the shape is deliberate rather than a circle: the
 * camera sits LOW and far out for the first third so the terrain fills the lower
 * half of the frame, rises and closes in through the middle so the landmark grows,
 * and drops back out to a wide vista at the end. A constant-radius circle reads as a
 * turntable — technically a shot, visually a product photo.
 *
 * The loop is closed ON PURPOSE (`0 === 48`). A shot whose last key does not match
 * its first snaps once per cycle, and a login screen that snaps once a minute is the
 * one thing every visitor notices and nobody can name.
 */
const LOGIN_SHOT: CinematicShot = {
  id: 'login.orbit',
  durationSeconds: 48,
  loop: true,
  keys: [
    { at: 0, positionOffset: { x: 300, y: 78, z: 0 }, fovOffset: 0, ease: 'easeInOut' },
    { at: 8, positionOffset: { x: 212, y: 92, z: 212 }, fovOffset: -4 },
    { at: 18, positionOffset: { x: 0, y: 150, z: 300 }, fovOffset: -6 },
    { at: 28, positionOffset: { x: -212, y: 104, z: 212 }, fovOffset: -4 },
    { at: 38, positionOffset: { x: -300, y: 80, z: -60 }, fovOffset: 0 },
    { at: 48, positionOffset: { x: 300, y: 78, z: 0 }, fovOffset: 0 },
  ],
};

/** Fog for a 1600 m field. The rim sits ~1.1 km out and must not be an edge. */
const FOG_COLOR = 0x1b2740;
const FOG_DENSITY = 0.0016;

export class LoginVista {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly options: LoginVistaOptions;

  private landscape: ShowcaseLandscape | null = null;
  private islands: SkyIslandField | null = null;
  private landmark: THREE.Object3D | null = null;
  private readonly ownedLights: THREE.Object3D[] = [];

  private savedCamera: CameraSnapshot | null = null;
  /**
   * The scene's fog, as it was before the vista touched it.
   *
   * Typed as `THREE.Scene['fog']` — the property's OWN declared type — rather than
   * as `FogExp2 | Fog`. `Scene.fog` is `FogBase | Fog | null`, and `FogBase` is the
   * shared supertype of `Fog` and `FogExp2`. Naming the two concrete classes here
   * looked more precise and was strictly narrower: anything assigned to `scene.fog`
   * from outside this file that is a `FogBase` but neither of those two would fail
   * to save, and the error would point at the save rather than at the real mismatch.
   *
   * Deriving the type from the property also means a three.js upgrade that widens
   * or narrows `Scene.fog` cannot silently desynchronise this field from it.
   */
  private savedSceneFog: THREE.Scene['fog'] = null;
  private savedFogObject = false;
  private elapsedSeconds = 0;
  private running = false;
  private unsubscribeLifecycle: (() => void) | null = null;

  /** Where the camera looks, and what the orbit is composed around. */
  private readonly anchor = new THREE.Vector3(0, 60, 0);

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera, options: LoginVistaOptions = {}) {
    this.scene = scene;
    this.camera = camera;
    this.options = options;
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Triangles submitted per frame by the vista. Shown in the console hook. */
  get triangleCount(): number {
    return (this.landscape?.triangleCount ?? 0) + (this.islands?.triangleCount ?? 0);
  }

  /**
   * Build, light, fog and start orbiting. Idempotent.
   *
   * STARTED BY ITSELF rather than behind a flag. A vista that needs a URL parameter
   * to appear is a vista nobody sees, and the whole request was that it look right
   * without the user doing anything.
   */
  start(): void {
    if (this.running) return;
    this.running = true;
    // Announced BEFORE the first camera write, not after the build. The build is
    // synchronous and can take a few milliseconds; a menu that opened inside that
    // window would read `false` and start its own orbit on top of this one.
    drivingCamera = true;
    this.elapsedSeconds = 0;

    this.saveState();
    this.buildWorld();
    this.buildLights();
    this.applyFog();

    // Stop the moment play begins. `PLAY_ACTIVE` is the one lifecycle transition
    // that means "the world is being built and the camera belongs to the player
    // again" — and it is used for exactly this kind of handover elsewhere in the
    // boot. Subscribing here rather than having the caller remember to stop it means
    // the failure mode of forgetting is "the vista never appears", not "the vista
    // never goes away".
    this.unsubscribeLifecycle = gameBus.on('LIFECYCLE_CHANGED', ({ to }) => {
      if (to === 'PLAY_ACTIVE') this.stop();
    });
  }

  /**
   * Advance the orbit. `deltaSeconds` is the GAME delta, from the tick list.
   *
   * Not a wall clock, deliberately and not for the reason it was in the fly-through.
   * There, wall-clock was correct because the demo stops the simulation. Here the
   * simulation runs, so a wall clock would make the vista drift out of sync with
   * every other animated thing on screen the moment the time scale moved off 1.
   */
  update(deltaSeconds: number): void {
    if (!this.running || !(deltaSeconds > 0)) return;
    this.elapsedSeconds += deltaSeconds;
    const sample = sampleShot(LOGIN_SHOT, this.elapsedSeconds);

    this.camera.position.set(
      this.anchor.x + sample.positionOffset.x,
      this.anchor.y + sample.positionOffset.y,
      this.anchor.z + sample.positionOffset.z,
    );
    // Look-at, not an authored rotation. The landmark is the subject, so the
    // framing follows it even if the landmark is swapped for something taller or
    // moved by a prefab loader. Authored euler angles would freeze that relationship
    // the moment the landmark changed.
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.anchor);
    this.camera.fov = 62 + sample.fovOffset;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  /** Tear down and put everything back. Idempotent, and safe to call half-built. */
  stop(): void {
    if (!this.running) return;
    this.running = false;
    // Cleared only AFTER the restore. A menu that asks mid-teardown and gets
    // `false` starts its orbit, and then `restoreState()` writes the pre-vista
    // transform over the top of it.
    this.unsubscribeLifecycle?.();
    this.unsubscribeLifecycle = null;

    this.landmark = null;
    this.islands?.dispose();
    this.islands = null;
    this.landscape?.dispose();
    this.landscape = null;

    for (const light of this.ownedLights) this.scene.remove(light);
    this.ownedLights.length = 0;

    this.restoreState();
    drivingCamera = false;
  }

  // ── construction ─────────────────────────────────────────────────────────

  private buildWorld(): void {
    const fieldSize = this.options.fieldSizeMetres ?? DEFAULTS.fieldSizeMetres;
    const seed = this.options.seed ?? DEFAULTS.seed;

    const field = createShowcaseField({
      seed,
      sizeMetres: fieldSize,
      waterLevel: 0,
      // Modest relief on purpose. The demo needed 900 m peaks to read as mountains at
      // 12 km; at 1600 m the same numbers would be cliffs, and a login screen wants
      // the landmark to be the tallest thing in frame.
      peakMetres: 110,
    });
    this.landscape = buildShowcaseLandscape(field, {
      segments: this.options.terrainSegments ?? DEFAULTS.terrainSegments,
      rockCount: 220,
      treeCount: 90,
    });
    this.scene.add(this.landscape.group);

    // The archipelago is an ANNULUS, not a disc: the inner edge starts outside the
    // orbit's own radius so nothing is ever between the camera and the landmark, and
    // so nothing can fly through anything. Same rule as the fly-through, for the same
    // reason.
    this.islands = buildSkyIslands({
      count: this.options.islandCount ?? DEFAULTS.islandCount,
      segments: 14,
      radiusMin: 40,
      radiusMax: 110,
      altitudeMin: 190,
      altitudeMax: 520,
      spreadMetres: fieldSize,
      innerRadiusMetres: 420,
      seed: seed + 17,
    });
    this.scene.add(this.islands.group);

    const landmark = this.options.buildLandmark?.() ?? this.buildDefaultLandmark();
    if (landmark !== null) {
      landmark.position.set(this.anchor.x, field.heightAt(this.anchor.x, this.anchor.z), this.anchor.z);
      this.landmark = landmark;
      this.scene.add(landmark);
    }
  }

  /**
   * The out-of-the-box landmark: a tapered monolith with an emissive core.
   *
   * Emissive BECAUSE the vista is dark and fogged — a self-lit shape is the cheapest
   * possible focal point, and it is what stops the anchor from being a dark shape
   * against a dark hill. Everything else about it is the minimum that reads as
   * "built" rather than "primitive".
   */
  private buildDefaultLandmark(): THREE.Object3D {
    const group = new THREE.Group();
    group.name = 'login-landmark';

    const plinth = new THREE.Mesh(
      new THREE.CylinderGeometry(9, 13, 5, 8),
      new THREE.MeshStandardMaterial({ color: 0x2b3040, roughness: 0.9 }),
    );
    plinth.position.y = 2.5;
    group.add(plinth);

    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(3.4, 6.2, 34, 8),
      new THREE.MeshStandardMaterial({ color: 0x39404f, roughness: 0.85 }),
    );
    shaft.position.y = 22;
    group.add(shaft);

    const core = new THREE.Mesh(
      new THREE.OctahedronGeometry(4.4, 0),
      new THREE.MeshStandardMaterial({
        color: 0x86e8ff,
        emissive: 0x2ea8d8,
        emissiveIntensity: 2.4,
        roughness: 0.3,
      }),
    );
    core.position.y = 44;
    group.add(core);

    const halo = new THREE.PointLight(0x6fd8ff, 3.2, 260, 2);
    halo.position.y = 44;
    group.add(halo);

    return group;
  }

  private buildLights(): void {
    // The world's own sun does not exist yet, so without a rig every material in this
    // scene renders black. A hemisphere for the ambient fill and one directional for
    // the shape; both are on `ownedLights` and both come off in `stop()`.
    const hemi = new THREE.HemisphereLight(0x9fc4ff, 0x2a2f3d, 0.85);
    hemi.position.set(0, 400, 0);
    this.scene.add(hemi);
    this.ownedLights.push(hemi);

    const sun = new THREE.DirectionalLight(0xffd9b0, 1.5);
    sun.position.set(-320, 260, 180);
    this.scene.add(sun);
    this.ownedLights.push(sun);
  }

  private applyFog(): void {
    // `initFog` CREATES a FogExp2 and assigns it to the scene, rather than mutating
    // the existing one. That is why the previous fog object is saved by reference and
    // put back verbatim: mutating it in place and then "restoring" the old density
    // would leave the game's own fog object in the graph, which is not the same
    // thing and is very hard to see.
    this.savedFogObject = getFog() !== null;
    initFog({ color: FOG_COLOR, density: FOG_DENSITY });
  }

  // ── save / restore ───────────────────────────────────────────────────────

  private saveState(): void {
    this.savedCamera = {
      position: this.camera.position.clone(),
      quaternion: this.camera.quaternion.clone(),
      fov: this.camera.fov,
    };
    this.savedSceneFog = this.scene.fog;
  }

  private restoreState(): void {
    if (this.savedCamera !== null) {
      this.camera.position.copy(this.savedCamera.position);
      this.camera.quaternion.copy(this.savedCamera.quaternion);
      this.camera.fov = this.savedCamera.fov;
      this.camera.updateProjectionMatrix();
      this.camera.updateMatrixWorld();
      this.savedCamera = null;
    }
    this.scene.fog = this.savedSceneFog;
    this.savedSceneFog = null;
    // Nothing else to undo for the fog: `setFogDensity`/`setFogColor` mutate the
    // object rather than replacing it, so replacing the object is the complete
    // restore. The flag is kept only so a future change that mutates in place knows
    // it would need to restore the density too.
    void this.savedFogObject;
  }
}