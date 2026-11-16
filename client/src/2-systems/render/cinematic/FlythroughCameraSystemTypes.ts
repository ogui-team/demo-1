/**
 * FlythroughCameraSystemTypes.ts
 * ╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝╝
 *
 * All interfaces and types formerly defined inline in FlythroughCameraSystem.ts,
 * extracted so the simulation file is not a wall of type declarations. No
 * behaviour changes — every field, docblock and type member is identical.
 */

import * as THREE from 'three';
import type { CameraAuthority } from '@engine/1-kernel/core/CameraState';
import type { ShowcaseLoadConfig } from './ShowcaseLoad';
import type { SkyIslandOptions } from './SkyIslands';
import type { SwarmOptions } from './Swarm';
import type { IslandDwellerOptions } from './IslandDwellers';
import type { FlythroughEnvironment } from './FlythroughShots';
import type { PipelinePreset } from './PipelinePresets';
import type { RenderLook } from '../world/CompositeLooks';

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
  /** The engine's WebGL renderer, for pointer-lock on the free camera. */
  getRenderer(): THREE.WebGLRenderer | null;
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
  getPipelineConfig(): PipelinePreset | null;
  /** Apply pipeline overrides. Returns false when there is no live pipeline. */
  applyPipelineConfig(overrides: PipelinePreset): boolean;
  /** Enable/disable the live PS1 pipeline (plain world render when off). */
  setPipelineEnabled(enabled: boolean): boolean;
  /** Select the live composite look (raw/ps1/crunchy/modern/ps2). */
  setPipelineLook(look: RenderLook): boolean;
  /** The live composite look, or null when there is no live pipeline. */
  getPipelineLook(): RenderLook | null;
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
export interface WorkingEnvironment {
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
export interface MutableEnvironment {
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
