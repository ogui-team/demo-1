import { editorError, editorInfo, editorLog, editorWarn } from './EditorLogger';
import {
  Entity,
  gameBus,
  type EditorComponentPathSegment,
  type EditorEntitySelectionPayload,
  type EditorEntityTransformSnapshot,
  type SystemCapabilities,
  type SystemContext,
} from '@engine/1-kernel/core/public-api';
import { getGlobalSelectionStore } from '../ui/docking/GlobalSelectionStore';

interface SelectionSystemAdapter {
  onSelect(callback: (entityId: string) => void): () => void;
  onDeselect(callback: () => void): () => void;
  getSelected?(): string | null;
}

interface EntityManagerAdapter {
  getEntity(entityId: string): Entity | null | undefined;
  onEntityUpdated(callback: (entity: Entity) => void): () => void;
}

interface EntityRendererAdapter {
  syncEntity?(entity: Entity): void;
  applyEntityMaterialSettings?(entityId: string, settings: Record<string, unknown>): void;
}

interface PhysicsSystemAdapter {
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

export interface ComponentInspectorConfig {
  selectionSystem: SelectionSystemAdapter;
  entityManager: EntityManagerAdapter;
  enableLogging?: boolean;
}

type EditableSource = 'ui' | 'editor_inspector' | 'system';

export class ComponentInspector {
  private selectionSystem: SelectionSystemAdapter;
  private entityManager: EntityManagerAdapter;
  private readonly enableLogging: boolean;
  private readonly lifecycleDisposers: Array<() => void> = [];
  private systemContext: SystemContext | null = null;
  private selectedEntityId: string | null = null;
  /**
   * Signature of the last payload actually published.
   *
   * WHY THIS EXISTS
   * ---------------
   * `EntityManager.onEntityUpdated` is not an edit notification — it fires for
   * EVERY active entity on EVERY frame, from `EntityManager.update()`. The
   * subscription above therefore re-published the selection sixty times a
   * second while anything was selected, and every consumer that treats
   * `EDITOR_ENTITY_SELECTED` as "the inspector should refresh" rebuilt its DOM at
   * that rate. The InspectorPanel's number field was destroyed and recreated
   * between two keystrokes, so a value could never be typed; its sliders were
   * recreated mid-drag.
   *
   * The transform deliberately does NOT take part in the signature: a gizmo drag
   * changes it many times a second, and the inspector tracks the live transform
   * from the entity itself (one Set read per frame) rather than by rebuilding.
   * What is published is the AUTHORED state — the components — and that only
   * changes when something actually edits them.
   */
  private lastPublishedSignature: string | null = null;

