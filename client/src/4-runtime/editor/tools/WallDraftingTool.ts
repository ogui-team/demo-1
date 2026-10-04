import { editorError, editorInfo, editorLog, editorWarn } from '../EditorLogger';
import * as THREE from 'three';
import { Entity, gameBus, SceneGraph } from '@engine/1-kernel/core/public-api';
import { ViewportRaycastManager } from './ViewportRaycastManager';
import { EditorToolCoordinator } from './EditorToolCoordinator';
import { RoomGroupingSystem } from './RoomGroupingSystem';
import { BiomeSystem, type BiomeType } from './BiomeSystem';
import type { PlacePrefabOptions } from './PrefabPlacementSystem';
import { getCamera, switchToOrthographicCamera, switchToPerspectiveCamera } from '../../../2-systems/render/Camera';
import { createRenderComponent } from '../../../2-systems/gameplay/game/components/RenderComponent';
import { createBoxCollider } from '../../../2-systems/gameplay/game/components/ColliderComponent';

export type DraftingState = 'IDLE' | 'DRAWING';

export interface Linedef {
  start: THREE.Vector3;
  end: THREE.Vector3;
}

export interface WallDraftingToolConfig {
  gridSize?: number;
  vertexRadius?: number;
  lineColor?: number;
  vertexColor?: number;
  wallHeight?: number;
  wallThickness?: number;
  entityManager?: WallDraftingEntityManagerAdapter;
  entityRenderer?: WallDraftingEntityRendererAdapter;
  placementFinalizer?: WallDraftingPlacementFinalizerAdapter;
  sceneGraph?: SceneGraph;
  roomGroupingSystem?: RoomGroupingSystem;
  biomeSystem?: BiomeSystem;
}

const MERGE_RADIUS = 1.5;

interface WallDraftingEntityManagerAdapter {
  createEntity(
    type: string,
    transform?: { position?: { x: number; y: number; z: number }; rotation?: { x: number; y: number; z: number } },
  ): Entity;
  /**
   * Present because the room-grouping port demands it, not because this tool
   * reads an entity.
   *
   * `RoomGroupingSystem.createRoom` only calls `createEntity` itself, but it
   * stores the manager it is handed so `setRoomBiome` can write the biome onto
   * the room's entities later. The stored field is typed `RoomEntityManager`,
   * which requires `getEntity`, so the parameter — and therefore this adapter —
   * has to provide it. Declaring only what a given method calls is the better
   * rule, and it is the one this class used; it just is not available when the
   * value is being passed on to something that needs more than the current call
   * does.
   */
  getEntity(id: string): Entity | null | undefined;
}

interface WallDraftingEntityRendererAdapter {
  syncEntity(entity: Entity): void;
}

interface WallDraftingPlacementFinalizerAdapter {
  finalizePlacedEntity(entity: Entity, options?: { entityType?: string; skipAuthoritySync?: boolean }): void;
  placePrefab?(prefabIdOrEntityType: string, options?: PlacePrefabOptions): Entity | null;
}

interface RoomPolygonData {
  points: THREE.Vector3[];
  center: THREE.Vector3;
  area: number;
  bounds: { min: THREE.Vector3; max: THREE.Vector3 };
}

export class WallDraftingTool {
  private readonly scene: THREE.Scene;
  private readonly canvas: HTMLCanvasElement;
  private readonly editorToolCoordinator: EditorToolCoordinator;
  private readonly gridSize: number;
  private readonly vertexRadius: number;
  private readonly lineColor: number;
  private readonly vertexColor: number;
  private readonly wallHeight: number;
  private readonly wallThickness: number;
  private readonly raycastManager: ViewportRaycastManager;
  private readonly draftingPlane: THREE.Plane;
  private readonly vertexGroup: THREE.Group;
  private readonly lineGroup: THREE.Group;
  private readonly entityManager: WallDraftingEntityManagerAdapter | null;
  private readonly entityRenderer: WallDraftingEntityRendererAdapter | null;
  private readonly placementFinalizer: WallDraftingPlacementFinalizerAdapter | null;
  private readonly sceneGraph: SceneGraph | null;
  private readonly roomGroupingSystem: RoomGroupingSystem | null;
  private readonly biomeSystem: BiomeSystem | null;
  private readonly lifecycleDisposers: Array<() => void> = [];

