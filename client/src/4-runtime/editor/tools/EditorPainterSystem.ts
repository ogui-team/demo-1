import * as THREE from 'three';
import {
  gameBus,
  type RoutedInputHandler,
  type SystemCapabilities,
  type SystemContext,
  type Vector3,
} from '@engine/1-kernel/core/public-api';
import * as Engine from '../../../0-foundation/foundation/Engine';
import type { PrefabPlacementSystem } from './PrefabPlacementSystem';

interface ToolCoordinatorAdapter {
  getActiveTool(): 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN';
  beginPaintStroke(reason?: string): boolean;
  endPaintStroke(reason?: string): boolean;
}

export interface EditorPainterSystemConfig {
  toolCoordinator: ToolCoordinatorAdapter;
  placementSystem: PrefabPlacementSystem;
  scene: THREE.Scene;
  enableLogging?: boolean;
}

interface PainterConfigState {
  selectedPrefabId: string | null;
  spacing: number;
  randomRotation: number;
  randomScaleMin: number;
  randomScaleMax: number;
}

const DEFAULT_CONFIG: PainterConfigState = {
  selectedPrefabId: null,
  spacing: 1.5,
  randomRotation: 360,
  randomScaleMin: 0.8,
  randomScaleMax: 1.2,
};

export class EditorPainterSystem implements RoutedInputHandler {
  private readonly toolCoordinator: ToolCoordinatorAdapter;
  private readonly placementSystem: PrefabPlacementSystem;
  private readonly scene: THREE.Scene;
  private readonly enableLogging: boolean;
  private readonly paintIndicatorRadius = 0.75;
  private static readonly DEMO_PAINT_PREFAB_IDS = new Set([
    'tree_pine',
    'tree_dead',
    'vegetation_vine',
    'vegetation_grass_cluster',
    'vegetation_mushroom_cluster',
  ]);
  private config: PainterConfigState = { ...DEFAULT_CONFIG };
  private systemContext: SystemContext | null = null;
  private readonly lifecycleDisposers: Array<() => void> = [];
  private spawnLibraryUpdatedHandler: ((event: Event) => void) | null = null;
  private isStrokeActive = false;
  private lastPaintPoint: Vector3 | null = null;
  private lastPaintAt = 0;
  private readonly minPaintIntervalMs = 50;

  private paintIndicatorObject: THREE.Line | null = null;

