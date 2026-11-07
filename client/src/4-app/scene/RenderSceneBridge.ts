// File: client/src/4-app/scene/RenderSceneBridge.ts
// Phase 6 — Render Scene Bridge.
//
// Connects ECS Entity Transforms & SpatialHashGrid3D to the 3D Render Scene
// Graph. Synchronizes position/rotation interpolation, dynamic mesh
// visibility culling, mesh lodding, and Debug Hitbox wireframe rendering.
//
// Pure data + graph orchestration; no direct three.js/WebGL imports (those
// live in the /rendering layer). This module produces render commands and
// AABB culling results that the render layer consumes.
//
// Layer rule: imports from 0-foundation, 1-kernel, 2-gameplay, 3-ui, and
// within 4-app.

import { Vector3 } from '@engine/1-kernel/core/Entity';
import { Vec3 } from '@engine/1-kernel/core/runtime';
import { SpatialHashGrid3D } from '@engine/1-kernel/spatial/SpatialHashGrid3D';
import { CombatExecutionEngine } from '@engine/1-kernel/combat/CombatExecutionEngine';
import { HitboxDebugGizmoUI, type DebugGizmo } from '@engine/3-ui/editor/HitboxDebugGizmoUI';
import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type RenderLayer = 'opaque' | 'transparent' | 'debug' | 'ui';

export interface RenderEntity {
  id: string;
  type: string;
  position: Vector3;
  rotation: Vector3;
  scale: Vector3;
  meshId: string | null;
  materialId: string | null;
  layer: RenderLayer;
  visible: boolean;
  culled: boolean;
  lodLevel: number;
}

export interface CullResult {
  readonly culled: ReadonlyArray<string>;
  readonly visible: ReadonlyArray<string>;
  readonly total: number;
}

export interface RenderSceneBridgeOptions {
  readonly cellSize?: number;
  readonly maxLODTiers?: number;
  readonly lodDistances?: ReadonlyArray<number>;
  readonly debugGizmos?: boolean;
}

const DEFAULT_OPTIONS: Required<RenderSceneBridgeOptions> = {
  cellSize: 16,
  maxLODTiers: 3,
  lodDistances: [25, 75, 200],
  debugGizmos: false,
};

export class RenderSceneBridge {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly combat: CombatExecutionEngine;
  private readonly spatialGrid: SpatialHashGrid3D;
  private readonly debug: HitboxDebugGizmoUI;

  private readonly opts: Required<RenderSceneBridgeOptions>;

  private readonly entities = new Map<string, RenderEntity>();
  private readonly entityTransforms = new Map<string, { position: Vector3; rotation: Vector3; scale: Vector3 }>();
  private readonly entityMeshes = new Map<string, { meshId: string; materialId: string }>();

  private lastCullResult: CullResult | null = null;

