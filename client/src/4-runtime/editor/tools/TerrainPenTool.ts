import * as THREE from 'three';
import { gameBus, RoutedInputHandler } from '@engine/1-kernel/core/public-api';
import { getEntityManager } from '../../../0-foundation/foundation/Engine';
import { ViewportRaycastManager } from './ViewportRaycastManager';

export interface TerrainPenToolConfig {
  scene: THREE.Scene;
  camera: THREE.Camera;
  brushRadius?: number;
  brushStrength?: number;
  enabled?: boolean;
  canPaint?: () => boolean;
}

export class TerrainPenTool implements RoutedInputHandler {
  public brushRadius = 6.0;
  public brushStrength = 0.15;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private readonly raycastManager = new ViewportRaycastManager();
  private readonly canPaint: (() => boolean) | null;
  private readonly lifecycleDisposers: Array<() => void> = [];
  private brushIndicator: THREE.Line | null = null;
  private isDragging = false;
  private targetMesh: THREE.Mesh | null = null;
  private enabled = true;

  constructor(config: TerrainPenToolConfig) {
    this.scene = config.scene;
    this.camera = config.camera;
    this.brushRadius = config.brushRadius ?? 4.0;
    this.brushStrength = config.brushStrength ?? 0.05;
    this.enabled = config.enabled ?? true;
    this.canPaint = config.canPaint ?? null;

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
    if (!this.enabled || (this.canPaint !== null && !this.canPaint()) || event.button !== 0 || !this.camera) {
      return false;
    }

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

    const normal = this.getWorldNormal(hit);
    const isRaising = !event.shiftKey;
    this.updateIndicator(hit.point, normal, isRaising);
    this.applyBrushAt(hit.point, normal, isRaising);
    return true;
  }

  handlePointerMove(event: MouseEvent): boolean {
    if (!this.enabled || (this.canPaint !== null && !this.canPaint()) || !this.camera) {
      this.hideIndicator();
      this.isDragging = false;
      this.targetMesh = null;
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
    const isRaising = !event.shiftKey;
    this.updateIndicator(hit.point, normal, isRaising);

    if (this.isDragging) {
      this.targetMesh = hitMesh;
      this.applyBrushAt(hit.point, normal, isRaising);
    }

    return true;
  }

  handlePointerUp(event: MouseEvent): boolean {
    if (!this.enabled || (this.canPaint !== null && !this.canPaint()) || event.button !== 0 || !this.isDragging) {
      return false;
    }

    this.isDragging = false;
    this.targetMesh = null;
    return true;
  }

  private getEngineCanvas(): HTMLCanvasElement | null {
    return (this.scene.userData?.canvas as HTMLCanvasElement | undefined)
      ?? document.getElementById('canvas') as HTMLCanvasElement | null
      ?? document.querySelector('canvas[data-engine-canvas="true"]')
      ?? document.querySelector('canvas');
  }

  private getTerrainHit(event: MouseEvent): THREE.Intersection<THREE.Object3D> | null {
    const canvas = this.getEngineCanvas();
    if (!canvas || !(canvas instanceof HTMLCanvasElement)) {
      return null;
    }

    const mouse = this.createMouseVector(event, canvas);
    const intersects = this.raycastManager.raycastScene(mouse, this.camera, this.scene, {
      layerMask: ['world' as const],
      exclude: this.brushIndicator ? [this.brushIndicator] : undefined,
    });

    if (intersects.length > 0) {
      return intersects[0];
    }

    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const hitPoint = this.raycastManager.raycastPlane(mouse, this.camera, groundPlane);
    if (!hitPoint) {
      return null;
    }

    return {
      distance: this.camera.position.distanceTo(hitPoint),
      point: hitPoint,
      object: this.camera as unknown as THREE.Object3D,
      face: null,
      uv: null,
      instanceId: null,
      index: null,
      faceIndex: null,
      faceNormal: null,
      normal: new THREE.Vector3(0, 1, 0),
    } as unknown as THREE.Intersection<THREE.Object3D>;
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
    gameBus.emit('EDITOR_TERRAIN_MODIFIED', {
      center: { x: point.x, y: point.y, z: point.z },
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

    const heightData: number[] = [];
    for (let index = 0; index < position.count; index += 1) {
      heightData.push(position.getY(index));
    }

    renderComponent.data.geometry = {
      ...renderComponent.data.geometry,
      heightData,
    };
    if (typeof entity.touch === 'function') {
      entity.touch();
    }
  }
}