  private draftState: DraftingState = 'IDLE';
  private anchorVertex: THREE.Vector3 | null = null;
  private firstVertex: THREE.Vector3 | null = null;
  private tempLine: THREE.Line | null = null;
  private vertices: THREE.Vector3[] = [];
  private linedefs: Linedef[] = [];
  private committedLines: THREE.Line[] = [];
  private currentRoomLineStartIndex: number | null = null;
  private savedPerspectivePosition: THREE.Vector3 | null = null;
  private savedPerspectiveQuaternion: THREE.Quaternion | null = null;
  private savedPerspectiveUp: THREE.Vector3 | null = null;
  private overlayVisible = true;
  private isPanning = false;
  private spaceHeld = false;
  private lastPanClientX = 0;
  private lastPanClientY = 0;
  private selectedBiome: BiomeType = 'default';

  constructor(
    scene: THREE.Scene,
    canvas: HTMLCanvasElement,
    editorToolCoordinator: EditorToolCoordinator,
    config: WallDraftingToolConfig = {},
  ) {
    this.scene = scene;
    this.canvas = canvas;
    this.editorToolCoordinator = editorToolCoordinator;
    this.gridSize = config.gridSize ?? 1.0;
    this.vertexRadius = config.vertexRadius ?? 0.08;
    this.lineColor = config.lineColor ?? 0x00ff88;
    this.vertexColor = config.vertexColor ?? 0x00ff88;
    this.wallHeight = config.wallHeight ?? 3;
    this.wallThickness = config.wallThickness ?? 0.5;
    this.raycastManager = new ViewportRaycastManager({ raycastDistance: 20000 });
    this.draftingPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this.entityManager = config.entityManager ?? null;
    this.entityRenderer = config.entityRenderer ?? null;
    this.placementFinalizer = config.placementFinalizer ?? null;
    this.sceneGraph = config.sceneGraph ?? null;
    this.roomGroupingSystem = config.roomGroupingSystem ?? null;
    this.biomeSystem = config.biomeSystem ?? null;
    this.selectedBiome = 'default';

    this.vertexGroup = new THREE.Group();
    this.lineGroup = new THREE.Group();
    this.vertexGroup.name = 'wallDraftingVertexGroup';
    this.lineGroup.name = 'wallDraftingLineGroup';
    this.vertexGroup.userData.isEditorGizmo = true;
    this.lineGroup.userData.isEditorGizmo = true;
    this.vertexGroup.userData.isDraftingGroup = true;
    this.lineGroup.userData.isDraftingGroup = true;
    this.scene.add(this.vertexGroup);
    this.scene.add(this.lineGroup);

    if (this.editorToolCoordinator.getEditorMode() === 'WALL_DRAFTING') {
      this.activateDraftingCamera();
    }

    this.lifecycleDisposers.push(
      gameBus.on('EDITOR_MODE_CHANGED', ({ mode, previousMode }) => {
        if (mode === 'WALL_DRAFTING') {
          this.activateDraftingCamera();
          return;
        }
        // Only restore when WE owned the previous drafting mode. Without this
        // guard, every drafting tool's listener restored the perspective camera
        // on any mode change, so the last-registered listener overwrote the
        // newly activated drafting camera of the other tool.
        if (previousMode === 'WALL_DRAFTING') {
          if (this.draftState === 'DRAWING') {
            this.cancelCurrentSegment();
          }
          this.restorePerspectiveCamera();
        }
      }),
      gameBus.on('WALL_DRAFTING_CLEAR_REQUESTED', () => {
        this.clearDraftedGeometry();
      }),
      gameBus.on('WALL_DRAFTING_COMMIT_REQUESTED', () => {
        this.commitClosedRoomsToWorld();
      }),
    );
  }

  isActive(): boolean {
    return this.editorToolCoordinator.isWallDraftingMode();
  }

  handleKeyDown(event: KeyboardEvent): boolean {
    if (!this.isActive()) return false;
    if (event.code === 'Space') {
      this.spaceHeld = true;
      event.preventDefault();
      return true;
    }
    if (event.repeat) {
      event.preventDefault();
      return true;
    }
    if (event.key === 'Escape') {
      if (this.draftState === 'DRAWING') {
        try {
          this.cancelCurrentSegment();
        } catch (error) {
          editorError('[WallDraftingTool] Error canceling segment on Escape', {
            error: error instanceof Error ? error.message : String(error),
            draftState: this.draftState,
          });
          // Continue gracefully even if cancel fails
        }
        return true;
      }
      try {
        gameBus.emit('EDITOR_MODE_CHANGE_REQUESTED', {
          mode: 'OBJECT_SELECT',
          reason: 'escape_exit_drafting',
          source: 'hotkey',
          timestamp: Date.now(),
        });
      } catch (error) {
        editorError('[WallDraftingTool] Error emitting mode change on Escape', error);
      }
      return true;
    }
    if (event.key.toLowerCase() === 'c') {
      try {
        this.clearDraftedGeometry();
      } catch (error) {
        editorError('[WallDraftingTool] Error clearing draft on C key', {
          error: error instanceof Error ? error.message : String(error),
        });
        // Continue gracefully
      }
      return true;
    }
    return false;
  }

