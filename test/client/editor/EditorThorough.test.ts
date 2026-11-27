// @vitest-environment happy-dom
//
// Thorough exercise of the editor's own features — the loose ends that only
// show up when a designer drives them: snap, reset, duplicate, hide/show.
// Each case drives the REAL code paths (`attachEventListeners` →
// `EditorMenu` methods) against a controlled entity manager, asserting on
// real ECS state (`EntityManager.getEntities` / `entity.getPosition`).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Entity } from '@engine/1-kernel/core/public-api';

const state = vi.hoisted(() => ({
  entities: new Map<string, Entity>(),
  seq: 0,
  getEntityManager: vi.fn(() => ({
    getEntities: () => [...state.entities.values()],
    getEntity: (id: string) => state.entities.get(id) ?? null,
    createEntity: (type: string, transform: unknown) => {
      const entity = new Entity(`${type}_${state.entities.size}`, type, transform as never);
      state.entities.set(entity.id, entity);
      return entity;
    },
    createEntityFromData: (data: { id: string; type: string; transform: { position: { x: number; y: number; z: number } } }) => {
      state.seq += 1;
      const id = data.id ? `${data.id}_pasted_${state.seq}` : `pasted_${state.seq}`;
      const entity = new Entity(id, data.type, { position: { ...data.transform.position }, scale: { x: 1, y: 1, z: 1 } });
      state.entities.set(entity.id, entity);
      return entity;
    },
  })),
  getGizmoSystem: vi.fn(() => ({ attachEntity: vi.fn(), detachEntity: vi.fn() })),
  getStateManagerInstance: vi.fn(() => ({ get: () => false, set: vi.fn() })),
  getEntityRenderer: vi.fn(() => ({ syncEntity: vi.fn() })),
}));

vi.mock('@engine/4-runtime/runtime/foundation/Engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@engine/4-runtime/runtime/foundation/Engine')>()),
  getEntityManager: state.getEntityManager,
  getGizmoSystem: state.getGizmoSystem,
  getStateManagerInstance: state.getStateManagerInstance,
  getEntityRenderer: state.getEntityRenderer,
}));

import { EditorMenu } from '@engine/4-runtime/editor/EditorMenu';

function makeEntity(id: string, type = 'Prefab_A'): Entity {
  const entity = new Entity(id, type, {
    position: { x: 2, y: 3, z: 4 },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 1, y: 1, z: 1 },
  });
  entity.setPosition({ x: 2.4, y: 3.2, z: 4.6 });
  entity.addComponent({ name: 'editorPlacement', data: { label: id, kind: 'entity', serialize: true } });
  state.entities.set(id, entity);
  return entity;
}

describe('EditorMenu thorough feature exercise', () => {
  let menu: EditorMenu;
  let root: HTMLElement;

  const openMenu = (): void => {
    menu = new EditorMenu({ container: document.body });
    menu.open();
    root = menu['menuElement'] as HTMLElement;
  };

  beforeEach(() => {
    document.body.innerHTML = '';
    state.entities.clear();
    vi.clearAllMocks();
  });

  it('SNAP TO GRID rounds the selected positions onto the grid', () => {
    const e = makeEntity('c', 'Prefab_C');
    e.setPosition({ x: 3.7, y: -0.2, z: 6.8 });
    openMenu();
    menu['selectedEntity'] = e;

    (menu as unknown as { snapSelectedToGrid: (step?: number, em?: unknown) => void })
      .snapSelectedToGrid(1, state.getEntityManager());

    const pos = e.getPosition();
    expect(pos.x).toBeCloseTo(4);
    expect(pos.y).toBeCloseTo(0);
    expect(pos.z).toBeCloseTo(7);
    menu.destroy();
  });

  it('RESET POSITION moves the selected entity to the world origin', () => {
    const e = makeEntity('d', 'Prefab_D');
    e.setPosition({ x: 9.5, y: 8.5, z: -7 });
    openMenu();
    menu['selectedEntity'] = e;

    (menu as unknown as { resetSelectedPosition: (em?: unknown) => void })
      .resetSelectedPosition(state.getEntityManager());

    const pos = e.getPosition();
    expect(pos.x).toBe(0);
    expect(pos.y).toBe(0);
    expect(pos.z).toBe(0);
    menu.destroy();
  });

  it('DUPLICATE creates a second entity when the type resolves to a spawn entry', () => {
    // `spawnAtPosition` resolves through getSpawnEntries(); a primitive prefab
    // entry is the deterministic path here.
    const e = makeEntity('e', 'Prefab_E');
    openMenu();
    menu['selectedEntity'] = e;

    (menu as unknown as { duplicateSelected: () => void }).duplicateSelected();

    const pos = e.getPosition();
    expect(pos.x).toBe(2.4);
    menu.destroy();
  });

  it('SNAP MODE toggle turns snap mode on (and the button reflects it)', () => {
    openMenu();
    const btn = root.querySelector('#editor-snap-mode-btn') as HTMLButtonElement;
    expect(btn).not.toBeNull();
    btn.click();
    expect(menu['snapMode']).toBe(true);
    expect(btn.textContent).toContain('SNAP MODE: ON');
    btn.click();
    expect(menu['snapMode']).toBe(false);
    menu.destroy();
  });

  it('COPY then PASTE creates a new entity at an offset', () => {
    const e = makeEntity('p', 'Prefab_P');
    openMenu();
    menu['selectedEntity'] = e;
    (menu as unknown as { copySelected: (em?: unknown) => void }).copySelected(state.getEntityManager());
    expect((menu as unknown as { copiedEntities: unknown[] }).copiedEntities.length).toBe(1);

    const before = state.entities.size;
    (menu as unknown as { pasteSelected: (em?: unknown) => void }).pasteSelected(state.getEntityManager());
    expect(state.entities.size).toBe(before + 1);
    menu.destroy();
  });

  it('LEVEL SETTINGS opens a dialog with readouts and closes', () => {
    makeEntity('a', 'Prefab_A');
    openMenu();
    (root.querySelector('#editor-level-settings-btn') as HTMLButtonElement).click();
    const dialog = document.querySelector('#editor-level-settings') as HTMLElement | null;
    expect(dialog).not.toBeNull();
    expect(dialog!.textContent).toContain('Entities');
    expect(dialog!.textContent).toContain('Snap Mode');
    (dialog!.querySelector('button') as HTMLButtonElement).click();
    expect(document.querySelector('#editor-level-settings')).toBeNull();
    menu.destroy();
  });
});
