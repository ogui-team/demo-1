/**
 * sources/opengameart.mjs — OpenGameArt CC0 mirrors (no auth, static files).
 *
 * OpenGameArt hosts Quaternius mirrors and clutter packs as direct
 * `sites/default/files/<name>.zip` downloads. The catch the plan calls out:
 * most OGA Quaternius uploads are FBX/OBJ/Blend, which this pipeline cannot
 * convert without Blender. The adapter therefore enumerates a curated allowlist
 * of CC0 GLB-bearing mirrors and FAILS LOUDLY (never silently) on a non-GLB
 * file, so the operator sees "this mirror needs Blender" rather than an empty
 * pack.
 */

import { fetchBuffer } from '../download.mjs';

/**
 * A curated, pinned list of CC0 OGA mirrors. Extend as GLB-bearing mirrors are
 * found; each entry is (fileUrl, license). Kept small and explicit on purpose —
 * a crawler over OGA would pull CC BY by accident, and the license gate is the
 * last line of defence, not the first.
 */
const MIRRORS = [
  // Quaternius "LowPoly Modular Dungeon Pack" (CC0) — FBX/OBJ, needs Blender.
  // Listed so the operator gets a precise "needs Blender" message, not silence.
  {
    id: 'modular_dungeon_pack',
    name: 'LowPoly Modular Dungeon Pack',
    fileUrl: 'https://opengameart.org/sites/default/files/Updated%20Modular%20Dungeon%20-%20May%202019.zip',
    license: 'CC0-1.0',
    container: 'fbx-obj-blend',
  },
];

/** @type {import('../download.mjs').SourceAdapter} */
export const opengameart = {
  id: 'opengameart',

  async list(_cursor) {
    const items = MIRRORS.map((mirror) => ({
      id: mirror.id,
      name: mirror.name,
      sourceUrl: mirror.fileUrl,
      license: mirror.license,
      aiGenerated: false,
      meta: { fileUrl: mirror.fileUrl, container: mirror.container },
    }));
    return { items, next: items.length };
  },

  async fetchAsset(item) {
    if (item.meta.container !== 'glb') {
      // Observable skip: this mirror exists but cannot be converted here.
      throw new Error(
        `opengameart.fetchAsset: ${item.id} is ${item.meta.container} (needs Blender); ` +
          'only glb containers are pipeline-convertible. Use the quaternius/poly.pizza adapter for GLB.',
      );
    }
    const buffer = await fetchBuffer(item.meta.fileUrl);
    return {
      buffer,
      filename: `${item.id}.glb`,
      meta: { glbUrl: item.meta.fileUrl, license: item.license, source: 'opengameart', sourceUrl: item.sourceUrl },
    };
  },
};