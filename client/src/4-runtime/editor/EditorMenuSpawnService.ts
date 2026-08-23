import * as Engine from '../../0-foundation/foundation/Engine';
import {
  Entity,
  initializeEntityAttributes,
  EntityAttributes as EntityAttributesType,
  gameBus,
} from '@engine/1-kernel/core/public-api';
import type { EditorSpawnEntry } from './EditorMenu';

export interface SpawnPosition {
  x: number;
  y: number;
  z: number;
}

export interface SpawnRenderData {
  meshType: string;
  color: number;
  geometry: Record<string, unknown>;
}

export interface PrimitiveSpawnRequest {
  entityType: string;
  position: SpawnPosition;
  rotation: SpawnPosition;
  renderData: SpawnRenderData;
}

export function spawnPrimitive(type: string, spawnPos: SpawnPosition): Entity | null {
  const entityManager = Engine.getEntityManager();
  const entityRenderer = Engine.getEntityRenderer();
  const stateManager = Engine.getStateManagerInstance();

  if (!entityManager || !entityRenderer || !stateManager) {
    console.warn('[EditorMenuSpawnService] Required systems not available');
    return null;
  }

  let entity: Entity | null = null;
  let renderData: SpawnRenderData | null = null;
  const attributes: Partial<EntityAttributesType> = {
    hasHitbox: type !== 'script-gate',
    isScriptGate: type === 'script-gate',
    isInvisible: type === 'script-gate',
  };

  switch (type) {
    case 'cube':
      entity = entityManager.createEntity('EditorObject_Cube', { position: spawnPos, rotation: { x: 0, y: 0, z: 0 } });
      renderData = { meshType: 'box', color: 0xff6b6b, geometry: { width: 2, height: 2, depth: 2 } };
      break;
    case 'sphere':
      entity = entityManager.createEntity('EditorObject_Sphere', { position: spawnPos, rotation: { x: 0, y: 0, z: 0 } });
      renderData = { meshType: 'sphere', color: 0x6b9eff, geometry: { radius: 1, segments: 32 } };
      break;
    case 'plane':
      entity = entityManager.createEntity('EditorObject_Plane', { position: spawnPos, rotation: { x: -Math.PI / 2, y: 0, z: 0 } });
      renderData = { meshType: 'plane', color: 0x90ee90, geometry: { width: 4, height: 4 } };
      break;
    case 'script-gate':
      entity = entityManager.createEntity('EditorObject_ScriptGate', { position: spawnPos, rotation: { x: 0, y: 0, z: 0 } });
      renderData = { meshType: 'box', color: 0xffff00, geometry: { width: 2, height: 3, depth: 2 } };
      break;
    case 'wall':
      entity = entityManager.createEntity('EditorObject_Wall', { position: spawnPos, rotation: { x: 0, y: 0, z: 0 } });
      renderData = { meshType: 'box', color: 0x8fac8f, geometry: { width: 8, height: 3, depth: 0.5 } };
      break;
    case 'arch':
      entity = entityManager.createEntity('EditorObject_Arch', { position: spawnPos, rotation: { x: 0, y: 0, z: 0 } });
      renderData = { meshType: 'box', color: 0xa085c4, geometry: { width: 6, height: 4, depth: 0.5 } };
      break;
    case 'capsule':
      entity = entityManager.createEntity('EditorObject_Capsule', { position: spawnPos, rotation: { x: 0, y: 0, z: 0 } });
      renderData = { meshType: 'capsule', color: 0xff6b6b, geometry: { radius: 0.4, height: 1.2, radialSegments: 8 } };
      break;
    default:
      return null;
  }

  if (!entity || !renderData) {
    return null;
  }

  entity.addComponent({ name: 'render', data: renderData });
  entityRenderer.syncEntity(entity);
  initializeEntityAttributes(entity, stateManager, attributes);
  return entity;
}

export function spawnItemPickup(
  itemId: string,
  label: string,
  position: SpawnPosition,
  renderData: SpawnRenderData,
): Entity | null {
  const entityManager = Engine.getEntityManager();
  const entityRenderer = Engine.getEntityRenderer();
  const stateManager = Engine.getStateManagerInstance();

  if (!entityManager || !entityRenderer || !stateManager) {
    console.warn('[EditorMenuSpawnService] Required systems not available for item pickup spawn');
    return null;
  }

  const entity = entityManager.createEntity('EditorObject_Cube', { position, rotation: { x: 0, y: 0, z: 0 } });
  entity.addComponent({ name: 'render', data: renderData });
  entity.addComponent({
    name: 'interactable',
    data: {
      type: 'interactable',
      interactionType: 'item',
      pickupable: true,
      highlightable: true,
      itemId,
      prompt: label,
    },
  });
  entityRenderer.syncEntity(entity);
  initializeEntityAttributes(entity, stateManager, { hasHitbox: true, isScriptGate: false, isInvisible: false });
  return entity;
}

