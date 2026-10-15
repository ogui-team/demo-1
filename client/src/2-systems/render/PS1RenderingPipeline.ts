import * as THREE from 'three';
import { getRuntimePerformanceMode, RuntimePerformanceMode } from '@engine/1-kernel/core/public-api';
import { getCamera, getProjectionPolicyConfig } from './Camera';
import { beginGpuFrame, endGpuFrame } from './GpuTimer';
import type { RenderOriginShift } from './world/RenderOriginShift';
import {
  offsetEntityRootForRenderWindow,
  restoreEntityRootAfterRenderWindow,
} from './world/EntityRootOriginOffset';
import {
  createLookMaterial,
  DEFAULT_CRUNCHY_SETTINGS,
  type CrunchyLookSettings,
  type RenderLook,
} from './world/CompositeLooks';
import { collectExternalRenderPasses, renderWorldFrameInto } from './world/WorldFrameStage';
import { createShockwaveUniforms, updateShockwaves, writeShockwaveUniforms, type ShockwaveUniforms } from './ShockwaveRegistry';
import {
  createBloodSplatUniforms,
  setDepthReconstructionAvailable,
  updateBloodSplats,
  writeBloodSplatUniforms,
  type BloodSplatUniforms,
} from './BloodSplatField';

/**
 * PS1 Rendering Pipeline
 * Comprehensive post-processing and rendering effects for PS1-style aesthetics
 * Includes:
 * - Resolution scaling (internal render to lower res, upscale to screen)
 * - Color quantization (reduce color depth)
 * - Dithering (simulates old rendering)
 * - Depth-based fog integration
 */

export interface PS1PipelineConfig {
  // Resolution scaling
  enableResolutionScaling?: boolean;
  internalResolutionScale?: number; // 0.5 = half resolution

  // Color quantization
  enableColorQuantization?: boolean;
  colorBits?: number; // Bits per channel (e.g., 5 for 15-bit color)

  // Dithering
  enableDithering?: boolean;
  ditheringIntensity?: number;

  // Fog
  enableDepthFog?: boolean;
  fogIntensity?: number;

  // Film grain
  enableFilmGrain?: boolean;
  filmGrainIntensity?: number;

  // Vignette
  enableVignette?: boolean;
  vignetteIntensity?: number;
}

// ─── Helpers ────────────────────────────────────────────────────────────

/**
 * Drop explicitly-undefined keys from a partial override.
 *
 * Spreading a partial that carries `enableDithering: undefined` would otherwise
 * write `undefined` over a perfectly good default, and the pipeline's config is
 * typed `Required<…>`, so the mistake would not surface until a feature silently
 * stopped working.
 */
/**
 * Reused for the composite's drawing-buffer read, so the crunchy look's pixel
 * grid costs no allocation per frame — the frame loop allocates nothing.
 */
const compositeSizeScratch = new THREE.Vector2(1, 1);

function stripUndefined(source: PS1PipelineConfig): Partial<PS1PipelineConfig> {
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(source)) {
    const value = (source as unknown as Record<string, unknown>)[key];
    if (value !== undefined) result[key] = value;
  }
  return result as Partial<PS1PipelineConfig>;
}

/**
 * A depth attachment sized to match a colour buffer.
 *
 * `UnsignedIntType` with a `DepthFormat` gives 24 bits of depth, which is what the
 * reconstruction needs: at 16 bits a pixel far from the camera reconstructs to a
 * position metres away from where it is, and a splat painted on the wrong surface
 * is worse than no splat.
 *
 * `NearestFilter` on both axes, and no compare function: this is a data texture
 * being read exactly, not a shadow map being sampled with hardware comparison.
 */
function createSplatDepthTexture(width: number, height: number): THREE.DepthTexture {
  const texture = new THREE.DepthTexture(width, height);
  texture.format = THREE.DepthFormat;
  texture.type = THREE.UnsignedIntType;
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  return texture;
}

export class PS1RenderingPipeline {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.Camera;

  // Configuration
  private config: Required<PS1PipelineConfig>;

  // Render targets for resolution scaling
  private renderTarget: THREE.WebGLRenderTarget | null = null;
  private scaledRenderTarget: THREE.WebGLRenderTarget | null = null;

