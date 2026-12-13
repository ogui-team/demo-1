/**
 * pack-models.mjs
 *
 * Packs all authored .glb models from client/public/assets/models/
 * into a single client/public/assets/models/all_models.glb.
 *
 * Each source model becomes a top-level node named by its template key
 * (e.g. "blighted_palm"), so GltfModelCache can look it up by name after
 * a single fetch.
 *
 * Usage:
 *   node scripts/pack-models.mjs                       # biome pack only (default)
 *   node scripts/pack-models.mjs --manifest=<path>      # biome + the given manifest(s)
 *
 * `--manifest` is ADDITIVE: the biome manifest is always packed (the runtime
 * loads `all_models.glb` for every authored key, so dropping biome would break
 * the 106 biome props), and each `--manifest` file's props are merged in. Pass
 * the flag more than once, or comma-separate, to merge several packs.
 *
 * The merged pack is meshopt-compressed (EXT_meshopt_compression) before
 * writing — see the compression step at the end of main(). Both runtime
 * loaders wire MeshoptDecoder; do not ship a compressed pack to an unwired
 * loader.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import {
  EXTMeshGPUInstancing,
  EXTMeshoptCompression,
  KHRMaterialsEmissiveStrength,
  KHRMaterialsIOR,
  KHRMaterialsSpecular,
  KHRMaterialsUnlit,
  KHRTextureTransform,
} from '@gltf-transform/extensions';
import { reorder } from '@gltf-transform/functions';
import { MeshoptEncoder } from 'meshoptimizer';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const MODELS_DIR = path.join(REPO_ROOT, 'client', 'public', 'assets', 'models');
const DEFAULT_MANIFEST = path.join(REPO_ROOT, 'client', 'src', 'assets', 'props', 'biome_manifest.json');
const OUTPUT_PATH = path.join(MODELS_DIR, 'all_models.glb');

/** Resolve the manifest list: the default biome pack plus every `--manifest` file. */
function resolveManifests(argv) {
  const extra = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--manifest')) continue;
    const eq = token.indexOf('=');
    if (eq !== -1) {
      extra.push(...token.slice(eq + 1).split(',').map((s) => s.trim()).filter(Boolean));
    } else if (argv[i + 1] && !argv[i + 1].startsWith('--')) {
      extra.push(...argv[i + 1].split(',').map((s) => s.trim()).filter(Boolean));
      i += 1;
    }
  }
  const paths = [DEFAULT_MANIFEST, ...extra].map((p) => path.resolve(p));
  return paths;
}

const GLB_MAGIC = 0x46546C67;
const GLB_VERSION = 2;
const CHUNK_JSON = 0x4E4F534A;
const CHUNK_BIN = 0x004E4942;

function readChunk(view, offset) {
  const chunkLength = view.getUint32(offset, true);
  const chunkType = view.getUint32(offset + 4, true);
  const chunkData = new Uint8Array(view.buffer, offset + 8, chunkLength);
  return { chunkLength, chunkType, chunkData, nextOffset: offset + 8 + chunkLength };
}

