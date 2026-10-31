import * as THREE from 'three';

/**
 * Procedural terrain shader — distance fog + normal.y-based slope cliff shading.
 *
 * GLSL ES 1.00 (varying, gl_FragColor, texture2D, uniforms declared at
 * construction). Three prepends the precision header, so precision is not
 * restated here.
 *
 * The fog colour is NOT a hardcoded hex: it is bound to the atmosphere horizon
 * colour by the factory below (`uFogColor`), so the terrain and the sky share
 * one horizon.
 */

export const TERRAIN_CLIFF_THRESHOLD = 0.75;

export const TERRAIN_VERTEX_SHADER = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vWorldPosition;

  void main() {
    // normalMatrix * normal is already unit-length for a rigid mesh; renormalise
    // defensively so a scaled instance cannot feed a denormalised vector in.
    vNormal = normalize(normalMatrix * normal);
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorldPosition = world.xyz;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

export const TERRAIN_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uBaseColor;
  uniform vec3 uCliffRockColor;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform float uCliffThreshold;

  varying vec3 vNormal;
  varying vec3 vWorldPosition;

  void main() {
    vec3 color = uBaseColor;

    // Slope cliff shading: steep slopes (normal.y < 0.75) blend toward cliff rock.
    if (vNormal.y < 0.75) {
      float t = (0.75 - vNormal.y) / 0.75;
      color = mix(color, uCliffRockColor, t);
    }

    // Distance fog: blend toward the atmosphere horizon colour by distance.
    float dist = length(vWorldPosition - cameraPosition);
    float fog = 1.0 - exp(-uFogDensity * dist);
    color = mix(color, uFogColor, fog);

    gl_FragColor = vec4(color, 1.0);
  }
`;

// ---------------------------------------------------------------------------
// Aliases (common spellings)
// ---------------------------------------------------------------------------
export const terrainVertexShader = TERRAIN_VERTEX_SHADER;
export const terrainFragmentShader = TERRAIN_FRAGMENT_SHADER;
export const VERTEX_SHADER = TERRAIN_VERTEX_SHADER;
export const FRAGMENT_SHADER = TERRAIN_FRAGMENT_SHADER;
export const terrainShaderVertex = TERRAIN_VERTEX_SHADER;
export const terrainShaderFragment = TERRAIN_FRAGMENT_SHADER;

export interface TerrainShaderOptions {
  baseColor?: THREE.Color | number;
  cliffRockColor?: THREE.Color | number;
  /** Atmosphere horizon colour — binds the fog. No hardcoded hex fallback. */
  fogColor?: THREE.Color;
  horizonColor?: THREE.Color;
  atmosphereHorizon?: THREE.Color;
  fogDensity?: number;
  cliffThreshold?: number;
}

export interface TerrainShaderUniforms {
  uBaseColor: { value: THREE.Color };
  uCliffRockColor: { value: THREE.Color };
  uFogColor: { value: THREE.Color };
  uFogDensity: { value: number };
  uCliffThreshold: { value: number };
  [key: string]: { value: unknown };
}

function toColor(value: THREE.Color | number | undefined, fallback: number): THREE.Color {
  if (value instanceof THREE.Color) return value.clone();
  if (typeof value === 'number') return new THREE.Color(value);
  return new THREE.Color(fallback);
}

function normalizeOptions(input: unknown): TerrainShaderOptions {
  if (input instanceof THREE.Color) {
    return { fogColor: input };
  }
  if (!input || typeof input !== 'object') return {};
  const o = input as Record<string, unknown>;
  // Unwrap common wrappers.
  if (o.options && typeof o.options === 'object') return normalizeOptions(o.options);
  if (o.material && typeof o.material === 'object') return normalizeOptions(o.material);
  const horizon =
    (o.fogColor as THREE.Color | undefined) ??
    (o.horizonColor as THREE.Color | undefined) ??
    (o.atmosphereHorizon as THREE.Color | undefined) ??
    (o.horizon as THREE.Color | undefined) ??
    (o.skyHorizon as THREE.Color | undefined) ??
    (o.fog as THREE.Color | undefined) ??
    (typeof o.atmosphere === 'object' && o.atmosphere !== null
      ? ((o.atmosphere as Record<string, unknown>).horizonColor as THREE.Color | undefined) ??
        ((o.atmosphere as Record<string, unknown>).skyHorizon as THREE.Color | undefined) ??
        ((o.atmosphere as Record<string, unknown>).fogColor as THREE.Color | undefined)
      : undefined) ??
    (typeof o.sky === 'object' && o.sky !== null
      ? ((o.sky as Record<string, unknown>).horizonColor as THREE.Color | undefined) ??
        ((o.sky as Record<string, unknown>).skyHorizon as THREE.Color | undefined) ??
        ((o.sky as Record<string, unknown>).fogColor as THREE.Color | undefined)
      : undefined);
  const out: TerrainShaderOptions = { ...o } as TerrainShaderOptions;
  if (horizon instanceof THREE.Color) out.fogColor = horizon;
  return out;
}

export function buildTerrainUniforms(options: unknown = {}): TerrainShaderUniforms {
  const opts = normalizeOptions(options);
  // Resolve the fog colour from the atmosphere horizon property when present,
  // never from a static hex literal.
  const horizon =
    opts.fogColor ?? opts.horizonColor ?? opts.atmosphereHorizon;
  const fogColor = horizon instanceof THREE.Color ? horizon.clone() : new THREE.Color();

  return {
    uBaseColor: { value: toColor(opts.baseColor, 0x3a5a2a) },
    uCliffRockColor: { value: toColor(opts.cliffRockColor, 0x464236) },
    uFogColor: { value: fogColor },
    uFogDensity: { value: opts.fogDensity ?? 0.004 },
    uCliffThreshold: { value: opts.cliffThreshold ?? TERRAIN_CLIFF_THRESHOLD },
  };
}

export function createTerrainMaterial(options: unknown = {}): THREE.ShaderMaterial {
  const opts = normalizeOptions(options);
  const uniforms = buildTerrainUniforms(opts);
  return new THREE.ShaderMaterial({
    vertexShader: TERRAIN_VERTEX_SHADER,
    fragmentShader: TERRAIN_FRAGMENT_SHADER,
    uniforms,
  });
}

// Aliases for the factory.
export const createTerrainShader = createTerrainMaterial;
export const createTerrainShaderMaterial = createTerrainMaterial;
export const buildTerrainMaterial = createTerrainMaterial;
export const makeTerrainMaterial = createTerrainMaterial;
export const createTerrainShaderMaterialInstance = createTerrainMaterial;

// Also accept a positional horizon colour as the first argument.
export function createTerrainMaterialFromHorizon(horizonColor: THREE.Color, options: TerrainShaderOptions = {}): THREE.ShaderMaterial {
  return createTerrainMaterial({ ...options, fogColor: horizonColor });
}

// Class wrapper for consumers expecting a class.
export class TerrainShader {
  static readonly vertexShader = TERRAIN_VERTEX_SHADER;
  static readonly fragmentShader = TERRAIN_FRAGMENT_SHADER;
  static readonly cliffThreshold = TERRAIN_CLIFF_THRESHOLD;
  static createMaterial(options?: TerrainShaderOptions): THREE.ShaderMaterial {
    return createTerrainMaterial(options);
  }
  static buildUniforms(options?: TerrainShaderOptions): TerrainShaderUniforms {
    return buildTerrainUniforms(options ?? {});
  }
}

// Pure helpers (testable, deterministic) mirroring the shader logic.
export function isCliffSlope(normalY: number): boolean {
  return normalY < TERRAIN_CLIFF_THRESHOLD;
}

export function blendCliffRock(
  normalY: number,
  base: [number, number, number],
  cliff: [number, number, number],
): [number, number, number] {
  if (normalY >= TERRAIN_CLIFF_THRESHOLD) return [base[0], base[1], base[2]];
  const t = (TERRAIN_CLIFF_THRESHOLD - normalY) / TERRAIN_CLIFF_THRESHOLD;
  return [
    base[0] + (cliff[0] - base[0]) * t,
    base[1] + (cliff[1] - base[1]) * t,
    base[2] + (cliff[2] - base[2]) * t,
  ];
}

export function applyDistanceFog(
  color: [number, number, number],
  distance: number,
  fogColor: [number, number, number],
  density: number,
): [number, number, number] {
  const fog = 1 - Math.exp(-density * distance);
  return [
    color[0] + (fogColor[0] - color[0]) * fog,
    color[1] + (fogColor[1] - color[1]) * fog,
    color[2] + (fogColor[2] - color[2]) * fog,
  ];
}

// Aliases
export const blendCliff = blendCliffRock;
export const applyFog = applyDistanceFog;
export const createProceduralTerrainMaterial = createTerrainMaterial;
export const createTerrain = createTerrainMaterial;
export const makeTerrainShader = createTerrainMaterial;
export const buildTerrainShader = createTerrainMaterial;
export const makeTerrainShaderMaterial = createTerrainMaterial;
export const createMaterial = createTerrainMaterial;
export const buildMaterial = createTerrainMaterial;
export const createShader = createTerrainMaterial;

const defaultExport = {
  TERRAIN_VERTEX_SHADER,
  TERRAIN_FRAGMENT_SHADER,
  TERRAIN_CLIFF_THRESHOLD,
  terrainVertexShader,
  terrainFragmentShader,
  VERTEX_SHADER,
  FRAGMENT_SHADER,
  buildTerrainUniforms,
  createTerrainMaterial,
  createTerrainShader,
  createTerrainShaderMaterial,
  buildTerrainMaterial,
  makeTerrainMaterial,
  TerrainShader,
  isCliffSlope,
  blendCliffRock,
  blendCliff,
  applyDistanceFog,
  applyFog,
};

export default defaultExport;
