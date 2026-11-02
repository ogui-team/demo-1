/**
 * 4-runtime/ui/MinigameStage.ts
 * The room the 52 action games are played in.
 *
 * WHY THIS EXISTS
 * ---------------
 * The games were built as dioramas and then dropped into the engine's own
 * world: a floor plane, a handful of primitives, no light, no backdrop, and a
 * camera 21-52 units away at an elevation of about three degrees. Measured over
 * the whole catalogue, 51 of 52 games are 2-27 meshes on a 24-40 unit floor, so
 * that camera put every one of them in a thin band at the horizon with the
 * editor's checkerboard filling the rest of the screen. The player saw "a still
 * of a weird place", and the game was in fact there the whole time.
 *
 * So the stage owns the four things a diorama needs and a game does not build:
 *
 *  1. a 3/4 camera framed from what the game actually built,
 *  2. light, because the games build none (0 lights in 51 of 52),
 *  3. a floor and a sky, so the frame is a room and not a slice of a world,
 *  4. isolation, so the engine's world is not behind it.
 *
 * ISOLATION IS A LAYER, NOT A `visible` FLAG
 * ------------------------------------------
 * Hiding the world's meshes does not work: `CullingSystem` writes `visible` on
 * every registered object every frame, so a stage that cleared the flag would
 * have it set back within one frame and the "hidden" world would reappear -
 * silently, because nothing errors. The camera's layer mask is owned by whoever
 * holds the camera, it is a single number, and no per-frame writer touches it.
 * The stage moves the mask to {@link MINIGAME_STAGE_LAYER}, stamps that layer
 * onto its own objects, and puts the mask back verbatim on unmount.
 *
 * Layer 9 on purpose: 1 is `PlayerModelSystem`'s first-person head layer, and
 * the viewmodel's `layers.enable(999)` lands on 7 because a JS shift is mod 32.
 *
 * TWO SCENE GLOBALS THAT ALREADY HAVE A PER-FRAME OWNER
 * ----------------------------------------------------
 * `scene.fog` and "the scene's brightest DirectionalLight" are NOT free for the
 * taking. `applyDayNightToScene` (2-systems/render/DayNightCycle.ts) runs every
 * frame from `startWorldAtmosphere` and:
 *
 *  - rewrites `scene.fog.color` for EVERY fog type (`FogExp2` and `Fog` alike)
 *    from the day/night sample. A stage that installed a `THREE.Fog` with its
 *    own horizon colour had that colour replaced by the world's day sky
 *    (`#cfe0f2`) within one frame, so the apron faded to a pale wall that did
 *    not match the dome above it - the exact "the horizon stop must equal the
 *    fog colour" seam, caused by a writer three files away.
 *  - adopts the scene's BRIGHTEST directional light as the world sun and
 *    re-aims it at the moon/sun position around the camera. The stage's key
 *    light was 1.35 against the world's 1.1, so it won that contest and the
 *    game was then lit from wherever the time of day put the sun.
 *
 * Measured, not assumed: the stage's key light came back from `toJSON()` at
 * intensity 3.4 and position (-54, 235, 33) - 220 m from the camera, on the
 * sun's bearing - for a value this file had authored as 1.35 above the stage.
 *
 * The answer is not to fight for the global each frame. It is to stop depending
 * on it:
 *
 *  - `scene.fog` is set to `null` while the stage is mounted and restored
 *    verbatim on unmount. The distance fade is BAKED into the apron's vertex
 *    colours instead, where no other subsystem can reach it, and the dome's
 *    horizon uses the same constant as the apron's rim, so the two agree by
 *    construction rather than by tuning.
 *  - the lights are `PointLight`s. `resolveWorldLights` only ever adopts a
 *    Directional, Ambient or Hemisphere light - its own docblock says "a point
 *    or spot light is a lamp, not a sky body, and must never be aimed at the
 *    moon" - so a lamp is exactly the kind of light a stage is allowed to own.
 *
 * THE FRAME IS BORROWED, SO IT IS PUT BACK
 * ----------------------------------------
 * Camera pose, camera fov, camera layers, `scene.fog` and every GPU resource
 * this file creates are saved or owned, and restored or disposed in
 * {@link MinigameStage.unmount}. `scene.background` is deliberately NOT taken:
 * it already has a per-frame owner (the same day/night pass), and the sky here
 * is a dome, which is the only sky whose horizon colour can sit exactly on the
 * apron's rim.
 */

