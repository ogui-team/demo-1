// File: client/src/4-runtime/runtime/flythrough/FlythroughCameraRuntime.ts
//
// THE 4-RUNTIME SIDE OF THE FLY-THROUGH
// -------------------------------------
// `FlythroughCameraSystem` (2-systems) needs a camera, a scene, frame stats, GPU
// counters, the render origin, ground height, and write access to the sun, fog,
// ambient light, shadows, sky and camera authority. None of that is reachable
// from 2-systems without importing 4-runtime, which inverts the layering.
//
// So this file fulfils `FlythroughHost` from the Engine facade and hands the
// system a per-frame tick on the engine's own update phase.
//
// WHY THE UPDATE HOOK LIVES HERE
// ------------------------------
// The camera has to be final BEFORE the render that consumes it. A private
// `requestAnimationFrame` would race the engine loop's own rAF: two callbacks on
// the same frame in registration order, so the camera would sometimes be a frame
// behind and the demo would judder. `onEngineUpdate` runs inside the engine's
// tick, immediately before the render callbacks.
//
// WHY THE SKY IS A BACKGROUND TEXTURE
// ----------------------------------
// A gradient sky as `scene.background` is a screen-space quad — no geometry, no
// depth interaction with the landscape, and no far-plane problem. The obvious
// alternative (a large inverted sphere around the camera) has to be re-centred on
// the camera every frame to avoid parallax AND kept inside the 5 km far plane,
// which is the kind of constraint that produces "why is there a hole in the sky".
//
// The texture is painted in place and never reallocated: the per-frame cost is a
// single gradient fill on an 8x256 canvas plus one small upload.

import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
// From `GameLoop` directly, NOT through the `Engine` facade. `Engine.ts` re-exports
// `EngineRuntimeApi` only, and the loop primitives live in `GameLoop`:
// `getDeltaTime`, the time scale and `onRender` are all absent from that surface.
//
// Worth noting the asymmetry that caused this: `onEngineUpdate` DOES re-export,
// because `EngineRuntimeApi` wraps it. So `onEngineUpdate` works from the facade
// and `onRender` does not, and the two are otherwise identical in intent. Reaching
// past the facade is correct here because these are loop primitives with no engine
// state of their own.
import {
  getEngineTimeScale,
  onRender,
  setEngineTimeScale,
} from '@engine/4-runtime/runtime/foundation/GameLoop';
import { setContext } from '@engine/1-kernel/core/public-api';
import {
  getCameraAuthority,
  getCameraStateAdapter,
  setCameraAuthority,
  type CameraAuthority,
} from '@engine/2-systems/camera/CameraStateAdapter';
import {
  getAmbientLight,
  getDirectionalLight,
  getSunAngles,
  setAmbientIntensity,
  setDirectionalColor,
  setDirectionalIntensity,
  setSunAngles,
} from '@engine/2-systems/render/Lights';
import { getFogConfig, setFogColor, setFogDensity } from '@engine/2-systems/render/Fog';
import { isViewModelLayerOccupied } from '@engine/2-systems/render/ViewModelLayer';
import {
  applyActivePipelineOverrides,
  getActivePipelineConfig,
  setActivePipelineEnabled,
  applyActivePipelineLook,
  getActiveRenderLook,
  type PS1PipelineConfig,
} from '@engine/2-systems/render/PS1RenderingPipeline';
import { getGpuTimerReading } from '@engine/2-systems/render/GpuTimer';
import type { RenderLook } from '@engine/2-systems/render/world/CompositeLooks';
import { OriginRebaseSystem } from '@engine/2-systems/render/world/OriginRebaseSystem';
import { TerrainHeightProvider } from '@engine/0-foundation/foundation/TerrainHeightProvider';
import { getFrontEndCameraMode } from '@engine/4-runtime/runtime/camera/FrontEndCameraStage';
import { publishFlythroughProbe, unpublishFlythroughProbe } from './FlythroughProbe';
import {
  FlythroughCameraSystem,
  type FlythroughEnvironment,
  type FlythroughEnvironmentSnapshot,
  type FlythroughFrameStats,
  type FlythroughGpuCounters,
  type FlythroughHost,
  type FlythroughRenderOrigin,
  type GpuTimingSnapshot,
} from '@engine/2-systems/render/cinematic';

