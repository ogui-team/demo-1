import { describe, expect, it, vi } from 'vitest';
import { EntityManager } from '@engine/1-kernel/core/EntityManager';
import { SceneSerializationSystem } from '@engine/4-runtime/editor/SceneSerializationSystem';

describe('editor scene runtime-player exclusion', () => {
  it('round-trips authored lights/spawns without saving player-attached lights', () => {
    const entityManager = new EntityManager();
    const serializer = new SceneSerializationSystem({
      entityManager,
      entityRenderer: { syncEntity: vi.fn() } as any,
      prefabPlacementSystem: { finalizePlacedEntity: vi.fn((entity: ReturnType<EntityManager['createEntity']>) => {
        entity.addComponent({ name: 'editorPlacement', data: { serialize: true } });
      }) } as any,
    });
    const light = entityManager.createEntity('AuthoredLight');
    light.addComponent({ name: 'light', data: { type: 'point' } });
    const spawn = entityManager.createEntity('PlayerSpawnPoint');
    spawn.addComponent({ name: 'editorPlacement', data: { serialize: true } });
    const player = entityManager.createEntity('player');
    player.addComponent({ name: 'prefab', data: { prefabName: 'player_v1' } });
    player.addComponent({ name: 'localPlayer', data: { playerId: 'local' } });
    player.addComponent({ name: 'light', data: { type: 'spot' } });
    player.addComponent({ name: 'editorPlacement', data: { serialize: true, kind: 'light' } });
    const customPawn = entityManager.createEntity('CustomPawn');
    customPawn.addComponent({ name: 'dodPlayerAvatar', data: {} });
    customPawn.addComponent({ name: 'light', data: { type: 'point' } });
    const marker = entityManager.createEntity('EditorPlayerMarker');
    marker.addComponent({ name: 'editorPlacement', data: { serialize: true } });
    const transientLight = entityManager.createEntity('TransientLight');
    transientLight.addComponent({ name: 'light', data: {} });
    transientLight.addComponent({ name: 'editorPlacement', data: { serialize: false } });

    const saved = serializer.serializeScene('object');
    expect(saved.entityCount).toBe(2);
    expect(saved.entities.map(entry => entry.entityType).sort()).toEqual(['AuthoredLight', 'PlayerSpawnPoint']);
    expect(saved.entities.some(entry => entry.prefabId === 'player_v1')).toBe(false);
    for (const entity of [...entityManager.getEntities()]) entityManager.destroyEntity(entity.id);

    // An old buffer may already contain a player mislabeled as a light.
    saved.entities.push({ ...saved.entities[0], sourceEntityId: 'legacy-pawn', entityType: 'player', kind: 'light', components: { localPlayer: {}, light: {} } });
    const restored = serializer.deserializeScene(saved);
    expect(restored.recreated).toBe(2);
    expect(entityManager.getEntities().map(entity => entity.type).sort()).toEqual(['AuthoredLight', 'PlayerSpawnPoint']);
    expect(serializer.serializeScene('object').entityCount).toBe(2);
  });

  it('preserves source entity ids for prefab restores when placement supports preferred ids', () => {
    const entityManager = new EntityManager();
    const recreatedIds: string[] = [];
    const prefabPlacementSystem = {
      placePrefab: vi.fn((prefabId: string, options?: { entityId?: string; position?: { x: number; y: number; z: number }; rotation?: { x: number; y: number; z: number }; scale?: { x: number; y: number; z: number } }) => {
        const transform = {
          position: options?.position ?? { x: 0, y: 0, z: 0 },
          rotation: options?.rotation ?? { x: 0, y: 0, z: 0 },
          scale: options?.scale ?? { x: 1, y: 1, z: 1 },
        };
        const entity = options?.entityId
          ? entityManager.createEntityFromData({ id: options.entityId, type: 'PrefabInstance', active: true, transform, components: {} }, options.entityId)
          : entityManager.createEntity('PrefabInstance', transform);
        entity.addComponent({ name: 'prefab', data: { prefabId } });
        entity.addComponent({ name: 'editorPlacement', data: { serialize: true, prefabId } });
        recreatedIds.push(entity.id);
        return entity;
      }),
      finalizePlacedEntity: vi.fn(),
    } as any;

    const serializer = new SceneSerializationSystem({
      entityManager,
      entityRenderer: { syncEntity: vi.fn() } as any,
      prefabPlacementSystem,
    });

    const map = {
      version: 'editor-scene-v1',
      savedAt: 1,
      entityCount: 1,
      entities: [{
        sourceEntityId: 'prefab_keep_me',
        kind: 'prefab',
        entityType: 'PrefabInstance',
        prefabId: 'GrassPatch',
        authority: 'local',
        transform: { position: { x: 2, y: 0, z: -3 }, rotation: { x: 0, y: 0.5, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        components: { prefab: { prefabId: 'GrassPatch' }, editorPlacement: { serialize: true, prefabId: 'GrassPatch' } },
      }],
    } as any;

    const result = serializer.deserializeScene(map);
    expect(result.recreated).toBe(1);
    expect(recreatedIds).toEqual(['prefab_keep_me']);
    expect(entityManager.getEntities().map((entity) => entity.id)).toEqual(['prefab_keep_me']);
    expect(prefabPlacementSystem.placePrefab).toHaveBeenCalledWith('GrassPatch', expect.objectContaining({ entityId: 'prefab_keep_me' }));
  });


  it('preserves source entity ids for prefab restores in batched deserialization', async () => {
    const entityManager = new EntityManager();
    const recreatedIds: string[] = [];
    const prefabPlacementSystem = {
      placePrefab: vi.fn((prefabId: string, options?: { entityId?: string; position?: { x: number; y: number; z: number }; rotation?: { x: number; y: number; z: number }; scale?: { x: number; y: number; z: number } }) => {
        const transform = {
          position: options?.position ?? { x: 0, y: 0, z: 0 },
          rotation: options?.rotation ?? { x: 0, y: 0, z: 0 },
          scale: options?.scale ?? { x: 1, y: 1, z: 1 },
        };
        const entity = options?.entityId
          ? entityManager.createEntityFromData({ id: options.entityId, type: 'PrefabInstance', active: true, transform, components: {} }, options.entityId)
          : entityManager.createEntity('PrefabInstance', transform);
        entity.addComponent({ name: 'prefab', data: { prefabId } });
        entity.addComponent({ name: 'editorPlacement', data: { serialize: true, prefabId } });
        recreatedIds.push(entity.id);
        return entity;
      }),
      finalizePlacedEntity: vi.fn(),
    } as any;

    const serializer = new SceneSerializationSystem({
      entityManager,
      entityRenderer: { syncEntity: vi.fn() } as any,
      prefabPlacementSystem,
    });

    const map = {
      version: 'editor-scene-v1',
      savedAt: 1,
      entityCount: 1,
      entities: [{
        sourceEntityId: 'prefab_batched',
        kind: 'prefab',
        entityType: 'PrefabInstance',
        prefabId: 'GrassPatch',
        authority: 'local',
        transform: { position: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        components: { prefab: { prefabId: 'GrassPatch' }, editorPlacement: { serialize: true, prefabId: 'GrassPatch' }, customTag: { value: 42 } },
      }],
    } as any;

    const result = await serializer.deserializeSceneBatched(map);
    expect(result.recreated).toBe(1);
    expect(recreatedIds).toEqual(['prefab_batched']);
    const entity = entityManager.getEntities()[0];
    expect(entity?.id).toBe('prefab_batched');
    expect(entity?.getComponent('customTag')?.data).toEqual({ value: 42 });
  });

});
