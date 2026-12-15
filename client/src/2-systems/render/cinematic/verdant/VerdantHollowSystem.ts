// File: client/src/2-systems/render/cinematic/verdant/VerdantHollowSystem.ts
//
// THE VERDANT HOLLOW — A GRAPHICAL STRESS TEST
// -------------------------------------------
// A self-contained cinematic tech demo for the main menu. The camera walks a
// closed path through a procedural old-growth forest; the forest is a population
// of instanced leaf cards, ferns, mushrooms, light shafts and fireflies; the HUD
// reports what the frame actually cost.
//
// WHY IT OWNS THE FRAME
// --------------------
// It has to be able to say NO, exactly like the fly-through: the menu must be
// able to open on top of it, a game session must not be able to steal the camera
// mid-walk, and `stop()` has to put back every piece of global state it touched
// — camera, sun, fog, sky, ambient, shadows, camera authority, input context and
// the simulation time scale. A bag of `update()` callbacks cannot promise that.
//
// LAYERING
// --------
// This file is 2-systems and must not import 4-runtime. Every engine capability
// arrives through `FlythroughHost`, the same injected surface the fly-through
// uses: it is a list of capabilities, not a fly-through-specific API, and
// reusing it means the underwater/forest demos cannot drift apart on how a
// camera is restored or how `renderer.info` is accumulated.
//
// THE TIME SCALE TRAP
// -------------------
// The demo freezes gameplay with `setSimulationFrozen(true)` — the engine time
// scale goes to zero. `onUpdate` callbacks are gated behind a non-zero delta, so
// an update registered there would stop running on the first frame. The runtime
// therefore drives `update()` from the RENDER phase, where there is no such
// gate, and takes the delta from the wall clock (see `VerdantHollowRuntime.ts`).

import * as THREE from 'three';
import { getEngineLogger } from '@engine/0-foundation/logging';
import type { FlythroughEnvironment } from '../FlythroughShots';
import type {
  FlythroughEnvironmentSnapshot,
  FlythroughHost,
  GpuTimingSnapshot,
} from '../FlythroughCameraSystemTypes';
import {
  FlythroughSweep,
  type SweepRung,
  type SweepSample,
} from '../FlythroughSweep';

/** A writable view of the sweep sample, reused every frame. */
type MutableSweepSample = { -readonly [K in keyof SweepSample]: SweepSample[K] };
/** A writable view of the overlay state, reused every frame. */
type MutableOverlayState = { -readonly [K in keyof VerdantOverlayState]: VerdantOverlayState[K] };
import { clamp } from '../ShowcaseNoise';
import { FreeCamera } from '../FreeCamera';
import type { PipelinePreset } from '../PipelinePresets';
import type { RenderLook } from '../../world/CompositeLooks';
import {
  createAvatarGroup,
  disposeAvatarGroup,
  normalizeAvatarAppearance,
  type AvatarAppearanceInput,
} from '../../../gameplay/game/AvatarBuilder';
import {
  DEFAULT_VERDANT_LOAD,
  DEFAULT_VERDANT_RUNG_INDEX,
  VERDANT_PALETTE,
  VERDANT_RUNGS,
  clampVerdantLoad,
  describeVerdantRung,
  type VerdantLoadConfig,
} from './VerdantHollowConfig';
import {
  buildVerdantHollowWorld,
  type VerdantWorld,
} from './VerdantHollowWorld';
import {
  VerdantHollowOverlay,
  type VerdantOverlayState,
} from './VerdantHollowOverlay';
import {
  compactVerdantKeymapRows,
  findVerdantKeyCollisions,
} from './VerdantHollowKeymap';

/** The longest delta the demo will integrate, in seconds. */
const MAX_FRAME_SECONDS = 0.1;

/** Walking and running speed, metres per second. */
const WALK_SPEED_METRES_PER_SECOND = 4.2;
const RUN_SPEED_METRES_PER_SECOND = 8.5;
const MIN_SPEED_METRES_PER_SECOND = 1.5;
const MAX_SPEED_METRES_PER_SECOND = 16;

/**
 * The hollow's environment.
 *
 * The same shape as a fly-through shot's environment so the injected host can
 * apply it with the same code path. The sky is a gradient and the fog is dense:
 * the canopy is the ceiling, and the horizon is whatever the fog has not eaten.
 */
const VERDANT_ENVIRONMENT: FlythroughEnvironment = {
  sunAzimuthDegrees: 38,
  sunElevationDegrees: 58,
  sunColor: VERDANT_PALETTE.sun,
  sunIntensity: 2.1,
  ambientColor: VERDANT_PALETTE.ambient,
  ambientIntensity: 0.7,
  fogColor: VERDANT_PALETTE.fog,
  fogDensity: 0.022,
  waterColor: 0x0a2018,
  skyTop: VERDANT_PALETTE.skyTop,
  skyBottom: VERDANT_PALETTE.skyBottom,
};

export interface VerdantHollowSystemOptions {
  readonly overlay?: VerdantHollowOverlay;
  /** The player's saved appearance; the walk uses the real frontier avatar. */
  readonly appearance?: AvatarAppearanceInput;
}

