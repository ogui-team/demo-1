/**
 * SSAOPassService — Screen-Space Ambient Occlusion.
 *
 * PURPOSE
 * -------
 * Computes ambient occlusion in screen space by sampling the depth and normal
 * buffers in a hemisphere around each fragment, then applies a bilateral blur
 * to remove sampling noise while preserving sharp contact-shadow edges.
 *
 * DESIGN
 * ------
 * - Requires a depth texture and a normal texture from the main scene pass.
 * - Hemisphere sampling kernel with 16 samples, rotated by a 4x4 noise texture
 *   so adjacent pixels get different sample rotations (eliminates banding).
 * - Bilateral blur: depth-aware Gaussian blur that preserves edges where depth
 *   or normal discontinuities occur (contact shadows stay sharp).
 * - All render targets and materials registered with GPUResourceManager.
 *
 * Zero dependencies on UI, StateMachine, or server logic.
 */

import * as THREE from 'three';
import { getRenderer } from '@engine/2-systems/render/Renderer';
import { getCamera } from '@engine/2-systems/render/Camera';
import { getScene } from '@engine/2-systems/render/Scene';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';

/** Configuration for the SSAO pass. */
export interface SSAOConfig {
  /** AO radius in world units. Default 0.5. */
  radius?: number;
  /** Number of hemisphere samples. Default 16. */
  samples?: number;
  /** Bias to prevent self-occlusion. Default 0.025. */
  bias?: number;
  /** AO strength multiplier. Default 1.0. */
  strength?: number;
  /** Bilateral blur passes. Default 2. */
  blurPasses?: number;
  /** Depth threshold for bilateral blur edge preservation. Default 0.01. */
  depthThreshold?: number;
}

/** One offscreen render target pair (ping-pong for bilateral blur). */
interface RenderTargetPair {
  readonly a: THREE.WebGLRenderTarget;
  readonly b: THREE.WebGLRenderTarget;
  readonly width: number;
  readonly height: number;
}

/** Build a WebGLRenderTarget with depth buffer for AO accumulation. */
function buildAORenderTarget(width: number, height: number): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(width, height, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: false,
    stencilBuffer: false,
  });
}

/** Build a 4x4 noise rotation texture for SSAO sample rotation. */
function buildNoiseTexture(): THREE.DataTexture {
  const size = 4;
  const data = new Float32Array(size * size * 3);
  for (let i = 0; i < size * size * 3; i += 3) {
    data[i] = Math.random() * 2.0 - 1.0;     // x
    data[i + 1] = Math.random() * 2.0 - 1.0; // y
    data[i + 2] = 0.0;                       // z (unused)
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.FloatType);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.needsUpdate = true;
  return texture;
}

/** Generate hemisphere sample kernel. */
function buildSampleKernel(samples: number): Float32Array {
  const kernel = new Float32Array(samples * 3);
  for (let i = 0; i < samples; i++) {
    const x = Math.random() * 2.0 - 1.0;
    const y = Math.random() * 2.0 - 1.0;
    const z = Math.random();
    const len = Math.sqrt(x * x + y * y + z * z);
    kernel[i * 3] = x / len;
    kernel[i * 3 + 1] = y / len;
    kernel[i * 3 + 2] = z / len;
    // Scale samples toward the center of the hemisphere.
    const scale = i / samples;
    kernel[i * 3] *= scale * scale;
    kernel[i * 3 + 1] *= scale * scale;
    kernel[i * 3 + 2] *= scale * scale;
  }
  return kernel;
}

/** SSAO vertex shader. */
const SSAO_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position, 1.0);
}
`;

/** SSAO fragment shader: hemisphere sampling with depth + normal buffers.
 *
 * When tNormal is the same as tDepth (no separate normal pass), normals are
 * reconstructed from depth differences using finite differences.
 */
const SSAO_FRAG = /* glsl */ `
uniform sampler2D tDepth;
uniform sampler2D tNormal;
uniform sampler2D tNoise;
uniform vec3 uSamples[16];
uniform float uRadius;
uniform float uBias;
uniform float uStrength;
uniform vec2 uTexelSize;
uniform mat4 uProjection;
uniform mat4 uView;
varying vec2 vUv;

float getViewPosition(vec2 uv, float depth) {
  float z = depth * 2.0 - 1.0;
  vec4 clipPos = vec4(uv * 2.0 - 1.0, z, 1.0);
  vec4 viewPos = uProjection * clipPos;
  viewPos = viewPos / viewPos.w;
  return viewPos.xyz;
}

