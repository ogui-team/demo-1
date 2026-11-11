import type { PreviewRenderData } from './preview/RenderDataPreview';

export interface SpawnLibraryMetadata {
  id: string;
  label: string;
  category: string;
  description?: string;
  glyph?: string;
  accentColor?: string;
  previewRenderData?: PreviewRenderData;
  /** Canonical prefab identity. Legacy primitive ids may still use their editor id. */
  prefabId?: string;
  entityType?: string;
  assetUrl?: string | null;
  /**
   * Additional catalog metadata used by the live asset search.
   *
   * Carried through `getCanonicalSpawnCatalog` — it was not, which silently made
   * the `tags` arm of the grid search unreachable: `GridSpawnLibrary` builds its
   * search tokens from these, and the entries it receives come from that
   * projection. The arm ran against `[]` for every entry and never matched.
   */
  tags?: string[];
  /** Legacy menu ids superseded by this canonical prefab entry. */
  aliases?: string[];
}

/**
 * Normalize a raw entry into a guaranteed-safe `SpawnLibraryMetadata`.
 *
 * Every field that a consumer might read without a guard is given a safe
 * default. Producers pass whatever they have; this function guarantees the
 * shape downstream code can rely on:
 *
 * - `label` falls back to `id`
 * - `category` falls back to `'props'`
 * - `prefabId` falls back to `id`
 * - `aliases` falls back to `[id]`
 * - `tags` falls back to `[]`
 *
 * Backward-compatible: entries that already carry valid values are returned
 * unchanged (shallow clone, preserving object identity for the fields that
 * matter).
 */
export function normalizeSpawnEntry(entry: Partial<SpawnLibraryMetadata>): SpawnLibraryMetadata {
  return {
    id: entry.id ?? '',
    label: entry.label ?? entry.id ?? '',
    category: entry.category ?? 'props',
    description: entry.description,
    glyph: entry.glyph,
    accentColor: entry.accentColor,
    previewRenderData: entry.previewRenderData,
    prefabId: entry.prefabId ?? entry.id ?? '',
    entityType: entry.entityType,
    assetUrl: entry.assetUrl ?? null,
    tags: entry.tags ?? [],
    aliases: entry.aliases ?? [entry.id ?? ''],
  };
}
