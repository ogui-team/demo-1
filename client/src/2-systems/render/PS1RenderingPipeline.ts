import * as THREE from 'three';
import { getRuntimePerformanceMode, RuntimePerformanceMode } from '@engine/1-kernel/core/public-api';
import {
  RENDER_PERFORMANCE_BUDGETS,
  RenderBudgetExceededError,
  evaluateRenderBudgets,
  getRenderBudgets,
  type RenderBudgetSample,
  type RenderBudgetViolation,
} from '@engine/1-kernel/core/PerformanceBudgets';
import { FirstStartCalibrator, qualityTierController, type QualityTier } from './QualityTier';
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

  /**
   * The BACKBUFFER scale: the drawing buffer is `viewport × renderScale` and the
   * canvas is CSS-upscaled to the full viewport.
   *
   * `internalResolutionScale` shrinks the WORLD target; this shrinks the whole
   * frame INCLUDING the composite (the only full-res pass). On a fill-bound host
   * (a GTX 1060 at 1280×800 was ~37 ms of GPU for a near-empty scene) this is the
   * lever that reaches 60 fps: 0.5 renders a quarter of the pixels and the browser
   * upscales the canvas. The DOM HUD is untouched and stays sharp. Default 1 (no
   * cap) so every other mode is unchanged.
   */
  renderScale?: number;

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

export function isVisibleThroughAncestors(object: THREE.Object3D): boolean {
  for (let current: THREE.Object3D | null = object; current !== null; current = current.parent) {
    if (!current.visible) return false;
  }
  return true;
}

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

// ─── The adaptive resolution loop ───────────────────────────────────────
//
// WHY A LOOP AND NOT A FIXED SCALE
// ---------------------------------
// The internal resolution is the only lever in this pipeline that trades
// PICTURE for FRAME TIME continuously: the world is drawn into an offscreen
// buffer of `scale × viewport` and composited up, so the fill cost of the
// world pass falls with the square of the scale. A fixed scale is either
// wasted (a fast machine paying for pixels nobody can see) or too coarse (a
// slow machine dropping frames the scale could have saved). The scale has to
// follow the machine.
//
// WHY IT CANNOT OSCILLATE
// -----------------------
// A feedback loop with no hysteresis oscillates: it measures a frame that is
// slightly over budget, steps down, the NEXT frame is measured while the
// change is still settling, the change's own cost is read as "still too
// slow", it steps down again, and the loop walks the scale to the floor — or
// flips back up and starts the same dance in the other direction. The three
// mechanisms below are each load-bearing, and the tests in
// `test/client/render/AdaptiveQuality.test.ts` remove them one at a time to
// prove it:
//
//   1. THE DEADBAND. A step down needs the median frame time to be ABOVE
//      `target × downgradeRatio`, and a step up needs it to be BELOW
//      `target × upgradeRatio`, with `upgradeRatio < downgradeRatio`. Between
//      the two the loop does nothing at all, so a machine sitting at its
//      target stays exactly where it is instead of hunting around it.
//   2. THE WINDOW. A decision is made from the MEDIAN of a window of frames,
//      never from a single frame. One slow frame — a GC pause, a streaming
//      hitch, a shader compile — cannot move the scale on its own.
//   3. THE SETTLE WINDOW. After the scale changes, the next frames are
//      IGNORED and the window is emptied. The change rebuilds the offscreen
//      buffers, and that cost belongs to the frame after the change: reading
//      it as evidence would step the scale again in the same direction.
//
// The scale is also BOUNDED by construction: every value the loop can
// produce is inside `[minScale, maxScale]`, whatever it is fed.

export interface AdaptiveResolutionOptions {
  /** The frame time the loop aims for, in milliseconds. */
  readonly targetFrameMs: number;
  /** The lowest internal resolution scale the loop may choose. */
  readonly minScale: number;
  /** The highest internal resolution scale the loop may choose. */
  readonly maxScale: number;
  /** How many frames a decision is made from. */
  readonly windowSize: number;
  /** What a step DOWN multiplies the scale by. */
  readonly scaleDownFactor: number;
  /** What a step UP multiplies the scale by. */
  readonly scaleUpFactor: number;
  /** Above `target × this`, the loop steps down. */
  readonly downgradeRatio: number;
  /** Below `target × this`, the loop steps up. */
  readonly upgradeRatio: number;
  /** Frames ignored after a change, so the change's own cost is not measured. */
  readonly settleFrames: number;
  /** Frames ignored at the start, so shader compilation is not measured. */
  readonly warmupFrames: number;
}

/**
 * The defaults.
 *
 * The two bounds are the shared budget's bounds — the same numbers the
 * settings panel reads — so the panel cannot offer a scale the loop would
 * undo, and the loop cannot pick a scale the panel does not know about.
 */
export const DEFAULT_ADAPTIVE_RESOLUTION_OPTIONS: AdaptiveResolutionOptions = {
  targetFrameMs: RENDER_PERFORMANCE_BUDGETS.targetFrameMs,
  minScale: RENDER_PERFORMANCE_BUDGETS.minInternalResolutionScale,
  maxScale: RENDER_PERFORMANCE_BUDGETS.maxInternalResolutionScale,
  windowSize: 30,
  scaleDownFactor: 0.9,
  scaleUpFactor: 1.05,
  downgradeRatio: 1.25,
  upgradeRatio: 0.8,
  settleFrames: 8,
  warmupFrames: 30,
};

