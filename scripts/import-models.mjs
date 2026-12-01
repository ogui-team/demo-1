/**
 * import-models.mjs — the harness's model-import capability.
 *
 * Point it at a folder of models and it does the whole job:
 *   .blend  -> (bpy venv) decimate to --tris + scale to --height -> .glb
 *   .glb    -> copied as-is
 * then measures each with the REAL loader, and generates:
 *   props/<pack>_manifest.json, props/<pack>Assets.ts, prefabs/<pack>_prefabs.ts
 * appends the pack to packs.json, regenerates packRegistry.ts, and repacks
 * all_models.glb. Adding a future pack = one command, no code edits.
 *
 * Usage:
 *   node scripts/import-models.mjs --src <folder> --pack <name> \
 *     [--categories a,b] [--tris 3000] [--height 0] [--out client/public/assets/models]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

globalThis.self = globalThis;
if (typeof globalThis.ProgressEvent === 'undefined') {
  globalThis.ProgressEvent = class { constructor(t, v) { this.type = t; Object.assign(this, v); } };
}

const ROOT = process.cwd();
const ASSETS = path.join(ROOT, 'client/src/assets');
const MODELS = path.join(ROOT, 'client/public/assets/models');

function parseArgs(argv) {
  const a = { src: null, pack: null, categories: null, tris: 3000, height: 0, out: MODELS, skip: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--src') a.src = argv[++i];
    else if (argv[i] === '--pack') a.pack = argv[++i];
    else if (argv[i] === '--categories') a.categories = argv[++i].split(',');
    else if (argv[i] === '--tris') a.tris = Number(argv[++i]);
    else if (argv[i] === '--height') a.height = Number(argv[++i]);
    else if (argv[i] === '--out') a.out = argv[++i];
    else if (argv[i] === '--skip') a.skip = argv[++i].split(',');
  }
  return a;
}

function walk(dir, out) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.glb') || e.name.endsWith('.blend')) out.push(p);
  }
  return out;
}

async function measure(file) {
  const buf = fs.readFileSync(file);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const gltf = await new Promise((res, rej) => new GLTFLoader().parse(ab, '', res, rej));
  let tris = 0, parts = 0;
  const mats = new Set();
  gltf.scene.traverse((o) => {
    if (!o.isMesh) return;
    parts++;
    const g = o.geometry;
    tris += (g.index ? g.index.count : g.attributes.position.count) / 3;
    (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => mats.add(m));
  });
  const s = new THREE.Box3().setFromObject(gltf.scene).getSize(new THREE.Vector3());
  return { triangles: Math.round(tris), parts, materials: mats.size, w: s.x, h: s.y, d: s.z };
}

const args = parseArgs(process.argv.slice(2));
if (!args.src || !args.pack) { console.error('need --src and --pack'); process.exit(1); }

// 1. .blend -> .glb (bpy venv), if any.
const found = walk(args.src, []);
const catFiltered = args.categories
  ? found.filter((f) => args.categories.some((c) => f.includes(`/${c}/`) || f.includes(`\\${c}\\`)))
  : found;
const blends = catFiltered.filter((f) => f.endsWith('.blend'));
const glbs = catFiltered.filter((f) => f.endsWith('.glb')).filter((f) => !args.skip.includes(path.basename(f, '.glb')));
const outDir = path.join(args.out, args.pack);
fs.mkdirSync(outDir, { recursive: true });
const py = path.join(ROOT, '.venv-blend/Scripts/python.exe');
if (blends.length) {
  if (!fs.existsSync(py)) { console.error('no .venv-blend (bpy); cannot convert .blend'); process.exit(1); }
  for (const b of blends) {
    const key = path.basename(b, '.blend').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    const dst = path.join(outDir, `${key}.glb`);
    const r = spawnSync(py, [path.join(ROOT, 'scripts/blend-to-glb.py'), '--', b, dst, '--tris', String(args.tris), '--height', String(args.height)], { encoding: 'utf8' });
    (r.stdout || '').split('\n').filter((l) => l.startsWith('OK')).forEach((l) => console.log(l));
    if (r.status !== 0) console.error(r.stderr || 'blend convert failed');
  }
}

// 2. measure + manifest + registry.
const manifest = { packName: args.pack, propsCount: 0, props: [] };
const registry = {};
for (const g of glbs) {
  const key = path.basename(g, '.glb').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const dest = path.join(outDir, `${key}.glb`);
  fs.copyFileSync(g, dest);
  const m = await measure(dest);
  if (m.parts === 0 || m.triangles === 0) { fs.rmSync(dest, { force: true }); continue; } // empty/particle — not placeable
  const [, h, d] = [m.w, m.h, m.d];
  manifest.props.push({
    file: `${args.pack}/${key}.glb`, template: key, defaultHeight: Number(m.h.toFixed(2)),
    decorative: false,
    collision: { type: 'box', width: Number(m.w.toFixed(2)), height: Number(m.h.toFixed(2)), depth: Number(m.d.toFixed(2)), offset: [0, 0, 0] },
    stats: { triangles: m.triangles, parts: m.parts, height: Number(m.h.toFixed(2)) },
    materialMode: 'authored', groundOffsetY: 0, source: args.pack,
  });
  registry[key] = { category: 'props', name: key.replace(/_/g, ' '), tags: [args.pack] };
}
manifest.propsCount = manifest.props.length;
fs.writeFileSync(path.join(ASSETS, `props/${args.pack}_manifest.json`), JSON.stringify(manifest, null, 2));
const PACK = args.pack.toUpperCase();
fs.writeFileSync(path.join(ASSETS, `props/${args.pack}Assets.ts`),
  `// GENERATED by import-models.mjs — do not edit.\nexport interface ${PACK}Prop { category: string; name: string; tags: string[] }\nexport const ${PACK}_REGISTRY: Record<string, ${PACK}Prop> = ${JSON.stringify(registry, null, 2)};\n`);
fs.writeFileSync(path.join(ASSETS, `prefabs/${args.pack}_prefabs.ts`),
  `// GENERATED by import-models.mjs — do not edit.\nimport type { PrefabDefinition } from '../../2-systems/gameplay/systems/spawning/PrefabSystem';\nimport m from '../props/${args.pack}_manifest.json';\nimport { ${PACK}_REGISTRY } from '../props/${args.pack}Assets';\ntype E = { template: string; defaultHeight: number; collision: { width?: number; depth?: number; height: number }; stats: { triangles: number } };\nconst pascal = (s: string) => s.split('_').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');\nexport const ${PACK}_PREFABS: Record<string, PrefabDefinition> = Object.fromEntries((m as { props: E[] }).props.map((e) => { const r = ${PACK}_REGISTRY[e.template]; return [e.template, { name: e.template, entityType: 'Prefab_' + pascal(e.template), assetKey: e.template, networked: true, collider: { shape: 'box', size: { width: e.collision.width ?? 0, height: e.collision.height, depth: e.collision.depth ?? 0 }, isStatic: true }, tags: ['prop', '${args.pack}'], metadata: { editorMetadata: { category: '${args.pack}', displayName: r?.name ?? e.template } } } as PrefabDefinition]; }));\n`);

// 3. packs.json + packRegistry.ts.
const packsPath = path.join(ASSETS, 'packs.json');
const packs = fs.existsSync(packsPath) ? JSON.parse(fs.readFileSync(packsPath, 'utf8')) : [];
if (!packs.includes(args.pack)) packs.push(args.pack);
fs.writeFileSync(packsPath, JSON.stringify(packs, null, 2));
const imports = packs.map((p) => `import { ${p.toUpperCase()}_REGISTRY } from './props/${p}Assets';\nimport { ${p.toUpperCase()}_PREFABS } from './prefabs/${p}_prefabs';`).join('\n');
const regMap = packs.map((p) => `  ${p}: ${p.toUpperCase()}_REGISTRY`).join(',\n');
const prefSpread = packs.map((p) => `  ...${p.toUpperCase()}_PREFABS`).join(',\n');
fs.writeFileSync(path.join(ASSETS, 'packRegistry.ts'),
  `// GENERATED by import-models.mjs — do not edit.\n${imports}\nexport const MODEL_REGISTRIES: Record<string, Record<string, unknown>> = {\n${regMap}\n};\nexport const MODEL_PREFABS = {\n${prefSpread}\n};\n`);

// 4. repack. NOTE: pack-models.mjs ALWAYS includes the default biome manifest,
// so pass only the non-biome packs. CC0 is a standing pack (always included when
// present); `packs` are the generic imported packs.
const allPacks = ['cc0', ...packs].filter((p) => fs.existsSync(path.join(ASSETS, `props/${p}_manifest.json`)));
const manifests = allPacks.map((p) => `--manifest=client/src/assets/props/${p}_manifest.json`).join(' ');
const r = spawnSync('node', ['scripts/pack-models.mjs', ...manifests.split(' ')], { encoding: 'utf8' });
(r.stdout || '').split('\n').filter((l) => l.startsWith('Packed') || l.startsWith('Scene roots')).forEach((l) => console.log(l));

console.log(`Imported ${manifest.propsCount} models into pack "${args.pack}".`);
process.exit(0);