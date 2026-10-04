import type { Entity, EntityData, Vector3 } from '@engine/1-kernel/core/public-api';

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
