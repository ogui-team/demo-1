import * as THREE from 'three';
import {
  Entity,
  gameBus,
  matchesRaycastLayers,
  type RoutedInputHandler,
  type SystemCapabilities,
  type SystemContext,
  type Vector3,
} from '@engine/1-kernel/core/public-api';
import { getCamera } from '../../../2-systems/render/Camera';
import { getEngineCanvas, ViewportRaycastManager } from './ViewportRaycastManager';
import type { PrefabDefinition } from '../../../2-systems/gameplay/systems/PrefabSystem';

interface SelectionSystemAdapter {
  getSelectedEntity(): Entity | null;
}

interface EntityManagerAdapter {
  getEntity(entityId: string): Entity | null | undefined;
  getEntities(): Iterable<Entity>;
  destroyEntity(idOrEntity: string | Entity): boolean;
}

interface ToolCoordinatorAdapter {
  getActiveTool(): 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN';
  isBusy(): boolean;
  setActiveTool(tool: 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN', reason?: string, source?: 'ui' | 'hotkey' | 'system'): boolean;
}

interface PrefabSystemAdapter {
  create(prefabName: string, position: Vector3, overrides?: Record<string, unknown>): Entity;
  tryCreate?: (prefabName: string, position: Vector3, overrides?: Record<string, unknown>) => Entity | null;
  getPrefab(name: string): PrefabDefinition | undefined;
  findPrefabNameByEntityType(entityType: string): string | null;
  listPrefabs?: () => string[];
}

interface PhysicsSystemAdapter {
  raycastFirst(
    origin: Vector3,
    direction: Vector3,
    options: { maxDistance: number; layerMask?: string[]; ignore?: string[] },
  ): { entityId: string; point: Vector3; normal: Vector3 } | null;
}

interface WorldObjectAuthorityAdapter {
  sendPlacedEntity(entity: Entity, entityType?: string): boolean;
  syncAuthorityTransformForEntity(entityId: string): boolean;
}

interface EntityRendererAdapter {
  syncEntity(entity: Entity): void;
}

export interface PrefabPlacementSystemConfig {
  selectionSystem: SelectionSystemAdapter;
  toolCoordinator: ToolCoordinatorAdapter;
  entityManager: EntityManagerAdapter;
  entityRenderer: EntityRendererAdapter;
  camera: THREE.Camera;
  scene?: THREE.Scene;
  enableLogging?: boolean;
}

export interface PrefabPlacementRuntimeServices {
  prefabSystem?: PrefabSystemAdapter | null;
  physicsSystem?: PhysicsSystemAdapter | null;
  worldObjectAuthorityService?: WorldObjectAuthorityAdapter | null;
  isMultiplayerConnected?: (() => boolean) | null;
}

export interface GroundRayHit {
  entityId: string;
  point: Vector3;
  normal: Vector3;
}

export interface PrefabDropPayload {
  prefabId: string;
  clientX: number;
  clientY: number;
  source?: 'ui' | 'system';
}

export interface PlacePrefabOptions {
  position?: Vector3;
  rotation?: Vector3;
  scale?: Vector3;
  source?: 'ui' | 'paint' | 'system' | 'biome_room_generation';
  snapOffsetY?: number;
  entityType?: string;
  authority?: 'local' | 'replicated';
  skipAuthoritySync?: boolean;
}

export interface FinalizePlacementOptions {
  entityType?: string;
  authority?: 'local' | 'replicated';
  skipAuthoritySync?: boolean;
}

export class PrefabPlacementSystem implements RoutedInputHandler {
  private readonly selectionSystem: SelectionSystemAdapter;
  private readonly toolCoordinator: ToolCoordinatorAdapter;
  private readonly entityManager: EntityManagerAdapter;
  private readonly entityRenderer: EntityRendererAdapter;
  private readonly scene: THREE.Scene | null;
  private readonly enableLogging: boolean;
  private cameraWarningLogged: boolean = false;

