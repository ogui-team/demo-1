/**
 * DepthOfFieldService — distance-based Bokeh Depth of Field.
 *
 * PURPOSE
 * -------
 * Applies cinematic depth-of-field blur based on per-fragment depth distance
 * from a focus plane. Features dynamic focus distance tracking (autofocus on
 * a target entity position) with customizable Circle of Confusion (CoC).
 *
 * DESIGN
 * ------
 * - Requires a depth texture from the main scene pass.
 * - Computes CoC per fragment: CoC = |depth - focusDistance| / focusDistance
 *   scaled by aperture and focal length.
 * - Two-pass Gaussian blur (horizontal + vertical) weighted by CoC so only
 *   out-of-focus regions blur; sharp focus plane stays crisp.
 * - Autofocus: `setFocusTarget(position)` tracks a world position each frame.
 * - All render targets and materials registered with GPUResourceManager.
 *
 * Zero dependencies on UI, StateMachine, or server logic.
 */

import * as THREE from 'three';
import { getRenderer } from '@engine/2-systems/render/Renderer';
import { getCamera } from '@engine/2-systems/render/Camera';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';

/** Configuration for the depth of field pass. */
export interface DepthOfFieldConfig {
  /** Focus distance in world units. Default 10. */
  readonly focusDistance?: number;
  /** Aperture size (larger = more blur). Default 2.8. */
  readonly aperture?: number;
  /** Focal length in mm. Default 50. */
  readonly focalLength?: number;
  /** Max blur radius in pixels. Default 8. */
  readonly maxBlurRadius?: number;
  /** Gaussian blur passes per direction. Default 2. */
  readonly blurPasses?: number;
  /** Autofocus target position (world space). Null disables autofocus. */
  readonly focusTarget?: { x: number; y: number; z: number } | null;
}

/** One offscreen render target pair (ping-pong for blur). */
interface RenderTargetPair {
  readonly a: THREE.WebGLRenderTarget;
  readonly b: THREE.WebGLRenderTarget;
  readonly width: number;
  readonly height: number;
}

/** Build a WebGLRenderTarget for CoC and blur accumulation. */
function buildDoFRenderTarget(width: number, height: number): THREE.WebGLRenderTarget {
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

/** DoF vertex shader. */
const DOF_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position, 1.0);
}
`;

/** CoC computation fragment shader. */
const COC_FRAG = /* glsl */ `
uniform sampler2D tDepth;
uniform float uFocusDistance;
uniform float uAperture;
uniform float uFocalLength;
uniform float uMaxBlurRadius;
uniform vec2 uTexelSize;
uniform mat4 uProjection;
varying vec2 vUv;

void main() {
  float depth = texture2D(tDepth, vUv).r;
  if (depth >= 1.0) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  // Convert depth to view-space Z.
  float z = depth * 2.0 - 1.0;
  float viewZ = (2.0 * uProjection[2][3]) / (z - uProjection[2][2]);
  viewZ = abs(viewZ);

  // Circle of Confusion: CoC = |focusDistance - viewZ| * aperture / (focalLength * viewZ)
  float coc = abs(uFocusDistance - viewZ) * uAperture / (uFocalLength * viewZ);
  coc = clamp(coc * uMaxBlurRadius, 0.0, 1.0);

  gl_FragColor = vec4(coc, coc, coc, 1.0);
}
`;

/** Gaussian blur fragment shader (CoC-weighted). */
const BLUR_FRAG = /* glsl */ `
uniform sampler2D tDiffuse;
uniform sampler2D tCoc;
uniform vec2 uTexelSize;
uniform float uDirection; // 0 = horizontal, 1 = vertical
varying vec2 vUv;