export function spawnEditorEntry(entry: EditorSpawnEntry, spawnPos: SpawnPosition, enableLogging = false): Entity | null {
  const entity = entry.spawn(spawnPos);
  if (!entity) return null;

  if (!entity.hasComponent('editorPlacement')) {
    entity.addComponent({
      name: 'editorPlacement',
      data: {
        serialize: true,
        kind: 'entity',
        prefabId: null,
        entityType: entity.type,
        authority: 'local',
        label: entry.label,
      },
    });
    const pos = entity.getPosition();
    const rot = entity.getRotation();
    gameBus.emit('EDITOR_PREFAB_PLACED', {
      prefabId: entry.id,
      entityId: entity.id,
      authority: 'local',
      position: { x: pos.x, y: pos.y, z: pos.z },
      rotation: { x: rot.x, y: rot.y, z: rot.z },
      scale: { x: 1, y: 1, z: 1 },
      timestamp: Date.now(),
    });
  }

  if (enableLogging) {
    console.log(`[EditorMenuSpawnService] Spawned ${entry.id}: ${entity.id}`);
  }

  return entity;
}

export function buildPrimitiveSpawnRequest(type: string, position: SpawnPosition): PrimitiveSpawnRequest | null {
  switch (type) {
    case 'cube':
      return {
        entityType: 'EditorObject_Cube',
        position: { ...position },
        rotation: { x: 0, y: 0, z: 0 },
        renderData: { meshType: 'box', color: 0xff6b6b, geometry: { width: 2, height: 2, depth: 2 } },
      };
    case 'sphere':
      return {
        entityType: 'EditorObject_Sphere',
        position: { ...position },
        rotation: { x: 0, y: 0, z: 0 },
        renderData: { meshType: 'sphere', color: 0x6b9eff, geometry: { radius: 1, segments: 32 } },
      };
    case 'plane':
      return {
        entityType: 'EditorObject_Plane',
        position: { ...position },
        rotation: { x: -Math.PI / 2, y: 0, z: 0 },
        renderData: { meshType: 'plane', color: 0x90ee90, geometry: { width: 4, height: 4 } },
      };
    case 'script-gate':
      return {
        entityType: 'EditorObject_ScriptGate',
        position: { ...position },
        rotation: { x: 0, y: 0, z: 0 },
        renderData: { meshType: 'box', color: 0xffff00, geometry: { width: 2, height: 3, depth: 2 } },
      };
    case 'wall':
      return {
        entityType: 'EditorObject_Wall',
        position: { ...position },
        rotation: { x: 0, y: 0, z: 0 },
        renderData: { meshType: 'box', color: 0x8fac8f, geometry: { width: 8, height: 3, depth: 0.5 } },
      };
    case 'arch':
      return {
        entityType: 'EditorObject_Arch',
        position: { ...position },
        rotation: { x: 0, y: 0, z: 0 },
        renderData: { meshType: 'box', color: 0xa085c4, geometry: { width: 6, height: 4, depth: 0.5 } },
      };
    case 'capsule':
      return {
        entityType: 'EditorObject_Capsule',
        position: { ...position },
        rotation: { x: 0, y: 0, z: 0 },
        renderData: { meshType: 'capsule', color: 0xff6b6b, geometry: { radius: 0.4, height: 1.2, radialSegments: 8 } },
      };
    default:
      return null;
  }
}

export interface EntityPlacedPayload {
  id: string;
  entityType: string;
  position: SpawnPosition;
  rotation: SpawnPosition;
  renderData: any;
}

export function finalizeSpawnedEditorEntity(
  entity: Entity,
  spawnPos: SpawnPosition,
  options: {
    onEntityPlaced?: (data: EntityPlacedPayload) => void;
    onSelect: (entity: Entity) => void;
    refresh: () => void;
    enableLogging?: boolean;
  },
): Entity {
  const renderData = entity.getComponent('render')?.data;

  if (options.onEntityPlaced && renderData) {
    options.onEntityPlaced({
      id: entity.id,
      entityType: entity.type,
      position: { ...spawnPos },
      rotation: { ...entity.getRotation() },
      renderData,
    });
  }

  options.onSelect(entity);
  options.refresh();

  if (options.enableLogging) {
    console.log(`[EditorMenuSpawnService] Finalized spawn for ${entity.id}`);
  }

  return entity;
}

