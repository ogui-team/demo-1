// File: client/src/4-runtime/runtime/login/LoginVista.ts
//
// THE LOGIN SCREEN'S WORLD
// ========================
// A sign-in screen needs something behind it. At that point in the boot there is
// nothing: no terrain, no sky, no sun, a scene that renders as a flat clear colour
// behind an opaque menu. So this builds something to look at, holds one frame on it,
// and then puts every single thing back.
//
// IT IS THE LOGIN SCREEN'S, NOT THE MENU'S
// -----------------------------------------
// It used to be constructed and started during bootstrap and torn down on `PLAY_ACTIVE`,
// which made it the backdrop of every menu from boot until a match began — including
// the main menu, which is a different picture. It is now driven by
// `FrontEndCameraStage`: it builds itself when the login screen takes the camera and
// tears itself down when anything else does.
//
// WHAT IT OWNS, AND WHY IT HAS TO OWN ALL OF IT
// ----------------------------------------------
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
// So: direct camera writes, saved and restored.
//
// A STATIC SHOT, NOT A TOUR
// -------------------------
// It used to orbit: six keys over 48 seconds around the landmark, sampled every tick.
// That was a screensaver, and it was the wrong picture for the screen that wanted it —
// a sign-in form wants a held frame, the way a WoW login screen holds one. The 48 s shot
// is gone and what is left is a fixed pose. One writer, written every tick, no clock:
// `update()` re-applies the SAME transform, which is idempotent, so it cannot drift and
// it cannot fight anybody, because the stage guarantees there is no second writer.

import * as THREE from 'three';
import { getFog, initFog } from '@engine/2-systems/render/Fog';
import {
  buildShowcaseLandscape,
  createShowcaseField,
  type ShowcaseLandscape,
} from '@engine/2-systems/render/cinematic/ShowcaseLandscape';
import { buildSkyIslands, type SkyIslandField } from '@engine/2-systems/render/cinematic/SkyIslands';
import {
  getFrontEndCameraMode,
  onFrontEndCameraModeChanged,
} from '@engine/4-runtime/runtime/camera/FrontEndCameraStage';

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
 * The held frame.
 *
 * The landmark stands at the field's centre and this is the only place its framing
 * lives. A camera out in front of it at eye-ish height, low enough that the shaft reads
 * as tall, close enough that it fills the middle of the viewport rather than sitting in
 * a landscape — the pillar is the subject, and the terrain is the room it is standing in.
 *
 * These four numbers are the whole shot. They are constants rather than options because
 * nothing about them varies per install; when the framing needs to change, this is the
 * one block to change, and it is three lines above the pose that uses it.
 */
/**
 * Which picture the backdrop is showing.
 *
 * Two, not one, because the main menu and the sign-in screen are two different decisions
 * and the user reads them as two different screens: the menu is "the game you are about to
 * open", the sign-in is "the game you are about to enter". Giving both the monolith made
 * the menu look like a sub-screen of multiplayer, and giving the menu the monolith meant
 * the sign-in had nothing left to reveal.
 *
 * The composition is NOT a camera mode. `FrontEndCameraStage` answers "who is writing the
 * camera", and one owner at a time is the property that module exists for; folding "which
 * picture" into that enum would put backdrop content into a camera-authority module and give
 * every `switch` over the union a second question to answer. So the stage still says `vista`,
 * and the screen says which composition it wants.
 */
export type FrontEndBackdropComposition = 'login' | 'mainMenu';

interface CompositionPose {
  /** Metres back from the anchor, along +Z. */
  readonly distanceMetres: number;
  /** Metres above the higher of the two footings. */
  readonly heightMetres: number;
  /** What the camera looks at. */
  readonly lookAtHeightMetres: number;
  readonly fovDegrees: number;
}

interface CompositionSpec {
  readonly seed: number;
  readonly islandCount: number;
  readonly innerRadiusMetres: number;
  /**
   * Whether this composition has a subject. False means the camera looks at the middle
   * distance of open terrain, which is the point of the main menu: a landscape, not a
   * monument.
   */
  readonly landmark: boolean;
  /**
   * Whether this composition starts at night (dark zenith, dense fog). The main menu
   * starts at night; the sign-in screen keeps dusk.
   */
  readonly nightSky: boolean;
  /**
   * Whether this composition has a reflective lake. The lake mirrors the sky and the
   * terrain. Main menu only.
   */
  readonly reflectiveWater: boolean;
  readonly pose: CompositionPose;
};

