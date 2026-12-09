import { editorError, editorInfo, editorLog, editorWarn } from './EditorLogger';
import {
  Entity,
  gameBus,
  type Component,
  type SystemCapabilities,
  type SystemContext,
  type Transform,
  type Vector3,
} from '@engine/1-kernel/core/public-api';
import { stripTransientAIControllerState, type AIControllerComponent } from '../../2-systems/gameplay/game/components/AIControllerComponent';

type SceneEntityKind = 'prefab' | 'whitebox' | 'triggerVolume' | 'light' | 'entity';

/**
 * How many entities to deserialize per batch before yielding to the main
 * thread. Keeps scene restore from freezing the editor for a frame.
 */
const DESERIALIZE_BATCH_SIZE = 64;

function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

interface EntityManagerAdapter {
  getEntities(): Entity[];
  createEntity(type: string, transform?: Partial<Transform>): Entity;
  createEntityFromData?(data: {
    id: string;
    type: string;
    active: boolean;
    transform: Transform;
    components: Record<string, Component>;
  }, preferredId?: string): Entity;
  destroyEntity(idOrEntity: string | Entity): boolean;
}

interface EntityRendererAdapter {
  syncEntity(entity: Entity): void;
}

interface PrefabPlacementAdapter {
  placePrefab(
    prefabIdOrEntityType: string,
    options?: {
      position?: Vector3;
      rotation?: Vector3;
      scale?: Vector3;
      source?: 'ui' | 'paint' | 'system';
      entityType?: string;
      authority?: 'local' | 'replicated';
      skipAuthoritySync?: boolean;
      entityId?: string;
      preservePlacementState?: boolean;
    },
  ): Entity | null;
  finalizePlacedEntity(entity: Entity, options?: { entityType?: string; authority?: 'local' | 'replicated'; skipAuthoritySync?: boolean }): void;
}

interface PrefabSystemAdapter {
  remove?(entityId: string): boolean;
}

interface WorldObjectAuthorityAdapter {
  getAuthorityIdForLocalEntity?(entityId: string): string | null;
  sendRemovedAuthority?(authorityId: string): void;
}

export interface SerializedSceneEntity {
  sourceEntityId: string;
  kind: SceneEntityKind;
  entityType: string;
  prefabId?: string | null;
  authority: 'local' | 'replicated';
  transform: {
    position: Vector3;
    rotation: Vector3;
    scale: Vector3;
  };
  components: Record<string, Record<string, unknown>>;
}

export interface SerializedSceneMap {
  version: 'editor-scene-v1';
  savedAt: number;
  entityCount: number;
  entities: SerializedSceneEntity[];
}

export interface SceneSerializationSystemConfig {
  entityManager: EntityManagerAdapter;
  entityRenderer: EntityRendererAdapter;
  prefabPlacementSystem: PrefabPlacementAdapter;
  prefabSystem?: PrefabSystemAdapter | null;
  worldObjectAuthorityService?: WorldObjectAuthorityAdapter | null;
  enableLogging?: boolean;
}

export interface DeserializeSceneOptions {
  authority?: 'local' | 'replicated';
  skipAuthoritySync?: boolean;
}

export class SceneSerializationSystem {
  private readonly entityManager: EntityManagerAdapter;
  private readonly entityRenderer: EntityRendererAdapter;
  private readonly prefabPlacementSystem: PrefabPlacementAdapter;
  private readonly prefabSystem: PrefabSystemAdapter | null;
  private readonly worldObjectAuthorityService: WorldObjectAuthorityAdapter | null;
  private readonly enableLogging: boolean;
  private systemContext: SystemContext | null = null;

