import * as THREE from 'three';
import { EventBus, gameBus, type RoutedInputHandler } from '@engine/1-kernel/core/public-api';

export type GroundTextureKind = 'dirt' | 'grass' | 'brick' | 'concrete' | 'wood';

export interface GroundTextureConfig {
  surfaceId: string;
  selectedTexture: GroundTextureKind;
  brushRadius: number;
  strength: number;
  paintMode?: 'brushed' | 'material';
}

const TEXTURE_SIZE = 512;
const PAINT_INTERVAL_MS = 16;
const UPLOAD_INTERVAL_MS = 50;
const BRUSH_SPRITE_SIZE = 64;
const MAX_BRUSH_SPRITES = 16;
const MAX_STROKE_STEPS = 32;
const editorTexturePaintBus = new EventBus<{
  configChanged: GroundTextureConfig;
  strokeCompleted: { surfaceId: string; texture: GroundTextureKind; point: { x: number; y: number; z: number }; radius: number };
}>();
const TEXTURE_COLORS: Record<GroundTextureKind, { base: string; stroke: string }> = {
  dirt: { base: '#795233', stroke: '121,82,53' },
  grass: { base: '#6f8f3d', stroke: '111,143,61' },
  brick: { base: '#9b4f3d', stroke: '142,67,49' },
  concrete: { base: '#9a9ca0', stroke: '112,114,118' },
  wood: { base: '#8b633d', stroke: '108,72,39' },
};

const DEFAULT_CONFIG: GroundTextureConfig = {
  surfaceId: 'static_level_ground',
  selectedTexture: 'grass',
  brushRadius: 3,
  strength: 0.65,
  paintMode: 'brushed',
};

export function emitGroundTexturePaintConfig(config: GroundTextureConfig): void {
  editorTexturePaintBus.emit('configChanged', config);
}

/**
 * Ground texture painter. Uses a persistent canvas texture per mesh so dirt and
 * grass strokes survive editor/play round-trips as long as the same scene mesh
 * remains active. A later world serialization pass can replace this local map
 * with an authored asset reference without changing the input contract.
 */
export class TexturePaintTool implements RoutedInputHandler {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.Camera;
  private readonly canPaint: (() => boolean) | null;
  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly paintableMeshes: THREE.Mesh[] = [];
  private readonly canvases = new Map<THREE.Mesh, HTMLCanvasElement>();
  private readonly overlays = new Map<THREE.Mesh, THREE.Mesh>();
  private readonly indicatorNormal = new THREE.Vector3(0, 1, 0);
  private readonly indicatorUp = new THREE.Vector3(0, 1, 0);
  private readonly indicatorQuaternion = new THREE.Quaternion();
  private readonly dirtyOverlays = new Set<THREE.Mesh>();
  private readonly brushSprites = new Map<string, HTMLCanvasElement>();
  private readonly lastPaintUv = new THREE.Vector2(-1, -1);
  private readonly lastPaintPoint = new THREE.Vector3();
  private lastPaintMesh: THREE.Mesh | null = null;
  /**
   * Triangle index of the last stamped hit. Part of the stroke identity: two
   * faces of a box share the same 0..1 UV range, so a stroke must not continue
   * across a face boundary.
   */
  private lastPaintFace = -1;
  private lastPaintTexture: GroundTextureKind | null = null;
  private uploadFrame: number | null = null;
  private lastUploadAt = 0;
  private lastPaintAt = 0;
  private config: GroundTextureConfig = { ...DEFAULT_CONFIG };
  private indicator: THREE.LineLoop | null = null;
  private painting = false;
  private strokeEntityId: string | null = null;
  private readonly unsubscribeConfig: () => void;

  constructor(scene: THREE.Scene, camera: THREE.Camera, canPaint: (() => boolean) | null = null) {
    this.scene = scene;
    this.camera = camera;
    this.canPaint = canPaint;
    this.refreshPaintableMeshes();
    this.unsubscribeConfig = editorTexturePaintBus.on('configChanged', (payload) => {
      this.config = {
        ...this.config,
        ...payload,
        brushRadius: Math.max(0.25, payload.brushRadius ?? this.config.brushRadius),
        strength: Math.max(0.05, Math.min(1, payload.strength ?? this.config.strength)),
      };
    });
  }