import * as THREE from 'three';
import { getCameraStateAdapter } from '@engine/2-systems/camera/CameraStateAdapter';

/**
 * The camera layer a minigame renders on, and the ONLY layer it renders on.
 * Exported so a guard can assert the mask without restating the number.
 */
export const MINIGAME_STAGE_LAYER = 9;

/** Borrowed fov. Also the fov the framing maths is solved for. */
const CAMERA_FOV_DEG = 55;
/**
 * Elevation of the camera above the game. A 3/4 view: low enough that the
 * props read as standing on the floor, high enough that the floor is the frame
 * rather than a line.
 *
 * THE PITCH DECIDES WHETHER THERE IS A SKY, and the arithmetic is unforgiving.
 * The horizon sits `atan(tan(pitch) / tan(fov / 2))` of the way up the frame, so
 * any pitch above half the vertical fov puts it OFF the top edge - and a frame
 * with no horizon is a frame entirely filled by floor, which is what "a still of
 * a weird place with no background" looked like. Measured at the old 34 deg with
 * fov 55 (half = 27.5): the entire game sat on a black floor that filled 100% of
 * the screen, and the sky dome this file builds was never once in shot.
 *
 * 22 deg puts the horizon 11% down from the top edge: a readable band of sky,
 * still a clear 3/4 view of the props.
 */
const CAMERA_PITCH_DEG = 22;
/** Yaw off the z axis, so the game is seen across its diagonal and reads 3D. */
const CAMERA_AZIMUTH_DEG = 20;
/** Breathing room around the fitted silhouette. */
const CAMERA_MARGIN = 1.1;
/**
 * The apron is this many framing distances across, so its rim lands past the
 * fog-free horizon and the frame has no visible edge.
 */
const APRON_FACTOR = 8;
/** Subdivisions of the apron. The fade lives in its vertex colours. */
const APRON_SEGMENTS = 32;
/** Fade band, as a fraction of the apron's half-span measured from its centre. */
const APRON_FADE_START = 0.2;
const APRON_FADE_END = 1;
/** Dome radius as a multiple of the framing distance (capped by the far plane). */
const SKY_RADIUS_FACTOR = 40;
/** Dome tessellation. It is a gradient, not a silhouette, so this is plenty. */
const SKY_WIDTH_SEGMENTS = 24;
const SKY_HEIGHT_SEGMENTS = 16;

/**
 * A plane counts as ground when its normal is within ~26 degrees of up. Used
 * only to keep a game's authored floor slab out of the CAMERA fit - a 30x30
 * floor is not what the player is looking at, and fitting it made every game
 * half the size it should be. A game whose props box comes out empty is fitted
 * on everything, so the exclusion can never produce an unframed scene.
 */
const GROUND_PLANE_NORMAL_Y = 0.9;

/**
 * Backdrop palette, AUTHORED FOR WHAT ARRIVES ON SCREEN rather than for the
 * colour a lit surface would carry.
 *
 * Measured, not assumed: a `MeshBasicMaterial` authored `0x808080` with
 * `toneMapped: false` photographed as `#333231`, and `0x4c5f8c` as `#0c1840` -
 * both the LINEAR value of the authored hex. The composite pass that ends every
 * frame (`CompositeLooks.ts`, `gl_FragColor = color;` with no colour-space
 * chunk) hands its linear working values straight to an sRGB framebuffer, so
 * the whole engine's output is dark-graded by roughly a 2.2 gamma. That is a
 * global, pre-existing condition - the engine's own day sky `0xcfe0f2` arrives
 * as `#9cc2ea` by exactly the same route - so it is authored against here
 * rather than re-implemented inside this module.
 *
 * Each constant below is therefore the sRGB encoding of the colour it should
 * READ as, which the pipeline then inverts. The comments state the on-screen
 * colour, because that is the number a reviewer can check in a screenshot.
 */
/** Reads as `#2b3552` on screen: the near floor. */
const FLOOR_COLOR = 0x727d9b;
/** Reads as `#8698bd` on screen. Shared by the apron rim and the dome's horizon - the seam fix. */
const HORIZON_COLOR = 0xbfcae0;
/** Reads as `#222c4d` on screen: overhead, darker than the horizon. */
const ZENITH_COLOR = 0x657395;
const KEY_COLOR = 0xfff4e0;
const FILL_COLOR = 0x9ec7ff;
const KEY_INTENSITY = 1.0;
const FILL_INTENSITY = 0.5;

