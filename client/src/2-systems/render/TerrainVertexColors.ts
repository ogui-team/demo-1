/**
 * TerrainVertexColors — biome-aware vertex colour palettes for PS2-era terrain.
 *
 * Terrain is a heightfield; collision stays the single source of truth. This
 * module only produces COLOUR, never geometry. It maps (height, slope, position)
 * to a colour so meadows, forests, cliffs, snow caps, sand and seabed read
 * distinctly, with slope-based rock blending, path wear near roads/settlements,
 * and moisture darkening in valleys.
 *
 * Pure functions: no three.js scene state, deterministic, testable.
 */

export type Biome = 'meadow' | 'forest' | 'cliff' | 'snow' | 'sand' | 'seabed';

export interface TerrainVertexColorInput {
  /** World height at this vertex. */
  height: number;
  /** Slope 0..1 (0 flat, 1 vertical). */
  slope: number;
  /** Distance to nearest road/settlement (units), Infinity if none. */
  distanceToRoad?: number;
  /** Moisture 0..1 (valley dampness). */
  moisture?: number;
  /** Snow line height. */
  snowLine?: number;
  /** Sand line height (below = sand/beach). */
  sandLine?: number;
  /** Sea level. */
  seaLevel?: number;
}

const PALETTES: Record<Biome, [number, number, number]> = {
  meadow: [0.32, 0.52, 0.22],
  forest: [0.18, 0.34, 0.16],
  cliff: [0.46, 0.42, 0.36],
  snow: [0.92, 0.94, 0.96],
  sand: [0.78, 0.72, 0.52],
  seabed: [0.22, 0.32, 0.42],
};

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpColor(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

export function classifyBiome(input: TerrainVertexColorInput): Biome {
  const snowLine = input.snowLine ?? 40;
  const sandLine = input.sandLine ?? 2;
  const seaLevel = input.seaLevel ?? 0;
  const h = input.height;
  if (h < seaLevel - 1) return 'seabed';
  if (h < sandLine) return 'sand';
  if (h > snowLine) return 'snow';
  if (input.slope > 0.55) return 'cliff';
  // Forest vs meadow by moisture/height heuristic.
  if ((input.moisture ?? 0.4) > 0.55) return 'forest';
  return 'meadow';
}

export function terrainVertexColor(input: TerrainVertexColorInput): [number, number, number] {
  const biome = classifyBiome(input);
  let color = PALETTES[biome];

  // Slope-based rock blending: steep slopes darken toward cliff palette.
  const slope = Math.max(0, Math.min(1, input.slope));
  if (slope > 0.3 && biome !== 'cliff' && biome !== 'snow') {
    const t = (slope - 0.3) / 0.7;
    color = lerpColor(color, PALETTES.cliff, t * 0.6);
  }

  // Path wear near roads: lighten toward dirt.
  const roadDist = input.distanceToRoad ?? Infinity;
  if (roadDist < 6) {
    const t = 1 - roadDist / 6;
    color = lerpColor(color, [0.55, 0.5, 0.42], t * 0.5);
  }

  // Moisture darkening in valleys.
  const moisture = input.moisture ?? 0;
  if (moisture > 0.5) {
    const t = (moisture - 0.5) * 0.6;
    color = [color[0] * (1 - t), color[1] * (1 - t), color[2] * (1 - t)];
  }

  return color;
}

/**
 * Apply a palette to a Float32Array colour buffer of length count*3, given
 * per-vertex inputs. Writes in place.
 */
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
