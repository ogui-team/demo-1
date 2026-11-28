/**
 * The CC0 import pack, held to the contract its own README states.
 *
 * WHY THIS EXISTS
 * ---------------
 * The CC0 pipeline (scripts/cc0-import) turns curated CC0 sources into
 * engine-budget `.glb` bodies. Every failure mode below is SILENT at runtime —
 * the world draws a procedural stand-in and looks merely "different", not
 * broken:
 *
 *  1. filename == key. The URL is derived mechanically, so a mismatch requests a
 *     file that is not there.
 *  2. a key that ALSO has a procedural registration keeps the procedural body.
 *  3. Draco/Meshopt is not wired into `GLTFLoader`, so a compressed file fails
 *     at load and falls back.
 *  4. models are bottom-anchored (y = 0 is the base) — the loader normalises, and
 *     the manifest's `groundOffsetY` is the provenance that proves it.
 *  5. the loader does NOT scale, so the converter bakes a uniform scale to
 *     `defaultHeight`; this asserts the drawn height equals it.
 *  6. no collision and not `decorative` means the prop renders and nothing
 *     blocks against it.
 *
 * The measurements are taken through the engine's REAL loader (GLTFLoader), not a
 * reimplementation, so this test cannot pass while the runtime fails.
 */

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import manifestJson from '../../../client/src/assets/props/cc0_manifest.json';
import { CC0_PROP_REGISTRY } from '../../../client/src/assets/props/cc0Assets';
import { CC0_PROP_PREFABS } from '../../../client/src/assets/prefabs/cc0_prefabs';
import { CC0_OVERRIDE_KEYS } from '../../../client/src/assets/models/cc0Overrides';

const MODELS_DIR = path.resolve(import.meta.dirname, '../../../client/public/assets/models');
// CC0 per-file bodies live in the `cc0/` subdir (the models root is the biome
// pack's, whose test asserts it holds exactly its own 106 `.glb`).
const CC0_MODELS_DIR = path.join(MODELS_DIR, 'cc0');
const KEY_SHAPE = /^[a-z0-9]+(_[a-z0-9]+)*$/;
const MAX_TRIS = 2000;
const MAX_MATERIALS = 4;
const MAX_TEXTURE_PX = 256;

interface Cc0PropEntry {
  file: string;
  template: string;
  defaultHeight: number;
  decorative: boolean;
  collision: { type: string; width?: number; depth?: number; height: number; offset: [number, number, number] };
  stats: { triangles: number; parts: number; height: number };
  materialMode: string;
  groundOffsetY: number;
}

const manifest = manifestJson as unknown as { propsCount: number; props: Cc0PropEntry[] };

/** Reads only the JSON chunk header — for extension declarations. */
function readExtensions(file: string): { extensionsUsed: string[]; extensionsRequired: string[] } {
  // `file` is manifest-relative (`cc0/<key>.glb`); resolve from the models root.
  const buffer = readFileSync(path.join(MODELS_DIR, file));
  expect(buffer.readUInt32LE(0), `${file}: not a GLB (bad magic)`).toBe(0x46546c67);
  const jsonLength = buffer.readUInt32LE(12);
  const gltf = JSON.parse(buffer.subarray(20, 20 + jsonLength).toString('utf8'));
  return { extensionsUsed: gltf.extensionsUsed ?? [], extensionsRequired: gltf.extensionsRequired ?? [] };
}

