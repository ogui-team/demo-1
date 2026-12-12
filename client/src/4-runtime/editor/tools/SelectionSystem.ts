/**
 * Selection System
 * Raycasts from camera through mouse cursor to select entities in the scene
 * 
 * Features:
 * - Mouse-based entity selection via raycasting
 * - Editor mode only activation
 * - Subscription API for selection events
 * - Performance-optimized (only raycast against selectable entities)
 * - Decoupled from rendering
 * 
 * Usage:
 * ```
 * const selectionSystem = new SelectionSystem(scene, entityManager, modeManager, camera);
 * selectionSystem.enable();
 * 
 * selectionSystem.onSelect((entityId: string) => {
 *   editorLog('Selected entity:', entityId);
 * });
 * ```
 */

import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import { onUpdate } from '@engine/4-runtime/runtime/foundation/GameLoop';
import { Entity } from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { SceneGraph } from '@engine/1-kernel/core/public-api';
import { matchesRaycastLayers } from '@engine/1-kernel/core/public-api';
import { ViewportRaycastManager } from './ViewportRaycastManager';
import { EditorPointerPicker, type EditorPick } from './EditorPointerPicker';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import { editorError, editorLog, editorWarn } from '../EditorLogger';

interface SelectionEntityManagerAdapter {
  onEntityCreated(callback: (entity: Entity) => void): () => void;
  onEntityDestroyed(callback: (entity: Entity) => void): () => void;
  onEntityUpdated(callback: (entity: Entity) => void): () => void;
  getEntities(): Entity[];
}

/**
 * Structural facade of ModeManager (2-systems/gameplay/modes/ModeManager.ts).
 * Only the surface the selection system may consume; the concrete ModeManager
 * satisfies this structurally without knowing about it.
 */
export interface SelectionModeManagerFacade {
  getMode?(): string;
  registerListener?(listener: {
    onEnterEditor?(): void;
    onExitEditor?(): void;
    onEnterPlay?(): void;
    onExitPlay?(): void;
    onMenuPreviewChange?(active: boolean): void;
  }): () => void;
}

export interface SelectionSystemConfig {
  enableLogging?: boolean;
  raycastDistance?: number;
}

interface Subscription {
  type: 'select' | 'deselect';
  callback: (entityId: string) => void;
}

export class SelectionSystem {
  private scene: THREE.Scene;
  private entityManager: SelectionEntityManagerAdapter;
  private modeManager: SelectionModeManagerFacade | null;
  private camera: THREE.Camera | null;
  private config: Required<SelectionSystemConfig>;
  private systemContext: SystemContext | null = null;

  // Mouse tracking
  private mouse: THREE.Vector2;
  private readonly raycastManager: ViewportRaycastManager;
  private readonly picker: EditorPointerPicker;

  // Selection state
  private selectedEntityIds: Set<string> = new Set();
  private selectableEntities: Map<string, Entity> = new Map();
  private readonly outlineGroup: THREE.Group = new THREE.Group();
  private readonly outlineHelpers: Map<string, THREE.BoxHelper> = new Map();  private readonly objectBounds = new THREE.Box3();
  private readonly geometryBounds = new THREE.Box3();
  private readonly transformedBounds = new THREE.Box3();
  /** World → the selected entity's own space, so the outline box is ORIENTED. */
  private readonly meshToLocal = new THREE.Matrix4();
  /** Per-part matrix into that space; scratch, reused by every part. */
  private readonly partToLocal = new THREE.Matrix4();
  /** Per-instance matrix scratch for InstancedMesh bounds. */
  private readonly instanceMatrix = new THREE.Matrix4();
  /** Base (part) matrix kept intact while per-instance products reuse partToLocal. */
  private readonly instanceBase = new THREE.Matrix4();
  // Gizmo/TransformSystem event integrations
  private gizmoTransformChangeDisposer: (() => void) | null = null;

  // Subscriptions
  private subscribers: Subscription[] = [];

  // Lifecycle subscriptions
  private entityCreatedSubscriber: (() => void) | null = null;
  private entityDestroyedSubscriber: (() => void) | null = null;
  private entityUpdatedSubscriber: (() => void) | null = null;

  // Active state
  private enabled: boolean = false;

  // Outline dirty flag: set when selection or transforms change, cleared after
  // each refresh. The per-frame `update()` fallback skips the work when clean,
  // so animated/physics-driven entities still get outlines but static scenes
  // don't pay the per-frame traversal cost.
  private _outlineDirty = false;

