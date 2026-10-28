import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import { Entity, gameBus, type RoutedInputHandler, type SystemCapabilities, type SystemContext } from '@engine/1-kernel/core/public-api';
import { createRenderComponent } from '../../../2-systems/gameplay/game/components/RenderComponent';
import { createBoxCollider } from '../../../2-systems/gameplay/game/components/ColliderComponent';
import { getCamera } from '../../../2-systems/render/Camera';

interface ToolCoordinatorAdapter {
  getActiveTool(): 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN' | 'TEXTURE';
  beginWhiteboxDrag(reason?: string): boolean;
  endWhiteboxDrag(reason?: string): boolean;
}

interface EntityManagerAdapter {
  createEntity(type: string, transform?: { position?: { x: number; y: number; z: number }; rotation?: { x: number; y: number; z: number } }): Entity;
}

interface EntityRendererAdapter {
  syncEntity(entity: Entity): void;
}

/**
 * Optional subset of PrefabPlacementSystem the blockout tool uses. The tool owns
 * its own raycast + ground-plane fallback, so it must construct (and stamp) even
 * when the shared placement system is not bound yet — otherwise the entire
 * left-click authoring path is dead on a partially bootstrapped stack.
 */
interface PlacementIntegration {
  pickGroundPointFromPointer?(event: MouseEvent, maxDistance?: number): { point: { x: number; y: number; z: number }; normal: { x: number; y: number; z: number } } | null;
  finalizePlacedEntity?(entity: Entity, options?: { entityType?: string }): void;
  syncEntityPhysics?(entity: Entity): void;
  recordSpawnedEntity?(entity: Entity): void;
  selectPlacedEntity?(entity: Entity): void;
}

export interface WhiteboxToolConfig {
  scene: THREE.Scene;
  toolCoordinator: ToolCoordinatorAdapter;
  entityManager: EntityManagerAdapter;
  entityRenderer: EntityRendererAdapter;
  /**
   * Optional shared placement system. Used as the preferred raycast source and
   * for post-spawn finalize/selection; every call is optional so blockout
   * authoring never depends on the placement stack being bound.
   */
  placementSystem?: PlacementIntegration | null;
  /**
   * Optional camera override. When omitted the tool resolves the active camera
   * per event (getCamera() first, then the engine camera) so a rebinding of the
   * editor camera never leaves the ground-plane fallback unprojecting through a
   * stale matrix.
   */
  camera?: THREE.Camera | null;
  enableLogging?: boolean;
  defaultHeight?: number;
  minDimension?: number;
  gridSnap?: number;
}

interface WhiteboxDraft {
  anchor: THREE.Vector3;
  current: THREE.Vector3;
  normal: THREE.Vector3;
  pointerStart: { x: number; y: number };
  dragged: boolean;
}

interface WhiteboxBounds {
  min: THREE.Vector3;
  max: THREE.Vector3;
  center: THREE.Vector3;
  size: THREE.Vector3;
  rotation: THREE.Euler;
}

const DEFAULT_HEIGHT = 2;
const DEFAULT_SIDE = 2;
const DRAG_THRESHOLD_PX = 5;
/** Minimum world-space Y of a surface normal to accept it as stampable ground. */
const GROUND_NORMAL_MIN_Y = 0.15;

