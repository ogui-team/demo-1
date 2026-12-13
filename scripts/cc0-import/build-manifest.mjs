/**
 * build-manifest.mjs — converted records -> the three client-side artifacts.
 *
 * Emits, from the array of converted+provenance-tagged records:
 *
 *   client/src/assets/props/cc0_manifest.json   placement + provenance (biome shape)
 *   client/src/assets/props/cc0Assets.ts         CC0_PROP_REGISTRY (id -> definition)
 *   client/src/assets/models/cc0Overrides.ts      CC0_OVERRIDE_KEYS (blockout keys a
 *                                                 CC0 body replaces; empty for an
 *                                                 additive-only pack)
 *
 * THE JOIN IS THE POINT. filename == key == node[0].name, and the test
 * (Cc0AssetPack.test.ts) asserts all three agree. A mismatch is silent at
 * runtime: the loader requests a URL that is not there and draws a placeholder.
 *
 * DEDUPE by content hash: two sources serving the same bytes collapse to one
 * prop, because two identical bodies under two keys is a mapping with two
 * owners — the shape that starts drift.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { PROPS_DIR } from './download.mjs';

const MANIFEST_PATH = path.join(PROPS_DIR, 'cc0_manifest.json');
const ASSETS_PATH = path.join(PROPS_DIR, 'cc0Assets.ts');
const OVERRIDES_PATH = path.join(PROPS_DIR, '..', 'models', 'cc0Overrides.ts');

const CATEGORY_KEYWORDS = [
  ['architecture', ['wall', 'floor', 'arch', 'column', 'pillar', 'ruin', 'brick', 'stair', 'bridge', 'tower', 'gate', 'door', 'window']],
  ['relics', ['skull', 'bone', 'coffin', 'grave', 'tomb', 'reliquary', 'altar', 'statue', 'vessel', 'urn', 'relic', 'idol', 'chest', 'sarcophagus']],
  ['occult', ['torch', 'candle', 'brazier', 'cauldron', 'ritual', 'orb', 'grimoire', 'rune', 'shrine', 'obelisk']],
  ['foliage', ['tree', 'plant', 'grass', 'bush', 'rock', 'moss', 'vine', 'mushroom', 'fern']],
  ['enemies', ['enemy', 'monster', 'daemon', 'demon', 'ghost', 'ghast', 'cultist', 'zombie', 'skeleton']],
];

/** Bucket a prop for the catalogue by name/slug keywords (observable default: 'props'). */
export function categorize(name) {
  const lower = String(name).toLowerCase();
  for (const [category, words] of CATEGORY_KEYWORDS) {
    if (words.some((word) => lower.includes(word))) return category;
  }
  return 'props';
}

const HEIGHT_KEYWORDS = [
  ['treehouse', 6.0], ['tree_house', 6.0], ['cabin', 4.0], ['hut', 3.0],
  ['house', 4.0], ['castle', 8.0], ['ruins', 4.0], ['spire', 5.0],
  ['wall', 2.5], ['arch', 2.6], ['column', 3.0], ['pillar', 3.0], ['tower', 4.0],
  ['tree', 5.0], ['gate', 2.4], ['door', 2.2], ['banner', 2.0], ['statue', 2.2],
  ['torch', 1.0], ['candle', 0.6], ['brazier', 1.2], ['cauldron', 1.0],
  ['table', 0.9], ['chair', 1.0], ['pedestal', 1.2], ['barrel', 1.0], ['crate', 0.9],
  ['chest', 0.8], ['skull', 0.4], ['bone', 0.5], ['rock', 0.8], ['orb', 0.4],
];

/** A per-prop default height in metres, from the name; 1.5 m when unknown. */
export function defaultHeightFor(name) {
  const lower = String(name).toLowerCase();
  for (const [word, height] of HEIGHT_KEYWORDS) {
    if (lower.includes(word)) return height;
  }
  return 1.5;
}

/** Deterministic 32-bit seed from a content hash (no wall-clock, no RNG). */
function seedFromHash(hash) {
  return parseInt(hash.slice(0, 8), 16) >>> 0;
}

function tagsFor(name, category) {
  const words = String(name).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  return [category, ...words.slice(0, 3)];
}

