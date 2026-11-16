/**
 * VisualStyle
 * PS1-horror visual style system.
 *
 * Applies fog, pixelation, limited draw distance, and flat-shading to achieve
 * a PS1-era horror demake aesthetic. All effects are applied through this system
 * rather than by modifying individual entity meshes.
 *
 * Pixelation uses canvas CSS scaling (image-rendering: pixelated) — the renderer
 * draws at a low internal resolution; the browser stretches the canvas up using
 * nearest-neighbour interpolation. No render-target compositing required.
 *
 * Usage:
 *   import { initVisualStyle, PRESETS } from './systems/VisualStyle';
 *
 *   const style = initVisualStyle(scene, camera, renderer, PRESETS.ps1Horror);
 *   onUpdate((dt) => style.update(dt));          // fog pulsing, etc.
 *
 * Resize needs NO wiring from the caller. The constructor observes this class's own
 * canvas and calls {@link VisualStyle.onResize} itself; `dispose()` disconnects it.
 * The `window.addEventListener('resize', ...)` line this header used to advertise
 * was never written anywhere, and the one method that owned the pixelated canvas
 * box therefore had no caller at all.
 */

import * as THREE from 'three';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

// ─── Interfaces ───────────────────────────────────────────────────────────────

export type FogType = 'exponential' | 'linear';

/**
 * Every fog kind this module can build.
 *
 * Enumerated so that the RESIDUAL is nameable: a fog kind that is not on this
 * list is refused (see {@link buildFog}) rather than being given the semantics
 * of whichever branch happened to be written last.
 */
export const FOG_TYPES: readonly FogType[] = ['exponential', 'linear'];

export interface FogParams {
  /** Whether scene fog is active. */
  enabled: boolean;
  /** 'exponential' = THREE.FogExp2; 'linear' = THREE.Fog. */
  type: FogType;
  /** Fog color as hex integer, e.g. 0x1a0808. */
  color: number;
  /** Exponential fog density (only used when type = 'exponential'). */
  density?: number;
  /** Linear fog near plane (only used when type = 'linear'). */
  near?: number;
  /** Linear fog far  plane (only used when type = 'linear'). Default = drawDistance. */
  far?: number;
}

export interface PixelationParams {
  /** Enable low-resolution pixelated rendering. */
  enabled: boolean;
  /** Internal render width in pixels (e.g. 320). */
  width: number;
  /** Internal render height in pixels (e.g. 240). */
  height: number;
}

export interface FogPulseParams {
  /** Whether the fog density pulses over time. */
  enabled: boolean;
  /** Peak-to-peak amplitude of density oscillation. */
  amplitude: number;
  /** Oscillations per second. */
  frequency: number;
}

export interface VisualStyleConfig {
  fog: FogParams;
  /** Maximum view distance in world units; sets camera.far */
  drawDistance: number;
  pixelation: PixelationParams;
  /** Apply flat-shading to every mesh in the scene for low-poly look. */
  flatShading: boolean;
  fogPulse: FogPulseParams;
}

// ─── Presets ──────────────────────────────────────────────────────────────────

export const PRESETS: Readonly<Record<string, VisualStyleConfig>> = {
  /** Classic PS1 horror — dark exponential fog, heavy pixelation, flat shading. */
  ps1Horror: {
    fog:          { enabled: true, type: 'exponential', color: 0x1a0808, density: 0.08 },
    drawDistance: 60,
    pixelation:   { enabled: true, width: 320, height: 240 },
    flatShading:  true,
    fogPulse:     { enabled: true, amplitude: 0.012, frequency: 0.25 },
  },
  /** Underground dungeon — cooler fog, tight draw distance. */
  dungeon: {
    fog:          { enabled: true, type: 'exponential', color: 0x0a0a1a, density: 0.06 },
    drawDistance: 40,
    pixelation:   { enabled: true, width: 320, height: 240 },
    flatShading:  true,
    fogPulse:     { enabled: false, amplitude: 0.008, frequency: 0.2 },
  },
  /** Outdoor scene — linear horizon fog, longer draw distance. */
  outdoor: {
    fog:          { enabled: true, type: 'linear', color: 0x7aaed6, near: 40, far: 120 },
    drawDistance: 150,
    pixelation:   { enabled: false, width: 320, height: 240 },
    flatShading:  false,
    fogPulse:     { enabled: false, amplitude: 0, frequency: 0 },
  },
  /** No effects — useful for debugging or clean 3D mode. */
  none: {
    fog:          { enabled: false, type: 'exponential', color: 0x000000, density: 0 },
    drawDistance: 1000,
    pixelation:   { enabled: false, width: 1280, height: 720 },
    flatShading:  false,
    fogPulse:     { enabled: false, amplitude: 0, frequency: 0 },
  },
};

