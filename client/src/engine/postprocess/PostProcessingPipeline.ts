/**
 * PostProcessingPipeline — lightweight custom post-processing pipeline.
 *
 * PURPOSE
 * -------
 * A self-contained post-processing stack built on three.js WebGLRenderTarget
 * offscreen buffers and fullscreen-quad shader passes. No external post
 * processing libraries — everything is hand-written so the pipeline stays
 * small, deterministic, and easy to audit.
 *
 * PASSES
 * ------
 * 1. Emissive Bloom — extracts bright pixels (the uTime emissive glow from
 *    Obsidian/Bloodglass tier materials), applies a dual-pass Gaussian blur
 *    (downsample + upsample), and adds the result back to the scene.
 * 2. ACES Filmic Tone Mapping — maps HDR colour to LDR with the ACES curve,
 *    plus saturation, contrast, and vignette controls.
 *
 * All offscreen render targets and textures are registered with the
 * GPUResourceManager so a scene reset releases VRAM cleanly.
 *
 * Zero dependencies on UI, StateMachine, or server logic.
 */

import * as THREE from 'three';
import { getRenderer } from '@engine/2-systems/render/Renderer';
import { getScene } from '@engine/2-systems/render/Scene';
import { getCamera } from '@engine/2-systems/render/Camera';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';
import type { SSAOPassService } from './SSAOPassService';
import type { DepthOfFieldService } from './DepthOfFieldService';

/** Configuration for the post-processing pipeline. */
export interface PostProcessingConfig {
  /** Enable the bloom pass. Default true. */
  enableBloom?: boolean;
  /** Bloom threshold — pixels brighter than this are extracted. Default 0.8. */
  bloomThreshold?: number;
  /** Bloom intensity multiplier. Default 1.2. */
  bloomIntensity?: number;
  /** Bloom blur kernel size (passes). Default 3. */
  bloomBlurPasses?: number;
  /** Enable ACES tone mapping. Default true. */
  enableToneMapping?: boolean;
  /** ACES exposure. Default 1.0. */
  exposure?: number;
  /** Colour saturation (1 = neutral). Default 1.0. */
  saturation?: number;
  /** Colour contrast (1 = neutral). Default 1.0. */
  contrast?: number;
  /** Vignette intensity (0 = off). Default 0.4. */
  vignette?: number;
}

/** One offscreen render target pair (ping-pong for blur). */
interface RenderTargetPair {
  readonly a: THREE.WebGLRenderTarget;
  readonly b: THREE.WebGLRenderTarget;
  readonly width: number;
  readonly height: number;
}

/** Fullscreen quad mesh, shared by all passes. */
let fullscreenQuad: THREE.Mesh | null = null;

function getFullscreenQuad(): THREE.Mesh {
  if (!fullscreenQuad) {
    const geo = new THREE.PlaneGeometry(2, 2);
    fullscreenQuad = new THREE.Mesh(geo, new THREE.MeshBasicMaterial());
    fullscreenQuad.frustumCulled = false;
  }
  return fullscreenQuad;
}

/** Build a WebGLRenderTarget with linear filtering, depth buffer, and depth texture. */
function buildRenderTarget(width: number, height: number): THREE.WebGLRenderTarget {
  const target = new THREE.WebGLRenderTarget(width, height, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: true,
    stencilBuffer: false,
  });
  target.texture.name = 'postprocess_target';
  // Create a depth texture so SSAO/DoF can sample scene depth.
  target.depthTexture = new THREE.DepthTexture(width, height);
  target.depthTexture.name = 'postprocess_depth';
  return target;
}

/** Extract bright pixels pass. */
const BLOOM_EXTRACT_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position, 1.0);
}
`;

const BLOOM_EXTRACT_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform float uThreshold;
varying vec2 vUv;
void main() {
  vec4 texel = texture2D(tDiffuse, vUv);
  float brightness = dot(texel.rgb, vec3(0.299, 0.587, 0.114));
  vec3 bloom = vec3(0.0);
  if (brightness > uThreshold) {
    bloom = texel.rgb * (brightness - uThreshold);
  }
  gl_FragColor = vec4(bloom, 1.0);
}
`;

