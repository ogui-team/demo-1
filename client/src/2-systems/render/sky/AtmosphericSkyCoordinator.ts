import * as THREE from 'three';
import {
  buildAtmosphericSkyUniforms,
  computeSunMoonDirections,
  ATMOSPHERIC_WEATHER_PRESETS,
  DEFAULT_SKY_TIME_OF_DAY,
  type AtmosphericSkyUniforms,
  type WeatherPreset,
  type WeatherPresetId,
} from './AtmosphericSkyContract';
import { ATMOSPHERIC_SKY_VERTEX_SHADER, ATMOSPHERIC_SKY_FRAGMENT_SHADER } from './AtmosphericSkyShader';
import { generateBackdropVariantPanorama } from '@engine/2-systems/render/2d/BackdropAtlasGenerator';
import type { BackdropVariant } from '@engine/2-systems/render/2d/BackdropAtlasGenerator';
import type { AtmosphericSkySink } from './AtmosphericSkyControl';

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

/**
 * Fallback vertical fov (radians) when the active camera is not a
 * `PerspectiveCamera`. 60 degrees: wide enough that the star support stays a
 * pixel or two, and only ever used to size a falloff, never to place anything.
 */
const FALLBACK_FOV_RAD = THREE.MathUtils.degToRad(60);

/**
 * Clamp on the derived radians-per-pixel. The lower bound keeps the shader's
 * `uPixelArc * cellSize` division (the star support radius) away from zero on a
 * degenerate viewport; the upper bound keeps a tiny viewport from widening every
 * star to a blob.
 */
const PIXEL_ARC_RANGE = { min: 1e-5, max: 0.02 };

/**
 * Sun elevation (in the unit-vector's y, i.e. sin of the elevation angle) at which
 * the stars start to fade, and at which they are gone. `sin(4°) ≈ 0.07`,
 * `sin(11°) ≈ 0.19`: the field is still fully drawn at dusk and fully gone once the
 * sun is properly up, and it fades across the band between the two.
 */
const STAR_FADE_DEG = 0.07;
const STAR_FADE_END_DEG = 0.19;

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
  /**
   * When this returns true, the procedural dome is hidden and a camera-anchored
   * backdrop cylinder (the authored variant panorama) is shown in its place, in
   * the 3D pass. Used by the hub world, where the 2D backdrop layer is behind
   * the 3D clear and would be erased — so the backdrop is drawn as 3D sky here
   * instead. The cylinder never rotates with the camera, so it stays locked to
   * the world under look-around. Injected predicate (not an import) keeps
   * 2-systems layer-pure.
   */
  backdropSky?: () => boolean;
  /**
   * Selects the authored backdrop variant drawn by the hub cylinder (mountains,
   * sea, forest or lowlands); its texture is swapped on the cylinder mesh when
   * the committed variant changes. Called with the frame's deterministic time
   * so a caller can apply hysteresis; omitted means 'mountains'. Injected
   * predicate keeps 2-systems free of a 4-runtime terrain import.
   */
  backdropVariant?: (timeSeconds: number) => BackdropVariant;
}

export class AtmosphericSkyCoordinator implements AtmosphericSkySink {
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

// Hub backdrop sky: a camera-anchored cylinder skybox showing the authored
// variant panorama, used instead of the procedural dome when `backdropSky()`
// is true. Generated lazily and cached; disposed with the coordinator. The
// cylinder does NOT rotate with the camera (static under look-around), so it
// stays locked to the world instead of following the player's gaze.
private readonly backdropSky?: () => boolean;
private readonly backdropVariantSelector?: (timeSeconds: number) => BackdropVariant;
private backdropCylinder: THREE.Mesh | null = null;
private backdropMaterial: THREE.MeshBasicMaterial | null = null;
private backdropVariant: BackdropVariant | null = null;
private backdropTexture: THREE.Texture | null = null;
private accumulatedSeconds = 0;