  // The looks. One material each, all three on ONE composite quad — a look is
  // the last pass, not a second frame architecture. See CompositeLooks.
  private lookMaterials!: Record<RenderLook, THREE.ShaderMaterial>;
  private look: RenderLook = 'ps1';
  private crunchySettings: CrunchyLookSettings = { ...DEFAULT_CRUNCHY_SETTINGS };
  private compositeMesh: THREE.Mesh | null = null;
  private compositeScene: THREE.Scene | null = null;
  private compositeCamera: THREE.OrthographicCamera | null = null;

  // Tracking
  private time: number = 0;
  private enabled: boolean = true;

  constructor(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    config: PS1PipelineConfig = {}
  ) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;

    const mode = getRuntimePerformanceMode();
    const stableOrRelease = mode !== RuntimePerformanceMode.DEV;

    // Set defaults
    this.config = {
      enableResolutionScaling: config.enableResolutionScaling !== false,
      internalResolutionScale: config.internalResolutionScale ?? (stableOrRelease ? 0.35 : 0.5),
      enableColorQuantization: config.enableColorQuantization !== false,
      colorBits: config.colorBits ?? 5,
      enableDithering: config.enableDithering !== false,
      ditheringIntensity: config.ditheringIntensity ?? (stableOrRelease ? 0.12 : 0.3),
      enableDepthFog: config.enableDepthFog !== false,
      fogIntensity: config.fogIntensity ?? 0.8,
      enableFilmGrain: config.enableFilmGrain ?? !stableOrRelease,
      filmGrainIntensity: config.filmGrainIntensity ?? 0.08,
      enableVignette: config.enableVignette !== false,
      vignetteIntensity: config.vignetteIntensity ?? (stableOrRelease ? 0.25 : 0.6),
    };

    this.initialize();

