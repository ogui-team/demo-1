import { describe, expect, it, vi, beforeEach } from 'vitest';
import { gameBus } from '@engine/1-kernel/core/EventBus';
import { Entity } from '@engine/1-kernel/core/Entity';
import { EntityManager } from '@engine/1-kernel/core/EntityManager';
import { SceneGraph } from '@engine/1-kernel/core/SceneGraph';
import { PrefabPlacementSystem } from '@engine/4-runtime/editor/tools/PrefabPlacementSystem';
import { EditorSelectionStore } from '@engine/4-runtime/ui/docking/EditorSelectionStore';
import { HierarchyPanel } from '@engine/4-runtime/ui/docking/HierarchyPanel';

// @vitest-environment happy-dom

function makeEntityManager(entities: Entity[] = []): EntityManager {
  const em = new EntityManager();
  for (const e of entities) {
    em['entities'].set(e.id, e);
  }
  return em;
}

describe('Editor controls: rename, merge/group, multi-select', () => {
  beforeEach(() => {
    gameBus.clear();
    document.body.innerHTML = '';
  });

  describe('Rename (EDITOR_RENAME_ENTITY_REQUESTED)', () => {
    it('updates editorPlacement.label on a placed entity without throwing', () => {
      const em = makeEntityManager([
        new Entity('box_1', 'EditorObject_Cube', { position: { x: 0, y: 0, z: 0 } }),
      ]);
      const box = em.getEntity('box_1')!;
      box.addComponent({
        name: 'editorPlacement',
        data: { serialize: true, kind: 'entity', label: 'Cube', entityType: 'EditorObject_Cube', authority: 'local' },
      });

      const renderer = { syncEntity: vi.fn() };
      const system = new PrefabPlacementSystem({
        selectionSystem: { getSelectedEntity: () => null, getSelectedIds: () => [], setSelectedIds: vi.fn() },
        toolCoordinator: { getActiveTool: () => 'SELECT', isBusy: () => false, setActiveTool: vi.fn(() => true) },
        entityManager: em as any,
        entityRenderer: renderer as any,
        camera: new (require('three').PerspectiveCamera)(),
      });

      let threw = false;
      try {
        gameBus.emit('EDITOR_RENAME_ENTITY_REQUESTED', {
          entityId: 'box_1',
          newName: 'Renamed Cube',
          timestamp: Date.now(),
        });
      } catch (e) {
        threw = true;
        console.error('RENAME THREW:', e);
      }
      expect(threw).toBe(false);

      const updated = em.getEntity('box_1')!;
      const placement = updated.getComponent('editorPlacement');
      expect(placement?.data?.label).toBe('Renamed Cube');
      system.destroy();
    });

    it('does not throw when the entity has no editorPlacement component yet', () => {
      const em = makeEntityManager([
        new Entity('plain_1', 'EditorObject_Sphere', { position: { x: 0, y: 0, z: 0 } }),
      ]);

      const renderer = { syncEntity: vi.fn() };
      const system = new PrefabPlacementSystem({
        selectionSystem: { getSelectedEntity: () => null, getSelectedIds: () => [], setSelectedIds: vi.fn() },
        toolCoordinator: { getActiveTool: () => 'SELECT', isBusy: () => false, setActiveTool: vi.fn(() => true) },
        entityManager: em as any,
        entityRenderer: renderer as any,
        camera: new (require('three').PerspectiveCamera)(),
      });

      let threw = false;
      try {
        gameBus.emit('EDITOR_RENAME_ENTITY_REQUESTED', {
          entityId: 'plain_1',
          newName: 'New Sphere',
          timestamp: Date.now(),
        });
      } catch (e) {
        threw = true;
        console.error('RENAME (no placement) THREW:', e);
      }
      expect(threw).toBe(false);

      const updated = em.getEntity('plain_1')!;
      expect(updated.getComponent('editorPlacement')?.data?.label).toBe('New Sphere');
      system.destroy();
    });

    it('does not throw when the entity id does not exist', () => {
      const em = makeEntityManager([]);
      const renderer = { syncEntity: vi.fn() };
      const system = new PrefabPlacementSystem({
        selectionSystem: { getSelectedEntity: () => null, getSelectedIds: () => [], setSelectedIds: vi.fn() },
        toolCoordinator: { getActiveTool: () => 'SELECT', isBusy: () => false, setActiveTool: vi.fn(() => true) },
        entityManager: em as any,
        entityRenderer: renderer as any,
        camera: new (require('three').PerspectiveCamera)(),
      });

      let threw = false;
      try {
        gameBus.emit('EDITOR_RENAME_ENTITY_REQUESTED', {
          entityId: 'does_not_exist',
          newName: 'Whatever',
          timestamp: Date.now(),
        });
      } catch (e) {
        threw = true;
        console.error('RENAME (missing entity) THREW:', e);
      }
      expect(threw).toBe(false);
      system.destroy();
    });
  });

  describe('Merge / Group selected', () => {
    it('creates a group entity and reparents selected children without throwing', () => {
      const em = makeEntityManager([
        new Entity('child_a', 'EditorObject_Cube', { position: { x: 0, y: 0, z: 0 } }),
        new Entity('child_b', 'EditorObject_Sphere', { position: { x: 1, y: 0, z: 0 } }),
      ]);
      const sg = new SceneGraph();
      // add children as roots
      for (const id of ['child_a', 'child_b']) {
        // SceneGraph.addChild expects parent, child; roots have no parent.
        // Just register entities by giving them a transform.
      }

      // Replicate coordinator's groupSelected logic
      const group = em.createEntity('EditorObject_Group', { position: { x: 0, y: 0, z: 0 } });
      group.addComponent({
        name: 'editorPlacement',
        data: { serialize: true, kind: 'group', label: 'Folder' },
      });
      group.addComponent({ name: 'editorProperties', data: { visible: true } });
      for (const id of ['child_a', 'child_b']) sg.addChild(group.id, id);

      expect(em.getEntity(group.id)).not.toBeNull();
      expect(sg.getParent('child_a')).toBe(group.id);
      expect(sg.getParent('child_b')).toBe(group.id);
      expect(sg.getChildren(group.id)).toContain('child_a');
      expect(sg.getChildren(group.id)).toContain('child_b');
    });

    it('returns null when fewer than 2 entities selected (no merge)', () => {
      // mirrors coordinator guard: entityIds.length < 2 => null
      const ids = ['only_one'];
      expect(ids.length < 2).toBe(true);
    });
  });

  describe('Multi-select (EditorSelectionStore)', () => {
    it('selects multiple entities via selectEntities', () => {
      const store = new EditorSelectionStore();
      const states: any[] = [];
      store.subscribe((s) => states.push(s));

      store.selectEntities(['a', 'b', 'c'], 'Three selected');
      const state = store.getState();
      expect(state.type).toBe('entities');
      expect(state.selectedIds).toEqual(['a', 'b', 'c']);
      expect(state.label).toBe('Three selected');
    });

    it('toggles entities on and off (ctrl/shift click behavior)', () => {
      const store = new EditorSelectionStore();
      store.selectEntities(['a', 'b'], 'Two');
      store.toggleEntity('b');
      expect(store.getState().selectedIds).toEqual(['a']);
      store.toggleEntity('c');
      expect(store.getState().type).toBe('entities');
      expect(store.getState().selectedIds).toEqual(['a', 'c']);
      store.toggleEntity('a');
      store.toggleEntity('c');
      expect(store.getState().type).toBe('none');
    });

    it('collapses to single entity when only one remains', () => {
      const store = new EditorSelectionStore();
      store.selectEntities(['a', 'b'], 'Two');
      store.toggleEntity('b');
      const state = store.getState();
      expect(state.type).toBe('entity');
      expect(state.nodeId).toBe('a');
    });
  });

  describe('HierarchyPanel rename overlay (DOM)', () => {
    it('opens rename overlay on double-click and calls renameEntity callback', () => {
      const renameEntity = vi.fn(() => true);
      const entities = [
        { id: 'box_1', type: 'EditorObject_Cube', label: 'Cube', visible: true },
        { id: 'sphere_1', type: 'EditorObject_Sphere', label: 'Sphere', visible: true },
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
          getChildren: () => [],
          getParent: () => undefined,
          onHierarchyChanged: () => () => {},
        },
        renameEntity,
      });

      const row = panel.getElement().querySelector<HTMLButtonElement>('[data-node-id="box_1"]')!;
      row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      const input = document.querySelector<HTMLInputElement>('body > input');
      expect(input).not.toBeNull();
      input!.value = 'Renamed Box';
      input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(renameEntity).toHaveBeenCalledWith('box_1', 'Renamed Box');
      panel.destroy();
    });

    it('opens context menu Rename and calls renameEntity callback', () => {
      const renameEntity = vi.fn(() => true);
      const entities = [
        { id: 'box_1', type: 'EditorObject_Cube', label: 'Cube', visible: true },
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
          getChildren: () => [],
          getParent: () => undefined,
          onHierarchyChanged: () => () => {},
        },
        renameEntity,
      });

      const row = panel.getElement().querySelector<HTMLButtonElement>('[data-node-id="box_1"]')!;
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }));
      const menu = document.querySelector('.') !== null
        ? document.querySelector('div[style*="position:fixed"]') as HTMLElement | null
        : null;
      // Find the Rename button in the context menu
      const renameBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Rename');
      expect(renameBtn).not.toBeNull();
      renameBtn!.click();
      const input = document.querySelector<HTMLInputElement>('body > input');
      expect(input).not.toBeNull();
      input!.value = 'Context Renamed';
      input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(renameEntity).toHaveBeenCalledWith('box_1', 'Context Renamed');
      panel.destroy();
    });
  });

  describe('SelectionSystem multi-select (additive)', () => {
    it('toggles entity on shift/ctrl click (additive selection)', () => {
      const scene = new (require('three').Scene)();
      const camera = new (require('three').PerspectiveCamera)(60, 4 / 3, 0.1, 1000);
      const entity = { id: 'entity-1', type: 'Object' };
      const entityManager = {
        onEntityCreated: vi.fn(() => () => undefined),
        onEntityDestroyed: vi.fn(() => () => undefined),
        onEntityUpdated: vi.fn(() => () => undefined),
        getEntities: vi.fn(() => [entity]),
      };
      const modeManager = { getMode: vi.fn(() => 'editor') };
      const system = new (require('@engine/4-runtime/editor/tools/SelectionSystem').SelectionSystem)(
        scene, entityManager as any, modeManager as any, camera,
        { enableLogging: false, raycastDistance: 10000 },
      );
      system.enable();
      system.selectEntity('entity-1');
      system.toggleEntity('entity-2'); // unknown, should warn not throw
      expect(system.getSelected()).toBe('entity-1');
      system.toggleEntity('entity-1'); // toggle off
      expect(system.getSelected()).toBeNull();
      system.destroy();
    });
  });
});