  // SceneGraph for subtree selection (injected from Engine)
  private sceneGraph: SceneGraph | null = null;
  private lifecycleDisposers: Array<() => void> = [];
  private toolCoordinator: { canSelect(): boolean } | null = null;

  constructor(
    scene: THREE.Scene,
    entityManager: SelectionEntityManagerAdapter,
    modeManager: SelectionModeManagerFacade | null,
    camera: THREE.Camera,
    config: SelectionSystemConfig = {}
  ) {
    this.scene = scene;
    this.entityManager = entityManager;
    this.modeManager = modeManager;
    this.camera = camera;

    // Configuration
    this.config = {
      enableLogging: config.enableLogging ?? false,
      raycastDistance: config.raycastDistance ?? 10000,
    };

    // Mouse tracking
    this.mouse = new THREE.Vector2();
    this.raycastManager = new ViewportRaycastManager({ raycastDistance: this.config.raycastDistance });
    this.picker = new EditorPointerPicker(this.raycastManager);

    this.outlineGroup.name = 'selectionOutlineGroup';
    this.outlineGroup.userData.isGizmo = true;
    this.outlineGroup.userData.isEditorHelper = true;
    this.outlineGroup.traverse((child) => {
      child.userData.isGizmo = true;
      child.userData.isEditorHelper = true;
    });
    this.scene.add(this.outlineGroup);

    this.lifecycleDisposers.push(
      gameBus.on('ENGINE_RESET', () => this.clearSelection()),
      onUpdate(() => this.update(0)),
    );

    if (this.config.enableLogging) {
      editorLog('[SelectionSystem] Initialized');
    }
  }

  /**
   * Enable selection system and attach event listeners
   */
  enable(): void {
    if (this.enabled) return;
    this.enabled = true;

    // Update selectable entities on entity creation/destruction
    this.entityCreatedSubscriber = this.entityManager.onEntityCreated((entity: Entity) => {
      this.selectableEntities.set(entity.id, entity);
      if (this.config.enableLogging) {
        editorLog(`[SelectionSystem] Added selectable entity: ${entity.id}`);
      }
    });

    this.entityDestroyedSubscriber = this.entityManager.onEntityDestroyed((entity: Entity) => {
      this.selectableEntities.delete(entity.id);
      if (this.selectedEntityIds.has(entity.id)) {
        this.deselect();
      }
      if (this.config.enableLogging) {
        editorLog(`[SelectionSystem] Removed selectable entity: ${entity.id}`);
      }
    });

    this.entityUpdatedSubscriber = this.entityManager.onEntityUpdated((entity: Entity) => {
      if (!this.selectedEntityIds.has(entity.id)) return;
      this.updateOutlineForEntity(entity.id);
    });

    // Initialize with existing entities
    this.entityManager.getEntities().forEach((entity: Entity) => {
      this.selectableEntities.set(entity.id, entity);
    });

    if (this.config.enableLogging) {
      editorLog('[SelectionSystem] Enabled');
    }
  }

  /**
   * Disable selection system and remove event listeners
   */
  disable(): void {
    if (!this.enabled) return;
    this.enabled = false;

    if (this.entityCreatedSubscriber) this.entityCreatedSubscriber();
    if (this.entityDestroyedSubscriber) this.entityDestroyedSubscriber();
    if (this.entityUpdatedSubscriber) this.entityUpdatedSubscriber();

    this.clearSelection();
    this.selectableEntities.clear();

    if (this.config.enableLogging) {
      editorLog('[SelectionSystem] Disabled');
    }
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    if (ctx.entityManager) {
      this.entityManager = ctx.entityManager as SelectionEntityManagerAdapter;
    }
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  setToolCoordinator(coordinator: { canSelect(): boolean } | null): void {
    this.toolCoordinator = coordinator;
  }

  bindGizmoTransformChangeSource(source: {
    onTransformChange(handler: () => void): () => void;
  } | null): void {
    this.gizmoTransformChangeDisposer?.();
    this.gizmoTransformChangeDisposer = source?.onTransformChange(() => this.refreshSelectionOutlines()) ?? null;
  }

  refreshSelectionOutlines(): void {
    if (!this.enabled) return;
    this.updateSelectionOutlines();
  }

  private updateSelectionOutlines(): void {
    this._outlineDirty = false;

    for (const [entityId, helper] of this.outlineHelpers.entries()) {
      if (this.selectedEntityIds.has(entityId)) continue;
      helper.removeFromParent();
      this.outlineHelpers.delete(entityId);
    }

    for (const entityId of this.selectedEntityIds) {
      this.updateOutlineForEntity(entityId);
    }
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: true,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: this.enabled ? 'active' : 'idle',
      active: this.enabled,
      metrics: {
        selectedEntityIds: Array.from(this.selectedEntityIds),
        selectableCount: this.selectableEntities.size,
        hasSceneGraph: this.sceneGraph !== null,
        hasSystemContext: this.systemContext !== null,
      },
    };
  }

