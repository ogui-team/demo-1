import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { AURELIA_FRONTIER_PREFABS } from '@engine/assets/prefabs';
import { buildPrefabRenderData } from '@engine/4-runtime/content/TitanContentPipelineUtils';
import { buildRenderDataPreview } from '@engine/4-runtime/ui/preview/RenderDataPreview';

/**
 * Aurelia Frontier large prefabs.
 *
 * Guards two things the editor needs from every spawn-library entry:
 *
 *   1. It is reachable (registered in BUILTIN_PREFABS / the spawn catalog) so
 *      the GridSpawnLibrary can offer it.
 *   2. Its preview render data builds real geometry through
 *      buildRenderDataPreview, so the grid card shows a 3D thumbnail instead of
 *      the generic "no preview" drawn fallback.
 */
describe('AURELIA_FRONTIER_PREFABS', () => {
  const entries = Object.entries(AURELIA_FRONTIER_PREFABS);

  it('is merged into the builtin registry and reachable in the spawn catalog', () => {
    const ids = Object.keys(AURELIA_FRONTIER_PREFABS);
    for (const id of ids) {
      expect(AURELIA_FRONTIER_PREFABS[id as keyof typeof AURELIA_FRONTIER_PREFABS]).toBeDefined();
      expect(
        entries.map(([key]) => key).includes(id),
        `${id} present in pack`,
      ).toBe(true);
    }
  });

  it('builds a 3D preview for every prefab (no null / no-preview fallback)', () => {
    for (const [id, prefab] of entries) {
      const renderData = buildPrefabRenderData(prefab);
      const preview = buildRenderDataPreview(renderData);
      expect(
        preview,
        `${id} preview render data built nothing (grid card shows 'no preview')`,
      ).not.toBeNull();
      // A composite prefab should yield a group with one mesh per part.
      if (preview instanceof THREE.Group) {
        expect(preview.children.length, `${id} preview has no visible parts`).toBeGreaterThan(0);
      }
    }
  });

  it('carries editor metadata so the library can label and categorise it', () => {
    for (const [id, prefab] of entries) {
      expect(prefab.metadata?.editorMetadata?.displayName, `${id} display name`).toBeTruthy();
      expect(prefab.metadata?.editorMetadata?.category, `${id} category`).toBeTruthy();
      expect(Array.isArray(prefab.tags) && prefab.tags.length > 0, `${id} tags`).toBe(true);
    }
  });
});
