import * as THREE from 'three';
import { listSystems } from '@engine/1-kernel/core/public-api';
import { getRuntimePerformanceMode, RuntimePerformanceMode } from '@engine/1-kernel/core/public-api';
import { getCamera, getProjectionPolicyConfig } from './Camera';
import { beginGpuFrame, endGpuFrame } from './GpuTimer';
import { renderViewModelLayer } from './ViewModelLayer';
import type { RenderOriginShift } from './world/RenderOriginShift';
import {
  offsetEntityRootForRenderWindow,
  restoreEntityRootAfterRenderWindow,
} from './world/EntityRootOriginOffset';
import type { TwoDRenderLayer, TwoDRenderPass, TwoDRenderPassProvider } from '@engine/2-systems/render/2d/TwoDTypes';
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
 * - Vertex jitter (unstable geometry)
 * - Depth-based fog integration
 * - Lighting simplification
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

  // Vertex jitter
  enableVertexJitter?: boolean;
  jitterAmount?: number;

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

  // Post-processing materials
  private compositeShaderMaterial: THREE.ShaderMaterial | null = null;
  private compositeMesh: THREE.Mesh | null = null;
  private compositeScene: THREE.Scene | null = null;
  private compositeCamera: THREE.OrthographicCamera | null = null;

  // Tracking
  private time: number = 0;
  private enabled: boolean = true;

  private static readonly EXTERNAL_LAYER_ORDER: Record<TwoDRenderLayer, number> = {
    background: 0,
    world2D: 1,
    entities2D: 2,
    ui2D: 3,
  };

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
      enableVertexJitter: config.enableVertexJitter !== false,
      jitterAmount: config.jitterAmount ?? 0.002,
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
    this.setupCompositeShader();
  }

  private setupCompositeShader(): void {
    const vertexShader = `
      varying vec2 vUv;

      void main() {
        vUv = uv;
        gl_Position = vec4(position, 1.0);
      }
    `;

    const fragmentShader = `
      uniform sampler2D uTexture;
      uniform float uTime;
      uniform float uColorBits;
      uniform float uDitheringIntensity;
      uniform float uFilmGrainIntensity;
      uniform float uVignetteIntensity;
      uniform float uFogIntensity;

      // ── Shockwaves ───────────────────────────────────────────────────────
      // uShockwaves[i]  = vec4(centerUvX, centerUvY, screenRadiusY, strength)
      // uShockwaveParams[i] = vec4(width, amplitude, frequency, unused)
      //
      // Written by writeShockwaveUniforms on the CPU, because the radius has to
      // cross the perspective divide once per wave rather than once per pixel.
      uniform vec4 uShockwaves[8];
      uniform vec4 uShockwaveParams[8];
      uniform int uShockwaveCount;
      uniform float uShockwaveAspect;

      // ── Blood splats, resolved against depth ──────────────────────────────
      // uBloodSplats[i]      = vec4(worldX, worldY, worldZ, radius)
      // uBloodSplatParams[i] = vec4(strength, seed, unused, unused)
      uniform vec4 uBloodSplats[16];
      uniform vec4 uBloodSplatParams[16];
      uniform int uBloodSplatCount;
      uniform mat4 uInverseViewProjection;
      uniform sampler2D uDepthTexture;
      // 0 while logarithmic depth is enabled, and the whole block is skipped.
      uniform float uDepthReconstructionAvailable;

      varying vec2 vUv;

      // Pseudo-random function
      float random(vec2 st) {
        return fract(sin(dot(st, vec2(12.9898, 78.233))) * 43758.5453);
      }

      // Bayer matrix dithering
      float bayer2x2(vec2 p) {
        return mod(floor(p.x) + 2.0 * floor(p.y), 3.0) / 3.0;
      }

      // Color quantization
      vec3 quantizeColor(vec3 color) {
        // Reduce to specified bits per channel
        float levels = pow(2.0, uColorBits);
        return floor(color * levels) / levels;
      }

      void main() {
        vec2 uv = vUv;

        // ── Shockwave refraction ────────────────────────────────────────────
        // BEFORE the scene is sampled, so the distortion bends the WORLD and not
        // the already-graded picture. Sampling first and warping afterwards would
        // bend the dither and the quantiser with it, and the PS1 banding would
        // swim — which is the pipeline's identity, not something to warp.
        if (uShockwaveCount > 0) {
          vec2 displaced = uv;
          // Wave space is x-scaled by the aspect ratio so that a circular front
          // stays circular instead of stretching into an ellipse on a wide
          // viewport.
          vec2 waveScale = vec2(uShockwaveAspect, 1.0);

          for (int i = 0; i < 8; i++) {
            if (i >= uShockwaveCount) break;

            vec4 wave = uShockwaves[i];
            vec4 params = uShockwaveParams[i];

            // A centre off-screen cannot bend a pixel this fragment owns, and
            // skipping it keeps the common case (an explosion behind the player)
            // from costing eight iterations.
            if (wave.z <= 0.0) continue;

            vec2 toPixel = (uv - wave.xy) * waveScale;
            float dist = length(toPixel);
            float diff = dist - wave.z;

            // The front is a shell, not a disc: only pixels within the width of the
            // wave's current radius move at all.
            if (abs(diff) >= params.x) continue;

            // Sine across the front, so the ripple has structure rather than
            // being a plain ring of blur. Zero at the crest and the trough, and
            // maximal in between.
            float distortion = sin(diff * params.z) * params.y * wave.w;

            // Pushing along the RADIUS, not along the texture gradient, is what
            // makes this read as a pressure front: pixels are displaced along the
            // direction the front is travelling.
            vec2 dir = dist > 1e-5 ? toPixel / dist : vec2(0.0);
            displaced += (dir / waveScale) * distortion;
          }

          uv = displaced;
        }

        vec4 color = texture2D(uTexture, uv);

        // ── Blood splats ─────────────────────────────────────────────────────
        // After the world is sampled, because blood is paint ON the picture: it
        // darkens and reddens what is already there rather than replacing it, and
        // it must not be quantised into a poster before it is composited or it
        // would band differently from every other pixel in the frame.
        //
        // The point of the depth reconstruction: the splat is a sphere in WORLD
        // space, and the only thing that decides whether this pixel is inside it is
        // where this pixel's surface actually is. Reconstructing that from the
        // depth buffer means a stair riser, a rock edge and a floor are each
        // painted where the geometry is, with no projection, no clipping and
        // nothing to z-fight.
        if (uBloodSplatCount > 0 && uDepthReconstructionAvailable > 0.5) {
          float depth = texture2D(uDepthTexture, uv).x;

          // Sky: the far plane. Reconstructing it puts the "surface" at infinity,
          // which is nowhere near any splat — so the arithmetic costs one divide
          // and every sky pixel is rejected by the distance test below, which is
          // cheaper than branching on the far plane here.
          vec4 worldPos = uInverseViewProjection
            * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
          worldPos /= worldPos.w;

          float coverage = 0.0;
          for (int i = 0; i < 16; i++) {
            if (i >= uBloodSplatCount) break;

            vec4 splat = uBloodSplats[i];
            vec4 params = uBloodSplatParams[i];

            vec3 offset = worldPos.xyz - splat.xyz;
            float distanceSq = dot(offset, offset);
            if (distanceSq >= splat.w * splat.w) continue;

            // Angular wobble so a pool is a blotch and not a disc. Two harmonics
            // with per-splat phase: enough to break the circle from every angle,
            // cheap enough to do sixteen times per pixel.
            float dist = sqrt(distanceSq);
            float angle = atan(offset.z, offset.x);
            float wobble = 1.0
              + 0.22 * sin(angle * 3.0 + params.y)
              + 0.13 * sin(angle * 5.0 - params.y * 1.7);
            float edge = splat.w * wobble;

            // Soft edge, and the coverage is summed rather than maxed: two
            // overlapping pools must be darker than either one alone, which is the
            // only way a corner that has been fought over looks fought over.
            float t = clamp(1.0 - dist / max(edge, 1e-4), 0.0, 1.0);
            coverage += t * t * params.x;
          }

          if (coverage > 0.0) {
            // Clamped because overlapping splats can push the sum past 1, and an
            // unclamped multiply on a clamped colour can produce a negative value
            // that survives the clamp below and inverts the pixel.
            float amount = min(coverage, 1.0);
            // Multiplied, not mixed toward a constant: darkening keeps the texture
            // underneath, so blood follows the material it is on. A flat red overlay
            // reads as a decal pasted over the world, which is the exact artefact
            // the depth approach exists to avoid.
            vec3 blood = vec3(0.42, 0.03, 0.02);
            color.rgb = mix(color.rgb, color.rgb * blood * 2.1, amount * 0.85);
          }
        }

        // Apply color quantization (posterization)
        if (uColorBits < 8.0) {
          color.rgb = quantizeColor(color.rgb);
        }

        // Apply dithering
        if (uDitheringIntensity > 0.0) {
          vec2 screenPos = uv * 300.0; // Adjust dithering frequency
          float dither = bayer2x2(screenPos);
          dither = (dither - 0.5) * 2.0; // Remap to [-1, 1]
          color.rgb += dither * uDitheringIntensity / 255.0;
        }

        // Apply film grain
        if (uFilmGrainIntensity > 0.0) {
          float grain = random(uv + vec2(uTime)) - 0.5;
          color.rgb += grain * uFilmGrainIntensity;
        }

        // Apply vignette
        if (uVignetteIntensity > 0.0) {
          vec2 coord = uv - 0.5;
          float d = length(coord);
          float vignette = smoothstep(0.8, 0.2, d);
          vignette = mix(1.0, vignette, uVignetteIntensity);
          color.rgb *= vignette;
        }

        // Apply depth fog effect (darken edges/distance)
        if (uFogIntensity > 0.0) {
          vec2 coord = uv - 0.5;
          float d = length(coord);
          float fogFactor = d * d * uFogIntensity;
          color.rgb = mix(color.rgb, vec3(0.1), fogFactor);
        }

        // Clamp to avoid overflow
        color = clamp(color, 0.0, 1.0);

        gl_FragColor = color;
      }
    `;

    this.compositeShaderMaterial = new THREE.ShaderMaterial({
      uniforms: {
        uTexture: { value: null },
        uTime: { value: 0 },
        uColorBits: { value: this.config.colorBits },
        uDitheringIntensity: { value: this.config.ditheringIntensity },
        uFilmGrainIntensity: { value: this.config.filmGrainIntensity },
        uVignetteIntensity: { value: this.config.vignetteIntensity },
        uFogIntensity: { value: this.config.fogIntensity },
        // Spread into the material's own uniform object rather than merged in
        // afterwards: `ShaderMaterial` uploads what it was constructed with, so
        // adding keys later would silently do nothing.
        ...createShockwaveUniforms(),
        ...createBloodSplatUniforms(),
      },
      vertexShader,
      fragmentShader,
      transparent: false,
      depthWrite: false,
      depthTest: false,
    });

    // Create composite scene
    this.compositeScene = new THREE.Scene();
    this.compositeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const geometry = new THREE.PlaneGeometry(2, 2);
    this.compositeMesh = new THREE.Mesh(geometry, this.compositeShaderMaterial);
    this.compositeScene.add(this.compositeMesh);
  }

  /**
   * Apply vertex jitter to geometry for unstable look
   */
  applyVertexJitter(geometry: THREE.BufferGeometry): void {
    if (!this.config.enableVertexJitter) return;

    const positions = geometry.attributes.position;
    if (!positions) return;

    const posArray = positions.array as Float32Array;

    for (let i = 0; i < posArray.length; i += 3) {
      posArray[i] += (Engine.random.next() - 0.5) * this.config.jitterAmount;
      posArray[i + 1] += (Engine.random.next() - 0.5) * this.config.jitterAmount;
      posArray[i + 2] += (Engine.random.next() - 0.5) * this.config.jitterAmount;
    }

    positions.needsUpdate = true;
  }

  /**
   * Simplify lighting on materials
   */
  simplifyLighting(material: THREE.Material): void {
    if (material instanceof THREE.MeshStandardMaterial) {
      material.flatShading = true;
      material.roughness = 1.0; // Full roughness, no specular highlights
      material.metalness = 0.0;
    } else if (material instanceof THREE.MeshPhongMaterial) {
      material.flatShading = true;
      material.shininess = 0;
    }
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
    const externalPasses = this.collectExternalPasses();
    if (!this.enabled) {
      // Bypass pipeline — render scene directly
      this.renderer.setRenderTarget(null);
      this.renderer.clear(true, true, true);
      this.renderExternalPasses(null, ['background'], externalPasses);
      this.renderer.render(this.scene, activeCamera);
      renderViewModelLayer(this.renderer, activeCamera, this.renderOrigin);
      this.renderExternalPasses(null, ['world2D', 'entities2D', 'ui2D'], externalPasses);
      return;
    }
    // Store original render target
    const originalRenderTarget = this.renderer.getRenderTarget();

    let sourceRenderTarget: THREE.WebGLRenderTarget | null = null;

    // Step 1: Render to lower resolution if enabled
    if (this.config.enableResolutionScaling && this.renderTarget) {
      this.renderer.setRenderTarget(this.renderTarget);
      this.renderer.clear(true, true, true);
      this.renderExternalPasses(this.renderTarget, ['background'], externalPasses);
      this.renderer.render(this.scene, activeCamera);
      renderViewModelLayer(this.renderer, activeCamera, this.renderOrigin);
      this.renderExternalPasses(this.renderTarget, ['world2D', 'entities2D', 'ui2D'], externalPasses);
      sourceRenderTarget = this.renderTarget;
    } else {
      // Render at full resolution but to a render target for post-processing
      if (this.scaledRenderTarget) {
        this.renderer.setRenderTarget(this.scaledRenderTarget);
        this.renderer.clear(true, true, true);
        this.renderExternalPasses(this.scaledRenderTarget, ['background'], externalPasses);
        this.renderer.render(this.scene, activeCamera);
        renderViewModelLayer(this.renderer, activeCamera, this.renderOrigin);
        this.renderExternalPasses(this.scaledRenderTarget, ['world2D', 'entities2D', 'ui2D'], externalPasses);
        sourceRenderTarget = this.scaledRenderTarget;
      } else {
        // Fallback: Just render directly
        this.renderer.setRenderTarget(null);
        this.renderer.clear(true, true, true);
        this.renderExternalPasses(null, ['background'], externalPasses);
        this.renderer.render(this.scene, activeCamera);
        renderViewModelLayer(this.renderer, activeCamera, this.renderOrigin);
        this.renderExternalPasses(null, ['world2D', 'entities2D', 'ui2D'], externalPasses);
        return;
      }
    }

    // Step 2: Apply post-processing effects
    if (this.compositeShaderMaterial && this.compositeMesh && this.compositeScene && this.compositeCamera) {
      // Set the source texture
      this.compositeShaderMaterial.uniforms.uTexture.value = sourceRenderTarget?.texture || null;
      this.compositeShaderMaterial.uniforms.uTime.value = this.time;
      // Written here, immediately before the composite draw, because the wave
      // centres and radii are expressed in THIS camera's terms. A value projected
      // against last frame's camera would bend the wrong part of the screen
      // exactly when the player turns.
      // The material's uniform bag is an index-signature type with no knowledge of the
      // keys the shader declares, so this needs the two-step cast. A single-step
      // cast is rejected: `IUniform<any>` is too loose to be assignable to a
      // specific shape, and pretending otherwise is what TS2352 is for.
      writeShockwaveUniforms(
        this.compositeShaderMaterial.uniforms as unknown as ShockwaveUniforms,
        activeCamera,
      );
      // Same placement rule as the shockwaves, plus one more thing this one needs:
      // the depth texture belongs to the target the WORLD was just rendered into,
      // so it can only be bound after the source target is known and must be
      // released if the composite is reached without one.
      const splatUniforms = this.compositeShaderMaterial.uniforms as unknown as BloodSplatUniforms;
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
    if (this.compositeShaderMaterial) {
      this.compositeShaderMaterial.uniforms.uColorBits.value = bits;
    }
  }

  setDitheringIntensity(intensity: number): void {
    this.config.ditheringIntensity = intensity;
    if (this.compositeShaderMaterial) {
      this.compositeShaderMaterial.uniforms.uDitheringIntensity.value = intensity;
    }
  }

  setFilmGrainIntensity(intensity: number): void {
    this.config.filmGrainIntensity = intensity;
    if (this.compositeShaderMaterial) {
      this.compositeShaderMaterial.uniforms.uFilmGrainIntensity.value = intensity;
    }
  }

  setVignetteIntensity(intensity: number): void {
    this.config.vignetteIntensity = intensity;
    if (this.compositeShaderMaterial) {
      this.compositeShaderMaterial.uniforms.uVignetteIntensity.value = intensity;
    }
  }

  setFogIntensity(intensity: number): void {
    this.config.fogIntensity = intensity;
    if (this.compositeShaderMaterial) {
      this.compositeShaderMaterial.uniforms.uFogIntensity.value = intensity;
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  isEnabled(): boolean {
    return this.enabled;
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

    const material = this.compositeShaderMaterial;
    if (material !== null) {
      material.uniforms.uColorBits.value = this.config.colorBits;
      material.uniforms.uDitheringIntensity.value = this.config.ditheringIntensity;
      material.uniforms.uFilmGrainIntensity.value = this.config.filmGrainIntensity;
      material.uniforms.uVignetteIntensity.value = this.config.vignetteIntensity;
      material.uniforms.uFogIntensity.value = this.config.fogIntensity;
    }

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

  private collectExternalPasses(): TwoDRenderPass[] {
    return listSystems()
      .flatMap((entry) => {
        const provider = entry.system as TwoDRenderPassProvider | undefined;
        return typeof provider?.getRenderPasses === 'function' ? provider.getRenderPasses() : [];
      })
      .filter((pass) => !!pass?.scene && !!pass?.camera)
      .sort((left, right) => PS1RenderingPipeline.EXTERNAL_LAYER_ORDER[left.layer] - PS1RenderingPipeline.EXTERNAL_LAYER_ORDER[right.layer]);
  }

  private renderExternalPasses(
    target: THREE.WebGLRenderTarget | null,
    layers: TwoDRenderLayer[],
    externalPasses: TwoDRenderPass[] = this.collectExternalPasses(),
  ): void {
    const passes = externalPasses.filter((pass) => layers.includes(pass.layer));
    if (passes.length === 0) return;
    const originalAutoClear = this.renderer.autoClear;
    this.renderer.autoClear = false;
    this.renderer.setRenderTarget(target);
    for (const pass of passes) {
      this.renderer.clearDepth();
      this.renderer.render(pass.scene, pass.camera);
    }
    this.renderer.autoClear = originalAutoClear;
  }

  /**
   * Cleanup
   */
  destroy(): void {
    this.renderTarget?.dispose();
    this.scaledRenderTarget?.dispose();
    this.compositeShaderMaterial?.dispose();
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
  return activePipeline === null ? null : activePipeline.getConfig();
}
