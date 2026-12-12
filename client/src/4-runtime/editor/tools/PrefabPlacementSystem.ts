import { editorError, editorInfo, editorLog, editorWarn } from '../EditorLogger';
import * as THREE from 'three';
import {
  Entity,
  gameBus,
  type EntityData,
  type UndoRedoSystem,
  matchesRaycastLayers,
  setRaycastLayers,
  type RoutedInputHandler,
  type SystemCapabilities,
  type SystemContext,
  type Vector3,
} from '@engine/1-kernel/core/public-api';
import { getRaycastLayers } from '@engine/1-kernel/core/RaycastLayers';
import { getCamera } from '../../../2-systems/render/Camera';
import { resolveEntityRoot } from '../../../2-systems/render/world/EntityRootOriginOffset';
import { renderPointToWorldSpace, ViewportRaycastManager } from './ViewportRaycastManager';
import { DeleteEntityCommand, SpawnEntityCommand } from '../commands/EditorEntityTransactions';
import {
  createSpawnPointComponent,
  readSpawnTeamFromEntity,
} from '../../../2-systems/gameplay/game/components/SpawnPointComponent';

interface SelectionSystemAdapter {
  getSelectedEntity(): Entity | null;
  getSelectedIds?(): string[];
  setSelectedIds?(ids: string[]): void;
}

interface EntityManagerAdapter {
  getEntity(entityId: string): Entity | null | undefined;
  getEntities(): Iterable<Entity>;
  destroyEntity(idOrEntity: string | Entity): boolean;
  createEntityFromData(data: EntityData, preferredId?: string): Entity;
  createEntity?(type: string, transform?: {
    position?: { x: number; y: number; z: number };
    rotation?: { x: number; y: number; z: number };
    scale?: { x: number; y: number; z: number };
  }): Entity;
}

interface ToolCoordinatorAdapter {
  getActiveTool(): 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN' | 'TEXTURE';
  isBusy(): boolean;
  setActiveTool(tool: 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN' | 'TEXTURE', reason?: string, source?: 'ui' | 'hotkey' | 'system'): boolean;
}

interface PrefabSystemAdapter {
  create(prefabName: string, position: Vector3, overrides?: Record<string, unknown>): Entity;
  getPrefab(name: string): unknown;
  findPrefabNameByEntityType(entityType: string): string | null;
  listPrefabs?: () => string[];
  rebuildFromEntityManager?: () => void;
}

interface PhysicsSystemAdapter {
  raycastFirst(
    origin: Vector3,
    direction: Vector3,
    options: { maxDistance: number; layerMask?: string[]; ignore?: string[] },
  ): { entityId: string; point: Vector3; normal: Vector3 } | null;
  addBody?(entityId: string, config: {
    shape: 'aabb' | 'sphere';
    halfExtents?: { x: number; y: number; z: number };
    radius?: number;
    layer?: string;
    isStatic?: boolean;
    isTrigger?: boolean;
    isSensor?: boolean;
  }): void;
  removeBody?(entityId: string): void;
}

interface WorldObjectAuthorityAdapter {
  sendPlacedEntity(entity: Entity, entityType?: string): boolean;
  syncAuthorityTransformForEntity(entityId: string): boolean;
}

interface EntityRendererAdapter {
  syncEntity(entity: Entity): void;
  getMeshForEntity?(entityId: string): THREE.Object3D | undefined;
}

export interface PrefabPlacementSystemConfig {
  selectionSystem: SelectionSystemAdapter | null;
  toolCoordinator: ToolCoordinatorAdapter;
  entityManager: EntityManagerAdapter;
  entityRenderer: EntityRendererAdapter;
  camera: THREE.Camera;
  /**
   * `Object3D`, not `Scene`: the bootstrap passes the `entityRoot` group it
   * parents placements into. `Engine.getEngineScene()` (line 535) still wins at
   * runtime when present, so this is the fallback rather than the default.
   * Fallback scene for the raycast surface when the engine scene is not
   * published yet. Only traversal is ever performed on it.
   */
  scene?: THREE.Object3D;
  enableLogging?: boolean;
}

export interface PrefabPlacementRuntimeServices {
  prefabSystem?: PrefabSystemAdapter | null;
  physicsSystem?: PhysicsSystemAdapter | null;
  worldObjectAuthorityService?: WorldObjectAuthorityAdapter | null;
  isMultiplayerConnected?: (() => boolean) | null;
  undoRedoSystem?: UndoRedoSystem | null;
  sceneGraph?: {
    getParent(entityId: string): string | null | undefined;
    addChild(parentId: string, childId: string): void;
  } | null;
}

export interface GroundRayHit {
  entityId: string;
  point: Vector3;
  normal: Vector3;
}

/**
 * Vertical tolerance for the last-resort Y=0 ground plane, relative to the
 * active camera. A click is meant to place an object on the visible floor near
 * the view; anything outside this band is a mis-projection, not a placement.
 */
const MAX_PLACEMENT_HEIGHT_ABOVE_CAMERA = 6;
const MAX_PLACEMENT_DEPTH_BELOW_CAMERA = 400;

/**
 * How far from the camera the last-resort ground plane may place an object.
 *
 * The fallback plane is INFINITE, so without this a ray that grazes it lands
 * arbitrarily far away — a drop near the top-left of the screen resolved to
 * (-1332, 0, -1046) with the camera at (0, 5, 10). `MAX_PLACEMENT_DEPTH_BELOW_CAMERA`
 * does not help, because it compares Y and every point on a y=0 plane shares
 * the same Y.
 *
 * Sized to the editor's own working volume rather than to gameplay distances:
 * the placement camera is a free-fly inspect camera, and 120 m is far enough to
 * reach across any map worth placing into while still being somewhere the player
 * can immediately fly to and see. Deliberately well under
 * `ItemSpawnService.MAX_VALID_WORLD_COORDINATE` (1e6), so a clamped placement
 * can never be rejected downstream as out of range.
 */
const MAX_FALLBACK_PLANE_RADIUS = 120;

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
  selectAfterPlacement?: boolean;
  snapOffsetY?: number;
  entityType?: string;
  authority?: 'local' | 'replicated';
  skipAuthoritySync?: boolean;
  /** Preserve a specific ECS entity id (editor restore/deserialization). */
  entityId?: string;
  /**
   * Restore authored placement state without placement-time normalization,
   * finalization side effects, selection, or spawn command recording.
   * Used by scene deserialization to keep IDs/transforms stable.
   */
  preservePlacementState?: boolean;
}

