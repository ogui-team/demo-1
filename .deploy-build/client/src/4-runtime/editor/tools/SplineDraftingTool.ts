import { editorError, editorInfo, editorLog, editorWarn } from '../EditorLogger';
import * as THREE from 'three';
import { Entity, gameBus, type RoutedInputHandler } from '@engine/1-kernel/core/public-api';
import { getCamera, switchToOrthographicCamera, switchToPerspectiveCamera } from '../../../2-systems/render/Camera';
import { ViewportRaycastManager } from './ViewportRaycastManager';
import { EditorToolCoordinator } from './EditorToolCoordinator';
import { createSplinePathComponent, type SplinePathComponentData, type SplineType } from '../../../2-systems/gameplay/game/components/SplinePathComponent';

export interface SplineDraftingToolConfig {
  gridSize?: number;
  pointRadius?: number;
  lineColor?: number;
  pointColor?: number;
  defaultSplineType?: SplineType;
  defaultWidth?: number;
  defaultHeight?: number;
  entityManager?: SplineDraftingEntityManagerAdapter;
  entityRenderer?: SplineDraftingEntityRendererAdapter;
  placementFinalizer?: SplineDraftingPlacementFinalizerAdapter;
  selectedPrefabId?: string | null;
  segmentSpacing?: number;
  curveResolution?: number;
  placeAsPrefabs?: boolean;
}

interface SplineDraftingEntityManagerAdapter {
  createEntity(type: string, transform?: { position?: { x: number; y: number; z: number }; rotation?: { x: number; y: number; z: number } }): Entity;
}

interface SplineDraftingEntityRendererAdapter {
  syncEntity(entity: Entity): void;
}

interface SplineDraftingPlacementFinalizerAdapter {
  finalizePlacedEntity(entity: Entity, options?: { entityType?: string; skipAuthoritySync?: boolean }): void;
  placePrefab?(prefabIdOrEntityType: string, options?: {
    position?: { x: number; y: number; z: number };
    rotation?: { x: number; y: number; z: number };
    scale?: { x: number; y: number; z: number };
    source?: 'ui' | 'paint' | 'system';
  }): Entity | null;
}

type DraftState = 'IDLE' | 'DRAWING';

export class SplineDraftingTool implements RoutedInputHandler {
  private readonly scene: THREE.Scene;
  private readonly canvas: HTMLCanvasElement;
  private readonly editorToolCoordinator: EditorToolCoordinator;
  private readonly gridSize: number;
  private readonly pointRadius: number;
  private readonly lineColor: number;
  private readonly pointColor: number;
  private readonly defaultSplineType: SplineType;
  private readonly defaultWidth: number;
  private readonly defaultHeight: number;
  private readonly raycastManager = new ViewportRaycastManager({ raycastDistance: 20000 });
  private readonly draftingPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly previewGroup: THREE.Group;
  private readonly entityManager: SplineDraftingEntityManagerAdapter | null;
  private readonly entityRenderer: SplineDraftingEntityRendererAdapter | null;
  private readonly placementFinalizer: SplineDraftingPlacementFinalizerAdapter | null;
  private readonly lifecycleDisposers: Array<() => void> = [];
  private readonly pointRaycaster = new THREE.Raycaster();

  private draftState: DraftState = 'IDLE';
  private selectedPointIndex: number | null = null;
  private isDraggingPoint = false;
  private selectedPrefabId: string | null = null;
  private segmentSpacing = 4.0;
  private curveResolution = 12;
  private placeAsPrefabs = true;
  private points: THREE.Vector3[] = [];
  private previewLine: THREE.Line | null = null;
  private pointMarkers: THREE.Mesh[] = [];
  private overlayVisible = true;
  private isPanning = false;
  private spaceHeld = false;
  private lastPanClientX = 0;
  private lastPanClientY = 0;
  private savedPerspectivePosition: THREE.Vector3 | null = null;
  private savedPerspectiveQuaternion: THREE.Quaternion | null = null;
  private savedPerspectiveUp: THREE.Vector3 | null = null;