const BLOOM_BLUR_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position, 1.0);
}
`;

const BLOOM_BLUR_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform vec2 uTexelSize;
uniform float uWeight[15];
varying vec2 vUv;
void main() {
  vec4 sum = vec4(0.0);
  for (int i = 0; i < 15; i++) {
    float offset = (float(i) - 7.0) * uTexelSize.x;
    sum += texture2D(tDiffuse, vUv + vec2(offset, 0.0)) * uWeight[i];
  }
  gl_FragColor = sum;
}
`;

const BLOOM_COMPOSITE_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position, 1.0);
}
`;

const BLOOM_COMPOSITE_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform sampler2D tBloom;
uniform float uIntensity;
varying vec2 vUv;
void main() {
  vec4 scene = texture2D(tDiffuse, vUv);
  vec4 bloom = texture2D(tBloom, vUv);
  vec3 result = scene.rgb + bloom.rgb * uIntensity;
  gl_FragColor = vec4(result, scene.a);
}
`;

const TONE_MAP_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position, 1.0);
}
`;

const DOF_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position, 1.0);
}
`;

const SSAO_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position, 1.0);
}
`;

const TONE_MAP_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform float uExposure;
uniform float uSaturation;
uniform float uContrast;
uniform float uVignette;
varying vec2 vUv;

// ACES Filmic Tone Mapping (ACES 1.0.3 SDR)
vec3 ACESFilm(vec3 x) {
  float a = 2.51;
  float b = 0.03;
  float c = 2.43;
  float d = 0.59;
  float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  vec4 texel = texture2D(tDiffuse, vUv);
  vec3 color = texel.rgb * uExposure;
  color = ACESFilm(color);

  // Saturation.
  float luminance = dot(color, vec3(0.299, 0.587, 0.114));
  color = mix(vec3(luminance), color, uSaturation);

  // Contrast around 0.5.
  color = (color - 0.5) * uContrast + 0.5;
  color = clamp(color, 0.0, 1.0);

  // Vignette.
  vec2 uv = vUv - 0.5;
  float d = length(uv);
  float vignette = smoothstep(0.7, 0.3, d) * uVignette;
  color *= (1.0 - vignette);

  gl_FragColor = vec4(color, texel.a);
}
`;

/**
 * PostProcessingPipeline — owns the offscreen targets and the pass chain.
 *
 * Call `render(scene, camera)` instead of `renderer.render(scene, camera)` to
 * run the full pipeline. The pipeline renders the scene into an offscreen
 * target, runs bloom + tone mapping, and composites to the screen.
 */
export class PostProcessingPipeline {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera | null;
  private readonly manager: GPUResourceManager | null;
  private config: Required<PostProcessingConfig>;

  private renderTarget: THREE.WebGLRenderTarget | null = null;
  private bloomPair: RenderTargetPair | null = null;
  private bloomExtractMaterial: THREE.ShaderMaterial | null = null;
  private bloomBlurMaterial: THREE.ShaderMaterial | null = null;
  private bloomCompositeMaterial: THREE.ShaderMaterial | null = null;
  private toneMapMaterial: THREE.ShaderMaterial | null = null;
  private compositeMaterial: THREE.ShaderMaterial | null = null;
  private dofCompositeMaterial: THREE.ShaderMaterial | null = null;
  private ssaoService: SSAOPassService | null = null;
  private dofService: DepthOfFieldService | null = null;

  private disposed = false;
  private size = new THREE.Vector2(1, 1);

  constructor(
    config: PostProcessingConfig = {},
    manager: GPUResourceManager | null = null,
    ssaoService: SSAOPassService | null = null,
    dofService: DepthOfFieldService | null = null,
  ) {
    const renderer = getRenderer();
    const scene = getScene();
    const camera = getCamera();
    if (!renderer) throw new Error('[PostProcessingPipeline] renderer not initialized');
    if (!scene) throw new Error('[PostProcessingPipeline] scene not initialized');

    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera ?? null;
    this.manager = manager ?? null;
    this.ssaoService = ssaoService ?? null;
    this.dofService = dofService ?? null;

    this.config = {
      enableBloom: config.enableBloom ?? true,
      bloomThreshold: config.bloomThreshold ?? 0.8,
      bloomIntensity: config.bloomIntensity ?? 1.2,
      bloomBlurPasses: config.bloomBlurPasses ?? 3,
      enableToneMapping: config.enableToneMapping ?? true,
      exposure: config.exposure ?? 1.0,
      saturation: config.saturation ?? 1.0,
      contrast: config.contrast ?? 1.0,
      vignette: config.vignette ?? 0.4,
    };

    this.resize(renderer.getSize(this.size).width, renderer.getSize(this.size).height);
    this.buildMaterials();
  }