  /**
   * Update normalised mouse position from a raw MouseEvent
   */
  private updateMouseCoords(event: MouseEvent): void {
    const canvas = document.querySelector('canvas[data-engine-canvas="true"]');
    if (!canvas) return;
    const rect = (canvas as HTMLCanvasElement).getBoundingClientRect();
    this.mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    this.mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  }

  /**
   * Handle mouse move to keep mouse coords current
   */
  handlePointerMove(event: MouseEvent): boolean {
    if (!this.enabled || !this.camera) return false;
    this.updateMouseCoords(event);
    return false;
  }

  /**
   * Handle mouse down to detect selection
   */
  handlePointerDown(event: MouseEvent): boolean {
    // Only select on left click
    if (event.button !== 0) return false;

    if (this.toolCoordinator && !this.toolCoordinator.canSelect()) {
      return false;
    }

    // Only select in editor mode
    const runtimeMode = Engine.getEngineController()?.getRuntimeMode?.() ?? Engine.getStateManagerInstance()?.getRaw('mode');
    if (runtimeMode && runtimeMode !== 'editor') {
      return false;
    }

    // Ignore clicks on UI elements
    if (this.isClickOnUI(event.target as HTMLElement)) {
      return false;
    }

    // Always update coords from this exact click position
    this.updateMouseCoords(event);
    if (!this.camera) return false;

    // ONE pick for the whole click. The gizmo test and the selection test used
    // to be two traversals of the scene and two raycasts; they are now one of
    // each, and the hit is classified rather than re-discovered.
    const pick = this.picker.pick(this.mouse, this.camera, {
      gizmoObjects: this.collectGizmoObjects(),
      selectableObjects: this.getSelectableObjects(),
    });

    // If the click lands on a gizmo handle, do not change selection
    if (pick.kind === 'gizmo') {
      return false;
    }

    const selectionHit = this.performSelection(event.shiftKey || event.ctrlKey || event.metaKey, pick);

    if (this.config.enableLogging) {
      editorLog(
        `[SelectionSystem] Click detected at (${this.mouse.x.toFixed(2)}, ${this.mouse.y.toFixed(2)})`
      );
    }

    return selectionHit;
  }

  /**
   * Check if click target is a UI element (should be ignored)
   *
   * The dock panels, the topbar and the editor menu all carry
   * `data-ui-interactive="true"` / `data-pointer-barrier="true"`. The router
   * already diverts those clicks, but SelectionSystem is also reached directly
   * (and via the editor chain before the router's UI short-circuit in older
   * builds), so it needs the same notion of "this is chrome, not the
   * viewport". Missing that made dock clicks fall through into the 3D pick.
   */
  private isClickOnUI(target: HTMLElement | null): boolean {
    if (!target) return false;
    if (
      target.closest?.('[data-ui-interactive="true"]') ||
      target.closest?.('[data-pointer-barrier="true"]') ||
      target.closest?.('.editor-dock-layout__panel, .editor-dock-layout__slot--topbar')
    ) {
      return true;
    }
    if (
      target.closest?.('#editor-menu') ||
      target.closest?.('#gizmo-mode-indicator') ||
      target.closest?.('#debug-overlay') ||
      target.closest?.('#netgraph-overlay') ||
      target.closest?.('#cs-main-menu') ||
      target.tagName === 'INPUT' ||
      target.tagName === 'SELECT' ||
      target.tagName === 'LABEL' ||
      target.tagName === 'BUTTON' ||
      target.tagName === 'TEXTAREA'
    ) {
      return true;
    }
    return false;
  }

