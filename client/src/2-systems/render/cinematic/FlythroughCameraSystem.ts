// File: client/src/2-systems/render/cinematic/FlythroughCameraSystem.ts
//
// THE CINEMATIC CAMERA
// --------------------
// A GPU tech-demo fly-through: six authored shots, each with its own path,
// speed, lens behaviour, bank angle and time of day, flown by an engine camera
// that owns the frame for as long as it is running.
//
// WHY A SYSTEM AND NOT A RENDER-LOOP HOOK
// ---------------------------------------
// It has to be able to say NO. A menu must be able to open on top of it, a game
// session must not be able to steal the camera mid-shot, and `dispose()` has to
// restore every piece of global state it touched — the sun, the fog, the sky,
// the shadows, the camera authority, the input context. A bag of `update()`
// callbacks cannot promise that; an object with an explicit lifecycle can.
//
// LAYERING — WHY THERE IS A `FlythroughHost` INSTEAD OF AN ENGINE IMPORT
// ---------------------------------------------------------------------
// This file lives in 2-systems, and 2-systems must not import 4-runtime: the
// dependency graph is unidirectional, and `CameraStateAdapter` says so in as
// many words about its own injected state-manager provider. So every engine
// capability this system needs — camera, scene, frame stats, GPU counters,
// render origin, ground height, sun/fog/sky/ambient/shadow writes, camera
// authority, input context — arrives through `FlythroughHost`, and the concrete
// adapter that fulfils it from the Engine facade lives in 4-runtime.
//
// WHAT IT TOUCHES, AND HOW IT GIVES IT BACK
// ----------------------------------------
// The camera transform, the sun/fog/ambient/shadow settings, the sky gradient,
// the scene background, the camera authority token, and the input context.
// All of it is captured on start and restored on stop. The showcase landscape
// is created on start and disposed on stop, and nothing else in the scene is
// touched.
//
// THE RENDER-ORIGIN RULE
// ----------------------
// `RenderOriginShift` subtracts the origin from the CAMERA only. Geometry left
// at world coordinates therefore drifts away from the camera by exactly the
// origin once a re-base has fired. The showcase group is re-based every frame
// to `-origin`, which is the same conversion `TerrainChunkRenderer.applyOrigin`
// performs for streamed chunks. Without it the landscape slides off to infinity
// on the first shot that crosses the band.

import * as THREE from 'three';
import type { CameraAuthority } from '@engine/1-kernel/core/CameraState';
import {
  buildShotTracks,
  sampleTrackCurvature,
  sampleTrackPosition,
  shotSpeedEnvelope,
  SHOWCASE_SHOTS,
  DAY,
  type FlythroughEnvironment,
  type HeightSampler,
  type ShotTrack,
} from './FlythroughShots';
import {
  buildShowcaseLandscape,
  createShowcaseField,
  type ShowcaseLandscape,
} from './ShowcaseLandscape';
import type { ShowcaseLoadConfig } from './ShowcaseLoad';
import {
  estimateTriangleCount,
  estimateVertexBytes,
  MAX_VERTEX_BYTES,
  metresPerVertex,
  scaledPeakMetres,
  showcaseWorldScale,
} from './ShowcaseLoad';
import {
  FlythroughSweep,
  GEOMETRY_FLOOR_SUBSTITUTE,
  GEOMETRY_RUNGS,
  describeGeometryRung,
  type SweepResult,
  type SweepRung,
  type SweepSample,
} from './FlythroughSweep';
import { PIPELINE_RUNGS, type PipelinePreset } from './PipelinePresets';
import {
  buildSkyIslands,
  DEFAULT_SKY_ISLAND_OPTIONS,
  ISLAND_SIZE_WORLD_SCALE_EXPONENT,
  type SkyIslandField,
  type SkyIslandOptions,
} from './SkyIslands';
import { buildSwarm, BIRD_TRIANGLES, DEFAULT_SWARM_OPTIONS, type Swarm, type SwarmOptions } from './Swarm';
import {
  buildIslandDwellers,
  DEFAULT_ISLAND_DWELLER_OPTIONS,
  type IslandDwellerField,
  type IslandDwellerOptions,
} from './IslandDwellers';
import { FreeCamera } from './FreeCamera';
import { findEngineKeyCollisions } from './FlythroughKeymap';
import type { FlythroughControlAction, FlythroughControlReadout } from './FlythroughControls';
import { StreamedTerrain } from './StreamedTerrain';
import { applyProjectionPolicy, resolveProjectionPolicy } from '../world/ProjectionPolicy';
import type { PS1PipelineConfig } from '../PS1RenderingPipeline';
import { FlythroughOverlay, type FlythroughOverlayState } from './FlythroughOverlay';
import { clamp } from './ShowcaseNoise';

/** Which landscape the shots are flown over. */
export type FlythroughStage = 'showcase' | 'streamed' | 'world';

export interface FlythroughFrameStats {
  readonly fps: number;
  readonly frameMs: number;
  readonly updateMs: number;
  readonly renderMs: number;
}

export interface FlythroughGpuCounters {
  readonly drawCalls: number;
  readonly triangles: number;
}

/**
 * The GPU's own account of recent frames.
 *
 * Mirrors `GpuTimerReading` by shape but is declared here, so the cinematic
 * package does not have to import the render module that creates the WebGL
 * context. The adapter in 4-runtime is what keeps the two in step.
 */
export interface GpuTimingSnapshot {
  /** False when no timer query could be created — see `reason`. */
  readonly supported: boolean;
  /** Why it is unavailable. Empty when supported. */
  readonly reason: string;
  /** Most recent valid GPU time for a whole frame, in ms. `-1` until one lands. */
  readonly gpuMs: number;
  /** Valid samples collected since attach. */
  readonly sampleCount: number;
  /** Results discarded because the GPU was busy with another context. */
  readonly disjointCount: number;
  /** Queries dropped for going stale. */
  readonly lostCount: number;
  /** Whether a query is currently in flight. */
  readonly pending: boolean;
  /** Frames per second this GPU cost implies, ignoring vsync. */
  readonly impliedFps: number;
}

export interface FlythroughRenderOrigin {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * A snapshot of everything the system overwrites.
 *
 * Deliberately a concrete type rather than `unknown`: the adapter that produces
 * it lives in another layer, and a shared interface here is what makes the
 * restore path type-check end to end instead of at one end and by trust at the
 * other.
 */
export interface FlythroughEnvironmentSnapshot {
  readonly sunAzimuthDegrees: number;
  readonly sunElevationDegrees: number;
  readonly sunColor: number;
  readonly sunIntensity: number;
  readonly sunCastShadow: boolean;
  readonly ambientColor: number;
  readonly ambientIntensity: number;
  readonly fogColor: number;
  readonly fogDensity: number;
  readonly sceneBackground: THREE.Color | THREE.Texture | null;
  readonly cameraAuthority: CameraAuthority;
}

/**
 * Every engine capability the fly-through needs, injected.
 *
 * A method per capability rather than one `applyEnvironment(env)` bag, so the
 * adapter can decide its own batching and the system never has to know whether
 * a setter allocates.
 */
export interface FlythroughHost {
  getCamera(): THREE.PerspectiveCamera | null;
  getScene(): THREE.Scene | null;
  getFrameStats(): FlythroughFrameStats;
  /** Draw calls and triangles from the last completed render. */
  getGpuCounters(): FlythroughGpuCounters;
  /**
   * What the GPU actually spent on recent frames.
   *
   * The whole reason the benchmark measures this instead of frames per second:
   * `getFrameStats().fps` is the `requestAnimationFrame` rate, which is pinned to
   * vsync and therefore cannot distinguish a GPU-bound machine from an idle one.
   * Both report the same number. `gpuMs` and the `impliedFps` derived from it
   * cannot.
   */
  getGpuTiming(): GpuTimingSnapshot;

  /**
   * The live PS1 pipeline's settings, or null when no pipeline is registered.
   *
   * Read BEFORE anything is overridden, so the "shipped" benchmark rung measures
   * the engine as it actually runs instead of a copy of its defaults that went
   * stale the first time someone tuned the bootstrap.
   */
  getPipelineConfig(): PS1PipelineConfig | null;
  /** Apply pipeline overrides. Returns false when there is no live pipeline. */
  applyPipelineConfig(overrides: PS1PipelineConfig): boolean;
  /**
   * Start accumulating `renderer.info` across every pass of the coming frame.
   *
   * `WebGLRenderer.info` is reset at the START of each `render()` call, and the
   * PS1 pipeline issues several per frame (world, viewmodel, 2D layers, then a
   * fullscreen composite quad). Reading it after the frame therefore reported
   * `1 draw / 2 triangles` — the composite quad alone — which is worse than no
   * number at all on a screen whose entire job is to report numbers.
   */
  beginGpuCapture(): void;
  /** Hand `renderer.info` back in its original auto-resetting state. */
  endGpuCapture(): void;
  /** Current render origin, or null when no floating origin is bound. */
  getRenderOrigin(): FlythroughRenderOrigin | null;
  /**
   * The origin the renderer will ACTUALLY use for the coming frame, given where
   * the camera is right now — or null when no floating origin is bound.
   *
   * This is not `getRenderOrigin()`. `RenderOriginShift.beginRenderFrame()` runs
   * inside the RENDER call, one phase after this system's update, and
   * `maybeRebaseFor()` may re-base to the camera right there. Anything the
   * update phase positions from `getRenderOrigin()` is therefore one re-base
   * stale for exactly one frame.
   *
   * At a 95 m/s cruise against the default 256 m band that window arrives every
   * ~2.7 seconds, and the fly-through showed it as a one-frame 256 m lurch of
   * the entire landscape — the single most visible artefact the demo had. The
   * re-base rule is one squared-distance comparison, so the host can predict the
   * post-re-base origin exactly and the update phase can use that instead.
   */
  getEffectiveRenderOrigin(cameraX: number, cameraY: number, cameraZ: number): FlythroughRenderOrigin | null;
  /** The re-base band in metres, or null when no floating origin is bound. */
  getRenderOriginBandMetres(): number | null;
  /** Automatic re-bases performed so far, for the diagnostics line. */
  getRenderOriginRebaseCount(): number;
  /** Ground height in world space. Non-finite results are treated as 0. */
  getGroundHeight(x: number, z: number): number;
  /** Sea level of the active stage, or null when the stage has no water. */
  getWaterLevel(): number | null;

  captureEnvironment(): FlythroughEnvironmentSnapshot;
  restoreEnvironment(snapshot: FlythroughEnvironmentSnapshot): void;
  applyEnvironment(env: FlythroughEnvironment): void;
  setSkyGradient(topColor: number, bottomColor: number): void;
  setWaterTint(color: number): void;
  setShadowsEnabled(enabled: boolean): void;

  getCameraAuthority(): CameraAuthority;
  setCameraAuthority(authority: CameraAuthority): void;
  /** Tell the camera-state adapter that the camera now lives here. */
  syncCameraToState(): void;

