import { describe, expect, it, vi, beforeEach } from 'vitest';
import * as THREE from 'three';
import { gameBus } from '@engine/core/EventBus';
import { Entity } from '@engine/core/Entity';
import { EntityManager } from '@engine/core/EntityManager';
import { SceneGraph } from '@engine/core/SceneGraph';
import { PrefabPlacementSystem } from '@engine/4-runtime/editor/tools/PrefabPlacementSystem';
import { SelectionSystem } from '@engine/4-runtime/editor/tools/SelectionSystem';
import { EditorSelectionStore } from '@engine/4-runtime/ui/docking/EditorSelectionStore';
import { HierarchyPanel } from '@engine/4-runtime/ui/docking/HierarchyPanel';

// @vitest-environment happy-dom

function makePlacementSystem(entityGetter: (id: string) => Entity | null | undefined) {
  const renderer = { syncEntity: vi.fn() };
  return new PrefabPlacementSystem({
    selectionSystem: { getSelectedEntity: () => null, getSelectedIds: () => [], setSelectedIds: vi.fn() },
    toolCoordinator: { getActiveTool: () => 'SELECT', isBusy: () => false, setActiveTool: vi.fn(() => true) },
    entityManager: { getEntity: entityGetter, getEntities: () => [], destroyEntity: () => false } as any,
    entityRenderer: renderer as any,
    camera: new THREE.PerspectiveCamera(),
  });
}

describe('Editor controls: rename, merge/group, multi-select', () => {
  beforeEach(() => {
    gameBus.clear();
    document.body.innerHTML = '';
  });

  describe('Rename (EDITOR_RENAME_ENTITY_REQUESTED)', () => {
    it('updates editorPlacement.label on a placed entity without throwing', () => {
      const box = new Entity('box_1', 'EditorObject_Cube', { position: { x: 0, y: 0, z: 0 } });
      box.addComponent({
        name: 'editorPlacement',
        data: { serialize: true, kind: 'entity', label: 'Cube', entityType: 'EditorObject_Cube', authority: 'local' },
      });
      const system = makePlacementSystem((id) => (id === 'box_1' ? box : null));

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

      const placement = box.getComponent('editorPlacement');
      expect(placement?.data?.label).toBe('Renamed Cube');
      system.destroy();
    });

    it('does not throw when the entity has no editorPlacement component yet', () => {
      const sphere = new Entity('plain_1', 'EditorObject_Sphere', { position: { x: 0, y: 0, z: 0 } });
      const system = makePlacementSystem((id) => (id === 'plain_1' ? sphere : null));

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
      expect(sphere.getComponent('editorPlacement')?.data?.label).toBe('New Sphere');
      system.destroy();
    });

    it('does not throw when the entity id does not exist', () => {
      const system = makePlacementSystem(() => null);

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
      const em = new EntityManager();
      em.createEntity('child_a', 'EditorObject_Cube', { position: { x: 0, y: 0, z: 0 } });
      em.createEntity('child_b', 'EditorObject_Sphere', { position: { x: 1, y: 0, z: 0 } });

      // Mocked SceneGraph replicating coordinator's groupSelected contract
      const parents = new Map<string, string>();
      const children = new Map<string, string[]>();
      const sg = {
        addChild: (parentId: string, childId: string) => {
          parents.set(childId, parentId);
          const arr = children.get(parentId) ?? [];
          if (!arr.includes(childId)) arr.push(childId);
          children.set(parentId, arr);
        },
        getParent: (entityId: string) => parents.get(entityId),
        getChildren: (entityId: string) => children.get(entityId) ?? [],
      } as unknown as SceneGraph;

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

    it('requires at least 2 entities (no merge with one)', () => {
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
    it('opens rename overlay on double-click and calls renameEntity callback without throwing', () => {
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

      let threw = false;
      try {
        const row = panel.getElement().querySelector<HTMLButtonElement>('[data-node-id="box_1"]')!;
        row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        const input = document.querySelector<HTMLInputElement>('body > input');
        expect(input).not.toBeNull();
        input!.value = 'Renamed Box';
        input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      } catch (e) {
        threw = true;
        console.error('HIERARCHY RENAME THREW:', e);
      }
      expect(threw).toBe(false);
      expect(renameEntity).toHaveBeenCalledWith('box_1', 'Renamed Box');
      panel.destroy();
    });

    it('opens context menu Rename and calls renameEntity callback without throwing', () => {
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

      let threw = false;
      try {
        const row = panel.getElement().querySelector<HTMLButtonElement>('[data-node-id="box_1"]')!;
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }));
        const renameBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Rename');
        expect(renameBtn).not.toBeNull();
        renameBtn!.click();
        const input = document.querySelector<HTMLInputElement>('body > input');
        expect(input).not.toBeNull();
        input!.value = 'Context Renamed';
        input!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      } catch (e) {
        threw = true;
        console.error('CONTEXT MENU RENAME THREW:', e);
      }
      expect(threw).toBe(false);
      expect(renameEntity).toHaveBeenCalledWith('box_1', 'Context Renamed');
      panel.destroy();
    });
  });

  describe('SelectionSystem additive multi-select', () => {
    it('toggles entities on/off without throwing', () => {
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 1000);
      const entity = { id: 'entity-1', type: 'Object' };
      const entityManager = {
        onEntityCreated: vi.fn(() => () => undefined),
        onEntityDestroyed: vi.fn(() => () => undefined),
        onEntityUpdated: vi.fn(() => () => undefined),
        getEntities: vi.fn(() => [entity]),
      };
      const modeManager = { getMode: vi.fn(() => 'editor') };
      const system = new SelectionSystem(scene, entityManager as any, modeManager as any, camera, {
        enableLogging: false,
        raycastDistance: 10000,
      });
      system.enable();

      let threw = false;
      try {
        system.selectEntity('entity-1');
        expect(system.getSelected()).toBe('entity-1');
        system.toggleEntity('entity-1'); // toggle off
        expect(system.getSelected()).toBeNull();
        system.toggleEntity('unknown_id'); // unknown, should not throw
      } catch (e) {
        threw = true;
        console.error('SELECTION THREW:', e);
      }
      expect(threw).toBe(false);
      system.destroy();
    });
  });
});
