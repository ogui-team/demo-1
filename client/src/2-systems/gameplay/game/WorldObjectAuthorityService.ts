import { gameBus } from '@engine/1-kernel/core/public-api';
import type { Entity, Transform, Vector3 } from '@engine/1-kernel/core/public-api';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import { time as engineTime } from '@engine/0-foundation/foundation/EngineGlobals';

type PhysicsSystemAdapter = {
  addBody(entityId: string, config: { shape: 'aabb' | 'sphere'; radius?: number; halfExtents?: Vector3; layer?: string; isStatic?: boolean; isTrigger?: boolean; isSensor?: boolean }): void;
  removeBody(entityId: string): void;
};

interface WorldObjectData {
  id: string;
  entityType: string;
  position: Vector3;
  rotation: Vector3;
  renderData: {
    meshType: string;
    color: number;
    geometry: Record<string, unknown>;
  };
  components?: Record<string, Record<string, unknown>>;
  metadata?: {
    colliderHalfExtents?: { x: number; y: number; z: number };
    isStaticCollider?: boolean;
    cleanupLayer?: 'static-world-bounds' | 'generated-collision-hull';
  };
  /**
   * Who the server says is carrying this, or null when it is at rest.
   *
   * Absent on payloads the *client* originated, which is exactly right: a
   * client never gets to declare that it holds something. The server is the
   * only source of this field, so it is also the only thing that can grant the
   * local player write access to a previously foreign object.
   */
  holderPlayerId?: string | null;
  /** Server-derived velocity, for short extrapolation after a release. */
  velocity?: Vector3;
}

interface EntityManagerAdapter {
  createEntity(type: string, transform?: Partial<Transform>): Entity;
  destroyEntity(idOrEntity: string | Entity): boolean;
  getEntity(id: string): Entity | undefined;
}

interface EntityRendererAdapter {
  syncEntity(entity: Entity): void;
  getMeshForEntity?(entityId: string): {
    position: { set(x: number, y: number, z: number): void };
    rotation: { set(x: number, y: number, z: number): void };
  } | undefined;
}

interface PrefabSystemAdapter {
  createByEntityType(
    entityType: string,
    position: Vector3,
    overrides: { rotation: Vector3; networked: boolean; networkEntityId?: string },
  ): Entity | null | undefined;
}

interface CollisionAuthorityAdapter {
  upsertDynamicCollider(id: string, position: Vector3, halfExtents: Vector3, authoritative?: boolean): void;
  removeDynamicCollider(id: string): void;
}

interface StateStoreAdapter {
  set(path: string, value: unknown): void;
}

interface WorldObjectTransportAdapter {
  on?(event: 'world_object_place', handler: (payload: { object: WorldObjectData }) => void): void;
  on?(event: 'world_object_update', handler: (payload: { object: WorldObjectData }) => void): void;
  on?(event: 'world_object_remove', handler: (payload: { id: string }) => void): void;
  isConnected(): boolean;
  sendWorldObjectPlace(obj: WorldObjectData): void;
  sendWorldObjectUpdate(obj: WorldObjectData): void;
  sendWorldObjectRemove(id: string): void;
  /**
   * The three holder-lock intents. Optional so an offline/partial transport —
   * and every existing test double — keeps working unchanged; when they are
   * absent the service falls back to its previous direct-write behaviour rather
   * than silently dropping props on the floor.
   */
  sendWorldObjectGrab?(id: string): void;
  sendWorldObjectMoveIntent?(id: string, position: Vector3): void;
  sendWorldObjectRelease?(id: string): void;
}

export interface WorldObjectAuthorityServiceConfig {
  entityManager: EntityManagerAdapter;
  entityRenderer: EntityRendererAdapter;
  prefabSystem: PrefabSystemAdapter;
  collisionAuthority: CollisionAuthorityAdapter;
  stateStore?: StateStoreAdapter | null;
  readHalfExtents(entity: Entity): Vector3;
}

