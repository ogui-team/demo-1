/**
 * The biome prop pack, held to the contract its own README states.
 *
 * WHY THIS EXISTS
 * ---------------
 * `client/public/assets/models/README.md` documents four things a dropped model
 * must satisfy, and until this file none of them was enforced. Every failure
 * mode below is SILENT -- the world renders a procedural stand-in and looks
 * merely "different", not broken:
 *
 *  1. filename == key. The URL is derived mechanically, so a mismatch requests a
 *     file that is not there.
 *  2. a key that ALSO has a procedural registration keeps the procedural body.
 *     The pack could be perfect and never appear.
 *  3. Draco/Meshopt is not wired into `GLTFLoader`, so a compressed file fails
 *     at load and falls back.
 *  4. models are bottom-anchored (y = 0 is the base), because the sim writes
 *     `position.y` straight from the terrain sampler. A centred origin means
 *     half-buried props.
 *
 * (1) and (2) are cheap. (3) is a header read. (4) needs the node hierarchy
 * walked, because the pack assembles each prop from many transformed parts --
 * raw accessor bounds are in part-local space and say nothing about the world
 * position of the lowest vertex.
 *
 * The measurements here are not re-derived from the manifest's own claims: the
 * manifest says `stats.height` and the test checks that against the geometry it
 * parses itself. A file that lies about its size fails.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { BIOME_MANIFEST, WORLD_PROP_REGISTRY } from '../../../client/src/assets/props';

const MODELS_DIR = path.resolve(import.meta.dirname, '../../../client/public/assets/models');
const KEY_SHAPE = /^[a-z0-9]+(_[a-z0-9]+)*$/;

type Mat4 = number[];

function identity(): Mat4 {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}

function multiply(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16).fill(0);
  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 4; col += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1) sum += a[k * 4 + row] * b[col * 4 + k];
      out[col * 4 + row] = sum;
    }
  }
  return out;
}

interface GltfNode {
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  mesh?: number;
  children?: number[];
}

function matrixFromNode(node: GltfNode): Mat4 {
  if (node.matrix) return node.matrix.slice();
  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = node.scale ?? [1, 1, 1];
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    tx, ty, tz, 1,
  ];
}

function transformPoint(m: Mat4, p: [number, number, number]): [number, number, number] {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}

interface GlbProbe {
  minY: number;
  maxY: number;
  extensionsUsed: string[];
  extensionsRequired: string[];
}

/** Parses a GLB's JSON chunk and measures the world-space Y extent. */
function probeGlb(file: string): GlbProbe {
  const buffer = readFileSync(path.join(MODELS_DIR, file));
  expect(buffer.readUInt32LE(0), `${file}: not a GLB (bad magic)`).toBe(0x46546c67);
  const jsonLength = buffer.readUInt32LE(12);
  const gltf = JSON.parse(buffer.subarray(20, 20 + jsonLength).toString('utf8'));

  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  const walk = (index: number, parent: Mat4): void => {
    const node = gltf.nodes[index] as GltfNode;
    const world = multiply(parent, matrixFromNode(node));
    if (node.mesh !== undefined) {
      for (const primitive of gltf.meshes[node.mesh].primitives ?? []) {
        const accessor = gltf.accessors[primitive.attributes.POSITION];
        if (!accessor?.min || !accessor?.max) continue;
        for (const x of [accessor.min[0], accessor.max[0]]) {
          for (const y of [accessor.min[1], accessor.max[1]]) {
            for (const z of [accessor.min[2], accessor.max[2]]) {
              const world3 = transformPoint(world, [x, y, z]);
              if (world3[1] < minY) minY = world3[1];
              if (world3[1] > maxY) maxY = world3[1];
            }
          }
        }
      }
    }
    for (const child of node.children ?? []) walk(child, world);
  };

  const scene = gltf.scenes?.[gltf.scene ?? 0];
  for (const root of scene?.nodes ?? []) walk(root, identity());

  return {
    minY,
    maxY,
    extensionsUsed: gltf.extensionsUsed ?? [],
    extensionsRequired: gltf.extensionsRequired ?? [],
  };
}

const registryKeys = Object.keys(WORLD_PROP_REGISTRY).sort();
const manifestKeys = BIOME_MANIFEST.props.map((prop) => prop.template).sort();
const diskKeys = readdirSync(MODELS_DIR)
  .filter((name) => name.endsWith('.glb'))
  .map((name) => name.slice(0, -4))
  .sort();

