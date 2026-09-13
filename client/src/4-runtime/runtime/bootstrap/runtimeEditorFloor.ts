import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { initializeEntityAttributes } from '@engine/1-kernel/core/public-api';

export function createDefaultEditorFloor(): void {
  const entityManager = Engine.getEntityManager();
  const entityRenderer = Engine.getEntityRenderer();
  const stateManager = Engine.getStateManagerInstance();
  if (!entityManager || !entityRenderer || !stateManager || !entityManager.getEntities) {
    return;
  }

  const existingFloor = entityManager.getEntities().some((entity) =>
    entity.type === 'EditorObject_Floor' || entity.type === 'WorldGround'
  );
  if (existingFloor) {
    return;
  }

  const floorEntity = entityManager.createEntity('WorldGround', {
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: -Math.PI / 2, y: 0, z: 0 },
  });
  if (!floorEntity) {
    return;
  }

  floorEntity.addComponent({
    name: 'render',
    data: {
      meshType: 'plane',
      color: 0xd4d4d4,
      geometry: {
        width: 160,
        height: 160,
        widthSegments: 64,
        heightSegments: 64,
      },
      texture: {
        type: 'checkerboard',
        colorA: '#d4d4d4',
        colorB: '#999999',
        repeat: { x: 64, y: 64 },
      },
    },
  });
  floorEntity.addComponent({
    name: 'locked',
    data: {
      reason: 'static_ground',
      immovable: true,
    },
  });
  floorEntity.addComponent({
    name: 'editorPlacement',
    data: {
      serialize: true,
      kind: 'entity',
      entityType: 'WorldGround',
      authority: 'local',
      label: 'Ground',
    },
  });
  entityRenderer.syncEntity(floorEntity);
  initializeEntityAttributes(floorEntity, stateManager, {
    hasHitbox: true,
    isScriptGate: false,
    isInvisible: false,
  });
}