  private get activeCamera(): THREE.Camera | null {
    const active = getCamera();
    if (!active && !this.cameraWarningLogged) {
      console.warn('[PrefabPlacementSystem] No active camera available for placement.');
      this.cameraWarningLogged = true;
    }
    return active;
  }
  private readonly mouse = new THREE.Vector2();
  private readonly raycaster = new THREE.Raycaster();
  private readonly raycastManager = new ViewportRaycastManager();
  private readonly groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private prefabSystem: PrefabSystemAdapter | null = null;
  private physicsSystem: PhysicsSystemAdapter | null = null;
  private worldObjectAuthorityService: WorldObjectAuthorityAdapter | null = null;
  private isMultiplayerConnected: (() => boolean) | null = null;
  private systemContext: SystemContext | null = null;
  private readonly lifecycleDisposers: Array<() => void> = [];
  private lastSpawnEventSignature: string | null = null;
  private lastSpawnEventAt = 0;

  constructor(config: PrefabPlacementSystemConfig) {
    this.selectionSystem = config.selectionSystem;
    this.toolCoordinator = config.toolCoordinator;
    this.entityManager = config.entityManager;
    this.entityRenderer = config.entityRenderer;
    this.scene = config.scene ?? null;
    this.enableLogging = config.enableLogging ?? false;

    this.lifecycleDisposers.push(
      gameBus.on('EDITOR_SPAWN_PREFAB', ({ prefabId, position, rotation, scale, source }) => {
        const roundedPos = position
          ? `${position.x.toFixed(3)},${position.y.toFixed(3)},${position.z.toFixed(3)}`
          : 'none';
        const spawnSignature = `${prefabId}|${roundedPos}|${source ?? 'unknown'}`;
        const now = Engine.time.now();
        if (this.lastSpawnEventSignature === spawnSignature && (now - this.lastSpawnEventAt) < 100) {
          return;
        }
        this.lastSpawnEventSignature = spawnSignature;
        this.lastSpawnEventAt = now;
        this.placePrefab(prefabId, {
          position,
          rotation,
          scale,
          source,
        });
      }),
      gameBus.on('EDITOR_DELETE_ENTITY_REQUESTED', ({ entityId }) => {
        this.entityManager.destroyEntity(entityId);
      }),
      gameBus.on('EDITOR_RENAME_ENTITY_REQUESTED', ({ entityId, newName }) => {
        const entity = this.entityManager.getEntity(entityId);
        if (entity && (entity as any).label !== undefined) {
          (entity as any).label = newName;
        }
      }),
      gameBus.on('EDITOR_DUPLICATE_ENTITY_REQUESTED', ({ entityId }) => {
        const entity = this.entityManager.getEntity(entityId);
        if (!entity) return;
        
        // Get entity transform
        const position = entity.getPosition ? entity.getPosition() : { x: 0, y: 0, z: 0 };
        const rotation = entity.getRotation ? entity.getRotation() : { x: 0, y: 0, z: 0, w: 1 };
        const scale = entity.getScale ? entity.getScale() : { x: 1, y: 1, z: 1 };
        
        // Offset the duplicate position by 0.5 units on X axis
        const newPosition = {
          x: position.x + 0.5,
          y: position.y,
          z: position.z,
        };
        
        // Create a new entity of the same type
        this.placePrefab(entity.type, {
          position: newPosition,
          rotation,
          scale,
          source: 'system',
        });
      }),
      gameBus.on('EDITOR_SNAP_TO_FLOOR_REQUESTED', ({ entityId, maxDistance, epsilon }) => {
        this.snapEntityToFloor(entityId, maxDistance, epsilon);
      }),
      gameBus.on('EDITOR_TERRAIN_MODIFIED', ({ center, radius }) => {
        this.resnapPrefabsNearTerrain(center, radius);
      }),
    );
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  setRuntimeServices(services: PrefabPlacementRuntimeServices): void {
    if (services.prefabSystem !== undefined) this.prefabSystem = services.prefabSystem;
    if (services.physicsSystem !== undefined) this.physicsSystem = services.physicsSystem;
    if (services.worldObjectAuthorityService !== undefined) this.worldObjectAuthorityService = services.worldObjectAuthorityService;
    if (services.isMultiplayerConnected !== undefined) this.isMultiplayerConnected = services.isMultiplayerConnected;
  }

  update(_dt: number): void {
    // Event and input driven.
  }

  destroy(): void {
    while (this.lifecycleDisposers.length > 0) {
      this.lifecycleDisposers.pop()?.();
    }
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: true,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'active',
      active: true,
      metrics: {
        hasPrefabSystem: this.prefabSystem !== null,
        hasPhysicsSystem: this.physicsSystem !== null,
        hasWorldAuthority: this.worldObjectAuthorityService !== null,
        activeTool: this.toolCoordinator.getActiveTool(),
      },
    };
  }