/** Edge height of the painted gradient. 8 px wide: it is stretched, not tiled. */
const SKY_TEXTURE_WIDTH = 8;
const SKY_TEXTURE_HEIGHT = 256;

/** Writable views of the host's per-frame reads. */
type MutableFrameStats = { -readonly [K in keyof FlythroughFrameStats]: FlythroughFrameStats[K] };
type MutableGpuCounters = { -readonly [K in keyof FlythroughGpuCounters]: FlythroughGpuCounters[K] };
type MutableGpuTiming = { -readonly [K in keyof GpuTimingSnapshot]: GpuTimingSnapshot[K] };

/**
 * Simulation state captured when the fly-through froze it.
 *
 * Module-level rather than a field because the freeze is process-wide by nature:
 * `Engine.setEngineTimeScale` is a single global, and two fly-through instances
 * restoring over each other would leave the game paused for reasons nobody could
 * reconstruct. The guard makes a second freeze a no-op and a spurious restore
 * harmless.
 */
let scaleBeforeFreeze = 1;
let frozenByFlythrough = false;

/** Wall clock, for the render-phase tick. */
function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * A gradient backdrop owned by this module.
 *
 * One canvas, one texture, for the lifetime of the page. `paint()` is the only
 * thing the fly-through calls, and it is a full-canvas gradient fill — no
 * allocation, no geometry, no texture churn.
 */
interface SkyBackdrop {
  readonly texture: THREE.CanvasTexture;
  paint(topColor: number, bottomColor: number): void;
}

function createSkyBackdrop(): SkyBackdrop | null {
  if (typeof document === 'undefined') return null;

  const canvas = document.createElement('canvas');
  canvas.width = SKY_TEXTURE_WIDTH;
  canvas.height = SKY_TEXTURE_HEIGHT;
  const context = canvas.getContext('2d');
  if (context === null) return null;

  const texture = new THREE.CanvasTexture(canvas);
  // Assigned through a structural view rather than `THREE.SRGBColorSpace` so
  // this file keeps working against a three build whose colour-management
  // constants are named differently — the canvas holds sRGB bytes and without
  // this the gradient renders washed out.
  const colourSpaceAware = texture as unknown as { colorSpace?: string };
  if ('colorSpace' in colourSpaceAware) {
    colourSpaceAware.colorSpace = 'srgb';
  }

  const top = new THREE.Color();
  const bottom = new THREE.Color();

  return {
    texture,
    paint: (topColor: number, bottomColor: number): void => {
      top.setHex(topColor);
      bottom.setHex(bottomColor);
      const gradient = context.createLinearGradient(0, 0, 0, canvas.height);
      gradient.addColorStop(0, `#${top.getHexString()}`);
      gradient.addColorStop(1, `#${bottom.getHexString()}`);
      context.fillStyle = gradient;
      context.fillRect(0, 0, canvas.width, canvas.height);
      texture.needsUpdate = true;
    },
  };
}

/**
 * Count the lights in a scene that actually cast shadows.
 *
 * Exported for tests because the invariant below is only meaningful against a
 * real scene graph, and a synthetic one is the honest way to prove it.
 */
export function countSceneShadowCasters(scene: THREE.Scene | null): number {
  if (scene === null) return 0;
  let casters = 0;
  scene.traverse((object) => {
    const light = object as THREE.Light;
    if (light.isLight && light.castShadow === true) casters += 1;
  });
  return casters;
}

/**
 * Whether the sun's shadows must be re-armed after a restore.
 *
 * WHY THIS EXISTS
 * ---------------
 * `restoreEnvironment` writes `castShadow` back from the snapshot, and that is
 * correct in intent: a world that genuinely had shadows off must not get them
 * forced on. But the snapshot can capture `false` for a sun that the engine
 * built with `castShadow = true` (`Lights.ts`), because something in the start
 * path may have switched it off before the capture. The restore then does its
 * job perfectly and the engine is left with **no shadow caster at all** — which
 * is exactly what a fly-through run did: measured before/during/after on one
 * page, the caster count went 1 → 0 → 0 and never came back.
 *
 * So the rule is deliberately narrow. It fires only when the fly-through is
 * *responsible* for the loss — there was a caster at snapshot time and there is
 * none now. A scene that had no casters before the fly-through is left alone,
 * which is the case the existing comment warns about.
 */
