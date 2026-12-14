/**
 * core/types.ts
 *
 * Shared primitive types and interfaces used across the entire engine.
 * Import from here rather than defining ad-hoc types in individual systems.
 *
 * ─── Entities ────────────────────────────────────────────────────────────────
 * EntityID is a stable, unique string assigned by EntityManager on creation.
 * It is safe to use as a Map key or compare with ===.
 *
 * ─── Systems ─────────────────────────────────────────────────────────────────
 * All systems that tick should implement System. EngineController calls
 * update(dt) once per frame via the auxiliarySystems registry.
 *
 * ─── Components ──────────────────────────────────────────────────────────────
 * The Component shape matches what Entity.addComponent() expects.
 *
 * ─── Events ──────────────────────────────────────────────────────────────────
 * GameEvents maps every engine-wide event name to its payload type.
 * The typed EventBus in EventBus.ts uses this to enforce correctness at all
 * call sites.
 */

import type { WorldProductionSyncPayload, ResolvedSkill, CastSkillIntent, ChatMessage, QuestView } from '@shared/contracts';

// ─── Inventory Grid (canonical data shape) ───────────────────────────────────

/**
 * Canonical grid item shape for the inventory feature.
 *
 * Defined here (kernel) because the INVENTORY_READY event contract below
 * references it; higher layers (2-systems InventoryGridManager) re-export /
 * alias it. This keeps the dependency direction lawful: the event payload
 * type never imports upward from the kernel.
 */
export interface InventoryGridItem {
  instanceId: string;
  itemId:     string;
  gridX:      number;
  gridY:      number;
  quantity:   number;
  equipped:   boolean;
  metadata?:  Record<string, unknown>;
}

// ─── Entity ID ────────────────────────────────────────────────────────────────

/** Stable, globally-unique identifier for a live entity. */
export type EntityID = string;

export type EditorTool = 'SELECT' | 'PAINT' | 'WHITEBOX' | 'TERRAIN' | 'TEXTURE';
export type EditorMode = 'OBJECT_SELECT' | 'WALL_DRAFTING' | 'SPLINE_DRAFTING';

export type EditorComponentPathSegment = string | number;

export interface EditorEntityTransformSnapshot {
  position: { x: number; y: number; z: number };
  rotation: { x: number; y: number; z: number };
  scale: { x: number; y: number; z: number };
}

export interface EditorComponentSnapshot {
  name: string;
  data: unknown;
}

export interface EditorEntitySelectionPayload {
  entityId: EntityID;
  entityType: string;
  transform: EditorEntityTransformSnapshot;
  components: EditorComponentSnapshot[];
  selectedAt: number;
}

// ─── System ───────────────────────────────────────────────────────────────────

/**
 * Minimal interface every tickable system must satisfy.
 * Systems that need fixed-timestep simulation may optionally implement
 * fixedUpdate; the engine will call it at a constant 60 Hz if present
 * (once that feature is added to EngineController).
 */
export interface System {
  update(dt: number): void;
  fixedUpdate?(dt: number): void;
  enable?(): void;
  disable?(): void;
}

// ─── Component ────────────────────────────────────────────────────────────────

/** Shape of a component as stored on an Entity. */
export interface Component {
  name: string;
  data: Record<string, unknown>;
}

// ─── Game Events ──────────────────────────────────────────────────────────────

/**
 * Typed map of every engine-level event name → payload.
 * Extend this interface when adding new global events.
 * Do NOT put system-internal events here — keep those as method calls.
 *
 * Usage:
 *   import { gameBus } from './EventBus';
 *   gameBus.on('itemPicked', ({ entityId, itemId }) => { ... });
 *   gameBus.emit('itemPicked', { entityId: 'e_42', itemId: 'health_small', quantity: 1 });
 */
export interface GameEvents {
  /** A level-blockout trigger reported an entity entering its volume. */
  BLOCKOUT_TRIGGER_ENTERED: {
    triggerId: string;
    entityId: string;
    triggerType: 'Checkpoint' | 'KillZone' | 'JumpPad' | 'CustomEvent';
    customEvent?: string;
    impulse?: number;
    position: { x: number; y: number; z: number };
    timestamp: number;
  };

  /** Request a change of the active editor tool. */
  EDITOR_TOOL_CHANGE_REQUESTED: {
    tool: EditorTool;
    reason?: string;
    source?: 'ui' | 'hotkey' | 'system';
    timestamp: number;
  };

  /** Active editor tool changed. */
  EDITOR_TOOL_CHANGED: {
    tool: EditorTool;
    previousTool: EditorTool;
    reason?: string;
    source?: 'ui' | 'hotkey' | 'system';
    timestamp: number;
  };

  /** Editor tool transient interaction state changed. */
  EDITOR_TOOL_STATE_CHANGED: {
    activeTool: EditorTool;
    isGizmoDragging: boolean;
    isPainting: boolean;
    isWhiteboxing: boolean;
    busyOwner: 'none' | 'gizmo' | 'paint' | 'whitebox';
    reason?: string;
    timestamp: number;
  };

  /** Inspector-facing payload for the currently selected entity. */
  EDITOR_ENTITY_SELECTED: EditorEntitySelectionPayload;

  /** Selection cleared in the editor. */
  EDITOR_ENTITY_DESELECTED: {
    entityId: EntityID | null;
    timestamp: number;
  };

  /** Request to update component data from editor UI. */
  EDITOR_UPDATE_COMPONENT: {
    entityId: EntityID;
    componentName: string;
    path: EditorComponentPathSegment[] | string;
    value: unknown;
    source?: 'ui' | 'editor_inspector' | 'system';
    timestamp: number;
  };

  /** Component data was updated through editor tooling. */
  EDITOR_COMPONENT_UPDATED: {
    entityId: EntityID;
    componentName: string;
    path: EditorComponentPathSegment[];
    previousValue: unknown;
    value: unknown;
    source?: 'ui' | 'editor_inspector' | 'system';
    timestamp: number;
  };

  /** Component update was rejected or failed validation. */
  EDITOR_COMPONENT_UPDATE_FAILED: {
    entityId: EntityID;
    componentName: string;
    path: EditorComponentPathSegment[];
    reason: string;
    source?: 'ui' | 'editor_inspector' | 'system';
    timestamp: number;
  };

  /** Request prefab placement from editor tooling. */
  EDITOR_SPAWN_PREFAB: {
    prefabId: string;
    position?: { x: number; y: number; z: number };
    rotation?: { x: number; y: number; z: number };
    scale?: { x: number; y: number; z: number };
    source?: 'ui' | 'paint' | 'system';
    timestamp: number;
  };

