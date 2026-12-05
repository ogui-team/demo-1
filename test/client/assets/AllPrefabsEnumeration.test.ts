import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { BUILTIN_PREFABS, TEMPLE_PREFABS, TROPICAL_HORROR_PREFABS } from '@engine/assets/prefabs';
import { PrefabSystem } from '@engine/2-systems/gameplay/systems/spawning/PrefabSystem';
import * as AssetRegistry from '@engine/2-systems/gameplay/systems/assets/AssetRegistry';
import { registerBuiltinModelAssets } from '@engine/assets/models';

const MODELS_DIR = path.resolve(import.meta.dirname, '../../../client/public/assets/models');

/**
 * Does this `assetKey` resolve to a body at spawn time?
 *
 * TWO LAYERS, and this guard has to know both or it reports a false "spawns
 * nothing" for every authored drop-in:
 *
 *  1. `AssetRegistry` — a registered procedural template, or a GLTF registered
 *     at runtime by the animation suite.
 *  2. The drop-in `.glb` cache — `EntityRenderer`'s `custom` branch calls
 *     `createBestAvailableInstance`, which prefers
 *     `public/assets/models/<key>.glb` over any procedural fallback. That is the
 *     documented way an author replaces a body (README: filename == key), and
 *     it is how the 106-prop biome pack arrives.
 *
 * Checking only layer 1 was correct while every model in the repo was
 * procedural. The assertion's INTENT was never "the registry knows this key", it
 * was "this prefab does not point at nothing" — and a file on disk is not
 * nothing. `BiomeAssetPack.test.ts` separately proves all 106 files parse
 * through the real `GLTFLoader`, so this layer is not taken on trust.
 */
function resolvesToRealBody(assetKey: string): boolean {
  if (AssetRegistry.hasAsset(assetKey)) return true;
  return existsSync(path.join(MODELS_DIR, `${assetKey}.glb`));
}

/**
 * Prefab registry enumeration.
 *
 * Answers the question "are all the other prefabs also registered in the
 * editor?" by walking EVERY entry in `BUILTIN_PREFABS` and checking, for each
 * one:
 *
 *   1. It registers into PrefabSystem without throwing (registerBuiltinPrefabs).
 *   2. It appears in getSpawnCatalog() (not hidden by
 *      shouldHideFromEditorSpawnLibrary).
 *   3. If it carries an assetKey, that model template is registered in
 *      AssetRegistry (so spawning it builds real geometry).
 *   4. entityType and tags are present.
 *
 * Any failure here is a prefab that exists as data but is unreachable or
 * broken in the editor — exactly the kind of "it's there but it doesn't
 * work" bug that costs playtest time.
 */
describe('All builtin prefabs register into the editor spawn library', () => {
  let prefabSystem: PrefabSystem;
  const failures: string[] = [];

  beforeEach(() => {
    // Register ALL model templates so assetKey resolution works for real.
    registerBuiltinModelAssets();

    const scene = new THREE.Scene();
    prefabSystem = new PrefabSystem({
      scene,
      entityManager: {
        onEntityDestroyed: vi.fn(() => undefined),
        getEntity: vi.fn(() => undefined),
        getEntities: vi.fn(() => []),
        destroyEntity: vi.fn(() => true),
      },
      stateManager: { set: vi.fn() },
      objectFactory: {
        savePrefab: vi.fn(),
        spawn: vi.fn(() => 'obj1'),
        get: vi.fn(() => ({ id: 'obj1', entityId: 'ent1', children: [] })),
        update: vi.fn(),
        remove: vi.fn(),
        attachClient: vi.fn(),
      },
      enableLogging: false,
    });

    // Real registration path — every builtin prefab must survive it.
    prefabSystem.registerBuiltinPrefabs();
    failures.length = 0;
  });

  it('registers every builtin prefab without throwing', () => {
    // registerBuiltinPrefabs was already called in beforeEach; if any threw,
    // the beforeEach itself would fail. Assert we can look each one up.
    const ids = Object.keys(BUILTIN_PREFABS);
    expect(ids.length).toBeGreaterThan(50);
    for (const id of ids) {
      const prefab = prefabSystem.getPrefab(id);
      expect(prefab, `${id} missing after registration`).toBeDefined();
    }
  });

  it('makes every registered prefab reachable in the spawn catalog', () => {
    const catalog = prefabSystem.getSpawnCatalog();
    const catalogIds = new Set(catalog.map((e) => e.id));
    const ids = Object.keys(BUILTIN_PREFABS);

    for (const id of ids) {
      if (!catalogIds.has(id)) {
        failures.push(`${id}: NOT in spawn catalog (hidden by shouldHideFromEditorSpawnLibrary or missing from catalog)`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('resolves every assetKey to a registered model template or a drop-in .glb', () => {
    const ids = Object.keys(BUILTIN_PREFABS);
    for (const id of ids) {
      const prefab = prefabSystem.getPrefab(id);
      if (!prefab?.assetKey) continue;
      if (!resolvesToRealBody(prefab.assetKey)) {
        failures.push(`${id}: assetKey "${prefab.assetKey}" resolves to nothing (not registered, and no /assets/models/${prefab.assetKey}.glb)`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('gives every prefab a valid entityType and tags', () => {
    const ids = Object.keys(BUILTIN_PREFABS);
    for (const id of ids) {
      const prefab = prefabSystem.getPrefab(id);
      if (!prefab!.entityType || typeof prefab!.entityType !== 'string') {
        failures.push(`${id}: missing entityType`);
      }
      if (!Array.isArray(prefab!.tags)) {
        failures.push(`${id}: tags is not an array`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('reports the full inventory for the record', () => {
    const ids = Object.keys(BUILTIN_PREFABS);
    const catalog = prefabSystem.getSpawnCatalog();
    const hidden = Object.keys(BUILTIN_PREFABS).filter((id) => !catalog.some((e) => e.id === id));
    const withAssetKey = Object.keys(BUILTIN_PREFABS).filter((id) => !!prefabSystem.getPrefab(id)?.assetKey);
    const missingModels = withAssetKey.filter((id) => !resolvesToRealBody(prefabSystem.getPrefab(id)!.assetKey!));

    process.stdout.write('\nPREFAB INVENTORY:\n');
    process.stdout.write(`  total builtin prefabs: ${ids.length}\n`);
    process.stdout.write(`  in spawn catalog:      ${catalog.length}\n`);
    process.stdout.write(`  hidden from catalog:   ${hidden.length} (${hidden.join(', ')})\n`);
    process.stdout.write(`  with model assetKey:   ${withAssetKey.length}\n`);
    process.stdout.write(`  missing model:         ${missingModels.length} (${missingModels.join(', ')})\n`);
    process.stdout.write(`  temple pack:           ${Object.keys(TEMPLE_PREFABS).join(', ')}\n`);
    process.stdout.write(`  tropical pack:         ${Object.keys(TROPICAL_HORROR_PREFABS).length} entries\n`);

    expect(ids.length).toBeGreaterThan(0);
  });
});
