// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  cloneEditorDocument,
  createEmptyEditorDocument,
  deserializeEditorDocument,
  editorDocumentFromEntities,
  serializeEditorDocument,
  validateEditorDocument,
  type EditorDocument,
} from '../../../client/src/1-kernel/core/editor/EditorDocument';
import { SaveLoadManager } from '../../../client/src/1-kernel/core/SaveLoadManager';
import {
  DeleteEntityCommand,
  EditorCommandBus,
  SpawnEntityCommand,
  TerrainStrokeCommand,
  TransformEntityCommand,
} from '../../../client/src/4-runtime/editor/commands/EditorEntityTransactions';
import { EditorCommandHistory } from '../../../client/src/4-runtime/editor/commands/EditorCommandHistory';
import { EditorViewportProjector } from '../../../client/src/4-runtime/editor/document/EditorViewportProjector';

function sampleDoc(): EditorDocument {
  return editorDocumentFromEntities([
    {
      id: 'e1',
      type: 'prop',
      transform: {
        position: { x: 1, y: 2, z: 3 },
        rotation: { x: 0, y: 0.5, z: 0 },
        scale: { x: 2, y: 2, z: 2 },
      },
      components: {
        render: { data: { assetKey: 'model_rock_large' } },
        prefab: { data: { tags: ['prop', 'cc0'] } },
        editorPlacement: { data: { label: 'Rock A' } },
      },
    },
  ], { levelId: 'lvl1', name: 'Test Level', spawnPoint: [0, 1, 0] });
}