/** True level-blockout painter: click stamps and drag creates snapped volumes. */
export class WhiteboxTool implements RoutedInputHandler {
  private readonly scene: THREE.Scene;
  private readonly toolCoordinator: ToolCoordinatorAdapter;
  private readonly placementSystem: PlacementIntegration | null;
  private readonly entityManager: EntityManagerAdapter;
  private readonly entityRenderer: EntityRendererAdapter;
  private readonly enableLogging: boolean;
  private readonly defaultHeight: number;
  private readonly minDimension: number;
  private readonly gridSnap: number;
  private readonly previewMesh: THREE.Mesh;
  private readonly previewEdges: THREE.LineSegments;
  private readonly hoverIndicator: THREE.LineLoop;
  private readonly indicatorUp = new THREE.Vector3(0, 1, 0);
  // ─ GROUND PICK FALLBACK ─
  // A click in the viewport must ALWAYS produce a placement target, otherwise
  // the whole left-click authoring path silently dead-ends. The shared
  // PrefabPlacementSystem raycast can legitimately return null (no canvas, a
  // zero-sized viewport rect before layout flush, a ray that points above the
  // horizon, or a world without a placeable surface), so the tool owns an
  // independent raycast plus an unconditional Y=0 ground-plane intersection.
  private readonly cameraOverride: THREE.Camera | null;
  private readonly fallbackRaycaster = new THREE.Raycaster();
  private readonly pointerNdc = new THREE.Vector2();
  private readonly groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly planePoint = new THREE.Vector3();
  private readonly surfaceNormal = new THREE.Vector3(0, 1, 0);
  private readonly worldNormal = new THREE.Vector3();
  private activeDraft: WhiteboxDraft | null = null;
  private systemContext: SystemContext | null = null;
  private destroyed = false;
  private readonly lifecycleDisposers: Array<() => void> = [];

  constructor(config: WhiteboxToolConfig) {
    this.scene = config.scene;
    this.toolCoordinator = config.toolCoordinator;
    this.placementSystem = config.placementSystem ?? null;
    this.entityManager = config.entityManager;
    this.entityRenderer = config.entityRenderer;
    this.cameraOverride = config.camera ?? null;
    this.enableLogging = config.enableLogging ?? false;
    this.defaultHeight = Math.max(0.25, config.defaultHeight ?? DEFAULT_HEIGHT);
    this.minDimension = Math.max(0.1, config.minDimension ?? 0.5);
    this.gridSnap = Math.max(0.1, config.gridSnap ?? 0.5);

    this.previewMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshStandardMaterial({
        color: 0xf3f5f7,
        roughness: 0.7,
        metalness: 0.1,
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
      }),
    );
    this.previewMesh.name = 'editor_whitebox_preview';
    this.previewMesh.visible = false;
    this.previewMesh.userData.editorTransient = true;
    this.previewMesh.userData.isEditorHelper = true;
    this.previewMesh.raycast = () => undefined;