  constructor(
    scene: THREE.Scene,
    canvas: HTMLCanvasElement,
    editorToolCoordinator: EditorToolCoordinator,
    config: SplineDraftingToolConfig = {},
  ) {
    this.scene = scene;
    this.canvas = canvas;
    this.editorToolCoordinator = editorToolCoordinator;
    this.gridSize = config.gridSize ?? 1.0;
    this.pointRadius = config.pointRadius ?? 0.08;
    this.lineColor = config.lineColor ?? 0x00aaff;
    this.pointColor = config.pointColor ?? 0x00aaff;
    this.defaultSplineType = config.defaultSplineType ?? 'road';
    this.defaultWidth = config.defaultWidth ?? 2.0;
    this.defaultHeight = config.defaultHeight ?? 0.2;
    this.entityManager = config.entityManager ?? null;
    this.entityRenderer = config.entityRenderer ?? null;
    this.placementFinalizer = config.placementFinalizer ?? null;
    this.selectedPrefabId = config.selectedPrefabId ?? null;
    this.segmentSpacing = config.segmentSpacing ?? 4.0;
    this.curveResolution = config.curveResolution ?? 12;
    this.placeAsPrefabs = config.placeAsPrefabs ?? true;

    this.previewGroup = new THREE.Group();
    this.previewGroup.name = 'splineDraftingPreviewGroup';
    this.previewGroup.userData.isEditorGizmo = true;
    this.previewGroup.userData.isDraftingGroup = true;
    this.scene.add(this.previewGroup);

    if (this.editorToolCoordinator.getEditorMode() === 'SPLINE_DRAFTING') {
      this.activateDraftingCamera();
    }

    this.lifecycleDisposers.push(
      gameBus.on('EDITOR_MODE_CHANGED', ({ mode, previousMode }) => {
        if (mode === 'SPLINE_DRAFTING') {
          this.activateDraftingCamera();
          return;
        }
        // Only restore when WE owned the previous drafting mode (see
        // WallDraftingTool for the full rationale).
        if (previousMode === 'SPLINE_DRAFTING') {
          if (this.draftState === 'DRAWING') {
            this.cancelCurrentPath();
          }
          this.restorePerspectiveCamera();
        }
      }),
      gameBus.on('SPLINE_DRAFTING_CLEAR_REQUESTED', () => {
        this.clearDraft();
      }),
      gameBus.on('SPLINE_DRAFTING_CONFIG_UPDATED', ({ prefabId, segmentSpacing, curveResolution, placeAsPrefabs }) => {
        this.selectedPrefabId = prefabId;
        this.segmentSpacing = segmentSpacing;
        this.curveResolution = curveResolution;
        this.placeAsPrefabs = placeAsPrefabs;
      }),
      gameBus.on('SPLINE_DRAFTING_COMMIT_REQUESTED', () => {
        this.commitDraft();
      }),
    );
  }