  /** Build all shader materials. */
  private buildMaterials(): void {
    this.bloomExtractMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uThreshold: { value: this.config.bloomThreshold },
      },
      vertexShader: BLOOM_EXTRACT_VERT,
      fragmentShader: BLOOM_EXTRACT_FRAG,
    });

    const weights = new Float32Array(15);
    const sigma = 2.0;
    let sum = 0;
    for (let i = 0; i < 15; i++) {
      const x = i - 7;
      weights[i] = Math.exp(-(x * x) / (2 * sigma * sigma));
      sum += weights[i];
    }
    for (let i = 0; i < 15; i++) weights[i] /= sum;

    this.bloomBlurMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uTexelSize: { value: new THREE.Vector2(1, 1) },
        uWeight: { value: weights },
      },
      vertexShader: BLOOM_BLUR_VERT,
      fragmentShader: BLOOM_BLUR_FRAG,
    });

    this.bloomCompositeMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tBloom: { value: null },
        uIntensity: { value: this.config.bloomIntensity },
      },
      vertexShader: BLOOM_COMPOSITE_VERT,
      fragmentShader: BLOOM_COMPOSITE_FRAG,
    });

    this.toneMapMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uExposure: { value: this.config.exposure },
        uSaturation: { value: this.config.saturation },
        uContrast: { value: this.config.contrast },
        uVignette: { value: this.config.vignette },
      },
      vertexShader: TONE_MAP_VERT,
      fragmentShader: TONE_MAP_FRAG,
    });

    // DoF composite: blend scene with blurred based on CoC.
    this.dofCompositeMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tBlur: { value: null },
        tCoc: { value: null },
      },
      vertexShader: DOF_VERT,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform sampler2D tBlur;
        uniform sampler2D tCoc;
        varying vec2 vUv;
        void main() {
          vec4 scene = texture2D(tDiffuse, vUv);
          vec4 blur = texture2D(tBlur, vUv);
          float coc = texture2D(tCoc, vUv).r;
          vec3 result = mix(scene.rgb, blur.rgb, coc);
          gl_FragColor = vec4(result, scene.a);
        }
      `,
    });

    // SSAO composite: multiply scene color by AO.
    this.compositeMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tAO: { value: null },
      },
      vertexShader: SSAO_VERT,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform sampler2D tAO;
        varying vec2 vUv;
        void main() {
          vec4 scene = texture2D(tDiffuse, vUv);
          float ao = texture2D(tAO, vUv).r;
          gl_FragColor = vec4(scene.rgb * ao, scene.a);
        }
      `,
    });

    // Register materials with the GPUResourceManager for clean VRAM release.
    if (this.manager) {
      this.manager.registerMaterial('pp_bloom_extract', this.bloomExtractMaterial);
      this.manager.registerMaterial('pp_bloom_blur', this.bloomBlurMaterial);
      this.manager.registerMaterial('pp_bloom_composite', this.bloomCompositeMaterial);
      this.manager.registerMaterial('pp_tone_map', this.toneMapMaterial);
      this.manager.registerMaterial('pp_dof_composite', this.dofCompositeMaterial);
      this.manager.registerMaterial('pp_ssao_composite', this.compositeMaterial);
    }
  }

  /** (Re)create offscreen render targets at the given size. */
  private resize(width: number, height: number): void {
    width = Math.max(1, Math.floor(width));
    height = Math.max(1, Math.floor(height));

    if (this.renderTarget) {
      this.renderTarget.dispose();
    }
    this.renderTarget = buildRenderTarget(width, height);
    if (this.manager) {
      this.manager.registerTexture('pp_main_target', this.renderTarget.texture);
    }

    if (this.bloomPair) {
      this.bloomPair.a.dispose();
      this.bloomPair.b.dispose();
    }
    const halfW = Math.max(1, width / 2);
    const halfH = Math.max(1, height / 2);
    this.bloomPair = {
      a: buildRenderTarget(halfW, halfH),
      b: buildRenderTarget(halfW, halfH),
      width: halfW,
      height: halfH,
    };
    if (this.manager) {
      this.manager.registerTexture('pp_bloom_a', this.bloomPair.a.texture);
      this.manager.registerTexture('pp_bloom_b', this.bloomPair.b.texture);
    }

    this.size.set(width, height);
  }

  /** Handle window resize. */
  public onResize(width: number, height: number): void {
    if (this.size.x === width && this.size.y === height) return;
    this.resize(width, height);
  }

  /**
   * Render the full pipeline: scene → offscreen → SSAO → DoF → bloom → tone map → screen.
   * Call this instead of renderer.render(scene, camera).
   */
  public render(scene: THREE.Scene, camera: THREE.Camera): void {
    if (this.disposed) return;

    const renderer = this.renderer;
    const target = this.renderTarget!;
    const quad = getFullscreenQuad();

    // 1. Render the main scene into the offscreen target (with depth buffer).
    renderer.setRenderTarget(target);
    renderer.clear();
    renderer.render(scene, camera);

    // 2. SSAO pass: depth + normal → AO texture.
    let aoTexture: THREE.Texture | null = null;
    if (this.ssaoService && this.ssaoService.isActive) {
      this.ssaoService.setDepthTexture(target.depthTexture!);
      this.ssaoService.setNormalTexture(target.depthTexture!);
      aoTexture = this.ssaoService.render();
    }

    // 3. DoF pass: depth → blurred texture.
    let dofTexture: THREE.Texture | null = null;
    if (this.dofService && this.dofService.isActive) {
      this.dofService.setDepthTexture(target.depthTexture!);
      dofTexture = this.dofService.render();
    }

    // 4. Bloom pass (if enabled).
    if (this.config.enableBloom && this.bloomPair) {
      const { a, b } = this.bloomPair;

      // Extract bright pixels into target A.
      this.bloomExtractMaterial!.uniforms.tDiffuse.value = target.texture;
      quad.material = this.bloomExtractMaterial!;
      renderer.setRenderTarget(a);
      renderer.clear();
      renderer.render(quad, camera);

      // Horizontal blur: A → B.
      this.bloomBlurMaterial!.uniforms.tDiffuse.value = a.texture;
      this.bloomBlurMaterial!.uniforms.uTexelSize.value.set(1 / a.width, 0);
      quad.material = this.bloomBlurMaterial!;
      renderer.setRenderTarget(b);
      renderer.clear();
      renderer.render(quad, camera);

      // Vertical blur: B → A.
      this.bloomBlurMaterial!.uniforms.tDiffuse.value = b.texture;
      this.bloomBlurMaterial!.uniforms.uTexelSize.value.set(0, 1 / b.height);
      quad.material = this.bloomBlurMaterial!;
      renderer.setRenderTarget(a);
      renderer.clear();
      renderer.render(quad, camera);

      // Composite scene + bloom back into the main target.
      this.bloomCompositeMaterial!.uniforms.tDiffuse.value = target.texture;
      this.bloomCompositeMaterial!.uniforms.tBloom.value = a.texture;
      quad.material = this.bloomCompositeMaterial!;
      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(quad, camera);
    }

    // 5. Composite SSAO + DoF onto the main target.
    if (aoTexture || dofTexture) {
      // Apply SSAO: multiply scene color by AO.
      if (aoTexture) {
        this.compositeMaterial!.uniforms.tDiffuse.value = target.texture;
        this.compositeMaterial!.uniforms.tAO.value = aoTexture;
        quad.material = this.compositeMaterial!;
        renderer.setRenderTarget(target);
        renderer.clear();
        renderer.render(quad, camera);
      }
      // Apply DoF: blend scene with blurred based on CoC.
      if (dofTexture) {
        this.dofCompositeMaterial!.uniforms.tDiffuse.value = target.texture;
        this.dofCompositeMaterial!.uniforms.tBlur.value = dofTexture;
        this.dofCompositeMaterial!.uniforms.tCoc.value = this.dofService!.cocTargetTexture;
        quad.material = this.dofCompositeMaterial!;
        renderer.setRenderTarget(target);
        renderer.clear();
        renderer.render(quad, camera);
      }
    }

    // 6. Tone mapping pass: main target → screen.
    renderer.setRenderTarget(null);
    renderer.clear();
    this.toneMapMaterial!.uniforms.tDiffuse.value = target.texture;
    quad.material = this.toneMapMaterial!;
    renderer.render(quad, camera);
  }

  /** Update configuration at runtime. */
  public setConfig(updates: Partial<PostProcessingConfig>): void {
    if (updates.enableBloom !== undefined) this.config.enableBloom = updates.enableBloom;
    if (updates.bloomThreshold !== undefined) {
      this.config.bloomThreshold = updates.bloomThreshold;
      this.bloomExtractMaterial!.uniforms.uThreshold.value = updates.bloomThreshold;
    }
    if (updates.bloomIntensity !== undefined) {
      this.config.bloomIntensity = updates.bloomIntensity;
      this.bloomCompositeMaterial!.uniforms.uIntensity.value = updates.bloomIntensity;
    }
    if (updates.exposure !== undefined) {
      this.config.exposure = updates.exposure;
      this.toneMapMaterial!.uniforms.uExposure.value = updates.exposure;
    }
    if (updates.saturation !== undefined) {
      this.config.saturation = updates.saturation;
      this.toneMapMaterial!.uniforms.uSaturation.value = updates.saturation;
    }
    if (updates.contrast !== undefined) {
      this.config.contrast = updates.contrast;
      this.toneMapMaterial!.uniforms.uContrast.value = updates.contrast;
    }
    if (updates.vignette !== undefined) {
      this.config.vignette = updates.vignette;
      this.toneMapMaterial!.uniforms.uVignette.value = updates.vignette;
    }
    if (updates.enableToneMapping !== undefined) this.config.enableToneMapping = updates.enableToneMapping;
  }

  /** Enable/disable the bloom pass at runtime. */
  public setBloom(enabled: boolean): void {
    this.config.enableBloom = enabled;
  }

  /** Enable/disable ACES tone mapping at runtime. */
  public setToneMapping(enabled: boolean): void {
    this.config.enableToneMapping = enabled;
  }

  /** Set bloom threshold (pixels brighter than this are extracted). */
  public setBloomThreshold(threshold: number): void {
    this.config.bloomThreshold = threshold;
    this.bloomExtractMaterial!.uniforms.uThreshold.value = threshold;
  }

  /** Set bloom intensity multiplier. */
  public setBloomIntensity(intensity: number): void {
    this.config.bloomIntensity = intensity;
    this.bloomCompositeMaterial!.uniforms.uIntensity.value = intensity;
  }

  /** Set ACES exposure. */
  public setExposure(exposure: number): void {
    this.config.exposure = exposure;
    this.toneMapMaterial!.uniforms.uExposure.value = exposure;
  }

  /** Set colour saturation (1 = neutral). */
  public setSaturation(saturation: number): void {
    this.config.saturation = saturation;
    this.toneMapMaterial!.uniforms.uSaturation.value = saturation;
  }

  /** Set colour contrast (1 = neutral). */
  public setContrast(contrast: number): void {
    this.config.contrast = contrast;
    this.toneMapMaterial!.uniforms.uContrast.value = contrast;
  }

  /** Set vignette intensity (0 = off). */
  public setVignette(vignette: number): void {
    this.config.vignette = vignette;
    this.toneMapMaterial!.uniforms.uVignette.value = vignette;
  }

  /** Read the current post-processing configuration. */
  public getConfig(): Required<PostProcessingConfig> {
    return { ...this.config };
  }

  /** Dispose all pipeline resources. Idempotent. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.renderTarget) {
      this.renderTarget.dispose();
      this.renderTarget = null;
    }
    if (this.bloomPair) {
      this.bloomPair.a.dispose();
      this.bloomPair.b.dispose();
      this.bloomPair = null;
    }
    for (const mat of [
      this.bloomExtractMaterial,
      this.bloomBlurMaterial,
      this.bloomCompositeMaterial,
      this.toneMapMaterial,
      this.dofCompositeMaterial,
      this.compositeMaterial,
    ]) {
      if (mat) mat.dispose();
    }
    this.bloomExtractMaterial = null;
    this.bloomBlurMaterial = null;
    this.bloomCompositeMaterial = null;
    this.toneMapMaterial = null;
    this.dofCompositeMaterial = null;
    this.compositeMaterial = null;
  }

  /** Whether the pipeline is active. */
  get isActive(): boolean {
    return !this.disposed;
  }
}