  pushInputContext(): void;
  popInputContext(): void;
  /**
   * Freeze or resume every simulation system.
   *
   * The fly-through originally suppressed gameplay input by pushing an `ui` input
   * context and nothing else. That was not enough: the player controller, the AI
   * and the combat systems kept running, so a stray `P` still toggled Editor/Play
   * mid-demo and the whole thing glitched. Suppressing the CONTEXT stops a key
   * press from being read as a command; it does not stop the systems from
   * stepping, and a cinematic that owns the frame has to own the simulation too.
   *
   * Implemented as the engine's simulation time scale at zero, which freezes the
   * update phase while rendering continues — the same mechanism the admin panel's
   * pause uses.
   */
  setSimulationFrozen(frozen: boolean): void;
  /**
   * Whether a first-person weapon is currently mounted.
   *
   * The fly-through raises the camera's NEAR plane to buy far-plane headroom, and
   * that is only safe while nothing is drawn 0.3-1.4 m from the lens. A viewmodel
   * shares the camera's projection, so guessing "no weapon because this is the
   * menu" would clip the muzzle of any demo started from a live session.
   */
  hasViewModel(): boolean;
  /**
   * Whether the F9 hotkey may start the fly-through right now.
   *
   * False during a live game session: the demo takes the camera away from the
   * play controller, and a tech demo that silently steals control mid-match is
   * worse than one that needs a menu click.
   */
  isHotkeyAllowed(): boolean;
}

export interface FlythroughStartOptions {
  readonly stage?: FlythroughStage;
  /** Start on this shot id. Falls back to the first shot when unknown. */
  readonly shotId?: string;
}

/** Mutable working copy of a {@link FlythroughEnvironment}, for the per-frame lerp. */
interface WorkingEnvironment {
  sunAzimuth: number;
  sunElevation: number;
  sunColor: THREE.Color;
  sunIntensity: number;
  ambientColor: THREE.Color;
  ambientIntensity: number;
  fogColor: THREE.Color;
  fogDensity: number;
  waterColor: THREE.Color;
  skyTop: THREE.Color;
  skyBottom: THREE.Color;
}

/**
 * The same fields as {@link FlythroughEnvironment}, minus `readonly`.
 *
 * A separate type on purpose: the system's own copy is rewritten every frame, and
 * `readonly` on the interface it is declared to satisfy is exactly what would
 * forbid that. It is still assignable to `FlythroughEnvironment` — readonly is a
 * constraint on the holder, not a different shape — so the host never sees this.
 */
interface MutableEnvironment {
  sunAzimuthDegrees: number;
  sunElevationDegrees: number;
  sunColor: number;
  sunIntensity: number;
  ambientColor: number;
  ambientIntensity: number;
  fogColor: number;
  fogDensity: number;
  waterColor: number;
  skyTop: number;
  skyBottom: number;
}

/** Seconds for the environment lerp to close ~63% of the gap. */
const ENV_TAU_SECONDS = 1.1;

/** Bounds the `u` step so a 3-second stall cannot teleport the camera. */
const MAX_FRAME_SECONDS = 0.05;

/**
 * Share of the frame period a resource must occupy to count as the bottleneck.
 * See `diagnose` for why this is a share rather than a frame-rate comparison.
 */
const BUSY_SHARE = 0.6;

/** User speed multiplier steps. */
const MIN_SPEED_MULTIPLIER = 0.25;
const MAX_SPEED_MULTIPLIER = 4;

/**
 * The load the fly-through runs with unless a benchmark or a key changes it.
 *
 * 12 288 m across rather than the original 4 608 m, and deliberately so: the
 * engine's far plane is 5 000 m, so at 4 608 m the EDGE of the terrain was
 * inside the far plane and visible from a high orbit. The world ended, and a
 * viewer read that as "cut off" rather than as a bounded set.
 *
 * At 12 km the edge sits beyond the far plane and behind the fog, so the horizon
 * is ridge after ridge. `segments` rises to 600 to hold the same 20.5 m per
 * vertex, and the relief scales with the field — see `ShowcaseLoad.ts` for why a
 * 12 km plain with 340 m of relief would be a lie about scale.
 */
const DEFAULT_SHOWCASE_LOAD: ShowcaseLoadConfig = {
  sizeMetres: 12288,
  segments: 600,
  rockCount: 9000,
  treeCount: 2600,
  peakMetres: scaledPeakMetres(12288),
};

/** Field sizes the `↑` / `↓` knob steps through, in metres. */
const FIELD_SIZE_STEPS: readonly number[] = [
  4608, 8192, 12288, 18432, 24576, 36864, 49152,
];

/**
 * Normalisation window for the streamed stage's heightfield.
 *
 * Must exceed the streamed load horizon (12 288 m) or the terrain flattens to a
 * plateau at the window's extremes just beyond it.
 */
const STREAMED_MEASUREMENT_WINDOW_METRES = 24576;

/**
 * Swarm sizes the `V` knob steps through.
 *
 * The first step after zero used to be 500, and 500 birds spread over a 8.4 km disc
 * is not a visual feature — it is a handful of specks, and the mode read as
 * broken rather than as small. The ladder now starts where a flock is legible.
 *
 * Spans two orders of magnitude above that. A static instanced flock would measure
 * nothing at all: one upload, then free, forever. Motion is the point.
 *
 * MOVED HERE. This ladder was previously declared twice in the file — once near
 * the top (as `[0, 500, 2000, 5000, 12000, 25000]`) and once here (as
 * `[0, 1000, 5000, 12000, 25000, 60000]`). Two `const` declarations of one name in
 * one module is a hard parse error, so webpack refused to build the file at all
 * ("Identifier 'SWARM_STEPS' has already been declared") and took the whole
 * client bundle down with it. Only ONE ladder may exist.
 *
 * This is the surviving definition: the six-rung version that reaches 60 000 and
 * is what `stepSwarmSize` and the diagnostics report. The upper declaration was
 * removed. Note that `get_errors` reported this file as CLEAN while webpack
 * rejected it — the TS server resolves the second declaration in a way the
 * bundler does not, so only `npm run build` or the dev server catches it.
 */
const SWARM_STEPS: readonly number[] = [0, 1000, 5000, 12000, 25000, 60000];

/** Index into {@link SWARM_STEPS} the demo starts at: 5 000 birds. */
const SWARM_DEFAULT_STEP = 2;

/**
 * KEYS KNOWN TO BE TAKEN BY THE ENGINE ITSELF.
 *
 * Checked before adding a binding here. This list is not complete — it is what the
 * engine's own footer and panel headers have been observed to advertise — and the
 * consequence of a miss is documented on `G` in the key handler: `preventDefault`
 * cannot suppress another listener, so a collision cannot be defended against at
 * runtime. It has to be designed out.
 *
 *   F1  main menu              F2  control tower
 *   F3  debug overlay          P   editor / play
 *   M   object editor          (F9 is this system's, and is deliberately free)
 *
 * AND THE SHIFT DOES NOT SAVE YOU: the engine's handlers test `event.key`, which
 * is `'P'` with Shift held exactly as it is without. `Shift+P` therefore still
 * opened the object editor. The pipeline benchmark moved to `Shift+J`, chosen
 * because it is a letter with no gameplay binding and no engine binding — a
 * negative space rather than a safe one, and the only honest kind available
 * without an inventory of the engine's hotkey table.
 *
 * Anything in the demo's table that is NOT in the list above has simply never been
 * checked, not been verified as free.
 *
 * The list used to be a `Set` named `ENGINE_OWNED_KEYS`, declared right here, with
 * a comment above claiming every new binding was checked against it. Nothing read
 * it. It is replaced by `findEngineKeyCollisions()`, which derives the same
 * knowledge from the one keymap table both the HUD and the menu panel render — so
 * the check exists, and it cannot fall out of step with what the user is shown.
 */

// ─── Sky-island clearance ───────────────────────────────────────────────
//
// The fly-through's paths are the thing islands must never touch. Islands are
// placed in an annulus OUTSIDE the widest shot orbit, at an altitude band the
// camera crosses — beside the flight rather than above it.
//
// The first arrangement was a ceiling: every island above the highest camera
// position by a fixed margin. That guarantees no collision and also makes the
// islands unreachable, which is why "can we fly to them" had no answer. An
// annulus gets both — no collision, because the orbits never reach that far out,
// and reachable, because the camera crosses that altitude all the time.
//
// A second arrangement was tried and removed: a ceiling FALLBACK for fields too
// small to hold the annulus, which put the islands back overhead on a 4.6 km
// field and, in the version before this one, dropped the inner radius to zero and
// scattered them through the flight path instead. There is no fallback now. The
// inner radius is never relaxed, because "the ring does not fit inside the
// terrain" is not a collision.

/** Horizontal gap between the widest orbit and the inner edge of the scatter. */
const ISLAND_CORRIDOR_METRES = 400;

/** How far above the lowest camera point the island band starts. */
const ISLAND_ABOVE_FLOOR_METRES = 60;

/** Vertical thickness of the island band, metres. Absolute now, not a multiple. */
const ISLAND_BAND_SPAN_METRES = 900;

/**
 * Near plane for the cinematic camera.
 *
 * A tenth of a metre is the engine default and is wrong for this camera: nothing
 * in a fly-through ever comes within nine metres of the lens, and the near plane
 * is the multiplier on the classic far-plane ceiling (see `applyProjectionForField`).
 * 0.5 m buys a 50 km ceiling and clips nothing that exists here.
 */
const FLYTHROUGH_NEAR_METRES = 0.5;

/**
 * Draw distance as a multiple of the field size.
 *
 * 2.4 rather than 1.0 because the camera orbits outside the centre: at the widest
 * shot the rig sits most of a field-radius from the origin, so the far rim is
 * nearly two radii away from it, and a factor of 1 would put the horizon exactly
 * on the clip plane — which is the hard cut this whole change exists to remove.
 */
const DRAW_DISTANCE_FACTOR = 2.4;

/**
 * The depth ratio `ProjectionPolicy` allows in classic mode, mirrored here only
 * to explain the number in a warning message.
 *
 * The policy owns the real value and this file does not compute a ceiling from
 * it — duplicating a clamp is how two opinions about one number get made. This
 * constant exists purely so the warning can say "your draw distance is capped at
 * N km" without importing a private.
 */
const CLASSIC_DEPTH_RATIO = 100000;

/**
 * `?near=<metres>`, read once per call.
 *
 * Lets the far-plane ceiling be moved explicitly, which is the escape hatch from
 * the weapon check in `resolveFlythroughNear`. Anything below 0.05 or above 100 is
 * refused rather than clamped: a near plane of 50 m would render a fly-through
 * from inside solid rock, and quietly pretending that was requested helps nobody.
 */
function readNearOverride(): number | null {
  if (typeof window === 'undefined' || typeof window.location?.search !== 'string') return null;
  const raw = new URLSearchParams(window.location.search).get('near');
  if (raw === null) return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0.05 || parsed > 100) {
    console.warn(`[Flythrough] ?near=${raw} is not a usable near plane; ignoring it.`);
    return null;
  }
  return parsed;
}

export class FlythroughCameraSystem {
  private readonly host: FlythroughHost;
  private readonly overlay: FlythroughOverlay;

  private active = false;
  private paused = false;
  private looping = true;
  /**
   * Which landscape the shots are flown over.
   *
   * Named `stage`, with the observer reading it through {@link getStage}. An
   * earlier revision did the opposite — it added a `get stage()` and renamed the
   * field to `currentStage` — and left every use site saying `this.stage`, which
   * is twenty-two compile errors in a file nobody had type-checked since.
   */
  private stage: FlythroughStage = 'showcase';
  private speedMultiplier = 1;

  /** When true, every shot is lit as full daylight regardless of its authored env. */
  private dayMode = false;

  private tracks: ShotTrack[] = [];
  private shotIndex = 0;
  private shotProgress = 0;
  private elapsedSeconds = 0;
  private lastSpeedMetresPerSecond = 0;

  private landscape: ShowcaseLandscape | null = null;
  private environmentSnapshot: FlythroughEnvironmentSnapshot | null = null;
  private previousCameraAuthority: CameraAuthority | null = null;

  /**
   * The camera transform to return to on stop.
   *
   * Captured in `start()` rather than in the constructor: the system is created
   * at boot, long before the fly-through runs, and a camera saved at boot would
   * be the boot camera rather than wherever the player actually was.
   *
   * Deliberately NOT part of the stage. A stage switch tears the landscape down
   * and rebuilds it mid-flight, and re-capturing here would store the cinematic
   * transform as the "original" — so leaving the demo would park the camera at
   * a fly-through position instead of where the player left it.
   */
  private restoreCamera: {
    position: THREE.Vector3;
    quaternion: THREE.Quaternion;
    fov: number;
    near: number;
    far: number;
  } | null = null;

  private readonly position = new THREE.Vector3();
  private readonly lookTarget = new THREE.Vector3();
  private readonly lookMatrix = new THREE.Matrix4();
  private readonly orientation = new THREE.Quaternion();
  private readonly bankRotation = new THREE.Quaternion();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly rollAxis = new THREE.Vector3(0, 0, 1);

  private readonly workingEnv: WorkingEnvironment = {
    sunAzimuth: 45,
    sunElevation: 55,
    sunColor: new THREE.Color(0xffffff),
    sunIntensity: 1,
    ambientColor: new THREE.Color(0xffffff),
    ambientIntensity: 0.35,
    fogColor: new THREE.Color(0x334444),
    fogDensity: 0.02,
    waterColor: new THREE.Color(0x2f5f78),
    skyTop: new THREE.Color(0x2f5f9e),
    skyBottom: new THREE.Color(0xcfe4f2),
  };
  private readonly appliedEnv: MutableEnvironment = {
    sunAzimuthDegrees: 45,
    sunElevationDegrees: 55,
    sunColor: 0xffffff,
    sunIntensity: 1,
    ambientColor: 0xffffff,
    ambientIntensity: 0.35,
    fogColor: 0x334444,
    fogDensity: 0.02,
    waterColor: 0x2f5f78,
    skyTop: 0x2f5f9e,
    skyBottom: 0xcfe4f2,
  };
  private readonly targetSunColor = new THREE.Color();
  private readonly targetAmbientColor = new THREE.Color();
  private readonly targetFogColor = new THREE.Color();
  private readonly targetWaterColor = new THREE.Color();
  private readonly targetSkyTop = new THREE.Color();
  private readonly targetSkyBottom = new THREE.Color();

  private hudTimer = 0;
  private readonly notes: string[] = [];
  private readonly shotTitles: string[] = [];
  private gpuCounters: FlythroughGpuCounters = { drawCalls: 0, triangles: 0 };
  /**
   * The most recent verdict, kept so an external reader gets the same string the
   * HUD shows. Recomputing it here would risk the two disagreeing, which is
   * precisely the failure an observation surface exists to prevent.
   */
  private lastVerdict = '';

  /**
   * The geometry load, and the benchmark's handle on it.
   *
   * Owned by the system rather than passed to the sweep so that a rebuild always
   * goes through one place — a rung that built geometry on its own would bake a
   * height field and a set of shot tracks that disagreed with the scene.
   */
  private showcaseConfig: ShowcaseLoadConfig = DEFAULT_SHOWCASE_LOAD;

