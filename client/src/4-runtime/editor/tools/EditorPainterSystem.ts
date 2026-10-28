import { editorError, editorInfo, editorLog, editorWarn } from '../EditorLogger';
import * as THREE from 'three';
import {
  gameBus,
  type RoutedInputHandler,
  type SystemCapabilities,
  type SystemContext,
  type Vector3,
} from '@engine/1-kernel/core/public-api';
import * as Engine from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import type { PrefabPlacementSystem } from './PrefabPlacementSystem';

interface ToolCoordinatorAdapter {
  getActiveTool(): 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN' | 'TEXTURE';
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
  private config: PainterConfigState = { ...DEFAULT_CONFIG };
  private systemContext: SystemContext | null = null;
  private readonly lifecycleDisposers: Array<() => void> = [];
  private isStrokeActive = false;
  private lastPaintPoint: Vector3 | null = null;
  private lastPaintAt = 0;
  private readonly minPaintIntervalMs = 50;
  private readonly indicatorUp = new THREE.Vector3(0, 1, 0);
  private readonly indicatorNormal = new THREE.Vector3();
  private readonly indicatorOffset = new THREE.Vector3();

  private paintIndicatorObject: THREE.Line | null = null;
  /** One-shot guard so a refused stroke warns once, not once per click. */
  private refusalLogged = false;

  constructor(config: EditorPainterSystemConfig) {
    this.toolCoordinator = config.toolCoordinator;
    this.placementSystem = config.placementSystem;
    this.scene = config.scene;
    this.enableLogging = config.enableLogging ?? false;

    this.paintIndicatorObject = this.createPaintIndicator(this.scene);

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
        if (tool !== 'PAINT') {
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
    if (!this.config.selectedPrefabId) return false;

    event.preventDefault();
    if (!this.toolCoordinator.beginPaintStroke('pointer_down')) {
      // Returning `true` here used to swallow the click with no feedback: the
      // stroke never started AND nothing else could take the event, so a
      // refused paint read as a dead click. Return false so the routed chain
      // continues, and say why once.
      if (!this.refusalLogged) {
        this.refusalLogged = true;
        editorWarn(
          '[EditorPainterSystem] Paint stroke refused by the tool coordinator (a gizmo or whitebox drag is active); the click fell through to selection.',
        );
      }
      return false;
    }
    this.refusalLogged = false;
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
    if (!this.config.selectedPrefabId) return;
    const hit = this.placementSystem.pickGroundPointFromPointer(event);
    if (!hit) return;

    const now = Engine.time.now();
    if (now - this.lastPaintAt < this.minPaintIntervalMs) return;
    if (this.lastPaintPoint && distanceSquared(this.lastPaintPoint, hit.point) < this.config.spacing * this.config.spacing) {
      return;
    }

    const scale = randomBetween(this.config.randomScaleMin, this.config.randomScaleMax);
    const rotationY = THREE.MathUtils.degToRad(randomBetween(0, this.config.randomRotation));
    const spawnPosition = this.offsetAboveSurface(hit.point, hit.normal, 0.05);
    const entity = this.placementSystem.placePrefab(this.config.selectedPrefabId, {
      position: spawnPosition,
      rotation: { x: 0, y: rotationY, z: 0 },
      scale: { x: scale, y: scale, z: scale },
      source: 'paint',
    });

    if (!entity && !this.spawnEditorMenuPrefabFallback(this.config.selectedPrefabId, spawnPosition, rotationY, scale)) {
      return;
    }

    this.lastPaintPoint = { ...hit.point };
    this.lastPaintAt = now;
  }

  private offsetAboveSurface(point: Vector3, normal: Vector3, distance: number): Vector3 {
    const normalLength = Math.hypot(normal.x, normal.y, normal.z);
    const scale = normalLength > Number.EPSILON ? 1 / normalLength : 0;
    return {
      x: point.x + normal.x * scale * distance,
      y: point.y + normal.y * scale * distance,
      z: point.z + normal.z * scale * distance,
    };
  }

  private spawnEditorMenuPrefabFallback(prefabId: string, point: Vector3, rotationY: number, scale: number): boolean {
    const editorMenu = Engine.getEditorMenu?.();
    if (!editorMenu) return false;

    const entry = editorMenu.getSpawnLibraryEntries()?.find((item) => item.id === prefabId);
    if (!entry?.spawn) return false;

    let entity: ReturnType<NonNullable<typeof entry.spawn>>;
    try {
      entity = entry.spawn({ x: point.x, y: point.y, z: point.z });
    } catch (error) {
      editorError('[EditorPainterSystem] Foliage spawn failed', { prefabId, error });
      return false;
    }
    if (!entity) return false;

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
    this.placementSystem.recordSpawnedEntity(entity);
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
    return true;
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
      depthTest: false,
    });

    const indicator = new THREE.LineLoop(geometry, material);
    indicator.name = 'FoliagePaintIndicator';
    indicator.visible = false;
    indicator.matrixAutoUpdate = true;
    indicator.renderOrder = 1001;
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

    this.indicatorNormal.set(hit.normal.x, hit.normal.y, hit.normal.z);
    if (this.indicatorNormal.lengthSq() < Number.EPSILON) this.indicatorNormal.copy(this.indicatorUp);
    else this.indicatorNormal.normalize();
    this.indicatorOffset.copy(this.indicatorNormal).multiplyScalar(0.05);
    this.paintIndicatorObject.position.set(
      hit.point.x + this.indicatorOffset.x,
      hit.point.y + this.indicatorOffset.y,
      hit.point.z + this.indicatorOffset.z,
    );
    this.paintIndicatorObject.quaternion.setFromUnitVectors(this.indicatorUp, this.indicatorNormal);
    this.paintIndicatorObject.updateMatrixWorld();
  }

  private hidePaintIndicator(): void {
    if (!this.paintIndicatorObject) return;
    this.paintIndicatorObject.visible = false;
  }

  hasSelectedPrefab(): boolean {
    return !!this.config.selectedPrefabId;
  }

  private log(message: string): void {
    if (!this.enableLogging) return;
    editorLog(`[EditorPainterSystem] ${message}`);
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