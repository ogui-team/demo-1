import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import * as THREE from 'three';
import { StaticLevelHierarchyMarkers } from '@engine/4-runtime/runtime/StaticLevelHierarchyMarkers';

interface FakeEntity {
  id: string;
  type: string;
  components: Map<string, Record<string, unknown>>;
  addComponent(component: { name: string; data: Record<string, unknown> }): void;
  touch(): void;
}

function createFakeEntityManager(): {
  manager: {
    createEntity: (type: string) => FakeEntity | null;
    destroyEntity: (id: string) => boolean;
  };
  entities: Map<string, FakeEntity>;
} {
  const entities = new Map<string, FakeEntity>();
  let counter = 0;
  return {
    entities,
    manager: {
      createEntity: (type: string) => {
        counter += 1;
        const entity: FakeEntity = {
          id: `entity-${counter}`,
          type,
          components: new Map(),
          addComponent(component) {
            this.components.set(component.name, component.data);
          },
          touch() {
            /* no-op */
          },
        };
        entities.set(entity.id, entity);
        return entity;
      },
      destroyEntity: (id: string) => entities.delete(id),
    },
  };
}

/**
 * Builds a level group whose meshes carry `staticLevelCategory`, which is what
 * `summarizeGroup` projects into ECS marker rows.
 */
function createLevelGroup(categories: Array<{ name: string; category: string }>): THREE.Group {
  const group = new THREE.Group();
  group.name = 'Aurelia Frontier';
  group.userData.staticLevelLabel = 'Aurelia Frontier';
  for (const { name, category } of categories) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    mesh.name = name;
    mesh.userData.staticLevelCategory = category;
    group.add(mesh);
  }
  return group;
}

describe('StaticLevelHierarchyMarkers hierarchy nesting', () => {
  let reparentEntity: Mock<(entityId: string, parentId: string) => void>;

  beforeEach(() => {
    vi.clearAllMocks();
    reparentEntity = vi.fn();
  });

  it('parents every category marker under the single level marker', () => {
    const { manager, entities } = createFakeEntityManager();
    const markers = new StaticLevelHierarchyMarkers({
      getEntityManager: () => manager,
      notifyHierarchyChanged: () => {},
      reparentEntity,
    });

    markers.registerLevelGroup(createLevelGroup([
      { name: 'Tree_0', category: 'Trees' },
      { name: 'Rock_0', category: 'Rocks' },
      { name: 'Rock_1', category: 'Rocks' },
      { name: 'Well_0', category: 'Buildings' },
    ]));

    const all = [...entities.values()];
    const levelMarkers = all.filter((entity) => entity.components.get('staticLevelMarker')
      && (entity.components.get('staticLevelMarker') as { category: string }).category === 'Level');
    const categoryMarkers = all.filter((entity) => entity.components.get('staticLevelMarker')
      && (entity.components.get('staticLevelMarker') as { category: string }).category !== 'Level');

    // Exactly one level root, and every category nested beneath it.
    expect(levelMarkers).toHaveLength(1);
    expect(categoryMarkers.length).toBeGreaterThan(1);
    expect(reparentEntity).toHaveBeenCalledTimes(categoryMarkers.length);

    const levelId = levelMarkers[0].id;
    for (const category of categoryMarkers) {
      expect(reparentEntity).toHaveBeenCalledWith(category.id, levelId);
    }
  });

  it('leaves markers unparented when no reparent callback is supplied', () => {
    const { manager, entities } = createFakeEntityManager();
    const markers = new StaticLevelHierarchyMarkers({
      getEntityManager: () => manager,
      notifyHierarchyChanged: () => {},
    });

    expect(() => markers.registerLevelGroup(createLevelGroup([
      { name: 'Tree_0', category: 'Trees' },
      { name: 'Well_0', category: 'Buildings' },
    ]))).not.toThrow();
    expect(entities.size).toBeGreaterThan(1);
  });

  it('still creates the category rows when a single reparent throws', () => {
    const { manager, entities } = createFakeEntityManager();
    const markers = new StaticLevelHierarchyMarkers({
      getEntityManager: () => manager,
      notifyHierarchyChanged: () => {},
      reparentEntity: vi.fn(() => {
        throw new Error('scene graph unavailable');
      }),
    });

    expect(() => markers.registerLevelGroup(createLevelGroup([
      { name: 'Tree_0', category: 'Trees' },
      { name: 'Well_0', category: 'Buildings' },
    ]))).not.toThrow();
    expect(entities.size).toBeGreaterThan(1);
  });
});