  handleKeyDown(event: KeyboardEvent): boolean {
    if (event.repeat) return false;

    if (event.code === 'Digit1') {
      event.preventDefault();
      return this.toolCoordinator.setActiveTool('SELECT', 'hotkey_select', 'hotkey');
    }
    if (event.code === 'Digit2') {
      event.preventDefault();
      return this.toolCoordinator.setActiveTool('PAINT', 'hotkey_paint', 'hotkey');
    }
    if (event.code === 'Digit3') {
      event.preventDefault();
      return this.toolCoordinator.setActiveTool('WHITEBOX', 'hotkey_whitebox', 'hotkey');
    }
    if (event.code === 'Escape' && this.toolCoordinator.getActiveTool() !== 'SELECT') {
      event.preventDefault();
      return this.toolCoordinator.setActiveTool('SELECT', 'hotkey_escape', 'hotkey');
    }
    if ((event.code === 'End' || event.code === 'PageDown') && !this.toolCoordinator.isBusy()) {
      const selected = this.selectionSystem.getSelectedEntity();
      if (!selected) return false;
      event.preventDefault();
      gameBus.emit('EDITOR_SNAP_TO_FLOOR_REQUESTED', {
        entityId: selected.id,
        source: 'shortcut',
        timestamp: Date.now(),
      });
      return true;
    }
    if (event.code === 'Delete' || event.code === 'Backspace') {
      const selected = this.selectionSystem.getSelectedEntity();
      if (!selected) return false;
      event.preventDefault();
      gameBus.emit('EDITOR_DELETE_ENTITY_REQUESTED', {
        entityId: selected.id,
        timestamp: Date.now(),
      });
      return true;
    }
    if ((event.ctrlKey || event.metaKey) && event.code === 'KeyD') {
      const selected = this.selectionSystem.getSelectedEntity();
      if (!selected) return false;
      event.preventDefault();
      const pos = selected.getPosition();
      this.placePrefab(selected.type, {
        position: { x: pos.x + 1, y: pos.y, z: pos.z },
        source: 'system',
      });
      return true;
    }
    return false;
  }

  handleKeyUp(_event: KeyboardEvent): boolean {
    return false;
  }

  canResolvePrefab(prefabIdOrEntityType: string): boolean {
    return this.resolvePrefabIdentifier(prefabIdOrEntityType) !== null;
  }

  handleDrop(data: PrefabDropPayload): Entity | null {
    const groundHit = this.pickGroundPointFromScreen(data.clientX, data.clientY);
    return this.placePrefab(data.prefabId, {
      position: groundHit
        ? { x: groundHit.point.x, y: groundHit.point.y, z: groundHit.point.z }
        : undefined,
      source: data.source ?? 'ui',
    });
  }

  private getEngineCanvas(): HTMLCanvasElement | null {
    return getEngineCanvas();
  }