export function shouldRearmSunShadows(castersAtSnapshot: number, castersAfterRestore: number): boolean {
  return castersAtSnapshot > 0 && castersAfterRestore === 0;
}

export class EngineFlythroughHost implements FlythroughHost {
  private readonly sky: SkyBackdrop | null;
  /** `-1` means "never painted", which no valid hex can be. */
  private lastSkyTop = -1;
  private lastSkyBottom = -1;

  /**
   * Preallocated frame reads.
   *
   * `getFrameStats`, `getGpuCounters` and `getGpuTiming` are called every frame
   * by the cinematic systems. Returning a fresh object from each was three
   * allocations per frame — the exact GC stutter the tech demos exist to avoid.
   * The returned objects are read immediately by the callers (the overlay copies
   * the fields, the sweep copies the fields), so one mutable instance per host is
   * safe and removes all three.
   */
  private readonly frameStats: MutableFrameStats = { fps: 0, frameMs: 0, updateMs: 0, renderMs: 0 };
  private readonly gpuCounters: MutableGpuCounters = { drawCalls: 0, triangles: 0 };
  private readonly gpuTiming: MutableGpuTiming = {
    supported: false,
    reason: 'GPU timer query unavailable',
    gpuMs: -1,
    sampleCount: 0,
    disjointCount: 0,
    lostCount: 0,
    pending: false,
    impliedFps: -1,
  };

  constructor() {
    this.sky = createSkyBackdrop();
  }

  getCamera(): THREE.PerspectiveCamera | null {
    return Engine.getEngineCamera();
  }

  getScene(): THREE.Scene | null {
    return Engine.getEngineScene();
  }

  getRenderer(): THREE.WebGLRenderer | null {
    return Engine.getEngineRenderer();
  }

  getFrameStats(): FlythroughFrameStats {
    const stats = Engine.getGameLoopStats();
    this.frameStats.fps = stats.fps;
    this.frameStats.frameMs = stats.lastFrameMs;
    this.frameStats.updateMs = stats.lastUpdateMs;
    this.frameStats.renderMs = stats.lastRenderMs;
    return this.frameStats;
  }

  /**
   * Last completed frame's counters.
   *
   * `WebGLRenderer.info` is reset at the START of each `render()` call, so read
   * from the update phase this is the previous frame's totals — which is exactly
   * what a frame-time readout wants, and one frame of latency nobody can see.
   */
  getGpuCounters(): FlythroughGpuCounters {
    const renderer = Engine.getEngineRenderer();
    if (renderer === null) {
      this.gpuCounters.drawCalls = 0;
      this.gpuCounters.triangles = 0;
      return this.gpuCounters;
    }
    const info = renderer.info?.render;
    if (info === undefined) {
      this.gpuCounters.drawCalls = 0;
      this.gpuCounters.triangles = 0;
      return this.gpuCounters;
    }
    this.gpuCounters.drawCalls = info.calls ?? 0;
    this.gpuCounters.triangles = info.triangles ?? 0;
    return this.gpuCounters;
  }

  /**
   * Accumulate `renderer.info` across the whole coming frame.
   *
   * `autoReset = false` plus an explicit `reset()` here, in the update phase,
   * means the counters span every pass the PS1 pipeline issues instead of only
   * the last one — see the interface note on why that distinction is the whole
   * point of the readout.
   */
  beginGpuCapture(): void {
    const renderer = Engine.getEngineRenderer();
    if (renderer === null) return;
    renderer.info.autoReset = false;
    renderer.info.reset();
  }

  endGpuCapture(): void {
    const renderer = Engine.getEngineRenderer();
    if (renderer === null) return;
    renderer.info.autoReset = true;
    // Also clears the accumulated totals, so the frame after the fly-through
    // reads its own numbers rather than inheriting ours.
    renderer.info.reset();
  }

  /**
   * Whether a weapon is actually mounted in the first-person layer.
   *
   * `isViewModelLayerOccupied()`, and specifically NOT `children.length > 0`:
   * `initViewModelLayer()` mounts a light rig into that scene, so the length test
   * is permanently true and would have silently disabled the near-plane raise on
   * every single run. The occupied test is the one that distinguishes an empty
   * hand from a weapon, which is the question being asked here.
   */
  hasViewModel(): boolean {
    return isViewModelLayerOccupied();
  }