vec3 reconstructNormal(vec2 uv, float depth) {
  float eps = 0.001;
  float d = texture2D(tDepth, uv).r;
  float dx = texture2D(tDepth, uv + vec2(eps, 0.0)).r - d;
  float dy = texture2D(tDepth, uv + vec2(0.0, eps)).r - d;
  vec3 pos = getViewPosition(uv, d);
  vec3 posX = getViewPosition(uv + vec2(eps, 0.0), d + dx);
  vec3 posY = getViewPosition(uv + vec2(0.0, eps), d + dy);
  vec3 normal = normalize(cross(posX - pos, posY - pos));
  return normal;
}

void main() {
  float depth = texture2D(tDepth, vUv).r;
  if (depth >= 1.0) {
    gl_FragColor = vec4(1.0, 1.0, 1.0, 1.0);
    return;
  }

  vec3 fragPos = getViewPosition(vUv, depth);
  vec3 normal;
  if (tNormal == tDepth) {
    normal = reconstructNormal(vUv, depth);
  } else {
    normal = normalize(texture2D(tNormal, vUv).rgb * 2.0 - 1.0);
  }
  vec3 tangent = normalize(cross(vec3(0.0, 1.0, 0.0), normal));
  vec3 bitangent = cross(normal, tangent);
  mat3 TBN = mat3(tangent, bitangent, normal);

  float noiseScale = vec2(1.0 / 4.0, 1.0 / 4.0);
  vec2 noiseUV = vUv * noiseScale * vec2(800.0, 600.0);
  vec3 noiseVec = texture2D(tNoise, noiseUV).rgb;

  float occlusion = 0.0;
  for (int i = 0; i < 16; i++) {
    vec3 sample = uSamples[i];
    sample = TBN * sample;
    sample = noiseVec + sample * uRadius;
    vec4 offset = vec4(sample, 0.0);
    offset = uView * offset;
    vec4 samplePos = uProjection * offset;
    samplePos = samplePos / samplePos.w;
    samplePos.xy = samplePos.xy * 0.5 + 0.5;
    float sampleDepth = texture2D(tDepth, samplePos.xy).r;
    float rangeCheck = smoothstep(0.0, 1.0, uRadius / abs(fragPos.z - samplePos.z));
    occlusion += (sampleDepth >= samplePos.z + uBias ? 1.0 : 0.0) * rangeCheck;
  }
  occlusion = 1.0 - (occlusion / 16.0) * uStrength;
  gl_FragColor = vec4(vec3(occlusion), 1.0);
}
`;

/** Bilateral blur vertex shader. */
const BLUR_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position, 1.0);
}
`;

/** Bilateral blur fragment shader: depth-aware Gaussian blur. */
const BLUR_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform sampler2D tDepth;
uniform vec2 uTexelSize;
uniform float uDepthThreshold;
varying vec2 vUv;