export interface FinalizePlacementOptions {
  entityType?: string;
  authority?: 'local' | 'replicated';
  skipAuthoritySync?: boolean;
}

export class PrefabPlacementSystem implements RoutedInputHandler {
  private selectionSystem: SelectionSystemAdapter | null;
  private readonly toolCoordinator: ToolCoordinatorAdapter;
  private readonly entityManager: EntityManagerAdapter;
  private readonly entityRenderer: EntityRendererAdapter;
  private readonly camera: THREE.Camera;
  private readonly scene: THREE.Object3D | null;
  private readonly enableLogging: boolean;
  private readonly mouse = new THREE.Vector2();
  private readonly raycaster = new THREE.Raycaster();
  private readonly raycastManager = new ViewportRaycastManager();
  private readonly groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly fallbackPoint = new THREE.Vector3();
  private readonly fallbackNormal = new THREE.Vector3(0, 1, 0);
  private readonly worldNormal = new THREE.Vector3();
  private readonly cameraWorldPosition = new THREE.Vector3();
  private prefabSystem: PrefabSystemAdapter | null = null;
  private physicsSystem: PhysicsSystemAdapter | null = null;
  private worldObjectAuthorityService: WorldObjectAuthorityAdapter | null = null;
  private isMultiplayerConnected: (() => boolean) | null = null;
  private undoRedoSystem: UndoRedoSystem | null = null;
  private sceneGraph: { getParent(entityId: string): string | null | undefined; addChild(parentId: string, childId: string): void } | null = null;
  private systemContext: SystemContext | null = null;
  private readonly lifecycleDisposers: Array<() => void> = [];
  private lastSpawnEventSignature: string | null = null;
  private lastSpawnEventAt = 0;