  handleKeyUp(event: KeyboardEvent): boolean {
    if (!this.isActive()) return false;
    if (event.code === 'Space') {
      this.spaceHeld = false;
      return true;
    }
    return false;
  }

  handleDoubleClick(event: MouseEvent): boolean {
    if (!this.isActive()) return false;
    return false;
  }

  handlePointerDown(event: MouseEvent): boolean {
    if (!this.isActive()) return false;
    const shouldStartPan = event.button === 2 || event.button === 1 || (event.button === 0 && this.spaceHeld);
    if (shouldStartPan) {
      this.startPan(event.clientX, event.clientY);
      event.preventDefault();
      return true;
    }

    if (event.button !== 0) {
      return true;
    }

    const worldPoint = this.getSnappedIntersection(event);
    if (!worldPoint) {
      return true;
    }

    if (this.draftState === 'IDLE') {
      this.beginLine(worldPoint);
      return true;
    }

    if (this.draftState === 'DRAWING') {
      this.commitVertex(worldPoint);
      return true;
    }

    return true;
  }

  handlePointerMove(event: MouseEvent): boolean {
    if (!this.isActive()) return false;
    if (this.isPanning) {
      this.panCamera(event);
      return true;
    }
    if (this.draftState !== 'DRAWING') {
      return true;
    }

    const worldPoint = this.getSnappedIntersection(event);
    if (!worldPoint) {
      return true;
    }
    this.updateTemporaryLine(worldPoint);
    return true;
  }

  handlePointerUp(_event: MouseEvent): boolean {
    if (!this.isActive()) return false;
    if (this.isPanning) {
      this.endPan();
      return true;
    }
    return true;
  }

  handleWheel(event: WheelEvent): boolean {
    if (!this.isActive()) return false;
    const camera = getCamera();
    if (camera instanceof THREE.OrthographicCamera) {
      event.preventDefault();
      const zoomStep = event.deltaY < 0 ? 0.1 : -0.1;
      camera.zoom = Math.max(0.2, Math.min(10, camera.zoom + zoomStep));
      camera.updateProjectionMatrix();
      return true;
    }
    // Perspective camera means drafting camera activation failed or was
    // overwritten; do not consume the wheel event so EditorController can
    // still dolly the camera.
    return false;
  }

  private startPan(clientX: number, clientY: number): void {
    this.isPanning = true;
    this.lastPanClientX = clientX;
    this.lastPanClientY = clientY;
  }

  private endPan(): void {
    this.isPanning = false;
  }

  private panCamera(event: MouseEvent): void {
    const camera = getCamera();
    if (!(camera instanceof THREE.OrthographicCamera)) return;

    const deltaX = event.clientX - this.lastPanClientX;
    const deltaY = event.clientY - this.lastPanClientY;
    this.lastPanClientX = event.clientX;
    this.lastPanClientY = event.clientY;

    const panSpeed = 0.02 * Math.max(0.5, camera.zoom);
    camera.position.x -= deltaX * panSpeed;
    camera.position.z += deltaY * panSpeed;
    camera.up.set(0, 0, -1);
    camera.lookAt(new THREE.Vector3(camera.position.x, 0, camera.position.z));
    camera.updateProjectionMatrix();
  }

  private getSnappedIntersection(event: MouseEvent): THREE.Vector3 | null {
    const camera = getCamera();
    if (!camera) return null;

    const mouse = this.raycastManager.createMouseVector(event, this.canvas);
    const hit = this.raycastManager.raycastPlane(mouse, camera, this.draftingPlane);
    if (!hit) return null;

    const mergeTarget = this.getMergeTarget(hit);
    if (mergeTarget) {
      return mergeTarget.clone();
    }

    return this.snapToGrid(hit, this.gridSize);
  }

  private getMergeTarget(point: THREE.Vector3): THREE.Vector3 | null {
    let closest: THREE.Vector3 | null = null;
    let bestDistance = Infinity;
    for (const vertex of this.vertices) {
      const distance = vertex.distanceTo(point);
      if (distance < bestDistance) {
        bestDistance = distance;
        closest = vertex;
      }
    }
    return bestDistance < MERGE_RADIUS ? closest : null;
  }

