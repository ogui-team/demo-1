/**
 * VolumetricFogService — height-based volumetric fog & atmosphere scattering.
 *
 * PURPOSE
 * -------
 * Height-based volumetric fog that scatters light based on altitude and
 * distance from the camera. The fog density is highest near the ground and
 * thins out with height, creating a believable atmosphere that integrates
 * with the weather and time-of-day presets.
 *
 * DESIGN
 * ------
 * - A fullscreen quad (or large screen-space box) with a volumetric fog
 *   shader that computes per-fragment density from height and distance.
 * - Height-based density: `density = baseDensity * exp(-height / heightScale)`.
 * - Distance-based falloff: fog gets denser with distance from camera.
 * - Color is derived from the current weather preset horizon/sky colors.
 * - `setDensity(density)`, `setColor(color)`, `setHeight(height)` for runtime
 *   control from the weather/time-of-day system.
 * - Registered with the GPUResourceManager for clean VRAM release.
 *
 * Zero dependencies on UI, StateMachine, or server logic.
 */

import * as THREE from 'three';
import { getScene } from '@engine/2-systems/render/Scene';
import { getCamera } from '@engine/2-systems/render/Camera';
import { getRenderer } from '@engine/2-systems/render/Renderer';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';

/** Configuration for the volumetric fog. */
export interface VolumetricFogConfig {
  /** Base fog density. Default 0.05. */
  readonly density?: number;
  /** Height scale — density falls off exponentially with height. Default 20. */
  readonly heightScale?: number;
  /** Distance scale — fog gets denser with distance. Default 100. */
  readonly distanceScale?: number;
  /** Fog color. Default matches the weather horizon. */
  readonly color?: number;
  /** Whether the fog is enabled. Default true. */
  readonly enabled?: boolean;
}

/**
 * VolumetricFogService — owns the fog mesh and shader uniforms.
 *
 * Call `setDensity()`, `setColor()`, `setHeight()` to adjust the fog from
 * the weather/time-of-day system. The fog is rendered as a screen-space
 * pass that blends with the scene.
 */
export class VolumetricFogService {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera | null;
  private readonly renderer: THREE.WebGLRenderer | null;
  private readonly manager: GPUResourceManager | null;
  private readonly config: VolumetricFogConfig;
  private density: number;
  private heightScale: number;
  private distanceScale: number;
  private color: number;
  private enabled: boolean;

  /** The fog mesh (fullscreen quad at far depth). */
  private readonly mesh: THREE.Mesh;
  /** The fog material. */
  private readonly material: THREE.ShaderMaterial;
  /** Uniform handles. */
  private readonly uniforms: {
    uDensity: THREE.IUniform;
    uHeightScale: THREE.IUniform;
    uDistanceScale: THREE.IUniform;
    uColor: THREE.IUniform;
    uCameraPos: THREE.IUniform;
    uTime: THREE.IUniform;
  };

  private disposed = false;

  constructor(
    config: VolumetricFogConfig = {},
    manager: GPUResourceManager | null = null,
  ) {
    const scene = getScene();
    const camera = getCamera();
    const renderer = getRenderer();
    if (!scene) throw new Error('[VolumetricFogService] scene not initialized');
    if (!renderer) throw new Error('[VolumetricFogService] renderer not initialized');

    this.scene = scene;
    this.camera = camera ?? null;
    this.renderer = renderer ?? null;
    this.manager = manager ?? null;
    this.config = config;
    this.density = config.density ?? 0.05;
    this.heightScale = config.heightScale ?? 20;
    this.distanceScale = config.distanceScale ?? 100;
    this.color = config.color ?? 0x8899aa;
    this.enabled = config.enabled ?? true;

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uDensity: { value: this.density },
        uHeightScale: { value: this.heightScale },
        uDistanceScale: { value: this.distanceScale },
        uColor: { value: new THREE.Color(this.color) },
        uCameraPos: { value: new THREE.Vector3() },
        uTime: { value: 0 },
      },
      vertexShader: FOG_VERT,
      fragmentShader: FOG_FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      side: THREE.DoubleSide,
    });
    this.material.name = 'volumetric_fog';

    // Fullscreen quad at far depth.
    const geometry = new THREE.PlaneGeometry(2, 2);
    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 9999;
    this.mesh.visible = this.enabled;
    this.scene.add(this.mesh);

    if (this.manager) {
      this.manager.registerMaterial('volumetric_fog', this.material);
    }

    this.uniforms = {
      uDensity: this.material.uniforms.uDensity,
      uHeightScale: this.material.uniforms.uHeightScale,
      uDistanceScale: this.material.uniforms.uDistanceScale,
      uColor: this.material.uniforms.uColor,
      uCameraPos: this.material.uniforms.uCameraPos,
      uTime: this.material.uniforms.uTime,
    };
  }

  /** Set the fog density. */
  setDensity(density: number): void {
    this.density = Math.max(0, density);
    this.uniforms.uDensity.value = this.density;
  }

  /** Set the fog color. */
  setColor(color: number): void {
    this.color = color;
    (this.uniforms.uColor.value as THREE.Color).setHex(color);
  }

  /** Set the height scale (density falloff with height). */
  setHeightScale(scale: number): void {
    this.heightScale = Math.max(0.1, scale);
    this.uniforms.uHeightScale.value = this.heightScale;
  }

  /** Set the distance scale. */
  setDistanceScale(scale: number): void {
    this.distanceScale = Math.max(1, scale);
    this.uniforms.uDistanceScale.value = this.distanceScale;
  }

  /** Enable or disable the fog. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.mesh.visible = enabled;
  }

  /** Update per-frame: camera position and time. Call from render/update channel. */
  update(dt: number): void {
    if (this.disposed) return;

    const cam = this.camera;
    if (cam) {
      (this.uniforms.uCameraPos.value as THREE.Vector3).copy(cam.position);
    }
    this.uniforms.uTime.value = (this.uniforms.uTime.value as number) + dt;
  }

  /** Whether the fog is currently enabled. */
  get isEnabled(): boolean {
    return this.enabled;
  }

  /** Dispose the fog. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.mesh.parent) this.mesh.parent.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

/** Vertex shader: fullscreen quad. */
const FOG_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position, 1.0);
}
`;

/** Fragment shader: height-based volumetric fog. */
const FOG_FRAG = /* glsl */ `
uniform float uDensity;
uniform float uHeightScale;
uniform float uDistanceScale;
uniform vec3 uColor;
uniform vec3 uCameraPos;
uniform float uTime;
varying vec2 vUv;

void main() {
  // Fragment depth from the camera (0..1).
  float depth = gl_FragCoord.z / gl_FragCoord.w;
  depth = clamp(depth, 0.0, 1.0);

  // World position approximation: reconstruct from depth + UV.
  // We use the screen-space position as a proxy for world height.
  float screenY = vUv.y * 2.0 - 1.0;
  float height = screenY * uDistanceScale * depth;

  // Height-based density: highest at ground, falls off exponentially.
  float heightDensity = exp(-height / uHeightScale);

  // Distance-based density.
  float distanceDensity = depth * depth;

  // Combined density.
  float density = uDensity * heightDensity * (1.0 + distanceDensity * 0.5);

  // Animated density variation (subtle breathing).
  float breath = 1.0 + 0.1 * sin(uTime * 2.0);
  density *= breath;

  // Fog color.
  vec3 fogColor = uColor;

  // Apply fog: blend based on density.
  float fogAmount = 1.0 - exp(-density * depth * 0.1);
  fogAmount = clamp(fogAmount, 0.0, 1.0);

  gl_FragColor = vec4(fogColor, fogAmount);
}
`;