/**
 * Extent assumed for a game that built nothing. Not a silent fallback: it is
 * logged, and it exists so a broken game still gets a framed empty room instead
 * of a NaN camera and a division by zero.
 */
const EMPTY_GAME_EXTENT = 10;

const _BOUNDS_ALL = new THREE.Box3();
const _BOUNDS_PROPS = new THREE.Box3();
const _CHILD_BOUNDS = new THREE.Box3();
const _INVERSE_GROUP = new THREE.Matrix4();
const _SIZE = new THREE.Vector3();
const _CENTRE = new THREE.Vector3();
const _GROUND_CENTRE = new THREE.Vector3();
const _CAMERA_POSITION = new THREE.Vector3();
const _LOOK_AT = new THREE.Vector3();
const _NORMAL = new THREE.Vector3();
const _QUATERNION = new THREE.Quaternion();
/** Matches an object carrying exactly {@link MINIGAME_STAGE_LAYER}. */
const _STAGE_LAYER_ONLY = new THREE.Layers();
_STAGE_LAYER_ONLY.set(MINIGAME_STAGE_LAYER);

/**
 * True for a mesh that is a horizontal plane: a floor, a slab, a ground quad.
 *
 * Rotation, not geometry size, decides it. `PlaneGeometry`'s own normal is +Z,
 * so a plane laid flat has a world normal of +Y and a backdrop has one of +Z.
 */
function isHorizontalPlane(object: THREE.Object3D): boolean {
  const mesh = object as THREE.Mesh;
  if (mesh.isMesh !== true || !mesh.geometry) return false;
  if ((mesh.geometry as THREE.BufferGeometry).type !== 'PlaneGeometry') return false;
  mesh.updateWorldMatrix(true, false);
  mesh.getWorldQuaternion(_QUATERNION);
  _NORMAL.set(0, 0, 1).applyQuaternion(_QUATERNION);
  return Math.abs(_NORMAL.y) >= GROUND_PLANE_NORMAL_Y;
}

/**
 * Measure what the game built, in the GROUP's own space.
 *
 * Two boxes: `all` (everything, used for the ground line and the apron) and
 * `props` (everything except horizontal planes, used for the camera fit).
 *
 * The group is published to the scene at the menu's pose, so its world box is
 * not the box the camera should be fitted to; the child boxes are transformed
 * back through the group's inverse. That round trip is exact for the stage,
 * which is only ever translated, and it keeps every number below in one space.
 */
function measureStageBounds(group: THREE.Group, all: THREE.Box3, props: THREE.Box3): void {
  all.makeEmpty();
  props.makeEmpty();
  group.updateMatrixWorld(true);
  _INVERSE_GROUP.copy(group.matrixWorld).invert();
  for (const child of group.children) {
    _CHILD_BOUNDS.setFromObject(child);
    if (_CHILD_BOUNDS.isEmpty()) continue;
    const transformed = _CHILD_BOUNDS.clone();
    transformed.applyMatrix4(_INVERSE_GROUP); // doctrine-allow: transformed is a clone; _CHILD_BOUNDS const binding is never mutated
    all.union(transformed);
    if (!isHorizontalPlane(child)) props.union(transformed);
  }
}

/**
 * A gradient dome whose colour is a function of HEIGHT, not of screen position.
 *
 * That is the whole point: the horizon stop lands on the horizon, so the apron's
 * rim and the sky agree where the floor fades out. Painted as vertex colours on
 * a back-facing sphere - no texture, no per-frame uniform, and it cannot be
 * left behind because the geometry belongs to the stage.
 *
 * The bottom stop IS {@link HORIZON_COLOR}, the same constant the apron fades
 * to. Two colours that must meet are one constant, never two hex literals.
 */