  private snapToGrid(point: THREE.Vector3, gridSize: number): THREE.Vector3 {
    return new THREE.Vector3(
      Math.round(point.x / gridSize) * gridSize,
      0,
      Math.round(point.z / gridSize) * gridSize,
    );
  }

  private beginLine(position: THREE.Vector3): void {
    this.anchorVertex = position.clone();
    this.firstVertex = position.clone();
    this.currentRoomLineStartIndex = this.committedLines.length;
    this.draftState = 'DRAWING';
    this.vertices.push(this.anchorVertex.clone());
    this.createVertexMarker(this.anchorVertex);
    this.createTemporaryLine(this.anchorVertex, this.anchorVertex);
  }

  private commitVertex(position: THREE.Vector3): void {
    if (!this.anchorVertex) return;
    const start = this.anchorVertex.clone();
    const end = position.clone();

    // Don't create zero-length lines
    if (start.distanceTo(end) < 0.001) {
      return;
    }

    // Check if we're closing the room (connecting back to the first vertex)
    const isClosingRoom: boolean =
      this.firstVertex !== null && end.distanceTo(this.firstVertex) < 0.001;
    const isExistingVertex = this.vertices.some((vertex) => vertex.distanceTo(end) < 0.001);

    this.linedefs.push({ start, end });
    this.createCommittedLine(start, end, isClosingRoom);

    if (isClosingRoom) {
      this.colorClosedRoom();
      this.draftState = 'IDLE';
      this.anchorVertex = null;
      this.firstVertex = null;
      this.currentRoomLineStartIndex = null;
      if (this.tempLine) {
        this.lineGroup.remove(this.tempLine);
        this.tempLine.geometry.dispose();
        if (this.tempLine.material instanceof THREE.Material) {
          this.tempLine.material.dispose();
        }
        this.tempLine = null;
      }
    } else {
      this.anchorVertex = end;

      if (!isExistingVertex) {
        this.vertices.push(end.clone());
        this.createVertexMarker(end);
      }

      this.updateTemporaryLine(end);
    }
  }

  private cancelCurrentSegment(): void {
    this.draftState = 'IDLE';
    this.anchorVertex = null;
    this.firstVertex = null;
    this.currentRoomLineStartIndex = null;
    if (this.tempLine) {
      this.lineGroup.remove(this.tempLine);
      this.tempLine.geometry.dispose();
      if (this.tempLine.material instanceof THREE.Material) {
        this.tempLine.material.dispose();
      }
      this.tempLine = null;
    }
  }

  private createVertexMarker(position: THREE.Vector3): void {
    const geometry = new THREE.SphereGeometry(this.vertexRadius, 10, 10);
    const material = new THREE.MeshBasicMaterial({ color: this.vertexColor });
    const marker = new THREE.Mesh(geometry, material);
    marker.position.copy(position);
    marker.userData.isDraftingMarker = true;
    this.vertexGroup.add(marker);
  }

  private createCommittedLine(start: THREE.Vector3, end: THREE.Vector3, isClosing: boolean = false): void {
    const geometry = new THREE.BufferGeometry().setFromPoints([start, end]);
    const lineColor = isClosing ? 0xFFFF00 : this.lineColor;
    const material = new THREE.LineBasicMaterial({ color: lineColor, linewidth: 2 });
    const line = new THREE.Line(geometry, material);
    line.frustumCulled = false;
    line.userData.isDraftingLine = true;
    line.userData.isClosedRoomLine = isClosing;
    this.lineGroup.add(line);
    this.committedLines.push(line);
  }

  private colorClosedRoom(): void {
    if (this.currentRoomLineStartIndex === null) {
      return;
    }

    for (let index = this.currentRoomLineStartIndex; index < this.committedLines.length; index += 1) {
      const line = this.committedLines[index];
      const material = line.material;
      if (material instanceof THREE.LineBasicMaterial) {
        material.color.setHex(0xffff00);
      }
      line.userData.isClosedRoomLine = true;
    }
  }

