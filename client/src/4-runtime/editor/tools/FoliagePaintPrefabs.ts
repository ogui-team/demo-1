export const FOLIAGE_PAINT_TEST_PREFAB_IDS = [
  'tree_pine',
  'vegetation_grass_cluster',
  'vegetation_mushroom_cluster',
] as const;

export type FoliagePaintTestPrefabId = (typeof FOLIAGE_PAINT_TEST_PREFAB_IDS)[number];

interface PaintableSpawnEntry {
  id: string;
  aliases?: readonly string[];
}

function normalizePrefabId(value: string): string {
  return value.trim().toLowerCase().replace(/[_\s-]+/g, '');
}

/**
 * Keeps the Foliage Paint tool focused on the three built-in procedural test
 * prefabs. Aliases are accepted so catalog/ID naming changes do not silently
 * break the paint selection.
 */
export function resolveFoliagePaintTestPrefabs<T extends PaintableSpawnEntry>(entries: readonly T[]): T[] {
  const entriesById = new Map<string, T>();
  for (const entry of entries) {
    entriesById.set(normalizePrefabId(entry.id), entry);
    for (const alias of entry.aliases ?? []) {
      entriesById.set(normalizePrefabId(alias), entry);
    }
  }

  return FOLIAGE_PAINT_TEST_PREFAB_IDS
    .map((prefabId) => entriesById.get(normalizePrefabId(prefabId)))
    .filter((entry): entry is T => entry !== undefined);
}