  constructor(config: ComponentInspectorConfig) {
    this.selectionSystem = config.selectionSystem;
    this.entityManager = config.entityManager;
    this.enableLogging = config.enableLogging ?? false;

    this.lifecycleDisposers.push(
      this.selectionSystem.onSelect((entityId) => this.handleSelection(entityId)),
      this.selectionSystem.onDeselect(() => this.handleDeselection()),
      this.entityManager.onEntityUpdated((entity) => {
        if (entity.id !== this.selectedEntityId) return;
        this.handleSelection(entity.id);
      }),
      gameBus.on('EDITOR_UPDATE_COMPONENT', (payload) => {
        this.handleComponentUpdate(
          payload.entityId,
          payload.componentName,
          payload.path,
          payload.value,
          payload.source ?? 'editor_inspector',
        );
      }),
      gameBus.on('ENGINE_RESET', () => this.handleDeselection()),
      gameBus.on('ROUND_TRANSITION', () => this.handleDeselection()),
    );

    const initialSelection = this.selectionSystem.getSelected?.() ?? null;
    if (initialSelection) {
      this.handleSelection(initialSelection);
    }
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    this.entityManager = (ctx.entityManager as EntityManagerAdapter | undefined) ?? this.entityManager;
    this.selectionSystem = (ctx.systems.selectionSystem as SelectionSystemAdapter | undefined) ?? this.selectionSystem;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  destroy(): void {
    while (this.lifecycleDisposers.length > 0) {
      this.lifecycleDisposers.pop()?.();
    }
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  update(_dt: number): void {
    // Selection publishing is event-driven; no per-frame work required.
  }

  getDebugState(): Record<string, unknown> {
    const entity = this.selectedEntityId ? this.entityManager.getEntity(this.selectedEntityId) : null;
    return {
      status: this.selectedEntityId ? 'selected' : 'idle',
      active: true,
      metrics: {
        selectedEntityId: this.selectedEntityId,
        selectedEntityType: entity?.type ?? null,
        componentCount: entity?.getComponents().length ?? 0,
        hasSystemContext: this.systemContext !== null,
      },
    };
  }

  getSelectedEntityId(): string | null {
    return this.selectedEntityId;
  }

  publishCurrentSelection(): boolean {
    if (!this.selectedEntityId) return false;
    // A forced republish: callers use this precisely because they want a fresh
    // payload even though nothing observable changed. The dedupe below is for
    // the per-frame firehose, not for an explicit request.
    this.lastPublishedSignature = null;
    return this.handleSelection(this.selectedEntityId);
  }

  private handleSelection(entityId: string): boolean {
    const entity = this.entityManager.getEntity(entityId);
    if (!entity) {
      this.handleDeselection();
      return false;
    }

    this.selectedEntityId = entity.id;
    const payload = this.buildSelectionPayload(entity);
    const signature = this.selectionSignature(payload);
    if (signature !== null && signature === this.lastPublishedSignature) {
      return true;
    }
    this.lastPublishedSignature = signature;
    getGlobalSelectionStore().setSelection(entity.id, payload);
    gameBus.emit('EDITOR_ENTITY_SELECTED', payload);
    this.log(`Published selection for ${entity.id}`);
    return true;
  }

  /**
   * Everything the panel draws EXCEPT the transform, or null when it cannot be
   * serialized (a component holding a non-plain object). Returning null means
   * "publish anyway": an unserializable payload is a reason to refresh, never a
   * reason to stay silent.
   */
  private selectionSignature(payload: EditorEntitySelectionPayload): string | null {
    try {
      return JSON.stringify({
        entityId: payload.entityId,
        entityType: payload.entityType,
        components: payload.components.filter((component) => component.name !== 'transform'),
      });
    } catch {
      return null;
    }
  }

  private handleDeselection(): void {
    const previousSelection = this.selectedEntityId;
    this.selectedEntityId = null;
    this.lastPublishedSignature = null;
    getGlobalSelectionStore().clear();
    gameBus.emit('EDITOR_ENTITY_DESELECTED', {
      entityId: previousSelection,
      timestamp: Engine.time.now(),
    });
  }

  private buildSelectionPayload(entity: Entity): EditorEntitySelectionPayload {
    return {
      entityId: entity.id,
      entityType: entity.type,
      transform: this.readTransform(entity),
      components: entity.getComponents().map((component) => ({
        name: component.name,
        data: normalizeEditorValue(component.data),
      })),
      selectedAt: Engine.time.now(),
    };
  }

  private readTransform(entity: Entity): EditorEntityTransformSnapshot {
    return {
      position: entity.getPosition(),
      rotation: entity.getRotation(),
      scale: entity.getScale(),
    };
  }

  private handleComponentUpdate(
    entityId: string,
    componentName: string,
    path: EditorComponentPathSegment[] | string,
    nextValue: unknown,
    source: EditableSource,
  ): boolean {
    const entity = this.entityManager.getEntity(entityId);
    const normalizedPath = normalizeEditorPath(path);
    if (!entity) {
      this.emitUpdateFailed(entityId, componentName, normalizedPath, 'Entity not found', source);
      return false;
    }

    if (componentName === 'transform') {
      return this.tryApplyTransformUpdate(entity, normalizedPath, nextValue, source);
    }

    if (componentName === 'blockout') {
      return this.tryApplyBlockoutUpdate(entity, normalizedPath, nextValue, source);
    }

    const component = entity.getComponent(componentName);
    if (!component) {
      // The inspector may need to CREATE a component (e.g. adding behaviour
      // data to a plain prefab that has none). Only the components the editor
      // explicitly author may be created this way; everything else still
      // fails loudly instead of silently materializing an empty component.
      if (source === 'editor_inspector' && this.isCreatableComponent(componentName)) {
        if (!this.tryCreateComponent(entity, componentName, normalizedPath, nextValue, source)) {
          this.emitUpdateFailed(entityId, componentName, normalizedPath, 'Component not found', source);
          return false;
        }
        return true;
      }
      this.emitUpdateFailed(entityId, componentName, normalizedPath, 'Component not found', source);
      return false;
    }

    if (this.tryApplySpecialCase(entity, componentName, normalizedPath, nextValue, source)) {
      return true;
    }

    if (componentName === 'render' && source === 'editor_inspector') {
      const result = applyComponentValue(component, normalizedPath, nextValue);
      if (!result.ok) {
        this.emitUpdateFailed(entityId, componentName, normalizedPath, result.reason, source);
        return false;
      }
      const entityRenderer = this.systemContext?.systems.entityRenderer as EntityRendererAdapter | undefined;
      if (entityRenderer?.applyEntityMaterialSettings) {
        // Material-only edits mutate the loaded GLTF PBR material in place.
        // Re-synchronizing the entity would dispose and rebuild the imported
        // scene, dropping its texture maps until the asynchronous asset reload.
        entityRenderer.applyEntityMaterialSettings(entity.id, component.data as Record<string, unknown>);
      } else {
        this.syncEntity(entity);
      }
      this.emitUpdateSucceeded(entity, componentName, normalizedPath, result.previousValue, result.nextValue, source);
      return true;
    }

    const result = applyComponentValue(component, normalizedPath, nextValue);
    if (!result.ok) {
      this.emitUpdateFailed(entityId, componentName, normalizedPath, result.reason, source);
      return false;
    }

    entity.touch();
    this.syncEntity(entity);
    this.emitUpdateSucceeded(entity, componentName, normalizedPath, result.previousValue, result.nextValue, source);
    return true;
  }

  private tryApplyBlockoutUpdate(
    entity: Entity,
    path: EditorComponentPathSegment[],
    rawValue: unknown,
    source: EditableSource,
  ): boolean {
    if (!isPlainObject(rawValue)) {
      this.emitUpdateFailed(entity.id, 'blockout', path, 'Blockout updates require an object payload', source);
      return false;
    }

    const form = rawValue.form;
    const collisionMode = rawValue.collisionMode;
    const triggerType = rawValue.triggerType;
    if (form !== 'box' && form !== 'cylinder' && form !== 'wedge') {
      this.emitUpdateFailed(entity.id, 'blockout', path, 'Unsupported blockout form', source);
      return false;
    }
    if (collisionMode !== 'solid' && collisionMode !== 'trigger' && collisionMode !== 'none') {
      this.emitUpdateFailed(entity.id, 'blockout', path, 'Unsupported collision mode', source);
      return false;
    }
    if (triggerType !== 'Checkpoint' && triggerType !== 'KillZone' && triggerType !== 'JumpPad' && triggerType !== 'CustomEvent') {
      this.emitUpdateFailed(entity.id, 'blockout', path, 'Unsupported trigger type', source);
      return false;
    }

    const width = readPositiveDimension(rawValue.width, 0.01);
    const height = readPositiveDimension(rawValue.height, 0.01);
    const depth = readPositiveDimension(rawValue.depth, 0.01);
    if (width === null || height === null || depth === null) {
      this.emitUpdateFailed(entity.id, 'blockout', path, 'Dimensions must be finite positive numbers', source);
      return false;
    }

    const previousValue = this.readBlockoutState(entity);
    const renderComponent = entity.getComponent('render');
    if (!renderComponent) {
      this.emitUpdateFailed(entity.id, 'blockout', path, 'Blockout requires a render component', source);
      return false;
    }
    const renderData = renderComponent.data as {
      meshType?: string;
      geometry?: Record<string, unknown>;
      [key: string]: unknown;
    };
    renderData.meshType = form;
    renderData.geometry = {
      ...(renderData.geometry ?? {}),
      width,
      height,
      depth,
      radiusTop: form === 'cylinder' ? Math.min(width, depth) * 0.5 : undefined,
      radiusBottom: form === 'cylinder' ? Math.min(width, depth) * 0.5 : undefined,
    };

    if (collisionMode === 'none') {
      entity.removeComponent('collider');
      entity.removeComponent('triggerVolume');
      this.removePhysicsBody(entity);
    } else {
      const colliderComponent = entity.getComponent('collider');
      const colliderData = colliderComponent?.data as Record<string, any> | undefined;
      if (colliderData) {
        colliderData.shape = 'box';
        colliderData.size = { width, height, depth };
        colliderData.isTrigger = collisionMode === 'trigger';
        colliderData.isStatic = true;
        colliderData.layer = collisionMode === 'trigger' ? 'trigger' : 'environment';
      } else {
        entity.addComponent({
          name: 'collider',
          data: {
            type: 'collider',
            shape: 'box',
            size: { width, height, depth },
            offset: { x: 0, y: 0, z: 0 },
            isTrigger: collisionMode === 'trigger',
            isStatic: true,
            layer: collisionMode === 'trigger' ? 'trigger' : 'environment',
          },
        });
      }

      if (collisionMode === 'trigger') {
        const triggerComponent = entity.getComponent('triggerVolume');
        const triggerData = triggerComponent?.data as Record<string, any> | undefined;
        if (triggerData) {
          triggerData.size = { x: width, y: height, z: depth };
          triggerData.enabled = rawValue.enabled !== false;
          triggerData.triggerType = triggerType;
          triggerData.customEvent = typeof rawValue.customEvent === 'string' ? rawValue.customEvent : 'trigger.custom';
          triggerData.impulse = readPositiveNumber(rawValue.impulse, 12);
        } else {
          entity.addComponent({
            name: 'triggerVolume',
            data: {
              type: 'triggerVolume',
              size: { x: width, y: height, z: depth },
              enabled: rawValue.enabled !== false,
              tags: [],
              triggerType,
              customEvent: typeof rawValue.customEvent === 'string' ? rawValue.customEvent : 'trigger.custom',
              impulse: readPositiveNumber(rawValue.impulse, 12),
            },
          });
        }
      } else {
        entity.removeComponent('triggerVolume');
      }
      this.syncPhysicsBody(entity);
    }

    entity.touch();
    this.syncEntity(entity);
    const nextValue = this.readBlockoutState(entity);
    this.emitUpdateSucceeded(entity, 'blockout', path, previousValue, nextValue, source);
    return true;
  }

  private readBlockoutState(entity: Entity): Record<string, unknown> {
    const renderData = entity.getComponent('render')?.data as {
      meshType?: string;
      geometry?: { width?: number; height?: number; depth?: number };
    } | undefined;
    const colliderData = entity.getComponent('collider')?.data as { isTrigger?: boolean } | undefined;
    const triggerData = entity.getComponent('triggerVolume')?.data as {
      triggerType?: 'Checkpoint' | 'KillZone' | 'JumpPad' | 'CustomEvent';
      customEvent?: string;
      impulse?: number;
      enabled?: boolean;
    } | undefined;
    const width = Number(renderData?.geometry?.width ?? 1);
    const height = Number(renderData?.geometry?.height ?? 1);
    const depth = Number(renderData?.geometry?.depth ?? 1);
    const form = renderData?.meshType === 'cylinder' || renderData?.meshType === 'wedge' ? renderData.meshType : 'box';
    return {
      form,
      width,
      height,
      depth,
      collisionMode: !colliderData ? 'none' : colliderData.isTrigger ? 'trigger' : 'solid',
      triggerType: triggerData?.triggerType ?? 'CustomEvent',
      customEvent: triggerData?.customEvent ?? 'trigger.custom',
      impulse: triggerData?.impulse ?? 12,
      enabled: triggerData?.enabled !== false,
    };
  }

  private syncPhysicsBody(entity: Entity): void {
    const physics = this.getPhysicsSystem();
    if (!physics) return;
    const collider = entity.getComponent('collider')?.data as {
      shape?: string;
      size?: { width?: number; height?: number; depth?: number; radius?: number };
      isTrigger?: boolean;
    } | undefined;
    if (!collider) {
      this.removePhysicsBody(entity);
      return;
    }
    const size = collider.size ?? {};
    const radius = Math.max(0.01, Number(size.radius ?? 0.5));
    const isSphere = collider.shape === 'sphere';
    physics.addBody?.(entity.id, {
      shape: isSphere ? 'sphere' : 'aabb',
      halfExtents: isSphere ? undefined : {
        x: Math.max(0.005, Number(size.width ?? 1) * 0.5),
        y: Math.max(0.005, Number(size.height ?? 1) * 0.5),
        z: Math.max(0.005, Number(size.depth ?? 1) * 0.5),
      },
      radius: isSphere ? radius : undefined,
      layer: collider.isTrigger ? 'trigger' : 'environment',
      isStatic: true,
      isTrigger: collider.isTrigger === true,
      isSensor: collider.isTrigger === true,
    });
  }

  private removePhysicsBody(entity: Entity): void {
    this.getPhysicsSystem()?.removeBody?.(entity.id);
  }

  private getPhysicsSystem(): PhysicsSystemAdapter | null {
    const context = this.systemContext;
    if (!context) return null;
    return (
      context.resolveSystem?.('physicsSystem') as PhysicsSystemAdapter | null
      ?? context.systems.physicsSystem as PhysicsSystemAdapter | null
      ?? context.resolveSystem?.('physics') as PhysicsSystemAdapter | null
      ?? context.systems.physics as PhysicsSystemAdapter | null
      ?? null
    );
  }

  /**
   * Components the inspector is allowed to create on demand. Kept explicit so a
   * typo in a component name can never spawn a junk component on an entity.
   */
  private isCreatableComponent(componentName: string): boolean {
    return componentName === 'objectBehavior'
      || componentName === 'health'
      || componentName === 'spawnPoint'
      || componentName === 'triggerVolume'
      || componentName === 'collider';
  }

  /**
   * Default shape for components the editor may create. Creating a component
   * from a single edited field (e.g. setting `team`) would otherwise leave the
   * rest of the data undefined and break every other reader of it.
   */
  private getComponentCreationDefaults(componentName: string): Record<string, unknown> | null {
    switch (componentName) {
      case 'objectBehavior':
        return { type: 'objectBehavior', effects: [] };
      case 'spawnPoint':
        return {
          type: 'spawnPoint',
          team: 'neutral',
          weight: 1,
          radius: 1.5,
          modeFilter: [],
          enabled: true,
        };
      case 'health':
        return { maxHp: 100, armor: 0 };
      case 'triggerVolume':
        return {
          type: 'triggerVolume',
          size: { x: 1, y: 1, z: 1 },
          enabled: true,
          tags: [],
          triggerType: 'CustomEvent',
          customEvent: 'trigger.custom',
          impulse: 12,
        };
      case 'collider':
        return {
          type: 'collider',
          shape: 'box',
          size: { width: 1, height: 1, depth: 1 },
          offset: { x: 0, y: 0, z: 0 },
          isTrigger: false,
          isStatic: false,
          layer: 0,
        };
      default:
        return null;
    }
  }

  /**
   * Creates `componentName` on the entity and seeds it from the update payload.
   * The payload must be a plain object; it is merged onto the component's
   * default shape so a single edited field never produces a partial component.
   */
  private tryCreateComponent(
    entity: Entity,
    componentName: string,
    path: EditorComponentPathSegment[],
    nextValue: unknown,
    source: EditableSource,
  ): boolean {
    if (!isPlainObject(nextValue)) {
      this.emitUpdateFailed(entity.id, componentName, path, 'Component creation requires an object payload', source);
      return false;
    }

    const defaults = this.getComponentCreationDefaults(componentName) ?? {};
    // path may point at a nested field (e.g. ['spawnPoint','team']); in that
    // case seed just that field on top of the defaults.
    const patch = path.length > 0
      ? { [String(path[0])]: nextValue }
      : nextValue;

    entity.addComponent({
      name: componentName,
      data: { ...defaults, ...patch } as Record<string, unknown>,
    });
    entity.touch();
    this.syncEntity(entity);
    this.emitUpdateSucceeded(entity, componentName, path, undefined, nextValue, source);
    return true;
  }

  private tryApplySpecialCase(
    entity: Entity,
    componentName: string,
    path: EditorComponentPathSegment[],
    nextValue: unknown,
    source: EditableSource,
  ): boolean {
    if (componentName !== 'ai' || path.length !== 1 || path[0] !== 'state' || typeof nextValue !== 'string') {
      return false;
    }

    const previousValue = normalizeEditorValue(entity.getComponent(componentName)?.data?.state);
    gameBus.emit('AI_BEHAVIOR_STATE_SET_REQUESTED', {
      entityId: entity.id,
      state: nextValue,
      source: 'editor_inspector',
    });

    entity.touch();
    this.syncEntity(entity);
    this.emitUpdateSucceeded(entity, componentName, path, previousValue, nextValue, source);
    return true;
  }
  private tryApplyTransformUpdate(
    entity: Entity,
    path: EditorComponentPathSegment[],
    nextValue: unknown,
    source: EditableSource,
  ): boolean {
    if (path.length === 0) {
      return false;
    }

    const field = String(path[0]);
    if (!['position', 'rotation', 'scale'].includes(field)) {
      return false;
    }

    if (path.length === 1) {
      if (!isPlainObject(nextValue)) {
        return false;
      }
      const vector = nextValue as { x?: number; y?: number; z?: number };
      const previousValue = normalizeEditorValue(entity.getTransform()[field as 'position' | 'rotation' | 'scale']);
      if (field === 'position') {
        entity.setPosition({
          x: typeof vector.x === 'number' ? vector.x : entity.getPosition().x,
          y: typeof vector.y === 'number' ? vector.y : entity.getPosition().y,
          z: typeof vector.z === 'number' ? vector.z : entity.getPosition().z,
        });
      } else if (field === 'rotation') {
        entity.setRotation({
          x: typeof vector.x === 'number' ? vector.x : entity.getRotation().x,
          y: typeof vector.y === 'number' ? vector.y : entity.getRotation().y,
          z: typeof vector.z === 'number' ? vector.z : entity.getRotation().z,
        });
      } else {
        entity.setScale({
          x: typeof vector.x === 'number' ? vector.x : entity.getScale().x,
          y: typeof vector.y === 'number' ? vector.y : entity.getScale().y,
          z: typeof vector.z === 'number' ? vector.z : entity.getScale().z,
        });
      }
      entity.touch();
      this.syncEntity(entity);
      this.emitUpdateSucceeded(entity, 'transform', path, previousValue, nextValue, source);
      return true;
    }

    if (path.length === 2 && typeof path[1] === 'string') {
      const axis = String(path[1]);
      if (!['x', 'y', 'z'].includes(axis)) {
        return false;
      }
      if (typeof nextValue !== 'number') {
        return false;
      }

      const current = field === 'position'
        ? entity.getPosition()
        : field === 'rotation'
          ? entity.getRotation()
          : entity.getScale();
      const previousValue = current[axis as 'x' | 'y' | 'z'];
      const updated = { ...current, [axis]: nextValue };

      if (field === 'position') {
        entity.setPosition(updated);
      } else if (field === 'rotation') {
        entity.setRotation(updated);
      } else {
        entity.setScale(updated);
      }

      entity.touch();
      this.syncEntity(entity);
      this.emitUpdateSucceeded(entity, 'transform', path, previousValue, nextValue, source);
      return true;
    }

    return false;
  }
  private syncEntity(entity: Entity): void {
    const entityRenderer = this.systemContext?.systems.entityRenderer as EntityRendererAdapter | undefined;
    entityRenderer?.syncEntity?.(entity);
    if (entity.hasComponent('collider') || entity.hasComponent('triggerVolume')) {
      this.syncPhysicsBody(entity);
    }
  }

  private emitUpdateSucceeded(
    entity: Entity,
    componentName: string,
    path: EditorComponentPathSegment[],
    previousValue: unknown,
    nextValue: unknown,
    source: EditableSource,
  ): void {
    gameBus.emit('EDITOR_COMPONENT_UPDATED', {
      entityId: entity.id,
      componentName,
      path,
      previousValue,
      value: nextValue,
      source,
      timestamp: Engine.time.now(),
    });

    gameBus.emit('stateMutation', {
      source: 'ComponentInspector',
      path: formatMutationPath(entity.id, componentName, path),
      changedCount: 1,
    });

    if (this.selectedEntityId === entity.id && source !== 'editor_inspector') {
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        window.requestAnimationFrame(() => this.handleSelection(entity.id));
      } else {
        Promise.resolve().then(() => this.handleSelection(entity.id));
      }
    }
  }

  private emitUpdateFailed(
    entityId: string,
    componentName: string,
    path: EditorComponentPathSegment[],
    reason: string,
    source: EditableSource,
  ): void {
    gameBus.emit('EDITOR_COMPONENT_UPDATE_FAILED', {
      entityId,
      componentName,
      path,
      reason,
      source,
      timestamp: Engine.time.now(),
    });
  }

  private log(message: string): void {
    if (!this.enableLogging) return;
    editorLog(`[ComponentInspector] ${message}`);
  }
}

function formatMutationPath(entityId: string, componentName: string, path: EditorComponentPathSegment[]): string {
  if (path.length === 0) {
    return `entities.${entityId}.components.${componentName}`;
  }
  const suffix = path
    .map((segment) => (typeof segment === 'number' ? `[${segment}]` : `.${segment}`))
    .join('');
  return `entities.${entityId}.components.${componentName}${suffix}`;
}

function readPositiveNumber(value: unknown, fallback: number): number {
  const numeric = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : fallback;
}

function readPositiveDimension(value: unknown, fallback: number): number | null {
  const numeric = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
}

function normalizeEditorPath(path: EditorComponentPathSegment[] | string): EditorComponentPathSegment[] {
  if (Array.isArray(path)) {
    return path.slice();
  }

  const trimmed = (typeof path === 'string' ? path : '').trim();
  if (!trimmed) return [];

  return trimmed
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .filter(Boolean)
    .map((segment) => (/^\d+$/.test(segment) ? Number(segment) : segment));
}

function applyComponentValue(
  component: { data: Record<string, any> },
  path: EditorComponentPathSegment[],
  rawValue: unknown,
): { ok: true; previousValue: unknown; nextValue: unknown } | { ok: false; reason: string } {
  const nextValue = cloneWritableValue(rawValue);

  if (path.length === 0) {
    if (!isPlainObject(nextValue)) {
      return { ok: false, reason: 'Root component updates require an object payload' };
    }
    const previousValue = normalizeEditorValue(component.data);
    component.data = nextValue as Record<string, any>;
    return { ok: true, previousValue, nextValue: normalizeEditorValue(component.data) };
  }

  let target: any = component.data;
  for (let index = 0; index < path.length - 1; index += 1) {
    const segment = path[index];
    const nextSegment = path[index + 1];

    if (Array.isArray(target)) {
      if (typeof segment !== 'number') {
        return { ok: false, reason: `Invalid array access at segment ${String(segment)}` };
      }
      if (target[segment] == null) {
        target[segment] = typeof nextSegment === 'number' ? [] : {};
      }
      if (typeof target[segment] !== 'object') {
        return { ok: false, reason: `Cannot descend into non-object value at index ${segment}` };
      }
      target = target[segment];
      continue;
    }

    if (!isObjectLike(target)) {
      return { ok: false, reason: `Cannot descend into non-object segment ${String(segment)}` };
    }

    const key = String(segment);
    if (target[key] == null) {
      target[key] = typeof nextSegment === 'number' ? [] : {};
    }
    if (!isObjectLike(target[key])) {
      return { ok: false, reason: `Cannot descend into non-object value at key ${key}` };
    }
    target = target[key];
  }

  const leaf = path[path.length - 1];
  if (Array.isArray(target)) {
    if (typeof leaf !== 'number') {
      return { ok: false, reason: `Invalid array leaf access at segment ${String(leaf)}` };
    }
    const previousValue = normalizeEditorValue(target[leaf]);
    target[leaf] = nextValue;
    return { ok: true, previousValue, nextValue: normalizeEditorValue(target[leaf]) };
  }

  if (!isObjectLike(target)) {
    return { ok: false, reason: `Cannot write leaf ${String(leaf)} into non-object target` };
  }

  const key = String(leaf);
  const previousValue = normalizeEditorValue(target[key]);
  target[key] = nextValue;
  return { ok: true, previousValue, nextValue: normalizeEditorValue(target[key]) };
}

function normalizeEditorValue(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value == null) return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (Array.isArray(value)) {
    return value.map((entry) => normalizeEditorValue(entry, seen));
  }

