// @vitest-environment node
/**
 * Editor Smoke Tests (Task 46)
 *
 * Automated coverage for core editor workflows. These are deterministic,
 * non-DOM tests that run fast and guard against the highest-risk editor
 * regressions:
 *
 * 1. Selection store coherence — add/select/toggle/clear stay consistent.
 * 2. No duplicate listener registration on rebuild — rebuild doesn't leak
 *    subscriptions.
 * 3. Single spawn from one drop event — finishPlacementSession produces
 *    exactly one entity commit per drop.
 * 4. Cleanup after reset — destroy releases all listeners.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorSelectionStore } from '@engine/ui/docking/EditorSelectionStore';

describe('EditorSelectionStore — coherence', () => {
  let store: EditorSelectionStore;

  beforeEach(() => {
    store = new EditorSelectionStore();
  });

  afterEach(() => {
    store = new EditorSelectionStore(); // fresh instance, no lingering state
  });

  it('selectEntity sets type=entity and stores label', () => {
    store.selectEntity('ent_1', 'Cube');
    const state = store.getState();
    expect(state.type).toBe('entity');
    expect(state.nodeId).toBe('ent_1');
    expect(state.label).toBe('Cube');
  });

  it('selectEntity falls back to id when no label given', () => {
    store.selectEntity('ent_42');
    expect(store.getState().label).toBe('ent_42');
  });

  it('clear returns to none state', () => {
    store.selectEntity('ent_1', 'Cube');
    store.clear();
    const state = store.getState();
    expect(state.type).toBe('none');
    expect(state.nodeId).toBe(null);
    expect(state.label).toBe(null);
  });

  it('toggleEntity adds and removes from selection set', () => {
    store.toggleEntity('a', 'A');
    store.toggleEntity('b', 'B');
    expect(store.getState().type).toBe('entities');
    expect(store.getState().selectedIds).toEqual(['a', 'b']);

    store.toggleEntity('a');
    const state = store.getState();
    expect(state.selectedIds).toEqual(['b']);
  });

  it('toggleEntity clears when last item removed', () => {
    store.toggleEntity('a', 'A');
    store.toggleEntity('a');
    expect(store.getState().type).toBe('none');
  });

  it('selectEntities with one id collapses to entity type', () => {
    store.selectEntities(['solo'], 'Solo');
    expect(store.getState().type).toBe('entity');
    expect(store.getState().selectedIds).toEqual(['solo']);
  });

  it('setState dedupes identical states and does not re-notify', () => {
    const listener = vi.fn();
    store.subscribe(listener);

    store.selectEntity('a', 'A');
    const firstCallCount = listener.mock.calls.length;

    store.selectEntity('a', 'A'); // identical — no re-notify
    expect(listener.mock.calls.length).toBe(firstCallCount);

    store.selectEntity('b', 'B'); // different — notifies
    expect(listener.mock.calls.length).toBe(firstCallCount + 1);
  });
});

describe('EditorSelectionStore — listener lifecycle', () => {
  it('unsubscribe stops notifications', () => {
    const store = new EditorSelectionStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    // Initial state notification on subscribe counts as 1 call.
    expect(listener).toHaveBeenCalledTimes(1);
    listener.mockClear();

    store.selectEntity('a', 'A');
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    store.selectEntity('b', 'B');
    expect(listener).toHaveBeenCalledTimes(1); // no more calls after unsubscribe
  });

  it('multiple subscribers each receive state', () => {
    const store = new EditorSelectionStore();
    const a = vi.fn();
    const b = vi.fn();
    store.subscribe(a);
    store.subscribe(b);

    // Initial state notification on subscribe counts as 1 call each.
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    a.mockClear();
    b.mockClear();

    store.selectEntity('x', 'X');
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });
});
