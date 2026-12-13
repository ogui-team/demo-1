// @ts-nocheck — import/convert script; plain JS kept as .mts so bundler
// resolution pairs it from extensionless imports. Types are intentionally
// unchecked here; the rigged path is verified by test/scripts/cc0-import.
/**
 * convert.mjs — raw CC0 download -> one engine-budget `.glb`.
 *
 * THE CONTRACT THE LOADER IMPOSES (client/public/assets/models/README.md), and
 * where each is satisfied:
 *
 *   filename == key == node[0].name   -> the caller names the output `<key>.glb`
 *                                        and the packer renames node[0] to the key.
 *   uncompressed (no Draco/Meshopt)   -> we never enable --compress here;
 *                                        compression is applied at pack time
 *                                        (scripts/pack-models.mjs). Both loaders
 *                                        wire MeshoptDecoder (GltfModelCache,
 *                                        AssetLoader); Draco/KTX2 stay unwired.
 *   origin at the feet (y = 0 base)   -> NOT done here. `GltfModelCache.normalizeToFeet`
 *                                        owns the shift; we only MEASURE minY and
 *                                        record it as `groundOffsetY` provenance.
 *   scale                             -> the loader does NOT scale, so we BAKE a
 *                                        uniform scale to `defaultHeight` into the
 *                                        root nodes and record `scaleFactor`.
 *
 * BUDGET: <= maxTris (default 2000) triangles LOD0, 1..3 materials, <=256px
 * textures. A model that cannot meet the budget after decimation is SKIPPED with
 * the reason LOGGED — never a silent `catch {}` (AGENTS.md §3, black-hole shape).
 *
 * MATERIAL FIT: authored GLBs keep their own baseColor (so a photoreal PBR
 * palette does not get stamped with one swatch), but normal/rough/metal/occlusion
 * maps are stripped for bulk and every sampler is forced to NEAREST (PS1 look).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { Document, NodeIO, getBounds } from '@gltf-transform/core';
import { weld, simplify, prune, dedup } from '@gltf-transform/functions';
import { MeshoptSimplifier } from 'meshoptimizer';
import AdmZip from 'adm-zip';

const NEAREST = 9728; // gl.NEAREST, for both min and mag filters.

/** Parse args of the form `--key=value` / `--key value` into an object. */
export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const eq = token.indexOf('=');
    if (eq !== -1) {
      out[token.slice(2, eq)] = token.slice(eq + 1);
    } else {
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        out[token.slice(2)] = next;
        i += 1;
      } else {
        out[token.slice(2)] = true;
      }
    }
  }
  return out;
}

/**
 * Extract the first GLB from a downloaded blob.
 *
 * A `.glb` is returned as-is; a `.zip` is unpacked and the first `.glb` inside
 * is used. If a ZIP holds no GLB, that is an OBSERVABLE failure naming the
 * container — Quaternius FBX/OBJ packs land here and must say "needs Blender".
 */
function extractGlb(buffer, filename) {
  if (filename.toLowerCase().endsWith('.zip')) {
    const zip = new AdmZip(buffer);
    const entry = zip.getEntries().find((e) => e.entryName.toLowerCase().endsWith('.glb'));
    if (!entry) {
      const names = zip.getEntries().map((e) => e.entryName).slice(0, 8).join(', ');
      throw new Error(`convert: ${filename} is a ZIP with no .glb inside (found: ${names || 'nothing'}); needs Blender.`);
    }
    return { buffer: entry.getData(), name: entry.entryName };
  }
  return { buffer, name: filename };
}

/** Count triangles/vertices/parts and material count of a document. */
function measureDocument(doc) {
  const root = doc.getRoot();
  let triangles = 0;
  let vertices = 0;
  let parts = 0;
  for (const mesh of root.listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      parts += 1;
      const pos = prim.getAttribute('POSITION');
      if (pos) vertices += pos.getCount();
      const indices = prim.getIndices();
      if (indices) triangles += indices.getCount() / 3;
      else if (pos) triangles += pos.getCount() / 3;
    }
  }
  return { triangles: Math.round(triangles), vertices, parts, materials: root.listMaterials().length };
}