function createTemplateEntity(
  entityManager: any,
  entityRenderer: any,
  stateManager: any,
  entityType: string,
  position: SpawnPosition,
  renderData: SpawnRenderData,
  rotation: SpawnPosition = { x: 0, y: 0, z: 0 },
): Entity {
  const entity = entityManager.createEntity(entityType, { position, rotation });
  entity.addComponent({ name: 'render', data: renderData });
  entityRenderer.syncEntity(entity);
  initializeEntityAttributes(entity, stateManager, { hasHitbox: true, isScriptGate: false, isInvisible: false });
  return entity;
}

export function spawnDust2Template(spawnPos: SpawnPosition): Entity | null {
  const entityManager = Engine.getEntityManager();
  const entityRenderer = Engine.getEntityRenderer();
  const stateManager = Engine.getStateManagerInstance();

  if (!entityManager || !entityRenderer || !stateManager) {
    console.warn('[EditorMenuSpawnService] Required systems not available for Dust2 template');
    return null;
  }

  const origin = { x: spawnPos.x, y: spawnPos.y, z: spawnPos.z };
  const createdEntities: Entity[] = [];

  const addWall = (offset: SpawnPosition, size: { width: number; height: number; depth: number }, color = 0x7d6a52) => {
    createdEntities.push(
      createTemplateEntity(
        entityManager,
        entityRenderer,
        stateManager,
        'EditorObject_Wall',
        { x: origin.x + offset.x, y: origin.y + offset.y, z: origin.z + offset.z },
        { meshType: 'box', color, geometry: { width: size.width, height: size.height, depth: size.depth } },
      ),
    );
  };

  const addPlane = (offset: SpawnPosition, size: { width: number; height: number }, color = 0x9a8f7f) => {
    createdEntities.push(
      createTemplateEntity(
        entityManager,
        entityRenderer,
        stateManager,
        'EditorObject_Floor',
        { x: origin.x + offset.x, y: origin.y + offset.y, z: origin.z + offset.z },
        { meshType: 'plane', color, geometry: { width: size.width, height: size.height } },
        { x: -Math.PI / 2, y: 0, z: 0 },
      ),
    );
  };

  const addArch = (offset: SpawnPosition, size: { width: number; height: number; depth: number }, color = 0xb08fdf) => {
    createdEntities.push(
      createTemplateEntity(
        entityManager,
        entityRenderer,
        stateManager,
        'EditorObject_Arch',
        { x: origin.x + offset.x, y: origin.y + offset.y, z: origin.z + offset.z },
        { meshType: 'box', color, geometry: { width: size.width, height: size.height, depth: size.depth } },
      ),
    );
  };

  addPlane({ x: 0, y: -0.01, z: 0 }, { width: 80, height: 80 }, 0x8f826c);
  addWall({ x: 0, y: 1.75, z: 39 }, { width: 80, height: 3.5, depth: 1 });
  addWall({ x: 0, y: 1.75, z: -39 }, { width: 80, height: 3.5, depth: 1 });
  addWall({ x: 39, y: 1.75, z: 0 }, { width: 1, height: 3.5, depth: 80 });
  addWall({ x: -39, y: 1.75, z: 0 }, { width: 1, height: 3.5, depth: 80 });
  addWall({ x: -20, y: 1.75, z: 20 }, { width: 20, height: 3.5, depth: 1 });
  addWall({ x: 20, y: 1.75, z: -20 }, { width: 20, height: 3.5, depth: 1 });
  addArch({ x: -18, y: 2, z: 0 }, { width: 10, height: 4, depth: 1 }, 0xaf8fbd);
  addWall({ x: 0, y: 1.75, z: 6 }, { width: 40, height: 3.5, depth: 1 });
  addWall({ x: -18, y: 1.75, z: 6 }, { width: 1, height: 3.5, depth: 18 });
  addWall({ x: 18, y: 1.75, z: 6 }, { width: 1, height: 3.5, depth: 18 });
  addWall({ x: -22, y: 1.75, z: -8 }, { width: 16, height: 3.5, depth: 1 });
  addWall({ x: 22, y: 1.75, z: 8 }, { width: 16, height: 3.5, depth: 1 });
  addWall({ x: 0, y: 1.75, z: -10 }, { width: 1, height: 3.5, depth: 24 });

  return createdEntities[0] ?? null;
}
