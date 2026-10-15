/**
 * Which spawn-library entries the foliage paint tool offers.
 *
 * This used to be a THREE-PREFAB WHITELIST (`tree_pine`,
 * `vegetation_grass_cluster`, `vegetation_mushroom_cluster`). The world's own
 * foliage is far larger than that — dead trees, vines, mushrooms, ferns, biome
 * scatter sets — and none of it could be painted, which is exactly what "the
 * foliage placer doesn't work, although there is foliage in the world already"
 * reported: the dropdown was populated from a test list, not from the world.
 *
 * The classifier below reads the taxonomy the catalog ALREADY computed:
 * `PrefabSystem.deriveCatalogCategory` files every prefab under `'Foliage'`
 * (id prefix `vegetation_`, or tags `foliage`/`plant`/`vegetation`), and the
 * spawn library entries carry that category plus the tags. Reading it here
 * keeps ONE taxonomy — the fallbacks only cover entries whose category is
 * missing (builtin spawn entries, legacy payloads).
 */
export interface PaintableSpawnEntry {
  id: string;
  category?: string;
  tags?: readonly string[];
  aliases?: readonly string[];
  label?: string;
}

/** The three prefabs the tool was originally scoped to, pinned for smoke tests. */
export const FOLIAGE_PAINT_TEST_PREFAB_IDS = [
  'tree_pine',
  'vegetation_grass_cluster',
  'vegetation_mushroom_cluster',
] as const;

const FOLIAGE_TAGS = new Set(['foliage', 'plant', 'vegetation']);
/** Id prefixes used by the world's vegetation prefabs when the catalog category is absent. */
const FOLIAGE_ID_PREFIX = /^(?:vegetation|tree|plant|bush|mushroom|flower|fern|vine|grass)/;

/**
 * True when the entry is vegetation the paint tool may scatter. The order is
 * deliberate: the catalog's own answer first, then the tags that produced it,
 * then the id prefix as the last resort — the same precedence
 * `deriveCatalogCategory` uses, so the two cannot disagree for long.
 */
export function isFoliagePaintPrefab(entry: PaintableSpawnEntry): boolean {
  const category = String(entry.category ?? '').toLowerCase();
  if (category.includes('foliage')) return true;
  const tags = entry.tags ?? [];
  for (const tag of tags) {
    if (FOLIAGE_TAGS.has(String(tag).toLowerCase())) return true;
  }
  return FOLIAGE_ID_PREFIX.test(String(entry.id).toLowerCase());
}

/**
 * Every foliage entry in the library, in a stable order: the pinned test
 * prefabs first (so the default selection is predictable), then the rest
 * alphabetically.
 */
export function resolveFoliagePaintPrefabs<T extends PaintableSpawnEntry>(entries: readonly T[]): T[] {
  const foliage = entries.filter(isFoliagePaintPrefab);
  const normalize = (value: string): string => value.trim().toLowerCase().replace(/[_\s-]+/g, '');
  const pinned: T[] = [];
  for (const prefabId of FOLIAGE_PAINT_TEST_PREFAB_IDS) {
    const match = foliage.find((entry) => normalize(entry.id) === normalize(prefabId));
    if (match) pinned.push(match);
  }
  const rest = foliage
    .filter((entry) => !pinned.includes(entry))
    .slice()
    .sort((left, right) => String(left.id).localeCompare(String(right.id)));
  return [...pinned, ...rest];
}