/**
 * The two pictures.
 *
 * The login pose is unchanged from the original single `LOGIN_POSE` — only the islands moved
 * (see `COMPOSITIONS.islandCount`). The main-menu pose is deliberately WIDER and HIGHER: at
 * 62 m with a 44° lens the terrain fills the frame and reads as the inside of a hillside,
 * which is the shot the menu already had and did not want. At 260 m and 52° the same field
 * reads as a valley, and the extra altitude is what puts the horizon in the upper third
 * instead of behind the menu panel.
 *
 * Both land on the SAME seed by accident worth keeping: a different one for the menu means
 * the two screens do not show the same hill, which is what makes them read as two places.
 */
const COMPOSITIONS: Readonly<Record<FrontEndBackdropComposition, CompositionSpec>> = {
  login: {
    seed: 90210,
    // 14 was a visible crown of islands around the monolith; the shot is a portrait of a
    // pillar, and three distant ones still give the frame depth without competing.
    islandCount: 3,
    innerRadiusMetres: 700,
    landmark: true,
    nightSky: false,
    reflectiveWater: false,
    pose: { distanceMetres: 62, heightMetres: 9, lookAtHeightMetres: 24, fovDegrees: 44 },
  },
  mainMenu: {
    seed: 4711,
    islandCount: 0,
    innerRadiusMetres: 700,
    landmark: false,
    nightSky: true,
    reflectiveWater: true,
    pose: { distanceMetres: 260, heightMetres: 95, lookAtHeightMetres: 40, fovDegrees: 52 },
  },
};

/** Fog for a 1600 m field. The rim sits ~1.1 km out and must not be an edge. */
const FOG_COLOR = 0x1b2740;
const FOG_DENSITY = 0.0016;

/** Night fog is a deep navy so it reads as empty space beyond the far hills,
 * not as a separate band against the night sky. Matches DayNightCycle's
 * C_SKY_HORIZON_NIGHT so the sky and fog can't disagree. Kept light enough
 * that distant terrain on a 1600 m field stays visible instead of vanishing
 * into black fog. */
const NIGHT_FOG_COLOR = 0x04060c;
const NIGHT_FOG_DENSITY = 0.003;

/**
 * The zenith of the sky, and the second stop is the fog colour itself.
 *
 * The bottom stop IS `FOG_COLOR` on purpose: distant terrain fades to the fog colour, so
 * a sky that ends anywhere else leaves a visible seam at the horizon — the tell of a
 * backdrop nobody finished. Matching them makes the rim dissolve instead of stop.
 */
const SKY_ZENITH_COLOR = 0x070c18;

/** The night zenith: near-black, matches DayNightCycle C_SKY_TOP_NIGHT. */
const NIGHT_ZENITH_COLOR = 0x01020a;

/** The night horizon: dark navy, matches DayNightCycle C_SKY_HORIZON_NIGHT so the
 * sky gradient is visible against black zenith instead of disappearing into it. */
const NIGHT_HORIZON_COLOR = 0x04060c;

/**
 * `?night` / `?day` on the page URL force the backdrop's time of day regardless of the
 * composition default, so the engine can be started at night (or day) on demand.
 * Read once at module evaluation; `document` is unavailable in Node/test contexts.
 */
function timeOfDayFlagFromUrl(): 'night' | 'day' | null {
  if (typeof document === 'undefined') return null;
  try {
    const params = new URLSearchParams(location.search);
    if (params.has('day')) return 'day';
    if (params.has('night')) return 'night';
    return null;
  } catch {
    return null;
  }
}
const TIME_OF_DAY_FORCED = timeOfDayFlagFromUrl();