// ─── Default resolution to restore on pixelation disable ─────────────────────

interface NativeResolution { width: number; height: number }

// ─── VisualStyle class ────────────────────────────────────────────────────────

export class VisualStyle {
  private readonly scene:    THREE.Scene;
  private readonly camera:   THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly canvas:   HTMLCanvasElement;

  private config: VisualStyleConfig;

  // Pixelation tracking
  private _pixelEnabled: boolean = false;
  private _nativeRes: NativeResolution = { width: window.innerWidth, height: window.innerHeight };
  /**
   * Scoped to this class's own canvas. Element-scoped rather than a `window`
   * listener because the box can change without `resize` firing — see
   * {@link onResize}.
   */
  private _canvasObserver: ResizeObserver | null = null;

  // Fog pulsing runtime
  private _fogPulseTime: number = 0;
  private _fogBaseDensity: number = 0.08;

  // Scene-global save/restore. `scene.fog` and `scene.background` are globals,
  // exactly like the login vista treats them: save by reference on start, replace
  // on apply, put back verbatim on stop. Without this, a style that sets the
  // fog and is then torn down leaves its fog in the scene, and the next owner
  // (the main menu, the play world) inherits an atmosphere it never asked for.
  private _savedSceneFog: THREE.Scene['fog'] = null;
  private _savedSceneBackground: THREE.Scene['background'] = null;
  private _stateSaved = false;

  constructor(
    scene:    THREE.Scene,
    camera:   THREE.PerspectiveCamera,
    renderer: THREE.WebGLRenderer,
    config:   Partial<VisualStyleConfig> = {},
  ) {
    this.scene    = scene;
    this.camera   = camera;
    this.renderer = renderer;
    this.canvas   = renderer.domElement;

    // Save the scene globals BEFORE we replace them, so `stop()`/`dispose()`
    // can put them back verbatim. The same shape as `LoginVista.saveState`.
    this._saveState();

    // Deep-merge supplied config over the ps1Horror preset
    this.config = this._mergeConfig(PRESETS.ps1Horror, config);
    this._apply(this.config);
    this._observeCanvasBox();
  }

  /**
   * Watch this class's own canvas for box changes.
   *
   * Guarded because `ResizeObserver` is absent in some non-browser hosts, and a
   * missing observer must degrade to the previous behaviour rather than throw out
   * of a constructor.
   */
  private _observeCanvasBox(): void {
    if (this._canvasObserver) return;
    if (typeof ResizeObserver !== 'function') return;
    this._canvasObserver = new ResizeObserver(() => this.onResize());
    this._canvasObserver.observe(this.canvas);
  }

  // ─── Public API ─────────────────────────────────────────────────────────────

  /** Apply a named preset. */
  applyPreset(name: keyof typeof PRESETS): void {
    const preset = PRESETS[name as string];
    if (!preset) {
      getEngineLogger().warn('VisualStyle', `Unknown preset '${name}'.`);
      return;
    }
    this.applyConfig(preset);
  }

  /** Apply a full config object (partial overrides are allowed). */
  applyConfig(cfg: Partial<VisualStyleConfig>): void {
    this.config = this._mergeConfig(this.config, cfg);
    this._apply(this.config);
  }

  // --- Fog ---

