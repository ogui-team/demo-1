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
});