  getPipelineConfig(): PS1PipelineConfig | null {
    const live = getActivePipelineConfig();
    // Copied, not aliased: the caller snapshots this to restore later, and a live
    // reference would be mutated underneath them by the very overrides it exists
    // to undo.
    return live === null ? null : { ...live };
  }

  applyPipelineConfig(overrides: PS1PipelineConfig): boolean {
    return applyActivePipelineOverrides(overrides);
  }

  setPipelineEnabled(enabled: boolean): boolean {
    return setActivePipelineEnabled(enabled);
  }

  setPipelineLook(look: RenderLook): boolean {
    return applyActivePipelineLook(look);
  }

  getPipelineLook(): RenderLook | null {
    return getActiveRenderLook();
  }

  getGpuTiming(): GpuTimingSnapshot {
    // Straight passthrough — the shape is shared deliberately so the cinematic
    // package never has to import the module that owns the GL context. The
    // reading is copied into the host's preallocated object rather than returned
    // fresh: the tech demos read this every frame.
    const reading = getGpuTimerReading();
    this.gpuTiming.supported = reading.supported;
    this.gpuTiming.reason = reading.reason;
    this.gpuTiming.gpuMs = reading.gpuMs;
    this.gpuTiming.sampleCount = reading.sampleCount;
    this.gpuTiming.disjointCount = reading.disjointCount;
    this.gpuTiming.lostCount = reading.lostCount;
    this.gpuTiming.pending = reading.pending;
    this.gpuTiming.impliedFps = reading.impliedFps;
    return this.gpuTiming;
  }

  getRenderOrigin(): FlythroughRenderOrigin | null {
    const system = OriginRebaseSystem.current();
    if (system === null || !system.isBound) return null;
    return {
      x: system.getOriginX(),
      y: system.getOriginY(),
      z: system.getOriginZ(),
    };
  }

  /**
   * The origin the render will use for the coming frame.
   *
   * A verbatim re-implementation of `RenderOriginShift.maybeRebaseFor`'s
   * decision: squared distance against the squared band, never `sqrt`, and
   * `>=` rather than `<` — the shifter re-bases when the squared distance is
   * NOT *below* the threshold, so the comparison here has to match on the
   * boundary too or the two disagree by exactly one frame, which is the glitch
   * this method exists to remove.
   */
  getEffectiveRenderOrigin(cameraX: number, cameraY: number, cameraZ: number): FlythroughRenderOrigin | null {
    const system = OriginRebaseSystem.current();
    if (system === null || !system.isBound) return null;

    const originX = system.getOriginX();
    const originY = system.getOriginY();
    const originZ = system.getOriginZ();
    const band = system.bandMetres;

    if (band > 0) {
      const dx = cameraX - originX;
      const dy = cameraY - originY;
      const dz = cameraZ - originZ;
      if (dx * dx + dy * dy + dz * dz >= band * band) {
        return { x: cameraX, y: cameraY, z: cameraZ };
      }
    }
    return { x: originX, y: originY, z: originZ };
  }

  getRenderOriginBandMetres(): number | null {
    const system = OriginRebaseSystem.current();
    if (system === null || !system.isBound) return null;
    return system.bandMetres;
  }

  getRenderOriginRebaseCount(): number {
    const system = OriginRebaseSystem.current();
    return system === null ? 0 : system.rebaseCount;
  }

  getGroundHeight(x: number, z: number): number {
    return TerrainHeightProvider.getHeightAt(x, z, 0);
  }

  /** No world in this engine registers a sea level, so world mode has no water. */
  getWaterLevel(): number | null {
    return null;
  }

  /**
   * Shadow casters present when the environment was captured. See
   * `shouldRearmSunShadows` for why a restore is not allowed to end with none.
   */
  private shadowCastersAtSnapshot = 0;

