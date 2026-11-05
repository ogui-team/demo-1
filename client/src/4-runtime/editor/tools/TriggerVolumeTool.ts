import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import { Entity, gameBus, type RoutedInputHandler, type SystemCapabilities, type SystemContext } from '@engine/1-kernel/core/public-api';
import { createRenderComponent } from '../../../2-systems/gameplay/game/components/RenderComponent';
import { createBoxCollider } from '../../../2-systems/gameplay/game/components/ColliderComponent';
import { createTriggerVolumeComponent } from '../../../2-systems/gameplay/game/components/TriggerVolumeComponent';
import type { PrefabPlacementSystem } from './PrefabPlacementSystem';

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

export interface LegacyTriggerVolumeToolConfig {
  scene: THREE.Scene;
  toolCoordinator: ToolCoordinatorAdapter;
  placementSystem: PrefabPlacementSystem;
  entityManager: EntityManagerAdapter;
  entityRenderer: EntityRendererAdapter;
  camera?: THREE.Camera | null;
  enableLogging?: boolean;
  defaultHeight?: number;
  minDimension?: number;
}

interface TriggerPreviewState {
  anchor: { x: number; y: number; z: number };
  current: { x: number; y: number; z: number };
}

export class LegacyTriggerVolumeTool implements RoutedInputHandler {
  private readonly scene: THREE.Scene;
  private readonly toolCoordinator: ToolCoordinatorAdapter;
  private readonly placementSystem: PrefabPlacementSystem;
  private readonly entityManager: EntityManagerAdapter;
  private readonly entityRenderer: EntityRendererAdapter;
  private readonly enableLogging: boolean;
  private readonly defaultHeight: number;
  private readonly minDimension: number;
  private readonly previewMesh: THREE.Mesh;
  private readonly hoverIndicator: THREE.LineLoop;
  private readonly indicatorUp = new THREE.Vector3(0, 1, 0);
  private readonly indicatorNormal = new THREE.Vector3();
  private readonly indicatorOffset = new THREE.Vector3();
  private previewState: TriggerPreviewState | null = null;
  private systemContext: SystemContext | null = null;
  private readonly lifecycleDisposers: Array<() => void> = [];

  constructor(config: LegacyTriggerVolumeToolConfig) {
    this.scene = config.scene;
    this.toolCoordinator = config.toolCoordinator;
    this.placementSystem = config.placementSystem;
    this.entityManager = config.entityManager;
    this.entityRenderer = config.entityRenderer;
    this.enableLogging = config.enableLogging ?? false;
    this.defaultHeight = Math.max(0.25, config.defaultHeight ?? 3);
    this.minDimension = Math.max(0.1, config.minDimension ?? 0.5);

    this.previewMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({
        color: 0x39ff14,
        transparent: true,
        opacity: 0.25,
        depthWrite: false,
      }),
    );
    this.previewMesh.name = 'editor_trigger_preview';
    this.previewMesh.visible = false;