  /**
   * Collect the gizmo handles once, for the single pick.
   *
   * Was inlined in `isClickOnGizmo`, which ran a full `traverseVisible` and then
   * its own raycast. The traversal is still O(scene) — the outline group and the
   * gizmo are both small, but they are found by walking — and it now feeds the
   * shared pick instead of a second cast.
   */
  private collectGizmoObjects(): THREE.Object3D[] {
    const gizmoObjects: THREE.Object3D[] = [];
    this.scene.traverseVisible((obj) => {
      if (obj.userData?.isGizmo) gizmoObjects.push(obj);
    });
    return gizmoObjects;
  }

  /**
   * Perform raycast and select entity if hit
   */
  private performSelection(additive: boolean, pick?: EditorPick): boolean {
    if (!this.camera || !this.scene) return false;

    const hit = pick ?? this.picker.pick(this.mouse, this.camera, {
      gizmoObjects: this.collectGizmoObjects(),
      selectableObjects: this.getSelectableObjects(),
    });

    if (hit.kind === 'gizmo') return false;

    if (hit.kind === 'entity' && hit.entityId) {
      const entityId = hit.entityId;
      if (additive) {
        this.toggleEntity(entityId);
      } else {
        this.selectEntity(entityId);
      }
      return true;
    }

    if (!additive && this.selectedEntityIds.size > 0) {
      this.clearSelection();
    }

    return false;
  }

  /**
   * Get all Three.js meshes from selectable entities
   */
  private getSelectableObjects(): THREE.Object3D[] {
    const objects: THREE.Object3D[] = [];
    const seen = new Set<string>();

    this.scene.traverseVisible((object) => {
      const entityId = this.getEntityIdFromMesh(object);
      if (!entityId || seen.has(entityId)) return;
      const entity = this.selectableEntities.get(entityId);
      if (!entity) return;
      if (entity.type === 'LocalPlayer' || entity.type === 'RemotePlayer') return;
      const editorProperties = entity.getComponent('editorProperties')?.data as { visible?: unknown } | undefined;
      if (editorProperties?.visible === false) return;
      if (!matchesRaycastLayers(object, ['editor'])) return;
      seen.add(entityId);
      objects.push(object);
    });

    return objects;
  }

  /**
   * Get entity ID from a Three.js mesh object
   * Searches up the object hierarchy to find the entity reference
   */
  private getEntityIdFromMesh(object: THREE.Object3D): string | null {
    let current: THREE.Object3D | null = object;
    let fallbackEntityId: string | null = null;

    // Prefer the nearest ancestor that maps to a real ECS entity. A render
    // child may carry a visual-only id, while the enclosing entity_* object is
    // the root that hierarchy, gizmo, and inspector must select.
    while (current) {
      const entityId = typeof (current.userData as any)?.entityId === 'string'
        ? (current.userData as any).entityId
        : (current.name?.startsWith('entity_') ? current.name.substring(7) : null);
      if (entityId) {
        fallbackEntityId ??= entityId;
        if (this.selectableEntities.has(entityId)) return entityId;
      }
      current = current.parent;
    }

    return fallbackEntityId;
  }

  /**
   * Select a specific entity
   */
  selectEntity(entityId: string): void {
    if (!this.selectableEntities.has(entityId)) {
      if (this.config.enableLogging) {
        editorWarn(`[SelectionSystem] Cannot select unknown entity: ${entityId}`);
      }
      return;
    }

    const previousSelectedIds = new Set(this.selectedEntityIds);
    this.selectedEntityIds.clear();
    this.selectedEntityIds.add(entityId);

    for (const id of previousSelectedIds) {
      if (id !== entityId) {
        this.notifyDeselection(id);
      }
    }

    this.notifySelection(entityId);
    this.updateSelectionOutlines();

    if (this.config.enableLogging) {
      editorLog(`[SelectionSystem] Selected entity: ${entityId}`);
    }
  }

  toggleEntity(entityId: string): void {
    if (!this.selectableEntities.has(entityId)) {
      if (this.config.enableLogging) {
        editorWarn(`[SelectionSystem] Cannot toggle unknown entity: ${entityId}`);
      }
      return;
    }

    if (this.selectedEntityIds.has(entityId)) {
      this.selectedEntityIds.delete(entityId);
      this.notifyDeselection(entityId);
      this.updateSelectionOutlines();
      if (this.config.enableLogging) {
        editorLog(`[SelectionSystem] Deselected entity: ${entityId}`);
      }
      return;
    }

    this.selectedEntityIds.add(entityId);
    this.notifySelection(entityId);
    this.updateSelectionOutlines();

    if (this.config.enableLogging) {
      editorLog(`[SelectionSystem] Multi-selected entity: ${entityId}`);
    }
  }