  constructor(config: EditorPainterSystemConfig) {
    this.toolCoordinator = config.toolCoordinator;
    this.placementSystem = config.placementSystem;
    this.scene = config.scene;
    this.enableLogging = config.enableLogging ?? false;

    this.paintIndicatorObject = this.createPaintIndicator(this.scene);
    this.ensureSelectedPrefabId();

    if (typeof window !== 'undefined') {
      this.spawnLibraryUpdatedHandler = () => {
        this.log('Spawn library updated, ensuring paint prefab selection.');
        this.ensureSelectedPrefabId();
      };
      window.addEventListener('editor:spawn-library-updated', this.spawnLibraryUpdatedHandler as EventListener);
      this.lifecycleDisposers.push(() => {
        if (this.spawnLibraryUpdatedHandler) {
          window.removeEventListener('editor:spawn-library-updated', this.spawnLibraryUpdatedHandler as EventListener);
          this.spawnLibraryUpdatedHandler = null;
        }
      });
    }

    this.lifecycleDisposers.push(
      gameBus.on('EDITOR_PAINTER_CONFIG_CHANGED', (payload) => {
        this.config = {
          selectedPrefabId: payload.selectedPrefabId,
          spacing: Math.max(0.1, payload.spacing),
          randomRotation: Math.max(0, payload.randomRotation),
          randomScaleMin: Math.max(0.01, Math.min(payload.randomScaleMin, payload.randomScaleMax)),
          randomScaleMax: Math.max(payload.randomScaleMin, payload.randomScaleMax),
        };
      }),
      gameBus.on('EDITOR_TOOL_CHANGED', ({ tool }) => {
        if (tool === 'PAINT') {
          this.ensureSelectedPrefabId();
        } else {
          this.endStroke('tool_changed');
          this.hidePaintIndicator();
        }
      }),
      gameBus.on('ENGINE_RESET', () => {
        this.endStroke('engine_reset');
        this.hidePaintIndicator();
      }),
      gameBus.on('ROUND_TRANSITION', () => {
        this.endStroke('round_transition');
        this.hidePaintIndicator();
      }),
    );
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  handleDoubleClick(_event: MouseEvent): boolean {
    return false;
  }

  handleWheel(_event: WheelEvent): boolean {
    return false;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  update(_dt: number): void {
    // Pointer driven.
  }

  disable(): void {
    this.endStroke('disable');
  }

  destroy(): void {
    while (this.lifecycleDisposers.length > 0) {
      this.lifecycleDisposers.pop()?.();
    }
    if (this.paintIndicatorObject) {
      this.scene.remove(this.paintIndicatorObject);
      this.paintIndicatorObject.geometry.dispose();
      (this.paintIndicatorObject.material as THREE.Material).dispose();
      this.paintIndicatorObject = null;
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
      status: this.isStrokeActive ? 'painting' : 'idle',
      active: true,
      metrics: {
        ...this.config,
        isStrokeActive: this.isStrokeActive,
      },
    };
  }

  handlePointerDown(event: MouseEvent): boolean {
    if (event.button !== 0) return false;
    if (this.toolCoordinator.getActiveTool() !== 'PAINT') return false;
    this.ensureSelectedPrefabId();
    if (!this.config.selectedPrefabId) {
      console.warn('[EditorPainterSystem] Paint attempted without a selected prefab.');
      return false;
    }

    this.log(`Pointer down paint attempt for prefab ${this.config.selectedPrefabId}`);
    event.preventDefault();
    const strokeStarted = this.toolCoordinator.beginPaintStroke('pointer_down');
    if (!strokeStarted && !this.isStrokeActive) {
      return true;
    }

    this.isStrokeActive = true;
    this.lastPaintPoint = null;
    this.lastPaintAt = 0;
    this.paintAtPointer(event);
    this.updatePaintIndicator(this.placementSystem.pickGroundPointFromPointer(event));
    return true;
  }

  handlePointerMove(event: MouseEvent): boolean {
    if (this.toolCoordinator.getActiveTool() !== 'PAINT') {
      return false;
    }

    const hit = this.placementSystem.pickGroundPointFromPointer(event);
    this.updatePaintIndicator(hit);

    if (!this.isStrokeActive) {
      return true;
    }

    this.paintAtPointer(event);
    return true;
  }

  handlePointerUp(event: MouseEvent): boolean {
    if (event.button !== 0) return false;
    if (this.toolCoordinator.getActiveTool() !== 'PAINT' && !this.isStrokeActive) return false;
    this.endStroke('pointer_up');
    return true;
  }

  private paintAtPointer(event: MouseEvent): void {
    if (!this.config.selectedPrefabId) {
      console.warn('[EditorPainterSystem] paintAtPointer skipped because selectedPrefabId is not set.');
      return;
    }
    const hit = this.placementSystem.pickGroundPointFromPointer(event);
    if (!hit) {
      this.log(`Paint skipped: no ground hit at pointer (${event.clientX}, ${event.clientY}).`);
      return;
    }

    const now = Engine.time.now();
    if (now - this.lastPaintAt < this.minPaintIntervalMs) return;
    if (this.lastPaintPoint && distanceSquared(this.lastPaintPoint, hit.point) < this.config.spacing * this.config.spacing) {
      return;
    }

    const scale = randomBetween(this.config.randomScaleMin, this.config.randomScaleMax);
    const rotationY = THREE.MathUtils.degToRad(randomBetween(0, this.config.randomRotation));
    const entity = this.placementSystem.placePrefab(this.config.selectedPrefabId, {
      position: { ...hit.point },
      rotation: { x: 0, y: rotationY, z: 0 },
      scale: { x: scale, y: scale, z: scale },
      source: 'paint',
    });

    if (!entity) {
      console.warn('[EditorPainterSystem] paintAtPointer failed to spawn prefab', this.config.selectedPrefabId, { point: hit.point, rotationY, scale });
      this.spawnEditorMenuPrefabFallback(this.config.selectedPrefabId, hit.point, rotationY, scale);
    }

    this.lastPaintPoint = { ...hit.point };
    this.lastPaintAt = now;
  }

  private spawnEditorMenuPrefabFallback(prefabId: string, point: Vector3, rotationY: number, scale: number): void {
    const editorMenu = Engine.getEditorMenu?.();
    if (!editorMenu) {
      console.warn('[EditorPainterSystem] editorMenu unavailable for prefab fallback', prefabId);
      return;
    }

    const entry = editorMenu.getSpawnLibraryEntries()?.find((item) => item.id === prefabId);
    if (!entry) {
      console.warn('[EditorPainterSystem] No editor spawn entry found for fallback prefab', prefabId);
      return;
    }
    if (!entry.spawn) {
      console.warn('[EditorPainterSystem] Spawn entry missing spawn handler for prefab', prefabId);
      return;
    }

    const entity = entry.spawn({ x: point.x, y: point.y, z: point.z });
    if (!entity) {
      console.warn('[EditorPainterSystem] Editor spawn fallback failed for prefab', prefabId);
      return;
    }
    this.log(`Editor spawn fallback succeeded for prefab ${prefabId}`);

    entity.setRotation({ x: 0, y: rotationY, z: 0 });
    entity.setScale({ x: scale, y: scale, z: scale });
    const editorPlacement = entity.getComponent('editorPlacement')?.data as Record<string, unknown> | undefined;
    if (!editorPlacement) {
      entity.addComponent({
        name: 'editorPlacement',
        data: {
          serialize: true,
          kind: 'entity',
          prefabId,
          entityType: entity.type,
          authority: 'local',
          label: entry.label,
        },
      });
    }

    Engine.getEntityRenderer()?.syncEntity(entity);
    gameBus.emit('EDITOR_PREFAB_PLACED', {
      prefabId,
      entityId: entity.id,
      authority: 'local',
      position: entity.getPosition(),
      rotation: entity.getRotation(),
      scale: entity.getScale(),
      timestamp: Engine.time.now(),
    });
    gameBus.emit('stateMutation', {
      source: 'EditorPainterSystem',
      path: `entities.${entity.id}`,
      changedCount: 1,
    });
  }

  private endStroke(reason: string): void {
    if (!this.isStrokeActive) return;
    this.isStrokeActive = false;
    this.lastPaintPoint = null;
    this.toolCoordinator.endPaintStroke(reason);
    this.log(`Paint stroke ended (${reason})`);
  }

  private createPaintIndicator(scene: THREE.Scene): THREE.Line {
    const segments = 64;
    const positions = new Float32Array((segments + 1) * 3);
    for (let index = 0; index <= segments; index += 1) {
      const theta = (index / segments) * Math.PI * 2;
      positions[index * 3 + 0] = Math.cos(theta) * this.paintIndicatorRadius;
      positions[index * 3 + 1] = 0;
      positions[index * 3 + 2] = Math.sin(theta) * this.paintIndicatorRadius;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    const material = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.8,
      depthWrite: false,
    });

    const indicator = new THREE.LineLoop(geometry, material);
    indicator.name = 'FoliagePaintIndicator';
    indicator.visible = false;
    indicator.matrixAutoUpdate = false;
    indicator.renderOrder = 999;
    scene.add(indicator);
    return indicator;
  }

  private updatePaintIndicator(hit: { point: Vector3; normal: Vector3 } | null): void {
    if (!this.paintIndicatorObject) return;
    if (!hit || this.toolCoordinator.getActiveTool() !== 'PAINT') {
      this.hidePaintIndicator();
      return;
    }

    this.paintIndicatorObject.visible = true;
    const material = this.paintIndicatorObject.material as THREE.LineBasicMaterial;
    const isActive = !!this.config.selectedPrefabId;
    material.color.setHex(isActive ? 0xffffff : 0x888888);
    material.opacity = isActive ? 0.8 : 0.4;

    const position = new THREE.Vector3(hit.point.x, hit.point.y + 0.05, hit.point.z);
    this.paintIndicatorObject.position.copy(position);
    const up = new THREE.Vector3(0, 1, 0);
    this.paintIndicatorObject.quaternion.setFromUnitVectors(up, new THREE.Vector3(hit.normal.x, hit.normal.y, hit.normal.z).normalize());
    this.paintIndicatorObject.updateMatrix();
  }

  private hidePaintIndicator(): void {
    if (!this.paintIndicatorObject) return;
    this.paintIndicatorObject.visible = false;
  }

  hasSelectedPrefab(): boolean {
    return !!this.config.selectedPrefabId;
  }

  private getPaintableDemoPrefabId(): string | null {
    const editorMenu = Engine.getEditorMenu?.();
    if (!editorMenu) {
      return null;
    }

    const entries = editorMenu.getSpawnLibraryEntries() ?? [];
    for (const entry of entries) {
      if (EditorPainterSystem.DEMO_PAINT_PREFAB_IDS.has(entry.id)) {
        return entry.id;
      }
    }
    return null;
  }

  private ensureSelectedPrefabId(): void {
    if (this.config.selectedPrefabId) {
      return;
    }

    const fallback = this.getPaintableDemoPrefabId();
    if (fallback) {
      this.config.selectedPrefabId = fallback;
      this.emitPainterConfigChanged();
      this.log(`Fallback paint prefab selected: ${fallback}`);
    }
  }

  private emitPainterConfigChanged(): void {
    gameBus.emit('EDITOR_PAINTER_CONFIG_CHANGED', {
      selectedPrefabId: this.config.selectedPrefabId,
      spacing: this.config.spacing,
      randomRotation: this.config.randomRotation,
      randomScaleMin: this.config.randomScaleMin,
      randomScaleMax: this.config.randomScaleMax,
      timestamp: Date.now(),
    });
  }

  private log(message: string): void {
    if (!this.enableLogging) return;
    console.log(`[EditorPainterSystem] ${message}`);
  }
}

function distanceSquared(a: Vector3, b: Vector3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

function randomBetween(min: number, max: number): number {
  return min + Engine.random.next() * (max - min);
}