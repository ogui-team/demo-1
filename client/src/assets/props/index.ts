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

export * from './proceduralRiverBridge';
export * from './proceduralSmithyProps';
export { WORLD_PROP_REGISTRY } from './biomeAssets';
export type { PropDefinition } from './biomeAssets';
export {
  DEFAULT_PROP_VARIATION_BOUNDS,
  NEUTRAL_PROP_VARIATION,
  randomPropVariation,
  variationFromTransform,
  variationToScale,
  variationToYawRadians,
} from './propVariation';
export type { PropVariation, PropVariationBounds } from './propVariation';

import manifestJson from './biome_manifest.json';

/** One authored prop's placement data, as shipped by the pack's own pipeline. */
export interface BiomePropEntry {
  /** `id`.glb, resolved at `/assets/models/<file>`. Equal to `template`. */
  file: string;
  /** The registry key. Equal to `file` without the extension. */
  template: string;
  seed: number;
  /**
   * The blocking volume the pack measured, in model space.
   *
   * The two kinds carry DIFFERENT fields, and that is the data: a `cylinder`
   * entry has `radius` (canopy included, not a trunk radius) and a `box` entry
   * has `width`/`depth`. Both carry `height`, and `offset` is the volume's
   * centre — `[0, height / 2, 0]` for every prop in the pack, i.e. the volume
   * stands on the ground rather than straddling it.
   *
   * `width` and `depth` were missing from this type while the JSON carried them
   * for 34 props, so any reader had to cast to see a footprint the manifest had
   * already measured. A field the type erases is a field every consumer
   * re-invents, and the first re-invention defaults a missing `radius` to 0 and
   * files those 34 props as having no footprint at all.
   */
  collision: {
    type: 'cylinder' | 'box';
    radius?: number;
    width?: number;
    depth?: number;
    height: number;
    offset: [number, number, number];
  };
  sockets: Array<{ id: string; name: string; position: [number, number, number]; type: string }>;
  stats: { vertices: number; triangles: number; parts: number; height: number; footprintRadius: number };
  lods: { lod0: number; lod1: number; lod2: number };
  /**
   * How far the SOURCE file's origin sat off the ground, in metres.
   *
   * MEASURED, not authored, and it is PROVENANCE, not a runtime correction.
   * The pack's origin contract (`client/public/assets/models/README.md`) says
   * y = 0 is the base; 64 of the 106 props honour it exactly and the other 42
   * sit between 1 mm and 677 mm off it.
   *
   * NOTHING MAY ADD THIS AT SPAWN. `GltfModelCache.normalizeToFeet` already
   * wraps every loaded model so its lowest vertex sits on y = 0 — the loader is
   * the owner of the correction. Adding this field on top would move each prop
   * DOWN by its own error (15 cm for `blighted_palm`, 68 cm for the worst case),
   * and it would look exactly like a terrain-height bug.
   *
   * So what reads it? `test/client/assets/BiomeAssetPack.test.ts`, which loads
   * every prop through the real loader and asserts `measured.minY +
   * groundOffsetY === 0`. That test is the guard against the double correction
   * described above: it fails if the manifest's measurement and the loader's
   * normalisation ever disagree, and it fails if someone starts applying this.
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