/** Strip PBR maps and force NEAREST samplers, keeping each material's baseColor. */
function fitMaterials(doc) {
  for (const mat of doc.getRoot().listMaterials()) {
    mat.setMetallicFactor(0);
    mat.setRoughnessFactor(1);
    mat.setNormalTexture(null);
    mat.setMetallicRoughnessTexture(null);
    mat.setOcclusionTexture(null);
    mat.setEmissiveTexture(null);
    const base = mat.getBaseColorTextureInfo();
    if (base) {
      base.setMagFilter(NEAREST);
      base.setMinFilter(NEAREST);
    }
  }
}

/** Best-effort texture downscale to <= maxSize; logs (never swallows) on skip. */
async function resizeTextures(doc, maxSize, log) {
  let resized = 0;
  for (const tex of doc.getRoot().listTextures()) {
    const image = tex.getImage();
    if (!image) continue;
    const { width, height } = imageSize(image);
    if (width <= maxSize && height <= maxSize) continue;
    try {
      const { textureCompress } = await import('@gltf-transform/functions');
      const sharp = (await import('sharp')).default;
      void sharp;
      await textureCompress({ encoder: sharp, targetFormat: 'png', resize: [maxSize, maxSize] })(doc);
      resized += 1;
    } catch (error) {
      log(`  WARN ${tex.getName() || 'texture'} ${width}x${height} > ${maxSize}px not resized: ${error.message}`);
    }
  }
  return resized;
}

/** Read PNG/JPEG dimensions from the image bytes (no dependency). */
function imageSize(bytes) {
  if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50) {
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  }
  // JPEG: scan for the SOF marker.
  let i = 2;
  while (i < bytes.length - 9) {
    if (bytes[i] !== 0xff) { i += 1; continue; }
    const marker = bytes[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) };
    }
    i += 2 + bytes.readUInt16BE(i + 2);
  }
  return { width: 0, height: 0 };
}

/**
 * Convert one downloaded asset into an engine-budget `.glb` on disk.
 *
 * @param {object} opts
 * @param {Buffer} opts.inputBuffer   raw downloaded bytes (glb or zip)
 * @param {string} opts.filename      original filename (for container detection)
 * @param {string} opts.key           output key; also node[0].name after packing
 * @param {number} opts.defaultHeight metres the tallest point should reach
 * @param {number} opts.maxTris       triangle ceiling for LOD0
 * @param {boolean} [opts.rigged]     rigged/animated mode: preserve skeletal
 *                                    armatures and AnimationClips instead of
 *                                    decimating to the prop budget; skips
 *                                    decimation so skin binds are not damaged,
 *                                    and requires output animations > 0.
 * @param {string} opts.outPath       where to write `<key>.glb`
 * @param {(msg: string) => void} [opts.log]
 * @returns {Promise<object>} stats + provenance for the manifest
 */