  private createTemporaryLine(start: THREE.Vector3, end: THREE.Vector3): void {
    if (this.tempLine) {
      this.lineGroup.remove(this.tempLine);
      this.tempLine.geometry.dispose();
      (this.tempLine.material as THREE.Material).dispose();
      this.tempLine = null;
    }

    const geometry = new THREE.BufferGeometry().setFromPoints([start, end]);
    const material = new THREE.LineDashedMaterial({
      color: this.lineColor,
      dashSize: 0.25,
      gapSize: 0.15,
      linewidth: 1,
    });
    const line = new THREE.Line(geometry, material);
    line.computeLineDistances();
    line.frustumCulled = false;
    line.userData.isDraftingLine = true;
    this.tempLine = line;
    this.lineGroup.add(line);
  }

  private updateTemporaryLine(position: THREE.Vector3): void {
    if (!this.anchorVertex) return;
    if (!this.tempLine) {
      this.createTemporaryLine(this.anchorVertex, position);
      return;
    }

    const geometry = this.tempLine.geometry as THREE.BufferGeometry;
    const points = [this.anchorVertex.clone(), position.clone()];
    geometry.setFromPoints(points);
    geometry.computeBoundingSphere();
    this.tempLine.computeLineDistances();
  }

  private clearDraftedGeometry(): void {
    this.cancelCurrentSegment();
    this.vertices = [];
    this.linedefs = [];
    this.committedLines = [];
    this.firstVertex = null;
    this.clearGroup(this.vertexGroup);
    this.clearGroup(this.lineGroup);
  }

  disable(): void {
    this.cancelCurrentSegment();
    this.setOverlayVisible(false);
    this.restorePerspectiveCamera();
    this.draftState = 'IDLE';
    this.anchorVertex = null;
    this.firstVertex = null;
  }