void main() {
  float centerCoc = texture2D(tCoc, vUv).r;
  vec4 sum = vec4(0.0);
  float weightSum = 0.0;

  // 9-tap Gaussian kernel.
  float weights[9] = float[](0.05, 0.09, 0.12, 0.15, 0.16, 0.15, 0.12, 0.09, 0.05);

  for (int i = -4; i <= 4; i++) {
    vec2 offset = uDirection == 0.0
      ? vec2(float(i), 0.0) * uTexelSize
      : vec2(0.0, float(i)) * uTexelSize;
    float sampleCoc = texture2D(tCoc, vUv + offset).r;
    // Blend weight by CoC similarity: don't blur across depth discontinuities.
    float cocDiff = abs(centerCoc - sampleCoc);
    float depthWeight = exp(-cocDiff * 5.0);
    float weight = weights[i + 4] * depthWeight;
    sum += texture2D(tDiffuse, vUv + offset) * weight;
    weightSum += weight;
  }

  gl_FragColor = sum / weightSum;
}
`;

/** Composite fragment shader: blend blurred and sharp based on CoC. */
const COMPOSITE_FRAG = /* glsl */ `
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
`;

/**
 * DepthOfFieldService — owns the DoF render targets and pass chain.
 *
 * Requires a depth texture from the main scene pass (provided via
 * setDepthTexture). Call `render()` after the main scene pass to apply DoF,
 * then `composite()` to blend the result onto the scene color.
 */
export class DepthOfFieldService {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly camera: THREE.Camera | null;
  private readonly manager: GPUResourceManager | null;
  private readonly config: DepthOfFieldConfig;

  private cocTarget: THREE.WebGLRenderTarget | null = null;

  private focusDistance: number;
  private aperture: number;
  private focalLength: number;
  private maxBlurRadius: number;
  private blurPair: RenderTargetPair | null = null;
  private cocMaterial: THREE.ShaderMaterial | null = null;
  private blurMaterial: THREE.ShaderMaterial | null = null;
  private compositeMaterial: THREE.ShaderMaterial | null = null;

  private depthTexture: THREE.Texture | null = null;

  private disposed = false;
  private enabled = true;
  private size = new THREE.Vector2(1, 1);

  /** Autofocus target position (world space), updated each frame. */
  private focusTarget: { x: number; y: number; z: number } | null = null;

  private static readonly quad: THREE.Mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.MeshBasicMaterial(),
  );

  constructor(
    config: DepthOfFieldConfig = {},
    manager: GPUResourceManager | null = null,
  ) {
    const renderer = getRenderer();
    const camera = getCamera();
    if (!renderer) throw new Error('[DepthOfFieldService] renderer not initialized');
    if (!camera) throw new Error('[DepthOfFieldService] camera not initialized');

    this.renderer = renderer;
    this.camera = camera ?? null;
    this.manager = manager ?? null;

    this.config = config;
    this.focusDistance = config.focusDistance ?? 10;
    this.aperture = config.aperture ?? 2.8;
    this.focalLength = config.focalLength ?? 50;
    this.maxBlurRadius = config.maxBlurRadius ?? 8;

    this.focusTarget = config.focusTarget ?? null;

    this.resize(renderer.getSize(this.size).width, renderer.getSize(this.size).height);
    this.buildMaterials();
  }

  /** Set the depth texture from the main scene pass. */
  setDepthTexture(texture: THREE.Texture): void {
    this.depthTexture = texture;
  }

  /** Build all shader materials. */
  private buildMaterials(): void {
    this.cocMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: { value: null },
        uFocusDistance: { value: this.config.focusDistance },
        uAperture: { value: this.config.aperture },
        uFocalLength: { value: this.config.focalLength },
        uMaxBlurRadius: { value: this.config.maxBlurRadius },
        uTexelSize: { value: new THREE.Vector2(1, 1) },
        uProjection: { value: new THREE.Matrix4() },
      },
      vertexShader: DOF_VERT,
      fragmentShader: COC_FRAG,
    });

    this.blurMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tCoc: { value: null },
        uTexelSize: { value: new THREE.Vector2(1, 1) },
        uDirection: { value: 0 },
      },
      vertexShader: DOF_VERT,
      fragmentShader: BLUR_FRAG,
    });

    this.compositeMaterial = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tBlur: { value: null },
        tCoc: { value: null },
      },
      vertexShader: DOF_VERT,
      fragmentShader: COMPOSITE_FRAG,
    });

    if (this.manager) {
      this.manager.registerMaterial('dof_coc', this.cocMaterial);
      this.manager.registerMaterial('dof_blur', this.blurMaterial);
      this.manager.registerMaterial('dof_composite', this.compositeMaterial);
    }
  }

  /** (Re)create offscreen render targets at the given size. */
  private resize(width: number, height: number): void {
    width = Math.max(1, Math.floor(width));
    height = Math.max(1, Math.floor(height));

    if (this.cocTarget) this.cocTarget.dispose();
    this.cocTarget = buildDoFRenderTarget(width, height);
    if (this.manager) {
      this.manager.registerTexture('dof_coc_target', this.cocTarget.texture);
    }

    if (this.blurPair) {
      this.blurPair.a.dispose();
      this.blurPair.b.dispose();
    }
    this.blurPair = {
      a: buildDoFRenderTarget(width, height),
      b: buildDoFRenderTarget(width, height),
      width,
      height,
    };
    if (this.manager) {
      this.manager.registerTexture('dof_blur_a', this.blurPair.a.texture);
      this.manager.registerTexture('dof_blur_b', this.blurPair.b.texture);
    }

    this.size.set(width, height);
  }

  /** Handle window resize. */
  public onResize(width: number, height: number): void {
    if (this.size.x === width && this.size.y === height) return;
    this.resize(width, height);
  }

  /**
   * Run the DoF pass: compute CoC, blur, return the blurred texture.
   * Call after the main scene pass.
   */
  public render(): THREE.Texture | null {
    if (this.disposed || !this.enabled || !this.cocTarget || !this.blurPair) return null;
    if (!this.depthTexture) return null;

    const renderer = this.renderer;
    const cam = this.camera!;
    cam.updateMatrixWorld();
    (cam as THREE.PerspectiveCamera).updateProjectionMatrix();

    const quad = DepthOfFieldService.quad;

    // Autofocus: update focus distance from target position.
    if (this.focusTarget && this.camera) {
      const camPos = this.camera.position;
      const dx = this.focusTarget.x - camPos.x;
      const dy = this.focusTarget.y - camPos.y;
      const dz = this.focusTarget.z - camPos.z;
      this.focusDistance = Math.sqrt(dx * dx + dy * dy + dz * dz);
      this.cocMaterial!.uniforms.uFocusDistance.value = this.focusDistance;
    }

    // 1. CoC pass: depth → cocTarget.
    this.cocMaterial!.uniforms.tDepth.value = this.depthTexture;
    this.cocMaterial!.uniforms.uFocusDistance.value = this.focusDistance;
    this.cocMaterial!.uniforms.uAperture.value = this.aperture;
    this.cocMaterial!.uniforms.uFocalLength.value = this.focalLength;
    this.cocMaterial!.uniforms.uMaxBlurRadius.value = this.maxBlurRadius;
    this.cocMaterial!.uniforms.uTexelSize.value.set(1 / this.size.x, 1 / this.size.y);
    this.cocMaterial!.uniforms.uProjection.value.copy(cam.projectionMatrix);
    (quad as any).material = this.cocMaterial as unknown as THREE.Material;
    renderer.setRenderTarget(this.cocTarget!);
    renderer.clear();
    renderer.render(quad, cam);

    // 2. Two-pass Gaussian blur: horizontal then vertical.
    const blurPair: RenderTargetPair = this.blurPair!;
    let src: THREE.WebGLRenderTarget = this.cocTarget!;
    let dst: THREE.WebGLRenderTarget = blurPair.a;
    const blurMat = this.blurMaterial!;
    for (let pass = 0; pass < (this.config.blurPasses ?? 2); pass++) {
      // Horizontal blur: src → dst.
      (blurMat.uniforms.tDiffuse as THREE.IUniform).value = src.texture;
      (blurMat.uniforms.tCoc as THREE.IUniform).value = this.cocTarget!.texture;
      blurMat.uniforms.uTexelSize.value.set(1 / dst.width, 0);
      blurMat.uniforms.uDirection.value = 0;
      quad.material = blurMat;
      renderer.setRenderTarget(dst);
      renderer.clear();
      renderer.render(quad, cam);

      // Vertical blur: dst → src.
      (blurMat.uniforms.tDiffuse as THREE.IUniform).value = dst.texture;
      blurMat.uniforms.uTexelSize.value.set(0, 1 / dst.height);
      blurMat.uniforms.uDirection.value = 1;
      quad.material = blurMat;
      renderer.setRenderTarget(src);
      renderer.clear();
      renderer.render(quad, cam);
    }

    return src.texture;
  }

  /** Composite DoF-blurred result onto the scene color texture. */
  public composite(sceneColor: THREE.Texture, blurTexture: THREE.Texture | null): void {
    if (this.disposed) return;
    const renderer = this.renderer;
    const quad = DepthOfFieldService.quad;
    this.compositeMaterial!.uniforms.tDiffuse.value = sceneColor;
    this.compositeMaterial!.uniforms.tBlur.value = blurTexture ?? this.blurPair!.a.texture;
    this.compositeMaterial!.uniforms.tCoc.value = this.cocTarget!.texture;
    (quad as any).material = this.compositeMaterial as unknown as THREE.Material;
    renderer.setRenderTarget(null);
    renderer.clear();
    renderer.render(quad, this.camera!);
  }

  /** Dispose all DoF resources. Idempotent. */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.cocTarget) {
      this.cocTarget.dispose();
      this.cocTarget = null;
    }
    if (this.blurPair) {
      this.blurPair.a.dispose();
      this.blurPair.b.dispose();
      this.blurPair = null;
    }
    for (const mat of [this.cocMaterial, this.blurMaterial, this.compositeMaterial]) {
      if (mat) mat.dispose();
    }
    this.cocMaterial = null;
    this.blurMaterial = null;
    this.compositeMaterial = null;
  }

  /** Whether the DoF pass is active. */
  get isActive(): boolean {
    return !this.disposed;
  }

  /** The CoC render target texture (for DoF composite in the pipeline). */
  get cocTargetTexture(): THREE.Texture | null {
    return this.cocTarget?.texture ?? null;
  }

  /** Enable/disable the DoF pass at runtime. */
  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  /** Set the focus distance directly (world units). */
  public setFocusDistance(distance: number): void {
    this.focusDistance = Math.max(0.1, distance);
    this.cocMaterial!.uniforms.uFocusDistance.value = this.focusDistance;
  }

  /** Set aperture size (larger = more blur). */
  public setAperture(aperture: number): void {
    this.aperture = aperture;
    this.cocMaterial!.uniforms.uAperture.value = aperture;
  }

  /** Set focal length in mm. */
  public setFocalLength(focalLength: number): void {
    this.focalLength = focalLength;
    this.cocMaterial!.uniforms.uFocalLength.value = focalLength;
  }

  /** Set max blur radius in pixels. */
  public setMaxBlurRadius(maxBlurRadius: number): void {
    this.maxBlurRadius = maxBlurRadius;
    this.cocMaterial!.uniforms.uMaxBlurRadius.value = maxBlurRadius;
  }

  /** Set the autofocus target position (world space). Null disables autofocus. */
  public setFocusTarget(position: { x: number; y: number; z: number } | null): void {
    this.focusTarget = position;
  }

  /** Read the current DoF configuration. */
  public getConfig(): DepthOfFieldConfig {
    return {
      focusDistance: this.focusDistance,
      aperture: this.aperture,
      focalLength: this.focalLength,
      maxBlurRadius: this.maxBlurRadius,
      blurPasses: this.config.blurPasses,
      focusTarget: this.focusTarget,
    };
  }
}
