/**
 * sources/polyhaven.mjs — Poly Haven CC0 models (no auth).
 *
 * Poly Haven exposes a clean public API: `GET /assets?t=models` lists every
 * model, `GET /files/<id>` returns the download map. Everything is CC0. Models
 * are realistic, so the pipeline uses them sparingly (grounded filler), but the
 * adapter is complete and auth-free, which makes it the reliable fallback when
 * another source is rate-limited.
 */

import { fetchJson, fetchBuffer } from '../download.mjs';

const ASSETS_URL = 'https://api.polyhaven.com/assets?t=models';
const FILES_URL = (id) => `https://api.polyhaven.com/files/${id}`;

/** @type {import('../download.mjs').SourceAdapter} */
export const polyhaven = {
  id: 'polyhaven',

  async list(_cursor) {
    const assets = await fetchJson(ASSETS_URL);
    const items = Object.entries(assets).map(([id, meta]) => ({
      id,
      name: meta.name ?? id,
      sourceUrl: `https://polyhaven.com/a/${id}`,
      license: 'CC0-1.0',
      aiGenerated: false,
      meta: { categories: meta.categories ?? [], downloadUrl: FILES_URL(id) },
    }));
    return { items, next: items.length };
  },

  async fetchAsset(item) {
    const files = await fetchJson(item.meta.downloadUrl);
    // The gltf block carries the download; fall back to blend only to fail loudly.
    const gltf = files.gltf ?? files.gltf_25 ?? null;
    if (!gltf || !gltf.url) {
      throw new Error(`polyhaven.fetchAsset: no gltf download for ${item.id}; keys=${Object.keys(files).join(',')}`);
    }
    const buffer = await fetchBuffer(gltf.url);
    return {
      buffer,
      filename: `${item.id}.glb`,
      meta: { glbUrl: gltf.url, license: 'CC0-1.0', source: 'polyhaven', sourceUrl: item.sourceUrl },
    };
  },
};