  /**
   * Deselect current entity or entities
   */
  deselect(): void {
    if (this.selectedEntityIds.size === 0) return;

    for (const id of Array.from(this.selectedEntityIds)) {
      this.selectedEntityIds.delete(id);
      this.notifyDeselection(id);
      if (this.config.enableLogging) {
        editorLog(`[SelectionSystem] Deselected entity: ${id}`);
      }
    }

    this.updateSelectionOutlines();
  }

  clearSelection(): void {
    this.deselect();
  }

  /**
   * Get currently selected entity ID (first selected if multiple)
   */
  getSelected(): string | null {
    return this.selectedEntityIds.values().next().value ?? null;
  }

  /**
   * Get currently selected entity
   */
  getSelectedEntity(): Entity | null {
    const firstSelected = this.getSelected();
    if (!firstSelected) return null;
    return this.selectableEntities.get(firstSelected) || null;
  }

  getSelectedIds(): string[] {
    return Array.from(this.selectedEntityIds);
  }

  setSelectedIds(entityIds: string[]): void {
    const desiredIds = new Set(
      entityIds.filter((entityId) => this.selectableEntities.has(entityId)),
    );

    const previousIds = new Set(this.selectedEntityIds);
    this.selectedEntityIds = desiredIds;

    for (const id of previousIds) {
      if (!this.selectedEntityIds.has(id)) {
        this.notifyDeselection(id);
      }
    }

    for (const id of this.selectedEntityIds) {
      if (!previousIds.has(id)) {
        this.notifySelection(id);
      }
    }

    this.updateSelectionOutlines();
  }

/**
 * Rewrite a box helper's line geometry to enclose `box`, optionally ORIENTED.
 *
 * WHY NOT `BoxHelper.update()`
 * ---------------------------
 * `BoxHelper.update()` computes `Box3.setFromObject(object)` — a WORLD
 * axis-aligned box. For a body that is rotated that box is both too large and
 * pointing the wrong way: the outline stays axis-aligned while the body inside
 * it turns, which is the "hitbox wireframe angled wrong" report. The eight
 * vertices are therefore written here directly, in the exact order three's
 * `BoxHelper` index buffer expects, so an oriented box is the same eight
 * corners passed through the object's matrix.
 *
 * The previous version of this method only wrote four corner pairs (the fast
 * path compared against a 12-float buffer while `BoxHelper` allocates 24), so
 * it always fell back to `setFromPoints` with a corner order that did not match
 * the index buffer. Writing all eight in the documented order removes both
 * halves of that.
 *
 * `box` is in the space `transform` maps to world. With no transform it is a
 * world-space AABB, as before. `outlineGroup` is an untransformed child of the
 * scene, so world-space corners can be used as-is.
 */
private writeBoxHelperGeometry(
  helper: THREE.BoxHelper,
  box: THREE.Box3,
  transform?: THREE.Matrix4,
): void {
  const { min, max } = box;
  // BoxHelper's layout, from three's own update(): back face (z = max) first.
  //   0: max,max,max  1: min,max,max  2: min,min,max  3: max,min,max
  //   4: max,max,min  5: min,max,min  6: min,min,min  7: max,min,min
  const corners: ReadonlyArray<readonly [number, number, number]> = [
    [max.x, max.y, max.z],
    [min.x, max.y, max.z],
    [min.x, min.y, max.z],
    [max.x, min.y, max.z],
    [max.x, max.y, min.z],
    [min.x, max.y, min.z],
    [min.x, min.y, min.z],
    [max.x, min.y, min.z],
  ];

  const attribute = helper.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  // The transform is applied as plain matrix arithmetic, not
  // `Vector3.applyMatrix4`: `applyMatrix4` mutates its receiver in place, and the
  // doctrine gate flags that shape because a `const` vector silently rewritten
  // through an operator has corrupted a rotation axis here before.
  const e = transform?.elements;
  const project = (x: number, y: number, z: number): [number, number, number] => {
    if (!e) return [x, y, z];
    return [
      e[0] * x + e[4] * y + e[8] * z + e[12],
      e[1] * x + e[5] * y + e[9] * z + e[13],
      e[2] * x + e[6] * y + e[10] * z + e[14],
    ];
  };

  if (attribute && attribute.array.length === corners.length * 3) {
    // Reuse the buffer: this runs per selected object per refresh, and the
    // helper's geometry is a fixed eight vertices.
    const array = attribute.array as Float32Array;
    for (let i = 0; i < corners.length; i += 1) {
      const [x, y, z] = project(...corners[i]);
      array[i * 3] = x;
      array[i * 3 + 1] = y;
      array[i * 3 + 2] = z;
    }
    attribute.needsUpdate = true;
  } else {
    helper.geometry.setFromPoints(
      corners.map(([x, y, z]) => new THREE.Vector3(...project(x, y, z))),
    );
  }
  helper.geometry.computeBoundingBox();
  helper.geometry.computeBoundingSphere();
}

private updateOutlineForEntity(entityId: string): void {
  const entityMesh = this.scene.getObjectByName(`entity_${entityId}`);
  const existing = this.outlineHelpers.get(entityId) ?? null;

  if (!entityMesh) {
    existing?.removeFromParent();
    this.outlineHelpers.delete(entityId);
    return;
  }

  entityMesh.updateWorldMatrix(true, true);
  // The bounds are gathered in the ENTITY's own space and re-oriented on the
  // way out, so a rotated body gets a box that turns with it. Gathering them in
  // world space and drawing that AABB is what made a rotated body's outline
  // "angled wrong": the box was correct for the wrong frame.
  this.meshToLocal.copy(entityMesh.matrixWorld).invert();
  this.updateObjectBounds(entityMesh, this.objectBounds, this.meshToLocal);

  const helper = existing ?? new THREE.BoxHelper(entityMesh, 0xffd44d);
  helper.userData.isGizmo = true;
  helper.userData.isEditorHelper = true;
  helper.raycast = () => {};

  // Drive the geometry ourselves — see writeBoxHelperGeometry for why
  // `helper.update()` cannot be trusted here. The box is in entity-local space,
  // so the entity's world matrix is what re-orients it for drawing.
  this.writeBoxHelperGeometry(helper as THREE.BoxHelper, this.objectBounds, entityMesh.matrixWorld);

    if (!existing) {
      this.outlineHelpers.set(entityId, helper);
      this.outlineGroup.add(helper);
    }
  }