    const points = Array.from({ length: 33 }, (_, index) => {
      const angle = (index / 32) * Math.PI * 2;
      return new THREE.Vector3(Math.cos(angle) * 0.75, 0.04, Math.sin(angle) * 0.75);
    });
    this.hoverIndicator = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(points),
      new THREE.LineBasicMaterial({ color: 0x39ff14, transparent: true, opacity: 0.9, depthTest: false }),
    );
    this.hoverIndicator.name = 'editor_whitebox_brush';
    this.hoverIndicator.visible = false;
    this.hoverIndicator.renderOrder = 1002;
    this.scene.add(this.hoverIndicator);

    this.lifecycleDisposers.push(
      gameBus.on('EDITOR_TOOL_CHANGED', ({ tool }) => {
        if (tool !== 'WHITEBOX') {
          this.cancelPreview('tool_changed');
        }
      }),
      gameBus.on('ENGINE_RESET', () => this.cancelPreview('engine_reset')),
      gameBus.on('ROUND_TRANSITION', () => this.cancelPreview('round_transition')),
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
    // Preview updates are pointer driven.
  }

  disable(): void {
    this.cancelPreview('disable');
  }

  destroy(): void {
    while (this.lifecycleDisposers.length > 0) {
      this.lifecycleDisposers.pop()?.();
    }
    this.hidePreview();
    this.scene.remove(this.previewMesh);
    this.scene.remove(this.hoverIndicator);
    this.previewMesh.geometry.dispose();
    const previewMaterial = this.previewMesh.material;
    if (Array.isArray(previewMaterial)) previewMaterial.forEach((material) => material.dispose());
    else previewMaterial.dispose();
    this.hoverIndicator.geometry.dispose();
    const indicatorMaterial = this.hoverIndicator.material;
    if (Array.isArray(indicatorMaterial)) indicatorMaterial.forEach((material) => material.dispose());
    else indicatorMaterial.dispose();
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
      status: this.previewState ? 'dragging' : 'idle',
      active: true,
      metrics: {
        defaultHeight: this.defaultHeight,
        minDimension: this.minDimension,
        hasPreview: this.previewState !== null,
      },
    };
  }

  handlePointerDown(event: MouseEvent): boolean {
    if (event.button !== 0) return false;
    if (this.toolCoordinator.getActiveTool() !== 'WHITEBOX') return false;

    event.preventDefault();
    const hit = this.placementSystem.pickGroundPointFromPointer(event);
    if (!hit) {
      return true;
    }
    if (!this.toolCoordinator.beginWhiteboxDrag('pointer_down')) {
      return true;
    }

    this.previewState = {
      anchor: { ...hit.point },
      current: { ...hit.point },
    };
    this.ensurePreviewAttached();
    this.updatePreview();
    return true;
  }

  handlePointerMove(event: MouseEvent): boolean {
    if (this.toolCoordinator.getActiveTool() !== 'WHITEBOX') return false;
    const hit = this.placementSystem.pickGroundPointFromPointer(event);
    if (!hit) {
      if (!this.previewState) this.hoverIndicator.visible = false;
      return this.previewState !== null;
    }

    this.indicatorNormal.set(hit.normal.x, hit.normal.y, hit.normal.z);
    if (this.indicatorNormal.lengthSq() < Number.EPSILON) this.indicatorNormal.copy(this.indicatorUp);
    else this.indicatorNormal.normalize();
    this.indicatorOffset.copy(this.indicatorNormal).multiplyScalar(0.04);
    this.hoverIndicator.position.set(
      hit.point.x + this.indicatorOffset.x,
      hit.point.y + this.indicatorOffset.y,
      hit.point.z + this.indicatorOffset.z,
    );
    this.hoverIndicator.quaternion.setFromUnitVectors(this.indicatorUp, this.indicatorNormal);
    this.hoverIndicator.visible = this.previewState === null;
    if (this.previewState) {
      this.previewState.current = { ...hit.point };
      this.updatePreview();
    }
    return true;
  }

  handlePointerUp(event: MouseEvent): boolean {
    if (event.button !== 0) return false;
    if (!this.previewState) return false;

    const bounds = this.computeBounds(this.previewState.anchor, this.previewState.current);
    this.hidePreview();
    this.toolCoordinator.endWhiteboxDrag('pointer_up');

    if (bounds.size.x < this.minDimension || bounds.size.z < this.minDimension) {
      bounds.size.x = 2;
      bounds.size.z = 2;
      bounds.size.y = this.defaultHeight;
    }

    const entity = this.entityManager.createEntity('EditorObject_TriggerVolume', {
      position: bounds.center,
      rotation: { x: 0, y: 0, z: 0 },
    });
    entity.addComponent({
      name: 'render',
      data: createRenderComponent('box', 0x39ff14, {
        width: bounds.size.x,
        height: bounds.size.y,
        depth: bounds.size.z,
      }, {
        transparent: true,
        opacity: 0.25,
        emissive: 0x39ff14,
        receiveShadow: false,
      }),
    });
    entity.addComponent({
      name: 'collider',
      data: createBoxCollider(bounds.size.x, bounds.size.y, bounds.size.z, {
        isTrigger: true,
      }),
    });
    entity.addComponent({
      name: 'triggerVolume',
      data: createTriggerVolumeComponent(bounds.size, {
        editorColor: 0x39ff14,
        triggerType: 'CustomEvent',
        customEvent: 'trigger.custom',
        impulse: 12,
      }),
    });
    this.entityRenderer.syncEntity(entity);
    this.placementSystem.finalizePlacedEntity(entity, {
      entityType: entity.type,
    });

    gameBus.emit('EDITOR_TRIGGER_VOLUME_CREATED', {
      entityId: entity.id,
      center: bounds.center,
      size: bounds.size,
      timestamp: Engine.time.now(),
    });

    return true;
  }

  private ensurePreviewAttached(): void {
    if (!this.previewMesh.parent) {
      this.scene.add(this.previewMesh);
    }
    this.previewMesh.visible = true;
  }

  private updatePreview(): void {
    if (!this.previewState) return;
    const bounds = this.computeBounds(this.previewState.anchor, this.previewState.current);
    this.previewMesh.position.set(bounds.center.x, bounds.center.y, bounds.center.z);
    this.previewMesh.scale.set(bounds.size.x, bounds.size.y, bounds.size.z);
  }

  private hidePreview(): void {
    this.previewState = null;
    this.previewMesh.visible = false;
    this.hoverIndicator.visible = false;
  }

  private cancelPreview(reason: string): void {
    if (!this.previewState) return;
    this.hidePreview();
    this.toolCoordinator.endWhiteboxDrag(reason);
  }

  private computeBounds(anchor: { x: number; y: number; z: number }, current: { x: number; y: number; z: number }) {
    const size = {
      x: Math.max(this.minDimension, Math.abs(current.x - anchor.x)),
      y: this.defaultHeight,
      z: Math.max(this.minDimension, Math.abs(current.z - anchor.z)),
    };
    const baseY = Math.min(anchor.y, current.y);
    const center = {
      x: (anchor.x + current.x) * 0.5,
      y: baseY + size.y * 0.5,
      z: (anchor.z + current.z) * 0.5,
    };
    return { center, size };
  }
}

