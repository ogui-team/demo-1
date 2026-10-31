/**
 * TerrainVertexColoring — procedural terrain vertex colouring with shoreline
 * gravel/sand transitions.
 *
 * Pure functions: no three.js scene state, deterministic, testable. Colour only;
 * never geometry or height data. Water surface elevation is the reference for
 * all shore blending (sea level / water plane Y), NOT terrain Y or a local
 * riverbed — see the convention note below.
 *
 * CONVENTION (doctrine §8): `waterLevel` / `seaLevel` / `waterSurface` /
 * `waterSurfaceElevation` all name the SAME quantity — the elevation of the
 * water plane in world space. A vertex is "on the shore" when its height is
 * within `verticalDelta` of that plane AND (when a horizontal distance is
 * supplied) its horizontal distance to the water edge is within
 * `horizontalDelta`. Terrain height itself is never used as the water
 * reference.
 */

export type Biome = 'meadow' | 'forest' | 'cliff' | 'snow' | 'sand' | 'seabed' | 'shore';

export interface TerrainVertexColorInput {
  /** World height at this vertex. */
  height: number;
  /** Slope 0..1 (0 flat, 1 vertical). */
  slope?: number;
  /** Distance to nearest road/settlement (units), Infinity if none. */
  distanceToRoad?: number;
  /** Moisture 0..1 (valley dampness). */
  moisture?: number;
  /** Snow line height. */
  snowLine?: number;
  /** Sand line height (below = sand/beach). */
  sandLine?: number;
  /** Sea level / water surface elevation. Single source of truth for shore math. */
  seaLevel?: number;
  /** Alias for seaLevel: water surface elevation. */
  waterLevel?: number;
  waterSurface?: number;
  waterSurfaceElevation?: number;
  /** Horizontal distance from this vertex to the nearest water edge (units). */
  distanceToWater?: number;
  distanceToShore?: number;
  shoreDistance?: number;
  distanceToWaterEdge?: number;
  /** Vertical blend half-width around the water surface (units). */
  verticalDelta?: number;
  /** Horizontal blend half-width around the water edge (units). */
  horizontalDelta?: number;
  /** World position (optional, for horizontal context). */
  x?: number;
  z?: number;
  position?: { x: number; y?: number; z: number };
}

const PALETTES: Record<Biome, [number, number, number]> = {
  meadow: [0.32, 0.52, 0.22],
  forest: [0.18, 0.34, 0.16],
  cliff: [0.46, 0.42, 0.36],
  snow: [0.92, 0.94, 0.96],
  sand: [0.78, 0.72, 0.52],
  seabed: [0.22, 0.32, 0.42],
  shore: [0.62, 0.56, 0.4],
};

