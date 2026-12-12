import { editorError, editorInfo, editorLog, editorWarn } from '../EditorLogger';
/**
 * Gizmo System
 * Provides visual transform manipulation gizmos for selected entities
 * 
 * Features:
 * - X/Y/Z axis translation and rotation handles
 * - Drag-based interaction for smooth manipulation
 * - StateManager integration for all transforms
 * - SelectionSystem integration for entity tracking
 * - Editor-mode only operation
 * - Extensible for future scale/custom gizmos
 * 
 * Architecture:
 * - GizmoSystem: Main orchestration
 * - GizmoRenderer: Visual 3D representation
 * - GizmoInteraction: Mouse drag and input handling
 * 
 * Usage:
 * ```
 * const gizmoSystem = new GizmoSystem(scene, stateManager, modeManager);
 * gizmoSystem.enable();
 * 
 * const selectionSystem = Engine.getSelectionSystem();
 * selectionSystem.onSelect((entityId) => gizmoSystem.attachEntity(entityId));
 * selectionSystem.onDeselect(() => gizmoSystem.detachEntity());
 * ```
 */

import * as THREE from 'three';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import { Entity } from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { SceneGraph } from '@engine/1-kernel/core/public-api';
import * as TransformSystem from '@engine/1-kernel/core/public-api';
import { ViewportRaycastManager } from './ViewportRaycastManager';
import { EditorPointerPicker } from './EditorPointerPicker';

export type GizmoMode = 'select' | 'translate' | 'rotate' | 'scale';
export type AxisType = 'x' | 'y' | 'z';

export interface GizmoSystemConfig {
  enableLogging?: boolean;
  gizmoSize?: number;
  axisLength?: number;
  lineMaterial?: THREE.LineBasicMaterial;
  highlightMaterial?: THREE.LineBasicMaterial;
}

interface GizmoAxis {
  direction: THREE.Vector3;
  color: number;
  mesh: THREE.Object3D | null;
  arrow: THREE.ArrowHelper | null;
}

interface GizmoTransformCommit {
  id: string;
  previousPosition: { x: number; y: number; z: number };
  previousRotation: { x: number; y: number; z: number };
  previousScale: { x: number; y: number; z: number };
  position: { x: number; y: number; z: number };
  rotation: { x: number; y: number; z: number };
  scale: { x: number; y: number; z: number };
}

interface GizmoTransformSnapshot {
  id: string;
  position: { x: number; y: number; z: number };
  rotation: { x: number; y: number; z: number };
  scale: { x: number; y: number; z: number };
}

interface GizmoTransformCommitBatch {
  primaryId: string;
  entities: GizmoTransformCommit[];
}

interface GizmoStateStoreAdapter {
  get(path: string): unknown;
  set(path: string, value: unknown): boolean;
}

interface GizmoEntityManagerAdapter {
  getEntity(entityId: string): Entity | null | undefined;
  onEntityDestroyed(callback: (entity: Entity) => void): () => void;
  onEntityUpdated(callback: (entity: Entity) => void): () => void;
}

interface GizmoEntityRendererAdapter {
  syncEntity(entity: Entity): void;
}

interface ModeManagerAdapter {
  getMode?(): string;
  registerListener?(listener: {
    onEnterEditor?(): void;
    onExitEditor?(): void;
    onEnterPlay?(): void;
  }): () => void;
}

export class GizmoSystem {
  private scene: THREE.Scene;
  private stateManager: GizmoStateStoreAdapter;
  private modeManager: ModeManagerAdapter | null;
  private camera: THREE.Camera | null;
  private config: Required<GizmoSystemConfig>;
  private systemContext: SystemContext | null = null;
  private warnedBeforeInit = false;

  // State
  private enabled: boolean = false;
  private selectedEntity: Entity | null = null;
  private selectedEntityId: string | null = null;
  private selectedEntityIds: string[] = [];
  private selectedTransformBindingPath: string | null = null;
  private mode: GizmoMode = 'translate';
  private hasExplicitSelectMode = false;
  private orientationMode: 'world' | 'local' = 'world';
  private snapSettings = {
    enabled: false,
    translate: 1,
    rotate: Math.PI / 18,
    scale: 0.1,
  };

  // Visual representation
  private gizmoGroup: THREE.Group = new THREE.Group();
  private axes: Map<AxisType, GizmoAxis> = new Map();

  // EntityManager for entity lookup
  private entityManager: GizmoEntityManagerAdapter | null = null;
  private entityRenderer: GizmoEntityRendererAdapter | null = null;
  private entityDestroyedDisposer: (() => void) | null = null;
  private entityUpdatedDisposer: (() => void) | null = null;
  private hierarchyDisposer: (() => void) | null = null;
  private modeListenerDisposer: (() => void) | null = null;
  private lifecycleDisposers: Array<() => void> = [];

  // SceneGraph for world-transform lookups (parented entities)
  private sceneGraph: SceneGraph | null = null;
  private readonly transformChangeSubscribers = new Set<() => void>();
  private onEntityTransformCommitted: ((data: GizmoTransformCommitBatch) => void) | null = null;
  private toolCoordinator: {
    canUseGizmo(): boolean;
    beginGizmoDrag(reason?: string): boolean;
    endGizmoDrag(reason?: string): boolean;
  } | null = null;

  // Dirty flag: set when selection or transforms change. `update()` skips the
  // expensive `getSelectionCentroid()` / `updateGizmoVisuals()` traversal when
  // clean, so static scenes with a selected entity don't pay per-frame cost.
  private _gizmoDirty = false;

  // Interaction
  private raycaster: THREE.Raycaster = new THREE.Raycaster();
  private raycastManager: ViewportRaycastManager = new ViewportRaycastManager({ raycastDistance: 10000 });
  private readonly picker: EditorPointerPicker = new EditorPointerPicker(this.raycastManager);
  private mouse: THREE.Vector2 = new THREE.Vector2();
  private draggedAxis: AxisType | null = null;
  private isDraggingBody: boolean = false;        // free-drag on entity mesh
  private dragPlane: THREE.Plane = new THREE.Plane();
  private dragStartEntityPos: THREE.Vector3 = new THREE.Vector3(); // centroid at drag start
  private dragStartPlanePoint: THREE.Vector3 = new THREE.Vector3(); // ray-plane hit at drag start
  private dragStartCentroid: THREE.Vector3 = new THREE.Vector3();
  private dragSelectionIds: string[] = [];
  private dragStartSnapshots: Map<string, GizmoTransformSnapshot> = new Map();
  private dragStartScale = { x: 1, y: 1, z: 1 };