  private pickGroundPointFromScreen(clientX: number, clientY: number, maxDistance = 4096): GroundRayHit | null {
    const canvas = this.getEngineCanvas();
    if (!canvas) return null;

    const rect = canvas.getBoundingClientRect();
    this.mouse.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.mouse.y = -((clientY - rect.top) / rect.height) * 2 + 1;

    const activeCamera = this.activeCamera;
    if (!activeCamera) {
      return null;
    }
    this.raycaster.setFromCamera(this.mouse, activeCamera);
    const origin = {
      x: this.raycaster.ray.origin.x,
      y: this.raycaster.ray.origin.y,
      z: this.raycaster.ray.origin.z,
    };
    const direction = {
      x: this.raycaster.ray.direction.x,
      y: this.raycaster.ray.direction.y,
      z: this.raycaster.ray.direction.z,
    };

    if (this.physicsSystem) {
      const hit = this.physicsSystem.raycastFirst(origin, direction, {
        maxDistance,
        layerMask: ['environment'],
      });
      if (hit) {
        return hit;
      }
    }

    if (this.scene) {
      const intersects = this.raycaster.intersectObjects(this.scene.children, true).filter((intersection) => {
        const entityId = this.getEntityIdFromObject(intersection.object);
        if (!entityId) return true;
        const entity = this.entityManager.getEntity(entityId);
        return !entity || !this.isPrefabEntity(entity);
      });
      if (intersects.length > 0) {
        const first = intersects[0];
        const normal = first.face
          ? first.face.normal.clone().transformDirection(first.object.matrixWorld).normalize()
          : new THREE.Vector3(0, 1, 0);
        return {
          entityId: 'editor_ground_mesh',
          point: {
            x: first.point.x,
            y: first.point.y,
            z: first.point.z,
          },
          normal: {
            x: normal.x,
            y: normal.y,
            z: normal.z,
          },
        };
      }
    }

    const fallbackPoint = new THREE.Vector3();
    const planeHit = this.raycaster.ray.intersectPlane(this.groundPlane, fallbackPoint);
    if (!planeHit) {
      return null;
    }

    return {
      entityId: 'editor_ground_plane',
      point: {
        x: fallbackPoint.x,
        y: fallbackPoint.y,
        z: fallbackPoint.z,
      },
      normal: { x: 0, y: 1, z: 0 },
    };
  }

  placePrefab(prefabIdOrEntityType: string, options: PlacePrefabOptions = {}): Entity | null {
    // 1. Verify PrefabSystem initialization
    if (!this.prefabSystem) {
      console.error('[PrefabPlacementSystem] PrefabSystem not initialized!');
      return null;
    }

    // 2. Log prefab ID being requested
    console.log('[PrefabPlacementSystem] Spawning prefab:', prefabIdOrEntityType);

    const prefabSystem = this.prefabSystem;
    const prefabId = this.resolvePrefabIdentifier(prefabIdOrEntityType);
    if (!prefabSystem) {
      console.warn('[PrefabPlacementSystem] Prefab system unavailable for placement:', prefabIdOrEntityType);
      return null;
    }
    if (!prefabId) {
      console.warn('[PrefabPlacementSystem] Unable to resolve prefab identifier:', prefabIdOrEntityType);
      return null;
    }

    const basePosition = options.position ?? this.getDefaultSpawnPosition();
    const position = this.calculatePrefabPlacementPosition(prefabId, basePosition, options);
    const rotation = options.rotation ?? { x: 0, y: 0, z: 0 };
    const scale = options.scale;

    let entity: Entity | null = null;
    if (typeof prefabSystem.tryCreate === 'function') {
      entity = prefabSystem.tryCreate(prefabId, position, {
        rotation,
        scale,
        networked: false,
      });
    } else {
      try {
        entity = prefabSystem.create(prefabId, position, {
          rotation,
          scale,
          networked: false,
        });
      } catch (error) {
        this.log(`Prefab creation failed for ${prefabId}: ${String(error)}`);
        return null;
      }
    }

    if (!entity) {
      console.warn('[PrefabPlacementSystem] Prefab creation failed for', prefabId, { position, rotation, scale });
      this.log(`Prefab system failed to create prefab ${prefabId}`);
      return null;
    }

    entity.setTransform({
      position: { ...position },
      rotation: { ...rotation },
      ...(scale ? { scale: { ...scale } } : {}),
    });

    this.finalizePlacedEntity(entity, {
      entityType: options.entityType ?? entity.type,
      authority: options.authority ?? this.resolveAuthorityMode(),
      skipAuthoritySync: options.skipAuthoritySync,
    });

    return entity;
  }

