import { gameBus } from '@engine/1-kernel/core/public-api';
import type { Entity, Transform, Vector3 } from '@engine/1-kernel/core/public-api';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import { time as engineTime } from '@engine/0-foundation/foundation/EngineGlobals';
import type { RenderCompositePart } from './components/RenderComponent';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

type PhysicsSystemAdapter = {
  addBody(entityId: string, config: { shape: 'aabb' | 'sphere'; radius?: number; halfExtents?: Vector3; layer?: string; isStatic?: boolean; isTrigger?: boolean; isSensor?: boolean }): void;
  removeBody(entityId: string): void;
};

/**
 * A server-placed loot drop, as it arrives over the wire.
 *
 * `kind: 'loot_drop'` is the server's own discriminator (`buildDropWorldObject` in
 * `ItemPickupCommands.ts`), and `entityType` is the literal string `'pickup'`.
 *
 * The item id and quantity are read HERE and nowhere else on the client, because
 * they are what makes the drop a pickup rather than a decoration. They are
 * server-written; the client renders what the server says and never invents one.
 */
/**
 * The server's discriminator for a placed loot drop. See `buildDropWorldObject`.
 */
const SERVER_DROP_KIND = 'loot_drop';

/**
 * The kernel entity type a server drop is created as.
 *
 * `WorldItem` rather than the prefab-ish `'pickup'` string the server puts on the
 * wire: that string is a wire discriminator, and reusing it as an entity type
 * would make `PrefabSystem.findPrefabNameByEntityType('WorldItem')` the next thing
 * that quietly resolves to nothing.
 */
const SERVER_DROP_ENTITY_TYPE = 'WorldItem';

/**
 * The kernel entity type a prefab-less server actor is created as.
 *
 * Free-form like `WorldItem`: the entity manager needs no registration for it,
 * and `EntityRenderer.syncEntity` builds the mesh from the `render` component
 * this path attaches — the same mechanism the drop branch relies on.
 */
const SERVER_ACTOR_ENTITY_TYPE = 'ServerActor';

/**
 * Wire mesh types the actor fallback may render.
 *
 * The same four primitives `sanitizeCompositeParts` accepts, plus `composite`
 * (which `buildDropRenderData` validates part by part). Anything else has no
 * case in the renderer, so it stays on the stale path rather than becoming a
 * silently different mesh.
 */
const REMOTE_ACTOR_MESH_TYPES = new Set(['box', 'sphere', 'cylinder', 'cone', 'composite']);

/**
 * Largest quantity a remote drop may claim.
 *
 * See `spawnServerDrop`: the client's per-unit grant loop has no capacity exit,
 * so the number that reaches `interactable.quantity` is a number of allocations.
 */
const MAX_DROP_QUANTITY = 999;

/**
 * Upper bound on the absolute value of a drop's `availableAt`.
 *
 * `availableAt` is a server wall-clock timestamp (`now + PICKUP_COOLDOWN_MS`).
 * The client has no way to know the server's clock, so a check like
 * `availableAt - clientNow <= 30_000` rejects valid values whenever the two
 * clocks skew — which is exactly the "implausible availableAt" failure: a
 * perfectly good server-stamped cooldown gets dropped on the floor and the
 * item becomes instantly collectable (or, worse, the drop is shown with no
 * cooldown at all).
 *
 * The only thing the client can honestly verify is that the number is not a
 * denial-of-service payload: `1e15` would lock the item for ~31700 years.
 * Anything below this ceiling is accepted. At pickup time,
 * `PickupSystem.cooldownRemainingMs` uses the network-synchronized clock when
 * one is available, so it compares a server stamp with server time rather than
 * with a skewed local clock; offline it falls back to the engine shim.
 */
const MAX_ABSOLUTE_AVAILABLE_AT = 1e13;