  constructor(
    scene: THREE.Scene,
    stateManager: GizmoStateStoreAdapter,
    modeManager: ModeManagerAdapter | null,
    camera: THREE.Camera,
    config: GizmoSystemConfig = {}
  ) {
    this.scene = scene;
    this.stateManager = stateManager;
    this.modeManager = modeManager;
    this.camera = camera;

    this.config = {
      enableLogging: config.enableLogging ?? false,
      gizmoSize: config.gizmoSize ?? 1,
      axisLength: config.axisLength ?? 2,
      lineMaterial: config.lineMaterial || new THREE.LineBasicMaterial({ linewidth: 2 }),
      highlightMaterial: config.highlightMaterial || new THREE.LineBasicMaterial({ linewidth: 3 }),
    };

    // Restore persisted editor preferences across reloads.
    try {
      const savedMode = window.localStorage?.getItem('nexus-gizmo-mode-v1');
      if (savedMode === 'select' || savedMode === 'translate' || savedMode === 'rotate' || savedMode === 'scale') {
        this.mode = savedMode as GizmoMode;
        this.hasExplicitSelectMode = savedMode === 'select';
      }
      const savedOri = window.localStorage?.getItem('nexus-gizmo-orientation-v1');
      if (savedOri === 'world' || savedOri === 'local') {
        this.orientationMode = savedOri;
      }
      const savedSnap = window.localStorage?.getItem('nexus-gizmo-snap-v1');
      if (savedSnap) {
        try {
          const parsed = JSON.parse(savedSnap);
          if (parsed && typeof parsed === 'object') {
            this.snapSettings = {
              ...this.snapSettings,
              ...parsed,
            };
          }
        } catch {
          // Ignore corrupt snap blob.
        }
      }
    } catch {
      // Best effort only.
    }

    // Initialize axes
    this.initializeAxes();

    // Setup mode listener
    if (this.modeManager?.registerListener) {
      this.modeListenerDisposer = this.modeManager.registerListener({
        onEnterEditor: () => this.enable(),
        onExitEditor: () => this.disable(),
        onEnterPlay: () => this.disable(),
      });
    }

    this.lifecycleDisposers.push(
      gameBus.on('ENGINE_RESET', () => {
        this.cancelInteraction('engine_reset');
        this.detachEntity();
      }),
      gameBus.on('ROUND_TRANSITION', () => {
        this.cancelInteraction('round_transition');
        this.detachEntity();
      }),
    );

    // Increase raycaster line threshold so arrow shafts are easier to click
    (this.raycaster as any).params.Line = { threshold: 0.05 };

    if (this.config.enableLogging) {
      editorLog('[GizmoSystem] Initialized');
    }
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    this.stateManager = (ctx.systems.stateManager as GizmoStateStoreAdapter | undefined) ?? this.stateManager;
    this.modeManager = (ctx.systems.modeManager as ModeManagerAdapter | undefined) ?? this.modeManager;
    if (ctx.entityManager) {
      this.setEntityManager(ctx.entityManager as unknown as GizmoEntityManagerAdapter);
    }
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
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
      status: this.enabled ? 'active' : 'idle',
      active: this.enabled,
      metrics: {
        mode: this.mode,
        orientationMode: this.orientationMode,
        snapEnabled: this.snapSettings.enabled,
        selectedEntityId: this.selectedEntityId,
        selectedEntityIds: [...this.selectedEntityIds],
        selectedTransformBindingPath: this.selectedTransformBindingPath,
        isDragging: this.isDragging(),
        isTransformLocked: this.selectedEntityId ? this.isEntityTransformLocked(this.selectedEntityId) : false,
        selectionCentroid: this.getSelectionCentroid()?.toArray() ?? null,
        hasEntityManager: this.entityManager !== null,
        hasSceneGraph: this.sceneGraph !== null,
        hasSystemContext: this.systemContext !== null,
      },
    };
  }

  /**
   * Inject EntityManager (called from Engine after construction)
   */
  setEntityManager(entityManager: GizmoEntityManagerAdapter): void {
    this.entityDestroyedDisposer?.();
    this.entityUpdatedDisposer?.();
    this.entityManager = entityManager;
    this.entityDestroyedDisposer = entityManager.onEntityDestroyed((entity) => {
      if (!this.selectedEntityIds.includes(entity.id)) return;
      const remainingIds = this.selectedEntityIds.filter((selectedId) => selectedId !== entity.id);
      this.cancelInteraction('entity_destroyed');
      this.setSelectedEntityIds(remainingIds);
    });
    this.entityUpdatedDisposer = entityManager.onEntityUpdated((entity) => {
      if (!this.selectedEntityIds.includes(entity.id)) return;
      if (this.isDragging()) return;
      this.syncSelectedTransformBinding('entity_update');
    });
  }

  /**
   * Inject SceneGraph so gizmos use world-space positions for parented entities.
   * Called from Engine after EntityManager is wired.
   */
  setSceneGraph(sceneGraph: SceneGraph): void {
    this.hierarchyDisposer?.();
    this.hierarchyDisposer = null;
    this.sceneGraph = sceneGraph;
    // Subscribe to hierarchy changes — refresh gizmo if the selected entity moves in hierarchy
    this.hierarchyDisposer = this.sceneGraph.onHierarchyChanged((event) => {
      if (this.selectedEntityId && event.entityId === this.selectedEntityId) {
        this.updateGizmoVisuals();
      }
    });
  }

  setOnEntityTransformCommitted(callback: ((data: GizmoTransformCommitBatch) => void) | null): void {
    this.onEntityTransformCommitted = callback;
  }

  setEntityRenderer(entityRenderer: GizmoEntityRendererAdapter | null): void {
    this.entityRenderer = entityRenderer;
  }

  onTransformChange(handler: () => void): () => void {
    this.transformChangeSubscribers.add(handler);
    return () => this.transformChangeSubscribers.delete(handler);
  }

  private emitTransformChange(): void {
    for (const subscriber of this.transformChangeSubscribers) subscriber();
  }

  setToolCoordinator(coordinator: {
    canUseGizmo(): boolean;
    beginGizmoDrag(reason?: string): boolean;
    endGizmoDrag(reason?: string): boolean;
  } | null): void {
    this.toolCoordinator = coordinator;
  }

  setOrientationMode(mode: 'world' | 'local'): void {
    this.orientationMode = mode;
    try { window.localStorage?.setItem('nexus-gizmo-orientation-v1', mode); } catch { /* best effort */ }
    this.updateGizmoVisuals();
    this.publishGizmoState();
  }

  toggleOrientationMode(): void {
    this.setOrientationMode(this.orientationMode === 'world' ? 'local' : 'world');
  }

  setSnapSettings(settings: Partial<{
    enabled: boolean;
    translate: number;
    rotate: number;
    scale: number;
  }>): void {
    this.snapSettings = {
      ...this.snapSettings,
      ...settings,
    };
    try { window.localStorage?.setItem('nexus-gizmo-snap-v1', JSON.stringify(this.snapSettings)); } catch { /* best effort */ }
  }

  /** Refresh the visual gizmo after an inspector transform edit. */
  refreshSelectedTransform(): void {
    this.cancelInteraction('inspector_transform');
    this.updateGizmoVisuals();
  }

  private getAxisDirection(axisName: AxisType): THREE.Vector3 {
    const direction = new THREE.Vector3(
      axisName === 'x' ? 1 : 0,
      axisName === 'y' ? 1 : 0,
      axisName === 'z' ? 1 : 0,
    );

    const usesLocalSpace = this.orientationMode === 'local' || this.mode === 'scale';
    if (usesLocalSpace && this.selectedEntityId) {
      const entityObject = this.scene.getObjectByName(`entity_${this.selectedEntityId}`) as THREE.Object3D | null;
      if (entityObject) {
        return direction.applyQuaternion(entityObject.getWorldQuaternion(new THREE.Quaternion())).normalize(); // doctrine-allow: direction is a locally constructed scratch Vector3, mutated once and immediately consumed
      }
    }

    return direction;
  }

  private snapValue(value: number, step: number): number {
    if (!this.snapSettings.enabled || step <= 0) {
      return value;
    }

    return Math.round(value / step) * step;
  }

  /**
   * Initialize axis configurations
   */
  private initializeAxes(): void {
    this.axes.set('x', {
      direction: new THREE.Vector3(1, 0, 0),
      color: 0xff0000, // Red
      mesh: null,
      arrow: null,
    });

    this.axes.set('y', {
      direction: new THREE.Vector3(0, 1, 0),
      color: 0x00ff00, // Green
      mesh: null,
      arrow: null,
    });

    this.axes.set('z', {
      direction: new THREE.Vector3(0, 0, 1),
      color: 0x0000ff, // Blue
      mesh: null,
      arrow: null,
    });
  }

  /**
   * Enable gizmo system
   */
  enable(): void {
    if (this.enabled) return;
    this.enabled = true;

    if (this.config.enableLogging) {
      editorLog('[GizmoSystem] Enabled');
    }
  }

  /**
   * Disable gizmo system
   */
  disable(): void {
    if (!this.enabled) return;
    this.enabled = false;

    // Hide gizmo
    this.cancelInteraction('disable');
    this.detachEntity();

    if (this.config.enableLogging) {
      editorLog('[GizmoSystem] Disabled');
    }
  }

  /**
   * Attach to an entity for manipulation
   */
  attachEntity(entity: Entity | string): void {
    const entityId = typeof entity === 'string' ? entity : entity.id;
    this.setSelectedEntityIds([entityId]);
    if (typeof entity !== 'string') {
      this.selectedEntity = entity;
    }

    if (this.config.enableLogging) {
      editorLog(`[GizmoSystem] Attached to entity: ${this.selectedEntityId}`);
    }
  }

  setSelectedEntityIds(entityIds: string[]): void {
    const nextIds = Array.from(new Set(entityIds.filter(Boolean)));
    const selectionChanged = nextIds.join('\u0000') !== this.selectedEntityIds.join('\u0000');
    if (selectionChanged && !this.hasExplicitSelectMode) {
      this.mode = 'translate';
    }
    if (nextIds.length === 0) {
      this.detachEntity();
      return;
    }

    this.cancelInteraction('selection_changed');
    this.selectedEntityIds = nextIds;
    this.selectedEntityId = nextIds[0] ?? null;
    this.selectedEntity = this.selectedEntityId && this.entityManager
      ? this.entityManager.getEntity(this.selectedEntityId) ?? null
      : null;
    this.selectedTransformBindingPath = this.selectedEntityId
      ? `entities.${this.selectedEntityId}.transform`
      : null;
    this._gizmoDirty = true;
    this.updateGizmoVisuals();
  }

  /**
   * Detach from current entity
   */
  detachEntity(): void {
    this.cancelInteraction('detach');
    this.selectedEntity = null;
    this.selectedEntityId = null;
    this.selectedEntityIds = [];
    this.selectedTransformBindingPath = null;
    this.dragSelectionIds = [];
    this.dragStartSnapshots.clear();
    this.hideGizmo();

    if (this.config.enableLogging) {
      editorLog('[GizmoSystem] Detached from entity');
    }
  }

  cancelInteraction(reason = 'cancelled'): void {
    const wasDragging = this.draggedAxis !== null || this.isDraggingBody;
    // Clear the drag flags FIRST: emitTransformCommit validates targets and
    // a validation failure re-enters cancelInteraction — with flags already
    // clear that re-entry cannot recurse into a second commit.
    this.draggedAxis = null;
    this.isDraggingBody = false;
    if (wasDragging) {
      this.toolCoordinator?.endGizmoDrag(reason);
      // Transforms were already applied live during the drag; without this
      // commit they would keep the new pose with NO undo entry.
      this.emitTransformCommit();
      // Entity positions changed during drag — force gizmo re-sync next frame.
      this._gizmoDirty = true;
    }
    if (wasDragging && this.config.enableLogging) {
      editorLog(`[GizmoSystem] Interaction cancelled: ${reason}`);
    }
  }

  /**
   * Set gizmo mode (translate, rotate, scale)
   */
  setMode(mode: GizmoMode): void {
    this.mode = mode;
    this.hasExplicitSelectMode = mode === 'select';
    this.updateGizmoVisuals();
    this.publishGizmoState();
    try { window.localStorage?.setItem('nexus-gizmo-mode-v1', mode); } catch { /* best effort */ }

    if (this.config.enableLogging) {
      editorLog(`[GizmoSystem] Mode changed to: ${mode}`);
    }
  }

  /**
   * Get current gizmo mode
   */
  getMode(): GizmoMode {
    return this.mode;
  }

  getOrientationMode(): 'world' | 'local' {
    return this.orientationMode;
  }

  getSnapSettings(): Readonly<typeof this.snapSettings> {
    return { ...this.snapSettings };
  }

  update(_dt: number): void {
    if (!this.enabled || this.mode === 'select') {
      this.hideGizmo();
      return;
    }

    if (this.modeManager?.getMode?.() !== 'editor') {
      this.cancelInteraction('non_editor_mode');
      this.hideGizmo();
      return;
    }

    if (!this.selectedEntityId) {
      this.hideGizmo();
      return;
    }

    if (this.entityManager && !this.entityManager.getEntity(this.selectedEntityId)) {
      this.detachEntity();
      return;
    }

    // Skip the centroid/visuals traversal when nothing changed since last sync.
    if (!this._gizmoDirty) return;
    this._gizmoDirty = false;

    this.syncGizmoToSelectedEntity();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Update gizmo visual representation.
   * Uses world-space position when SceneGraph is available so the gizmo appears
   * at the correct location for parented entities.
   */
  updateGizmoVisuals(): void {
    if (!this.ensureRuntimeBindings('updateGizmoVisuals')) return;
    this.hideGizmo();

    if (!this.selectedEntityId || this.mode === 'select') return;
    const editableIds = this.getTransformSelectionIds()
      .filter((entityId) => !this.isEntityTransformLocked(entityId));
    if (editableIds.length === 0) return;

    const position = this.getSelectionCentroid();
    if (!position) return;

    this.setGizmoPosition(position);
    this.gizmoGroup.visible = true;
    this.gizmoGroup.quaternion.identity();
    const gizmoSize = this.computeGizmoScale();
    this.gizmoGroup.scale.setScalar(gizmoSize);

    // Show axes based on mode
    //
    // No `case 'select'` here: the guard on line 566 returns early when
    // `this.mode === 'select'`, so by the time this switch is reached the mode
    // provably cannot be 'select'. The case was unreachable, and since the
    // switch has no `default` it would not have done anything even if it were
    // reached — which is why it never showed up as a bug. The unreachable
    // `GizmoMode` value stays legal on the field; it is just handled by the
    // early return, where the "no gizmo" decision actually belongs.
    switch (this.mode) {
      case 'translate':
        this.showTranslateGizmo();
        break;
      case 'rotate':
        this.showRotateGizmo();
        break;
      case 'scale':
        this.showScaleGizmo();
        break;
    }

    if (!this.scene.getObjectByName('gizmoGroup')) {
      this.gizmoGroup.name = 'gizmoGroup';
      this.scene.add(this.gizmoGroup);
    }
  }

  private syncGizmoToSelectedEntity(): void {
    if (this.mode === 'select') {
      this.hideGizmo();
      return;
    }
    const position = this.getSelectionCentroid();
    if (!position) {
      this.hideGizmo();
      return;
    }

    if (this.gizmoGroup.children.length === 0) {
      this.updateGizmoVisuals();
      return;
    }

    this.setGizmoPosition(position);
  }

  private syncSelectedTransformBinding(reason: string): void {
    if (!this.selectedTransformBindingPath || !this.selectedEntityId) {
      return;
    }

    if (this.config.enableLogging) {
      editorLog(`[GizmoSystem] Syncing transform binding via ${reason}: ${this.selectedTransformBindingPath}`);
    }

    this.updateGizmoVisuals();
  }

  private getSelectedEntityWorldPosition(): { x: number; y: number; z: number } | undefined {
    if (!this.selectedEntityId) return undefined;
    if (this.sceneGraph) return this.sceneGraph.getWorldTransform(this.selectedEntityId).position;
    return this.stateManager.get(`entities.${this.selectedEntityId}.position`) as
      | { x: number; y: number; z: number }
      | undefined;
  }

  private getSelectionCentroid(): THREE.Vector3 | null {
    const ids = this.getTransformSelectionIds();
    if (ids.length === 0) return null;
    const primaryTransform = this.selectedEntityId ? this.getTransformSnapshot(this.selectedEntityId) : null;
    const primaryFallback = primaryTransform
      ? new THREE.Vector3(primaryTransform.position.x, primaryTransform.position.y, primaryTransform.position.z)
      : new THREE.Vector3();
    if (!Number.isFinite(primaryFallback.x) || !Number.isFinite(primaryFallback.y) || !Number.isFinite(primaryFallback.z)) {
      const object = this.selectedEntityId ? this.scene.getObjectByName(`entity_${this.selectedEntityId}`) : null;
      if (object) object.getWorldPosition(primaryFallback);
    }
    const center = new THREE.Vector3();
    let count = 0;
    for (const entityId of ids) {
      const object = this.scene.getObjectByName(`entity_${entityId}`);
      if (object) {
        object.updateWorldMatrix(true, true);
        const bounds = new THREE.Box3().setFromObject(object);
        if (!bounds.isEmpty()) {
          center.add(bounds.getCenter(new THREE.Vector3()));
          count += 1;
          continue;
        }
      }
      const transform = this.getTransformSnapshot(entityId);
      if (!transform) continue;
      center.add(new THREE.Vector3(transform.position.x, transform.position.y, transform.position.z));
      count += 1;
    }
    if (count === 0) return primaryFallback;
    const centroid = center.multiplyScalar(1 / count);
    if (!Number.isFinite(centroid.x) || !Number.isFinite(centroid.y) || !Number.isFinite(centroid.z)) {
      centroid.copy(primaryFallback);
    }
    return centroid;
  }

  private setGizmoPosition(position: { x: number; y: number; z: number }): void {
    this.gizmoGroup.position.set(position.x, position.y, position.z);
  }

  private computeGizmoScale(): number {
    if (!this.selectedEntityId || !this.camera) return 1;

    const bounds = this.getSelectionBounds();
    if (bounds) {
      const size = bounds.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 1);
      const center = bounds.getCenter(new THREE.Vector3());
      const distance = center.distanceTo(this.camera.position);
      return Math.max(1, maxDim * 0.25, distance * 0.06);
    }

    const mesh = this.scene.getObjectByName(`entity_${this.selectedEntityId}`);
    const baseScale = new THREE.Vector3(1, 1, 1);
    if (mesh) {
      const box = new THREE.Box3().setFromObject(mesh);
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 1);
      const distance = mesh.position.distanceTo(this.camera.position);
      return Math.max(1, maxDim * 0.25, distance * 0.06);
    }

    return 1;
  }

  private getSelectionBounds(): THREE.Box3 | null {
    const bounds = new THREE.Box3();
    let found = false;
    for (const entityId of this.getTransformSelectionIds()) {
      const object = this.scene.getObjectByName(`entity_${entityId}`);
      if (!object) continue;
      object.updateWorldMatrix(true, true);
      bounds.union(new THREE.Box3().setFromObject(object));
      found = true;
    }
    return found ? bounds : null;
  }

  /**
   * Show translation gizmo (move arrows)
   */
  private showTranslateGizmo(): void {
    const origin = new THREE.Vector3(0, 0, 0);

    for (const [axisName, axis] of this.axes) {
      const arrowLength = this.config.axisLength;
      const axisDirection = this.getAxisDirection(axisName);
      const arrowHelper = new THREE.ArrowHelper(
        axisDirection,
        origin,
        arrowLength,
        axis.color,
        0.3 * arrowLength,
        0.2 * arrowLength
      );

      // Tag arrow and all children so SelectionSystem skips them
      arrowHelper.userData.isGizmo = true;
      arrowHelper.traverse((child) => { child.userData.isGizmo = true; });

      axis.arrow = arrowHelper;
      this.gizmoGroup.add(arrowHelper);
    }
  }

  /**
   * Show rotation gizmo (ring handles)
   *
   * Note: Using arrows for proxy rotation visualization
   * Full ring visualization can be added as enhancement
   */
  private showRotateGizmo(): void {
    const origin = new THREE.Vector3(0, 0, 0);
    const rotScale = this.config.axisLength * 0.7;

    for (const [axisName, axis] of this.axes) {
      const axisDirection = this.getAxisDirection(axisName);
      const arrowHelper = new THREE.ArrowHelper(
        axisDirection,
        origin,
        rotScale,
        axis.color,
        0.2 * rotScale,
        0.15 * rotScale
      );

      arrowHelper.userData.isGizmo = true;
      arrowHelper.traverse((child) => { child.userData.isGizmo = true; });

      axis.arrow = arrowHelper;
      this.gizmoGroup.add(arrowHelper);
    }
  }

  /**
   * Show scale gizmo (small boxes)
   */
  private showScaleGizmo(): void {
    const origin = new THREE.Vector3(0, 0, 0);
    const scaleSize = this.config.axisLength * 0.5;

    for (const [axisName, axis] of this.axes) {
      const axisDirection = this.getAxisDirection(axisName);
      const arrowHelper = new THREE.ArrowHelper(
        axisDirection,
        origin,
        scaleSize,
        axis.color,
        0.15 * scaleSize,
        0.1 * scaleSize
      );

      arrowHelper.userData.isGizmo = true;
      arrowHelper.traverse((child) => { child.userData.isGizmo = true; });

      axis.arrow = arrowHelper;
      this.gizmoGroup.add(arrowHelper);
    }
  }

  /**
   * Hide gizmo visuals
   */
  private hideGizmo(): void {
    this.gizmoGroup.clear();
    this.gizmoGroup.visible = false;
    for (const axis of this.axes.values()) {
      axis.mesh = null;
      axis.arrow = null;
    }
  }

  /**
   * Normalise mouse coords from a MouseEvent
   */
  private updateMouse(event: MouseEvent): void {
    const canvas = document.querySelector('canvas[data-engine-canvas="true"]') as HTMLCanvasElement | null;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    this.mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  }

  /**
   * Handle mouse down — detect axis hit OR body hit for free drag
   */
  handlePointerDown(event: MouseEvent): boolean {
    if (event.button !== 0 || !this.enabled || !this.selectedEntityId || this.mode === 'select') return false;
    if (this.getTransformSelectionIds().some((entityId) => this.isEntityTransformLocked(entityId))) return false;
    if (this.modeManager?.getMode?.() !== 'editor') return false;
    if ((event.target as HTMLElement).closest?.('#editor-menu')) return false;
    if (this.toolCoordinator && !this.toolCoordinator.canUseGizmo()) return false;

    this.updateMouse(event);

    // --- ONE pick: axis arrow first, then the body, then nothing ---
    const arrowObjects: THREE.Object3D[] = [];
    for (const axis of this.axes.values()) {
      if (axis.arrow) arrowObjects.push(axis.arrow);
    }
    const entityMesh = this.scene.getObjectByName(`entity_${this.selectedEntityId}`) ?? null;

    const pick = this.picker.pick(this.mouse, this.camera!, {
      gizmoObjects: arrowObjects,
      bodyObject: entityMesh,
    });

    if (pick.kind === 'gizmo' && pick.object) {
      const hitObject = pick.object;
      for (const [axisName, axis] of this.axes) {
        if (axis.arrow && axis.arrow.getObjectById(hitObject.id)) {
          if (this.toolCoordinator && !this.toolCoordinator.beginGizmoDrag(`axis:${axisName}`)) {
            return false;
          }
          this.draggedAxis = axisName as AxisType;
          this.isDraggingBody = false;
          if (pick.point) this.setupDragPlane(pick.point);
          if (this.config.enableLogging) {
            editorLog(`[GizmoSystem] Axis drag start: ${axisName}`);
          }
          break;
        }
      }
      return true;
    }

    // --- 2. Free-body drag on the entity mesh itself ---
    if (pick.kind === 'body') {
      if (this.toolCoordinator && !this.toolCoordinator.beginGizmoDrag('body_drag')) {
        return false;
      }
      this.isDraggingBody = true;
      this.draggedAxis = null;
      if (pick.point) this.setupDragPlane(pick.point);
      if (this.config.enableLogging) {
        editorLog('[GizmoSystem] Free-body drag start');
      }
      return true;
    }

    return false;
  }

  /**
   * Setup a camera-facing drag plane through the entity's center position.
   * This ensures that dragging is proportional to entity movement regardless of
   * where on the enlarged gizmo arrow the user clicks.
   * 
   * Stores the entity position, rotation, and ray-plane intersection at drag start.
   */
  /**
   * End a drag that never acquired a valid origin.
   *
   * Every early return in `setupDragPlane` used to leave `isDraggingBody` /
   * `draggedAxis` set and `dragStartPlanePoint` at the PREVIOUS drag's value.
   * `handlePointerDown` had already returned `true`, so the click was consumed
   * and the next `handlePointerMove` computed a delta from a stale origin — the
   * body teleported out of view. A drag that cannot start must not stay armed.
   */
  private abortDrag(): void {
    const wasDragging = this.draggedAxis !== null || this.isDraggingBody;
    this.isDraggingBody = false;
    this.draggedAxis = null;
    if (wasDragging) {
      // Every other drag-end path ends the coordinator drag; aborting without
      // it left busyOwner stuck on 'gizmo' and the NEXT drag refused to start.
      this.toolCoordinator?.endGizmoDrag('abort');
      // A mid-drag abort (plane miss) may already have applied moves live —
      // commit them so the undo stack matches the scene.
      this.emitTransformCommit();
    }
    this.dragSelectionIds = [];
    this.dragStartSnapshots.clear();
  }

  private setupDragPlane(hitPoint: THREE.Vector3): void {
    if (!this.ensureRuntimeBindings('setupDragPlane')) {
      this.abortDrag();
      return;
    }
    if (!this.selectedEntityId || !this.camera) {
      this.abortDrag();
      return;
    }

    this.dragSelectionIds = this.getTransformSelectionIds()
      .filter((entityId) => !this.isEntityTransformLocked(entityId));
    this.dragStartSnapshots.clear();
    for (const entityId of this.dragSelectionIds) {
      const snapshot = this.getTransformSnapshot(entityId);
      if (snapshot) {
        this.dragStartSnapshots.set(entityId, snapshot);
      }
    }

    const primarySnapshot = this.selectedEntityId ? this.dragStartSnapshots.get(this.selectedEntityId) : null;
    if (!primarySnapshot) {
      this.abortDrag();
      return;
    }
    const centroid = this.getSelectionCentroid();
    if (!centroid) {
      this.abortDrag();
      return;
    }

    // Use camera forward as the drag plane normal so the plane always faces the camera.
    const camDir = new THREE.Vector3();
    this.camera.getWorldDirection(camDir);
    this.dragPlane.setFromNormalAndCoplanarPoint(camDir, centroid);

    // Cache the shared pivot and each entity's transform at drag start.
    this.dragStartEntityPos.copy(centroid);
    this.dragStartCentroid.copy(centroid);
    this.scaleBase = { ...primarySnapshot.scale };
    this.dragStartScale = { ...this.scaleBase };
    this.gizmoGroup.quaternion.identity();

    // Cache ray-plane intersection at drag start
    // This represents where the current mouse ray intersects the drag plane at the entity center
    //
    // THE RETURN VALUE IS LOAD-BEARING. `intersectPlane` returns `null` when the
    // ray misses the plane, and it leaves the target vector untouched — so the
    // previous code copied a `startHit` that was still (0,0,0) into
    // `dragStartPlanePoint`. The next `handlePointerMove` then computed
    // `worldDelta = currentPoint - (0,0,0)`, i.e. the ABSOLUTE world point under
    // the cursor, and `applyBodyDrag` added that to the entity's position. The
    // body left the viewport in one frame. That is the reported "I can move it
    // fine, then I click it and it vanishes": the drag that set the plane up
    // succeeded, and the NEXT one inherited a zero origin.
    //
    // Abort the drag instead. A drag with no origin must not fall through to a
    // delta measured from the world origin.
    const startHit = new THREE.Vector3();
    // Aim OUR raycaster at the current pointer first: it is only aimed in
    // handlePointerMove, so at drag start it still holds whatever stale ray
    // the previous move left behind. Intersecting the plane with that ray
    // either missed (drag aborted on the spot — arrow click did nothing) or
    // seeded dragStartPlanePoint from the wrong ray, and the first real
    // move then applied the difference as a positional jump.
    this.raycaster.setFromCamera(this.mouse, this.camera);
    if (!this.raycaster.ray.intersectPlane(this.dragPlane, startHit)) {
      this.abortDrag();
      return;
    }
    this.dragStartPlanePoint.copy(startHit);
  }

  /**
   * Handle mouse move during drag
   */
  handlePointerMove(event: MouseEvent): boolean {
    const dragging = this.draggedAxis !== null || this.isDraggingBody;
    if (!dragging || !this.selectedEntityId || !this.camera) return false;

    if (!this.validateTransformTarget(this.selectedEntityId, 'handlePointerMove')) {
      return false;
    }

    this.updateMouse(event);
    this.raycaster.setFromCamera(this.mouse, this.camera);

    // Current ray-plane intersection
    const currentPoint = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.dragPlane, currentPoint)) {
      // Same trap as `setupDragPlane`: a miss must end the drag, not leave it
      // armed with a stale origin for the next move.
      this.abortDrag();
      return false;
    }

    // World-space delta from drag start
    const worldDelta = new THREE.Vector3().subVectors(currentPoint, this.dragStartPlanePoint);

    try {
      if (this.isDraggingBody) {
        // Free-body drag: move along camera plane (X + Z only, keep Y fixed unless desired)
        this.applyBodyDrag(worldDelta);
      } else if (this.mode === 'translate') {
        this.applyTranslation(worldDelta);
      } else if (this.mode === 'rotate') {
        this.applyRotation(worldDelta);
      } else if (this.mode === 'scale') {
        this.applyScale(worldDelta);
      }
    } catch (error) {
      editorError('[GizmoSystem] Transform update aborted', error);
      this.cancelInteraction('transform_update_error');
      return false;
    }

    return true;
  }

  /**
   * Apply translation along the dragged axis.
   * delta = (currentPlanePoint - dragStartPlanePoint)
   * We project delta onto the axis direction and add to the drag-start entity position.
   */
  private applyTranslation(worldDelta: THREE.Vector3): void {
    if (!this.ensureRuntimeBindings('applyTranslation')) return;
    if (!this.draggedAxis || !this.selectedEntityId) return;

    const axisDir = this.getAxisDirection(this.draggedAxis);
    const projected = this.snapValue(worldDelta.dot(axisDir), this.snapSettings.translate);
    const movement = new THREE.Vector3().copy(axisDir).multiplyScalar(projected);

    const newPos = {
      x: this.dragStartEntityPos.x + movement.x,
      y: this.dragStartEntityPos.y + movement.y,
      z: this.dragStartEntityPos.z + movement.z,
    };

    this.applyPositionUpdate(newPos);
  }

  /**
   * Free-body drag: move entity by the full XZ delta (Y preserved)
   */
  private applyBodyDrag(worldDelta: THREE.Vector3): void {
    if (!this.ensureRuntimeBindings('applyBodyDrag')) return;
    if (!this.selectedEntityId) return;

    // Move across the camera-facing plane, snapped to the active world grid.
    const newPos = {
      x: this.snapValue(this.dragStartEntityPos.x + worldDelta.x, this.snapSettings.translate),
      y: this.snapValue(this.dragStartEntityPos.y + worldDelta.y, this.snapSettings.translate),
      z: this.snapValue(this.dragStartEntityPos.z + worldDelta.z, this.snapSettings.translate),
    };

    this.applyPositionUpdate(newPos);
  }

  /**
   * Write new **world** position to StateManager, entity, and mesh immediately.
   *
   * If a SceneGraph is present, it back-solves the correct local position so
   * parented entities stay correctly positioned relative to their parent.
   */
  private applyPositionUpdate(newPos: { x: number; y: number; z: number }): void {
    if (!this.ensureRuntimeBindings('applyPositionUpdate')) return;
    if (!this.selectedEntityId) return;

    const primarySnapshot = this.dragStartSnapshots.get(this.selectedEntityId);
    if (!primarySnapshot) return;

    const delta = {
      x: newPos.x - this.dragStartEntityPos.x,
      y: newPos.y - this.dragStartEntityPos.y,
      z: newPos.z - this.dragStartEntityPos.z,
    };

    for (const entityId of this.dragSelectionIds) {
      const snapshot = this.dragStartSnapshots.get(entityId);
      if (!snapshot) continue;

      this.applyWorldPositionToEntity(entityId, {
        x: snapshot.position.x + delta.x,
        y: snapshot.position.y + delta.y,
        z: snapshot.position.z + delta.z,
      });
    }

    this.syncDragSelectionMeshes();
    this.gizmoGroup.position.set(newPos.x, newPos.y, newPos.z);
    this.emitTransformChange();
  }

  private syncDragSelectionMeshes(): void {
    if (!this.entityRenderer) return;
    for (const entityId of this.dragSelectionIds) {
      const entity = this.entityManager?.getEntity(entityId);
      if (entity) this.entityRenderer.syncEntity(entity);
    }
  }

  private applyWorldPositionToEntity(entityId: string, newPos: { x: number; y: number; z: number }): void {
    if (!this.validateTransformTarget(entityId, 'applyWorldPositionToEntity')) {
      return;
    }

    if (this.sceneGraph) {
      this.sceneGraph.setWorldPosition(entityId, newPos);
    } else {
      this.stateManager.set(`entities.${entityId}.position`, newPos);
      const entity = this.entityManager?.getEntity(entityId);
      if (entity) entity.setPosition(newPos);
      const mesh = this.scene.getObjectByName(`entity_${entityId}`);
      if (mesh) mesh.position.set(newPos.x, newPos.y, newPos.z);
    }
  }

  /**
   * Apply rotation around dragged axis.
   * Project worldDelta onto the screen-space tangent to get a signed angle.
   */
  private applyRotation(worldDelta: THREE.Vector3): void {
    if (!this.ensureRuntimeBindings('applyRotation')) return;
    if (!this.draggedAxis || !this.selectedEntityId) return;

    const axisDir = this.getAxisDirection(this.draggedAxis).normalize();
    // `worldDelta` is CUMULATIVE (offset from drag start), so the angle below is
    // the ABSOLUTE angle for this drag — not a per-frame increment. See
    // `dragFrameRotation` for why that distinction is the whole bug.
    const tangent = worldDelta.clone().addScaledVector(axisDir, -worldDelta.dot(axisDir));
    const angle = this.snapValue(tangent.length() * 2, this.snapSettings.rotate);
    const camDir = this.camera!.getWorldDirection(new THREE.Vector3());
    // THREEREE'S VECTOR API IS HALF IN-PLACE. `axisDir.cross(worldDelta)`
    // overwrites the RECEIVER, so this line used to leave `axisDir` as the cross
    // product instead of the rotation axis. `setFromAxisAngle` then built the
    // quaternion from a non-unit vector — |q|^2 became 0.8276, and three.js
    // turns a non-unit quaternion on a scene-graph node into an implicit scale,
    // which is why the arrows visibly stretched and shrank while the object
    // turned. `crossVectors(a, b)` writes into a fresh result; clone() does the
    // same here. Never mutate a vector you still need as an axis.
    const sign = axisDir.clone().cross(worldDelta).dot(camDir) >= 0 ? 1 : -1;
    const deltaRotation = new THREE.Quaternion().setFromAxisAngle(axisDir, sign * angle);
    const centroid = this.dragStartCentroid;

    for (const entityId of this.dragSelectionIds) {
      const snapshot = this.dragStartSnapshots.get(entityId);
      if (!snapshot) continue;

      const offset = new THREE.Vector3(
        snapshot.position.x - centroid.x,
        snapshot.position.y - centroid.y,
        snapshot.position.z - centroid.z,
      ).applyQuaternion(deltaRotation);
      this.applyWorldPositionToEntity(entityId, {
        x: centroid.x + offset.x,
        y: centroid.y + offset.y,
        z: centroid.z + offset.z,
      });

      // Base the rotation on the snapshot taken AT DRAG START, not on the
      // entity's live rotation. Reading the live value made the result depend on
      // how many pointermove events had already fired, which compounded with the
      // cumulative-delta bug above. `rotationBase`/`dragStartRotation` were
      // captured for exactly this and never read — the object visibly "slipped"
      // back toward its start orientation as you dragged.
      const base = snapshot.rotation;
      const initialRotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(
        base.x,
        base.y,
        base.z,
        'XYZ',
      ));
      const worldRotation = deltaRotation.clone().multiply(initialRotation);
      const nextEuler = new THREE.Euler().setFromQuaternion(worldRotation, 'XYZ');
      this.applyRotationToEntity(entityId, {
        x: nextEuler.x,
        y: nextEuler.y,
        z: nextEuler.z,
      });
    }

    this.syncDragSelectionMeshes();
    // ABSOLUTE, not incremental. `premultiply(deltaRotation)` compounded onto a
    // gizmo that was never reset between frames, so the gizmo visual raced away
    // from the object it was supposed to be attached to. Setting it outright
    // keeps the handle glued to the selection for the whole drag.
    this.gizmoGroup.quaternion.copy(deltaRotation);
    this.emitTransformChange();
  }

  private applyRotationToEntity(entityId: string, newRot: { x: number; y: number; z: number }): void {
    if (!this.validateTransformTarget(entityId, 'applyRotationToEntity')) {
      return;
    }

    if (this.sceneGraph) {
      this.sceneGraph.setWorldRotation(entityId, newRot);
    } else {
      this.stateManager.set(`entities.${entityId}.rotation`, newRot);
      const entity = this.entityManager?.getEntity(entityId);
      if (entity) entity.setRotation(newRot);
      const mesh = this.scene.getObjectByName(`entity_${entityId}`);
      if (mesh) mesh.rotation.set(newRot.x, newRot.y, newRot.z);
    }
  }

  /**
   * Apply scale along dragged axis.
   * Uses scaleBase (cached at drag start) so delta is stable across all frames.
   */
  private applyScale(worldDelta: THREE.Vector3): void {
    if (!this.ensureRuntimeBindings('applyScale')) return;
    if (!this.draggedAxis || !this.selectedEntityId) return;

    const axisDir = this.getAxisDirection(this.draggedAxis);
    const signedDelta = this.snapValue(worldDelta.dot(axisDir), this.snapSettings.scale); // positive = grow, negative = shrink
    // Map drag distance: 1 world unit of drag = 1x scale change
    const factor = Math.max(0.01, 1 + signedDelta);

    const newScale = {
      x: this.draggedAxis === 'x'
        ? Math.max(0.01, this.snapValue(this.scaleBase.x * factor, this.snapSettings.scale))
        : this.scaleBase.x,
      y: this.draggedAxis === 'y'
        ? Math.max(0.01, this.snapValue(this.scaleBase.y * factor, this.snapSettings.scale))
        : this.scaleBase.y,
      z: this.draggedAxis === 'z'
        ? Math.max(0.01, this.snapValue(this.scaleBase.z * factor, this.snapSettings.scale))
        : this.scaleBase.z,
    };

    for (const entityId of this.dragSelectionIds) {
      const snapshot = this.dragStartSnapshots.get(entityId);
      if (!snapshot) continue;

      this.applyScaleToEntity(entityId, {
        x: this.draggedAxis === 'x'
          ? Math.max(0.01, this.snapValue(snapshot.scale.x * factor, this.snapSettings.scale))
          : snapshot.scale.x,
        y: this.draggedAxis === 'y'
          ? Math.max(0.01, this.snapValue(snapshot.scale.y * factor, this.snapSettings.scale))
          : snapshot.scale.y,
        z: this.draggedAxis === 'z'
          ? Math.max(0.01, this.snapValue(snapshot.scale.z * factor, this.snapSettings.scale))
          : snapshot.scale.z,
      });
    }

    this.syncDragSelectionMeshes();
    this.gizmoGroup.scale.set(newScale.x, newScale.y, newScale.z);
    this.emitTransformChange();
  }

  private applyScaleToEntity(entityId: string, newScale: { x: number; y: number; z: number }): void {
    if (!this.validateTransformTarget(entityId, 'applyScaleToEntity')) {
      return;
    }

    if (this.sceneGraph) {
      this.sceneGraph.setWorldScale(entityId, newScale);
    } else {
      this.stateManager.set(`entities.${entityId}.scale`, newScale);
      const entity = this.entityManager?.getEntity(entityId);
      if (entity) entity.setScale?.(newScale);
      const mesh = this.scene.getObjectByName(`entity_${entityId}`);
      if (mesh) mesh.scale.set(newScale.x, newScale.y, newScale.z);
    }
  }

  /**
   * Cache scale at drag start so scale delta is stable across all frames
   */
  private scaleBase: { x: number; y: number; z: number } = { x: 1, y: 1, z: 1 };

  /**
   * Handle mouse up to stop dragging
   */
  handlePointerUp(_event: MouseEvent): boolean {
    const wasDragging = this.draggedAxis !== null || this.isDraggingBody;
    if (this.draggedAxis && this.config.enableLogging) {
      editorLog(`[GizmoSystem] Drag ended on axis: ${this.draggedAxis}`);
    }
    this.draggedAxis = null;
    this.isDraggingBody = false;
    if (wasDragging) {
      this.toolCoordinator?.endGizmoDrag('pointer_up');
    }
    if (wasDragging) {
      this.emitTransformCommit();
    }
    return wasDragging;
  }

  /**
   * Double-click cycles through gizmo modes: translate → rotate → scale → translate
   */
  handleDoubleClick(event: MouseEvent): boolean {
    if (!this.enabled || !this.selectedEntityId) return false;
    if (this.modeManager?.getMode?.() !== 'editor') return false;
    if ((event.target as HTMLElement).closest?.('#editor-menu')) return false;

    const order: GizmoMode[] = ['translate', 'rotate', 'scale'];
    const next = order[(order.indexOf(this.mode) + 1) % order.length];
    this.setMode(next);

    if (this.config.enableLogging) {
      editorLog(`[GizmoSystem] Mode via double-click: ${next}`);
    }

    return true;
  }

  isDragging(): boolean {
    return this.draggedAxis !== null || this.isDraggingBody;
  }

  private emitTransformCommit(): void {
    if (!this.ensureRuntimeBindings('emitTransformCommit')) return;
    if (!this.onEntityTransformCommitted || !this.selectedEntityId) return;

    if (!this.validateTransformTarget(this.selectedEntityId, 'emitTransformCommit')) {
      return;
    }

    const entities = this.dragSelectionIds
      .map((entityId) => {
        if (!this.validateTransformTarget(entityId, 'emitTransformCommit:entry')) {
          return null;
        }

        const previous = this.dragStartSnapshots.get(entityId);
        const current = this.getTransformSnapshot(entityId);
        if (!previous || !current) return null;

        return {
          id: entityId,
          previousPosition: { ...previous.position },
          previousRotation: { ...previous.rotation },
          previousScale: { ...previous.scale },
          position: { ...current.position },
          rotation: { ...current.rotation },
          scale: { ...current.scale },
        } satisfies GizmoTransformCommit;
      })
      .filter((entry): entry is GizmoTransformCommit => entry !== null);

    if (entities.length === 0) return;

    this.onEntityTransformCommitted({
      primaryId: this.selectedEntityId,
      entities,
    });
  }

  private validateTransformTarget(entityId: string, accessor: string): boolean {
    try {
      const entity = this.entityManager?.getEntity(entityId) ?? null;
      if (!entity) {
        this.cancelInteraction(`${accessor}:missing_entity`);
        return false;
      }

      if (this.isEntityTransformLocked(entityId)) {
        this.cancelInteraction(`${accessor}:locked_entity`);
        return false;
      }

      if (this.sceneGraph) {
        const worldTransform = this.sceneGraph.getWorldTransform(entityId);
        const { x, y, z } = worldTransform.position;
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
          this.cancelInteraction(`${accessor}:invalid_world_transform`);
          return false;
        }
      }

      return true;
    } catch (error) {
      editorError(`[GizmoSystem] Invalid transform target during ${accessor}`, {
        entityId,
        error,
      });
      this.cancelInteraction(`${accessor}:exception`);
      return false;
    }
  }

  private isEntityTransformLocked(entityId: string): boolean {
    const entity = this.entityManager?.getEntity(entityId);
    if (!entity) return false;

    if (entity.type === 'WorldGround' || entity.type === 'EditorObject_Floor') {
      return true;
    }

    const locked = entity.getComponent('locked')?.data as { immovable?: unknown } | undefined;
    return locked?.immovable === true;
  }

  private getTransformSelectionIds(): string[] {
    const selectedIds = this.selectedEntityIds.length > 0
      ? [...this.selectedEntityIds]
      : (this.selectedEntityId ? [this.selectedEntityId] : []);

    if (!this.sceneGraph || selectedIds.length <= 1) {
      return selectedIds;
    }

    const selectedSet = new Set(selectedIds);
    return selectedIds.filter((entityId) => {
      let parentId = this.sceneGraph?.getParent(entityId);
      while (parentId) {
        if (selectedSet.has(parentId)) {
          return false;
        }
        parentId = this.sceneGraph?.getParent(parentId);
      }
      return true;
    });
  }

  private publishGizmoState(): void {
    gameBus.emit('stateMutation', {
      source: 'GizmoSystem',
      path: 'editor.gizmo',
      changedCount: 1,
    });
  }

  private getTransformSnapshot(entityId: string): GizmoTransformSnapshot | null {
    if (this.sceneGraph) {
      const worldTransform = this.sceneGraph.getWorldTransform(entityId);
      const position = worldTransform.position;
      const rotation = worldTransform.rotation;
      const scale = worldTransform.scale ?? { x: 1, y: 1, z: 1 };
      if (!position || !rotation || !scale) return null;
      return {
        id: entityId,
        position: { ...position },
        rotation: { ...rotation },
        scale: { ...scale },
      };
    }

    // NO sceneGraph: read the MESH's world transform, not the stateManager
    // mirror. The mirror is written by the play kernel's movement sync,
    // which does not tick in the editor — after snap-to-floor (or any
    // entity.setPosition) it still holds the pre-snap position
    // (live-probed: entity at y=270.05, mirror at y=3). Dragging from that
    // snapshot teleported the entity back to the stale mirror position on
    // the first move — the visible "jumps a little when I grab the arrow".
    // The mesh is synced by every editor writer (snap, inspector, gizmo),
    // so its world matrix is the freshest editor-side truth.
    const mesh = this.scene.getObjectByName(`entity_${entityId}`);
    if (mesh) {
      mesh.updateWorldMatrix(true, false);
      const position = new THREE.Vector3();
      const quaternion = new THREE.Quaternion();
      const scale = new THREE.Vector3();
      mesh.matrixWorld.decompose(position, quaternion, scale);
      const euler = new THREE.Euler().setFromQuaternion(quaternion, 'XYZ');
      return {
        id: entityId,
        position: { x: position.x, y: position.y, z: position.z },
        rotation: { x: euler.x, y: euler.y, z: euler.z },
        scale: { x: scale.x, y: scale.y, z: scale.z },
      };
    }

    const position = this.stateManager.get(`entities.${entityId}.position`) as
      | { x: number; y: number; z: number }
      | undefined;
    const rotation = this.stateManager.get(`entities.${entityId}.rotation`) as
      | { x: number; y: number; z: number }
      | undefined;
    const scale = this.stateManager.get(`entities.${entityId}.scale`) as
      | { x: number; y: number; z: number }
      | undefined;
    if (!position || !rotation || !scale) return null;
    return {
      id: entityId,
      position: { ...position },
      rotation: { ...rotation },
      scale: { ...scale },
    };
  }

  /**
   * Cleanup
   */
  destroy(): void {
    this.disable();
    this.entityDestroyedDisposer?.();
    this.entityUpdatedDisposer?.();
    this.hierarchyDisposer?.();
    this.modeListenerDisposer?.();
    this.setOnEntityTransformCommitted(null);
    this.transformChangeSubscribers.clear();
    while (this.lifecycleDisposers.length > 0) {
      this.lifecycleDisposers.pop()?.();
    }
    this.scene.remove(this.gizmoGroup);
    this.axes.clear();
  }

  private ensureRuntimeBindings(accessor: string): boolean {
    if (this.stateManager) return true;
    if (!this.warnedBeforeInit) {
      this.warnedBeforeInit = true;
      editorWarn(`[GizmoSystem] ${accessor} called before state manager/context was available`);
    }
    return false;
  }
}
