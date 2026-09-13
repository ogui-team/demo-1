import type * as THREE from 'three';
import type { Entity } from '../../../1-kernel/core/Entity';
import type { ScriptedLevelSystem } from '../../../2-systems/gameplay/game/ScriptedLevelSystem';
import type { PrefabSystem } from '../../../2-systems/gameplay/systems/spawning/PrefabSystem';
import type { Camera2DSystem } from '../../../2-systems/gameplay/systems/2d/Camera2DSystem';
import type { EntityManager } from '../../../1-kernel/core/EntityManager';

export interface Corridor2DSceneContext {
  getEntityManager: () => EntityManager | null;
  getLocalPlayerEntity: () => Entity | null;
  prefabSystem: PrefabSystem;
  camera2DSystem: Camera2DSystem;
  isBootstrapped: boolean;
  setBootstrapped: (value: boolean) => void;
}

export function ensureCorridor2DTestScene(context: Corridor2DSceneContext): void {
  if (!context.getEntityManager()) return;
  if (context.getLocalPlayerEntity() == null) return;

  const entityManager = context.getEntityManager();
  const localPlayerEntity = context.getLocalPlayerEntity();
  if (!entityManager || !localPlayerEntity) return;

  context.camera2DSystem.setFollowEntity(localPlayerEntity.id);
  if (context.isBootstrapped) return;

  const hasTilemap = entityManager.getEntities().some((entity) => entity.hasComponent('tilemap'));
  const hasUi = entityManager.getEntities().some((entity) => entity.hasComponent('ui2d'));
  const anchor = localPlayerEntity.getPosition();
  const hasTilemapPrefab = context.prefabSystem.getPrefab('corridor_2d_test_tilemap') !== undefined;
  const hasUiPrefab = context.prefabSystem.getPrefab('corridor_2d_test_ui') !== undefined;

  if (!hasTilemap) {
    if (!hasTilemapPrefab) {
      console.warn('[ClientWorldRuntimeCoordinator] Optional prefab missing: corridor_2d_test_tilemap');
    } else {
      context.prefabSystem.tryCreate('corridor_2d_test_tilemap', {
        x: anchor.x - 18,
        y: 0,
        z: anchor.z - 10,
      }, { networked: false });
    }
  }

  if (!hasUi) {
    if (!hasUiPrefab) {
      console.warn('[ClientWorldRuntimeCoordinator] Optional prefab missing: corridor_2d_test_ui');
    } else {
      context.prefabSystem.tryCreate('corridor_2d_test_ui', { x: 0, y: 0, z: 0 }, { networked: false });
    }
  }

  context.setBootstrapped(true);
}