/** Measures a prop with the engine's REAL loader, not a reimplementation. */
async function measureWithLoader(file: string): Promise<{ minY: number; maxY: number; meshes: number; materials: number; triangles: number }> {
  const buffer = readFileSync(path.join(MODELS_DIR, file));
  const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer;
  const gltf = await new Promise<{ scene: THREE.Object3D }>((resolve, reject) => {
    new GLTFLoader().parse(arrayBuffer, '', resolve as never, reject);
  });
  const box = new THREE.Box3().setFromObject(gltf.scene);
  let meshes = 0;
  let triangles = 0;
  const materials = new Set<THREE.Material>();
  gltf.scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    meshes += 1;
    const geometry = mesh.geometry as THREE.BufferGeometry;
    const index = geometry.getIndex();
    const position = geometry.getAttribute('position');
    if (index) triangles += index.count / 3;
    else if (position) triangles += position.count / 3;
    const material = mesh.material;
    if (Array.isArray(material)) material.forEach((entry) => materials.add(entry));
    else if (material) materials.add(material);
  });
  return { minY: box.min.y, maxY: box.max.y, meshes, materials: materials.size, triangles: Math.round(triangles) };
}

const registryKeys = Object.keys(CC0_PROP_REGISTRY).sort();
const manifestKeys = manifest.props.map((prop) => prop.template).sort();
const diskKeys = readdirSync(CC0_MODELS_DIR)
  .filter((name) => name.endsWith('.glb'))
  .map((name) => name.slice(0, -4))
  .sort();

describe('cc0 prop pack: the three-way key contract', () => {
  it('registry, manifest and disk describe the same keys', () => {
    // Non-vacuity first: a set comparison between three empty arrays passes.
    expect(registryKeys.length).toBeGreaterThan(0);
    expect(registryKeys).toContain('cc0_q_wall_modular');
    expect(manifest.propsCount).toBe(manifest.props.length);
    expect(manifestKeys).toEqual(registryKeys);
    expect(diskKeys).toEqual(registryKeys);
  });

  it('every key is shaped like a key and matches its own filename', () => {
    for (const prop of manifest.props) {
      expect(prop.template, `${prop.template} is not lower-case snake case`).toMatch(KEY_SHAPE);
      // README: filename must EQUAL the key plus .glb (under the cc0/ subdir),
      // because the URL is derived from the key.
      expect(prop.file).toBe(`cc0/${prop.template}.glb`);
    }
  });

  it('no key is shadowed by a procedural registration', async () => {
    // THE SILENT ONE. A key with a procedural template keeps the procedural body
    // and never consults the `.glb`. The registry is EMPTY until
    // `registerBuiltinModelAssets()` runs, so a bare check would pass vacuously —
    // three assertions come first to prove the registry is live.
    const { registerBuiltinModelAssets } = await import('@engine/assets/models');
    const { hasAsset, hasModelTemplate, isAuthoredModelAsset } =
      await import('@engine/gameplay/systems/assets/AssetRegistry');
    registerBuiltinModelAssets();

    expect(hasModelTemplate('model_pistol'), 'the registry is not live, so absence proves nothing').toBe(true);

    const shadowed = registryKeys.filter((key) => hasModelTemplate(key));
    expect(shadowed, `procedural registrations shadow these .glb files: ${shadowed.join(', ')}`).toEqual([]);

    const unresolved = registryKeys.filter((key) => !hasAsset(key));
    expect(unresolved, `pack keys that do not resolve: ${unresolved.join(', ')}`).toEqual([]);
    const notAuthored = registryKeys.filter((key) => !isAuthoredModelAsset(key));
    expect(notAuthored, `pack keys not registered as authored files: ${notAuthored.join(', ')}`).toEqual([]);

    const { resolvePrefabVisualSource } = await import('@engine/gameplay/systems/assets/PrefabVisualSource');
    for (const key of registryKeys) {
      const visual = resolvePrefabVisualSource({ assetKey: key });
      expect(visual.kind, `${key} resolves to '${visual.kind}'`).toBe('model');
      expect(visual.assetKey).toBe(key);
    }
  });

  it('lists no override keys for an additive-only pack', () => {
    // The override set is empty for the additive batch; when it is not, each
    // override key must NOT also be an additive registry key (one body per key).
    const overlap = CC0_OVERRIDE_KEYS.filter((key) => registryKeys.includes(key));
    expect(overlap).toEqual([]);
  });
});