  /**
   * Islands and swarm, owned by the camera system rather than the landscape.
   *
   * Neither belongs to `ShowcaseLandscape`: islands are a second, independent
   * height field in the air, and the swarm is not terrain at all. Keeping them
   * separate is what lets the benchmark vary one without rebuilding the other,
   * which is the entire basis of attributing a cost to it.
   */
  private islands: SkyIslandField | null = null;
  private islandConfig: SkyIslandOptions = DEFAULT_SKY_ISLAND_OPTIONS;
  private swarm: Swarm | null = null;
  private swarmConfig: SwarmOptions = DEFAULT_SWARM_OPTIONS;
  private swarmStepIndex = SWARM_DEFAULT_STEP;
  /** Milliseconds the last swarm update spent. Its own cost, not the frame's. */
  private swarmCostMs = 0;
  private dwellers: IslandDwellerField | null = null;
  private dwellerConfig: IslandDwellerOptions = DEFAULT_ISLAND_DWELLER_OPTIONS;
  /**
   * The showcase heightfield's sampler, held so the free camera has a floor.
   *
   * An instance field rather than a local because the two consumers are built by
   * different methods: `buildTracksForStage` creates the field, and `buildExtras`
   * needs it afterwards. Passing it as an argument would have meant threading it
   * through a method whose signature is already about scenery, and reading it from
   * the live `ShowcaseLandscape` would have coupled the camera's collision to the
   * renderer object being alive.
   *
   * Null on the world stage: that terrain belongs to the engine, and a floor taken
   * from the showcase while flying the loaded world would be actively misleading.
   */
  private showcaseHeightAt: HeightSampler | null = null;

  /**
   * The streamed world, on its own stage.
   *
   * Kept apart from `landscape` because the two are opposites: the single mesh
   * holds the entire field and the streamed one holds a bounded window of an
   * unbounded field. Mixing them would mean one disposal path and two origin
   * conventions.
   */
  private streamed: StreamedTerrain | null = null;
  private streamedMaterial: THREE.Material | null = null;
  /** The free camera, which takes the camera away from the shot list entirely. */
  private readonly freeCamera: FreeCamera;

  /**
   * Two ladders, one state machine.
   *
   * The geometry ladder answers "how much can the GPU draw"; the pipeline ladder
   * answers "what is the frame pipeline costing", with the scene held fixed so
   * the difference between rungs is attributable. They cannot be one ladder:
   * varying both at once produces a number that could mean anything.
   */
  private readonly geometrySweep: FlythroughSweep<ShowcaseLoadConfig>;
  private activeSweep: FlythroughSweep<ShowcaseLoadConfig> | FlythroughSweep<PipelinePreset> | null = null;
  /** The pipeline configuration to restore when the fly-through stops. */
  private savedPipelineConfig: PS1PipelineConfig | null = null;
  /** Draw-distance note for the HUD. */
  private projectionNote = '';

  /**
   * Called after a completed `stop()`.
   *
   * The main menu registers this so leaving the demo lands back on the menu it
   * was launched from, instead of dropping the user into a bare world with no
   * way back. It is invoked with `active` already false, so a handler that
   * re-opens the menu cannot deadlock against the camera it is restoring.
   */
  private exitHandler: (() => void) | null = null;

  /**
   * Called at the very top of `start()`, before anything is captured.
   *
   * The ordering is the whole point. The main menu parks its own orbit camera on
   * the shared camera while it is visible, so a handler that hides the menu must
   * run BEFORE `captureRestoreCamera()` — otherwise the "camera position to put
   * back" would be a mid-orbit frame, and exiting the demo would leave the camera
   * in the air above the spawn point.
   */
  private startHandler: (() => void) | null = null;

  setStartHandler(handler: (() => void) | null): void {
    this.startHandler = handler;
  }

  setExitHandler(handler: (() => void) | null): void {
    this.exitHandler = handler;
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) return;

    const target = event.target as unknown;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;

    if (!this.active) {
      if (event.key !== 'F9') return;
      if (event.repeat) return;
      if (!this.host.isHotkeyAllowed()) {
        console.warn('[Flythrough] F9 is only available outside a live game session — use the main menu entry.');
        return;
      }
      event.preventDefault();
      this.start();
      return;
    }

