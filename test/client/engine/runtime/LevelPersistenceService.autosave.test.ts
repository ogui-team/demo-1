// @vitest-environment happy-dom
// Touches `window` (beforeunload listener registration) — see
// LevelPersistenceService.test.ts for why this marker is empirical.

import { describe, expect, it, vi } from 'vitest';
import { LevelPersistenceService } from '@engine/4-runtime/runtime/LevelPersistenceService';
import {
  AUTOSAVE_SCHEMA_VERSION,
  AutosaveQueue,
  MemoryAutosaveBackend,
} from '@engine/2-systems/gameplay/systems/persistence/AutosaveQueue';
import type { SavedWorldState } from '@engine/1-kernel/core/SaveLoadManager';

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
      components: {},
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

/** Deterministic queue: memory backend, a clock at 0, timers only held (never fired). */
function makeHarness(queueOptions?: { flushDelayMs?: number }) {
  const backend = new MemoryAutosaveBackend();
  const queue = new AutosaveQueue({
    backend,
    clock: () => 0,
    schedule: (fn) => {
      void fn;
      return { held: true };
    },
    cancel: () => {},
    ...queueOptions,
  });
  const deserializeWorld = vi.fn(() => ({ entitiesCreated: 1, settingsApplied: 0 }));
  const serializeWorld = vi.fn(() => world);
  const service = new LevelPersistenceService({
    saveLoadManager: { serializeWorld, deserializeWorld } as never,
    entityManager: { getEntities: () => [], destroyEntity: vi.fn() },
    autosave: queue,
  });
  return { backend, queue, service, deserializeWorld, serializeWorld };
}

describe('LevelPersistenceService autosave wiring', () => {
  it('schedules the current world onto the queue under the namespaced slot key', async () => {
    const { backend, queue, service, serializeWorld } = makeHarness();

    const result = service.scheduleAutosave();

    expect(result).toEqual({ accepted: true, slot: 'autosave_level', entityCount: 1 });
    expect(queue.pendingCount).toBe(1);
    expect(serializeWorld).toHaveBeenCalled();

    await queue.flushNow();
    const record = await backend.get('level:autosave_level');
    expect(record?.schemaVersion).toBe(AUTOSAVE_SCHEMA_VERSION);
    expect(record?.payload).toBe(world);
  });

  it('collapses repeated schedules for the same slot inside the debounce window', () => {
    const { queue, service } = makeHarness();

    service.scheduleAutosave();
    service.scheduleAutosave();
    service.scheduleAutosave('second_slot');

    expect(queue.pendingCount).toBe(2);
    expect(queue.stats.collapsedWrites).toBe(1);
  });

  it('refuses to schedule an empty level instead of enqueuing an empty record', () => {
    const { queue, service, serializeWorld } = makeHarness();
    serializeWorld.mockReturnValue({ ...world, entities: [] } as SavedWorldState);

    const result = service.scheduleAutosave();

    expect(result.accepted).toBe(false);
    expect(result.reason).toContain('no persistable entities');
    expect(queue.pendingCount).toBe(0);
  });

  it('answers loudly when no queue was wired, and flushes as a no-op there', async () => {
    const service = new LevelPersistenceService({
      saveLoadManager: { serializeWorld: vi.fn(() => world) } as never,
      entityManager: { getEntities: () => [], destroyEntity: vi.fn() },
    });

    expect(() => service.scheduleAutosave()).toThrow('not wired');
    await expect(service.loadAutosave()).rejects.toThrow('not wired');
    await expect(service.flushAutosave()).resolves.toBeUndefined();
  });

  it('restores an autosaved level through deserializeWorld and reports the queue medium', async () => {
    const { queue, service, deserializeWorld } = makeHarness();

    service.scheduleAutosave();
    await queue.flushNow();

    const loaded = await service.loadAutosave();
    expect(loaded).toMatchObject({ success: true, storage: 'memory', slot: 'autosave_level', entityCount: 1 });
    expect(deserializeWorld).toHaveBeenCalledWith(world);
  });

  it('discards an autosave written by a different schema version instead of deserializing it', async () => {
    const { backend, service, deserializeWorld } = makeHarness();

    await backend.put('level:autosave_level', {
      key: 'level:autosave_level',
      schemaVersion: 999,
      savedAt: 0,
      payload: world,
    });

    const loaded = await service.loadAutosave();
    expect(loaded.success).toBe(false);
    expect(loaded.reason).toContain("slot \"autosave_level\"");
    expect(deserializeWorld).not.toHaveBeenCalled();
  });

  it('flushes pending writes on beforeunload, and stops listening after dispose', async () => {
    const { queue, service } = makeHarness();

    service.scheduleAutosave();
    window.dispatchEvent(new Event('beforeunload'));
    await flushMicrotasks();
    expect(queue.pendingCount).toBe(0); // the listener flushed it

    await service.dispose();
    service.scheduleAutosave();
    window.dispatchEvent(new Event('beforeunload'));
    await flushMicrotasks();
    expect(queue.pendingCount).toBe(1); // the listener is gone — nothing flushed this time
  });

  it('dispose() flushes what the player left dirty', async () => {
    const { backend, service } = makeHarness();

    service.scheduleAutosave();
    await service.dispose();

    const record = await backend.get('level:autosave_level');
    expect(record?.payload).toBe(world);
  });
});

/** The discard path is covered by the deserializeWorld spy in the discard test. */
function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
