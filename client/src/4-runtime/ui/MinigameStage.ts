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
 *    not match the sky above it - the exact "the horizon stop must equal the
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
 *    colours instead, where no other subsystem can reach it. The night sky is
 *    the engine's atmospheric shader, attached only to the stage's render layer.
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
 * it already has a per-frame owner (the same day/night pass).
 */

import * as THREE from 'three';
import { getCameraStateAdapter } from '@engine/2-systems/camera/CameraStateAdapter';
import { AtmosphericSkyCoordinator } from '@engine/2-systems/render/sky/AtmosphericSkyCoordinator';
import { PostProcessingPipeline } from '@engine/engine/postprocess/PostProcessingPipeline';
import { SSAOPassService } from '@engine/engine/postprocess/SSAOPassService';
import { DepthOfFieldService } from '@engine/engine/postprocess/DepthOfFieldService';
import { ScreenSpaceWeatherService } from '@engine/engine/vfx/ScreenSpaceWeatherService';
import { FloatingCombatTextService } from '@engine/engine/vfx/FloatingCombatTextService';
import {
  SafeAudioContext,
  AudioBusManager,
  ProceduralSoundSynth,
  AmbientNoiseGenerator,
  PseudoVoiceSynth,
  ReverbZoneManager,
  SpatialAudioService,
} from '@engine/engine/audio';
import type { ReverbZone } from '@engine/engine/audio';
import { GPUResourceManager } from '@engine/engine/gpu/GPUResourceManager';
import { ShaderPrewarmer } from '@engine/engine/gpu/ShaderPrewarmer';
import {
  ATMOSPHERIC_SKY_VERTEX_SHADER,
  ATMOSPHERIC_SKY_FRAGMENT_SHADER,
} from '@engine/2-systems/render/sky/AtmosphericSkyShader';
import { GPUParticleSystem } from '@engine/engine/vfx/GPUParticleSystem';
import type { ParticlePreset } from '@engine/engine/vfx/GPUParticleSystem';
import { MeleeRibbonTrailService } from '@engine/engine/vfx/MeleeRibbonTrailService';
import type { TrailHandle } from '@engine/engine/vfx/MeleeRibbonTrailService';
import { DecalProjectorService } from '@engine/engine/rendering/DecalProjectorService';
import type { EquipmentTier } from '@engine/engine/shaders/ProceduralTierShaders';
import { getRenderer } from '@engine/2-systems/render/Renderer';
import { onRender, onUpdate } from '@engine/4-runtime/runtime/foundation/GameLoop';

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
 * the screen, and the sky was never once in shot.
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
/** Matches the clear-night sky shader's horizon stop. */
const HORIZON_COLOR = 0x05070e;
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

/** One graphics preset: post-processing, weather, and material look. */
export interface GraphicsPresetConfig {
  ssao: boolean;
  ssaoRadius: number;
  ssaoSamples: number;
  ssaoStrength: number;
  dof: boolean;
  dofFocusDistance: number;
  dofAperture: number;
  dofMaxBlurRadius: number;
  bloom: boolean;
  bloomThreshold: number;
  bloomIntensity: number;
  toneMapping: boolean;
  vignette: number;
  weatherType: 'rain' | 'snow' | 'ash' | 'clear';
  weatherIntensity: number;
  dither: boolean;
  posterize: boolean;
}

/** Modern: full post-processing, clear weather. */
const PRESET_MODERN: GraphicsPresetConfig = {
  ssao: true, ssaoRadius: 0.5, ssaoSamples: 16, ssaoStrength: 1.0,
  dof: true, dofFocusDistance: 10, dofAperture: 2.8, dofMaxBlurRadius: 8,
  bloom: true, bloomThreshold: 0.8, bloomIntensity: 1.2,
  toneMapping: true, vignette: 0.4,
  weatherType: 'clear', weatherIntensity: 0,
  dither: false, posterize: false,
};