    switch (event.key) {
      case 'F9':
      case 'Escape':
        event.preventDefault();
        this.stop();
        break;
      case ' ':
      // 'Spacebar' is the legacy IE/Edge-legacy spelling; still emitted by a few
      // embedded webviews, and a pause key that silently does nothing is worse
      // than one extra case.
      case 'Spacebar':
        event.preventDefault();
        this.togglePause();
        break;
      case 'ArrowRight':
      case 'n':
      case 'N':
        event.preventDefault();
        this.nextShot();
        break;
      // No `p`/`P` case, on purpose — see the `j` case. `P` is the engine's
      // Editor/Play toggle, and binding it here once made "previous shot", the
      // pipeline benchmark and the object editor the same keystroke. Shot
      // navigation is on the arrow keys, which cannot collide.
      case 'ArrowLeft':
        event.preventDefault();
        this.previousShot();
        break;
      case 'r':
      case 'R':
        event.preventDefault();
        this.restartShot();
        break;
      case '+':
      case '=':
        event.preventDefault();
        this.nudgeSpeed(1.25);
        break;
      case '-':
      case '_':
        event.preventDefault();
        this.nudgeSpeed(1 / 1.25);
        break;
      case 'l':
      case 'L':
        this.looping = !this.looping;
        break;
      case 'h':
      case 'H':
        this.overlay.toggleHud();
        break;
      case 'c':
      case 'C':
        this.overlay.toggleLetterbox();
        break;
      case 'ArrowUp':
        // Arrow keys rather than brackets: `[` and `]` turned out to be too
        // cryptic to be discoverable from the on-screen key list, and a control
        // nobody can find is the same as no control.
        event.preventDefault();
        this.stepFieldSize(1);
        break;
      case 'ArrowDown':
        event.preventDefault();
        this.stepFieldSize(-1);
        break;
      case '[':
      case '{':
        this.stepFieldSize(-1);
        break;
      case ']':
      case '}':
        this.stepFieldSize(1);
        break;
      case '0':
        event.preventDefault();
        this.applyShowcaseLoad(DEFAULT_SHOWCASE_LOAD);
        console.info(`[Flythrough] Field reset to ${DEFAULT_SHOWCASE_LOAD.sizeMetres} m.`);
        break;
      case 'w':
      case 'W':
        // Three stages, cycled rather than toggled: `showcase` (one giant mesh),
        // `streamed` (bounded window of an unbounded world), `world` (whatever is
        // loaded). The two that matter for the engine's limits are adjacent, so
        // holding W walks straight from "one submission" to "many".
        this.setStage(
          this.stage === 'showcase' ? 'streamed' : this.stage === 'streamed' ? 'world' : 'showcase',
        );
        break;
      case 'v':
      case 'V':
        this.stepSwarmSize(1);
        break;
      case 'y':
      case 'Y':
        this.stepSwarmSize(-1);
        break;
      case 'i':
      case 'I':
        this.stepIslandCount(1);
        break;
      case 'u':
      case 'U':
        this.stepIslandCount(-1);
        break;
      case 'k':
      case 'K':
        this.stepDwellerCount(event.shiftKey ? -1 : 1);
        break;
      case 'g':
      case 'G':
        // NOT `M`, and the reason is worth stating once because it is a property
        // of the DOM rather than of this file.
        //
        // `preventDefault()` stops the BROWSER acting on a key — quick-find, tab
        // switching, a stray `/`. It does NOT stop another JavaScript listener from
        // receiving the same event. So it cannot fix a binding collision, and it
        // cannot be used to suppress the engine's own hotkeys: pressing `M` with
        // this demo running called `preventDefault()`, the fly-through camera came
        // up, AND the engine's object editor opened on top of it.
        //
        // `stopImmediatePropagation()` would help, and only if this listener runs
        // first — which depends on registration order the demo does not control
        // (it is built by the main menu, well after the engine registers its own).
        //
        // So the only reliable fix is to not collide. `M` is the engine's object
        // editor, which is why the free camera is on `G`; `P` is Editor/Play,
        // which is why the pipeline ladder moved to `Shift+J`. `Shift+B` is
        // Shift-qualified only as a habit — `B` is not on the engine's list.
        this.toggleFreeCamera();
        break;
      case 'b':
      case 'B':
        if (event.shiftKey) this.toggleGeometrySweep();
        break;
      case 'j':
      case 'J':
        // The pipeline ladder's binding, and it is Shift-ONLY.
        //
        // Shift does NOT make a binding safe. This started on `P`, which is
        // Editor/Play in this engine, so the benchmark fired and the game swapped
        // render mode underneath it. Making it Shift-qualified looks like the fix
        // and produced the SAME fault a second time: the engine's handlers test
        // `event.key`, which is `'P'` with Shift held exactly as it is without, so
        // `Shift+P` opened the object editor on top of the benchmark too.
        //
        // A DIFFERENT LETTER is the only thing that works. `preventDefault()` stops
        // the BROWSER acting on a key; it does not stop another JavaScript listener
        // receiving the same event, and `stopImmediatePropagation()` would only
        // help if this listener ran first — which depends on a registration order
        // the demo does not control. So the collision has to be designed out rather
        // than defended against. See `ENGINE_OWNED_KEYS`: `J` is negative space,
        // not verified-free space.
        //
        // There is deliberately no `P` case at all. Leaving one in meant `Shift+P`
        // started the benchmark AND opened the editor, and a key that does two
        // contradictory things is worse than a key that does nothing.
        if (event.shiftKey) this.togglePipelineSweep();
        break;
      default:
        // Anything unhandled is swallowed rather than passed on. Not to catch
        // cases — the simulation is already frozen — but so that keys the browser
        // acts on (quick-find, tab switching, a stray `/`) cannot reach it while a
        // cinematic owns the screen.
        event.preventDefault();
        break;
    }
  };

  constructor(host: FlythroughHost, overlay?: FlythroughOverlay, canvas: HTMLElement | null = null) {
    this.host = host;
    this.overlay = overlay ?? new FlythroughOverlay();
    this.overlay.setControlHandler((action) => this.handleControl(action));
    this.freeCamera = new FreeCamera(canvas);

    this.geometrySweep = new FlythroughSweep<ShowcaseLoadConfig>(
      {
        applyRung: (config) => {
          // The floor rung asks for an 8x8 grid, which would put the camera inside
          // a single triangle the size of a county. A modest grid still measures
          // "the pipeline drawing almost nothing", which is what the rung is for.
          const effective = config.segments <= 16
            ? { ...config, ...GEOMETRY_FLOOR_SUBSTITUTE }
            : config;
          this.applyShowcaseLoad(effective);
        },
        estimateRungBytes: (config) => estimateVertexBytes(config),
        sample: () => this.sampleForSweep(),
      },
      GEOMETRY_RUNGS,
      describeGeometryRung,
    );

    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onKeyDown, true);
    }

    // The collision check, run once and loud. It cannot stop a collision —
    // `preventDefault` does not reach another listener — but a binding that lands
    // on an engine key used to fail silently, opening a menu on top of the demo,
    // and the person who finds it has no way to know which of the two handlers
    // fired. Better a console line at boot.
    const collisions = findEngineKeyCollisions();
    for (const collision of collisions) {
      console.warn(
        `[Flythrough] "${collision.keys}" is bound to "${collision.action}" and to an engine hotkey. ` +
          'Both handlers will fire. Pick a different key — see the header of FlythroughKeymap.ts.',
      );
    }
  }

  // ─── Public control surface ───────────────────────────────────────────

  isActive(): boolean {
    return this.active;
  }

  isPaused(): boolean {
    return this.paused;
  }

  getCurrentShotIndex(): number {
    return this.shotIndex;
  }

  /**
   * Begin the fly-through.
   *
   * Idempotent: a second call while running restarts on the requested shot
   * instead of stacking a second camera owner on top of the first.
   */
  start(options: FlythroughStartOptions = {}): boolean {
    if (this.active) {
      this.selectShotById(options.shotId);
      return true;
    }

    const camera = this.host.getCamera();
    const scene = this.host.getScene();
    if (camera === null || scene === null) {
      console.warn('[Flythrough] No camera or scene — the runtime is not booted far enough.');
      return false;
    }

    // `this.stage` rather than a literal: `setStage()` can be called while stopped
    // (the W key handler does exactly that when the demo is not running), and
    // hardcoding 'showcase' here would silently discard that choice.
    //
    // `this.stage`, NOT `this.currentStage` — there is no `currentStage` field.
    // An earlier revision introduced a `get stage()` accessor over a field renamed
    // to `currentStage`; the getter shadowed the field and the accessor had no
    // setter, so both assignment sites failed with TS2540. The getter is gone and
    // the field is back to `stage` (see `getStage()`), but these two writes had
    // been re-pointed at the abandoned name rather than fixed.
    this.stage = options.stage ?? this.stage;
    // First, because it has to happen before anything below reads global state:
    // the main menu's handler hides the menu, which restores the camera and the
    // scene background, and those are exactly what gets snapshotted next.
    this.startHandler?.();
    // Captured before anything moves the camera, and before the stage is built:
    // this is the transform the demo has to give back.
    this.captureRestoreCamera();
    this.environmentSnapshot = this.host.captureEnvironment();

    this.tracks = this.buildTracksForStage(this.stage);
    if (this.tracks.length === 0) {
      // The stage builder has side effects (it may already have added a
      // landscape to the scene), so a failed start has to undo them rather than
      // just drop the reference.
      this.disposeStage();
      this.environmentSnapshot = null;
      this.restoreCamera = null;
      console.warn('[Flythrough] No shots available for this stage.');
      return false;
    }

    this.previousCameraAuthority = this.host.getCameraAuthority();
    this.host.setCameraAuthority('menu');
    this.host.pushInputContext();
    // The simulation freezes, so nothing competes for the frame. See the host
    // interface: suppressing the input context alone was not enough, because the
    // controller and the AI kept stepping.
    this.host.setSimulationFrozen(true);
    this.host.setShadowsEnabled(false);

    this.paused = false;
    this.speedMultiplier = 1;
    this.elapsedSeconds = 0;
    this.lastSpeedMetresPerSecond = 0;
    this.shotIndex = 0;
    this.shotProgress = 0;
    if (options.shotId !== undefined) this.selectShotById(options.shotId);

    this.snapEnvironmentToShot(this.tracks[this.shotIndex].shot.env);
    // After the tracks exist but before the first frame, so the very first frame
    // is already framed through the right projection.
    this.applyProjectionForField();
    this.buildExtras();
    this.active = true;
    this.overlay.mount();
    console.info(
      `[Flythrough] Stage "${this.stage}" · ${this.tracks.length} shots · ` +
        `seed ${this.landscape?.field.seed ?? 'n/a'} · F9 or ESC to exit`,
    );
    return true;
  }

  /**
   * End the fly-through and hand every overridden piece of global state back.
   *
   * Order matters and is not arbitrary: the camera goes home first so the
   * adapter's `syncCameraToState` records the restored transform rather than
   * the cinematic one, and the landscape is torn down before the environment is
   * restored so nothing is still on screen under the old fog.
   */
  stop(): void {
    if (!this.active) return;
    this.active = false;
    // A benchmark that is still walking its ladder would keep rebuilding
    // geometry into a scene nobody is looking at, after the camera has already
    // gone home.
    if (this.activeSweep !== null) this.activeSweep.cancel();
    this.activeSweep = null;
    // Pointer lock and held keys belong to the free camera, not the fly-through.
    this.freeCamera.exit();
    // The pipeline ladder may have left the game rendering at whatever rung it
    // finished on. The game gets its own configuration back, not whatever the
    // benchmark happened to end on.
    if (this.savedPipelineConfig !== null) {
      this.host.applyPipelineConfig(this.savedPipelineConfig);
      this.savedPipelineConfig = null;
    }

    // The camera goes home FIRST. `disposeStage()` and `restoreEnvironment()`
    // both touch scene state, and neither cares where the camera is — but
    // `syncCameraToState()` records whatever transform the camera is holding at
    // that moment, so it has to be the restored one or the camera-state adapter
    // will faithfully remember a cinematic position as the player's.
    const camera = this.host.getCamera();
    if (camera !== null && this.restoreCamera !== null) {
      camera.position.copy(this.restoreCamera.position);
      camera.quaternion.copy(this.restoreCamera.quaternion);
      camera.fov = this.restoreCamera.fov;
      // near/far too. The fly-through widens the draw distance for the field, and
      // a demo that left the game with a 50 km far plane would show z-fighting in
      // every corridor for the rest of the session.
      camera.near = this.restoreCamera.near;
      camera.far = this.restoreCamera.far;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
    }
    this.host.syncCameraToState();
    this.restoreCamera = null;

    this.disposeStage();
    this.tracks = [];

    // The airborne sets belong to the showcase stage, so they go with it.
    this.disposeExtras();

    if (this.environmentSnapshot !== null) {
      // Restores sun angles, colours, intensities, fog and the scene background,
      // including `castShadow` — which is why `stop()` does not re-enable
      // shadows itself and leave them on for a world that had them off.
      this.host.restoreEnvironment(this.environmentSnapshot);
      this.environmentSnapshot = null;
    }
    if (this.previousCameraAuthority !== null) {
      this.host.setCameraAuthority(this.previousCameraAuthority);
      this.previousCameraAuthority = null;
    }
    this.host.popInputContext();
    // Unfreeze before anything else reads the delta: the camera is already home
    // by this point, and the gameplay systems resume into the restored transform.
    this.host.setSimulationFrozen(false);
    // Before anything else: `autoReset = false` is a global on the shared
    // renderer, and a fly-through that ended with it flipped would quietly
    // change how every other system on the page reads its frame statistics.
    this.host.endGpuCapture();

    this.overlay.dispose();
    console.info('[Flythrough] Stopped — camera, lighting and fog restored.');
    // Last, so the handler sees a fully restored engine rather than a camera
    // still mid-flight.
    this.exitHandler?.();
  }

  /** Start if stopped, stop if running. Returns the new active state. */
  toggle(): boolean {
    if (this.active) {
      this.stop();
      return false;
    }
    this.start();
    return this.active;
  }

  nextShot(): void {
    if (this.tracks.length === 0) return;
    this.shotIndex = (this.shotIndex + 1) % this.tracks.length;
    this.onShotChanged();
  }

  previousShot(): void {
    if (this.tracks.length === 0) return;
    this.shotIndex = (this.shotIndex - 1 + this.tracks.length) % this.tracks.length;
    this.onShotChanged();
  }

  restartShot(): void {
    this.shotProgress = 0;
    this.elapsedSeconds = 0;
  }

  togglePause(): boolean {
    this.paused = !this.paused;
    return this.paused;
  }

  setSpeedMultiplier(multiplier: number): void {
    if (!Number.isFinite(multiplier) || multiplier <= 0) return;
    this.speedMultiplier = clamp(multiplier, MIN_SPEED_MULTIPLIER, MAX_SPEED_MULTIPLIER);
  }

  nudgeSpeed(factor: number): void {
    this.setSpeedMultiplier(this.speedMultiplier * factor);
  }

  setLooping(looping: boolean): void {
    this.looping = looping;
  }

  /** Force daylight on every shot regardless of its authored time of day. */
  setDayMode(enabled: boolean): void {
    this.dayMode = enabled;
  }

  /** Toggle day/night override. Returns the new state. */
  toggleDay(): boolean {
    this.dayMode = !this.dayMode;
    return this.dayMode;
  }

  isDayMode(): boolean {
    return this.dayMode;
  }

  /** Switch between the generated showcase and the loaded world. */
  setStage(stage: FlythroughStage): void {
    if (this.stage === stage && this.tracks.length > 0) return;
    // A benchmark rebuilds geometry every rung; switching stages underneath it
    // would measure one configuration in a stage it was never applied to.
    if (this.activeSweep !== null) this.activeSweep.cancel();
    const wasActive = this.active;
    const wasPaused = this.paused;
    // `this.stage`, not the abandoned `currentStage` name — see the note in
    // `start()`. Every read of this field in the file (19 of them) is on this name.
    this.stage = stage;

    if (!wasActive) {
      // Not running: nothing to rebuild, the next start() picks it up.
      return;
    }

    const keepShot = this.shotIndex;
    this.disposeStage();
    this.tracks = this.buildTracksForStage(stage);
    if (this.tracks.length === 0) {
      this.stop();
      return;
    }
    this.shotIndex = Math.min(keepShot, this.tracks.length - 1);
    this.shotProgress = 0;
    this.snapEnvironmentToShot(this.tracks[this.shotIndex].shot.env);
    this.paused = wasPaused;
    console.info(`[Flythrough] Stage switched to "${stage}".`);
  }

  /**
   * Per-frame tick. Drive it from the engine's update phase so the camera is
   * final before the render that consumes it.
   */
  update(deltaSeconds: number): void {
    if (!this.active) return;

    // Read BEFORE resetting: `info` at this point still holds everything the
    // previous frame's render accumulated. Resetting first would read zeros.
    this.gpuCounters = this.host.getGpuCounters();
    this.host.beginGpuCapture();

    const delta = clamp(Number.isFinite(deltaSeconds) ? deltaSeconds : 0, 0, MAX_FRAME_SECONDS);

    // THE CAMERA IS HELD STILL WHILE A BENCHMARK RUNS.
    //
    // Two problems, one fix. Each rung rebuilds the geometry, and a rebuild resets
    // `shotProgress` to 0 — so with the shot also advancing, the camera lurched
    // back to the start of the shot roughly every rung. It read as the level-build
    // system yanking the view around, which is what it looked like from here.
    //
    // Holding the camera fixes the symptom AND improves the measurement. If the
    // shot keeps running, rung A is measured looking across a valley and rung B
    // looking into a wall: the difference between the two numbers is then partly
    // viewpoint and partly geometry, which is the one thing a benchmark must not
    // be. Frozen, every rung sees the same view and the deltas are attributable.
    //
    // `applyShowcaseLoad` still resets the progress — correctly, for the
    // interactive field-size knob, where starting the shot again with the new
    // terrain is what you want.
    const sweeping = this.activeSweep !== null;
    if (delta > 0 && !this.paused && !sweeping) {
      this.advance(delta);
    }

    const track = this.tracks[this.shotIndex];
    const camera = this.host.getCamera();
    if (track === undefined || camera === null) return;

    if (this.freeCamera.isActive()) {
      // The free camera OWNS the transform while it is active. The shot list keeps
      // advancing underneath so that leaving it resumes at the current point of the
      // current shot rather than snapping back to the start — and the track keeps
      // its warm-up frames and its terrain clamp either way.
      this.freeCamera.update(delta, camera);
      this.applyStageTransform(camera);
      this.updateAirborne();
      this.host.syncCameraToState();
      this.updateHud(delta, camera);
      return;
    }

    this.applyCamera(track, camera);
    this.applyStageTransform(camera);
    this.updateAirborne();
    this.lerpEnvironment(delta);
    this.host.syncCameraToState();
    this.activeSweep?.update();
    this.updateHud(delta, camera);
  }

  dispose(): void {
    // Cleared BEFORE stop(): dispose() must never re-open a menu that is itself
    // being torn down.
    this.exitHandler = null;
    this.startHandler = null;
    this.freeCamera.dispose();
    this.stop();
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', this.onKeyDown, true);
    }
    this.overlay.dispose();
  }

  // ─── Internals ───────────────────────────────────────────────────────

  private selectShotById(shotId: string | undefined): void {
    if (shotId === undefined) return;
    const index = this.tracks.findIndex((track) => track.shot.id === shotId);
    if (index < 0) return;
    this.shotIndex = index;
    this.onShotChanged();
  }

  private onShotChanged(): void {
    this.shotProgress = 0;
  }

  private buildTracksForStage(stage: FlythroughStage): ShotTrack[] {
    if (stage === 'streamed') {
      return this.buildStreamedStage();
    }
    if (stage === 'showcase') {
      const config = this.showcaseConfig;
      const field = createShowcaseField({
        sizeMetres: config.sizeMetres,
        peakMetres: config.peakMetres,
      });
      const landscape = buildShowcaseLandscape(field, {
        segments: config.segments,
        rockCount: config.rockCount,
        treeCount: config.treeCount,
      });
      this.landscape = landscape;
      this.showcaseHeightAt = field.heightAt;
      const scene = this.host.getScene();
      if (scene !== null) scene.add(landscape.group);
      // `field.waterLevel` is passed through so the shot list cannot put the
      // camera under the lake: the basin floor sits below sea level, so a
      // "12 m above the ground" shot over the middle of the map would otherwise be
      // underwater and render as a solid blue frame.
      //
      // ABSOLUTE shot scale, not a fraction of the field.
      //
      // The shots used to be scaled by the world scale, which quietly made the
      // field-size knob useless: growing the terrain dragged the camera path
      // outward by the same factor, so the orbits always occupied the same
      // proportion of the field. There was never any room beside the flight, which
      // is why the sky islands had to be stacked ABOVE the camera's ceiling —
      // permanently out of reach, which is not what a sky island is for.
      //
      // Fixed distances mean the field can grow around a camera path that stays
      // put: more world, more room, and the edge moves far enough out that fog
      // can do its job. Relief still scales, because a 340 m mountain range
      // stretched over 24 km reads as a plain.
      return buildShotTracks(
        SHOWCASE_SHOTS,
        field.heightAt,
        undefined,
        1,
        1,
        field.waterLevel,
      );
    }

    this.landscape = null;
    // The free camera has NO floor on the world stage. This terrain belongs to the
    // engine, and the host's `getGroundHeight` goes through TerrainHeightProvider —
    // which knows nothing about the showcase, so a floor carried over from it would
    // hold the camera in mid-air over a hillside instead of letting it descend. An
    // absent floor is inconvenient; a wrong one is worse than either.
    this.showcaseHeightAt = null;
    this.freeCamera.setGroundHeight(null);

    // World stage. The paths are scaled to stay inside the floating-origin band
    // when one is bound: the engine shifts the CAMERA by the origin, so a path
    // that strayed beyond the band would fly away from world geometry that is
    // still authored at its original coordinates. With `?rebase=0` there is no
    // band and the shots run at full scale.
    const band = this.host.getRenderOriginBandMetres();
    const radiusScale = band === null || band <= 0 ? 1 : clamp((band * 0.5) / 2000, 0.08, 1);
    const altitudeScale = radiusScale;
    const heightAt: HeightSampler = (x, z) => {
      const height = this.host.getGroundHeight(x, z);
      return Number.isFinite(height) ? height : 0;
    };
    const waterLevel = this.host.getWaterLevel();
    return buildShotTracks(
      SHOWCASE_SHOTS,
      heightAt,
      undefined,
      radiusScale,
      altitudeScale,
      waterLevel ?? Number.NEGATIVE_INFINITY,
    );
  }

  /**
   * The streamed stage: the same shots over a terrain that is not held anywhere.
   *
   * The heightfield is measured over a 24 576 m window rather than the field size.
   * That matters and is not cosmetic: the showcase field normalises its raw noise
   * against a measured min/max, so a window smaller than the streamed view would
   * clamp everything beyond it to the window's extremes — a plateau at exactly the
   * peak, extending to the horizon. 24 km comfortably exceeds the 12 288 m load
   * horizon, so the visible range is fully inside the measured one.
   *
   * The flight paths are baked against the SAME sampler the chunks sample, which is
   * what lets the terrain clamp and the geometry agree instead of the camera
   * drifting relative to a surface that was generated separately.
   */
  private buildStreamedStage(): ShotTrack[] {
    const config = this.showcaseConfig;
    const field = createShowcaseField({
      sizeMetres: STREAMED_MEASUREMENT_WINDOW_METRES,
      peakMetres: config.peakMetres,
    });
    this.landscape = null;
    this.showcaseHeightAt = field.heightAt;

    const scene = this.host.getScene();
    if (scene !== null) {
      this.disposeStreamedStage();
      this.streamedMaterial = new THREE.MeshLambertMaterial({ vertexColors: true });
      this.streamed = new StreamedTerrain({
        scene,
        heightAt: field.heightAt,
        waterLevel: field.waterLevel,
        material: this.streamedMaterial,
        // The engine's origin, read fresh each frame — never a second one.
        getOrigin: () => {
          const origin = this.host.getEffectiveRenderOrigin(
            this.position.x,
            this.position.y,
            this.position.z,
          );
          return origin ?? { x: 0, y: 0, z: 0 };
        },
        // The camera IS the observer, so residency follows the flight exactly and
        // chunks stream in and out of the visible ring as the shot moves.
        getObserver: () => ({
          x: this.position.x,
          y: this.position.y,
          z: this.position.z,
        }),
      });
    }
    this.freeCamera.setGroundHeight(field.heightAt);

    return buildShotTracks(
      SHOWCASE_SHOTS,
      field.heightAt,
      undefined,
      showcaseWorldScale(config),
      showcaseWorldScale(config),
      field.waterLevel,
    );
  }

  private disposeStreamedStage(): void {
    this.streamed?.dispose();
    this.streamed = null;
    if (this.streamedMaterial !== null) {
      this.streamedMaterial.dispose();
      this.streamedMaterial = null;
    }
  }

