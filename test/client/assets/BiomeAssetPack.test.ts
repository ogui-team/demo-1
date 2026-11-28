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
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { BIOME_MANIFEST, WORLD_PROP_REGISTRY } from '../../../client/src/assets/props';

const MODELS_DIR = path.resolve(import.meta.dirname, '../../../client/public/assets/models');
const KEY_SHAPE = /^[a-z0-9]+(_[a-z0-9]+)*$/;

interface GlbProbe {
  minY: number;
  maxY: number;
  extensionsUsed: string[];
  extensionsRequired: string[];
}

/** Reads only the JSON chunk header — for extension declarations. */
function readExtensions(file: string): { extensionsUsed: string[]; extensionsRequired: string[] } {
  const buffer = readFileSync(path.join(MODELS_DIR, file));
  expect(buffer.readUInt32LE(0), `${file}: not a GLB (bad magic)`).toBe(0x46546c67);
  const jsonLength = buffer.readUInt32LE(12);
  const gltf = JSON.parse(buffer.subarray(20, 20 + jsonLength).toString('utf8'));
  return { extensionsUsed: gltf.extensionsUsed ?? [], extensionsRequired: gltf.extensionsRequired ?? [] };
}

/**
 * Measures a prop with the engine's REAL loader, not a reimplementation.
 *
 * The first version of this file walked the glTF node hierarchy by hand to
 * compute world-space bounds. It got the right answer, but it was a second
 * implementation of something `GLTFLoader` already does, and a second
 * implementation can disagree with the first without either being obviously
 * wrong — the doctrine's "two builders of one mapping". Measuring through the
 * same loader the game uses means this test cannot pass while the runtime
 * fails.
 */
async function measureWithLoader(file: string): Promise<{ minY: number; maxY: number; meshes: number; materials: number }> {
  const buffer = readFileSync(path.join(MODELS_DIR, file));
  const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
  const gltf = await new Promise<{ scene: THREE.Object3D }>((resolve, reject) => {
    new GLTFLoader().parse(arrayBuffer, '', resolve as never, reject);
  });
  const box = new THREE.Box3().setFromObject(gltf.scene);
  let meshes = 0;
  const materials = new Set<THREE.Material>();
  gltf.scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    meshes += 1;
    const material = mesh.material;
    if (Array.isArray(material)) material.forEach((entry) => materials.add(entry));
    else if (material) materials.add(material);
  });
  return { minY: box.min.y, maxY: box.max.y, meshes, materials: materials.size };
}

const registryKeys = Object.keys(WORLD_PROP_REGISTRY).sort();
const manifestKeys = BIOME_MANIFEST.props.map((prop) => prop.template).sort();
const diskKeys = readdirSync(MODELS_DIR)
  // `all_models.glb` is the PACKED artifact (every authored key merged into one
  // file), not a prop body — it is not in the registry and must not be counted.
  .filter((name) => name.endsWith('.glb') && name !== 'all_models.glb')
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
    // registered keeps the procedural body and never consults the `.glb`. The
    // pack would be present, loadable and invisible -- so this asserts against
    // the live registry rather than scanning source text.
    //
    // THE VACUITY TRAP, and this test fell into it on the first attempt: the
    // registry is EMPTY until `registerBuiltinModelAssets()` runs at bootstrap,
    // so a bare check returned false for all 106 keys and the case passed no
    // matter what. An empty registry cannot shadow anything. Three assertions
    // therefore come first -- that the registry has content and that a known
    // procedural key resolves -- and only then the absence.
    //
    // AND THE SECOND TRAP, which this test sat in for longer: it asked
    // `hasAsset(key)`, which is "something will draw this", not "a builder will
    // win over the file". Once the pack's keys were registered as authored files
    // that predicate became TRUE for all 106 -- correctly -- and the case failed
    // while nothing had been shadowed. The question it means to ask is whether a
    // TEMPLATE exists, so it now asks `hasModelTemplate`.
    const { registerBuiltinModelAssets } = await import('@engine/assets/models');
    const { hasAsset, hasModelTemplate, isAuthoredModelAsset, listRegisteredAssets } =
      await import('@engine/gameplay/systems/assets/AssetRegistry');
    registerBuiltinModelAssets();

    expect(listRegisteredAssets().length).toBeGreaterThan(100);
    expect(hasModelTemplate('model_pistol'), 'the registry is not live, so absence proves nothing').toBe(true);

    const shadowed = registryKeys.filter((key) => hasModelTemplate(key));
    expect(shadowed, `procedural registrations shadow these .glb files: ${shadowed.join(', ')}`).toEqual([]);

    // The other half: every pack key must actually RESOLVE now. Without this,
    // `resolvePrefabVisualSource` cannot see the body it is asked about and
    // falls back to a primitive -- which is the state the pack shipped in.
    const unresolved = registryKeys.filter((key) => !hasAsset(key));
    expect(unresolved, `pack keys that do not resolve: ${unresolved.join(', ')}`).toEqual([]);
    const notAuthored = registryKeys.filter((key) => !isAuthoredModelAsset(key));
    expect(notAuthored, `pack keys not registered as authored files: ${notAuthored.join(', ')}`).toEqual([]);

    // ... and the rule that consumes it must agree. A key that resolves to
    // 'primitive' here is a prop the frontier pack draws nothing for.
    const { resolvePrefabVisualSource } = await import('@engine/gameplay/systems/assets/PrefabVisualSource');
    for (const key of registryKeys) {
      const visual = resolvePrefabVisualSource({ assetKey: key });
      expect(visual.kind, `${key} resolves to '${visual.kind}'`).toBe('model');
      expect(visual.assetKey).toBe(key);
    }
  });
});

describe('biome prop pack: each file is loadable by this loader', () => {
  it('uses no compression and no extension the GLTFLoader is not wired for', () => {
    const unsupported = new Set<string>();
    const compressed: string[] = [];
    for (const key of diskKeys) {
      const { extensionsUsed, extensionsRequired } = readExtensions(`${key}.glb`);
      const declared = [...extensionsUsed, ...extensionsRequired];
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
  it('every prop reports a ground offset that actually lands it on the ground', async () => {
    const wrong: string[] = [];
    for (const prop of BIOME_MANIFEST.props) {
      const { minY } = await measureWithLoader(prop.file);
      // The correction must place the lowest vertex at y = 0, to within a
      // millimetre of the rounding the manifest stores.
      const landed = minY + prop.groundOffsetY;
      if (Math.abs(landed) > 0.002) wrong.push(`${prop.template}: minY=${minY.toFixed(3)} offset=${prop.groundOffsetY} landed=${landed.toFixed(3)}`);
    }
    expect(wrong, `props whose groundOffsetY does not land them on the ground:\n${wrong.join('\n')}`).toEqual([]);
  });

  it('the manifest height agrees with the geometry, so its other numbers can be trusted', async () => {
    const wrong: string[] = [];
    for (const prop of BIOME_MANIFEST.props) {
      const { minY, maxY } = await measureWithLoader(prop.file);
      const height = maxY - minY;
      if (Math.abs(height - prop.stats.height) > 0.05) {
        wrong.push(`${prop.template}: measured ${height.toFixed(2)} vs claimed ${prop.stats.height}`);
      }
    }
    expect(wrong, `props whose stats.height does not match their geometry:\n${wrong.join('\n')}`).toEqual([]);
  });
});