function titleize(slug) {
  return String(slug)
    .replace(/^cc0_[a-z0-9]+_/, '')
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Build and write all three artifacts.
 *
 * @param {object} opts
 * @param {Array} opts.records  converted records (see convertModel return), each
 *   already carrying source/sourceUrl/license/aiGenerated/name.
 * @param {string[]} [opts.overrides] blockout keys a CC0 body overrides.
 * @param {{name?:string, theme?:string}} [opts.packMeta]
 * @returns {object} the manifest that was written.
 */
export function buildManifest({ records, overrides = [], packMeta = {} }) {
  // MERGE with the existing manifest so imports are incremental: a second run
  // (e.g. a different --allow slice) ADDS to the pack instead of replacing it.
  // Without this, each run's manifest would contain only that run's records and
  // the registry/manifest/disk join would break the moment a second batch lands.
  let existing = [];
  try {
    existing = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8')).props ?? [];
  } catch {
    existing = [];
  }

  const seenHashes = new Set();
  const byKey = new Map();
  for (const prop of existing) {
    if (prop.contentHash && seenHashes.has(prop.contentHash)) continue;
    if (prop.contentHash) seenHashes.add(prop.contentHash);
    byKey.set(prop.template, prop);
  }

  for (const record of records) {
    if (record.skipped) continue;
    if (record.contentHash && seenHashes.has(record.contentHash) && byKey.get(record.key)?.contentHash === record.contentHash) {
      console.log(`  DEDUPE ${record.key}: identical bytes already in the pack, skipped`);
      continue;
    }
    if (record.contentHash) seenHashes.add(record.contentHash);

    const height = record.stats.height;
    byKey.set(record.key, {
      // Per-file bodies live in the `cc0/` subdir so the biome pack's
      // "exactly 106 in the models root" invariant is untouched.
      file: `cc0/${record.file}`,
      template: record.key,
      seed: seedFromHash(record.contentHash),
      source: record.source,
      sourceUrl: record.sourceUrl,
      license: record.license,
      aiGenerated: !!record.aiGenerated,
      defaultHeight: record.defaultHeight,
      scaleFactor: record.scaleFactor,
      decorative: !!record.decorative,
      collision: {
        type: 'box',
        width: record.collision.width,
        height: record.collision.height,
        depth: record.collision.depth,
        offset: [0, Number((height / 2).toFixed(4)), 0],
      },
      stats: record.stats,
      materialMode: record.materialMode ?? 'authored',
      contentHash: record.contentHash,
      groundOffsetY: record.groundOffsetY,
      measured: record.measured,
      // CM-2 rigged-mode fields (optional; additive props have none).
      rigged: !!record.rigged,
      skinCount: record.skins ?? 0,
      animationCount: record.animationCount ?? 0,
      animationNames: record.animations ?? [],
    });
  }

  const props = [...byKey.values()].sort((a, b) => a.template.localeCompare(b.template));

  const manifest = {
    packName: packMeta.name ?? 'cc0',
    theme: packMeta.theme ?? 'dystopic/eldritch/ruined low-poly',
    baseSeed: 0xc0de,
    pipeline: 'scripts/cc0-import',
    propsCount: props.length,
    props,
  };

  fs.mkdirSync(PROPS_DIR, { recursive: true });
  fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`);

  // cc0Assets.ts — the registry.
  const registryEntries = props.map((prop) => {
    const category = categorize(prop.template);
    const name = titleize(prop.template);
    const def = {
      id: prop.template,
      name,
      category,
      defaultHeight: prop.defaultHeight,
      tags: tagsFor(prop.template, category),
      source: prop.source,
      sourceUrl: prop.sourceUrl,
      license: prop.license,
      aiGenerated: prop.aiGenerated,
    };
    return `  ${JSON.stringify(prop.template)}: ${JSON.stringify(def, null, 2).replace(/\n/g, '\n  ')},`;
  });
  const assetsTs = `/**
 * CC0_PROP_REGISTRY — the additive CC0 prop pack registry.
 *
 * GENERATED by scripts/cc0-import/build-manifest.mjs from cc0_manifest.json.
 * Do not hand-edit: the id is the join (registry key == manifest template ==
 * .glb filename), and Cc0AssetPack.test.ts asserts all three agree.
 *
 * A layer-null content registry (client/src/assets), read by both the frontier
 * world builder (layer 4) and the render systems (layer 2).
 */

export interface Cc0PropDefinition {
  id: string;
  name: string;
  category: 'architecture' | 'relics' | 'occult' | 'foliage' | 'enemies' | 'props';
  defaultHeight: number;
  tags: string[];
  source: string;
  sourceUrl: string;
  license: string;
  aiGenerated: boolean;
  // CM-2 rigged-mode fields (optional; additive props have none).
  rigged?: boolean;
  skinCount?: number;
  animationCount?: number;
  animationNames?: string[];
}

export const CC0_PROP_REGISTRY: Record<string, Cc0PropDefinition> = {
${registryEntries.join('\n')}
};
`;
  fs.writeFileSync(ASSETS_PATH, assetsTs);

  // cc0Overrides.ts — the blockout keys a CC0 body replaces (empty = additive only).
  const overridesTs = `/**
 * CC0_OVERRIDE_KEYS — procedural blockout keys whose body a CC0 \`.glb\` replaces.
 *
 * GENERATED by scripts/cc0-import/build-manifest.mjs. A key listed here is
 * skipped by the guarded \`registerModelTemplate\` in models/index.ts, so the
 * authored \`.glb\` is the ONLY body (no procedural template shadows it). Empty
 * for an additive-only pack — the common case.
 */

export const CC0_OVERRIDE_KEYS: readonly string[] = ${JSON.stringify(overrides, null, 2)};

export const CC0_OVERRIDE_KEY_SET: ReadonlySet<string> = new Set(CC0_OVERRIDE_KEYS);
`;
  fs.mkdirSync(path.dirname(OVERRIDES_PATH), { recursive: true });
  fs.writeFileSync(OVERRIDES_PATH, overridesTs);

  console.log(`\nWrote ${props.length} props:`);
  console.log(`  ${MANIFEST_PATH}`);
  console.log(`  ${ASSETS_PATH}`);
  console.log(`  ${OVERRIDES_PATH} (${overrides.length} overrides)`);
  return manifest;
}