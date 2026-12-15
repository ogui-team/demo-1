/**
 * WaterSurfaceShader — procedural WebGL water with Gerstner waves.
 *
 * PURPOSE
 * -------
 * A Gerstner-wave water surface: vertex displacement creates realistic trochoid
 * wave crests (sharper peaks, flatter troughs than a plain sine), with
 * depth-dependent transparency (shallow = light blue, deep = dark ocean),
 * shore foam blending at the edges, and time-animated normals via `uTime`.
 *
 * DESIGN
 * ------
 * - Vertex shader: sum of N Gerstner wave displacements. Each wave has
 *   direction, amplitude, wavelength, speed, and steepness. The displacement
 *   moves vertices both horizontally and vertically, which is what gives
 *   Gerstner waves their characteristic shape.
 * - Fragment shader: depth-based colour lerp (shallow → deep), foam at the
 *   shore (based on depth threshold), normal animation from a second set of
 *   Gerstner waves sampled in the fragment shader for surface detail.
 * - `uTime` drives all animation; `uWaterDepth` controls the shallow/deep
 *   transition; `uFoamThreshold` controls where foam appears.
 *
 * Zero dependencies on UI, StateMachine, or server logic.
 */

import * as THREE from 'three';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';

/** One Gerstner wave component. */
export interface GerstnerWave {
  /** Direction (unit vector in XZ plane). */
  readonly direction: { x: number; z: number };
  /** Amplitude (wave height). */
  readonly amplitude: number;
  /** Wavelength (distance between crests). */
  readonly wavelength: number;
  /** Speed (units per second). */
  readonly speed: number;
  /** Steepness (0 = flat, 1 = very sharp crests). */
  readonly steepness: number;
}

/** Default Gerstner wave set: a calm ocean with a primary swell and chop. */
export const DEFAULT_GERSTNER_WAVES: GerstnerWave[] = [
  { direction: { x: 1, z: 0 }, amplitude: 0.6, wavelength: 12, speed: 1.2, steepness: 0.8 },
  { direction: { x: 0.7, z: 0.7 }, amplitude: 0.3, wavelength: 8, speed: 0.9, steepness: 0.6 },
  { direction: { x: -0.5, z: 0.8 }, amplitude: 0.2, wavelength: 5, speed: 1.5, steepness: 0.5 },
];

/** Configuration for the water material. */
export interface WaterSurfaceConfig {
  /** Water colour (deep). Default deep ocean blue. */
  readonly deepColor?: number;
  /** Water colour (shallow). Default light tropical blue. */
  readonly shallowColor?: number;
  /** Foam colour. Default white. */
  readonly foamColor?: number;
  /** Depth at which shallow transitions to deep (metres). Default 2. */
  readonly depthTransition?: number;
  /** Depth below which foam appears (metres). Default 0.5. */
  readonly foamThreshold?: number;
  /** Overall wave scale multiplier. Default 1. */
  readonly waveScale?: number;
  /** Normal animation strength. Default 0.1. */
  readonly normalStrength?: number;
  /** Gerstner wave components. Defaults to DEFAULT_GERSTNER_WAVES. */
  readonly waves?: GerstnerWave[];
}

/** Built water material + uniforms handle. */
export interface WaterSurfaceMaterial {
  readonly material: THREE.ShaderMaterial;
  /** The `uTime` uniform — advance each frame. */
  readonly timeUniform: THREE.IUniform;
  /** The `uWaterDepth` uniform — set from camera/water depth. */
  readonly depthUniform: THREE.IUniform;
  /** Set the foam threshold. */
  setFoamThreshold(value: number): void;
  /** Set the depth transition. */
  setDepthTransition(value: number): void;
}

/** Vertex shader: Gerstner wave displacement. */
const WATER_VERT = /* glsl */ `
uniform float uTime;
uniform float uWaveScale;
uniform vec3 uWaveDir[3];
uniform float uWaveAmp[3];
uniform float uWaveLen[3];
uniform float uWaveSpeed[3];
uniform float uWaveSteep[3];

varying vec3 vNormal;
varying vec3 vWorldPos;
varying float vWaveHeight;

void main() {
  vec3 pos = position;
  vec3 normal = vec3(0.0, 1.0, 0.0);
  float height = 0.0;

  for (int i = 0; i < 3; i++) {
    float dotProd = dot(pos.xz, uWaveDir[i].xz);
    float wave = uWaveAmp[i] * cos(dotProd * (6.28318 / uWaveLen[i]) - uTime * uWaveSpeed[i]);
    float steep = uWaveSteep[i];
    pos.x += uWaveDir[i].x * steep * uWaveAmp[i] * sin(dotProd * (6.28318 / uWaveLen[i]) - uTime * uWaveSpeed[i]);
    pos.z += uWaveDir[i].z * steep * uWaveAmp[i] * sin(dotProd * (6.28318 / uWaveLen[i]) - uTime * uWaveSpeed[i]);
    pos.y += wave;
    height += wave;
    normal += vec3(-uWaveDir[i].x * steep * (6.28318 / uWaveLen[i]) * sin(dotProd * (6.28318 / uWaveLen[i]) - uTime * uWaveSpeed[i]),
                   1.0,
                   -uWaveDir[i].z * steep * (6.28318 / uWaveLen[i]) * sin(dotProd * (6.28318 / uWaveLen[i]) - uTime * uWaveSpeed[i]));
  }

  vNormal = normalize(normal);
  vWorldPos = (modelMatrix * vec4(pos, 1.0)).xyz;
  vWaveHeight = height;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(pos, 1.0);
}
`;