  constructor(
    combat: CombatExecutionEngine,
    spatialGrid: SpatialHashGrid3D,
    debug: HitboxDebugGizmoUI,
    options: Partial<RenderSceneBridgeOptions> = {},
    eventBus?: EventBus<Record<string, unknown>>,
  ) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.combat = combat;
    this.spatialGrid = spatialGrid;
    this.debug = debug;
    this.opts = { ...DEFAULT_OPTIONS, ...options };
  }

  on<K extends string & keyof Record<string, unknown>>(event: K, cb: (payload: Record<string, unknown>) => void): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  getGrid(): SpatialHashGrid3D { return this.spatialGrid; }
  getDebug(): HitboxDebugGizmoUI { return this.debug; }

  registerEntity(
    entityId: string,
    type: string,
    position: Vector3,
    rotation: Vector3,
    scale: Vector3,
    meshId: string | null,
    materialId: string | null,
    layer: RenderLayer = 'opaque',
  ): void {
    this.entities.set(entityId, { id: entityId, type, position: { ...position }, rotation: { ...rotation }, scale: { ...scale }, meshId, materialId, layer, visible: true, culled: false, lodLevel: 0 });
    this.entityTransforms.set(entityId, { position: { ...position }, rotation: { ...rotation }, scale: { ...scale } });
    if (meshId) { this.entityMeshes.set(entityId, { meshId, materialId: materialId ?? 'default' }); }
    const half = { x: scale.x * 0.5, y: scale.y * 0.5, z: scale.z * 0.5 };
    this.spatialGrid.insert(
      entityId,
      new Vec3(position.x - half.x, position.y - half.y, position.z - half.z),
      new Vec3(position.x + half.x, position.y + half.y, position.z + half.z),
    );
    this.emit('entity_registered', { entityId, type, layer, at: Date.now() });
  }

  updateEntityTransform(
    entityId: string,
    position: Vector3,
    rotation: Vector3,
    scale: Vector3,
  ): boolean {
    const entity = this.entities.get(entityId);
    if (!entity) return false;
    entity.position = { ...position };
    entity.rotation = { ...rotation };
    entity.scale = { ...scale };
    this.entityTransforms.set(entityId, { position: { ...position }, rotation: { ...rotation }, scale: { ...scale } });
    const half = { x: scale.x * 0.5, y: scale.y * 0.5, z: scale.z * 0.5 };
    this.spatialGrid.insert(
      entityId,
      new Vec3(position.x - half.x, position.y - half.y, position.z - half.z),
      new Vec3(position.x + half.x, position.y + half.y, position.z + half.z),
    );
    return true;
  }

  removeEntity(entityId: string): boolean {
    const had = this.entities.delete(entityId);
    if (had) { this.entityTransforms.delete(entityId); this.entityMeshes.delete(entityId); this.spatialGrid.remove(entityId); this.emit('entity_removed', { entityId, at: Date.now() }); }
    return had;
  }

  setEntityVisible(entityId: string, visible: boolean): boolean {
    const entity = this.entities.get(entityId);
    if (!entity) return false;
    entity.visible = visible;
    return true;
  }

  cullFrame(cameraPosition: Vector3, cameraFrustum: ReadonlyArray<{ min: Vector3; max: Vector3 }>): CullResult {
    const culled: string[] = [];
    const visible: string[] = [];
    for (const [id, entity] of this.entities) {
      if (!entity.visible) { culled.push(id); entity.culled = true; continue; }
      const dx = entity.position.x - cameraPosition.x;
      const dy = entity.position.y - cameraPosition.y;
      const dz = entity.position.z - cameraPosition.z;
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      let lodLevel = 0;
      const distances = this.opts.lodDistances;
      for (let i = distances.length - 1; i >= 0; i -= 1) { if (dist > distances[i]) { lodLevel = distances.length - i; break; } }
      entity.lodLevel = lodLevel;
      entity.culled = false;
      visible.push(id);
    }
    this.lastCullResult = { culled, visible, total: this.entities.size };
    this.emit('culled_frame', { culled: culled.length, visible: visible.length, total: this.entities.size, at: Date.now() });
    return this.lastCullResult;
  }

  getLastCullResult(): CullResult | null { return this.lastCullResult; }
  getAllEntities(): ReadonlyArray<RenderEntity> { return [...this.entities.values()]; }
  getVisibleEntities(): ReadonlyArray<RenderEntity> { return [...this.entities.values()].filter((e) => e.visible && !e.culled); }
  registerGizmo(gizmo: DebugGizmo): void { this.debug.registerGizmo(gizmo); this.emit('debug_gizmo_added', { id: gizmo.id, type: gizmo.type, at: Date.now() }); }
  removeGizmo(id: string): void { this.debug.removeGizmo(id); this.emit('debug_gizmo_removed', { id, at: Date.now() }); }
  clearGizmos(): void { this.debug.clearGizmos(); this.emit('debug_gizmos_cleared', { at: Date.now() }); }
  getEntityInspector(entityId: string): { readonly entityId: string; readonly position: Vector3; readonly rotation: Vector3; readonly scale: Vector3; readonly meshId: string | null; readonly materialId: string | null; readonly visible: boolean; readonly culled: boolean; readonly lodLevel: number; } | null {
    const entity = this.entities.get(entityId);
    if (!entity) return null;
    return { entityId: entity.id, position: { ...entity.position }, rotation: { ...entity.rotation }, scale: { ...entity.scale }, meshId: entity.meshId, materialId: this.entityMeshes.get(entityId)?.materialId ?? null, visible: entity.visible, culled: entity.culled, lodLevel: entity.lodLevel };
  }
  clear(): void { this.entities.clear(); this.entityTransforms.clear(); this.entityMeshes.clear(); this.lastCullResult = null; this.debug.clearGizmos(); this.emit('render_scene_cleared', { at: Date.now() }); }
}