export interface VerdantSweepState {
  readonly running: boolean;
  readonly progress: number;
  readonly label: string;
  readonly rung: number;
  readonly rungs: number;
}

function sameLoad(a: VerdantLoadConfig, b: VerdantLoadConfig): boolean {
  return a.trees === b.trees
    && a.leaves === b.leaves
    && a.ferns === b.ferns
    && a.mushrooms === b.mushrooms
    && a.fireflies === b.fireflies
    && a.shafts === b.shafts
    && a.fallingLeaves === b.fallingLeaves;
}

function loadLabel(load: VerdantLoadConfig): string {
  const match = VERDANT_RUNGS.find((rung) => sameLoad(rung.config, load));
  return match === undefined ? 'Custom' : match.label;
}

function currentRungIndex(load: VerdantLoadConfig): number {
  const index = VERDANT_RUNGS.findIndex((rung) => sameLoad(rung.config, load));
  return index < 0 ? DEFAULT_VERDANT_RUNG_INDEX : index;
}

/**
 * `?verdant=trees,leaves,ferns` — a partial load override.
 *
 * Three counts rather than seven: the three that dominate the frame. The rest
 * stay at the shipped values. A malformed value is ignored rather than clamped
 * to something the user did not ask for, which is the same rule the fly-through
 * applies to `?near=`.
 */
function readLoadFromQuery(): Partial<VerdantLoadConfig> | null {
  if (typeof window === 'undefined' || typeof window.location?.search !== 'string') return null;
  const raw = new URLSearchParams(window.location.search).get('verdant');
  if (raw === null) return null;
  const parts = raw.split(',').map((part) => Number(part.trim()));
  if (parts.length < 3 || parts.some((part) => !Number.isFinite(part) || part < 0)) return null;
  return { trees: parts[0], leaves: parts[1], ferns: parts[2] };
}