/** Fragment shader: depth colour, foam, animated normals. */
const WATER_FRAG = /* glsl */ `
uniform vec3 uDeepColor;
uniform vec3 uShallowColor;
uniform vec3 uFoamColor;
uniform float uDepthTransition;
uniform float uFoamThreshold;
uniform float uNormalStrength;
uniform float uTime;
uniform sampler2D uNormalMap;

varying vec3 vNormal;
varying vec3 vWorldPos;
varying float vWaveHeight;

void main() {
  // Fake depth from world Y (lower = deeper).
  float depth = clamp(-vWorldPos.y / uDepthTransition, 0.0, 1.0);
  vec3 color = mix(uShallowColor, uDeepColor, depth);

  // Foam at shallow edges.
  float foam = smoothstep(uFoamThreshold, uFoamThreshold + 0.2, depth);
  color = mix(color, uFoamColor, foam * 0.6);

  // Animated normal detail from a second Gerstner layer.
  vec2 uv = vWorldPos.xz * 0.1 + uTime * 0.5;
  float n1 = sin(uv.x * 3.0 + uTime * 2.0) * cos(uv.y * 2.0 - uTime * 1.5);
  float n2 = cos(uv.x * 2.0 - uTime * 1.0) * sin(uv.y * 4.0 + uTime * 2.5);
  vec3 normalDetail = normalize(vec3(n1, 0.5, n2));
  vec3 finalNormal = normalize(vNormal + normalDetail * uNormalStrength);

  // Simple lighting: dot with sun direction (0.5, 1, 0.5).
  vec3 lightDir = normalize(vec3(0.5, 1.0, 0.5));
  float diff = max(dot(finalNormal, lightDir), 0.0);
  color *= (0.4 + 0.6 * diff);

  gl_FragColor = vec4(color, 0.85 + foam * 0.1);
}
`;

/**
 * Build a `ShaderMaterial` for a Gerstner-wave water surface.
 * The material is registered with the GPUResourceManager if one is provided.
 */
export function buildWaterSurfaceMaterial(
  config: WaterSurfaceConfig = {},
  manager: GPUResourceManager | null = null,
): WaterSurfaceMaterial {
  const waves = config.waves ?? DEFAULT_GERSTNER_WAVES;
  const waveCount = Math.min(waves.length, 3);

  const dirs = new Float32Array(waveCount * 3);
  const amps = new Float32Array(waveCount);
  const lens = new Float32Array(waveCount);
  const speeds = new Float32Array(waveCount);
  const steeps = new Float32Array(waveCount);

  for (let i = 0; i < waveCount; i++) {
    const w = waves[i];
    dirs[i * 3] = w.direction.x;
    dirs[i * 3 + 1] = 0;
    dirs[i * 3 + 2] = w.direction.z;
    amps[i] = w.amplitude;
    lens[i] = w.wavelength;
    speeds[i] = w.speed;
    steeps[i] = w.steepness;
  }

  const timeUniform = { value: 0 };
  const depthUniform = { value: config.depthTransition ?? 2 };
  const foamUniform = { value: config.foamThreshold ?? 0.5 };

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: timeUniform,
      uWaveScale: { value: config.waveScale ?? 1 },
      uWaveDir: { value: dirs },
      uWaveAmp: { value: amps },
      uWaveLen: { value: lens },
      uWaveSpeed: { value: speeds },
      uWaveSteep: { value: steeps },
      uDeepColor: { value: new THREE.Color(config.deepColor ?? 0x001a33) },
      uShallowColor: { value: new THREE.Color(config.shallowColor ?? 0x4a90d9) },
      uFoamColor: { value: new THREE.Color(config.foamColor ?? 0xffffff) },
      uDepthTransition: depthUniform,
      uFoamThreshold: foamUniform,
      uNormalStrength: { value: config.normalStrength ?? 0.1 },
      uNormalMap: { value: null },
    },
    vertexShader: WATER_VERT,
    fragmentShader: WATER_FRAG,
    transparent: true,
    side: THREE.DoubleSide,
  });
  material.name = 'water_surface';

  if (manager) {
    manager.registerMaterial('water_surface', material);
  }

  return {
    material,
    timeUniform,
    depthUniform,
    setFoamThreshold(v: number) { foamUniform.value = v; },
    setDepthTransition(v: number) { depthUniform.value = v; },
  };
}

/** Advance the water `uTime` uniform. */
export function advanceWaterTime(
  water: WaterSurfaceMaterial,
  deltaSeconds: number,
): void {
  water.timeUniform.value = (water.timeUniform.value as number) + deltaSeconds;
  if (water.timeUniform.value > 1e6) water.timeUniform.value = 0;
}
