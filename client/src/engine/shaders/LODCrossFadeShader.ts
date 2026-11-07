/**
 * LODCrossFadeShader — dithered screen-space stipple shader for LOD transitions.
 *
 * PURPOSE
 * -------
 * When a terrain chunk or mesh switches detail levels (e.g. high-detail model
 * → low-detail impostor), an abrupt swap causes a visible "pop". This shader
 * applies a dithered alpha cross-fade between the two LODs: each pixel is
 * kept or discarded based on a screen-space stipple pattern and a fade factor,
 * so the transition reads as a soft dissolve rather than a hard cut.
 *
 * DESIGN
 * ------
 * - Two passes render the same geometry: the high LOD with `uLODFadeFactor`
 *   driving the keep probability, and the low LOD with `1 - uLODFadeFactor`.
 * - A 4x4 Bayer ordered-dither pattern is used so the dissolve is deterministic
 *   and free of random noise — the same pixel keeps its decision across frames,
 *   which prevents shimmer.
 * - `uLODFadeFactor` in [0,1]: 0 = show only low LOD, 1 = show only high LOD.
 * - The shader is registered with the GPUResourceManager so its material is
 *   released on scene reset.
 *
 * Zero dependencies on UI, StateMachine, or server logic.
 */

import * as THREE from 'three';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';

/** Configuration for the LOD cross-fade material. */
export interface LODCrossFadeConfig {
  /** Base colour tint. Default white. */
  readonly color?: number;
  /** Fade factor in [0,1]: 1 = high LOD only, 0 = low LOD only. Default 1. */
  readonly lodFadeFactor?: number;
  /** Whether to use alpha stipple discard. Default true. */
  readonly ditherEnabled?: boolean;
}

/** 4x4 Bayer ordered-dither matrix (values in [0,1)). */
const BAYER4X4 = new Float32Array([
  0.0 / 16.0, 8.0 / 16.0, 2.0 / 16.0, 10.0 / 16.0,
  12.0 / 16.0, 4.0 / 16.0, 14.0 / 16.0, 6.0 / 16.0,
  3.0 / 16.0, 11.0 / 16.0, 1.0 / 16.0, 9.0 / 16.0,
  15.0 / 16.0, 7.0 / 16.0, 13.0 / 16.0, 5.0 / 16.0,
]);

/** Vertex shader: standard pass-through. */
const LOD_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vWorldPos;
void main() {
  vUv = uv;
  vNormal = normal;
  vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/** Fragment shader: dithered alpha cross-fade. */
const LOD_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uLODFadeFactor;   // 0 = low LOD, 1 = high LOD
uniform bool uDitherEnabled;
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vWorldPos;

// 4x4 Bayer ordered-dither matrix.
float bayer4(vec2 uv) {
  vec2 st = uv * 4.0;
  float x = fract(st.x);
  float y = fract(st.y);
  int ix = int(floor(st.x)) & 3;
  int iy = int(floor(st.y)) & 3;
  float m[16] = float[](
    0.0/16.0, 8.0/16.0, 2.0/16.0, 10.0/16.0,
    12.0/16.0, 4.0/16.0, 14.0/16.0, 6.0/16.0,
    3.0/16.0, 11.0/16.0, 1.0/16.0, 9.0/16.0,
    15.0/16.0, 7.0/16.0, 13.0/16.0, 5.0/16.0
  );
  return m[iy * 4 + ix];
}

void main() {
  float alpha = uLODFadeFactor;

  if (uDitherEnabled) {
    float threshold = bayer4(vUv);
    // Keep the pixel if alpha exceeds the threshold. This yields a dissolve
    // where the fraction of kept pixels equals alpha, deterministically.
    if (alpha < threshold) discard;
    alpha = 1.0;
  }

  gl_FragColor = vec4(uColor, alpha);
}
`;

/**
 * Build a `MeshStandardMaterial`-like material with dithered LOD cross-fade.
 * The material is registered with the GPUResourceManager if one is provided.
 */
export function buildLODCrossFadeMaterial(
  config: LODCrossFadeConfig = {},
  manager: GPUResourceManager | null = null,
): THREE.ShaderMaterial {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(config.color ?? 0xffffff) },
      uLODFadeFactor: { value: config.lodFadeFactor ?? 1 },
      uDitherEnabled: { value: config.ditherEnabled ?? true },
    },
    vertexShader: LOD_VERT,
    fragmentShader: LOD_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  material.name = 'lod_crossfade';

  if (manager) {
    manager.registerMaterial('lod_crossfade', material);
  }

  return material;
}

/**
 * Update the fade factor on an existing LOD cross-fade material.
 */
export function setLODFadeFactor(
  material: THREE.ShaderMaterial | THREE.Material,
  factor: number,
): void {
  const m = material as THREE.ShaderMaterial;
  if (m.uniforms && m.uniforms.uLODFadeFactor) {
    m.uniforms.uLODFadeFactor.value = Math.max(0, Math.min(1, factor));
  }
}

/**
 * Get the current fade factor from an LOD cross-fade material.
 */
export function getLODFadeFactor(
  material: THREE.ShaderMaterial | THREE.Material,
): number {
  const m = material as THREE.ShaderMaterial;
  return m.uniforms && m.uniforms.uLODFadeFactor
    ? m.uniforms.uLODFadeFactor.value
    : 1;
}