  getConfig(): Readonly<GroundTextureConfig> {
    return { ...this.config };
  }

  handlePointerDown(event: MouseEvent): boolean {
    if (this.canPaint && !this.canPaint()) return false;
    if (this.config.selectedTexture === null || event.button !== 0) return false;
    const hit = this.pickGround(event, true);
    if (!hit) return false;
    this.painting = true;
    this.lastPaintUv.set(-1, -1);
    this.lastPaintMesh = null;
    this.lastPaintFace = -1;
    this.lastPaintTexture = null;
    this.strokeEntityId = null;
    this.ensureIndicator();
    if (this.config.paintMode === 'material') {
      this.applyPaletteMaterial(hit.mesh);
      this.lastPaintTexture = this.config.selectedTexture;
      this.lastPaintPoint.copy(hit.point);
      this.strokeEntityId = typeof hit.mesh.userData.entityId === 'string' ? hit.mesh.userData.entityId : null;
    } else {
      this.paintAt(hit.mesh, hit.point, hit.uv, hit.normal, hit.faceIndex);
    }
    return true;
  }

  handlePointerMove(event: MouseEvent): boolean {
    if (this.canPaint && !this.canPaint()) {
      this.painting = false;
      const activeIndicator = this.indicator;
      if (activeIndicator) {
        activeIndicator.visible = false;
      }
      return false;
    }
    let hit = this.pickGround(event);
    if (!hit) {
      // Level/world replacement can introduce a new ground mesh after the
      // constructor cache was built. Rediscover on hover so the circle is
      // immediately available on the restored checkerboard surface.
      this.refreshPaintableMeshes();
      hit = this.pickGround(event);
    }
    if (!hit) {
      const activeIndicator = this.indicator;
      if (activeIndicator && !this.painting) activeIndicator.visible = false;
      return this.painting;
    }
    if (!this.painting) {
      this.ensureIndicator();
      this.updateIndicator(hit.point, hit.normal);
      return true;
    }
    if (this.config.paintMode === 'material') {
      if (hit.mesh.userData.entityId !== this.strokeEntityId) {
        this.applyPaletteMaterial(hit.mesh);
        this.strokeEntityId = typeof hit.mesh.userData.entityId === 'string' ? hit.mesh.userData.entityId : null;
        this.lastPaintPoint.copy(hit.point);
      }
    } else {
      this.paintAt(hit.mesh, hit.point, hit.uv, hit.normal, hit.faceIndex);
    }
    return true;
  }

  handlePointerUp(_event: MouseEvent): boolean {
    if (!this.painting) return false;
    this.painting = false;
    const activeIndicator = this.indicator;
    if (activeIndicator) {
      activeIndicator.visible = false;
    }
    this.flushTextureUploads();
    if (this.lastPaintTexture) {
      const point = this.lastPaintPoint;
      editorTexturePaintBus.emit('strokeCompleted', {
        surfaceId: this.config.surfaceId,
        texture: this.lastPaintTexture,
        point: { x: point.x, y: point.y, z: point.z },
        radius: this.config.brushRadius,
      });
    }
    return true;
  }

  handleDoubleClick(_event: MouseEvent): boolean { return false; }
  handleWheel(_event: WheelEvent): boolean { return false; }

  clear(surfaceId: string): void {
    if (surfaceId !== this.config.surfaceId) return;
    for (const canvas of this.canvases.values()) this.clearCanvas(canvas);
  }

  dispose(): void {
    this.unsubscribeConfig();
    if (this.uploadFrame !== null) {
      window.cancelAnimationFrame(this.uploadFrame);
      this.uploadFrame = null;
    }
    this.dirtyOverlays.clear();
    this.brushSprites.clear();
    for (const overlay of this.overlays.values()) {
      const material = overlay.material;
      if (material instanceof THREE.MeshBasicMaterial) {
        const map = material.map;
        if (map) map.dispose();
        material.dispose();
      }
      overlay.removeFromParent();
    }
    this.overlays.clear();
    this.canvases.clear();
    this.paintableMeshes.length = 0;
    this.lastPaintMesh = null;
    this.strokeEntityId = null;
    if (this.indicator) {
      this.scene.remove(this.indicator);
      this.indicator.geometry.dispose();
      (this.indicator.material as THREE.Material).dispose();
      this.indicator = null;
    }
  }