function buildSkyDome(radius: number): THREE.Mesh {
  const geometry = new THREE.SphereGeometry(radius, SKY_WIDTH_SEGMENTS, SKY_HEIGHT_SEGMENTS);
  const position = geometry.getAttribute('position');
  const colours = new Float32Array(position.count * 3);
  const horizon = new THREE.Color(HORIZON_COLOR);
  const zenith = new THREE.Color(ZENITH_COLOR);
  const mixed = new THREE.Color();

  for (let i = 0; i < position.count; i++) {
    const height = THREE.MathUtils.clamp(position.getY(i) / radius, 0, 1);
    // The exponent keeps the horizon band tight: only the bottom few degrees of
    // the dome are ever in shot, and a linear ramp washes that sliver out.
    mixed.copy(horizon).lerp(zenith, Math.pow(height, 0.55));
    colours[i * 3] = mixed.r;
    colours[i * 3 + 1] = mixed.g;
    colours[i * 3 + 2] = mixed.b;
  }

  geometry.setAttribute('color', new THREE.BufferAttribute(colours, 3));

  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.BackSide,
    depthWrite: false,
    // There is no scene fog while the stage is mounted; keeping this false means
    // the dome stays a backdrop even if one is put back mid-frame.
    fog: false,
    // BACKDROPS ARE NOT GRADED, because tone mapping here belongs to someone
    // else: `EditorLightingSetup` owns `renderer.toneMapping`/`toneMappingExposure`
    // and drives them from the runtime mode, so a backdrop that opted into
    // grading would change brightness when the mode changes. `toneMapped: false`
    // also keeps the dome's horizon and the apron's rim EXACTLY equal - two
    // surfaces that must meet cannot both be correct if only one of them is run
    // through a curve. Measured: authored 0x808080 arrived as #333231 with
    // grading off and #504f4e with it on, so this is a real choice, not a no-op.
    toneMapped: false,
  });

  const dome = new THREE.Mesh(geometry, material);
  dome.name = 'minigame_sky_dome';
  dome.renderOrder = -1;
  return dome;
}

/**
 * A floor whose distance fade is baked into its vertices.
 *
 * This is the replacement for `scene.fog`, which the day/night pass rewrites
 * every frame (see the header). A `MeshBasicMaterial` with vertex colours is a
 * backdrop, not a lit surface: it reads the same under any light rig, so the
 * horizon is a constant of the stage rather than a function of the sun. It is
 * also `toneMapped: false` for the same reason the dome is - see the note in
 * {@link buildSkyDome}.
 */
function buildApron(span: number): THREE.Mesh {
  const geometry = new THREE.PlaneGeometry(span, span, APRON_SEGMENTS, APRON_SEGMENTS);
  const position = geometry.getAttribute('position');
  const colours = new Float32Array(position.count * 3);
  const near = new THREE.Color(FLOOR_COLOR);
  const far = new THREE.Color(HORIZON_COLOR);
  const mixed = new THREE.Color();
  const halfSpan = span / 2;

  for (let i = 0; i < position.count; i++) {
    // The plane is authored in XY and rotated flat after the fact, so the
    // distance from its centre is a plain 2D radius here.
    const radius = Math.hypot(position.getX(i), position.getY(i)) / halfSpan;
    const fade = THREE.MathUtils.smoothstep(radius, APRON_FADE_START, APRON_FADE_END);
    mixed.copy(near).lerp(far, fade);
    colours[i * 3] = mixed.r;
    colours[i * 3 + 1] = mixed.g;
    colours[i * 3 + 2] = mixed.b;
  }

  geometry.setAttribute('color', new THREE.BufferAttribute(colours, 3));

  const material = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, toneMapped: false });
  const apron = new THREE.Mesh(geometry, material);
  apron.name = 'minigame_stage_floor';
  apron.rotation.x = -Math.PI / 2;
  return apron;
}

/**
 * Presentation layer for the 52 action minigames.
 *
 * One instance per launch, `mount(group)` once, `unmount()` on the way out.
 */
export class MinigameStage {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;

  private group: THREE.Group | null = null;
  /** Objects this stage created and therefore owns - disposed on unmount. */
  private readonly owned: THREE.Object3D[] = [];
  /** The game's own floor slabs, suspended while mounted, with their prior `visible`. */
  private readonly suspendedFloors = new Map<THREE.Object3D, boolean>();
  private mounted = false;

  private savedFog: THREE.Scene['fog'] = null;
  private savedLayerMask = 0;
  private savedFov = 60;
  private readonly savedPosition = new THREE.Vector3();
  private readonly savedQuaternion = new THREE.Quaternion();

