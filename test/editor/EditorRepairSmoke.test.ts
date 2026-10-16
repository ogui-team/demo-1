import { describe, it, expect, vi } from 'vitest';
import { EditorSelectionStore } from '../../client/src/4-runtime/ui/docking/EditorSelectionStore';
import { HierarchyPanel } from '../../client/src/4-runtime/ui/docking/HierarchyPanel';

describe('Editor repair smoke tests', () => {
  it('keeps hierarchy rows ordered by label', () => {
    const entityManager = {
      getEntities: () => [
        { id: 'b', type: 'Entity', label: 'Box' },
        { id: 'a', type: 'Entity', label: 'Apple' },
        { id: 'c', type: 'Entity', label: 'Cube' },
      ],
      onEntityCreated: () => () => {},
      onEntityUpdated: () => () => {},
      onEntityDestroyed: () => () => {},
    };

    const selectionStore = new EditorSelectionStore();
    const hierarchy = new HierarchyPanel({ selectionStore, entityManager });

    // The panel header's "Create Folder" button is a sibling of the list, and every
    // row ends with the 👁 / 🔓 toggle glyphs, so rows are selected by their own
    // marker and the label is read from `dataset.label` (the same value
    // `updateRow` writes) instead of the button's full textContent.
    const rows = Array.from(hierarchy.getElement().querySelectorAll<HTMLButtonElement>('button[data-node-id]'));
    expect(rows.map((row) => row.dataset.label)).toEqual(['Apple', 'Box', 'Cube']);

    hierarchy.destroy();
  });

  it('scrolls the primary hierarchy row into view when viewport selection changes', () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scrollIntoView,
    });
    const entityManager = {
      getEntities: () => [
        { id: 'first', type: 'Entity', label: 'First' },
        { id: 'second', type: 'Entity', label: 'Second' },
      ],
      onEntityCreated: () => () => {},
      onEntityUpdated: () => () => {},
      onEntityDestroyed: () => () => {},
    };
    const selectionStore = new EditorSelectionStore();
    const hierarchy = new HierarchyPanel({ selectionStore, entityManager });

    selectionStore.selectEntity('second');
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });

    hierarchy.destroy();
    Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
  });

  it('selection store toggles and clears correctly', () => {
    const store = new EditorSelectionStore();

    store.selectEntity('one', 'One');
    expect(store.getState()).toEqual({ type: 'entity', nodeId: 'one', label: 'One', selectedIds: ['one'] });

    store.toggleEntity('two', 'Two');
    expect(store.getState().type).toBe('entities');
    expect(store.getState().selectedIds).toContain('one');
    expect(store.getState().selectedIds).toContain('two');

    store.toggleEntity('one');
    expect(store.getState().type).toBe('entity');
    expect(store.getState().selectedIds).toEqual(['two']);

    store.clear();
    expect(store.getState().type).toBe('none');
    expect(store.getState().nodeId).toBeNull();
  });
});