  if (value instanceof Map) {
    return Object.fromEntries(
      [...value.entries()].map(([key, entry]) => [String(key), normalizeEditorValue(entry, seen)]),
    );
  }

  if (value instanceof Set) {
    return [...value].map((entry) => normalizeEditorValue(entry, seen));
  }

  if (!isPlainObject(value) && !hasNumericVectorShape(value)) {
    return String(value);
  }

  if (seen.has(value as object)) {
    return '[Circular]';
  }
  seen.add(value as object);

  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    const normalized = normalizeEditorValue(entry, seen);
    if (normalized !== undefined) {
      result[key] = normalized;
    }
  }
  seen.delete(value as object);
  return result;
}

function cloneWritableValue(value: unknown): unknown {
  if (value == null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'bigint') return Number(value);
  if (value instanceof Date) return new Date(value.getTime()).toISOString();
  if (Array.isArray(value)) return value.map((entry) => cloneWritableValue(entry));
  if (value instanceof Map) {
    return Object.fromEntries([...value.entries()].map(([key, entry]) => [String(key), cloneWritableValue(entry)]));
  }
  if (value instanceof Set) {
    return [...value].map((entry) => cloneWritableValue(entry));
  }
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, cloneWritableValue(entry)]),
    );
  }
  if (hasNumericVectorShape(value)) {
    return {
      ...('x' in (value as Record<string, unknown>) ? { x: cloneWritableValue((value as Record<string, unknown>).x) } : {}),
      ...('y' in (value as Record<string, unknown>) ? { y: cloneWritableValue((value as Record<string, unknown>).y) } : {}),
      ...('z' in (value as Record<string, unknown>) ? { z: cloneWritableValue((value as Record<string, unknown>).z) } : {}),
      ...('w' in (value as Record<string, unknown>) ? { w: cloneWritableValue((value as Record<string, unknown>).w) } : {}),
    };
  }
  return value;
}

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isObjectLike(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasNumericVectorShape(value: unknown): value is Record<string, unknown> {
  if (!isObjectLike(value)) return false;
  const keys = ['x', 'y', 'z', 'w'];
  return keys.some((key) => key in value && typeof (value as Record<string, unknown>)[key] === 'number');
}
