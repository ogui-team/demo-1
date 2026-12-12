import * as THREE from 'three';
import { gameBus, RoutedInputHandler } from '@engine/1-kernel/core/public-api';
import { TerrainHeightProvider } from '@engine/0-foundation/foundation/TerrainHeightProvider';
import { getEntityManager } from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import { renderPointToWorldSpace, ViewportRaycastManager } from './ViewportRaycastManager';

export interface TerrainStrokeInfo {
  mesh: THREE.Mesh;
  beforeY: number[];
  afterY: number[];
}

export interface TerrainPenToolConfig {
  scene: THREE.Scene;
  camera: THREE.Camera;
  brushRadius?: number;
  brushStrength?: number;
  enabled?: boolean;
  canPaint?: () => boolean;
  /** Fired once per stroke (pointer-up); bootstrap records a TerrainStrokeCommand. */
  onStrokeCompleted?: (stroke: TerrainStrokeInfo) => void;
}

export class TerrainPenTool implements RoutedInputHandler {
  public brushRadius = 6.0;
  public brushStrength = 0.15;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private readonly raycastManager = new ViewportRaycastManager();
  private readonly canPaint: (() => boolean) | null;
  private readonly onStrokeCompleted: ((stroke: TerrainStrokeInfo) => void) | null;
  private strokeStartHeights: number[] | null = null;
  private strokeMesh: THREE.Mesh | null = null;
  private readonly lifecycleDisposers: Array<() => void> = [];
  private brushIndicator: THREE.Line | null = null;
  private isDragging = false;
  private targetMesh: THREE.Mesh | null = null;
  private activeBrushRaises = true;
  private enabled = true;