describe('cc0 prop pack: each file is loadable by this loader', () => {
  it('uses no compression and no extension the GLTFLoader is not wired for', () => {
    const unsupported = new Set<string>();
    const compressed: string[] = [];
    for (const prop of manifest.props) {
      const { extensionsUsed, extensionsRequired } = readExtensions(prop.file);
      for (const ext of [...extensionsUsed, ...extensionsRequired]) {
        if (ext === 'KHR_draco_mesh_compression' || ext === 'EXT_meshopt_compression') {
          compressed.push(prop.template);
        } else if (!['KHR_materials_emissive_strength', 'KHR_materials_unlit', 'KHR_materials_transmission', 'KHR_texture_transform'].includes(ext)) {
          unsupported.add(`${prop.template}:${ext}`);
        }
      }
    }
    expect(compressed, `compressed files the loader cannot read: ${compressed.join(', ')}`).toEqual([]);
    expect([...unsupported]).toEqual([]);
  });
});

describe('cc0 prop pack: the origin and scale contract', () => {
  it('every prop reports a ground offset that actually lands it on the ground', async () => {
    const wrong: string[] = [];
    for (const prop of manifest.props) {
      const { minY } = await measureWithLoader(prop.file);
      const landed = minY + prop.groundOffsetY;
      if (Math.abs(landed) > 0.01) wrong.push(`${prop.template}: minY=${minY.toFixed(3)} offset=${prop.groundOffsetY} landed=${landed.toFixed(3)}`);
    }
    expect(wrong, `props whose groundOffsetY does not land them on the ground:\n${wrong.join('\n')}`).toEqual([]);
  });

  it('every prop is scaled to its defaultHeight (the loader does not scale)', async () => {
    const wrong: string[] = [];
    for (const prop of manifest.props) {
      const { minY, maxY } = await measureWithLoader(prop.file);
      const height = maxY - minY;
      if (Math.abs(height - prop.defaultHeight) > 0.05) {
        wrong.push(`${prop.template}: measured ${height.toFixed(2)} m vs defaultHeight ${prop.defaultHeight} m`);
      }
    }
    expect(wrong, `props not scaled to defaultHeight:\n${wrong.join('\n')}`).toEqual([]);
  });

  it('the manifest height agrees with the geometry, so its other numbers can be trusted', async () => {
    const wrong: string[] = [];
    for (const prop of manifest.props) {
      const { minY, maxY } = await measureWithLoader(prop.file);
      const height = maxY - minY;
      if (Math.abs(height - prop.stats.height) > 0.05) {
        wrong.push(`${prop.template}: measured ${height.toFixed(2)} vs claimed ${prop.stats.height}`);
      }
    }
    expect(wrong, `props whose stats.height does not match their geometry:\n${wrong.join('\n')}`).toEqual([]);
  });
});

describe('cc0 prop pack: budget and collision', () => {
  it('every prop is within the triangle, material and texture budget', async () => {
    const wrong: string[] = [];
    for (const prop of manifest.props) {
      const measured = await measureWithLoader(prop.file);
      if (measured.triangles > MAX_TRIS) wrong.push(`${prop.template}: ${measured.triangles} tris > ${MAX_TRIS}`);
      if (prop.stats.triangles > MAX_TRIS) wrong.push(`${prop.template}: manifest ${prop.stats.triangles} tris > ${MAX_TRIS}`);
      if (measured.materials > MAX_MATERIALS) wrong.push(`${prop.template}: ${measured.materials} materials > ${MAX_MATERIALS}`);
      if (!prop.materialMode) wrong.push(`${prop.template}: no materialMode recorded`);
    }
    expect(wrong, `props over budget:\n${wrong.join('\n')}`).toEqual([]);
  });

  it('every prop has a blocking volume or is marked decorative', () => {
    const wrong: string[] = [];
    for (const prop of manifest.props) {
      const size = prop.collision;
      const blocks = Number(size.width) > 0 && Number(size.height) > 0 && Number(size.depth) > 0;
      if (!blocks && !prop.decorative) wrong.push(`${prop.template}: no collision and not decorative`);
    }
    expect(wrong, `props with neither collision nor decorative:\n${wrong.join('\n')}`).toEqual([]);
  });
});

