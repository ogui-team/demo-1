// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LevelPersistenceService } from '@engine/4-runtime/runtime/LevelPersistenceService';
import type { SavedWorldState } from '@engine/1-kernel/core/SaveLoadManager';
import type { Entity } from '@engine/1-kernel/core/public-api';

const world: SavedWorldState = {
  version: '2.0',
  timestamp: 1,
  entities: [
    {
      id: 'placed-1',
      type: 'EditorObject_Test',
      active: true,
      transform: {
        position: { x: 1, y: 2, z: 3 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      components: {
        prefab: { prefabName: 'test_pref' },
        editorPlacement: { serialize: true, customSetting: 'kept', label: 'Renamed Test' },
        editorProperties: { visible: false },
        locked: { immovable: true },
        render: { color: 0x123456, roughness: 0.25, metalness: 0.75, wireframe: true },
      },
    },
  ],
  settings: {
    fog: { density: 0, color: 0, enabled: false },
    lighting: { ambientIntensity: 0, directionalIntensity: 0, sunAzimuth: 0, sunElevation: 0, sunColor: 0 },
    world: { gravity: 0, showColliders: false },
    camera: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, fov: 75 },
    atmosphericEffects: { fogPulsing: false, lightingFlicker: false, postProcessing: false, cameraEffects: false },
    mode: 'editor',
  },
};

describe('LevelPersistenceService', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('serializes prefab identity, transforms, and custom component data', () => {
    const saveLoadManager = { serializeWorld: vi.fn(() => world) };
    const service = new LevelPersistenceService({
      saveLoadManager: saveLoadManager as any,
      entityManager: { getEntities: () => [], destroyEntity: vi.fn() },
    });

    expect(service.serialize().entities[0]).toMatchObject({
      id: 'placed-1',
      components: {
        prefab: { prefabName: 'test_pref' },
        editorPlacement: { serialize: true, customSetting: 'kept', label: 'Renamed Test' },
        editorProperties: { visible: false },
        locked: { immovable: true },
        render: { color: 0x123456, roughness: 0.25, metalness: 0.75, wireframe: true },
      },
    });
  });

  it('falls back to localStorage and can load the slot', async () => {
    const original = globalThis.indexedDB;
    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: undefined });
    const deserializeWorld = vi.fn(() => ({ entitiesCreated: 1, settingsApplied: 0 }));
    const service = new LevelPersistenceService({
      saveLoadManager: {
        serializeWorld: vi.fn(() => world),
        deserializeWorld,
      } as any,
      entityManager: { getEntities: () => [], destroyEntity: vi.fn() },
    });

    const saved = await service.save('autosave_level');
    expect(saved).toMatchObject({ success: true, storage: 'localstorage', slot: 'autosave_level' });

    const loaded = await service.load('autosave_level');
    expect(loaded.success).toBe(true);
    expect(deserializeWorld).toHaveBeenCalledWith(world);

    Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: original });
  });

  it('clears user entities while retaining ground and baseline lights', () => {
    const entities = [
      { id: 'ground', type: 'WorldGround' },
      { id: 'sky', type: 'Skybox' },
      { id: 'light', type: 'Skylight' },
      { id: 'placed', type: 'EditorObject_Test' },
    ];
    const destroyEntity = vi.fn((id: string) => {
      const index = entities.findIndex((entity) => entity.id === id);
      if (index < 0) return false;
      entities.splice(index, 1);
      return true;
    });
    const ensureEnvironmentEntities = vi.fn();
    const service = new LevelPersistenceService({
      saveLoadManager: { serializeWorld: vi.fn(() => world) } as any,
      entityManager: { getEntities: () => [...entities] as unknown as Entity[], destroyEntity },
      ensureEnvironmentEntities,
    });

    expect(service.clearLevel()).toEqual({ removed: 1, retained: 3 });
    expect(entities.map((entity) => entity.id)).toEqual(['ground', 'sky', 'light']);
    expect(ensureEnvironmentEntities).toHaveBeenCalledOnce();
  });
});
