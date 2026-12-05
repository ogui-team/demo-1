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

function harness(overrides: {
  setVisibility?: ReturnType<typeof vi.fn>;
  setTransformLocked?: ReturnType<typeof vi.fn>;
  createFolder?: ReturnType<typeof vi.fn>;
  renameEntity?: ReturnType<typeof vi.fn>;
  reparentEntity?: ReturnType<typeof vi.fn>;
} = {}) {
  const entities = [
    { id: 'folder', type: 'EditorObject_Group', label: 'Folder', isFolder: true, visible: true },
    { id: 'child', type: 'EditorObject_Child', label: 'Child', visible: true },
    { id: 'other', type: 'EditorObject_Other', label: 'Other', visible: true },
  ];
  const parents = new Map<string, string | undefined>([
    ['folder', undefined],
    ['child', 'folder'],
    ['other', undefined],
  ]);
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
      getChildren: (id: string) => id === 'folder' ? ['child'] : [],
      getParent: (id: string) => parents.get(id),
      onHierarchyChanged: () => () => {},
    },
    ...overrides,
  } as never);
  return { panel, selectionStore, entities };
}

describe('HierarchyPanel ergonomics', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('renders visibility and transform lock controls on every row', () => {
    const { panel } = harness();
    const rows = Array.from(panel.getElement().querySelectorAll<HTMLButtonElement>('[data-node-id]'));
    expect(rows).toHaveLength(3);
    expect(rows.every((row) => row.querySelector('[data-action="visibility"]'))).toBe(true);
    expect(rows.every((row) => row.querySelector('[data-action="transform-lock"]'))).toBe(true);
    panel.destroy();
  });

  it('recursively toggles folder visibility and locks', () => {
    const setVisibility = vi.fn(() => true);
    const setTransformLocked = vi.fn(() => true);
    const { panel } = harness({ setVisibility, setTransformLocked });
    const folderRow = panel.getElement().querySelector<HTMLButtonElement>('[data-node-id="folder"]')!;

    folderRow.querySelector<HTMLElement>('[data-action="visibility"]')?.click();
    folderRow.querySelector<HTMLElement>('[data-action="transform-lock"]')?.click();

    expect(setVisibility).toHaveBeenCalledWith('folder', false, true);
    expect(setTransformLocked).toHaveBeenCalledWith('folder', true, true);
    expect(folderRow.style.opacity).toBe('0.45');
    panel.destroy();
  });

  it('creates folders inside a selected folder and reparents by drag/drop', () => {
    const createFolder = vi.fn(() => 'new-folder');
    const reparentEntity = vi.fn(() => true);
    const { panel, selectionStore } = harness({ createFolder, reparentEntity });
    selectionStore.selectEntity('folder', 'Folder');
    Array.from(panel.getElement().querySelectorAll<HTMLButtonElement>('button'))
      .find((button) => button.textContent?.includes('Create Folder'))?.click();
    expect(createFolder).toHaveBeenCalledWith('folder');

    const child = panel.getElement().querySelector<HTMLButtonElement>('[data-node-id="child"]')!;
    const folder = panel.getElement().querySelector<HTMLButtonElement>('[data-node-id="folder"]')!;
    const drag = new Event('dragstart', { bubbles: true, cancelable: true });
    Object.defineProperty(drag, 'dataTransfer', { value: { setData: vi.fn(), effectAllowed: '' } });
    child.dispatchEvent(drag);
    folder.dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    expect(reparentEntity).toHaveBeenCalledWith('child', 'folder');
    panel.destroy();
  });

  it('persists rename through the supplied callback', () => {
    const renameEntity = vi.fn(() => true);
    const { panel } = harness({ renameEntity });
    const row = panel.getElement().querySelector<HTMLButtonElement>('[data-node-id="other"]')!;
    row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const input = document.querySelector<HTMLInputElement>('body > input');
    expect(input).not.toBeNull();
    input!.value = 'Renamed';
    input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(renameEntity).toHaveBeenCalledWith('other', 'Renamed');
    panel.destroy();
  });
});