/**
 * Largest tessellation count a remote object may ask for.
 *
 * `EntityRenderer` feeds `geometry.segments` straight into
 * `new THREE.SphereGeometry(radius, segments, segments)`, and a client-authored
 * `WORLD_OBJECT_PLACE` reaches this client verbatim — `createWorldObjectFromRequest`
 * validates that `geometry` is an object and copies it. So `segments: 100000` is
 * ~10^10 triangles allocated on every client in the session from one packet. The
 * prefab path never took wire geometry, which is why this clamp is new with the
 * drop branch.
 */
const MAX_REMOTE_TESSELLATION = 32;

const TESSELLATION_KEYS = ['segments', 'radialSegments', 'widthSegments', 'heightSegments'] as const;

/**
 * Largest number of composite parts a remote drop may carry.
 *
 * Every part is a Mesh with its own geometry and material, and
 * `createWorldObjectFromRequest` copies `geometry` verbatim from whichever
 * client authored the place — so `compositeParts: [ …×10^6 ]` is one packet
 * that allocates a million meshes on every client in the session. The server's
 * own chest has four parts; this is headroom, not a budget, and it exists for
 * the same reason `MAX_REMOTE_TESSELLATION` does.
 */
const MAX_REMOTE_COMPOSITE_PARTS = 24;

const COMPOSITE_PART_TYPES = ['box', 'sphere', 'cylinder', 'cone'];

/**
 * Read a finite `[x, y, z]` out of remote data, or null.
 *
 * `null` rather than a defaulted triple: a part whose scale or position we
 * GUESSED is a mesh standing somewhere we chose, and a NaN reaching
 * `mesh.position.set(...)` poisons the object's matrix quietly — invisible
 * geometry with no error anywhere.
 */
function readPartVector3(value: unknown): readonly [number, number, number] | null {
  if (!Array.isArray(value) || value.length < 3) return null;
  const [x, y, z] = value as unknown[];
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') return null;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return [x, y, z];
}

/**
 * Validate ONE remote composite part, or return null.
 *
 * The residual is `null` and never a coerced part: an unknown `type` has no
 * case in `partGeometry`, an unknown `color` is a `new THREE.Color` console
 * warning per part, and a malformed vector is a NaN matrix. Rejecting the
 * entry keeps the valid parts around it — the failure stays observable as
 * "this part was thrown away" instead of becoming a silently different chest.
 */
function readCompositePart(value: unknown): RenderCompositePart | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const { type, color, scale, position, animation } = raw;
  if (typeof type !== 'string' || !COMPOSITE_PART_TYPES.includes(type)) return null;
  if (typeof color !== 'string') return null;
  const scaleVector = readPartVector3(scale);
  const positionVector = readPartVector3(position);
  if (scaleVector === null || positionVector === null) return null;
  const part: RenderCompositePart = {
    type: type as RenderCompositePart['type'],
    color,
    scale: scaleVector,
    position: positionVector,
  };
  if (animation === 'wiggle' || animation === 'float') part.animation = animation;
  // Optional visual hints (textures/material). Validated and bounded: remote
  // data must not drive unbounded work, and unknown surface names degrade safely
  // in the texture library/renderer.
  if (typeof raw.surfaceTexture === 'string' && raw.surfaceTexture.length > 0 && raw.surfaceTexture.length <= 64) {
    part.surfaceTexture = raw.surfaceTexture;
  }
  if (typeof raw.roughness === 'number' && Number.isFinite(raw.roughness)) {
    part.roughness = Math.min(1, Math.max(0, raw.roughness));
  }
  if (typeof raw.metalness === 'number' && Number.isFinite(raw.metalness)) {
    part.metalness = Math.min(1, Math.max(0, raw.metalness));
  }
  if (typeof raw.emissive === 'string' && raw.emissive.length > 0 && raw.emissive.length <= 32) {
    part.emissive = raw.emissive;
  }
  if (typeof raw.emissiveIntensity === 'number' && Number.isFinite(raw.emissiveIntensity)) {
    part.emissiveIntensity = Math.min(4, Math.max(0, raw.emissiveIntensity));
  }
  return part;
}