  isActive(): boolean {
    return this.editorToolCoordinator.getEditorMode() === 'SPLINE_DRAFTING';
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
        this.cancelCurrentPath();
        return true;
      }
      gameBus.emit('EDITOR_MODE_CHANGE_REQUESTED', {
        mode: 'OBJECT_SELECT',
        reason: 'escape_exit_spline_drafting',
        source: 'hotkey',
        timestamp: Date.now(),
      });
      return true;
    }
    if (event.key.toLowerCase() === 'c') {
      this.clearDraft();
      return true;
    }
    if (event.key === 'Enter') {
      if (this.draftState === 'DRAWING') {
        this.commitDraft();
        return true;
      }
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

  handleDoubleClick(_event: MouseEvent): boolean {
    if (!this.isActive()) return false;
    return false;
  }

  handlePointerDown(event: MouseEvent): boolean {
    if (!this.isActive()) return false;
    const shouldStartPan = event.button === 1 || (event.button === 0 && this.spaceHeld);
    if (shouldStartPan) {
      this.startPan(event.clientX, event.clientY);
      event.preventDefault();
      return true;
    }

    if (event.button === 2 && this.draftState === 'DRAWING') {
      const hit = this.pickPointMarker(event);
      if (hit && hit.index !== null) {
        this.selectedPointIndex = hit.index;
        this.isDraggingPoint = true;
        event.preventDefault();
        return true;
      }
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
      this.beginPath(worldPoint);
      return true;
    }

    if (this.draftState === 'DRAWING') {
      this.addPoint(worldPoint);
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

    if (this.isDraggingPoint && this.selectedPointIndex !== null) {
      const worldPoint = this.getSnappedIntersection(event);
      if (worldPoint) {
        this.movePoint(this.selectedPointIndex, worldPoint);
      }
      return true;
    }

    if (this.draftState !== 'DRAWING') {
      return true;
    }

    const worldPoint = this.getSnappedIntersection(event);
    if (!worldPoint) {
      return true;
    }

    this.updatePreviewLine(worldPoint);
    return true;
  }

  handlePointerUp(_event: MouseEvent): boolean {
    if (!this.isActive()) return false;
    if (this.isPanning) {
      this.endPan();
      return true;
    }
    if (this.isDraggingPoint) {
      this.isDraggingPoint = false;
      this.selectedPointIndex = null;
      return true;
    }
    return true;
  }

  handleWheel(_event: WheelEvent): boolean {
    if (!this.isActive()) return false;
    return false;
  }

  private getSnappedIntersection(event: MouseEvent): THREE.Vector3 | null {
    const camera = getCamera();
    if (!camera) return null;
    const mouse = this.raycastManager.createMouseVector(event, this.canvas);
    return this.raycastManager.getDraftingPlaneIntersection(mouse, camera, this.gridSize, this.draftingPlane);
  }

  private pickPointMarker(event: MouseEvent): { index: number | null } | null {
    const camera = getCamera();
    if (!camera || this.pointMarkers.length === 0) return null;

    const mouse = this.raycastManager.createMouseVector(event, this.canvas);
    this.pointRaycaster.setFromCamera(mouse, camera);
    const intersects = this.pointRaycaster.intersectObjects(this.pointMarkers, false);
    if (intersects.length === 0) return null;

    const hit = intersects[0].object as THREE.Mesh;
    const index = this.pointMarkers.indexOf(hit);
    return { index: index >= 0 ? index : null };
  }

  private beginPath(position: THREE.Vector3): void {
    this.draftState = 'DRAWING';
    this.points = [position.clone()];
    this.createPointMarker(position);
    this.updatePreviewLine(position);
  }

  private addPoint(position: THREE.Vector3): void {
    if (this.points.length === 0) {
      return;
    }
    const last = this.points[this.points.length - 1];
    if (last.distanceTo(position) < 0.001) {
      return;
    }
    this.points.push(position.clone());
    this.createPointMarker(position);
    this.updatePreviewLine(position);
  }

  private movePoint(index: number, position: THREE.Vector3): void {
    if (index < 0 || index >= this.points.length) return;
    this.points[index].copy(position);
    const marker = this.pointMarkers[index];
    if (marker) {
      marker.position.copy(position);
    }
    this.updatePreviewLine();
  }

  private commitDraft(): number {
    if (!this.entityManager || !this.placementFinalizer) {
      editorWarn('[SplineDraftingTool] Cannot commit spline without entity services');
      return 0;
    }

    if (this.points.length < 2) {
      editorWarn('[SplineDraftingTool] Cannot commit spline with fewer than 2 points');
      return 0;
    }

    const entity = this.entityManager.createEntity('EditorObject_SplinePath', {
      position: { x: 0, y: 0, z: 0 },
      rotation: { x: 0, y: 0, z: 0 },
    });

    const splineComponent: SplinePathComponentData = {
      type: this.defaultSplineType,
      points: this.points.map((point) => ({ x: point.x, y: point.y, z: point.z })),
      width: this.defaultWidth,
      height: this.defaultHeight,
      isClosed: false,
      resolution: 5,
      materialMetadata: {
        textureId: '',
        tilingX: 1,
        tilingY: 1,
      },
    };

    entity.addComponent(createSplinePathComponent(splineComponent));

    if (this.placementFinalizer) {
      this.placementFinalizer.finalizePlacedEntity(entity, {
        entityType: entity.type,
      });
    } else if (this.entityRenderer) {
      this.entityRenderer.syncEntity(entity);
    }

    const created = entity.id ? 1 : 0;
    this.clearDraft();
    return created;
  }

  private cancelCurrentPath(): void {
    this.draftState = 'IDLE';
    this.points = [];
    this.isDraggingPoint = false;
    this.selectedPointIndex = null;
    this.disposePreviewLine();
    this.disposePointMarkers();
  }

  private clearDraft(): void {
    this.cancelCurrentPath();
  }

  private createPointMarker(position: THREE.Vector3): void {
    const geometry = new THREE.SphereGeometry(this.pointRadius, 8, 8);
    const material = new THREE.MeshBasicMaterial({ color: this.pointColor });
    const marker = new THREE.Mesh(geometry, material);
    marker.position.copy(position);
    marker.userData.isDraftingMarker = true;
    this.pointMarkers.push(marker);
    this.previewGroup.add(marker);
  }

  private updatePreviewLine(currentPoint?: THREE.Vector3): void {
    const points = currentPoint ? [...this.points, currentPoint] : [...this.points];
    if (this.previewLine) {
      const geometry = this.previewLine.geometry as THREE.BufferGeometry;
      geometry.setFromPoints(points);
      geometry.computeBoundingSphere();
      return;
    }

    const geometry = new THREE.BufferGeometry().setFromPoints(points);
    const material = new THREE.LineBasicMaterial({ color: this.lineColor, linewidth: 2 });
    const line = new THREE.Line(geometry, material);
    line.frustumCulled = false;
    line.userData.isDraftingLine = true;
    this.previewLine = line;
    this.previewGroup.add(line);
  }

  private disposePreviewLine(): void {
    if (!this.previewLine) return;
    this.previewGroup.remove(this.previewLine);
    this.previewLine.geometry.dispose();
    if (Array.isArray(this.previewLine.material)) {
      this.previewLine.material.forEach((material) => material.dispose());
    } else {
      this.previewLine.material.dispose();
    }
    this.previewLine = null;
  }

  private disposePointMarkers(): void {
    for (const marker of this.pointMarkers) {
      this.previewGroup.remove(marker);
      marker.geometry.dispose();
      if (Array.isArray(marker.material)) {
        marker.material.forEach((material) => material.dispose());
      } else {
        marker.material.dispose();
      }
    }
    this.pointMarkers = [];
  }

  disable(): void {
    this.cancelCurrentPath();
    this.setOverlayVisible(false);
    this.restorePerspectiveCamera();
    this.draftState = 'IDLE';
  }

  setOverlayVisible(visible: boolean): void {
    if (visible === this.overlayVisible) return;
    this.overlayVisible = visible;
    if (visible) {
      if (!this.previewGroup.parent) {
        this.scene.add(this.previewGroup);
      }
      if (this.isActive()) {
        this.activateDraftingCamera();
      }
    } else {
      if (this.previewGroup.parent) {
        this.previewGroup.parent.remove(this.previewGroup);
      }
    }
  }

  destroy(): void {
    while (this.lifecycleDisposers.length > 0) {
      this.lifecycleDisposers.pop()?.();
    }
    this.disable();
    if (this.previewGroup.parent) {
      this.previewGroup.parent.remove(this.previewGroup);
    }
    this.disposePreviewLine();
    this.disposePointMarkers();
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