  captureEnvironment(): FlythroughEnvironmentSnapshot {
    const sun = getSunAngles();
    const directional = getDirectionalLight();
    const ambient = getAmbientLight();
    const fog = getFogConfig();
    const scene = Engine.getEngineScene();

    // Recorded outside the snapshot on purpose: it is a fact about this host's
    // scene at this moment, not part of the environment contract the camera
    // system passes around.
    this.shadowCastersAtSnapshot = countSceneShadowCasters(scene);

    return {
      sunAzimuthDegrees: sun.azimuthDegrees,
      sunElevationDegrees: sun.elevationDegrees,
      sunColor: directional === null ? 0xffffff : directional.color.getHex(),
      sunIntensity: directional === null ? 1 : directional.intensity,
      sunCastShadow: directional === null ? false : directional.castShadow,
      ambientColor: ambient === null ? 0xffffff : ambient.color.getHex(),
      ambientIntensity: ambient === null ? 0.35 : ambient.intensity,
      fogColor: fog?.color ?? 0x334444,
      fogDensity: fog?.density ?? 0.02,
      sceneBackground: scene?.background ?? null,
      cameraAuthority: getCameraAuthority(),
    };
  }

  restoreEnvironment(snapshot: FlythroughEnvironmentSnapshot): void {
    setSunAngles(snapshot.sunAzimuthDegrees, snapshot.sunElevationDegrees);
    setDirectionalColor(snapshot.sunColor);
    setDirectionalIntensity(snapshot.sunIntensity);

    const directional = getDirectionalLight();
    if (directional !== null) {
      directional.castShadow = snapshot.sunCastShadow;
    }

    const ambient = getAmbientLight();
    if (ambient !== null) {
      ambient.color.setHex(snapshot.ambientColor);
    }
    setAmbientIntensity(snapshot.ambientIntensity);

    setFogColor(snapshot.fogColor);
    setFogDensity(snapshot.fogDensity);

    const scene = Engine.getEngineScene();
    if (scene !== null) {
      scene.background = snapshot.sceneBackground;
    }

    // A restore that ends with fewer casters than the capture saw means the
    // snapshot carried a weaker sun than the engine built, and the fly-through
    // has just made that permanent. Re-arm it and say so — a silent capability
    // loss is the failure mode this whole guard exists for.
    const castersAfter = countSceneShadowCasters(scene);
    if (shouldRearmSunShadows(this.shadowCastersAtSnapshot, castersAfter) && directional !== null) {
      directional.castShadow = true;
      console.warn(
        '[Flythrough] Re-armed the sun\'s shadow map: the captured environment had '
        + `${this.shadowCastersAtSnapshot} shadow caster(s) and the restore ended with 0. `
        + 'Something disabled the sun before capture; without this the engine stays flat-lit.',
      );
    }
  }

  applyEnvironment(env: FlythroughEnvironment): void {
    setSunAngles(env.sunAzimuthDegrees, env.sunElevationDegrees);
    setDirectionalColor(env.sunColor);
    setDirectionalIntensity(env.sunIntensity);

    const ambient = getAmbientLight();
    if (ambient !== null) {
      ambient.color.setHex(env.ambientColor);
    }
    setAmbientIntensity(env.ambientIntensity);

    setFogColor(env.fogColor);
    setFogDensity(env.fogDensity);
  }

  setSkyGradient(topColor: number, bottomColor: number): void {
    const scene = Engine.getEngineScene();
    if (scene === null || this.sky === null) return;
    if (scene.background !== this.sky.texture) {
      scene.background = this.sky.texture;
      // Force a repaint even if the colours happen to match: the background was
      // something else a moment ago and the texture still holds that. The cache
      // is updated here too, or the next frame would compare against a colour
      // from the previous run and skip a repaint it still needs.
      this.sky.paint(topColor, bottomColor);
      this.lastSkyTop = topColor;
      this.lastSkyBottom = bottomColor;
      return;
    }
    // The system pushes the environment every frame, so an unconditional repaint
    // is a texture upload every frame. Skip anything that has not visibly
    // changed — the sky only moves during a shot transition, which is a second
    // and a half of actual work, not sixty uploads a second.
    if (
      topColor !== this.lastSkyTop ||
      bottomColor !== this.lastSkyBottom ||
      this.lastSkyTop < 0
    ) {
      this.sky.paint(topColor, bottomColor);
      this.lastSkyTop = topColor;
      this.lastSkyBottom = bottomColor;
    }
  }