/**
 * Validate a remote `compositeParts` array; null when none of it survives.
 *
 * Rejections are counted and reported ONCE per drop, and only when some part
 * still made it through: the payload this guards against is client-authored,
 * so the log volume must not be something a hostile packet gets to choose.
 * The total-failure case is reported by the caller, which is the branch that
 * actually decides what the drop looks like instead.
 */
function sanitizeCompositeParts(value: unknown): RenderCompositePart[] | null {
  if (!Array.isArray(value)) return null;
  const parts: RenderCompositePart[] = [];
  let scanned = 0;
  let rejected = 0;
  for (const raw of value) {
    if (parts.length >= MAX_REMOTE_COMPOSITE_PARTS) break;
    scanned += 1;
    const part = readCompositePart(raw);
    if (part === null) rejected += 1;
    else parts.push(part);
  }
  const overCap = value.length - scanned;
  if (parts.length > 0 && rejected + overCap > 0) {
    getEngineLogger().warn('WorldObjectAuthorityService', 'Dropped unusable remote composite parts', {
      rejected,
      overCap,
      kept: parts.length,
    });
  }
  return parts.length > 0 ? parts : null;
}

/**
 * Render data for a remote object, with the values that multiply into an
 * allocation bounded.
 *
 * Everything else is passed through: the server owns colour and shape. Two
 * kinds of value are touched rather than trusted:
 *
 * - Tessellation counts are clamped, and a non-numeric or absent one is
 *   dropped rather than defaulted, so `EntityRenderer`'s own default applies
 *   instead of our guess.
 * - Composite parts are VALIDATED and LIFTED from `geometry` to the top
 *   level. The wire nests them in `geometry` (`buildLootChestRenderData`,
 *   `RenderDataPreview`); `createCompositeObject` reads
 *   `data.compositeParts` at the top. Without the lift, a drop that asked for
 *   a composite gets `buildCompositeObject(undefined)` — the grey 1×1 fallback
 *   cube, which is worse than the plain box this whole path used to render.
 *
 * A composite with nothing usable left after validation downgrades to a `box`
 * on the server's own bounds rather than degrading to that cube: a
 * chest-sized, chest-coloured box still reads as loot.
 */
function buildDropRenderData(renderData: WorldObjectData['renderData']): DropRenderData {
  const source = renderData.geometry;
  const geometry: Record<string, unknown> = {};
  if (source && typeof source === 'object') {
    for (const [key, value] of Object.entries(source)) {
      geometry[key] = value;
    }
  }
  for (const key of TESSELLATION_KEYS) {
    const value = geometry[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      delete geometry[key];
      continue;
    }
    geometry[key] = Math.min(MAX_REMOTE_TESSELLATION, Math.max(1, Math.trunc(value)));
  }

  const result: DropRenderData = {
    meshType: renderData.meshType,
    color: renderData.color,
    geometry,
  };
  if (renderData.meshType === 'composite') {
    const rawParts = geometry.compositeParts;
    const parts = sanitizeCompositeParts(rawParts);
    if (parts === null) {
      // `sanitizeCompositeParts` stays silent when it returns null — every
      // entry rejected is still a "no usable parts" outcome from here, and
      // this is the branch that decides what the drop looks like instead.
      getEngineLogger().warn('WorldObjectAuthorityService', 'Composite drop has no usable parts; rendering a box instead', {
        received: Array.isArray(rawParts) ? `array(${rawParts.length})` : typeof rawParts,
      });
      result.meshType = 'box';
    } else {
      geometry.compositeParts = parts;
      result.compositeParts = parts;
    }
  }
  return result;
}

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
    kind?: string;
    itemId?: string;
    quantity?: number;
    /**
     * Epoch ms before which the server will refuse a pickup of this drop.
     *
     * Present only on `kind: 'loot_drop'` objects the server placed, and set to
     * `now + PICKUP_COOLDOWN_MS`. Declared rather than read through an index
     * signature because it is load-bearing: it decides whether E works, and a
     * field that decides behaviour while living only in a comment — or only as an
     * untyped `[k: string]` — is a field nobody can check the type of at the one
     * place the decision is made.
     */
    availableAt?: number;
    /** v1/v2 rolled/marketable item metadata (server-derived). */
    version?: number;
    instanceId?: string;
    seed?: number;
    rarity?: string;
    baseItemId?: string;
    gasAffixes?: Array<{ templateId: string; tier: number | string; rollMultiplier: number }>;
    enhancementLevel?: number;
    isCorrupted?: boolean;
    affixes?: string[];
    sourceTableId?: string;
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