    // Whether the blood pass can run at all, decided ONCE from the projection
    // policy rather than per frame. The reconstruction turns a stored depth back
    // into a clip Z with the ordinary formula, which is wrong under logarithmic
    // depth — and reading it per frame would mean the splats silently stopped
    // matching the geometry on exactly the machines that opted into that policy.
    // Asked here because this is the first point in the pipeline where the policy
    // is in scope; `Renderer.initRenderer` sets it before any of this runs.
    setDepthReconstructionAvailable(
      getProjectionPolicyConfig().logarithmicDepthBuffer !== true,
    );
  }

  private initialize(): void {
    // Setup render targets for resolution scaling
    if (this.config.enableResolutionScaling) {
      const { width: viewportWidth, height: viewportHeight } = this.getSafeViewportSize();
      const width = Math.max(1, Math.floor(viewportWidth * this.config.internalResolutionScale));
      const height = Math.max(1, Math.floor(viewportHeight * this.config.internalResolutionScale));

      this.renderTarget = new THREE.WebGLRenderTarget(width, height, {
        format: THREE.RGBAFormat,
        type: THREE.UnsignedByteType,
        magFilter: THREE.NearestFilter,
        minFilter: THREE.NearestFilter,
      });

      // One depth attachment for the world pass. Resolution-scaled, because it has
      // to line up with the colour buffer it belongs to — a depth texture at a
      // different size reconstructs every pixel against the wrong surface, which
      // looks like blood smeared several metres off its actual geometry.
      this.renderTarget.depthTexture = createSplatDepthTexture(width, height);
      this.renderTarget.depthBuffer = true;

      this.scaledRenderTarget = new THREE.WebGLRenderTarget(viewportWidth, viewportHeight, {
        format: THREE.RGBAFormat,
        type: THREE.UnsignedByteType,
        magFilter: THREE.NearestFilter, // Keep pixelated when upscaling
        minFilter: THREE.NearestFilter,
      });
    }

    // Setup composite shader material
    this.setupComposite();
  }

  private setupComposite(): void {
    this.lookMaterials = {
      raw: createLookMaterial('raw', this.crunchySettings),
      ps1: createLookMaterial('ps1', this.crunchySettings),
      crunchy: createLookMaterial('crunchy', this.crunchySettings),
    };
    // The config values win over the module defaults on construction, so a
    // pipeline built with non-default settings starts with them applied to
    // every look — the old code seeded the single material the same way.
    this.pushPs1Uniforms();

    this.compositeScene = new THREE.Scene();
    this.compositeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const geometry = new THREE.PlaneGeometry(2, 2);
    this.compositeMesh = new THREE.Mesh(geometry, this.lookMaterials[this.look]);
    this.compositeScene.add(this.compositeMesh);
  }

  /**
   * Render the scene with full PS1 pipeline
   *
   * THE FIRST-PERSON LAYER IS Drawn HERE, NOT IN `Renderer.render()`.
   *
   * `Renderer.render()` looks like the frame, but it is not: the render loop
   * registered in `EngineBootstrapCore` calls this method (or the CrunchyModern
   * branch) directly, and never goes through it. Wiring the viewmodel pass into
   * `Renderer.render()` alone would compile, type-check, and never draw a single
   * weapon.
   *
   * Placement in each branch is the same and is not negotiable: immediately
   * after the 3D world, immediately before the 2D passes. The 2D passes clear
   * the depth buffer and composite over the frame, so the weapon has to be
   * under them; and the weapon's own pass clears the depth buffer again, so it
   * has to be after the world.
   */
  render(): void {
    // Origin-rebase window. Open the world→render-space shift for exactly the
    // duration of the frame and close it again in `finally`.
    //
    // This is the LIVE render path: per the note below, the loop registered in
    // `EngineBootstrapCore` calls this method directly and never goes through
    // `Renderer.render()`. A shift installed anywhere else would be correct
    // code that never executes.
    //
    // The shift is applied around the WHOLE frame, not just the 3D world pass,
    // because the viewmodel layer and the 2D passes all read the same camera —
    // rebasing only the world pass would put the first-person weapon at a
    // different origin than the world it is held in front of.
    const activeCamera = getCamera() ?? this.camera;
    const origin = this.renderOrigin;
    if (origin !== null) {
      origin.beginRenderFrame(activeCamera);
    }
    // Entity meshes are world-space children of `entityRoot`, so the group
    // takes the window's `-origin` translation alongside the camera. Shared
    // with `Renderer.render()` and the CrunchyModern branch through
    // `EntityRootOriginOffset` — see that module for why three hand-written
    // copies let the third path miss it.
    const displacedEntityRoot = offsetEntityRootForRenderWindow(this.scene, origin);
    // GPU-timer bracket. Deliberately the OUTERMOST thing here: this pipeline
    // issues several `render()` calls of its own (world, viewmodel, 2D layers,
    // then the fullscreen composite), and a query opened around only the world
    // pass would report a number that has nothing to do with what the frame
    // costs. `GpuTimer` also nests safely, so the bracket in `Renderer.render()`
    // becomes a no-op if this path ever calls it.
    beginGpuFrame();
    try {
      this.renderFrame();
    } finally {
      endGpuFrame();
      if (origin !== null) {
        restoreEntityRootAfterRenderWindow(displacedEntityRoot);
        origin.endRenderFrame(activeCamera);
      }
    }
  }

  /**
   * Binds the floating-origin shifter. Set by the bootstrap layer; never a
   * module singleton, so two runtimes in one process cannot interfere.
   *
   * Nullable on purpose: with no origin bound this pipeline behaves exactly as
   * before, which is what keeps the default build bit-identical until the
   * rebase is switched on deliberately.
   */
  setRenderOrigin(origin: RenderOriginShift | null): void {
    this.renderOrigin = origin;
  }

  private renderOrigin: RenderOriginShift | null = null;

  private renderFrame(): void {
    const activeCamera = getCamera() ?? this.camera;
    // Collected once for the frame — the collection walks the system registry.
    const externalPasses = collectExternalRenderPasses();
    if (!this.enabled) {
      // Bypass pipeline — render scene directly
      renderWorldFrameInto({
        renderer: this.renderer,
        scene: this.scene,
        activeCamera,
        renderOrigin: this.renderOrigin,
        target: null,
        externalPasses,
      });
      return;
    }
    // Store original render target
    const originalRenderTarget = this.renderer.getRenderTarget();

    let sourceRenderTarget: THREE.WebGLRenderTarget | null = null;

    // Step 1: Render to lower resolution if enabled
    if (this.config.enableResolutionScaling && this.renderTarget) {
      renderWorldFrameInto({
        renderer: this.renderer,
        scene: this.scene,
        activeCamera,
        renderOrigin: this.renderOrigin,
        target: this.renderTarget,
        externalPasses,
      });
      sourceRenderTarget = this.renderTarget;
    } else {
      // Render at full resolution but to a render target for post-processing
      if (this.scaledRenderTarget) {
        renderWorldFrameInto({
          renderer: this.renderer,
          scene: this.scene,
          activeCamera,
          renderOrigin: this.renderOrigin,
          target: this.scaledRenderTarget,
          externalPasses,
        });
        sourceRenderTarget = this.scaledRenderTarget;
      } else {
        // Fallback: Just render directly
        renderWorldFrameInto({
          renderer: this.renderer,
          scene: this.scene,
          activeCamera,
          renderOrigin: this.renderOrigin,
          target: null,
          externalPasses,
        });
        return;
      }
    }

    // Step 2: Apply post-processing effects
    const activeMaterial = this.activeCompositeMaterial();
    if (activeMaterial && this.compositeMesh && this.compositeScene && this.compositeCamera) {
      // Set the source texture
      activeMaterial.uniforms.uTexture.value = sourceRenderTarget?.texture || null;
      activeMaterial.uniforms.uTime.value = this.time;
      // The crunchy look's pixel grid is defined in TEXELS, so it needs the
      // drawing buffer's real size rather than the logical one — the composite
      // covers the whole backbuffer, and a grid sized against the CSS pixels
      // would snap to the wrong blocks on any devicePixelRatio but 1.
      const drawingSize = this.renderer.getDrawingBufferSize(compositeSizeScratch);
      activeMaterial.uniforms.uResolution.value.set(drawingSize.x, drawingSize.y);
      // Written here, immediately before the composite draw, because the wave
      // centres and radii are expressed in THIS camera's terms. A value projected
      // against last frame's camera would bend the wrong part of the screen
      // exactly when the player turns.
      // The material's uniform bag is an index-signature type with no knowledge of the
      // keys the shader declares, so this needs the two-step cast. A single-step
      // cast is rejected: `IUniform<any>` is too loose to be assignable to a
      // specific shape, and pretending otherwise is what TS2352 is for.
      writeShockwaveUniforms(
        activeMaterial.uniforms as unknown as ShockwaveUniforms,
        activeCamera,
      );
      // Same placement rule as the shockwaves, plus one more thing this one needs:
      // the depth texture belongs to the target the WORLD was just rendered into,
      // so it can only be bound after the source target is known and must be
      // released if the composite is reached without one.
      const splatUniforms = activeMaterial.uniforms as unknown as BloodSplatUniforms;
      splatUniforms.uDepthTexture.value = sourceRenderTarget?.depthTexture ?? null;
      writeBloodSplatUniforms(splatUniforms, activeCamera);

      // Resolution-scaled path can composite directly to the backbuffer.
      this.renderer.setRenderTarget(null);

      this.renderer.render(this.compositeScene, this.compositeCamera);
    }

    // Restore original render target
    this.renderer.setRenderTarget(originalRenderTarget);
  }

  /**
   * Update pipeline
   */
  update(deltaTime: number): void {
    this.time += deltaTime;
    // Advanced here rather than at the trigger site because a wave is a
    // RENDER-LENGTH effect: it has to keep expanding for as long as it is on
    // screen, and the trigger site knows nothing about frames.
    //
    // Note this takes the SCALED delta. Under a bullet-time stall a pressure
    // wave slowing to a fifth of speed is correct — the whole picture is
    // stretching, and a shockwave that outran it would be the one thing in the
    // frame that refused to.
    updateShockwaves(deltaTime);
    // Splats age on the same scaled delta. A blood pool that dries while the world
    // is in bullet time would be the one thing in the frame that refused to.
    updateBloodSplats(deltaTime);
  }

  /**
   * Handle window resize
   */
  onWindowResize(): void {
    if (!this.config.enableResolutionScaling) return;

    const { width: viewportWidth, height: viewportHeight } = this.getSafeViewportSize();
    const width = Math.max(1, Math.floor(viewportWidth * this.config.internalResolutionScale));
    const height = Math.max(1, Math.floor(viewportHeight * this.config.internalResolutionScale));

    if (this.renderTarget) {
      this.renderTarget.setSize(width, height);
    }

    if (this.scaledRenderTarget) {
      this.scaledRenderTarget.setSize(viewportWidth, viewportHeight);
    }
  }

  private getSafeViewportSize(): { width: number; height: number } {
    const width = Number.isFinite(window.innerWidth) && window.innerWidth > 0 ? window.innerWidth : 1;
    const height = Number.isFinite(window.innerHeight) && window.innerHeight > 0 ? window.innerHeight : 1;
    return { width: Math.max(1, Math.floor(width)), height: Math.max(1, Math.floor(height)) };
  }

  /**
   * Update shader uniforms
   */
  setColorBits(bits: number): void {
    this.config.colorBits = bits;
    this.pushPs1Uniforms();
  }

  setDitheringIntensity(intensity: number): void {
    this.config.ditheringIntensity = intensity;
    this.pushPs1Uniforms();
  }

  setFilmGrainIntensity(intensity: number): void {
    this.config.filmGrainIntensity = intensity;
    this.pushPs1Uniforms();
  }

  setVignetteIntensity(intensity: number): void {
    this.config.vignetteIntensity = intensity;
    this.pushPs1Uniforms();
  }

  setFogIntensity(intensity: number): void {
    this.config.fogIntensity = intensity;
    this.pushPs1Uniforms();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  // ── The look ────────────────────────────────────────────────────────────
  //
  // A look is the last pass, chosen by name, on the one composite quad. It is
  // NOT a second render entry point: everything before the composite — the
  // origin window, the world stage, the 2D passes, the first-person layer — is
  // shared, so a look cannot silently drop any of them, which is what the old
  // separate CrunchyModern pipeline did.

  /** The material this frame composites through. */
  private activeCompositeMaterial(): THREE.ShaderMaterial {
    return this.lookMaterials[this.look];
  }

  /** Push the PS1 look's settings into its material. */
  private pushPs1Uniforms(): void {
    const material = this.lookMaterials.ps1;
    material.uniforms.uColorBits.value = this.config.colorBits;
    material.uniforms.uDitheringIntensity.value = this.config.ditheringIntensity;
    material.uniforms.uFilmGrainIntensity.value = this.config.filmGrainIntensity;
    material.uniforms.uVignetteIntensity.value = this.config.vignetteIntensity;
    material.uniforms.uFogIntensity.value = this.config.fogIntensity;
  }

  /**
   * Select the look, with the composite mesh swapped to its material.
   *
   * The material set is created once at construction, so this is a pointer
   * swap and three uniform reads — no program compile, no allocation, and it
   * is safe mid-session, which is the whole point: the settings panel used to
   * reach a pipeline that was not even the live one.
   */
  setRenderLook(look: RenderLook): void {
    this.look = look;
    if (this.compositeMesh) {
      this.compositeMesh.material = this.lookMaterials[look];
    }
  }

  getRenderLook(): RenderLook {
    return this.look;
  }

  /** The crunchy look's settings, as they are applied. */
  getCrunchySettings(): Readonly<CrunchyLookSettings> {
    return this.crunchySettings;
  }

  /**
   * Tune the crunchy look. Written straight into its own material's uniforms —
   * the crunchy look reads `uPixelSize`/`uColorBits`/`uDitherStrength`, which
   * the PS1 look does not declare, so there is nothing to push to the others.
   */
  setCrunchySettings(settings: Partial<CrunchyLookSettings>): void {
    this.crunchySettings = { ...this.crunchySettings, ...settings };
    const uniforms = this.lookMaterials.crunchy.uniforms;
    uniforms.uPixelSize.value = this.crunchySettings.pixelSize;
    uniforms.uColorBits.value = this.crunchySettings.colorBits;
    uniforms.uDitherStrength.value = this.crunchySettings.ditherStrength;
  }

  /** The effective settings, for a benchmark that has to report what it measured. */
  getConfig(): Readonly<Required<PS1PipelineConfig>> {
    return this.config;
  }

  /**
   * Override any subset of the pipeline settings at runtime.
   *
   * Exists for the cinematic benchmark, and the reason it is a public method
   * rather than a constructor argument is that a benchmark has to change settings
   * *between frames of a running loop*. Constructing a second pipeline per rung
   * would rebuild every render target and every shader program, so each rung would
   * measure first-frame compilation instead of steady-state cost — which on a
   * pipeline this size is not a rounding error, it is the whole number.
   *
   * Uniform-only changes are pushed straight to the composite material. A change
   * to `enableResolutionScaling` or `internalResolutionScale` is different: it
   * changes the SIZE of the offscreen buffer the world is drawn into, so the
   * render targets are rebuilt. That is the only path here that allocates, which
   * is exactly why a benchmark warms up before it samples.
   */
  applyOverrides(overrides: PS1PipelineConfig): void {
    const previousScalingEnabled = this.config.enableResolutionScaling;
    const previousScale = this.config.internalResolutionScale;

    this.config = {
      ...this.config,
      ...stripUndefined(overrides),
    };

    this.pushPs1Uniforms();

    const scalingChanged = previousScalingEnabled !== this.config.enableResolutionScaling
      || Math.abs(previousScale - this.config.internalResolutionScale) > 1e-6;
    if (scalingChanged) {
      this.renderTarget?.dispose();
      this.scaledRenderTarget?.dispose();
      this.renderTarget = null;
      this.scaledRenderTarget = null;
      this.initialize();
    }
  }

  /**
   * Cleanup
   */
  destroy(): void {
    this.renderTarget?.dispose();
    this.scaledRenderTarget?.dispose();
    for (const material of Object.values(this.lookMaterials)) {
      material.dispose();
    }
  }
}