describe('EditorDocument schema', () => {
  it('round-trips serialize -> deserialize deep-equal', () => {
    const doc = sampleDoc();
    expect(deserializeEditorDocument(serializeEditorDocument(doc))).toEqual(doc);
  });

  it('maps assetId/name/tags from ECS components', () => {
    const [entity] = sampleDoc().entities;
    expect(entity.assetId).toBe('model_rock_large');
    expect(entity.name).toBe('Rock A');
    expect(entity.tags).toEqual(['prop', 'cc0']);
    expect(entity.position).toEqual([1, 2, 3]);
  });

  it('rejects NaN transforms, duplicate ids, and bad versions', () => {
    const doc = sampleDoc();
    const nanDoc = { ...doc, entities: [{ ...doc.entities[0], position: [Number.NaN, 0, 0] }] };
    expect(validateEditorDocument(nanDoc).some((e) => e.includes('position'))).toBe(true);
    const dupDoc = { ...doc, entities: [doc.entities[0], doc.entities[0]] };
    expect(validateEditorDocument(dupDoc).some((e) => e.includes('duplicates'))).toBe(true);
    expect(validateEditorDocument({ ...doc, version: 99 }).length).toBeGreaterThan(0);
    expect(() => deserializeEditorDocument(JSON.stringify(nanDoc))).toThrow(/position/);
  });

  it('clone is deep: mutating the clone never touches the source (play snapshot)', () => {
    const doc = sampleDoc();
    const copy = cloneEditorDocument(doc);
    copy.entities[0].position[0] = 999;
    expect(doc.entities[0].position[0]).toBe(1);
  });

  it('SaveLoadManager adapter: document excludes runtime entities, restores entities', () => {
    const live = [
      {
        id: 'prop1', type: 'prop', active: true,
        transform: { position: { x: 1, y: 0, z: 2 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        components: { render: { data: { assetKey: 'model_rock_large' } } },
      },
      {
        id: 'player1', type: 'player', active: true,
        transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        components: { localPlayer: { data: {} } },
      },
    ];
    let restored: unknown[] = [];
    const manager = new SaveLoadManager(
      {
        serialize: () => live,
        clear: () => undefined,
        deserialize: (entities: unknown[]) => { restored = entities; },
        getEntities: () => [],
      } as never,
      {
        getState: () => ({ mode: 'editor' }),
        snapshot: () => ({}),
        reset: () => undefined,
        update: () => ({}),
      } as never,
      null,
      { enableLogging: false },
    );

    const doc = manager.serializeEditorDocument({ levelId: 'lvl' });
    expect(doc.entities.map((e) => e.id)).toEqual(['prop1']);

    const result = manager.deserializeEditorDocument(doc);
    expect(result.entitiesCreated).toBe(1);
    expect(restored).toHaveLength(1);
    expect((restored[0] as { id: string }).id).toBe('prop1');
  });
});

describe('EditorViewportProjector', () => {
  const originalFetch = globalThis.fetch;
  beforeEach(() => {
    globalThis.fetch = vi.fn(async () => new Response('missing', { status: 404 })) as unknown as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('entityRootById count always equals doc.entities.length; transforms come from the doc', () => {
    const parent = new THREE.Group();
    const projector = new EditorViewportProjector(parent);
    const doc = sampleDoc();
    projector.sync(doc);
    expect(projector.count).toBe(doc.entities.length);

    const root = projector.getEntityRoot('e1');
    expect(root).not.toBeNull();
    expect(root!.name).toBe('entity_e1');
    expect(root!.userData.isEditorEntityRoot).toBe(true);
    expect(root!.userData.editorEntityId).toBe('e1');
    expect(root!.position.toArray()).toEqual([1, 2, 3]);
    expect(root!.rotation.y).toBeCloseTo(0.5);
    expect(root!.scale.toArray()).toEqual([2, 2, 2]);
    // Visual lives inside the root, never AS the root.
    expect(root!.getObjectByName('visualContainer')).toBeDefined();

    doc.entities = [];
    projector.sync(doc);
    expect(projector.count).toBe(0);
    expect(parent.children).toHaveLength(0);
  });
});

describe('EditorCommandBus — Spawn -> Move -> Delete -> Undo x3 returns to initial', () => {
  function makeWorld() {
    interface FakeEntity {
      id: string;
      type: string;
      transform: { position: unknown; rotation: unknown; scale: unknown };
      components: Record<string, unknown>;
      setPosition(v: unknown): void;
      setRotation(v: unknown): void;
      setScale(v: unknown): void;
    }
    const entities = new Map<string, FakeEntity>();
    const entityManager = {
      getEntity: (id: string) => entities.get(id) ?? null,
      destroyEntity: (target: string | FakeEntity) => {
        const id = typeof target === 'string' ? target : target.id;
        return entities.delete(id);
      },
      createEntityFromData: (data: { id: string; type: string; transform: FakeEntity['transform']; components: Record<string, unknown> }, preferredId?: string) => {
        const id = preferredId ?? data.id;
        const entity: FakeEntity = {
          id,
          type: data.type,
          transform: JSON.parse(JSON.stringify(data.transform)) as FakeEntity['transform'],
          components: data.components,
          setPosition(v) { this.transform.position = v; },
          setRotation(v) { this.transform.rotation = v; },
          setScale(v) { this.transform.scale = v; },
        };
        entities.set(id, entity);
        return entity;
      },
    };
    return { entities, entityManager };
  }

  it('full sequence leaves the fake world identical to the initial state', () => {
    const { entities, entityManager } = makeWorld();
    const bus = new EditorCommandBus(new EditorCommandHistory(50));
    const services = { entityManager: entityManager as never };

    const data = {
      id: 'e1',
      type: 'prop',
      active: true,
      transform: {
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
      },
      components: {},
    } as never;

    const initial = JSON.stringify([...entities.values()]);
    bus.commit(new SpawnEntityCommand(data, services));
    expect(entities.has('e1')).toBe(true);

    // Gizmo path: live mutation first, command recorded on release.
    const entity = entities.get('e1')!;
    entity.setPosition({ x: 5, y: 0, z: 5 });
    bus.recordCompleted(new TransformEntityCommand('Move', [{
      id: 'e1',
      before: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      after: { position: { x: 5, y: 0, z: 5 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    }], services));

    // Production callers snapshot the entity's CURRENT data at delete time.
    const deleteData = {
      ...(data as never as Record<string, unknown>),
      transform: JSON.parse(JSON.stringify(entity.transform)),
    } as never;
    bus.commit(new DeleteEntityCommand(deleteData, services));
    expect(entities.has('e1')).toBe(false);

    expect(bus.undo()).toBe(true); // delete undone
    expect(entities.get('e1')!.transform.position).toEqual({ x: 5, y: 0, z: 5 });
    expect(bus.undo()).toBe(true); // move undone
    expect(entities.get('e1')!.transform.position).toEqual({ x: 0, y: 0, z: 0 });
    expect(bus.undo()).toBe(true); // spawn undone
    expect(JSON.stringify([...entities.values()])).toBe(initial);

    expect(bus.redo()).toBe(true);
    expect(entities.has('e1')).toBe(true);
  });

  it('TerrainStrokeCommand undoes/redoes a heightfield patch', () => {
    const bus = new EditorCommandBus(new EditorCommandHistory(50));
    const heights = [0, 0, 0];
    const apply = (next: readonly number[]) => { heights.splice(0, heights.length, ...next); };
    const stroke = new TerrainStrokeCommand([0, 0, 0], [0, 2, 0], apply);
    bus.recordCompleted(stroke);
    expect(bus.undo()).toBe(true);
    expect(heights).toEqual([0, 0, 0]);
    expect(bus.redo()).toBe(true);
    expect(heights).toEqual([0, 2, 0]);
    expect(new TerrainStrokeCommand([1], [1], apply).isEmpty()).toBe(true);
  });
});