/**
   * The widest horizontal reach of any shot orbit, metres.
   *
   * The peak radius of a shot is `max(radiusStart, radiusEnd) + radiusWave` —
   * the wave adds to the radius rather than displacing it, so the far point of
   * the orbit is above both ends. Taken from the DEFINITIONS rather than from the
   * baked tracks because both consumers need it as a layout constant: the island
   * annulus is placed outside it, and the flock is spread to match it.
   *
   * NOT multiplied by the world scale, and that is the point of the change: the
   * shots no longer scale with the field, so the authored number IS the truth.
   * The flock's copy used to multiply by `showcaseWorldScale` while the islands'
   * copy did not, which quietly meant the two airborne sets were placed against
   * two different definitions of the same quantity — at a 24 km field the birds
   * were spread over 11 km of a world whose camera never left 2.1 km of it.
   */
  private widestOrbitRadiusMetres(): number {
    return SHOWCASE_SHOTS.reduce(
      (widest, shot) => Math.max(widest, Math.max(shot.radiusStart, shot.radiusEnd) + shot.radiusWave),
      0,
    );
  }

  /**
   * Grow or shrink the field, holding metres-per-vertex constant.
 *
 * Detail-per-metre is the invariant because that is what makes the result look
 * like the same world rather than a different one: 12 km at 20.5 m/vertex and
 * 24 km at 41 m/vertex are not the same picture, and the second one is not
 * "bigger" so much as blurrier. Holding the ratio means the ridge lines, the
 * valley and the lake keep their shape and only the horizon moves.
 *
 * Rejected up front rather than after building: see `MAX_VERTEX_BYTES`. A rung
 * that would exceed it is refused with the estimate, because the failure mode it
 * prevents is the GPU going away mid-rebuild and taking the tab with it.
 */
stepFieldSize(direction: number): void {
  if (this.stage !== 'showcase') {
    console.warn('[Flythrough] The field size only applies to the showcase stage — press W first.');
    return;
  }
  const current = this.showcaseConfig.sizeMetres;
  let index = FIELD_SIZE_STEPS.findIndex((step) => step >= current);
  if (index < 0) index = FIELD_SIZE_STEPS.length - 1;
  const nextIndex = clamp(index + (direction >= 0 ? 1 : -1), 0, FIELD_SIZE_STEPS.length - 1);
  if (FIELD_SIZE_STEPS[nextIndex] === current) return;
  this.setFieldSize(FIELD_SIZE_STEPS[nextIndex]);
}

setFieldSize(sizeMetres: number): void {
  const target = Math.max(512, Math.floor(sizeMetres));
  const current = this.showcaseConfig;
  // Hold metres-per-vertex: the subdivision count is whatever the current detail
  // implies at the new field size.
  const metres = metresPerVertex(current.sizeMetres, current.segments);
  const segments = Math.max(8, Math.round(target / metres));
  const scale = target / current.sizeMetres;
  const candidate: ShowcaseLoadConfig = {
    sizeMetres: target,
    segments,
    // Instance counts are area-proportional, so the landscape does not visibly
    // empty out as it grows.
    rockCount: Math.round(current.rockCount * scale * scale),
    treeCount: Math.round(current.treeCount * scale * scale),
    peakMetres: scaledPeakMetres(target),
  };

  const bytes = estimateVertexBytes(candidate);
  if (bytes > MAX_VERTEX_BYTES) {
    console.warn(
      `[Flythrough] ${target} m refused: ~${(bytes / (1024 * 1024)).toFixed(0)} MB of vertex data in one ` +
        `mesh exceeds the ${(MAX_VERTEX_BYTES / (1024 * 1024)).toFixed(0)} MB budget. This is the point where ` +
        'a world has to be streamed in sectors instead of held as one mesh.',
    );
    return;
  }

this.applyShowcaseLoad(candidate);
    this.applyProjectionForField();
    console.info(
      `[Flythrough] Field ${(target / 1000).toFixed(1)} km · ${segments} segments ` +
        `(${metresPerVertex(target, segments).toFixed(1)} m/vertex) · ` +
        `relief ${scaledPeakMetres(target)} m · ~${(bytes / (1024 * 1024)).toFixed(0)} MB`,
    );
  }