  constructor(config: PrefabPlacementSystemConfig) {
    this.selectionSystem = config.selectionSystem;
    this.toolCoordinator = config.toolCoordinator;
    this.entityManager = config.entityManager;
    this.entityRenderer = config.entityRenderer;
    this.camera = config.camera;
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
        const ids = Array.isArray(entityId) ? entityId : [entityId];
        for (const id of ids) {
          const entity = this.entityManager.getEntity(id);
          if (!entity || this.isProtectedEntity(entity)) continue;
          const entityData = entity.toJSON();
          const parentId = this.sceneGraph?.getParent(id) ?? null;
          if (!this.entityManager.destroyEntity(id)) continue;
          this.recordDeleteCommand(entityData, parentId);
        }
      }),
      gameBus.on('EDITOR_RENAME_ENTITY_REQUESTED', ({ entityId, newName }) => {
        const entity = this.entityManager.getEntity(entityId);
        if (!entity) return;
        const placement = entity.getComponent('editorPlacement');
        entity.addComponent({
          name: 'editorPlacement',
          data: {
            ...(placement?.data ?? {}),
            serialize: (placement?.data as { serialize?: boolean } | undefined)?.serialize ?? true,
            label: newName,
          },
        });
        entity.touch();
        gameBus.emit('stateMutation', {
          source: 'EditorHierarchy',
          path: `entities.${entity.id}.editorPlacement.label`,
          changedCount: 1,
        });
      }),
      gameBus.on('EDITOR_DUPLICATE_ENTITY_REQUESTED', ({ entityId }) => {
        const ids = Array.isArray(entityId) ? entityId : [entityId];
        const duplicated: string[] = [];
        for (const id of ids) {
          const entity = this.entityManager.getEntity(id);
          if (!entity || this.isProtectedEntity(entity)) continue;
          
          // Get entity transform
          const position = entity.getPosition ? entity.getPosition() : { x: 0, y: 0, z: 0 };
          const rotation = entity.getRotation ? entity.getRotation() : { x: 0, y: 0, z: 0, w: 1 };
          const scale = entity.getScale ? entity.getScale() : { x: 1, y: 1, z: 1 };
          
          // Offset each duplicate progressively along X axis
          const boundsSize = this.getEntityBoundsSize(entity);
          const offsetX = Math.max(1, boundsSize.x) * (duplicated.length + 1);
          const newPosition = {
            x: position.x + offsetX,
            y: position.y,
            z: position.z,
          };
          
          const duplicateData = entity.toJSON();
          duplicateData.transform = {
            position: newPosition,
            rotation,
            scale,
          };
          const duplicate = this.entityManager.createEntityFromData(duplicateData);
          duplicate.setPosition(newPosition);
          duplicate.setRotation(rotation);
          duplicate.setScale(scale);
          this.entityRenderer.syncEntity(duplicate);
          this.ensurePlacedPrefabMeshAttachment(duplicate, duplicate.type);
          this.finalizePlacedEntity(duplicate, {
            entityType: duplicate.type,
            authority: this.resolveAuthorityMode(),
          });
          duplicated.push(duplicate.id);
        }
        if (duplicated.length > 0) {
          this.selectionSystem?.setSelectedIds?.(duplicated);
          for (const id of duplicated) this.recordSpawnCommand(this.entityManager.getEntity(id)!);
        }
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
    if (services.undoRedoSystem !== undefined) this.undoRedoSystem = services.undoRedoSystem;
    if (services.sceneGraph !== undefined) this.sceneGraph = services.sceneGraph;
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

    // Editor-mode guard, matching `SelectionSystem.handlePointerDown`
    // (SelectionSystem.ts:288-292).
    //
    // Without it every shortcut below was live in the running game: `Delete`
    // deleted entities out of a live match, `Ctrl+D` duplicated them, `1`/`2`/`3`
    // switched tools mid-play, and `End` snapped a player to the floor. These
    // are routed as keyboard input, so unlike a mouse click they have no other
    // way of being scoped to the editor.
    const runtimeMode = Engine.getEngineController()?.getRuntimeMode?.()
      ?? Engine.getStateManagerInstance()?.getRaw('mode');
    if (runtimeMode && runtimeMode !== 'editor') {
      return false;
    }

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
      const selected = this.selectionSystem?.getSelectedEntity();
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
      const selectedEntity = this.selectionSystem?.getSelectedEntity();
      const selectedIds = this.selectionSystem?.getSelectedIds?.() ?? (selectedEntity ? [selectedEntity.id] : []);
      const deletable = selectedIds.filter((id) => {
        const entity = this.entityManager.getEntity(id);
        return !!entity && !this.isProtectedEntity(entity);
      });
      if (deletable.length === 0) return false;
      event.preventDefault();
      deletable.forEach((entityId) => gameBus.emit('EDITOR_DELETE_ENTITY_REQUESTED', {
        entityId,
        timestamp: Date.now(),
      }));
      return true;
    }
    if ((event.ctrlKey || event.metaKey) && event.code === 'KeyD') {
      const selectedEntity = this.selectionSystem?.getSelectedEntity();
      const selectedIds = this.selectionSystem?.getSelectedIds?.() ?? (selectedEntity ? [selectedEntity.id] : []);
      const duplicatable = selectedIds.filter((id) => {
        const entity = this.entityManager.getEntity(id);
        return !!entity && !this.isProtectedEntity(entity);
      });
      if (duplicatable.length === 0) return false;
      event.preventDefault();
      for (const id of duplicatable) {
        gameBus.emit('EDITOR_DUPLICATE_ENTITY_REQUESTED', {
          entityId: id,
          timestamp: Date.now(),
        } as any);
      }
      return true;
    }
    return false;
  }

  handleKeyUp(_event: KeyboardEvent): boolean {
    return false;
  }

  private isProtectedEntity(entity: Entity): boolean {
    if (entity.type === 'WorldGround' || entity.type === 'EditorObject_Floor') return true;
    const locked = entity.getComponent('locked')?.data as { immovable?: unknown } | undefined;
    if (locked?.immovable === true) return true;
    const transformLock = entity.getComponent('editorProperties')?.data as {
      isTransformLocked?: unknown;
      transformLocked?: unknown;
    } | undefined;
    return transformLock?.isTransformLocked === true || transformLock?.transformLocked === true;
  }

  private getEntityBoundsSize(entity: Entity): { x: number; y: number; z: number } {
    const mesh = this.entityRenderer.getMeshForEntity?.(entity.id);
    if (!mesh) return { x: 1, y: 1, z: 1 };
    mesh.updateWorldMatrix(true, true);
    const size = new THREE.Box3().setFromObject(mesh).getSize(new THREE.Vector3());
    return {
      x: Number.isFinite(size.x) && size.x > 0 ? size.x : 1,
      y: Number.isFinite(size.y) && size.y > 0 ? size.y : 1,
      z: Number.isFinite(size.z) && size.z > 0 ? size.z : 1,
    };
  }

  canResolvePrefab(prefabIdOrEntityType: string): boolean {
    return this.resolvePrefabIdentifier(prefabIdOrEntityType) !== null
      || this.resolveProceduralPrimitive(prefabIdOrEntityType) !== null;
  }

  handleDrop(data: PrefabDropPayload): Entity | null {
    const groundHit = this.pickGroundPointFromScreen(data.clientX, data.clientY);
    if (!groundHit) {
      // NO SILENT ORIGIN. This used to fall back to `{ x: 0, y: 0.05, z: 0 }`,
      // which is indistinguishable from "the player dropped it in the middle of
      // the map" — the exact symptom this path was reported for. A miss has to be
      // a miss, so the caller can decide whether to retry or refuse.
      editorWarn('[PrefabPlacementSystem] Drop resolved to no ground point; refusing to place at a default position.', {
        prefabId: data.prefabId,
        clientX: data.clientX,
        clientY: data.clientY,
      });
      return null;
    }
    return this.placePrefab(data.prefabId, {
      position: { x: groundHit.point.x, y: groundHit.point.y, z: groundHit.point.z },
      source: data.source ?? 'ui',
    });
  }

  public pickGroundPointFromScreen(clientX: number, clientY: number, maxDistance = 4096): GroundRayHit | null {
    return this.pickGroundPointFromClient(clientX, clientY, maxDistance);
  }

  public pickGroundPointFromPointer(event: MouseEvent, maxDistance = 4096): GroundRayHit | null {
    return this.pickGroundPointFromClient(event.clientX, event.clientY, maxDistance);
  }

  /**
   * The canvas that screen coordinates should be interpreted against.
   *
   * `document.querySelector('canvas')` is NOT a safe fallback here, and it was
   * the fallback. The editor panel tree mounts one canvas per spawn-library
   * card and per model-browser thumbnail — 360+ of them — and `querySelector`
   * returns the FIRST in DOM order, which is a 260x120 thumbnail laid out at
   * 0x0, not the viewport. A placement pick against that rect produces a
   * nonsense NDC and silently misses the ground.
   *
   * Order of preference:
   *   1. The renderer's own canvas, which is the viewport by definition.
   *   2. The largest laid-out canvas. Size is the only signal that
   *      distinguishes the viewport from a thumbnail, since thumbnails have no
   *      distinguishing attribute — and an unpainted 0x0 one loses to a real
   *      viewport automatically.
   *
   * The old code also called `getEngineRenderer` off the `Engine` module
   * namespace and re-`.call()`-ed it, which only worked by accident. This reads
   * it directly.
   */
  private resolveViewportCanvas(): HTMLCanvasElement | null {
    const rendererDom = Engine.getEngineRenderer?.()?.domElement;
    if (rendererDom instanceof HTMLCanvasElement) return rendererDom;

    const gameCanvas = document.getElementById('canvas');
    if (gameCanvas instanceof HTMLCanvasElement) return gameCanvas;

    let best: HTMLCanvasElement | null = null;
    let bestArea = 0;
    for (const candidate of document.querySelectorAll<HTMLCanvasElement>('canvas')) {
      const rect = candidate.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (area > bestArea) {
        bestArea = area;
        best = candidate;
      }
    }
    return best;
  }

  private pickGroundPointFromClient(clientX: number, clientY: number, maxDistance: number): GroundRayHit | null {
    const canvas = this.resolveViewportCanvas();
    if (!canvas) return null;

    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;

    this.mouse.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.mouse.y = -((clientY - rect.top) / rect.height) * 2 + 1;

    const activeCamera = getCamera() ?? this.camera;
    this.raycaster.setFromCamera(this.mouse, activeCamera);
    this.raycaster.far = maxDistance;
    // The camera's WORLD height is the placement band's reference for EVERY hit
    // source below, not just the fallback plane. A stale/offset surface left at
    // the play origin's height (the recurring "+270 in the sky" after a P-cycle,
    // where the visible ground is correct but a leftover collider/mesh still
    // sits at origin.y) must be rejected the same way the fallback already is —
    // otherwise the first physics/scene hit wins and the object is placed at that
    // offset while the ground the player sees is at zero.
    const cameraPosition = activeCamera.getWorldPosition(this.cameraWorldPosition);

    if (this.physicsSystem) {
      const hit = this.physicsSystem.raycastFirst(
        this.raycaster.ray.origin,
        this.raycaster.ray.direction,
        { maxDistance, layerMask: ['environment'] },
      );
      if (hit && this.isUsableGroundNormal(hit.normal) && this.isWithinPlacementBand(hit.point.y, cameraPosition.y)) return hit;
    }

    const activeScene = Engine.getEngineScene() ?? this.scene;
    if (activeScene) {
      const intersections = this.raycastManager.raycastScene(this.mouse, activeCamera, activeScene, {
        layerMask: ['world'],
      });
      for (const intersection of intersections) {
        if (intersection.distance > maxDistance || !this.isPlacementSurface(intersection.object)) continue;

        intersection.object.updateMatrixWorld(true);
        this.worldNormal.copy(intersection.face?.normal ?? this.fallbackNormal);
        this.worldNormal.transformDirection(intersection.object.matrixWorld).normalize();
        if (!this.isUsableGroundNormal(this.worldNormal)) continue;
        // Skip a hit that is far outside the camera's floor band (e.g. a stale
        // surface still at the play origin's height) and keep looking — the real
        // ground is usually the next intersection along the same ray.
        if (!this.isWithinPlacementBand(intersection.point.y, cameraPosition.y)) continue;

        return {
          entityId: String(intersection.object.userData?.entityId ?? 'editor_ground_mesh'),
          point: intersection.point,
          normal: this.worldNormal,
        };
      }
    }

    const planeHit = this.raycaster.ray.intersectPlane(this.groundPlane, this.fallbackPoint);
    if (!planeHit) {
      return null;
    }

    // Guard the last-resort Y=0 plane. `intersectPlane` happily returns a point
    // for rays that point upward or almost parallel, which placed objects far
    // above the map whenever the real ground was not hit (e.g. the ray went
    // over the terrain edge or no static ground was loaded yet). A placement
    // click is always meant to land on or near the camera's own floor level, so
    // reject anything outside that band.
    if (!this.isWithinPlacementBand(this.fallbackPoint.y, cameraPosition.y)) {
      return null;
    }

    // CLAMP THE RAY, NOT THE POINT.
    //
    // This plane is INFINITE, so a ray that grazes it — which is what every ray
    // through the upper part of the screen does when the camera looks slightly
    // down — lands arbitrarily far away. Measured live: a drop near the top-left
    // resolved to (-1332, 0, -1046), over a kilometre from a camera at
    // (0, 5, 10). `isWithinPlacementBand` could not catch it, because it only
    // compares Y and every point on a y=0 plane shares the same Y.
    //
    // So the horizontal distance is bounded here. Clamping the RAY (rather than
    // clamping the resulting XZ afterwards) keeps the dropped point on the line
    // the cursor is actually pointing down, which is the whole point of a
    // screen-space placement: moving the hit to a fixed radius around the camera
    // would slide the object sideways off the cursor's ray and no longer track
    // where the player aimed.
    const dx = this.fallbackPoint.x - cameraPosition.x;
    const dz = this.fallbackPoint.z - cameraPosition.z;
    const horizontalDistance = Math.hypot(dx, dz);
    if (horizontalDistance > MAX_FALLBACK_PLANE_RADIUS) {
      const scale = MAX_FALLBACK_PLANE_RADIUS / horizontalDistance;
      this.fallbackPoint.x = cameraPosition.x + dx * scale;
      this.fallbackPoint.z = cameraPosition.z + dz * scale;
    }

    return {
      entityId: 'editor_ground_plane',
      point: this.fallbackPoint,
      normal: this.fallbackNormal,
    };
  }

  /**
   * True when a candidate ground height is plausible for a click that was meant
   * to place an object near the current camera.
   */
  private isWithinPlacementBand(candidateY: number, cameraY: number): boolean {
    if (!Number.isFinite(candidateY) || !Number.isFinite(cameraY)) return false;
    // Allow placing below the camera (looking down at a floor) and slightly
    // above it, but never far overhead and never a total miss.
    const maxAboveCamera = MAX_PLACEMENT_HEIGHT_ABOVE_CAMERA;
    const maxBelowCamera = MAX_PLACEMENT_DEPTH_BELOW_CAMERA;
    return candidateY <= cameraY + maxAboveCamera && candidateY >= cameraY - maxBelowCamera;
  }

  private isUsableGroundNormal(normal: Vector3): boolean {
    return Number.isFinite(normal.x) && Number.isFinite(normal.y) && Number.isFinite(normal.z) && normal.y >= 0.15;
  }

  private isPlacementSurface(object: THREE.Object3D): boolean {
    if (object.userData?.editorTransient || object.userData?.isEditorHelper) return false;

    // Non-interactive layers (skybox, backdrops, helper meshes) are never
    // placement surfaces — even when they also carry 'world'. The static level
    // ground is the only exception: it carries `isStaticLevelGround` and is
    // what the editor places on.
    const layers = getRaycastLayers(object);
    if (layers.includes('noninteractive') && !this.isEditorGround(object)) return false;

    for (let current: THREE.Object3D | null = object; current; current = current.parent) {
      const name = current.name.toLowerCase();
      // The skybox is a 12000x400x12000 box centred at y=70, so its TOP sits at
      // y=270 — the recurring "+270 in the sky" placement. Its MESH is named
      // `entity_<id>` (not "skybox") and carries no `noninteractive` layer, so
      // the name/layer guards below never saw it; the entity TYPE is the only
      // reliable signal, and it must be checked on the object AND its ancestors.
      const entityType = String(current.userData?.entityType ?? '').toLowerCase();
      if (
        current.userData?.isEditorHelper ||
        entityType === 'skybox' ||
        /(?:^|[-_\s])(skybox|sky[-_\s]?dome|sky)(?:$|[-_\s])/.test(name)
      ) {
        return false;
      }
    }
    return true;
  }

  /**
   * The editor places on the static level ground only. Other 'world'-layered
   * meshes (skybox, RTS ground, instanced props) are not placement targets.
   */
  private isEditorGround(object: THREE.Object3D): boolean {
    let current: THREE.Object3D | null = object;
    while (current) {
      if (current.userData?.isStaticLevelGround) return true;
      current = current.parent;
    }
    return false;
  }

  placePrefab(prefabIdOrEntityType: string, options: PlacePrefabOptions = {}): Entity | null {
    const proceduralPrimitive = this.placeProceduralPrimitive(prefabIdOrEntityType, options);
    if (proceduralPrimitive) return proceduralPrimitive;

    const prefabSystem = this.prefabSystem;
    const prefabId = this.resolvePrefabIdentifier(prefabIdOrEntityType);
    if (!prefabSystem || !prefabId) {
      this.log(`Unable to resolve prefab ${prefabIdOrEntityType}`);
      return null;
    }

    const position = options.position ?? this.getDefaultSpawnPosition();
    const rotation = options.rotation ?? { x: 0, y: 0, z: 0 };
    const scale = options.scale;
    let entity: Entity;
    try {
      entity = prefabSystem.create(prefabId, position, {
        rotation,
        scale,
        networked: false,
        entityId: options.entityId,
      });
    } catch (error) {
      this.log(`Failed to create prefab ${prefabId}: ${String(error)}`);
      return null;
    }

    if (!options.preservePlacementState) {
      entity.setPosition({ ...position });
      entity.setRotation({ ...rotation });
      if (scale) entity.setScale({ ...scale });
      this.entityRenderer.syncEntity(entity);
      this.ensurePlacedPrefabMeshAttachment(entity, prefabId);
      this.normalizePlacedPrefabPivot(entity);

      this.finalizePlacedEntity(entity, {
        entityType: options.entityType ?? entity.type,
        authority: options.authority ?? this.resolveAuthorityMode(),
        skipAuthoritySync: options.skipAuthoritySync,
      });
      if (options.selectAfterPlacement) this.selectionSystem?.setSelectedIds?.([entity.id]);
      this.recordSpawnCommand(entity);
    } else {
      // Deserialization/restore path: keep authored transform and avoid pivot
      // normalization or placement side effects that can offset/rebind visuals.
      this.entityRenderer.syncEntity(entity);
    }

    return entity;
  }

  private placeProceduralPrimitive(identifier: string, options: PlacePrefabOptions): Entity | null {
    const primitive = this.resolveProceduralPrimitive(identifier);
    if (!primitive) return null;
    if (typeof this.entityManager.createEntity !== 'function') {
      editorWarn('[PrefabPlacementSystem] EntityManager cannot create procedural primitives', { identifier });
      return null;
    }
    const position = options.position ?? this.getDefaultSpawnPosition();
    const entity = this.entityManager.createEntity(primitive.entityType, {
      position,
      rotation: options.rotation ?? { x: 0, y: 0, z: 0 },
      scale: options.scale ?? { x: 1, y: 1, z: 1 },
    });
    entity.addComponent({
      name: 'render',
      data: {
        meshType: primitive.meshType,
        color: 0xaaaaaa,
        roughness: 0.6,
        metalness: 0.1,
        geometry: primitive.geometry,
      },
    });
    entity.addComponent({ name: 'collider', data: primitive.collider });
    this.entityRenderer.syncEntity(entity);
    // Same attachment rule the prefab branch runs: a mesh materialized into a
    // parent that is not the live engine scene is invisible in the viewport
    // while its entity sits in the hierarchy. Covers primitives placed after
    // the first editor↔play cycle (see rebindSceneMeshes in EntityRenderer).
    this.ensurePlacedPrefabMeshAttachment(entity, primitive.entityType);
    this.finalizePlacedEntity(entity, {
      entityType: primitive.entityType,
      authority: options.authority ?? this.resolveAuthorityMode(),
      skipAuthoritySync: options.skipAuthoritySync,
    });
    if (options.selectAfterPlacement) this.selectionSystem?.setSelectedIds?.([entity.id]);
    this.recordSpawnCommand(entity);
    return entity;
  }

  private resolveProceduralPrimitive(identifier: string): {
    entityType: string;
    meshType: 'box' | 'sphere' | 'cylinder' | 'wedge' | 'plane' | 'capsule';
    geometry: Record<string, unknown>;
    collider: Record<string, unknown>;
  } | null {
    const key = String(identifier).trim().toLowerCase().replace(/-/g, '_');
    if (key === 'cube' || key === 'primitive_cube' || key === 'whitebox_cube') {
      return {
        entityType: 'EditorObject_Cube', meshType: 'box',
        geometry: { width: 2, height: 2, depth: 2 },
        collider: { type: 'collider', shape: 'box', size: { width: 2, height: 2, depth: 2 } },
      };
    }
    if (key === 'sphere' || key === 'primitive_sphere') {
      return {
        entityType: 'EditorObject_Sphere', meshType: 'sphere',
        geometry: { radius: 1, segments: 32 },
        collider: { type: 'collider', shape: 'sphere', size: { radius: 1 } },
      };
    }
    if (key === 'cylinder' || key === 'primitive_cylinder') {
      return {
        entityType: 'EditorObject_Cylinder', meshType: 'cylinder',
        geometry: { width: 2, height: 2, depth: 2, radialSegments: 24 },
        collider: { type: 'collider', shape: 'box', size: { width: 1.42, height: 2, depth: 1.42 } },
      };
    }
    if (key === 'wedge' || key === 'primitive_wedge') {
      return {
        entityType: 'EditorObject_Wedge', meshType: 'wedge',
        geometry: { width: 2, height: 2, depth: 2 },
        collider: { type: 'collider', shape: 'box', size: { width: 2, height: 2, depth: 2 } },
      };
    }
    if (key === 'plane' || key === 'primitive_plane' || key === 'surface_plane') {
      return {
        entityType: 'EditorObject_Plane', meshType: 'plane',
        geometry: { width: 4, height: 4 },
        collider: { type: 'collider', shape: 'box', size: { width: 4, height: 0.1, depth: 4 } },
      };
    }
    if (key === 'capsule' || key === 'primitive_capsule') {
      return {
        entityType: 'EditorObject_Capsule', meshType: 'capsule',
        geometry: { radius: 0.4, height: 1.2, radialSegments: 8 },
        collider: { type: 'collider', shape: 'capsule', size: { capsuleRadius: 0.4, capsuleHeight: 1.2 } },
      };
    }
    return null;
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

  private getEditorCommandServices(): {
    entityManager: {
      getEntity(entityId: string): Entity | null | undefined;
      destroyEntity(idOrEntity: string | Entity): boolean;
      createEntityFromData(data: EntityData, preferredId?: string): Entity;
    };
    entityRenderer: { syncEntity(entity: Entity): void };
    sceneGraph: { getParent(entityId: string): string | null | undefined; addChild(parentId: string, childId: string): void } | null;
    selection: { setSelectedIds(ids: string[]): void } | null;
    physicsSystem: { addBody?: NonNullable<PhysicsSystemAdapter['addBody']>; removeBody?: NonNullable<PhysicsSystemAdapter['removeBody']> } | null;
    onEntityRestored: (entity: Entity) => void;
  } {
    const setSelectedIds = this.selectionSystem?.setSelectedIds?.bind(this.selectionSystem);
    return {
      entityManager: this.entityManager,
      entityRenderer: this.entityRenderer,
      sceneGraph: this.sceneGraph,
      selection: setSelectedIds ? { setSelectedIds } : null,
      physicsSystem: this.physicsSystem
        ? { addBody: this.physicsSystem.addBody?.bind(this.physicsSystem), removeBody: this.physicsSystem.removeBody?.bind(this.physicsSystem) }
        : null,
      onEntityRestored: () => this.prefabSystem?.rebuildFromEntityManager?.(),
    };
  }

  private recordSpawnCommand(entity: Entity): void {
    if (!this.undoRedoSystem) return;
    this.undoRedoSystem.pushCompletedAction(new SpawnEntityCommand(
      entity.toJSON(),
      this.getEditorCommandServices(),
    ));
  }

  public recordSpawnedEntity(entity: Entity): void {
    this.recordSpawnCommand(entity);
  }

public selectPlacedEntity(entity: Entity): void {
    this.selectionSystem?.setSelectedIds?.([entity.id]);
  }

  /**
   * Late-bind the selection system.
   *
   * The runtime bootstrap constructs this system before the SelectionSystem
   * exists (`Engine.getSelectionSystem()` is still null at that point), so it
   * holds a null selection. A drop then threw in `getEditorCommandServices`
   * AFTER the entity was created; `spawnAt` caught it and returned null, so the
   * caller ran its fallback and spawned a SECOND copy — the "drag-in appears
   * twice stacked" bug. The editor stack calls this once the real one exists.
   */
  public setSelectionSystem(selectionSystem: SelectionSystemAdapter | null): void {
    this.selectionSystem = selectionSystem;
  }

  public syncEntityPhysics(entity: Entity): void {
    const collider = entity.getComponent('collider')?.data as {
      shape?: string;
      size?: { width?: number; height?: number; depth?: number; radius?: number };
      isTrigger?: boolean;
    } | undefined;
    if (!collider || !this.physicsSystem?.addBody) return;
    const size = collider.size ?? {};
    const isSphere = collider.shape === 'sphere';
    this.physicsSystem.removeBody?.(entity.id);
    this.physicsSystem.addBody(entity.id, {
      shape: isSphere ? 'sphere' : 'aabb',
      halfExtents: isSphere ? undefined : {
        x: Math.max(0.005, Number(size.width ?? 1) * 0.5),
        y: Math.max(0.005, Number(size.height ?? 1) * 0.5),
        z: Math.max(0.005, Number(size.depth ?? 1) * 0.5),
      },
      radius: isSphere ? Math.max(0.01, Number(size.radius ?? 0.5)) : undefined,
      layer: collider.isTrigger ? 'trigger' : 'environment',
      isStatic: true,
      isTrigger: collider.isTrigger === true,
      isSensor: collider.isTrigger === true,
    });
  }

  private recordDeleteCommand(entityData: EntityData, parentId: string | null): void {
    if (!this.undoRedoSystem) return;
    this.undoRedoSystem.pushCompletedAction(new DeleteEntityCommand(
      entityData,
      this.getEditorCommandServices(),
      `Delete ${entityData.type}`,
      parentId,
    ));
  }

  private stampEditorPlacementMetadata(entity: Entity, options: FinalizePlacementOptions): void {
    const existing = entity.getComponent('editorPlacement')?.data as Record<string, unknown> | undefined;
    const prefabData = entity.getComponent('prefab')?.data as { prefabName?: string } | undefined;
    const existingIsWhitebox = entity.type === 'Whitebox'
      || (existing?.isWhitebox === true)
      || (existing?.paintable === true);
    const kind = existingIsWhitebox
      ? 'whitebox'
      : entity.hasComponent('triggerVolume')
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

    this.stampSpawnPointDefaults(entity);
  }

  /**
   * Spawn markers get an editable `spawnPoint` component the moment they are
   * placed, seeded from the prefab's baked team so team-specific prefabs open
   * with the right value instead of defaulting to "Neutral".
   */
  private stampSpawnPointDefaults(entity: Entity): void {
    if (entity.hasComponent('spawnPoint')) return;

    const typeLower = (entity.type ?? '').toLowerCase();
    const prefabData = entity.getComponent('prefab')?.data as {
      tags?: unknown;
      metadata?: { gameplay?: { markerType?: unknown } };
    } | undefined;
    const markerType = String(prefabData?.metadata?.gameplay?.markerType ?? '').toLowerCase();
    const isSpawnMarker = typeLower.includes('spawnpoint')
      || typeLower.includes('spawn_point')
      || markerType.includes('spawn');
    if (!isSpawnMarker) return;

    entity.addComponent({
      name: 'spawnPoint',
      data: createSpawnPointComponent({ team: readSpawnTeamFromEntity(entity) }),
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

    // The cast starts ~1024m above the aim point, so the nearest hit is the
    // HIGHEST surface under it — wrong whenever surfaces stack. In the
    // editor-after-freeplay scene the transparent arena box top (y=270)
    // sits above the editor ground (y=0) the user actually aimed at, and
    // every placement snapped 270m up out of the editor frustum ("placed,
    // then gone — but still movable"). Walk hits down to the first surface
    // at/under the aim height; the buried-entity fallback (no such surface)
    // keeps the highest hit, which lifts buried spawns as before.
    const AIM_TOLERANCE_Y = 2;
    if (this.physicsSystem) {
      const ignored = new Set<string>(ignoreEntityId ? [ignoreEntityId] : []);
      let hit = this.physicsSystem.raycastFirst(origin, direction, {
        maxDistance,
        layerMask: ['environment'],
        ignore: [...ignored],
      });
      let guard = 0;
      while (hit && hit.point.y > position.y + AIM_TOLERANCE_Y && guard < 4) {
        ignored.add(hit.entityId);
        hit = this.physicsSystem.raycastFirst(origin, direction, {
          maxDistance,
          layerMask: ['environment'],
          ignore: [...ignored],
        });
        guard += 1;
      }
      if (hit) {
        return hit;
      }
    }

    const activeScene = Engine.getEngineScene() ?? this.scene;
    if (activeScene) {
      const originVec = new THREE.Vector3(origin.x, origin.y, origin.z);
      const directionVec = new THREE.Vector3(direction.x, direction.y, direction.z);
      this.raycaster.set(originVec, directionVec);
      const objects: THREE.Object3D[] = [];
      activeScene.traverseVisible((object: THREE.Object3D) => {
        // Meshes only: `traverseVisible` already enumerates every mesh, so a
        // non-recursive cast over this list hits the same ground without
        // descending into sprite children. The previous recursive cast over
        // layer-matched objects (groups included) tested every label/health
        // sprite in the scene, and `Sprite.raycast` logs an error per sprite
        // when no camera is set — 22 errors from one fallback cast during
        // map-sync deserialize. Filtering hits afterwards could not prevent
        // the log; the cast itself must not test sprites.
        if ((object as THREE.Mesh).isMesh && matchesRaycastLayers(object, ['world'])
          && object.userData?.isGizmo !== true
          && object.userData?.isEditorHelper !== true
          && object.userData?.isEditorPreview !== true) {
          objects.push(object);
        }
      });
      const intersects = this.raycaster.intersectObjects(objects, false).filter((intersection) => {
        // Kept as a guard so a non-mesh intersection (e.g. a Line) can never
        // be read as ground; the mesh-only collection above already keeps
        // sprites out of the cast itself.
        if (!(intersection.object as THREE.Mesh).isMesh) return false;
        const entityId = this.getEntityIdFromObject(intersection.object);
        return ignoreEntityId ? entityId !== ignoreEntityId : true;
      });
      if (intersects.length > 0) {
        // Same at/under-aim selection as the physics branch above: intersects
        // are sorted nearest-from-origin (descending height), so take the
        // first hit at/under the aim height, else the first hit overall.
        let first = intersects[0];
        for (const candidate of intersects) {
          const candidateY = renderPointToWorldSpace(activeScene, candidate.object, candidate.point).y;
          if (candidateY <= position.y + AIM_TOLERANCE_Y) {
            first = candidate;
            break;
          }
        }
        const normal = first.face
          ? first.face.normal.clone().transformDirection(first.object.matrixWorld).normalize()
          : new THREE.Vector3(0, 1, 0);
        // Mesh hits are in RENDER space (level group carries -origin);
        // entity Y is world space. Convert or the snap writes the origin
        // offset into every snapped entity.
        const worldPoint = renderPointToWorldSpace(activeScene, first.object, first.point);
        return {
          entityId: 'editor_ground_mesh',
          point: {
            x: worldPoint.x,
            y: worldPoint.y,
            z: worldPoint.z,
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

  private getDefaultSpawnPosition(): Vector3 {
    const activeCamera = getCamera() ?? this.camera;
    const cameraPosition = new THREE.Vector3();
    const forward = new THREE.Vector3(0, 0, -1);
    activeCamera.getWorldPosition(cameraPosition);
    forward.applyQuaternion(activeCamera.quaternion).normalize().multiplyScalar(5); // doctrine-allow: forward is a locally constructed scratch Vector3, mutated once and immediately consumed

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

  private normalizePlacedPrefabPivot(entity: Entity): void {
    const mesh = this.entityRenderer.getMeshForEntity?.(entity.id);
    if (!mesh) return;

    // LOCAL bounds relative to the mesh root — never world bounds.
    // `Box3.setFromObject` reads matrixWorld, which includes the entity
    // root's floating-origin window offset (`-origin`, e.g. y=-267 in the
    // editor). Subtracting that render-space min.y from the world-space
    // entity y teleported every placed prefab ~origin.y into the sky
    // ("placed, then gone") while the same measurement taken after the
    // window closed looked perfect. Local space has no origin in it.
    mesh.updateWorldMatrix(true, true);
    const meshToLocal = new THREE.Matrix4().copy(mesh.matrixWorld).invert();
    const scratch = new THREE.Matrix4();
    const corner = new THREE.Vector3();
    let localMinY = Number.POSITIVE_INFINITY;
    mesh.traverse((object) => {
      const part = object as THREE.Mesh;
      if (!part.isMesh || !part.geometry) return;
      if (!part.geometry.boundingBox) part.geometry.computeBoundingBox();
      const bb = part.geometry.boundingBox;
      if (!bb) return;
      scratch.multiplyMatrices(meshToLocal, part.matrixWorld);
      for (const cx of [bb.min.x, bb.max.x]) {
        for (const cy of [bb.min.y, bb.max.y]) {
          for (const cz of [bb.min.z, bb.max.z]) {
            corner.set(cx, cy, cz).applyMatrix4(scratch);
            if (corner.y < localMinY) localMinY = corner.y;
          }
        }
      }
    });

    if (!Number.isFinite(localMinY)) return;

    const current = entity.getPosition();
    const groundedY = current.y - localMinY;
    if (Math.abs(current.y - groundedY) <= 0.0001) return;

    entity.setPosition({ x: current.x, y: groundedY, z: current.z });
    this.entityRenderer.syncEntity(entity);
    editorInfo('[PrefabPlacementSystem] Normalized placed prefab pivot to ground', {
      entityId: entity.id,
      localBoundsMinY: localMinY,
      groundedY,
    });
  }

  private ensurePlacedPrefabMeshAttachment(entity: Entity, prefabId: string): void {
    const engineScene = Engine.getEngineScene();
    if (!engineScene) {
      return;
    }

    let mesh = this.entityRenderer.getMeshForEntity?.(entity.id);
    if (!mesh) {
      this.entityRenderer.syncEntity(entity);
      mesh = this.entityRenderer.getMeshForEntity?.(entity.id);
    }

    if (!mesh) {
      editorError('[PrefabPlacementSystem] Failed to materialize mesh for placed prefab entity', {
        prefabId,
        entityId: entity.id,
      });
      return;
    }

    if (!this.isObjectInScene(mesh, engineScene)) {
      // Re-home into the CANONICAL entity root, not the scene root itself: the
      // window offset for the floating origin
      // (`EntityRootOriginOffset.offsetEntityRootForRenderWindow`) applies to
      // the `entityRoot` group, so a mesh parented to the scene root is never
      // displaced during a window and reads as off from the camera by exactly
      // +origin while it IS drifting from §4b. The resolver is the same
      // by-name convention the render window and the rebind use.
      resolveEntityRoot(engineScene).add(mesh);
      editorWarn('[PrefabPlacementSystem] Reattached detached prefab mesh to the live entity root', {
        prefabId,
        entityId: entity.id,
      });
    }

    // Ensure placed prefabs are editor-selectable: SelectionSystem raycasts
    // only meshes whose raycast layers include 'editor'. Meshes materialized
    // outside EntityRenderer's createMeshForEntity (e.g. prefab templates or
    // fallback paths) can miss the layer tag and become unclickable.
    setRaycastLayers(mesh, ['world', 'editor']);

    const assetKey = this.getAssetKeyFromRenderComponent(entity);
    if (assetKey && this.isFallbackMesh(mesh)) {
      entity.addComponent({
        name: 'assetLoadFallback',
        data: { assetKey, prefabId, fallback: true },
      });
      editorWarn('[AssetLoader] Using procedural fallback mesh for placed prefab', {
        prefabId,
        entityId: entity.id,
        assetKey,
      });
    }
  }

  private isObjectInScene(object: THREE.Object3D, scene: THREE.Scene): boolean {
    let current: THREE.Object3D | null = object;
    while (current) {
      if (current === scene) {
        return true;
      }
      current = current.parent;
    }
    return false;
  }

  private getAssetKeyFromRenderComponent(entity: Entity): string | null {
    const renderData = entity.getComponent('render')?.data as { geometry?: { assetKey?: unknown } } | undefined;
    const assetKey = renderData?.geometry?.assetKey;
    return typeof assetKey === 'string' && assetKey.trim().length > 0 ? assetKey : null;
  }

  private isFallbackMesh(root: THREE.Object3D): boolean {
    let missingAsset = root.userData?.missingAsset === true;
    root.traverse((child) => {
      if (child.userData?.missingAsset === true) {
        missingAsset = true;
      }
    });
    return missingAsset;
  }

  private log(message: string): void {
    if (!this.enableLogging) return;
    editorLog(`[PrefabPlacementSystem] ${message}`);
  }
}