  private pickGround(event: MouseEvent, refreshIfMiss = false): { mesh: THREE.Mesh; point: THREE.Vector3; uv: THREE.Vector2; normal: THREE.Vector3; faceIndex: number } | null {
    const canvas = document.querySelector('canvas[data-engine-canvas="true"]') as HTMLCanvasElement | null;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    this.pointer.set(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(this.pointer, this.camera);
    if (this.paintableMeshes.length === 0) this.refreshPaintableMeshes();
    let hit = this.raycaster.intersectObjects(this.paintableMeshes, false)[0] ?? null;
    if (!hit && refreshIfMiss) {
      this.refreshPaintableMeshes();
      hit = this.raycaster.intersectObjects(this.paintableMeshes, false)[0] ?? null;
    }
    if (!hit || !hit.uv || !(hit.object instanceof THREE.Mesh)) return null;
    const normal = hit.face?.normal.clone().transformDirection(hit.object.matrixWorld).normalize()
      ?? new THREE.Vector3(0, 1, 0);
    return { mesh: hit.object, point: hit.point, uv: hit.uv, normal, faceIndex: hit.faceIndex ?? 0 };
  }

  private refreshPaintableMeshes(): void {
    this.paintableMeshes.length = 0;
    this.scene.traverseVisible((object) => {
      if (!(object instanceof THREE.Mesh) || object.userData.isTexturePaintOverlay === true) return;
      const entityType = typeof object.userData.entityType === 'string'
        ? object.userData.entityType.toLowerCase()
        : '';
      const objectName = object.name.toLowerCase();
      const isWhitebox = object.userData.isWhitebox === true
        || object.userData.paintable === true
        || entityType === 'whitebox';
      if (
        object.name === this.config.surfaceId
        || object.userData.isStaticLevelGround === true
        || entityType === 'worldground'
        || entityType === 'editorobject_floor'
        || isWhitebox
        || (object.geometry instanceof THREE.PlaneGeometry
          && (objectName.includes('ground') || objectName.includes('checkerboard')))
      ) {
        this.paintableMeshes.push(object);
      }
    });
  }

  private paintAt(
    mesh: THREE.Mesh,
    worldPoint: THREE.Vector3,
    uv: THREE.Vector2,
    normal: THREE.Vector3,
    faceIndex: number,
  ): void {
    const now = performance.now();
    if (now - this.lastPaintAt < PAINT_INTERVAL_MS) return;
    this.lastPaintAt = now;
    const canvas = this.ensureCanvas(mesh);
    const context = canvas.getContext('2d');
    if (!context) return;
    // A box geometry maps the SAME 0..1 UV range onto each of its 6 faces, and
    // this tool keeps ONE canvas per mesh, so a stroke on one face is visible on
    // all of them. Worse, the UVs of two different faces are unrelated, so
    // continuing the previous stroke across a face boundary lerps between two
    // unrelated texture regions and stamps a whole line of blobs. Break the
    // stroke whenever the ray lands on a different face so each face starts a
    // fresh stroke from its own single hit point.
    const faceChanged = this.lastPaintMesh !== mesh || this.lastPaintFace !== faceIndex;
    const pointX = THREE.MathUtils.clamp(uv.x, 0, 1) * canvas.width;
    // CanvasTexture uploads with flipY=true, so UV V=0 addresses the image bottom.
    const pointY = (1 - THREE.MathUtils.clamp(uv.y, 0, 1)) * canvas.height;
    mesh.geometry.computeBoundingSphere();
    const groundRadius = mesh.geometry.boundingSphere?.radius ?? 80;
    const radius = Math.max(2, Math.min(
      canvas.width * 0.08,
      (this.config.brushRadius / Math.max(groundRadius, 1)) * canvas.width,
    ));
    const sprite = this.getBrushSprite(radius);
    const hasPrevious = !faceChanged
      && this.lastPaintUv.x >= 0 && this.lastPaintUv.x <= 1
      && this.lastPaintUv.y >= 0 && this.lastPaintUv.y <= 1;
    if (hasPrevious) {
      const previousX = this.lastPaintUv.x * canvas.width;
      const previousY = this.lastPaintUv.y * canvas.height;
      const distance = Math.hypot(pointX - previousX, pointY - previousY);
      const steps = Math.min(
        MAX_STROKE_STEPS,
        Math.max(1, Math.ceil(distance / Math.max(radius * 0.35, 1))),
      );
      for (let step = 1; step <= steps; step += 1) {
        const t = step / steps;
        context.drawImage(
          sprite,
          THREE.MathUtils.lerp(previousX, pointX, t) - radius,
          THREE.MathUtils.lerp(previousY, pointY, t) - radius,
          radius * 2,
          radius * 2,
        );
      }
    } else {
      context.drawImage(sprite, pointX - radius, pointY - radius, radius * 2, radius * 2);
    }
    this.lastPaintUv.set(uv.x, uv.y);
    this.lastPaintPoint.copy(worldPoint);
    this.lastPaintMesh = mesh;
    this.lastPaintFace = faceIndex;
    this.lastPaintTexture = this.config.selectedTexture;
    this.strokeEntityId = typeof mesh.userData.entityId === 'string' ? mesh.userData.entityId : null;
    this.scheduleTextureUpload(mesh, canvas);
    this.updateIndicator(worldPoint, normal);
  }

  private getBrushSprite(radius: number): HTMLCanvasElement {
    const size = Math.max(4, Math.min(BRUSH_SPRITE_SIZE, Math.ceil(radius * 2)));
    const strength = Math.round(this.config.strength * 20);
    const key = `${this.config.selectedTexture}:${size}:${strength}`;
    const existing = this.brushSprites.get(key);
    if (existing) return existing;
    if (this.brushSprites.size >= MAX_BRUSH_SPRITES) {
      const oldestKey = this.brushSprites.keys().next().value as string | undefined;
      if (oldestKey) this.brushSprites.delete(oldestKey);
    }
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    if (context) {
      const color = TEXTURE_COLORS[this.config.selectedTexture].stroke;
      const gradient = context.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
      gradient.addColorStop(0, `rgba(${color},${this.config.strength})`);
      gradient.addColorStop(0.65, `rgba(${color},${this.config.strength * 0.65})`);
      gradient.addColorStop(1, `rgba(${color},0)`);
      context.fillStyle = gradient;
      context.fillRect(0, 0, size, size);
    }
    this.brushSprites.set(key, canvas);
    return canvas;
  }

  private applyPaletteMaterial(mesh: THREE.Mesh): void {
    const palette = TEXTURE_COLORS[this.config.selectedTexture];
    const material = mesh.material;
    if (Array.isArray(material)) return;
    if (material instanceof THREE.MeshStandardMaterial) {
      material.color.set(palette.base);
      material.map?.dispose();
      material.map = null;
      material.roughness = this.config.selectedTexture === 'concrete' ? 0.9 : 0.75;
      material.metalness = 0;
      material.needsUpdate = true;
      mesh.userData.whiteboxTexture = this.config.selectedTexture;
    } else {
      const coloredMaterial = material as THREE.Material & { color?: THREE.Color };
      coloredMaterial.color?.set(palette.base);
      coloredMaterial.needsUpdate = true;
      mesh.userData.whiteboxTexture = this.config.selectedTexture;
    }
    const entityId = typeof mesh.userData.entityId === 'string' ? mesh.userData.entityId : null;
    if (!entityId) return;
    gameBus.emit('EDITOR_UPDATE_COMPONENT', {
      entityId,
      componentName: 'render',
      path: ['textureMode'],
      value: 'painter',
      source: 'editor_inspector',
      timestamp: Date.now(),
    });
    gameBus.emit('EDITOR_UPDATE_COMPONENT', {
      entityId,
      componentName: 'render',
      path: ['color'],
      value: new THREE.Color(palette.base).getHex(),
      source: 'editor_inspector',
      timestamp: Date.now(),
    });
  }

  private ensureCanvas(mesh: THREE.Mesh): HTMLCanvasElement {
    const existing = this.canvases.get(mesh);
    if (existing) return existing;
    const canvas = document.createElement('canvas');
    canvas.width = TEXTURE_SIZE;
    canvas.height = TEXTURE_SIZE;
    const context = canvas.getContext('2d');
    if (context) {
      const isPaintableWhitebox = mesh.userData.isWhitebox === true || mesh.userData.paintable === true;
      if (isPaintableWhitebox) {
        context.fillStyle = TEXTURE_COLORS[this.config.selectedTexture].base;
        context.fillRect(0, 0, canvas.width, canvas.height);
      } else {
        context.clearRect(0, 0, canvas.width, canvas.height);
      }
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    const material = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      side: THREE.DoubleSide,
    });
    const overlay = new THREE.Mesh(mesh.geometry, material);
    overlay.name = `${mesh.name}_texture_paint_overlay`;
    overlay.userData.isTexturePaintOverlay = true;
    overlay.position.z = 0.01;
    overlay.renderOrder = mesh.renderOrder + 1;
    overlay.raycast = () => undefined;
    mesh.add(overlay);
    this.canvases.set(mesh, canvas);
    this.overlays.set(mesh, overlay);
    return canvas;
  }

