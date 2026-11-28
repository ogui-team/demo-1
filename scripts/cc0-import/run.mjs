#!/usr/bin/env node
/**
 * run.mjs — CC0 import orchestrator.
 *
 *   node scripts/cc0-import/run.mjs --source=quaternius --limit=5
 *   node scripts/cc0-import/run.mjs --source=quaternius --limit=5 --dry-run
 *   node scripts/cc0-import/run.mjs --source=polyhaven --allow=crate,barrel --deny=statue
 *   node scripts/cc0-import/run.mjs --source=quaternius --limit=5 --maxTris=1500 --no-ai
 *
 * FLAGS
 *   --source     adapter id (quaternius | polyhaven | 3dassets | sketchfab |
 *                smithsonian | opengameart). Required.
 *   --limit      max number of models to import this run (default 5).
 *   --allow      comma list of id substrings to keep (allowlist).
 *   --deny       comma list of id substrings to drop.
 *   --maxTris    LOD0 triangle ceiling (default 2000).
 *   --no-ai      skip assets the source marks AI-generated (DEFAULT ON; pass
 *                --no-ai=false to include them).
 *   --dry-run    enumerate + license-gate only; write nothing.
 *
 * PIPELINE: list -> license gate -> allow/deny/ai filter -> fetch (cached) ->
 * convert (budget + scale + material fit) -> build-manifest (json + registry +
 * overrides). The importer is NEVER run in CI; only the committed pack + test.
 */

import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store, MODELS_DIR, slugify } from './download.mjs';
import { convertModel, parseArgs } from './convert.mjs';
import { buildManifest, defaultHeightFor } from './build-manifest.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Short source codes used in the `cc0_<code>_<slug>` namespace. */
const SOURCE_CODE = {
  quaternius: 'q',
  polyhaven: 'ph',
  '3dassets': '3d',
  sketchfab: 'sf',
  smithsonian: 'si',
  opengameart: 'og',
};

const CC0_FAMILIES = ['cc0', 'publicdomain', 'public domain', 'cc0-1.0', 'cc0 1.0'];

function isCc0(license) {
  const value = String(license ?? '').toLowerCase();
  return CC0_FAMILIES.some((family) => value.includes(family));
}

function parseList(value) {
  if (!value || value === true) return [];
  return String(value).split(',').map((entry) => entry.trim().toLowerCase()).filter(Boolean);
}

async function loadAdapter(source) {
  const file = path.join(__dirname, 'sources', `${source}.mjs`);
  const mod = await import(pathToFileURL(file).href);
  const adapter = mod[source] ?? Object.values(mod).find((value) => value && value.id === source);
  if (!adapter) throw new Error(`run: source "${source}" did not export an adapter (looked for ${file}).`);
  return adapter;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const source = args.source;
  if (!source || source === true) {
    console.error('run: --source=<id> is required (quaternius | polyhaven | 3dassets | sketchfab | smithsonian | opengameart).');
    process.exit(2);
  }
  const limit = args.limit === undefined ? 5 : Number(args.limit);
  const maxTris = args.maxTris === undefined ? 2000 : Number(args.maxTris);
  const noAi = args['no-ai'] !== 'false' && args['no-ai'] !== false;
  const dryRun = args['dry-run'] === true || args['dry-run'] === 'true';
  const allow = parseList(args.allow);
  const deny = parseList(args.deny);

  const store = new Store();
  const adapter = await loadAdapter(source);
  console.log(`[cc0-import] source=${source} limit=${limit} maxTris=${maxTris} noAi=${noAi} dryRun=${dryRun}`);

  // 1. Enumerate.
  const cursor = store.getCursor(source);
  const { items, next } = await adapter.list(cursor);

  // 2. Filter: license gate -> ai -> allow/deny.
  const kept = [];
  for (const item of items) {
    if (!isCc0(item.license)) {
      store.logProvenance({ source, id: item.id, decision: 'skip-license', license: item.license });
      console.log(`  SKIP ${item.id}: license ${item.license} is not CC0`);
      continue;
    }
    if (noAi && item.aiGenerated) {
      store.logProvenance({ source, id: item.id, decision: 'skip-ai' });
      console.log(`  SKIP ${item.id}: AI-generated (--no-ai)`);
      continue;
    }
    const id = String(item.id).toLowerCase();
    if (allow.length && !allow.some((needle) => id.includes(needle))) continue;
    if (deny.length && deny.some((needle) => id.includes(needle))) continue;
    kept.push(item);
  }

  console.log(`[cc0-import] ${kept.length} of ${items.length} items pass the gate; importing up to ${limit}.`);

  if (dryRun) {
    kept.slice(0, limit).forEach((item, index) => {
      console.log(`  [dry-run] ${index + 1}. ${item.id} — ${item.name} (${item.license}) ${item.sourceUrl}`);
    });
    console.log('[cc0-import] dry-run: no files written.');
    return;
  }

  // 3. Fetch + convert.
  const code = SOURCE_CODE[source] ?? source.slice(0, 2);
  const records = [];
  const batch = kept.slice(0, limit);
  for (const item of batch) {
    const slug = slugify(item.name || item.id);
    const key = `cc0_${code}_${slug}`;
    // Per-file bodies live in a `cc0/` SUBDIR, not the models root: the biome
    // pack's test asserts the models root holds exactly its own 106 `.glb`, and
    // a second pack's files in the root would break that invariant. The runtime
    // loads only the packed `all_models.glb`, so the subdir is invisible to it.
    const outPath = path.join(MODELS_DIR, 'cc0', `${key}.glb`);
    try {
      const { buffer, filename, meta } = await adapter.fetchAsset(item);
      const contentHash = store.putBlob(buffer, path.extname(filename) || '.bin');
      const defaultHeight = defaultHeightFor(item.name || slug);
      const result = await convertModel({
        inputBuffer: store.getBlob(contentHash) ?? buffer,
        filename,
        key,
        defaultHeight,
        maxTris,
        outPath,
      });
      store.logProvenance({
        source, id: item.id, key, decision: result.skipped ? 'skip-budget' : 'import',
        license: item.license, sourceUrl: item.sourceUrl, contentHash,
      });
      if (!result.skipped) {
        records.push({
          ...result,
          name: item.name,
          source,
          sourceUrl: meta.sourceUrl ?? item.sourceUrl,
          license: item.license,
          aiGenerated: !!item.aiGenerated,
        });
      }
    } catch (error) {
      // Observable per-item failure: logged with the reason, never swallowed.
      store.logProvenance({ source, id: item.id, decision: 'error', reason: error.message });
      console.log(`  ERROR ${item.id}: ${error.message}`);
    }
  }

  store.setCursor(source, next);
  store.save();

  // 4. Emit artifacts.
  if (records.length === 0) {
    console.log('[cc0-import] no models converted; artifacts left untouched.');
    return;
  }
  buildManifest({ records, overrides: [], packMeta: { name: `cc0_${source}` } });
  console.log(`[cc0-import] done: ${records.length} models imported from ${source}.`);
}

main().catch((error) => {
  console.error('[cc0-import] fatal:', error);
  process.exit(1);
});