export async function convertModel({ inputBuffer, filename, key, defaultHeight, maxTris, rigged = false, outPath, log = console.log }) {
  await MeshoptSimplifier.ready;

  const { buffer, name } = extractGlb(inputBuffer, filename);
  const io = new NodeIO();
  const doc = await io.readBinary(buffer);
  fitMaterials(doc);
  await resizeTextures(doc, 256, log);

  // Weld first so any simplify has shared vertices to collapse.
  await doc.transform(weld());

  let measured = measureDocument(doc);
  if (measured.triangles > maxTris && !rigged) {
    // Props may be decimated; rigged models may NOT — simplify changes vertex
    // counts and would corrupt skin binds (JOINTS/WEIGHTS are per-vertex
    // attributes), silently destroying the rig.
    const ratio = Math.max(0.05, (maxTris / measured.triangles) * 0.9);
    await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio, error: 0.001 }));
    await doc.transform(prune(), dedup());
    measured = measureDocument(doc);
  }

  if (measured.triangles > maxTris) {
    // Observable skip: over budget and decimation could not bring it under.
    const reason = `${key}: ${measured.triangles} tris > maxTris ${maxTris} after simplify (from ${filename})`;
    log(`  SKIP ${reason}`);
    return { skipped: true, reason, stats: measured };
  }

  // Bake a uniform scale to defaultHeight into every root node (preserves node[0]).
  const before = getBounds(doc.getRoot().listScenes()[0] ?? doc.getRoot().listNodes()[0]);
  const rawHeight = before.max[1] - before.min[1];
  if (!(rawHeight > 0) || !Number.isFinite(rawHeight)) {
    const reason = `${key}: degenerate height ${rawHeight} from ${filename}`;
    log(`  SKIP ${reason}`);
    return { skipped: true, reason, stats: measured };
  }
  const scaleFactor = defaultHeight / rawHeight;
  for (const rootNode of doc.getRoot().listScenes()[0]?.listChildren() ?? []) {
    const s = rootNode.getScale();
    rootNode.setScale([s[0] * scaleFactor, s[1] * scaleFactor, s[2] * scaleFactor]);
  }

  const after = getBounds(doc.getRoot().listScenes()[0] ?? doc.getRoot().listNodes()[0]);
  const height = after.max[1] - after.min[1];
  const minY = after.min[1];

  // Rigged-mode verification: a rigged import without skins or clips is a
  // static prop wearing an armature — observable failure, not a silent skip.
  const root = doc.getRoot();
  const skins = root.listSkins?.() ?? [];
  const animations = root.listAnimations?.() ?? [];
  const animationNames = animations.map((a) => a.getName?.() ?? `clip_${animations.indexOf(a)}`).filter(Boolean);
  if (rigged) {
    if (skins.length === 0) {
      const reason = `${key}: rigged import has 0 skins — not an armature`;
      log(`  SKIP ${reason}`);
      return { skipped: true, reason, stats: measured };
    }
    if (animationNames.length === 0) {
      const reason = `${key}: rigged import has 0 AnimationClips — static mesh`;
      log(`  SKIP ${reason}`);
      return { skipped: true, reason, stats: measured };
    }
  }

  // filename == key == node[0].name: name the first root node after the key so
  // the per-file body honours the contract on its own, not only after packing.
  const roots = doc.getRoot().listScenes()[0]?.listChildren() ?? [];
  if (roots[0]) roots[0].setName(key);

  const glb = await io.writeBinary(doc);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, Buffer.from(glb));

  const contentHash = crypto.createHash('sha256').update(Buffer.from(glb)).digest('hex');
  const { width, depth } = { width: after.max[0] - after.min[0], depth: after.max[2] - after.min[2] };
  const footprintRadius = Math.max(width, depth) / 2;

  log(`  OK ${key} -> ${path.basename(outPath)} (${measured.triangles} tris, ${measured.materials} mat, ${height.toFixed(2)} m, scale ${scaleFactor.toFixed(3)}${rigged ? `, ${skins.length} skin(s), ${animationNames.length} clip(s)` : ''})`);

  return {
    skipped: false,
    key,
    file: `${key}.glb`,
    source: null,
    stats: { ...measured, height: Number(height.toFixed(4)), footprintRadius: Number(footprintRadius.toFixed(4)) },
    scaleFactor: Number(scaleFactor.toFixed(6)),
    defaultHeight,
    groundOffsetY: Number((-minY).toFixed(4)),
    measured: { minY: Number(minY.toFixed(4)), maxY: Number(after.max[1].toFixed(4)), height: Number(height.toFixed(4)) },
    collision: { width: Number(width.toFixed(4)), height: Number(height.toFixed(4)), depth: Number(depth.toFixed(4)) },
    contentHash,
    materialMode: 'authored',
    rigged,
    skins: skins.length,
    animations: animationNames,
    animationCount: animationNames.length,
  };
}