// ── THE ALIAS BELOW IS A LANDMINE — READ BEFORE USING THIS TOOL ───────────────
//
// `TriggerVolumeTool` is not a trigger volume tool. It re-exports `WhiteboxTool`,
// so every importer — `tools/index.ts`, `EngineRuntimeApi` — receives a tool that
// creates `whitebox` entities. The trigger-volume code above (lines 39-317,
// including `createTriggerVolumeComponent`) is complete and correct, and has
// never been instantiated.
//
// This is left in place rather than silently rewired, because both available
// fixes change editor behaviour and neither is a UI change:
//
//   1. Export `LegacyTriggerVolumeTool` instead. It is functional, but it claims
//      the same `getActiveTool() !== 'WHITEBOX'` busy owner as `WhiteboxTool`
//      (see its pointer-down guard), so the two tools would fight over the same
//      state. That collision needs resolving first.
//   2. Delete the legacy class and rename the whitebox tool. Then the editor
//      has no trigger-volume tool at all, which is the current de-facto state
//      but stated honestly.
//
// Whoever picks this up should decide which tool the editor is supposed to
// offer. Both paths are small; picking by accident is what produced the current
// state.
export { LegacyTriggerVolumeTool as TriggerVolumeTool };
export type { LegacyTriggerVolumeToolConfig as TriggerVolumeToolConfig };
export { WhiteboxTool } from './WhiteboxTool';
export type { WhiteboxToolConfig } from './WhiteboxTool';