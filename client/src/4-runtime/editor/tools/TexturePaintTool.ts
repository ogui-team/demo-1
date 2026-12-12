import * as THREE from 'three';
// The EventBus CLASS comes from the module that DEFINES it, and `gameBus` from
// the core module that OWNS the singleton.
//
// The barrel rule is "all exports from the core domain MUST go through
// `core/public-api`" — that is a rule about the CORE DOMAIN'S OWN modules, not
// about every consumer. A consumer that needs a RUNTIME VALUE out of the
// barrel has to be reachable without the barrel, and this one was not:
// `core/public-api` re-exports `gameBus` from `./EventBus`, whose module scope
// does `new EventBus()` — and the barrel's own earlier exports transitively
// reach this file. So the barrel was mid-evaluation when this line ran, line 67
// had not been evaluated yet, and `EventBus` was still in its temporal dead
// zone: "EventBus is not a constructor".
//
// The two imports are split on purpose, not tidiness:
//   - the CLASS is taken from `0-foundation/foundation/EventBus`, which is where
//     it is defined, has no imports of its own, and cannot be part of a cycle;
//   - the SINGLETON is taken from `1-kernel/core/EventBus`, which is the
//     module that owns it — and which tests MOCK, so a test that replaces the
//     bus still replaces the bus this file talks to.
import { EventBus } from '@engine/0-foundation/foundation/EventBus';
import { gameBus } from '@engine/1-kernel/core/EventBus';
import { type RoutedInputHandler } from '@engine/1-kernel/core/public-api';
import { getEntityManager } from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import { editorWarn } from '../EditorLogger';
import type { PixelSnapshot } from '../commands/EditorEntityTransactions';