describe('biome prop pack: the three-way key contract', () => {
  it('registry, manifest and disk describe the same 106 keys', () => {
    // Non-vacuity first: a set comparison between three empty arrays passes.
    expect(registryKeys.length).toBeGreaterThan(50);
    expect(registryKeys).toContain('blighted_palm');
    expect(BIOME_MANIFEST.propsCount).toBe(BIOME_MANIFEST.props.length);
    expect(manifestKeys).toEqual(registryKeys);
    expect(diskKeys).toEqual(registryKeys);
  });

  it('every key is shaped like a key and matches its own filename', () => {
    for (const prop of BIOME_MANIFEST.props) {
      expect(prop.template, `${prop.template} is not lower-case snake case`).toMatch(KEY_SHAPE);
      // README: filename must EQUAL the key plus .glb, because the URL is derived.
      expect(prop.file).toBe(`${prop.template}.glb`);
    }
  });

  it('no key is shadowed by a procedural registration', async () => {
    // THE SILENT ONE. Per the models README, a key with a procedural template
    // registered keeps the procedural body and never consults the .glb. The
    // pack would be present, loadable and invisible -- so this asserts against
    // the live registry rather than scanning source text.
    //
    // THE VACUITY TRAP, and this test fell into it on the first attempt: the
    // registry is EMPTY until `registerBuiltinModelAssets()` runs at bootstrap,
    // so a bare `hasAsset(key)` check returned false for all 106 keys and the
    // case passed no matter what. An empty registry cannot shadow anything.
    // Three assertions therefore come first -- that the registry has content
    // and that a known procedural key resolves -- and only then the absence.
    const { registerBuiltinModelAssets } = await import('@engine/assets/models');
    const { hasAsset, listRegisteredAssets } = await import('@engine/gameplay/systems/assets/AssetRegistry');
    registerBuiltinModelAssets();

    expect(listRegisteredAssets().length).toBeGreaterThan(100);
    expect(hasAsset('model_pistol'), 'the registry is not live, so absence proves nothing').toBe(true);

    const shadowed = registryKeys.filter((key) => hasAsset(key));
    expect(shadowed, `procedural registrations shadow these .glb files: ${shadowed.join(', ')}`).toEqual([]);
  });
});

describe('biome prop pack: each file is loadable by this loader', () => {
  it('uses no compression and no extension the GLTFLoader is not wired for', () => {
    const unsupported = new Set<string>();
    const compressed: string[] = [];
    for (const key of diskKeys) {
      const probe = probeGlb(`${key}.glb`);
      const declared = [...probe.extensionsUsed, ...probe.extensionsRequired];
      for (const ext of declared) {
        // GLTFLoader in r0.152 handles these; Draco and Meshopt need decoders
        // this build does not install (README: "Export uncompressed").
        if (ext === 'KHR_draco_mesh_compression' || ext === 'EXT_meshopt_compression') {
          compressed.push(key);
        } else if (!['KHR_materials_emissive_strength', 'KHR_materials_unlit', 'KHR_materials_transmission', 'KHR_texture_transform'].includes(ext)) {
          unsupported.add(`${key}:${ext}`);
        }
      }
    }
    expect(compressed, `compressed files the loader cannot read: ${compressed.join(', ')}`).toEqual([]);
    expect([...unsupported]).toEqual([]);
  });
});

describe('biome prop pack: the origin contract', () => {
  it('every prop reports a ground offset that actually lands it on the ground', () => {
    const wrong: string[] = [];
    for (const prop of BIOME_MANIFEST.props) {
      const probe = probeGlb(prop.file);
      // The correction must place the lowest vertex at y = 0, to within a
      // millimetre of the rounding the manifest stores.
      const landed = probe.minY + prop.groundOffsetY;
      if (Math.abs(landed) > 0.002) wrong.push(`${prop.template}: minY=${probe.minY.toFixed(3)} offset=${prop.groundOffsetY} landed=${landed.toFixed(3)}`);
    }
    expect(wrong, `props whose groundOffsetY does not land them on the ground:\n${wrong.join('\n')}`).toEqual([]);
  });

  it('the manifest height agrees with the geometry, so its other numbers can be trusted', () => {
    const wrong: string[] = [];
    for (const prop of BIOME_MANIFEST.props) {
      const probe = probeGlb(prop.file);
      const height = probe.maxY - probe.minY;
      if (Math.abs(height - prop.stats.height) > 0.05) {
        wrong.push(`${prop.template}: measured ${height.toFixed(2)} vs claimed ${prop.stats.height}`);
      }
    }
    expect(wrong, `props whose stats.height does not match their geometry:\n${wrong.join('\n')}`).toEqual([]);
  });
});
