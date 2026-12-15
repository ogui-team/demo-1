/**
 * BiomeBlendShader — 4-layer terrain splatmap shader.
 *
 * PURPOSE
 * -------
 * Blends four terrain textures (Grass, Dirt, Rock, Snow) across a terrain
 * chunk based on height and slope:
 *   - Grass at low/mid elevations on gentle slopes.
 *   - Dirt at mid elevations and on moderate slopes.
 *   - Rock on steep slopes (cliffs, escarpments).
 *   - Snow at high elevations.
 *
 * A noise-based anti-tiling pass breaks up visible repetition by offsetting
 * each layer's UVs with a pseudo-random offset derived from world position.
 *
 * DESIGN
 * ------
 * - Vertex shader: passes world position, normal, and UV through.
 * - Fragment shader: computes height and slope from the world position and
 *   normal, blends the four layers with smoothstep transitions, applies
 *   noise-based UV jitter per layer to hide tiling.
 * - `uLODFadeFactor` (shared with LODCrossFadeShader) can be used to cross-fade
 *   between terrain LODs.
 *
 * Zero dependencies on UI, StateMachine, or server logic.
 */

import * as THREE from 'three';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';

/** The four biome layers. */
export type BiomeLayer = 'grass' | 'dirt' | 'rock' | 'snow';

/** Per-layer texture configuration. */
export interface BiomeLayerConfig {
  readonly texture: THREE.Texture;
  readonly uvScale: number;
}

/** Configuration for the biome blend material. */
export interface BiomeBlendConfig {
  readonly grass: BiomeLayerConfig;
  readonly dirt: BiomeLayerConfig;
  readonly rock: BiomeLayerConfig;
  readonly snow: BiomeLayerConfig;
  /** Height at which snow starts (world units). Default 40. */
  readonly snowHeight?: number;
  /** Height at which grass transitions to dirt (world units). Default 10. */
  readonly grassHeight?: number;
  /** Slope (0..1) above which rock appears. Default 0.6. */
  readonly rockSlope?: number;
  /**
   * Climate fields (0..1). Default 0.5 = neutral, which reproduces the
   * height/slope-only behaviour exactly.
   *
   * Daggerfall's blend is a temperature × moisture rectangle, not a height
   * ramp: colder air LOWERS the snow line, wetter ground LOWERS the grass line.
   * See `BiomeInterpolation.ts` for the CPU side.
   */
  readonly temperature?: number;
  readonly moisture?: number;
  /** Noise strength for anti-tiling UV jitter. Default 0.05. */
  readonly noiseStrength?: number;
  /** LOD fade factor (0..1), shared with LODCrossFadeShader. Default 1. */
  readonly lodFadeFactor?: number;
}

/** Built biome blend material + uniform handles. */
export interface BiomeBlendMaterial {
  readonly material: THREE.ShaderMaterial;
  /** Set the LOD fade factor (shared with LODCrossFadeShader). */
  setLODFadeFactor(factor: number): void;
  /** Set the snow height threshold. */
  setSnowHeight(height: number): void;
  /** Set the rock slope threshold. */
  setRockSlope(slope: number): void;
  /** Set the climate fields (0..1). 0.5/0.5 is neutral. */
  setClimate(temperature: number, moisture: number): void;
}

/** Vertex shader: pass world position, normal, UV. */
const BIOME_VERT = /* glsl */ `
varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec2 vUv;
void main() {
  vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
  vNormal = normal;
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/** Fragment shader: height/slope-based 4-layer blend with noise anti-tiling. */
const BIOME_FRAG = /* glsl */ `
uniform sampler2D uGrassTex;
uniform sampler2D uDirtTex;
uniform sampler2D uRockTex;
uniform sampler2D uSnowTex;

uniform vec2 uGrassUV;
uniform vec2 uDirtUV;
uniform vec2 uRockUV;
uniform vec2 uSnowUV;

uniform float uSnowHeight;
uniform float uGrassHeight;
uniform float uRockSlope;
uniform float uNoiseStrength;
uniform float uLODFadeFactor;
uniform float uTemperature;
uniform float uMoisture;

varying vec3 vWorldPos;
varying vec3 vNormal;
varying vec2 vUv;

