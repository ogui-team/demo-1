/**
 * The 106 biome props, as placeable prefabs.
 *
 * WHY THIS IS GENERATED FROM THE MANIFEST AND NOT 106 JSON FILES
 * --------------------------------------------------------------
 * Every other prefab in this repo is a hand-written JSON file, and the reason
 * is that each one is authored data: somebody chose that a barrel is 1.2 m
 * wide. These are not. Their size, their blocking volume, their display name
 * and their category are all facts the pack already measured and shipped in
 * `props/biome_manifest.json` and `props/biomeAssets.ts`.
 *
 * Writing them out as 106 files would mean two owners of the same numbers, and
 * the second owner is where the drift starts: regenerate the pack at a new
 * scale and every prefab silently keeps the old collider. Deriving them at
 * module load means the manifest IS the prefab data and there is nothing to
 * keep in sync. `test/client/assets/BiomePropPrefabs.test.ts` pins that by
 * comparing each prefab against the manifest entry it came from.
 *
 * THE THREE THINGS THIS DELIBERATELY DOES NOT DO
 * ----------------------------------------------
 *  1. It does not set `color`.
 *
 *     A prefab's `color` becomes `render.color`, and `applyMaterialSettings`
 *     stamps it onto every `MeshStandardMaterial` in the body. These props are
 *     authored `.glb` files with 1–6 materials each (`blighted_palm` has five),
 *     so a single swatch would collapse the whole palette into one flat colour
 *     — the exact shape of the composite-prefab colour bug in AGENTS.md §3,
 *     aimed at a new payload. `EntityRenderer` now refuses to repaint authored
 *     materials, and the catalogue chip derives its swatch from the prefab's
 *     surface family instead.
 *
 *  2. It does not apply `groundOffsetY`.
 *
 *     `GltfModelCache.normalizeToFeet` already shifts every loaded model so its
 *     lowest vertex is on y = 0. `groundOffsetY` is the measurement of how far
 *     the SOURCE file was off, kept as provenance and read by the pack test.
 *     Adding it here would sink each prop by its own source error.
 *
 *  3. It does not emit a collider `offset`.
 *
 *     The manifest's collision volume is centred at `[0, height / 2, 0]`, but
 *     `ObjectCreatorSystem` builds the physics body from the entity position
 *     and size only — it never reads `collider.offset`. Emitting the offset
 *     would therefore make `CollisionVisualizer` draw a box standing on the
 *     ground while the real body stayed centred on the entity origin, i.e. show
 *     a debug volume that is not the volume. The collider is centred on the
 *     origin like every other prefab in this repo; see the test's note.
 */

import type { PrefabDefinition } from '../../2-systems/gameplay/systems/spawning/PrefabSystem';
import {
  BIOME_MANIFEST,
  WORLD_PROP_REGISTRY,
  type BiomePropEntry,
  type PropDefinition,
} from '../props';

/**
 * The registry's six content buckets, mapped onto the catalogue's categories.
 *
 * An EXPLICIT `editorMetadata.category` is what is emitted, rather than relying
 * on `deriveCatalogCategory`'s id heuristics: `cursed_ironwood` starts with no
 * known prefix, carries no `foliage` tag and would land in the generic `Props`
 * bucket even though the registry says it is a tree. The registry knows; the
 * name guess would have to be taught.
 */
const CATEGORY_BY_REGISTRY: Record<PropDefinition['category'], string> = {
  trees: 'Foliage',
  foliage: 'Foliage',
  fences: 'Props',
  occult: 'SetDressing',
  relics: 'SetDressing',
  enemies: 'Enemies',
};

/** Prefab ids are entity types, so they must be valid identifiers. */
function pascalCase(id: string): string {
  return id
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

/**
 * The footprint the manifest measured, square for cylinder entries.
 *
 * The two kinds own different fields and each branch reads only its own: a
 * `box` has `width`/`depth`, a `cylinder` has `radius`. Reading the wrong one
 * yields `undefined` and a zero-width blocker that nothing collides with.
 */
function footprintOf(entry: BiomePropEntry): { width: number; depth: number } {
  const { collision } = entry;
  if (collision.type === 'box') {
    return { width: collision.width ?? 0, depth: collision.depth ?? 0 };
  }
  const diameter = (collision.radius ?? 0) * 2;
  return { width: diameter, depth: diameter };
}

function colliderFor(entry: BiomePropEntry): PrefabDefinition['collider'] {
  const { width, depth } = footprintOf(entry);
  return {
    shape: 'box',
    size: { width, height: entry.collision.height, depth },
    isStatic: true,
  };
}

function toPrefab(entry: BiomePropEntry): PrefabDefinition {
  const registry = WORLD_PROP_REGISTRY[entry.template];
  const category = registry ? CATEGORY_BY_REGISTRY[registry.category] : 'Props';
  const displayName = registry?.name ?? entry.template.replace(/_/g, ' ');
  return {
    name: entry.template,
    entityType: `Prefab_${pascalCase(entry.template)}`,
    assetKey: entry.template,
    networked: true,
    collider: colliderFor(entry),
    tags: ['prop', ...(registry ? [registry.category] : [])],
    metadata: {
      editorMetadata: {
        category,
        displayName,
        description: `${displayName} — ${entry.stats.parts} parts, ${entry.stats.height} m tall.`,
      },
    },
  };
}

/**
 * Every prop in the pack, keyed by the id that is ALSO its registry key, its
 * manifest template and its `.glb` filename. One join, three consumers.
 */
export const BIOME_PROP_PREFABS: Record<string, PrefabDefinition> = Object.fromEntries(
  BIOME_MANIFEST.props.map((entry) => [entry.template, toPrefab(entry)]),
);