/**
 * What a drop's render component is built from: the wire shape, passed
 * through, plus the composite parts lifted where `EntityRenderer` reads them.
 *
 * An intersection rather than a fresh interface because the first half IS
 * `WorldObjectData['renderData']` — this function's whole job besides the
 * lift is to NOT re-decide that payload — and the top-level `compositeParts`
 * is the only field it adds. The parts remain in `geometry` as well: that is
 * where the wire put them, `RenderDataPreview` reads them there, and dropping
 * them would make the preview lie about a payload the rest of the session
 * still holds in the nested form.
 */
type DropRenderData = WorldObjectData['renderData'] & {
  compositeParts?: RenderCompositePart[];
};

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
  /**
   * Prefab lookup without side effects. Optional so existing test doubles keep
   * working: when absent, the service calls `createByEntityType` directly as
   * before. When present, a miss routes to the actor fallback BEFORE
   * `createByEntityType` can log its `[DANGER] Dropping stale entity` — which
   * would otherwise fire for every server mob even though nothing is dropped.
   */
  findPrefabNameByEntityType?(entityType: string): string | null;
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
   * Which mapped objects are server drops, and therefore carry no collider.
   *
   * A `Set` rather than a flag on the entity because the rule has to survive the
   * paths that only know the authority id: `applyRemoteUpdate` receives a wire
   * payload, not an entity it built. Cleared in `untrack`, which is the single
   * funnel every removal goes through.
   */
  private readonly dropAuthorityIds = new Set<string>();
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
    this.dropAuthorityIds.clear();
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

  /**
   * Is this a server-owned loot drop, in either id form?
   *
   * The physgun asks, because a drop is grabbable-LOOKING on the client — it has a
   * mesh, it is in the entity list, and it sits under the crosshair — and the
   * server's answer to a grab attempt is a refusal. Making the client not offer it
   * is what keeps that refusal routine rather than constant: the server check is
   * the boundary, and this is what stops a legitimate player generating a refused
   * intent every time they point at their own loot.
   */
  isServerDropEntity(idOrAuthorityId: string): boolean {
    return this.dropAuthorityIds.has(this.getAuthorityIdForLocalEntity(idOrAuthorityId) ?? idOrAuthorityId);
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
    this.dropAuthorityIds.delete(authorityId);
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
    // Players are not world objects — refuse the shape at the wire, before it
    // claims any authority bookkeeping. This payload is the ECHO of some
    // client's own spawn (or a snapshot entry from before both ends learned
    // this rule): the server mints a fresh id, no local entity matches it, and
    // a second STATIC copy of that avatar is born at the spawn point — the
    // white capsule standing in front of both players. Nothing ever moved it
    // and nothing ever despawned it with its owner. The real avatar is
    // replicated on the snapshot channel (`PlayerModelSystem.syncFromPayload`);
    // the sender refuses its half in `ObjectCreatorSystem.spawn`, the server
    // its half in `LegacySessionActions`.
    if (obj.entityType === 'player') {
      this.recordOperation('dropped_player_world_object');
      gameBus.emit('worldObjectAuthority', {
        action: 'dropped_player_world_object',
        authorityId: obj.id,
        entityType: obj.entityType,
      });
      return null;
    }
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

    // A server-placed drop is NOT a prefab, and asking the prefab registry for one
    // is what made every drop disappear. See `spawnServerDrop`.
    const serverDrop = this.spawnServerDrop(obj);
    if (serverDrop) return serverDrop;

    // No prefab carries this entityType: ask without side effects first, so the
    // miss reaches the actor fallback instead of `createByEntityType`'s
    // `[DANGER] Dropping stale entity` log — which would otherwise fire for
    // every server mob even though nothing is dropped. Without a finder (older
    // doubles), the direct call below keeps its previous behaviour.
    const finder = this.getPrefabSystem().findPrefabNameByEntityType;
    if (finder && !finder.call(this.getPrefabSystem(), obj.entityType)) {
      return this.spawnServerActorFallback(obj) ?? this.dropStaleRemoteObject(obj);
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

    return this.dropStaleRemoteObject(obj);
  }

  /**
   * Spawn a server-driven actor that has no client prefab — the Phase 2
   * frontier mob (`entityType: 'prop'`, `server/src/actor/FrontierServerMob.ts:186`).
   *
   * WHY THIS EXISTS: the mob replicates as a world object and carries complete
   * renderData (box + colour + bounds), but no prefab in
   * `client/src/assets/prefabs` registers `entityType 'prop'` (all are
   * `Prefab_*`). So the PLACE fell into `dropped_remote_stale_prefab`, no
   * mapping was ever installed, and every per-tick UPDATE landed in
   * `applyRemoteUpdate`'s "no mapping" warning — a server-live,
   * client-invisible mob spamming the console at tick rate.
   *
   * Unlike a drop, the actor KEEPS its movement collider: the server registers
   * one for it on every actor write, and `applyRemoteUpdate` would add one on
   * the first update anyway. Withholding it here would leave a window where the
   * player walks through a mob the server already blocks on.
   *
   * Returns null — leaving the stale path to the caller — when the payload
   * cannot be rendered honestly: legacy grunt types (deliberately never
   * rendered; the grunt filter owns that decision), an unknown meshType, or a
   * non-finite colour.
   */
  private spawnServerActorFallback(obj: WorldObjectData): { localEntityId: string; spawned: boolean } | null {
    if (obj.entityType.toLowerCase().includes('grunt')) return null;
    if (!REMOTE_ACTOR_MESH_TYPES.has(obj.renderData?.meshType)) return null;
    if (typeof obj.renderData?.color !== 'number' || !Number.isFinite(obj.renderData.color)) return null;

    const entity = this.getEntityManager().createEntity(SERVER_ACTOR_ENTITY_TYPE, {
      position: obj.position,
      rotation: obj.rotation,
    });
    // The shared wire-geometry sanitiser: tessellation clamp and composite
    // validation, the same pass drops get. It is named for drops for history,
    // not for scope — its whole job besides the lift is to NOT re-decide the payload.
    entity.addComponent({ name: 'render', data: buildDropRenderData(obj.renderData) });
    this.applySyncedComponents(entity, obj.components);
    this.entityRenderer.syncEntity(entity);
    this.authorityToLocalEntity.set(obj.id, entity.id);
    this.localToAuthorityEntity.set(entity.id, obj.id);
    if (obj.metadata?.cleanupLayer) {
      this.cleanupLayerByAuthorityId.set(obj.id, obj.metadata.cleanupLayer);
    }
    this.syncDynamicCollider(obj.id, entity.id);
    this.recordOperation('spawned_remote_actor_fallback');
    gameBus.emit('worldObjectAuthority', {
      action: 'spawned_remote_actor_fallback',
      authorityId: obj.id,
      entityId: entity.id,
      entityType: obj.entityType,
    });
    return { localEntityId: entity.id, spawned: true };
  }

  private dropStaleRemoteObject(obj: WorldObjectData): null {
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

  /**
   * Spawn a server-placed loot drop. Returns null when this payload is not one.
   *
   * WHY A DROP NEEDS ITS OWN PATH
   * -----------------------------
   * The server builds every drop with `entityType: 'pickup'` and a `renderData`
   * block, and no prefab in the registry carries that entityType — the pickup
   * prefabs are all `Prefab_PickupPistol` and friends, one per authored weapon. A
   * drop is data-driven: the item comes from a loot table, so there is no prefab
   * to name.
   *
   * So this used to fall through to `createByEntityType`, find nothing, and return
   * null after logging `[DANGER] Dropping stale entity from snapshot: pickup`. The
   * object was never created, the `STALE_SNAPSHOT_ENTITY_DROPPED` event fired, and
   * the drop existed on the server and nowhere else. The visible consequence is
   * worse than a missing visual: `inventory_drop` CONSUMES the item server-side
   * first, so a player who dropped something watched it vanish and nothing appear
   * — the exact destroy button this transport work exists to remove, relocated
   * from the client's hands to the network.
   *
   * The check is `metadata.kind`, not `entityType`, because `kind` is the
   * server's own discriminator for a drop and `entityType` is a bare string that a
   * future editor prop could plausibly reuse.
   *
   * NO COLLIDER, and the guarantee is enforced rather than assumed. The prefab
   * path registers a dynamic collider for whatever it spawns; a dropped item is
   * something the player walks over and stands next to, and a movement blocker
   * at the drop's own footprint — one the player is already standing inside —
   * is a trap, not a prop.
   *
   * It used to be written as "drops are never movable, so no update can add one",
   * which was false: `WorldObjectStore.claim` checks only the holder and the
   * range, never `serverAuthoritative`, so a physgun can pick a drop up and drag
   * it, and the resulting `WORLD_OBJECT_UPDATE` landed in `applyRemoteUpdate` —
   * which added exactly the collider this branch exists to avoid, on the mover and
   * on every other client. So the rule is now kept per authority id and
   * `applyRemoteUpdate` honours it. The server still lets a drop be grabbed; that
   * is a server-side authority question and it no longer has this side effect.
   */
  private spawnServerDrop(obj: WorldObjectData): { localEntityId: string; spawned: boolean } | null {
    if (obj.metadata?.kind !== SERVER_DROP_KIND) return null;

    const itemId = typeof obj.metadata.itemId === 'string' ? obj.metadata.itemId.trim() : '';
    const rawQuantity = obj.metadata.quantity;
    // Ceiling, not just a floor. `GASBridge.onPickup` runs one `createInstance` +
    // `addToBackpack` per unit with no capacity break, so an unbounded quantity
    // from the wire is a loop the player cannot escape. The server only ever
    // sends a drop's real stack size; the clamp exists because this data is
    // remote, and a client that authors its own world object can put anything
    // here.
    const quantity = typeof rawQuantity === 'number' && Number.isFinite(rawQuantity)
      ? Math.min(MAX_DROP_QUANTITY, Math.max(1, Math.trunc(rawQuantity)))
      : 1;

    const entity = this.getEntityManager().createEntity(SERVER_DROP_ENTITY_TYPE, {
      position: obj.position,
      rotation: obj.rotation,
    });
    entity.addComponent({ name: 'render', data: buildDropRenderData(obj.renderData) });

    // A drop with no item id is still SHOWN, and is deliberately not pickupable:
    // `PickupSystem` grants whatever `itemId` it is handed, so an empty id would
    // be a pickup that succeeds and gives the player nothing. Visible and inert
    // says "the server placed something this client cannot read", which is the
    // truth. Silently spawning nothing is the failure this branch exists to end.
    if (itemId.length === 0) {
      getEngineLogger().warn('WorldObjectAuthorityService', 'Server drop has no item id; shown but not pickupable', {
        authorityId: obj.id,
        entityId: entity.id,
      });
    } else {
      // The server's pickup unlock time, carried onto the component so
      // `PickupSystem` can answer "may this be taken yet?" at press time.
      //
      // It arrives in the SAME metadata as `itemId` and `quantity`, stamped by
      // `_placeLootDrop` as `now + PICKUP_COOLDOWN_MS`. Until this line existed
      // the field reached the client and was dropped on the floor: `availableAt`
      // appeared nowhere in `client/src` except the rejection parser, so the
      // prompt appeared instantly and the first press was refused for 2.5 s.
      //
      // Validated the same way `quantity` is, because it is remote data: a
      // non-finite or absurd value must not become a permanent lockout. `Number.isFinite`
      // alone is not enough — a client that authors its own world object could
      // send `availableAt: 1e15` and make the item uncollectable for ~31 years,
      // which is a denial of service, not a cool-down.
      const rawAvailableAt = obj.metadata.availableAt;
      const hasCooldown =
        typeof rawAvailableAt === 'number'
        && Number.isFinite(rawAvailableAt)
        && rawAvailableAt > 0
        // `availableAt` is a server wall-clock timestamp; the client cannot know
        // the server's clock, so the only honest check is "not a DoS payload".
        // Comparing against the client clock here rejected valid server-stamped
        // values under any clock skew — see MAX_ABSOLUTE_AVAILABLE_AT.
        && rawAvailableAt < MAX_ABSOLUTE_AVAILABLE_AT;

      if (rawAvailableAt !== undefined && !hasCooldown) {
        getEngineLogger().warn(
          'WorldObjectAuthorityService',
          'Server drop carried an implausible availableAt; ignoring it',
          { authorityId: obj.id, availableAt: rawAvailableAt },
        );
      }

      // Preserve server-rolled frontier metadata (v1/v2) so prompts/UI and
      // post-pickup registration can reflect the actual instance without
      // re-rolling or inventing state. Credit remains server-authoritative.
      const md = obj.metadata;
      const rolledMeta: Record<string, unknown> = {};
      if (typeof md.version === 'number') rolledMeta.version = md.version;
      if (typeof md.instanceId === 'string' && md.instanceId) rolledMeta.instanceId = md.instanceId;
      if (typeof md.seed === 'number' && Number.isFinite(md.seed)) rolledMeta.seed = md.seed;
      if (typeof md.rarity === 'string' && md.rarity) rolledMeta.rarity = md.rarity;
      if (typeof md.baseItemId === 'string' && md.baseItemId) rolledMeta.baseItemId = md.baseItemId;
      if (Array.isArray(md.gasAffixes) && md.gasAffixes.length > 0) rolledMeta.gasAffixes = md.gasAffixes;
      if (typeof md.enhancementLevel === 'number' && Number.isFinite(md.enhancementLevel)) rolledMeta.enhancementLevel = md.enhancementLevel;
      if (typeof md.isCorrupted === 'boolean') rolledMeta.isCorrupted = md.isCorrupted;
      if (Array.isArray(md.affixes)) rolledMeta.affixes = md.affixes.filter((a): a is string => typeof a === 'string');
      if (typeof md.sourceTableId === 'string' && md.sourceTableId) rolledMeta.sourceTableId = md.sourceTableId;
      const hasRolledMeta = Object.keys(rolledMeta).length > 0;

      // Unique display label for rolled gear so a drop doesn't look like a plain base item.
      let prompt: string | undefined;
      if (hasRolledMeta) {
        const plus = typeof rolledMeta.enhancementLevel === 'number' && rolledMeta.enhancementLevel > 0
          ? `+${Math.max(0, Math.min(12, Math.floor(rolledMeta.enhancementLevel)))} `
          : '';
        const corrupted = rolledMeta.isCorrupted === true ? 'Corrupted ' : '';
        const rarity = typeof rolledMeta.rarity === 'string' && rolledMeta.rarity && rolledMeta.rarity !== 'Common'
          ? `${rolledMeta.rarity} `
          : '';
        const base = itemId.replace(/^weapon_/, '').replace(/^base_/, '').replace(/_/g, ' ');
        prompt = `${corrupted}${rarity}${plus}${base}`.trim();
      }

      entity.addComponent({
        name: 'interactable',
        data: {
          type: 'interactable',
          interactionType: 'item',
          pickupable: true,
          highlightable: true,
          itemId,
          quantity,
          // Spread so the key is genuinely ABSENT when there is no cool-down,
          // rather than present-and-undefined. `cooldownRemainingMs` reads
          // `typeof … === 'number'`, and `availableAt: undefined` would satisfy
          // that check's inverse — an object key that exists, means nothing, and
          // reads exactly like "the server told us something".
          ...(hasCooldown ? { availableAt: rawAvailableAt } : {}),
          ...(prompt ? { prompt } : {}),
          ...(hasRolledMeta ? { metadata: rolledMeta } : {}),
        },
      });
    }

    this.entityRenderer.syncEntity(entity);
    this.authorityToLocalEntity.set(obj.id, entity.id);
    this.localToAuthorityEntity.set(entity.id, obj.id);
    this.dropAuthorityIds.add(obj.id);
    this.recordOperation('spawned_remote_drop');
    // `entityType` rather than a bespoke `itemId` field: `worldObjectAuthority` has
    // a declared payload shape in the kernel, and widening it for one event's
    // convenience would be a wider change than the event is worth. The drop's
    // identity is readable from the `interactable` component the branch above
    // attached, and the action name is what distinguishes this from a prefab spawn.
    gameBus.emit('worldObjectAuthority', {
      action: 'spawned_remote_drop',
      authorityId: obj.id,
      entityId: entity.id,
      entityType: SERVER_DROP_ENTITY_TYPE,
    });
    return { localEntityId: entity.id, spawned: true };
  }

  applyRemoteUpdate(obj: WorldObjectData): boolean {
    this.trackHolder(obj.id, obj.holderPlayerId ?? null);

    const localEntityId = this.getLocalEntityId(obj.id);
    if (!localEntityId) {
      // A client can join after the actor's initial PLACE broadcast, and an
      // UPDATE still carries its render data. Recover the actor from that full
      // authoritative state rather than dropping every subsequent movement.
      const recovered = this.spawnServerActorFallback(obj);
      if (recovered) return true;
      getEngineLogger().warn('WorldObjectAuthorityService', 'Remote update dropped; no mapping for authorityId', obj.id);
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

    // A drop never gets a collider, however it got moved. See `spawnServerDrop`:
    // the prefab path adds one for anything it spawns, and the server will happily
    // let a physgun drag a drop around, so this is the line that would put a 35 cm
    // blocker under a player who is merely standing near their own loot.
    if (!this.dropAuthorityIds.has(obj.id)) {
      this.syncDynamicCollider(obj.id, localEntityId);
    }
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
   *
   * THE HOLDER CHECK MUST RUN BEFORE THE OWNED GATE (fixed 2026-12-11): the
   * owned gate (`getOwnedAuthorityId`) only passes when authority id ===
   * entity id, which is FALSE for every server-replicated prop — so the
   * holder branch below was unreachable for exactly the objects a physgun
   * grab takes (server-placed crates). The grab was sent, the server locked,
   * and no move intent ever left this client. The holder branch now runs on
   * the RESOLVED authority id first; the owned gate only decides the
   * unheld-write path underneath it.
   */
  syncOwnedEntity(entity: Entity): boolean {
    const authorityId = this.getAuthorityIdForLocalEntity(entity.id) ?? entity.id;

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

    // Not held. A replicated proxy's transform is the server's to say (reason
    // 1 above); only a locally-owned entity (authority id is its own) may be
    // written directly.
    if (authorityId !== entity.id) return false;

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