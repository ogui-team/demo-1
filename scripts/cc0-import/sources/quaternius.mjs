/**
 * sources/quaternius.mjs — Quaternius CC0 packs, resolved through poly.pizza.
 *
 * WHY POLY.PIZZA AND NOT quaternius.com
 * -------------------------------------
 * quaternius.com serves its packs through a Patreon/Google-Drive redirect that
 * is not a stable URL and, for the low-poly packs, ships FBX/OBJ/Blend only —
 * formats this pipeline cannot convert without Blender (absent by design). The
 * same CC0 packs are mirrored on poly.pizza as ready-made GLB, on a static CDN,
 * with no auth. That is the pipeline-friendly face of the same CC0 work.
 *
 * The bundle page lists every model as `/m/<id>`; each model page embeds the
 * static GLB URL in its `<model-viewer>` `src`. Two GETs per model, one per
 * bundle, no token. License is CC0 per the bundle page ("Public Domain (CC0)")
 * and is re-asserted per item by the gate in run.mjs.
 */

import { fetchBuffer, fetchText, slugify } from '../download.mjs';

const BUNDLE_URL = 'https://poly.pizza/bundle/Modular-Dungeons-Pack-HaFPqhAp3w';
const SITE = 'https://poly.pizza';
const UUID_RE = /static\.poly\.pizza\/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\.glb/;

/** @type {import('../download.mjs').SourceAdapter} */
export const quaternius = {
  id: 'quaternius',

  async list(_cursor) {
    const page = await fetchText(BUNDLE_URL);
    // Each model is rendered as `to="/m/<id>">Name</span>`.
    const items = [];
    const seen = new Set();
    const re = /to="(\/m\/[A-Za-z0-9]+)">([^<]+)<\/span/g;
    let match;
    while ((match = re.exec(page)) !== null) {
      const [, idPath, rawName] = match;
      if (seen.has(idPath)) continue;
      seen.add(idPath);
      const name = rawName.replace(/\s+/g, ' ').trim();
      items.push({
        id: slugify(name),
        name,
        sourceUrl: `${SITE}${idPath}`,
        license: 'CC0-1.0',
        aiGenerated: false,
        meta: { bundle: BUNDLE_URL, modelPath: idPath },
      });
    }
    if (items.length === 0) {
      // Observable, not a silent empty: a selector change upstream must not read
      // as "this pack has no models".
      throw new Error(`quaternius.list: parsed 0 models from ${BUNDLE_URL}; the bundle markup changed.`);
    }
    // One page, fully enumerated.
    return { items, next: items.length };
  },

  async fetchAsset(item) {
    const page = await fetchText(item.sourceUrl);
    const match = UUID_RE.exec(page);
    if (!match) {
      throw new Error(`quaternius.fetchAsset: no static .glb URL on ${item.sourceUrl}; the model page markup changed.`);
    }
    const glbUrl = `https://static.poly.pizza/${match[1]}.glb`;
    const buffer = await fetchBuffer(glbUrl);
    return {
      buffer,
      filename: `${item.id}.glb`,
      meta: { glbUrl, license: 'CC0-1.0', source: 'quaternius', sourceUrl: item.sourceUrl },
    };
  },
};