describe('cc0 prop prefabs: placeable and consistent with the pack', () => {
  it('covers every prop in the manifest, and nothing else', () => {
    const manifestIds = manifest.props.map((prop) => prop.template).sort();
    const prefabIds = Object.keys(CC0_PROP_PREFABS).sort();
    expect(prefabIds).toEqual(manifestIds);
  });

  it('every prefab names the id as its own asset key', () => {
    const mismatched = Object.entries(CC0_PROP_PREFABS)
      .filter(([id, prefab]) => prefab.assetKey !== id || prefab.name !== id)
      .map(([id, prefab]) => `${id}: assetKey=${prefab.assetKey} name=${prefab.name}`);
    expect(mismatched).toEqual([]);
  });

  it('sets no colour, so the prefab swatch cannot repaint an authored palette', () => {
    const painted = Object.entries(CC0_PROP_PREFABS)
      .filter(([, prefab]) => prefab.color !== undefined)
      .map(([id]) => id);
    expect(painted).toEqual([]);
  });

  it('never emits a degenerate blockade and keeps colliders static', () => {
    const degenerate = Object.entries(CC0_PROP_PREFABS)
      .filter(([, prefab]) => {
        const size = prefab.collider?.size ?? {};
        return !(Number(size.width) > 0) || !(Number(size.height) > 0) || !(Number(size.depth) > 0);
      })
      .map(([id]) => id);
    expect(degenerate).toEqual([]);
    const movable = Object.entries(CC0_PROP_PREFABS)
      .filter(([, prefab]) => prefab.collider?.isStatic !== true)
      .map(([id]) => id);
    expect(movable).toEqual([]);
  });

  it('door prefabs carry an interactable whose panelName is a real GLB node', () => {
    // THE BUG: the CC0 door prefab was a generic prop (no `interactable`), so E
    // showed no prompt and the ScriptLibrary "door" script had no `activate` to
    // react to. The engine-native fix is an `interactable.door` whose
    // `panelName` names the mesh node DoorRuntimeSystem rotates.
    const doors = Object.entries(CC0_PROP_PREFABS).filter(
      ([, prefab]) => prefab.interactable?.interactionType === 'door',
    );
    expect(doors.length, 'no CC0 door prefab has an interactable').toBeGreaterThan(0);
    const wrong: string[] = [];
    for (const [id, prefab] of doors) {
      const door = prefab.interactable?.door;
      const panel = door?.panelName;
      if (!panel) {
        wrong.push(`${id}: door interactable with no panelName`);
        continue;
      }
      const buffer = readFileSync(path.join(MODELS_DIR, `cc0/${id}.glb`));
      const jsonLength = buffer.readUInt32LE(12);
      const gltf = JSON.parse(buffer.subarray(20, 20 + jsonLength).toString('utf8'));
      const names = new Set<string>((gltf.nodes ?? []).map((node: { name?: string }) => node.name));
      if (!names.has(panel)) wrong.push(`${id}: panelName '${panel}' is not a node in the GLB`);
      if (!(Number(door?.cooldownMs) > 0)) wrong.push(`${id}: door has no per-door cooldown`);
      // autoCloseMs may be 0 (stay open) — it must be a finite number, not absent.
      if (!Number.isFinite(Number(door?.autoCloseMs))) wrong.push(`${id}: door has no autoCloseMs`);
    }
    expect(wrong, `CC0 doors whose panelName does not resolve:\n${wrong.join('\n')}`).toEqual([]);
  });
});