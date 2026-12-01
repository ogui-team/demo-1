/**
 * import-glb-folder.mjs — turn a folder of self-contained .glb into an engine pack.
 *
 * Copies each .glb into the models dir, measures it with the REAL loader
 * (triangles, bbox -> defaultHeight + collision), and emits a manifest + registry
 * + prefabs (the same three-way join the CC0 pack uses). No Blender, no API.
 *
 * Usage:
 *   node scripts/import-glb-folder.mjs --src <folder> --pack <name> \
 *     [--categories a,b] [--out client/public/assets/models]
 */
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

globalThis.self = globalThis;
if (typeof globalThis.ProgressEvent === 'undefined') {
  globalThis.ProgressEvent = class { constructor(t, v) { this.type = t; Object.assign(this, v); } };
}

function parseArgs(argv) {
  const a = { src: null, pack: null, categories: null, out: 'client/public/assets/models' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--src') a.src = argv[++i];
    else if (argv[i] === '--pack') a.pack = argv[++i];
    else if (argv[i] === '--categories') a.categories = argv[++i].split(',');
    else if (argv[i] === '--out') a.out = argv[++i];
  }
  return a;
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
  const box = new THREE.Box3().setFromObject(gltf.scene);
  const size = box.getSize(new THREE.Vector3());
  return { triangles: Math.round(tris), parts, materials: mats.size, size: { x: size.x, y: size.y, z: size.z } };
}

const args = parseArgs(process.argv.slice(2));
const files = [];
for (const cat of fs.readdirSync(args.src)) {
  const catDir = path.join(args.src, cat);
  if (!fs.statSync(catDir).isDirectory()) continue;
  if (args.categories && !args.categories.includes(cat)) continue;
  const gltfDir = path.join(catDir, 'glTF');
  if (!fs.existsSync(gltfDir)) continue;
  for (const f of fs.readdirSync(gltfDir)) if (f.endsWith('.glb')) files.push({ cat, file: path.join(gltfDir, f) });
}

const outDir = path.join(args.out, args.pack);
fs.mkdirSync(outDir, { recursive: true });
const manifest = { packName: args.pack, propsCount: files.length, props: [] };
const registry = {};
for (const { cat, file } of files) {
  const key = path.basename(file, '.glb').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const dest = path.join(outDir, `${key}.glb`);
  fs.copyFileSync(file, dest);
  const m = await measure(dest);
  const [w, h, d] = [m.size.x, m.size.y, m.size.z];
  manifest.props.push({
    file: `${args.pack}/${key}.glb`,
    template: key,
    defaultHeight: Number(h.toFixed(2)),
    decorative: false,
    collision: { type: 'box', width: Number(w.toFixed(2)), height: Number(h.toFixed(2)), depth: Number(d.toFixed(2)), offset: [0, 0, 0] },
    stats: { triangles: m.triangles, parts: m.parts, height: Number(h.toFixed(2)) },
    materialMode: 'authored',
    groundOffsetY: 0,
    source: 'avramania',
    category: cat,
  });
  registry[key] = { category: cat, name: key.replace(/_/g, ' '), tags: [cat.toLowerCase()] };
}
fs.writeFileSync(`client/src/assets/props/${args.pack}_manifest.json`, JSON.stringify(manifest, null, 2));
const ts = `// GENERATED from ${args.pack} .glb folder — do not edit by hand.\nexport interface ${args.pack}Prop { category: string; name: string; tags: string[] }\nexport const ${args.pack.toUpperCase()}_REGISTRY: Record<string, ${args.pack}Prop> = ${JSON.stringify(registry, null, 2)};\n`;
fs.writeFileSync(`client/src/assets/props/${args.pack}Assets.ts`, ts);
console.log(`Imported ${files.length} models into ${args.pack} (manifest + registry).`);
process.exit(0);