export interface TextureStrokeInfo {
  mesh: THREE.Mesh;
  before: PixelSnapshot;
  after: PixelSnapshot;
}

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
 * Ground texture painter. Uses a persistent canvas texture per mesh while the
 * tool instance lives, so strokes survive tool switches within a session as
 * long as the same scene mesh remains active.
 *
 * SCOPE: brushed paint persists as a PNG data URL on the entity's render
 * component (`texturePaintDataUrl`, written in `commitTexture`, restored in
 * `ensureCanvas`), so it round-trips through SaveLoad like terrain
 * `heightData`. It does not survive unless the mesh resolves to an entity
 * with a render component — static level geometry rebuilt from code on
 * load has nowhere to store it, same limit as TerrainPenTool.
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
  /**
   * Canvas-space position of the last stamped blob. The single source for the
   * interpolation legs — written once, flipped, at draw time.
   */
  private lastPaintCanvasX = -1;
  private lastPaintCanvasY = -1;
  private readonly lastPaintPoint = new THREE.Vector3();
  private lastPaintMesh: THREE.Mesh | null = null;
  /**
   * Triangle index of the last stamped hit. Part of the stroke identity: two
   * faces of a box share the same 0..1 UV range, so a stroke must not continue
   * across a face boundary.
   */
  private lastPaintFace = -1;
  private lastPaintTexture: GroundTextureKind | null = null;
  private lastPaintSurfaceId: string | null = null;
  private overlaysVisible = true;
  private uploadFrame: number | null = null;
  private lastUploadAt = 0;
  private lastPaintAt = 0;
  private config: GroundTextureConfig = { ...DEFAULT_CONFIG };
  private indicator: THREE.LineLoop | null = null;
  private painting = false;
  private strokeEntityId: string | null = null;
  private readonly strokeBefore = new Map<THREE.Mesh, PixelSnapshot>();
  private onStrokeCompleted: ((stroke: TextureStrokeInfo) => void) | null = null;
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

  setOnStrokeCompleted(callback: ((stroke: TextureStrokeInfo) => void) | null): void {
    this.onStrokeCompleted = callback;
  }

  /** Undo/redo entry point: restore canvas pixels and re-upload the overlay. */
  public applyTextureSnapshot(mesh: THREE.Mesh, snapshot: PixelSnapshot): void {
    const canvas = this.canvases.get(mesh) ?? this.ensureCanvas(mesh);
    const context = canvas.getContext('2d');
    if (!context) return;
    const imageData = new ImageData(new Uint8ClampedArray(snapshot.data), snapshot.width, snapshot.height);
    context.putImageData(imageData, 0, 0);
    this.commitTexture(mesh, canvas);
  }

  private snapshotCanvas(canvas: HTMLCanvasElement): PixelSnapshot | null {
    const context = canvas.getContext('2d');
    if (!context || typeof context.getImageData !== 'function') return null;
    const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
    return { width: canvas.width, height: canvas.height, data: new Uint8ClampedArray(imageData.data) };
  }

  handlePointerDown(event: MouseEvent): boolean {
    if (this.canPaint && !this.canPaint()) return false;
    if (this.config.selectedTexture === null || event.button !== 0) return false;
    const hit = this.pickGround(event, true);
    if (!hit) return false;
    this.painting = true;
    this.strokeBefore.clear();
    this.setOverlaysVisible(true);
    this.lastPaintCanvasX = -1;
    this.lastPaintCanvasY = -1;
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
      // Leaving TEXTURE mode used to leave every overlay parented and visible
      // to the terrain for the rest of the session — stale paint state on top
      // of whatever tool came next.
      this.setOverlaysVisible(false);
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
    // Returning to TEXTURE mode: overlays were hidden on the way out
    // (canPaint guard above). Re-show them on first hover hit, or the
    // existing paint reads as undone until the next click.
    this.setOverlaysVisible(true);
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
    // One undo step per painted mesh (E4): before = stroke-start pixels.
    for (const [mesh, before] of this.strokeBefore) {
      const canvas = this.canvases.get(mesh);
      if (!canvas) continue;
      const after = this.snapshotCanvas(canvas);
      if (!after) continue;
      const changed = before.data.some((value, index) => value !== after.data[index]);
      if (changed) this.onStrokeCompleted?.({ mesh, before, after });
    }
    this.strokeBefore.clear();
    if (this.lastPaintTexture) {
      const point = this.lastPaintPoint;
      editorTexturePaintBus.emit('strokeCompleted', {
        surfaceId: this.lastPaintSurfaceId ?? this.config.surfaceId,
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
    // Match either the configured target surface or the resolved identity of a
    // mesh we have actually painted — on the frontier those are different strings,
    // and the name-only comparison made clear() unreachable there.
    const matches = (mesh: THREE.Mesh): boolean =>
      surfaceId === this.config.surfaceId || surfaceId === this.resolveSurfaceId(mesh);
    let cleared = 0;
    for (const mesh of this.canvases.keys()) {
      if (!matches(mesh)) continue;
      const canvas = this.canvases.get(mesh);
      if (canvas) {
        this.clearCanvas(canvas);
        cleared += 1;
      }
    }
    if (cleared > 0) this.flushTextureUploads();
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

  /**
   * The brush footprint in canvas pixels for a mesh, derived from the SAME
   * world-space radius the indicator ring draws with.
   *
   * The previous formula divided by `geometry.boundingSphere.radius`, which on
   * a 10 km terrain plane (`PlaneGeometry(10000, 10000)`, radius ≈ 7071) made
   * every setting collapse to the `Math.max(2, …)` floor: a 3 m brush became a
   * 2 px blob on a canvas that spans 10 km — a ≈78 m patch, invariant to the
   * slider — while the aim ring still showed 3 m. Two writers of one number,
   * no shared source. The world extent of the mesh is the honest denominator:
   * `brushRadius / (worldExtent / canvas.width)`.
   */
  private computeBrushRadiusPx(mesh: THREE.Mesh): number {
    const canvas = this.ensureCanvas(mesh);
    mesh.geometry.computeBoundingSphere();
    const sphereRadius = mesh.geometry.boundingSphere?.radius ?? 80;
    // Horizontal world extent. The paint canvas spans the UV square of the
    // surface, which for a ground plane is its X/Z footprint; `max` keeps this
    // sane for a whitebox where the sphere radius overstates the painted face.
    const box = new THREE.Box3().setFromObject(mesh);
    const worldExtent = Math.max(box.max.x - box.min.x, box.max.z - box.min.z);
    const extent = Number.isFinite(worldExtent) && worldExtent > 0
      ? worldExtent
      : Math.max(sphereRadius, 1);
    const pixelsPerWorldUnit = canvas.width / extent;
    const radius = this.config.brushRadius * pixelsPerWorldUnit;
    // Sub-pixel brushes must still land a visible dot; a canvas-fraction cap
    // keeps a huge brush from flooding a small whitebox face.
    return THREE.MathUtils.clamp(radius, 0.5, canvas.width * 0.25);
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
    if (this.painting && !this.strokeBefore.has(mesh)) {
      const before = this.snapshotCanvas(canvas);
      if (before) this.strokeBefore.set(mesh, before);
    }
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
    const radius = this.computeBrushRadiusPx(mesh);
    const sprite = this.getBrushSprite(radius);
    const hasPrevious = !faceChanged && this.lastPaintCanvasX >= 0 && this.lastPaintCanvasY >= 0;
    if (hasPrevious) {
      // Both legs live in CANVAS space. The previous position was stored as
      // the flipped canvas Y at draw time (`lastPaintCanvasY`), so the lerp
      // runs between the two places the blobs actually landed. An earlier
      // version stored the raw UV and re-derived the previous Y un-flipped —
      // lerping from the vertical mirror of the previous blob — which skewed
      // every dragged stroke across the ground.
      const previousX = this.lastPaintCanvasX;
      const previousY = this.lastPaintCanvasY;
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
    this.lastPaintCanvasX = pointX;
    this.lastPaintCanvasY = pointY;
    this.lastPaintPoint.copy(worldPoint);
    this.lastPaintMesh = mesh;
    this.lastPaintFace = faceIndex;
    this.lastPaintTexture = this.config.selectedTexture;
    this.lastPaintSurfaceId = this.resolveSurfaceId(mesh);
    this.strokeEntityId = typeof mesh.userData.entityId === 'string' ? mesh.userData.entityId : null;
    this.scheduleTextureUpload(mesh, canvas);
    this.updateIndicator(worldPoint, normal);
  }

  /**
   * The stable identity of a painted surface, resolved from the mesh that was
   * actually hit. The config's `surfaceId` is a constant ('static_level_ground')
   * that the frontier terrain ('frontier_terrain'-class names) never matches by name, so
   * using it made `clear()` a silent no-op there and reported a phantom id in
   * `strokeCompleted` telemetry. The entity id is the most stable choice; the
   * mesh name is the fallback for procedural level geometry.
   */
  private resolveSurfaceId(mesh: THREE.Mesh): string {
    const entityId = mesh.userData?.entityId;
    if (typeof entityId === 'string' && entityId.length > 0) return entityId;
    if (mesh.name && mesh.name.length > 0) return mesh.name;
    return this.config.surfaceId;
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
    // `else` on a material type is not exhaustiveness. The frontier terrain is a
    // MeshLambertMaterial with `vertexColors: true` — its `color` field is
    // multiplied by the vertex colours and ignored, so the generic `else`
    // branch silently did nothing while reporting success. Refuse loudly
    // instead of pretending.
    const materialWithVertexColors = material as THREE.Material & { vertexColors?: boolean };
    if (materialWithVertexColors.vertexColors === true) {
      editorWarn(
        '[TexturePaintTool] Material mode cannot recolour a vertex-coloured surface; use brushed mode.',
        { mesh: mesh.name },
      );
      return;
    }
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

  private setOverlaysVisible(visible: boolean): void {
    this.overlaysVisible = visible;
    for (const overlay of this.overlays.values()) {
      overlay.visible = visible;
    }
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
      // Restore persisted brushed paint (round-trips through render data).
      const storedDataUrl = this.getStoredTexturePaintDataUrl(mesh);
      if (storedDataUrl) {
        try {
          const image = new Image();
          image.onload = () => {
            context.drawImage(image, 0, 0, canvas.width, canvas.height);
            this.commitTexture(mesh, canvas);
          };
          image.src = storedDataUrl;
        } catch {
          // No image decoding in this environment: base fill stands.
        }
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
    overlay.visible = this.overlaysVisible;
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
    this.persistTexturePaint(mesh, canvas);
  }

  /**
   * Brushed paint persistence (E4 follow-up): the canvas PNG lives on the
   * entity's render component (`texturePaintDataUrl`, same pattern as
   * terrain `heightData`), so SaveLoad round-trips it. Previously the
   * canvas was session-only state that no save path read.
   */
  private persistTexturePaint(mesh: THREE.Mesh, canvas: HTMLCanvasElement): void {
    const entity = this.resolveRenderEntity(mesh);
    if (!entity) return;
    let dataUrl: string;
    try {
      dataUrl = canvas.toDataURL('image/png');
    } catch {
      return;
    }
    const renderData = entity.getComponent('render')!.data as Record<string, unknown>;
    if (renderData.texturePaintDataUrl === dataUrl) return;
    renderData.texturePaintDataUrl = dataUrl;
    if (typeof entity.touch === 'function') entity.touch();
  }

  private getStoredTexturePaintDataUrl(mesh: THREE.Mesh): string | null {
    const entity = this.resolveRenderEntity(mesh);
    if (!entity) return null;
    const value = (entity.getComponent('render')!.data as Record<string, unknown>).texturePaintDataUrl;
    return typeof value === 'string' && value.length > 0 ? value : null;
  }

  private resolveRenderEntity(mesh: THREE.Mesh) {
    let current: THREE.Object3D | null = mesh;
    let entityId: string | null = null;
    while (current) {
      const candidate = current.userData?.entityId;
      if (typeof candidate === 'string' && candidate.length > 0) {
        entityId = candidate;
        break;
      }
      current = current.parent;
    }
    if (!entityId) return null;
    const entityManager = getEntityManager();
    const entity = entityManager?.getEntity?.(entityId);
    return entity && entity.hasComponent('render') ? entity : null;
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