export class WorldObjectAuthorityService {
  private readonly entityManager: EntityManagerAdapter;
  private readonly entityRenderer: EntityRendererAdapter;
  private readonly prefabSystem: PrefabSystemAdapter;
  private readonly collisionAuthority: CollisionAuthorityAdapter;
  private readonly stateStore: StateStoreAdapter | null;
  private readonly readHalfExtents: (entity: Entity) => Vector3;
  private readonly authorityToLocalEntity = new Map<string, string>();
  private readonly localToAuthorityEntity = new Map<string, string>();
  private readonly cleanupLayerByAuthorityId = new Map<string, 'static-world-bounds' | 'generated-collision-hull'>();
  /**
   * Which player the server has locked to which object.
   *
   * Kept separate from the id maps because it is *ownership*, not identity: a
   * player id never appears as a local entity id, and the lock is what decides
   * whether a transform is written directly or sent as an intent.
   */
  private readonly holderByAuthorityId = new Map<string, string>();
  /**
   * Resolves the local player's network id, or null offline.
   *
   * Supplied by the bootstrapper rather than captured from the transport,
   * because the service is built before `mpClient` is connected and a captured
   * value would freeze at null for the whole session. Optional so the service
   * stays constructible in isolation.
   */
  private localPlayerIdResolver: (() => string | null) | null = null;
  private transport: WorldObjectTransportAdapter | null = null;
  private systemContext: SystemContext | null = null;
  private physicsSystem: PhysicsSystemAdapter | null = null;
  private lastOperation = 'idle';
  private lastUpdatedAt = 0;