/**
 * Rebuild the showcase geometry at a new load, keeping the current shot.
 *
 * Everything is re-derived, not just the mesh: the height field is a function of
 * the field size and the shot tracks are baked against that field, so a new size
 * means the paths have to be baked again or the terrain clamp would be solving
 * against terrain that no longer exists.
 *
 * Synchronous and slow — hundreds of milliseconds for a big grid. That is fine
 * here precisely because the benchmark brackets each rebuild with a warmup
 * window instead of measuring across it.
 */
  applyShowcaseLoad(config: ShowcaseLoadConfig): ShowcaseLoadConfig {
    const sizeMetres = Math.max(512, Math.floor(config.sizeMetres));
    const applied: ShowcaseLoadConfig = {
      sizeMetres,
      segments: Math.max(8, Math.floor(config.segments)),
      rockCount: Math.max(0, Math.floor(config.rockCount)),
      treeCount: Math.max(0, Math.floor(config.treeCount)),
      // A caller that supplies only a size gets relief that matches it. Keeping
      // 340 m of mountains on a 49 km field is what makes a large world look like
      // a small one stretched flat.
      peakMetres: Math.max(20, Math.round(config.peakMetres > 0 ? config.peakMetres : scaledPeakMetres(sizeMetres))),
    };
    this.showcaseConfig = applied;

    if (this.active && this.stage === 'showcase') {
      const keepShot = this.shotIndex;
      this.disposeStage();
      this.tracks = this.buildTracksForStage('showcase');
      if (this.tracks.length === 0) {
        this.stop();
        return applied;
      }
      this.shotIndex = Math.min(keepShot, this.tracks.length - 1);
      this.shotProgress = 0;
      this.snapEnvironmentToShot(this.tracks[this.shotIndex].shot.env);
      // The field size changed, so the islands and the flock have to be rebuilt
      // to the new scale too — otherwise a bigger world keeps its old airborne
      // set bunched in the middle of it.
      this.buildExtras();
    }
    return applied;
  }

  /** One benchmark reading: GPU timing, CPU timing, counters and heap. */
  private sampleForSweep(): SweepSample {
    const stats = this.host.getFrameStats();
    const gpu = this.host.getGpuTiming();
    const landscape = this.landscape;
    const memory = (performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory;
    return {
      triangleCount: landscape !== null
        ? landscape.triangleCount
        : estimateTriangleCount(this.showcaseConfig),
      drawCallCount: landscape !== null ? landscape.drawCallCount : 0,
      gpuMs: gpu.gpuMs,
      gpuSupported: gpu.supported,
      gpuReason: gpu.reason,
      impliedFps: gpu.impliedFps,
      observedFps: stats.fps,
      cpuMs: stats.frameMs,
      heapMB: typeof memory?.usedJSHeapSize === 'number' ? memory.usedJSHeapSize / (1024 * 1024) : -1,
    };
  }

/** Benchmark ladder state, for the HUD. */
getSweepState(): { running: boolean; progress: number; label: string; rung: number; rungs: number; kind: string } {
    const sweep = this.activeSweep;
    if (sweep === null) {
      return { running: false, progress: 0, label: '', rung: 0, rungs: 0, kind: '' };
    }
    return {
      running: sweep.isRunning(),
      progress: sweep.progress,
      label: sweep.currentLabel,
      rung: sweep.currentRung,
      rungs: sweep.totalRungs,
      kind: this.activeSweep === this.geometrySweep ? 'geometry' : 'pipeline',
    };
  }

  /**
   * Geometry ladder.
   *
   * Refused on the world stage: the ladder turns the showcase's geometry knobs
   * and there is nothing for it to turn on a stage with no generated landscape.
   */
  toggleGeometrySweep(): void {
    if (this.activeSweep !== null) {
      this.activeSweep.cancel();
      this.activeSweep = null;
      return;
    }
    if (this.stage !== 'showcase') {
      console.warn('[Flythrough] The geometry benchmark needs the showcase stage — press W first.');
      return;
    }
    this.activeSweep = this.geometrySweep;
    this.geometrySweep.start();
  }

  /**
   * Pipeline ladder.
   *
   * Unlike the geometry one this is allowed on either stage: it measures the
   * frame pipeline, which exists regardless of what is in the scene. That is also
   * what makes it the more useful of the two here — a post effect costs what it
   * costs over an empty scene too, and holding the scene still is the entire
   * point of the experiment.
   */
  togglePipelineSweep(): void {
    if (this.activeSweep !== null) {
      this.activeSweep.cancel();
      this.activeSweep = null;
      return;
    }
    // Snapshot the shipped configuration now, so the game gets it back whatever
    // the ladder does. Captured once and restored once, not per rung.
    const live = this.host.getPipelineConfig();
    if (live === null) {
      console.warn('[Flythrough] No PS1 pipeline is registered — nothing to benchmark.');
      return;
    }
    this.savedPipelineConfig = live;

    // The ladder is resolved HERE rather than being a constant, because the
    // "shipped" rungs must measure the pipeline as it actually runs. A literal
    // copy of the engine's defaults would drift the first time someone tuned the
    // bootstrap, and the benchmark would go on reporting what the game used to
    // cost. `config: {}` on those rungs means "the live snapshot"; everything
    // else is a real override.
    const ladder: ReadonlyArray<SweepRung<PipelinePreset>> = PIPELINE_RUNGS.map((rung) => ({
      label: rung.label,
      shipped: rung.shipped,
      config: Object.keys(rung.config).length === 0 ? live : rung.config,
    }));

    this.activeSweep = new FlythroughSweep<PipelinePreset>(
      {
        applyRung: (config) => {
          this.host.applyPipelineConfig(config);
        },
        // No byte budget: a pipeline preset cannot allocate geometry. The only
        // allocation it can trigger is the offscreen buffer, and that is rebuilt
        // inside the rung's own warmup window before anything is sampled.
        estimateRungBytes: () => 0,
        sample: () => this.sampleForSweep(),
      },
      ladder,
      (_config, result) => `${result.triangleCount} tris · ${result.drawCallCount} draws`,
    );
    this.activeSweep.start();
  }

  /**
    * Snapshot where the camera is right now, once per run.
    *
    * The `=== null` guard is load-bearing: `start()` is idempotent (a second call
    * while running only selects a shot), and an unguarded capture would overwrite
    * the saved transform with a cinematic one on that second call — leaving the
    * camera parked mid-flythrough when the demo ended.
    */
  private captureRestoreCamera(): void {
    if (this.restoreCamera !== null) return;
    const camera = this.host.getCamera();
    if (camera === null) return;
    this.restoreCamera = {
      position: camera.position.clone(),
      quaternion: camera.quaternion.clone(),
      fov: camera.fov,
      near: camera.near,
      far: camera.far,
    };
  }

  /**
   * Widen the draw distance to match the field — the missing half of the
   * field-size knob.
   *
   * Growing the terrain past the far plane does not make a bigger world, it makes
   * a worse one: geometry simply stops existing at the clip distance, and with
   * exponential fog at ~22% opacity at 5 km the rim pops out of existence against
   * the sky in a hard, unmistakably artificial line. So the two are coupled.
   *
   * WHY `near` IS RAISED, WHICH IS THE ACTUAL TRICK
   * -----------------------------------------------
   * In classic depth mode the far plane is capped at `near x 100000` to keep the
   * far field off the z-fighting cliff. At the engine's default `near = 0.1` that
   * ceiling is 10 km — which is not enough for a 24 km field, and no amount of
   * asking for a bigger far plane changes it. The cap is a property of the RATIO,
   * so raising `near` is the only free way to move it: `near = 0.5` puts the
   * ceiling at 50 km.
   *
   * And the fly-through can afford it, because it has no first-person weapon. The
   * viewmodel sits 0.3-1.4 m from the eye and shares the camera's projection, so
   * raising `near` in gameplay would eat the muzzle. The cinematic camera's
   * closest possible geometry is nine metres of terrain clearance, so here the
   * same change costs nothing — which is why this is guarded on whether a weapon
   * is actually mounted rather than assumed safe.
   *
   * Everything is routed through `resolveProjectionPolicy` rather than assigned
   * directly, because that module is the single owner of the ratio and it reports
   * a clamp reason. Re-deriving the cap here would be a second opinion about a
   * number that is deliberately documented in one place.
   */
  private applyProjectionForField(): void {
    const camera = this.host.getCamera();
    // Two stages get the widening; `world` does not, because there the far plane
    // belongs to whatever world is loaded and the engine already manages it.
    //
    // `streamed` IS included, and it was excluded for a while on the argument that
    // its WORLD is unbounded so its draw distance is none of this system's
    // business. That argument does not survive the code: the thing that has to fit
    // inside the clip plane is the furthest RESIDENT SECTOR, and residency is a
    // function of the load horizon (12 288 m), not of the world. A 24 km field on
    // the streamed stage therefore still needs the wider plane, or the outer ring
    // of chunks is clipped and the horizon opens onto nothing.
    if (camera === null || this.stage === 'world') return;

    const near = this.resolveFlythroughNear(camera.near);
    // Enough to contain the field AND the far rim plus a margin, because the
    // camera itself orbits well outside the centre.
    const wantedFar = this.showcaseConfig.sizeMetres * DRAW_DISTANCE_FACTOR;

    const report = resolveProjectionPolicy({
      mode: 'classic',
      renderTargetPipelineActive: true,
      acknowledgeLogDepthCost: false,
      fovDegrees: camera.fov,
      nearMetres: near,
      farMetres: wantedFar,
    });

    applyProjectionPolicy(camera, report.config);
    this.projectionNote = report.clampReason === null
      ? `draw distance ${(report.config.farMetres / 1000).toFixed(1)} km (near ${near} m)`
      : `draw distance ${(report.config.farMetres / 1000).toFixed(1)} km, CAPPED (asked for ` +
        `${(report.requestedFarMetres / 1000).toFixed(1)} km)`;
    if (report.clampReason !== null) {
      console.warn(
        `[Flythrough] ${report.clampReason}. ` +
          'Add ?near=0.5 to the URL to override the weapon check, or ?logdepth=1 for an unbounded plane.',
      );
    }
  }

  /**
   * The near plane the fly-through should use.
   *
   * `?near=<metres>` wins outright. It has to, because the weapon check below is
   * too blunt to be trusted in every boot path: the check is "is a viewmodel
   * occupied", and in an editor-boot session something is often mounted even
   * though no weapon is on screen — which silently pinned the far plane at 10 km
   * on a 12 km field and produced a world that stopped existing 10 km out with no
   * indication why.
   *
   * So the default stays conservative and says so, and the override exists for
   * exactly the case where the conservative answer is the wrong one. Clipping the
   * back of a weapon's grip is a cosmetic problem in a tech demo; a world that
   * ends in mid-air is a structural one.
   */
  private resolveFlythroughNear(currentNear: number): number {
    const requested = readNearOverride();
    if (requested !== null) return requested;
    if (!this.host.hasViewModel()) return FLYTHROUGH_NEAR_METRES;
    console.warn(
      `[Flythrough] A viewmodel is mounted, so the near plane stays at ${currentNear} m and the draw ` +
        `distance is capped at ${(currentNear * CLASSIC_DEPTH_RATIO / 1000).toFixed(1)} km. ` +
        'Add ?near=0.5 to the URL to override — it may clip the back of a held weapon.',
    );
    return currentNear;
  }

  private disposeStage(): void {
    if (this.landscape === null && this.streamed === null) return;
    this.landscape?.dispose();
    this.landscape = null;
    this.disposeStreamedStage();
  }

  /**
   * Build the airborne sets.
   *
   * Split off from the landscape so the `V` swarm knob can rebuild twenty-five
   * thousand birds without touching the terrain, and so the benchmark's island
   * rung is a one-line change rather than a new code path.
   */
  private buildExtras(): void {
    const scene = this.host.getScene();
    if (scene === null) return;

    const worldScale = showcaseWorldScale(this.showcaseConfig);
    // Sub-linear: a bigger world gets somewhat bigger islands, not proportionally
    // bigger ones. Proportional growth turned them into ceilings.
    const sizeScale = Math.pow(worldScale, ISLAND_SIZE_WORLD_SCALE_EXPONENT);
    const floor = this.flightFloorMetres();
    const ceiling = this.flightCeilingMetres();

    // THE PLACEMENT RULE: AN ANNULUS OUTSIDE THE ORBITS, NOT A CEILING ABOVE THEM.
    //
    // The first version parked every island above the highest camera position by a
    // fixed margin, which does guarantee the camera cannot hit one — and also makes
    // them permanently unreachable, which is not what a sky island is for. The
    // orbits are circular and their widest radius is known, so islands can go
    // BESIDE the flight instead: outside its horizontal reach, at an altitude the
    // camera actually crosses.
    //
    // The horizontal rule is ABSOLUTE, and there is no fallback branch for it. An
    // earlier revision fell back to a full disc (`innerRadiusMetres: 0`) when the
    // annulus did not fit inside a small field, which is precisely the thing the
    // annulus exists to prevent: at a 4.6 km field the orbit reaches 2140 m of a
    // 2304 m half-width, so "does not fit" meant "islands in the flight path", and
    // the camera flew through them. The rationale for the fallback was that the
    // outer ring would "fall off the edge of the world" — but the field edge is a
    // TERRAIN edge, hidden by fog, not a boundary of space. A floating island
    // 500 m beyond the last ridge is a landmark on the horizon. Collision safety
    // does not get traded away for tidiness.
    const orbitRadius = this.widestOrbitRadiusMetres();
    const islandRadiusMax = this.islandConfig.radiusMax * sizeScale;
    // Horizontal gap between the widest orbit and the inner edge of the scatter.
    // Wider than the gap sounds necessary: an island's own radius counts twice,
    // once for the camera having to stay clear of its inner face and once for it
    // having to stay inside the outer bound.
    const annulusInner = orbitRadius + islandRadiusMax + ISLAND_CORRIDOR_METRES;
    const islandFloor = floor + ISLAND_ABOVE_FLOOR_METRES;

    this.disposeExtras();

    this.islands = buildSkyIslands({
      ...this.islandConfig,
      count: Math.round(this.islandConfig.count),
      // At least wide enough for the annulus to have an OUTER half as well as an
      // inner one. `buildSkyIslands` no longer clamps the inner radius, so passing
      // the bare field size would put the whole scatter out past its own outer edge
      // on a small field — or, before that change, collapse it onto one circle.
      spreadMetres: Math.max(this.showcaseConfig.sizeMetres, (annulusInner + islandRadiusMax) * 2),
      innerRadiusMetres: annulusInner,
      altitudeMin: islandFloor,
      altitudeMax: islandFloor + ISLAND_BAND_SPAN_METRES,
      radiusMin: this.islandConfig.radiusMin * sizeScale,
      radiusMax: islandRadiusMax,
    });
    scene.add(this.islands.group);

    // Dwellers walk the island TOPS, so they are children of the island group and
    // inherit its origin rebase. That is deliberate: giving them their own group
    // would mean a second place to forget the floating-origin conversion, and the
    // symptom of forgetting it is an archipelago that slides away from its own
    // inhabitants.
    this.dwellers = buildIslandDwellers(this.islands, this.dwellerConfig);
    this.islands.group.add(this.dwellers.group);

    // The free camera gets a floor from the showcase's own height field, so it
    // cannot be flown into a mountain. This is the first thing that happens when
    // someone takes the camera, and it is the difference between the mode being
    // usable and being a curiosity.
    //
    // `this.showcaseHeightAt`, NOT a local: the field is created in
    // `buildTracksForStage`, and this method runs afterwards from three different
    // call sites. Reaching for a `field` that only exists in the other method's
    // scope is the whole bug this comment exists to prevent.
    this.freeCamera.setGroundHeight(this.stage === 'showcase' ? this.showcaseHeightAt : null);

    const swarmCount = SWARM_STEPS[clamp(this.swarmStepIndex, 0, SWARM_STEPS.length - 1)];
    // Spread over the band the camera actually flies through, not over the whole
    // field. The shots are circular orbits centred on the origin, so a flock
    // spread across the field is mostly BEHIND the lens. The first version
    // multiplied the orbit radius by the world scale to get the disc, which was
    // self-defeating: the wider the field grew, the further the birds were spread
    // and the more of them sat outside the frame in every shot. A disc the size of
    // the largest authored orbit puts them where the camera is looking, at every
    // field size.
    this.swarm = buildSwarm({
      ...this.swarmConfig,
      count: swarmCount,
      spreadMetres: orbitRadius * 2,
      // The flock flies BELOW the islands, in the band the camera occupies, so it
      // is the thing that shares the frame with the terrain rather than sitting
      // behind it.
      altitudeMin: this.flightFloorMetres() + 40,
      altitudeMax: ceiling * 0.92,
    });
    scene.add(this.swarm.group);
  }

  /**
   * The highest point any shot path reaches, in metres.
   *
   * Read from the BAKED tracks rather than from the shot definitions. The tracks
   * are what the camera actually flies, after the terrain clamp has lifted them
   * over ridges — so this is the real ceiling, including the lift, and it stays
   * correct if a shot is retuned or a new one is added. A constant would drift
   * the first time either happened, and drifting it means the camera eventually
   * flies through an island again.
   */
  private flightCeilingMetres(): number {
    let highest = 0;
    for (const track of this.tracks) {
      const positions = track.positions;
      for (let index = 1; index < positions.length; index += 3) {
        const y = positions[index];
        if (y > highest) highest = y;
      }
    }
    return highest;
  }

  /** The lowest point any shot path reaches. */
  private flightFloorMetres(): number {
    let lowest = Number.POSITIVE_INFINITY;
    for (const track of this.tracks) {
      const positions = track.positions;
      for (let index = 1; index < positions.length; index += 3) {
        const y = positions[index];
        if (y < lowest) lowest = y;
      }
    }
    return Number.isFinite(lowest) ? lowest : 0;
  }

  private disposeExtras(): void {
    this.dwellers?.dispose();
    this.dwellers = null;
    this.islands?.dispose();
    this.islands = null;
    this.swarm?.dispose();
    this.swarm = null;
  }

  /**
   * Step the island inhabitants.
   *
   * 256 is the default because `FrontierCrowdSystem` is built around exactly that
   * budget — a 256-actor flat-array broadphase with a 24 m vision cap — so it is
   * the one figure in this codebase that was designed against rather than guessed.
   * It also happens to give the eye a scale reference: 2 m figures on a 200 m
   * island. Going above it is the point: the ladder exists to find where THIS
   * stops working, which is a different question from where the frontier one does.
   */
  stepDwellerCount(direction: number): void {
    if (this.stage !== 'showcase') {
      console.warn('[Flythrough] Island dwellers belong to the showcase stage — press W first.');
      return;
    }
    const next = Math.max(0, Math.min(4096, this.dwellerConfig.count + direction * 128));
    this.dwellerConfig = { ...this.dwellerConfig, count: next };
    this.buildExtras();
    console.info(`[Flythrough] Island dwellers: ${next}`);
  }

  /** Enter or leave the free camera. Returns the new state. */
  toggleFreeCamera(): boolean {
    const camera = this.host.getCamera();
    if (camera === null) return false;
    if (this.freeCamera.isActive()) {
      this.freeCamera.exit();
      // Hand the camera back to the shot list at the nearest point on the track,
      // rather than at wherever the user wandered to. Leaving it wherever it is
      // would mean the next frame snaps the camera kilometres sideways.
      this.snapCameraToShot(camera);
      console.info('[Flythrough] Free camera off.');
      return false;
    }
    if (this.activeSweep !== null) this.activeSweep.cancel();
    this.freeCamera.enter(camera);
    console.info(
      '[Flythrough] Free camera ON — arrow keys to move, PageUp/PageDown to climb, mouse to look ' +
        '(click to capture the pointer), Shift to sprint, wheel for speed. G gives the camera back at ' +
        'the current point of the shot; Esc ends the whole demo.',
    );
    return true;
  }

  isFreeCameraActive(): boolean {
    return this.freeCamera.isActive();
  }

  /**
   * Dispatch a button-bar action from the on-screen controls.
   *
   * Mirrors the keyboard handler exactly: each action maps to the same method
   * the key binding uses, so the two surfaces can never disagree.
   */
  handleControl(action: FlythroughControlAction): void {
    switch (action.kind) {
      case 'togglePause':
        this.togglePause();
        break;
      case 'previousShot':
        this.previousShot();
        break;
      case 'nextShot':
        this.nextShot();
        break;
      case 'restartShot':
        this.restartShot();
        break;
      case 'speed':
        this.nudgeSpeed(action.direction);
        break;
      case 'toggleLooping':
        this.setLooping(!this.looping);
        break;
      case 'toggleDay':
        this.toggleDay();
        break;
      case 'debug':
        this.overlay.toggleDebug();
        break;
      case 'cycleStage':
        this.setStage(this.stage === 'showcase' ? 'streamed' : this.stage === 'streamed' ? 'world' : 'showcase');
        break;
      case 'fieldSize':
        this.stepFieldSize(action.direction);
        break;
      case 'resetField':
        this.applyShowcaseLoad(DEFAULT_SHOWCASE_LOAD);
        break;
      case 'swarm':
        this.stepSwarmSize(action.direction);
        break;
      case 'islands':
        this.stepIslandCount(action.direction);
        break;
      case 'dwellers':
        this.stepDwellerCount(action.direction);
        break;
      case 'geometryBenchmark':
        this.toggleGeometrySweep();
        break;
      case 'pipelineBenchmark':
        this.togglePipelineSweep();
        break;
      case 'toggleFreeCamera':
        this.toggleFreeCamera();
        break;
      case 'freeMove':
        this.freeCameraSetHeld(action.axis, action.held);
        break;
      case 'freeSpeed':
        this.freeCameraNudgeSpeed(action.direction);
        break;
      case 'freelook':
        this.freeCameraLook(action.direction);
        break;
      case 'toggleHud':
        this.overlay.toggleHud();
        break;
      case 'toggleLetterbox':
        this.overlay.toggleLetterbox();
        break;
      case 'toggleKeys':
        this.overlay.toggleKeys?.();
        break;
      case 'exit':
        this.stop();
        break;
    }
  }

  private freeCameraSetHeld(axis: 'forward' | 'back' | 'left' | 'right' | 'up' | 'down' | 'sprint', held: boolean): void {
    const camera = this.host.getCamera();
    if (camera === null) return;
    if (!this.freeCamera.isActive()) this.freeCamera.enter(camera);
    this.freeCamera.setHeld(axis, held);
  }

  private freeCameraNudgeSpeed(direction: 1 | -1): void {
    const camera = this.host.getCamera();
    if (camera === null) return;
    if (!this.freeCamera.isActive()) this.freeCamera.enter(camera);
    const step = direction > 0 ? 1.25 : 1 / 1.25;
    this.freeCamera.nudgeSpeed(step);
  }

  private freeCameraLook(direction: -1 | 1): void {
    const camera = this.host.getCamera();
    if (camera === null) return;
    if (!this.freeCamera.isActive()) this.freeCamera.enter(camera);
    this.freeCamera.adjustPitch(direction * 0.06);
  }

  private freeCameraEuler(): THREE.Euler {
    return new THREE.Euler();
  }

  private freeCameraYaw(): number {
    return 0;
  }

  private freeCameraPitch(): number {
    return 0;
  }

  /* ─── Read-only observation surface ─────────────────────────────────────
   *
   * Used by `scripts/browser-harness.mjs` to read the GPU timer from outside
   * the page's own UI. Deliberately getters over the fields the HUD already
   * reads: a second, parallel accessor for the same numbers is a second thing
   * that can be stale, and the HUD and the harness must never disagree.
   */

/**
   * Named rather than exposed as `get stage()`.
   *
   * A getter called `stage` collided with the private FIELD of the same name —
   * the getter shadowed it, the field became read-only from outside, and both
   * assignment sites failed with TS2540. Same name, same class, two meanings.
   */
  getStage(): FlythroughStage {
    return this.stage;
  }

  get shotInfo(): { index: number; count: number; title: string } {
    const track = this.tracks[this.shotIndex];
    return {
      index: this.shotIndex,
      count: this.tracks.length,
      title: track === undefined ? '' : track.shot.title,
    };
  }

  /** The same verdict the HUD shows, for the same reason and at the same moment. */
  getVerdict(): string {
    return this.lastVerdict;
  }

  /** Triangles resident in the world geometry, as opposed to submitted. */
  getTerrainTriangleNote(): string {
    const landscape = this.landscape;
    if (landscape !== null) {
      return `${String(landscape.triangleCount)} tris in ${String(landscape.drawCallCount)} draws (single mesh)`;
    }
    if (this.streamed !== null) {
      const stats = this.streamed.readStats();
      return `${String(stats.triangles)} tris in ${String(stats.resident)} streamed sectors`;
    }
    return '';
  }

  /** Put the camera on the current shot's progress point, facing along it. */
  private snapCameraToShot(camera: THREE.PerspectiveCamera): void {
    const track = this.tracks[this.shotIndex];
    if (track === undefined) return;
    sampleTrackPosition(track, this.shotProgress, this.position);
    sampleTrackPosition(track, Math.min(1, this.shotProgress + 0.02), this.lookTarget);
    camera.position.copy(this.position);
    this.lookMatrix.lookAt(this.position, this.lookTarget, this.up);
    camera.quaternion.setFromRotationMatrix(this.lookMatrix);
    camera.updateMatrixWorld(true);
  }

  /**
   * Step the swarm size along {@link SWARM_STEPS}, wrapping at both ends.
   *
   * The ladder in the doc block above is the single definition; this comment used
   * to list a different one (0, 500, 2000, …) that had been superseded, which is
   * the sort of stale duplicate that makes a key look like it does something it
   * does not.
   */
  stepSwarmSize(direction: number): void {
    if (this.stage !== 'showcase') {
      console.warn('[Flythrough] The swarm belongs to the showcase stage — press W first.');
      return;
    }
    const count = SWARM_STEPS.length;
    this.swarmStepIndex = (((this.swarmStepIndex + (direction >= 0 ? 1 : -1)) % count) + count) % count;
    this.buildExtras();
    const applied = SWARM_STEPS[this.swarmStepIndex];
    console.info(
      `[Flythrough] Swarm: ${applied} birds` +
        (applied > 0
          ? ` · ${(applied * BIRD_TRIANGLES).toLocaleString('en-US')} triangles in one draw call`
          : ' (off)'),
    );
  }

  /** Step the sky-island count, for the overlap/overdraw rung. */
  stepIslandCount(direction: number): void {
    if (this.stage !== 'showcase') {
      console.warn('[Flythrough] Sky islands belong to the showcase stage — press W first.');
      return;
    }
    const next = Math.max(0, this.islandConfig.count + direction * 30);
    this.islandConfig = { ...this.islandConfig, count: next };
    this.buildExtras();
    console.info(`[Flythrough] Sky islands: ${next}`);
  }

  private advance(delta: number): void {
    const track = this.tracks[this.shotIndex];
    if (track === undefined || track.length <= 0) return;

    this.elapsedSeconds += delta;
    const speed = track.shot.baseSpeed * shotSpeedEnvelope(this.shotProgress) * this.speedMultiplier;
    this.lastSpeedMetresPerSecond = speed;
    this.shotProgress += (speed * delta) / track.length;

    if (this.shotProgress < 1) return;

    if (this.looping || this.shotIndex < this.tracks.length - 1) {
      this.nextShot();
      return;
    }
    this.shotProgress = 1;
    this.paused = true;
  }

  /**
   * Place the camera for this frame.
   *
   * Speed-derived quantities (FOV, bank) read `lastSpeedMetresPerSecond`, which
   * only advances while the shot runs. While paused the lens therefore holds the
   * value it had at the moment of the pause instead of snapping to the shot's
   * static cruise figure — which is what a real operator freezing the shot would
   * expect to see on the HUD.
   */
  private applyCamera(track: ShotTrack, camera: THREE.PerspectiveCamera): void {
    const shot = track.shot;
    const speedNorm = shot.baseSpeed > 0 ? clamp(this.lastSpeedMetresPerSecond / shot.baseSpeed, 0, 1.6) : 0;

    sampleTrackPosition(track, this.shotProgress, this.position);
    // Look ahead along the track rather than at the ground: aiming at the
    // terrain is what makes a scripted camera read as a rail, while aiming
    // ahead lets the camera "drive" the landscape the way a real one would.
    sampleTrackPosition(track, Math.min(1, this.shotProgress + shot.lookAhead), this.lookTarget);
    if (this.lookTarget.distanceToSquared(this.position) < 1e-4) {
      this.lookTarget.z += 1;
    }

    camera.position.copy(this.position);
    this.lookMatrix.lookAt(this.position, this.lookTarget, this.up);
    this.orientation.setFromRotationMatrix(this.lookMatrix);

    // Bank into the turn. The curvature is a property of the PATH, so the roll
    // is identical at 30 fps and at 144 fps — a frame-differenced roll would not
    // be, and would jitter on a machine that dropped a frame.
    const curvature = sampleTrackCurvature(track, this.shotProgress);
    const roll = clamp(curvature * shot.rollGain * speedNorm, -shot.maxRollRadians, shot.maxRollRadians);
    this.bankRotation.setFromAxisAngle(this.rollAxis, -roll);
    camera.quaternion.copy(this.orientation).multiply(this.bankRotation);

    const fov = clamp(
      shot.fovBase + shot.fovSpeedBoost * speedNorm,
      Math.min(shot.fovMin, shot.fovMax),
      Math.max(shot.fovMin, shot.fovMax),
    );
    if (Math.abs(camera.fov - fov) > 1e-4) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
    camera.updateMatrixWorld(true);
  }

  /**
   * Keep the showcase group in render space.
   *
   * See the file header: the origin shift moves the camera only, so geometry
   * must be re-based by hand. This is the same conversion the streamed terrain
   * performs, and skipping it is the difference between a landscape and a
   * landscape that slides away on the first re-base.
   *
   * The origin used is the one the RENDER will use, not the one that is current
   * — see `getEffectiveRenderOrigin` on the host interface. Reading the current
   * origin here would leave the group one re-base behind for a single frame
   * every time the band is crossed, which at cruise speed is several times per
   * minute and reads as a hard glitch.
   */
  private applyStageTransform(camera: THREE.PerspectiveCamera): void {
    const landscape = this.landscape;
    if (landscape === null) return;
    const origin = this.host.getEffectiveRenderOrigin(
      camera.position.x,
      camera.position.y,
      camera.position.z,
    );
    if (origin === null) {
      landscape.group.position.set(0, 0, 0);
      return;
    }
    landscape.group.position.set(-origin.x, -origin.y, -origin.z);
  }

  private snapEnvironmentToShot(env: FlythroughEnvironment): void {
    this.workingEnv.sunAzimuth = env.sunAzimuthDegrees;
    this.workingEnv.sunElevation = env.sunElevationDegrees;
    this.workingEnv.sunColor.setHex(env.sunColor);
    this.workingEnv.sunIntensity = env.sunIntensity;
    this.workingEnv.ambientColor.setHex(env.ambientColor);
    this.workingEnv.ambientIntensity = env.ambientIntensity;
    this.workingEnv.fogColor.setHex(env.fogColor);
    this.workingEnv.fogDensity = env.fogDensity;
    this.workingEnv.waterColor.setHex(env.waterColor);
    this.workingEnv.skyTop.setHex(env.skyTop);
    this.workingEnv.skyBottom.setHex(env.skyBottom);
    this.pushEnvironment();
  }

  /**
   * Exponential lerp towards the current shot's environment.
   *
   * Frame-rate independent by construction: `1 - exp(-dt / tau)` rather than a
   * fixed per-frame fraction, so a 144 Hz machine reaches the same light at the
   * same wall-clock moment as a 30 Hz one.
   *
   * The sun AZIMUTH is lerped as a plain number rather than an angle, which is
   * deliberate: these are slow sweeps of at most a few hundred degrees, and
   * wrapping them through 0° would spin the sun the long way round on shots
   * that cross it.
   */
  private lerpEnvironment(delta: number): void {
    const track = this.tracks[this.shotIndex];
    if (track === undefined) return;
    // DAY override: when day mode is on, every shot lights as full daylight
    // regardless of its authored time of day.
    const env = this.dayMode ? DAY : track.shot.env;

    const k = delta > 0 ? 1 - Math.exp(-delta / ENV_TAU_SECONDS) : 1;
    this.targetSunColor.setHex(env.sunColor);
    this.targetAmbientColor.setHex(env.ambientColor);
    this.targetFogColor.setHex(env.fogColor);
    this.targetWaterColor.setHex(env.waterColor);
    this.targetSkyTop.setHex(env.skyTop);
    this.targetSkyBottom.setHex(env.skyBottom);

    this.workingEnv.sunColor.lerp(this.targetSunColor, k);
    this.workingEnv.ambientColor.lerp(this.targetAmbientColor, k);
    this.workingEnv.fogColor.lerp(this.targetFogColor, k);
    this.workingEnv.waterColor.lerp(this.targetWaterColor, k);
    this.workingEnv.skyTop.lerp(this.targetSkyTop, k);
    this.workingEnv.skyBottom.lerp(this.targetSkyBottom, k);
    this.workingEnv.sunIntensity += (env.sunIntensity - this.workingEnv.sunIntensity) * k;
    this.workingEnv.ambientIntensity += (env.ambientIntensity - this.workingEnv.ambientIntensity) * k;
    this.workingEnv.fogDensity += (env.fogDensity - this.workingEnv.fogDensity) * k;
    this.workingEnv.sunAzimuth += (env.sunAzimuthDegrees - this.workingEnv.sunAzimuth) * k;
    this.workingEnv.sunElevation += (env.sunElevationDegrees - this.workingEnv.sunElevation) * k;

    this.pushEnvironment();
  }

  private pushEnvironment(): void {
    const w = this.workingEnv;
    this.appliedEnv.sunAzimuthDegrees = w.sunAzimuth;
    this.appliedEnv.sunElevationDegrees = w.sunElevation;
    this.appliedEnv.sunColor = w.sunColor.getHex();
    this.appliedEnv.sunIntensity = w.sunIntensity;
    this.appliedEnv.ambientColor = w.ambientColor.getHex();
    this.appliedEnv.ambientIntensity = w.ambientIntensity;
    this.appliedEnv.fogColor = w.fogColor.getHex();
    this.appliedEnv.fogDensity = w.fogDensity;
    this.appliedEnv.waterColor = w.waterColor.getHex();
    this.appliedEnv.skyTop = w.skyTop.getHex();
    this.appliedEnv.skyBottom = w.skyBottom.getHex();
    this.host.applyEnvironment(this.appliedEnv);
    this.host.setSkyGradient(w.skyTop.getHex(), w.skyBottom.getHex());
    this.host.setWaterTint(w.waterColor.getHex());
  }

/**
  * Why the GPU readout is empty, said precisely.
  *
  * The distinction that matters is `lostCount`. Zero samples with a non-zero lost
  * count means the timer is working and the driver is dropping every query — the
  * machine is too busy for the GPU timer to be meaningful. Zero samples with a
  * zero lost count means the queries were never polled at all, which is a bug in
  * the timer rather than a property of the hardware. Those look identical on
  * screen and mean opposite things, so they are not allowed to.
  */
private gpuNote(gpu: GpuTimingSnapshot): string {
  if (!gpu.supported) return gpu.reason || 'unavailable';
  if (gpu.lostCount > 0) return `${gpu.lostCount} queries dropped — GPU too busy to time`;
  if (gpu.sampleCount === 0) return 'waiting for first sample';
  return '';
}

/**
 * Name what is actually limiting the frame rate.
 *
 * DECISION BY DUTY CYCLE, NOT BY CEILING — and the ceiling test that used to be
 * here reported the opposite of the truth. It called the frame GPU-bound only
 * when the GPU's implied ceiling sat BELOW the observed frame rate. But a
 * GPU-bound frame lands at `min(refresh, gpuCeiling)`, so its ceiling sits
 * marginally ABOVE what was observed — precisely the case the old test rejected.
 * A measured 38.94 ms of GPU time at 22 fps was reported as "vsync-bound,
 * headroom to spare", which is the one conclusion those two numbers cannot
 * support.
 *
 * So the question is asked in the time domain, and asked as a share of the
 * frame rather than as a frame rate:
 *
 *   GPU 38.94 ms of a 45.5 ms frame  ->  86%  ->  GPU-bound
 *   GPU  4.00 ms of a 16.7 ms frame ->  24%  ->  vsync-bound, GPU mostly idle
 *
 * The threshold is a round 0.6. The zone around it is genuinely ambiguous — a
 * frame that is 55% GPU is not meaningfully "GPU-bound" — and a verdict that
 * flips between readings every few frames is worse than one that says "close".
 */
private diagnose(cpuFrameMs: number, observedFps: number, gpu: GpuTimingSnapshot): string {
  if (!gpu.supported) {
    return 'unmeasured — GPU timing unavailable, fps is all we have';
  }
  if (gpu.gpuMs <= 0) return 'waiting for the first GPU sample';
  if (!(observedFps > 0)) return 'waiting for a frame-rate reading';

  const periodMs = 1000 / observedFps;
  const gpuShare = gpu.gpuMs / periodMs;
  const cpuShare = cpuFrameMs > 0 ? cpuFrameMs / periodMs : 0;

  if (gpuShare > BUSY_SHARE) {
    return `GPU-bound — ${(gpuShare * 100).toFixed(0)}% of the frame is GPU`;
  }
  if (cpuShare > BUSY_SHARE) {
    return `CPU-bound — ${(cpuShare * 100).toFixed(0)}% of the frame is ours`;
  }
  return `vsync-bound — GPU idle ${((1 - gpuShare) * 100).toFixed(0)}% of the frame`;
}

/**
 * Keep the airborne sets in render space and fly the flock.
 *
 * Both the islands and the swarm are grouped with the landscape and re-based by
 * the same origin rule — one call covers them — but they are separate groups so a
 * swarm knob does not have to rebuild a heightfield.
 *
 * The swarm's own cost is measured and kept because it is the one number the
 * frame total cannot break out: at 25 000 birds the per-instance matrix rewrite is
 * several milliseconds of main-thread work, and if that is not reported
 * separately it just shows up as an unexplained rise in `cpu update`.
 */
private updateAirborne(): void {
  const origin = this.host.getEffectiveRenderOrigin(
    this.position.x,
    this.position.y,
    this.position.z,
  );
  const px = origin === null ? 0 : -origin.x;
  const py = origin === null ? 0 : -origin.y;
  const pz = origin === null ? 0 : -origin.z;

  if (this.islands !== null) this.islands.group.position.set(px, py, pz);
  if (this.dwellers !== null && this.dwellers.count > 0) this.dwellers.update(this.elapsedSeconds);
  // After the origin read above, and before the HUD: the streaming stats are read
  // in the same frame the chunks were positioned.
  this.streamed?.update();
  if (this.swarm === null) return;
  this.swarm.group.position.set(px, py, pz);
  this.swarmCostMs = this.swarm.update(this.elapsedSeconds);
}

private updateHud(delta: number, camera: THREE.PerspectiveCamera): void {
    this.hudTimer += delta;
    const track = this.tracks[this.shotIndex];
    if (track === undefined) return;

    this.notes.length = 0;
    if (this.landscape !== null) {
      const config = this.showcaseConfig;
      this.notes.push(
        `field ${(config.sizeMetres / 1000).toFixed(1)} km · ` +
          `${metresPerVertex(config.sizeMetres, config.segments).toFixed(1)} m/vertex · ` +
          `${config.segments}² segments · relief ${config.peakMetres} m`,
      );
      this.notes.push(
        `showcase ${formatTriangles(this.landscape.triangleCount)} tris / ${this.landscape.drawCallCount} draws`,
      );
    }
    if (track.maxClampMetres > 25) {
      this.notes.push(`terrain clamp ${track.maxClampMetres.toFixed(0)} m`);
    }
    const origin = this.host.getRenderOrigin();
    if (origin !== null) {
      const band = this.host.getRenderOriginBandMetres();
      this.notes.push(
        `floating origin rebase ×${this.host.getRenderOriginRebaseCount()}` +
          (band === null ? '' : ` · band ${band.toFixed(0)} m`),
      );
    }
    if (this.stage === 'world') {
      this.notes.push('world stage: shots scaled to stay inside the origin band');
    }
    if (this.activeSweep !== null) {
      // Say so on screen. A frozen camera with no explanation looks like a hang,
      // and a benchmark that silently measures from different viewpoints is worse
      // than one that measures from none.
      this.notes.push(`camera held at ${(this.shotProgress * 100).toFixed(0)}% of the shot — same view for every rung`);
    }
    if (this.streamed !== null) {
      const stats = this.streamed.readStats();
      this.notes.push(
        `streamed: ${stats.resident}/${stats.capacity} sectors resident · ` +
          `${formatTriangles(stats.triangles)} tris · horizon ${(stats.horizonMetres / 1000).toFixed(1)} km · ` +
          `+${stats.attachedThisFrame}/-${stats.detachedThisFrame}`,
      );
    }
    if (this.projectionNote !== '' && this.stage === 'showcase') {
      this.notes.push(this.projectionNote);
    }
    if (this.islands !== null && this.islands.triangleCount > 0) {
      const options = this.islands.options;
      this.notes.push(
        `${options.count} sky islands · ${formatTriangles(this.islands.triangleCount)} tris / ` +
          `${this.islands.drawCallCount} draw · from ${(options.altitudeMin / 1000).toFixed(1)} km`,
      );
      if (this.dwellers !== null && this.dwellers.count > 0) {
        this.notes.push(
          `${this.dwellers.count} dwellers · ${formatTriangles(this.dwellers.triangleCount)} tris · ` +
            `cpu ${this.dwellers.lastCostMs.toFixed(2)} ms`,
        );
      }
    }
    if (this.swarm !== null && this.swarm.count > 0) {
      this.notes.push(
        `${this.swarm.count} birds · ${formatTriangles(this.swarm.triangleCount)} tris / ` +
          `${this.swarm.drawCallCount} draw · cpu ${this.swarmCostMs.toFixed(2)} ms`,
      );
    }

    const stats = this.host.getFrameStats();
    const gpuCounters = this.gpuCounters;
    const gpuTiming = this.host.getGpuTiming();
    // Reused rather than rebuilt: this object is constructed every frame, and a
    // fresh array of six strings at 60 Hz is 360 allocations a second for a list
    // that changes only when the shot list does.
    this.shotTitles.length = 0;
    for (const candidate of this.tracks) this.shotTitles.push(candidate.shot.title);

    const sweepState = this.getSweepState();
    // Computed ONCE and stored, so the HUD and an external reader get the same
    // string. Recomputing it in two places would let them disagree, which is the
    // one thing an observation surface must not do.
    this.lastVerdict = this.diagnose(stats.frameMs, stats.fps, gpuTiming);

    const state: FlythroughOverlayState = {
      shotIndex: this.shotIndex,
      shotCount: this.tracks.length,
      shotTitles: this.shotTitles,
      shotTitle: track.shot.title,
      shotSubtitle: track.shot.subtitle,
      progress: this.shotProgress,
      elapsedSeconds: this.elapsedSeconds,
      paused: this.paused,
      cameraHeld: this.activeSweep !== null,
      looping: this.looping,
      speedMultiplier: this.speedMultiplier,
      speedMetresPerSecond: this.lastSpeedMetresPerSecond,
      fovDegrees: camera.fov,
      stageLabel: this.stage === 'showcase'
        ? 'Showcase · one mesh'
        : this.stage === 'streamed'
          ? 'Streamed · chunked'
          : 'Live World',
      cameraPosition: camera.position,
      triangleCount: gpuCounters.triangles,
      drawCallCount: gpuCounters.drawCalls,
      fps: stats.fps,
      frameMs: stats.frameMs,
      updateMs: stats.updateMs,
      renderMs: stats.renderMs,
      gpuMs: gpuTiming.gpuMs,
      gpuCeilingFps: gpuTiming.impliedFps,
      gpuNote: this.gpuNote(gpuTiming),
      verdict: this.lastVerdict,
      sweep: sweepState.running
        ? {
            progress: sweepState.progress,
            label: sweepState.label,
            rung: sweepState.rung,
            rungs: sweepState.rungs,
          }
        : null,
      notes: this.notes,
      controls: {
        paused: this.paused,
        looping: this.looping,
        speedMultiplier: this.speedMultiplier,
        stageName: this.stage,
        freeCamera: this.freeCamera.isActive(),
        sweepRunning: this.activeSweep !== null,
        dayMode: this.dayMode,
      },
    };
    this.overlay.update(state, this.hudTimer);
    this.hudTimer = 0;
  }
}

function formatTriangles(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(0)}k`;
  return String(value);
}