  private calculatePrefabPlacementPosition(prefabId: string, basePosition: Vector3, options: PlacePrefabOptions): Vector3 {
    const position = { ...basePosition };
    let offsetY = 0;
    const prefab = this.prefabSystem?.getPrefab(prefabId);
    if (prefab) {
      const collider = prefab.collider;
      if (collider) {
        if (collider.shape === 'sphere') {
          offsetY += collider.size.radius ?? 0.5;
        } else if (collider.shape === 'capsule') {
          const capsuleRadius = collider.size.capsuleRadius ?? 0.4;
          const capsuleHeight = collider.size.capsuleHeight ?? 1.2;
          offsetY += capsuleRadius + (capsuleHeight * 0.5);
        } else {
          offsetY += (collider.size.height ?? 1) * 0.5;
        }
      }

      if (prefab.offset?.y !== undefined) {
        offsetY += prefab.offset.y;
      }
    }

    if (typeof options.snapOffsetY === 'number') {
      offsetY += options.snapOffsetY;
    }

    position.y += offsetY;
    return position;
  }

  finalizePlacedEntity(entity: Entity, options: FinalizePlacementOptions = {}): void {
    this.stampEditorPlacementMetadata(entity, options);
    this.entityRenderer.syncEntity(entity);
    if (!options.skipAuthoritySync) {
      this.worldObjectAuthorityService?.sendPlacedEntity(entity, options.entityType ?? entity.type);
    }

    gameBus.emit('EDITOR_PREFAB_PLACED', {
      prefabId: options.entityType ?? entity.type,
      entityId: entity.id,
      authority: options.authority ?? this.resolveAuthorityMode(),
      position: entity.getPosition(),
      rotation: entity.getRotation(),
      scale: entity.getScale(),
      timestamp: Engine.time.now(),
    });

    gameBus.emit('stateMutation', {
      source: 'PrefabPlacementSystem',
      path: `entities.${entity.id}`,
      changedCount: 1,
    });
  }

  private stampEditorPlacementMetadata(entity: Entity, options: FinalizePlacementOptions): void {
    const existing = entity.getComponent('editorPlacement')?.data as Record<string, unknown> | undefined;
    const prefabData = entity.getComponent('prefab')?.data as { prefabName?: string } | undefined;
    const kind = entity.hasComponent('triggerVolume')
      ? 'triggerVolume'
      : entity.hasComponent('light')
        ? 'light'
        : prefabData?.prefabName
          ? 'prefab'
          : 'entity';

    const label = this.createEditorPlacementLabel(
      entity,
      typeof prefabData?.prefabName === 'string'
        ? prefabData.prefabName
        : typeof existing?.prefabId === 'string'
          ? existing.prefabId
          : null,
    );

    entity.addComponent({
      name: 'editorPlacement',
      data: {
        ...existing,
        serialize: true,
        kind,
        prefabId: prefabData?.prefabName ?? existing?.prefabId ?? null,
        entityType: options.entityType ?? entity.type,
        authority: options.authority ?? this.resolveAuthorityMode(),
        label,
      },
    });
  }

  private createEditorPlacementLabel(entity: Entity, prefabId: string | null): string {
    const baseLabel = this.getPrefabDisplayName(prefabId) ?? entity.type;
    const existingEntities = Array.from(this.entityManager.getEntities());
    const duplicateCount = existingEntities.reduce((count, candidate) => {
      if (candidate.id === entity.id) return count;
      const candidatePrefabId = candidate.getComponent('editorPlacement')?.data?.prefabId as string | null | undefined;
      if (prefabId && candidatePrefabId === prefabId) {
        return count + 1;
      }
      if (!prefabId && candidate.type === entity.type) {
        return count + 1;
      }
      return count;
    }, 0);

    const readableLabel = prefabId && baseLabel === entity.type
      ? `${baseLabel} ${prefabId}`
      : baseLabel;

    if (duplicateCount === 0) {
      return readableLabel;
    }
    return `${readableLabel} ${duplicateCount + 1}`;
  }

  private getPrefabDisplayName(prefabId: string | null): string | null {
    if (!prefabId || !this.prefabSystem) {
      return null;
    }

    const prefab = this.prefabSystem.getPrefab(prefabId) as { metadata?: { editorMetadata?: { displayName?: string } } } | undefined;
    const displayName = prefab?.metadata?.editorMetadata?.displayName;
    if (typeof displayName === 'string' && displayName.trim() !== '') {
      return displayName.trim();
    }
    return null;
  }