/**
 * The sky, painted once and reused for the lifetime of the page.
 *
 * WHY THIS EXISTS AT ALL: the scene had NO sky. `initScene()` leaves
 * `scene.background = new THREE.Color(0x909090)` — a flat mid-grey — and the vista owns
 * fog, the camera, the lights and the scene graph but never the background. So every
 * menu screen was a green valley under a grey void, which reads as an unfinished
 * benchmark rather than a place. That is the whole of the reported "the camera doesn't
 * know what to show".
 *
 * A gradient rather than a skybox or a sphere: it is a full-screen quad, so it costs no
 * geometry, has no per-frame re-centring to forget, and cannot poke through the far
 * plane. 8x256 stretched, painted in place, exactly like the fly-through's sky.
 */
const SKY_TEXTURE_WIDTH = 8;
const SKY_TEXTURE_HEIGHT = 256;

let skyTexture: THREE.CanvasTexture | null = null;
let nightSkyTexture: THREE.CanvasTexture | null = null;

function getSkyTexture(zenith: number, horizon: number): THREE.CanvasTexture | null {
  const cache = zenith === NIGHT_ZENITH_COLOR ? nightSkyTexture : skyTexture;
  if (cache !== null) return cache;
  if (typeof document === 'undefined') return null;

  const canvas = document.createElement('canvas');
  canvas.width = SKY_TEXTURE_WIDTH;
  canvas.height = SKY_TEXTURE_HEIGHT;
  const context = canvas.getContext('2d');
  if (context === null) return null;

  const texture = new THREE.CanvasTexture(canvas);
  // Assigned through a structural view rather than `THREE.SRGBColorSpace` so this file
  // keeps working against a three build whose colour-management constants are named
  // differently — the canvas holds sRGB bytes and without this the gradient renders
  // washed out. Same reasoning as the fly-through's own sky.
  const colourSpaceAware = texture as unknown as { colorSpace?: string };
  if ('colorSpace' in colourSpaceAware) {
    colourSpaceAware.colorSpace = 'srgb';
  }

  const z = new THREE.Color(zenith);
  const h = new THREE.Color(horizon);
  const gradient = context.createLinearGradient(0, 0, 0, canvas.height);
  gradient.addColorStop(0, `#${z.getHexString()}`);
  gradient.addColorStop(1, `#${h.getHexString()}`);
  context.fillStyle = gradient;
  context.fillRect(0, 0, canvas.width, canvas.height);
  texture.needsUpdate = true;

  if (zenith === NIGHT_ZENITH_COLOR) {
    nightSkyTexture = texture;
  } else {
    skyTexture = texture;
  }
  return texture;
}

/**
 * The constructed backdrop, or null before the bootstrap has made one.
 *
 * A module singleton for the same reason `getFlythroughCameraSystem()` exists: the menu is
 * built by `UICompositionCoordinator`, the vista by `bootstrapClientRuntime`, and neither
 * constructs the other. Threading an instance through would mean a third module holding a
 * reference purely to pass it along.
 *
 * `null` is a real answer, not an error state. A boot with no scene or no camera has no
 * backdrop, and the menu asking for one anyway must degrade to no picture rather than throw.
 */
let activeVista: LoginVista | null = null;

export function getLoginVista(): LoginVista | null {
  return activeVista;
}

/** Called by the bootstrap right after it constructs one. Returns what it was given back. */
export function registerLoginVista(vista: LoginVista | null): LoginVista | null {
  activeVista = vista;
  return vista;
}

/** Pre-allocated, because `update()` runs every tick and `lookAt` takes a vector. */
const _LOOK_AT = new THREE.Vector3();

/** The terrain, while it is built. Structural, so the field type is not imported twice. */
type HeightField = { heightAt: (x: number, z: number) => number };

export class LoginVista {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly options: LoginVistaOptions;

  /** Which picture to build. Read at `start()`, so it must be set before the mode changes. */
  private composition: FrontEndBackdropComposition = 'mainMenu';

  private landscape: ShowcaseLandscape | null = null;
  /** Kept for diagnostics while built; null between builds. See `fieldHeightAt`. */
  private field: HeightField | null = null;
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
  /**
   * The scene's background as it was before the vista put its sky up.
   *
   * Same reasoning as `savedSceneFog`, and typed the same way on purpose — derive it from
   * the property so a three.js upgrade that changes what `Scene.background` accepts cannot
   * desynchronise this field from it.
   */
  private savedSceneBackground: THREE.Scene['background'] = null;
  private savedFogObject = false;
  private running = false;
  private unsubscribeCameraMode: (() => void) | null = null;

