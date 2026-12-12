import type { Entity, EntityData, UndoRedoSystem, Vector3 } from '@engine/1-kernel/core/public-api';

export interface EditorCommandAction {
  readonly label: string;
  undo(): void;
  redo(): void;
}

interface EntityManagerFacade {
  getEntity(entityId: string): Entity | null | undefined;
  destroyEntity(idOrEntity: string | Entity): boolean;
  createEntityFromData(data: EntityData, preferredId?: string): Entity;
}

interface EntityRendererFacade {
  syncEntity(entity: Entity): void;
}

interface SceneGraphFacade {
  getParent(entityId: string): string | null | undefined;
  addChild(parentId: string, childId: string): void;
  setWorldPosition?(entityId: string, position: Vector3): void;
  setWorldRotation?(entityId: string, rotation: Vector3): void;
  setWorldScale?(entityId: string, scale: Vector3): void;
}

interface SelectionFacade {
  setSelectedIds(entityIds: string[]): void;
}

interface PhysicsSystemFacade {
  addBody?(entityId: string, config: {
    shape: 'aabb' | 'sphere';
    halfExtents?: { x: number; y: number; z: number };
    radius?: number;
    layer?: string;
    isStatic?: boolean;
    isTrigger?: boolean;
    isSensor?: boolean;
  }): void;
  removeBody?(entityId: string): void;
}

export interface EditorEntityCommandServices {
  entityManager: EntityManagerFacade;
  entityRenderer?: EntityRendererFacade | null;
  sceneGraph?: SceneGraphFacade | null;
  selection?: SelectionFacade | null;
  physicsSystem?: PhysicsSystemFacade | null;
  onEntityRestored?: (entity: Entity) => void;
}

export interface EntityTransformRecord {
  id: string;
  before: { position: Vector3; rotation: Vector3; scale: Vector3 };
  after: { position: Vector3; rotation: Vector3; scale: Vector3 };
}

function cloneEntityData(data: EntityData): EntityData {
  return JSON.parse(JSON.stringify(data)) as EntityData;
}

function applyTransform(entity: Entity, transform: EntityTransformRecord['before'], sceneGraph?: SceneGraphFacade | null): void {
  if (sceneGraph?.setWorldPosition && sceneGraph.setWorldRotation && sceneGraph.setWorldScale) {
    sceneGraph.setWorldPosition(entity.id, { ...transform.position });
    sceneGraph.setWorldRotation(entity.id, { ...transform.rotation });
    sceneGraph.setWorldScale(entity.id, { ...transform.scale });
  } else {
    entity.setPosition({ ...transform.position });
    entity.setRotation({ ...transform.rotation });
    entity.setScale({ ...transform.scale });
  }
}

function transformsEqual(left: EntityTransformRecord['before'], right: EntityTransformRecord['before']): boolean {
  const fields: Array<keyof EntityTransformRecord['before']> = ['position', 'rotation', 'scale'];
  return fields.every((field) => ['x', 'y', 'z'].every((axis) => {
    const key = axis as keyof typeof left.position;
    return Math.abs(left[field][key] - right[field][key]) <= 1e-6;
  }));
}

export class TransformEntityCommand implements EditorCommandAction {
  readonly label: string;
  private readonly entities: EntityTransformRecord[];
  constructor(
    label: string,
    entities: EntityTransformRecord[],
    private readonly services: EditorEntityCommandServices,
  ) {
    this.label = label;
    this.entities = entities.filter((record) => !transformsEqual(record.before, record.after));
  }

  undo(): void { this.apply(this.entities.map((record) => record.before)); }
  redo(): void { this.apply(this.entities.map((record) => record.after)); }

  isEmpty(): boolean {
    return this.entities.length === 0;
  }

  private apply(transforms: Array<EntityTransformRecord['before']>): void {
    this.entities.forEach((record, index) => {
      const entity = this.services.entityManager.getEntity(record.id);
      if (!entity) return;
      applyTransform(entity, transforms[index], this.services.sceneGraph);
      this.services.entityRenderer?.syncEntity(entity);
    });
    this.services.selection?.setSelectedIds(
      this.entities.map((record) => record.id).filter((id) => !!this.services.entityManager.getEntity(id)),
    );
  }
}

function restoreEntityData(data: EntityData, services: EditorEntityCommandServices, parentId: string | null): Entity | null {
  const existing = services.entityManager.getEntity(data.id);
  if (existing) return existing;
  const entity = services.entityManager.createEntityFromData(cloneEntityData(data), data.id);
  if (parentId) services.sceneGraph?.addChild(parentId, entity.id);
  services.onEntityRestored?.(entity);
  services.entityRenderer?.syncEntity(entity);
  syncPhysicsBody(entity, services.physicsSystem);
  return entity;
}

function removeEntityData(id: string, services: EditorEntityCommandServices): void {
  services.physicsSystem?.removeBody?.(id);
  const entity = services.entityManager.getEntity(id);
  if (entity) services.entityManager.destroyEntity(entity);
}

function syncPhysicsBody(entity: Entity, physicsSystem?: PhysicsSystemFacade | null): void {
  if (!physicsSystem) return;
  const collider = entity.getComponent('collider')?.data as {
    shape?: string;
    size?: { width?: number; height?: number; depth?: number; radius?: number };
    isTrigger?: boolean;
  } | undefined;
  if (!collider) {
    physicsSystem.removeBody?.(entity.id);
    return;
  }
  const size = collider.size ?? {};
  const isSphere = collider.shape === 'sphere';
  physicsSystem.addBody?.(entity.id, {
    shape: isSphere ? 'sphere' : 'aabb',
    halfExtents: isSphere ? undefined : {
      x: Math.max(0.005, Number(size.width ?? 1) * 0.5),
      y: Math.max(0.005, Number(size.height ?? 1) * 0.5),
      z: Math.max(0.005, Number(size.depth ?? 1) * 0.5),
    },
    radius: isSphere ? Math.max(0.01, Number(size.radius ?? 0.5)) : undefined,
    layer: collider.isTrigger ? 'trigger' : 'environment',
    isStatic: true,
    isTrigger: collider.isTrigger === true,
    isSensor: collider.isTrigger === true,
  });
}

