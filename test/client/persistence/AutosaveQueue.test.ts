/**
 * File: test/client/persistence/AutosaveQueue.test.ts
 *
 * Pins the autosave queue's three contracts:
 *   1. THE DEBOUNCE COLLAPSE — N enqueues for one key inside the window are
 *      ONE backend write carrying the LATEST payload.
 *   2. THE SCHEMA VERSION GUARD — a record written under a different
 *      version reads as absent, never as data the code would misread.
 *   3. THE LIFECYCLE — flushNow collapses immediately, dispose flushes and
 *      closes, enqueue-after-dispose throws, drop removes both pending and
 *      stored state.
 *
 * Mutation-checked: removing the collapse (write-per-enqueue), widening the
 * version guard to accept every version, or skipping the flush in dispose
 * each fail distinct tests here.
 */
import { describe, expect, it, vi } from 'vitest';
import {
  AUTOSAVE_SCHEMA_VERSION,
  AutosaveQueue,
  MemoryAutosaveBackend,
  type AutosaveRecord,
} from '../../../client/src/2-systems/gameplay/systems/persistence/AutosaveQueue';

/** A deterministic harness: controllable timers, real ordering. */
function makeHarness(flushDelayMs = 800) {
  const backend = new MemoryAutosaveBackend();
  const put = vi.spyOn(backend, 'put');
  const deleteSpy = vi.spyOn(backend, 'delete');
  const scheduled: Array<{ fn: () => void; delayMs: number }> = [];
  const cancel = (handle: unknown) => {
    const index = scheduled.findIndex((entry) => entry === handle);
    if (index >= 0) scheduled.splice(index, 1);
  };
  const queue = new AutosaveQueue({
    backend,
    flushDelayMs,
    clock: () => 0,
    schedule: (fn, delayMs) => {
      const entry = { fn, delayMs };
      scheduled.push(entry);
      return entry;
    },
    cancel,
  });
  return { queue, backend, put, deleteSpy, scheduled };
}

describe('AutosaveQueue — debounce collapse', () => {
  it('N enqueues for one key become ONE write with the latest payload', async () => {
    const { queue, put, scheduled } = makeHarness();
    queue.enqueue('slot1', { level: 1 });
    queue.enqueue('slot1', { level: 2 });
    queue.enqueue('slot1', { level: 3 });
    expect(queue.pendingCount).toBe(1);
    expect(put).not.toHaveBeenCalled(); // not one write per enqueue
    expect(scheduled).toHaveLength(1); // rescheduling, not stacking

    await scheduled[0].fn(); // fire the flush
    expect(put).toHaveBeenCalledTimes(1);
    const record = put.mock.calls[0][1] as AutosaveRecord;
    expect(record.payload).toEqual({ level: 3 }); // the LATEST payload won
    expect(record.schemaVersion).toBe(AUTOSAVE_SCHEMA_VERSION);
    expect(queue.stats).toEqual({ collapsedWrites: 2, performedWrites: 1, absentReads: 0, staleDiscards: 0 });
  });

  it('different keys flush independently in the same window', async () => {
    const { queue, put, scheduled } = makeHarness();
    queue.enqueue('slot1', { a: 1 });
    queue.enqueue('slot2', { b: 1 });
    expect(queue.pendingCount).toBe(2);
    await scheduled[0].fn();
    expect(put).toHaveBeenCalledTimes(2);
  });

  it('rescheduling keeps moving the window, it does not stack timers', async () => {
    const { queue, scheduled } = makeHarness();
    queue.enqueue('slot1', 1);
    queue.enqueue('slot1', 2);
    expect(scheduled).toHaveLength(1);
    queue.enqueue('slot1', 3);
    expect(scheduled).toHaveLength(1); // still one handle
  });
});

describe('AutosaveQueue — schema version guard', () => {
  it("load returns the current schema's payload", async () => {
    const { queue, scheduled } = makeHarness();
    queue.enqueue('slot1', { hp: 10 });
    await scheduled[0].fn();
    expect(await queue.load('slot1')).toEqual({ hp: 10 });
  });

  it('a record under another schema version reads as ABSENT', async () => {
    const { queue, backend } = makeHarness();
    await backend.put('legacy', {
      key: 'legacy',
      schemaVersion: AUTOSAVE_SCHEMA_VERSION + 99,
      savedAt: 0,
      payload: { ancient: true },
    });
    expect(await queue.load('legacy')).toBeNull();
    // The record stays on disk (it is not this build's business to delete).
    expect(await backend.keys()).toContain('legacy');
    expect(queue.stats).toEqual({ collapsedWrites: 0, performedWrites: 0, absentReads: 0, staleDiscards: 1 });
  });
});

describe('AutosaveQueue — lifecycle', () => {
  it('flushNow writes immediately and clears the pending set', async () => {
    const { queue, put, scheduled } = makeHarness();
    queue.enqueue('slot1', { x: 1 });
    await queue.flushNow();
    expect(put).toHaveBeenCalledTimes(1);
    expect(queue.pendingCount).toBe(0);
    // The scheduled timer was cancelled — a later fire would write nothing.
    expect(scheduled).toHaveLength(0);
  });

  it('dispose flushes the pending set and closes the backend; enqueue after dispose throws', async () => {
    const { queue, put } = makeHarness();
    queue.enqueue('slot1', { x: 1 });
    await queue.dispose();
    expect(put).toHaveBeenCalledTimes(1); // the pending write landed
    // The closed backend offers nothing back (memory close clears; the real
    // one closes the DB handle).
    expect(await queue.load('slot1')).toBeNull();
    expect(() => queue.enqueue('slot2', {})).toThrow(/dispose/i);
  });

  it('drop removes the pending write AND the stored record', async () => {
    const { queue, deleteSpy, scheduled } = makeHarness();
    queue.enqueue('slot1', { x: 1 });
    await scheduled[0].fn();
    expect(await queue.load('slot1')).toEqual({ x: 1 });
    await queue.drop('slot1');
    expect(deleteSpy).toHaveBeenCalledWith('slot1');
    expect(await queue.load('slot1')).toBeNull();
    expect(queue.stats).toEqual({ collapsedWrites: 0, performedWrites: 1, absentReads: 1, staleDiscards: 0 });
  });

  it('clearAll removes every record, or only the scoped prefix', async () => {
    const { queue, scheduled } = makeHarness();
    queue.enqueue('map_a:slot1', 1);
    queue.enqueue('map_b:slot2', 2);
    await scheduled[0].fn();
    await queue.clearAll('map_a:');
    expect(await queue.load('map_a:slot1')).toBeNull();
    expect(await queue.load('map_b:slot2')).toEqual(2);
  });
});

describe('AutosaveQueue — backend selection', () => {
  it('names memory as NOT durable instead of silently pretending', () => {
    const { queue } = makeHarness();
    expect(queue.getBackendName()).toBe('memory');
  });
});