  /**
   * Viewport height in pixels, for the star support radius. Zero until
   * `setResolution` is called, in which case the pixel arc falls back to a
   * nominal 1080-line frame rather than to zero (a zero would make every star's
   * support radius zero in the shader).
   */
  private viewportHeight = 0;

  /**
   * Night override from the world-lighting tandem, or null while it is off.
   *
   * The dome owns the SKY half of the atmosphere and the tandem owns the WORLD
   * half; they must agree on the horizon or the seam returns. Rather than the
   * runtime overwriting the weather preset (which would make the presets dead
   * fields), the tandem hands its horizon/zenith over here and the dome EASES
   * from its own preset toward them by `nightFactor` — so the presets remain the
   * authored value at dusk and the tandem's near-black horizon takes over at
   * night. See `setNightSky`.
   */
  private nightSkyTop: THREE.Color | null = null;
  private nightSkyHorizon: THREE.Color | null = null;
  private nightFactor = 0;

  // Sky state (set by callers; the authoritative time-of-day arrives here once the
  // global-time migration lands — see docs/AURELIA_DAY_NIGHT_GLOBAL_TIME.md).
  private timeOfDay = DEFAULT_SKY_TIME_OF_DAY; // 0.25 sunrise .. 0.5 noon .. 0.75 sunset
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
    this.backdropSky = options.backdropSky;
    this.backdropVariantSelector = options.backdropVariant;
    this.weather = ATMOSPHERIC_WEATHER_PRESETS.clear_night();
  }

  /**
   * Whether the dome is live: built, not disposed, and IN A SCENE. A dome that
   * was built but detached (`setSceneRoot` on a P-toggle) is not attached until
   * `attach()` re-adds it — reporting `true` for it reads as a working sky that
   * is in fact invisible.
   */
  isAttached(): boolean {
    return this.mesh !== null && this.mesh.parent !== null && !this.disposed;
  }

  /**
   * Build the dome, add it to the scene, and register the frame loop.
   * `onUpdate` is the game-loop registration function (pass `onUpdate` from
   * `@engine/4-runtime/runtime/foundation/GameLoop`); it must return an
   * unsubscribe. This keeps 2-systems free of a 4-runtime import (layer order law).
   *
   * Idempotent on ATTACHMENT, not on construction: a second attach() while the
   * dome is in a scene is a no-op, but a dome that has been detached from its
   * scene — by `setSceneRoot`/`replaceSceneRoot` on a P-toggle, which removes
   * every child of the old root — is re-added here. Keying the early-return on
   * `this.mesh` alone left the dome permanently invisible after one mode
   * switch: `mesh` survived, its parent did not.
   */
  attach(onUpdate: (callback: (deltaTime: number) => void) => () => void): void {
    if (this.disposed) return;

    // Recovery: the dome was built and driven, but something removed it from the
    // scene (`setSceneRoot` on a P-toggle removes every child of the old root).
    // Re-add it and keep the frame loop we already have — re-registering would
    // leak a second callback, because the first `unregisterFrame` is overwritten.
    if (this.mesh) {
      if (this.mesh.parent === null) {
        const scene = this.getScene();
        if (scene) scene.add(this.mesh);
      }
      return;
    }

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
     if (!this.weather) this.weather = ATMOSPHERIC_WEATHER_PRESETS.clear_night();
     const camera = this.getCamera();

     // Floating-origin adherence: copy the render-space camera position. No
     // rotation, so a shake/orbit never distorts the sky; the dome rides with the
     // camera, immune to level-group origin shifts.
     if (camera) this.mesh.position.copy(camera.position);

     const now = Number.isFinite(timeSeconds) ? timeSeconds : 0;

    // Hub backdrop sky: swap the procedural dome for the backdrop cylinder.
    // Camera-anchored (position re-copied every frame, never rotated), so it
    // is immune to floating-origin shifts and stays locked to the world under
    // camera rotation; drawn in the 3D pass (not the 2D layer) so it survives
    // the clear and covers scene.background, with terrain occluding it normally.
    if (this.backdropSky) {
      const useBackdrop = this.backdropSky() === true;
      if (this.mesh) this.mesh.visible = !useBackdrop;
      if (useBackdrop) {
        const variant = this.backdropVariantSelector?.(now) ?? 'mountains';
        this.ensureBackdropCylinder(variant);
        if (this.backdropCylinder) {
          // Floating-origin adherence: copy the render-space camera position. No
          // rotation is ever applied, so the backdrop stays locked to the world
          // and never drifts or jitters with a turn.
          if (camera) this.backdropCylinder.position.copy(camera.position);
          this.backdropCylinder.visible = true;
        }
      } else if (this.backdropCylinder) {
        this.backdropCylinder.visible = false;
      }
    }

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
     this.uniforms.uCoverage.value = Number.isFinite(this.weather.cloudCoverage) ? this.weather.cloudCoverage : 0.18;
     this.uniforms.uDensity.value = Number.isFinite(this.weather.cloudDensity) ? this.weather.cloudDensity : 0.5;
     this.uniforms.uCloudScale.value = Number.isFinite(this.weather.cloudScale) && this.weather.cloudScale > 0 ? this.weather.cloudScale : 1.0;
     this.uniforms.uCirrus.value = Number.isFinite(this.weather.cirrusAmount) ? this.weather.cirrusAmount : 0.15;
     this.uniforms.uPrecipitation.value = Number.isFinite(this.weather.precipitation) ? this.weather.precipitation : 0.0;
     // Stars and moon fade out as the sun rises. The dome used to draw its starfield
     // at FULL VISIBILITY at noon, because `uStarVisibility` was nothing but the
     // weather preset's own number — a "night sky" that stayed on after sunrise. The
     // gate is the SUN ELEVATION out of the shared direction model the dome already
     // computes, so the sky and the world agree on whether it is night.
     const sunUp = THREE.MathUtils.clamp(this.dirsScratch.sunDirection.y, 0, 1);
     const daylight = THREE.MathUtils.smoothstep(sunUp, STAR_FADE_DEG, STAR_FADE_END_DEG);
     this.uniforms.uStarVisibility.value = (Number.isFinite(this.weather.starVisibility) ? this.weather.starVisibility : 1.0) * (1 - daylight);
     this.uniforms.uMoonVisibility.value = (Number.isFinite(this.weather.moonVisibility) ? this.weather.moonVisibility : 1.0) * (1 - daylight);
     // The sun is the moon's mirror in the sky: drawn while it is up (daylight),
     // hidden below the horizon. The preset caps it (a storm or eclipse dims the
     // disc); daylight is the day/night gate both bodies share.
     this.uniforms.uSunVisibility.value = THREE.MathUtils.clamp(
       (Number.isFinite(this.weather.sunVisibility) ? this.weather.sunVisibility : 1.0) * daylight,
       0,
       1,
     );
     this.uniforms.uNightAmbient.value = Number.isFinite(this.weather.nightAmbient) ? this.weather.nightAmbient : 1.0;
     const fogColor = this.weather.fogColor instanceof THREE.Color ? this.weather.fogColor : new THREE.Color(0x05070e);
     (this.uniforms.uSkyTop.value as THREE.Color).copy(this.weather.skyTop instanceof THREE.Color ? this.weather.skyTop : new THREE.Color(0x03040a));
     (this.uniforms.uSkyHorizon.value as THREE.Color).copy(this.weather.skyHorizon instanceof THREE.Color ? this.weather.skyHorizon : new THREE.Color(0x05070e));
     (this.uniforms.uFogColor.value as THREE.Color).copy(fogColor);

    // Night tandem override: ease the dome's gradient from its own weather preset
    // toward the world's horizon colour, so the sky dome and the world's FogExp2
    // share one horizon at night and the presets stay the authored value by day.
    if (this.nightSkyTop && this.nightSkyHorizon && this.nightFactor > 0) {
      (this.uniforms.uSkyTop.value as THREE.Color).lerp(this.nightSkyTop, this.nightFactor);
      (this.uniforms.uSkyHorizon.value as THREE.Color).lerp(this.nightSkyHorizon, this.nightFactor);
      (this.uniforms.uFogColor.value as THREE.Color).lerp(this.nightSkyHorizon, this.nightFactor);
    }

    // Star anti-aliasing: one pixel of arc, derived from the live camera. Written
    // every frame (a resolution change or an fov change must not leave the star
    // sizes stale — the dome has no resize event of its own).
    (this.uniforms.uPixelArc.value as number) = this.computePixelArc(camera);
  }

  /**
   * Build the hub backdrop cylinder once: a camera-anchored cylinder skybox
   * showing the authored variant panorama, drawn in the 3D pass behind the
   * terrain. Generated lazily on first hub frame and cached. The cylinder
   * does NOT rotate with the camera (static under look-around), so it stays
   * locked to the world and never jitters or drifts. Its UVs wrap the panorama
   * texture once around the circumference, so turning the camera pans the
   * authored scene across the viewport.
   */
  private ensureBackdropCylinder(variant: BackdropVariant): void {
    if (!this.getScene()) return;
    if (!this.backdropCylinder) {
      let texture: THREE.Texture | null = null;
      try {
        const { texture: t } = generateBackdropVariantPanorama({ variant });
        texture = t;
      } catch {
        // Canvas/rasterization unavailable (e.g. non-browser test env): leave the
        // procedural dome visible rather than crash the frame.
        return;
      }
      this.backdropTexture = texture;
      const material = new THREE.MeshBasicMaterial({
        map: texture,
        depthTest: false,
        depthWrite: false,
        transparent: false,
        side: THREE.DoubleSide,
      });
      this.backdropMaterial = material;
      const geometry = new THREE.CylinderGeometry(
        DEFAULT_SKY_RADIUS,
        DEFAULT_SKY_RADIUS,
        DEFAULT_SKY_RADIUS * 2,
        32,
        1,
      );
      this.backdropCylinder = new THREE.Mesh(geometry, material);
      this.backdropCylinder.frustumCulled = false;
      this.backdropCylinder.renderOrder = -2000;
      this.backdropCylinder.name = 'backdrop_sky';
      this.backdropCylinder.userData.backdropVariant = variant;
      this.getScene()!.add(this.backdropCylinder);
      this.backdropVariant = variant;
      return;
    }

    if (this.backdropVariant !== variant) {
      try {
        const { texture: t } = generateBackdropVariantPanorama({ variant });
        this.backdropTexture?.dispose();
        this.backdropTexture = t;
        if (this.backdropMaterial) {
          (this.backdropMaterial as THREE.MeshBasicMaterial).map = t;
          this.backdropMaterial.needsUpdate = true;
        }
        this.backdropVariant = variant;
        if (this.backdropCylinder) this.backdropCylinder.userData.backdropVariant = variant;
      } catch {
        // Keep the current texture rather than blank the sky on a rasterization failure.
      }
    }
  }

  /**
   * Radians per screen pixel at the dome centre, from the live camera.
   *
   * Derived rather than read from `fwidth` because GLSL ES 1.00 needs an
   * extension for derivatives and this engine's shader stack does not enable one.
   * Non-perspective cameras fall back to a nominal fov; a missing viewport falls
   * back to 1080 lines.
   */
  private computePixelArc(camera: THREE.Camera | null): number {
    const height = this.viewportHeight > 0 ? this.viewportHeight : 1080;
    const perspective = camera as THREE.PerspectiveCamera | null;
    const isPerspective = perspective !== null && perspective.isPerspectiveCamera === true;
    const fovRad = isPerspective && Number.isFinite(perspective.fov) && perspective.fov > 1
      ? THREE.MathUtils.degToRad(perspective.fov)
      : FALLBACK_FOV_RAD;
    const arc = (2 * Math.tan(fovRad / 2)) / height;
    return THREE.MathUtils.clamp(arc, PIXEL_ARC_RANGE.min, PIXEL_ARC_RANGE.max);
  }

  /**
   * Night sky override from the world-lighting tandem. `nightFactor` is 0 by day
   * (the weather presets are used verbatim) and 1 at full night (the tandem's
   * near-black horizon/zenith replace them). Passing 0 with any colours clears
   * the override.
   *
   * The runtime calls this with the SAME horizon colour it writes into
   * `scene.background` and `scene.fog`, which is the whole point: one horizon
   * value, two consumers.
   */
  setNightSky(top: THREE.Color, horizon: THREE.Color, nightFactor: number): void {
    const factor = Number.isFinite(nightFactor) ? THREE.MathUtils.clamp(nightFactor, 0, 1) : 0;
    if (factor <= 0) {
      this.nightSkyTop = null;
      this.nightSkyHorizon = null;
      this.nightFactor = 0;
      return;
    }
    this.nightSkyTop = top;
    this.nightSkyHorizon = horizon;
    this.nightFactor = factor;
    if (this.uniforms) this.update(this.timeSource ? this.timeSource() : this.accumulatedSeconds);
  }

  /** Set the authoritative time-of-day fraction (0..1). Feeds sun/moon placement. */
  setTimeOfDay(timeOfDay: number): void {
    if (Number.isFinite(timeOfDay)) this.timeOfDay = timeOfDay;
    if (this.uniforms) this.update(this.timeSource ? this.timeSource() : this.accumulatedSeconds);
  }

  /** Alias for {@link setTimeOfDay}; satisfies the {@link AtmosphericSkySink} contract. */
  applyTimeOfDay(timeOfDay: number): void {
    this.setTimeOfDay(timeOfDay);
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

  /** Put the dome on a caller-owned render layer, such as an isolated minigame layer. */
  setLayer(layer: number): void {
    if (!Number.isInteger(layer) || layer < 0 || layer > 31) {
      throw new RangeError(`[AtmosphericSkyCoordinator] Invalid render layer: ${layer}`);
    }
    this.mesh?.layers.set(layer);
  }

  /** Alias for {@link setWeather}; satisfies the {@link AtmosphericSkySink} contract. */
  applyWeather(id: WeatherPresetId): void {
    this.setWeather(id);
  }

  /** Apply eclipse amount; satisfies the {@link AtmosphericSkySink} contract. */
  applyEclipse(amount: number): void {
    this.setEclipse(amount);
  }

  /** Optionally set the framebuffer resolution (used for dither + star support). */
  setResolution(width: number, height: number): void {
    this.viewportHeight = Number.isFinite(height) ? Math.max(1, height) : 0;
    if (this.uniforms) {
      (this.uniforms.uResolution.value as THREE.Vector2).set(
        Math.max(1, width),
        Math.max(1, height),
      );
      (this.uniforms.uPixelArc.value as number) = this.computePixelArc(this.getCamera());
    }
  }

  /**
   * Idempotent teardown. Unregisters the frame loop, removes the mesh, and
   * releases the geometry + material so nothing is orphaned. Safe to call twice.
   */
  isDisposed(): boolean {
    return this.disposed;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.unregisterFrame) {
      this.unregisterFrame();
      this.unregisterFrame = null;
    }
    const scene = this.getScene();
    if (this.mesh && scene) scene.remove(this.mesh);
    if (this.backdropCylinder && scene) scene.remove(this.backdropCylinder);
    this.backdropCylinder?.geometry?.dispose();
    (this.backdropCylinder?.material as THREE.Material | undefined)?.dispose();
    this.backdropTexture?.dispose();
    this.backdropCylinder = null;
    this.backdropMaterial = null;
    this.backdropTexture = null;
    this.backdropVariant = null;
    this.geometry?.dispose();
    this.material?.dispose();
    this.mesh = null;
    this.geometry = null;
    this.material = null;
    this.uniforms = null;
  }
}
