/**
 * FoliageWindShader — vertex-displacement wind shader for grass, bushes, and trees.
 *
 * PURPOSE
 * -------
 * Animates foliage with trigonometric bending: stronger displacement at the tips
 * of grass blades and tree crowns, stiff at the root. Uses `uTime`, `uWindSpeed`,
 * `uWindDirection`, and `uWindStrength` to drive a sine-wave displacement that
 * varies by vertex height — roots stay still, tips sway.
 *
 * DESIGN
 * ------
 * - Vertex shader: displaces each vertex horizontally by `sin(time + position.y *
 *   frequency) * strength * heightFactor`, where `heightFactor` is 0 at the root
 *   (y = 0) and 1 at the tip (y = maxHeight). This gives the characteristic
 *   "stiff root, swaying tip" look.
 * - `uWindDirection` bends the displacement along a 2D direction vector in XZ.
 * - `uWindSpeed` scales the time phase; `uWindStrength` scales the amplitude.
 * - All uniforms registered with the GPUResourceManager if provided.
 *
 * Zero dependencies on UI, StateMachine, or server logic.
 */

import * as THREE from 'three';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';

/** Configuration for the foliage wind material. */
export interface FoliageWindConfig {
  /** Base foliage color tint. Default leaf green. */
  readonly color?: number;
  /** Wind speed multiplier. Default 1. */
  readonly windSpeed?: number;
  /** Wind direction in XZ plane (normalized). Default { x: 1, z: 0 }. */
  readonly windDirection?: { x: number; z: number };
  /** Wind strength (displacement amplitude in metres). Default 0.3. */
  readonly windStrength?: number;
  /** Bending frequency along height. Default 2.0. */
  readonly bendFrequency?: number;
  /** Root stiffness: 0 = fully stiff root, 1 = no stiffness. Default 0.8. */
  readonly rootStiffness?: number;
}

/** Built foliage wind material + uniform handles. */
export interface FoliageWindMaterial {
  readonly material: THREE.ShaderMaterial;
  /** Advance the wind time. */
  advanceTime(deltaSeconds: number): void;
  /** Set wind direction. */
  setWindDirection(x: number, z: number): void;
  /** Set wind strength. */
  setWindStrength(strength: number): void;
  /** Set wind speed. */
  setWindSpeed(speed: number): void;
}

/** Vertex shader: height-based wind displacement. */
const FOLIAGE_VERT = /* glsl */ `
uniform float uTime;
uniform float uWindSpeed;
uniform vec2 uWindDirection;
uniform float uWindStrength;
uniform float uBendFrequency;
uniform float uRootStiffness;
uniform float uMaxHeight;

varying vec3 vNormal;
varying vec3 vWorldPos;
varying float vWindFactor;

void main() {
  vec3 pos = position;

  // Height factor: 0 at root, 1 at tip.
  float heightFactor = pos.y / uMaxHeight;
  heightFactor = clamp(heightFactor, 0.0, 1.0);

  // Root stiffness: interpolate between stiff (root) and full sway (tip).
  float stiffness = 1.0 - uRootStiffness;
  heightFactor = mix(heightFactor, 1.0, stiffness);

  // Wind phase varies by height and position.
  float phase = uTime * uWindSpeed + pos.y * uBendFrequency;
  float sway = sin(phase) * uWindStrength * heightFactor;

  // Displace along wind direction in XZ.
  pos.x += uWindDirection.x * sway;
  pos.z += uWindDirection.y * sway;

  vNormal = normal;
  vWorldPos = (modelMatrix * vec4(pos, 1.0)).xyz;
  vWindFactor = heightFactor;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}
`;

/** Fragment shader: simple lit foliage with wind factor. */
const FOLIAGE_FRAG = /* glsl */ `
uniform vec3 uColor;
varying vec3 vNormal;
varying vec3 vWorldPos;
varying float vWindFactor;

void main() {
  vec3 lightDir = normalize(vec3(0.5, 1.0, 0.5));
  float diff = max(dot(normalize(vNormal), lightDir), 0.0);
  vec3 color = uColor * (0.4 + 0.6 * diff);
  // Slightly darken based on wind factor (tips catch more light).
  color *= (0.9 + 0.1 * vWindFactor);
  gl_FragColor = vec4(color, 1.0);
}
`;

/**
 * Build a `ShaderMaterial` for wind-animated foliage.
 * The material is registered with the GPUResourceManager if one is provided.
 */
export function buildFoliageWindMaterial(
  config: FoliageWindConfig = {},
  manager: GPUResourceManager | null = null,
): FoliageWindMaterial {
  const windSpeed = config.windSpeed ?? 1;
  const windStrength = config.windStrength ?? 0.3;
  const bendFrequency = config.bendFrequency ?? 2.0;
  const rootStiffness = config.rootStiffness ?? 0.8;
  const maxHeight = 2.0;

  const timeUniform = { value: 0 };
  const dirUniform = { value: new THREE.Vector2(config.windDirection?.x ?? 1, config.windDirection?.z ?? 0) };
  const strengthUniform = { value: windStrength };
  const speedUniform = { value: windSpeed };

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: timeUniform,
      uWindSpeed: speedUniform,
      uWindDirection: dirUniform,
      uWindStrength: strengthUniform,
      uBendFrequency: { value: bendFrequency },
      uRootStiffness: { value: rootStiffness },
      uMaxHeight: { value: maxHeight },
      uColor: { value: new THREE.Color(config.color ?? 0x4a7c59) },
    },
    vertexShader: FOLIAGE_VERT,
    fragmentShader: FOLIAGE_FRAG,
    side: THREE.DoubleSide,
    transparent: false,
  });
  material.name = 'foliage_wind';

  if (manager) {
    manager.registerMaterial('foliage_wind', material);
  }

  return {
    material,
    advanceTime(deltaSeconds: number) {
      timeUniform.value = (timeUniform.value as number) + deltaSeconds;
      if (timeUniform.value > 1e6) timeUniform.value = 0;
    },
    setWindDirection(x: number, z: number) {
      (dirUniform.value as THREE.Vector2).set(x, z);
    },
    setWindStrength(strength: number) {
      strengthUniform.value = strength;
    },
    setWindSpeed(speed: number) {
      speedUniform.value = speed;
    },
  };
}
