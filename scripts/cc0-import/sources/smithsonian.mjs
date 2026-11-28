/**
 * sources/smithsonian.mjs — Smithsonian Open Access CC0 (api.data.gov, $SMITHSONIAN_KEY).
 *
 * `GET api.si.edu/openaccess/api/v1.0/search?q=…&media_usage=CC0` returns
 * records whose `content.descriptiveNonRepeating` carries the media usage. The
 * 3D models are high-poly and the download is OBJ/GLB depending on the record,
 * so this source leans on the converter's decimation and the per-asset license
 * gate hardest. Missing key is an OBSERVABLE skip.
 */

import { fetchJson, fetchBuffer } from '../download.mjs';

const API = 'https://api.si.edu/openaccess/api/v1.0';

function key() {
  const value = process.env.SMITHSONIAN_KEY;
  if (!value) throw new Error('smithsonian: set SMITHSONIAN_KEY to an api.data.gov key.');
  return value;
}

/** @type {import('../download.mjs').SourceAdapter} */
export const smithsonian = {
  id: 'smithsonian',

  async list(cursor) {
    const rows = 20;
    const start = cursor;
    const url = `${API}/search?q=skeleton%20OR%20reliquary%20OR%20vessel&media_usage=CC0&rows=${rows}&start=${start}&api_key=${key()}`;
    const data = await fetchJson(url);
    const items = (data.response?.rows ?? []).map((row, index) => {
      const id = row.id ?? row.recordID ?? `row_${start + index}`;
      const title = row.title ?? id;
      const usage = row.content?.descriptiveNonRepeating?.usage_access;
      return {
        id: String(id).replace(/[^a-zA-Z0-9]+/g, '_').toLowerCase(),
        name: title,
        sourceUrl: row.content?.descriptiveNonRepeating?.record_link ?? `https://www.si.edu/object/${id}`,
        license: usage === 'CC0' ? 'CC0-1.0' : (usage ?? 'UNKNOWN'),
        aiGenerated: false,
        meta: { recordId: id, usage },
      };
    });
    const total = data.response?.rowCount ?? (start + items.length);
    return { items, next: start + items.length < total ? start + items.length : start };
  },

  async fetchAsset(item) {
    // The 3D asset URL is record-specific; the record's `content` blob lists it.
    const url = item.meta.assetUrl;
    if (!url) throw new Error(`smithsonian.fetchAsset: record ${item.meta.recordId} exposes no 3D asset url; needs per-record resolution.`);
    const buffer = await fetchBuffer(url);
    return {
      buffer,
      filename: `${item.id}.glb`,
      meta: { glbUrl: url, license: item.license, source: 'smithsonian', sourceUrl: item.sourceUrl },
    };
  },
};