function heapMiB(): number {
  const memory = (performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory;
  return typeof memory?.usedJSHeapSize === 'number' ? memory.usedJSHeapSize / (1024 * 1024) : -1;
}

const SWEEP_LADDER: ReadonlyArray<SweepRung<VerdantLoadConfig>> = VERDANT_RUNGS.map((rung) => ({
  label: rung.label,
  config: rung.config,
  shipped: rung.shipped === true,
}));

export class VerdantHollowSystem {
  private readonly host: FlythroughHost;
  private readonly overlay: VerdantHollowOverlay;

  private active = false;
  private paused = false;

  private world: VerdantWorld | null = null;
  private currentLoad: VerdantLoadConfig;

  private pathCurve: THREE.CatmullRomCurve3 | null = null;
  private elapsedSeconds = 0;
  private walkSpeed = WALK_SPEED_METRES_PER_SECOND;
  private runSpeed = RUN_SPEED_METRES_PER_SECOND;

  private restoreCamera: {
    position: THREE.Vector3;
    quaternion: THREE.Quaternion;
    fov: number;
    near: number;
    far: number;
  } | null = null;
  private environmentSnapshot: FlythroughEnvironmentSnapshot | null = null;
  private previousCameraAuthority: ReturnType<FlythroughHost['getCameraAuthority']> | null = null;

  private readonly sweep: FlythroughSweep<VerdantLoadConfig>;
  private loadBeforeSweep: VerdantLoadConfig | null = null;
  private wasSweeping = false;

  private lastVerdict = 'measuring…';
  private gpuCounters = { drawCalls: 0, triangles: 0 };
  private resolutionScale = 1;
  private resolutionTimer = 0;
  private resolutionFrames = 0;
  private resolutionAccum = 0;
  private worstFrameMs = 0;
  private lateFrames = 0;

  /**
   * Preallocated frame data.
   *
   * `syncOverlay` runs every frame. A fresh state object, camera-position
   * object and sweep object per frame is three allocations a frame, which is
   * exactly the GC stutter the source prompt forbids. The overlay only reads
   * this object, so one instance can be rewritten in place forever.
   */
  private readonly overlayState: MutableOverlayState;
  private readonly overlayNotes: string[] = [];
  private readonly overlayCamera = { x: 0, y: 0, z: 0 };
  private readonly overlaySweep = { running: false, progress: 0, label: '', rung: 0, rungs: 0 };
  private readonly sweepSample: MutableSweepSample = {
    triangleCount: 0,
    drawCallCount: 0,
    gpuMs: 0,
    gpuSupported: false,
    gpuReason: '',
    impliedFps: -1,
    observedFps: 0,
    cpuMs: 0,
    heapMB: -1,
  };

  private readonly scratchPosition = new THREE.Vector3();
  private readonly scratchTarget = new THREE.Vector3();

  private freeCamera: FreeCamera | null = null;
  private freeCameraActive = false;
  private firstPerson = false;

  private character: THREE.Group | null = null;
  private readonly characterPosition = new THREE.Vector3();
  private readonly characterTarget = new THREE.Vector3();
  private readonly cameraOffset = new THREE.Vector3();
  private characterYaw = 0;
  private cameraYaw = Math.PI;
  private cameraPitch = 0.18;
  private walkPhase = 0;
  private cameraGroundY = 0;
  private readonly held = { forward: false, back: false, left: false, right: false, sprint: false };

  private readonly appearance: AvatarAppearanceInput;

  private previousToneMapping: THREE.ToneMapping | null = null;
  private previousToneMappingExposure: number | null = null;
  private previousPipeline: PipelinePreset | null = null;
  private previousPipelineLook: RenderLook | null = null;

  private exitHandler: (() => void) | null = null;
  private startHandler: (() => void) | null = null;

  constructor(host: FlythroughHost, options: VerdantHollowSystemOptions = {}) {
    this.host = host;
    this.overlay = options.overlay ?? new VerdantHollowOverlay();
    this.appearance = options.appearance ?? {};
    this.currentLoad = clampVerdantLoad({ ...DEFAULT_VERDANT_LOAD, ...(readLoadFromQuery() ?? {}) });
    this.overlayState = {
      loadLabel: '',
      load: this.currentLoad,
      paused: false,
      freeCamera: false,
      firstPerson: false,
      speedMetresPerSecond: WALK_SPEED_METRES_PER_SECOND,
      cameraPosition: this.overlayCamera,
      fps: 0,
      frameMs: 0,
      updateMs: 0,
      renderMs: 0,
      gpuMs: 0,
      gpuCeilingFps: 0,
      gpuNote: '',
      resolutionScale: 1,
      worstFrameMs: 0,
      lateFrames: 0,
      drawCalls: 0,
      triangles: 0,
      instances: 0,
      verdict: '',
      sweep: null,
      notes: this.overlayNotes,
    };

    this.sweep = new FlythroughSweep<VerdantLoadConfig>(
      {
        applyRung: (config) => {
          this.applyLoad(config);
        },
        sample: () => this.sample(),
      },
      SWEEP_LADDER,
      (config) => describeVerdantRung(config),
    );

    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', this.onKeyDown, true);
      window.addEventListener('keyup', this.onKeyUp, true);
      window.addEventListener('mousemove', this.onMouseMove, true);
    }

    const collisions = findVerdantKeyCollisions();
    for (const collision of collisions) {
      getEngineLogger().warn(
        'Verdant',
        `"${collision.keys}" is bound to "${collision.action}" and to an engine hotkey. ` +
          'Both handlers will fire — pick a different key.',
      );
    }
  }

  // ─── Public control surface ────────────────────────────────────────────

  isActive(): boolean {
    return this.active;
  }

  isPaused(): boolean {
    return this.paused;
  }

  isFreeCameraActive(): boolean {
    return this.freeCameraActive;
  }

  getLoad(): VerdantLoadConfig {
    return { ...this.currentLoad };
  }

  getSweepState(): VerdantSweepState {
    return {
      running: this.sweep.isRunning(),
      progress: this.sweep.progress,
      label: this.sweep.currentLabel,
      rung: this.sweep.currentRung,
      rungs: this.sweep.totalRungs,
    };
  }

  setStartHandler(handler: (() => void) | null): void {
    this.startHandler = handler;
  }

  setExitHandler(handler: (() => void) | null): void {
    this.exitHandler = handler;
  }

  /**
   * Begin the walk.
   *
   * Idempotent: a second call while running is a no-op rather than a second
   * camera owner. Returns false when the engine has no camera or scene yet.
   */
  start(): boolean {
    if (this.active) return true;

    const camera = this.host.getCamera();
    const scene = this.host.getScene();
    if (camera === null || scene === null) {
      getEngineLogger().warn('Verdant', 'No camera or scene — the runtime is not booted far enough.');
      return false;
    }

    // First: the menu hides itself and releases the camera, so the transform
    // captured next is the one the player will get back.
    this.startHandler?.();
    this.captureRestoreCamera();
    this.environmentSnapshot = this.host.captureEnvironment();

    // The live pipeline is the PS1 look: a reduced internal resolution, colour
    // quantisation, dithering and grain. It is the single biggest reason a
    // full-resolution reference and an in-engine scene do not look like the same
    // renderer. The demo takes the pipeline to full resolution, turns the PS1
    // quantiser off, and keeps only a vignette for framing; the previous config
    // is restored on stop.
    this.previousPipeline = this.host.getPipelineConfig();
    this.host.applyPipelineConfig({
      enableResolutionScaling: true,
      internalResolutionScale: 1,
      enableColorQuantization: false,
      enableDithering: false,
      enableDepthFog: false,
      enableFilmGrain: false,
      enableVignette: true,
      vignetteIntensity: 0.32,
    });

    // The path first: the tree plan is handed the walking line so no trunk is
    // placed where the camera will be. `buildPath` needs only the curve, not the
    // terrain, so this order costs nothing.
    this.buildPath();
    const clearings = this.pathClearings();
    const world = buildVerdantHollowWorld({ load: this.currentLoad, clearings });
    this.world = world;
    scene.add(world.group);

    this.previousCameraAuthority = this.host.getCameraAuthority();
    this.host.setCameraAuthority('menu');
    this.host.pushInputContext();
    this.host.setSimulationFrozen(true);
    this.host.setShadowsEnabled(false);
    this.host.applyEnvironment(VERDANT_ENVIRONMENT);
    // No `setSkyGradient` call: the hollow owns a real sky dome (see the world),
    // because a screen-space gradient reads as a flat wash when the camera is
    // looking up into the canopy, which is the whole shot.

    this.paused = false;
    this.elapsedSeconds = 0;
    this.walkSpeed = WALK_SPEED_METRES_PER_SECOND;
    this.runSpeed = RUN_SPEED_METRES_PER_SECOND;

    this.spawnCharacter(world);
    const renderer = this.host.getRenderer();
    if (renderer !== null) {
      // Direct render path: the engine's live pipeline draws the world, and the
      // demo only owns the camera, fog and look. ACES is the renderer's tone
      // mapping; ps2 is the live composite (full resolution, no quantiser).
      this.previousToneMapping = renderer.toneMapping;
      this.previousToneMappingExposure = renderer.toneMappingExposure;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.15;
      this.previousPipelineLook = this.host.getPipelineLook();
      this.host.setPipelineLook('ps2');
    }
    this.freeCamera = new FreeCamera(renderer?.domElement ?? null);
    this.freeCamera.setGroundHeight((x, z) => this.world?.heightAt(x, z) ?? 0);
    this.freeCameraActive = false;
    this.firstPerson = false;
    this.held.forward = false;
    this.held.back = false;
    this.held.left = false;
    this.held.right = false;
    this.held.sprint = false;
    this.updateCharacterCamera(camera);
    this.requestPointerLock(renderer);
    if (renderer !== null) renderer.domElement.addEventListener('click', this.onCanvasClick);
    world.update(0, 0, camera);
    world.applyRenderOrigin(this.host.getEffectiveRenderOrigin(camera.position.x, camera.position.y, camera.position.z));

    this.active = true;
    this.overlay.mount();
    this.syncOverlay(0);

    const keys = compactVerdantKeymapRows().map((row) => row.keys).join(' · ');
    getEngineLogger().info(
      'Verdant',
      `Walking "${loadLabel(this.currentLoad)}" · ${world.stats().instances.toLocaleString()} instances · ` +
        `${keys} · ESC or F10 to leave`,
    );
    return true;
  }

  /** End the walk and hand every overridden piece of global state back. */
  stop(): void {
    if (!this.active) return;
    this.active = false;

    if (this.freeCamera !== null) {
      this.freeCamera.dispose();
      this.freeCamera = null;
    }
    this.freeCameraActive = false;
    this.firstPerson = false;

    const renderer = this.host.getRenderer();
    if (this.previousPipelineLook !== null) {
      this.host.setPipelineLook(this.previousPipelineLook);
      this.previousPipelineLook = null;
    }
    if (renderer !== null) {
      renderer.domElement.removeEventListener('click', this.onCanvasClick);
    }
    if (typeof document !== 'undefined' && document.pointerLockElement !== null && typeof document.exitPointerLock === 'function') {
      document.exitPointerLock();
    }

    if (this.character !== null) {
      this.character.removeFromParent();
      disposeAvatarGroup(this.character);
      this.character = null;
    }

    if (this.sweep.isRunning()) this.sweep.cancel();
    this.loadBeforeSweep = null;
    this.wasSweeping = false;

    this.restoreCameraTransform();

    const world = this.world;
    this.world = null;
    if (world !== null) {
      world.group.removeFromParent();
      world.dispose();
    }
    this.pathCurve = null;

    if (this.environmentSnapshot !== null) {
      this.host.restoreEnvironment(this.environmentSnapshot);
      this.environmentSnapshot = null;
    }
    if (this.previousPipeline !== null) {
      this.host.applyPipelineConfig(this.previousPipeline);
      this.previousPipeline = null;
    }
    if (this.previousCameraAuthority !== null) {
      this.host.setCameraAuthority(this.previousCameraAuthority);
      this.previousCameraAuthority = null;
    }
    this.host.popInputContext();
    this.host.setSimulationFrozen(false);
    this.host.endGpuCapture();

    if (renderer !== null && this.previousToneMapping !== null) {
      renderer.toneMapping = this.previousToneMapping;
      renderer.toneMappingExposure = this.previousToneMappingExposure ?? 1;
      this.previousToneMapping = null;
      this.previousToneMappingExposure = null;
    }

    this.overlay.dispose();
    getEngineLogger().info('Verdant', 'Left the hollow — camera, lighting and fog restored.');
    this.exitHandler?.();
  }

  togglePause(): boolean {
    this.paused = !this.paused;
    return this.paused;
  }

  /**
   * Toggle the free camera.
   *
   * The free camera is the source prompt's control scheme: WASD, mouse look
   * under pointer lock, Q/E down/up, Shift to accelerate. It is the same
   * `FreeCamera` the fly-through uses, so there is one implementation of the
   * pointer-lock lifecycle and the yaw/pitch clamp.
   *
   * On the way out, the scripted walk resumes from the nearest point on its
   * path rather than from where it was paused — otherwise the camera jumps
   * across the forest when the player hands control back.
   */
  toggleFreeCamera(): boolean {
    if (this.freeCamera === null) return false;
    const camera = this.host.getCamera();
    if (camera === null) return false;
    if (this.freeCameraActive) {
      this.freeCamera.exit();
      this.freeCameraActive = false;
    } else {
      this.freeCamera.enter(camera);
      this.freeCameraActive = this.freeCamera.isActive();
    }
    if (this.character !== null) this.character.visible = !this.firstPerson;
    return this.freeCameraActive;
  }

  nudgeSpeed(factor: number): void {
    this.walkSpeed = clamp(this.walkSpeed * factor, MIN_SPEED_METRES_PER_SECOND, MAX_SPEED_METRES_PER_SECOND);
    this.runSpeed = clamp(this.runSpeed * factor, MIN_SPEED_METRES_PER_SECOND, MAX_SPEED_METRES_PER_SECOND);
  }

  /** Apply a partial load and rebuild the population. Returns the applied load. */
  applyLoad(config: Partial<VerdantLoadConfig>): VerdantLoadConfig {
    const next = clampVerdantLoad(config);
    this.currentLoad = this.world === null ? next : this.world.setLoad(next);
    return this.currentLoad;
  }

  /** Step the population ladder up (direction > 0) or down. */
  stepLoad(direction: number): void {
    const index = currentRungIndex(this.currentLoad);
    const next = clamp(index + (direction >= 0 ? 1 : -1), 0, VERDANT_RUNGS.length - 1);
    this.applyLoad(VERDANT_RUNGS[next].config);
  }

  resetLoad(): void {
    this.applyLoad(VERDANT_RUNGS[DEFAULT_VERDANT_RUNG_INDEX].config);
  }

  /** Start or stop the GPU benchmark ladder. */
  toggleBenchmark(): void {
    if (this.sweep.isRunning()) {
      this.sweep.cancel();
      return;
    }
    this.loadBeforeSweep = { ...this.currentLoad };
    this.sweep.start();
    // Set here, not only at the end of `update()`: the ladder can be cancelled
    // before the next frame, and the restore that gives the player their forest
    // back is driven by this flag's rising edge.
    this.wasSweeping = true;
  }

  /**
   * Per-frame tick.
   *
   * Driven from the render phase by the runtime, with a wall-clock delta, because
   * freezing the simulation would stop an update-phase callback dead.
   */
  update(deltaSeconds: number): void {
    if (!this.active) return;
    const world = this.world;
    const camera = this.host.getCamera();
    if (world === null || camera === null) return;

    // Read BEFORE resetting: `info` still holds the previous frame's totals.
    this.gpuCounters = this.host.getGpuCounters();
    this.host.beginGpuCapture();

    const delta = clamp(Number.isFinite(deltaSeconds) ? deltaSeconds : 0, 0, MAX_FRAME_SECONDS);
    const stats = this.host.getFrameStats();
    const gpu = this.host.getGpuTiming();
    this.worstFrameMs = Math.max(this.worstFrameMs, stats.frameMs);
    if (stats.frameMs > 16.7) this.lateFrames += 1;

    // Dynamic resolution, ported from the reference's frame loop: measure the
    // GPU (or the frame when no timer exists), and move the pipeline's internal
    // render resolution toward the 9.8–13.6 ms band once a second. The scene,
    // the HUD and the simulation keep their coordinates; only the render target
    // changes.
    if (delta > 0) {
      const sampleMs = gpu.gpuMs > 0 ? gpu.gpuMs : (stats.fps > 0 && stats.fps < 55 ? stats.frameMs : 0);
      if (sampleMs > 0) {
        this.resolutionTimer += delta;
        this.resolutionFrames += 1;
        this.resolutionAccum += sampleMs;
      }
      if (this.resolutionTimer >= 1 && this.resolutionFrames > 0) {
        const average = this.resolutionAccum / this.resolutionFrames;
        let next = this.resolutionScale;
        if (average > 13.6) next *= 0.9;
        else if (average < 9.8) next *= 1.05;
        next = clamp(next, 0.65, 1);
        if (Math.abs(next - this.resolutionScale) > 0.01) {
          this.resolutionScale = next;
          this.host.applyPipelineConfig({
            enableResolutionScaling: true,
            internalResolutionScale: next,
          });
        }
        this.resolutionTimer = 0;
        this.resolutionFrames = 0;
        this.resolutionAccum = 0;
        this.worstFrameMs = 0;
        this.lateFrames = 0;
      }
    }
    const sweeping = this.sweep.isRunning();
    if (delta > 0 && !this.paused) {
      this.elapsedSeconds += delta;
    }

    if (this.wasSweeping && !sweeping && this.loadBeforeSweep !== null) {
      // The ladder ended (or was cancelled): give the player their forest back
      // instead of leaving them on the heaviest rung.
      this.applyLoad(this.loadBeforeSweep);
      this.loadBeforeSweep = null;
    }
    this.wasSweeping = sweeping;

    if (this.freeCameraActive && this.freeCamera !== null) {
      this.freeCamera.update(delta, camera);
    } else {
      this.updateCharacter(delta, camera, sweeping);
    }
    world.update(this.elapsedSeconds, this.paused ? 0 : delta, camera);
    const origin = this.host.getEffectiveRenderOrigin(camera.position.x, camera.position.y, camera.position.z);
    world.applyRenderOrigin(origin);

    this.sweep.update();
    this.syncOverlay(delta);
    this.host.syncCameraToState();
  }

  dispose(): void {
    this.exitHandler = null;
    this.startHandler = null;
    this.stop();
    if (typeof window !== 'undefined') {
      // All three constructor-registered capture handlers come off, not just
      // keydown: the leaked keyup/mousemove closures pinned this instance (and
      // its whole world) on `window` for the page's lifetime, so every
      // cinematic session left a ghost behind.
      window.removeEventListener('keydown', this.onKeyDown, true);
      window.removeEventListener('keyup', this.onKeyUp, true);
      window.removeEventListener('mousemove', this.onMouseMove, true);
    }
    this.overlay.dispose();
  }

  // ─── Internals ─────────────────────────────────────────────────────────

  private pathClearings(): Array<{ x: number; z: number; radius: number }> {
    const curve = this.pathCurve;
    if (curve === null) return [];
    const clearings: Array<{ x: number; z: number; radius: number }> = [];
    const samples = 240;
    for (let i = 0; i < samples; i += 1) {
      const point = curve.getPointAt(i / samples);
      clearings.push({ x: point.x, z: point.z, radius: 4.5 });
    }
    return clearings;
  }

  private buildPath(): void {
    const points: THREE.Vector3[] = [];
    const count = 12;
    for (let i = 0; i < count; i += 1) {
      const angle = (i / count) * Math.PI * 2;
      const radius = 58 + Math.sin(angle * 2.1 + 0.7) * 30 + Math.cos(angle * 3.3 + 1.2) * 13;
      points.push(new THREE.Vector3(Math.cos(angle) * radius, 0, Math.sin(angle) * radius));
    }
    this.pathCurve = new THREE.CatmullRomCurve3(points, true, 'catmullrom', 0.5);
  }

  private captureRestoreCamera(): void {
    const camera = this.host.getCamera();
    if (camera === null) {
      this.restoreCamera = null;
      return;
    }
    this.restoreCamera = {
      position: camera.position.clone(),
      quaternion: camera.quaternion.clone(),
      fov: camera.fov,
      near: camera.near,
      far: camera.far,
    };
    camera.near = 0.08;
    camera.far = 280;
    camera.fov = 58;
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);
  }

  private restoreCameraTransform(): void {
    const camera = this.host.getCamera();
    const restore = this.restoreCamera;
    if (camera !== null && restore !== null) {
      camera.position.copy(restore.position);
      camera.quaternion.copy(restore.quaternion);
      camera.fov = restore.fov;
      camera.near = restore.near;
      camera.far = restore.far;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld(true);
    }
    this.restoreCamera = null;
    // The camera moved outside the adapter; re-base it so the next unrelated
    // write does not snap the camera back to where the player stood.
    this.host.syncCameraToState();
  }

  private spawnCharacter(world: VerdantWorld): void {
    const appearance = normalizeAvatarAppearance(this.appearance);
    const character = createAvatarGroup(appearance, { includeHitbox: false });
    character.name = 'verdant-character';
    this.character = character;
    // The character is part of the level group, not a sibling of it. The level
    // group is what the floating origin re-bases; a sibling would stay in world
    // space while the ground moved, which is exactly the "ground shifts" tell.
    world.group.add(character);

    // Spawn on the approach to the heart tree, facing it. A benchmark that opens
    // on a random patch of forest is a benchmark whose first screenshot is not
    // the scene it was built to show.
    const spawnX = 26;
    const spawnZ = 8;
    this.characterPosition.set(spawnX, world.heightAt(spawnX, spawnZ), spawnZ);
    this.cameraGroundY = this.characterPosition.y;
    this.characterYaw = Math.atan2(-spawnX, -spawnZ);
    this.cameraYaw = this.characterYaw + Math.PI;
    this.cameraPitch = 0.16;
    this.walkPhase = 0;
    character.position.copy(this.characterPosition);
    character.rotation.y = this.characterYaw;
    character.visible = true;
  }

  private updateCharacter(delta: number, camera: THREE.PerspectiveCamera, sweeping: boolean): void {
    const world = this.world;
    const character = this.character;
    if (world === null || character === null) return;

    if (!sweeping && !this.paused) {
      const inputX = (this.held.right ? 1 : 0) - (this.held.left ? 1 : 0);
      const inputZ = (this.held.forward ? 1 : 0) - (this.held.back ? 1 : 0);
      if (inputX !== 0 || inputZ !== 0) {
        const length = Math.hypot(inputX, inputZ);
        const x = inputX / length;
        const z = inputZ / length;
        // Camera-relative, on the ground plane. The camera sits at
        // `cameraYaw` around the character, so "forward" is from the camera
        // toward the character.
        const forwardX = -Math.sin(this.cameraYaw);
        const forwardZ = -Math.cos(this.cameraYaw);
        const rightX = Math.cos(this.cameraYaw);
        const rightZ = -Math.sin(this.cameraYaw);
        const moveX = forwardX * z + rightX * x;
        const moveZ = forwardZ * z + rightZ * x;
        const speed = this.held.sprint ? this.runSpeed : this.walkSpeed;
        this.characterPosition.x += moveX * speed * delta;
        this.characterPosition.z += moveZ * speed * delta;

        const radius = Math.hypot(this.characterPosition.x, this.characterPosition.z);
        if (radius > 120) {
          this.characterPosition.x = (this.characterPosition.x / radius) * 120;
          this.characterPosition.z = (this.characterPosition.z / radius) * 120;
        }
        this.characterPosition.y = world.heightAt(this.characterPosition.x, this.characterPosition.z);
        this.characterYaw = Math.atan2(moveX, moveZ);
        this.walkPhase += delta * speed * 2.2;
      }
    }

    world.collide(this.characterPosition, 0.45);
    // The camera's ground height is a low-pass of the character's analytic
    // height. The character stays exactly on the terrain; the camera does not
    // inherit the terrain function's per-vertex jitter, which is what read as
    // "the ground shifts" while walking.
    if (!this.paused) {
      this.cameraGroundY += (this.characterPosition.y - this.cameraGroundY) * (1 - Math.exp(-delta * 10));
    }
    character.position.set(this.characterPosition.x, this.characterPosition.y, this.characterPosition.z);
    character.rotation.y = this.characterYaw;

    this.updateCharacterCamera(camera);
  }

  private updateCharacterCamera(camera: THREE.PerspectiveCamera): void {
    const world = this.world;
    if (world === null) return;
    this.characterTarget.set(this.characterPosition.x, this.cameraGroundY + 1.35, this.characterPosition.z);

    if (this.firstPerson) {
      camera.position.set(this.characterPosition.x, this.cameraGroundY + 1.65, this.characterPosition.z);
      camera.rotation.order = 'YXZ';
      camera.rotation.set(this.cameraPitch, this.cameraYaw, 0);
      if (this.character !== null) this.character.visible = false;
    } else {
      const distance = 3.9;
      const cp = Math.cos(this.cameraPitch);
      const rightX = Math.cos(this.cameraYaw);
      const rightZ = -Math.sin(this.cameraYaw);
      this.cameraOffset.set(
        Math.sin(this.cameraYaw) * cp + rightX * 0.14,
        Math.sin(this.cameraPitch),
        Math.cos(this.cameraYaw) * cp + rightZ * 0.14,
      ).multiplyScalar(distance);
      camera.position.copy(this.characterTarget).add(this.cameraOffset);
      const floor = world.heightAt(camera.position.x, camera.position.z) + 0.4;
      if (camera.position.y < floor) camera.position.y = floor;
      camera.up.set(0, 1, 0);
      camera.lookAt(this.characterTarget);
      if (this.character !== null) this.character.visible = true;
    }
    camera.updateMatrixWorld();
  }

  private requestPointerLock(renderer: THREE.WebGLRenderer | null): void {
    const element = renderer?.domElement;
    if (element === undefined || element === null || typeof element.requestPointerLock !== 'function') return;
    const request = element.requestPointerLock as unknown as (options?: { unadjustedMovement?: boolean }) => Promise<void> | void;
    try {
      // Raw mouse input where the browser supports it (no OS acceleration), then
      // the plain lock. Same fallback chain as the reference.
      const result = request.call(element, { unadjustedMovement: true });
      if (result !== null && typeof (result as Promise<void>).catch === 'function') {
        (result as Promise<void>).catch(() => {
          try {
            request.call(element);
          } catch {
            // Pointer lock is optional; the walk works on the keyboard.
          }
        });
      }
    } catch {
      try {
        request.call(element);
      } catch {
        // Optional capability; the walk does not depend on it.
      }
    }
  }

  private readonly onCanvasClick = (): void => {
    if (!this.active || this.freeCameraActive) return;
    if (typeof document === 'undefined' || document.pointerLockElement !== null) return;
    this.requestPointerLock(this.host.getRenderer());
  };

  private readonly onMouseMove = (event: MouseEvent): void => {
    if (!this.active || this.freeCameraActive) return;
    if (typeof document === 'undefined' || document.pointerLockElement === null) return;
    this.cameraYaw -= event.movementX * 0.0025;
    this.cameraPitch = clamp(this.cameraPitch - event.movementY * 0.0025, -0.9, 0.9);
  };

  private sample(): SweepSample {
    const stats = this.host.getFrameStats();
    const gpu = this.host.getGpuTiming();
    const worldStats = this.world?.stats();
    const sample = this.sweepSample;
    sample.triangleCount = worldStats?.triangles ?? 0;
    sample.drawCallCount = worldStats?.drawCalls ?? this.gpuCounters.drawCalls;
    sample.gpuMs = gpu.gpuMs;
    sample.gpuSupported = gpu.supported;
    sample.gpuReason = gpu.reason;
    sample.impliedFps = gpu.impliedFps;
    sample.observedFps = stats.fps;
    sample.cpuMs = stats.frameMs;
    sample.heapMB = heapMiB();
    return sample;
  }

  private verdict(stats: { fps: number; frameMs: number }, gpu: GpuTimingSnapshot): string {
    if (gpu.gpuMs > 0) {
      if (gpu.gpuMs > stats.frameMs * 1.15 && gpu.gpuMs > 4) return 'GPU-bound';
      if (stats.frameMs > 11) return 'CPU-bound';
      if (stats.fps > 55) return 'vsync / headroom';
      return 'mixed';
    }
    if (stats.frameMs > 11) return 'CPU-bound (no GPU timer)';
    return 'vsync / headroom (no GPU timer)';
  }

  private syncOverlay(delta: number): void {
    const stats = this.host.getFrameStats();
    const gpu = this.host.getGpuTiming();
    const worldStats = this.world?.stats();
    const camera = this.host.getCamera();
    this.lastVerdict = this.verdict(stats, gpu);

    const state = this.overlayState;
    state.loadLabel = loadLabel(this.currentLoad);
    state.load = this.currentLoad;
    state.paused = this.paused;
    state.freeCamera = this.freeCameraActive;
    state.firstPerson = this.firstPerson;
    state.speedMetresPerSecond = this.held.sprint ? this.runSpeed : this.walkSpeed;
    state.cameraPosition.x = camera?.position.x ?? 0;
    state.cameraPosition.y = camera?.position.y ?? 0;
    state.cameraPosition.z = camera?.position.z ?? 0;
    state.fps = stats.fps;
    state.frameMs = stats.frameMs;
    state.updateMs = stats.updateMs;
    state.renderMs = stats.renderMs;
    state.gpuMs = gpu.gpuMs;
    state.gpuCeilingFps = gpu.impliedFps;
    state.gpuNote = gpu.supported ? '' : gpu.reason;
    state.resolutionScale = this.resolutionScale;
    state.worstFrameMs = this.worstFrameMs;
    state.lateFrames = this.lateFrames;
    state.drawCalls = worldStats?.drawCalls ?? this.gpuCounters.drawCalls;
    state.triangles = worldStats?.triangles ?? 0;
    state.instances = worldStats?.instances ?? 0;
    state.verdict = this.lastVerdict;

    const sweeping = this.sweep.isRunning();
    if (sweeping || this.sweep.getResults().length > 0) {
      const sweep = this.overlaySweep;
      sweep.running = sweeping;
      sweep.progress = this.sweep.progress;
      sweep.label = this.sweep.currentLabel;
      sweep.rung = this.sweep.currentRung;
      sweep.rungs = this.sweep.totalRungs;
      state.sweep = sweep;
    } else {
      state.sweep = null;
    }

    this.overlay.update(state, delta);
  }

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented) return;
    const target = event.target as unknown;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;

    if (this.active) {
      switch (event.code) {
        case 'KeyW': this.held.forward = true; event.preventDefault(); return;
        case 'KeyS': this.held.back = true; event.preventDefault(); return;
        case 'KeyA': this.held.left = true; event.preventDefault(); return;
        case 'KeyD': this.held.right = true; event.preventDefault(); return;
        case 'ShiftLeft':
        case 'ShiftRight': this.held.sprint = true; return;
        default: break;
      }
    }

    if (!this.active) {
      if (event.key !== 'F10' || event.repeat) return;
      if (!this.host.isHotkeyAllowed()) {
        getEngineLogger().warn('Verdant', 'F10 is only available outside a live game session — use the main menu entry.');
        return;
      }
      event.preventDefault();
      this.start();
      return;
    }

    switch (event.key) {
      case 'F10':
      case 'Escape':
        event.preventDefault();
        this.stop();
        break;
      case ' ':
      case 'Spacebar':
        event.preventDefault();
        this.togglePause();
        break;
      case '[':
      case '{':
        event.preventDefault();
        this.stepLoad(-1);
        break;
      case ']':
      case '}':
        event.preventDefault();
        this.stepLoad(1);
        break;
      case '0':
        event.preventDefault();
        this.resetLoad();
        break;
      case 'c':
      case 'C':
        event.preventDefault();
        this.firstPerson = !this.firstPerson;
        if (this.character !== null) this.character.visible = !this.firstPerson;
        break;
      case 'v':
      case 'V':
        event.preventDefault();
        this.toggleFreeCamera();
        break;
      case 'b':
      case 'B':
        event.preventDefault();
        this.toggleBenchmark();
        break;
      case 'h':
      case 'H':
        this.overlay.toggleHud();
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
      default:
        // Swallow the rest. Not to catch cases — the simulation is frozen — but
        // so browser quick-find and a stray `/` cannot reach the page behind.
        event.preventDefault();
        break;
    }
  };

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    switch (event.code) {
      case 'KeyW': this.held.forward = false; break;
      case 'KeyS': this.held.back = false; break;
      case 'KeyA': this.held.left = false; break;
      case 'KeyD': this.held.right = false; break;
      case 'ShiftLeft':
      case 'ShiftRight': this.held.sprint = false; break;
      default: break;
    }
  };
}

export { VERDANT_ENVIRONMENT };