function writeGlb(jsonObj, binChunks) {
  const jsonStr = JSON.stringify(jsonObj);
  const jsonBytes = new TextEncoder().encode(jsonStr);
  // GLB pads the JSON chunk with SPACES (0x20), not zeros: JSON.parse treats
  // 0x20 as whitespace but 0x00 as a non-whitespace character, so a zero-padded
  // chunk whose length is not 4-aligned parses as "trailing garbage". The
  // biome-only pack happened to be 4-aligned and never showed this; merging the
  // CC0 pack shifted the JSON off-alignment and exposed it.
  const jsonPadded = new Uint8Array(Math.ceil(jsonBytes.length / 4) * 4);
  jsonPadded.fill(0x20);
  jsonPadded.set(jsonBytes);

  const binBytes = binChunks.length > 0 ? new Uint8Array(binChunks.reduce((a, b) => a + b.length, 0)) : new Uint8Array(0);
  let binOffset = 0;
  for (const chunk of binChunks) {
    binBytes.set(chunk, binOffset);
    binOffset += chunk.length;
  }
  const binPadded = new Uint8Array(Math.ceil(binBytes.length / 4) * 4);
  binPadded.set(binBytes);

  const header = new ArrayBuffer(12);
  const hv = new DataView(header);
  hv.setUint32(0, GLB_MAGIC, true);
  hv.setUint32(4, GLB_VERSION, true);
  hv.setUint32(8, 12 + 8 + jsonPadded.length + 8 + binPadded.length, true);

  const jsonChunk = new ArrayBuffer(8 + jsonPadded.length);
  const jv = new DataView(jsonChunk);
  jv.setUint32(0, jsonPadded.length, true);
  jv.setUint32(4, CHUNK_JSON, true);
  new Uint8Array(jsonChunk, 8).set(jsonPadded);

  const binChunk = new ArrayBuffer(8 + binPadded.length);
  const bv = new DataView(binChunk);
  bv.setUint32(0, binPadded.length, true);
  bv.setUint32(4, CHUNK_BIN, true);
  new Uint8Array(binChunk, 8).set(binPadded);

  const result = new Uint8Array(header.byteLength + jsonChunk.byteLength + binChunk.byteLength);
  result.set(new Uint8Array(header), 0);
  result.set(new Uint8Array(jsonChunk), header.byteLength);
  result.set(new Uint8Array(binChunk), header.byteLength + jsonChunk.byteLength);
  return result;
}

function parseGlb(buffer) {
  const view = new DataView(buffer);
  const magic = view.getUint32(0, true);
  if (magic !== GLB_MAGIC) throw new Error('Not a GLB file');
  const version = view.getUint32(4, true);
  if (version !== 2) throw new Error(`Unsupported GLB version: ${version}`);

  let offset = 12;
  let json = null;
  const binChunks = [];

  while (offset < view.byteLength) {
    const { chunkType, chunkData, nextOffset } = readChunk(view, offset);
    if (chunkType === CHUNK_JSON) {
      json = JSON.parse(new TextDecoder().decode(chunkData));
    } else if (chunkType === CHUNK_BIN) {
      binChunks.push(chunkData.slice());
    }
    offset = nextOffset;
  }

  return { json, binChunks };
}

function remapGltf(gltf, binOffset, nodeName) {
  const json = JSON.parse(JSON.stringify(gltf));

  if (nodeName && json.nodes && json.nodes.length > 0) {
    json.nodes[0].name = nodeName;
  }

  if (json.bufferViews) {
    for (const bv of json.bufferViews) {
      if (bv.buffer !== undefined) {
        bv.buffer = 0;
      }
    }
  }

  if (json.buffers) {
    json.buffers = [{ byteLength: 0 }];
  }

  return json;
}

function offsetMaterialTextures(mat, textureOffset) {
  const pbr = mat.pbrMetallicRoughness;
  if (pbr) {
    if (pbr.baseColorTexture && pbr.baseColorTexture.index !== undefined) pbr.baseColorTexture.index += textureOffset;
    if (pbr.metallicRoughnessTexture && pbr.metallicRoughnessTexture.index !== undefined) pbr.metallicRoughnessTexture.index += textureOffset;
  }
  if (mat.normalTexture && mat.normalTexture.index !== undefined) mat.normalTexture.index += textureOffset;
  if (mat.occlusionTexture && mat.occlusionTexture.index !== undefined) mat.occlusionTexture.index += textureOffset;
  if (mat.emissiveTexture && mat.emissiveTexture.index !== undefined) mat.emissiveTexture.index += textureOffset;
}