/** PS1: no post-processing, dithered, no weather. */
const PRESET_PS1: GraphicsPresetConfig = {
  ssao: false, ssaoRadius: 0.0, ssaoSamples: 0, ssaoStrength: 0.0,
  dof: false, dofFocusDistance: 10, dofAperture: 2.8, dofMaxBlurRadius: 0,
  bloom: false, bloomThreshold: 0.8, bloomIntensity: 0.0,
  toneMapping: false, vignette: 0.0,
  weatherType: 'clear', weatherIntensity: 0,
  dither: true, posterize: false,
};

/** PS2: light SSAO, light bloom, mist weather. */
const PRESET_PS2: GraphicsPresetConfig = {
  ssao: true, ssaoRadius: 0.3, ssaoSamples: 8, ssaoStrength: 0.6,
  dof: false, dofFocusDistance: 10, dofAperture: 2.8, dofMaxBlurRadius: 0,
  bloom: true, bloomThreshold: 1.2, bloomIntensity: 0.6,
  toneMapping: true, vignette: 0.2,
  weatherType: 'ash', weatherIntensity: 0.3,
  dither: false, posterize: false,
};

/** Crunchy Dithered: dithered + posterized, heavy weather. */
const PRESET_CRUNCHY: GraphicsPresetConfig = {
  ssao: false, ssaoRadius: 0.0, ssaoSamples: 0, ssaoStrength: 0.0,
  dof: false, dofFocusDistance: 10, dofAperture: 2.8, dofMaxBlurRadius: 0,
  bloom: false, bloomThreshold: 0.8, bloomIntensity: 0.0,
  toneMapping: false, vignette: 0.0,
  weatherType: 'rain', weatherIntensity: 0.8,
  dither: true, posterize: true,
};

export type GraphicsPresetId = 'modern' | 'ps1' | 'ps2' | 'crunchy';