  constructor(config: SceneSerializationSystemConfig) {
    this.entityManager = config.entityManager;
    this.entityRenderer = config.entityRenderer;
    this.prefabPlacementSystem = config.prefabPlacementSystem;
    this.prefabSystem = config.prefabSystem ?? null;
    this.worldObjectAuthorityService = config.worldObjectAuthorityService ?? null;
    this.enableLogging = config.enableLogging ?? false;
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  update(_dt: number): void {
    // Scene persistence is command-driven.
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
    const entities = this.collectSerializableEntities();
    return {
      status: 'active',
      active: true,
      metrics: {
        serializableEntities: entities.length,
        hasSystemContext: this.systemContext !== null,
      },
    };
  }

  serializeEntities(): SerializedSceneEntity[] {
    return this.collectSerializableEntities()
      .map((entity) => this.serializeEntity(entity))
      .sort(compareSceneEntries);
  }

  serializeScene(format: 'object'): SerializedSceneMap;
  serializeScene(format: 'string'): string;
  serializeScene(format: 'object' | 'string' = 'object'): SerializedSceneMap | string {
    const map = this.buildSceneMap();
    gameBus.emit('persistenceLifecycle', {
      action: 'serialize',
      success: true,
      entitiesCreated: map.entityCount,
    });

    return format === 'string'
      ? JSON.stringify(map, null, 2)
      : map;
  }

  deserializeScene(
    mapData: SerializedSceneMap | string,
    options: DeserializeSceneOptions = {},
  ): { cleared: number; recreated: number } {
    // Parsed before anything is destroyed, and malformed input throws here —
    // with the current scene still intact.
    //
    // `JSON.parse` sat behind `clearScene()`: a truncated save file threw a raw
    // SyntaxError to the caller, and because `editorWarn` is gated behind the
    // editor's debug flag, nothing was reported on screen. The user was left
    // with whatever half-state existed and no message.
    const scene = typeof mapData === 'string'
      ? JSON.parse(mapData) as SerializedSceneMap
      : mapData;

    // The payload is validated before the clear.
    //
    // Clearing first and validating second meant that a payload without an
    // `entities` array destroyed the current scene and recreated nothing from
    // it. A map file saved by a different version, or truncated at the wrong
    // offset, is enough to trigger that — and the loss is unrecoverable, because
    // the entities are gone before the check runs.
    const entries = Array.isArray(scene.entities) ? scene.entities : null;
    if (!entries) {
      gameBus.emit('persistenceLifecycle', {
        action: 'deserialize',
        success: false,
        entitiesCreated: 0,
        reason: 'payload has no entities array',
      });
      throw new Error(
        'Scene payload has no "entities" array. The current scene was left untouched.',
      );
    }
    const cleared = this.clearScene();
    let recreated = 0;

    for (const entry of entries) {
      const recreatedEntity = this.recreateSerializedEntity(entry, options);

      if (recreatedEntity) {
        recreated += 1;
      }
    }

    gameBus.emit('persistenceLifecycle', {
      action: 'deserialize',
      success: true,
      entitiesCreated: recreated,
    });

    this.log(`Deserialized scene with ${recreated} entities`);
    return { cleared, recreated };
  }

  /**
   * Async, batched variant of `deserializeScene` that yields to the main
   * thread between entity batches so a large scene restore never freezes
   * the editor for more than a frame at a time.
   *
   * Production callers (`WorldBuildService.restoreEditorWorldFromBuffer`,
   * `runtimeContentSync`) use this instead of the synchronous `deserializeScene`.
   * Tests continue to call the synchronous method directly.
   */
  async deserializeSceneBatched(
    mapData: SerializedSceneMap | string,
    options: DeserializeSceneOptions = {},
  ): Promise<{ cleared: number; recreated: number }> {
    const scene = typeof mapData === 'string'
      ? JSON.parse(mapData) as SerializedSceneMap
      : mapData;

    const entries = Array.isArray(scene.entities) ? scene.entities : null;
    if (!entries) {
      gameBus.emit('persistenceLifecycle', {
        action: 'deserialize',
        success: false,
        entitiesCreated: 0,
        reason: 'payload has no entities array',
      });
      throw new Error(
        'Scene payload has no "entities" array. The current scene was left untouched.',
      );
    }

    const cleared = this.clearScene();
    let recreated = 0;
    const t0 = performance.now();

    for (let i = 0; i < entries.length; i += DESERIALIZE_BATCH_SIZE) {
      const batch = entries.slice(i, i + DESERIALIZE_BATCH_SIZE);
      for (const entry of batch) {
        // Isolate per-entity failures: one entry that cannot be recreated must
        // not abort the whole sync after `clearScene` has already wiped the
        // scene. Log it (with stack, so the failing site stays pinpointable)
        // and continue with the rest of the map.
        try {
          const recreatedEntity = this.recreateSerializedEntity(entry, options);
          if (recreatedEntity) {
            recreated += 1;
          }
        } catch (error) {
          const stack = error instanceof Error ? error.stack : undefined;
          editorWarn(
            `[SceneSerialization] Failed to recreate entity "${entry.sourceEntityId}" (${entry.entityType}); skipping it${stack ? `\n${stack}` : ''}`,
            { error: error instanceof Error ? error.message : String(error) },
          );
        }
      }
      if (i + DESERIALIZE_BATCH_SIZE < entries.length) {
        await yieldToMain();
      }
    }

    const t1 = performance.now();
    editorInfo(`[EditorPerf] deserializeSceneBatched: ${(t1 - t0).toFixed(0)}ms (${recreated} entities)`);

    gameBus.emit('persistenceLifecycle', {
      action: 'deserialize',
      success: true,
      entitiesCreated: recreated,
    });

    this.log(`Deserialized scene with ${recreated} entities`);
    return { cleared, recreated };
  }

  deserializeEntities(
    entries: SerializedSceneEntity[],
    options: DeserializeSceneOptions = {},
  ): { recreated: number; entityIds: string[] } {
    const entityIds: string[] = [];

    for (const entry of [...entries].sort(compareSceneEntries)) {
      let recreated: Entity | null = null;
      try {
        recreated = this.recreateSerializedEntity(entry, options);
      } catch (error) {
        const stack = error instanceof Error ? error.stack : undefined;
        editorWarn(
          `[SceneSerialization] Failed to recreate entity "${entry.sourceEntityId}" (${entry.entityType}); skipping it${stack ? `\n${stack}` : ''}`,
          { error: error instanceof Error ? error.message : String(error) },
        );
        continue;
      }
      if (!recreated) continue;
      entityIds.push(recreated.id);
    }

    return {
      recreated: entityIds.length,
      entityIds,
    };
  }

  clearScene(): number {
    const entities = this.collectSerializableEntities();
    for (const entity of entities) {
      const authorityId = this.worldObjectAuthorityService?.getAuthorityIdForLocalEntity?.(entity.id) ?? null;
      if (authorityId) {
        this.worldObjectAuthorityService?.sendRemovedAuthority?.(authorityId);
      }

      if (entity.hasComponent('prefab')) {
        // Prefab removal can report success while leaving an entity instance alive.
        // Always verify removal and hard-destroy leftovers to avoid clone buildup.
        this.prefabSystem?.remove?.(entity.id);
        const stillExists = this.entityManager.getEntities().some((candidate) => candidate.id === entity.id);
        if (!stillExists) {
          continue;
        }
      }

      this.entityManager.destroyEntity(entity.id);
    }

    this.log(`Cleared ${entities.length} serialized scene entities`);
    return entities.length;
  }

  private buildSceneMap(): SerializedSceneMap {
    const entities = this.serializeEntities();

    const map: SerializedSceneMap = {
      version: 'editor-scene-v1',
      savedAt: Engine.time.now(),
      entityCount: entities.length,
      entities,
    };

    this.log(`Serialized ${entities.length} scene entities`);
    return map;
  }

  private collectSerializableEntities(): Entity[] {
    return this.entityManager.getEntities().filter((entity) => {
      if (!entity.active) return false;
      // Player-attached lights are runtime presentation, not authored lights.
      // Check ownership before generic light/placement opt-in to avoid saving
      // a pawn into the editor buffer on every play exit.
      if (this.isRuntimePlayer(entity.type, (name) => entity.hasComponent(name))) return false;

      const placement = entity.getComponent('editorPlacement')?.data as { serialize?: unknown } | undefined;
      if (placement?.serialize === false) return false;
      if (placement?.serialize === true) return true;
      if (entity.hasComponent('triggerVolume')) return true;
      if (entity.hasComponent('light')) return true;
      // Authored world-object settings (team assignment, effects, interactions)
      // must survive a map save, otherwise every spawn marker loses its team and
      // every placed interactable/door loses its behavior on reload.
      if (entity.hasComponent('spawnPoint')) return true;
      if (entity.hasComponent('objectBehavior')) return true;
      if (entity.hasComponent('interactable')) return true;
      if (entity.hasComponent('health')) return true;
      return false;
    });
  }

  private serializeEntity(entity: Entity): SerializedSceneEntity {
    const placement = entity.getComponent('editorPlacement')?.data as Record<string, unknown> | undefined;
    const prefabData = entity.getComponent('prefab')?.data as { prefabName?: string } | undefined;
    const kind = normalizeSceneEntityKind(placement?.kind, entity, prefabData?.prefabName);
    const authority = placement?.authority === 'replicated' ? 'replicated' : 'local';

    return {
      sourceEntityId: entity.id,
      kind,
      entityType: typeof placement?.entityType === 'string' ? placement.entityType : entity.type,
      prefabId: prefabData?.prefabName ?? (typeof placement?.prefabId === 'string' ? placement.prefabId : null),
      authority,
      transform: {
        position: entity.getPosition(),
        rotation: entity.getRotation(),
        scale: entity.getScale(),
      },
      components: this.serializeComponents(entity),
    };
  }

  private serializeComponents(entity: Entity): Record<string, Record<string, unknown>> {
    const components: Record<string, Record<string, unknown>> = {};

    for (const component of entity.getComponents()) {
      if (component.name === 'aiController') {
        components[component.name] = stripTransientAIControllerState(component.data as AIControllerComponent);
        continue;
      }
      if (component.name === 'foliage') {
        // Preserve foliage component payload while ensuring later deserialization
        // marks it dirty for first-time rendering in the editor.
        components[component.name] = cloneData(component.data) as Record<string, unknown>;
        continue;
      }
      components[component.name] = cloneData(component.data) as Record<string, unknown>;
    }

    return components;
  }

  private isRuntimePlayer(type: string, hasComponent: (name: string) => boolean): boolean {
    return ['player', 'localplayer', 'remoteplayer', 'editorplayermarker'].includes(type.toLowerCase())
      || ['localPlayer', 'remotePlayer', 'dodPlayerAvatar', 'editorPlayerMarker'].some(hasComponent);
  }

  private recreateSerializedEntity(entry: SerializedSceneEntity, options: DeserializeSceneOptions): Entity | null {
    // Also reject entries from buffers saved before runtime light filtering.
    if (this.isRuntimePlayer(entry.entityType, (name) => Boolean(entry.components?.[name]))) return null;
    const resolvedAuthority = options.authority ?? entry.authority;
    const skipAuthoritySync = options.skipAuthoritySync ?? false;
    const position = cloneVector3(entry.transform?.position);
    const rotation = cloneVector3(entry.transform?.rotation);
    const scale = cloneVector3(entry.transform?.scale, { x: 1, y: 1, z: 1 });

    if (entry.kind === 'prefab' && entry.prefabId) {
      const entity = this.prefabPlacementSystem.placePrefab(entry.prefabId, {
        position,
        rotation,
        scale,
        source: 'system',
        entityType: entry.entityType,
        authority: resolvedAuthority,
        skipAuthoritySync,
        entityId: entry.sourceEntityId,
        preservePlacementState: true,
      });
      if (!entity) {
        editorWarn(`[SceneSerialization] Failed to instantiate prefab "${entry.prefabId}" for entity "${entry.sourceEntityId}"`);
        return null;
      }
      // When restored with a preserved id, keep the entity bound to existing
      // snapshot meshes/transforms and avoid re-running placement/pivot
      // normalization that can offset authored geometry. Serialized component
      // data is still applied so editor-authored overrides are not lost.
      if (entity.id !== entry.sourceEntityId) {
        this.applySerializedComponents(entity, entry.components);
        this.warnIfMissingRequiredComponents(entry);
        entity.setPosition(position);
        entity.setRotation(rotation);
        entity.setScale(scale);
        this.entityRenderer.syncEntity(entity);
        // CRITICAL: finalize prefab entities to add editorPlacement component for hierarchy visibility
        this.prefabPlacementSystem.finalizePlacedEntity(entity, {
          entityType: entry.entityType,
          authority: resolvedAuthority,
          skipAuthoritySync,
        });
        this.restoreEditorPlacementMetadata(entity, entry.components.editorPlacement);
      } else {
        this.applySerializedComponents(entity, entry.components);
        this.warnIfMissingRequiredComponents(entry);
        this.restoreEditorPlacementMetadata(entity, entry.components.editorPlacement);
        // Ensure renderer binding/state is current without mutating transform.
        this.entityRenderer.syncEntity(entity);
      }
      return entity;
    }

    if (entry.kind === 'prefab' && !entry.prefabId) {
      editorWarn(`[SceneSerialization] Entity "${entry.sourceEntityId}" is marked kind "prefab" but has no prefabId; falling back to a plain entity`);
    }

    // Preserve source entity IDs for non-prefab recreations when possible so
    // editor restores/scene reloads keep stable identity and avoid unnecessary
    // mesh rebinding churn.
    if (entry.sourceEntityId && typeof this.entityManager.createEntityFromData === 'function') {
      const components: Record<string, Component> = {};
      for (const [name, data] of Object.entries(entry.components ?? {})) {
        components[name] = { name, data: cloneData(data) as Record<string, unknown> };
      }
      try {
        const entity = this.entityManager.createEntityFromData({
          id: entry.sourceEntityId,
          type: entry.entityType,
          active: true,
          transform: { position, rotation, scale },
          components,
        }, entry.sourceEntityId);
        entity.setPosition(position);
        entity.setRotation(rotation);
        entity.setScale(scale);
        this.warnIfMissingRequiredComponents(entry);
        this.entityRenderer.syncEntity(entity);
        this.prefabPlacementSystem.finalizePlacedEntity(entity, {
          entityType: entry.entityType,
          authority: resolvedAuthority,
          skipAuthoritySync,
        });
        this.restoreEditorPlacementMetadata(entity, entry.components.editorPlacement);
        return entity;
      } catch (error) {
        editorWarn(`[SceneSerialization] Failed to recreate entity "${entry.sourceEntityId}" with preserved id; falling back to fresh id`, {
          error: error instanceof Error ? error.message : String(error),
          entityType: entry.entityType,
        });
      }
    }

    const entity = this.entityManager.createEntity(entry.entityType, { position, rotation, scale });
    entity.setPosition(position);
    entity.setRotation(rotation);
    entity.setScale(scale);
    this.applySerializedComponents(entity, entry.components);
    this.warnIfMissingRequiredComponents(entry);
    this.entityRenderer.syncEntity(entity);
    this.prefabPlacementSystem.finalizePlacedEntity(entity, {
      entityType: entry.entityType,
      authority: resolvedAuthority,
      skipAuthoritySync,
    });
    this.restoreEditorPlacementMetadata(entity, entry.components.editorPlacement);
    return entity;
  }

  private restoreEditorPlacementMetadata(entity: Entity, metadata: Record<string, unknown> | undefined): void {
    if (!metadata || typeof metadata !== 'object') return;
    entity.addComponent({ name: 'editorPlacement', data: cloneData(metadata) as Record<string, unknown> });
  }

  private warnIfMissingRequiredComponents(entry: SerializedSceneEntity): void {
    if (entry.kind === 'triggerVolume' || entry.kind === 'light') return;
    // Group/folder entities own no mesh or collider — that is their purpose.
    if (entry.kind === 'entity' && entry.entityType === 'EditorObject_Group') return;
    const hasCollider = Boolean(entry.components?.collider);
    const hasRenderMesh = Boolean(entry.components?.render || entry.components?.renderMesh);
    if (!hasCollider && !hasRenderMesh) {
      editorWarn(`[SceneSerialization] Entity "${entry.sourceEntityId}" (${entry.entityType}) has no collider or renderMesh component`);
    }
  }

  private applySerializedComponents(entity: Entity, components: Record<string, Record<string, unknown>>): void {
    for (const [name, data] of Object.entries(components)) {
      const clonedData = cloneData(data) as Record<string, unknown>;
      if (name === 'foliage' && typeof clonedData === 'object' && clonedData !== null) {
        clonedData.isDirty = true;
      }
      const nextComponent: Component = {
        name,
        data: clonedData,
      };
      entity.addComponent(nextComponent);
    }
  }

  private log(message: string): void {
    if (!this.enableLogging) return;
    editorLog(`[SceneSerializationSystem] ${message}`);
  }
}

function normalizeSceneEntityKind(kind: unknown, entity: Entity, prefabId: string | undefined): SceneEntityKind {
  if (kind === 'prefab' || kind === 'whitebox' || kind === 'triggerVolume' || kind === 'light' || kind === 'entity') {
    return kind;
  }
  if (entity.type === 'Whitebox') return 'whitebox';
  if (entity.hasComponent('triggerVolume')) return 'triggerVolume';
  if (entity.hasComponent('light')) return 'light';
  if (prefabId) return 'prefab';
  return 'entity';
}

function compareSceneEntries(left: SerializedSceneEntity, right: SerializedSceneEntity): number {
  return [
    left.kind.localeCompare(right.kind),
    (left.prefabId ?? '').localeCompare(right.prefabId ?? ''),
    left.entityType.localeCompare(right.entityType),
    left.transform.position.x - right.transform.position.x,
    left.transform.position.y - right.transform.position.y,
    left.transform.position.z - right.transform.position.z,
  ].find((value) => value !== 0) ?? 0;
}

function cloneVector3(vector: Vector3 | null | undefined, fallback: Vector3 = { x: 0, y: 0, z: 0 }): Vector3 {
  if (!vector || typeof vector.x !== 'number' || typeof vector.y !== 'number' || typeof vector.z !== 'number') {
    editorWarn('[SceneSerialization] Malformed transform vector encountered, using fallback', { vector, fallback });
    return { ...fallback };
  }
  return {
    x: vector.x,
    y: vector.y,
    z: vector.z,
  };
}

function cloneData<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}