  snapEntityToFloor(entityId: string, maxDistance = 2048, epsilon = 0.05): boolean {
    const target = this.entityManager.getEntity(entityId) ?? null;
    if (!target) {
      return false;
    }

    const previousPosition = target.getPosition();
    const hit = this.findGroundHitAtPosition(previousPosition, maxDistance, target.id);
    if (!hit) {
      return false;
    }

    const nextPosition = {
      x: previousPosition.x,
      y: hit.point.y + epsilon,
      z: previousPosition.z,
    };
    target.setPosition(nextPosition);
    this.entityRenderer.syncEntity(target);
    this.worldObjectAuthorityService?.syncAuthorityTransformForEntity(target.id);

    gameBus.emit('EDITOR_ENTITY_SNAPPED_TO_FLOOR', {
      entityId: target.id,
      previousPosition,
      position: nextPosition,
      hitPoint: hit.point,
      timestamp: Engine.time.now(),
    });
    gameBus.emit('stateMutation', {
      source: 'PrefabPlacementSystem',
      path: `entities.${target.id}.position`,
      changedCount: 1,
    });
    return true;
  }

  private findGroundHitAtPosition(position: Vector3, maxDistance = 2048, ignoreEntityId?: string): GroundRayHit | null {
    const origin = {
      x: position.x,
      y: position.y + maxDistance * 0.5 + 1,
      z: position.z,
    };
    const direction = { x: 0, y: -1, z: 0 };

    if (this.physicsSystem) {
      const hit = this.physicsSystem.raycastFirst(origin, direction, {
        maxDistance,
        layerMask: ['environment'],
        ignore: ignoreEntityId ? [ignoreEntityId] : [],
      });
      if (hit) {
        return hit;
      }
    }

    if (this.scene) {
      const originVec = new THREE.Vector3(origin.x, origin.y, origin.z);
      const directionVec = new THREE.Vector3(direction.x, direction.y, direction.z);
      this.raycaster.set(originVec, directionVec);
      const objects: THREE.Object3D[] = [];
      this.scene.traverseVisible((object) => {
        if (matchesRaycastLayers(object, ['world'])) {
          objects.push(object);
        }
      });
      const intersects = this.raycaster.intersectObjects(objects, true).filter((intersection) => {
        const entityId = this.getEntityIdFromObject(intersection.object);
        return ignoreEntityId ? entityId !== ignoreEntityId : true;
      });
      if (intersects.length > 0) {
        const first = intersects[0];
        const normal = first.face
          ? first.face.normal.clone().transformDirection(first.object.matrixWorld).normalize()
          : new THREE.Vector3(0, 1, 0);
        return {
          entityId: 'editor_ground_mesh',
          point: {
            x: first.point.x,
            y: first.point.y,
            z: first.point.z,
          },
          normal: {
            x: normal.x,
            y: normal.y,
            z: normal.z,
          },
        };
      }
    }

    const fallbackPoint = new THREE.Vector3(position.x, 0, position.z);
    return {
      entityId: 'editor_ground_plane',
      point: {
        x: fallbackPoint.x,
        y: fallbackPoint.y,
        z: fallbackPoint.z,
      },
      normal: { x: 0, y: 1, z: 0 },
    };
  }

  private getEntityIdFromObject(object: THREE.Object3D): string | null {
    let current: THREE.Object3D | null = object;
    while (current) {
      if (typeof current.userData?.entityId === 'string') {
        return current.userData.entityId as string;
      }
      current = current.parent;
    }
    return null;
  }

  private resnapPrefabsNearTerrain(center: { x: number; y: number; z: number }, radius: number): void {
    const entities = Array.from(this.entityManager.getEntities());
    const radiusSquared = (radius + 1) * (radius + 1);
    for (const entity of entities) {
      if (!this.isPrefabEntity(entity)) {
        continue;
      }

      const position = entity.getPosition();
      const dx = position.x - center.x;
      const dz = position.z - center.z;
      if (dx * dx + dz * dz > radiusSquared) {
        continue;
      }

      this.snapEntityToFloor(entity.id);
    }
  }

  private isPrefabEntity(entity: Entity): boolean {
    const prefabData = entity.getComponent('prefab')?.data as { prefabName?: string } | undefined;
    if (typeof prefabData?.prefabName === 'string' && prefabData.prefabName.trim() !== '') {
      return true;
    }

    const placement = entity.getComponent('editorPlacement')?.data as { kind?: string } | undefined;
    return placement?.kind === 'prefab';
  }

