/**
 * sources/sketchfab.mjs — Sketchfab CC0 curated models (Bearer $SKETCHFAB_TOKEN).
 *
 * Sketchfab's Data API v3 is the richest CC0 source for the eldritch/occult
 * picks, but every call needs a token and the download endpoint returns a
 * ~300 s signed `gltf.url` (a ZIP). The adapter therefore:
 *
 *   list(cursor)      GET /v3/search?license=cc0&type=models&count=…  (token)
 *   fetchAsset(item)  GET /v3/models/<uid>/download  (token) -> signed ZIP
 *
 * Missing token is an OBSERVABLE skip (throws), so a run without the key logs
 * "sketchfab: not configured" and proceeds with the other sources rather than
 * reporting an empty pack.
 */

import { fetchJson, fetchBuffer } from '../download.mjs';

const API = 'https://api.sketchfab.com/v3';
const LICENSE_CC0 = 'cc0';

function token() {
  const value = process.env.SKETCHFAB_TOKEN;
  if (!value) throw new Error('sketchfab: set SKETCHFAB_TOKEN to a Sketchfab API token.');
  return value;
}

function authHeaders() {
  return { Authorization: `Token ${token()}` };
}

/** @type {import('../download.mjs').SourceAdapter} */
export const sketchfab = {
  id: 'sketchfab',

  async list(cursor) {
    const count = 24;
    const url = `${API}/search?type=models&license=${LICENSE_CC0}&count=${count}&cursor=${encodeURIComponent(String(cursor))}`;
    const data = await fetchJson(url, { headers: authHeaders() });
    const items = (data.results ?? []).map((model) => ({
      id: model.uid,
      name: model.name,
      sourceUrl: model.viewerUrl ?? `${API}/models/${model.uid}`,
      license: 'CC0-1.0',
      aiGenerated: model.aiGenerated ?? false,
      meta: { uid: model.uid, next: data.next ?? null },
    }));
    // `next` is the API's opaque cursor; the numeric contract is approximated by
    // the caller (run.mjs treats a non-advancing cursor as exhausted).
    return { items, next: data.next ? cursor + items.length : cursor };
  },

  async fetchAsset(item) {
    const data = await fetchJson(`${API}/models/${item.meta.uid}/download`, { headers: authHeaders() });
    const url = data.gltf?.url ?? data.url;
    if (!url) throw new Error(`sketchfab.fetchAsset: no download url for ${item.meta.uid}`);
    const buffer = await fetchBuffer(url);
    return {
      buffer,
      filename: `${item.id}.zip`,
      meta: { glbUrl: url, license: 'CC0-1.0', source: 'sketchfab', sourceUrl: item.sourceUrl, signed: true },
    };
  },
};