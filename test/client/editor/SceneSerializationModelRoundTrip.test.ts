/**
 * Scene serialization round-trip: an entity authored with a model reference
 * (`assetKey` inside its `render` component data) survives save→load with the
 * reference intact.
 *
 * THE DEFECT THIS GUARDS
 * ----------------------
 * If `serializeScene`/`deserializeScene` drop or fail to restore the `render`
 * component's `assetKey`, a reloaded map draws entities as grey wireframes or
 * loses their model reference entirely — silently, because nothing validates
 * the reference on load.
 *
 * HOW IT IS MEASURED
 * ------------------
 * A `SceneSerializationSystem` is driven through stub adapters. An entity with
 * `editorPlacement.serialize === true` (so it is collectible) and a `render`
 * component carrying `assetKey` is serialized via `serializeScene('object')`,
 * then deserialized via `deserializeScene`. The recreated entity's `render`
 * component must still carry the same `assetKey`.
 */

import { describe, expect, it, vi } from 'vitest';
import { SceneSerializationSystem } from '@engine/4-runtime/editor/SceneSerializationSystem';
import type { Entity } from '@engine/1-kernel/core/Entity';
import type { SerializedSceneMap } from '@engine/4-runtime/editor/SceneSerializationSystem';

function makeMockEntity(
  id: string,
  type: string,
  components: Record<string, { data: unknown }>,
): Entity {
  const comps = Object.entries(components).map(([name, { data }]) => ({
    name,
    data,
  }));
  return {
    id,
    type,
    active: true,
    getComponent: (name: string) => {
      const c = comps.find((c) => c.name === name);
      return c ? { name, data: c.data } : undefined;
    },
    hasComponent: (name: string) => comps.some((c) => c.name === name),
    getComponents: () => [...comps],
    getPosition: () => ({ x: 1, y: 0, z: 2 }),
    getRotation: () => ({ x: 0, y: 0, z: 0 }),
    getScale: () => ({ x: 1, y: 1, z: 1 }),
    setPosition: vi.fn(),
    setRotation: vi.fn(),
    setScale: vi.fn(),
    addComponent: vi.fn(),
  } as unknown as Entity;
}

interface CapturedEntity extends Entity {
  _captured: Array<{ name: string; data: unknown }>;
}

function makeRecreatedEntity(): CapturedEntity {
  const added: Array<{ name: string; data: unknown }> = [];
  return {
    id: 'recreated',
    type: 'Prop',
    active: true,
    getComponent: () => undefined,
    hasComponent: () => false,
    getComponents: () => [],
    getPosition: () => ({ x: 0, y: 0, z: 0 }),
    getRotation: () => ({ x: 0, y: 0, z: 0 }),
    getScale: () => ({ x: 1, y: 1, z: 1 }),
    setPosition: vi.fn(),
    setRotation: vi.fn(),
    setScale: vi.fn(),
    addComponent: (component: { name: string; data: unknown }) => {
      added.push(component);
    },
    _captured: added,
  } as unknown as CapturedEntity;
}

describe('scene serialization preserves model references', () => {
  it('entity with assetKey in render component survives serialize→deserialize', () => {
    const assetKey = 'tiki_witchdoctor';
    const sourceEntity = makeMockEntity('ent_1', 'Prop', {
      editorPlacement: { data: { serialize: true } },
      render: { data: { meshType: 'custom', color: 0xffffff, geometry: { assetKey } } },
    });

    const recreated = makeRecreatedEntity();
    const entityManager = {
      getEntities: () => [sourceEntity],
      createEntity: () => recreated,
      destroyEntity: () => true,
    } as any;
    const entityRenderer = { syncEntity: vi.fn() } as any;
    const prefabPlacementSystem = {
      placePrefab: () => null,
      finalizePlacedEntity: vi.fn(),
    } as any;

    const system = new SceneSerializationSystem({
      entityManager,
      entityRenderer,
      prefabPlacementSystem,
      prefabSystem: null,
    });
    system.init({} as any);

    const map = system.serializeScene('object') as SerializedSceneMap;
    expect(map.entities).toHaveLength(1);
    const entry = map.entities[0];
    expect(entry.kind).toBe('entity');
    expect(entry.components.render).toBeDefined();
    expect(
      (entry.components.render as Record<string, unknown>).geometry,
    ).toBeDefined();
    expect(
      ((entry.components.render as Record<string, unknown>).geometry as Record<
        string,
        unknown
      >).assetKey,
    ).toBe(assetKey);

    const result = system.deserializeScene(map);
    expect(result.recreated).toBe(1);

    const renderComponent = recreated._captured.find((c) => c.name === 'render');
    expect(renderComponent).toBeDefined();
    const renderData = renderComponent!.data as Record<string, unknown>;
    expect(renderData.geometry).toBeDefined();
    expect((renderData.geometry as Record<string, unknown>).assetKey).toBe(
      assetKey,
    );
  });

  it('entity without any model reference round-trips without throwing', () => {
    const sourceEntity = makeMockEntity('ent_2', 'Prop', {
      editorPlacement: { data: { serialize: true } },
    });

    const recreated = makeRecreatedEntity();
    const entityManager = {
      getEntities: () => [sourceEntity],
      createEntity: () => recreated,
      destroyEntity: () => true,
    } as any;
    const entityRenderer = { syncEntity: vi.fn() } as any;
    const prefabPlacementSystem = {
      placePrefab: () => null,
      finalizePlacedEntity: vi.fn(),
    } as any;

    const system = new SceneSerializationSystem({
      entityManager,
      entityRenderer,
      prefabPlacementSystem,
      prefabSystem: null,
    });
    system.init({} as any);

    const map = system.serializeScene('object') as SerializedSceneMap;
    expect(map.entities).toHaveLength(1);

    expect(() => system.deserializeScene(map)).not.toThrow();
    expect(recreated._captured.length).toBeGreaterThan(0);
  });
});