  update(_dt: number): void {
    // Frame fallback for animated, physics, tween, and script-driven transforms.
    // Skips the traversal when nothing changed since the last refresh.
    if (!this._outlineDirty) return;
    this.updateSelectionOutlines();
  }

  private updateObjectBounds(object: THREE.Object3D, target: THREE.Box3, toLocal?: THREE.Matrix4): void {
    target.makeEmpty();
    const visit = (current: THREE.Object3D): void => {
      if (current.userData?.isEditorHelper || current.userData?.isGizmo) return;
      // Bind the cast to a local instead of asserting it inline in the
      // condition. A cast appearing in a boolean position does not narrow its
      // operand, so `current` stayed `Object3D` and all five `current.geometry`
      // reads below were errors. `isMesh` cannot narrow either — it is typed
      // `boolean`, not the literal `true`, so it is not a type guard.
      const mesh = current as THREE.Mesh;
      if (current.visible && mesh.isMesh && mesh.geometry) {
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        if (mesh.geometry.boundingBox) {
          // `toLocal` folds a part's world matrix into the SELECTED entity's
          // space. Without it the union is a world AABB and a rotated body's
          // outline cannot follow the body.
          const matrix = toLocal
            ? this.partToLocal.multiplyMatrices(toLocal, current.matrixWorld)
            : current.matrixWorld;
          // InstancedMesh: instances live in instanceMatrix, NOT in the
          // shared unit geometry — union every instance or the outline hugs
          // the unit primitive at the origin. The base matrix is copied into
          // instanceBase first: per-instance products write partToLocal, which
          // IS `matrix` when toLocal is set, so reusing it would corrupt
          // instance 2+ with instance 1's product.
          const instanced = current as THREE.InstancedMesh;
          if (instanced.isInstancedMesh) {
            this.instanceBase.copy(matrix);
            for (let instanceIndex = 0; instanceIndex < instanced.count; instanceIndex += 1) {
              instanced.getMatrixAt(instanceIndex, this.instanceMatrix);
              this.transformedBounds.copy(mesh.geometry.boundingBox)
                .applyMatrix4(this.partToLocal.multiplyMatrices(this.instanceBase, this.instanceMatrix));
              target.union(this.transformedBounds);
            }
          } else {
            this.transformedBounds.copy(mesh.geometry.boundingBox).applyMatrix4(matrix);
            target.union(this.transformedBounds);
          }
        }
      }
      for (const child of current.children) visit(child);
    };
    visit(object);
  }