  pickGroundPointFromPointer(event: MouseEvent, maxDistance = 4096): GroundRayHit | null {
    const canvas = this.getEngineCanvas();
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    this.mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    const activeCamera = this.activeCamera;
    if (!activeCamera) {
      return null;
    }
    this.raycaster.setFromCamera(this.mouse, activeCamera);
    const origin = {
      x: this.raycaster.ray.origin.x,
      y: this.raycaster.ray.origin.y,
      z: this.raycaster.ray.origin.z,
    };
    const direction = {
      x: this.raycaster.ray.direction.x,
      y: this.raycaster.ray.direction.y,
      z: this.raycaster.ray.direction.z,
    };

    if (this.physicsSystem) {
      const hit = this.physicsSystem.raycastFirst(origin, direction, {
        maxDistance,
        layerMask: ['environment'],
      });
      if (hit) {
        return hit;
      }
    }

    if (this.scene) {
      const intersects = this.raycaster.intersectObjects(this.scene.children, true).filter((intersection) => {
        const entityId = this.getEntityIdFromObject(intersection.object);
        if (!entityId) return true;
        const entity = this.entityManager.getEntity(entityId);
        return !entity || !this.isPrefabEntity(entity);
      });
      if (intersects.length > 0) {
        const first = intersects[0];
        const normal = first.face
          ? first.face.normal.clone().transformDirection(first.object.matrixWorld).normalize()
          : new THREE.Vector3(0, 1, 0);
        return {
          entityId: 'editor_ground_mesh',
          point: {
            x: first.point.x,
            y: first.point.y,
            z: first.point.z,
          },
          normal: {
            x: normal.x,
            y: normal.y,
            z: normal.z,
          },
        };
      }
    }

    const fallbackPoint = new THREE.Vector3();
    const planeHit = this.raycaster.ray.intersectPlane(this.groundPlane, fallbackPoint);
    if (!planeHit) {
      return null;
    }

    return {
      entityId: 'editor_ground_plane',
      point: {
        x: planeHit.x,
        y: planeHit.y,
        z: planeHit.z,
      },
      normal: { x: 0, y: 1, z: 0 },
    };
  }

  private getDefaultSpawnPosition(): Vector3 {
    const activeCamera = this.activeCamera;
    const cameraPosition = new THREE.Vector3();
    const forward = new THREE.Vector3(0, 0, -1);
    if (activeCamera) {
      activeCamera.getWorldPosition(cameraPosition);
      forward.applyQuaternion(activeCamera.quaternion).normalize().multiplyScalar(5);
    } else {
      console.warn('[PrefabPlacementSystem] No active camera available; using origin spawn fallback.');
      forward.set(0, 0, -5);
    }

    return {
      x: cameraPosition.x + forward.x,
      y: cameraPosition.y + forward.y,
      z: cameraPosition.z + forward.z,
    };
  }

  private normalizePrefabKey(value: string): string {
    return String(value)
      .trim()
      .toLowerCase()
      .replace(/[_\s\-]+/g, ' ');
  }

  private resolvePrefabIdentifier(prefabIdOrEntityType: string): string | null {
    if (!this.prefabSystem) return null;
    if (this.prefabSystem.getPrefab(prefabIdOrEntityType)) {
      return prefabIdOrEntityType;
    }

    const normalizedRequested = this.normalizePrefabKey(prefabIdOrEntityType);
    if (this.prefabSystem.listPrefabs) {
      for (const prefabName of this.prefabSystem.listPrefabs()) {
        if (this.normalizePrefabKey(prefabName) === normalizedRequested) {
          return prefabName;
        }
      }
    }

    return this.prefabSystem.findPrefabNameByEntityType(prefabIdOrEntityType);
  }

  private resolveAuthorityMode(): 'local' | 'replicated' {
    return this.isMultiplayerConnected?.() ? 'replicated' : 'local';
  }

  private log(message: string): void {
    if (!this.enableLogging) return;
    console.log(`[PrefabPlacementSystem] ${message}`);
  }
}