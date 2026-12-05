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
import type { SaveLoadManager, SavedWorldState } from '@engine/1-kernel/core/SaveLoadManager';

/**
 * The primary save path writes named slots into the level-persistence store,
 * but the load list read `Engine.listMaps()`/`getSavedLevelNames()`, which
 * enumerate ONLY the `world_`/`titan_world_` prefixes. Every Save World /
 * Save As was therefore invisible to the load list — "save a version and keep
 * reiterating on it" had no way back in.
 *
 * These cases pin the slot enumeration that makes the list honest, and the
 * cache maintenance around save/delete.
 */
describe('LevelPersistenceService slot enumeration', () => {
  const world: SavedWorldState = { version: '2.0', timestamp: 0, entities: [{ id: 'a' } as never], settings: {} as never };

  function makeService(): LevelPersistenceService {
    const saveLoadManager = {
      serializeWorld: vi.fn(() => world),
      deserializeWorld: vi.fn(() => ({ success: true, entitiesCreated: 1 })),
    } as unknown as SaveLoadManager;
    return new LevelPersistenceService({
      saveLoadManager,
      entityManager: { getEntities: () => [], destroyEntity: () => true },
      entityRenderer: null,
      rebuildPrefabRegistry: () => {},
      ensureEnvironmentEntities: () => {},
    });
  }

  beforeEach(() => {
    window.localStorage.clear();
    // happy-dom may expose indexedDB; force the localStorage path so the
    // enumeration under test is deterministic.
    vi.stubGlobal('indexedDB', undefined);
  });

  it('discovers slots written by previous sessions', async () => {
    window.localStorage.setItem('level_persistence:my_map_v1', JSON.stringify(world));
    window.localStorage.setItem('level_persistence:my_map_v2', JSON.stringify(world));
    // A key from a DIFFERENT backend must not leak into the list.
    window.localStorage.setItem('world_old_save', JSON.stringify(world));

    const service = makeService();
    expect(service.listSlotsSync()).toEqual([]);

    const slots = await service.refreshSlots();

    expect(slots).toEqual(['my_map_v1', 'my_map_v2']);
    expect(service.listSlotsSync()).toEqual(['my_map_v1', 'my_map_v2']);
  });

  it('adds the slot to the cache on save', async () => {
    const service = makeService();
    const result = await service.save('aurelia_frontier_v3');
    expect(result.success).toBe(true);
    expect(service.listSlotsSync()).toContain('aurelia_frontier_v3');
  });

  it('drops the slot from the cache on delete', async () => {
    const service = makeService();
    await service.save('scratch_level');
    expect(service.listSlotsSync()).toContain('scratch_level');

    await service.deleteSlot('scratch_level');

    expect(service.listSlotsSync()).not.toContain('scratch_level');
  });

  it('normalizes an empty slot name to the working slot instead of writing a nameless entry', async () => {
    const service = makeService();
    const result = await service.save('   ');
    expect(result.slot).toBe('autosave_level');
    expect(service.listSlotsSync()).toContain('autosave_level');
  });
});
