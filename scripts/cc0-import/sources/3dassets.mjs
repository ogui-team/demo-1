/**
 * sources/3dassets.mjs — 3DAssets.dev CC0 packs (no auth, CDN GLB).
 *
 * 3DAssets.dev ships three.js-ready GLB with no decoders, described by a
 * per-pack `manifest.json` on their CDN. The manifest URL is configuration
 * (env `CC0_3DASSETS_MANIFEST`), because the pack slug changes; the adapter
 * reads whatever manifest it is pointed at and fetches each model's GLB.
 *
 * No auth, no decoders — the friendliest possible source once configured.
 */

import { fetchJson, fetchBuffer } from '../download.mjs';

/** @type {import('../download.mjs').SourceAdapter} */
export const threeDAssets = {
  id: '3dassets',

  async list(_cursor) {
    const manifestUrl = process.env.CC0_3DASSETS_MANIFEST;
    if (!manifestUrl) {
      // Observable skip: a missing config is reported, never swallowed.
      throw new Error('3dassets.list: set CC0_3DASSETS_MANIFEST to the pack manifest.json URL.');
    }
    const manifest = await fetchJson(manifestUrl);
    const entries = Array.isArray(manifest) ? manifest : (manifest.models ?? manifest.assets ?? []);
    const items = entries.map((entry) => {
      const slug = entry.slug ?? entry.id ?? entry.name;
      return {
        id: slug,
        name: entry.name ?? slug,
        sourceUrl: entry.url ?? manifestUrl,
        license: entry.license ?? 'CC0-1.0',
        aiGenerated: entry.aiGenerated ?? true,
        meta: { glbUrl: entry.glb ?? entry.url, manifestUrl },
      };
    });
    return { items, next: items.length };
  },

  async fetchAsset(item) {
    if (!item.meta.glbUrl) {
      throw new Error(`3dassets.fetchAsset: no glb url for ${item.id}`);
    }
    const buffer = await fetchBuffer(item.meta.glbUrl);
    return {
      buffer,
      filename: `${item.id}.glb`,
      meta: { glbUrl: item.meta.glbUrl, license: item.license, source: '3dassets', sourceUrl: item.sourceUrl, aiGenerated: item.aiGenerated },
    };
  },
};