  validateSelection(): boolean {
    const hadSelection = this.selectedEntityIds.size > 0;
    for (const id of Array.from(this.selectedEntityIds)) {
      if (!this.selectableEntities.has(id)) {
        this.selectedEntityIds.delete(id);
        this.notifyDeselection(id);
      }
    }
    return this.selectedEntityIds.size > 0 || !hadSelection;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Inject SceneGraph so this system can select entire subtrees.
   * Called by Engine after both systems are constructed.
   *
   * Editor hierarchy panel usage:
   *   selectionSystem.setSceneGraph(sceneGraph);
   *   selectionSystem.selectWithSubtree(clickedEntityId);
   */
  setSceneGraph(sceneGraph: SceneGraph): void {
    this.sceneGraph = sceneGraph;
  }

  /**
   * Select an entity and every entity in its subtree.
   * Fires individual onSelect callbacks for each id so GizmoSystem
   * (and other subscribers) are notified.
   *
   * Editor hierarchy-panel usage:
   *   selectionSystem.selectWithSubtree(parentEntityId);
   */
  selectWithSubtree(rootEntityId: string): void {
    const ids = this.sceneGraph
      ? this.sceneGraph.getSubtree(rootEntityId)
      : [rootEntityId];

    const desiredIds = new Set<string>();
    for (const id of ids) {
      if (this.selectableEntities.has(id)) desiredIds.add(id);
    }

    if (desiredIds.size === 0) {
      return;
    }

    const previousIds = new Set(this.selectedEntityIds);
    this.selectedEntityIds = desiredIds;

    for (const id of previousIds) {
      if (!this.selectedEntityIds.has(id)) {
        this.notifyDeselection(id);
      }
    }

    for (const id of this.selectedEntityIds) {
      if (!previousIds.has(id)) {
        this.notifySelection(id);
      }
    }

    this.updateSelectionOutlines();
  }

  /**
   * Subscribe to selection events
   */
  onSelect(callback: (entityId: string) => void): () => void {
    this.subscribers.push({ type: 'select', callback });
    return () => {
      this.subscribers = this.subscribers.filter((s) => s.callback !== callback);
    };
  }

  /**
   * Subscribe to deselection events
   */
  onDeselect(callback: (entityId: string) => void): () => void {
    this.subscribers.push({ type: 'deselect', callback });
    return () => {
      this.subscribers = this.subscribers.filter((s) => s.callback !== callback);
    };
  }

  /**
   * Notify all subscribers of selection
   */
  private notifySelection(entityId: string): void {
    for (const subscriber of this.subscribers) {
      if (subscriber.type === 'select') {
        try {
          subscriber.callback(entityId);
        } catch (error) {
          editorError('[SelectionSystem] Error in selection callback', error);
        }
      }
    }
  }

  /**
   * Notify all subscribers of deselection
   */
  private notifyDeselection(entityId: string): void {
    for (const subscriber of this.subscribers) {
      if (subscriber.type === 'deselect') {
        try {
          subscriber.callback(entityId);
        } catch (error) {
          editorError('[SelectionSystem] Error in deselection callback', error);
        }
      }
    }
  }

  /**
   * Cleanup
   */
  destroy(): void {
    this.disable();
    this.gizmoTransformChangeDisposer?.();
    this.gizmoTransformChangeDisposer = null;
    while (this.lifecycleDisposers.length > 0) {
      this.lifecycleDisposers.pop()?.();
    }
    // The outline helpers are scene-level GPU resources the renderer never
    // reaches through entity disposal — remove and dispose them here or
    // every rebuild leaks a BoxHelper + line material.
    for (const helper of this.outlineHelpers.values()) {
      helper.geometry?.dispose();
      const materials = Array.isArray(helper.material) ? helper.material : [helper.material];
      for (const material of materials) material?.dispose();
    }
    this.outlineHelpers.clear();
    this.outlineGroup.parent?.remove(this.outlineGroup);
    this.outlineGroup.clear();
    this.subscribers = [];
    this.selectableEntities.clear();
  }
}