  constructor(config: WorldObjectAuthorityServiceConfig) {
    this.entityManager = config.entityManager;
    this.entityRenderer = config.entityRenderer;
    this.prefabSystem = config.prefabSystem;
    this.collisionAuthority = config.collisionAuthority;
    this.stateStore = config.stateStore ?? null;
    this.readHalfExtents = config.readHalfExtents;
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    this.physicsSystem = (ctx.systems.physicsSystem as PhysicsSystemAdapter | undefined) ?? null;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: true,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: true,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'active',
      active: true,
      metrics: {
        ...this.getDiagnostics(),
        hasSystemContext: this.systemContext !== null,
        hasTransport: this.transport !== null,
      },
    };
  }

  setTransport(transport: WorldObjectTransportAdapter | null): void {
    this.transport = transport;
  }

  setLocalPlayerIdResolver(resolver: (() => string | null) | null): void {
    this.localPlayerIdResolver = resolver;
  }

  bindTransport(transport: WorldObjectTransportAdapter | null): void {
    this.transport = transport;
    transport?.on?.('world_object_place', ({ object }) => {
      this.spawnOrUpdateRemoteObject(object);
    });
    transport?.on?.('world_object_update', ({ object }) => {
      this.applyRemoteUpdate(object);
    });
    transport?.on?.('world_object_remove', ({ id }) => {
      this.removeRemoteObject(id);
    });
  }

  clear(): void {
    for (const [authorityId, localEntityId] of [...this.authorityToLocalEntity.entries()]) {
      this.collisionAuthority.removeDynamicCollider(authorityId);
      const physicsBodyId = authorityId === localEntityId ? authorityId : localEntityId;
      this.physicsSystem?.removeBody(physicsBodyId);
      if (authorityId !== localEntityId) {
        this.getEntityManager().destroyEntity(localEntityId);
      }
    }
    this.authorityToLocalEntity.clear();
    this.localToAuthorityEntity.clear();
    this.cleanupLayerByAuthorityId.clear();
    this.holderByAuthorityId.clear();
    this.recordOperation('cleared');
    gameBus.emit('worldObjectAuthority', {
      action: 'cleared',
      mappedWorldObjects: 0,
    });
  }

  getLocalEntityId(authorityId: string): string | null {
    return this.authorityToLocalEntity.get(authorityId) ?? null;
  }

  getAuthorityIdForLocalEntity(entityId: string): string | null {
    return this.localToAuthorityEntity.get(entityId) ?? null;
  }

  getOwnedAuthorityId(entityId: string): string | null {
    const authorityId = this.getAuthorityIdForLocalEntity(entityId);
    return authorityId === entityId ? authorityId : null;
  }

  isServerReplicatedEntity(entityId: string): boolean {
    const authorityId = this.getAuthorityIdForLocalEntity(entityId);
    return authorityId !== null && authorityId !== entityId;
  }

  /**
   * The server's holder lock for an object, or null when it is at rest.
   *
   * This is the single predicate the rest of the system asks before writing a
   * transform. Exposed publicly because the physgun needs it: a tool holding a
   * crate must send an intent, not move the crate.
   */
  getHolderPlayerId(authorityIdOrEntityId: string): string | null {
    const authorityId = this.getAuthorityIdForLocalEntity(authorityIdOrEntityId) ?? authorityIdOrEntityId;
    return this.holderByAuthorityId.get(authorityId) ?? null;
  }

  /**
   * The player's own network id, or null while offline.
   *
   * Needed to compare against a holder id. Resolved through the transport
   * rather than a constructor argument because the service is constructed long
   * before a session exists.
   */
  getLocalPlayerId(): string | null {
    return this.localPlayerIdResolver?.() ?? null;
  }

  /**
   * Ask the server to take the holder lock on an object.
   *
   * Returns false when there is no connected transport with intent support, so
   * the caller can keep its offline behaviour instead of entering a state where
   * it is holding something nobody will ever move.
   */
  requestWorldObjectGrab(authorityIdOrEntityId: string): boolean {
    const authorityId = this.getAuthorityIdForLocalEntity(authorityIdOrEntityId) ?? authorityIdOrEntityId;
    if (!this.transport?.isConnected() || !this.transport.sendWorldObjectGrab) return false;
    this.transport.sendWorldObjectGrab(authorityId);
    this.recordOperation('requested_grab');
    return true;
  }

  /**
   * Ask the server to move a held object.
   *
   * Silently declines when this client does not hold the object, which is the
   * server-side rule mirrored locally: without the local check, a client whose
   * grab was refused would keep sending intents for a prop it is not carrying,
   * flooding the command path with guaranteed rejections.
   */
  requestWorldObjectMove(authorityIdOrEntityId: string, position: Vector3): boolean {
    const authorityId = this.getAuthorityIdForLocalEntity(authorityIdOrEntityId) ?? authorityIdOrEntityId;
    if (!this.transport?.isConnected() || !this.transport.sendWorldObjectMoveIntent) return false;
    if (this.getHolderPlayerId(authorityId) !== this.getLocalPlayerId()) return false;
    this.transport.sendWorldObjectMoveIntent(authorityId, position);
    this.recordOperation('requested_move');
    return true;
  }

  /** Give up the lock. The object is left wherever the last move put it. */
  requestWorldObjectRelease(authorityIdOrEntityId: string): boolean {
    const authorityId = this.getAuthorityIdForLocalEntity(authorityIdOrEntityId) ?? authorityIdOrEntityId;
    if (!this.transport?.isConnected() || !this.transport.sendWorldObjectRelease) return false;
    this.transport.sendWorldObjectRelease(authorityId);
    this.recordOperation('requested_release');
    return true;
  }

  trackLocalPlacement(entityId: string): void {
    this.authorityToLocalEntity.set(entityId, entityId);
    this.localToAuthorityEntity.set(entityId, entityId);
    this.syncDynamicCollider(entityId, entityId);
    this.recordOperation('tracked_local');
    gameBus.emit('worldObjectAuthority', {
      action: 'tracked_local',
      authorityId: entityId,
      entityId,
    });
  }

  untrack(authorityId: string): string | null {
    const localEntityId = this.authorityToLocalEntity.get(authorityId) ?? null;
    this.holderByAuthorityId.delete(authorityId);
    if (localEntityId) {
      this.authorityToLocalEntity.delete(authorityId);
      this.localToAuthorityEntity.delete(localEntityId);
      this.cleanupLayerByAuthorityId.delete(authorityId);
      this.collisionAuthority.removeDynamicCollider(authorityId);
      this.recordOperation('untracked');
      gameBus.emit('worldObjectAuthority', {
        action: 'untracked',
        authorityId,
        entityId: localEntityId,
      });
    }
    return localEntityId;
  }

  syncDynamicCollider(authorityId: string, localEntityId: string): void {
    const entity = this.getEntityManager().getEntity(localEntityId);
    if (!entity) {
      this.collisionAuthority.removeDynamicCollider(authorityId);
      return;
    }

    this.collisionAuthority.upsertDynamicCollider(
      authorityId,
      entity.getPosition(),
      this.readHalfExtents(entity),
      true,
    );
  }

  spawnOrUpdateRemoteObject(obj: WorldObjectData): { localEntityId: string; spawned: boolean } | null {
    this.trackHolder(obj.id, obj.holderPlayerId ?? null);
    const existingLocalEntityId = this.getLocalEntityId(obj.id);
    if (existingLocalEntityId) {
      this.applyRemoteUpdate(obj);
      return { localEntityId: existingLocalEntityId, spawned: false };
    }

    // Static colliders are authoritative physics-only objects and should not be rendered.
    if (obj.entityType === 'static_collider') {
      const halfExtents = obj.metadata?.colliderHalfExtents;
      if (!halfExtents) return null;

      if (this.physicsSystem) {
        this.physicsSystem.addBody(obj.id, {
          shape: 'aabb',
          halfExtents: { ...halfExtents },
          layer: 'environment',
          isStatic: true,
        });
      }

      this.authorityToLocalEntity.set(obj.id, obj.id);
      this.localToAuthorityEntity.set(obj.id, obj.id);
      if (obj.metadata?.cleanupLayer) {
        this.cleanupLayerByAuthorityId.set(obj.id, obj.metadata.cleanupLayer);
      }
      this.recordOperation('spawned_static_collider');
      gameBus.emit('worldObjectAuthority', {
        action: 'spawned_static_collider',
        authorityId: obj.id,
      });
      return { localEntityId: obj.id, spawned: true };
    }

    const prefabEntity = this.getPrefabSystem().createByEntityType(obj.entityType, obj.position, {
      rotation: obj.rotation,
      networked: false,
      networkEntityId: obj.id,
    });
    if (prefabEntity) {
      this.applySyncedComponents(prefabEntity, obj.components);
      this.entityRenderer.syncEntity(prefabEntity);
      this.authorityToLocalEntity.set(obj.id, prefabEntity.id);
      this.localToAuthorityEntity.set(prefabEntity.id, obj.id);
      if (obj.metadata?.cleanupLayer) {
        this.cleanupLayerByAuthorityId.set(obj.id, obj.metadata.cleanupLayer);
      }
      this.syncDynamicCollider(obj.id, prefabEntity.id);
      this.recordOperation('spawned_remote_prefab');
      gameBus.emit('worldObjectAuthority', {
        action: 'spawned_remote_prefab',
        authorityId: obj.id,
        entityId: prefabEntity.id,
        entityType: obj.entityType,
      });
      return { localEntityId: prefabEntity.id, spawned: true };
    }

    this.recordOperation('dropped_remote_stale_prefab');
    gameBus.emit('worldObjectAuthority', {
      action: 'dropped_remote_stale_prefab',
      authorityId: obj.id,
      entityType: obj.entityType,
    });
    return null;
  }

  syncRemoteWorldState(objects: WorldObjectData[]): void {
    for (const object of objects) {
      this.spawnOrUpdateRemoteObject(object);
    }
  }

  applyRemoteUpdate(obj: Pick<WorldObjectData, 'id' | 'position' | 'rotation' | 'components' | 'holderPlayerId' | 'velocity'>): boolean {
    this.trackHolder(obj.id, obj.holderPlayerId ?? null);

    const localEntityId = this.getLocalEntityId(obj.id);
    if (!localEntityId) {
      console.warn('[WorldObjectAuthorityService] Remote update dropped; no mapping for authorityId', obj.id);
      return false;
    }
    const entity = this.getEntityManager().getEntity(localEntityId);
    if (!entity) return false;

    this.applySyncedComponents(entity, obj.components);

    entity.setPosition(obj.position);
    entity.setRotation(obj.rotation);
    this.stateStore?.set(`entities.${localEntityId}.position`, obj.position);
    this.stateStore?.set(`entities.${localEntityId}.rotation`, obj.rotation);

    const mesh = this.entityRenderer.getMeshForEntity?.(localEntityId);
    if (mesh) {
      mesh.position.set(obj.position.x, obj.position.y, obj.position.z);
      mesh.rotation.set(obj.rotation.x, obj.rotation.y, obj.rotation.z);
    }

    this.syncDynamicCollider(obj.id, localEntityId);
    this.recordOperation('updated_remote');
    gameBus.emit('worldObjectAuthority', {
      action: 'updated_remote',
      authorityId: obj.id,
      entityId: localEntityId,
    });
    return true;
  }

  removeRemoteObject(authorityId: string): string | null {
    const localEntityId = this.untrack(authorityId);
    if (!localEntityId) return null;

    if (this.physicsSystem) {
      const physicsBodyId = authorityId === localEntityId ? authorityId : localEntityId;
      this.physicsSystem.removeBody(physicsBodyId);
    }

    if (localEntityId !== authorityId) {
      this.getEntityManager().destroyEntity(localEntityId);
    }
    this.recordOperation('removed_remote');
    gameBus.emit('worldObjectAuthority', {
      action: 'removed_remote',
      authorityId,
      entityId: localEntityId,
    });
    return localEntityId;
  }

  buildWorldObjectPayload(entity: Entity, authorityId?: string, entityType?: string): WorldObjectData | null {
    const renderData = entity.getComponent('render')?.data as WorldObjectData['renderData'] | undefined;
    if (!renderData || typeof renderData.meshType !== 'string' || typeof renderData.color !== 'number') {
      return null;
    }

    return {
      id: authorityId ?? this.getAuthorityIdForLocalEntity(entity.id) ?? entity.id,
      entityType: entityType ?? entity.type,
      position: entity.getPosition(),
      rotation: entity.getRotation(),
      renderData: {
        meshType: renderData.meshType,
        color: renderData.color,
        geometry: (renderData.geometry ?? {}) as Record<string, unknown>,
      },
      components: this.extractSyncedComponents(entity),
    };
  }

  private extractSyncedComponents(entity: Entity): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {};
    for (const name of ['enemySpawnPoint', 'enemySpawner', 'navMeshInit']) {
      const data = entity.getComponent(name)?.data;
      if (data && typeof data === 'object') {
        out[name] = { ...(data as Record<string, unknown>) };
      }
    }
    return out;
  }

  private applySyncedComponents(entity: Entity, components: Record<string, Record<string, unknown>> | undefined): void {
    if (!components || typeof components !== 'object') {
      return;
    }
    for (const [name, data] of Object.entries(components)) {
      if (!data || typeof data !== 'object') {
        continue;
      }
      entity.addComponent({
        name,
        data: { ...(data as Record<string, unknown>) },
      });
    }
  }

  /**
   * Push a locally-moved entity's transform to the network.
   *
   * THE ONE-WRITER RULE, CLIENT SIDE
   * --------------------------------
   * There are two reasons this returns without sending anything:
   *
   *  1. The entity is not locally owned — a replicated proxy. Its transform is
   *     the server's to say, and this has always been true.
   *  2. **NEW.** The object has an active holder lock, and this client is not
   *     the holder. Previously that case fell through to (1) for a *different*
   *     reason: `getOwnedAuthorityId` compares the authority id to the entity
   *     id, so a remotely-placed crate was already non-writable. What is new is
   *     the *local* holder case — this client IS the holder, the authority id
   *     is still its own, and a direct write would be a second writer racing
   *     the server's `world_object_move` broadcast.
   *
   * So the holder check comes first and covers both directions. When this
   * client holds the object, an intent goes out instead of a write, and the
   * server's broadcast is what moves the local proxy.
   */
  syncOwnedEntity(entity: Entity): boolean {
    const authorityId = this.getOwnedAuthorityId(entity.id);
    if (!authorityId) return false;

    this.syncDynamicCollider(authorityId, entity.id);

    const holder = this.getHolderPlayerId(authorityId);
    if (holder) {
      if (holder === this.getLocalPlayerId() && this.transport?.isConnected() && this.transport.sendWorldObjectMoveIntent) {
        // Local prediction stays: the physgun has already moved the entity
        // this frame, and the client is allowed to show that immediately. The
        // server's reply corrects it if the intent was clamped or refused.
        this.transport.sendWorldObjectMoveIntent(authorityId, entity.getPosition());
        this.recordOperation('sent_move_intent');
      } else {
        this.recordOperation('suppressed_locked_write');
      }
      return true;
    }

    const payload = this.buildWorldObjectPayload(entity, authorityId);
    if (payload && this.transport?.isConnected()) {
      this.transport.sendWorldObjectUpdate(payload);
    }

    this.recordOperation('synced_owned');
    gameBus.emit('worldObjectAuthority', {
      action: 'synced_owned',
      authorityId,
      entityId: entity.id,
    });
    return true;
  }

  syncAuthorityTransformForEntity(entityId: string): boolean {
    const authorityId = this.getAuthorityIdForLocalEntity(entityId) ?? entityId;
    this.syncDynamicCollider(authorityId, entityId);
    const entity = this.getEntityManager().getEntity(entityId);
    if (!entity) return false;
    return this.syncOwnedEntity(entity);
  }

  sendPlacedEntity(entity: Entity, entityType?: string): boolean {
    this.trackLocalPlacement(entity.id);
    const payload = this.buildWorldObjectPayload(entity, entity.id, entityType);
    if (!payload) return false;
    if (this.transport?.isConnected()) {
      this.transport.sendWorldObjectPlace(payload);
    }
    this.recordOperation('placed_local');
    gameBus.emit('worldObjectAuthority', {
      action: 'placed_local',
      authorityId: entity.id,
      entityId: entity.id,
      entityType: payload.entityType,
    });
    return true;
  }

  sendRemovedAuthority(authorityId: string): void {
    const resolvedAuthorityId = this.getAuthorityIdForLocalEntity(authorityId) ?? authorityId;
    if (this.transport?.isConnected()) {
      this.transport.sendWorldObjectRemove(resolvedAuthorityId);
    }
    this.untrack(resolvedAuthorityId);
    this.recordOperation('removed_local');
  }

  getDiagnostics(): Record<string, unknown> {
    let locallyOwnedCount = 0;
    let serverReplicatedCount = 0;
    for (const [authorityId, localEntityId] of this.authorityToLocalEntity.entries()) {
      if (authorityId === localEntityId) locallyOwnedCount += 1;
      else serverReplicatedCount += 1;
    }

    return {
      mappedWorldObjects: this.authorityToLocalEntity.size,
      cleanupTaggedWorldObjects: this.cleanupLayerByAuthorityId.size,
      locallyOwnedCount,
      serverReplicatedCount,
      lastOperation: this.lastOperation,
      lastUpdatedAt: this.lastUpdatedAt,
    };
  }

  removeByCleanupLayer(layers: Array<'static-world-bounds' | 'generated-collision-hull'>): string[] {
    const requestedLayers = new Set(layers);
    const authorityIds = [...this.cleanupLayerByAuthorityId.entries()]
      .filter(([, layer]) => requestedLayers.has(layer))
      .map(([authorityId]) => authorityId);

    for (const authorityId of authorityIds) {
      this.removeRemoteObject(authorityId);
    }

    return authorityIds;
  }

  countByCleanupLayer(layers: Array<'static-world-bounds' | 'generated-collision-hull'>): number {
    const requestedLayers = new Set(layers);
    let count = 0;
    for (const layer of this.cleanupLayerByAuthorityId.values()) {
      if (requestedLayers.has(layer)) {
        count += 1;
      }
    }
    return count;
  }

  private recordOperation(operation: string): void {
    this.lastOperation = operation;
    this.lastUpdatedAt = engineTime.now();
  }

  /**
   * Record or clear the server's holder lock for an object.
   *
   * Accepts `undefined` as "no information" so a legacy payload that predates
   * the field is not read as a release — treating a missing field as `null`
   * would silently revoke a live lock every time an old packet shape arrived,
   * which would look to the player like other players' crates suddenly became
   * grabbable mid-carry.
   */
  private trackHolder(authorityId: string, holderPlayerId: string | null | undefined): void {
    if (holderPlayerId === undefined) return;
    if (holderPlayerId === null) {
      this.holderByAuthorityId.delete(authorityId);
      return;
    }
    const previous = this.holderByAuthorityId.get(authorityId) ?? null;
    this.holderByAuthorityId.set(authorityId, holderPlayerId);
    if (previous !== holderPlayerId) {
      gameBus.emit('worldObjectAuthority', {
        action: 'holder_changed',
        authorityId,
        holderPlayerId,
        previousHolderPlayerId: previous,
      });
    }
  }

  private getEntityManager(): EntityManagerAdapter {
    return (this.systemContext?.entityManager as EntityManagerAdapter | null) ?? this.entityManager;
  }

  private getPrefabSystem(): PrefabSystemAdapter {
    return (this.systemContext?.systems?.prefabSystem as PrefabSystemAdapter | null | undefined) ?? this.prefabSystem;
  }
}