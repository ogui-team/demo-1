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