  /** Prefab placement succeeded. */
  EDITOR_PREFAB_PLACED: {
    prefabId: string;
    entityId: EntityID;
    authority: 'local' | 'replicated';
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number };
    scale: { x: number; y: number; z: number };
    timestamp: number;
  };

  /** Request to snap the selected entity to the floor. */
  EDITOR_SNAP_TO_FLOOR_REQUESTED: {
    entityId: EntityID;
    maxDistance?: number;
    epsilon?: number;
    source?: 'shortcut' | 'ui' | 'system';
    timestamp: number;
  };

  /** Request to delete the selected editor entity. */
  EDITOR_DELETE_ENTITY_REQUESTED: {
    entityId: EntityID;
    timestamp: number;
  };

  /** Request a change to the active editor mode (object vs wall drafting). */
  EDITOR_MODE_CHANGE_REQUESTED: {
    mode: EditorMode;
    reason?: string;
    source?: 'ui' | 'hotkey' | 'system';
    timestamp: number;
  };

  /** Active editor mode changed. */
  EDITOR_MODE_CHANGED: {
    mode: EditorMode;
    previousMode: EditorMode;
    reason?: string;
    source?: 'ui' | 'hotkey' | 'system';
    timestamp: number;
  };

  /** Request to clear all current wall drafting vectors. */
  WALL_DRAFTING_CLEAR_REQUESTED: {
    source?: 'ui' | 'hotkey' | 'system';
    timestamp: number;
  };

  /** Request to convert closed drafted rooms into real editor wall entities. */
  WALL_DRAFTING_COMMIT_REQUESTED: {
    source?: 'ui' | 'hotkey' | 'system';
    timestamp: number;
  };

  /** Request to clear the current spline drafting preview. */
  SPLINE_DRAFTING_CLEAR_REQUESTED: {
    source?: 'ui' | 'hotkey' | 'system';
    timestamp: number;
  };

  /** Request to commit the current spline draft into a spline entity. */
  SPLINE_DRAFTING_COMMIT_REQUESTED: {
    source?: 'ui' | 'hotkey' | 'system';
    timestamp: number;
  };

  /** Update spline drafting settings from the inspector UI. */
  SPLINE_DRAFTING_CONFIG_UPDATED: {
    prefabId: string | null;
    segmentSpacing: number;
    curveResolution: number;
    placeAsPrefabs: boolean;
    source?: 'ui' | 'hotkey' | 'system';
    timestamp: number;
  };

  EDITOR_RENAME_ENTITY_REQUESTED: {
    entityId: EntityID;
    newName: string;
    timestamp: number;
  };

  EDITOR_DUPLICATE_ENTITY_REQUESTED: {
    entityId: EntityID;
    timestamp: number;
  };

  /**
   * The Scene Hierarchy tree must re-render. Emitted by the hierarchy panel
   * itself (reparent/rename/delete) and by systems that mirror static level
   * markers into the tree. All fields are optional because different
   * emitters know different subsets of the change.
   */
  EDITOR_HIERARCHY_INVALIDATED: {
    entityId?: EntityID;
    parentId?: EntityID | null;
    groupId?: EntityID;
    source?: string;
    timestamp?: number;
  };

  /** Entity position snapped to a floor hit. */
  EDITOR_ENTITY_SNAPPED_TO_FLOOR: {
    entityId: EntityID;
    previousPosition: { x: number; y: number; z: number };
    position: { x: number; y: number; z: number };
    hitPoint: { x: number; y: number; z: number };
    timestamp: number;
  };

  /** Physgun released an entity it had been holding in play mode. */
  PHYSGUN_ENTITY_DROPPED: {
    entityId: EntityID;
  };

  /** Terrain geometry was edited by editor tools. */
  EDITOR_TERRAIN_MODIFIED: {
    center: { x: number; y: number; z: number };
    radius: number;
    source?: 'terrain_pen' | 'tool' | 'system';
    timestamp: number;
  };

  /** Painter tool parameters changed. */
  EDITOR_PAINTER_CONFIG_CHANGED: {
    selectedPrefabId: string | null;
    spacing: number;
    randomRotation: number;
    randomScaleMin: number;
    randomScaleMax: number;
    timestamp: number;
  };

  /** Authored level-blockout whitebox created. */
  EDITOR_WHITEBOX_CREATED: {
    entityId: EntityID;
    center: { x: number; y: number; z: number };
    size: { x: number; y: number; z: number };
    timestamp: number;
  };

  /** Legacy trigger volume whitebox entity created. */
  EDITOR_TRIGGER_VOLUME_CREATED: {
    entityId: EntityID;
    center: { x: number; y: number; z: number };
    size: { x: number; y: number; z: number };
    timestamp: number;
  };

  menuPreviewChanged: {
    active: boolean;
  };

  /** A generic state mutation occurred inside the central state layer. */
  stateMutation: {
    source: string;
    path?: string;
    paths?: string[];
    changedCount: number;
  };

  /**
   * A frontier enemy died.
   *
   * DECLARED HERE BECAUSE THREE SUBSCRIBERS WERE CASTING AROUND IT. `DUMMY_ENEMY_KILLED`
   * is emitted by `DummyEnemySystem` and consumed by the frontier director (loot
   * payout), the vendor HUD (kill bounty) and the elite modifier (champion
   * cleanup) — and none of those three keys existed in `GameEvents`. Every one of
   * them had to write `gameBus.on('DUMMY_ENEMY_KILLED', (payload: any) => …)` plus
   * an `as never` or a double cast, which is the compiler correctly reporting that
   * an untyped event crossing the bus has no payload contract at all.
   *
   * Declaring it once here is what turns `payload: any` into `payload: DummyEnemyKilledEvent`
   * and removes the casts. An event that is emitted but not declared is a wire
   * with no schema: a renamed field on the emitter side is invisible to every
   * subscriber.
   */
  DUMMY_ENEMY_KILLED: {
    /** Visual entity id of the dead enemy, or null once cleanup has run. */
    entityId: string | null;
    /** Kernel handle, for systems that address enemies by handle rather than id. */
    handle: number;
    variantId: string;
    level: number;
    /** Player credited with the kill, when there was one. */
    killerId?: string | null;
    /** Where it died — the frontier reads this for the loot roll. */
    position?: { x: number; y: number; z: number };
  };

  /** A frontier enemy was spawned. Consumed by the elite modifier. */
  DUMMY_SPAWNED: {
    handle: number;
    entityId?: string;
    position: { x: number; y: number; z: number };
    enemyType: 'default' | 'flyingMask';
    variantId: string;
    level: number;
    /** Template role, when the mob came from a pack manifest. */
    packRole?: number;
    /** Silhouette multiplier actually applied to the visual. */
    visualScale?: number;
    /** Max health of the spawned mob. */
    maxHealth?: number;
    /** Source spawner id, or null for zone spawns. */
    sourceSpawnerId?: string | null;
  };

  /**
   * The primary attack trigger went down or came up.
   *
   * DECLARED FOR THE SAME REASON AS `DUMMY_ENEMY_KILLED`, and this one is a
   * wiring diagram rather than a convenience. `InputRouter` is constructed in
   * `bootstrapInputStack`, which runs BEFORE the gameplay phases that build
   * `WeaponSystem` — so the router cannot be handed the weapon system at
   * construction time, and a direct call site would have to wait for an object
   * that does not exist yet. The bus removes the ordering constraint: the router
   * emits the edge it observed, and the weapon system subscribes whenever it
   * happens to be built.
   *
   * Edges, not a level. The consumer latches it; the bus carries the transition
   * only, so a subscriber that attaches mid-press cannot mistake "I have never
   * seen an event" for "the button is up" and start a weapon firing.
   */
  'input:trigger': {
    held: boolean;
  };

  /** A server-authoritative perk fired (chain lightning / frost nova / dash boots / vampiric edge). */
  perk_triggered: import('@shared/contracts').PerkTriggeredEvent;

  /** Persistence lifecycle event emitted by save/load/export/import operations. */
  persistenceLifecycle: {
    action: 'serialize' | 'deserialize' | 'save' | 'load' | 'export' | 'import' | 'delete' | 'download';
    name?: string | undefined;
    success?: boolean;
    entitiesCreated?: number;
    settingsApplied?: number;
    /**
     * Why a `success: false` failed, in words a player or a log reader can act on.
     *
     * Optional because most failures are silent by construction — the emitters
     * that have a specific cause emit it, and the ones that do not have nothing
     * useful to add. A `success: false` with no reason is still a valid payload;
     * what was not valid was emitting a reason and having the type refuse it,
     * which pushed the only debugging information the caller had into an error
     * that the type checker flagged at the call site.
     */
    reason?: string;
  };

  /** A streamed world chunk was loaded into the runtime. */
  CHUNK_LOADED: {
    worldId: string;
    chunkId: string;
    cellId: string;
    entityIds: EntityID[];
    recreated: number;
    timestamp: number;
  };

  /** A streamed world chunk was unloaded from the runtime. */
  CHUNK_UNLOADED: {
    worldId: string;
    chunkId: string;
    cellId: string;
    entityCount: number;
    timestamp: number;
  };

  /** Runtime director changed budget/cadence for the active simulation slice. */
  RUNTIME_SIMULATION_BUDGET: {
    mode: 'foreground' | 'balanced' | 'throttled';
    loadedChunks: number;
    visibleLoadedChunks: number;
    backgroundQueueSize: number;
    streamingPressure: number;
    asyncJobs: number;
    timestamp: number;
  };

  /** The player focus moved into a different streamed/runtime zone. */
  PLAYER_ENTERED_ZONE: {
    cellId: string;
    position: { x: number; y: number; z: number };
    timestamp: number;
  };

  /** Generic network transport/runtime lifecycle event. */
  networkLifecycle: {
    source: string;
    state: string;
    detail?: string;
    playerId?: string | null;
    roomId?: string | null;
    closeCode?: number;
    closeReason?: string;
    wasClean?: boolean;
  };

  /**
   * An enemy melee swing connected.
   *
   * Emitted by `DummyEnemySystem` for every swing that deals damage, consumed
   * by `FrontierEliteModifierSystem` to apply the Cold affix chill.
   *
   * It was absent from this map because the emitter went through
   * `(gameBus as any).emit(...)`. That cast satisfies the emitter and defeats
   * the subscription check simultaneously — which is exactly why the
   * subscriber's `gameBus.on('ENEMY_MELEE_HIT', …)` was a compile error while
   * the code silently ran. Declaring it types BOTH ends; the emitter no longer
   * needs its `as any`.
   */
  ENEMY_MELEE_HIT: {
    sourceId: string;
    /** Null when the swing connected but no live health target was resolved. */
    targetId: string | null;
    damage: number;
    position: { x: number; y: number; z: number };
  };

  /** Server-confirmed combat resolution broadcast (hitscan/projectile hit). */
  COMBAT_EVENT: {
    shooterId: string;
    serverTick: number;
    sequence: number;
    weaponId: string;
    origin: [number, number, number];
    target: [number, number, number] | null;
    hitEntityId: string | null;
    hitPoint?: [number, number, number] | null;
  };

  /** Audio playback request broadcast from server or client systems. */
  AUDIO_EVENT: {
    type: string;
    soundKey: string;
    category?: string;
    volume?: number;
    position?: { x: number; y: number; z: number };
    loop?: boolean;
    durationMs?: number;
    entityId?: string;
    trackId?: string;
    timestamp?: number;
  };

  /** Keeps music silent while a loading overlay is active. */
  AUDIO_LOADING_STATE: {
    loading: boolean;
  };

  /** Gather credit event (castle repair, plant gather). */
  gather_credit: {
    playerId: string;
    resourceId: string;
    amount: number;
  };

  /** Remote entity registry was torn down (disconnect / session reset). */
  entity_registry_teardown: {
    timestamp: number;
  };

  /** Generic replication pipeline lifecycle event. */
  replicationLifecycle: {
    action: 'binding_registered' | 'binding_unregistered' | 'snapshot_captured' | 'snapshot_applied';
    entityId?: string;
    count?: number;
    tick?: number;
  };

  /** World-object authority bookkeeping changed. */
  worldObjectAuthority: {
    action: string;
    authorityId?: string;
    entityId?: string;
    entityType?: string;
    mappedWorldObjects?: number;
    /**
     * Who holds the lock now, and who held it before.
     *
     * Both belong here because a `holder_changed` event WITHOUT them is not
     * information — a consumer that cannot tell the new holder from the old one
     * has to re-read the whole authority table to work out what changed, which
     * defeats the point of an event that exists to announce a change. Optional,
     * because most `worldObjectAuthority` emissions are mapping or build events
     * that have no holder at all.
     *
     * `previousHolderPlayerId` is `null` when the object had no holder, which is
     * the acquire case — not an absent field, and the two are distinguishable.
     */
    holderPlayerId?: string;
    previousHolderPlayerId?: string | null;
  };

  /** A stale snapshot entity was dropped because no prefab exists on client. */
  STALE_SNAPSHOT_ENTITY_DROPPED: {
    entityType: string;
    netId: string | null;
    timestamp: number;
  };

  /** Kernel registry confirmed a networkEntityId -> handle mapping. */
  NETWORK_ENTITY_HANDLE_MAPPED: {
    playerId: string;
    networkEntityId: string | number;
    handle: number;
    timestamp: number;
  };

  /** Generic local character runtime update signal for AI/actor debugging. */
  characterActorRuntime: {
    action: 'updated';
    trackedActors: number;
    updatedActors: number;
    movedActors: number;
    spatialCandidates: number;
    spatialQueries: number;
  };

  /** A player input command was queued for prediction/authority processing. */
  playerInput: {
    playerId: EntityID;
    seq: number;
    tick: number;
    timestamp: number;
    input: Record<string, unknown>;
  };

  /** Normalized movement/net debug event for local input buffering. */
  INPUT_BUFFERED: {
    playerId: EntityID;
    seq: number;
    tick: number;
    timestamp: number;
    input: Record<string, unknown>;
  };

  /** Normalized movement/net debug event for outbound movement commands. */
  COMMAND_SENT: {
    playerId: EntityID;
    seq: number;
    tick: number;
    timestamp: number;
    input: Record<string, unknown>;
  };

  /** Normalized movement/net debug event for snapshot ingestion. */
  SNAPSHOT_RECEIVED: {
    tick: number;
    ackInputSeq: number;
    lastProcessedInput?: number;
    timestamp: number;
    entityIds: EntityID[];
  };

  /** ─ AWAIT-READY HANDSHAKE: Snapshot verification complete with full data ─ */
  SYNC_VERIFIED: {
    playerId: EntityID | null;
    tick: number;
    networkEntityId: string | number;
    timestamp: number;
    reason: string;
  };

  /** ─ AWAIT-READY HANDSHAKE: DOD buffer hydration complete after SYNC_VERIFIED ─ */
  FORCE_BUFFER_HYDRATION: {
    playerId: EntityID | null;
    tick: number;
    networkEntityId: string | number;
    reason: string;
    timestamp: number;
  };

  /** Reconciliation lock begins; kernel movement writes should pause. */
  RECONCILIATION_BEGIN: {
    playerId: EntityID;
    tick: number;
    timestamp: number;
  };

  /** Reconciliation lock ends; kernel movement writes can resume. */
  RECONCILIATION_END: {
    playerId: EntityID;
    tick: number;
    replayedInputCount: number;
    timestamp: number;
  };

  /** ─ PERMANENT-BINDING-GUARD: Mesh rebind when kernel handle changes during reconciliation ─ */
  ENTITY_REBOUND: {
    entityId: EntityID;
    oldHandle: number;
    newHandle: number;
    meshName: string;
    timestamp: number;
    reason?: string;
  };

  /** Normalized movement/net debug event for local reconciliation. */
  ENTITY_RECONCILED: {
    playerId: EntityID;
    entityId: EntityID;
    tick: number;
    correctionDistance: number;
    authoritativePosition: { x: number; y: number; z: number };
  };

  /** Soft-reconciliation sample used for movement smoothness validation. */
  SMOOTHNESS_SAMPLE: {
    source: string;
    tick: number;
    correctionDistance: number;
    lerpFactor: number;
    threshold: number;
    playerId?: EntityID;
    entityId?: EntityID | number;
  };

  /** An entity was collected from the world into a player's inventory. */
  itemPicked: {
    entityId: EntityID;
    itemId:   string;
    quantity: number;
    /** Optional server-rolled/instance metadata (v1/v2) for presentation/registration. */
    metadata?: Record<string, unknown>;
  };

  /**
   * A pickup the PLAYER should be told about, in either direction.
   *
   * Separate from `itemPicked` on purpose. `itemPicked` is a gameplay fact — the
   * item is in the bag and the world entity is gone — and it only fires on the
   * confirmed path now. This one is a UI obligation: without it every refusal along
   * the pickup chain (no room, too far, someone else took it, the server never
   * answered) is a `console.warn` and nothing else, so the player watches loot sit
   * on the ground with no idea whether the game is broken or they did something
   * wrong.
   *
   * `ok: false` carries `reason` as a finished sentence, not a server code.
   */
  itemPickedFeedback: {
    ok: boolean;
    itemId: string;
    quantity: number;
    /** Present when `ok` is false. Player-facing text. */
    reason?: string;
  };

  /** A player entity received damage. */
  playerHit: {
    entityId: EntityID;
    damage:   number;
    sourceId: EntityID;
  };

  /** A lag-compensated authoritative hit was validated. */
  entityHit: {
    shooterId: EntityID;
    targetId: EntityID | null;
    shotId: string;
    timestamp: number;
  };

  /** A player entity's health dropped to 0. */
  playerKilled: {
    entityId: EntityID;
    killerId: EntityID;
  };

  /** EngineController or ModeManager changed application state. */
  stateChanged: {
    from: string;
    to:   string;
  };

  /** A hard runtime reset flushed stale entity/UI/input bindings. */
  ENGINE_RESET: {
    reason: string;
    phase: 'soft' | 'full';
    lifecycleState: string;
    roundNumber: number;
    playerId: EntityID | null;
  };

  /** A multiplayer round or lobby lifecycle transition occurred. */
  ROUND_TRANSITION: {
    from: string;
    to: string;
    reason: string;
    roundNumber: number;
  };

  /** Input-dependent systems must rebind to the current live entity. */
  FORCE_REBIND_INPUT: {
    playerId: EntityID | null;
    entityId: EntityID | null;
    cause: string;
  };

  /** The local player is fully actualized and gameplay input can activate. */
  LOCAL_PLAYER_ACTUALIZED: {
    playerId: EntityID | null;
    entityId: EntityID | null;
    tick: number | null;
    forced: boolean;
    latencyMs: number | null;
    source: string;
  };

  /** The local player's dead flag flipped (LocalPlayerBootstrapCoordinator.setLocalPlayerDead). */
  LOCAL_PLAYER_DEAD_CHANGED: {
    dead: boolean;
  };

  /** ─ AUTHORITY-BASED BINDING: Server confirmed authority mapping for local player */
  SPAWN_AUTHORITY_VALIDATED: {
    playerId: string;
    entityId: string;
    authority: string;
  };

  /** A weapon was fired by an entity. */
  weaponFired: {
    entityId: EntityID;
    weaponId: string;
  };

  /** A player's loaded-ammo count changed (reload, fire, pickup). */
  ammoChanged: {
    entityId: EntityID;
    weaponId: string;
    current:  number;
    reserve:  number;
    max:      number;
    isReloading: boolean;
  };

  /** Uppercase variant: A player's loaded-ammo count changed */
  AMMO_CHANGED: {
    entityId: EntityID;
    weaponId: string;
    current:  number;
    reserve:  number;
    max:      number;
    isReloading: boolean;
  };

  /** A skill build was resolved and cast locally (skill evolution layer). */
  skillBuildCastResolved: {
    entityId:  string;
    skillId:   string;
    skill:     ResolvedSkill;
    intent:    CastSkillIntent;
    locallyFired: boolean;
  };

  /** A skill cast was resolved by the server. */
  skillCastResolved: {
    entityId:  EntityID;
    skillId:   string;
    skill:     ResolvedSkill;
    intent:    CastSkillIntent;
    locallyFired: boolean;
  };

  /** A tropical horror skill was activated. */
  SKILL_ACTIVATION: {
    skillId: string;
    playerId: string;
    success: boolean;
    reason?: string;
    cooldownUntil: number;
  };

  /** A tropical horror skill effect expired. */
  SKILL_EXPIRED: {
    skillId: string;
    playerId: string;
  };

  /** A caravan's state changed (idle/moving/stopped/contested). */
  CARAVAN_STATE_CHANGED: {
    convoyId: string;
    ownerId: string;
    state: 'idle' | 'moving' | 'contested' | 'broken' | 'arrived';
    waypointId?: string;
    wagonHp?: number;
    wagonMaxHp?: number;
    contestedBy?: string;
    x: number;
    z: number;
  };

  /** A caravan reached a waypoint. */
  CARAVAN_WAYPOINT_REACHED: {
    convoyId: string;
    ownerId: string;
    state: 'idle' | 'moving' | 'contested' | 'broken' | 'arrived';
    waypointId: string;
    x: number;
    z: number;
  };

  /** A caravan wagon took damage. */
  CARAVAN_WAGON_DAMAGED: {
    convoyId: string;
    ownerId: string;
    wagonHp: number;
    wagonMaxHp: number;
    x: number;
    z: number;
  };

  /** A caravan was contested by another player. */
  CARAVAN_CONTESTED: {
    convoyId: string;
    ownerId: string;
    state: 'contested';
    contestedBy: string;
    x: number;
    z: number;
  };

  /** A caravan loot chest was spawned. */
  CARAVAN_LOOT_SPAWNED: {
    convoyId: string;
    ownerId: string;
    state: 'broken';
    gold: number;
    x: number;
    z: number;
  };

  /** A caravan was resolved (completed/cancelled). */
  CARAVAN_RESOLVED: {
    convoyId: string;
    ownerId: string;
    state: 'arrived' | 'broken';
    wagonHp?: number;
    wagonMaxHp?: number;
    x: number;
    z: number;
  };

  /** Chat history sync packet received from the server. */
  CHAT_HISTORY_SYNC: {
    messages: ChatMessage[];
  };

  /** A quest state changed. */
  QUEST_STATE: {
    quests: QuestView[];
    millisUntilDailyReset?: number;
  };

  /** A social mechanic was activated by a player. */
  SOCIAL_MECHANIC_ACTIVATED: {
    mechanicId: string;
    playerId: string;
    success: boolean;
    reason?: string;
    cooldownUntil: number;
    x: number;
    z: number;
    range: number;
    durationSeconds: number;
  };

  /** Manual reload key pressed for currently selected toolbar item. */
  manual_reload_requested: {
    playerId: EntityID;
    itemId: string;
    instanceId?: string | null;
  };

  /** Hitscan weapon fired and hit a target */
  HITSCAN_HIT: {
    shooterId: EntityID;
    targetId: EntityID | null;
    position: { x: number; y: number; z: number };
    damage: number;
    timestamp: number;
  };

  /** A player's HP value changed (damage, healing). */
  healthChanged: {
    entityId: EntityID;
    hp:      number;
    maxHp:   number;
  };

  /** A player's shield value changed (absorb gain/loss/regen). */
  shieldChanged: {
    entityId:  EntityID;
    shield:    number;
    maxShield: number;
  };

  /** Chat input focus changed (enter/exit pointer lock). */
  CHAT_FOCUS_CHANGED: {
    focused: boolean;
  };

  /** A chat message was received and added to the local message buffer. */
  CHAT_MESSAGE_RECEIVED: {
    message: ChatMessage;
  };

  /**
   * Something damaged an entity.
   *
   * `sourceKind` is what lets a listener tell "a bullet arrived HERE" from "a rocket
   * detonated NEAR here" — the hitscan path reports the raycast impact point, the
   * projectile paths report the projectile's own position, so a listener reasoning
   * about precision is reasoning wrongly on one of the two without it.
   *
   * OPTIONAL, and that is a statement about the senders rather than about the
   * listeners: no listener reads it today. Declaring it required would have been
   * wrong in the other direction — it would have rejected the two projectile emitters
   * at compile time, which is the correct outcome for a *new* emitter and a
   * pointless one for existing code that has no reason to set a field nobody reads.
   */
  ENTITY_HIT: {
    targetId: EntityID;
    sourceId?: EntityID;
    abilityId?: string;
    amount: number;
    position: { x: number; y: number; z: number };
    /** 'hitscan' = impact point. 'projectile' = the projectile's own position. */
    sourceKind?: 'hitscan' | 'projectile';
    remainingHp?: number | null;
    maxHp?: number | null;
    killed?: boolean;
  };

  ENTITY_KILLED: {
    targetId: EntityID;
    killedBy?: EntityID;
    abilityId?: string;
    entityHandle?: number;
    position?: { x: number; y: number; z: number };
  };

  /** A gameplay ability was activated by an entity. */
  abilityCast: {
    entityId:  EntityID;
    abilityId: string;
  };

  // ── Frontier boss controller (Modul 8: individual bosses) ────────────────
  //
  // Declared for the same reason as `DUMMY_ENEMY_KILLED`: the boss controller
  // emits a six-event wire (spawn, phase, telegraph, heavy attack, affix
  // trigger, defeat) that the HUD bar, the VFX layer and the loot/death
  // branches all consume, and an undeclared event is a wire with no schema —
  // a renamed field on the emitter side is invisible to every subscriber.

  /** A boss registered. Emitted once per boss, at spawn. */
  BOSS_SPAWNED: {
    handle: number;
    /** The GAS/visual entity id, or null when no resolver is bound yet. */
    entityId: string | null;
    variantId: string;
    name: string;
    level: number;
    affix: 'frostAura' | 'storm' | 'reflective';
    affixLabel: string;
    position: { x: number; y: number; z: number } | null;
    phase: number;
    healthMultiplier: number;
  };

  /** A boss crossed a phase threshold (75% / 50% / 25%). */
  BOSS_PHASE_CHANGED: {
    handle: number;
    entityId: string | null;
    name: string;
    from: number;
    to: number;
    hpFraction: number;
    /** The targeting policy the new phase runs. */
    targetPolicy: 'aggro' | 'farthest' | 'weakest';
  };

  /** A heavy attack began its windup. The player's reaction window. */
  BOSS_TELEGRAPH: {
    handle: number;
    entityId: string | null;
    name: string;
    abilityId: string;
    position: { x: number; y: number; z: number };
    radius: number;
    windupSeconds: number;
    kind: 'ring' | 'pillar' | 'cone';
    phase: number;
  };

  /** A telegraphed heavy attack landed. */
  BOSS_HEAVY_ATTACK: {
    handle: number;
    entityId: string | null;
    abilityId: string;
    position: { x: number; y: number; z: number };
    targetId: string | null;
  };

  /** An affix behaviour fired — a pulse, a chain, or a shockback. */
  BOSS_AFFIX_TRIGGERED: {
    handle: number;
    entityId: string | null;
    affix: 'frostAura' | 'storm' | 'reflective';
    /** The entity the affix landed ON, or null for a self-directed pulse. */
    targetId: string | null;
    /** Set when the pulse applied an effect. */
    effectId: string | null;
    /** Set when the pulse fired an ability. */
    abilityId: string | null;
  };

  /** A boss died or was pruned. Emitted exactly once per boss. */
  BOSS_DEFEATED: {
    handle: number;
    entityId: string | null;
    name: string;
    affix: 'frostAura' | 'storm' | 'reflective';
    level: number;
  };

  /** A gameplay ability activation was requested for server validation. */
  abilityActivationRequested: {
    entityId: EntityID;
    abilityId: string;
    payload?: Record<string, unknown>;
  };

  ABILITY_PROJECTILE_SPAWNED: {
    abilityId: string;
    casterId: string;
    projectileId: string;
    entityId: string;
    position: { x: number; y: number; z: number };
    /**
     * The VfxSystem preset to play here, NAMED BY THE ABILITY'S TEMPLATE
     * (`AbilityTemplate.projectileFeedback.spawnPreset`).
     *
     * Absent when the ability names no cue, which is the normal case for most
     * projectiles — the consumer plays the generic element burst from the
     * damage-type path instead. Present here so the consumer plays the cue it is
     * told to rather than re-testing an ability id it already received.
     */
    preset?: string;
  };

  ABILITY_PROJECTILE_IMPACT: {
    abilityId: string;
    casterId: string;
    targetId: string;
    position: { x: number; y: number; z: number };
    preset?: string;
  };

  /**
   * A spilled loot item struck the ground — a bounce, or the contact that
   * stopped it.
   *
   * Emitted by `FrontierGroundDropSystem.stepSpills` at the exact line the
   * height test succeeds, because that is the ONLY place the collision is
   * known: the bounce is an analytic arc against a terrain sample, not a
   * physics engine, so there is no contact event to listen for and the sound
   * has to be announced from inside the integration.
   *
   * A presentation cue rather than a gameplay fact, which is why it rides the
   * bus instead of the system's injected ports: the ports exist so the system
   * reaches for nothing in the WORLD (spawn, terrain, gold). Nobody needs to
   * *answer* this — it is a broadcast, and the audio binding that consumes it
   * may not even be loaded.
   */
  LOOT_DROP_IMPACT: {
    position: { x: number; y: number; z: number };
    /** Closing speed at contact in m/s. Drives loudness. */
    speed: number;
    /** 1-based: which contact this is. Drives pitch, so a settling item falls. */
    contact: number;
    /** True when THIS contact is the one that put the item at rest. */
    resting: boolean;
  };

  /** Cooldown timer started for an ability on an entity. */
  cooldownStarted: {
    entityId:  EntityID;
    abilityId: string;
    duration:  number;
  };

  /** A GameMode plugin became the active mode. */
  gameModeStarted: {
    modeName: string;
  };

  /** Horde wave state changed. */
  hordeWaveState: {
    wave: number;
    status: 'waiting_to_start' | 'waiting' | 'active' | 'stopped' | 'initiated' | 'victory';
    enemyCount?: number;
    kills?: number;
    points?: number;
    streak?: number;
    maxStreak?: number;
    lastAward?: number;
    nextWaveIn?: number;
  };

  /** A horde encounter transitioned into active runtime simulation. */
  HORDE_STARTED: {
    wave: number;
    kills: number;
    timestamp: number;
  };

  /** Server confirmed horde encounter start. Canonical (only) bus name —
   *  the duplicate uppercase alias was removed 2026-12-14 with its sole,
   *  never-constructed subscriber. */
  horde_start_confirmed: {
    playerId: string;
    timestamp: number;
  };

  /** A runtime encounter finished and released its active budget slot. */
  ENCOUNTER_FINISHED: {
    encounterType: 'horde';
    status: 'stopped' | 'victory';
    wave: number;
    kills: number;
    timestamp: number;
  };

  /** The active GameMode ended (kill limit, time limit, etc.). */
  gameModeEnded: {
    modeName:  string;
    winnerId:  string | null;
    reason:    string;
  };

  /** A player entity was (re)spawned into the world. */
  playerSpawned: {
    entityId: EntityID;
    position: { x: number; y: number; z: number };
    isRespawn: boolean;
  };

  /** A remote player model was instantiated for rendering / hit detection. */
  playerModelSpawned: {
    playerId: EntityID;
    entityId: EntityID;
    position: { x: number; y: number; z: number };
  };

  /** A remote player model was removed from the scene. */
  playerModelRemoved: {
    playerId: EntityID;
    entityId: EntityID | null;
  };

  /** A prefab-backed world object was created. */
  prefabCreated: {
    prefabName: string;
    entityId: EntityID;
    objectId: string;
  };

  /** A prefab-backed world object was removed. */
  prefabRemoved: {
    prefabName: string;
    entityId: EntityID;
    objectId: string;
  };

  /** Remove stale placeholder visuals when the real prefab becomes available. */
  CLEANUP_PLACEHOLDER: {
    entityId: EntityID;
    networkEntityId: string;
    prefabName: string;
    timestamp: number;
  };

  /** A replication snapshot was applied to one or more entities. */
  replicationSnapshotApplied: {
    tick: number;
    entityIds: EntityID[];
  };

  /** A player's scoreboard entry changed (kill, death, assist). */
  scoreUpdated: {
    entityId: EntityID;
    score:    number;
    kills:    number;
    deaths:   number;
  };

  // ── Player Initialization Contract events ──────────────────────────────

  /**
   * Emitted by InventoryGridManager after a successful init() fetch.
   * Subscribers (bootstrapClientRuntime) use this to call weaponSystem.equip()
   * and mark the 'inventory' phase ready on EntityManager.
   */
  INVENTORY_READY: {
    playerId:       string;
    equippedWeapon: string | null;
    equippedArmor:  string | null;
    /** Full list of grid items fetched from the server inventory endpoint. */
    items:          InventoryGridItem[];
  };

  /**
   * Emitted by InventoryGridManager.useItem() once a consumable has actually
   * left the grid.
   *
   * AFTER the removal, never before: a subscriber that heals on a "used" event
   * has to be able to assume the item is gone, and a rollback after the heal
   * would be the same optimistic-write problem the drop path already has an
   * `onDropCommitted` for. `remaining` is the stack AFTER the decrement, so 0
   * means "that was the last one" without the subscriber recounting the grid.
   */
  INVENTORY_ITEM_USED: {
    itemId:     string;
    instanceId: string;
    remaining:  number;
  };

  /**
   * Emitted by InventoryGridUI when a drop is confirmed by the server.
   * Only fired after `dropItem` succeeds — never on the optimistic removal
   * or on a revert. Subscribers that act on the drop (e.g. VFX, sound) can
   * trust this event means the item is actually gone.
   */
  ITEM_DROPPED_FROM_INVENTORY: {
    itemId:     string;
    instanceId: string;
    quantity:   number;
  };

  /** Emitted by InventoryGridUI when a tome is right-clicked → "Open Skill Tree".
   * Phase 5 UI subscribes and opens that tome's per-tome tree in SkillPanel. */
  INVENTORY_OPEN_SKILL_TREE: {
    skillId: string;
  };

  /**
   * Emitted by SpellTomeProgression (2-systems) whenever a tome-gated skill's
   * cast eligibility flips — tome gained/lost, level or attribute change.
   * `reason` is the first unmet requirement in human text (null when castable),
   * so HUD surfaces can render the locked state without re-deriving it.
   */
  SPELL_TOME_ELIGIBILITY_CHANGED: {
    skillId: string;
    ok: boolean;
    reason: string | null;
  };

  /**
   * Emitted by SpellTomeProgression after INVENTORY_OPEN_SKILL_TREE, carrying
   * the held tome instance's progression snapshot for the inspect surface.
   * Flat primitives on purpose: the kernel event map stays free of
   * 2-systems view-model types.
   */
  SPELL_TOME_INSPECT_VIEW: {
    skillId: string;
    tomeItemId: string;
    instanceId: string;
    rank: number;
    xp: number;
    unspentPoints: number;
    upgrades: Record<string, number>;
    ok: boolean;
    reason: string | null;
  };

  /**
   * Emitted by SkillPanel when the player buys a tome upgrade point.
   * PlayController forwards it to the server as an `upgrade_tome` gameplay
   * command; the server re-validates points/rank/caps against the stored
   * instance state — this event carries intent only, never numbers to trust.
   */
  SPELL_TOME_UPGRADE_REQUESTED: {
    skillId: string;
    instanceId: string;
    axis: string;
  };

  /**
   * Emitted by EntityManager.markPlayerPhaseReady() once all four phases
   * (entity, inventory, abilities, avatar) are confirmed.
   * NetworkSyncSystem subscribes to this to open the commandSink gate.
   */
  PLAYER_INIT_COMPLETE: {
    playerId: string;
  };

  /**
   * Emitted by PlayerModelSystem.setLocalAppearance() and
   * _onLocalAppearanceStateChange() whenever the local player's avatar
   * appearance changes.
   * MultiplayerRuntimeCoordinator subscribes and calls mpClient.sendAppearance()
   * to broadcast the update to all peers in the room.
   */
  PLAYER_APPEARANCE_CHANGED: {
    playerId: string;
    appearance: {
      modelVariant?: string;
      textureStyle?: string;
      bodyColor?: number;
      accentColor?: number;
      skinColor?: number;
      legColor?: number;
      scaleX?: number;
      scaleY?: number;
      scaleZ?: number;
      heightScale?: number;
      widthScale?: number;
    };
  };

  // ── Network/Domain Bridge Events (Fix for Network/State Silos) ──────────

  /**
   * Emitted when MultiplayerClient receives INVENTORY_SYNC from server.
   * Published to gameBus to reach all domains (InventorySystem, UI, etc).
   * This bridges the gap between the network domain and gameplay domain.
   * 
   * CRITICAL: MultiplayerClient must bridge its internal emit() to gameBus.emit()
   * so that systems in other domains can listen to network events.
   */
  networkInventorySyncReceived: {
    inventory: Record<string, unknown>;
    timestamp: number;
  };

  networkInventoryError: {
    reason: string;
    timestamp: number;
  };

  /**
   * Emitted when local movement input is ready for network broadcast.
   * Bridges PlayController (foundation/controller) → gameBus → NetworkSyncSystem (network/sync).
   * Without this, movement input is isolated in the PlayController and never reaches NetworkSyncSystem.
   * 
   * CRITICAL: PlayController must emit this every frame so NetworkSyncSystem can
   * capture and broadcast movement to the server.
   */
  playerMovementInputCaptured: {
    entityId: string | null;
    forward: boolean;
    backward: boolean;
    left: boolean;
    right: boolean;
    jump: boolean;
    sprint: boolean;
    crouch: boolean;
    /**
     * Analog speed scale, 0..1 (absent = 1, full speed).
     *
     * The touch movement stick's deadzone-remapped magnitude. Optional and
     * defaulted on BOTH readers deliberately: a client that predicts with a
     * magnitude its authority ignores would drift and reconcile forever, and
     * an older client that never sends the field must keep moving at full
     * speed. The server sanitizes it into the same 0..1 range the client
     * computed it in.
     */
    moveMagnitude?: number;
    movementIntent: {
      jump: boolean;
      crouch: boolean;
    };
    yaw: number;
    pitch: number;
    authorityTag: 'normal' | 'admin_fly';
    reconciliationActive?: boolean;
    reconciliationPositionOverride?: { x: number; y: number; z: number };
    timestamp: number;
  };

  /**
   * Emitted when NetworkSyncSystem binds or unbinds local input to/from an entity.
   * Notifies all domains (UI, diagnostics, other systems) of binding state changes.
   * Prevents race conditions where UI or other systems need to know if the local
   * player entity is ready to receive input.
   */
  networkInputBindingChanged: {
    entityId: string | null;
    playerId: string | null;
    authority: 'local' | 'remote';
  };

  /**
   * Emitted when authoritative ammo state is synced from server to WeaponSystem.
   * Bridges WeaponSystem (gameplay/weapons) → gameBus → InventorySystem (gameplay/inventory).
   * Without this, ammo state is siloed in WeaponSystem and InventorySystem has no access.
   * 
   * CRITICAL: WeaponSystem.syncAuthoritativeAmmoState() must emit this to gameBus
   * so InventorySystem can receive and display accurate ammo counts to the player.
   */
  ammoStateSyncBridge: {
    playerId: string;
    weaponId: string;
    currentAmmo: number;
    reserveAmmo: number;
    isReloading: boolean;
  };

  /** Entity migration/replication lifecycle event */
  MIGRATE_COMPLETE: {
    oldEntityId: string;
    newEntityId: string;
    prefabName: string;
    success: boolean;
  };

  /** Lifecycle orchestrator transitioned to PLAY_ACTIVE phase */
  LIFECYCLE_PLAY_ACTIVE: {
    playerId: EntityID | null;
    entityId: EntityID | null;
    timestamp: number;
  };

  /** Full network synchronization data received from server */
  FULL_SYNC_DATA: {
    playerId: EntityID | null;
    tick: number;
    entityCount: number;
    timestamp: number;
    localPlayerId?: EntityID | null;
    entities?: Array<{
      id: EntityID;
      networkEntityId?: EntityID;
      isPlayerControlled?: boolean;
      IS_PLAYER_CONTROLLED?: boolean;
    }>;
  };

  INITIAL_MAP_SYNC: {
    mapData: {
      version: string;
      entityCount: number;
      entities: Array<Record<string, unknown>>;
      productionSync?: WorldProductionSyncPayload | null;
    };
    timestamp: number;
  };

  /** An entity was spawned into the world */
  ENTITY_SPAWNED: {
    entityId: EntityID;
    playerId: EntityID | null;
    entityType?: string;
    position?: { x: number; y: number; z: number };
    isPlayerControlled?: boolean;
    source?: string;
    profileId?: string;
    networked?: boolean;
    timestamp: number;
  };

  /** PlayController was bound to an entity for input handling */
  CONTROLLER_BOUND: {
    playerId: EntityID | null;
    entityId: EntityID | null;
    timestamp: number;
  };

  /** Request to set AI behavior state (will be validated/applied) */
  AI_BEHAVIOR_STATE_SET_REQUESTED: {
    entityId: EntityID;
    state: string; // e.g., 'patrol', 'chase', 'attack', 'idle'
    source?: 'editor_inspector' | 'runtime_debug' | 'system';
  };

  /** AI behavior state was changed on an entity */
  AI_BEHAVIOR_STATE_CHANGED: {
    entityId: EntityID;
    previousState: string;
    state: string;
    source?: 'editor_inspector' | 'runtime_debug' | 'system' | 'component_sync';
  };

  /** Lifecycle state of boot orchestrator changed */
  LIFECYCLE_CHANGED: {
    from: string;
    to: string;
    timestamp: number;
  };

  /** HUD ammo display synchronized with weapon system */
  HUD_AMMO_SYNC: {
    playerId: EntityID | null;
    weaponId: string | null;
    current: number;
    reserve: number;
    max: number;
    isReloading: boolean;
    timestamp: number;
  };

  /** Full sync data ready signal for multiplayer coordination */
  FULL_SYNC_READY: {
    tick: number;
    entityCount: number;
    timestamp: number;
  };

  /** Force inventory UI/state refresh once lifecycle reaches active play. */
  FORCE_INVENTORY_REFRESH: {
    phase: string;
    timestamp: number;
  };

  /** Force bridge systems to mirror binary runtime data into JSON state paths. */
  GLOBAL_STATE_REFRESH: {
    source: string;
    playerId?: string | null;
    timestamp: number;
  };

  /** Generic runtime state tick/update pulse for bridge subscribers. */
  STATE_UPDATE: {
    source: string;
    timestamp: number;
  };

  /**
   * Emitted by StateManager.get() when a path is not found at read time.
   * Replaces FATAL_STATE_MISSING — consumers log/monitor this instead of crashing.
   */
  LOG_STATE_MISSING_WARNING: {
    path: string;
    usedSchemaDefault: boolean;
    recoveryValue: unknown;
    timestamp: number;
  };

  /**
   * Emitted by hydrateStateManager() once all schema paths have been
   * pre-filled. LifecycleOrchestrator listens to this to unlock PLAY_ACTIVE.
   */
  STATE_HYDRATION_COMPLETE: {
    source: string;
    pathCount: number;
    filledCount: number;
    timestamp: number;
  };

  /**
   * Emitted by StateHydrationGuard.read() when the UI tries to bind a path
   * that is not yet available. UI layer should enter LOADING state.
   */
  UI_LOADING_STATE: {
    reason: 'STATE_NOT_HYDRATED' | 'STATE_PATH_NOT_IN_SCHEMA';
    path: string;
    timestamp: number;
  };

  /** Force-apply a normalized snapshot into NetworkSyncSystem immediately. */
  FORCE_SNAPSHOT: {
    snapshot: {
      tick: number;
      timestamp: number;
      ackInputSeq: number;
      /**
       * The highest input sequence the server has processed. Distinct from
       * `ackInputSeq`, and it takes precedence over it:
       * `resolveLastProcessedInputSequence` (NetworkSyncRuntime.ts:111) reads
       * this field first and only falls back to `ackInputSeq`, and the value it
       * returns is what prunes the pending-input queue.
       *
       * It was missing here while the producer emitted it
       * (`_toForcedNetworkSnapshot`), so this declaration described less than
       * the channel actually carries. Harmless to the compiler — the payload is
       * a function result, so no excess-property check fires — but anyone
       * reading this map would conclude the field does not exist.
       */
      lastProcessedInput?: number;
      lastProcessedInputTick?: number;
      entities: Array<{
        entityId: string;
        tick: number;
        /**
         * OPTIONAL ROTATION, and required to be so.
         *
         * The producer (`MultiplayerClient._toForcedNetworkSnapshot`) forwards
         * `entity.rotation` verbatim, which is genuinely absent for a partial
         * delta that MOVED an entity without TURNING it. Declaring it required
         * here would have forced somebody to invent a value, and the obvious
         * invention — zero — is the bug this shape was written to prevent:
         * `ReplicationSystem.applySnapshot` then has no choice but to coerce,
         * and every player snaps to facing north on every full sync.
         *
         * `position` stays REQUIRED for the same reason and the opposite
         * outcome: a transform with no position is not a transform update, and
         * the producer filters those entities out entirely rather than emitting a
         * half-record.
         */
        transform?: {
          position: { x: number; y: number; z: number };
          rotation?: { x: number; y: number; z: number };
          scale?: { x: number; y: number; z: number };
        };
        velocity?: { x: number; y: number; z: number };
        replicated?: Record<string, unknown>;
      }>;
    };
    source: string;
    timestamp: number;
  };

  /** A weapon fire attempt failed (ammo, cooldown, validation) */
  FIRE_FAILED: {
    entityId: EntityID;
    weaponId: string;
    reason: string;
    timestamp: number;
  };

  /** A hitscan weapon fired but missed its target */
  HITSCAN_MISS: {
    shooterId: EntityID;
    position: { x: number; y: number; z: number };
    direction: { x: number; y: number; z: number };
    timestamp: number;
  };

  /** HUD display of a fire failure */
  HUD_FIRE_FAILED: {
    playerId: EntityID | null;
    weaponId: string;
    reason: string;
    timestamp: number;
  };

  /** HUD display of a hitscan hit event */
  HUD_HITSCAN_HIT: {
    playerId: EntityID | null;
    targetId: EntityID | null;
    position: { x: number; y: number; z: number };
    damage: number;
    timestamp: number;
  };

  /** An entity died (health dropped to 0 and was removed) */
  ENTITY_DIED: {
    entityId: EntityID;
    killerId: EntityID | null;
    cause?: string;
    timestamp: number;
  };

  /** ─ PERMANENT-BINDING-GUARD: Force full sync to unlock bindings after reconciliation ─ */
  FORCE_FULL_SYNC: Record<string, never>;

  /** ─ PERMANENT-BINDING-GUARD: Runtime reset unlocks all binding locks ─ */
  RUNTIME_RESET: Record<string, never>;

  /** UI2DSystem initialization complete - plugins may now safely access UI systems */
  UI_READY: {
    source: string;
    systemId: string;
  };

  /** A projectile was spawned by the ProjectileSystem. */
  PROJECTILE_SPAWNED: {
    shooterId: string;
    instigatorId: string;
    projectileId: string;
    blueprintId: string;
    origin: { x: number; y: number; z: number };
    direction: { x: number; y: number; z: number };
    predicted: boolean;
  };

  /** A projectile impacted a target. */
  PROJECTILE_HIT: {
    shooterId: string;
    projectileId: string;
    blueprintId: string;
    targetId: string;
    point: { x: number; y: number; z: number };
    damage: number;
    damageType: string;
  };

  /** A projectile expired (lifetime reached or destroyed). */
  PROJECTILE_EXPIRED: {
    projectileId: string;
    blueprintId: string;
    ownerId: string;
  };

  /** A projectile spawned cluster sub-projectiles. */
  PROJECTILE_CLUSTER: {
    sourceProjectileId: string;
    clusterCount: number;
  };

  /** A skill tree evolution node was unlocked by the player. */
  SKILL_NODE_UNLOCKED: {
    skillId: string;
    nodeId: string;
    nodeName: string;
    socketId: string;
    timestamp: number;
  };

  /** Benchmark tick timing, published by the kernel each tick. */
  KERNEL_TICK_TIME: { ms: number; tick: number };

  /** Benchmark BITE frame recorded by BinaryTraceExporter. */
  BITE_FRAME_RECORDED: { frameIndex: number; timestamp: number };

  /** Dummy army spawned by DummyEnemySystem. */
  DUMMY_ARMY_SPAWNED: { count: number; handles: number[]; origin: { x: number; y: number; z: number }; spacing: number; timestamp: number };

  /** Entity took damage. */
  ENTITY_TOOK_DAMAGE: { entityId: string; amount: number; source?: string };

  /** Horde clear enemies requested. */
  hordeClearEnemiesRequested: undefined;

  /** Apply damage request. */
  APPLY_DAMAGE_REQUESTED: { targetId: string; damageAmount: number; damageType: string; sourceId: string };

  /** Dummy enemy died. */
  DUMMY_DIED: { handle: number };

  /** DomainTest cross-domain event payload. */
  TEST_CROSS_DOMAIN_EVENT: { testData: string; timestamp: number };

  /** DomainTest cleanup event payload. */
  TEST_CLEANUP_EVENT: undefined;
}