// ─── Active-pipeline registry ───────────────────────────────────────────
//
// A module-level handle, which this package otherwise avoids — but the pipeline
// is constructed inside a bootstrap closure and its configuration is private, so
// without this there is no way for a diagnostic to reach the thing it is
// supposed to be diagnosing. Registered explicitly by the bootstrap and released
// on teardown, rather than self-registering in the constructor: two runtimes in
// one process would otherwise have whichever constructed last silently win.

let activePipeline: PS1RenderingPipeline | null = null;

export function registerActivePipeline(pipeline: PS1RenderingPipeline): void {
  activePipeline = pipeline;
}

/** Identity-checked on release, so a teardown cannot unregister its successor. */
export function unregisterActivePipeline(pipeline: PS1RenderingPipeline): void {
  if (activePipeline === pipeline) activePipeline = null;
}

/**
 * Apply overrides to the live pipeline. Returns false when none is registered,
 * so a caller can say so rather than assume the change took.
 */
export function applyActivePipelineOverrides(overrides: PS1PipelineConfig): boolean {
  if (activePipeline === null) return false;
  activePipeline.applyOverrides(overrides);
  return true;
}

/** The live pipeline's effective settings, or null when there is none. */
export function getActivePipelineConfig(): Readonly<Required<PS1PipelineConfig>> | null {
  if (activePipeline === null) return null;
  return activePipeline.getConfig();
}

/**
 * Select the live pipeline's LOOK.
 *
 * This is what `setGraphicsPipeline` used to do by switching between two
 * entire frame architectures — and what the settings panel's pipeline mode
 * reaches now. False when no pipeline is registered, so a caller can say so
 * rather than assume the change took.
 */
export function applyActivePipelineLook(look: RenderLook): boolean {
  if (activePipeline === null) return false;
  activePipeline.setRenderLook(look);
  return true;
}

/** The live look, or null when there is no registered pipeline. */
export function getActiveRenderLook(): RenderLook | null {
  if (activePipeline === null) return null;
  return activePipeline.getRenderLook();
}

/** Tune the crunchy look on the live pipeline. */
export function applyActiveCrunchySettings(settings: Partial<CrunchyLookSettings>): boolean {
  if (activePipeline === null) return false;
  activePipeline.setCrunchySettings(settings);
  return true;
}