void main() {
  float centerDepth = texture2D(tDepth, vUv).r;
  vec4 sum = vec4(0.0);
  float weightSum = 0.0;

  for (int i = -4; i <= 4; i++) {
    for (int j = -4; j <= 4; j++) {
      vec2 offset = vec2(float(i), float(j)) * uTexelSize;
      float sampleDepth = texture2D(tDepth, vUv + offset).r;
      float depthDiff = abs(centerDepth - sampleDepth);
      float depthWeight = exp(-depthDiff / uDepthThreshold);
      float gaussian = exp(-(float(i * i + j * j)) / 8.0);
      float weight = depthWeight * gaussian;
      sum += texture2D(tDiffuse, vUv + offset) * weight;
      weightSum += weight;
    }
  }

  gl_FragColor = sum / weightSum;
}
`;

/**
 * SSAOPassService — owns the SSAO render targets and pass chain.
 *
 * Requires depth and normal textures from the main scene pass (provided via
 * setDepthTexture / setNormalTexture). Call `render()` after the main scene
 * pass to apply AO, then `composite()` to blend AO onto the scene color.
 */
export class SSAOPassService {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly camera: THREE.Camera | null;
  private readonly manager: GPUResourceManager | null;
  private config: Required<SSAOConfig>;

  private ssaoTarget: THREE.WebGLRenderTarget | null = null;
  private blurPair: RenderTargetPair | null = null;
  private ssaoMaterial: THREE.ShaderMaterial | null = null;
  private blurMaterial: THREE.ShaderMaterial | null = null;
  private compositeMaterial: THREE.ShaderMaterial | null = null;

  private noiseTexture: THREE.DataTexture | null = null;
  private sampleKernel: Float32Array | null = null;

  private depthTexture: THREE.Texture | null = null;
  private normalTexture: THREE.Texture | null = null;

  private disposed = false;
  private enabled = true;
  private size = new THREE.Vector2(1, 1);

  private static readonly quad: THREE.Mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.MeshBasicMaterial(),
  );

  constructor(
    config: SSAOConfig = {},
    manager: GPUResourceManager | null = null,
  ) {
    const renderer = getRenderer();
    const camera = getCamera();
    if (!renderer) throw new Error('[SSAOPassService] renderer not initialized');
    if (!camera) throw new Error('[SSAOPassService] camera not initialized');

    this.renderer = renderer;
    this.camera = camera ?? null;
    this.manager = manager ?? null;

    this.config = {
      radius: config.radius ?? 0.5,
      samples: config.samples ?? 16,
      bias: config.bias ?? 0.025,
      strength: config.strength ?? 1.0,
      blurPasses: config.blurPasses ?? 2,
      depthThreshold: config.depthThreshold ?? 0.01,
    };

    this.noiseTexture = buildNoiseTexture();
    this.sampleKernel = buildSampleKernel(this.config.samples);

    this.resize(renderer.getSize(this.size).width, renderer.getSize(this.size).height);
    this.buildMaterials();
  }

  /** Set the depth texture from the main scene pass. */
  setDepthTexture(texture: THREE.Texture): void {
    this.depthTexture = texture;
  }

  /** Set the normal texture from the main scene pass. */
  setNormalTexture(texture: THREE.Texture): void {
    this.normalTexture = texture;
  }

  /** Build all shader materials. */
  private buildMaterials(): void {
    const kernel = this.sampleKernel!;
    const kernelUniforms: { value: number }[] = [];
    for (let i = 0; i < this.config.samples; i++) {
      kernelUniforms.push({ value: kernel[i * 3] });
      kernelUniforms.push({ value: kernel[i * 3 + 1] });
      kernelUniforms.push({ value: kernel[i * 3 + 2] });
    }

    this.ssaoMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: { value: null },
        tNormal: { value: null },
        tNoise: { value: this.noiseTexture },
        uRadius: { value: this.config.radius },
        uBias: { value: this.config.bias },
        uStrength: { value: this.config.strength },
        uTexelSize: { value: new THREE.Vector2(1, 1) },
        uProjection: { value: new THREE.Matrix4() },
        uView: { value: new THREE.Matrix4() },
      },
      vertexShader: SSAO_VERT,
      fragmentShader: SSAO_FRAG,
    });

    this.blurMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tDepth: { value: null },
        uTexelSize: { value: new THREE.Vector2(1, 1) },
        uDepthThreshold: { value: this.config.depthThreshold },
      },
      vertexShader: BLUR_VERT,
      fragmentShader: BLUR_FRAG,
    });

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

    if (this.manager) {
      this.manager.registerMaterial('ssao_ssao', this.ssaoMaterial);
      this.manager.registerMaterial('ssao_blur', this.blurMaterial);
      this.manager.registerMaterial('ssao_composite', this.compositeMaterial);
      if (this.noiseTexture) {
        this.manager.registerTexture('ssao_noise', this.noiseTexture);
      }
    }
  }

  /** (Re)create offscreen render targets at the given size. */
  private resize(width: number, height: number): void {
    width = Math.max(1, Math.floor(width));
    height = Math.max(1, Math.floor(height));

    if (this.ssaoTarget) this.ssaoTarget.dispose();
    this.ssaoTarget = buildAORenderTarget(width, height);
    if (this.manager) {
      this.manager.registerTexture('ssao_target', this.ssaoTarget.texture);
    }

    if (this.blurPair) {
      this.blurPair.a.dispose();
      this.blurPair.b.dispose();
    }
    this.blurPair = {
      a: buildAORenderTarget(width, height),
      b: buildAORenderTarget(width, height),
      width,
      height,
    };
    if (this.manager) {
      this.manager.registerTexture('ssao_blur_a', this.blurPair.a.texture);
      this.manager.registerTexture('ssao_blur_b', this.blurPair.b.texture);
    }

    this.size.set(width, height);
  }

  /** Handle window resize. */
  public onResize(width: number, height: number): void {
    if (this.size.x === width && this.size.y === height) return;
    this.resize(width, height);
  }

  /**
   * Run the SSAO pass: sample depth+normal buffers, apply bilateral blur,
   * return the AO texture. Call after the main scene pass.
   */
  public render(): THREE.Texture | null {
    if (this.disposed || !this.enabled || !this.ssaoTarget || !this.blurPair) return null;
    if (!this.depthTexture || !this.normalTexture) return null;

    const renderer = this.renderer;
    const cam = this.camera!;
    cam.updateMatrixWorld();
    (cam as THREE.PerspectiveCamera).updateProjectionMatrix();

    const quad = SSAOPassService.quad;

    // 1. SSAO pass: scene color → ssaoTarget.
    this.ssaoMaterial!.uniforms.tDepth.value = this.depthTexture;
    this.ssaoMaterial!.uniforms.tNormal.value = this.normalTexture;
    this.ssaoMaterial!.uniforms.uTexelSize.value.set(1 / this.size.x, 1 / this.size.y);
    this.ssaoMaterial!.uniforms.uProjection.value.copy(cam.projectionMatrix);
    this.ssaoMaterial!.uniforms.uView.value.copy(cam.matrixWorldInverse);
    (quad as any).material = this.ssaoMaterial as unknown as THREE.Material;
    renderer.setRenderTarget(this.ssaoTarget);
    renderer.clear();
    renderer.render(quad, cam);

    // 2. Bilateral blur: ping-pong between blurPair.a and blurPair.b.
    let src = this.ssaoTarget.texture;
    let dst = this.blurPair.a;
    for (let i = 0; i < this.config.blurPasses; i++) {
      this.blurMaterial!.uniforms.tDiffuse.value = src;
      this.blurMaterial!.uniforms.tDepth.value = this.depthTexture;
      this.blurMaterial!.uniforms.uTexelSize.value.set(1 / dst.width, 1 / dst.height);
      (quad as any).material = this.blurMaterial as unknown as THREE.Material;
      renderer.setRenderTarget(dst);
      renderer.clear();
      renderer.render(quad, cam);
      const tmp = src;
      src = dst.texture;
      dst = dst === this.blurPair.a ? this.blurPair.b : this.blurPair.a;
      // After first pass, dst is the other target; src is the just-written texture.
    }

    return src;
  }

  /** Composite AO onto the scene color texture. */
  public composite(sceneColor: THREE.Texture, aoTexture: THREE.Texture | null): void {
    if (this.disposed) return;
    const renderer = this.renderer;
    const quad = SSAOPassService.quad;
    this.compositeMaterial!.uniforms.tDiffuse.value = sceneColor;
    this.compositeMaterial!.uniforms.tAO.value = aoTexture ?? this.ssaoTarget!.texture;
    (quad as any).material = this.compositeMaterial as unknown as THREE.Material;
    renderer.setRenderTarget(null);
    renderer.clear();
    renderer.render(quad, this.camera!);
  }

  /** Dispose all SSAO resources. Idempotent. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.ssaoTarget) {
      this.ssaoTarget.dispose();
      this.ssaoTarget = null;
    }
    if (this.blurPair) {
      this.blurPair.a.dispose();
      this.blurPair.b.dispose();
      this.blurPair = null;
    }
    for (const mat of [this.ssaoMaterial, this.blurMaterial, this.compositeMaterial]) {
      if (mat) mat.dispose();
    }
    this.ssaoMaterial = null;
    this.blurMaterial = null;
    this.compositeMaterial = null;
    if (this.noiseTexture) {
      this.noiseTexture.dispose();
      this.noiseTexture = null;
    }
  }

  /** Whether the SSAO pass is active. */
  get isActive(): boolean {
    return !this.disposed;
  }

  /** Enable/disable the SSAO pass at runtime. */
  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  /** Set AO radius in world units. */
  public setRadius(radius: number): void {
    this.config.radius = radius;
    this.ssaoMaterial!.uniforms.uRadius.value = radius;
  }

  /** Set AO strength multiplier. */
  public setStrength(strength: number): void {
    this.config.strength = strength;
    this.ssaoMaterial!.uniforms.uStrength.value = strength;
  }

  /** Set self-occlusion bias. */
  public setBias(bias: number): void {
    this.config.bias = bias;
    this.ssaoMaterial!.uniforms.uBias.value = bias;
  }

  /** Set bilateral blur passes. */
  public setBlurPasses(passes: number): void {
    this.config.blurPasses = passes;
  }

  /** Set depth threshold for bilateral blur edge preservation. */
  public setDepthThreshold(threshold: number): void {
    this.config.depthThreshold = threshold;
    this.blurMaterial!.uniforms.uDepthThreshold.value = threshold;
  }

  /** Read the current SSAO configuration. */
  public getConfig(): Required<SSAOConfig> {
    return { ...this.config };
  }
}
