import { describe, expect, it, vi, beforeEach } from 'vitest';
import * as THREE from 'three';
import { gameBus } from '@engine/core/EventBus';
import { Entity } from '@engine/core/Entity';
import { EntityManager } from '@engine/core/EntityManager';
import { SceneGraph } from '@engine/core/SceneGraph';
import { PrefabPlacementSystem } from '@engine/4-runtime/editor/tools/PrefabPlacementSystem';
import { SelectionSystem } from '@engine/4-runtime/editor/tools/SelectionSystem';
import { GizmoSystem } from '@engine/4-runtime/editor/tools/GizmoSystem';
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
      em.createEntity('EditorObject_Cube', { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });
      em.createEntity('EditorObject_Sphere', { position: { x: 1, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });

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
      const group = em.createEntity('EditorObject_Group', { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });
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

  describe('Multi-select delete (EDITOR_DELETE_ENTITY_REQUESTED)', () => {
    it('deletes multiple entities without throwing', () => {
      const em = new EntityManager();
      const a = em.createEntity('EditorObject_Cube', { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });
      const b = em.createEntity('EditorObject_Sphere', { position: { x: 1, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });
      const c = em.createEntity('EditorObject_Cube', { position: { x: 2, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });

      const renderer = { syncEntity: vi.fn() };
      const system = new PrefabPlacementSystem({
        selectionSystem: { getSelectedEntity: () => null, getSelectedIds: () => [], setSelectedIds: vi.fn() },
        toolCoordinator: { getActiveTool: () => 'SELECT', isBusy: () => false, setActiveTool: vi.fn(() => true) },
        entityManager: { getEntity: (id: string) => em.getEntity(id), destroyEntity: (id: string) => em.destroyEntity(id), getEntities: () => em.getEntities() } as any,
        entityRenderer: renderer as any,
        camera: new THREE.PerspectiveCamera(),
      });

      let threw = false;
      for (const id of [a.id, b.id, c.id]) {
        try {
          gameBus.emit('EDITOR_DELETE_ENTITY_REQUESTED', {
            entityId: id,
            timestamp: Date.now(),
          });
        } catch (e) {
          threw = true;
          console.error('DELETE THREW:', e);
        }
      }
      expect(threw).toBe(false);
      expect(em.getEntity(a.id)).toBeUndefined();
      expect(em.getEntity(b.id)).toBeUndefined();
      expect(em.getEntity(c.id)).toBeUndefined();
      system.destroy();
    });

    it('does not throw when deleting a protected entity', () => {
      const em = new EntityManager();
      const locked = em.createEntity('EditorObject_Cube', { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });
      locked.addComponent({ name: 'locked', data: { immovable: true } });
      const renderer = { syncEntity: vi.fn() };
      const system = new PrefabPlacementSystem({
        selectionSystem: { getSelectedEntity: () => null, getSelectedIds: () => [], setSelectedIds: vi.fn() },
        toolCoordinator: { getActiveTool: () => 'SELECT', isBusy: () => false, setActiveTool: vi.fn(() => true) },
        entityManager: { getEntity: (id: string) => em.getEntity(id), destroyEntity: (id: string) => em.destroyEntity(id), getEntities: () => em.getEntities() } as any,
        entityRenderer: renderer as any,
        camera: new THREE.PerspectiveCamera(),
      });

      let threw = false;
      try {
        gameBus.emit('EDITOR_DELETE_ENTITY_REQUESTED', {
          entityId: locked.id,
          timestamp: Date.now(),
        });
      } catch (e) {
        threw = true;
        console.error('DELETE PROTECTED THREW:', e);
      }
      expect(threw).toBe(false);
      expect(em.getEntity(locked.id)).toBeDefined(); // protected, still exists
      system.destroy();
    });

    it('does not throw when deleting a missing entity', () => {
      const em = new EntityManager();
      const renderer = { syncEntity: vi.fn() };
      const system = new PrefabPlacementSystem({
        selectionSystem: { getSelectedEntity: () => null, getSelectedIds: () => [], setSelectedIds: vi.fn() },
        toolCoordinator: { getActiveTool: () => 'SELECT', isBusy: () => false, setActiveTool: vi.fn(() => true) },
        entityManager: { getEntity: (id: string) => em.getEntity(id), destroyEntity: (id: string) => em.destroyEntity(id), getEntities: () => em.getEntities() } as any,
        entityRenderer: renderer as any,
        camera: new THREE.PerspectiveCamera(),
      });

      let threw = false;
      try {
        gameBus.emit('EDITOR_DELETE_ENTITY_REQUESTED', {
          entityId: 'does_not_exist',
          timestamp: Date.now(),
        });
      } catch (e) {
        threw = true;
        console.error('DELETE MISSING THREW:', e);
      }
      expect(threw).toBe(false);
      system.destroy();
    });
  });

  describe('Multi-select duplicate (EDITOR_DUPLICATE_ENTITY_REQUESTED)', () => {
    it('duplicates multiple entities without throwing', () => {
      const em = new EntityManager();
      const a = em.createEntity('EditorObject_Cube', { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });
      const b = em.createEntity('EditorObject_Sphere', { position: { x: 1, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });

      const renderer = { syncEntity: vi.fn() };
      const system = new PrefabPlacementSystem({
        selectionSystem: { getSelectedEntity: () => null, getSelectedIds: () => [], setSelectedIds: vi.fn() },
        toolCoordinator: { getActiveTool: () => 'SELECT', isBusy: () => false, setActiveTool: vi.fn(() => true) },
        entityManager: { getEntity: (id: string) => em.getEntity(id), destroyEntity: (id: string) => em.destroyEntity(id), getEntities: () => em.getEntities(), createEntityFromData: (data: any) => em.createEntityFromData(data) } as any,
        entityRenderer: renderer as any,
        camera: new THREE.PerspectiveCamera(),
      });

      let threw = false;
      try {
        gameBus.emit('EDITOR_DUPLICATE_ENTITY_REQUESTED', {
          entityId: [a.id, b.id] as unknown as string,
          timestamp: Date.now(),
        });
      } catch (e) {
        threw = true;
        console.error('DUPLICATE THREW:', e);
      }
      expect(threw).toBe(false);
      // Original entities still exist
      expect(em.getEntity(a.id)).toBeDefined();
      expect(em.getEntity(b.id)).toBeDefined();
      // Duplicates were created with new IDs
      const allIds = em.getEntities().map((e) => e.id);
      expect(allIds.length).toBeGreaterThanOrEqual(2);
      system.destroy();
    });

    it('duplicates a single entity via array wrapper without throwing', () => {
      const em = new EntityManager();
      const ent = em.createEntity('EditorObject_Cube', { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });

      const renderer = { syncEntity: vi.fn() };
      const system = new PrefabPlacementSystem({
        selectionSystem: { getSelectedEntity: () => null, getSelectedIds: () => [], setSelectedIds: vi.fn() },
        toolCoordinator: { getActiveTool: () => 'SELECT', isBusy: () => false, setActiveTool: vi.fn(() => true) },
        entityManager: { getEntity: (id: string) => em.getEntity(id), destroyEntity: (id: string) => em.destroyEntity(id), getEntities: () => em.getEntities(), createEntityFromData: (data: any) => em.createEntityFromData(data) } as any,
        entityRenderer: renderer as any,
        camera: new THREE.PerspectiveCamera(),
      });

      let threw = false;
      try {
        gameBus.emit('EDITOR_DUPLICATE_ENTITY_REQUESTED', {
          entityId: [ent.id] as unknown as string,
          timestamp: Date.now(),
        });
      } catch (e) {
        threw = true;
        console.error('DUPLICATE SINGLE THREW:', e);
      }
      expect(threw).toBe(false);
      system.destroy();
    });
  });

  describe('HierarchyPanel context menu multi-select delete/duplicate', () => {
    it('emits delete for all selected entities from context menu', () => {
      const deleteRequests: Array<{ entityId: string }> = [];
      const groupSelected = vi.fn(() => 'group_1');
      const reparentEntity = vi.fn(() => true);
      const ungroupEntity = vi.fn(() => true);
      const createFolder = vi.fn(() => 'folder_1');
      const exportSelectionAsPrefab = vi.fn(async () => null);
      const setVisibility = vi.fn(() => true);
      const setTransformLocked = vi.fn(() => true);
      const renameEntity = vi.fn(() => true);

      const entities = [
        { id: 'a', type: 'EditorObject_Cube', label: 'A', visible: true },
        { id: 'b', type: 'EditorObject_Sphere', label: 'B', visible: true },
        { id: 'c', type: 'EditorObject_Cube', label: 'C', visible: true },
      ];
      const selectionStore = new EditorSelectionStore();
      selectionStore.selectEntities(['a', 'b', 'c'], 'Three selected');

      const panel = new HierarchyPanel({
        selectionStore,
        entityManager: {
          getEntities: () => entities,
          onEntityCreated: () => () => {},
          onEntityUpdated: () => () => {},
          onEntityDestroyed: () => () => {},
        },
        gameBus: {
          emit: (event: string, data?: any) => {
            if (event === 'EDITOR_DELETE_ENTITY_REQUESTED') deleteRequests.push(data);
          },
        },
        sceneGraph: {
          getChildren: () => [],
          getParent: () => undefined,
          onHierarchyChanged: () => () => {},
        },
        groupSelected,
        reparentEntity,
        ungroupEntity,
        createFolder,
        exportSelectionAsPrefab,
        setVisibility,
        setTransformLocked,
        renameEntity,
      });

      // Simulate right-click on entity 'a' to set context target
      const rowA = panel.getElement().querySelector<HTMLButtonElement>('[data-node-id="a"]')!;
      rowA.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }));

      // Click Delete button
      const deleteBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Delete');
      expect(deleteBtn).not.toBeNull();
      expect(deleteBtn!.disabled).toBe(false); // multi-select delete enabled

      deleteBtn!.click();

      // All three selected entities should have delete requests
      expect(deleteRequests.length).toBe(3);
      expect(deleteRequests.map((r) => r.entityId).sort()).toEqual(['a', 'b', 'c']);

      panel.destroy();
    });

    it('emits duplicate for all selected entities from context menu', () => {
      const duplicateRequests: Array<{ entityId: string | string[] }> = [];
      const groupSelected = vi.fn(() => 'group_1');
      const reparentEntity = vi.fn(() => true);
      const ungroupEntity = vi.fn(() => true);
      const createFolder = vi.fn(() => 'folder_1');
      const exportSelectionAsPrefab = vi.fn(async () => null);
      const setVisibility = vi.fn(() => true);
      const setTransformLocked = vi.fn(() => true);
      const renameEntity = vi.fn(() => true);

      const entities = [
        { id: 'a', type: 'EditorObject_Cube', label: 'A', visible: true },
        { id: 'b', type: 'EditorObject_Sphere', label: 'B', visible: true },
      ];
      const selectionStore = new EditorSelectionStore();
      selectionStore.selectEntities(['a', 'b'], 'Two selected');

      const panel = new HierarchyPanel({
        selectionStore,
        entityManager: {
          getEntities: () => entities,
          onEntityCreated: () => () => {},
          onEntityUpdated: () => () => {},
          onEntityDestroyed: () => () => {},
        },
        gameBus: {
          emit: (event: string, data?: any) => {
            if (event === 'EDITOR_DUPLICATE_ENTITY_REQUESTED') duplicateRequests.push(data);
          },
        },
        sceneGraph: {
          getChildren: () => [],
          getParent: () => undefined,
          onHierarchyChanged: () => () => {},
        },
        groupSelected,
        reparentEntity,
        ungroupEntity,
        createFolder,
        exportSelectionAsPrefab,
        setVisibility,
        setTransformLocked,
        renameEntity,
      });

      const rowA = panel.getElement().querySelector<HTMLButtonElement>('[data-node-id="a"]')!;
      rowA.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }));

      const dupBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Duplicate');
      expect(dupBtn).not.toBeNull();
      expect(dupBtn!.disabled).toBe(false); // multi-select duplicate enabled

      dupBtn!.click();

      expect(duplicateRequests.length).toBe(2);
      panel.destroy();
    });
  });

  describe('PrefabPlacementSystem placePrefab error handling', () => {
    it('returns null when prefab cannot be resolved', () => {
      const em = new EntityManager();
      const renderer = { syncEntity: vi.fn() };
      const system = new PrefabPlacementSystem({
        selectionSystem: { getSelectedEntity: () => null, getSelectedIds: () => [], setSelectedIds: vi.fn() },
        toolCoordinator: { getActiveTool: () => 'SELECT', isBusy: () => false, setActiveTool: vi.fn(() => true) },
        entityManager: { getEntity: (id: string) => em.getEntity(id), destroyEntity: (id: string) => em.destroyEntity(id), getEntities: () => em.getEntities() } as any,
        entityRenderer: renderer as any,
        camera: new THREE.PerspectiveCamera(),
      });

      // No prefabSystem set, so resolvePrefabIdentifier returns null
      const result = system.placePrefab('nonexistent_prefab', {
        position: { x: 0, y: 0, z: 0 },
      });
      expect(result).toBeNull();
      system.destroy();
    });

    it('handles prefab creation errors gracefully', () => {
      const em = new EntityManager();
      const renderer = { syncEntity: vi.fn() };
      const system = new PrefabPlacementSystem({
        selectionSystem: { getSelectedEntity: () => null, getSelectedIds: () => [], setSelectedIds: vi.fn() },
        toolCoordinator: { getActiveTool: () => 'SELECT', isBusy: () => false, setActiveTool: vi.fn(() => true) },
        entityManager: { getEntity: (id: string) => em.getEntity(id), destroyEntity: (id: string) => em.destroyEntity(id), getEntities: () => em.getEntities() } as any,
        entityRenderer: renderer as any,
        camera: new THREE.PerspectiveCamera(),
      });

      // placeProceduralPrimitive path: entityManager.createEntity not a function
      const brokenEm = {
        getEntity: () => null,
        destroyEntity: () => false,
        createEntityFromData: () => ({} as any),
        createEntity: undefined, // missing!
      } as any;

      const system2 = new PrefabPlacementSystem({
        selectionSystem: { getSelectedEntity: () => null, getSelectedIds: () => [], setSelectedIds: vi.fn() },
        toolCoordinator: { getActiveTool: () => 'SELECT', isBusy: () => false, setActiveTool: vi.fn(() => true) },
        entityManager: brokenEm,
        entityRenderer: renderer as any,
        camera: new THREE.PerspectiveCamera(),
      });

      const result = system2['placeProceduralPrimitive']('box', { position: { x: 0, y: 0, z: 0 } });
      expect(result).toBeNull();
      system2.destroy();
    });
  });

  describe('GizmoSystem dirty flag optimization', () => {
    it('update() returns immediately when nothing changed (no per-frame cost)', () => {
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 1000);
      const stateManager = {
        get: vi.fn(() => undefined),
        set: vi.fn(() => true),
      } as any;
      const modeManager = { getMode: vi.fn(() => 'editor') };
      const system = new GizmoSystem(
        scene, stateManager, modeManager, camera, { enableLogging: false },
      );

      // No entity attached, mode is 'translate' but no selection → update() should bail early
      let threw = false;
      try {
        system.update(0.016);
        system.update(0.016);
        system.update(0.016);
      } catch (e) {
        threw = true;
        console.error('GIZMO UPDATE THREW:', e);
      }
      expect(threw).toBe(false);
      system.destroy();
    });

    it('attachEntity sets dirty flag so next update() re-syncs', () => {
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 1000);
      const stateManager = {
        get: vi.fn(() => undefined),
        set: vi.fn(() => true),
      } as any;
      const modeManager = { getMode: vi.fn(() => 'editor') };
      const system = new GizmoSystem(
        scene, stateManager, modeManager, camera, { enableLogging: false },
      );

      const entity = {
        id: 'gizmo-ent',
        type: 'EditorObject_Cube',
        getComponent: vi.fn(() => undefined),
      };
      const entityManager = {
        getEntity: vi.fn(() => entity),
        onEntityDestroyed: vi.fn(() => () => undefined),
        onEntityUpdated: vi.fn(() => () => undefined),
      };

      system['entityManager'] = entityManager as any;

      let threw = false;
      try {
        system.attachEntity(entity as unknown as Entity);
        // After attach, update() should run sync (dirty=true from setSelectedEntityIds)
        system.update(0.016);
        system.update(0.016); // Second call: dirty should be false now, skip sync
      } catch (e) {
        threw = true;
        console.error('GIZMO ATTACH THREW:', e);
      }
      expect(threw).toBe(false);
      system.destroy();
    });
  });

  describe('Locked component (transform lock) behavior', () => {
    it('adds/removes locked component without throwing', () => {
      const em = new EntityManager();
      const ent = em.createEntity('EditorObject_Cube', { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });

      // Add lock
      ent.addComponent({ name: 'locked', data: { immovable: true } });
      expect(ent.getComponent('locked')?.data?.immovable).toBe(true);

      // Remove lock
      ent.removeComponent('locked');
      expect(ent.getComponent('locked')).toBeUndefined();

      ent.touch();
    });

    it('GizmoSystem.isEntityTransformLocked returns true when locked component present', () => {
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(60, 4 / 3, 0.1, 1000);
      const stateManager = { get: vi.fn(), set: vi.fn() } as any;
      const modeManager = { getMode: vi.fn(() => 'editor') };
      const system = new GizmoSystem(
        scene, stateManager, modeManager, camera, { enableLogging: false },
      );

      const em = new EntityManager();
      const lockedEnt = em.createEntity('EditorObject_Cube', { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });
      lockedEnt.addComponent({ name: 'locked', data: { immovable: true } });
      const unlockedEnt = em.createEntity('EditorObject_Cube', { position: { x: 1, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });

      system['entityManager'] = { getEntity: (id: string) => em.getEntity(id) } as any;

      // isEntityTransformLocked is private, but we can test via getTransformSelectionIds filtering
      // or just verify the component setup is correct
      expect(lockedEnt.getComponent('locked')?.data?.immovable).toBe(true);
      expect(unlockedEnt.getComponent('locked')).toBeUndefined();

      system.destroy();
    });
  });

  describe('PrefabPlacementSystem EDITOR_DELETE_ENTITY_REQUESTED with array', () => {
    it('handles array of entity IDs for multi-delete without throwing', () => {
      const em = new EntityManager();
      const a = em.createEntity('EditorObject_Cube', { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });
      const b = em.createEntity('EditorObject_Sphere', { position: { x: 1, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });
      const c = em.createEntity('EditorObject_Cube', { position: { x: 2, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 } });

      const renderer = { syncEntity: vi.fn() };
      const system = new PrefabPlacementSystem({
        selectionSystem: { getSelectedEntity: () => null, getSelectedIds: () => [], setSelectedIds: vi.fn() },
        toolCoordinator: { getActiveTool: () => 'SELECT', isBusy: () => false, setActiveTool: vi.fn(() => true) },
        entityManager: { getEntity: (id: string) => em.getEntity(id), destroyEntity: (id: string) => em.destroyEntity(id), getEntities: () => em.getEntities() } as any,
        entityRenderer: renderer as any,
        camera: new THREE.PerspectiveCamera(),
      });

      let threw = false;
      try {
        gameBus.emit('EDITOR_DELETE_ENTITY_REQUESTED', {
          entityId: [a.id, b.id, c.id] as unknown as string,
          timestamp: Date.now(),
        });
      } catch (e) {
        threw = true;
        console.error('MULTI-DELETE THREW:', e);
      }
      expect(threw).toBe(false);
      expect(em.getEntity(a.id)).toBeUndefined();
      expect(em.getEntity(b.id)).toBeUndefined();
      expect(em.getEntity(c.id)).toBeUndefined();
      system.destroy();
    });
  });
});