  private clearGroup(group: THREE.Group): void {
    for (const child of [...group.children]) {
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        if (Array.isArray(child.material)) {
          child.material.forEach((material) => material.dispose());
        } else {
          child.material.dispose();
        }
      } else if (child instanceof THREE.Line) {
        child.geometry.dispose();
        if (Array.isArray(child.material)) {
          child.material.forEach((material) => material.dispose());
        } else {
          child.material.dispose();
        }
      }
      group.remove(child);
    }
  }

  setOverlayVisible(visible: boolean): void {
    if (visible === this.overlayVisible) return;
    this.overlayVisible = visible;
    if (visible) {
      if (!this.vertexGroup.parent) {
        this.scene.add(this.vertexGroup);
      }
      if (!this.lineGroup.parent) {
        this.scene.add(this.lineGroup);
      }
      if (this.isActive()) {
        this.activateDraftingCamera();
      }
    } else {
      if (this.vertexGroup.parent) {
        this.vertexGroup.parent.remove(this.vertexGroup);
      }
      if (this.lineGroup.parent) {
        this.lineGroup.parent.remove(this.lineGroup);
      }
    }
  }

  destroy(): void {
    if (this.lifecycleDisposers.length > 0) {
      while (this.lifecycleDisposers.length > 0) {
        this.lifecycleDisposers.pop()?.();
      }
    }

    this.disable();
    this.clearDraftedGeometry();

    if (this.vertexGroup.parent) {
      this.vertexGroup.parent.remove(this.vertexGroup);
    }
    if (this.lineGroup.parent) {
      this.lineGroup.parent.remove(this.lineGroup);
    }

    this.clearGroup(this.vertexGroup);
    this.clearGroup(this.lineGroup);
  }

  /**
   * Set the biome for the next room that will be created
   */
  setBiomeForNextRoom(biome: BiomeType): void {
    this.selectedBiome = biome;
    gameBus.emit('stateMutation', {
      source: 'WallDraftingTool',
      path: 'wallDrafting.selectedBiome',
      changedCount: 1,
    });
  }

  /**
   * Get the currently selected biome
   */
  getSelectedBiome(): BiomeType {
    return this.selectedBiome;
  }

  private commitClosedRoomsToWorld(): number {
    if (!this.entityManager || !this.entityRenderer) {
      editorWarn('[WallDraftingTool] Unable to create room entities because editor entity services are unavailable.');
      return 0;
    }

    // First pass: collect all closed room loops
    const closedRoomLineIndices: number[] = [];
    for (let index = 0; index < this.committedLines.length; index += 1) {
      if (this.committedLines[index].userData.isClosedRoomLine) {
        closedRoomLineIndices.push(index);
      }
    }

    if (closedRoomLineIndices.length === 0) {
      return 0;
    }

    let totalEntitiesCreated = 0;
    const wallIds: string[] = [];
    let floorId: string | null = null;

    // Second pass: create wall entities for each closed room line
    for (const index of closedRoomLineIndices) {
      const linedef = this.linedefs[index];
      if (!linedef) {
        continue;
      }

      const dx = linedef.end.x - linedef.start.x;
      const dz = linedef.end.z - linedef.start.z;
      const length = Math.sqrt((dx * dx) + (dz * dz));
      if (length < 0.001) {
        continue;
      }

      const center = {
        x: (linedef.start.x + linedef.end.x) * 0.5,
        y: this.wallHeight * 0.5,
        z: (linedef.start.z + linedef.end.z) * 0.5,
      };
      const rotation = {
        x: 0,
        y: -Math.atan2(dz, dx),
        z: 0,
      };

      const entity = this.entityManager.createEntity('EditorObject_Wall', {
        position: center,
        rotation,
      });
      entity.addComponent({
        name: 'render',
        data: createRenderComponent('box', 0x8fac8f, {
          width: length,
          height: this.wallHeight,
          depth: this.wallThickness,
        }),
      });
      entity.addComponent({
        name: 'collider',
        data: createBoxCollider(length, this.wallHeight, this.wallThickness, {
          isStatic: true,
        }),
      });

      if (this.placementFinalizer) {
        this.placementFinalizer.finalizePlacedEntity(entity, {
          entityType: entity.type,
        });
      } else {
        this.entityRenderer.syncEntity(entity);
      }

      wallIds.push(entity.id);
      totalEntitiesCreated += 1;
    }

    const roomPolygon = closedRoomLineIndices.length > 2
      ? this.buildClosedRoomPolygon(closedRoomLineIndices)
      : null;

    // Third pass: create floor entity for the closed room
    if (roomPolygon) {
      const floorCreated = this.createFloorForClosedRoom(roomPolygon);
      if (floorCreated) {
        floorId = floorCreated;
        totalEntitiesCreated += 1;
      }
    }

    // Fourth pass: group room entities into a hierarchy
    if (this.roomGroupingSystem && this.sceneGraph && wallIds.length > 0) {
      try {
        const roomId = this.roomGroupingSystem.createRoom(
          this.entityManager,
          this.selectedBiome,
          wallIds,
          floorId || undefined,
        );

        // Assign biome metadata
        if (this.biomeSystem) {
          this.biomeSystem.assignBiomeToRoom(roomId, this.selectedBiome);
          editorLog('[WallDraftingTool] Room biome assigned', {
            roomId,
            biome: this.selectedBiome,
          });
        }

        if (roomPolygon) {
          totalEntitiesCreated += this.spawnBiomeDecorationsForRoom(roomId, roomPolygon, this.selectedBiome);
        }
      } catch (error) {
        editorError('[WallDraftingTool] Error grouping room entities', error);
      }
    }

    if (totalEntitiesCreated > 0) {
      this.clearDraftedGeometry();
      editorLog('[WallDraftingTool] Room committed', {
        totalEntities: totalEntitiesCreated,
        walls: wallIds.length,
        floor: !!floorId,
        biome: this.selectedBiome,
      });
    }

    return totalEntitiesCreated;
  }

  /**
   * Extract polygon points from closed room lines and create a floor entity
   * @returns floor entity ID if created, null otherwise
   */
  private createFloorForClosedRoom(roomPolygon: RoomPolygonData): string | null {
    if (!this.entityManager) {
      return null;
    }

    try {
      const { center, area, bounds } = roomPolygon;

      if (area < 0.1) {
        editorWarn('[WallDraftingTool] Room area too small for floor');
        return null;
      }

      // Create floor entity
      const floorEntity = this.entityManager.createEntity('EditorObject_Floor', {
        position: { x: center.x, y: 0.05, z: center.z }, // Slight offset to prevent z-fighting
        rotation: { x: 0, y: 0, z: 0 },
      });
      const floorWidth = bounds.max.x - bounds.min.x;
      const floorDepth = bounds.max.z - bounds.min.z;

      floorEntity.addComponent({
        name: 'render',
        data: createRenderComponent('box', 0x6b7a6b, {
          width: floorWidth,
          height: 0.1, // Thin floor plane
          depth: floorDepth,
        }),
      });

      // Optional: Add collider for interior collision
      floorEntity.addComponent({
        name: 'collider',
        data: createBoxCollider(floorWidth, 0.1, floorDepth, {
          isStatic: true,
        }),
      });

      // Store floor metadata
      floorEntity.addComponent({
        name: 'room',
        data: {
          biome: this.selectedBiome,
          area: area,
          createdAt: Date.now(),
          type: 'floor',
        },
      });

      if (this.placementFinalizer) {
        this.placementFinalizer.finalizePlacedEntity(floorEntity, {
          entityType: floorEntity.type,
        });
      } else if (this.entityRenderer) {
        this.entityRenderer.syncEntity(floorEntity);
      }

      editorLog('[WallDraftingTool] Floor created', {
        id: floorEntity.id,
        center,
        area: area.toFixed(2),
        dimensions: { width: floorWidth.toFixed(2), depth: floorDepth.toFixed(2) },
      });

      return floorEntity.id;
    } catch (error) {
      editorError('[WallDraftingTool] Error creating floor', error);
      return null;
    }
  }

  private buildClosedRoomPolygon(closedRoomLineIndices: number[]): RoomPolygonData | null {
    if (closedRoomLineIndices.length < 3) {
      return null;
    }

    const points: THREE.Vector3[] = [];
    const visited = new Set<number>();
    let currentStart = this.linedefs[closedRoomLineIndices[0]].start.clone();
    points.push(currentStart.clone());
    visited.add(closedRoomLineIndices[0]);

    while (visited.size < closedRoomLineIndices.length) {
      let found = false;
      for (const lineIndex of closedRoomLineIndices) {
        if (visited.has(lineIndex)) continue;

        const linedef = this.linedefs[lineIndex];
        const tolerance = 0.1;

        if (this.pointsClose(currentStart, linedef.start, tolerance)) {
          points.push(linedef.end.clone());
          currentStart = linedef.end.clone();
          visited.add(lineIndex);
          found = true;
          break;
        }
        if (this.pointsClose(currentStart, linedef.end, tolerance)) {
          points.push(linedef.start.clone());
          currentStart = linedef.start.clone();
          visited.add(lineIndex);
          found = true;
          break;
        }
      }

      if (!found) {
        editorWarn('[WallDraftingTool] Incomplete closed room loop detected');
        return null;
      }
    }

    return {
      points,
      center: this.calculatePolygonCenter(points),
      area: this.calculatePolygonArea(points),
      bounds: this.calculateBoundingBox(points),
    };
  }

  private spawnBiomeDecorationsForRoom(roomId: string, roomPolygon: RoomPolygonData, biome: BiomeType): number {
    const placementSystem = this.placementFinalizer;
    const roomGroupingSystem = this.roomGroupingSystem;
    const biomeSystem = this.biomeSystem;
    if (!placementSystem?.placePrefab || !roomGroupingSystem || !biomeSystem) {
      return 0;
    }

    const assetPrefabs = biomeSystem.getAssetsForBiome(biome);
    if (assetPrefabs.length === 0 || roomPolygon.area < 4) {
      return 0;
    }

    const width = roomPolygon.bounds.max.x - roomPolygon.bounds.min.x;
    const depth = roomPolygon.bounds.max.z - roomPolygon.bounds.min.z;
    const inset = Math.max(0.6, Math.min(1.6, Math.min(width, depth) * 0.14));
    const minX = roomPolygon.bounds.min.x + inset;
    const maxX = roomPolygon.bounds.max.x - inset;
    const minZ = roomPolygon.bounds.min.z + inset;
    const maxZ = roomPolygon.bounds.max.z - inset;
    if (minX >= maxX || minZ >= maxZ) {
      return 0;
    }

    const spawnCount = Math.max(1, Math.min(6, Math.floor(roomPolygon.area / 12)));
    const spawned: Array<{ x: number; z: number }> = [];
    let created = 0;

    for (let index = 0; index < spawnCount; index += 1) {
      const prefabId = assetPrefabs[index % assetPrefabs.length];
      let placed = false;

      for (let attempt = 0; attempt < 18; attempt += 1) {
        const tx = (((index * 7) + (attempt * 5) + 3) % 17) / 16;
        const tz = (((index * 11) + (attempt * 3) + 5) % 19) / 18;
        const x = THREE.MathUtils.lerp(minX, maxX, tx);
        const z = THREE.MathUtils.lerp(minZ, maxZ, tz);
        if (!this.isPointInsidePolygonXZ(x, z, roomPolygon.points)) {
          continue;
        }

        const spacing = prefabId.includes('tree') ? 2.4 : prefabId.includes('pillar') || prefabId.includes('arch') ? 2.0 : 1.25;
        const overlaps = spawned.some((item) => {
          const dx = item.x - x;
          const dz = item.z - z;
          return Math.sqrt((dx * dx) + (dz * dz)) < spacing;
        });
        if (overlaps) {
          continue;
        }

        const rotationY = ((index * 67) + (attempt * 23)) * (Math.PI / 180);
        const scaleValue = prefabId.includes('tree')
          ? 0.85
          : prefabId.includes('arch') || prefabId.includes('dungeon_')
            ? 0.72
            : prefabId.includes('pillar')
              ? 0.82
              : 0.95;
        const entity = placementSystem.placePrefab(prefabId, {
          position: { x, y: 0.05, z },
          rotation: { x: 0, y: rotationY, z: 0 },
          scale: { x: scaleValue, y: scaleValue, z: scaleValue },
          source: 'biome_room_generation',
        });
        if (!entity) {
          break;
        }

        roomGroupingSystem.addDecorationToRoom(roomId, entity.id);
        spawned.push({ x, z });
        created += 1;
        placed = true;
        break;
      }

      if (!placed) {
        editorWarn('[WallDraftingTool] Unable to place biome decoration inside room', {
          roomId,
          biome,
          prefabId,
        });
      }
    }

    if (created > 0) {
      editorLog('[WallDraftingTool] Biome decorations spawned', {
        roomId,
        biome,
        count: created,
      });
    }

    return created;
  }

  private isPointInsidePolygonXZ(x: number, z: number, points: THREE.Vector3[]): boolean {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
      const xi = points[i].x;
      const zi = points[i].z;
      const xj = points[j].x;
      const zj = points[j].z;
      const intersects = ((zi > z) !== (zj > z))
        && (x < ((xj - xi) * (z - zi)) / ((zj - zi) || Number.EPSILON) + xi);
      if (intersects) {
        inside = !inside;
      }
    }
    return inside;
  }

  /**
   * Check if two points are close enough (within tolerance)
   */
  private pointsClose(a: THREE.Vector3, b: THREE.Vector3, tolerance: number): boolean {
    const dx = a.x - b.x;
    const dz = a.z - b.z;
    return Math.sqrt(dx * dx + dz * dz) <= tolerance;
  }

  /**
   * Calculate the center point of a polygon (simple average of all points)
   */
  private calculatePolygonCenter(points: THREE.Vector3[]): THREE.Vector3 {
    const sum = new THREE.Vector3();
    for (const point of points) {
      sum.add(point);
    }
    sum.divideScalar(points.length);
    return sum;
  }

  /**
   * Calculate polygon area using the shoelace formula (2D, in XZ plane)
   */
  private calculatePolygonArea(points: THREE.Vector3[]): number {
    if (points.length < 3) return 0;

    let area = 0;
    for (let i = 0; i < points.length; i += 1) {
      const p1 = points[i];
      const p2 = points[(i + 1) % points.length];
      area += p1.x * p2.z - p2.x * p1.z;
    }

    return Math.abs(area) * 0.5;
  }

  /**
   * Calculate axis-aligned bounding box for points
   */
  private calculateBoundingBox(points: THREE.Vector3[]): { min: THREE.Vector3; max: THREE.Vector3 } {
    const min = new THREE.Vector3(Infinity, Infinity, Infinity);
    const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);

    for (const point of points) {
      min.x = Math.min(min.x, point.x);
      min.z = Math.min(min.z, point.z);
      max.x = Math.max(max.x, point.x);
      max.z = Math.max(max.z, point.z);
    }

    return { min, max };
  }

  private activateDraftingCamera(): void {
    const currentCamera = getCamera();
    if (currentCamera instanceof THREE.PerspectiveCamera && !this.savedPerspectivePosition) {
      this.savedPerspectivePosition = currentCamera.position.clone();
      this.savedPerspectiveQuaternion = currentCamera.quaternion.clone();
      this.savedPerspectiveUp = currentCamera.up.clone();
    }

    const camera = switchToOrthographicCamera();
    if (!camera) return;

    camera.position.set(0, 100, 0);
    camera.up.set(0, 0, -1);
    camera.lookAt(new THREE.Vector3(0, 0, 0));
    camera.zoom = 2;
    camera.updateProjectionMatrix();
  }

  private restorePerspectiveCamera(): void {
    const camera = switchToPerspectiveCamera();
    if (!camera) return;
    if (this.savedPerspectivePosition && this.savedPerspectiveQuaternion && this.savedPerspectiveUp) {
      camera.position.copy(this.savedPerspectivePosition);
      camera.quaternion.copy(this.savedPerspectiveQuaternion);
      camera.up.copy(this.savedPerspectiveUp);
    }
    camera.updateProjectionMatrix();
  }
}
