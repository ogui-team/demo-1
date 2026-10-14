import * as THREE from 'three';
import {
  buildAtmosphericSkyUniforms,
  computeSunMoonDirections,
  ATMOSPHERIC_WEATHER_PRESETS,
  type AtmosphericSkyUniforms,
  type WeatherPreset,
  type WeatherPresetId,
} from './AtmosphericSkyContract';
import { ATMOSPHERIC_SKY_VERTEX_SHADER, ATMOSPHERIC_SKY_FRAGMENT_SHADER } from './AtmosphericSkyShader';

/**
 * AtmosphericSkyCoordinator — owns the sky dome mesh + its render-loop updates.
 *
 * FLOATING-ORIGIN (RenderOriginShift) COMPLIANCE: the dome is NOT parented into
 * the rebased level group. It is a huge sphere whose position is re-copied to the
 * ACTIVE render-space camera every frame, with no rotation. That makes it immune
 * to origin shifts (it follows the camera, so it never drifts or jitters), and
 * `depthTest=true / depthWrite=false / renderOrder=-1000` put it in the background
 * queue so real geometry still occludes it while it never buffers depth.
 *
 * DETERMINISM: there is no `Math.random` and no wall clock. `timeSeconds` comes
 * either from an injected `timeSource` (feed the engine clock, and eventually the
 * server-authoritative world-time) or from a fixed-delta accumulator driven by the
 * game loop. Either way the twinkle / cloud-pan derive from that one value.
 *
 * LEAK ZERO-TOLERANCE: `dispose()` is idempotent and releases the geometry, the
 * material and the mesh; nothing allocates after construction except the
 * coordinator's own scratch vectors.
 */

const DEFAULT_SKY_RADIUS = 6000;

export interface AtmosphericSkyDeps {
  /** Active render-space scene. Injected (do not `import Engine` from 2-systems). */
  getScene: () => THREE.Scene | null;
  /** Active render-space camera; the dome anchors to it. */
  getCamera: () => THREE.Camera | null;
  /**
   * Deterministic time source in seconds. Omit to accumulate the game-loop delta
   * yourself (also deterministic). Prefer injecting the engine/sim clock, and
   * ultimately the server-authoritative world-time, so replays match.
   */
  timeSource?: () => number;
}

export interface AtmosphericSkyOptions {
  radius?: number;
}

export class AtmosphericSkyCoordinator {
  private readonly getScene: () => THREE.Scene | null;
  private readonly getCamera: () => THREE.Camera | null;
  private readonly timeSource?: () => number;
  private readonly radius: number;

  private mesh: THREE.Mesh | null = null;
  private geometry: THREE.SphereGeometry | null = null;
  private material: THREE.ShaderMaterial | null = null;
  private uniforms: AtmosphericSkyUniforms | null = null;

  private unregisterFrame: (() => void) | null = null;
  private disposed = false;

  // Fixed-delta fallback clock (only used when no timeSource is injected).
  private accumulatedSeconds = 0;

  // Sky state (set by callers; the authoritative time-of-day arrives here once the
  // global-time migration lands — see docs/AURELIA_DAY_NIGHT_GLOBAL_TIME.md).
  private timeOfDay = 0.5; // 0.25 sunrise .. 0.5 noon .. 0.75 sunset
  private moonPhase = 0.5;
  private eclipse = 0;
  private weather: WeatherPreset;

  // Scratch, module-free, reused every frame.
  private readonly dirsScratch = { sunDirection: new THREE.Vector3(), moonDirection: new THREE.Vector3() };

  constructor(deps: AtmosphericSkyDeps, options: AtmosphericSkyOptions = {}) {
    this.getScene = deps.getScene;
    this.getCamera = deps.getCamera;
    this.timeSource = deps.timeSource;
    this.radius = options.radius ?? DEFAULT_SKY_RADIUS;
    this.weather = ATMOSPHERIC_WEATHER_PRESETS.clear_night();
  }

  isAttached(): boolean {
    return this.mesh !== null && !this.disposed;
  }

  /**
   * Build the dome, add it to the scene, and register the frame loop.
   * `onUpdate` is the game-loop registration function (pass `onUpdate` from
   * `@engine/4-runtime/runtime/foundation/GameLoop`); it must return an
   * unsubscribe. This keeps 2-systems free of a 4-runtime import (layer order law).
   * Idempotent: a second attach() while attached is a no-op.
   */
  attach(onUpdate: (callback: (deltaTime: number) => void) => () => void): void {
    if (this.disposed || this.mesh) return;
    this.build();
    const scene = this.getScene();
    if (this.mesh && scene) scene.add(this.mesh);
    this.unregisterFrame = onUpdate((deltaTime: number) => {
      if (!this.timeSource) this.accumulatedSeconds += Math.max(0, deltaTime);
      const now = this.timeSource ? this.timeSource() : this.accumulatedSeconds;
      this.update(now);
    });
  }