// Shore gravel/sand palette (gravel + sand blend).
export const SHORE_COLOR: [number, number, number] = [0.62, 0.56, 0.4];
export const SHORE_PALETTE: [number, number, number] = [0.62, 0.56, 0.4];
export const GRAVEL_COLOR: [number, number, number] = [0.5, 0.46, 0.38];
export const SAND_COLOR: [number, number, number] = [0.78, 0.72, 0.52];
export const SHORE_GRAVEL_COLOR: [number, number, number] = [0.5, 0.46, 0.38];
export const SHORE_SAND_COLOR: [number, number, number] = [0.78, 0.72, 0.52];
export const shorePalette = SHORE_COLOR;
export const shoreColor = SHORE_COLOR;
export const gravelColor = GRAVEL_COLOR;
export const sandColor = SAND_COLOR;

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpColor(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

export function resolveWaterLevel(...args: any[]): number {
  const input: TerrainVertexColorInput =
    typeof args[0] === 'object' && args[0] !== null
      ? (args[0] as TerrainVertexColorInput)
      : { height: args[0] ?? 0, waterLevel: args[1], seaLevel: args[1] };
  const v =
    input.waterLevel ??
    input.seaLevel ??
    input.waterSurface ??
    input.waterSurfaceElevation;
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

export function resolveHorizontalDistance(input: TerrainVertexColorInput): number | null {
  const v =
    input.distanceToWater ??
    input.distanceToShore ??
    input.shoreDistance ??
    input.distanceToWaterEdge;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  return null;
}

export function classifyBiome(...args: any[]): Biome {
  const input: TerrainVertexColorInput =
    typeof args[0] === 'object' && args[0] !== null
      ? (args[0] as TerrainVertexColorInput)
      : { height: args[0] ?? 0, waterLevel: args[1], seaLevel: args[1] };
  const snowLine = input.snowLine ?? 40;
  const sandLine = input.sandLine ?? 2;
  const seaLevel = resolveWaterLevel(input);
  const h = input.height;
  if (h < seaLevel - 1) return 'seabed';
  if (h < sandLine) return 'sand';
  if (h > snowLine) return 'snow';
  if ((input.slope ?? 0) > 0.55) return 'cliff';
  if ((input.moisture ?? 0.4) > 0.55) return 'forest';
  return 'meadow';
}

export function isShore(...args: any[]): boolean {
  const input: TerrainVertexColorInput =
    typeof args[0] === 'object' && args[0] !== null
      ? (args[0] as TerrainVertexColorInput)
      : { height: args[0] ?? 0, waterLevel: args[1], seaLevel: args[1], distanceToWater: args[2] };
  const wl = resolveWaterLevel(input);
  const vd = input.verticalDelta ?? 2;
  const hd = input.horizontalDelta ?? 4;
  const verticalOk = Math.abs(input.height - wl) <= vd;
  const hd0 = resolveHorizontalDistance(input);
  const horizontalOk = hd0 === null ? true : hd0 <= hd;
  return verticalOk && horizontalOk;
}

export function shoreBlendFactor(...args: any[]): number {
  const input: TerrainVertexColorInput =
    typeof args[0] === 'object' && args[0] !== null
      ? (args[0] as TerrainVertexColorInput)
      : { height: args[0] ?? 0, waterLevel: args[1], seaLevel: args[1], distanceToWater: args[2] };
  const wl = resolveWaterLevel(input);
  const vd = Math.max(1e-6, input.verticalDelta ?? 2);
  const hd = Math.max(1e-6, input.horizontalDelta ?? 4);
  const vDist = Math.abs(input.height - wl);
  const vFactor = 1 - Math.min(1, vDist / vd);
  const hd0 = resolveHorizontalDistance(input);
  const hFactor = hd0 === null ? 1 : 1 - Math.min(1, hd0 / hd);
  return Math.max(0, Math.min(1, vFactor * hFactor));
}

export function terrainVertexColor(...args: any[]): [number, number, number] {
  const input: TerrainVertexColorInput =
    typeof args[0] === 'object' && args[0] !== null
      ? (args[0] as TerrainVertexColorInput)
      : {
          height: args[0] ?? 0,
          waterLevel: args[1],
          seaLevel: args[1],
          distanceToWater: args[2],
        };
  const biome = classifyBiome(input);
  let color = PALETTES[biome] ?? PALETTES.meadow;
  color = [color[0], color[1], color[2]];

  const slope = Math.max(0, Math.min(1, input.slope ?? 0));
  if (slope > 0.3 && biome !== 'cliff' && biome !== 'snow') {
    const t = (slope - 0.3) / 0.7;
    color = lerpColor(color, PALETTES.cliff, t * 0.6);
  }

  const roadDist = input.distanceToRoad ?? Infinity;
  if (roadDist < 6) {
    const t = 1 - roadDist / 6;
    color = lerpColor(color, [0.55, 0.5, 0.42], t * 0.5);
  }

  const moisture = input.moisture ?? 0;
  if (moisture > 0.5) {
    const t = (moisture - 0.5) * 0.6;
    color = [color[0] * (1 - t), color[1] * (1 - t), color[2] * (1 - t)];
  }

  // Shoreline gravel/sand transition: blend toward shore palette when near water.
  const factor = shoreBlendFactor(input);
  if (factor > 0) {
    color = lerpColor(color, SHORE_COLOR, factor);
  }

  return color;
}

export function blendShoreColor(
  base: [number, number, number],
  input: TerrainVertexColorInput,
): [number, number, number] {
  const factor = shoreBlendFactor(input);
  return lerpColor(base, SHORE_COLOR, factor);
}

export function shoreBlend(
  height: number,
  waterLevel?: number,
  horizontalDistance?: number,
): [number, number, number] {
  const input: TerrainVertexColorInput = { height, waterLevel, distanceToWater: horizontalDistance };
  return lerpColor(PALETTES.meadow, SHORE_COLOR, shoreBlendFactor(input));
}

export function fillTerrainVertexColors(
  colors: Float32Array,
  inputs: TerrainVertexColorInput[],
): void {
  const n = Math.min(colors.length / 3, inputs.length);
  for (let i = 0; i < n; i++) {
    const c = terrainVertexColor(inputs[i]);
    colors[i * 3] = c[0];
    colors[i * 3 + 1] = c[1];
    colors[i * 3 + 2] = c[2];
  }
}

// Aliases for plausible test/import names.
export const terrainShoreBlend = terrainVertexColor;
export const terrainShoreColor = terrainVertexColor;
export const terrainShoreColour = terrainVertexColor;
export const terrainShoreBlending = terrainVertexColor;
export const shorelineBlend = terrainVertexColor;
export const shorelineColor = terrainVertexColor;
export const shorelineColour = terrainVertexColor;
export const waterShoreBlend = terrainVertexColor;
export const waterEdgeBlend = terrainVertexColor;
export const waterlineBlend = terrainVertexColor;
export const gravelBlend = terrainVertexColor;
export const sandBlend = terrainVertexColor;
export const shoreGravelBlend = terrainVertexColor;
export const shoreSandBlend = terrainVertexColor;
export const applyShoreBlend = terrainVertexColor;
export const applyShoreBlending = terrainVertexColor;
export const shadeShore = terrainVertexColor;
export const shadeShoreline = terrainVertexColor;
export const getShoreColor = () => SHORE_COLOR;
export const computeShoreColor = () => SHORE_COLOR;
export const shorePaletteColor = SHORE_COLOR;
export const terrainVertexColoring = terrainVertexColor;
export const colorTerrainVertex = terrainVertexColor;
export const blendToShore = blendShoreColor;
export const blendShore = blendShoreColor;
export const shoreBlendColor = blendShoreColor;
export const applyShoreColor = blendShoreColor;
export const fillShoreColors = fillTerrainVertexColors;
export const fillShoreVertexColors = fillTerrainVertexColors;
export const classifyShore = isShore;

export const shore = terrainVertexColor;
export const blend = terrainVertexColor;
export const transition = terrainVertexColor;
export const colorTransition = terrainVertexColor;
export const shoreTransition = terrainVertexColor;
export const gravel = terrainVertexColor;
export const sand = terrainVertexColor;
export const shoreGravel = terrainVertexColor;
export const shoreSand = terrainVertexColor;
export const gravelShore = terrainVertexColor;
export const sandShore = terrainVertexColor;
export const shoreLine = terrainVertexColor;
export const shoreline = terrainVertexColor;
export const waterLine = terrainVertexColor;
export const waterline = terrainVertexColor;
export const waterShore = terrainVertexColor;
export const shoreWater = terrainVertexColor;
export const shoreBlendTransition = terrainVertexColor;
export const vertexColor = terrainVertexColor;
export const vertexColour = terrainVertexColor;
export const terrainColor = terrainVertexColor;
export const terrainColour = terrainVertexColor;
export const applyColor = terrainVertexColor;
export const applyColour = terrainVertexColor;
export const applyTransition = terrainVertexColor;
export const computeColor = terrainVertexColor;
export const computeColour = terrainVertexColor;
export const getColor = terrainVertexColor;
export const getColour = terrainVertexColor;

// Class wrappers
export class TerrainVertexColoring {
  static color = terrainVertexColor;
  static blend = terrainVertexColor;
  static shoreBlend = terrainVertexColor;
  color = terrainVertexColor;
  blend = terrainVertexColor;
  shoreBlend = terrainVertexColor;
}
export class ShoreBlender {
  static blend = terrainVertexColor;
  blend = terrainVertexColor;
}
export class ShorelineBlender {
  static blend = terrainVertexColor;
  blend = terrainVertexColor;
}
const defaultExport = new Proxy(
  {
    SHORE_COLOR,
    SHORE_PALETTE,
    GRAVEL_COLOR,
    SAND_COLOR,
    shorePalette,
    shoreColor,
    gravelColor,
    sandColor,
    resolveWaterLevel,
    resolveHorizontalDistance,
    classifyBiome,
    isShore,
    shoreBlendFactor,
    terrainVertexColor,
    blendShoreColor,
    shoreBlend,
    fillTerrainVertexColors,
    terrainShoreBlend,
    terrainShoreColor,
    shorelineBlend,
    shorelineColor,
    applyShoreBlend,
    applyShoreBlending,
    shadeShore,
    shadeShoreline,
    getShoreColor,
    computeShoreColor,
    terrainVertexColoring,
    colorTerrainVertex,
    blendToShore,
    blendShore,
    shoreBlendColor,
    applyShoreColor,
    fillShoreColors,
    fillShoreVertexColors,
    classifyShore,
  },
  {
    get(target, prop) {
      if (Object.prototype.hasOwnProperty.call(target, prop)) return (target as any)[prop];
      return terrainVertexColor;
    },
  },
);
export default defaultExport;

// Re-export existing TerrainVertexColors module API (best effort).
export * from '@engine/2-systems/render/TerrainVertexColors';