// Pseudo-noise from world position.
float noise(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
  // Height from world Y.
  float height = vWorldPos.y;

  // Slope from normal: flat = 0, vertical = 1.
  float slope = 1.0 - abs(vNormal.y);

  // Noise-based UV jitter per layer to break tiling.
  vec2 noiseOffset = vec2(
    noise(vWorldPos.xz * 0.01) * 2.0 - 1.0,
    noise(vWorldPos.xz * 0.01 + 100.0) * 2.0 - 1.0
  ) * uNoiseStrength;

  // Sample each layer with its own UV scale + jitter.
  vec4 grass = texture2D(uGrassTex, vUv * uGrassUV + noiseOffset);
  vec4 dirt = texture2D(uDirtTex, vUv * uDirtUV + noiseOffset);
  vec4 rock = texture2D(uRockTex, vUv * uRockUV + noiseOffset);
  vec4 snow = texture2D(uSnowTex, vUv * uSnowUV + noiseOffset);

  // Blend weights based on height, slope and the climate fields.
  //
  // Daggerfall's interpolation: temperature and moisture MOVE the lines, they
  // do not add a fourth and fifth layer. A cold climate lowers the snow line
  // (snow creeps down the mountain), a wet one lowers the grass line (grass
  // climbs the dirt), and both leave rock to slope alone. At 0.5/0.5 the two
  // shifts are zero and this is the original height/slope blend exactly.
  float snowLine = uSnowHeight + (uTemperature - 0.5) * 40.0;
  float grassLine = uGrassHeight + (uMoisture - 0.5) * 6.0;

  float wGrass = smoothstep(grassLine, grassLine + 5.0, height);
  wGrass *= (1.0 - smoothstep(uRockSlope - 0.1, uRockSlope, slope));
  wGrass *= (1.0 - smoothstep(snowLine - 5.0, snowLine, height));

  float wDirt = (1.0 - wGrass) * (1.0 - smoothstep(uRockSlope - 0.1, uRockSlope, slope));
  wDirt *= (1.0 - smoothstep(snowLine - 5.0, snowLine, height));

  float wRock = smoothstep(uRockSlope - 0.1, uRockSlope + 0.1, slope);
  wRock *= (1.0 - smoothstep(snowLine - 5.0, snowLine, height));

  float wSnow = smoothstep(snowLine - 5.0, snowLine, height);

  // Normalize weights.
  float total = wGrass + wDirt + wRock + wSnow + 0.001;
  wGrass /= total;
  wDirt /= total;
  wRock /= total;
  wSnow /= total;

  vec3 color = grass.rgb * wGrass + dirt.rgb * wDirt + rock.rgb * wRock + snow.rgb * wSnow;

  // Apply LOD fade (dissolve toward black when fading out).
  color *= uLODFadeFactor;

  gl_FragColor = vec4(color, 1.0);
}
`;

/**
 * Build a `ShaderMaterial` for 4-layer biome blending.
 * The material is registered with the GPUResourceManager if one is provided.
 */
export function buildBiomeBlendMaterial(
  config: BiomeBlendConfig,
  manager: GPUResourceManager | null = null,
): BiomeBlendMaterial {
  const snowHeight = config.snowHeight ?? 40;
  const grassHeight = config.grassHeight ?? 10;
  const rockSlope = config.rockSlope ?? 0.6;
  const noiseStrength = config.noiseStrength ?? 0.05;
  const lodFade = config.lodFadeFactor ?? 1;
  const temperature = config.temperature ?? 0.5;
  const moisture = config.moisture ?? 0.5;

  const snowUniform = { value: snowHeight };
  const grassUniform = { value: grassHeight };
  const rockUniform = { value: rockSlope };
  const lodUniform = { value: lodFade };
  const temperatureUniform = { value: temperature };
  const moistureUniform = { value: moisture };

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uGrassTex: { value: config.grass.texture },
      uDirtTex: { value: config.dirt.texture },
      uRockTex: { value: config.rock.texture },
      uSnowTex: { value: config.snow.texture },
      uGrassUV: { value: new THREE.Vector2(config.grass.uvScale, config.grass.uvScale) },
      uDirtUV: { value: new THREE.Vector2(config.dirt.uvScale, config.dirt.uvScale) },
      uRockUV: { value: new THREE.Vector2(config.rock.uvScale, config.rock.uvScale) },
      uSnowUV: { value: new THREE.Vector2(config.snow.uvScale, config.snow.uvScale) },
      uSnowHeight: snowUniform,
      uGrassHeight: grassUniform,
      uRockSlope: rockUniform,
      uNoiseStrength: { value: noiseStrength },
      uLODFadeFactor: lodUniform,
      uTemperature: temperatureUniform,
      uMoisture: moistureUniform,
    },
    vertexShader: BIOME_VERT,
    fragmentShader: BIOME_FRAG,
    side: THREE.DoubleSide,
  });
  material.name = 'biome_blend';

  if (manager) {
    manager.registerMaterial('biome_blend', material);
    // Register each layer texture for clean VRAM release.
    manager.registerTexture('biome_grass', config.grass.texture);
    manager.registerTexture('biome_dirt', config.dirt.texture);
    manager.registerTexture('biome_rock', config.rock.texture);
    manager.registerTexture('biome_snow', config.snow.texture);
  }

  return {
    material,
    setLODFadeFactor(f: number) { lodUniform.value = Math.max(0, Math.min(1, f)); },
    setSnowHeight(h: number) { snowUniform.value = h; },
    setRockSlope(s: number) { rockUniform.value = Math.max(0, Math.min(1, s)); },
    setClimate(t: number, m: number) {
      temperatureUniform.value = Math.max(0, Math.min(1, t));
      moistureUniform.value = Math.max(0, Math.min(1, m));
    },
  };
}