const PRESETS: Record<GraphicsPresetId, GraphicsPresetConfig> = {
  modern: PRESET_MODERN,
  ps1: PRESET_PS1,
  ps2: PRESET_PS2,
  crunchy: PRESET_CRUNCHY,
};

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
 * A floor whose distance fade is baked into its vertices.
 *
 * This is the replacement for `scene.fog`, which the day/night pass rewrites
 * every frame (see the header). A `MeshBasicMaterial` with vertex colours is a
 * backdrop, not a lit surface: it reads the same under any light rig, so the
 * horizon is a constant of the stage rather than a function of the sun. It is
 * also `toneMapped: false`, so it is not changed by the menu's render grade.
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
  /** Scene casters, suspended while the camera is isolated to the minigame layer. */
  private readonly suspendedShadowCasting = new Map<THREE.Object3D, boolean>();
  private mounted = false;
  private atmosphericSky: AtmosphericSkyCoordinator | null = null;
  private advanceSky: ((deltaTime: number) => void) | null = null;

  private savedFog: THREE.Scene['fog'] = null;
  private savedLayerMask = 0;
  private savedFov = 60;
  private readonly savedPosition = new THREE.Vector3();
  private readonly savedQuaternion = new THREE.Quaternion();

  private framedDistance = 0;
  private apronSpan = 0;

  // ── graphics pipeline ─────────────────────────────────────────────────
  private postProcessing: PostProcessingPipeline | null = null;
  private ssaoService: SSAOPassService | null = null;
  private dofService: DepthOfFieldService | null = null;
  private weatherService: ScreenSpaceWeatherService | null = null;
  private combatTextService: FloatingCombatTextService | null = null;
  private graphicsPreset: GraphicsPresetId = 'modern';

  // ── audio ─────────────────────────────────────────────────────────────
  private audioContext: SafeAudioContext | null = null;
  private audioBus: AudioBusManager | null = null;
  private synth: ProceduralSoundSynth | null = null;
  private ambient: AmbientNoiseGenerator | null = null;
  private windVoice: ReturnType<AmbientNoiseGenerator['playWind']> | null = null;
  private voice: PseudoVoiceSynth | null = null;
  private reverb: ReverbZoneManager | null = null;
  private spatial: SpatialAudioService | null = null;
  private spatialCounter = 0;
  private readonly _listenerForward = new THREE.Vector3();

  // ── engine/ GPU + VFX services ────────────────────────────────────────
  // One GPUResourceManager per mount, shared by the prewarmer and the VFX
  // services (their designed seam), disposed after they are.
  private gpuManager: GPUResourceManager | null = null;
  private prewarmedShaders = 0;
  private particles: GPUParticleSystem | null = null;
  private ribbon: MeleeRibbonTrailService | null = null;
  private decals: DecalProjectorService | null = null;
  private decalTexture: THREE.CanvasTexture | null = null;
  private readonly trails = new Map<number, TrailHandle>();

  // ── debug overlay ─────────────────────────────────────────────────────
  private debugOverlay = false;
  private fpsSamples: number[] = [];
  private lastFpsTime = 0;
  private fps = 0;
  private frameTimeMs = 0;

  private updateUnsub: (() => void) | null = null;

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
    // The main camera's layer mask does not filter light shadow cameras.
    this.scene.traverse(this.suspendShadowCasting);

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
    // Decay pinned to 1: physical lights (three r155+) default decay to 2,
    // which at these lamp distances would dim the authored 1.0/0.5 by ~100x.
    // decay=1 keeps the legacy 1/d falloff the intensities were tuned for.
    const key = new THREE.PointLight(KEY_COLOR, KEY_INTENSITY, 0, 1);
    key.name = 'minigame_stage_key';
    key.position.set(
      _CENTRE.x + distance * 0.6,
      _CENTRE.y + distance * 1.1,
      _CENTRE.z + distance * 0.8,
    );
    this.addOwned(key);

    const fill = new THREE.PointLight(FILL_COLOR, FILL_INTENSITY, 0, 1);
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

    // ── atmosphere ───────────────────────────────────────────────────────
    // NOT `scene.fog`: see the header. The apron's vertex colours carry the
    // fade, and suspending the world's fog keeps a 10 km frontier haze off a
    // 40-unit diorama.
    this.scene.fog = null;

    // ── isolation ────────────────────────────────────────────────────────
    this.syncLayer();
    this.camera.layers.set(MINIGAME_STAGE_LAYER);

    // Reuse the engine sky shader without starting its world-lighting tandem.
    // The minigame already owns its lights, floor, and isolated render layer.
    const radius = Math.min(this.camera.far * 0.9, distance * 40);
    this.atmosphericSky = new AtmosphericSkyCoordinator(
      { getScene: () => this.scene, getCamera: () => this.camera },
      { radius },
    );
    this.atmosphericSky.setWeather('clear_night');
    this.atmosphericSky.setTimeOfDay(0);
    this.atmosphericSky.setMoonPhase(0.5);
    if (typeof window !== 'undefined') {
      this.atmosphericSky.setResolution(window.innerWidth, window.innerHeight);
    }
    this.atmosphericSky.attach((callback) => {
      this.advanceSky = callback;
      return () => {
        this.advanceSky = null;
      };
    });
    this.atmosphericSky.setLayer(MINIGAME_STAGE_LAYER);
    this.atmosphericSky.update(0);

    // ── weather overlays ────────────────────────────────────────────────
    // Non-essential; tolerate headless/test environments where global scene
    // singletons may not be initialized for the weather service.
    const beforeWeather = this.snapshotSceneChildren();
    try {
      this.weatherService = new ScreenSpaceWeatherService();
    } catch {
      this.weatherService = null;
    }

    // ── floating combat text ────────────────────────────────────────────
    // Non-essential in headless/test environments where global scene/camera
    // singletons may not be initialized.
    try {
      this.combatTextService = new FloatingCombatTextService(
        { atlasSize: 512, glyphSize: 64, maxConcurrent: 32, lifetime: 1.6 },
      );
    } catch {
      this.combatTextService = null;
    }
    // Weather/combat-text constructors may already have added their meshes to
    // the scene root (default layer = invisible here); stamp whatever arrived.
    this.stampSceneAdditions(beforeWeather);

    // ── engine/ GPU + VFX services ──────────────────────────────────────
    // Non-essential in headless/test environments (no renderer/scene
    // singletons), same tolerance as weather/combat text above. The
    // prewarmer compiles the stage sky program up front so the first mounted
    // frame does not hitch on a cold shader compile.
    try {
      const before = this.snapshotSceneChildren();
      const renderer = getRenderer();
      const gl = renderer?.getContext() as WebGL2RenderingContext | undefined;
      if (gl) {
        this.gpuManager = new GPUResourceManager(gl);
        const prewarmer = new ShaderPrewarmer(gl, this.gpuManager);
        prewarmer.register({
          name: 'stage-sky',
          vertex: ATMOSPHERIC_SKY_VERTEX_SHADER,
          fragment: ATMOSPHERIC_SKY_FRAGMENT_SHADER,
        });
        this.prewarmedShaders = prewarmer.warm().filter((r) => r.linked).length;
      }
      this.particles = new GPUParticleSystem({}, this.gpuManager);
      this.ribbon = new MeleeRibbonTrailService({}, this.gpuManager);
      this.decals = new DecalProjectorService({}, this.gpuManager);
      this.stampSceneAdditions(before);
    } catch {
      this.gpuManager = null;
      this.prewarmedShaders = 0;
      this.particles = null;
      this.ribbon = null;
      this.decals = null;
    }

    // ── procedural audio ────────────────────────────────────────────────
    try {
      this.audioContext = SafeAudioContext.getInstance();
      this.audioBus = new AudioBusManager(this.audioContext.getContext());
      this.synth = new ProceduralSoundSynth(this.audioContext, this.audioBus);
      this.ambient = new AmbientNoiseGenerator(this.audioContext, this.audioBus);
      this.voice = new PseudoVoiceSynth(this.audioContext, this.audioBus);
      this.reverb = new ReverbZoneManager(this.audioContext, this.audioBus);
      // Parallel send: every synth voice also feeds the reverb input, so zone
      // crossfades colour the whole stage mix. The input node is stable across
      // zone swaps (see ReverbZoneManager.getInputNode).
      this.audioBus.getSfxGain().connect(this.reverb.getInputNode());
      this.reverb.setReverbMix(0.5);
      this.reverb.crossfadeTo('forest', 600);
      this.spatial = new SpatialAudioService(this.audioContext, this.audioBus);
      // The one mount-time behaviour: a soft wind bed under the diorama.
      // Scheduled on the (still suspended, pre-gesture) context; it simply
      // starts sounding when the first gesture unlocks audio.
      this.windVoice = this.ambient.playWind(0.35, { bus: 'env' });
    } catch {
      this.audioContext = null;
      this.audioBus = null;
      this.synth = null;
      this.ambient = null;
      this.windVoice = null;
      this.voice = null;
      this.reverb = null;
      this.spatial = null;
    }

    // ── render / update channel subscriptions ───────────────────────────
    if (typeof window !== 'undefined') {
      this.updateUnsub = onUpdate((deltaSeconds: number) => {
        this.combatTextService?.update(deltaSeconds);
        this.weatherService?.update(deltaSeconds);
        this.particles?.update(deltaSeconds);
        this.ribbon?.update(deltaSeconds);
        this.decals?.update(deltaSeconds);
        this.reverb?.update();
        if (this.spatial) {
          this.camera.getWorldDirection(this._listenerForward);
          this.spatial.updateListener(
            { x: this.camera.position.x, y: this.camera.position.y, z: this.camera.position.z },
            { x: this._listenerForward.x, y: this._listenerForward.y, z: this._listenerForward.z },
            { x: this.camera.up.x, y: this.camera.up.y, z: this.camera.up.z },
          );
        }
        this.tickFps(deltaSeconds);
      });
    }

    // Post-processing is opt-in: created lazily when a preset requires it.
    // Default render path is the standard renderer so games are never a
    // blackscreen due to pipeline/camera conflicts with the engine loop.
    this.setGraphicsPreset('ps1');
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
  syncLayer(deltaTime = 0): void {
    this.group?.traverse(this.stampLayer);
    this.advanceSky?.(deltaTime);
    this.weatherService?.update(deltaTime);
  }

  /**
   * Put the scene and the camera back exactly as they were, and dispose the
   * room. Idempotent: `_teardownMinigame` calls it on every path, including the
   * ones where no game ever started.
   */
  unmount(): void {
    if (!this.mounted) return;
    this.mounted = false;

    // Unsubscribe render / update channels.
    if (this.updateUnsub) { this.updateUnsub(); this.updateUnsub = null; }

    // Dispose post-processing pipeline and its passes.
    this.postProcessing?.dispose();
    this.postProcessing = null;
    this.ssaoService?.dispose();
    this.ssaoService = null;
    this.dofService?.dispose();
    this.dofService = null;

    // Dispose weather.
    this.weatherService?.dispose();
    this.weatherService = null;

    // Dispose combat text.
    this.combatTextService?.dispose();
    this.combatTextService = null;

    // Dispose engine/ VFX services before the shared GPU manager releases
    // whatever they registered (prewarmer programs included).
    this.particles?.dispose();
    this.particles = null;
    this.ribbon?.dispose();
    this.ribbon = null;
    this.decals?.dispose();
    this.decals = null;
    this.decalTexture?.dispose();
    this.decalTexture = null;
    this.trails.clear();
    this.gpuManager?.dispose();
    this.gpuManager = null;
    this.prewarmedShaders = 0;

    // Stop the audio services this stage started, in reverse creation order.
    this.windVoice?.stop();
    this.windVoice = null;
    this.voice?.destroy();
    this.voice = null;
    this.reverb?.disconnect();
    this.reverb = null;
    this.spatial?.destroy();
    this.spatial = null;
    this.ambient = null;

    // Suspend audio context (it is a shared singleton; only suspend, don't close).
    void this.audioContext?.suspend();
    this.audioContext = null;
    this.audioBus = null;
    this.synth = null;

    this.atmosphericSky?.dispose();
    this.atmosphericSky = null;
    this.advanceSky = null;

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
    for (const [object, castShadow] of this.suspendedShadowCasting) {
      (object as THREE.Mesh | THREE.Light).castShadow = castShadow;
    }
    this.suspendedShadowCasting.clear();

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
  }

  /** Diagnostics for tests and for the menu's own debug surface. */
  getDiagnostics(): {
    mounted: boolean;
    layer: number;
    cameraDistance: number;
    cameraPitchDegrees: number;
    cameraFovDegrees: number;
    apronSpan: number;
    nightSkyAttached: boolean;
    fogSuspended: boolean;
    ownedObjects: number;
    stageLayerObjects: number;
    suspendedFloors: number;
    graphicsPreset: GraphicsPresetId;
    postProcessing: boolean;
    ssao: boolean;
    dof: boolean;
    weather: { type: string; intensity: number };
    ambientAudio: boolean;
    voiceAudio: boolean;
    reverb: boolean;
    spatialAudio: boolean;
    particles: boolean;
    ribbonTrails: boolean;
    decals: boolean;
    prewarmedShaders: number;
    debugOverlay: boolean;
    fps: number;
    frameTimeMs: number;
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
      nightSkyAttached: this.atmosphericSky?.isAttached() ?? false,
      fogSuspended: this.mounted && this.scene.fog === null,
      ownedObjects: this.owned.length,
      stageLayerObjects,
      suspendedFloors: this.suspendedFloors.size,
      graphicsPreset: this.graphicsPreset,
      postProcessing: this.postProcessing?.isActive ?? false,
      ssao: this.ssaoService?.isActive ?? false,
      dof: this.dofService?.isActive ?? false,
      weather: this.weatherService ? this.weatherService.getWeatherState() : { type: 'clear' as const, intensity: 0 },
      ambientAudio: this.ambient !== null && this.windVoice !== null,
      voiceAudio: this.voice !== null,
      reverb: this.reverb !== null,
      spatialAudio: this.spatial !== null,
      particles: this.particles !== null,
      ribbonTrails: this.ribbon !== null,
      decals: this.decals !== null,
      prewarmedShaders: this.prewarmedShaders,
      debugOverlay: this.debugOverlay,
      fps: this.fps,
      frameTimeMs: this.frameTimeMs,
    };
  }

  // ════════════════════════════════════════════════════════════════════════════
  // RENDER — post-processing pipeline or standard renderer
  // ════════════════════════════════════════════════════════════════════════════

  /** Render one frame through the post-processing pipeline when active, else straight to screen. */
  render(): void {
    if (this.postProcessing) {
      this.postProcessing.render(this.scene, this.camera);
    } else {
      const renderer = getRenderer();
      if (renderer) renderer.render(this.scene, this.camera);
    }
  }

  // ════════════════════════════════════════════════════════════════════════════
  // GRAPHICS PRESETS
  // ════════════════════════════════════════════════════════════════════════════

  /** Switch graphics preset live. Reconfigures SSAO, DoF, bloom, weather. */
  setGraphicsPreset(preset: GraphicsPresetId): void {
    this.graphicsPreset = preset;
    const config = PRESETS[preset];

    // Lazily create the post-processing pipeline when a preset requires it.
    // Creating it up front would make every game a blackscreen because the
    // engine loop also renders the same scene/camera — the pipeline's final
    // tone-map pass and the engine's plain render fight over the canvas.
    if (config.ssao || config.dof || config.bloom || config.toneMapping) {
      this.ensurePostProcessing();
    }

    this.ssaoService?.setEnabled(config.ssao);
    this.dofService?.setEnabled(config.dof);
    this.dofService?.setFocusDistance(config.dofFocusDistance);
    this.dofService?.setAperture(config.dofAperture);
    this.dofService?.setMaxBlurRadius(config.dofMaxBlurRadius);
    this.postProcessing?.setBloom(config.bloom);
    this.postProcessing?.setToneMapping(config.toneMapping);
    this.postProcessing?.setBloomThreshold(config.bloomThreshold);
    this.postProcessing?.setBloomIntensity(config.bloomIntensity);
    this.postProcessing?.setVignette(config.vignette);
    if (this.weatherService) {
      const beforeWeather = this.snapshotSceneChildren();
      this.weatherService.setWeather(config.weatherType, config.weatherIntensity);
      this.stampSceneAdditions(beforeWeather);
    }
  }

  /** Create the post-processing pipeline and its passes on first use. */
  private ensurePostProcessing(): void {
    if (this.postProcessing) return;
    this.ssaoService = new SSAOPassService({ radius: 0.5, samples: 16, bias: 0.025, strength: 1.0 });
    this.dofService = new DepthOfFieldService({
      focusDistance: 10, aperture: 2.8, focalLength: 50, maxBlurRadius: 8, blurPasses: 2,
    });
    this.postProcessing = new PostProcessingPipeline(
      { enableBloom: true, bloomThreshold: 0.8, bloomIntensity: 1.2, enableToneMapping: true, vignette: 0.4 },
      null,
      this.ssaoService,
      this.dofService,
    );
    this.dofService.setFocusTarget({ x: _CENTRE.x, y: _CENTRE.y, z: _CENTRE.z });
  }

  /** Read the current preset id. */
  getGraphicsPreset(): GraphicsPresetId {
    return this.graphicsPreset;
  }

  // ════════════════════════════════════════════════════════════════════════════
  // AUDIO — zero-asset procedural feedback
  // ════════════════════════════════════════════════════════════════════════════

  /** Loot / score chime — call on point gains and puzzle piece placements. */
  playLootChime(): void {
    this.synth?.playLootChime();
  }

  /** Melee hit — call on action clicks or target activations. */
  playMeleeHit(): void {
    this.synth?.playMeleeHit();
  }

  /** Laser shot — call on ranged actions. */
  playLaserShot(): void {
    this.synth?.playLaserShot();
  }

  /** Footstep / UI click — call on surface interactions. */
  playFootstep(surface: 'grass' | 'stone' | 'wood' = 'stone'): void {
    this.synth?.playFootstep(surface);
  }

  /** Restart the ambient wind bed at a new intensity (0..1). */
  playAmbientWind(intensity = 0.35): void {
    if (!this.ambient) return;
    this.windVoice?.stop();
    this.windVoice = this.ambient.playWind(intensity, { bus: 'env' });
  }

  /** Water-stream bed layered over the wind — call near authored water. */
  playAmbientWater(intensity = 0.6): void {
    this.ambient?.playWaterStream({ intensity, bus: 'env' });
  }

  /** NPC-style voice babble — call on dialogue open / character barks. */
  babble(durationMs?: number): void {
    this.voice?.babble(durationMs === undefined ? {} : { durationMs });
  }

  /** Crossfade the whole stage mix into a reverb zone. */
  setReverbZone(zone: ReverbZone): void {
    this.reverb?.crossfadeTo(zone, 600);
  }

  /**
   * One-shot spatial tone at a world position (3D-panned from the stage
   * camera). Returns the source id for `stopSpatialTone`, or null when audio
   * is unavailable in this environment.
   */
  playSpatialTone(
    position: { x: number; y: number; z: number },
    frequency = 660,
    durationMs?: number,
  ): string | null {
    if (!this.spatial) return null;
    const id = `stage-tone-${++this.spatialCounter}`;
    this.spatial.playToneAt(id, frequency, position, {
      volume: 0.5,
      ...(durationMs === undefined ? {} : { durationMs }),
    });
    return id;
  }

  /** Stop a spatial tone started by `playSpatialTone`. */
  stopSpatialTone(id: string): void {
    this.spatial?.removeSource(id);
  }

  // ════════════════════════════════════════════════════════════════════════════
  // FLOATING COMBAT TEXT — score popups above diorama nodes
  // ════════════════════════════════════════════════════════════════════════════

  /** Spawn a floating score number at a world position (e.g. above a node). */
  spawnScoreText(position: { x: number; y: number; z: number }, score: number, crit = false): void {
    if (!this.combatTextService) return;
    const before = this.snapshotSceneChildren();
    this.combatTextService.spawn(`+${score}`, position, { crit, color: 0xffd166 });
    this.stampSceneAdditions(before);
  }

  // ════════════════════════════════════════════════════════════════════════════
  // ENGINE/ VFX — particles, melee trails, decals
  // ════════════════════════════════════════════════════════════════════════════

  /** Burst of GPU particles at a world position (hit sparks, pickups, goals). */
  emitParticles(
    position: { x: number; y: number; z: number },
    preset: ParticlePreset = 'fire',
    count = 24,
  ): void {
    if (!this.particles) return;
    const before = this.snapshotSceneChildren();
    this.particles.spawn({ kind: 'burst', preset, count, position });
    this.stampSceneAdditions(before);
  }

  /**
   * Begin a melee ribbon trail. Returns its id for `pushMeleeTrail` /
   * `endMeleeTrail`, or -1 when the service is unavailable here.
   */
  beginMeleeTrail(tier: EquipmentTier = 0): number {
    if (!this.ribbon) return -1;
    const before = this.snapshotSceneChildren();
    const handle = this.ribbon.spawn(tier);
    this.stampSceneAdditions(before);
    this.trails.set(handle.id, handle);
    return handle.id;
  }

  /** Feed the weapon tip/base segment for one frame of a swing. */
  pushMeleeTrail(id: number, tip: THREE.Vector3, base: THREE.Vector3): void {
    const handle = this.trails.get(id);
    if (handle && this.ribbon) this.ribbon.push(handle, tip, base);
  }

  /** Finish a swing: the ribbon stops emitting and its tail fades out. */
  endMeleeTrail(id: number): void {
    const handle = this.trails.get(id);
    if (!handle) return;
    handle.end();
    this.trails.delete(id);
  }

  /**
   * Project a soft ground decal (scorch/bloom mark) at a world position.
   * `size` is the decal footprint in world units.
   */
  projectDecal(position: { x: number; y: number; z: number }, size = 1): void {
    if (!this.decals || typeof document === 'undefined') return;
    if (!this.decalTexture) this.decalTexture = this.makeDecalTexture();
    const before = this.snapshotSceneChildren();
    this.decals.project(
      position,
      { x: 0, y: 0, z: 0 },
      { x: size, y: 0.02, z: size },
      this.decalTexture,
      { lifetime: 20, fadeTime: 5 },
    );
    this.stampSceneAdditions(before);
  }

  /** Radial soft-blob texture for ground decals, generated once per mount. */
  private makeDecalTexture(): THREE.CanvasTexture {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 128;
    const g = canvas.getContext('2d');
    if (g) {
      const grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
      grad.addColorStop(0, 'rgba(20,12,8,0.85)');
      grad.addColorStop(0.6, 'rgba(30,20,12,0.45)');
      grad.addColorStop(1, 'rgba(30,20,12,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, 128, 128);
    }
    return new THREE.CanvasTexture(canvas);
  }

  /**
   * Snapshot the scene root's direct children. The engine/ VFX services add
   * their meshes straight to the scene root on the DEFAULT layer — invisible
   * to this stage's camera, which renders the stage layer only. Diffing the
   * root around a spawn is how the stage stamps exactly those additions
   * (and nothing the world added in the same call — facades are synchronous).
   */
  private snapshotSceneChildren(): Set<THREE.Object3D> {
    return new Set(this.scene.children);
  }

  /** Enable the stage layer on every scene-root child not in `before`. */
  private stampSceneAdditions(before: ReadonlySet<THREE.Object3D>): void {
    for (const child of this.scene.children) {
      if (before.has(child)) continue;
      child.traverse((object) => {
        object.layers.enable(MINIGAME_STAGE_LAYER);
      });
    }
  }

  // ════════════════════════════════════════════════════════════════════════════
  // DEBUG OVERLAY — F3 toggles wireframe hitboxes + FPS profiler
  // ════════════════════════════════════════════════════════════════════════════

  /** Toggle the debug overlay: wireframe on stage objects + FPS profiler. */
  toggleDebug(): void {
    this.debugOverlay = !this.debugOverlay;
    this.group?.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.material.wireframe = this.debugOverlay;
      }
    });
  }

  /** Read debug overlay state. */
  isDebugOverlay(): boolean {
    return this.debugOverlay;
  }

  /** Accumulate FPS samples for the debug overlay. */
  private tickFps(deltaSeconds: number): void {
    const now = performance.now();
    this.frameTimeMs = deltaSeconds * 1000;
    this.fpsSamples.push(1 / deltaSeconds);
    if (now - this.lastFpsTime >= 500) {
      this.fps = this.fpsSamples.length > 0
        ? this.fpsSamples.reduce((a, b) => a + b, 0) / this.fpsSamples.length
        : 0;
      this.fpsSamples.length = 0;
      this.lastFpsTime = now;
    }
  }

  // ════════════════════════════════════════════════════════════════════════════
  // INTERNALS
  // ════════════════════════════════════════════════════════════════════════════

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
    this.suspendShadowCasting(object);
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

  private readonly suspendShadowCasting = (object: THREE.Object3D): void => {
    const caster = object as THREE.Mesh | THREE.Light;
    if (caster.castShadow !== true) return;
    if (!this.suspendedShadowCasting.has(object)) {
      this.suspendedShadowCasting.set(object, true);
    }
    caster.castShadow = false;
  };

  /**
   * Dispose the GPU resources of one stage-owned object.
   *
   * Ownership runs one level deeper than the object graph: a material does not
   * dispose the map it references. Both the apron and the sky shader geometry
   * are created here, so they are released here.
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