  setFog(params: Partial<FogParams>): void {
    this.config = this._mergeConfig(this.config, { fog: { ...this.config.fog, ...params } });
    this._applyFog(this.config.fog);
  }

  /** Enable slowly-pulsing exponential fog for a breathing, alive atmosphere. */
  setFogPulse(params: Partial<FogPulseParams>): void {
    this.config.fogPulse = { ...this.config.fogPulse, ...params };
    if (this.config.fog.type === 'exponential' && this.scene.fog instanceof THREE.FogExp2) {
      this._fogBaseDensity = this.scene.fog.density;
    }
  }

  // --- Draw distance --------------------------------------------------------

  /** Set camera far clip plane in world units. */
  setDrawDistance(far: number): void {
    this.config.drawDistance = far;
    this._applyDrawDistance(far);
  }

  // --- Pixelation -----------------------------------------------------------

  /**
   * Enable or reconfigure pixelated rendering.
   * The scene is rendered at `width × height` and scaled up via CSS
   * using nearest-neighbour interpolation — classic PS1 look.
   */
  setPixelation(width: number, height: number, enabled: boolean = true): void {
    this.config.pixelation = { enabled, width, height };
    this._applyPixelation(this.config.pixelation);
  }

  // --- Flat shading ---------------------------------------------------------

  /**
   * Traverse the whole scene and apply (or remove) flat shading on every mesh.
   * Safe to call multiple times — idempotent.
   */
  setFlatShading(enabled: boolean): void {
    this.config.flatShading = enabled;
    this._traverseApplyFlatShading(this.scene, enabled);
  }

  /**
   * Apply flat shading to a single mesh.
   * Call this from entity creation code to ensure newly spawned meshes match
   * the style without re-traversing the entire scene.
   */
  applyFlatShadingToMesh(mesh: THREE.Mesh): void {
    this._setFlatOnMesh(mesh, this.config.flatShading);
  }

  // --- Update ---------------------------------------------------------------

  /**
   * Call once per frame from the engine update loop.
   * Drives fog pulsing and any future per-frame visual effects.
   *
   * @param deltaTime  Seconds since last frame.
   */
  update(deltaTime: number): void {
    const pulse = this.config.fogPulse;
    if (
      pulse.enabled &&
      this.config.fog.type === 'exponential' &&
      this.scene.fog instanceof THREE.FogExp2
    ) {
      this._fogPulseTime += deltaTime;
      this.scene.fog.density =
        this._fogBaseDensity +
        Math.sin(this._fogPulseTime * pulse.frequency * Math.PI * 2) * pulse.amplitude;
    }
  }

  // --- Resize ---------------------------------------------------------------