  /**
   * The landmark's footing, in world XZ. The camera pose is measured from here, so the
   * landmark and the framing cannot drift apart.
   */
  private readonly anchor = new THREE.Vector3(0, 0, 0);

  /**
   * Ground height at the CAMERA's own XZ, sampled once per build.
   *
   * This exists because `LOGIN_POSE.heightMetres` used to be added to the ANCHOR's ground
   * height — the ground the landmark stands on — and then applied at a point 62 m away.
   * Nothing sampled the ground in between, and with `peakMetres: 110` on a 1600 m field
   * the rise between the pillar's footing and the camera's own patch can easily exceed the
   * 9 m the pose lifts by. When it does, the camera is set BELOW the surface it is looking
   * across, and the shot is the inside of a hillside: reported as "the ground clips into the
   * tower".
   */
  private cameraGroundY = 0;

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera, options: LoginVistaOptions = {}) {
    this.scene = scene;
    this.camera = camera;
    this.options = options;
    registerLoginVista(this);
  }

  /**
   * Choose the picture.
   *
   * Takes effect immediately when the backdrop is already up (`rebuild()`), and on the next
   * `start()` when it is not — which is the case the menu relies on, because it sets the
   * composition BEFORE claiming the mode, so the two settle inside one frame and the vista is
   * built once with the right picture rather than built and immediately thrown away.
   *
   * Setting the same composition twice is free and does not rebuild.
   */
  setComposition(composition: FrontEndBackdropComposition): void {
    if (composition === this.composition) return;
    this.composition = composition;
    if (this.running) this.rebuild();
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Triangles submitted per frame by the vista. Shown in the console hook. */
  get triangleCount(): number {
    return (this.landscape?.triangleCount ?? 0) + (this.islands?.triangleCount ?? 0);
  }

  /**
   * Ground height at a point of this backdrop's terrain. Diagnostics and tests.
   *
   * Exists because "is the subject visible" is a question about the TERRAIN, and the camera
   * transform cannot answer it — a legally-placed camera looking at a landmark behind a ridge
   * is exactly the failure that shipped, and reading it off `camera.position` would have shown
   * nothing wrong. Returns 0 rather than throwing when no backdrop is up, because a console
   * hook must not be the thing that breaks.
   */
  fieldHeightAt(x: number, z: number): number {
    return this.field?.heightAt(x, z) ?? 0;
  }

  /**
   * Follow the camera stage: run while a menu that wants the monolith holds the camera,
   * stand down the moment anything else does.
   *
   * THE SCREEN DECIDES, NOT THE VISTA. `start()` used to be called by the bootstrap,
   * which meant the vista was the backdrop of every menu from boot until play began —
   * including the main menu, which is a different picture entirely. Now the menu sets
   * the stage's mode per screen and this reacts, so the vista exists for exactly as long
   * as the screens that want it are on screen, and not one frame longer.
   *
   * The failure mode of the alternative is a caller that forgets: a backdrop whose
   * teardown somebody has to remember is a backdrop that eventually follows the player
   * into the frontier.
   */
  attachToCameraStage(): void {
    this.unsubscribeCameraMode ??= onFrontEndCameraModeChanged((next) => {
      if (next === 'vista') this.start();
      else this.stop();
    });

    // The transition that already happened. Subscribing is not enough on its own: the menu
    // is constructed and shown during the boot, and the vista is constructed further down the
    // same boot. So the mode is already `vista` by the time this is called, the listener has
    // nothing to catch, and without this line the backdrop simply never builds — which reads
    // as "the menu is black" and blames the camera.
    //
    // Mirrors the same race on the way out: a `stop()` is not needed, because a mode change
    // after attaching does fire the listener normally.
    if (getFrontEndCameraMode() === 'vista') this.start();
  }

  /** Build, light, fog, sky and take the held frame. Idempotent. */
  start(): void {
    if (this.running) return;
    this.running = true;

    this.saveState();
    this.buildWorld();
    this.buildLights();
    this.applyFog();
    this.applySky();
    this.applyPose();
  }

  /**
   * Put the camera on the held frame. Once, at build time.
   *
   * Look-at rather than an authored rotation: the landmark is the subject, so the framing
   * follows it even if the landmark is swapped for something taller or moved by a prefab
   * loader. Authored euler angles would freeze that relationship the moment the landmark
   * changed.
   */
  private applyPose(): void {
    // Max of the two footings, not the anchor's alone. On a flat patch they are equal and
    // this is the documented shot; where the ground rises toward the camera it lifts the
    // camera clear of the surface it would otherwise be looking through. The look-at stays
    // on the anchor, because the SUBJECT is the shaft and the shaft did not move.
    const groundY = Math.max(this.anchor.y, this.cameraGroundY);
    const pose = COMPOSITIONS[this.composition].pose;
    this.camera.position.set(
      this.anchor.x,
      groundY + pose.heightMetres,
      this.anchor.z + pose.distanceMetres,
    );
    this.camera.up.set(0, 1, 0);
    _LOOK_AT.set(this.anchor.x, this.anchor.y + pose.lookAtHeightMetres, this.anchor.z);
    this.camera.lookAt(_LOOK_AT);
    this.camera.fov = pose.fovDegrees;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  /**
   * Hold the frame. `deltaSeconds` is the GAME delta, from the tick list.
   *
   * WRITTEN ONCE, NOT EVERY TICK.
   *
   * It was called from the tick list and re-applied the identical transform on every
   * frame, on the argument that a per-frame rewrite is free and immune to anything else
   * that touches the camera. It is idempotent but it is not free: `updateProjectionMatrix`
   * recomputes a matrix and calls `updateMatrixWorld` twice more, 60 times a second, for a
   * picture that does not change. The immunity argument is also weaker than it looked —
   * the only other writer was the menu camera, and `FrontEndCameraStage` now guarantees
   * exactly one of them exists, so there is nothing to be robust against.
   *
   * The pose is applied in `start()`, immediately after the build. What could move the
   * camera afterwards is the game loop's own transition into play, and that is precisely
   * the transition that takes the stage to `'game'` and stops this object.
   *
   * The method stays on the tick list because the bootstrap registers it there and a
   * no-op tick is cheaper than unregistering it; `deltaSeconds` is accepted and unused for
   * the same reason `MainMenu.applyMenuCamera` writes on every screen change rather than
   * only on a mode change.
   */
  update(deltaSeconds: number): void {
    if (!this.running || !(deltaSeconds > 0)) return;
    // The stage owns the camera now, and only the stage. Nothing to do per frame.
    void deltaSeconds;
  }

  /** Tear down and put everything back. Idempotent, and safe to call half-built. */
  stop(): void {
    if (!this.running) return;
    this.running = false;

    this.teardownWorld();
    this.restoreState();
  }

  /**
   * Drop the built world WITHOUT touching the saved camera or fog.
   *
   * Split out of `stop()` because the two callers want opposite halves of it. `stop()` is
   * "the backdrop is going away": tear the world down, then put the camera and the fog back
   * the way the session had them. `rebuild()` is "the backdrop is staying, but it is a
   * different picture": the camera and fog it owns are still its own, and restoring them
   * before rebuilding would hand it back a transform it is about to overwrite anyway.
   */
  private teardownWorld(): void {
    // The landmark is a plain Group ADDED TO THE SCENE, and nulling the field is not
    // removing it. `islands.dispose()` and `landscape.dispose()` each take their own group
    // out; the landmark had no such call, so it survived every `stop()` and went into the
    // match with the session — which is how a login-screen monolith ended up standing in
    // the middle distance on Aurelia, visible from spawn.
    //
    // It only became visible once the attach-race fix made the vista build at all. Before
    // that the backdrop usually never started, so there was nothing to leak; fixing the
    // start exposed the missing cleanup underneath it.
    if (this.landmark !== null) {
      this.scene.remove(this.landmark);
      this.landmark = null;
    }
    this.field = null;
    this.islands?.dispose();
    this.islands = null;
    this.landscape?.dispose();
    this.landscape = null;

    for (const light of this.ownedLights) this.scene.remove(light);
    this.ownedLights.length = 0;
  }

  /**
   * Rebuild the world in place, for a composition change while the backdrop is up.
   *
   * THIS IS WHY `setComposition` CANNOT JUST CALL `start()`. `start()` is idempotent by an
   * early return on `running`, which is right for the mode listener — a stage transition to
   * the mode the vista already holds should not rebuild 18k triangles — and wrong here.
   * Calling it produced the worst possible half-state: the POSE came from the new
   * composition and the GEOMETRY from the old one, so the sign-in screen framed the
   * monolith's 62 m portrait at the menu's 260 m valley pose, against a landscape that had
   * been built without a landmark at all. No tower, no landscape, no error anywhere.
   */
  private rebuild(): void {
    this.teardownWorld();
    this.buildWorld();
    this.buildLights();
    this.applyFog();
    // Not `saveState()` again — the background is already this vista's, and re-saving
    // would capture its own sky and "restore" that later. See `rebuild`'s docblock.
    this.applySky();
    this.applyPose();
  }

  /**
   * Stop and stop listening. The bootstrap owns the lifetime; nothing else may
   * re-attach, because a second subscription to the same stage would start the vista
   * twice on one mode change.
   */
  dispose(): void {
    this.stop();
    this.unsubscribeCameraMode?.();
    this.unsubscribeCameraMode = null;
  }

  // ── construction ─────────────────────────────────────────────────────────

  private buildWorld(): void {
    const fieldSize = this.options.fieldSizeMetres ?? DEFAULTS.fieldSizeMetres;
    const spec = COMPOSITIONS[this.composition];
    // The composition owns the seed unless the caller pinned one, so an embedder that
    // passes `seed` still gets exactly the landscape it asked for in both pictures.
    const seed = this.options.seed ?? spec.seed;

    // The lake surface: raised above sea level so the reflective water reads as a real
    // body of water rather than a thin shoreline. Terrain below it colours as silt/shore,
    // so the lake bed reads correctly instead of cutting holes in the field.
    const waterLevel = spec.reflectiveWater ? 40 : 0;

    const field = createShowcaseField({
      seed,
      sizeMetres: fieldSize,
      waterLevel,
      // Modest relief on purpose. The demo needed 900 m peaks to read as mountains at
      // 12 km; at 1600 m the same numbers would be cliffs, and a login screen wants
      // the landmark to be the tallest thing in frame.
      peakMetres: 110,
    });

    // BEFORE anything is placed. The landmark used to stand at the field's centre, which
    // for the login seed is 17.3 m BELOW the waterline, with the ground 62 m away 36.5 m
    // higher. So the pillar stood in a basin, the camera stood on the ridge above it, and
    // the shot was a grey wall of intervening hillside and water with the subject behind it.
    // Measuring confirmed both halves: the old pose put the camera 27 m under the surface
    // it was looking across, and no amount of clamping fixes a subject that cannot be seen.
    const anchor = this.chooseAnchor(field, fieldSize, spec.pose.distanceMetres, waterLevel);
    this.anchor.copy(anchor);
    this.field = field;
    this.landscape = buildShowcaseLandscape(field, {
      segments: this.options.terrainSegments ?? DEFAULTS.terrainSegments,
      rockCount: 220,
      treeCount: 90,
      reflectiveWater: spec.reflectiveWater,
    });
    this.scene.add(this.landscape.group);

    // The archipelago is an ANNULUS, not a disc. The camera is a fixed pose 62 m out, so
    // the inner edge has only to stay clear of that — and it does so by a wide margin,
    // which is the point of an annulus rather than a disc: nothing can end up between the
    // camera and the pillar, and nothing can fly through the shot.
    this.islands = buildSkyIslands({
      count: this.options.islandCount ?? spec.islandCount,
      segments: 14,
      radiusMin: 40,
      radiusMax: 110,
      altitudeMin: 190,
      altitudeMax: 520,
      spreadMetres: fieldSize,
      innerRadiusMetres: spec.innerRadiusMetres,
      seed: seed + 17,
    });
    this.scene.add(this.islands.group);

    const landmark = spec.landmark
      ? (this.options.buildLandmark?.() ?? this.buildDefaultLandmark())
      : null;

    // Sampled from the CHOSEN anchor, and before anything is placed on it. It used to sit
    // inside the `landmark !== null` branch, which meant a landmark-less composition
    // anchored at y = 0 — sea level — while the terrain under the camera stood elsewhere, so
    // the pose was measured from the wrong datum. The main menu has no landmark by design,
    // which is exactly how that would have shown up: a landscape at an arbitrary altitude.
    this.anchor.y = field.heightAt(this.anchor.x, this.anchor.z);

    if (landmark !== null) {
      landmark.position.set(this.anchor.x, this.anchor.y, this.anchor.z);
      this.landmark = landmark;
      this.scene.add(landmark);
    }

    // The ground UNDER THE CAMERA, sampled here because `field` is only in scope in this
    // method. See `applyPose` for why the camera cannot simply use the anchor's height.
    this.cameraGroundY = field.heightAt(
      this.anchor.x,
      this.anchor.z + spec.pose.distanceMetres,
    );
  }

  /**
   * Pick a footing the camera can actually see the landmark from.
   *
   * Two conditions, and the second is the one that matters:
   *
   *  1. The ground is above the waterline with a margin. A landmark whose footing is
   *     underwater is a landmark standing in a lake, whatever the camera does.
   *  2. The ground BETWEEN the anchor and the camera does not rise above the sight line.
   *     This is a whole-strip test, not an endpoint test: a ridge in the middle hides the
   *     subject just as effectively as a wall at the far end, and the login seed has exactly
   *     that — the camera's own patch is 36.5 m above the pillar's.
   *
   * Candidates are scanned on a coarse grid and ranked by how far they are from the field
   * centre, so the composition stays roughly where it was authored instead of jumping to
   * whichever corner happened to be flat. Deterministic: fixed scan order, explicit
   * tie-break, no randomness.
   *
   * Falls back to the centre when nothing qualifies, which is the old behaviour and a
   * visibly bad shot — but a bad shot beats a boot that throws.
   */
  private chooseAnchor(
    field: { heightAt: (x: number, z: number) => number },
    fieldSize: number,
    cameraDistance: number,
    waterLevel: number,
  ): THREE.Vector3 {
    const MIN_FREEBOARD_METRES = 3;
    // How far the ground may rise between the two before the pillar is hidden. Small on
    // purpose: this is a portrait shot from 62 m, not a valley vista.
    const MAX_SIGHTLINE_RISE_METRES = 6;
    const STEPS = 20;
    const SIGHTLINE_PROBES = 8;

    const span = fieldSize * 0.7;
    let best: THREE.Vector3 | null = null;
    let bestDistanceSq = Infinity;

    for (let ix = 0; ix <= STEPS; ix += 1) {
      const z = (ix / STEPS - 0.5) * span;
      for (let iz = 0; iz <= STEPS; iz += 1) {
        const x = (iz / STEPS - 0.5) * span;
        const ground = field.heightAt(x, z);
        if (ground <= waterLevel + MIN_FREEBOARD_METRES) continue;

        let clear = true;
        for (let probe = 1; probe <= SIGHTLINE_PROBES; probe += 1) {
          const t = probe / (SIGHTLINE_PROBES + 1);
          const between = field.heightAt(x, z + cameraDistance * t);
          if (between > ground + MAX_SIGHTLINE_RISE_METRES) {
            clear = false;
            break;
          }
        }
        if (!clear) continue;

        const distanceSq = x * x + z * z;
        if (distanceSq < bestDistanceSq) {
          bestDistanceSq = distanceSq;
          best = new THREE.Vector3(x, 0, z);
        }
      }
    }

    return best ?? new THREE.Vector3(0, 0, 0);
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

    const night = this.effectiveNight();

    const plinth = new THREE.Mesh(
      new THREE.CylinderGeometry(9, 13, 5, 8),
      new THREE.MeshStandardMaterial({ color: night ? 0x141824 : 0x2b3040, roughness: 0.9 }),
    );
    plinth.position.y = 2.5;
    group.add(plinth);

    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(3.4, 6.2, 34, 8),
      new THREE.MeshStandardMaterial({ color: night ? 0x1c2434 : 0x39404f, roughness: 0.85 }),
    );
    shaft.position.y = 22;
    group.add(shaft);

    const core = new THREE.Mesh(
      new THREE.OctahedronGeometry(4.4, 0),
      new THREE.MeshStandardMaterial({
        color: night ? 0x2a3a5c : 0x86e8ff,
        emissive: night ? 0x0a142a : 0x2ea8d8,
        emissiveIntensity: night ? 1.2 : 2.4,
        roughness: 0.3,
      }),
    );
    core.position.y = 44;
    group.add(core);

    const halo = new THREE.PointLight(
      night ? 0x2a3a5c : 0x6fd8ff,
      night ? 0.8 : 3.2,
      260,
      2,
    );
    halo.position.y = 44;
    group.add(halo);

    return group;
  }

  private buildLights(): void {
    // The world's own sun does not exist yet, so without a rig every material in this
    // scene renders black. A hemisphere for the ambient fill and one directional for
    // the shape; both are on `ownedLights` and both come off in `stop()`.
    const night = this.effectiveNight();

    const hemi = new THREE.HemisphereLight(
      night ? 0x01020a : 0x9fc4ff,
      night ? 0x04060c : 0x2a2f3d,
      night ? 0.4 : 0.85,
    );
    hemi.position.set(0, 400, 0);
    this.scene.add(hemi);
    this.ownedLights.push(hemi);

    const sun = new THREE.DirectionalLight(
      night ? 0x4a5568 : 0xffd9b0,
      night ? 0.35 : 1.5,
    );
    sun.position.set(-320, 260, 180);
    this.scene.add(sun);
    this.ownedLights.push(sun);
  }

  private applyFog(): void {
    // `initFog` CREATES a FogExp2 and assigns it to the scene, rather than mutating the
    // existing one. That is why the previous fog object is saved by reference and
    // put back verbatim: mutating it in place and then "restoring" the old density
    // would leave the game's own fog object in the graph, which is not the same
    // thing and is very hard to see.
    this.savedFogObject = getFog() !== null;
    const night = this.effectiveNight();
    if (night) {
      initFog({ color: NIGHT_FOG_COLOR, density: NIGHT_FOG_DENSITY });
    } else {
      initFog({ color: FOG_COLOR, density: FOG_DENSITY });
    }
  }

  /**
   * The time of day actually shown: the URL flag (`?night`/`?day`) wins, otherwise the
   * composition default. Pure so it can be read from `applyFog` and `applySky` without
   * re-deriving.
   */
  private effectiveNight(): boolean {
    if (TIME_OF_DAY_FORCED === 'night') return true;
    if (TIME_OF_DAY_FORCED === 'day') return false;
    return COMPOSITIONS[this.composition].nightSky;
  }

  /**
   * Put the sky up. The scene came with a flat grey `Color` as its background, which is
   * what a menu screenshot reads as "no sky" — the valley is lit and fogged correctly
   * and then sits under a void.
   *
   * The texture is module-level and shared, so this is one assignment and not a build.
   * It is NOT disposed here: the page keeps one canvas for its lifetime, the same deal
   * as the fly-through's sky, and a `stop()`/`start()` cycle would otherwise re-upload
   * a 8x256 texture on every navigation.
   */
  private applySky(): void {
    const night = this.effectiveNight();
    const texture = night
      ? getSkyTexture(NIGHT_ZENITH_COLOR, NIGHT_HORIZON_COLOR)
      : getSkyTexture(SKY_ZENITH_COLOR, FOG_COLOR);
    if (texture === null) return;
    this.scene.background = texture;
  }

  // ── save / restore ───────────────────────────────────────────────────────

  private saveState(): void {
    this.savedCamera = {
      position: this.camera.position.clone(),
      quaternion: this.camera.quaternion.clone(),
      fov: this.camera.fov,
    };
    this.savedSceneFog = this.scene.fog;
    this.savedSceneBackground = this.scene.background;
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
    // The sky is a SHARED texture, so this is only detaching it: the canvas stays alive
    // for the next `start()`. Leaving the sky mounted would carry a login-screen gradient
    // into the frontier, which is the same class of leak as the landmark that used to
    // follow the player into a match.
    this.scene.background = this.savedSceneBackground;
    this.savedSceneBackground = null;
    // Nothing else to undo for the fog: `setFogDensity`/`setFogColor` mutate the
    // object rather than replacing it, so replacing the object is the complete
    // restore. The flag is kept only so a future change that mutates in place knows
    // it would need to restore the density too.
    void this.savedFogObject;
  }
}