async function main() {
  const manifestPaths = resolveManifests(process.argv.slice(2));
  const props = [];
  for (const manifestPath of manifestPaths) {
    if (!fs.existsSync(manifestPath)) {
      console.warn(`  WARN manifest not found, skipping: ${manifestPath}`);
      continue;
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    console.log(`  manifest ${path.basename(manifestPath)}: ${manifest.props.length} props`);
    props.push(...manifest.props);
  }

  console.log(`Packing ${props.length} models into ${OUTPUT_PATH}`);

  const allNodes = [];
  const allMeshes = [];
  const allMaterials = [];
  const allTextures = [];
  const allImages = [];
  const allBuffers = [];
  const allBufferViews = [];
  const allAccessors = [];
  const allSamplers = [];
  const allSkins = [];
  const allAnimations = [];

  let binOffset = 0;
  let meshOffset = 0;
  let materialOffset = 0;
  let textureOffset = 0;
  let imageOffset = 0;
  let accessorOffset = 0;
  let bufferViewOffset = 0;
  let nodeOffset = 0;
  let samplerOffset = 0;
  let skinOffset = 0;

  const sceneNodes = [];

  // glTF REQUIRES every extension a material/mesh uses to be declared in the
  // top-level `extensionsUsed` (and `extensionsRequired`). The merge dropped
  // both, so a KHR_materials_unlit / KHR_materials_emissive_strength material
  // crashed GLTFLoader's material path ("...reading 'getMaterialType'") and the
  // WHOLE packed file failed to parse — every authored key then re-parsed the
  // 3.4 MB file and threw, which is the editor lag.
  const extensionsUsed = new Set();
  const extensionsRequired = new Set();

  for (const prop of props) {
    const { template, file } = prop;
    const filePath = path.join(MODELS_DIR, file);

    if (!fs.existsSync(filePath)) {
      console.warn(`  SKIP ${template}: ${file} not found`);
      continue;
    }

    const buffer = fs.readFileSync(filePath);
    const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
    const { json: srcGltf, binChunks: srcBins } = parseGlb(arrayBuffer);

    const srcBin = srcBins.length > 0 ? Buffer.concat(srcBins.map(b => Buffer.from(b))) : Buffer.alloc(0);
    const srcBinOffset = binOffset;
    allBuffers.push(Buffer.from(srcBin));
    binOffset += srcBin.length;

    const remapped = remapGltf(srcGltf, srcBinOffset, null);

    for (const e of remapped.extensionsUsed ?? []) extensionsUsed.add(e);
    for (const e of remapped.extensionsRequired ?? []) extensionsRequired.add(e);

    // Merge meshes (offset accessor indices)
    if (remapped.meshes) {
      for (const mesh of remapped.meshes) {
        const m = JSON.parse(JSON.stringify(mesh));
        if (Array.isArray(m.primitives)) {
          for (const prim of m.primitives) {
            if (prim.attributes && typeof prim.attributes === 'object') {
              for (const k of Object.keys(prim.attributes)) {
                if (typeof prim.attributes[k] === 'number') prim.attributes[k] += accessorOffset;
              }
            }
            if (typeof prim.indices === 'number') prim.indices += accessorOffset;
            // The material index lives on the PRIMITIVE, not the node. Without
            // this offset every model after the first keeps its per-file indices
            // (0..n) and resolves against the FIRST model's materials — wrong
            // colours, and out-of-range indices render as three.js's default
            // white material. This is the "some models have white parts" bug.
            if (typeof prim.material === 'number') prim.material += materialOffset;
            if (Array.isArray(prim.targets)) {
              for (const t of prim.targets) {
                if (t && typeof t === 'object') {
                  for (const k of Object.keys(t)) {
                    if (typeof t[k] === 'number') t[k] += accessorOffset;
                  }
                }
              }
            }
          }
        }
        allMeshes.push(m);
      }
    }

    // Merge materials (offset texture indices)
    if (remapped.materials) {
      for (const mat of remapped.materials) {
        const m = JSON.parse(JSON.stringify(mat));
        offsetMaterialTextures(m, textureOffset);
        allMaterials.push(m);
      }
    }

    // Merge textures (offset image/sampler indices)
    if (remapped.textures) {
      for (const tex of remapped.textures) {
        const t = JSON.parse(JSON.stringify(tex));
        if (t.source !== undefined) t.source += imageOffset;
        if (t.sampler !== undefined) t.sampler += samplerOffset;
        allTextures.push(t);
      }
    }

    // Merge images (offset bufferView indices)
    if (remapped.images) {
      for (const img of remapped.images) {
        const i = JSON.parse(JSON.stringify(img));
        if (i.bufferView !== undefined) i.bufferView += bufferViewOffset;
        allImages.push(i);
      }
    }

    // Merge accessors (offset bufferView indices)
    if (remapped.accessors) {
      for (const acc of remapped.accessors) {
        const a = JSON.parse(JSON.stringify(acc));
        if (a.bufferView !== undefined) a.bufferView += bufferViewOffset;
        allAccessors.push(a);
      }
    }

    // Merge buffer views (offset byteOffset)
    if (remapped.bufferViews) {
      for (const bv of remapped.bufferViews) {
        const b = JSON.parse(JSON.stringify(bv));
        b.buffer = 0;
        if (b.byteOffset !== undefined) b.byteOffset += srcBinOffset;
        allBufferViews.push(b);
      }
    }

    // Merge samplers (texture samplers)
    if (remapped.samplers) {
      for (const s of remapped.samplers) {
        allSamplers.push(JSON.parse(JSON.stringify(s)));
      }
    }

    // Merge skins (offset node/accessor indices)
    if (remapped.skins) {
      for (const skin of remapped.skins) {
        const s = JSON.parse(JSON.stringify(skin));
        if (s.inverseBindMatrices !== undefined) s.inverseBindMatrices += accessorOffset;
        if (Array.isArray(s.joints)) s.joints = s.joints.map(j => j + nodeOffset);
        if (s.skeleton !== undefined) s.skeleton += nodeOffset;
        allSkins.push(s);
      }
    }

    // Merge animations (offset accessor/node indices)
    if (remapped.animations) {
      for (const anim of remapped.animations) {
        const a = JSON.parse(JSON.stringify(anim));
        if (Array.isArray(a.samplers)) {
          for (const s of a.samplers) {
            if (s.input !== undefined) s.input += accessorOffset;
            if (s.output !== undefined) s.output += accessorOffset;
          }
        }
        if (Array.isArray(a.channels)) {
          for (const ch of a.channels) {
            if (ch.target && ch.target.node !== undefined) ch.target.node += nodeOffset;
          }
        }
        allAnimations.push(a);
      }
    }

    // Merge nodes (offset indices), then wrap ALL source scene roots under one
    // node named `template`. A multi-root source (a group + a mesh as separate
    // roots — e.g. an empty parent beside its mesh) would otherwise lose every
    // root but the first, so its mesh vanished from the packed file.
    const modelNodeStart = nodeOffset;
    if (remapped.nodes) {
      remapped.nodes.forEach((node) => {
        const newNode = JSON.parse(JSON.stringify(node));
        if (Array.isArray(newNode.children)) newNode.children = newNode.children.map(c => c + nodeOffset);
        if (newNode.mesh !== undefined) newNode.mesh += meshOffset;
        if (newNode.material !== undefined) newNode.material += materialOffset;
        if (newNode.skin !== undefined) newNode.skin += skinOffset;
        allNodes.push(newNode);
      });
      const srcRoots = remapped.scenes?.[remapped.scene ?? 0]?.nodes ?? [0];
      const wrapperIdx = allNodes.length;
      allNodes.push({ name: template, children: srcRoots.map((r) => modelNodeStart + r) });
      sceneNodes.push(wrapperIdx);
    }

    // Update offsets
    nodeOffset += remapped.nodes ? remapped.nodes.length + 1 : 0; // +1 for the wrapper node
    meshOffset += remapped.meshes ? remapped.meshes.length : 0;
    materialOffset += remapped.materials ? remapped.materials.length : 0;
    textureOffset += remapped.textures ? remapped.textures.length : 0;
    imageOffset += remapped.images ? remapped.images.length : 0;
    accessorOffset += remapped.accessors ? remapped.accessors.length : 0;
    bufferViewOffset += remapped.bufferViews ? remapped.bufferViews.length : 0;
    samplerOffset += remapped.samplers ? remapped.samplers.length : 0;
    skinOffset += remapped.skins ? remapped.skins.length : 0;

    console.log(`  OK ${template} -> ${file}`);
  }

  const combinedGltf = {
    asset: {
      version: '2.0',
      generator: 'pack-models.mjs',
    },
    // Union of every source model's extension declarations. Without this the
    // file uses KHR_materials_* with no declaration and GLTFLoader throws.
    extensionsUsed: [...extensionsUsed],
    extensionsRequired: [...extensionsRequired],
    scene: 0,
    scenes: [
      {
        name: 'All Models',
        nodes: sceneNodes,
      },
    ],
    nodes: allNodes,
    meshes: allMeshes,
    materials: allMaterials,
    textures: allTextures,
    images: allImages,
    accessors: allAccessors,
    bufferViews: allBufferViews,
    buffers: [
      {
        byteLength: binOffset,
      },
    ],
    samplers: allSamplers,
    skins: allSkins,
    animations: allAnimations,
  };

  const combinedBin = Buffer.concat(allBuffers.map(b => Buffer.from(b)));
  combinedGltf.buffers[0].byteLength = combinedBin.length;

  const uncompressedBytes = writeGlb(combinedGltf, [combinedBin]);

  // Meshopt-compress the merged pack LOSSLESSLY. The concat merge above is
  // byte-naive by design (index offsets only); compression needs a
  // Document-aware pass, so it runs here on the merged GLB via
  // gltf-transform: reorder (lossless vertex/index permutation) +
  // EXT_meshopt_compression directly. Deliberately NOT the meshopt()
  // wrapper: it quantizes positions (14-bit — models are authored at final
  // size, and feet-grounding is measured from exact minY) and its cleanup
  // dedups materials 625 -> 111, breaking the per-model material-index
  // invariant PackModels.roundtrip.test.ts pins. Measured on the full pack
  // (legacy-core audit M4): 35.0 MB -> 20.7 MB bit-exact, counts preserved
  // (materials 625, skins 11, nodes 2786), smaller than the quantized
  // wrapper's 26.5 MB.
  //
  // Both runtime loaders wire MeshoptDecoder (GltfModelCache.getLoader,
  // AssetLoader.getGLTFLoader) — a compressed pack reaching an unwired
  // loader fails parse loudly, which is why the two wirings landed in the
  // same change.
  await MeshoptEncoder.ready;
  // Register every extension the sources declare, or NodeIO drops them on
  // write ("Missing optional extension ... will not be written") — dropping
  // KHR_materials_* is the exact bug the extensionsUsed union above exists
  // to prevent at the GLTFLoader material path.
  const io = new NodeIO()
    .registerExtensions([
      EXTMeshGPUInstancing,
      EXTMeshoptCompression,
      KHRMaterialsEmissiveStrength,
      KHRMaterialsIOR,
      KHRMaterialsSpecular,
      KHRMaterialsUnlit,
      KHRTextureTransform,
    ])
    .registerDependencies({ 'meshopt.encoder': MeshoptEncoder });
  const doc = await io.readBinary(new Uint8Array(uncompressedBytes));
  await doc.transform(reorder({ encoder: MeshoptEncoder }));
  doc.createExtension(EXTMeshoptCompression).setRequired(true);
  const glbBytes = Buffer.from(await io.writeBinary(doc));
  fs.writeFileSync(OUTPUT_PATH, glbBytes);

  const mb = (glbBytes.length / (1024 * 1024)).toFixed(2);
  const rawMb = (uncompressedBytes.length / (1024 * 1024)).toFixed(2);
  console.log(`\nPacked ${allNodes.length} nodes into ${OUTPUT_PATH} (${mb} MB, meshopt-compressed from ${rawMb} MB)`);
  console.log(`Scene roots: ${sceneNodes.length}`);
  console.log(`Individual files: ${props.length}`);
  console.log(`Packed file: 1`);
}

main().catch((err) => {
  console.error('Pack failed:', err);
  process.exit(1);
});