  /**
   * Re-read the viewport and re-assert the canvas box this class owns.
   *
   * This used to be called by nobody. The only mention in the tree was the
   * example in this file's own header comment
   * (`window.addEventListener('resize', () => style.onResize())`), which is the
   * §3 shape exactly: a docblock promising a wiring that does not exist, so a
   * reader takes the method for the thing that keeps the canvas correct.
   *
   * Two things were silently wrong because of it:
   *
   *  - `_nativeRes` was only ever written by `_enablePixelation`, from the window
   *    at construction time. `_disablePixelation` restores the canvas from
   *    `_nativeRes`, so toggling pixelation off after the window had moved put the
   *    canvas back at its boot-time size.
   *  - Nothing re-asserted the `100vw`/`100vh` box, so it depended entirely on
   *    every other owner of that element declining to touch it.
   *
   * It is now driven by a `ResizeObserver` on this class's OWN canvas rather than
   * a fourth `window` listener. Element-scoped is the point: the transitions that
   * make `innerWidth/innerHeight` and the layout viewport disagree — pinch-zoom,
   * browser zoom, `fullscreenchange` — resize the element without anything here
   * being told, and a window-level event is not the signal for them.
   */
  onResize(width?: number, height?: number): void {
    const w = width  ?? window.innerWidth;
    const h = height ?? window.innerHeight;

    this._nativeRes = { width: w, height: h };

    if (this._pixelEnabled) {
      // The retro buffer stays at its authored size and the box keeps tracking the
      // viewport, so there is nothing to resize — but the native resolution is
      // refreshed above, which is what makes a later `_disablePixelation` land on
      // the CURRENT window instead of the one from construction.
      this._assertPixelCanvasBox();
      return;
    }

    this.renderer.setSize(w, h, /* updateStyle = */ false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // --- Config access --------------------------------------------------------

  getConfig(): Readonly<VisualStyleConfig> {
    return this.config;
  }

  isPixelated(): boolean {
    return this._pixelEnabled;
  }

  // --- Scene-global save / restore -----------------------------------------

  /** Save the scene globals we are about to replace, by reference. */
  private _saveState(): void {
    if (this._stateSaved) return;
    this._savedSceneFog = this.scene.fog;
    this._savedSceneBackground = this.scene.background;
    this._stateSaved = true;
  }

  /**
   * (Re)apply the current config. Saves state first if it has not been saved,
   * so a fresh `start()` after a `stop()` does not clobber the original globals.
   */
  start(): void {
    this._saveState();
    this._apply(this.config);
  }

  /**
   * Put the scene globals back verbatim. The style no longer owns them after this.
   */
  stop(): void {
    if (!this._stateSaved) return;
    this.scene.fog = this._savedSceneFog;
    this.scene.background = this._savedSceneBackground;
    this._savedSceneFog = null;
    this._savedSceneBackground = null;
    this._stateSaved = false;
  }

  // --- Cleanup --------------------------------------------------------------

  dispose(): void {
    // Put the scene globals back BEFORE tearing down the rest, so a disposed
    // style does not leave its fog in the scene for the next owner to inherit.
    this.stop();
    // Disconnect BEFORE dropping the pixelation state, so a queued callback
    // cannot re-enter `onResize` against a half-torn-down instance.
    this._canvasObserver?.disconnect();
    this._canvasObserver = null;
    if (this._pixelEnabled) this._disablePixelation();
  }

  // ─── Private helpers ─────────────────────────────────────────────────────

  private _apply(cfg: VisualStyleConfig): void {
    this._applyFog(cfg.fog);
    this._applyDrawDistance(cfg.drawDistance);
    this._applyPixelation(cfg.pixelation);
    if (cfg.flatShading) this._traverseApplyFlatShading(this.scene, true);
    // Seed fog pulse baseline
    if (cfg.fog.type === 'exponential') {
      this._fogBaseDensity = cfg.fog.density ?? 0.08;
      this._fogPulseTime   = 0;
    }
  }

  // --- Fog -----------------------------------------------------------------

   private _applyFog(params: FogParams | null | undefined): void {
      if (!params || !params.enabled) {
        this.scene.fog = null;
        // Clear color black when fog is disabled.
        this.scene.background = new THREE.Color(0x000000);
        return;
      }

      const color = Number.isFinite(params.color as number) ? params.color : 0x000000;

      // Enumerate every kind this module can build. A kind outside the set is
      // refused — not given the semantics of whichever branch was written last.
      // The residual returns null-equivalent (we leave scene.fog alone) and logs,
      // so an unrecognised value cannot silently become a DIFFERENT constructed
      // fog (the `type-discriminating-catch-all-else` shape).
      if (params.type === 'linear') {
        this.scene.fog = new THREE.Fog(
          color,
          Number.isFinite(params.near as number) ? (params.near as number) : 10,
          Number.isFinite(params.far as number) ? (params.far as number) : this.config.drawDistance,
        );
      } else if (params.type === 'exponential') {
        const density = Number.isFinite(params.density as number) ? (params.density as number) : 0.08;
        this.scene.fog = new THREE.FogExp2(color, density);
        this._fogBaseDensity = density;
      } else {
        // Unknown kind: leave the fog alone and make it observable.
        getEngineLogger().warn('VisualStyle', `Unknown fog type '${params.type}'; fog left unchanged.`);
        return;
      }

      // Match scene background to fog color for seamless horizon
      this.scene.background = new THREE.Color(color);
    }

  // --- Draw distance -------------------------------------------------------

  private _applyDrawDistance(far: number): void {
    this.camera.far = far;
    this.camera.updateProjectionMatrix();
  }

  // --- Pixelation ----------------------------------------------------------

  private _applyPixelation(params: PixelationParams): void {
    if (params.enabled) {
      this._enablePixelation(params.width, params.height);
    } else {
      this._disablePixelation();
    }
  }

  private _enablePixelation(w: number, h: number): void {
    // Store current native resolution before we change things
    this._nativeRes = {
      width:  window.innerWidth,
      height: window.innerHeight,
    };

    // Draw at the target (low) resolution — do NOT update CSS size.
    this.renderer.setSize(w, h, /* updateStyle = */ false);

    this._assertPixelCanvasBox();

    // Fix camera aspect for the low-res dimensions
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();

    this._pixelEnabled = true;
  }

  /**
   * The one place the pixelated canvas box is written.
   *
   * `100vw`/`100vh` rather than a pixel count, because viewport units track the
   * viewport by themselves. That is the property the pixel value lacked: this
   * element's box has to agree with the `position: fixed; inset: 0` overlays the
   * reticle and the hit marker live in, and a frozen pixel count agrees only until
   * the next thing that moves the viewport.
   */
  private _assertPixelCanvasBox(): void {
    this.canvas.style.width          = '100vw';
    this.canvas.style.height         = '100vh';
    this.canvas.style.imageRendering = 'pixelated';
  }

  private _disablePixelation(): void {
    if (!this._pixelEnabled) return;

    const { width, height } = this._nativeRes;
    // `updateStyle = false`: the box belongs to CSS. Writing a pixel count here
    // re-creates the second owner described in `Renderer.setSafeRendererSize`,
    // and clearing the inline declarations immediately afterwards is how that
    // owner used to win and lose in the same call.
    this.renderer.setSize(width, height, /* updateStyle = */ false);

    this.canvas.style.width          = '';
    this.canvas.style.height         = '';
    this.canvas.style.imageRendering = '';

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();

    this._pixelEnabled = false;
  }

  // --- Flat shading helpers ------------------------------------------------

  private _traverseApplyFlatShading(root: THREE.Object3D, enabled: boolean): void {
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) this._setFlatOnMesh(obj, enabled);
    });
  }

  private _setFlatOnMesh(mesh: THREE.Mesh, flatShading: boolean): void {
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const mat of mats) {
      if ('flatShading' in mat) {
        (mat as THREE.MeshLambertMaterial).flatShading = flatShading;
        mat.needsUpdate = true;
      }
    }
  }

  // --- Config merge --------------------------------------------------------

  private _mergeConfig(
    base: VisualStyleConfig,
    overrides: Partial<VisualStyleConfig>,
  ): VisualStyleConfig {
    return {
      fog:          { ...base.fog,          ...overrides.fog },
      drawDistance: overrides.drawDistance  ?? base.drawDistance,
      pixelation:   { ...base.pixelation,   ...overrides.pixelation },
      flatShading:  overrides.flatShading   ?? base.flatShading,
      fogPulse:     { ...base.fogPulse,     ...overrides.fogPulse },
    };
  }
}

// ─── Module-level singleton ───────────────────────────────────────────────────

let _instance: VisualStyle | null = null;

/**
 * Create and store a singleton VisualStyle instance.
 * Subsequent calls to `getVisualStyle()` return the same instance.
 */
export function initVisualStyle(
  scene:    THREE.Scene,
  camera:   THREE.PerspectiveCamera,
  renderer: THREE.WebGLRenderer,
  config?:  Partial<VisualStyleConfig>,
): VisualStyle {
  _instance = new VisualStyle(scene, camera, renderer, config);
  return _instance;
}

/** Retrieve the singleton VisualStyle created by `initVisualStyle`. */
export function getVisualStyle(): VisualStyle | null {
  return _instance;
}