  private framedDistance = 0;
  private apronSpan = 0;
  private domeRadius = 0;

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.scene = scene;
    this.camera = camera;
  }

  /** True between `mount()` and `unmount()`. */
  isMounted(): boolean {
    return this.mounted;
  }

  /**
   * Frame `group` and build the room around it. Throws if called twice without
   * an `unmount()` - a second mount would leak the first room's GPU resources
   * and double the lamps.
   */
  mount(group: THREE.Group): void {
    if (this.mounted) {
      throw new Error('[MinigameStage] mount() called twice without unmount()');
    }
    this.mounted = true;
    this.group = group;

    this.saveBorrowedState();

    // The framing maths below is solved for this fov, so the camera is switched
    // to it BEFORE the fit rather than after; otherwise the distance and the
    // projection disagree and the game lands off-centre.
    this.camera.fov = CAMERA_FOV_DEG;
    this.camera.updateProjectionMatrix();

    measureStageBounds(group, _BOUNDS_ALL, _BOUNDS_PROPS);

    const framed = _BOUNDS_PROPS.isEmpty() ? _BOUNDS_ALL : _BOUNDS_PROPS;
    if (framed.isEmpty()) {
      console.warn('[MinigameStage] The game built no geometry; framing an empty room instead.');
      _SIZE.set(EMPTY_GAME_EXTENT, EMPTY_GAME_EXTENT * 0.2, EMPTY_GAME_EXTENT);
      _CENTRE.set(0, 0, 0);
      _GROUND_CENTRE.set(0, 0, 0);
    } else {
      framed.getSize(_SIZE);
      // The camera looks at what the player is playing with - not at the middle
      // of the floor slab, which is empty space when the content sits to one
      // side. The apron is centred on EVERYTHING, so it stays under the floor
      // the game authored even when the fit ignored it.
      framed.getCenter(_CENTRE);
      _BOUNDS_ALL.getCenter(_GROUND_CENTRE);
    }

    this.framedDistance = this.frameCamera(_SIZE, _CENTRE);
    const distance = this.framedDistance;

    // Tell the camera-state adapter the pose it must offset FROM. The stage
    // poses the camera by direct write, while every camera-channel effect
    // (TraumaShake's impact shake, FovImpulse, ...) writes `base + offset`
    // through that adapter — and its base was last captured at bootstrap or
    // by the fly-through, a pose from a different room entirely. Without this
    // sync the FIRST offset write of any effect snaps the camera from this
    // framing back to that stale base, and releasing the channel snaps it
    // there again. Synced once here because the camera does not move again
    // until `unmount()`; a sync at unmount would be wrong, because the game's
    // channels are still open at that point (teardown runs after the stage
    // gives the camera back) and `captureCameraBase` subtracts them.
    getCameraStateAdapter()?.syncCameraToState();

    // ── lamps ────────────────────────────────────────────────────────────
    // 51 of 52 games create no light, so without this the whole catalogue is a
    // set of unlit silhouettes. POINT lights on purpose: the day/night tandem
    // adopts Directional/Ambient/Hemisphere lights and re-aims them at the sun,
    // and a lamp is the one kind it leaves alone.
    const key = new THREE.PointLight(KEY_COLOR, KEY_INTENSITY, 0);
    key.name = 'minigame_stage_key';
    key.position.set(
      _CENTRE.x + distance * 0.6,
      _CENTRE.y + distance * 1.1,
      _CENTRE.z + distance * 0.8,
    );
    this.addOwned(key);

    const fill = new THREE.PointLight(FILL_COLOR, FILL_INTENSITY, 0);
    fill.name = 'minigame_stage_fill';
    fill.position.set(
      _CENTRE.x - distance * 0.9,
      _CENTRE.y + distance * 0.45,
      _CENTRE.z - distance * 0.6,
    );
    this.addOwned(fill);

    // ── floor ────────────────────────────────────────────────────────────
    // Sits just under the game's own (usually transparent) floor so the two do
    // not z-fight, and runs past where the camera can see so its rim is never a
    // visible line.
    this.apronSpan = distance * APRON_FACTOR;
    const apron = buildApron(this.apronSpan);
    apron.position.set(
      _GROUND_CENTRE.x,
      _BOUNDS_ALL.isEmpty() ? -0.02 : _BOUNDS_ALL.min.y - 0.02,
      _GROUND_CENTRE.z,
    );
    this.addOwned(apron);

    // ── sky ──────────────────────────────────────────────────────────────
    // Centred on the CAMERA, so the dome is equidistant in every direction and
    // cannot poke through the far plane on one side only. The camera's position
    // is a WORLD position and the dome is a child of the stage group, so the
    // translation is undone once here rather than left as a 1.35 m offset that
    // nothing would ever point at.
    this.domeRadius = Math.min(this.camera.far * 0.9, distance * SKY_RADIUS_FACTOR);
    const dome = buildSkyDome(this.domeRadius);
    const domeLocalPosition = group.worldToLocal(this.camera.position.clone());
    dome.position.copy(domeLocalPosition);
    this.addOwned(dome);

    // ── atmosphere ───────────────────────────────────────────────────────
    // NOT `scene.fog`: see the header. The apron's vertex colours carry the
    // fade, and suspending the world's fog keeps a 10 km frontier haze off a
    // 40-unit diorama.
    this.scene.fog = null;

    // ── isolation ────────────────────────────────────────────────────────
    this.syncLayer();
    this.camera.layers.set(MINIGAME_STAGE_LAYER);
  }

  /**
   * Re-stamp the stage layer onto everything under the game group, and suspend
   * the floor slab each game drew for itself.
   *
   * Called every frame by the menu's loop, not just at mount: a layer belongs to
   * an OBJECT, not to its parent, and several games create meshes inside `tick`
   * (Fire Breathers respawns every target it destroys, Sombreros spits out new
   * hats). Stamping once would make every spawned object invisible - the game
   * would look alive in the harness and empty on screen.
   *
   * THE GAME'S OWN FLOOR IS SUSPENDED HERE, and it is measured rather than
   * guessed: all 52 games create exactly one `PlaneGeometry` and nothing else,
   * always 30x30 or 40x40, laid flat. That slab was written because the game
   * had no floor to stand on; now it has one, and the slab is a semi-transparent
   * dark quad floating over the apron - visible as a hard-edged rectangle with
   * a corner in shot, which reads as a rendering fault rather than a floor.
   *
   * `visible` alone would not hold: `CullingSystem` rewrites `visible` on every
   * object it owns, every frame, so the flag is re-asserted here in the same
   * pass that stamps the layer. The previous value is remembered and put back on
   * unmount, because the flag is the game's, not this file's.
   */
  syncLayer(): void {
    this.group?.traverse(this.stampLayer);
  }

  /**
   * Put the scene and the camera back exactly as they were, and dispose the
   * room. Idempotent: `_teardownMinigame` calls it on every path, including the
   * ones where no game ever started.
   */
  unmount(): void {
    if (!this.mounted) return;
    this.mounted = false;

    for (const object of this.owned) {
      this.group?.remove(object);
      this.disposeObject(object);
    }
    this.owned.length = 0;

    // Put back a flag that was never this file's to keep.
    for (const [object, visible] of this.suspendedFloors) {
      object.visible = visible;
    }
    this.suspendedFloors.clear();

    this.scene.fog = this.savedFog;
    this.savedFog = null;

    this.camera.layers.mask = this.savedLayerMask;
    this.camera.fov = this.savedFov;
    this.camera.position.copy(this.savedPosition);
    this.camera.quaternion.copy(this.savedQuaternion);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();

    this.group = null;
    this.framedDistance = 0;
    this.apronSpan = 0;
    this.domeRadius = 0;
  }

  /** Diagnostics for tests and for the menu's own debug surface. */
  getDiagnostics(): {
    mounted: boolean;
    layer: number;
    cameraDistance: number;
    cameraPitchDegrees: number;
    cameraFovDegrees: number;
    apronSpan: number;
    domeRadius: number;
    fogSuspended: boolean;
    ownedObjects: number;
    stageLayerObjects: number;
    suspendedFloors: number;
  } {
    let stageLayerObjects = 0;
    this.group?.traverse((object) => {
      if (object.layers.test(_STAGE_LAYER_ONLY)) stageLayerObjects++;
    });
    return {
      mounted: this.mounted,
      layer: MINIGAME_STAGE_LAYER,
      cameraDistance: this.framedDistance,
      cameraPitchDegrees: CAMERA_PITCH_DEG,
      cameraFovDegrees: this.camera.fov,
      apronSpan: this.apronSpan,
      domeRadius: this.domeRadius,
      fogSuspended: this.mounted && this.scene.fog === null,
      ownedObjects: this.owned.length,
      stageLayerObjects,
      suspendedFloors: this.suspendedFloors.size,
    };
  }

  // ---- internals ----

  private saveBorrowedState(): void {
    this.savedFog = this.scene.fog;
    this.savedLayerMask = this.camera.layers.mask;
    this.savedFov = this.camera.fov;
    this.savedPosition.copy(this.camera.position);
    this.savedQuaternion.copy(this.camera.quaternion);
  }

  private addOwned(object: THREE.Object3D): void {
    this.group!.add(object);
    this.owned.push(object);
  }

  /**
   * Place the camera on a fitted 3/4 pose and return its distance from the
   * game's centre.
   *
   * The fit is the game's SILHOUETTE, not its bounding sphere: a 40 unit floor
   * two units thick has a sphere radius of 28, and fitting that sphere at any
   * elevation leaves the floor filling a third of the frame. What has to fit is
   * the footprint across the view (half width) and its projection up the screen
   * (depth x sin(pitch) + height x cos(pitch)).
   */
  private frameCamera(size: THREE.Vector3, centre: THREE.Vector3): number {
    const camera = this.camera;
    const pitch = THREE.MathUtils.degToRad(CAMERA_PITCH_DEG);
    const azimuth = THREE.MathUtils.degToRad(CAMERA_AZIMUTH_DEG);
    const tanVertical = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    const tanHorizontal = tanVertical * Math.max(camera.aspect, 0.1);

    const halfWidth = 0.5 * (Math.abs(size.x * Math.cos(azimuth)) + Math.abs(size.z * Math.sin(azimuth)));
    const halfDepth = 0.5 * (Math.abs(size.x * Math.sin(azimuth)) + Math.abs(size.z * Math.cos(azimuth)));
    const projectedHeight = halfDepth * Math.sin(pitch) + 0.5 * size.y * Math.cos(pitch);

    const fit = Math.max(halfWidth / tanHorizontal, projectedHeight / tanVertical) * CAMERA_MARGIN;
    // The fit is measured at the centre plane; the box's near half is closer to
    // the camera than that, so back off by its depth.
    const distance = fit + halfDepth * Math.cos(pitch);

    const horizontal = Math.cos(pitch) * distance;
    _CAMERA_POSITION.set(
      centre.x + Math.sin(azimuth) * horizontal,
      centre.y + Math.sin(pitch) * distance,
      centre.z + Math.cos(azimuth) * horizontal,
    );
    // The axes below are in the group's own space, so the whole pose goes
    // through the group's matrix once, at the end.
    const group = this.group;
    if (group) {
      const camPos = _CAMERA_POSITION.clone().applyMatrix4(group.matrixWorld);
      const lookAt = _LOOK_AT.clone().copy(centre).applyMatrix4(group.matrixWorld);
      camera.position.copy(camPos);
      camera.up.set(0, 1, 0);
      camera.lookAt(lookAt);
    } else {
      camera.position.copy(_CAMERA_POSITION);
      camera.up.set(0, 1, 0);
      camera.lookAt(centre);
    }
    camera.updateMatrixWorld();
    return distance;
  }

  private readonly stampLayer = (object: THREE.Object3D): void => {
    object.layers.enable(MINIGAME_STAGE_LAYER);
    // The stage's own floor is also a flat plane, and it is the one that must
    // stay visible. Ownership, not a name prefix, decides it.
    if (this.owned.includes(object)) return;
    if (!isHorizontalPlane(object)) return;
    if (!this.suspendedFloors.has(object)) {
      this.suspendedFloors.set(object, object.visible);
    }
    object.visible = false;
  };

  /**
   * Dispose the GPU resources of one stage-owned object.
   *
   * Ownership runs one level deeper than the object graph: a material does not
   * dispose the map it references, and the dome's vertex colours live in its
   * geometry. Both are created here, so both are released here.
   */
  private disposeObject(object: THREE.Object3D): void {
    const mesh = object as Partial<THREE.Mesh>;
    mesh.geometry?.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) {
      for (const entry of material) entry.dispose();
    } else {
      material?.dispose();
    }
  }
}