  private build(): void {
    // Uniforms are constructed once; only `.value` is mutated afterwards (three
    // uploads the keys the material was built with — a later key is a silent
    // no-op; see the PS1 pipeline note). All of the shader's uniforms live here.
    this.uniforms = buildAtmosphericSkyUniforms();

    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: ATMOSPHERIC_SKY_VERTEX_SHADER,
      fragmentShader: ATMOSPHERIC_SKY_FRAGMENT_SHADER,
      side: THREE.BackSide,
      // Opaque background pass: it paints the whole dome, so no blending with the
      // clear colour; depthTest keeps geometry in front, depthWrite keeps it from
      // ever buffering depth. renderOrder (-1000) puts it in the background queue.
      depthWrite: false,
      depthTest: true,
      transparent: false,
    });

    this.geometry = new THREE.SphereGeometry(this.radius, 48, 32);
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    // A camera-following dome is never inside a fixed frustum.
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1000;
    this.mesh.name = 'atmospheric_sky';
    // Anchored + unrotated each frame; keep auto-update on the matrix.
    this.mesh.matrixAutoUpdate = true;
  }

  /** Per-frame: anchor to the camera, then dispatch the uniform block. */
  update(timeSeconds: number): void {
    if (this.disposed || !this.mesh || !this.uniforms) return;
    const camera = this.getCamera();

    // Floating-origin adherence: copy the render-space camera position. No
    // rotation, so a shake/orbit never distorts the sky; the dome rides with the
    // camera, immune to level-group origin shifts.
    if (camera) this.mesh.position.copy(camera.position);

    const now = Number.isFinite(timeSeconds) ? timeSeconds : 0;

    computeSunMoonDirections(this.timeOfDay, this.dirsScratch);

    this.uniforms.uTimeSeconds.value = now;
    if (camera) (this.uniforms.uCameraLocalPos.value as THREE.Vector3).copy(camera.position);
    (this.uniforms.uSunDirection.value as THREE.Vector3).copy(this.dirsScratch.sunDirection);
    (this.uniforms.uMoonDirection.value as THREE.Vector3).copy(this.dirsScratch.moonDirection);
    this.uniforms.uMoonPhase.value = this.moonPhase;
    this.uniforms.uEclipseAmount.value = this.eclipse;

    (this.uniforms.uWindOffset.value as THREE.Vector2).set(
      // Bounded (modulo) so a long session never loses float precision in the pan.
      this.weather.wind.x * ((now * 0.6) % 4096),
      this.weather.wind.y * ((now * 0.6) % 4096),
    );
    this.uniforms.uCoverage.value = this.weather.cloudCoverage;
    this.uniforms.uDensity.value = this.weather.cloudDensity;
    this.uniforms.uCloudScale.value = this.weather.cloudScale;
    this.uniforms.uCirrus.value = this.weather.cirrusAmount;
    this.uniforms.uPrecipitation.value = this.weather.precipitation;
    this.uniforms.uStarVisibility.value = this.weather.starVisibility;
    this.uniforms.uMoonVisibility.value = this.weather.moonVisibility;
    this.uniforms.uNightAmbient.value = this.weather.nightAmbient;
    (this.uniforms.uSkyTop.value as THREE.Color).copy(this.weather.skyTop);
    (this.uniforms.uSkyHorizon.value as THREE.Color).copy(this.weather.skyHorizon);
    (this.uniforms.uFogColor.value as THREE.Color).copy(this.weather.fogColor);
  }

  /** Set the authoritative time-of-day fraction (0..1). Feeds sun/moon placement. */
  setTimeOfDay(timeOfDay: number): void {
    if (Number.isFinite(timeOfDay)) this.timeOfDay = timeOfDay;
    if (this.uniforms) this.update(this.timeSource ? this.timeSource() : this.accumulatedSeconds);
  }

  setMoonPhase(phase: number): void {
    if (Number.isFinite(phase)) this.moonPhase = phase;
    if (this.uniforms) this.update(this.timeSource ? this.timeSource() : this.accumulatedSeconds);
  }

  setEclipse(amount: number): void {
    if (Number.isFinite(amount)) this.eclipse = Math.max(0, Math.min(1, amount));
    if (this.uniforms) this.update(this.timeSource ? this.timeSource() : this.accumulatedSeconds);
  }

  setWeather(id: WeatherPresetId): void {
    this.weather = ATMOSPHERIC_WEATHER_PRESETS[id]();
    if (this.uniforms) this.update(this.timeSource ? this.timeSource() : this.accumulatedSeconds);
  }

  /** Optionally set the framebuffer resolution (used for dither scale). */
  setResolution(width: number, height: number): void {
    if (this.uniforms) {
      (this.uniforms.uResolution.value as THREE.Vector2).set(
        Math.max(1, width),
        Math.max(1, height),
      );
    }
  }

  /**
   * Idempotent teardown. Unregisters the frame loop, removes the mesh, and
   * releases the geometry + material so nothing is orphaned. Safe to call twice.
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.unregisterFrame) {
      this.unregisterFrame();
      this.unregisterFrame = null;
    }
    const scene = this.getScene();
    if (this.mesh && scene) scene.remove(this.mesh);
    this.geometry?.dispose();
    this.material?.dispose();
    this.mesh = null;
    this.geometry = null;
    this.material = null;
    this.uniforms = null;
  }
}

