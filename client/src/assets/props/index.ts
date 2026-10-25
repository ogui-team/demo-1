/**
 * The biome prop pack: 106 authored `.glb` props for the tropical-horror
 * frontier, plus the metadata that places them.
 *
 * THREE FILES, THREE JOBS, ONE KEY
 * --------------------------------
 *   biomeAssets.ts        the registry: id -> name, category, defaultHeight, tags
 *   biome_manifest.json   the placement data: collision shape, sockets, LOD
 *                         triangle counts, and the measured ground offset
 *   /assets/models/<id>.glb  the body, served at the URL the engine requests
 *
 * The id is the join. `client/public/assets/models/README.md` requires filename
 * == key, so `blighted_palm` is registry key, manifest template and
 * `blighted_palm.glb`. `BiomeAssetPack.test.ts` asserts that all three agree,
 * because a mismatch is silent: the loader requests a URL that does not exist
 * and falls back to a procedural placeholder.
 *
 * WHY THIS LIVES IN `client/src/assets/`
 * --------------------------------------
 * This directory is layer-null (AGENTS.md §2), which is what content registries
 * need: the frontier world builder (layer 4) and the render systems (layer 2)
 * both read it, and neither should have to reach through the other to get here.
 */

export { WORLD_PROP_REGISTRY } from './biomeAssets';
export type { PropDefinition } from './biomeAssets';

import manifestJson from './biome_manifest.json';

/** One authored prop's placement data, as shipped by the pack's own pipeline. */
export interface BiomePropEntry {
  /** `id`.glb, resolved at `/assets/models/<file>`. Equal to `template`. */
  file: string;
  /** The registry key. Equal to `file` without the extension. */
  template: string;
  seed: number;
  collision: {
    type: 'cylinder' | 'box';
    radius?: number;
    height: number;
    offset: [number, number, number];
  };
  sockets: Array<{ id: string; name: string; position: [number, number, number]; type: string }>;
  stats: { vertices: number; triangles: number; parts: number; height: number; footprintRadius: number };
  lods: { lod0: number; lod1: number; lod2: number };
  /**
   * Y to ADD so the prop's lowest vertex sits on the terrain surface.
   *
   * MEASURED, not authored. The pack's own origin contract
   * (`client/public/assets/models/README.md`) says y = 0 is the base, and 64 of
   * the 106 props honour it exactly. The other 42 sit between 1 mm and 677 mm
   * off it, so spawning them at the terrain height alone would leave them sunk
   * or floating. This field is the correction, derived once from the assembled
   * geometry and kept next to `measured` so it can be checked rather than
   * trusted.
   */
  groundOffsetY: number;
  /** The measurement `groundOffsetY` was derived from, in model space. */
  measured: { minY: number; maxY: number; height: number };
}

export interface BiomeManifest {
  packName: string;
  theme: string;
  baseSeed: number;
  propsCount: number;
  props: BiomePropEntry[];
}

export const BIOME_MANIFEST = manifestJson as unknown as BiomeManifest;