export class DeleteEntityCommand implements EditorCommandAction {
  readonly label: string;
  private readonly data: EntityData;
  private readonly services: EditorEntityCommandServices;
  private readonly parentId: string | null;

  constructor(data: EntityData, services: EditorEntityCommandServices, label = `Delete ${data.type}`, parentId?: string | null) {
    this.label = label;
    this.data = cloneEntityData(data);
    this.services = services;
    this.parentId = parentId === undefined ? services.sceneGraph?.getParent(data.id) ?? null : parentId;
  }

  undo(): void {
    if (restoreEntityData(this.data, this.services, this.parentId)) this.services.selection?.setSelectedIds([this.data.id]);
  }
  redo(): void {
    removeEntityData(this.data.id, this.services);
    this.services.selection?.setSelectedIds([]);
  }
}

/**
 * One terrain stroke = one undo step. The tool snapshots vertex-Y heights at
 * stroke start; `applyHeights` writes a heightfield back into the geometry
 * (and recomputes normals/bounds + persists). Before the pen had NO undo:
 * pointer-up only reset flags while vertices stayed sculpted.
 */
export class TerrainStrokeCommand implements EditorCommandAction {
  readonly label: string;
  private readonly before: readonly number[];
  private readonly after: readonly number[];
  private readonly applyHeights: (heights: readonly number[]) => void;

  constructor(
    before: readonly number[],
    after: readonly number[],
    applyHeights: (heights: readonly number[]) => void,
    label = 'Terrain stroke',
  ) {
    this.label = label;
    this.before = [...before];
    this.after = [...after];
    this.applyHeights = applyHeights;
  }

  undo(): void { this.applyHeights(this.before); }
  redo(): void { this.applyHeights(this.after); }

  isEmpty(): boolean {
    return this.before.length === this.after.length
      && this.before.every((value, index) => Math.abs(value - this.after[index]) <= 1e-6);
  }
}

export interface PixelSnapshot {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** One texture-paint stroke (canvas pixels before/after) as one undo step. */
export class TextureStrokeCommand implements EditorCommandAction {
  readonly label: string;
  private readonly before: PixelSnapshot;
  private readonly after: PixelSnapshot;
  private readonly applySnapshot: (snapshot: PixelSnapshot) => void;

  constructor(
    before: PixelSnapshot,
    after: PixelSnapshot,
    applySnapshot: (snapshot: PixelSnapshot) => void,
    label = 'Texture stroke',
  ) {
    this.label = label;
    this.before = { width: before.width, height: before.height, data: new Uint8ClampedArray(before.data) };
    this.after = { width: after.width, height: after.height, data: new Uint8ClampedArray(after.data) };
    this.applySnapshot = applySnapshot;
  }

  undo(): void { this.applySnapshot(this.before); }
  redo(): void { this.applySnapshot(this.after); }
}

/** Environment/sky/lighting preset change as a reversible command. */
export class UpdateEnvironmentCommand implements EditorCommandAction {
  readonly label: string;
  private readonly before: Record<string, unknown>;
  private readonly after: Record<string, unknown>;
  private readonly applyEnvironment: (environment: Record<string, unknown>) => void;

  constructor(
    before: Record<string, unknown>,
    after: Record<string, unknown>,
    applyEnvironment: (environment: Record<string, unknown>) => void,
    label = 'Update environment',
  ) {
    this.label = label;
    this.before = { ...before };
    this.after = { ...after };
    this.applyEnvironment = applyEnvironment;
  }

  undo(): void { this.applyEnvironment({ ...this.before }); }
  redo(): void { this.applyEnvironment({ ...this.after }); }
}

/**
 * The editor's single command entry point over the existing
 * `EditorCommandHistory`/`UndoRedoSystem` stack (no parallel history).
 * `commit` applies-then-records (doc-first commands); `recordCompleted` is
 * for effects already applied live during a drag/stroke (gizmo, terrain pen).
 */
export class EditorCommandBus {
  constructor(private readonly history: UndoRedoSystem) {}

  commit(action: EditorCommandAction): void {
    this.history.execute(action);
  }

  recordCompleted(action: EditorCommandAction): void {
    this.history.pushCompletedAction(action);
  }

  undo(): boolean { return this.history.undo(); }
  redo(): boolean { return this.history.redo(); }
  canUndo(): boolean { return this.history.snapshot().undoDepth > 0; }
  canRedo(): boolean { return this.history.snapshot().redoDepth > 0; }
}

export class SpawnEntityCommand implements EditorCommandAction {
  readonly label: string;
  private readonly data: EntityData;
  private readonly services: EditorEntityCommandServices;
  private readonly parentId: string | null;

  constructor(data: EntityData, services: EditorEntityCommandServices, label = `Spawn ${data.type}`) {
    this.label = label;
    this.data = cloneEntityData(data);
    this.services = services;
    this.parentId = services.sceneGraph?.getParent(data.id) ?? null;
  }

  undo(): void {
    removeEntityData(this.data.id, this.services);
    this.services.selection?.setSelectedIds([]);
  }
  redo(): void {
    if (restoreEntityData(this.data, this.services, this.parentId)) this.services.selection?.setSelectedIds([this.data.id]);
  }
}