  private commitTexture(mesh: THREE.Mesh, canvas: HTMLCanvasElement): void {
    const overlay = this.overlays.get(mesh);
    const material = overlay?.material;
    if (material instanceof THREE.MeshBasicMaterial) {
      const map = material.map;
      if (map) map.needsUpdate = true;
    }
    mesh.userData.texturePaintCanvas = canvas;
  }

  private scheduleTextureUpload(mesh: THREE.Mesh, canvas: HTMLCanvasElement): void {
    this.dirtyOverlays.add(mesh);
    mesh.userData.texturePaintCanvas = canvas;
    const elapsed = performance.now() - this.lastUploadAt;
    if (elapsed < UPLOAD_INTERVAL_MS) {
      if (this.uploadFrame === null) {
        this.uploadFrame = window.requestAnimationFrame(() => {
          this.uploadFrame = null;
          this.flushTextureUploads();
        });
      }
      return;
    }
    this.flushTextureUploads();
  }

  private flushTextureUploads(): void {
    for (const mesh of this.dirtyOverlays) {
      const canvas = this.canvases.get(mesh);
      if (canvas) this.commitTexture(mesh, canvas);
    }
    this.dirtyOverlays.clear();
    this.lastUploadAt = performance.now();
  }

  private clearCanvas(canvas: HTMLCanvasElement): void {
    const context = canvas.getContext('2d');
    if (!context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    const texture = context.canvas;
    for (const mesh of this.canvases.keys()) {
      if (mesh.userData.texturePaintCanvas === texture) this.commitTexture(mesh, texture);
    }
  }

  private ensureIndicator(): void {
    if (this.indicator) return;
    const positions = new Float32Array(65 * 3);
    for (let index = 0; index <= 64; index += 1) {
      const angle = (index / 64) * Math.PI * 2;
      positions[index * 3] = Math.cos(angle);
      positions[index * 3 + 1] = 0;
      positions[index * 3 + 2] = Math.sin(angle);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.indicator = new THREE.LineLoop(geometry, new THREE.LineBasicMaterial({
      color: 0xb7f35a,
      transparent: true,
      opacity: 0.95,
      depthTest: false,
      depthWrite: false,
    }));
    this.indicator.scale.setScalar(this.config.brushRadius);
    this.indicator.renderOrder = 1002;
    this.scene.add(this.indicator);
  }

  private updateIndicator(point: THREE.Vector3, normal: THREE.Vector3): void {
    if (!this.indicator) return;
    this.indicatorNormal.copy(normal).normalize();
    if (this.indicatorNormal.lengthSq() < 0.5) this.indicatorNormal.set(0, 1, 0);
    this.indicatorQuaternion.setFromUnitVectors(this.indicatorUp, this.indicatorNormal);
    this.indicator.quaternion.copy(this.indicatorQuaternion);
    this.indicator.position.copy(point).addScaledVector(this.indicatorNormal, 0.025);
    this.indicator.scale.setScalar(this.config.brushRadius);
    this.indicator.visible = true;
  }
}