    const previewEdgeSource = new THREE.BoxGeometry(1, 1, 1);
    this.previewEdges = new THREE.LineSegments(
      new THREE.EdgesGeometry(previewEdgeSource),
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthTest: false }),
    );
    previewEdgeSource.dispose();
    this.previewEdges.name = 'editor_whitebox_preview_edges';
    this.previewEdges.visible = false;
    this.previewEdges.renderOrder = 1003;
    this.previewEdges.userData.editorTransient = true;
    this.previewEdges.userData.isEditorHelper = true;
    this.previewEdges.raycast = () => undefined;

    const hoverPoints = Array.from({ length: 33 }, (_, index) => {
      const angle = (index / 32) * Math.PI * 2;
      return new THREE.Vector3(Math.cos(angle) * 0.9, 0.035, Math.sin(angle) * 0.9);
    });
    this.hoverIndicator = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(hoverPoints),
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7, depthTest: false }),
    );
    this.hoverIndicator.name = 'editor_whitebox_brush';
    this.hoverIndicator.visible = false;
    this.hoverIndicator.renderOrder = 1002;
    this.hoverIndicator.userData.editorTransient = true;
    this.hoverIndicator.userData.isEditorHelper = true;
    this.hoverIndicator.raycast = () => undefined;
    this.scene.add(this.hoverIndicator);

    this.lifecycleDisposers.push(
      gameBus.on('EDITOR_TOOL_CHANGED', ({ tool }) => {
        if (tool !== 'WHITEBOX') this.cancelDraft('tool_changed');
      }),
      gameBus.on('ENGINE_RESET', () => this.cancelDraft('engine_reset')),
      gameBus.on('ROUND_TRANSITION', () => this.cancelDraft('round_transition')),
    );
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  update(_dt: number): void {}

  disable(): void {
    this.cancelDraft('disable');
    this.hoverIndicator.visible = false;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.disable();
    while (this.lifecycleDisposers.length > 0) this.lifecycleDisposers.pop()?.();
    this.scene.remove(this.previewMesh, this.previewEdges, this.hoverIndicator);
    disposeMaterialAndGeometry(this.previewMesh);
    disposeMaterialAndGeometry(this.previewEdges);
    disposeMaterialAndGeometry(this.hoverIndicator);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: true,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: this.activeDraft ? 'building' : 'idle',
      active: true,
      metrics: {
        defaultHeight: this.defaultHeight,
        gridSnap: this.gridSnap,
        hasPreview: this.activeDraft !== null,
      },
    };
  }

  handleDoubleClick(_event: MouseEvent): boolean {
    return false;
  }

  handleWheel(_event: WheelEvent): boolean {
    return false;
  }

  handlePointerDown(event: MouseEvent): boolean {
    if (event.button !== 0 || this.toolCoordinator.getActiveTool() !== 'WHITEBOX') return false;
    // ─ STALE DRAFT RECOVERY ─
    // A pointerup is routed away from the editor chain whenever it lands on a
    // dock panel (the router short-circuits UI targets to the UI manager), so a
    // draft started in the viewport can be left open. That pins the coordinator
    // to busyOwner='whitebox'; every later beginWhiteboxDrag() then returns
    // false and the tool stops responding to left clicks permanently. Releasing
    // the orphaned draft here makes the tool resilient to a lost pointerup.
    this.releaseStaleDraft();
    // Never abort on a missing raycast: fall back to the Y=0 ground plane so a
    // plain left click always starts a stamp/drag. Even with no usable camera
    // the click stamps at the world origin rather than being dropped.
    const hit = this.resolveGroundHit(event) ?? { point: this.planePoint, normal: this.indicatorUp };
    event.preventDefault();
    if (!this.toolCoordinator.beginWhiteboxDrag('pointer_down')) return true;
    this.activeDraft = {
      anchor: toThreeVector(hit.point),
      current: toThreeVector(hit.point),
      normal: toThreeVector(hit.normal).normalize(),
      pointerStart: { x: event.clientX, y: event.clientY },
      dragged: false,
    };
    this.updatePreview();
    return true;
  }

  /**
   * Commit an orphaned draft (pointerup never reached the editor chain) and
   * clear the coordinator's whitebox busy state.
   */
  private releaseStaleDraft(): void {
    const draft = this.activeDraft;
    if (!draft) return;
    this.hidePreview();
    this.toolCoordinator.endWhiteboxDrag('pointerup_lost');
    if (draft.dragged) {
      this.createWhitebox(this.computeDragBounds(draft.anchor, draft.current, draft.normal), 'drag');
    } else {
      this.createWhitebox(this.computeStampBounds(draft.anchor, draft.normal), 'stamp');
    }
  }

  handlePointerMove(event: MouseEvent): boolean {
    if (this.toolCoordinator.getActiveTool() !== 'WHITEBOX') return false;
    const hit = this.resolveGroundHit(event);
    if (!hit) {
      // Only the hover ring is lost while the ray points at the sky. An active
      // drag must keep consuming the event so the draft does not die mid-stroke.
      if (!this.activeDraft) this.hoverIndicator.visible = false;
      return this.activeDraft !== null;
    }
    const point = toThreeVector(hit.point);
    const normal = toThreeVector(hit.normal).normalize();
    if (this.activeDraft) {
      const distance = Math.hypot(event.clientX - this.activeDraft.pointerStart.x, event.clientY - this.activeDraft.pointerStart.y);
      if (distance >= DRAG_THRESHOLD_PX) this.activeDraft.dragged = true;
      this.activeDraft.current = point;
      this.activeDraft.normal.copy(normal);
      this.updatePreview();
      return true;
    }
    this.showHover(point, normal);
    return true;
  }

  handlePointerUp(event: MouseEvent): boolean {
    // A drag is finalized for any button while a draft is open: the release
    // button is not guaranteed to match the press button once the pointer
    // travels over a dock panel, and leaving the draft open would wedge the
    // coordinator's whitebox busy state.
    if (!this.activeDraft) return false;
    const draft = this.activeDraft;
    const hit = this.resolveGroundHit(event) ?? { point: draft.current, normal: draft.normal };
    this.hidePreview();
    this.toolCoordinator.endWhiteboxDrag('pointer_up');
    if (draft.dragged) {
      this.createWhitebox(this.computeDragBounds(draft.anchor, draft.current, draft.normal), 'drag');
    } else {
      this.createWhitebox(this.computeStampBounds(toThreeVector(hit.point), toThreeVector(hit.normal)), 'stamp');
    }
    return true;
  }

  /**
   * Resolve the surface under the pointer for blockout authoring.
   *
   * Order: shared placement raycast (physics + world surfaces) → local scene
   * raycast → unconditional Y=0 ground plane. Only a ray that points away from
   * the ground plane (straight up into the sky) yields null, and even then the
   * pointer-down path substitutes the plane origin so authoring never dead-ends.
   */
  private resolveGroundHit(event: MouseEvent): { point: THREE.Vector3; normal: THREE.Vector3 } | null {
    const shared = this.placementSystem?.pickGroundPointFromPointer?.(event) ?? null;
    if (shared) {
      return { point: toThreeVector(shared.point), normal: toThreeVector(shared.normal).normalize() };
    }

    const camera = this.resolveCamera();
    if (!camera) {
      return null;
    }

    // Always (re)build the pointer ray, even without a canvas rect: a stale
    // raycaster ray would intersect the ground plane at the world origin
    // instead of under the cursor.
    const rect = this.resolveCanvasRect() ?? this.resolveWindowRect();
    if (rect) {
      this.pointerNdc.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      this.fallbackRaycaster.setFromCamera(this.pointerNdc, camera);
      this.fallbackRaycaster.far = 4096;
    }

    // Local scene pass: lets the tool stand flush on authored whitebox/terrain
    // even when the shared placement raycast rejects the surface.
    const intersections = this.fallbackRaycaster.intersectObjects(this.scene.children, true);
    for (const intersection of intersections) {
      if (this.fallbackRaycaster.far > 0 && intersection.distance > this.fallbackRaycaster.far) continue;
      if (!this.isAuthorableSurface(intersection.object)) continue;
      intersection.object.updateMatrixWorld(true);
      this.worldNormal.copy(intersection.face?.normal ?? this.indicatorUp);
      this.worldNormal.transformDirection(intersection.object.matrixWorld).normalize();
      if (this.worldNormal.y < GROUND_NORMAL_MIN_Y) continue;
      this.surfaceNormal.copy(this.worldNormal);
      return { point: intersection.point.clone(), normal: this.surfaceNormal.clone() };
    }

    return this.intersectGroundPlane();
  }

  /**
   * Final fallback: intersect the pointer ray with the world ground plane.
   * Returns null only when the ray is parallel to or points away from the plane.
   */
  private intersectGroundPlane(): { point: THREE.Vector3; normal: THREE.Vector3 } | null {
    if (!this.fallbackRaycaster.ray) return null;
    const hit = this.fallbackRaycaster.ray.intersectPlane(this.groundPlane, this.planePoint);
    if (!hit) return null;
    this.surfaceNormal.set(0, 1, 0);
    return { point: hit.clone(), normal: this.surfaceNormal.clone() };
  }

  private resolveCamera(): THREE.Camera | null {
    return this.cameraOverride ?? getCamera() ?? Engine.getEngineCamera() ?? null;
  }

  private resolveCanvasRect(): { left: number; top: number; width: number; height: number } | null {
    const engineRenderer = (Engine as { getEngineRenderer?: typeof Engine.getEngineRenderer }).getEngineRenderer;
    const engineCanvas = typeof engineRenderer === 'function' ? engineRenderer.call(Engine)?.domElement : null;
    const canvas = engineCanvas instanceof HTMLCanvasElement
      ? engineCanvas
      : (typeof document !== 'undefined' ? document.querySelector('canvas') as HTMLCanvasElement | null : null);
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }

  /** Viewport-sized fallback mapping when the canvas has no layout box yet. */
  private resolveWindowRect(): { left: number; top: number; width: number; height: number } | null {
    if (typeof window === 'undefined') return null;
    const width = window.innerWidth;
    const height = window.innerHeight;
    if (width <= 0 || height <= 0) return null;
    return { left: 0, top: 0, width, height };
  }

  private isAuthorableSurface(object: THREE.Object3D): boolean {
    if (object.userData?.editorTransient || object.userData?.isEditorHelper) return false;
    for (let current: THREE.Object3D | null = object; current; current = current.parent) {
      const name = current.name.toLowerCase();
      if (current.userData?.isEditorHelper || /(?:^|[-_\s])(skybox|sky[-_\s]?dome|sky)(?:$|[-_\s])/.test(name)) {
        return false;
      }
    }
    return true;
  }

  private updatePreview(): void {
    const draft = this.activeDraft;
    if (!draft) return;
    const bounds = draft.dragged
      ? this.computeDragBounds(draft.anchor, draft.current, draft.normal)
      : this.computeStampBounds(draft.anchor, draft.normal);
    this.previewMesh.position.copy(bounds.center);
    this.previewMesh.quaternion.setFromEuler(bounds.rotation);
    this.previewMesh.scale.set(bounds.size.x, bounds.size.y, bounds.size.z);
    this.previewEdges.position.copy(this.previewMesh.position);
    this.previewEdges.quaternion.copy(this.previewMesh.quaternion);
    this.previewEdges.scale.copy(this.previewMesh.scale);
    this.ensurePreviewAttached();
  }

  private ensurePreviewAttached(): void {
    if (!this.previewMesh.parent) this.scene.add(this.previewMesh, this.previewEdges);
    this.previewMesh.visible = true;
    this.previewEdges.visible = true;
  }

  private showHover(point: THREE.Vector3, normal: THREE.Vector3): void {
    const snapped = this.snapPoint(point);
    this.hoverIndicator.position.copy(snapped).addScaledVector(normal, 0.04);
    this.hoverIndicator.quaternion.setFromUnitVectors(this.indicatorUp, normal);
    this.hoverIndicator.visible = true;
  }

  private hidePreview(): void {
    this.activeDraft = null;
    this.previewMesh.visible = false;
    this.previewEdges.visible = false;
  }

  private cancelDraft(reason: string): void {
    if (!this.activeDraft) return;
    this.hidePreview();
    this.toolCoordinator.endWhiteboxDrag(reason);
  }

  private createWhitebox(bounds: WhiteboxBounds, mode: 'drag' | 'stamp'): Entity | null {
    const entity = this.entityManager.createEntity('Whitebox', {
      position: bounds.center,
      rotation: { x: bounds.rotation.x, y: bounds.rotation.y, z: bounds.rotation.z },
    });
    entity.addComponent({
      name: 'render',
      data: createRenderComponent('box', 0xf1f3f5, {
        width: bounds.size.x,
        height: bounds.size.y,
        depth: bounds.size.z,
      }, {
        roughness: 0.7,
        metalness: 0.1,
        textureMode: 'prototypeGrid',
        uvScale: { x: 1, y: 1 },
      }),
    });
    entity.addComponent({
      name: 'collider',
      data: createBoxCollider(bounds.size.x, bounds.size.y, bounds.size.z, {
        isStatic: true,
        isTrigger: false,
        showDebug: false,
      }),
    });
    entity.addComponent({
      name: 'editorPlacement',
      data: {
        serialize: true,
        kind: 'whitebox',
        entityType: 'Whitebox',
        isWhitebox: true,
        paintable: true,
        label: 'Whitebox',
        buildMode: mode,
      },
    });
    this.entityRenderer.syncEntity(entity);
    // Placement integration is best-effort: the blockout entity itself is
    // already fully formed, so a missing (or partially bound) placement system
    // must not throw away the user's click.
    this.placementSystem?.finalizePlacedEntity?.(entity, { entityType: 'Whitebox' });
    this.placementSystem?.syncEntityPhysics?.(entity);
    this.placementSystem?.recordSpawnedEntity?.(entity);
    this.placementSystem?.selectPlacedEntity?.(entity);
    gameBus.emit('EDITOR_WHITEBOX_CREATED', {
      entityId: entity.id,
      center: bounds.center,
      size: bounds.size,
      timestamp: Engine.time.now(),
    });
    return entity;
  }

  private computeStampBounds(point: THREE.Vector3, normal: THREE.Vector3): WhiteboxBounds {
    const snapped = this.snapPoint(point);
    const surfaceNormal = normal.clone().normalize();
    const rotation = new THREE.Euler().setFromQuaternion(
      new THREE.Quaternion().setFromUnitVectors(this.indicatorUp, surfaceNormal),
    );
    const center = snapped.add(surfaceNormal.clone().multiplyScalar(this.defaultHeight * 0.5));
    return {
      min: center.clone().sub(new THREE.Vector3(DEFAULT_SIDE / 2, this.defaultHeight / 2, DEFAULT_SIDE / 2)),
      max: center.clone().add(new THREE.Vector3(DEFAULT_SIDE / 2, this.defaultHeight / 2, DEFAULT_SIDE / 2)),
      center,
      size: new THREE.Vector3(DEFAULT_SIDE, this.defaultHeight, DEFAULT_SIDE),
      rotation,
    };
  }

  private computeDragBounds(anchor: THREE.Vector3, current: THREE.Vector3, normal: THREE.Vector3): WhiteboxBounds {
    const first = this.snapPoint(anchor);
    const second = this.snapPoint(current);
    const surfaceNormal = normal.clone().normalize();
    const quaternion = new THREE.Quaternion().setFromUnitVectors(this.indicatorUp, surfaceNormal);
    const rotation = new THREE.Euler().setFromQuaternion(quaternion);
    const tangent = new THREE.Vector3(1, 0, 0).applyQuaternion(quaternion);
    if (Math.abs(tangent.dot(this.indicatorUp)) > 0.99) tangent.set(1, 0, 0);
    tangent.normalize();
    const bitangent = new THREE.Vector3().crossVectors(surfaceNormal, tangent).normalize();
    const delta = second.clone().sub(first);
    const width = Math.max(this.minDimension, Math.abs(delta.dot(tangent)));
    const depth = Math.max(this.minDimension, Math.abs(delta.dot(bitangent)));
    const center = first.clone()
      .addScaledVector(tangent, delta.dot(tangent) * 0.5)
      .addScaledVector(bitangent, delta.dot(bitangent) * 0.5)
      .addScaledVector(surfaceNormal, this.defaultHeight * 0.5);
    return {
      min: first.clone().addScaledVector(surfaceNormal, 0.001),
      max: center.clone().addScaledVector(surfaceNormal, this.defaultHeight * 0.5),
      center,
      size: new THREE.Vector3(width, this.defaultHeight, depth),
      rotation,
    };
  }

  private snapPoint(point: THREE.Vector3): THREE.Vector3 {
    return new THREE.Vector3(
      Math.round(point.x / this.gridSnap) * this.gridSnap,
      point.y,
      Math.round(point.z / this.gridSnap) * this.gridSnap,
    );
  }
}

function toThreeVector(vector: { x: number; y: number; z: number }): THREE.Vector3 {
  return new THREE.Vector3(vector.x, vector.y, vector.z);
}

function disposeMaterialAndGeometry(object: THREE.Object3D): void {
  object.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const material = mesh.material;
    if (Array.isArray(material)) material.forEach((entry) => entry.dispose());
    else if (material) material.dispose();
  });
}
