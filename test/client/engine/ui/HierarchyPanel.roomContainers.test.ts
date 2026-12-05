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
import { EditorSelectionStore } from '@engine/4-runtime/ui/docking/EditorSelectionStore';
import { HierarchyPanel } from '@engine/4-runtime/ui/docking/HierarchyPanel';

/**
 * Rooms are containers in everything but name. `RoomGroupingSystem` stamps a
 * room and its Walls/Floor/Decorations groups with `kind: 'entity'`, so
 * `isFolder` was false for them and the eye toggle wrote one meshless
 * entity's flag while hiding nothing — the reported "can't turn objects
 * invisible".
 *
 * THE FIX derives action-folder-ness from containership (has children), which
 * is what the renderer already knew, not from the entity type.
 */
describe('HierarchyPanel room containers', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('cascades the eye toggle through a room that is not a typed folder', () => {
    const setVisibility = vi.fn(() => true);
    const entities = [
      // A room exactly as RoomGroupingSystem stamps it: kind 'entity', no
      // EditorObject_Group type.
      { id: 'room', type: 'EditorObject_Room', label: 'Room', visible: true, isFolder: false },
      { id: 'walls', type: 'EditorObject_RoomWalls', label: 'Walls', visible: true, isFolder: false },
      { id: 'deco', type: 'EditorObject_RoomDecorations', label: 'Decorations', visible: true, isFolder: false },
    ];
    const selectionStore = new EditorSelectionStore();
    const panel = new HierarchyPanel({
      selectionStore,
      entityManager: {
        getEntities: () => entities,
        onEntityCreated: () => () => {},
        onEntityUpdated: () => () => {},
        onEntityDestroyed: () => () => {},
      },
      sceneGraph: {
        getChildren: (id) => (id === 'room' ? ['walls', 'deco'] : []),
        getParent: (id) => (id === 'room' ? undefined : 'room'),
        onHierarchyChanged: () => () => {},
      },
      setVisibility,
    });

    const roomRow = panel.getElement().querySelector<HTMLButtonElement>('[data-node-id="room"]')!;
    roomRow.querySelector<HTMLElement>('[data-action="visibility"]')?.click();

    // recursive === true is the whole fix: containership, not entity type.
    expect(setVisibility).toHaveBeenCalledWith('room', false, true);
    expect(roomRow.style.opacity).toBe('0.45');
    // Child rows reflect the cascade in the DOM.
    const wallsRow = panel.getElement().querySelector<HTMLButtonElement>('[data-node-id="walls"]')!;
    expect(wallsRow.dataset.visible).toBe('false');
    expect(wallsRow.style.opacity).toBe('0.45');
    panel.destroy();
  });

  it('accepts a drop onto a room row even though it is not a typed folder', () => {
    const reparentEntity = vi.fn(() => true);
    const entities = [
      { id: 'room', type: 'EditorObject_Room', label: 'Room', visible: true, isFolder: false },
      { id: 'walls', type: 'EditorObject_RoomWalls', label: 'Walls', visible: true, isFolder: false },
      { id: 'prop', type: 'EditorObject_Prop', label: 'Prop', visible: true, isFolder: false },
    ];
    const selectionStore = new EditorSelectionStore();
    const panel = new HierarchyPanel({
      selectionStore,
      entityManager: {
        getEntities: () => entities,
        onEntityCreated: () => () => {},
        onEntityUpdated: () => () => {},
        onEntityDestroyed: () => () => {},
      },
      sceneGraph: {
        getChildren: (id) => (id === 'room' ? ['walls'] : []),
        getParent: (id) => (id === 'room' ? undefined : id === 'walls' ? 'room' : undefined),
        onHierarchyChanged: () => () => {},
      },
      reparentEntity,
    });

    const prop = panel.getElement().querySelector<HTMLButtonElement>('[data-node-id="prop"]')!;
    const room = panel.getElement().querySelector<HTMLButtonElement>('[data-node-id="room"]')!;
    const drag = new Event('dragstart', { bubbles: true, cancelable: true });
    Object.defineProperty(drag, 'dataTransfer', { value: { setData: vi.fn(), effectAllowed: '' } });
    prop.dispatchEvent(drag);
    room.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    expect(reparentEntity).toHaveBeenCalledWith('prop', 'room');
    panel.destroy();
  });

  it('coalesces a frame of entity updates into one rebuild, not one per entity', async () => {
    const updateListeners: Array<() => void> = [];
    let renderCount = 0;
    const entities = [
      { id: 'a', type: 'EditorObject_Prop', label: 'A', visible: true, isFolder: false },
      { id: 'b', type: 'EditorObject_Prop', label: 'B', visible: true, isFolder: false },
    ];
    const selectionStore = new EditorSelectionStore();
    const panel = new HierarchyPanel({
      selectionStore,
      entityManager: {
        getEntities: () => entities,
        onEntityCreated: () => () => {},
        onEntityUpdated: (callback) => {
          updateListeners.push(() => callback({ id: 'a', type: 'EditorObject_Prop' }));
          return () => {};
        },
        onEntityDestroyed: () => () => {},
      },
      sceneGraph: {
        getChildren: () => [],
        getParent: () => undefined,
        onHierarchyChanged: () => () => {},
      },
    });
    // Count rebuilds by watching row identity churn: replaceChildren removes
    // the current rows, so a rebuild always detaches them.
    const list = panel.getElement().querySelector<HTMLElement>('div:nth-child(2)')!;
    const observer = new MutationObserver(() => { renderCount += 1; });
    observer.observe(list, { childList: true });

    // EntityManager.update() fires updateListeners for EVERY entity every
    // frame. Previously each one rebuilt the whole list.
    for (const listener of updateListeners) listener();
    for (const listener of updateListeners) listener();
    await new Promise<void>((resolve) => queueMicrotask(() => resolve()));

    observer.disconnect();
    expect(renderCount).toBe(1);
    panel.destroy();
  });

  it('does not stack the selection badge in the header', () => {
    // THE BUG: setSelected read `headerCount.textContent` as the base, which
    // already held the previous badge, so each selection appended another
    // "· 1 selected" ("2 · 1 selected · 1 selected · …").
    const entities = [
      { id: 'a', type: 'EditorObject_Prop', label: 'A', visible: true, isFolder: false },
      { id: 'b', type: 'EditorObject_Prop', label: 'B', visible: true, isFolder: false },
    ];
    const selectionStore = new EditorSelectionStore();
    const panel = new HierarchyPanel({
      selectionStore,
      entityManager: {
        getEntities: () => entities,
        onEntityCreated: () => () => {},
        onEntityUpdated: () => () => {},
        onEntityDestroyed: () => () => {},
      },
    });
    const badge = panel.getElement().querySelector<HTMLElement>('[data-hierarchy-count]')!;

    selectionStore.selectEntity('a', 'Scene Hierarchy');
    expect(badge.textContent).toBe('2 · 1 selected');

    selectionStore.selectEntity('b', 'Scene Hierarchy');
    expect(badge.textContent).toBe('2 · 1 selected');

    panel.destroy();
  });
});