  /** No-op here: the showcase builds its own water, and world mode has no water. */
  setWaterTint(): void {
    // Intentionally empty. Kept on the interface so a world that DOES register a
    // water level only has to implement this one method.
  }

  setShadowsEnabled(enabled: boolean): void {
    const directional = getDirectionalLight();
    if (directional === null) return;
    directional.castShadow = enabled;
  }

  getCameraAuthority(): CameraAuthority {
    return getCameraAuthority();
  }

  setCameraAuthority(authority: CameraAuthority): void {
    setCameraAuthority(authority);
  }

  /**
   * Re-base the adapter onto wherever the camera currently is.
   *
   * The fly-through writes the camera transform directly rather than through
   * `applySnapshot`, exactly as the main menu's orbit camera does. The adapter's
   * base transform is its idea of "where the camera is", so leaving it stale
   * would mean the next unrelated write — a FOV change, a camera effect offset —
   * snapped the camera back to wherever the player was standing and teleported
   * the demo out of the sky.
   */
  syncCameraToState(): void {
    getCameraStateAdapter()?.syncCameraToState();
  }

  /**
   * Freeze the simulation, remembering whatever scale was in effect.
   *
   * Restoring the captured value rather than assuming `1` matters: the admin
   * panel has its own slow-motion and pause controls, and a fly-through that
   * exited by forcing the scale back to 1 would silently undo whatever the user
   * had set.
   */
  setSimulationFrozen(frozen: boolean): void {
    if (frozen) {
      if (frozenByFlythrough) return;
      scaleBeforeFreeze = getEngineTimeScale();
      frozenByFlythrough = true;
      setEngineTimeScale(0);
      return;
    }
    if (!frozenByFlythrough) return;
    frozenByFlythrough = false;
    setEngineTimeScale(scaleBeforeFreeze);
    scaleBeforeFreeze = 1;
  }

  pushInputContext(): void {
    setContext('ui');
  }

  popInputContext(): void {
    setContext(Engine.getAuthoritativeInputContext());
  }

  /**
   * Whether a cinematic hotkey may start its demo right now.
   *
   * False during a live game session, and false while either cinematic demo owns
   * the front-end camera. The second condition is the one that stops F9 and F10
   * launching on top of each other: `preventDefault()` stops the browser acting
   * on a key, not another listener receiving it, so the collision has to be
   * designed out at the gate rather than defended against in the handler.
   */
  isHotkeyAllowed(): boolean {
    if (Engine.getAuthoritativeInputContext() === 'game') return false;
    const mode = getFrontEndCameraMode();
    return mode !== 'flythrough' && mode !== 'verdant';
  }
}

let activeSystem: FlythroughCameraSystem | null = null;
let activeUnsubscribe: (() => void) | null = null;

/**
 * Remove the probe. Called on teardown so a stale one cannot be read.
 *
 * RE-EXPORTED, not reimplemented. This used to be a local function declaration
 * whose body was byte-identical to `FlythroughProbe.unpublishFlythroughProbe`,
 * which collided with the import above it and failed to compile. Re-exporting
 * keeps this module's public surface exactly as it was for anything that imported
 * the symbol from HERE, while leaving one owner for the window global — a second
 * implementation is a second thing that can be stale, and the probe module is where
 * `window.__flythroughProbe` is declared.
 */
export { unpublishFlythroughProbe };

/**
 * Publish the external readout.
 *
 * Reads the system's own getters rather than being handed a parallel data path,
 * so the number the harness reports and the number on screen are the same number
 * computed once. A second accessor for the same value is a second thing that can
 * be stale.
 */
function publishProbe(system: FlythroughCameraSystem, host: EngineFlythroughHost): void {
  publishFlythroughProbe(system, {
    getGpuTiming: () => host.getGpuTiming(),
    getFrameStats: () => host.getFrameStats(),
    getGpuCounters: () => host.getGpuCounters(),
    getStage: () => system.getStage(),
    getShot: () => system.shotInfo,
    getVerdict: () => system.getVerdict(),
    getTerrainNote: () => system.getTerrainTriangleNote(),
    getScene: () => host.getScene(),
  });
}