/**
 * The internal-resolution scale each quality tier allows.
 *
 * The TIER is the player's choice and this is where it becomes a number the
 * renderer obeys: a tier bounds the scale, and the feedback loop works
 * INSIDE that bound. The tier is not changed by the loop — a setting that
 * moves under the player's hand is a setting that lies — so the two
 * authorities never argue: the tier says how far the scale may travel, the
 * loop says where inside that range the machine wants to be.
 *
 * The bands are inside the shared budget's absolute bounds
 * (`RENDER_PERFORMANCE_BUDGETS.min/maxInternalResolutionScale`), which are
 * the floor and the ceiling no tier may cross.
 */
export const RENDER_RESOLUTION_SCALE_BANDS: Readonly<Record<QualityTier, { min: number; max: number }>> = {
  low: { min: RENDER_PERFORMANCE_BUDGETS.minInternalResolutionScale, max: 0.5 },
  medium: { min: 0.35, max: 0.75 },
  high: { min: 0.5, max: RENDER_PERFORMANCE_BUDGETS.maxInternalResolutionScale },
};

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/** The median of a sample set. A sorted copy, so the input is not disturbed. */
function medianOf(samples: readonly number[]): number {
  if (samples.length === 0) return -1;
  const sorted = [...samples].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  return (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * The internal-resolution feedback loop.
 *
 * It is a plain class with no renderer, no scene and no clock: it takes a
 * measured frame time and returns the scale to use next, or `null` when the
 * scale should not change. That is what makes it testable — a loop that can
 * only be exercised by running a game is a loop whose properties are
 * asserted by hope.
 */
export class AdaptiveResolutionController {
  private readonly options: AdaptiveResolutionOptions;
  private scale: number;
  private bandMin: number;
  private bandMax: number;
  private readonly samples: number[] = [];
  private warmupRemaining: number;
  private settleRemaining = 0;
  private lastSubmittedFrameTimeMs = -1;
  private lastMedianMs = -1;
  private scaleChangeCount = 0;

  constructor(options: Partial<AdaptiveResolutionOptions> = {}, initialScale?: number) {
    this.options = { ...DEFAULT_ADAPTIVE_RESOLUTION_OPTIONS, ...options };
    this.bandMin = this.options.minScale;
    this.bandMax = this.options.maxScale;
    this.warmupRemaining = this.options.warmupFrames;
    const start = initialScale ?? this.options.maxScale;
    this.scale = clamp(start, this.bandMin, this.bandMax);
  }

  /** The scale the loop currently wants. */
  get currentScale(): number {
    return this.scale;
  }

  /** The median of the last completed window, or -1 before the first one. */
  get medianFrameTimeMs(): number {
    return this.lastMedianMs;
  }

  /** The last frame time the loop was given, or -1. */
  get lastFrameTimeMs(): number {
    return this.lastSubmittedFrameTimeMs;
  }

  /** How many times the loop has changed the scale. */
  get changeCount(): number {
    return this.scaleChangeCount;
  }

  /** The band the loop is currently allowed to travel in. */
  get band(): { min: number; max: number } {
    return { min: this.bandMin, max: this.bandMax };
  }

  /** The frame time the loop is aiming for. */
  get targetFrameMs(): number {
    return this.options.targetFrameMs;
  }

  /**
   * Adopt a scale somebody else set.
   *
   * The loop does not fight an override: it records the new scale as its own
   * starting point, so that when it takes the scale back it resumes from
   * where the override left it. The value is clamped into the ABSOLUTE
   * bounds rather than the band, because an override may legitimately sit
   * outside the tier's band (the cinematic benchmark measures at full
   * resolution) and the band is applied when the loop resumes.
   */
  adoptScale(scale: number): void {
    this.scale = clamp(scale, this.options.minScale, this.options.maxScale);
    // The samples so far describe the old scale.
    this.samples.length = 0;
    this.settleRemaining = this.options.settleFrames;
  }

  /**
   * Narrow or widen the band the loop may travel in.
   *
   * Returns the scale the loop had to move to if the current one fell
   * outside the new band, or `null` when it is still inside. The caller
   * applies it — the loop never changes the pipeline's own state.
   */
  setBand(min: number, max: number): number | null {
    const bandMin = clamp(min, this.options.minScale, this.options.maxScale);
    const bandMax = clamp(max, this.options.minScale, this.options.maxScale);
    const orderedMin = Math.min(bandMin, bandMax);
    const orderedMax = Math.max(bandMin, bandMax);
    this.bandMin = orderedMin;
    this.bandMax = orderedMax;
    if (this.scale >= orderedMin && this.scale <= orderedMax) return null;
    return this.applyScale(this.scale);
  }

  /**
   * Feed one frame's measured frame time.
   *
   * Returns the new scale when the loop decided to change it, and `null`
   * when it did not. A `null` is the common case and it is not a failure:
   * it means the machine is inside the deadband and the scale should stay
   * exactly where it is.
   */
  submit(frameTimeMs: number): number | null {
    if (!Number.isFinite(frameTimeMs) || frameTimeMs <= 0) return null;
    this.lastSubmittedFrameTimeMs = frameTimeMs;

    // The warm-up: the first frames of a session compile shaders and upload
    // textures, and that cost is not the frame rate.
    if (this.warmupRemaining > 0) {
      this.warmupRemaining -= 1;
      return null;
    }

    // The settle window: the frames right after a change carry the change's
    // own cost (the offscreen buffers are rebuilt), and reading that as
    // evidence is how a loop walks itself to the floor.
    if (this.settleRemaining > 0) {
      this.settleRemaining -= 1;
      return null;
    }

    this.samples.push(frameTimeMs);
    if (this.samples.length > this.options.windowSize) this.samples.shift();
    // A decision is made from a FULL window. A partial window would make the
    // loop's judgement depend on how many frames it happened to have seen.
    if (this.samples.length < this.options.windowSize) return null;

    const median = medianOf(this.samples);
    this.lastMedianMs = median;

    const { targetFrameMs, downgradeRatio, upgradeRatio, scaleDownFactor, scaleUpFactor } = this.options;
    if (median > targetFrameMs * downgradeRatio) {
      return this.applyScale(this.scale * scaleDownFactor);
    }
    if (median < targetFrameMs * upgradeRatio) {
      return this.applyScale(this.scale * scaleUpFactor);
    }
    // Inside the deadband: the machine is where it should be.
    return null;
  }

  /** Move the scale, clamped into the band, and restart the measurement. */
  private applyScale(next: number): number | null {
    const clamped = clamp(next, this.bandMin, this.bandMax);
    if (Math.abs(clamped - this.scale) < 1e-6) return null;
    this.scale = clamped;
    this.scaleChangeCount += 1;
    // The window restarts: the samples so far describe the OLD scale.
    this.samples.length = 0;
    this.settleRemaining = this.options.settleFrames;
    return clamped;
  }
}

// ─── The render budget check, as the pipeline runs it ───────────────────
//
// A dev build FAILS on a render budget, the way the webpack build fails on
// an oversized bundle (`performance.hints: 'error'` in
// `client/webpack.config.js`). The failure is a THROWN
// `RenderBudgetExceededError`, not a warning: a budget that only warns is a
// budget the player finds out about.
//
// The throw leaves `render()` AFTER the frame has been drawn, so the picture
// is complete and only the error is left; both bootstraps wrap the pipeline's
// render call and log it, so the dev build keeps running and keeps saying so.
//
// `process.env.NODE_ENV` is replaced TEXTUALLY by webpack's `mode`, so this
// folds to `false` in a production bundle and the THROW is dead-code-eliminated
// from the shipped client rather than merely skipped — verified by running
// the production fold (esbuild define + terser) over this file: the throw
// sites go to zero while the RECORDING of the failure stays, so a shipped
// game notes the overrun and carries on. The BARE form is deliberate: a
// `typeof process !== 'undefined' &&` guard is a RUNTIME check in the
// browser, where it is false, so a dev-only gate written that way never runs
// in the game at all.

const IS_DEV_BUILD = process.env.NODE_ENV !== 'production';

/**
 * How often the scene's shadow-caster and material counts are walked.
 *
 * The walk visits every object in the world — ten thousand of them in the
 * frontier — so it is a real cost, and it belongs on a LONG interval rather
 * than every frame. It is also on the render path, where a cost is a frame
 * the player sees, so the interval is generous: the numbers it produces are a
 * CEILING on the shadow pass and the shader programs, and a ceiling that is
 * two seconds stale is still a ceiling.
 */
const SCENE_COST_SAMPLE_INTERVAL = 120;

/** A frame longer than this is a PAUSE, not a frame: the tab was hidden, a breakpoint was hit, or the process was suspended. */
const MAX_PLAUSIBLE_FRAME_MS = 250;

/**
 * How long the adaptive loop waits before it takes the scale back from an
 * override.
 *
 * Long enough that a benchmark's rungs — which change the scale every second
 * or two — never see the loop fight them, and short enough that the player
 * gets their adaptive scale back within a few seconds of the benchmark
 * ending.
 */
const RESUME_DELAY_FRAMES = 180;

/**
 * What the adaptive quality system is doing, for a settings panel to show.
 *
 * Every field is read from the LIVE system rather than from what was asked
 * for: a control that shows a number nothing reads is a field that lies.
 */
export interface AdaptiveQualityState {
  /** Whether the feedback loop is switched on. A loop that is yielding to an override is still on. */
  readonly enabled: boolean;
  /** Who owns the scale right now. */
  readonly authority: 'auto' | 'suspended' | 'manual' | 'off';
  /** The internal resolution scale in force. */
  readonly scale: number;
  /** The lowest scale the loop may choose. */
  readonly minScale: number;
  /** The highest scale the loop may choose. */
  readonly maxScale: number;
  /** The frame time the loop is aiming for, in milliseconds. */
  readonly targetFrameMs: number;
  /** The last frame's measured time, in milliseconds, or -1. */
  readonly frameTimeMs: number;
  /** The median of the loop's last window, or -1. */
  readonly medianFrameTimeMs: number;
  /** The quality tier that bounds the scale. */
  readonly tier: QualityTier;
  /** The band the tier allows. */
  readonly tierBand: { min: number; max: number };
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
  private lookMaterials: Partial<Record<RenderLook, THREE.ShaderMaterial>> = {};
  private look: RenderLook = 'ps1';
  private crunchySettings: CrunchyLookSettings = { ...DEFAULT_CRUNCHY_SETTINGS };
  private compositeMesh: THREE.Mesh | null = null;
  private compositeScene: THREE.Scene | null = null;
  private compositeCamera: THREE.OrthographicCamera | null = null;

  // Tracking
  private time: number = 0;
  private enabled: boolean = true;

  // ── Adaptive quality ─────────────────────────────────────────────────
  //
  // The internal-resolution feedback loop, and who owns the scale right now.
  //
  //   'auto'      — the loop owns the scale. The default.
  //   'suspended' — somebody else owns it: an override changed the scale
  //                 (the cinematic benchmark's rungs do this) and the loop
  //                 takes it back once the scene has settled.
  //   'manual'    — the player pinned a scale. Sticky until they release it.
  //   'off'       — the player turned the adaptive loop off.
  private readonly adaptive: AdaptiveResolutionController;
  private scaleAuthority: 'auto' | 'suspended' | 'manual' | 'off' = 'auto';
  private resumeCountdown = 0;
  private unregisterTierConsumer: (() => void) | null = null;
  // E1 first-start calibration: collects the first frames and picks the
  // starting tier once. Owned here because this is the render path that
  // already measures frame times; disposed with the pipeline.
  private readonly firstStartCalibrator = new FirstStartCalibrator();

  // The frame-time measurement.
  private lastFrameStartMs: number | null = null;
  private lastFrameTimeMs = -1;

  // The render-cost measurement.
  private lastFrameDrawCalls = 0;
  private lastFrameTriangles = 0;
  private lastShadowCasters = 0;
  private lastMaterialCount = 0;
  private frameCounter = 0;

  // The budget's verdict.
  private lastBudgetSample: RenderBudgetSample | null = null;
  private lastBudgetViolations: readonly RenderBudgetViolation[] = [];
  private lastBudgetFailure: RenderBudgetExceededError | null = null;
  private lastBudgetSignature = '';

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
      internalResolutionScale: config.internalResolutionScale ?? 0.4,
      renderScale: config.renderScale ?? 0.75,
      enableColorQuantization: config.enableColorQuantization !== false,
      colorBits: config.colorBits ?? 4,
      enableDithering: false,
      ditheringIntensity: 0,
      enableDepthFog: false,
      fogIntensity: 0,
      enableFilmGrain: false,
      filmGrainIntensity: 0,
      enableVignette: false,
      vignetteIntensity: 0,
    };

    // The loop starts at the scale the pipeline was configured with, and the
    // TIER narrows the range it may travel in. Both are settled BEFORE the
    // render targets are built, so the very first frame is already at a scale
    // the tier allows — a first frame at the wrong scale is a frame the
    // player sees.
    this.adaptive = new AdaptiveResolutionController({}, this.config.internalResolutionScale);
    this.unregisterTierConsumer = qualityTierController.registerConsumer((tier) => {
      this.applyTierBand(tier);
    });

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
    this.applyRenderScale();
  }

  private ensureLookMaterial(look: RenderLook): THREE.ShaderMaterial {
    let m = this.lookMaterials[look];
    if (!m) {
      m = createLookMaterial(look, this.crunchySettings);
      this.lookMaterials[look] = m;
    }
    return m;
  }

  private setupComposite(): void {
    const mat = this.ensureLookMaterial(this.look);
    this.pushPs1Uniforms();
    this.compositeScene = new THREE.Scene();
    this.compositeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const geometry = new THREE.PlaneGeometry(2, 2);
    this.compositeMesh = new THREE.Mesh(geometry, mat);
    this.compositeScene.add(this.compositeMesh);
  }

  /**
   * Render the scene with full PS1 pipeline
   *
   * THE FIRST-PERSON LAYER IS Drawn HERE, NOT IN `Renderer.render()`.
   *
   * The render loop registered in `EngineBootstrapCore` calls this method
   * directly and never goes through `Renderer.render()`. Wiring the viewmodel
   * pass into `Renderer.render()` alone would compile, type-check, and never
   * draw a single weapon.
   *
   * Placement in each branch is the same and is not negotiable: immediately
   * after the 3D world, immediately before the 2D passes. The 2D passes clear
   * the depth buffer and composite over the frame, so the weapon has to be
   * under them; and the weapon's own pass clears the depth buffer again, so it
   * has to be after the world.
   */
  render(): void {
    // The frame's start, for the frame-time measurement the adaptive loop
    // runs on. Taken at the TOP, before any of the frame's own work, so the
    // interval between two of them is the whole frame and not the frame
    // minus its first instruction.
    const frameStartMs = performance.now();

    // The frame's COST, in draw calls and triangles.
    //
    // `renderer.info` is reset at the START of every `render()` call, and this
    // pipeline issues several of them per frame (world, viewmodel, 2D layers,
    // then the fullscreen composite), so reading the counters after the frame
    // reports the COMPOSITE alone — one draw call and two triangles, which is
    // the same "worse than no number at all" trap the cinematic benchmark's
    // `beginGpuCapture` documents.
    //
    // So `autoReset` is off for the length of the frame and the counters
    // ACCUMULATE across the passes, and the frame's cost is the DIFFERENCE
    // between the counters before and after. The difference, not the absolute
    // value, is what makes this safe to read alongside another reader of the
    // same counters: nothing here RESETS them, so the cinematic benchmark's
    // accumulated totals survive.
    //
    // And the flag itself is restored afterwards, because a flag is owned by
    // every reader of it, not by the writer: `FlythroughCameraRuntime` also
    // owns `info.autoReset`, and a fly-through that ended with it flipped
    // would change how every other system on the page reads its frame
    // statistics.
    const info = this.renderer.info;
    const previousAutoReset = info.autoReset;
    const callsBefore = info.render.calls;
    const trianglesBefore = info.render.triangles;
    info.autoReset = false;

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
    // with `Renderer.render()` through
    // `EntityRootOriginOffset` — see that module for why the hand-written
    // copy in the deleted branch missed it.
    const displacedEntityRoot = offsetEntityRootForRenderWindow(this.scene, origin);
    // GPU-timer bracket. Deliberately the OUTERMOST thing here: this pipeline
    // issues several `render()` calls of its own (world, viewmodel, 2D layers,
    // then the fullscreen composite), and a query opened around only the world
    // pass would report a number that has nothing to do with what the frame
    // costs. `GpuTimer` also nests safely, so the bracket in `Renderer.render()`
    // becomes a no-op if this path ever calls it.
    beginGpuFrame();
    const renderT0 = performance.now();
    try {
      this.renderFrame();
    } finally {
      endGpuFrame();
      if (origin !== null) {
        restoreEntityRootAfterRenderWindow(displacedEntityRoot);
        origin.endRenderFrame(activeCamera);
      }
      info.autoReset = previousAutoReset;
    }
    const renderMs = performance.now() - renderT0;

    // The frame's cost, measured over the passes that just ran.
    this.lastFrameDrawCalls = Math.max(0, info.render.calls - callsBefore);
    this.lastFrameTriangles = Math.max(0, info.render.triangles - trianglesBefore);

    if (this.frameCounter % 60 === 1) {
      console.log('[PERF-CHECK]', {
        totalFrameMs: this.lastFrameTimeMs.toFixed(1),
        renderCpuMs: renderMs.toFixed(1),
        drawCalls: this.lastFrameDrawCalls,
        triangles: this.lastFrameTriangles,
        scale: this.config.internalResolutionScale,
        renderScale: this.config.renderScale,
      });
    }

    // And the frame's TIME, plus the budget check. Both AFTER the frame, so
    // neither can cost the player a drawn picture.
    this.afterFrame(frameStartMs);
  }

  /**
   * What happens after a frame: the adaptive loop's measurement, and the
   * render budget's check.
   */
  private afterFrame(frameStartMs: number): void {
    this.frameCounter += 1;
    this.sampleFrameTime(frameStartMs);
    this.sampleRenderCost();
  }

  /**
   * Feed the frame's time to the adaptive loop.
   *
   * The measurement is the interval between the starts of two consecutive
   * frames, which is the whole frame: the world pass, the composite, and
   * everything the engine did in between. It is a wall-clock measurement of a
   * machine, not a deterministic property of a simulation, which is why it
   * lives here — in the render path — and not in the update path.
   */
  private sampleFrameTime(frameStartMs: number): void {
    const previousStart = this.lastFrameStartMs;
    this.lastFrameStartMs = frameStartMs;
    // The first frame has no previous frame to be an interval from.
    if (previousStart === null) return;

    const frameTimeMs = frameStartMs - previousStart;
    this.lastFrameTimeMs = frameTimeMs;

    // A frame this long is a PAUSE, not a frame: the tab was hidden, a
    // breakpoint was hit, the process was suspended. Reacting to it would
    // walk the scale to the floor for a reason that has nothing to do with
    // the machine's speed.
    if (frameTimeMs > MAX_PLAUSIBLE_FRAME_MS) return;

    this.firstStartCalibrator.submit(frameTimeMs);

    if (this.scaleAuthority === 'manual' || this.scaleAuthority === 'off') return;

    if (this.scaleAuthority === 'suspended') {
      this.resumeCountdown -= 1;
      if (this.resumeCountdown > 0) return;
      // The scene has settled: the loop takes the scale back, and pulls it
      // into the tier's band first — the benchmark's last rung may have left
      // it outside.
      this.scaleAuthority = 'auto';
      const adopted = this.adaptive.setBand(this.adaptive.band.min, this.adaptive.band.max);
      if (adopted !== null) this.applyInternalScale(adopted);
      return;
    }

    const nextScale = this.adaptive.submit(frameTimeMs);
    if (nextScale === null) return;
    this.applyInternalScale(nextScale);
  }

  /**
   * Measure what the frame cost and hold it to the render budgets.
   *
   * The draw calls and the triangles are the frame's own numbers, read from
   * the renderer. The shadow casters and the materials are SCENE numbers —
   * every shadow caster is a potential draw call in the sun's map, and every
   * material is a shader program — and they are counted by walking the scene,
   * which is far too expensive to do every frame over ten thousand objects.
   * So they are sampled on an interval and the last count is carried
   * forward, which is the safe direction: a stale count can only be too
   * LOW, and a budget that is checked against a lower number misses less.
   */
  private sampleRenderCost(): void {
    // The first frame counts too: a budget that is blind for its first two
    // seconds is a budget that is blind exactly when the world is loading.
    if (this.frameCounter % SCENE_COST_SAMPLE_INTERVAL === 1) {
      const sceneCost = this.measureSceneCost();
      this.lastShadowCasters = sceneCost.shadowCasters;
      this.lastMaterialCount = sceneCost.materials;
    }

    const sample: RenderBudgetSample = {
      drawCalls: this.lastFrameDrawCalls,
      triangles: this.lastFrameTriangles,
      shadowCasters: this.lastShadowCasters,
      materials: this.lastMaterialCount,
    };
    this.lastBudgetSample = sample;
    this.enforceRenderBudgets(sample);
  }

  /**
   * Walk the scene for the two numbers the renderer does not report: the
   * shadow casters and the distinct materials.
   *
   * Child meshes remain individually visible when a mob's root is hidden, so
   * the visibility check has to include every ancestor the renderer traverses.
   */
  private measureSceneCost(): { shadowCasters: number; materials: number } {
    let shadowCasters = 0;
    const materials = new Set<THREE.Material>();
    this.scene.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (!mesh.geometry) return;
      if (!isVisibleThroughAncestors(mesh)) return;
      if (mesh.castShadow) shadowCasters += 1;
      const material = mesh.material;
      if (Array.isArray(material)) {
        for (const entry of material) materials.add(entry);
      } else if (material) {
        materials.add(material);
      }
    });
    return { shadowCasters, materials: materials.size };
  }

  /**
   * Hold the frame to the render budgets.
   *
   * A dev build FAILS on a budget overrun — the throw is the gate, exactly as
   * the webpack build fails on an oversized bundle. A production build
   * records the failure instead: a shipped game must not die because a scene
   * has one draw call too many, but a developer must never find out about it
   * from a player.
   *
   * The failure is raised ONCE per distinct set of broken budgets, so a scene
   * that is permanently over budget says so once rather than sixty times a
   * second, and the CURRENT numbers stay readable through
   * {@link getLastRenderBudgetFailure}.
   */
  private enforceRenderBudgets(sample: RenderBudgetSample): void {
    const violations = evaluateRenderBudgets(sample, getRenderBudgets());
    this.lastBudgetViolations = violations;
    if (violations.length === 0) {
      this.lastBudgetSignature = '';
      this.lastBudgetFailure = null;
      return;
    }

    const signature = violations.map((violation) => violation.metric).sort().join(',');
    if (signature === this.lastBudgetSignature) return;
    this.lastBudgetSignature = signature;

    const failure = new RenderBudgetExceededError(violations);
    this.lastBudgetFailure = failure;
    if (IS_DEV_BUILD) throw failure;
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
    const externalPasses = collectExternalRenderPasses();
    if (!this.enabled) {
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
    const originalRenderTarget = this.renderer.getRenderTarget();

    // Pick the render target: resolution-scaled → scaled target → direct
    const useResolutionScaling = this.config.enableResolutionScaling && this.renderTarget;
    const target = useResolutionScaling ? this.renderTarget : this.scaledRenderTarget;

    if (target) {
      // Full-resolution render target path: render at native resolution,
      // then composite down. Distinct from the scaled path so the two
      // modes can diverge independently (different filter, different mip).
      if (useResolutionScaling && this.renderTarget === target) {
        renderWorldFrameInto({
          renderer: this.renderer,
          scene: this.scene,
          activeCamera,
          renderOrigin: this.renderOrigin,
          target,
          externalPasses,
        });
      } else {
        // Scaled render target path: render at internal resolution,
        // upscale via the composite quad.
        renderWorldFrameInto({
          renderer: this.renderer,
          scene: this.scene,
          activeCamera,
          renderOrigin: this.renderOrigin,
          target,
          externalPasses,
        });
      }
    } else {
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

    // Step 2: Apply post-processing effects via composite quad
    const activeMaterial = this.activeCompositeMaterial();
    if (activeMaterial && this.compositeMesh && this.compositeScene && this.compositeCamera) {
      // Set the source texture
      activeMaterial.uniforms.uTexture.value = target?.texture || null;
      activeMaterial.uniforms.uTime.value = this.time;
      // The crunchy look's pixel grid is defined in TEXELS, so it needs the
      // drawing buffer's real size rather than the logical one — the composite
      // covers the whole backbuffer, and a grid sized against the CSS pixels
      // would snap to the wrong blocks on any devicePixelRatio but 1.
      const drawingSize = this.renderer.getDrawingBufferSize(compositeSizeScratch);
      activeMaterial.uniforms.uResolution.value.set(drawingSize.x, drawingSize.y);
      const shock = activeMaterial.uniforms as any;
      if (shock.uShockwaveAspect !== undefined && drawingSize.y > 0) {
        shock.uShockwaveAspect.value = drawingSize.x / drawingSize.y;
      }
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
      splatUniforms.uDepthTexture.value = target?.depthTexture ?? null;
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
    this.applyRenderScale();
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
   * Cap the drawing buffer to `viewport × renderScale` and let CSS upscale.
   *
   * `updateStyle = false` is the whole trick: the canvas's CSS size stays the full
   * viewport (set by the engine's resize), so the browser upscales the smaller
   * buffer to fill it. Called from `onWindowResize` AFTER the engine's own
   * `setSize`, so the cap is the last word on the drawing-buffer size.
   */
  private applyRenderScale(): void {
    if (!this.config.enableResolutionScaling) return;
    const scale = this.config.renderScale;
    if (scale >= 1) return;
    const { width, height } = this.getSafeViewportSize();
    this.renderer.setSize(
      Math.max(1, Math.floor(width * scale)),
      Math.max(1, Math.floor(height * scale)),
      false,
    );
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
   // shared, so a look cannot silently drop any of them.

  /** The material this frame composites through. */
  private activeCompositeMaterial(): THREE.ShaderMaterial {
    return this.ensureLookMaterial(this.look);
  }

  /** Push the PS1 look's settings into its material. */
  private pushPs1Uniforms(): void {
    const material = this.lookMaterials.ps1;
    if (!material) return;
    material.uniforms.uColorBits.value = this.config.colorBits;
    material.uniforms.uDitheringIntensity.value = this.config.ditheringIntensity;
    material.uniforms.uFilmGrainIntensity.value = this.config.filmGrainIntensity;
    material.uniforms.uVignetteIntensity.value = this.config.vignetteIntensity;
    material.uniforms.uFogIntensity.value = this.config.fogIntensity;
  }

  setRenderLook(look: RenderLook): void {
    this.look = look;
    if (this.compositeMesh) {
      this.compositeMesh.material = this.ensureLookMaterial(look);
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
    const m = this.lookMaterials.crunchy;
    if (!m) return;
    const uniforms = m.uniforms;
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
      this.rebuildRenderTargets();
    }

    // An override that moved the scale is SOMEBODY ELSE driving it. The
    // cinematic benchmark's rungs do exactly this, once per rung, and a loop
    // that fought them would measure a rung the benchmark never asked for.
    //
    // So the loop yields: the scale is the override's until the scene has
    // settled, and the loop takes it back afterwards. A yield, not a
    // surrender — the benchmark restores the game's own configuration when it
    // ends, and the loop picks the scale up again from there.
    if (Math.abs(previousScale - this.config.internalResolutionScale) > 1e-6) {
      this.suspendAdaptiveScale();
    }
  }

  /**
   * Rebuild the offscreen buffers after a change of scale or of the scaling
   * mode.
   *
   * The only path in this class that allocates: a change of scale changes the
   * SIZE of the buffer the world is drawn into, so the old one has to go
   * first. The LOOK materials are not rebuilt — they are not size-dependent,
   * and rebuilding them would recompile their shaders, which is the one cost
   * a measurement must never include.
   */
  private rebuildRenderTargets(): void {
    this.renderTarget?.dispose();
    this.scaledRenderTarget?.dispose();
    this.renderTarget = null;
    this.scaledRenderTarget = null;
    this.initialize();
  }

  /**
   * Apply a scale the LOOP chose. The pipeline's own path — an external
   * override goes through {@link applyOverrides}, which is a different thing
   * entirely and says so.
   */
  private applyInternalScale(scale: number): void {
    this.config = { ...this.config, internalResolutionScale: scale };
    this.rebuildRenderTargets();
  }

  /**
   * The quality tier's band, applied.
   *
   * The tier is the player's choice and the band is how it becomes a number
   * the renderer obeys. The scale is pulled into the band when it falls
   * outside it, so switching from 'high' to 'low' actually changes the
   * picture rather than only changing what the loop is allowed to do later.
   */
  private applyTierBand(tier: QualityTier): void {
    const band = RENDER_RESOLUTION_SCALE_BANDS[tier];
    if (!band) return;
    const next = this.adaptive.setBand(band.min, band.max);
    if (next === null) return;
    this.config = { ...this.config, internalResolutionScale: next };
    // Before the first `initialize()` there are no targets to rebuild, and
    // the constructor's own `initialize()` will build them at the right size.
    if (this.renderTarget !== null || this.scaledRenderTarget !== null) {
      this.rebuildRenderTargets();
    }
  }

  /**
   * Hand the scale to somebody else for a while.
   *
   * The loop's own scale is ADOPTED to the override's, so that when the loop
   * takes the scale back it resumes from where the override left it rather
   * than from where it was.
   */
  private suspendAdaptiveScale(): void {
    // A player's pinned scale outranks a benchmark: the pin is an explicit
    // instruction and a benchmark is not.
    if (this.scaleAuthority === 'manual' || this.scaleAuthority === 'off') return;
    this.scaleAuthority = 'suspended';
    this.resumeCountdown = RESUME_DELAY_FRAMES;
    this.adaptive.adoptScale(this.config.internalResolutionScale);
  }

  // ── The adaptive-quality API the settings panel reads ─────────────────

  /**
   * The state of the adaptive quality system, for a panel that shows it.
   *
   * A control that reads nothing is a field that lies, so this is the
   * READER's side of the tier: the settings panel shows what the loop is
   * actually doing rather than what it was told to do.
   */
  getAdaptiveQualityState(): AdaptiveQualityState {
    const band = RENDER_RESOLUTION_SCALE_BANDS[qualityTierController.getTier()];
    return {
      // The loop is ON unless the player turned it off. A loop that is
      // yielding to an override is still on — it is the OVERRIDE that holds
      // the scale for a moment, and the `authority` field says so.
      enabled: this.scaleAuthority !== 'off',
      authority: this.scaleAuthority,
      scale: this.config.internalResolutionScale,
      minScale: this.adaptive.band.min,
      maxScale: this.adaptive.band.max,
      targetFrameMs: this.adaptive.targetFrameMs,
      frameTimeMs: this.lastFrameTimeMs,
      medianFrameTimeMs: this.adaptive.medianFrameTimeMs,
      tier: qualityTierController.getTier(),
      tierBand: band,
    };
  }

  /**
   * Turn the adaptive loop on or off.
   *
   * OFF leaves the scale exactly where it is; ON hands the scale back to the
   * loop, which pulls it into the tier's band and works inside it.
   *
   * A MANUALLED scale is not touched by either: the pin is an explicit
   * instruction, and releasing it is `setManualResolutionScale(null)`.
   */
  setAdaptiveQualityEnabled(enabled: boolean): boolean {
    if (this.scaleAuthority === 'manual') return false;
    if (enabled) {
      this.scaleAuthority = 'auto';
      const adopted = this.adaptive.setBand(this.adaptive.band.min, this.adaptive.band.max);
      if (adopted !== null) this.applyInternalScale(adopted);
      return true;
    }
    this.scaleAuthority = 'off';
    return true;
  }

  /**
   * Pin the internal resolution scale, or release the pin with `null`.
   *
   * The scale is clamped into the shared budget's bounds — the same bounds
   * the loop works inside — so a pinned scale can never be one the panel
   * would not otherwise allow.
   */
  setManualResolutionScale(scale: number | null): boolean {
    if (scale === null) {
      if (this.scaleAuthority !== 'manual') return false;
      this.scaleAuthority = 'auto';
      const adopted = this.adaptive.setBand(this.adaptive.band.min, this.adaptive.band.max);
      if (adopted !== null) this.applyInternalScale(adopted);
      return true;
    }
    if (!Number.isFinite(scale)) return false;
    const bounded = clamp(
      scale,
      RENDER_PERFORMANCE_BUDGETS.minInternalResolutionScale,
      RENDER_PERFORMANCE_BUDGETS.maxInternalResolutionScale,
    );
    this.scaleAuthority = 'manual';
    this.adaptive.adoptScale(bounded);
    this.applyInternalScale(bounded);
    return true;
  }

  /** The last render-budget failure, for a diagnostic to read. */
  getLastRenderBudgetFailure(): RenderBudgetExceededError | null {
    return this.lastBudgetFailure;
  }

  /** The budgets the last frame broke, or an empty list. */
  getLastRenderBudgetViolations(): readonly RenderBudgetViolation[] {
    return this.lastBudgetViolations;
  }

  /** The last render-budget sample, for a diagnostic to read. */
  getLastRenderBudgetSample(): RenderBudgetSample | null {
    return this.lastBudgetSample;
  }

  /** The last frame's measured time, in milliseconds, or -1 before the second frame. */
  getLastFrameTimeMs(): number {
    return this.lastFrameTimeMs;
  }

  /**
   * Draw calls for the last completed frame, accumulated across every render
   * pass in this pipeline (world, viewmodel, 2D layers, composite).
   */
  getLastFrameDrawCalls(): number {
    return this.lastFrameDrawCalls;
  }

  /**
   * Triangles for the last completed frame, accumulated across every render
   * pass in this pipeline.
   */
  getLastFrameTriangles(): number {
    return this.lastFrameTriangles;
  }

  /**
   * Cleanup
   */
  destroy(): void {
    this.renderTarget?.dispose();
    this.scaledRenderTarget?.dispose();
    for (const material of Object.values(this.lookMaterials)) {
      if (material) material.dispose();
    }
    // The tier consumer holds a reference to this pipeline, and the tier
    // controller is a singleton that outlives every pipeline: a pipeline that
    // did not let go would be called by a tier change long after its render
    // targets were disposed.
    this.unregisterTierConsumer?.();
    this.unregisterTierConsumer = null;
    this.firstStartCalibrator.dispose();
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

/**
 * Enable or disable the live pipeline.
 *
 * Disabling it is not "turn the crunchy look off": `renderFrame()` then takes the
 * plain `renderWorldFrameInto` path, which draws the world at the drawing-buffer
 * resolution with no quantiser, dither, grain or composite. That is the switch a
 * full-quality tech demo needs, and it is the only one that does not require the
 * demo to re-implement the frame.
 */
export function setActivePipelineEnabled(enabled: boolean): boolean {
  if (activePipeline === null) return false;
  activePipeline.setEnabled(enabled);
  return true;
}

/** Whether the live pipeline is currently enabled. */
export function getActivePipelineEnabled(): boolean | null {
  return activePipeline === null ? null : activePipeline.isEnabled();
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
/**
 * Set the live composite look directly (`ps1`, `crunchy`, `modern`, `ps2`, `raw`).
 * Exposed here (layer 2) so that UI code in layer 4 can set the look without
 * importing from `Engine` (layer 4), which would create a cyclical import.
 */
export function setGraphicsLook(look: RenderLook): void {
  const applied = applyActivePipelineLook(look);
  console.log(`[Engine] Graphics look: ${look} (applied: ${applied})`);
}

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

// ─── The adaptive-quality API ───────────────────────────────────────────
//
// The settings panel's way in. It is a MODULE-level API for the same reason
// the rest of this file's registry is: the pipeline is constructed inside a
// bootstrap closure and the panel is a different package, so without a
// handle here there is no way for a control to reach the thing it is
// supposed to control.
//
// Every one of these has a READER on the other side: the panel writes, the
// pipeline reads. A control whose value nothing reads is a field that lies,
// and a field that lies is worse than no field.

/**
 * Turn the adaptive-resolution loop on or off on the live pipeline.
 *
 * False when no pipeline is registered, so a caller can say so rather than
 * assume the change took.
 */
export function setActiveAdaptiveQualityEnabled(enabled: boolean): boolean {
  if (activePipeline === null) return false;
  return activePipeline.setAdaptiveQualityEnabled(enabled);
}

/**
 * Pin the live pipeline's internal resolution scale, or release the pin with
 * `null`.
 */
export function setActiveManualResolutionScale(scale: number | null): boolean {
  if (activePipeline === null) return false;
  return activePipeline.setManualResolutionScale(scale);
}

/** The live pipeline's adaptive-quality state, or null when there is none. */
export function getActiveAdaptiveQualityState(): AdaptiveQualityState | null {
  if (activePipeline === null) return null;
  return activePipeline.getAdaptiveQualityState();
}

/** The live pipeline's last render-budget failure, or null. */
export function getActiveRenderBudgetFailure(): RenderBudgetExceededError | null {
  if (activePipeline === null) return null;
  return activePipeline.getLastRenderBudgetFailure();
}

/** The live pipeline's last render-budget violations, or an empty list. */
export function getActiveRenderBudgetViolations(): readonly RenderBudgetViolation[] {
  if (activePipeline === null) return [];
  return activePipeline.getLastRenderBudgetViolations();
}