  constructor(config: TerrainPenToolConfig) {
    this.scene = config.scene;
    this.camera = config.camera;
    this.brushRadius = config.brushRadius ?? 4.0;
    this.brushStrength = config.brushStrength ?? 0.05;
    this.enabled = config.enabled ?? true;
    this.canPaint = config.canPaint ?? null;
    this.onStrokeCompleted = config.onStrokeCompleted ?? null;

    this.lifecycleDisposers.push(
      gameBus.on('EDITOR_TOOL_CHANGED', ({ tool }) => {
        if (tool === 'TERRAIN') {
          this.activate(this.scene);
        } else {
          this.deactivate(this.scene);
        }
      }),
      gameBus.on('EDITOR_TOOL_STATE_CHANGED', ({ activeTool, isPainting }) => {
        if (activeTool !== 'TERRAIN') return;
        if (!isPainting) {
          this.updateIndicatorColor(true);
        }
      }),
    );

    if (this.canPaint?.()) {
      this.activate(this.scene);
    }
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.deactivate(this.scene);
    }
  }

  public activate(scene: THREE.Scene): void {
    if (this.brushIndicator) return;

    const segments = 32;
    const positions = new Float32Array((segments + 1) * 3);
    for (let index = 0; index <= segments; index += 1) {
      const theta = (index / segments) * Math.PI * 2;
      positions[index * 3 + 0] = Math.cos(theta) * this.brushRadius;
      positions[index * 3 + 1] = 0;
      positions[index * 3 + 2] = Math.sin(theta) * this.brushRadius;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    const material = new THREE.LineBasicMaterial({
      color: 0x00ff00,
      transparent: true,
      opacity: 0.75,
      depthWrite: false,
    });

    this.brushIndicator = new THREE.LineLoop(geometry, material);
    this.brushIndicator.name = 'TerrainBrushIndicator';
    this.brushIndicator.visible = false;
    this.brushIndicator.matrixAutoUpdate = false;
    this.brushIndicator.renderOrder = 999;
    scene.add(this.brushIndicator);
  }

  public deactivate(scene: THREE.Scene): void {
    if (!this.brushIndicator) return;

    scene.remove(this.brushIndicator);
    this.brushIndicator.geometry.dispose();
    (this.brushIndicator.material as THREE.Material).dispose();
    this.brushIndicator = null;
  }

  public updateIndicator(hitPoint: THREE.Vector3, normal: THREE.Vector3, isRaising = true): void {
    if (!this.brushIndicator) return;

    this.brushIndicator.visible = true;
    this.updateIndicatorColor(isRaising);

    const bias = 0.05;
    this.brushIndicator.position.copy(hitPoint).addScaledVector(normal, bias);

    const up = new THREE.Vector3(0, 1, 0);
    this.brushIndicator.quaternion.setFromUnitVectors(up, normal.clone().normalize());
    this.brushIndicator.updateMatrix();
  }

  public hideIndicator(): void {
    if (this.brushIndicator) {
      this.brushIndicator.visible = false;
    }
  }

  private updateIndicatorColor(isRaising: boolean): void {
    if (!this.brushIndicator) return;
    const material = this.brushIndicator.material as THREE.LineBasicMaterial;
    material.color.setHex(isRaising ? 0x00ff00 : 0xff0000);
  }

  handlePointerDown(event: MouseEvent): boolean {
    if (!this.enabled || (this.canPaint !== null && !this.canPaint()) || (event.button !== 0 && event.button !== 2) || !this.camera) {
      return false;
    }
    event.preventDefault();

    const hit = this.getTerrainHit(event);
    if (!hit) {
      this.hideIndicator();
      return false;
    }

    const hitMesh = this.findTerrainMesh(hit.object);
    if (!hitMesh) {
      this.hideIndicator();
      return false;
    }

    this.targetMesh = hitMesh;
    this.isDragging = true;
    // Stroke transaction opens BEFORE the first dab (E4): undo restores this.
    this.strokeMesh = hitMesh;
    this.strokeStartHeights = this.snapshotHeights(hitMesh);

    const normal = this.getWorldNormal(hit);
    const isRaising = event.button === 0 && !event.shiftKey;
    this.activeBrushRaises = isRaising;
    this.updateIndicator(hit.point, normal, isRaising);
    this.applyBrushAt(hit.point, normal, isRaising);
    return true;
  }

  handlePointerMove(event: MouseEvent): boolean {
    if (!this.enabled || (this.canPaint !== null && !this.canPaint()) || !this.camera) {
      this.hideIndicator();
      this.isDragging = false;
      this.targetMesh = null;
      this.finishStroke();
      return false;
    }

    const hit = this.getTerrainHit(event);
    if (!hit) {
      if (!this.isDragging) {
        this.hideIndicator();
      }
      return this.isDragging;
    }

    const hitMesh = this.findTerrainMesh(hit.object);
    if (!hitMesh) {
      if (!this.isDragging) {
        this.hideIndicator();
      }
      return this.isDragging;
    }

    const normal = this.getWorldNormal(hit);
    const isRaising = this.isDragging ? this.activeBrushRaises : event.button === 0 && !event.shiftKey;
    this.updateIndicator(hit.point, normal, isRaising);

    if (this.isDragging) {
      this.targetMesh = hitMesh;
      this.applyBrushAt(hit.point, normal, this.activeBrushRaises);
    }

    return true;
  }

  handlePointerUp(event: MouseEvent): boolean {
    if (!this.enabled || (this.canPaint !== null && !this.canPaint()) || (event.button !== 0 && event.button !== 2) || !this.isDragging) {
      return false;
    }

    this.isDragging = false;
    this.targetMesh = null;
    this.activeBrushRaises = true;
    this.finishStroke();
    return true;
  }

  /**
   * Local axis that carries WORLD up for this mesh. Editor/arena terrain is
   * a PlaneGeometry in XY with mesh.rotation.x=-PI/2 and heights displaced
   * into local Z — reading local Y as "height" (the old code) persisted the
   * plane's layout axis, so every sculpt was rebuilt flat. Unrotated planes
   * (whitebox floors authored flat in XZ with baked geometry) report 'y'.
   */
  private getHeightAxis(mesh: THREE.Mesh): 'x' | 'y' | 'z' {
    mesh.updateWorldMatrix(true, false);
    const localUp = new THREE.Vector3(0, 1, 0)
      .transformDirection(new THREE.Matrix4().copy(mesh.matrixWorld).invert());
    const ax = Math.abs(localUp.x);
    const ay = Math.abs(localUp.y);
    const az = Math.abs(localUp.z);
    if (az >= ax && az >= ay) return 'z';
    if (ax >= ay) return 'x';
    return 'y';
  }

  private readHeight(position: THREE.BufferAttribute, index: number, axis: 'x' | 'y' | 'z'): number {
    return axis === 'z' ? position.getZ(index) : axis === 'x' ? position.getX(index) : position.getY(index);
  }

  private writeHeight(position: THREE.BufferAttribute, index: number, axis: 'x' | 'y' | 'z', value: number): void {
    if (axis === 'z') position.setZ(index, value);
    else if (axis === 'x') position.setX(index, value);
    else position.setY(index, value);
  }

  private snapshotHeights(mesh: THREE.Mesh): number[] {
    const position = (mesh.geometry as THREE.BufferGeometry)?.attributes?.position as THREE.BufferAttribute | undefined;
    if (!position || position.itemSize !== 3) return [];
    const axis = this.getHeightAxis(mesh);
    const heights: number[] = [];
    for (let index = 0; index < position.count; index += 1) heights.push(this.readHeight(position, index, axis));
    return heights;
  }

  /**
   * Write a heightfield back (undo/redo entry point): vertices, normals,
   * BOUNDS (raycast + frustum must see the new shape), persisted heightData,
   * and the shared height provider so placement and play agree immediately.
   */
  public applyHeightData(mesh: THREE.Mesh, heights: readonly number[]): void {
    const geometry = mesh.geometry as THREE.BufferGeometry;
    const position = geometry?.attributes?.position as THREE.BufferAttribute | undefined;
    if (!geometry || !position || position.itemSize !== 3) return;
    const axis = this.getHeightAxis(mesh);
    const count = Math.min(position.count, heights.length);
    for (let index = 0; index < count; index += 1) {
      this.writeHeight(position, index, axis, heights[index]);
    }
    position.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    const normalAttribute = geometry.attributes.normal as THREE.BufferAttribute | undefined;
    if (normalAttribute) normalAttribute.needsUpdate = true;
    this.persistHeightData(mesh);
    try {
      TerrainHeightProvider.setActiveMesh(mesh);
    } catch {
      // Rebake is a cache sync, never a stroke failure.
    }
  }

  private finishStroke(): void {
    const mesh = this.strokeMesh;
    const beforeY = this.strokeStartHeights;
    this.strokeMesh = null;
    this.strokeStartHeights = null;
    if (!mesh || !beforeY || beforeY.length === 0) return;
    const geometry = mesh.geometry as THREE.BufferGeometry;
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    const afterY = this.snapshotHeights(mesh);
    if (afterY.length === beforeY.length && afterY.every((value, index) => Math.abs(value - beforeY[index]) <= 1e-6)) {
      return;
    }
    // Commit FIRST: the provider rebake below must never be able to abort
    // the undo record for a stroke that already happened.
    this.onStrokeCompleted?.({ mesh, beforeY, afterY });
    try {
      TerrainHeightProvider.setActiveMesh(mesh);
    } catch {
      // Cache sync failure leaves the previous grid; stroke stands.
    }
  }

  private getTerrainHit(event: MouseEvent): THREE.Intersection<THREE.Object3D> | null {
    const canvas = (this.scene.userData?.canvas as HTMLCanvasElement | undefined)
      ?? document.querySelector('canvas[data-engine-canvas="true"]');
    if (!canvas || !(canvas instanceof HTMLCanvasElement)) {
      return null;
    }

    const mouse = this.createMouseVector(event, canvas);
    const intersects = this.raycastManager.raycastScene(mouse, this.camera, this.scene, {
      layerMask: ['world' as const],
      exclude: this.brushIndicator ? [this.brushIndicator] : undefined,
    });

    return intersects.length > 0 ? intersects[0] : null;
  }

  private createMouseVector(event: MouseEvent, canvas: HTMLCanvasElement): THREE.Vector2 {
    const rect = canvas.getBoundingClientRect();
    return new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
  }

  private getWorldNormal(hit: THREE.Intersection<THREE.Object3D>): THREE.Vector3 {
    const faceNormal = hit.face ? hit.face.normal.clone() : new THREE.Vector3(0, 1, 0);
    return faceNormal.transformDirection(hit.object.matrixWorld).normalize();
  }

  private findTerrainMesh(object: THREE.Object3D): THREE.Mesh | null {
    let current: THREE.Object3D | null = object;
    while (current) {
      if (current instanceof THREE.Mesh) {
        return current;
      }
      current = current.parent;
    }
    return null;
  }

  private applyBrushAt(point: THREE.Vector3, normal: THREE.Vector3, isRaising: boolean): void {
    if (!this.targetMesh) {
      return;
    }

    const geometry = this.targetMesh.geometry;
    if (!(geometry instanceof THREE.BufferGeometry)) {
      return;
    }

    const position = geometry.attributes.position;
    if (!position || position.itemSize !== 3) {
      return;
    }

    const vertex = new THREE.Vector3();
    const localBrushPoint = this.targetMesh.worldToLocal(point.clone());
    const localNormal = normal.clone();
    localNormal.transformDirection(new THREE.Matrix4().copy(this.targetMesh.matrixWorld).invert());
    localNormal.normalize();

    for (let index = 0; index < position.count; index += 1) {
      vertex.fromBufferAttribute(position, index);
      const distance = vertex.distanceTo(localBrushPoint);
      if (distance > this.brushRadius) {
        continue;
      }

      const falloff = 1 - (distance / this.brushRadius);
      const delta = this.brushStrength * falloff * (isRaising ? 1 : -1);
      vertex.addScaledVector(localNormal, delta);
      position.setXYZ(index, vertex.x, vertex.y, vertex.z);
    }

    position.needsUpdate = true;
    geometry.computeVertexNormals();
    const normalAttribute = geometry.attributes.normal;
    if (normalAttribute) {
      normalAttribute.needsUpdate = true;
    }

    this.persistHeightData(this.targetMesh);
    // Consumers compare against WORLD entity positions; the hit point is
    // render space (level group carries -origin). Convert at the source.
    const worldPoint = renderPointToWorldSpace(this.scene, this.targetMesh, point);
    gameBus.emit('EDITOR_TERRAIN_MODIFIED', {
      center: { x: worldPoint.x, y: worldPoint.y, z: worldPoint.z },
      radius: this.brushRadius,
      source: 'terrain_pen',
      timestamp: Date.now(),
    });
  }

  private getEntityIdFromMesh(object: THREE.Object3D): string | null {
    let current: THREE.Object3D | null = object;
    while (current) {
      if (current.userData?.entityId) {
        return current.userData.entityId;
      }
      current = current.parent;
    }
    return null;
  }

  private persistHeightData(mesh: THREE.Mesh): void {
    if (!mesh) {
      return;
    }

    const entityId = this.getEntityIdFromMesh(mesh);
    if (!entityId) {
      return;
    }

    const entityManager = getEntityManager();
    if (!entityManager) {
      return;
    }

    const entity = entityManager.getEntity?.(entityId);
    if (!entity || !entity.hasComponent('render')) {
      return;
    }

    const renderComponent = entity.getComponent('render');
    if (!renderComponent || !renderComponent.data) {
      return;
    }

    const geometry = mesh.geometry as THREE.BufferGeometry;
    const position = geometry.attributes.position as THREE.BufferAttribute | undefined;
    if (!position || position.itemSize !== 3) {
      return;
    }

    const axis = this.getHeightAxis(mesh);
    const heightData: number[] = [];
    for (let index = 0; index < position.count; index += 1) {
      heightData.push(this.readHeight(position, index, axis));
    }

    renderComponent.data.geometry = {
      ...renderComponent.data.geometry,
      heightData,
      heightAxis: axis,
    };
    if (typeof entity.touch === 'function') {
      entity.touch();
    }
  }
}
