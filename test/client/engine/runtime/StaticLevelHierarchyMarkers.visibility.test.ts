import { beforeEach, describe, expect, it, vi } from 'vitest';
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
 * The eye on a static-level row. Two silent breaks, both locked here:
 *
 * 1. The category marker was registered under its DISPLAY label
 *    (`Trees (2)`), but `setMarkerVisible` matched against the raw
 *    `userData.staticLevelCategory` (`Trees`) — so the eye was a no-op on
 *    every multi-mesh category (Trees, Rocks, Roads, towns, prop buckets).
 * 2. The top-level "(Static Geometry)" row was never registered at all, so
 *    its eye fell through to the entity branch, where a marker with no mesh
 *    of its own could do nothing.
 */
describe('StaticLevelHierarchyMarkers visibility toggle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function setup(categories: Array<{ name: string; category: string }>) {
    const { manager, entities } = createFakeEntityManager();
    const markers = new StaticLevelHierarchyMarkers({
      getEntityManager: () => manager,
      notifyHierarchyChanged: () => {},
    });
    const group = new THREE.Group();
    group.name = 'Frontier';
    group.userData.staticLevelLabel = 'Frontier';
    const meshes: THREE.Mesh[] = [];
    for (const { name, category } of categories) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
      mesh.name = name;
      mesh.userData.staticLevelCategory = category;
      group.add(mesh);
      meshes.push(mesh);
    }
    markers.registerLevelGroup(group);
    return { markers, entities, meshes };
  }

  it('hides every mesh of a MULTI-mesh category through its marker row', () => {
    const { markers, entities, meshes } = setup([
      { name: 'Tree_0', category: 'Trees' },
      { name: 'Tree_1', category: 'Trees' },
      { name: 'Rock_0', category: 'Rocks' },
    ]);
    const treesMarker = [...entities.values()].find((entity) => {
      const data = entity.components.get('staticLevelMarker') as { category?: string } | undefined;
      return data?.category === 'Trees';
    });
    expect(treesMarker).toBeDefined();

    // With the label-as-key bug this returned false and hid nothing.
    expect(markers.setMarkerVisible(treesMarker!.id, false)).toBe(true);
    expect(meshes[0].visible).toBe(false);
    expect(meshes[1].visible).toBe(false);
    expect(meshes[0].userData.editorHidden).toBe(true);
    expect(meshes[1].userData.editorHidden).toBe(true);
    // Only the Trees row was toggled.
    expect(meshes[2].visible).toBe(true);

    expect(markers.setMarkerVisible(treesMarker!.id, true)).toBe(true);
    expect(meshes[0].visible).toBe(true);
    expect(meshes[1].visible).toBe(true);
    expect(meshes[0].userData.editorHidden).toBe(false);
  });

  it('hides the whole level through the top-level row', () => {
    const { markers, entities, meshes } = setup([
      { name: 'Tree_0', category: 'Trees' },
      { name: 'Rock_0', category: 'Rocks' },
    ]);
    const levelMarker = [...entities.values()].find((entity) => {
      const data = entity.components.get('staticLevelMarker') as { category?: string } | undefined;
      return data?.category === 'Level';
    });
    expect(levelMarker).toBeDefined();

    // The level row was never registered in the marker→category map, so its
    // eye fell through to the entity branch and did nothing.
    expect(markers.setMarkerVisible(levelMarker!.id, false)).toBe(true);
    expect(meshes.every((mesh) => mesh.visible === false)).toBe(true);
    expect(meshes[0].userData.editorHidden).toBe(true);

    expect(markers.setMarkerVisible(levelMarker!.id, true)).toBe(true);
    expect(meshes.every((mesh) => mesh.visible === true)).toBe(true);
  });

  it('leaves a force-hidden mesh hidden when the row is shown again', () => {
    const { markers, entities, meshes } = setup([
      { name: 'Tree_0', category: 'Trees' },
    ]);
    const treesMarker = [...entities.values()].find((entity) => {
      const data = entity.components.get('staticLevelMarker') as { category?: string } | undefined;
      return data?.category === 'Trees';
    })!;
    markers.setMarkerVisible(treesMarker.id, false);
    meshes[0].userData.forceHidden = true;
    markers.setMarkerVisible(treesMarker.id, true);
    expect(meshes[0].visible).toBe(false);
  });
});