/**
 * Read an initial field size from the query string: `?fly=24` means 24 km.
 *
 * The value is in KILOMETRES, not metres, because every number a person would
 * type for this is in kilometres and a silent factor-of-1000 is exactly the sort
 * of thing that gets discovered thirty minutes later as "why does it try to
 * allocate two terabytes".
 *
 * Also accepts `?fly=reset` and treats an unparseable value as absent rather
 * than falling back to something arbitrary.
 */
function readInitialFieldSizeKm(): number | null {
  if (typeof window === 'undefined' || typeof window.location?.search !== 'string') return null;
  const raw = new URLSearchParams(window.location.search).get('fly');
  if (raw === null) return null;
  const km = Number.parseFloat(raw);
  if (!Number.isFinite(km) || km <= 0) return null;
  return km;
}

/**
 * Create (or return) the process-wide fly-through system, already wired to the
 * engine update loop.
 *
 * Idempotent by design. The main menu constructs one at boot so the F9 hotkey
 * exists before anything is pressed; a second caller gets the same instance
 * rather than a second camera owner fighting the first for the frame.
 */
/**
 * The canvas the free camera locks its pointer to.
 *
 * Resolved lazily rather than captured at construction: the renderer is created
 * during bootstrap and the fly-through system is built by the main menu
 * afterwards, so a constructor-time query would race the canvas's own creation.
 * `document.querySelector` by the attribute the renderer stamps on it — the same
 * marker `initRenderer` sets — instead of by tag or position.
 */
function findEngineCanvas(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  return document.querySelector<HTMLElement>('canvas[data-engine-canvas="true"]');
}

export function createFlythroughCameraSystem(): FlythroughCameraSystem {
  if (activeSystem !== null) return activeSystem;

  const host = new EngineFlythroughHost();
  const system = new FlythroughCameraSystem(host, undefined, findEngineCanvas());
  activeSystem = system;
  publishProbe(system, host);
  // Driven from the RENDER phase, not the update phase, and that is not a
  // stylistic choice — it is the only thing that works.
  //
  // `GameLoop` gates every update callback behind `if (updateDelta > 0)`, and
  // `updateDelta` is `deltaTime * timeScale`. The fly-through freezes gameplay by
  // setting the time scale to zero, which makes `updateDelta` zero, which means
  // **its own callback never runs again**. The first symptom was the demo appearing
  // to start and then hanging: the benchmark applied its first rung synchronously
  // from the key handler, and from that frame on nothing ticked at all.
  //
  // Render callbacks have no such gate. The delta is taken from the wall clock
  // here rather than passed in, because the render phase receives no delta at all.
  //
  // The cost is one frame of camera latency: this callback is registered after the
  // pipeline's, so it runs after the draw in the same frame and the image on
  // screen is one frame behind the camera. For smooth continuous motion that is
  // indistinguishable from a slightly longer exposure, and it is a far better
  // trade than the demo not running at all.
  let lastTickAt = nowMs();
  activeUnsubscribe = onRender(() => {
    const current = nowMs();
    const delta = (current - lastTickAt) / 1000;
    lastTickAt = current;
    system.update(delta);
  });

  // Applied after the system exists but before anything is started, so it only
  // seeds the load — the geometry is still built on `start()`.
  const fieldSizeKm = readInitialFieldSizeKm();
  if (fieldSizeKm !== null) {
    system.setFieldSize(fieldSizeKm * 1000);
  }
  return system;
}

export function getFlythroughCameraSystem(): FlythroughCameraSystem | null {
  return activeSystem;
}

// `isFlythroughCameraActive()` used to live here and is GONE. It was the demo's half of
// the mutual-flag arrangement — the menu tested it before taking the camera, and the
// result was whichever writer ran last. `FrontEndCameraStage` replaced it: the demo now
// CLAIMS the stage from its start hook, and nobody polls to find out whether it holds it.
// Leaving the query here would invite the guard back, since a reader who can ask "is the
// demo driving?" is one refactor away from deciding to stand aside for it.

/** Tear the system down and unhook the engine tick. Idempotent. */
export function disposeFlythroughCameraSystem(): void {
  if (activeUnsubscribe !== null) {
    activeUnsubscribe();
    activeUnsubscribe = null;
  }
  unpublishFlythroughProbe();
  activeSystem?.dispose();
  activeSystem = null;
}