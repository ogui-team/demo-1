import { WebSocket } from 'ws';
import type { TropicalHorrorArchetypeId, FrontierArchetypeId, SimulationProfile, PhysicalDamageSplit } from '@shared/contracts';
import { cloneTropicalHorrorArchetypeAppearance, CHARACTER_GENDERS, RACE_IDS, VOCATION_IDS, DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID, PHYSICS_CONSTANTS, SNAPSHOT_ALLOWED_ENTITY_TYPES, SNAPSHOT_RELEVANCE_RADIUS, mobXpForArchetype, levelForXp, sanitizeFrontierCreditedItemMetadata, sanitizeFrontierAllocation, FRONTIER_ARCHETYPES, isNightTime, type TomePlayerSnapshot, type MountVariantId, type MountGearSlot, MOUNT_VARIANTS, MOUNT_GEAR, MOUNT_SUMMON_CONFIG, GALLOP_SPEED_MULT, getMountVariantStats, getMountGear, type GuildDef, type VaultItem, type GuildRank } from '@shared/contracts';
import { characterStore } from '../auth/character-store';
// Phase 3: the authored zone table. This is the only reason `_armFrontierPackZones`
// can use real tiers and real population caps instead of the hard-coded tier 1
// it was born with. The table is content, not behaviour, which is what makes it
// safe to read from the server at all.
import { AURELIA_SPAWN_ZONES, getAureliaWalkableSurfaceHeightAt, AURELIA_RESPAWN_ANCHORS, getDungeonPack, getPackArchetypeForVariantBand, dungeonRunModifierFor, rankForClearTime, selectSeededSpawnSubset, GOLD_ITEM_ID, RISK_MODE_GOLD_MULTIPLIER, PERK_ITEM_IDS, CHAIN_LIGHTNING_EVERY_NTH_HIT, CHAIN_LIGHTNING_DAMAGE_FACTOR, CHAIN_LIGHTNING_RANGE_M, FROST_NOVA_RADIUS_M, FROST_SLOW_DURATION_MS, DASH_GRACE_MS, VAMPIRIC_HEAL_FRACTION, type DungeonRunModifier, type LeaderboardEntry, type PerkId } from '@shared/contracts';
import { isGoldItemId } from '../data/itemCatalog';
import { isAureliaFrontierMap } from '@shared/contracts';
// The quest table and shapes live in shared-contracts so the server and the client
// read ONE definition rather than two that drift. See `quest-contracts.ts` for why
// the state machine stayed on the client and this did not move.
import { FRONTIER_QUESTS } from '@shared/contracts';
// Where the quest-givers stand. Shared with the client on purpose: the client
// reports "I walked into this ring" and this side decides whether that is true,
// and two sides computing one ring from one table cannot disagree.
import { getAureliaNpc, isInsideNpcRange } from '@shared/contracts';
// The zone discovery disc, as the same pure test the client's registry runs.
// `quest_reach_zone` adjudication must agree with client-side discovery about
// what "inside this zone" means, and the stateful `discoverNear` cannot answer
// that question without side effects — hence the extracted predicate.
import { isInsideZoneDiscoveryRadius } from '@shared/contracts';
// Phase 6: waypoint discovery and teleport. Server-side rules so the server validates
// the same logic the client reads.
import {
  FRONTIER_WAYPOINTS,
  isWaypointId,
  nearestWaypoint,
  type FrontierWaypoint,
  type WaypointDiscoveryLedger,
  createWaypointLedger,
  tryDiscoverWaypoint,
  getPlayerDiscoveredWaypoints,
  validateWaypointTeleport,
} from '../gameplay/FrontierWaypoint';
import {
  createWorldMapLedger,
  tryWalkConnection,
  tryCompleteAct,
  tryUnlockGate,
  tryDiscoverRegion,
  discoverRegionsNear,
  type WorldMapLedgerState,
} from '../gameplay/WorldMapStateLedger';
import { marshalWorldMapState } from '@shared/contracts';
import { FrontierQuestRuntime } from '../actor/FrontierQuestRuntime';
import type {
  PlayerState,
  EntityState,
  Vec3,
} from '@shared/contracts';

// Re-export types for use by session runtimes
export type { PlayerState, EntityState };
import { AuthoritativeActorRuntime } from '../actor/AuthoritativeActorRuntime';
import {
  createFrontierServerMobProfile,
  createSeededRandom,
  FRONTIER_SERVER_MOB_PROFILE_ID,
  pruneMobMemory,
  type MobMemory,
} from '../actor/FrontierServerMob';
import { isActorPositionUsable, resolveActorMovement } from '../actor/ActorRuntimeSupport';
import {
  FrontierPackRuntime,
  PACK_ARCHETYPES_BY_ID,
  type FrontierMobDeath,
  type FrontierPackMob,
  type FrontierPackWorldState,
  type PackZone,
} from '../actor/FrontierPackRuntime';
import { createLootRoller, PICKUP_COOLDOWN_MS } from '../actor/FrontierLootTable';
import {
  PackSnapshotSender,
  type PackSnapshotPayload,
} from '../actor/FrontierPackSnapshot';
import {
  PerPlayerPackSnapshotRouter,
  type PackRecipient,
} from '../actor/PerPlayerPackSnapshotRouter';
import {
  buildDropWorldObject,
  InMemoryDropPickupStore,
  resolveItemPickup,
} from '../gameplay/ItemPickupCommands';
// Phase 4: the server inventory writer. This replaces the `creditItem: () =>
// false` stub that left every loot drop on the ground.
import {
  creditItem,
  MAX_ENHANCEMENT_LEVEL,
  type CreditedItemMetadata,
} from '../gameplay/ServerInventoryWriter';
// Tome authority: possession/requirements/progression/upgrades + credit-time
// minting (fresh tome state, rolled weapon skins). Ports-based, so this file
// only adapts the singleton inventory and the session player map.
import { ServerTomeService } from '../gameplay/ServerTomeService';
// The quest weapon-step reward. The DECISION lives in `planPlusTierStepGrant` so
// it can be tested without booting a session; this file keeps only the write,
// because the write is what owns the dirty flag, the version bump, the disk save
// and the change event.
import { planPlusTierStepGrant } from '../gameplay/PlusTierSteps';
// Explicit MMO portal/instance contracts (persistent overworld -> instanced dungeon).
import {
  findDungeonPortalById,
  LANDMARK_DUNGEON_PORTALS,
  RETURN_ANCHOR_EXIT_DISTANCE_M,
  SUNWELL_DUNGEON_PORTAL,
  DOWNED_DURATION_DUNGEON_MS,
  DOWNED_DURATION_HUB_MS,
  POST_REVIVE_GRACE_MS,
  POST_REVIVE_HP_FRACTION,
  REVIVE_CANCEL_RANGE_M,
  REVIVE_DURATION_MS,
  REVIVE_RANGE_M,
  type WorldReturnAnchor,
} from '@shared/contracts';
// The server-side gold balance. Gold is an inventory item on both sides, not a
// `PlayerState` field, so this reads the grid — see `GOLD_ITEM_IDS` for why five
// denominations are one balance.
//
// `getGoldBalance` is deliberately NOT imported here. It was, via a
// `_getGoldBalance` wrapper that nothing called: the only plausible consumer was
// a diagnostics entry, and `getNetworkDiagnostics()` is served by an
// UNAUTHENTICATED `/status`. A per-player economic figure on an open endpoint is
// a leak, so the wrapper is gone rather than left waiting to be wired up to one.
// Per-player gold is reachable through `goldPorts`, which is private, and through
// the quest runtime's own `canAfford`/`spendGold` ports — both session-internal.
import {
  canAfford,
  creditGold,
  getGoldBalance,
  spendGold,
  type GoldBalancePorts,
} from '../gameplay/GoldBalance';
import { createIdleInputState } from '../movement/MovementRuntime';
import {
  ALL_DUNGEON_PORTALS,
  AURELIA_NPCS,
  AURELIA_SEATS,
  AURELIA_VENDORS,
  RP_BEG_DONATE_GOLD,
  RP_CAMPFIRE_DURATION_MS,
  RP_NOTICE_BOARD_MAX_ENTRIES,
  RP_NOTICE_BOARD_MAX_TEXT_LENGTH,
  RP_PILGRIM_BLESSING_DURATION_MS,
  RP_PILGRIM_BLESSING_RANGE_M,
  VOCATION_PROFILES,
  WANTED_ARREST_COOLDOWN_MS,
  WANTED_ARREST_DURATION_MS,
  isEmoteId,
  sanitizeFrontierJobId,
  sanitizeRaceId,
  sanitizeVocationId,
  seatSitPosition,
  PLAYER_INTEREST_RADIUS_M,
  MAX_REPLICATED_REMOTE_PLAYERS,
  RACE_PROFILES,
  raidBossHealthScale,
  type EmoteId,
  type RPNoticeBoardEntry,
} from '@shared/contracts';
import { inventoryManager } from '../system/InventoryManager';
import { CATALOG_MAP } from '../data/itemCatalog';
import { accountIdOfSessionPlayerId } from '../session/sessionIdentity';
import { CollisionAuthoritySystem, CollisionHistoryFrame } from 
'../collision/CollisionAuthoritySystem';
import { ChatSystem } from '../gameplay/ChatSystem';
import { TimeOfDaySystem } from '../gameplay/TimeOfDaySystem';
import { SNAPSHOT_DELTA_MODE, SNAPSHOT_SCHEMA_VERSION } from '../snapshot/SnapshotContract';
import { withSimulationProfile } from '../system/CapacityConfig';
import { type LobbyRoom, type RoundState } from '../sessionContracts';
import {
  ABILITY_VALIDATION_PROFILES,
  type PlayerDebugStatusOverride,
  type PlayerMovementStatus,
  type PlayerStatusMovementModifier,
} from '../rules/AbilityRules';
import { type GameplayEvent, type PlayerMovementIntent } from '../gameplay/GameplayTypes';
import { executeLegacySessionAction, shouldIgnoreLegacyAction } from '../gameplay/LegacySessionActions';
import {
  applyPlayerMovementStep,
  sanitizePlayerInput,
  type PlayerInputState,
} from '../movement/MovementRuntime';
import { broadcastWorldDelta, createInitialSnapshotDiagnostics, type SnapshotDiagnostics } from '../snapshot/SnapshotBroadcast';
import { VisibilityMemory, VisibilityProbe } from '../snapshot/ServerVisibility';
import { AoiBroadcaster } from '../snapshot/AoiBroadcaster';
import {
  cloneStatusMovementModifier,
  refreshPlayerStatusMovementModifier,
  statusMovementModifiersEqual,
} from '../gameplay/StatusRuntime';
import { executeGameplayCommand, mapLegacyGameplayAction, readTradeItems, type GameplayCommand } from '../gameplay/GameplayCommands';
import { depositFromInventory, withdrawToInventory } from '../gameplay/bankTransfer';
import { createBankState, deposit, withdraw, getSlots, type BankState } from '@shared/contracts';
import { createTradeState, createTrade, acceptTrade, declineTrade, cancelTrade, getPending, type TradeState, type TradePorts, type TradeOfferedItem } from '@shared/contracts';
import { DEFAULT_WAGON_STATS, CARAVAN_ROUTE_WAYPOINTS, resolveWaypointById, isRouteComplete, type CaravanInstance } from '@shared/contracts';
import { createGatheringState, gather, getProgress, grantGatheringXp, AURELIA_GATHERING_NODES, getNode, type GatheringSkillState } from '@shared/contracts';
import { CraftingService } from '../gameplay/CraftingService';
import { AuctionHouseService } from '../gameplay/AuctionHouseService';
import { GuildService } from '../gameplay/GuildService';
import { FactionService } from '../gameplay/FactionService';
import { sqliteAccountDatabase } from '../db/SQLiteAccountDatabase';
import { createBestiaryState, onFirstSight, onFirstKill, isUnlocked, isBestiaryVariantId, type BestiaryState } from '@shared/contracts';
import { createSocialListState, addFriend, addIgnore, removeFriend, removeIgnore, listEntries, type SocialListState } from '@shared/contracts';
import { resolveSocialMechanic, isValidSocialMechanicId, type SocialMechanicId } from '@shared/contracts';
import { applyAbilityMovementStatuses, applyMovementStatus } from '../gameplay/StatusEffects';
import { getWeaponRule, sanitizeWeaponId } from '../rules/WeaponRules';
import { classifyHitLocation, type HitLocation } from '../rules/hitLocation';
import { ensureWeaponState, resetWeaponState, updateWeaponRuntime, type WeaponRuntimeState } from '../rules/WeaponRuntime';
import { createWorldObjectFromRequest, getWorldObjectHalfExtents, nextWorldObjectId, type WorldObjectState } from '../world/WorldObjects';
import {
  canClientMutateWorldObject,
  objectHalfExtents,
  WorldObjectStore,
  type ManagedWorldObject,
} from '../world/WorldObjectStore';
import { WorldObjectMapView } from '../world/WorldObjectMapView';
import {
  createWorldObjectIntentPorts,
  executeWorldObjectCommand,
  isWorldObjectCommand,
  mapWorldObjectAction,
  toReplicated,
} from '../gameplay/WorldObjectCommands';
import { captureEntityHistoryFrame, findClosestHistoryFrame, resolveRayHitLocation, type EntityHistoryFrame,
  validatePlayerRayTarget } from '../session/combatValidationRuntime';
import { processPlayerInput } from '../session/playerInputRuntime';
import { syncJoinedPlayerState } from '../session/playerJoinRuntime';
import { applyPlayerDamage, processRespawns, regenPlayerShields, scheduleRespawn } from '../session/playerLifecycleRuntime';
import { applyPlayerArchetypeState, createPlayerState, getPlayerSpawnPoint, resetPlayerRuntimeState } from '../session/playerSessionRuntime';
import { SpawnPointRegistry } from '../session/SpawnPointRegistry';
import { isEntityAllowedForSnapshot, isWorldObjectAllowedForSnapshot } from '../session/SnapshotFilter';
import { SpawnSystem } from '../session/SpawnSystem';
import { activateRoundState, advanceActiveRoundClock, buildPlayerScoreSummary, completeRoundState, createScheduledRoundState, selectRoundWinner } from '../session/roundLifecycle';
import { applyActivePlayerMovement, updateActorRuntimeForPopulations, type ActorPopulationRequest } from '../session/tickRuntime';
import { DiagnosticsHelper, snapshotAuditEnabled } from '../session/DiagnosticsHelper';
import { CollisionHelpers } from '../session/CollisionHelpers';
import {
  sanitizeAngle, sanitizePitch, sanitizeOptionalVec3, sanitizeOrigin, sanitizeDirection, sanitizeTimestamp,
  readFiniteNumber, clamp01, distance, normalizePlanarDirection, validateHitscan, validatePlayerRayTargetFn,
  validateAbilityUse, buildAbilityMovementIntent,
} from '../session/playerValidationRuntime';
import { broadcastAll, broadcastOthers, sendTo } from '../session/broadcastRuntime';
import { ServerAudioEngine } from '../gameplay/audio/ServerAudioEngine';

/**
 * Live mobs of the frontier server-mob profile, and the session-wide cap.
 *
 * Both are 1 and small. The sprint plan's Phase 2 acceptance test is "one
 * server-authoritative mob replicates cleanly" — raising the population before
 * that passes would turn one unverified assumption into N of them and make a
 * failure much harder to read. Phase 3 raises these once replication is proven.
 */
const FRONTIER_SERVER_MOB_MAX_INSTANCES = 1;
const FRONTIER_SERVER_MOB_POPULATION_BUDGET = 1;

/**
 * Fold a session id into a 32-bit seed.
 *
 * FNV-1a rather than `parseInt` or a char sum: session ids are strings, and a
 * weak fold would put `room-1` and `room-11` on the same stream, so two
 * simultaneously-running sessions would produce identical mob behaviour and
 * any comparison between them would be meaningless.
 */
function hashSessionId(sessionId: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < sessionId.length; index += 1) {
    hash ^= sessionId.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Read an item's enhancement level out of its grid metadata.
 *
 * MOVED to `gameplay/PlusTierSteps.ts` as `readEnhancementLevel`. It used to be a
 * private function here, which meant the rule could only be exercised by booting
 * a `GameSession` — so it had no test and could only be verified by reading it.
 * The re-export below keeps every existing import site working.
 */
export { readEnhancementLevel } from '../gameplay/PlusTierSteps';

export function sanitizePlayerAppearancePayload(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Record<string, unknown>;
  const sanitized: Record<string, unknown> = {};

  if (candidate.modelVariant === 'operator' || candidate.modelVariant === 'scout' || candidate.modelVariant === 'heavy') {
    sanitized.modelVariant = candidate.modelVariant;
  }
  // Gender reads the SHARED member list (`CHARACTER_GENDERS`), not a private
  // copy. The private copy used to list only masculine/feminine/neutral, so
  // `undead` — the skeleton silhouette the avatar builder draws for graveborn
  // characters — was stripped here and every peer rebuilt a default masculine
  // avatar: "my skeleton never shows for my friend". One list, one owner:
  // `character-identity.ts` in shared contracts.
  if (typeof candidate.gender === 'string'
    && (CHARACTER_GENDERS as readonly string[]).includes(candidate.gender)) {
    sanitized.gender = candidate.gender;
  }
  // Race + vocation ride the appearance so peers/nametags render the body
  // type and calling without a second channel — same shared-list rule as
  // gender above (a private copy here is how `undead` got stripped).
  if (typeof candidate.raceId === 'string'
    && (RACE_IDS as readonly string[]).includes(candidate.raceId)) {
    sanitized.raceId = candidate.raceId;
  }
  if (typeof candidate.vocationId === 'string'
    && (VOCATION_IDS as readonly string[]).includes(candidate.vocationId)) {
    sanitized.vocationId = candidate.vocationId;
  }
  if (typeof candidate.cosmeticProductId === 'string'
    && /^[a-zA-Z0-9_-]{1,80}$/.test(candidate.cosmeticProductId)) {
    sanitized.cosmeticProductId = candidate.cosmeticProductId;
  } else if (candidate.cosmeticProductId === null) {
    sanitized.cosmeticProductId = null;
  }
  if (candidate.textureStyle === 'flat' || candidate.textureStyle === 'checker' || candidate.textureStyle === 'stripes' || candidate.textureStyle === 'digital') {
    sanitized.textureStyle = candidate.textureStyle;
  }

  // Every numeric field of the shared `CharacterAppearance`: the bone colour
  // (the skeleton's skull/ribs tint) and the silhouette proportions were
  // missing from this list, so they silently reset to defaults on every peer.
  const numericKeys = ['bodyColor', 'accentColor', 'skinColor', 'legColor', 'boneColor', 'scaleX', 'scaleY', 'scaleZ', 'heightScale', 'widthScale', 'chestSize', 'shoulderWidth', 'armLength'] as const;
  for (const key of numericKeys) {
    const next = candidate[key];
    if (typeof next === 'number' && Number.isFinite(next)) {
      sanitized[key] = next;
    }
  }

  return Object.keys(sanitized).length > 0 ? sanitized : null;
}

const PLAYER_MOVE_SPEED = PHYSICS_CONSTANTS.PLAYER_MOVE_SPEED;
const PLAYER_MOVE_ACCELERATION = PHYSICS_CONSTANTS.PLAYER_MOVE_ACCELERATION;
const PLAYER_COLLISION_RADIUS = PHYSICS_CONSTANTS.PLAYER_COLLISION_RADIUS;
const PLAYER_EYE_HEIGHT = PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT;
  const PLAYER_CROUCH_HALF_HEIGHT = PHYSICS_CONSTANTS.PLAYER_CROUCH_HALF_HEIGHT;
  const PLAYER_STANDING_HALF_HEIGHT = PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT;
const PLAYER_MAX_CORRECTION_DISTANCE = PHYSICS_CONSTANTS.PLAYER_MAX_CORRECTION_DISTANCE;
const PLAYER_JUMP_IMPULSE = PHYSICS_CONSTANTS.PLAYER_JUMP_IMPULSE;
const PLAYER_GRAVITY = PHYSICS_CONSTANTS.PLAYER_GRAVITY;
const PLAYER_JUMP_BUFFER_SECONDS = PHYSICS_CONSTANTS.PLAYER_JUMP_BUFFER_SECONDS;
const PLAYER_COYOTE_TIME_SECONDS = PHYSICS_CONSTANTS.PLAYER_COYOTE_TIME_SECONDS;
const PLAYER_AIR_CONTROL_FACTOR = PHYSICS_CONSTANTS.PLAYER_AIR_CONTROL_FACTOR;
const ROUND_START_DELAY_MS = 1200;
const SHIELD_DASH_HORIZONTAL_IMPULSE = PHYSICS_CONSTANTS.SHIELD_DASH_HORIZONTAL_IMPULSE;
const ALLOW_DEBUG_STATUS_HOOKS = process.env.NODE_ENV !== 'production' && process.env.DISABLE_DEBUG_STATUS_HOOKS !== '1';

/**
 * Validate a metadata bag into the subset that survives a round trip.
 *
 * Delegates to shared contracts for multiplayer parity (server + client share
 * the same rolled-metadata whitelist/clamps). Returns undefined when nothing
 * valid survives; `hasPerInstanceState` uses that to decide stackability.
 */
function sanitizeCreditedItemMetadata(raw: unknown): CreditedItemMetadata | undefined {
  return sanitizeFrontierCreditedItemMetadata(raw) as CreditedItemMetadata | undefined;
}

/**
 * Compute the dungeon-exit anchor for an entry: from the portal centre,
 * away from the gate along the direction the player approached from,
 * standoff metres out, terrain-seated. The approach direction (rather
 * than an authored facing) is what guarantees "outside the trigger,
 * back where I came from" for every portal shape; a player standing on
 * the centre degenerates to +Z.
 */
export function computeDungeonReturnAnchor(
  portal: { id: string; x: number; z: number },
  playerPos: { x: number; z: number },
  worldId: string,
  groundYAt: (x: number, z: number) => number,
): WorldReturnAnchor {
  const dx = playerPos.x - portal.x;
  const dz = playerPos.z - portal.z;
  const len = Math.hypot(dx, dz);
  const dirX = len > 0.01 ? dx / len : 0;
  const dirZ = len > 0.01 ? dz / len : 1;
  const x = portal.x + dirX * RETURN_ANCHOR_EXIT_DISTANCE_M;
  const z = portal.z + dirZ * RETURN_ANCHOR_EXIT_DISTANCE_M;
  return {
    worldId,
    x,
    y: groundYAt(x, z),
    z,
    yaw: Math.atan2(dirX, dirZ),
    landmarkId: portal.id,
  };
}

export class GameSession {
  readonly sessionId: string;

  private room: LobbyRoom;
  private players: Map<string, PlayerState> = new Map();
  /**
   * Tome authority (possession/requirements/progression/upgrades), wired to
   * the singleton inventory and this session's player snapshots. One instance
   * per session; the credit-minting hook in `_creditItemToPlayer` shares it.
   */
  private readonly _tomeService = new ServerTomeService({
    getInventory: (playerId) => inventoryManager.get(this.inventoryIdFor(playerId)),
    setInstanceMetadata: (playerId, instanceId, metadata) =>
      inventoryManager.setInstanceMetadata(this.inventoryIdFor(playerId), instanceId, metadata).ok,
    getSnapshot: (playerId) => this._tomePlayerSnapshot(playerId),
  });
  /** Active revive channels, keyed by the REVIVER's session player id. */
  private reviveChannels = new Map<string, { targetId: string; progress: number }>();
  /** Dungeon run identity (G3): modifier + seed + activated spawn subset. */
  private dungeonRunModifier: DungeonRunModifier = 'NORMAL';
  private dungeonRunSeed = 0;
  private dungeonSelectedSpawns: number[] | null = null;
  /** Dungeon run tracker (G3-T2): per-player accumulators + clear state. */
  private runStartedAtMs: number | null = null;
  private runCleared = false;
  private runStats = new Map<string, { kills: number; damageDealt: number; damageTaken: number }>();
  /** Perk state (G3-T3): chain hit counters + dash-trigger tracking. */
  private perkHitCounters = new Map<string, number>();
  private perkPrevPositions = new Map<string, { x: number; z: number }>();
  private perkDashReadyAt = new Map<string, number>();
  private entities: Map<string, EntityState> = new Map();
  private wsToId: Map<WebSocket, string> = new Map();
  private inventoryIdByPlayer: Map<string, string> = new Map();
  private botSockets: Map<string, WebSocket> = new Map();
  private botNextShotAt: Map<string, number> = new Map();
  private snapshots: Map<string, Map<string, Record<string, unknown>>> = new Map();
  /**
   * The authoritative world-object set, including the ownership the plain
   * `worldObjects` map had no room for. Every read and write of world-object
   * state goes through here; the raw map is kept only as the mirror the
   * snapshot and join paths iterate.
   */
  private readonly worldObjectStore = new WorldObjectStore();
  /**
   * Facade over the store, so the ~20 existing read/write sites keep working
   * while ownership is enforced underneath. See `WorldObjectMapView`.
   */
  private readonly worldObjects = new WorldObjectMapView(this.worldObjectStore);
  private weaponStates: Map<string, WeaponRuntimeState> = new Map();
  private heldItemIds: Map<string, string> = new Map();
  private entityHistoryFrames: EntityHistoryFrame[] = [];
  private collisionHistoryFrames: CollisionHistoryFrame[] = [];
  private pendingGameplayEvents: GameplayEvent[] = [];
  private abilityCooldowns: Map<string, Map<string, number>> = new Map();
  private activeSummons: Map<string, Array<{ abilityId: string; expiresAt: number }>> = new Map();
  /** Player mount states keyed by playerId. */
  private playerMountStates: Map<string, {
    status: 'casting' | 'active';
    castUntilMs?: number;
    instanceId: string;
    variantId: MountVariantId;
    position: { x: number; y: number; z: number };
    rotation: number;
    stamina: number;
    maxStamina: number;
    isGalloping: boolean;
    gear: Partial<Record<MountGearSlot, string>>;
    ownerId: string;
    summonCooldownMs: number;
  }> = new Map();
  /** Player mount cooldowns keyed by cooldownKey. */
  private playerMountCooldowns: Map<string, number> = new Map();
  /** Last tick at which mount cast/stamina/gallop were advanced, for delta-time stamina math. */
  private _lastMountUpdateMs: number | null = null;
  /** Convoy reputation points per player (E4), server-owned. */
  private readonly convoyReputation = new Map<string, number>();
  /** Next ambush tick per convoy id (E4). */
  private readonly caravanAmbushAt = new Map<string, number>();
  private worldObjectSequence = 0;
  /** Counters surfaced by the diagnostics dump; see `getDiagnostics()`. */
  private readonly worldObjectCommandStats = { accepted: 0, rejected: 0, clamped: 0 };
  private readonly collisionAuthority: CollisionAuthoritySystem;
  private readonly timeOfDaySystem = new TimeOfDaySystem();
  /** Point 17: server-side occlusion. See `snapshot/ServerVisibility.ts`. */
  private readonly visibilityProbe: VisibilityProbe;
  private readonly visibilityMemory: VisibilityMemory;
  private readonly actorRuntime: AuthoritativeActorRuntime;
  /**
   * Spatial-hash-driven AOI filter for the entity broadcast.
   *
   * Replaces the O(N²) linear relevance scan in `broadcastWorldDelta` with
   * an O(1) grid query per player. The grid is rebuilt once per tick from
   * the current entity set, then each player's relevant entities are
   * collected from the 9 cells surrounding them.
   *
   * See `AoiBroadcaster` for the implementation and `SpatialHashGrid`
   * for the zero-allocation grid itself.
   */
  private readonly aoiBroadcaster = new AoiBroadcaster({
    cellSize: 100,
    maxEntities: 1024,
    relevanceRadius: SNAPSHOT_RELEVANCE_RADIUS,
  });
  private readonly spawnSystem: SpawnSystem;
  private readonly spawnPointRegistry: SpawnPointRegistry;
  private readonly hasCosmeticEntitlement: (playerId: string, productId: string) => boolean;
  private snapshotDiagnostics: SnapshotDiagnostics = createInitialSnapshotDiagnostics();

  // ── RP world state (hub social layer) ───────────────────────────────────
  /** Placed campfires by id. `rp_campfire_place` writes, the tick expires. */
  private readonly rpCampfires = new Map<string, { ownerId: string; x: number; y: number; z: number; expiresAtMs: number }>();
  /** Notice-board entries, oldest first, capped at the contract maximum. */
  private rpNoticeBoard: RPNoticeBoardEntry[] = [];
  /** Per-actor RP cooldown until-stamps (`${kind}:${actorId}[:${targetId}]`). */
  private readonly rpCooldowns = new Map<string, number>();
  /** Per-pilgrim last blessing pulse, so the aura ticks at 1 Hz not 60 Hz. */
  private readonly rpBlessingPulseAt = new Map<string, number>();

  // ── Raid instance state ─────────────────────────────────────────────────
  /** Set by the lobby when this session is a raid-group instance. */
  private raidGroupKey: string | null = null;
  private raidSize = 0;
  private readonly aoiKnownByPlayer = new Map<string, Set<string>>();
  private raidSoaks: Array<{ bossEntityId: string; center: { x: number; y: number; z: number }; radiusM: number; requiredPlayers: number; soakCount: number; expiresAtMs: number }> = [];
  private raidNextSoakAtMs = 0;
  private raidSoakBroadcastAtMs = 0;

  private tick = 0;
  private tickRate = 60; // FIXED: Increased from 20 Hz to 60 Hz to match client frame rate (fixes rubberbanding)
  private tickInterval: ReturnType<typeof setInterval> | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private roundStartTimer: ReturnType<typeof setTimeout> | null = null;
  private hordeStartBroadcasted = false;
  private serverAudioEngine: ServerAudioEngine | null = null;

  private roundState: RoundState;

  constructor(
    room: LobbyRoom,
    tickRate = 60,
    hasCosmeticEntitlement: (playerId: string, productId: string) => boolean = () => false,
    private readonly requestDungeonTransfer?: (request: {
      returnAnchor?: WorldReturnAnchor | null;
      riskMode?: boolean;
      ws: WebSocket;
      playerId: string;
      portalId: string;
      dungeonId: string;
      map: string;
      seed: number;
      maxPlayers: number;
    }) => void | Promise<void>,
    private readonly hooks?: {
      /** Full-party wipe in a dungeon instance: exit everyone to their return anchors. */
      onDungeonPartyWipe?: (playerIds: string[]) => boolean;
      /** A dungeon run cleared: persist + report record status. */
      onDungeonRunCleared?: (record: LeaderboardEntry) => { isServerRecord: boolean; previousBestMs: number | null };
      /** Social roster lookup for RP/party/raid chat by SESSION player id. */
      getGroupMemberIds?: (playerId: string, kind: 'party' | 'raid') => readonly string[] | null;
      /** Raid commands arrive here (the raid service lives with the lobby). */
      onRaidCommand?: (ws: WebSocket, playerId: string, command: unknown) => void;
    },
  ) { // FIXED: Default param changed from 20 to 60
    this.sessionId = room.id;
    this.room = room;
    this.tickRate = tickRate;
    this.hasCosmeticEntitlement = hasCosmeticEntitlement;
    // Assigned here rather than in a field initialiser, because `sessionId` is
    // set on the line above and a field initialiser would have run first.
    this.frontierMobRandom = createSeededRandom(hashSessionId(this.sessionId));
    this.spawnPointRegistry = new SpawnPointRegistry();
    this.collisionAuthority = new CollisionAuthoritySystem(room.selectedMap, room.id);
    // Point 17. `hasLineOfSight` returns true when the map's collision layout is
    // empty, so this is correct on every map — on one with no walls there is
    // nothing to hide behind, and the gate is inert rather than wrong.
    this.visibilityProbe = new VisibilityProbe({ raycaster: this.collisionAuthority });
    this.visibilityMemory = new VisibilityMemory();

    // Phase 3/4. One PRNG stream for the whole world simulation — the mob
    // profile and the pack share it deliberately, because two streams would
    // make the pack's spawn pattern depend on whether a Phase 2 mob happened to
    // be alive, which is the kind of invisible coupling that makes a
    // reproduction impossible.
    this.frontierPackRuntime = new FrontierPackRuntime({
      sessionId: this.sessionId,
      random: this.frontierMobRandom,
      getPlayers: () => [...this.players.values()].map((player) => ({
        id: player.id,
        position: player.position,
        dead: player.dead,
        level: player.level,
      })),
      isPositionUsable: (position, radius) => this._isActorPositionUsable(position, radius),
      // Aurelia's formula directly: the pack only ticks inside
      // `isAureliaFrontierSession()`, so this is always the right map's
      // ground — see the port's docblock for why mobs were buried without it.
      getWalkableSurfaceHeightAt: getAureliaWalkableSurfaceHeightAt,
      applyDamageToPlayer: (playerId, amount, sourceId) => this.applyDamage(playerId, amount, sourceId),
      rollLoot: createLootRoller(() => this.frontierPackRuntime.nextDropWorldObjectId()),
      // E2: the pack's night/storm spawn rules read the authoritative clock.
      getWorldTimeOfDay: () => this.timeOfDaySystem.getState().timeOfDay,
      getWorldWeather: () => this.timeOfDaySystem.getWeather(),
    });

    // Phase 5: the quest authority. Every port is a thin wrapper over something
    // that already exists, so the runtime holds no inventory or weapon reference
    // of its own — it asks, and a refusal comes back as a value rather than as a
    // log line.
    //
    // `now` is `Date.now()` rather than the session's seeded PRNG: a day boundary
    // is a wall-clock event, and deriving it from a reproducible stream would make
    // the daily reset depend on session seed. The seed is for spawns and loot.
    this.questRuntime = new FrontierQuestRuntime({
      now: () => Date.now(),
      canAfford: (playerId, amount) => canAfford(playerId, amount, this.goldPorts),
      spendGold: (playerId, amount) => spendGold(playerId, amount, this.goldPorts).ok,
      creditItem: (playerId, itemId, count) => this._creditItemToPlayer(playerId, itemId, count, undefined),
      // A weapon step needs the HELD weapon, which is per-player actor state the
      // session owns. Refusing is the honest answer when there is none: a step
      // with no weapon to apply it to is not a step banked, and pretending
      // otherwise would let a player farm plus tiers by dropping their gun.
      grantPlusTierSteps: (playerId, steps) => this._grantPlusTierSteps(playerId, steps),
      // Quest XP through the shared award path: one curve, one credit rule, one broadcast.
      grantXp: (playerId, amount) => this._awardXp(playerId, amount),
      onProgressChanged: (playerId, progress) => {
        const character = this.characterForPlayer(playerId);
        if (!character) {
          console.error('[GameSession] Quest progress changed without a selected character; it is not persistent.', {
            playerId,
          });
          return;
        }
        const saved = characterStore.updateQuestProgress(character.characterId, progress);
        if (!saved) {
          console.error('[GameSession] Quest progress could not be saved for the active character.', {
            playerId,
            characterId: character.characterId,
          });
        }
      },
      notify: (playerId, message) => {
        const player = this.players.get(playerId);
        if (!player?.ws) return;
        this._sendTo(player.ws, { type: 'QUEST_NOTIFY', message });
      },
    });
    this.questRuntime.registerAll(FRONTIER_QUESTS);

    // F5: chat persistence + channel gating.
    this.chatSystem = new ChatSystem({
      players: this.players,
      broadcastAll: (message) => this._broadcastAll(message),
      sendTo: (ws, message) => this._sendTo(ws, message),
      broadcastOthers: (excludePlayerId, message) => this._broadcastOthers(excludePlayerId, message),
      getPlayerPosition: (playerId) => {
        const player = this.players.get(playerId);
        return player ? { x: player.position.x, y: player.position.y, z: player.position.z } : undefined;
      },
      onPlayerEmote: (playerId, emoteId) => this._setPlayerEmote(playerId, emoteId),
      getPartyMemberIds: (playerId) => this.hooks?.getGroupMemberIds?.(playerId, 'party') ?? null,
      getRaidMemberIds: (playerId) => this.hooks?.getGroupMemberIds?.(playerId, 'raid') ?? null,
    });

    // Phase 6: waypoint discovery ledger. Created here so it exists for the
    // entire session lifecycle. Discovery is account/character-wide and
    // persists across sessions via this ledger.
    this.waypointLedger = createWaypointLedger();
    this.worldMapLedger = createWorldMapLedger();

    this.serverAudioEngine = new ServerAudioEngine({
      sessionId: this.sessionId,
      broadcast: (message) => this._broadcastAll(message),
      getPlayerPositions: () => {
        const positions = new Map<string, { x: number; y: number; z: number }>();
        for (const [id, player] of this.players) {
          positions.set(id, { x: player.position.x, y: player.position.y, z: player.position.z });
        }
        return positions;
      },
      isAureliaFrontier: () => this.isAureliaFrontierSession(),
      // E2: the audio engine reads the SAME authoritative weather the sky
      // sync carries — a stubbed 'clear' here would keep rain silent forever.
      getWeather: () => {
        // The audio engine owns its own weather vocabulary ('cloudy'/'rainy'/
        // 'stormy'); map at this boundary instead of leaking the world's.
        switch (this.timeOfDaySystem.getWeather()) {
          case 'storm': return { type: 'stormy' as const, intensity: 1 };
          case 'rain': return { type: 'rainy' as const, intensity: 0.6 };
          case 'overcast': return { type: 'cloudy' as const, intensity: 0.3 };
          case 'clear': return { type: 'clear' as const, intensity: 0 };
          default: return { type: 'clear' as const, intensity: 0 };
        }
      },
      getTimeOfDay: () => this.timeOfDaySystem.getState().timeOfDay / 24,
    });


    this.roundState = {
      mode: room.selectedMode,
      status: 'warmup',
      phase: 'waiting',
      roundNumber: 0,
      killLimit: room.killLimit,
      timeRemainingMs: room.roundDurationSec * 1000,
      startedAt: 0,
      endsAt: 0,
      winnerId: null,
      reason: null,
    };
    this.actorRuntime = new AuthoritativeActorRuntime({
      sessionId: this.sessionId,
      hasActiveActors: () => this.players.size > 0,
      resolveMovement: (actor, desiredStep, halfExtents, collisionRadius) => resolveActorMovement({
        actor,
        desiredStep,
        halfExtents,
        collisionRadius,
        isActorPositionUsable: (position, nextCollisionRadius) => this._isActorPositionUsable(position, nextCollisionRadius),
        removeDynamicCollider: (objectId) => this.collisionAuthority.removeDynamicCollider(objectId),
        upsertDynamicCollider: (objectId, position, nextHalfExtents) => this.collisionAuthority.upsertDynamicCollider(objectId, position, nextHalfExtents),
      }),
      upsertWorldObject: (object, halfExtents) => {
        // ─ ENTITY EXORCISM: Block any attempt to create Prefab_EnemyGrunt ─
        const normalizedType = (object.entityType ?? '').toLowerCase();
        const isGrunt = normalizedType === 'prefab_enemygrunt' 
          || normalizedType.includes('grunt')
          || object.entityType === 'Prefab_EnemyGrunt'
          || object.id?.includes?.('npc_enemy_grunt');
        
        if (isGrunt) {
          console.error('[SERVER_SPAWN_BLOCK] GRUNT SPAWN PREVENTED', {
            objectId: object.id,
            entityType: object.entityType,
            normalizedType,
            action: 'SPAWN_REJECTED',
            timestamp: Date.now(),
          });
          return false; // Reject spawn
        }
        
        const hadExisting = this.worldObjects.has(object.id);
        // Actor-driven objects are the server's own: they are created, moved
        // and destroyed by `AuthoritativeActorRuntime`, never by a client. The
        // `serverAuthoritative` flag is what makes `canClientMutateWorldObject`
        // refuse a legacy `WORLD_OBJECT_UPDATE` for them, which is how a client
        // is stopped from dragging a server-driven actor somewhere the server
        // will immediately snap it back from.
        this.worldObjects.withWriteMeta({ ownerPlayerId: null, serverAuthoritative: true }, () => {
          this.worldObjects.set(object.id, object as WorldObjectState);
        });
        this.collisionAuthority.upsertDynamicCollider(object.id, object.position, halfExtents);
        return hadExisting;
      },
      removeWorldObject: (id) => {
        const removed = this.worldObjects.delete(id);
        if (removed) {
          this.collisionAuthority.removeDynamicCollider(id);
        }
        return removed;
      },
      broadcastWorldObjectPlacedOrUpdated: (object, existed) => {
        this._broadcastAll(existed
          ? { type: 'WORLD_OBJECT_UPDATE', object }
          : { type: 'WORLD_OBJECT_PLACE', object });
      },
      broadcastWorldObjectRemoved: (id) => {
        this._broadcastAll({ type: 'WORLD_OBJECT_REMOVE', id });
      },
    });
    this.spawnSystem = new SpawnSystem();
    this.purgeDisallowedReplicatedObjects('session_init');
  }

  seedWorldObjects(objects: WorldObjectState[]): number {
    let seeded = 0;
    for (const object of objects) {
      if (!object || typeof object.id !== 'string' || !object.id) {
        continue;
      }
      if (!isWorldObjectAllowedForSnapshot(object)) {
        continue;
      }
      // Seeded objects come from the lobby, where a player may have placed
      // them. Carrying that ownership across the lobby→session handover is
      // what stops the placer from losing the ability to move their own prop
      // the moment the round starts. A player-less staged object (staged by the
      // server) stays server-driven.
      const stagedOwner = typeof (object as unknown as { placedByPlayerId?: unknown }).placedByPlayerId === 'string'
        ? (object as unknown as { placedByPlayerId: string }).placedByPlayerId
        : null;
      this.worldObjects.withWriteMeta({ ownerPlayerId: stagedOwner, serverAuthoritative: stagedOwner === null }, () => {
        this.worldObjects.set(object.id, object);
      });
      this.collisionAuthority.upsertDynamicCollider(object.id, object.position, getWorldObjectHalfExtents(object, readFiniteNumber));
      seeded += 1;
    }
    if (seeded > 0) {
      this.purgeDisallowedReplicatedObjects('seed_world_objects');
    }
    return seeded;
  }

  /**
   * The frontier server mob's per-instance AI state.
   *
   * Owned by the session because the session creates the profile, but keyed by
   * runtime actor id — the profile itself is stateless by design, so a second
   * session in the same process gets its own map and cannot see this one's
   * mobs thinking.
   */
  private readonly frontierMobMemory = new Map<string, MobMemory>();
  private frontierMobRegistered = false;
  /**
   * One PRNG stream per session, seeded from the session id and built in the
   * constructor rather than at field-declaration time.
   *
   * `sessionId` is assigned in the constructor body, so a field initialiser
   * that reads it would run before that assignment and hash `undefined`. The
   * stream is also created eagerly on purpose: a lazily created one would be
   * reseeded on every profile registration, so re-entering the frontier in the
   * same session would produce a different wander pattern than the first visit.
   */
  private readonly frontierMobRandom: () => number;
  /**
   * Phase 3: the server-authoritative mob population.
   *
   * Created in the constructor because its ports capture `this`, and creating
   * it lazily would mean the first mob tick happens against half-built
   * session state. It costs nothing when idle — the tick returns immediately
   * on an empty zone list.
   */
  private readonly frontierPackRuntime: FrontierPackRuntime;
  /** Phase 4: server-side loot bookkeeping, keyed by world-object id. */
  private readonly dropPickupStore = new InMemoryDropPickupStore();
  private frontierPackZonesArmed = false;
  /**
   * The mob snapshot sender. Owns the cadence, so the 60 Hz tick can call it
   * every frame and it decides which frames actually go on the wire.
   */
  private readonly packSnapshotSender = new PackSnapshotSender();
  /**
   * Set ONLY when the zone set changes. The next snapshot has to be full because
   * a delta cannot express absence: the mobs of the old zone are simply not in the
   * payload, and only `full` reconciles membership on the client.
   *
   * Deliberately NOT set for a recycled slot — see the note where
   * `_hasRecycledPackSlot` used to be, because that force was never needed and
   * cost a full frame on ordinary mob churn.
   */
  private packSnapshotNeedsFull = true;
  /**
   * Point 7 of the scale audit: per-player area of interest for the mob
   * population, so a client stops paying for every district's mobs.
   *
   * ON by default as of 2026-10-07. The router path was previously opt-in
   * because the unfiltered broadcast was the only path with a green
   * two-browser scorecard, and a bug in the filter produces invisible mobs
   * rather than a crash. That reasoning was right on the day it was written
   * and is now stale: `test/server/GameSession.packAoi.test.ts` exercises
   * the packAoiEnabled branch directly (per-player sendTo vs broadcastAll),
   * and `scripts/measure-pack-aoi.mjs` + `compare-pack-aoi.mjs` compare the
   * two paths against a live server. The default is flipped because the gap
   * this closes is the O(SxE) full broadcast — leaving it off means the audit
   * gap stays open in every production session.
   *
   * Override with FRONTIER_PACK_AOI=0 to return to the unfiltered path.
   */
  private readonly packAoiEnabled =
    process.env.FRONTIER_PACK_AOI !== '0' && process.env.FRONTIER_PACK_AOI !== 'false';
  private readonly packAoiRouter = new PerPlayerPackSnapshotRouter();
  /** Reused per send so the recipient list is not allocated at 20 Hz. */
  private readonly packRecipients: PackRecipient[] = [];
  /**
   * Phase 5: the server-authoritative quest state.
   *
   * Quests moved from client-local to server-owned on 2026-10-02. The shapes and
   * the authored content live in `shared-contracts` so both sides read one
   * table; this runtime owns the per-player progress, the chain gating and the
   * payout. Its clock, gold and item grants are all ports, so the daily rollover
   * is testable and a refused payout cannot touch the real inventory directly.
   *
   * Created in the constructor because its ports capture `this`.
   */
  private readonly questRuntime: FrontierQuestRuntime;

  /**
   * Waypoint discovery ledger — which player has discovered which waypoint.
   *
   * Created in the constructor because it needs no ports; it is pure state that
   * the session owns. Discovery is the pacing mechanic: the player must walk to
   * a waypoint once before teleporting to it. The ledger is SERVER state so a
   * client cannot fake discoveries.
   */
  private readonly waypointLedger: WaypointDiscoveryLedger;
  private readonly worldMapLedger: WorldMapLedgerState;

  /** W8: server-side bank state (one bank per player, shared storage). */
  private bankState: BankState = createBankState({
    capacity: 100,
    knownItemIds: new Set(CATALOG_MAP.keys()),
  });
  /** W8: server-side player trading ledger. */
  private tradeState: TradeState = createTradeState();
  /** W3: server-authoritative caravan ledger (convoyId -> authoritative instance). */
  private readonly caravans = new Map<string, CaravanInstance>();
  /** W8/E3: server-side gathering state, seeded with the authored Aurelia nodes. */
  private gatheringState: GatheringSkillState = createGatheringState(AURELIA_GATHERING_NODES);

  /** E3: crafting over the gathering/inventory ports above. */
  private readonly craftingService = new CraftingService({
    getSkillLevel: (playerId, skillId) => getProgress(this.gatheringState, playerId, skillId).level,
    getItemCount: (playerId, itemId) => this._countInventoryItem(this.inventoryIdFor(playerId), itemId),
    getGold: (playerId) => this._countInventoryItem(this.inventoryIdFor(playerId), GOLD_ITEM_ID),
    spendGold: (playerId, amount) => inventoryManager.removeItem(this.inventoryIdFor(playerId), GOLD_ITEM_ID, amount).ok,
    creditGold: (playerId, amount) => inventoryManager.giveItem(this.inventoryIdFor(playerId), GOLD_ITEM_ID, amount).ok,
    removeItem: (playerId, itemId, count) => inventoryManager.removeItem(this.inventoryIdFor(playerId), itemId, count).ok,
    giveItem: (playerId, itemId, count) => inventoryManager.giveItem(this.inventoryIdFor(playerId), itemId, count).ok,
    grantXp: (playerId, skillId, xp) => {
      const granted = grantGatheringXp(this.gatheringState, playerId, skillId, xp);
      this.gatheringState = granted.nextState;
      return granted.level;
    },
  });

  /** E3: auction listing id sequence (ids are not simulation, but the
   *  determinism rule still bans unseeded randomness in this file's paths). */
  private auctionListingSeq = 0;

  /** E3: auction house over the accounts DB + account-keyed inventories. */
  private readonly auctionHouseService = new AuctionHouseService({
    createListing: (listing) => sqliteAccountDatabase.createMarketplaceListing(listing),
    getListing: (listingId) => sqliteAccountDatabase.getMarketplaceListingById(listingId),
    markSoldIfActive: (listingId) => sqliteAccountDatabase.markListingSoldIfActive(listingId),
    markCancelledIfActive: (listingId) => sqliteAccountDatabase.markListingCancelledIfActive(listingId),
    updateListingStatus: (listingId, status) => sqliteAccountDatabase.updateListingStatus(listingId, status),
    countItem: (accountId, itemId) => this._countInventoryItem(accountId, itemId),
    removeItem: (accountId, itemId, count) => inventoryManager.removeItem(accountId, itemId, count).ok,
    giveItem: (accountId, itemId, count) => inventoryManager.giveItem(accountId, itemId, count).ok,
    getGold: (accountId) => this._countInventoryItem(accountId, GOLD_ITEM_ID),
    spendGold: (accountId, amount) => inventoryManager.removeItem(accountId, GOLD_ITEM_ID, amount).ok,
    creditGold: (accountId, amount) => inventoryManager.giveItem(accountId, GOLD_ITEM_ID, amount).ok,
    now: () => Date.now(),
    newListingId: () => `ah_${Date.now().toString(36)}_${(this.auctionListingSeq += 1)}`,
  });

  /** E5: guild invite id sequence. */
  private guildInviteSeq = 0;

  /** E5: guilds over the accounts DB + account-keyed inventories. */
  private readonly guildService = new GuildService({
    getMemberGuild: (characterId) => sqliteAccountDatabase.findMemberGuild(characterId),
    getGuild: (guildId) => {
      const row = sqliteAccountDatabase.findGuild(guildId);
      if (!row) return null;
      return {
        id: row.id, name: row.name, tag: row.tag, createdBy: row.createdBy,
        createdAt: row.createdAt, level: row.level, xp: row.xp,
        maxMembers: row.maxMembers, bannerColor: row.bannerColor,
      } as GuildDef;
    },
    getGuildByName: (name) => sqliteAccountDatabase.findGuildByName(name),
    getGuildByTag: (tag) => sqliteAccountDatabase.findGuildByTag(tag),
    getMembers: (guildId) =>
      sqliteAccountDatabase.findMembersByGuild(guildId).map((m) => ({
        characterId: m.characterId, id: m.characterId, name: m.characterName, rank: m.rank as GuildRank,
        joinedAt: m.joinedAt, contributedXP: m.contributedXp, contributedGold: m.contributedGold,
      })),
    getVault: (guildId) =>
      sqliteAccountDatabase.findVaultByGuild(guildId).map((v) => ({
        slot: v.slot, itemId: v.itemId, itemName: v.itemName, quantity: v.quantity,
        depositedBy: v.depositedBy, depositedAt: v.depositedAt,
      })),
    getCharacterGold: (characterId) => this._countInventoryItem(characterId, GOLD_ITEM_ID),
    spendCharacterGold: (characterId, amount) =>
      inventoryManager.removeItem(characterId, GOLD_ITEM_ID, amount).ok,
    creditCharacterGold: (characterId, amount) =>
      inventoryManager.giveItem(characterId, GOLD_ITEM_ID, amount).ok,
    getCharacterItemCount: (characterId, itemId) => this._countInventoryItem(characterId, itemId),
    removeCharacterItem: (characterId, itemId, count) =>
      inventoryManager.removeItem(characterId, itemId, count).ok,
    giveCharacterItem: (characterId, itemId, count) =>
      inventoryManager.giveItem(characterId, itemId, count).ok,
    getInvites: (): ReadonlyArray<{ id: string; inviterId: string; targetCharacterId: string; expiresAt: number }> => [],
    createInvite: (guildId, inviterId, targetCharacterId, expiresAt) => {
      const id = `gi_${Date.now().toString(36)}_${(this.guildInviteSeq += 1)}`;
      sqliteAccountDatabase.createGuildInvite({
        id, guildId, inviterId, targetCharacterId, expiresAt,
      });
      return id;
    },
    consumeInvite: (inviteId) => {
      const row = sqliteAccountDatabase.findGuildInvite(inviteId);
      if (!row || row.expiresAt < Date.now()) return null;
      sqliteAccountDatabase.deleteGuildInvite(inviteId);
      return row;
    },
    removeInvite: (inviteId) => sqliteAccountDatabase.deleteGuildInvite(inviteId),
    persistGuild: (guild) =>
      sqliteAccountDatabase.upsertGuild({
        id: guild.id, name: guild.name, tag: guild.tag, createdBy: guild.createdBy,
        createdAt: guild.createdAt, level: guild.level, xp: guild.xp,
        maxMembers: guild.maxMembers, bannerColor: guild.bannerColor,
      }),
    persistMember: (guildId, member) =>
      sqliteAccountDatabase.upsertGuildMember(guildId, {
        characterId: member.characterId, characterName: member.name, rank: member.rank,
        joinedAt: member.joinedAt, contributedXp: member.contributedXP,
        contributedGold: member.contributedGold,
      }),
    removeMemberRow: (guildId, characterId) =>
      sqliteAccountDatabase.deleteGuildMember(guildId, characterId),
    persistVaultSlot: (guildId, slot, item) =>
      sqliteAccountDatabase.upsertGuildVaultSlot(guildId, slot, item ?? null),
    appendAudit: (entry) =>
      sqliteAccountDatabase.insertGuildAudit({
        guildId: entry.guildId, actorId: entry.actorId, action: entry.action,
        targetId: entry.targetId, detail: entry.detail, at: entry.at,
      }),
    broadcastToGuild: (guildId, message) => {
      for (const m of sqliteAccountDatabase.findMembersByGuild(guildId)) {
        const player = [...this.players.values()].find((p) => p.characterId === m.characterId);
        if (player?.ws) this._sendTo(player.ws, message);
      }
    },
    sendToCharacter: (characterId, message) => {
      const player = [...this.players.values()].find((p) => p.characterId === characterId);
      if (player?.ws) {
        this._sendTo(player.ws, message);
        return true;
      }
      return false;
    },
    now: () => Date.now(),
    newId: () => `gid_${Date.now().toString(36)}_${(this.guildInviteSeq += 1)}`,
  });

  /** E6: faction reputation + arrest/bounty loop. */
  private readonly factionService = new FactionService({
    getMemberFaction: (characterId) => sqliteAccountDatabase.findFactionByCharacter(characterId),
    persistFactionState: (characterId, factionId, reputation) =>
      sqliteAccountDatabase.upsertFactionState(characterId, factionId, reputation),
    getCharacterGold: (characterId) => this._countInventoryItem(characterId, GOLD_ITEM_ID),
    spendCharacterGold: (characterId, amount) =>
      inventoryManager.removeItem(characterId, GOLD_ITEM_ID, amount).ok,
    creditCharacterGold: (characterId, amount) =>
      inventoryManager.giveItem(characterId, GOLD_ITEM_ID, amount).ok,
    getCharacterItemCount: (characterId, itemId) => this._countInventoryItem(characterId, itemId),
    removeCharacterItem: (characterId, itemId, count) =>
      inventoryManager.removeItem(characterId, itemId, count).ok,
    giveCharacterItem: (characterId, itemId, count) =>
      inventoryManager.giveItem(characterId, itemId, count).ok,
    sendToCharacter: (characterId, message) => {
      const player = [...this.players.values()].find((p) => p.characterId === characterId);
      if (player?.ws) {
        this._sendTo(player.ws, message);
        return true;
      }
      return false;
    },
    now: () => Date.now(),
    newId: () => `fid_${Date.now().toString(36)}_${(this.guildInviteSeq += 1)}`,
  });

  private _countInventoryItem(inventoryId: string, itemId: string): number {
    const inv = inventoryManager.get(inventoryId);
    if (!inv) return 0;
    return inv.items.filter((i) => i.itemId === itemId).reduce((sum, i) => sum + (i.quantity || 0), 0);
  }
  /** W8: per-player bestiary unlock state. */
  private bestiaryStates: Map<string, BestiaryState> = new Map();
  /** W8: per-player social (friend/ignore) lists. */
  private socialListState: SocialListState = createSocialListState();
  /** W8: social mechanic cooldowns (playerId -> mechanicId -> untilMs). */
  private socialMechanicCooldowns: Map<string, Map<string, number>> = new Map();

  /**
   * F5: chat persistence + channel gating. One per session.
   */
  private readonly chatSystem: ChatSystem;

  /**
   * Register the frontier mob profile, once.
   *
   * Lazy rather than in the constructor because the profile needs ports that
   * are only meaningful once the session is running, and because a session
   * that never enters Aurelia should not have a profile it will never use.
   */
  private _ensureFrontierMobProfile(): void {
    if (this.frontierMobRegistered) return;
    this.frontierMobRegistered = true;

    this.actorRuntime.registerProfile(createFrontierServerMobProfile({
      getPlayers: () => [...this.players.values()].map((player) => ({
        id: player.id,
        position: player.position,
        dead: player.dead,
      })),
      isPositionUsable: (position, radius) => this._isActorPositionUsable(position, radius),
      // Seeded from the session id, never `Math.random()`. A non-reproducible
      // wander makes the determinism hash diverge between clients, which is
      // exactly the failure the frontier world builder already avoids. Seeded
      // per session so two sessions in one process do not share a sequence.
      random: this.frontierMobRandom,
      candidateSpawnPoints: () => this._collectMobSpawnCandidates(),
      getWorldPopulation: () => this.actorRuntime.getActorCount(),
      maxInstances: FRONTIER_SERVER_MOB_MAX_INSTANCES,
      worldPopulationBudget: FRONTIER_SERVER_MOB_POPULATION_BUDGET,
    }, this.frontierMobMemory));
  }

  /**
   * Where a server mob may try to spawn.
   *
   * Derived from live players rather than a hard-coded list: a mob that spawns
   * 400 m from anyone is a mob the client never renders usefully and the server
   * pays a full tick cost for. An offset ring around each player also gives the
   * two clients' mobs the same *purpose* — nearby, visible, fightable — which
   * is what makes the Phase 2 acceptance test ("both clients see the same mob")
   * actually observable.
   */
  private _collectMobSpawnCandidates(): Vec3[] {
    const candidates: Vec3[] = [];
    for (const player of this.players.values()) {
      if (player.dead) continue;
      // A deterministic ring: eight points at 24 m. No randomness, so two
      // clients resolving the same session agree on what "spawn point 3" is.
      for (let step = 0; step < 8; step += 1) {
        const angle = (step / 8) * Math.PI * 2;
        candidates.push({
          x: player.position.x + Math.cos(angle) * 24,
          y: player.position.y,
          z: player.position.z + Math.sin(angle) * 24,
        });
      }
    }
    return candidates;
  }

  start(): void {
    if (!this.tickInterval) {
      this.tickInterval = setInterval(() => this._gameTick(), 1000 / this.tickRate);
    }
    this.startRound();
  }

  stop(): void {
    if (this.tickInterval) {
      clearInterval(this.tickInterval);
      this.tickInterval = null;
    }
    this.serverAudioEngine?.dispose();
    this.serverAudioEngine = null;
    if (this.roundStartTimer) {
      clearTimeout(this.roundStartTimer);
      this.roundStartTimer = null;
    }
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  addPlayer(
    ws: WebSocket,
    id: string,
    name: string,
    appearance?: Record<string, unknown> | null,
    archetypeId?: TropicalHorrorArchetypeId | null,
    frontierArchetypeId?: FrontierArchetypeId | string | null,
    allocation?: unknown,
    inventoryId?: string | null,
  ): PlayerState {
    const existing = this.players.get(id);
    const spawn = this._resolvePlayerSpawnPoint(this.players.size, id);
    const player: PlayerState = existing ?? createPlayerState({
      id,
      name,
      appearance,
      archetypeId,
      frontierArchetypeId,
      allocation,
      spawn,
      now: Date.now(),
    });

    if (existing) {
      // A NEW CONNECTION takes over this id. The client's input sequence
      // restarts from 1 on a fresh page load (NetworkManager starts at 0), and
      // `processPlayerInput` drops every `seq <= lastInputSeq` — so reusing the
      // previous connection's counter froze the player: the persistent frontier
      // session stays open between connections, the stable guest sessionPlayerId
      // maps back to the same PlayerState, and every fresh input was silently
      // "old" until the new sequence climbed past the old one (~100 s at
      // 20 inputs/s), with the server ack stuck at 0 and the client's
      // INPUT_REPLAY log spamming the whole time.
      //
      // The guard exists to drop RE-SENT inputs within one connection's stream,
      // not to reject a new epoch, so restart both ends of it. `resetPlayerRuntimeState`
      // (below) deliberately does NOT — it is also the respawn path, where the
      // epoch continues.
      existing.lastInputSeq = 0;
      existing.lastProcessedInputSeq = 0;
      existing.lastProcessedInputTick = 0;
      applyPlayerArchetypeState(player, archetypeId, player.equipment, frontierArchetypeId, allocation);
    }
    const selectedInventoryId = inventoryId || accountIdOfSessionPlayerId(id);
    this.inventoryIdByPlayer.set(id, selectedInventoryId);

    player.ws = ws;
    player.name = name;
    player.appearance = appearance ? { ...appearance } : (player.appearance ?? null);
    const spawnResult = this.spawnSystem.spawnPlayer(player, 'player_v1', spawn);
    resetPlayerRuntimeState(spawnResult.player, spawn);

    // Canonical RP identity from the character record (the server sheet wins
    // over whatever the appearance payload carried — same rule as stats).
    const joinedCharacter = this.characterForPlayer(player.id);
    if (joinedCharacter) {
      player.raceId = joinedCharacter.raceId;
      player.vocationId = joinedCharacter.vocationId;
      player.appearance = {
        ...(player.appearance ?? {}),
        raceId: joinedCharacter.raceId,
        vocationId: joinedCharacter.vocationId,
      };
    }

    // Seed this character's GRID inventory with the class kit, for a character
    // who has none on disk yet.
    //
    // This is the half of CLASS-001 the combat layer cannot reach: the toolbar
    // on the client is fed by INVENTORY_SYNC, which is the GRID, and until now
    // a first-time frontier character's grid was the generic pistol + knife no
    // matter what class they had picked — the spawn loadout's weapons were
    // granted on the OFFLINE path only. `getOrCreate` only consults the kit for
    // a fresh document (see its docblock), so a returning character's bag is
    // theirs.
    //
    // The verified character id, not the session id, keeps this kit separate
    // from other characters owned by the same account.
    inventoryManager.getOrCreate(selectedInventoryId, spawnResult.player.equipment);

    this.players.set(id, player);
    this.wsToId.set(ws, id);
    const weaponState = ensureWeaponState(this.weaponStates, id, player.equipment[0] ?? 'pistol');
    weaponState.isReloading = false;
    weaponState.reloadEndsAt = 0;
    weaponState.lastShotAt = 0;
    this.entities.set(id, spawnResult.entity);
    
    // ─ SERVER AUTHORITY: Confirm player entity added to activeEntities ─
    console.log('[SERVER_SPAWN]', {
      playerId: id,
      action: 'Player entity registered',
      activeEntitiesCount: this.entities.size,
      playersConnected: this.players.size,
      timestamp: Date.now(),
    });
    this._syncPlayerEntity(id);
    if (!this.entities.has(id)) {
      console.error('FATAL: Player entity registration failed after addPlayer()', {
        playerId: id,
        playersSize: this.players.size,
        entityCount: this.entities.size,
        timestamp: Date.now(),
      });
    } else {
      console.log('[ServerWorldState] Player entity registered', {
        playerId: id,
        entityType: this.entities.get(id)?.type ?? null,
        entityCount: this.entities.size,
        timestamp: Date.now(),
      });
    }
    this._broadcastScoreUpdate();
    this.purgeDisallowedReplicatedObjects('player_join');

    syncJoinedPlayerState({
      ws,
      playerId: id,
      hostPlayerId: this.room.hostId,
      mapId: this.room.selectedMap,
      sessionId: this.sessionId,
      spawnPosition: player.position,
      playerAppearance: player.appearance,
      worldObjects: Array.from(this.worldObjects.values()).filter((worldObject) => isWorldObjectAllowedForSnapshot(worldObject)),
      players: this.players.values(),
      broadcastOthers: (excludePlayerId, message) => this._broadcastOthers(excludePlayerId, message),
    });

    this._sendTo(ws, {
      type: 'ROUND_START',
      round: this.roundState,
    });

    // Phase 5: the full quest list, on join.
    //
    // HERE and not in `onGameStart` for two reasons. The `INVENTORY_SYNC` send
    // that sits next to it lives in the lobby's start callback, which the LATE-JOIN
    // path (`index.ts`) never runs — so copying that precedent would quietly skip
    // everyone who joins a session already in progress, which is the exact player
    // most likely to open a quest log. And `addPlayer` is the one place every
    // arrival passes through, including `addBots`.
    //
    // Before the `setImmediate` bootstrap below, deliberately: the client should
    // never have to wait a tick to know what is on offer.
    //
    // The gate is the frontier map. `room.selectedMap` is settled before the
    // session is constructed — the map vote resolves immediately before the start
    // callback fires — so this is never racing the lobby.
    if (this.isAureliaFrontierSession()) {
      const character = this.characterForPlayer(id);
      if (character) this.questRuntime.restoreProgress(id, character.questProgress);
      this._pushQuestState(id);
      // Late joiners (the persistent hub's normal case) join long after the
      // one broadcast `music_swap`/`ambient_start`, so re-send the active
      // beds to this socket only. Without this the hub is silent for every
      // player except whoever was connected when the session started.
      this.serverAudioEngine?.sendActiveAudioTo((message) => this._sendTo(ws, message));
    }

    // Push an immediate bootstrap packet so late joiners do not depend on the
    // client-side FULL_SYNC_REQ winning a race against early empty deltas.
    setImmediate(() => {
      this.handleFullSyncRequest(ws);
      const targetPlayer = this.players.get(id);
      if (targetPlayer) {
        DiagnosticsHelper.forceFullSnapshot(id, { ws: targetPlayer.ws }, this.tick, Array.from(this.entities.values()), this.roundState);
      }
    });

    return player;
  }

  addBots(count: number): void {
    if (this.room.persistent || this.room.selectedMode !== 'ffa' || this.isAureliaFrontierSession()) return;
    const botCount = Math.max(0, Math.min(15, Math.floor(count)));
    for (let index = 0; index < botCount; index += 1) {
      const id = `bot_${this.sessionId}_${index + 1}`;
      if (this.players.has(id)) continue;
      const socket = {
        readyState: WebSocket.OPEN,
        send: (_payload: string) => undefined,
      } as unknown as WebSocket;
      this.botSockets.set(id, socket);
      const bot = this.addPlayer(
        socket,
        id,
        `BOT ${index + 1}`,
        { ...cloneTropicalHorrorArchetypeAppearance(DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID) },
        DEFAULT_TROPICAL_HORROR_ARCHETYPE_ID,
      );
      bot.isBot = true;
      this._syncPlayerEntity(id);
      this.botNextShotAt.set(id, 0);
    }
  }

  removePlayer(ws: WebSocket): void {
    const id = this.wsToId.get(ws);
    if (!id) return;

    // ─ SPATIAL SPAWNING: Unregister spawn index when player leaves
    this.spawnPointRegistry.unregisterPlayerSpawn(id);

    // Revive channels die with either participant: a leaving reviver
    // abandons the channel (target progress resets), a leaving target
    // ends everyone else's channel on them.
    this._cancelReviveChannel(id);
    this._cancelRevivesTargeting(id);
    this.perkHitCounters.delete(id);
    this.perkPrevPositions.delete(id);
    this.perkDashReadyAt.delete(id);

    this.wsToId.delete(ws);
    this.players.delete(id);
    this.inventoryIdByPlayer.delete(id);
    // Point 17: the departed player's occlusion memory dies with them. Left in
    // place it would keep granting a grace window against a target whose id the
    // next occupant of this slot may well reuse.
    this.visibilityMemory.forgetViewer(id);
    this.entities.delete(id);
    this.snapshots.delete(id);
    this.weaponStates.delete(id);
    this.heldItemIds.delete(id);
    this.abilityCooldowns.delete(id);
    this.activeSummons.delete(id);
    // A disconnected player cannot release what they were carrying, so the
    // store releases it for them. Without this the crate stays locked to a
    // player id that will never send another intent — the prop is then
    // immovable for the rest of the round, with no error anywhere.
    this._releaseWorldObjectsHeldBy(id, 'player_disconnected');
    this._broadcastScoreUpdate();

    if (this.roundState.status === 'active' && this.players.size <= 1) {
      // "Last one out turns the lights off" is a round rule, not a world rule. A
      // persistent frontier has to survive its population — that is the entire difference
      // between a hosted session and a place. `endRound` refuses for a persistent round
      // anyway; this guard is here so the intent is readable at the call site rather than
      // only inferred from what the callee does with its argument.
      if (this.roundState.persistent !== true) {
        this.endRound('manual');
      }
    }
  }

  getPlayerById(id: string): PlayerState | undefined {
    return this.players.get(id);
  }

  getPlayerByWs(ws: WebSocket): PlayerState | undefined {
    const id = this.wsToId.get(ws);
    return id ? this.players.get(id) : undefined;
  }

  /** Returns true if any connected socket's session player id maps to this account base. */
  hasConnectedAccount(accountPlayerId: string): boolean {
    for (const sessionPlayerId of this.players.keys()) {
      if (accountIdOfSessionPlayerId(sessionPlayerId) === accountPlayerId) {
        return true;
      }
    }
    return false;
  }

  /** Returns the session player id bound to this socket, or null if not found. */
  getSessionPlayerIdForSocket(ws: WebSocket): string | null {
    return this.wsToId.get(ws) ?? null;
  }

  /** Authoritative position for a connected socket's player, or null. */
  getPlayerPositionByWs(ws: WebSocket): { x: number; y: number; z: number } | null {
    const player = this.getPlayerByWs(ws);
    if (!player) return null;
    return { x: player.position.x, y: player.position.y, z: player.position.z };
  }

  /** Session/lobby metadata needed to transfer this player to another instance. */
  getTransferPlayerDataByWs(ws: WebSocket): {
    sessionPlayerId: string;
    name: string;
    appearance: Record<string, unknown> | null;
    archetypeId: TropicalHorrorArchetypeId;
    frontierArchetypeId: FrontierArchetypeId | string | null;
    allocation: unknown;
    inventoryId: string;
    characterId: string | null;
    returnAnchor: WorldReturnAnchor | null;
  } | null {
    const sessionPlayerId = this.wsToId.get(ws);
    if (!sessionPlayerId) return null;
    const player = this.players.get(sessionPlayerId);
    if (!player) return null;
    const inventoryId = this.inventoryIdFor(sessionPlayerId);
    const character = this.characterForPlayer(sessionPlayerId);
    return {
      sessionPlayerId,
      name: player.name,
      appearance: (player.appearance ?? null) as Record<string, unknown> | null,
      archetypeId: player.archetypeId,
      frontierArchetypeId: player.frontierArchetypeId ?? null,
      allocation: player.allocation ?? null,
      inventoryId,
      characterId: character?.characterId ?? this.inventoryIdByPlayer.get(sessionPlayerId) ?? null,
      returnAnchor: player.returnAnchor ?? null,
    };
  }

  /** The socket currently driving a session player, if any. */
  getPlayerWs(playerId: string): WebSocket | undefined {
    return this.players.get(playerId)?.ws as WebSocket | undefined;
  }

  setReturnAnchor(playerId: string, anchor: WorldReturnAnchor | null): void {
    const player = this.players.get(playerId);
    if (player) player.returnAnchor = anchor;
  }

  /**
   * Consume the player's return anchor: teleport to it (outside the gate
   * they entered through), face away from the gate, grant the exit grace
   * window, and clear the anchor. Returns false when there is nothing to
   * consume — callers fall back to their normal spawn resolution.
   */
  applyReturnAnchorToPlayer(playerId: string, now: number): boolean {
    const player = this.players.get(playerId);
    const anchor = player?.returnAnchor;
    if (!player || !anchor) return false;
    player.position = { x: anchor.x, y: anchor.y, z: anchor.z };
    player.rotation = { x: 0, y: anchor.yaw, z: 0 };
    player.velocity = { x: 0, y: 0, z: 0 };
    player.invulnerableUntilMs = now + POST_REVIVE_GRACE_MS;
    player.returnAnchor = null;
    this._syncPlayerEntity(playerId);
    return true;
  }

  processInput(ws: WebSocket, seq: number, _clientTs: number, input: Record<string, unknown>): void {
    const actor = this.getPlayerByWs(ws);
    processPlayerInput({
      player: this.getPlayerByWs(ws),
      seq,
      now: Date.now(),
      currentTick: this.tick,
      tickRate: this.tickRate,
      isRoundActive: this.roundState.status === 'active',
      jumpBufferSeconds: PLAYER_JUMP_BUFFER_SECONDS,
      sanitizeInput: (currentRotation) => sanitizePlayerInput({
        input,
        currentRotation,
        readFiniteNumber: (value: unknown) => readFiniteNumber(value),
        sanitizeAngle: (value: number | undefined, fallback: number) => sanitizeAngle(value, fallback),
        sanitizePitch: (value: number | undefined, fallback: number) => sanitizePitch(value, fallback),
      }),
    });
  }

  // ── RP (Fantasy-FiveM social layer) ─────────────────────────────────────

  private _rpReply(ws: WebSocket, command: string, ok: boolean, message?: string, character?: unknown): void {
    this._sendTo(ws, {
      type: 'RP_RESULT',
      command,
      ok,
      ...(message !== undefined ? { message } : {}),
      ...(character !== undefined ? { character } : {}),
    });
  }

  private _rpCooldownOk(key: string, cooldownMs: number, now: number): boolean {
    const last = this.rpCooldowns.get(key) ?? 0;
    if (now - last < cooldownMs) return false;
    this.rpCooldowns.set(key, now);
    return true;
  }

  private _distXZ(a: { x: number; z: number }, b: { x: number; z: number }): number {
    const dx = a.x - b.x;
    const dz = a.z - b.z;
    return Math.sqrt(dx * dx + dz * dz);
  }

  /**
   * Set a player's persistent RP emote (state + immediate pose broadcast).
   * Vocation-gated poses refuse silently-false: begging is the beggar's
   * bowl, praying the pilgrim's, the campfire sit the vagabond's — the
   * other poses are everybody's. Returns false when refused or unknown.
   */
  private _setPlayerEmote(playerId: string, emoteIdRaw: string): boolean {
    if (!isEmoteId(emoteIdRaw)) return false;
    const player = this.players.get(playerId);
    if (!player || player.dead) return false;
    const emoteId: EmoteId = emoteIdRaw;
    const vocation = player.vocationId ?? 'vagabond';
    if (emoteId === 'beg' && vocation !== 'beggar') return false;
    if (emoteId === 'pray' && vocation !== 'pilgrim') return false;
    if (emoteId === 'campfire' && vocation !== 'vagabond') return false;
    player.emoteId = emoteId;
    this._syncPlayerEntity(playerId);
    this.chatSystem.broadcastRpEmote(playerId, emoteId);
    return true;
  }

  /**
   * RP command surface. Every branch validates identity, vocation, range,
   * gold and cooldown server-side; the client sends intents only. Returns
   * true when the command was an RP command (handled or refused), so the
   * generic dispatch never sees these names.
   */
  private _handleRpCommand(ws: WebSocket, actor: PlayerState, command: string, data: Record<string, unknown>): boolean {
    const now = Date.now();
    switch (command) {
      case 'rp_emote_set': {
        const emoteId = typeof data.emoteId === 'string' ? data.emoteId : '';
        const ok = this._setPlayerEmote(actor.id, emoteId);
        this._rpReply(ws, command, ok, ok ? undefined : 'That emote is not available to you.');
        return true;
      }
      case 'rp_seat': {
        const seat = AURELIA_SEATS.find((s) => s.id === data.seatId);
        const seatPos = seat ? seatSitPosition(seat) : null;
        if (!seat || !seatPos || this._distXZ(actor.position, seat) > 3.2) {
          this._rpReply(ws, command, false, 'No bench within reach.');
          return true;
        }
        actor.position.x = seatPos.x;
        actor.position.z = seatPos.z;
        actor.position.y = getAureliaWalkableSurfaceHeightAt(seatPos.x, seatPos.z);
        actor.rotation.y = seat.facing;
        actor.velocity = { x: 0, y: 0, z: 0 };
        this._syncPlayerEntity(actor.id);
        this._setPlayerEmote(actor.id, 'sit');
        this._rpReply(ws, command, true, 'Seated.');
        return true;
      }
      case 'rp_beg_donate': {
        // Targetless form (`/donate`, the [E] prompt): resolve the nearest
        // begging player to the actor server-side — the same 3 m rule the
        // explicit form enforces, so the fallback cannot widen it.
        let target = typeof data.targetSessionPlayerId === 'string' ? this.players.get(data.targetSessionPlayerId) : undefined;
        if (!target) {
          let bestDist = 3;
          for (const candidate of this.players.values()) {
            if (candidate.id === actor.id || candidate.emoteId !== 'beg' || candidate.dead) continue;
            const d = this._distXZ(actor.position, candidate.position);
            if (d <= bestDist) { target = candidate; bestDist = d; }
          }
        }
        const amount = typeof data.amountGold === 'number' ? Math.floor(data.amountGold) : RP_BEG_DONATE_GOLD;
        if (!target || target.id === actor.id) { this._rpReply(ws, command, false, 'No beggar there.'); return true; }
        if (amount !== RP_BEG_DONATE_GOLD) { this._rpReply(ws, command, false, `The bowl takes ${RP_BEG_DONATE_GOLD} gold.`); return true; }
        if (target.emoteId !== 'beg' || this._distXZ(actor.position, target.position) > 3) {
          this._rpReply(ws, command, false, 'They are not begging here.');
          return true;
        }
        if (!this._rpCooldownOk(`beg:${actor.id}:${target.id}`, 5_000, now)) {
          this._rpReply(ws, command, false, 'You just gave. Wait a moment.');
          return true;
        }
        if (!canAfford(actor.id, amount, this.goldPorts)) {
          this._rpReply(ws, command, false, 'Not enough gold.');
          return true;
        }
        // Credit first, then debit (see creditGold's atomicity rule): a
        // failed credit leaves the donor untouched; a failed debit after a
        // successful credit is refunded in the same synchronous block.
        const credited = creditGold(target.id, amount, this.goldPorts);
        if (!credited.ok) { this._rpReply(ws, command, false, 'Their bowl is full (inventory unavailable).'); return true; }
        if (!spendGold(actor.id, amount, this.goldPorts).ok) {
          // Debit failed after credit (only if the balance moved under us):
          // take the credit straight back so the bowl never mints gold.
          spendGold(target.id, amount, this.goldPorts);
          this._rpReply(ws, command, false, 'Not enough gold.');
          return true;
        }
        this.chatSystem.sendSystemMessageTo(actor.id, `You gave ${amount} gold.`);
        this.chatSystem.sendSystemMessageTo(target.id, `${actor.name} gave you ${amount} gold. Thank you!`);
        this._rpReply(ws, command, true, `Donated ${amount} gold.`);
        return true;
      }
      case 'rp_wanted_action': {
        // Targetless form (`/arrest`, `/ticket`, [E]): nearest wanted player
        // inside the same 4.5 m rule the explicit form enforces below.
        let target = typeof data.targetSessionPlayerId === 'string' ? this.players.get(data.targetSessionPlayerId) : undefined;
        if (!target) {
          let bestDist = 4.5;
          for (const candidate of this.players.values()) {
            if (candidate.id === actor.id || !(candidate.wantedLevel && candidate.wantedLevel > 0)) continue;
            const d = this._distXZ(actor.position, candidate.position);
            if (d <= bestDist) { target = candidate; bestDist = d; }
          }
        }
        const action = data.action === 'ticket' ? 'ticket' : 'arrest';
        if ((actor.vocationId ?? 'vagabond') !== 'constable') {
          this._rpReply(ws, command, false, 'Only a constable may do that.');
          return true;
        }
        if (!target || target.id === actor.id || !(target.wantedLevel && target.wantedLevel > 0)) {
          this._rpReply(ws, command, false, 'No wanted player there.');
          return true;
        }
        if (this._distXZ(actor.position, target.position) > 4.5) {
          this._rpReply(ws, command, false, 'Too far.');
          return true;
        }
        if (action === 'arrest') {
          if (!this._rpCooldownOk(`arrest:${actor.id}`, WANTED_ARREST_COOLDOWN_MS, now)) {
            this._rpReply(ws, command, false, 'The cuffs need a moment.');
            return true;
          }
          target.cuffedUntilMs = now + WANTED_ARREST_DURATION_MS;
          const wantedBefore = target.wantedLevel;
          target.wantedLevel = 0;
          // E6: the constable is paid a bounty scaling with the wanted level and
          // the target's shadow-veil standing rises; the constable's city_guard
          // standing gains. `onArrest` credits the gold server-side.
          const outcome = this.factionService.onArrest(actor.id, target.id, wantedBefore);
          if (outcome.ok) {
            this.chatSystem.sendSystemMessageTo(target.id, `You were arrested! ${outcome.bountyGold}g bounty paid to ${actor.name}.`);
            this._rpReply(ws, command, true, `Arrested ${target.name} and claimed ${outcome.bountyGold}g bounty.`);
          } else {
            this._rpReply(ws, command, true, `Arrested ${target.name}.`);
          }
          this._syncPlayerEntity(target.id);
          this.chatSystem.sendSystemMessageTo(target.id, `${actor.name} cuffed you!`);
          this._rpReply(ws, command, true, `Arrested ${target.name}.`);
        } else {
          if (!this._rpCooldownOk(`ticket:${actor.id}`, 10_000, now)) {
            this._rpReply(ws, command, false, 'Slow down with the tickets.');
            return true;
          }
          const TICKET_GOLD = 25;
          const balance = getGoldBalance(target.id, this.goldPorts);
          const fine = balance.known ? Math.min(TICKET_GOLD, balance.total) : 0;
          if (fine > 0 && spendGold(target.id, fine, this.goldPorts).ok) {
            if (!creditGold(actor.id, fine, this.goldPorts).ok) creditGold(target.id, fine, this.goldPorts);
          }
          target.wantedLevel = Math.max(0, target.wantedLevel - 1);
          this._syncPlayerEntity(target.id);
          this.chatSystem.sendSystemMessageTo(target.id, `${actor.name} fined you ${fine} gold.`);
          this._rpReply(ws, command, true, `Fined ${target.name} ${fine} gold.`);
        }
        return true;
      }
      case 'rp_campfire_place': {
        if ((actor.vocationId ?? 'vagabond') !== 'vagabond') {
          this._rpReply(ws, command, false, 'Only a vagabond builds campfires.');
          return true;
        }
        const id = `cf_${actor.id}`;
        this.rpCampfires.set(id, {
          ownerId: actor.id,
          x: actor.position.x,
          y: actor.position.y,
          z: actor.position.z,
          expiresAtMs: now + RP_CAMPFIRE_DURATION_MS,
        });
        this._broadcastCampfires();
        this._rpReply(ws, command, true, 'Campfire lit.');
        return true;
      }
      case 'rp_notice_board_post': {
        const text = typeof data.text === 'string' ? data.text.trim() : '';
        if (text.length === 0 || text.length > RP_NOTICE_BOARD_MAX_TEXT_LENGTH) {
          this._rpReply(ws, command, false, `Posts are 1–${RP_NOTICE_BOARD_MAX_TEXT_LENGTH} characters.`);
          return true;
        }
        if (!this._rpCooldownOk(`notice:${actor.id}`, 10_000, now)) {
          this._rpReply(ws, command, false, 'One post at a time — wait a moment.');
          return true;
        }
        this.rpNoticeBoard.push({
          authorSessionPlayerId: actor.id,
          authorName: actor.name,
          text,
          postedAtMs: now,
        });
        if (this.rpNoticeBoard.length > RP_NOTICE_BOARD_MAX_ENTRIES) {
          this.rpNoticeBoard = this.rpNoticeBoard.slice(-RP_NOTICE_BOARD_MAX_ENTRIES);
        }
        this._broadcastAll({ type: 'RP_NOTICE_BOARD', entries: this.rpNoticeBoard });
        this._rpReply(ws, command, true, 'Posted.');
        return true;
      }
      case 'rp_notice_board_list': {
        this._sendTo(ws, { type: 'RP_NOTICE_BOARD', entries: this.rpNoticeBoard });
        return true;
      }
      case 'rp_informant_tip': {
        if ((actor.vocationId ?? 'vagabond') !== 'beggar') {
          this._rpReply(ws, command, false, 'Only a beggar works the informants.');
          return true;
        }
        if (!this._rpCooldownOk(`tip:${actor.id}`, 60_000, now)) {
          this._rpReply(ws, command, false, 'The informant needs time to forget you asked.');
          return true;
        }
        const TIP_COST = 10;
        if (!spendGold(actor.id, TIP_COST, this.goldPorts).ok) {
          this._rpReply(ws, command, false, `The tip costs ${TIP_COST} gold.`);
          return true;
        }
        // Deterministic rotation over the entry portals: repeatable
        // inquiries walk the landmarks without a random source in the sim.
        const portals = ALL_DUNGEON_PORTALS.filter((p) => p.maxPlayers <= 5);
        const tip = portals.length > 0
          ? portals[Math.floor(now / 60_000) % portals.length]
          : null;
        this.chatSystem.sendSystemMessageTo(
          actor.id,
          tip
            ? `Psst… the ${tip.label} gate stands at (${Math.round(tip.x)}, ${Math.round(tip.z)}). Keep it quiet.`
            : 'Psst… nothing worth selling today.',
        );
        this._rpReply(ws, command, true, 'Tip bought.');
        return true;
      }
      case 'rp_vocation_switch': {
        const nearNpc = AURELIA_NPCS.some((npc) => this._distXZ(actor.position, npc) <= 12);
        if (!nearNpc) {
          this._rpReply(ws, command, false, 'Seek the post at the Sunwell square to change your calling.');
          return true;
        }
        const character = this.characterForPlayer(actor.id);
        if (!character) {
          this._rpReply(ws, command, false, 'No character sheet to change.');
          return true;
        }
        const next = {
          raceId: typeof data.raceId === 'string' ? sanitizeRaceId(data.raceId) : character.raceId,
          vocationId: typeof data.vocationId === 'string' ? sanitizeVocationId(data.vocationId) : character.vocationId,
          jobId: typeof data.jobId === 'string' ? sanitizeFrontierJobId(data.jobId) : character.jobId,
        };
        const result = characterStore.switchPillars(accountIdOfSessionPlayerId(actor.id), character.characterId, next, now);
        if (!result.ok) {
          this._rpReply(ws, command, false, result.reason === 'cooldown' ? 'Your calling was changed recently — the post refuses for now.' : 'No character sheet to change.');
          return true;
        }
        if (result.changed) {
          actor.raceId = result.character.raceId;
          actor.vocationId = result.character.vocationId;
          actor.appearance = {
            ...(actor.appearance ?? {}),
            raceId: result.character.raceId,
            vocationId: result.character.vocationId,
          };
          this._syncPlayerEntity(actor.id);
          this._broadcastOthers(actor.id, {
            type: 'PLAYER_APPEARANCE',
            playerId: actor.id,
            appearance: actor.appearance,
          });
        }
        // The full summary rides the reply so the actor's character screen
        // can adopt the server sheet immediately (the lock path at join
        // would otherwise be the only adoption point, weeks later).
        this._rpReply(
          ws,
          command,
          true,
          result.changed ? `Calling changed: ${VOCATION_PROFILES[result.character.vocationId].label}.` : 'Already your calling.',
          {
            name: result.character.name,
            archetypeId: result.character.archetypeId,
            allocation: result.character.allocation,
            hardcore: result.character.hardcore,
            jobId: result.character.jobId,
            gender: result.character.gender,
            raceId: result.character.raceId,
            vocationId: result.character.vocationId,
          },
        );
        return true;
      }
      case 'raid_command': {
        this.hooks?.onRaidCommand?.(ws, actor.id, data.raid ?? data);
        return true;
      }
      default:
        return false;
    }
  }

  private _broadcastCampfires(): void {
    const now = Date.now();
    const campfires: Array<{ id: string; x: number; y: number; z: number; expiresAtMs: number }> = [];
    for (const [id, fire] of this.rpCampfires) {
      if (fire.expiresAtMs > now) campfires.push({ id, x: fire.x, y: fire.y, z: fire.z, expiresAtMs: fire.expiresAtMs });
    }
    this._broadcastAll({ type: 'RP_CAMPFIRE_STATE', campfires });
  }

  /**
   * Mark this session as a raid-group instance and rescale its authored
   * boss to the group size. Called by the lobby AFTER every member has
   * provisioned (arming read 1 player), so the scale is the true headcount.
   */
  setRaidInstanceInfo(groupKey: string, expectedSize: number): void {
    this.raidGroupKey = groupKey;
    this.raidSize = Math.max(1, Math.floor(expectedSize));
    this.frontierPackRuntime.scaleAuthoredBoss(raidBossHealthScale(this.raidSize));
    this.raidNextSoakAtMs = Date.now() + 15_000;
  }

  /**
   * Personal loot: every player present in the raid instance rolls their
   * own copy of the boss table and is credited directly. No corpse race,
   * no shared drops — the anti-lottery rule from the raid spec.
   */
  private _grantRaidPersonalLoot(death: FrontierMobDeath): void {
    const archetype = PACK_ARCHETYPES_BY_ID.get(death.archetypeId);
    if (!archetype) return;
    const roller = createLootRoller(() => this.frontierPackRuntime.nextDropWorldObjectId());
    const killer = death.killedByPlayerId ? this.players.get(death.killedByPlayerId) : undefined;
    const at = killer?.position ?? death.position;
    for (const player of this.players.values()) {
      const drops = roller(archetype, at, () => this.frontierMobRandom());
      for (const drop of drops) {
        const metadata = sanitizeCreditedItemMetadata({
          version: drop.version,
          instanceId: drop.instanceId,
          seed: drop.seed,
          colorSeed: drop.colorSeed,
          rarity: drop.rarity,
          baseItemId: drop.baseItemId,
          gasAffixes: drop.gasAffixes,
          affixes: drop.affixes,
          enhancementLevel: drop.enhancementLevel,
          isCorrupted: drop.isCorrupted,
          sourceTableId: drop.sourceTableId,
        });
        this._creditItemToPlayer(player.id, drop.itemId, drop.quantity, metadata);
      }
      this.chatSystem.sendSystemMessageTo(player.id, 'Boss defeated — your personal loot was credited.');
    }
  }

  /**
   * Soak mechanics: while the authored boss lives, two rune circles pulse
   * on a 30 s cadence; each needs its headcount inside before expiry or
   * the boss lands a raid-wide pulse. Coordination, not dodging — the
   * telegraph is broadcast so the HUD can ring the circles.
   */
  private _processRaidSoak(now: number): void {
    if (this.raidGroupKey === null) return;
    const boss = this.frontierPackRuntime.findAuthoredBoss();
    if (!boss) {
      if (this.raidSoaks.length > 0) {
        for (const soak of this.raidSoaks) {
          this._broadcastAll({ type: 'BOSS_SOAK_RESOLVED', bossEntityId: soak.bossEntityId, satisfied: true });
        }
        this.raidSoaks = [];
      }
      return;
    }
    const bossEntityId = `boss_${boss.index}_${boss.generation}`;

    if (this.raidSoaks.length === 0) {
      if (now < this.raidNextSoakAtMs) return;
      const required = this.raidSize >= 12 ? 3 : 2;
      const expiresAtMs = now + 20_000;
      this.raidSoaks = [-10, 10].map((offset) => ({
        bossEntityId,
        center: { x: boss.position.x + offset, y: boss.position.y, z: boss.position.z },
        radiusM: 7,
        requiredPlayers: required,
        soakCount: 0,
        expiresAtMs,
      }));
      for (const soak of this.raidSoaks) {
        this._broadcastAll({ type: 'BOSS_SOAK_TELEGRAPH', telegraph: soak });
      }
      this.raidSoakBroadcastAtMs = now;
      return;
    }

    let countsChanged = false;
    for (const soak of this.raidSoaks) {
      let count = 0;
      for (const player of this.players.values()) {
        if (player.dead) continue;
        const dx = player.position.x - soak.center.x;
        const dz = player.position.z - soak.center.z;
        if (dx * dx + dz * dz <= soak.radiusM * soak.radiusM) count += 1;
      }
      if (count !== soak.soakCount) {
        soak.soakCount = count;
        countsChanged = true;
      }
    }
    if (countsChanged && now - this.raidSoakBroadcastAtMs >= 1000) {
      this.raidSoakBroadcastAtMs = now;
      for (const soak of this.raidSoaks) {
        this._broadcastAll({ type: 'BOSS_SOAK_TELEGRAPH', telegraph: soak });
      }
    }

    const first = this.raidSoaks[0];
    if (first && now >= first.expiresAtMs) {
      for (const soak of this.raidSoaks) {
        const satisfied = soak.soakCount >= soak.requiredPlayers;
        this._broadcastAll({ type: 'BOSS_SOAK_RESOLVED', bossEntityId: soak.bossEntityId, satisfied });
        if (!satisfied) {
          for (const player of [...this.players.values()]) {
            if (player.dead) continue;
            this.applyDamage(player.id, Math.max(1, Math.round(player.maxHealth * 0.12)), soak.bossEntityId);
          }
        }
      }
      this.raidSoaks = [];
      this.raidNextSoakAtMs = now + 30_000;
    }
  }

  /**
   * Per-tick RP auras, kept OUT of the shield/lifecycle module because they
   * are social-layer boons, not base regeneration: campfire healing, the
   * pilgrim pulse + blessing regen, wanted decay, and the arrest cuff's
   * movement freeze. Runs inside the active-round tick beside shield regen.
   */
  private _processRpTick(now: number, step: number): void {
    // Campfires: expire, then heal everyone standing in the warmth.
    let campfireChanged = false;
    for (const [id, fire] of this.rpCampfires) {
      if (fire.expiresAtMs <= now) {
        this.rpCampfires.delete(id);
        campfireChanged = true;
      }
    }
    if (campfireChanged) this._broadcastCampfires();

    for (const player of this.players.values()) {
      if (player.dead) continue;

      // Arrest cuff: no input reaches the movement integrator.
      if (player.cuffedUntilMs !== undefined && player.cuffedUntilMs > now) {
        player.currentInput = createIdleInputState();
        player.velocity.x = 0;
        player.velocity.z = 0;
      }

      // Wanted decay: one level per two quiet minutes since the last offence.
      if (player.wantedLevel && player.wantedLevel > 0 && player.lastOffenseAtMs && now - player.lastOffenseAtMs >= 120_000) {
        player.wantedLevel -= 1;
        player.lastOffenseAtMs = now;
        this._syncPlayerEntity(player.id);
      }

      let heal = 0;
      let nearCampfire = false;
      for (const fire of this.rpCampfires.values()) {
        if (this._distXZ(player.position, fire) <= 5) { heal += 2 * step; nearCampfire = true; break; }
      }
      // Travel warmth: keep the movement-status entry alive while in the
      // fire's radius; it expires on its own two seconds after leaving.
      if (nearCampfire) {
        const statuses = player.activeMovementStatuses ?? [];
        const warmth = statuses.find((s) => s.statusId === 'status_campfire_warmth');
        if (warmth) warmth.expiresAt = now + 2000;
        else statuses.push({ statusId: 'status_campfire_warmth', expiresAt: now + 2000 });
        player.activeMovementStatuses = statuses;
      }
      // Torch warmth (E2): holding a torch at night grants the same travel
      // warmth the campfire does. The held item is the SESSION's record
      // (`heldItemIds`, set only for owned toolbar items), never the client's
      // claim — and the status expires on its own two seconds after either
      // condition stops holding, exactly like the campfire aura above.
      const holdingTorchAtNight = this.heldItemIds.get(player.id) === 'torch'
        && isNightTime(this.timeOfDaySystem.getState().timeOfDay);
      if (holdingTorchAtNight) {
        const statuses = player.activeMovementStatuses ?? [];
        const torchWarmth = statuses.find((s) => s.statusId === 'status_torch_warmth');
        if (torchWarmth) torchWarmth.expiresAt = now + 2000;
        else statuses.push({ statusId: 'status_torch_warmth', expiresAt: now + 2000 });
        player.activeMovementStatuses = statuses;
      }
      if (player.blessingUntilMs !== undefined && player.blessingUntilMs > now) heal += 1 * step;
      if (heal > 0 && player.health < player.maxHealth) {
        player.health = Math.min(player.maxHealth, player.health + heal);
        this._syncPlayerEntity(player.id);
      }
    }

    // Pilgrim pulse at 1 Hz: praying refreshes the blessing on everyone near.
    for (const pilgrim of this.players.values()) {
      if (pilgrim.dead || pilgrim.emoteId !== 'pray' || (pilgrim.vocationId ?? 'vagabond') !== 'pilgrim') continue;
      const last = this.rpBlessingPulseAt.get(pilgrim.id) ?? 0;
      if (now - last < 1000) continue;
      this.rpBlessingPulseAt.set(pilgrim.id, now);
      for (const other of this.players.values()) {
        if (other.dead) continue;
        if (this._distXZ(pilgrim.position, other.position) <= RP_PILGRIM_BLESSING_RANGE_M) {
          if (other.blessingUntilMs !== pilgrim.blessingUntilMs) {
            other.blessingUntilMs = now + RP_PILGRIM_BLESSING_DURATION_MS;
            this._syncPlayerEntity(other.id);
          }
        }
      }
    }
  }

  handleGameplayCommand(ws: WebSocket, command: string, data: Record<string, unknown>): void {
    const actor = this.getPlayerByWs(ws);
    if (!actor) return;

    if (this._handleRpCommand(ws, actor, command, data)) return;

    // F5: chat send — handled here rather than in executeGameplayCommand so the
    // generic command file stays map-agnostic.
    if (command === 'chat_send') {
      const channel = String(data.channel ?? 'global');
      const text = String(data.text ?? '');
      const rpChannel = typeof data.rpChannel === 'string' ? data.rpChannel : undefined;
      this.chatSystem.handleChatSend(actor.id, channel as 'global' | 'local' | 'system', text, ws, rpChannel);
      return;
    }

    // Track command for authoritative broadcast
    const commandId = `${actor.id}:${command}:${Date.now()}`;
    const commandTs = Date.now();

    executeGameplayCommand({
      actor,
      command: command as GameplayCommand,
      data,
      weaponStates: this.weaponStates,
      canUseWeapons: (nextActor) => this._canUseWeapons(nextActor),
      syncPlayerEntity: (playerId) => this._syncPlayerEntity(playerId),
      pushGameplayEvent: (event) => { this.pendingGameplayEvents.push(event); },
      dispatchGameplayCommand: (nextCommand, nextData) => this.handleGameplayCommand(ws, nextCommand, nextData),
      sanitizeOrigin: (nextActor, raw) => sanitizeOrigin(nextActor, raw),
      sanitizeDirection: (raw) => sanitizeDirection(raw),
      sanitizeTimestamp: (raw) => sanitizeTimestamp(raw),
      validateHitscan: (playerId, weaponId, origin, direction, timestamp) => validateHitscan(playerId, weaponId, origin, direction, timestamp, {
        collisionAuthority: this.collisionAuthority,
        gameSession: {
          findEntityHistoryFrame: (ts) => this._findEntityHistoryFrame(ts),
          findCollisionHistoryFrame: (ts) => this._findCollisionHistoryFrame(ts),
          players: this.players,
          entities: this.entities,
          abilityCooldowns: this.abilityCooldowns,
          activeSummons: this.activeSummons,
        },
      }),
      applyDamage: (targetId, amount, sourceId, damage) => this.applyDamage(targetId, amount, sourceId, damage),
      // The zone is resolved from the SAME history frame the hit test used, so
      // the two answers cannot disagree about where the target was when the
      // bullet arrived. The classifier reads the authoritative capsule, never
      // the client's mesh.
      resolveHitLocation: (targetId, origin, direction, timestamp) => {
        const entityFrame = this._findEntityHistoryFrame(timestamp);
        return resolveRayHitLocation({
          origin,
          direction,
          targetId,
          players: this.players,
          entities: this.entities,
          entityFrame,
        });
      },
      applyMovementStatus: (targetId, statusId, sourceId) => {
        const target = this.players.get(targetId);
        if (!target) return;
        applyMovementStatus(
          target,
          statusId,
          Date.now(),
          (playerId) => this._syncPlayerEntity(playerId),
          sourceId,
        );
      },
      resolveMobHit: (request) => this._raycastFrontierMobs(request.origin, request.direction, request.range),
      damageFrontierMob: (mobIndex, amount, sourcePlayerId) => this._damageFrontierMob(mobIndex, amount, sourcePlayerId),
      // Phase 5. Gated on the frontier map HERE rather than in
      // `GameplayCommands`, so the generic command file stays map-agnostic and a
      // PvP session that never wires these has no quests to accept. Fail-closed:
      // a wrong map means no quest, not a quest in the wrong game.
      acceptQuest: (playerId, questId) => this._handleQuestAccept(playerId, questId),
      claimQuest: (playerId, questId) => this._handleQuestClaim(playerId, questId),
      visitNpc: (playerId, npcId) => this._handleNpcVisit(playerId, npcId),
      reachZone: (playerId, zoneId) => this._handleZoneReach(playerId, zoneId),
      // Phase 6: waypoint discovery and teleport. Same fail-closed gating.
      discoverWaypoint: (playerId, waypointId, playerX, playerZ) => this._handleWaypointDiscover(playerId, waypointId, playerX, playerZ),
      teleportToWaypoint: (playerId, targetWaypointId, playerX, playerZ) => this._handleWaypointTeleport(playerId, targetWaypointId, playerX, playerZ),
      // Phase 7: world map progress. Fail-closed gating: only wired in frontier sessions.
      walkWorldConnection: (playerId, connectionId) => this._handleWorldMapWalkConnection(playerId, connectionId),
      completeWorldAct: (playerId, actId) => this._handleWorldMapCompleteAct(playerId, actId),
      unlockWorldGate: (playerId, gateId) => this._handleWorldMapUnlockGate(playerId, gateId),
      enterDungeonPortal: (playerId, portalId, riskMode) => this._handleEnterDungeonPortal(ws, playerId, portalId, riskMode),
      // Mount handlers. Same fail-closed gating: only wired in frontier sessions.
      summonMount: (playerId, variantId, position) => this._handleMountSummon(playerId, variantId, position),
      dismissMount: (playerId) => this._handleMountDismiss(playerId),
      equipMountGear: (playerId, slot, gearId) => this._handleMountGearEquip(playerId, slot, gearId),
      unequipMountGear: (playerId, slot) => this._handleMountGearUnequip(playerId, slot),
       getMountState: (playerId) => this._handleGetMountState(playerId),
       // W8
       bankDeposit: (playerId, itemId, count) => this._handleBankDeposit(playerId, itemId, count),
       bankWithdraw: (playerId, itemId, count) => this._handleBankWithdraw(playerId, itemId, count),
       bankState: (playerId) => this._handleBankState(playerId),
       tradeOffer: (fromPlayerId, toPlayerId, offeredItems, requestedItems) => this._handleTradeOffer(fromPlayerId, toPlayerId, offeredItems, requestedItems),
       tradeAccept: (playerId, tradeId) => this._handleTradeAccept(playerId, tradeId),
       tradeDecline: (playerId, tradeId) => this._handleTradeDecline(playerId, tradeId),
       tradeCancel: (playerId, tradeId) => this._handleTradeCancel(playerId, tradeId),
       gatherNode: (playerId, nodeId) => this._handleGather(playerId, nodeId),
       bestiarySight: (playerId, variantId) => this._handleBestiarySight(playerId, variantId),
       bestiaryKill: (playerId, variantId) => this._handleBestiaryKill(playerId, variantId),
       bestiaryState: (playerId) => this._handleBestiaryState(playerId),
       socialAddFriend: (playerId, friendId, note) => this._handleSocialAddFriend(playerId, friendId, note),
       socialAddIgnore: (playerId, targetId) => this._handleSocialAddIgnore(playerId, targetId),
       socialRemoveFriend: (playerId, friendId) => this._handleSocialRemoveFriend(playerId, friendId),
       socialRemoveIgnore: (playerId, targetId) => this._handleSocialRemoveIgnore(playerId, targetId),
       socialState: (playerId) => this._handleSocialState(playerId),
       socialMechanicActivate: (playerId, mechanicId, x, z) => this._handleSocialMechanicActivate(playerId, mechanicId, x, z),
        // W3: caravan (Silkroad convoy). Fail-closed: a non-frontier session
        // wires none of these, so the commands are ignored there.
        caravanStart: (playerId, convoyId, waypointId) => this._handleCaravanStart(playerId, convoyId, waypointId),
        caravanWaypoint: (playerId, convoyId, waypointId) => this._handleCaravanWaypoint(playerId, convoyId, waypointId),
        caravanAttack: (playerId, convoyId, damage) => this._handleCaravanAttack(playerId, convoyId, damage),
        caravanLoot: (playerId, convoyId) => this._handleCaravanLoot(playerId, convoyId),
        caravanArrived: (playerId, convoyId) => this._handleCaravanArrived(playerId, convoyId),
      validateAbilityUse: (nextActor, abilityId, nextData, now) => validateAbilityUse(nextActor, abilityId, nextData, now, {
        collisionAuthority: this.collisionAuthority,
        gameSession: {
          findEntityHistoryFrame: (ts) => this._findEntityHistoryFrame(ts),
          findCollisionHistoryFrame: (ts) => this._findCollisionHistoryFrame(ts),
          players: this.players,
          entities: this.entities,
          abilityCooldowns: this.abilityCooldowns,
          activeSummons: this.activeSummons,
        },
      }),
      validateTomeCast: (playerId, skillId) => this._tomeService.validateCast(playerId, skillId),
      awardTomeXp: (playerId, skillId, source) => {
        const award = this._tomeService.awardTomeXp(playerId, skillId, source);
        if (!award) return null;
        this._syncInventoryTo(playerId);
        return {
          skillId: award.skillId,
          rank: award.rank,
          xp: award.xp,
          rankedUp: award.rankedUp,
          unspentPoints: award.unspentPoints,
        };
      },
      upgradeTome: (playerId, instanceId, axis) => {
        const result = this._tomeService.upgradeTome(playerId, instanceId, axis);
        if (result.ok) this._syncInventoryTo(playerId);
        return result.ok ? { ok: true } : { ok: false, reason: result.reason };
      },
      resolveAbilityProjectileTarget: (playerId, origin, direction, range, timestamp) => validatePlayerRayTargetFn(playerId, origin, direction, range, timestamp, {
        collisionAuthority: this.collisionAuthority,
        gameSession: {
          findEntityHistoryFrame: (ts) => this._findEntityHistoryFrame(ts),
          findCollisionHistoryFrame: (ts) => this._findCollisionHistoryFrame(ts),
          players: this.players,
          entities: this.entities,
          abilityCooldowns: this.abilityCooldowns,
          activeSummons: this.activeSummons,
        },
      }),
      buildAbilityMovementIntent: (nextActor, abilityId, nextData) => buildAbilityMovementIntent(nextActor, abilityId, nextData),
      applyAbilityMovementStatuses: (nextActor, abilityId, nextData, now) => applyAbilityMovementStatuses({
        actor: nextActor,
        abilityId,
        data: nextData,
        now,
        players: this.players.values(),
        playerCollisionRadius: PLAYER_COLLISION_RADIUS,
        sanitizeOrigin: (effectActor: PlayerState, raw: unknown) => sanitizeOrigin(effectActor, raw),
        sanitizeDirection: (raw: unknown) => sanitizeDirection(raw),
        distance: (left: Vec3, right: Vec3) => distance(left, right),
        validatePlayerRayTarget: (playerId: string, origin: Vec3, direction: Vec3, range: number, timestamp: number) => validatePlayerRayTargetFn(playerId, origin, direction, range, timestamp, {
          collisionAuthority: this.collisionAuthority,
          gameSession: {
            findEntityHistoryFrame: (ts) => this._findEntityHistoryFrame(ts),
            findCollisionHistoryFrame: (ts) => this._findCollisionHistoryFrame(ts),
            players: this.players,
            entities: this.entities,
            abilityCooldowns: this.abilityCooldowns,
            activeSummons: this.activeSummons,
          },
        }),
        getPlayerById: (playerId: string) => this.players.get(playerId),
        syncPlayerEntity: (playerId: string) => this._syncPlayerEntity(playerId),
      }),
      readFiniteNumber: (value) => readFiniteNumber(value),
      clamp01: (value) => clamp01(value),
      allowDebugStatusHooks: ALLOW_DEBUG_STATUS_HOOKS,
    });
    // **AUTHORITATIVE BROADCAST**: Send validated command back to ALL clients
    // This ensures the command sender sees the server's validation result
    this._broadcastAll({
      type: 'COMMAND_AUTHORIZED',
      commandId,
      playerId: actor.id,
      command,
      data,
      timestamp: commandTs,
      status: 'executed',
    });
  }

  handleAction(ws: WebSocket, action: string, data: Record<string, unknown>): void {
    const actor = this.getPlayerByWs(ws);
    if (!actor) return;

    if (action === 'HELD_ITEM_SELECT') {
      this._handleHeldItemSelect(actor, data);
      return;
    }

    if (action === 'HORDE_START_REQUEST') {
      const roundMode = String(this.roundState.mode ?? '').toLowerCase();
      const roomMode = String(this.room.selectedMode ?? '').toLowerCase();
      const modeIsHorde = roundMode === 'horde' || roomMode === 'horde';
      if (!modeIsHorde || this.hordeStartBroadcasted) {
        return;
      }

      this.hordeStartBroadcasted = true;
      this._broadcastAll({
        type: 'HORDE_START_CONFIRMED',
        playerId: actor.id,
        timestamp: Date.now(),
      });
      return;
    }

    const mappedGameplayAction = mapLegacyGameplayAction(action);
    if (mappedGameplayAction) {
      this.handleGameplayCommand(ws, mappedGameplayAction, data);
      return;
    }

    // ─ World-object intents ────────────────────────────────────────────────
    // Checked before `shouldIgnoreLegacyAction` and before the legacy
    // world-object cases below, because this is the authoritative path and the
    // legacy channels are the fallback for objects nobody is holding.
    const worldObjectCommand = mapWorldObjectAction(action)
      ?? (isWorldObjectCommand(action) ? action : null);
    if (worldObjectCommand) {
      this._handleWorldObjectCommand(actor, worldObjectCommand, data);
      return;
    }

    // ─ Phase 4: loot pickup intent ─────────────────────────────────────────
    // Checked before the legacy channels for the same reason as above: this is
    // the authoritative path for loot, and the legacy `WORLD_OBJECT_REMOVE` is
    // a prop channel that must not be able to delete a drop.
    if (action === 'item_pickup_intent' || action === 'ITEM_PICKUP_INTENT') {
      this._handleItemPickupIntent(actor, data);
      return;
    }

    // ─ Phase 4: player-initiated drop ──────────────────────────────────────
    // Beside the pickup intent because the two are halves of one mechanism: a
    // drop that the server does not register cannot be picked up through the
    // authoritative path, and a pickup that the server cannot address has
    // nowhere to come from.
    if (action === 'inventory_drop' || action === 'INVENTORY_DROP') {
      this._handleInventoryDrop(actor, data);
      return;
    }

    // ─ Phase 4: toolbar pins ─────────────────────────────────────────────────
    // Beside the drop action because both are "the player rearranged something and
    // the server now owns it". A session action rather than a top-level message, for
    // the same reason the drop is: the connection layer has no inventory, so a
    // top-level handler could only echo what the client claimed.
    if (action === 'inventory_toolbar_pins' || action === 'INVENTORY_TOOLBAR_PINS') {
      this._handleToolbarPins(actor, data);
      return;
    }

    // W8: bank/trade/gather/social intents via ACTION channel
    const upper = action.toUpperCase();
    if (upper === 'BANK_DEPOSIT') {
      const itemId = String(data.itemId ?? data.item ?? '').trim();
      const count = Number(data.quantity ?? data.count ?? 1);
      this._handleBankDeposit(actor.id, itemId, Math.floor(count));
      return;
    }
    if (upper === 'BANK_WITHDRAW') {
      const itemId = String(data.itemId ?? data.item ?? '').trim();
      const count = Number(data.quantity ?? data.count ?? 1);
      this._handleBankWithdraw(actor.id, itemId, Math.floor(count));
      return;
    }
    if (upper === 'BANK_STATE') {
      this._handleBankState(actor.id);
      return;
    }
    if (upper === 'TRADE_OFFER') {
      const toPlayerId = String(data.targetId ?? data.toPlayerId ?? '').trim();
      const offeredItems = readTradeItems(data.offeredItems);
      const requestedItems = readTradeItems(data.requestedItems);
      this._handleTradeOffer(actor.id, toPlayerId, offeredItems, requestedItems);
      return;
    }
    if (upper === 'TRADE_ACCEPT') {
      this._handleTradeAccept(actor.id, String(data.tradeId ?? data.offerId ?? '').trim());
      return;
    }
    if (upper === 'TRADE_DECLINE') {
      this._handleTradeDecline(actor.id, String(data.tradeId ?? data.offerId ?? '').trim());
      return;
    }
    if (upper === 'TRADE_CANCEL') {
      this._handleTradeCancel(actor.id, String(data.tradeId ?? data.offerId ?? '').trim());
      return;
    }
    if (upper === 'GATHER') {
      this._handleGather(actor.id, String(data.nodeId ?? '').trim());
      return;
    }
    if (upper === 'CRAFT') {
      const recipeId = String(data.recipeId ?? '').trim();
      const result = this.craftingService.craft(actor.id, recipeId);
      if (actor.ws) {
        this._sendTo(actor.ws, { type: 'CRAFT_RESULT', ...result });
        if (result.ok) {
          this._sendTo(actor.ws, { type: 'INVENTORY_SYNC', inventory: inventoryManager.getOrCreate(this.inventoryIdFor(actor.id)) });
        }
      }
      return;
    }
    if (upper === 'AUCTION_LIST') {
      const accountId = accountIdOfSessionPlayerId(actor.id);
      const metadata = data.metadata && typeof data.metadata === 'object' && !Array.isArray(data.metadata)
        ? (data.metadata as Record<string, unknown>)
        : null;
      const result = this.auctionHouseService.listItem({
        sellerAccountId: accountId,
        sellerCharacterId: this.characterForPlayer(actor.id)?.characterId ?? null,
        itemId: String(data.itemId ?? '').trim(),
        quantity: Math.floor(Number(data.quantity ?? 1)),
        priceGold: Math.floor(Number(data.priceGold ?? 0)),
        metadata,
      });
      if (actor.ws) {
        this._sendTo(actor.ws, { type: 'AUCTION_RESULT', action: 'list', ...result });
        if (result.ok) {
          this._sendTo(actor.ws, { type: 'INVENTORY_SYNC', inventory: inventoryManager.getOrCreate(this.inventoryIdFor(actor.id)) });
        }
      }
      return;
    }
    if (upper === 'AUCTION_BUY') {
      const accountId = accountIdOfSessionPlayerId(actor.id);
      const result = this.auctionHouseService.buyItem(accountId, String(data.listingId ?? '').trim());
      if (actor.ws) {
        this._sendTo(actor.ws, { type: 'AUCTION_RESULT', action: 'buy', ...result });
        if (result.ok) {
          this._sendTo(actor.ws, { type: 'INVENTORY_SYNC', inventory: inventoryManager.getOrCreate(this.inventoryIdFor(actor.id)) });
        }
      }
      return;
    }
    if (upper === 'AUCTION_CANCEL') {
      const accountId = accountIdOfSessionPlayerId(actor.id);
      const result = this.auctionHouseService.cancelListing(accountId, String(data.listingId ?? '').trim());
      if (actor.ws) {
        this._sendTo(actor.ws, { type: 'AUCTION_RESULT', action: 'cancel', ...result });
        if (result.ok) {
          this._sendTo(actor.ws, { type: 'INVENTORY_SYNC', inventory: inventoryManager.getOrCreate(this.inventoryIdFor(actor.id)) });
        }
      }
      return;
    }
    if (upper === 'AUCTION_CLAIM') {
      // Proceeds were credited to the persistent inventory at sale time (the
      // offline claim); this reports the claimable balance honestly.
      const accountId = accountIdOfSessionPlayerId(actor.id);
      const gold = this._countInventoryItem(accountId, GOLD_ITEM_ID);
      if (actor.ws) this._sendTo(actor.ws, { type: 'AUCTION_RESULT', action: 'claim', ok: true, gold });
      return;
    }
    if (upper === 'AUCTION_LISTINGS') {
      const listings = sqliteAccountDatabase.getActiveMarketplaceListings(50, 0);
      if (actor.ws) this._sendTo(actor.ws, { type: 'AUCTION_LISTINGS', listings });
      return;
    }
    // ─── E5: guilds ─────────────────────────────────────────────────────
    if (upper === 'GUILD_CREATE') {
      const characterId = actor.characterId;
      if (!characterId) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'create', ok: false, reason: 'member_not_found' });
        return;
      }
      const result = this.guildService.createGuild({
        name: String(data.name ?? '').trim(),
        tag: String(data.tag ?? '').trim(),
        founderCharacterId: characterId,
        founderName: actor.name,
      });
      if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'create', ...result });
      if (result.ok && result.guild) {
        this._broadcastGuildSnapshot(result.guild.id, actor.id);
      }
      return;
    }
    if (upper === 'GUILD_INVITE') {
      const character = this._sessionCharacter(actor.id);
      if (!character) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'invite', ok: false, reason: 'member_not_found' });
        return;
      }
      const result = this.guildService.inviteMember(
        String(data.guildId ?? '').trim(), character.characterId, String(data.targetCharacterId ?? '').trim(),
      );
      if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'invite', ...result });
      return;
    }
    if (upper === 'GUILD_ACCEPT') {
      const character = this._sessionCharacter(actor.id);
      if (!character) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'accept', ok: false, reason: 'member_not_found' });
        return;
      }
      const result = this.guildService.acceptInvite(character.characterId, String(data.inviteId ?? '').trim());
      if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'accept', ...result });
      if (result.ok && result.guild) {
        this._broadcastGuildSnapshot(result.guild.id, actor.id);
      }
      return;
    }
    if (upper === 'GUILD_KICK') {
      const character = this._sessionCharacter(actor.id);
      if (!character) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'kick', ok: false, reason: 'member_not_found' });
        return;
      }
      const result = this.guildService.kickMember(
        String(data.guildId ?? '').trim(), character.characterId, String(data.targetCharacterId ?? '').trim(),
      );
      if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'kick', ...result });
      if (result.ok && result.guild) {
        this._broadcastGuildSnapshot(result.guild.id, actor.id);
      }
      return;
    }
    if (upper === 'GUILD_SET_RANK') {
      const character = this._sessionCharacter(actor.id);
      if (!character) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'set_rank', ok: false, reason: 'member_not_found' });
        return;
      }
      const result = this.guildService.setRank(
        String(data.guildId ?? '').trim(), character.characterId,
        String(data.targetCharacterId ?? '').trim(), String(data.rank ?? '').trim(),
      );
      if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'set_rank', ...result });
      if (result.ok && result.guild) {
        this._broadcastGuildSnapshot(result.guild.id, actor.id);
      }
      return;
    }
    if (upper === 'GUILD_VAULT_DEPOSIT') {
      const character = this._sessionCharacter(actor.id);
      if (!character) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'vault_deposit', ok: false, reason: 'member_not_found' });
        return;
      }
      const result = this.guildService.vaultDeposit(
        String(data.guildId ?? '').trim(), character.characterId,
        String(data.itemId ?? '').trim(), String(data.itemName ?? '').trim(),
        Math.floor(Number(data.quantity ?? 0)),
      );
      if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'vault_deposit', ...result });
      return;
    }
    if (upper === 'GUILD_VAULT_WITHDRAW') {
      const character = this._sessionCharacter(actor.id);
      if (!character) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'vault_withdraw', ok: false, reason: 'member_not_found' });
        return;
      }
      const result = this.guildService.vaultWithdraw(
        String(data.guildId ?? '').trim(), character.characterId,
        Math.floor(Number(data.slot ?? -1)),
      );
      if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'vault_withdraw', ...result });
      return;
    }
    if (upper === 'GUILD_VAULT_AUDIT') {
      const character = this._sessionCharacter(actor.id);
      if (!character) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'vault_audit', ok: false, reason: 'member_not_found' });
        return;
      }
      const guild = sqliteAccountDatabase.findMemberGuild(character.characterId);
      if (!guild) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'vault_audit', ok: false, reason: 'not_in_guild' });
        return;
      }
      const audit = sqliteAccountDatabase.findAuditByGuild(guild.guildId);
      if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'vault_audit', ok: true, guildId: guild.guildId, entries: audit });
      return;
    }
    if (upper === 'GUILD_SET_BANNER') {
      const character = this._sessionCharacter(actor.id);
      if (!character) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'set_banner', ok: false, reason: 'member_not_found' });
        return;
      }
      const result = this.guildService.setBannerColor(
        String(data.guildId ?? '').trim(), character.characterId, String(data.color ?? '').trim(),
      );
      if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'set_banner', ...result });
      if (result.ok && result.guild) {
        this._broadcastGuildSnapshot(result.guild.id, actor.id);
      }
      return;
    }
    if (upper === 'GUILD_CHAT') {
      const character = this._sessionCharacter(actor.id);
      if (!character) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'guild_chat', ok: false, reason: 'member_not_found' });
        return;
      }
      const membership = sqliteAccountDatabase.findMemberGuild(character.characterId);
      if (!membership) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'guild_chat', ok: false, reason: 'not_in_guild' });
        return;
      }
      const text = String(data.text ?? '').trim();
      if (!text) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'guild_chat', ok: false, reason: 'invalid_rank' });
        return;
      }
      for (const m of sqliteAccountDatabase.findMembersByGuild(membership.guildId)) {
        const player = [...this.players.values()].find((p) => p.characterId === m.characterId);
        if (player?.ws) {
          this._sendTo(player.ws, {
            type: 'CHAT', channel: 'guild', sender: character.name, actorId: character.characterId,
            text, at: Date.now(),
          });
        }
      }
      if (actor.ws) this._sendTo(actor.ws, { type: 'GUILD_RESULT', action: 'guild_chat', ok: true });
      return;
    }
    if (upper === 'MOUNT_GALLOP') {
      const mountState = this.playerMountStates?.get(actor.id);
      if (!mountState || mountState.status !== 'active') {
        if (actor.ws) this._sendTo(actor.ws, { type: 'MOUNT_GALLOP_RESULT', ok: false, reason: 'no-mount' });
        return;
      }
      if (mountState.stamina <= 0) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'MOUNT_GALLOP_RESULT', ok: false, reason: 'no-stamina' });
        return;
      }
      mountState.isGalloping = !mountState.isGalloping;
      actor.mountGalloping = mountState.isGalloping;
      if (actor.ws) {
        this._sendTo(actor.ws, {
          type: 'MOUNT_GALLOP_RESULT',
          ok: true,
          galloping: mountState.isGalloping,
          stamina: mountState.stamina,
        });
      }
      return;
    }
    if (upper === 'CARAVAN_BOARD') {
      const convoyId = String(data.convoyId ?? '').trim();
      const seatIndex = Math.floor(Number(data.seatIndex ?? -1));
      const convoy = this.caravans.get(convoyId);
      if (!convoy) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'CARAVAN_RESULT', ok: false, reason: 'convoy_not_found' });
        return;
      }
      if (!Number.isFinite(seatIndex) || seatIndex < 0 || seatIndex > 3) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'CARAVAN_RESULT', ok: false, reason: 'invalid_seat' });
        return;
      }
      if (convoy.seats[seatIndex] !== undefined) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'CARAVAN_RESULT', ok: false, reason: 'seat_taken' });
        return;
      }
      // E4: passengers must be at the wagon to climb aboard.
      if (this._distXZ(actor.position, convoy) > 12) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'CARAVAN_RESULT', ok: false, reason: 'too_far' });
        return;
      }
      // A player cannot occupy two seats on the same wagon.
      if (Object.values(convoy.seats).some((pid) => pid === actor.id)) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'CARAVAN_RESULT', ok: false, reason: 'already_aboard' });
        return;
      }
      convoy.seats[seatIndex] = actor.id;
      convoy.updatedAt = Date.now();
      this._caravanBroadcast(convoy);
      if (actor.ws) this._sendTo(actor.ws, { type: 'CARAVAN_RESULT', ok: true, convoyId, seatIndex });
      return;
    }
    if (upper === 'CARAVAN_ALIGHT') {
      const convoyId = String(data.convoyId ?? '').trim();
      const convoy = this.caravans.get(convoyId);
      if (!convoy) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'CARAVAN_RESULT', ok: false, reason: 'convoy_not_found' });
        return;
      }
      const seatIndex = Object.entries(convoy.seats).find(([, pid]) => pid === actor.id)?.[0];
      if (seatIndex === undefined) {
        if (actor.ws) this._sendTo(actor.ws, { type: 'CARAVAN_RESULT', ok: false, reason: 'not_aboard' });
        return;
      }
      delete convoy.seats[Number(seatIndex)];
      convoy.updatedAt = Date.now();
      this._caravanBroadcast(convoy);
      if (actor.ws) this._sendTo(actor.ws, { type: 'CARAVAN_RESULT', ok: true, convoyId, seatIndex: Number(seatIndex) });
      return;
    }
    if (upper === 'BESTIARY_STATE') {
      this._handleBestiaryState(actor.id);
      return;
    }
    if (upper === 'SOCIAL_STATE') {
      this._handleSocialState(actor.id);
      return;
    }
    if (upper === 'SOCIAL_MECHANIC_ACTIVATE' || upper === 'SOCIAL_MECHANIC') {
      const mechanicId = String(data.mechanicId ?? '').trim();
      const x = Number(data.x ?? 0);
      const z = Number(data.z ?? 0);
      this._handleSocialMechanicActivate(actor.id, mechanicId, x, z);
      return;
    }
    if (upper === 'BESTIARY_SIGHT') {
      this._handleBestiarySight(actor.id, String(data.variantId ?? '').trim());
      return;
    }
    if (upper === 'BESTIARY_KILL') {
      this._handleBestiaryKill(actor.id, String(data.variantId ?? '').trim());
      return;
    }

    if (shouldIgnoreLegacyAction(action)) {
      return;
    }

    // ─ One writer, enforced ────────────────────────────────────────────────
    // A legacy `WORLD_OBJECT_UPDATE` / `_REMOVE` for an object that currently
    // has a holder (or that the server drives itself) is dropped here. Without
    // this the two channels fight over the same object and the loser is
    // whichever message the clients happen to process last — which is how a
    // crate used to snap back to its old position on every other player.
    if (
      (action === 'WORLD_OBJECT_UPDATE' || action === 'WORLD_OBJECT_REMOVE' || action === 'WORLD_OBJECT_PLACE')
      && !canClientMutateWorldObject(this._getManagedWorldObject(String(data.id ?? '')), actor.id)
    ) {
      this.worldObjectCommandStats.rejected += 1;
      console.warn('[GameSession] Refused client world-object write on a server-owned object', {
        action,
        objectId: data.id,
        playerId: actor.id,
      });
      return;
    }

    executeLegacySessionAction({
      action,
      actor,
      data,
      readFiniteNumber: (value: unknown) => this._readFiniteNumber(value),
      sanitizePlayerAppearancePayload,
      hasCosmeticEntitlement: this.hasCosmeticEntitlement,
      applyDamage: (targetId: string, amount: number, sourceId: string, damage) => this.applyDamage(targetId, amount, sourceId, damage),
      respawnPlayer: (playerId: string) => this._respawnPlayer(playerId),
      createWorldObjectFromRequest: (nextData: Record<string, unknown>, actorId: string) => this._createWorldObjectFromRequest(nextData, actorId),
      getWorldObject: (id: string) => this.worldObjects.get(id),
      setWorldObject: (id: string, object: WorldObjectState) => {
        // A client placement names its author, which is the whole point: the
        // object now has a writer, and a different client pushing it will be
        // refused until it is released.
        this.worldObjects.withWriteMeta({ ownerPlayerId: actor.id, serverAuthoritative: false }, () => {
          this.worldObjects.set(id, object);
        });
      },
      deleteWorldObject: (id: string) => {
        this.worldObjects.delete(id);
      },
      upsertWorldObjectCollider: (id: string, position: Vec3, halfExtents: Vec3) => {
        this.collisionAuthority.upsertDynamicCollider(id, position, halfExtents);
      },
      removeWorldObjectCollider: (id: string) => {
        this.collisionAuthority.removeDynamicCollider(id);
      },
      getWorldObjectHalfExtents: (object: WorldObjectState) => this._getWorldObjectHalfExtents(object),
      broadcastAll: (message: unknown) => this._broadcastAll(message),
      broadcastOthers: (excludePlayerId: string, message: unknown) => this._broadcastOthers(excludePlayerId, message),
      syncPlayerEntity: (playerId: string) => this._syncPlayerEntity(playerId),
    });
  }

  /**
   * DEV COMMAND HANDLER (COMBAT & GEOMETRY SUPREMACY: Phase 3)
   * 
   * Handles dev-only commands for testing/profiling:
   * - /spawn_army N : Spawn N dummy entities in grid pattern
   * - /flush_geometry : Clear residual collision data
   */
  handleDevCommand(ws: WebSocket, command: string, data: Record<string, unknown>): void {
    const actor = this.getPlayerByWs(ws);
    if (!actor) {
      console.warn('[DevCommand] Rejected: actor not found');
      return;
    }

    // Only allow dev commands in non-production
    if (process.env.NODE_ENV === 'production') {
      console.warn('[DevCommand] Rejected: production environment');
      this._sendTo(ws, { type: 'ERROR', message: 'Dev commands disabled in production' });
      return;
    }

    console.log('[DevCommand] Processing:', { command, actor: actor.id, data });

    switch (command.toLowerCase()) {
      case 'spawn_army': {
        // Spawn N dummy entities
        const count = Math.min(parseInt(data.count as string) || 50, 256); // Cap at 256
        const centerX = parseInt(data.x as string) || 16;
        const centerZ = parseInt(data.z as string) || 16;
        const spacing = parseFloat(data.spacing as string) || 2.0;

        const gridSize = Math.ceil(Math.sqrt(count));
        let spawned = 0;

        console.log('[DevCommand] Spawning army:', { count, gridSize, centerX, centerZ, spacing });

        for (let gx = 0; gx < gridSize && spawned < count; gx++) {
          for (let gz = 0; gz < gridSize && spawned < count; gz++) {
            const dummyId = `dummy_${Date.now()}_${spawned}`;
            const x = centerX + (gx - gridSize / 2) * spacing;
            const z = centerZ + (gz - gridSize / 2) * spacing;

            const entity: EntityState = {
              id: dummyId,
              type: 'dummy_enemy',
              position: { x, y: 1, z },
              rotation: { x: 0, y: 0, z: 0 },
              velocity: { x: 0, y: 0, z: 0 },
              health: 50,
              maxHealth: 50,
              equipment: [],
              activeWeaponId: 'pistol',
              isPlayerControlled: false,
              IS_PLAYER_CONTROLLED: false,
            };

            this.entities.set(dummyId, entity);
            spawned++;
          }
        }

        // Broadcast spawn event
        this._broadcastAll({
          type: 'DUMMY_ARMY_SPAWNED',
          count: spawned,
          timestamp: Date.now(),
        });

        this._sendTo(ws, {
          type: 'DEV_COMMAND_RESULT',
          command,
          success: true,
          message: `Spawned ${spawned} dummy entities`,
          details: { gridSize, spacing, totalSpawned: spawned },
        });

        console.log('[DevCommand] Army spawned:', { spawned, totalEntities: this.entities.size });
        break;
      }

      case 'flush_geometry': {
        // Clear all residual collision data
        console.log('[DevCommand] Flushing collision geometry...');
        this.collisionAuthority.clearDynamicColliders();
        this._broadcastAll({
          type: 'GEOMETRY_FLUSHED',
          timestamp: Date.now(),
        });
        this._sendTo(ws, {
          type: 'DEV_COMMAND_RESULT',
          command,
          success: true,
          message: 'Collision geometry flushed',
        });
        break;
      }

      case 'set_time': {
        // Jump the server-authoritative day/night cycle to a given hour (0..24).
        // The next tick broadcasts ENVIRONMENT_SYNC, so every client follows.
        const rawHours = (data as { hours?: unknown } | undefined)?.hours;
        const hours = typeof rawHours === 'number' && Number.isFinite(rawHours) ? rawHours : 12;
        const state = this.timeOfDaySystem.setTimeOfDay(hours);
        this._broadcastAll(this.timeOfDaySystem.createSyncMessage());
        this._sendTo(ws, {
          type: 'DEV_COMMAND_RESULT',
          command,
          success: true,
          message: `Time of day → ${state.timeOfDay.toFixed(2)}h`,
          details: { hours: state.timeOfDay },
        });
        console.log('[DevCommand] Time of day set:', { hours: state.timeOfDay });
        break;
      }

      default: {
        this._sendTo(ws, {
          type: 'ERROR',
          message: `Unknown dev command: ${command}`,
        });
        break;
      }
    }
  }

  removeEntity(id: string): void {
    this.entities.delete(id);
  }

  setEntity(entity: EntityState): void {
    this.entities.set(entity.id, entity);
  }

  setPlayerPing(ws: WebSocket, ping: number): void {
    const player = this.getPlayerByWs(ws);
    if (!player) return;
    player.ping = ping;
    this._syncPlayerEntity(player.id);
  }

  handleFullSyncRequest(ws: WebSocket): void {
    const player = this.getPlayerByWs(ws);
    if (!player) return;

    this.purgeDisallowedReplicatedObjects('full_sync_request');

    const allEntities = Array.from(this.entities.values());
    const entitiesToBroadcast = allEntities
      .filter((entity) => isEntityAllowedForSnapshot(entity))
      .map((entity) => ({
        ...entity,
        isPlayerControlled: entity.type === 'player' && entity.id === player.id,
        IS_PLAYER_CONTROLLED: entity.type === 'player' && entity.id === player.id,
      }));

    DiagnosticsHelper.logSnapshotAudit('full_sync_request', this.tick, allEntities, entitiesToBroadcast, player.id);

    this._sendTo(ws, {
      type: 'FULL_SYNC_DATA',
      schemaVersion: SNAPSHOT_SCHEMA_VERSION,
      deltaMode: SNAPSHOT_DELTA_MODE,
      localPlayerId: player.id,
      tick: this.tick,
      ack: player.lastProcessedInputSeq,
      lastProcessedInput: player.lastProcessedInputSeq,
      lastProcessedInputTick: player.lastProcessedInputTick,
      timestamp: Date.now(),
      entities: entitiesToBroadcast,
      round: this.roundState,
      events: [],
    });
  }

  startRound(): void {
    const now = Date.now();
    const roundDurationMs = this.room.roundDurationSec * 1000;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    if (this.roundStartTimer) {
      clearTimeout(this.roundStartTimer);
      this.roundStartTimer = null;
    }
    this.roundState = createScheduledRoundState(this.room, this.roundState.roundNumber, now, ROUND_START_DELAY_MS);

    let spawnIndex = 0;
    for (const player of this.players.values()) {
      const spawn = this._resolvePlayerSpawnPoint(spawnIndex++, player.id);
      resetPlayerRuntimeState(player, spawn);
      player.kills = 0;
      player.deaths = 0;
      this.abilityCooldowns.delete(player.id);
      this.activeSummons.delete(player.id);
      const weaponState = ensureWeaponState(this.weaponStates, player.id, player.equipment[0] ?? 'pistol');
      weaponState.isReloading = false;
      weaponState.reloadEndsAt = 0;
      weaponState.lastShotAt = 0;
      resetWeaponState(this.weaponStates, player.id, player.equipment[0] ?? 'pistol');
      this._syncPlayerEntity(player.id);
    }

    this._broadcastAll({ type: 'ROUND_START', round: this.roundState });
    this._broadcastScoreUpdate();

    if (this.isAureliaFrontierSession()) {
      this.serverAudioEngine?.swapMusic('ambient_aurelia_drone', 0.3);
    }

    this.roundStartTimer = setTimeout(() => {
      this.roundStartTimer = null;
      const startedAt = Date.now();
      this.roundState = activateRoundState(this.roundState, startedAt, roundDurationMs);
      this._broadcastAll({ type: 'ROUND_START', round: this.roundState });
      this._broadcastScoreUpdate();
    }, ROUND_START_DELAY_MS);
  }

  endRound(reason: 'timer' | 'kill_limit' | 'manual'): void {
    if (this.roundState.status === 'ended') return;
    // A persistent world has no round to end.
    //
    // Not a no-op for convenience — it is the difference between a frontier and a
    // lobby. Everything below this line destroys the mob profile, prunes AI memory and
    // restarts the round, so a persistent room that let `endRound` run would be wiped
    // the moment the last player disconnected, and the world would be gone. Refusing
    // here is also the backstop: the clock and the kill check both short-circuit on
    // `persistent`, so in practice nothing should reach this with that flag set, and
    // "should not" is not a reason to leave the teardown one refactor away from firing.
    if (this.roundState.persistent === true) return;
    if (this.roundStartTimer) {
      clearTimeout(this.roundStartTimer);
      this.roundStartTimer = null;
    }

    const winner = selectRoundWinner(this.players.values());
    this.roundState = completeRoundState(this.roundState, winner?.id ?? null, reason);

    // Phase 2: despawn the frontier mob on round end and drop its AI memory.
    // The actor runtime's own teardown happens in the tick driver on the
    // `ended` branch; this only reclaims the per-instance records, which the
    // runtime knows nothing about. Left in place they would grow by one entry
    // per mob death for the lifetime of the process.
    if (this.frontierMobRegistered) {
      this.actorRuntime.destroyProfile(FRONTIER_SERVER_MOB_PROFILE_ID);
      const liveActorIds = new Set(this.actorRuntime.listInstances(FRONTIER_SERVER_MOB_PROFILE_ID).map((actor) => actor.id));
      const pruned = pruneMobMemory(this.frontierMobMemory, liveActorIds);
      if (pruned > 0) {
        console.log('[GameSession] Pruned frontier mob memory on round end', { pruned });
      }
    }

    this._broadcastAll({
      type: 'ROUND_END',
      round: this.roundState,
      winner: winner ? buildPlayerScoreSummary(winner) : null,
    });
    this._broadcastScoreUpdate();

    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => this.restartRound(), 5000);
  }

  restartRound(): void {
    this.startRound();
  }

  applyDamage(
    targetId: string,
    amount: number,
    sourceId: string,
    damage?: { hitLocation?: HitLocation; physical?: PhysicalDamageSplit; damageType?: string },
  ): boolean {
    // Race immunity, resolved HERE at the one damage entry: automaton and
    // undead bodies take no poison (the construct/skeleton has no blood to
    // poison). Bleed has no damage channel in this engine (it is the
    // downed life-state, not a damage-over-time), so poison is the whole
    // honest surface of the trait today.
    if (damage?.damageType === 'poison') {
      const targetPlayer = this.players.get(targetId);
      const race = targetPlayer?.raceId ? RACE_PROFILES[targetPlayer.raceId] : undefined;
      if (race?.poisonBleedImmune) return false;
    }
    const sourcePlayer = this.players.get(sourceId);
    const scaledAmount = sourcePlayer
      ? Math.max(0, Math.round(amount * sourcePlayer.damageMultiplier * 100) / 100)
      : amount;
    // E4: taking damage aborts an in-progress mount summon cast. Damage still
    // lands — getting smacked while casting hurts — but the mount never
    // appears and the forced-dismount cooldown applies.
    const now = Date.now();
    const castMount = this.playerMountStates?.get(targetId);
    if (castMount?.status === 'casting') {
      this.playerMountStates.delete(targetId);
      this._broadcastAll({ type: 'MOUNT_DISMISSED', playerId: targetId });
      if (!this.playerMountCooldowns) this.playerMountCooldowns = new Map();
      this.playerMountCooldowns.set(`mount_forced_${targetId}`, now);
    }
    // Kill seam for callers that reward the lethal hit (tome kill XP): the
    // damage core credits kills through `awardKillXp`, so observe that
    // callback for THIS source instead of re-deriving death after the fact.
    let killedBySource = false;
    applyPlayerDamage({
      players: this.players,
      targetId,
      amount: scaledAmount,
      sourceId,
      hitLocation: damage?.hitLocation,
      physical: damage?.physical,
      killLimit: this.roundState.killLimit,
      persistent: this.roundState.persistent,
      downable: this._isDownableSession(),
      downedDurationMs: this._downedDurationMs(),
      onDamageAccounted: (player, applied) => {
        if (!this._isDungeonSession()) return;
        const stats = this._runStatsFor(player.id);
        stats.damageTaken += applied;
      },
      now: Date.now(),
      getRespawnDelayMs: () => this._getRespawnDelayMs(),
      syncPlayerEntity: (playerId) => this._syncPlayerEntity(playerId),
      broadcastAll: (message) => this._broadcastAll(message),
      broadcastScoreUpdate: () => this._broadcastScoreUpdate(),
      scheduleRespawn: (playerId) => this._scheduleRespawn(playerId),
      onKillLimitReached: () => this.endRound('kill_limit'),
      awardKillXp: (killerPlayerId, amount) => {
        if (killerPlayerId === sourceId) killedBySource = true;
        this._awardKillXp(killerPlayerId, amount);
      },
      sendDamageTaken: (player, payload) => {
        if (player.ws) {
          this._sendTo(player.ws, {
            type: 'DAMAGE_TAKEN',
            ...payload,
          });
        }
      },
    });

    // Hub offence: a player kill in the persistent frontier marks the
    // killer wanted (constables see it on nametags; it decays in the RP
    // tick). Arena/dungeon kills are the game there, not offences.
    if (killedBySource && sourcePlayer && sourceId !== targetId && this.isAureliaFrontierSession()) {
      sourcePlayer.wantedLevel = Math.min(3, (sourcePlayer.wantedLevel ?? 0) + 1);
      sourcePlayer.lastOffenseAtMs = Date.now();
      this._syncPlayerEntity(sourceId);
    }

    // A reviver who just went down mid-channel can no longer revive anyone.
    const sourceAfter = this.players.get(sourceId);
    if (sourceAfter && sourceAfter.lifeState === 'DOWNED') {
      this._cancelReviveChannel(sourceId);
    }
    return killedBySource;
  }

  /** Dungeon instance maps, derived once from the portal registry. */
  private static readonly DUNGEON_INSTANCE_MAP_IDS: ReadonlySet<string> = new Set(
    [SUNWELL_DUNGEON_PORTAL, ...LANDMARK_DUNGEON_PORTALS]
      .filter((portal) => portal.targetKind !== 'persistent_overworld' && portal.topology !== 'return_to_persistent_overworld')
      .map((portal) => portal.dungeonId),
  );

  /**
   * Whether fatal damage downs instead of killing in this session:
   * persistent worlds (hub/frontier) and dungeon instances. Arena rounds
   * keep the classic instant-respawn death.
   */
  private _isDownableSession(): boolean {
    // Persistent worlds, dungeon instances, and any session on the frontier
    // map itself — the solo frontier room is neither persistent nor a
    // dungeon instance, and leaving it classic-death meant solo players got
    // the director's local fade/respawn instead of downed+revive semantics
    // (and could keep walking through the fade on prediction alone).
    return this.room.persistent === true
      || GameSession.DUNGEON_INSTANCE_MAP_IDS.has(this.room.selectedMap)
      || isAureliaFrontierMap(this.room.selectedMap);
  }

  private _isDungeonSession(): boolean {
    return this._isDownableSession() && this.room.persistent !== true;
  }

  private _downedDurationMs(): number {
    // Dungeon instances bleed out faster; every other downable session
    // (persistent hub/frontier AND the non-persistent solo frontier room)
    // uses the hub window. Keying this on `persistent` alone gave solo
    // frontier the dungeon's 120 s — the map is the discriminator.
    return GameSession.DUNGEON_INSTANCE_MAP_IDS.has(this.room.selectedMap)
      ? DOWNED_DURATION_DUNGEON_MS
      : DOWNED_DURATION_HUB_MS;
  }

  getDungeonRunModifier(): DungeonRunModifier {
    return this.dungeonRunModifier;
  }

  /**
   * Stamp the run identity onto a dungeon session at entry: modifier from
   * (riskMode, seed), plus the seeded subset of tagged spawn candidates
   * computed from the dungeon pack (recorded for the pack spawner; the
   * selection itself is pure — see contracts `selectSeededSpawnSubset`).
   */
  setDungeonRunInfo(riskMode: boolean, runSeed: number): void {
    this.dungeonRunSeed = runSeed >>> 0;
    this.dungeonRunModifier = dungeonRunModifierFor(riskMode, this.dungeonRunSeed);
    if (this._isDungeonSession() && this.runStartedAtMs === null) {
      this.runStartedAtMs = Date.now();
    }
    const pack = getDungeonPack(this.room.selectedMap);
    if (pack) {
      const taggedIndices = pack.mobSpawns
        .map((spawn, index) => (spawn.tags && spawn.tags.length > 0 ? index : -1))
        .filter((index) => index >= 0);
      const subset = selectSeededSpawnSubset(taggedIndices.length, this.dungeonRunSeed, 0.5)
        .map((local) => taggedIndices[local]!);
      this.dungeonSelectedSpawns = subset;
      this._armDungeonPackSpawns(pack, new Set(subset));
    }
  }

  /**
   * Spawn the pack's authored mobs into this dungeon session, applying the
   * seeded subset to tagged candidates (untagged spawns always activate,
   * the boss always activates). Idempotent per session: the run stamp is
   * set once at entry, and re-entry into a reused instance keeps its
   * existing population rather than doubling it.
   */
  private _armDungeonPackSpawns(
    pack: NonNullable<ReturnType<typeof getDungeonPack>>,
    selected: ReadonlySet<number>,
  ): void {
    if (this.frontierPackRuntime.getMobCount() > 0) return;
    const band = pack.tier <= 2 ? 'low' : pack.tier <= 4 ? 'mid' : 'high';
    pack.mobSpawns.forEach((spawn, index) => {
      if (spawn.tags && spawn.tags.length > 0 && !selected.has(index)) return;
      const archetype = getPackArchetypeForVariantBand(spawn.variantId, band);
      if (archetype) {
        this.frontierPackRuntime.spawnAuthoredMob(archetype.id, spawn.position, pack.id, pack.tier);
      }
    });
    if (pack.bossSpawn) {
      const bossArchetype = getPackArchetypeForVariantBand(pack.bossSpawn.variantId, band);
      if (bossArchetype) {
        this.frontierPackRuntime.spawnAuthoredMob(bossArchetype.id, pack.bossSpawn.position, pack.id, pack.tier, true);
      }
    }
    this.packSnapshotNeedsFull = true;
  }

  /**
   * Dungeon clear: rank the run, pay the gold bonus, persist the record,
   * and broadcast the scoreboard every party member's client renders.
   * Fires exactly once per run (guarded by `runCleared`).
   */
  private _completeDungeonRun(now: number): void {
    if (this.runCleared || this.runStartedAtMs === null) return;
    this.runCleared = true;

    const dungeonId = this.room.selectedMap;
    const clearTimeMs = Math.max(0, now - this.runStartedAtMs);
    const rank = rankForClearTime(clearTimeMs, dungeonId);
    const rankMultiplier = rank === 'S' ? 3 : rank === 'A' ? 2 : rank === 'B' ? 1.5 : 1;
    const goldBonus = Math.round(
      250 * rankMultiplier * (this.dungeonRunModifier !== 'NORMAL' ? RISK_MODE_GOLD_MULTIPLIER : 1),
    );

    const players = [...this.players.values()].map((player) => {
      const stats = this.runStats.get(player.id) ?? { kills: 0, damageDealt: 0, damageTaken: 0 };
      return {
        playerId: player.id,
        name: player.name,
        kills: stats.kills,
        damageDealt: Math.round(stats.damageDealt),
        damageTaken: Math.round(stats.damageTaken),
        revives: player.revivesCount ?? 0,
        deaths: player.deaths,
        mvp: false,
        score: stats.kills * 1000 + stats.damageDealt + (player.revivesCount ?? 0) * 5000,
      };
    });
    players.sort((a, b) => b.score - a.score);
    if (players[0]) players[0].mvp = true;

    // Gold bonus to every party member (server inventory is the truth).
    if (goldBonus > 0) {
      for (const player of this.players.values()) {
        const inventoryId = this.inventoryIdFor(player.id);
        inventoryManager.giveItem(inventoryId, GOLD_ITEM_ID, goldBonus);
        this._sendTo(player.ws as WebSocket, {
          type: 'INVENTORY_SYNC',
          inventory: inventoryManager.getOrCreate(inventoryId),
        });
      }
    }

    const record: LeaderboardEntry = {
      dungeonId,
      clearTimeMs,
      rank,
      partySize: this.players.size,
      modifier: this.dungeonRunModifier,
      completedAtMs: now,
    };
    const persisted = this.hooks?.onDungeonRunCleared?.(record) ?? { isServerRecord: false, previousBestMs: null };

    this._broadcastAll({
      type: 'DUNGEON_RUN_SUMMARY',
      dungeonId,
      modifier: this.dungeonRunModifier,
      clearTimeMs,
      rank,
      isServerRecord: persisted.isServerRecord,
      previousBestMs: persisted.previousBestMs,
      goldBonus,
      players: players.map(({ score: _score, ...rest }) => rest),
    });
  }

  /**
   * Dash-triggered perks (dash boots / frost nova), detected server-side
   * from per-tick displacement: a dash burst reads as sustained speed far
   * above the walk-stat envelope. One trigger per 800 ms per player;
   * positions are tracked every tick regardless, so revives/teleports do
   * not read as dashes (prev is always last tick's truth).
   */
  private _processPerkMovementTriggers(now: number): void {
    const stepSeconds = 1 / Math.max(1, this.tickRate);
    for (const player of this.players.values()) {
      const prev = this.perkPrevPositions.get(player.id);
      const cur = player.position;
      this.perkPrevPositions.set(player.id, { x: cur.x, z: cur.z });
      if (!prev || player.dead) continue;
      const speed = Math.hypot(cur.x - prev.x, cur.z - prev.z) / stepSeconds;
      const threshold = Math.max(12, (player.moveSpeed ?? 6) * 1.7);
      if (speed <= threshold) continue;
      if (now < (this.perkDashReadyAt.get(player.id) ?? 0)) continue;
      this.perkDashReadyAt.set(player.id, now + 800);

      if (this._hasPerk(player.id, 'dash_boots')) {
        player.invulnerableUntilMs = Math.max(player.invulnerableUntilMs ?? 0, now + DASH_GRACE_MS);
        this._broadcastPerk('dash_boots', player.id, [player.id], cur);
      }
      if (this._hasPerk(player.id, 'frost_nova')) {
        const chilled = this.frontierPackRuntime.chillMobsNear(
          cur.x, cur.z, FROST_NOVA_RADIUS_M, FROST_SLOW_DURATION_MS, now,
        );
        if (chilled > 0) {
          this._broadcastPerk('frost_nova', player.id, [], cur);
        }
      }
    }
  }

  /**
   * Server-authoritative vendor purchase (G4-T1): validates the entry
   * against the shared vendor definitions, debits gold through the same
   * ports the quest economy uses, and grants the item (or skill) into the
   * player's server inventory. Returns the outcome for the VENDOR_RESULT
   * reply; the client never debits itself when connected.
   */
  buyVendorItem(
    playerId: string,
    vendorId: string,
    entryId: string,
  ): { ok: boolean; reason: string | null; remainingGold: number } {
    const player = this.players.get(playerId);
    const refuse = (reason: string) => ({
      ok: false,
      reason,
      remainingGold: player ? getGoldBalance(playerId, this.goldPorts).total : 0,
    });
    if (!player || player.dead) return refuse('Player unavailable.');
    const vendor = AURELIA_VENDORS.find((v) => v.id === vendorId);
    const entry = vendor?.inventory.find((e) => e.id === entryId);
    if (!vendor || !entry) return refuse('Unknown vendor item.');

    // Human merchant bonus (race trait): vendor prices discounted by the
    // race profile's fraction. There is no sell-to-vendor path in this
    // engine, so the bonus lives on the buy side where prices exist.
    const merchantBonus = RACE_PROFILES[sanitizeRaceId(player.raceId)].merchantBonusFraction;
    const price = Math.max(1, Math.ceil(entry.price * (1 - merchantBonus)));

    if (entry.kind === 'skill') {
      // Skills live on the CHARACTER RECORD (the persisted truth spendSkillPoint
      // also writes). Grantability is checked BEFORE any debit: unknown/no
      // character or already-learned refuses with the purse untouched.
      const skillId = entry.itemId.startsWith('skill:') ? entry.itemId.slice('skill:'.length) : entry.itemId;
      const character = characterStore.findSessionCharacter(accountIdOfSessionPlayerId(playerId));
      if (!character) return refuse('No character to teach.');
      if ((character.skills[skillId] ?? 0) > 0) return refuse('Skill already learned.');

      if (!spendGold(playerId, price, this.goldPorts).ok) {
        return refuse('Not enough gold.');
      }
      characterStore.put({
        ...character,
        skills: { ...character.skills, [skillId]: 1 },
        updatedAt: Date.now(),
      });
      this._syncPlayerEntity(playerId);
      return { ok: true, reason: null, remainingGold: getGoldBalance(playerId, this.goldPorts).total };
    }

    if (!spendGold(playerId, price, this.goldPorts).ok) {
      return refuse('Not enough gold.');
    }

    const inventoryId = this.inventoryIdFor(playerId);
    {
      const granted = inventoryManager.giveItem(inventoryId, entry.itemId, 1);
      if (!granted.ok) {
        // Debit happened; grant failed — refund so a failed grant never
        // eats gold. (giveItem failure modes are inventory-unavailable.)
        inventoryManager.giveItem(inventoryId, GOLD_ITEM_ID, price);
        return refuse('Could not carry that item.');
      }
      this._sendTo(player.ws as WebSocket, {
        type: 'INVENTORY_SYNC',
        inventory: inventoryManager.getOrCreate(inventoryId),
      });
    }
    return { ok: true, reason: null, remainingGold: getGoldBalance(playerId, this.goldPorts).total };
  }

  private _broadcastLifeEvent(player: PlayerState): void {
    this._broadcastAll({
      type: 'PLAYER_LIFE_EVENT',
      playerId: player.id,
      lifeState: player.lifeState ?? 'ALIVE',
      downedUntilMs: player.downedUntilMs ?? null,
      reviveProgress: player.reviveProgress ?? 0,
      revivedByPlayerId: player.revivedByPlayerId ?? null,
      invulnerableUntilMs: player.invulnerableUntilMs ?? null,
    });
  }

  private _cancelReviveChannel(reviverId: string): void {
    const channel = this.reviveChannels.get(reviverId);
    if (!channel) return;
    this.reviveChannels.delete(reviverId);
    const target = this.players.get(channel.targetId);
    if (target && target.lifeState === 'DOWNED') {
      target.reviveProgress = 0;
      if (target.revivedByPlayerId === reviverId) target.revivedByPlayerId = null;
      this._syncPlayerEntity(target.id);
    }
  }

  private _cancelRevivesTargeting(targetId: string): void {
    for (const [reviverId, channel] of [...this.reviveChannels]) {
      if (channel.targetId === targetId) this._cancelReviveChannel(reviverId);
    }
  }

  /**
   * Begin reviving a downed teammate. Returns a refusal reason or null on
   * success — the transport layer turns refusals into an ERROR frame, it
   * does not improvise its own validation.
   */
  startRevive(reviverId: string, targetId: string): string | null {
    const reviver = this.players.get(reviverId);
    const target = this.players.get(targetId);
    if (!reviver || !target) return 'Player not found.';
    if (reviver.dead || reviver.lifeState === 'DOWNED' || reviver.lifeState === 'RESPAWNING') {
      return 'You cannot revive while downed.';
    }
    if (target.lifeState !== 'DOWNED') return 'Target is not downed.';
    if (reviverId === targetId) return 'You cannot revive yourself.';
    if (this.reviveChannels.has(reviverId)) return 'Already reviving someone.';
    for (const channel of this.reviveChannels.values()) {
      if (channel.targetId === targetId) return 'Target is already being revived.';
    }
    const dx = reviver.position.x - target.position.x;
    const dy = reviver.position.y - target.position.y;
    const dz = reviver.position.z - target.position.z;
    if (Math.hypot(dx, dy, dz) > REVIVE_RANGE_M) return 'Target is out of revive range.';

    this.reviveChannels.set(reviverId, { targetId, progress: 0 });
    target.reviveProgress = 0;
    // Name the reviver from the first tick: the HUD's "X is reviving you"
    // line reads revivedByPlayerId, and a channel in flight is exactly
    // when that line is on screen. Cleared again on cancel.
    target.revivedByPlayerId = reviverId;
    this._syncPlayerEntity(target.id);
    this._broadcastLifeEvent(target);
    return null;
  }

  /** Abandon the caller's revive channel, if any. */
  cancelRevive(reviverId: string): void {
    this._cancelReviveChannel(reviverId);
  }

  /** A downed player chooses to respawn now instead of bleeding out. */
  giveUpRespawn(playerId: string): void {
    const player = this.players.get(playerId);
    if (!player || player.lifeState !== 'DOWNED') return;
    this._bleedOut(player, Date.now());
  }

  private _completeRevive(reviver: PlayerState, target: PlayerState, now: number): void {
    this.reviveChannels.delete(reviver.id);
    target.lifeState = 'ALIVE';
    target.dead = false;
    target.health = Math.max(1, Math.ceil(target.maxHealth * POST_REVIVE_HP_FRACTION));
    target.downedUntilMs = null;
    target.reviveProgress = 0;
    target.revivedByPlayerId = reviver.id;
    target.invulnerableUntilMs = now + POST_REVIVE_GRACE_MS;
    target.velocity = { x: 0, y: 0, z: 0 };
    reviver.revivesCount = (reviver.revivesCount ?? 0) + 1;
    this._syncPlayerEntity(target.id);
    this._syncPlayerEntity(reviver.id);
    this._broadcastLifeEvent(target);
  }

  /**
   * Bleedout expiry / give-up resolution: the down becomes a death.
   * Counts as a death (unlike the down itself), cancels any channel on
   * this player, and respawns through the normal path (nearest sanctuary
   * anchor on Aurelia maps, session spawn points elsewhere), then stamps
   * the post-respawn grace window.
   */
  private _bleedOut(player: PlayerState, now: number): void {
    this._cancelRevivesTargeting(player.id);
    player.deaths += 1;
    player.lifeState = 'RESPAWNING';
    player.downedUntilMs = null;
    player.reviveProgress = 0;
    this._broadcastLifeEvent(player);

    // Dungeon party wipe: nobody left standing in the instance can act —
    // everyone exits together to their return anchors (the composition
    // root owns the cross-session transfer; this session only detects the
    // wipe and hands over its roster). If the hook declines (no capacity),
    // fall through to the in-instance respawn below rather than stranding
    // the party in RESPAWNING.
    if (this._isDungeonSession()
      && [...this.players.values()].every((p) => p.dead || p.lifeState === 'DOWNED' || p.lifeState === 'RESPAWNING')
      && this.hooks?.onDungeonPartyWipe
      && this.hooks.onDungeonPartyWipe([...this.players.keys()])) {
      return;
    }

    this._respawnPlayer(player.id);

    player.lifeState = 'ALIVE';
    player.invulnerableUntilMs = now + POST_REVIVE_GRACE_MS;
    this._syncPlayerEntity(player.id);
    this._broadcastLifeEvent(player);
  }

  /** Per-tick downed maintenance: bleedout deadlines + revive channels. */
  private _processDownedRevives(now: number, stepMs: number): void {
    for (const player of [...this.players.values()]) {
      if (player.lifeState === 'DOWNED' && player.downedUntilMs !== null && player.downedUntilMs !== undefined
        && now >= player.downedUntilMs) {
        this._bleedOut(player, now);
      }
    }

    for (const [reviverId, channel] of [...this.reviveChannels]) {
      const reviver = this.players.get(reviverId);
      const target = this.players.get(channel.targetId);
      if (!reviver || !target || reviver.dead || target.lifeState !== 'DOWNED') {
        this._cancelReviveChannel(reviverId);
        continue;
      }
      const dx = reviver.position.x - target.position.x;
      const dy = reviver.position.y - target.position.y;
      const dz = reviver.position.z - target.position.z;
      if (Math.hypot(dx, dy, dz) > REVIVE_CANCEL_RANGE_M) {
        this._cancelReviveChannel(reviverId);
        continue;
      }
      channel.progress = Math.min(1, channel.progress + stepMs / REVIVE_DURATION_MS);
      target.reviveProgress = channel.progress;
      this._syncPlayerEntity(target.id);
      if (channel.progress >= 1) {
        this._completeRevive(reviver, target, now);
      }
    }
  }

  private _gameTick(): void {
    const envSync = this.timeOfDaySystem.tick(this.tick);
    if (envSync) {
      this._broadcastAll(this.timeOfDaySystem.createSyncMessage());
    }

    this.tick += 1;
    const now = Date.now();
    const step = 1 / this.tickRate;

    // THE PER-TICK TICK_SYNC BROADCAST IS GONE.
    //
    // It used to go out EVERY TICK, to every client, carrying the server's
    // tick rate — a number that is CONSTANT for the life of the session. The
    // rate now travels ONCE, in the handshake's `simulation` block (see
    // `getProtocolHandshake` and `withSimulationProfile`), and the client
    // reads it from there.
    //
    // Why the whole message went rather than just the field: the only
    // consumer of the `tick_sync` event on the client read ONE field of it —
    // `data.tickRate` — and used it to calibrate interpolation. The tick and
    // the timestamp had no consumer at all, and the snapshot already carries
    // the server tick. So the broadcast was a per-tick cost for a constant,
    // and the constant is now stated once.
    //
    // THIS IS THE 60 Hz SAVING. A tick rate of 20 Hz is 3x cheaper, and it is
    // now a CONFIGURATION change (`SERVER_TICK_RATE_HZ`) rather than a code
    // change, because nothing in the engine hard-codes 60 any more.

    if (this.roundState.status === 'active') {
      const activeRound = advanceActiveRoundClock(this.roundState, now);
      this.roundState = activeRound.roundState;
      if (activeRound.timedOut) {
        this.endRound('timer');
      }
    }

    for (const playerId of updateWeaponRuntime(this.weaponStates, now)) {
      this._syncPlayerEntity(playerId);
    }
    this._updatePlayerStatusMovementModifiers(now);
    this._processPerkMovementTriggers(now);
    this._processDownedRevives(now, 1000 / Math.max(1, this.tickRate));
    this._processRespawns();
    if (this.roundState.status === 'active') {
      // Shield pool refill. Runs BEFORE movement so a player who is hit this
      // tick and has already waited out the delay gets its pool topped up in
      // the same tick; `applyPlayerDamage` sets `lastDamageAt` afterwards and
      // the next tick's guard reads the fresh value.
      regenPlayerShields({
        players: this.players.values(),
        now,
        step,
        syncPlayerEntity: (playerId: string) => this._syncPlayerEntity(playerId),
      });
      this._processRpTick(now, step);
      this._processRaidSoak(now);
      this._updateBots(now);
      applyActivePlayerMovement({
        players: this.players.values(),
        step,
        now,
        tick: this.tick,
        config: {
          playerMoveSpeed: PLAYER_MOVE_SPEED,
          playerMoveAcceleration: PLAYER_MOVE_ACCELERATION,
          playerJumpImpulse: PLAYER_JUMP_IMPULSE,
          playerGravity: PLAYER_GRAVITY,
          playerJumpBufferSeconds: PLAYER_JUMP_BUFFER_SECONDS,
          playerCoyoteTimeSeconds: PLAYER_COYOTE_TIME_SECONDS,
          playerAirControlFactor: PLAYER_AIR_CONTROL_FACTOR,
          playerCollisionRadius: PLAYER_COLLISION_RADIUS,
          playerCrouchHalfHeight: PLAYER_CROUCH_HALF_HEIGHT,
          // The collision capsule, not the camera. Passing `PLAYER_EYE_HEIGHT`
          // here is what pinned every player on the arena maps: see
          // `MovementRuntimeConfig.playerStandingHalfHeight`.
          playerStandingHalfHeight: PLAYER_STANDING_HALF_HEIGHT,
          maxCorrectionDistance: PLAYER_MAX_CORRECTION_DISTANCE,
        },
        resolveMovement: (playerId: string, position: Vec3, desiredMovement: Vec3, radius: number, playerHalfHeight: number) => CollisionHelpers.resolveMovement(playerId, position, desiredMovement, radius, this.collisionAuthority, playerHalfHeight),
        // The terrain floor, per tick. `player.groundHeight` was written only
        // at spawn/respawn, so the server held every player on a flat plane at
        // spawn height while the client's prediction followed the real
        // landscape — authoritative Y then dragged avatars off the hills they
        // stood on (sunk into slopes, floating over dips). Convention matches
        // the spawn point: surface + standing capsule half-height (centre).
        // Arena maps get `undefined` and keep the spawn-constant slab floor.
        sampleGroundHeight: this.isAureliaFrontierSession()
          ? (position: Vec3): number | null => {
              const surface = getAureliaWalkableSurfaceHeightAt(position.x, position.z);
              return Number.isFinite(surface) ? surface + PLAYER_STANDING_HALF_HEIGHT : null;
            }
          : undefined,
        refreshPlayerStatusMovementModifier: (nextPlayer: PlayerState, nextNow: number) => {
          refreshPlayerStatusMovementModifier(nextPlayer, nextNow);
        },
        syncPlayerEntity: (playerId: string) => this._syncPlayerEntity(playerId),
      });

      // Phase 2: the actor runtime is now actually driven. Before this it was
      // constructed, hosted and broadcast-capable, but `updateActorRuntimeForRound`
      // was never called from anywhere in production — only from its unit test.
      // That is why the frontier mobs were, and had to remain, client-side: no
      // server tick was ever advancing an actor.
      //
      // `resolveActorPopulationRequests` is deliberately the only source of
      // profile demand. When it returns an empty list — every mode that is not
      // Aurelia — nothing spawns, so this cannot change existing behaviour.
      updateActorRuntimeForPopulations(
        this.actorRuntime,
        this.roundState.status,
        this.resolveActorPopulationRequests(),
        step,
      );

      // Phase 3: the pack. Separate from the actor runtime above on purpose —
      // the actor runtime drives a handful of individually-spawned actors, this
      // drives a whole population. They will merge when the pack's needs turn
      // out to be a superset; splitting them now keeps each testable alone.
      if (this.isAureliaFrontierSession()) {
        // The hub shares the frontier map, so the map predicate alone would
        // arm the frontier's pack spawner on top of the player at the hub
        // spawn. `social` is the room's own statement that this is a lobby
        // world: keep quests and audio, drop the mobs.
        if (!this.room.social) {
          this._armFrontierPackZones();
          this.frontierPackRuntime.tick(step);
          this.frontierPackRuntime.syncSoaFromMobs();
          this._broadcastPackSnapshot(now);
          this._tickCaravans(now);
        }
        this.serverAudioEngine?.tick(step);

        // Quest dailies roll over on a wall-clock day boundary, which is not a
        // simulation event and must NOT be advanced by `step` — accumulating it
        // by frame time would make the reset drift with tick length and with how
        // long the tick was blocked. So it reads the clock and compares, and does
        // one cheap check per PLAYER rather than per quest.
        this.questRuntime.update();
      }
    } else if (this._isDungeonSession()) {
      // Dungeon instances run the SAME pack runtime, fed by authored spawns
      // (armed in setDungeonRunInfo) instead of zones. No zones are armed,
      // so reconcile spawns nothing; authored mobs tick/decide/integrate and
      // broadcast through the same snapshot router the hub uses.
      this.frontierPackRuntime.tick(step);
      this.frontierPackRuntime.syncSoaFromMobs();
      this._broadcastPackSnapshot(now);
    }
    this.purgeDisallowedReplicatedObjects('tick');
    // Phase 7: world map — proximity-based region discovery per tick.
    for (const player of this.players.values()) {
      this.discoverNearbyWorldRegions(player.id, player.position.x, player.position.z);
    }
    this._captureHistoryFrame(now);
    this._broadcastWorldDelta();
  }

  /**
   * Which actor profiles this session wants alive, and how many of each.
   *
   * Returns an EMPTY list for every mode that is not Aurelia, and that is the
   * entire safety mechanism for this call site: no request means no spawn, so
   * the existing PvP/horde/scripted rounds behave exactly as they did before
   * the actor runtime was ever ticked.
   *
   * The count is a *target*, re-evaluated every tick rather than pushed once.
   * A profile whose target drops to zero therefore despawns continuously rather
   * than needing someone to remember a teardown call — which is what stops
   * mobs from being left walking and tick-consuming after the players leave.
   *
   * Phase 3 replaces the body of this method with the real frontier pack
   * policy. Until then it returns nothing, so no server-authoritative mob
   * exists yet. That is intentional: the sprint plan requires ONE working
   * server mob before the pack runtime is ported, and this method is the seam
   * where that first mob goes.
   */
  /**
   * Is this session an Aurelia Frontier round?
   *
   * The single gate for every Phase 2-4 behaviour. Gating on the map rather
   * than the mode is a limitation, not a preference: the server only knows the
   * map, and a wrong guess would put server mobs and loot into a PvP round.
   * When the server learns the game mode authoritatively this becomes an exact
   * check, and it should be tightened then.
   */
  private isAureliaFrontierSession(): boolean {
    // Phase 3: the shared predicate, not an inline `includes('aurelia')`. The
    // behaviour is identical — `isAureliaFrontierMap` IS substring matching, and
    // says so — but the single definition is what the client, the lobby and the
    // collision layout all use, so the frontier cannot be recognised by one
    // layer and missed by another.
    return isAureliaFrontierMap(this.room.selectedMap);
  }

  /**
   * Declare the pack zones for this world.
   *
   * Derived from the AUTHORED zone table, not from live players. The table now
   * lives in `@shared/contracts` (it used to sit in the client, which is why
   * this method used to hard-code `tier: 1` and ring each player with a 40 m
   * circle). Both of those were placeholders standing in for data the server
   * simply could not read, and a placeholder for "how hard is this district" is
   * not conservative — it is a second, wrong answer.
   *
   * WHY NOT ONE ZONE PER PLAYER ANYMORE
   * ----------------------------------
   * Ringing each player created a distinct zone per player, which reintroduces
   * exactly the per-player phasing the design forbids: with two players 200 m
   * apart there were two zones, two populations, and each client saw only the
   * half it stood in. The shared-zone rule means a zone belongs to a place, and
   * a player who walks in joins the population that is already there.
   *
   * WHY THE REAL `populationCap` AND NOT A CONSTANT
   * ----------------------------------------------
   * The authored caps run 4-14 and they encode the intended density of each
   * district. A constant either floods a meadow or empties a fort, and the
   * number to raise for the bandwidth question is now per zone and authored,
   * not one global dial.
   */
  private _armFrontierPackZones(): void {
    if (this.frontierPackZonesArmed) return;
    this.frontierPackZonesArmed = true;

    const zones: PackZone[] = AURELIA_SPAWN_ZONES.map((zone) => ({
      id: zone.id,
      center: { x: zone.x, y: 0, z: zone.z },
      // `y: 0` is NOT a mob height and nothing downstream should read it as
      // one: mob Y comes from the `getWalkableSurfaceHeightAt` port (the
      // walkable surface under the mob), not from here. x/z only, for now.
      radius: zone.radius,
      populationTarget: zone.populationCap,
      // The real level band, not a guess. `FrontierPackRuntime.pickArchetype`
      // branches on this, so a level-12 district now actually gets the harder
      // archetypes instead of the level-1 grunt the hard-coded value produced.
      tier: zone.level,
      // These two were dropped here, which is why mobs ignored the authored
      // spawn points entirely: `findSpawnPosition` sampled the whole
      // 64-160 m disc, so a meadow with populationCap 4 could put all four
      // mobs 60 m off in a direction the player was not facing. The authored
      // density was never expressed.
      spawnerCount: zone.spawnerCount,
      spawnRadius: zone.spawnRadius,
      // The variant roster, forwarded so `rollArchetype` can finally see it.
      // Pass-through, not a pick: `AureliaZoneEnemy` carries `enemyType` and
      // `packRole` too, and the runtime's member type is the two fields it
      // actually consumes — structural typing does the narrowing, so nobody
      // can mistake "forwarded" for "the server now runs shaman AI".
      roster: zone.roster,
    }));

    this.frontierPackRuntime.setZones(zones);
    // A changed zone set is the one thing a delta snapshot cannot express:
    // mobs that used to be in the list are simply absent, and absence is not a
    // field. Without forcing a full send, every client would keep rendering the
    // previous zone's population as ghosts.
    this.packSnapshotNeedsFull = true;
  }

  /**
   * Send a mob snapshot if the cadence allows it.
   *
   * Called from the 60 Hz tick; the sender decides. The split is deliberate —
   * the tick should not have to know the snapshot rate, and the sender should
   * not have to know the tick rate.
   */
  private _broadcastPackSnapshot(now: number): void {
    const mobs = this.frontierPackRuntime.listMobs();
    const healthByIndex = new Map<number, number>();
    for (const mob of mobs) healthByIndex.set(mob.index, mob.health);

    const forceFull = this.packSnapshotNeedsFull;
    this.packSnapshotNeedsFull = false;

    if (this.packAoiEnabled) {
      this._broadcastPackSnapshotPerPlayer(now, mobs, healthByIndex, forceFull);
      return;
    }

    const payload = this.packSnapshotSender.maybeBuild({
      tick: this.tick,
      timestamp: now,
      mobs,
      healthByIndex,
      // The sender owns the delta baseline; this argument is only here to satisfy
      // the shape. Passing a real map here would let the two disagree about
      // which frame is "previous", and the symptom would be a spurious dirty
      // flag on every send.
      previousHealthByIndex: new Map(),
      forceFull,
    });

    // The zone change is deliberately NOT consumed on a skipped frame — that is
    // the one event a delta cannot express, and losing it to a cadence skip
    // would leave every client rendering the previous zone's population as
    // ghosts. See the note on `packSnapshotNeedsFull`.
    if (!payload) {
      this.packSnapshotNeedsFull = forceFull;
      return;
    }

    this._broadcastAll({ type: 'FRONTIER_PACK_SNAPSHOT', snapshot: payload });
  }

  /**
   * Point 7: one filtered payload per player instead of one payload for all.
   *
   * The recipient list is rebuilt per call rather than cached, because a
   * player's position is the filter input and a cached one would filter on where
   * they were. The router owns the per-player baselines and prunes anyone who
   * stops being routed, so a disconnect needs no bookkeeping here.
   *
   * The filter is a 2-D XZ sphere while the entity path's is a 3-D one, and the
   * reason is arithmetic, not cameras. Pack mob Y is the walkable surface under
   * the mob (seated at spawn, re-seated every tick), so the only Y term a 3-D
   * test would add is the ELEVATION DIFFERENCE between mob and player — a mob
   * in a valley and a player on a plateau would silently lose part of their XZ
   * radius for no gameplay reason. 2-D keeps relevance horizontal.
   *
   * The margin that actually matters is the aggro envelope, not the camera:
   * `detectionRange` is 16-28 m with a 1.2x stickiness multiplier, so any mob
   * holding a target is inside ~34 m and no mob can be relevant-but-unseen.
   */
  private _broadcastPackSnapshotPerPlayer(
    now: number,
    mobs: readonly FrontierPackMob[],
    healthByIndex: ReadonlyMap<number, number>,
    forceFull: boolean,
  ): void {
    const recipients = this.packRecipients;
    recipients.length = 0;
    for (const player of this.players.values()) {
      if (player.ws?.readyState !== WebSocket.OPEN) continue;
      recipients.push({ id: player.id, x: player.position.x, z: player.position.z });
    }

    const deliveries = this.packAoiRouter.route({
      tick: this.tick,
      timestamp: now,
      mobs,
      healthByIndex,
      recipients,
      forceFull,
    });
    if (deliveries.length === 0) return;

    for (const delivery of deliveries) {
      const player = this.players.get(delivery.playerId);
      if (!player?.ws) continue;
      this._sendTo(player.ws, { type: 'FRONTIER_PACK_SNAPSHOT', snapshot: delivery.snapshot });
    }
  }

  /**
   * A recycled slot no longer forces a full snapshot. This is the reasoning, kept
   * here because the force was deliberate once and removing it looks like a
   * regression otherwise.
   *
   * It used to claim: "a mob in a recycled slot would be sent as a delta, and the
   * client would merge it into the dead mob's visual instead of replacing it."
   * That is false, at three independent layers:
   *
   *   - `buildPackSnapshot` (`FrontierPackSnapshot.ts:94-97`) treats a baseline
   *     whose generation disagrees as no baseline at all, so the new mob's HP is
   *     always present in the record. The delta carries `g` and `h`.
   *   - `PackSnapshotInterpolator.project` (`:198`) refuses to carry the previous
   *     occupant's health across a generation change, and `lerpPair` (`:232`)
   *     refuses to interpolate across one — it treats the record as a mob with no
   *     previous position rather than lerping a corpse to its replacement's spawn.
   *   - `FrontierPackPresenter.ensureVisual` (`:407-412`) resets scale, archetype,
   *     health and generation on a generation change, reusing the mesh for a
   *     different mob.
   *
   * So the delta was always sufficient. What the force actually cost is the real
   * problem: slot churn is routine (a mob lured past its zone radius is reclaimed
   * and respawned), so this fired on most ticks where any mob anywhere was
   * recycled, and under per-recipient AoI it also bypassed the cadence, which
   * would have degraded a filtered 20 Hz stream into a 60 Hz full stream.
   *
   * What genuinely needs a full is a ZONE change, and that force is still here —
   * see `packSnapshotNeedsFull`. Absence is not a field; only `full` reconciles
   * membership.
   */

  /**
   * Damage a pack mob, place whatever it dropped, and report the death.
   *
   * The bridge between the pack's pure damage resolution and the world's
   * replication: the pack decides *what* dropped and *whether anything died*,
   * this places it and tells everyone. Kept as its own method because the pack
   * has no business knowing that world objects exist.
   *
   * The death is now OBSERVABLE, and that is the point of the narrowing below.
   * This method used to iterate a drop array, which was `[]` for a mob that
   * survived and equally `[]` for a mob that died and dropped nothing — so
   * "did anything just die" had no answer here at all, and a kill counter built
   * on this path would have counted only the kills that happened to be generous.
   * Every loot table in `FrontierLootTable` has a `nothingChance`, and
   * `loot_elite` rolls three times, so a dry death is the common case rather
   * than the edge one.
   */
  private _runStatsFor(playerId: string): { kills: number; damageDealt: number; damageTaken: number } {
    let stats = this.runStats.get(playerId);
    if (!stats) {
      stats = { kills: 0, damageDealt: 0, damageTaken: 0 };
      this.runStats.set(playerId, stats);
    }
    return stats;
  }

  /** Owned-perk check: the perk item in the player's server inventory is the switch. */
  private _hasPerk(playerId: string, perkId: PerkId): boolean {
    const inventory = inventoryManager.get(this.inventoryIdFor(playerId));
    if (!inventory) return false;
    const itemId = PERK_ITEM_IDS[perkId];
    return inventory.items.some((item) => item.itemId === itemId);
  }

  private _broadcastPerk(
    perkId: PerkId,
    sourceId: string,
    targetIds: string[],
    point: { x: number; y: number; z: number },
    point2?: { x: number; y: number; z: number },
  ): void {
    this._broadcastAll({
      type: 'PERK_TRIGGERED',
      perkId,
      sourceId,
      targetIds,
      x: point.x, y: point.y, z: point.z,
      x2: point2?.x ?? 0, y2: point2?.y ?? 0, z2: point2?.z ?? 0,
    });
  }

  private _damageFrontierMob(mobIndex: number, amount: number, sourcePlayerId: string, chainDepth = 0): void {
    if (this._isDungeonSession() && this.players.has(sourcePlayerId)) {
      this._runStatsFor(sourcePlayerId).damageDealt += amount;
    }
    const victimBefore = this.frontierPackRuntime.getMob(mobIndex);
    const victimPos = victimBefore ? { ...victimBefore.position } : null;
    const victimGeneration = victimBefore?.generation;
    const outcome = this.frontierPackRuntime.damageMob(mobIndex, amount, sourcePlayerId);

    // Chain lightning (primary hits only): every Nth hit by a perk owner
    // arcs half damage to the nearest other mob near the victim.
    if (chainDepth === 0 && victimPos && this.players.has(sourcePlayerId)
      && this._hasPerk(sourcePlayerId, 'chain_lightning')) {
      const count = (this.perkHitCounters.get(sourcePlayerId) ?? 0) + 1;
      this.perkHitCounters.set(sourcePlayerId, count % CHAIN_LIGHTNING_EVERY_NTH_HIT);
      if (count % CHAIN_LIGHTNING_EVERY_NTH_HIT === 0) {
        let bestIndex = -1;
        let bestDistSq = CHAIN_LIGHTNING_RANGE_M * CHAIN_LIGHTNING_RANGE_M;
        let bestPos: { x: number; y: number; z: number } | null = null;
        const mobCount = this.frontierPackRuntime.getMobCount();
        for (let i = 0; i < mobCount; i++) {
          if (i === mobIndex) continue;
          const candidate = this.frontierPackRuntime.getMob(i);
          if (!candidate || candidate.health <= 0) continue;
          if (i === mobIndex && candidate.generation === victimGeneration) continue;
          const dx = candidate.position.x - victimPos.x;
          const dy = candidate.position.y - victimPos.y;
          const dz = candidate.position.z - victimPos.z;
          const distSq = dx * dx + dy * dy + dz * dz;
          if (distSq < bestDistSq) {
            bestDistSq = distSq;
            bestIndex = i;
            bestPos = candidate.position;
          }
        }
        if (bestIndex >= 0 && bestPos) {
          this._broadcastPerk(
            'chain_lightning', sourcePlayerId,
            [String(mobIndex), String(bestIndex)],
            victimPos, bestPos,
          );
          this._damageFrontierMob(bestIndex, amount * CHAIN_LIGHTNING_DAMAGE_FACTOR, sourcePlayerId, 1);
        }
      }
    }

    if (!outcome.died) return;

    // Raid boss kills pay PERSONAL loot (credited in `_onFrontierMobKilled`),
    // never world drops: sixteen people clicking one corpse is the lottery
    // this rule exists to delete, and placing both would double-pay it.
    const personalRaidBoss = outcome.authoredBoss === true && this.raidGroupKey !== null;
    if (!personalRaidBoss) for (const drop of outcome.drops) {
      // Risk-mode gold: the multiplier applies at drop creation (server
      // rolls the quantity, so the prestigious loot is the loot).
      // Campfire luck: a kill scored inside a campfire's warmth pays a
      // quarter more gold — the road-event bonus the vagabond fire exists for.
      const killer = this.players.get(sourcePlayerId);
      const campfireLuck = killer && [...this.rpCampfires.values()].some((f) => this._distXZ(killer.position, f) <= 5);
      const quantity = this.dungeonRunModifier !== 'NORMAL' && isGoldItemId(drop.itemId)
        ? Math.ceil(drop.quantity * RISK_MODE_GOLD_MULTIPLIER * (campfireLuck ? 1.25 : 1))
        : isGoldItemId(drop.itemId) && campfireLuck
          ? Math.ceil(drop.quantity * 1.25)
          : drop.quantity;
      this._placeLootDrop(quantity === drop.quantity ? drop : { ...drop, quantity });
    }

    // The kill hook. Fires on EVERY death, before the drops are considered and
    // independently of them, because "a mob died" and "a mob dropped something"
    // are unrelated facts and a consumer that inferred the first from the second
    // would be wrong exactly on the kills that matter.
    //
    // Unconditional rather than gated on `isAureliaFrontierSession()`: reaching
    // this method at all means a pack mob was resolved, and a pack mob only
    // exists on the frontier map. A gate here would be a second source of truth
    // for a fact the caller has already established.
    this._onFrontierMobKilled(outcome);

    if (outcome.drops.length > 0) {
      console.log('[GameSession] Frontier mob looted', {
        mobIndex,
        archetypeId: outcome.archetypeId,
        sourcePlayerId,
        drops: outcome.drops.length,
      });
    }
  }

  /**
   * A pack mob died. The single choke point for anything that reacts to a kill.
   *
   * Quest progress is credited HERE, and this is the reason it is worth the
   * indirection: a kill counter needs per-player state and a family name, neither
   * of which `damageMob` knows anything about. Reaching into the pack for the
   * archetype at a call site would re-derive "did this die" from a signal that
   * cannot answer it, and a counter reading the loot array would have counted
   * only the kills that happened to drop something.
   *
   * The family passed is the ARCHETYPE id, because that is what the server's
   * pack actually spawns. `FRONTIER_SERVER_ENEMY_FAMILIES` is the matching
   * vocabulary; the client zone-roster variants are a different naming of a
   * related thing and `resolveQuestEnemyFamily` deliberately refuses to translate
   * between them.
   *
   * No kill is credited to a player whose id does not resolve, and no credit is
   * given for a death with no killer — `killedByPlayerId` is the shooter as
   * `player_shoot` saw them, which for a mob-killed-by-terrain would not exist.
   */
  private _onFrontierMobKilled(death: FrontierMobDeath): void {
    if (!death.killedByPlayerId) return;
    if (!this.players.has(death.killedByPlayerId)) return;

    if (this._isDungeonSession()) {
      this._runStatsFor(death.killedByPlayerId).kills += 1;
      // Run-clear condition: the authored pack boss died (flagged at spawn),
      // or a zone boss-variant (`boss_…`, the client boss controller's
      // convention) died in a session without authored packs.
      if (!this.runCleared && (death.authoredBoss === true || death.archetypeId.startsWith('boss_'))) {
        if (death.authoredBoss === true && this.raidGroupKey !== null) {
          this._grantRaidPersonalLoot(death);
        }
        this._completeDungeonRun(Date.now());
      }
    }

    this.questRuntime.recordKill(death.killedByPlayerId, death.archetypeId, 1);
    this._handleBestiaryKill(death.killedByPlayerId, death.archetypeId);

    // MOB XP. Awarded to the killer's SESSION character (last-played, not most-recent —
    // see `findSessionCharacter`), mirrored onto the session player state, and broadcast on
    // level-up. The session player keeps its own exp/level for the HUD/snapshot; the character
    // record is the persistent truth both are reconciled against at join.
    this._awardKillXp(
      death.killedByPlayerId,
      Math.round(mobXpForArchetype(death.archetypeId) * (this.dungeonRunModifier === 'ELITE_SURGE' ? 1.25 : 1)),
    );

    // Vampiric edge: the kill pays the killer back in health, server-side.
    if (this._hasPerk(death.killedByPlayerId, 'vampiric_edge')) {
      const killer = this.players.get(death.killedByPlayerId);
      if (killer && !killer.dead) {
        const healed = Math.min(
          killer.maxHealth - killer.health,
          Math.ceil(killer.maxHealth * VAMPIRIC_HEAL_FRACTION),
        );
        if (healed > 0) {
          killer.health += healed;
          this._syncPlayerEntity(killer.id);
          this._broadcastPerk('vampiric_edge', killer.id, [killer.id], killer.position);
        }
      }
    }

    // The state is pushed rather than pulled: a kill can complete a quest, and a
    // panel that only refreshed on open would sit at 49/50 until the player
    // reopened it. Only when progress actually changed, so the common kill does
    // not put a quest payload on the wire.
    this._pushQuestState(death.killedByPlayerId);
  }

  /**
   * Award XP for a kill (mob or PvP) and handle the level-up.
   *
   * Writes BOTH the persistent character record (via the store, which computes credits with
   * the hoard bonus) and the session player (exp/level for snapshot + HUD). A level-up
   * broadcasts `PLAYER_LEVELED_UP` so the client can flash, refresh the skill panel, and
   * re-check node affordances.
   */
  private _awardKillXp(killerPlayerId: string, amount: number): void {
    if (!(amount > 0)) return;
    const player = this.players.get(killerPlayerId);
    if (!player || player.dead) return;
    const record = this.characterForPlayer(player.id);
    if (record) {
      const result = characterStore.awardXp(record.characterId, amount);
      if (result) {
        player.exp = result.character.exp;
        player.level = result.character.level;
        if (result.levelsGained > 0) {
          this._broadcastLevelUp(player, result.levelsGained, result.creditsEarned);
        }
        this._syncPlayerEntity(player.id);
        return;
      }
    }
    // No character record (bots, legacy flows): session-local fallback so the HUD still moves.
    // Untracked and unpersisted — a bot needs no skill credits.
    player.exp += amount;
    player.level = Math.max(1, 1 + Math.floor(player.exp / 250));
    this._syncPlayerEntity(player.id);
  }

  /**
   * Award XP to a player through the shared curve/credit path (quest completion,
   * vendor rewards, etc.). Mirrors the same logic as `_awardKillXp` so both routes
   * produce identical level/credit outcomes.
   */
  private _awardXp(playerId: string, amount: number): void {
    if (!(amount > 0)) return;
    const player = this.players.get(playerId);
    if (!player) return;
    // Pilgrim blessing: +5% XP while blessed. Applied HERE, the one shared
    // award path, so quest and kill XP cannot disagree about the boon.
    if (player.blessingUntilMs !== undefined && player.blessingUntilMs > Date.now()) {
      amount = Math.max(1, Math.round(amount * 1.05));
    }
    const record = this.characterForPlayer(player.id);
    if (record) {
      const result = characterStore.awardXp(record.characterId, amount);
      if (result) {
        player.exp = result.character.exp;
        player.level = result.character.level;
        if (result.levelsGained > 0) {
          this._broadcastLevelUp(player, result.levelsGained, result.creditsEarned);
        }
        this._syncPlayerEntity(player.id);
        return;
      }
    }
    // No character record (bots, legacy flows): session-local fallback so the HUD still moves.
    player.exp = Math.max(0, (player.exp ?? 0) + amount);
    player.level = levelForXp(player.exp ?? 0);
    this._syncPlayerEntity(player.id);
  }

  /**
   * Tell one player's client they levelled up, with the interesting numbers attached.
   *
   * Broadcast (not targeted): level-ups are social events in a shared world — the same reason
   * kills broadcast. The payload carries what the HUD and the skill panel need without a
   * refetch: new level, credits earned, and the spendable balance.
   */
  private _broadcastLevelUp(player: PlayerState, levelsGained: number, creditsEarned: number): void {
    const record = this.characterForPlayer(player.id);
    this._broadcastAll({
      type: 'PLAYER_LEVELED_UP',
      playerId: player.id,
      level: player.level,
      levelsGained,
      creditsEarned,
      skillCredits: record?.skillCredits ?? 0,
    });
    console.log('[GameSession] Player leveled up', {
      playerId: player.id,
      level: player.level,
      levelsGained,
      creditsEarned,
    });
  }

  /**
   * Send one player's quest state to them.
   *
   * One-directional on purpose. A quest log is private — pushing it to every
   * client would leak what everyone else is doing, and there is no second player
   * who benefits from it.
   */
  private _pushQuestState(playerId: string): void {
    const player = this.players.get(playerId);
    if (!player?.ws) return;
    this._sendTo(player.ws, {
      type: 'QUEST_STATE',
      quests: this.questRuntime.getState(playerId),
      millisUntilDailyReset: this.questRuntime.getMillisUntilDailyReset(),
    });
  }

  /**
   * `quest_accept` — take a quest, and tell the player why not if it cannot.
   *
   * The refusal is sent back as a `QUEST_REFUSED` rather than being swallowed,
   * because the client cannot derive it: it has no copy of the chain state, so an
   * accepted-looking quest with a silent no-op would read to the player as a bug
   * in the bounty board.
   */
  private _handleQuestAccept(playerId: string, questId: string): void {
    if (!this.isAureliaFrontierSession()) return;
    const result = this.questRuntime.accept(playerId, questId);
    if (!result.ok) {
      this._sendQuestRefusal(playerId, questId, result.reason ?? 'not-available', result.message ?? '');
      return;
    }
    this._pushQuestState(playerId);
  }

  /**
   * `quest_claim` — turn a finished quest in and pay out.
   *
   * The payout happens inside `questRuntime.claim`, which is all-or-nothing on the
   * one grant that can fail on its own terms (an item into a full grid). A refusal
   * therefore leaves the quest `ready` and the player able to retry, which is why
   * this always re-pushes state: on a refusal the HUD has to show the quest is
   * still waiting, not silently swallow the click.
   */
  private _handleQuestClaim(playerId: string, questId: string): void {
    if (!this.isAureliaFrontierSession()) return;
    const result = this.questRuntime.claim(playerId, questId);
    if (!result.ok) {
      this._sendQuestRefusal(playerId, questId, result.reason ?? 'not-complete', result.message ?? '');
    }
    this._pushQuestState(playerId);
  }

  private _sendQuestRefusal(playerId: string, questId: string, reason: string, message: string): void {
    const player = this.players.get(playerId);
    if (!player?.ws) return;
    this._sendTo(player.ws, { type: 'QUEST_REFUSED', questId, reason, message });
  }

  /**
   * `quest_visit` — the player says they walked into an NPC's ring.
   *
   * VERIFIED AGAINST THE PLAYER'S OWN POSITION, which is the entire reason this is
   * a server command and not a client-side call. The client reporting the visit is
   * a convenience; the client deciding it would let any player complete the daily
   * from a field by sending `quest_visit` with the right id, and there is no way
   * for a quest system to tell that apart from walking to the smith.
   *
   * The check is `isInsideNpcRange` against `AURELIA_NPCS` — the same table the
   * client reads, which is why it lives in shared-contracts. Two sides computing
   * the same ring from one table cannot disagree about what "standing at the
   * smith" means.
   *
   * The NPC id is resolved through `getAureliaNpc` first, so an unknown id is
   * refused rather than creating an entry that no quest will ever match.
   *
   * NO STATE IS CHANGED unless something moved, so a duplicated message costs one
   * position check and nothing else. `recordVisit` is idempotent per objective
   * anyway, but refusing early keeps a spam source off the progress map.
   */
  private _handleNpcVisit(playerId: string, npcId: string): void {
    if (!this.isAureliaFrontierSession()) return;

    const npc = getAureliaNpc(npcId);
    if (!npc) return;

    const player = this.players.get(playerId);
    if (!player) return;
    if (!isInsideNpcRange(npc, player.position.x, player.position.z)) return;

    this.questRuntime.recordVisit(playerId, npcId);
    this._pushQuestState(playerId);
  }

  /**
   * `quest_reach_zone` — the player says they arrived inside a zone.
   *
   * Mirrors `_handleNpcVisit` exactly: the report is an intent, and the
   * adjudication is geometric against the player's server-known position and
   * the shared zone table. A forged report naming a zone the player is not
   * standing in credits nothing.
   *
   * The membership test is `isInsideZoneDiscoveryRadius` — the same predicate
   * the client registry's `discoverNear` now delegates to — rather than
   * `discoverNear` itself, which is stateful (it marks zones discovered and
   * skips initially-discovered ones, so it cannot answer "is the player in
   * zone X" for a zone that started discovered).
   *
   * NO STATE IS CHANGED unless the player is inside, for the same reason as
   * `_handleNpcVisit`: a duplicated message costs one disc test and nothing else.
   */
  private _handleZoneReach(playerId: string, zoneId: string): void {
    if (!this.isAureliaFrontierSession()) return;

    const zone = AURELIA_SPAWN_ZONES.find((candidate) => candidate.id === zoneId);
    if (!zone) return;

    const player = this.players.get(playerId);
    if (!player) return;
    if (!isInsideZoneDiscoveryRadius(zone, player.position.x, player.position.z)) return;

    this.questRuntime.recordReachZone(playerId, zoneId);
    this._pushQuestState(playerId);
  }

  /**
   * Phase 6: Handle waypoint discovery.
   *
   * Validates the player's position against the waypoint's interaction radius
   * before crediting the discovery. Not gated on actor.dead — a player who
   * dies at the waypoint still discovered it.
   */
  private _handleWaypointDiscover(playerId: string, waypointId: string, playerX: number, playerZ: number): boolean {
    if (!this.isAureliaFrontierSession()) return false;
    if (!isWaypointId(waypointId)) return false;

    const waypoint = FRONTIER_WAYPOINTS.find((wp) => wp.id === waypointId);
    if (!waypoint) return false;

    const player = this.players.get(playerId);
    if (!player) return false;

    // Validate position against waypoint's interaction radius
    const dx = playerX - waypoint.x;
    const dz = playerZ - waypoint.z;
    const distSq = dx * dx + dz * dz;
    if (distSq > waypoint.radius * waypoint.radius) return false;

    // Credit discovery
    const wasNew = tryDiscoverWaypoint(this.waypointLedger, playerId, waypointId);
    if (wasNew) {
      this._broadcastAll({
        type: 'WAYPOINT_DISCOVERED',
        playerId,
        waypointId,
      });
    }
    return wasNew;
  }

  /**
   * Phase 6: Handle waypoint teleport.
   *
   * Validates that the player is at a discovered waypoint, the target is
   * discovered, and the player is not in combat. Writes the new position
   * after validation.
   */
  private _handleWaypointTeleport(playerId: string, targetWaypointId: string, playerX: number, playerZ: number): { ok: boolean; message?: string } {
    if (!this.isAureliaFrontierSession()) return { ok: false, message: 'Not in frontier session' };
    if (!isWaypointId(targetWaypointId)) return { ok: false, message: 'Invalid waypoint' };

    const player = this.players.get(playerId);
    if (!player || player.dead) return { ok: false, message: 'Player dead or not found' };

    // Get discovered waypoints for this player
    const discoveredWaypoints = getPlayerDiscoveredWaypoints(this.waypointLedger, playerId);

    // Check if target is discovered
    const targetWaypoint = discoveredWaypoints.find((wp: FrontierWaypoint) => wp.id === targetWaypointId);
    if (!targetWaypoint) return { ok: false, message: 'Target waypoint not discovered' };

    // Find the source waypoint the player is currently at
    const sourceWaypoint = nearestWaypoint(playerX, playerZ);
    if (!sourceWaypoint) return { ok: false, message: 'Not at a waypoint' };
    if (!discoveredWaypoints.find((wp: FrontierWaypoint) => wp.id === sourceWaypoint.id)) return { ok: false, message: 'Source waypoint not discovered' };
    if (sourceWaypoint.id === targetWaypointId) return { ok: false, message: 'Already at target waypoint' };

    // Validate teleport (combat lock check)
    const isInCombat = player.health < 100; // Simple check - could be more sophisticated
    const result = validateWaypointTeleport(
      this.waypointLedger,
      playerId,
      playerX,
      playerZ,
      targetWaypointId,
      isInCombat,
    );

    if (!result.ok) return { ok: false, message: result.message };

    // Teleport: write new position
    const groundY = getAureliaWalkableSurfaceHeightAt(targetWaypoint.x, targetWaypoint.z);
    player.position = { x: targetWaypoint.x, y: groundY + 1.0, z: targetWaypoint.z };

    // Broadcast the teleport
    this._broadcastAll({
      type: 'WAYPOINT_TELEPORT',
      playerId,
      targetWaypointId,
      position: player.position,
    });

    this._syncPlayerEntity(playerId);
    return { ok: true };
  }

  /**
   * Enter an instanced dungeon through an authored portal.
   *
   * Explicit MMO topology: persistent/shared overworld session -> separate
   * instanced dungeon room/session. Validates the portal and the player's
   * authoritative position; the server runtime provisions/transfers.
   */
  private async _handleEnterDungeonPortal(ws: WebSocket, playerId: string, portalId: string, riskMode = false): Promise<void> {
    const portal = findDungeonPortalById(portalId);
    if (!portal) {
      this._sendTo(ws, {
        type: 'DUNGEON_PORTAL_RESULT',
        ok: false,
        portalId,
        reason: 'portal_not_found',
        message: 'Unknown dungeon portal.',
      });
      return;
    }

    const player = this.players.get(playerId);
    if (!player || player.dead) {
      this._sendTo(ws, {
        type: 'DUNGEON_PORTAL_RESULT',
        ok: false,
        portalId,
        reason: 'player_busy',
        message: 'Cannot enter a dungeon right now.',
      });
      return;
    }

    const dx = player.position.x - portal.x;
    const dz = player.position.z - portal.z;
    if (dx * dx + dz * dz > portal.interactRadius * portal.interactRadius) {
      this._sendTo(ws, {
        type: 'DUNGEON_PORTAL_RESULT',
        ok: false,
        portalId,
        reason: 'portal_not_found',
        message: 'You are not close enough to that portal.',
      });
      return;
    }

    if (portal.targetKind === 'persistent_overworld' || portal.topology === 'return_to_persistent_overworld') {
      this._sendTo(ws, {
        type: 'DUNGEON_PORTAL_RESULT',
        ok: false,
        portalId,
        reason: 'not_implemented',
        message: 'Return-to-overworld transfers use the portal transfer protocol on this server.',
      });
      return;
    }

    if (!this.requestDungeonTransfer) {
      this._sendTo(ws, {
        type: 'DUNGEON_PORTAL_RESULT',
        ok: false,
        portalId,
        reason: 'not_implemented',
        message: 'Dungeon instance transfer is not available on this server.',
      });
      return;
    }

    const seed = (Date.now() ^ hashSessionId(`${this.sessionId}:${playerId}:${portal.id}`)) >>> 0;
    const returnAnchor = computeDungeonReturnAnchor(
      portal,
      player.position,
      this.room.selectedMap,
      (x, z) => (isAureliaFrontierMap(this.room.selectedMap)
        ? getAureliaWalkableSurfaceHeightAt(x, z)
        : player.position.y),
    );
    try {
      await this.requestDungeonTransfer({
        returnAnchor,
        riskMode,
        ws,
        playerId,
        portalId: portal.id,
        dungeonId: portal.dungeonId,
        map: portal.targetMap || portal.dungeonId,
        seed,
        maxPlayers: portal.maxPlayers,
      });
    } catch (error) {
      console.error('[GameSession] Dungeon transfer failed', { playerId, portalId, error });
      this._sendTo(ws, {
        type: 'DUNGEON_PORTAL_RESULT',
        ok: false,
        portalId,
        reason: 'server_capacity',
        message: 'Could not open the dungeon instance.',
      });
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // MOUNT HANDLERS
  // ═══════════════════════════════════════════════════════════════════════

  /**
   * Mount: summon a mount for the player.
   *
   * Validates: not in combat, cooldown ready, valid variant.
   * Creates a mount entity with the variant's stats, attaches it to the player,
   * and broadcasts the mount state.
   */
  /**
   * Phase 7: world map — walk a connection between two regions.
   *
   * An INTENT. The client reports the connection id; the session validates
   * it against the authored table and credits the walk. Broadcasts
   * WORLD_MAP_CONNECTION_WALKED on a new walk.
   */
  private _handleWorldMapWalkConnection(playerId: string, connectionId: string): boolean {
    if (!this.isAureliaFrontierSession()) return false;
    const player = this.players.get(playerId);
    if (!player) return false;
    const wasNew = tryWalkConnection(this.worldMapLedger, playerId, connectionId);
    if (wasNew) {
      this._broadcastAll({
        type: 'WORLD_MAP_CONNECTION_WALKED',
        playerId,
        connectionId,
      });
    }
    return wasNew;
  }

  /**
   * Phase 7: world map — mark an act as completed.
   */
  private _handleWorldMapCompleteAct(playerId: string, actId: string): boolean {
    if (!this.isAureliaFrontierSession()) return false;
    const player = this.players.get(playerId);
    if (!player) return false;
    const wasNew = tryCompleteAct(this.worldMapLedger, playerId, actId);
    if (wasNew) {
      this._broadcastAll({
        type: 'WORLD_MAP_ACT_COMPLETED',
        playerId,
        actId,
      });
    }
    return wasNew;
  }

  /**
   * Phase 7: world map — unlock a gate.
   */
  private _handleWorldMapUnlockGate(playerId: string, gateId: string): boolean {
    if (!this.isAureliaFrontierSession()) return false;
    const player = this.players.get(playerId);
    if (!player) return false;
    const wasNew = tryUnlockGate(this.worldMapLedger, playerId, gateId);
    if (wasNew) {
      this._broadcastAll({
        type: 'WORLD_MAP_GATE_UNLOCKED',
        playerId,
        gateId,
      });
    }
    return wasNew;
  }

  /**
   * Phase 7: world map — server-side proximity discovery.
   *
   * Called from the movement tick. Discovers any region the player is within
   * `discoveryRadius` of, and broadcasts `WORLD_MAP_REGION_DISCOVERED` for
   * each NEW discovery. Returns the list of newly discovered region ids.
   */
  public discoverNearbyWorldRegions(playerId: string, x: number, z: number): string[] {
    if (!this.isAureliaFrontierSession()) return [];
    const player = this.players.get(playerId);
    if (!player) return [];
    const newly = discoverRegionsNear(this.worldMapLedger, playerId, x, z);
    for (const regionId of newly) {
      this._broadcastAll({
        type: 'WORLD_MAP_REGION_DISCOVERED',
        playerId,
        regionId,
      });
    }
    return newly;
  }

  /**
   * Phase 7: world map — mount summon.
   */
  private _handleMountSummon(playerId: string, variantId: string, claimedPosition: { x: number; y: number; z: number }): { ok: boolean; cooldownMs?: number; reason?: string; mountId?: string; castUntilMs?: number } {
    if (!this.isAureliaFrontierSession()) return { ok: false, reason: 'Not in frontier session' };

    // Validate variant
    if (!getMountVariantStats(variantId as MountVariantId)) {
      return { ok: false, reason: 'invalid-variant' };
    }

    const player = this.players.get(playerId);
    if (!player || player.dead) return { ok: false, reason: 'Player dead or not found' };

    // Check combat lock - cannot summon in combat
    // Using health < 100 as a proxy for "in combat" (same as waypoint teleport)
    if (player.health < 100) {
      return { ok: false, reason: 'in-combat', cooldownMs: 0 };
    }

    // Check summon cooldown (stored on player)
    const now = Date.now();
    const cooldownKey = `mount_summon_${playerId}`;
    const lastSummon = this.playerMountCooldowns?.get(cooldownKey) ?? 0;
    if (now - lastSummon < MOUNT_SUMMON_CONFIG.dismissCooldownSeconds * 1000) {
      const remaining = MOUNT_SUMMON_CONFIG.dismissCooldownSeconds * 1000 - (now - lastSummon);
      return { ok: false, reason: 'on-cooldown', cooldownMs: remaining };
    }

    // Check forced dismount cooldown
    const forcedCooldownKey = `mount_forced_${playerId}`;
    const lastForced = this.playerMountCooldowns?.get(forcedCooldownKey) ?? 0;
    if (now - lastForced < MOUNT_SUMMON_CONFIG.forcedDismountCooldownSeconds * 1000) {
      const remaining = MOUNT_SUMMON_CONFIG.forcedDismountCooldownSeconds * 1000 - (now - lastForced);
      return { ok: false, reason: 'forced-dismount-cooldown', cooldownMs: remaining };
    }

    // E4: summon is a CAST, not an instant spawn. The mount appears only after
    // `MOUNT_SUMMON_CONFIG.castTimeSeconds` elapse without interruption; any
    // damage taken while casting aborts it (handled in `applyDamage` below).
    const existing = this.playerMountStates?.get(playerId);
    if (existing) {
      return { ok: false, reason: existing.status === 'casting' ? 'already-summoning' : 'already-mounted' };
    }

    const variantStats = getMountVariantStats(variantId as MountVariantId)!;
    const mountId = `mount_${playerId}_${now}`;
    const castUntilMs = now + MOUNT_SUMMON_CONFIG.castTimeSeconds * 1000;

    const mountState = {
      status: 'casting' as const,
      castUntilMs,
      instanceId: mountId,
      variantId: variantId as MountVariantId,
      position: { ...player.position },
      rotation: player.rotation.y,
      stamina: variantStats.maxStamina,
      maxStamina: variantStats.maxStamina,
      isGalloping: false,
      gear: {} as Partial<Record<MountGearSlot, string>>,
      ownerId: playerId,
      summonCooldownMs: 0,
    };
    this.playerMountStates.set(playerId, mountState);

    // Record summon time for cooldown (blocks re-summon during the cast too)
    if (!this.playerMountCooldowns) this.playerMountCooldowns = new Map();
    this.playerMountCooldowns.set(cooldownKey, now);

    // Broadcast the casting mount so clients can show the cast bar; the mount
    // is not rideable until `status` flips to `active` in the tick below.
    this._broadcastAll({
      type: 'MOUNT_STATE',
      playerId,
      mount: mountState,
    });

    return { ok: true, mountId, castUntilMs };
  }

  /**
   * Mount: dismiss the player's current mount.
   */
  private _handleMountDismiss(playerId: string): { ok: boolean; cooldownMs?: number; reason?: string } {
    if (!this.isAureliaFrontierSession()) return { ok: false, reason: 'Not in frontier session' };

    const player = this.players.get(playerId);
    if (!player) return { ok: false, reason: 'Player not found' };

    const mountState = this.playerMountStates?.get(playerId);
    if (!mountState) return { ok: false, reason: 'no-mount' };

    // Clear mount state
    this.playerMountStates?.delete(playerId);

    // Set dismiss cooldown
    const now = Date.now();
    if (!this.playerMountCooldowns) this.playerMountCooldowns = new Map();
    const cooldownKey = `mount_summon_${playerId}`;
    this.playerMountCooldowns.set(cooldownKey, now);

    // Broadcast dismissal
    this._broadcastAll({
      type: 'MOUNT_DISMISSED',
      playerId,
    });

    return { ok: true, cooldownMs: MOUNT_SUMMON_CONFIG.dismissCooldownSeconds * 1000 };
  }

  /**
   * Mount: equip gear in a slot.
   */
  private _handleMountGearEquip(playerId: string, slot: string, gearId: string): { ok: boolean; reason?: string } {
    if (!this.isAureliaFrontierSession()) return { ok: false, reason: 'Not in frontier session' };

    const player = this.players.get(playerId);
    if (!player) return { ok: false, reason: 'Player not found' };

    const mountState = this.playerMountStates?.get(playerId);
    if (!mountState) return { ok: false, reason: 'no-mount' };

    // Validate slot
    const validSlots: MountGearSlot[] = ['saddle', 'barding', 'saddlebags'];
    if (!validSlots.includes(slot as MountGearSlot)) {
      return { ok: false, reason: 'invalid-slot' };
    }

    // Validate gear
    const gear = getMountGear(gearId);
    if (!gear) return { ok: false, reason: 'invalid-gear' };
    if (gear.slot !== slot) return { ok: false, reason: 'slot-mismatch' };

    // Check if player owns the gear (inventory check would go here)
    // For now, assume they have it if they're trying to equip

    // Equip gear
    mountState.gear[slot as MountGearSlot] = gearId;

    // Broadcast updated mount state
    this._broadcastAll({
      type: 'MOUNT_STATE',
      playerId,
      mount: mountState,
    });

    return { ok: true };
  }

  /**
   * Mount: unequip gear from a slot.
   */
  private _handleMountGearUnequip(playerId: string, slot: string): { ok: boolean; reason?: string } {
    if (!this.isAureliaFrontierSession()) return { ok: false, reason: 'Not in frontier session' };

    const player = this.players.get(playerId);
    if (!player) return { ok: false, reason: 'Player not found' };

    const mountState = this.playerMountStates?.get(playerId);
    if (!mountState) return { ok: false, reason: 'no-mount' };

    // Validate slot
    const validSlots: MountGearSlot[] = ['saddle', 'barding', 'saddlebags'];
    if (!validSlots.includes(slot as MountGearSlot)) {
      return { ok: false, reason: 'invalid-slot' };
    }

    // Unequip gear
    delete mountState.gear[slot as MountGearSlot];

    // Broadcast updated mount state
    this._broadcastAll({
      type: 'MOUNT_STATE',
      playerId,
      mount: mountState,
    });

    return { ok: true };
  }

  /**
   * Mount: get the player's current mount state.
   */
  private _handleGetMountState(playerId: string): { instanceId: string; variantId: string; position: { x: number; y: number; z: number }; rotation: number; stamina: number; isGalloping: boolean; gear: Record<string, string>; ownerId: string; summonCooldownMs: number } | null {
    if (!this.isAureliaFrontierSession()) return null;

    const mountState = this.playerMountStates?.get(playerId);
    if (!mountState) return null;

    return {
      instanceId: mountState.instanceId,
      variantId: mountState.variantId,
      position: mountState.position,
      rotation: mountState.rotation,
      stamina: mountState.stamina,
      isGalloping: mountState.isGalloping,
      gear: mountState.gear as Record<string, string>,
      ownerId: mountState.ownerId,
      summonCooldownMs: mountState.summonCooldownMs,
    };
  }

  /**
   * Raycast the pack against a shot, respecting world geometry.
   *
   * The geometry check is the entire reason this is a method and not a direct
   * call into `frontierPackRuntime.raycastMobs`. A mob raycast that ignored
   * walls would let a player shoot through a building, which is the most
   * obvious cheat a frontier mob system can ship with — and it would be
   * invisible in a test that only checks "did the ray reach a mob".
   */
  private _raycastFrontierMobs(
    origin: Vec3,
    direction: Vec3,
    range: number,
  ): { mobIndex: number; mobGeneration: number; mobDistance: number; hitLocation?: HitLocation } | null {
    if (!this.isAureliaFrontierSession()) return null;
    if (this.frontierPackRuntime.getMobCount() === 0) return null;

    const hit = this.frontierPackRuntime.raycastMobs(origin, direction, range);
    if (!hit) return null;

    const geometryHit = this.collisionAuthority.raycast(origin, direction, hit.distance);
    if (geometryHit && geometryHit.distance <= hit.distance) return null;

    // The zone is resolved from the mob's AUTHORITATIVE feet position and the
    // archetype's half-extents — the same convention the client's rendered
    // bounds use, so the head/limb multiplier cannot drift between prediction
    // and authority. `position.y` is a FOOT (see the pack runtime's
    // `getWalkableSurfaceHeightAt` contract).
    let hitLocation: HitLocation | undefined;
    const mob = this.frontierPackRuntime.getMob(hit.mobIndex);
    if (mob) {
      const archetype = PACK_ARCHETYPES_BY_ID.get(mob.archetypeId);
      const height = (archetype?.halfExtents.y ?? 1) * 2;
      const hitY = origin.y + direction.y * hit.distance;
      hitLocation = classifyHitLocation(hitY, mob.position.y, mob.position.y + height);
    }

    return { mobIndex: hit.mobIndex, mobGeneration: hit.mobGeneration, mobDistance: hit.distance, hitLocation };
  }

  /**
   * Archetype lookup for the session.
   *
   * Exposed so the snapshot path can label a mob without the pack runtime
   * having to replicate its whole archetype table.
   */
  private _frontierArchetypeLabel(archetypeId: string): string {
    return PACK_ARCHETYPES_BY_ID.get(archetypeId)?.label ?? archetypeId;
  }

  private resolveActorPopulationRequests(): ActorPopulationRequest[] {
    // Phase 2: armed only on the Aurelia map. Every other mode returns an empty
    // list, which means no request, which means no spawn — so this call site
    // cannot change PvP, horde or scripted behaviour. The gate is the map
    // because the server only knows the map, and a wrong guess here would put
    // a mob in a PvP round.
    if (!this.isAureliaFrontierSession()) return [];

    this._ensureFrontierMobProfile();

    // Retired legacy request. This used to ask for the single Phase-2
    // stepping-stone mob (one server-authoritative `prop` actor carrying
    // placeholder box renderData) "before the pack runtime is ported". The
    // pack runtime has since landed and owns mob spawning and presentation on
    // Aurelia sessions (`FrontierPackRuntime` + the client presenter), so the
    // legacy actor only replicated a stray red placeholder box beside the real
    // pack mobs. Request nothing; the profile stays registered (and is
    // destroyed on teardown) but spawns no instances.
    return [];
  }

  private _updateBots(now: number): void {
    for (const bot of this.players.values()) {
      if (!bot.isBot || bot.dead) continue;
      const target = [...this.players.values()]
        .filter((candidate) => candidate.id !== bot.id && !candidate.dead)
        .sort((left, right) => distance(bot.position, left.position) - distance(bot.position, right.position))[0];
      if (!target) continue;

      const dx = target.position.x - bot.position.x;
      const dz = target.position.z - bot.position.z;
      const planarDistance = Math.hypot(dx, dz);
      const yaw = Math.atan2(dx, -dz);
      processPlayerInput({
        player: bot,
        seq: bot.lastInputSeq + 1,
        now,
        currentTick: this.tick,
        tickRate: this.tickRate,
        isRoundActive: true,
        jumpBufferSeconds: PLAYER_JUMP_BUFFER_SECONDS,
        sanitizeInput: () => sanitizePlayerInput({
          input: {
            forward: planarDistance > 3,
            sprint: planarDistance > 12,
            yaw,
            pitch: 0,
          },
          currentRotation: bot.rotation,
          readFiniteNumber: (value) => readFiniteNumber(value),
          sanitizeAngle: (value, fallback) => sanitizeAngle(value, fallback),
          sanitizePitch: (value, fallback) => sanitizePitch(value, fallback),
        }),
      });
      bot.rotation.y = yaw;

      const nextShotAt = this.botNextShotAt.get(bot.id) ?? 0;
      if (planarDistance <= 28 && now >= nextShotAt) {
        const origin = { x: bot.position.x, y: bot.position.y + PLAYER_EYE_HEIGHT, z: bot.position.z };
        const aimY = target.position.y + PLAYER_EYE_HEIGHT;
        const length = Math.hypot(dx, aimY - origin.y, dz) || 1;
        const socket = this.botSockets.get(bot.id);
        if (socket) {
          this.handleGameplayCommand(socket, 'player_shoot', {
            weapon: bot.equipment[0] ?? 'pistol',
            origin,
            direction: { x: dx / length, y: (aimY - origin.y) / length, z: dz / length },
            timestamp: now,
            shotId: `bot_shot_${bot.id}_${this.tick}`,
          });
        }
        this.botNextShotAt.set(bot.id, now + 450 + Math.random() * 350);
      }
    }
  }

  private _processRespawns(): void {
    processRespawns({
      players: this.players.values(),
      now: Date.now(),
      isRoundActive: () => this.roundState.status === 'active',
      respawnPlayer: (playerId) => this._respawnPlayer(playerId),
    });
  }

  private _scheduleRespawn(playerId: string): void {
    scheduleRespawn({
      playerId,
      getPlayer: (id) => this.players.get(id),
      isRoundActive: () => this.roundState.status === 'active',
      respawnPlayer: (id) => this._respawnPlayer(id),
    });
  }

  private _respawnPlayer(playerId: string): void {
    const player = this.players.get(playerId);
    if (!player) return;

    let spawn: Vec3;
    if (isAureliaFrontierMap(this.room.selectedMap)) {
      // Use nearest respawn anchor to death position, matching client-side
      // handleDeath behaviour. Falls back to Sunwell if no anchor is close.
      let nearest = AURELIA_RESPAWN_ANCHORS[0];
      let nearestDist = Infinity;
      for (const anchor of AURELIA_RESPAWN_ANCHORS) {
        const dx = anchor.x - player.position.x;
        const dz = anchor.z - player.position.z;
        const dist = dx * dx + dz * dz;
        if (dist < nearestDist) {
          nearestDist = dist;
          nearest = anchor;
        }
      }
      spawn = {
        x: nearest.x,
        y: getAureliaWalkableSurfaceHeightAt(nearest.x, nearest.z) + (nearest.groundOffset ?? 0.8),
        z: nearest.z,
      };
    } else {
      spawn = this._resolvePlayerSpawnPoint(player.deaths + player.kills, playerId);
    }

    // Reset player state with the computed spawn.
    resetPlayerRuntimeState(player, spawn);

    const weaponId = player.equipment[0] ?? 'pistol';
    const weaponState = ensureWeaponState(this.weaponStates, player.id, weaponId);
    weaponState.isReloading = false;
    weaponState.reloadEndsAt = 0;
    weaponState.lastShotAt = 0;
    resetWeaponState(this.weaponStates, player.id, weaponId);

    this._syncPlayerEntity(player.id);
    this._broadcastAll({ type: 'PLAYER_RESPAWN', playerId: player.id, position: { ...player.position } });
    this._broadcastScoreUpdate();
  }

  private _broadcastWorldDelta(): void {
    this.purgeDisallowedReplicatedObjects('world_delta');

    const timestamp = Date.now();
    const events = this.pendingGameplayEvents.splice(0, this.pendingGameplayEvents.length);
    const allEntities = Array.from(this.entities.values());
    const entitiesToBroadcast = allEntities.filter((entity) => isEntityAllowedForSnapshot(entity));

    // ─ SERVER AUTHORITY AUDIT: Dump world state before broadcasting ─
    DiagnosticsHelper.dumpWorldState(this.tick, this.entities, this.players, this.worldObjects, 'PRE_BROADCAST');

    // ─ SERVER AUTHORITY AUDIT: Log snapshot preparation ─
    // Gated with the rest of the per-tick audit streams (SNAPSHOT_AUDIT).
    // At 60 Hz on a world that ticks forever, one object log per tick is
    // 16 GB of disk in two days — the filesystem fill that took the server
    // down. See the module header in DiagnosticsHelper.
    const playerEntities = allEntities.filter((e) => e.type === 'player');
    const filteredOutEntities = allEntities.filter((entity) => !isEntityAllowedForSnapshot(entity));

    if (snapshotAuditEnabled()) {
      console.log('[SERVER_SNAPSHOT_PREPARE]', {
        tick: this.tick,
        playersConnected: this.players.size,
        playerEntitiesInState: playerEntities.length,
        totalEntitiesInState: allEntities.length,
        entitiesToBroadcast: entitiesToBroadcast.length,
        filteredOutCount: filteredOutEntities.length,
        filteredOutTypes: Array.from(new Set(filteredOutEntities.map(e => e.type))),
        timestamp: Date.now(),
      });
    }

    // ─ SERVER ASSERTION: Never broadcast 0 entities when players with valid entities exist ─
    if (entitiesToBroadcast.length === 0 && playerEntities.length > 0) {
      console.error('[SERVER_ASSERTION_ERROR] SNAPSHOT WOULD HAVE 0 ENTITIES BUT PLAYERS EXIST', {
        tick: this.tick,
        playersConnected: this.players.size,
        playerEntitiesInState: playerEntities.length,
        totalEntitiesInState: allEntities.length,
        entitiesToBroadcast: entitiesToBroadcast.length,
        playerEntityTypes: playerEntities.map(e => ({ id: e.id, type: e.type })),
        timestamp: Date.now(),
      });
    }

    // ─ PER-PLAYER SNAPSHOT VALIDATION: Ensure each player gets self ─
    for (const player of this.players.values()) {
      const playerEntity = allEntities.find(e => e.id === player.id && e.type === 'player');
      if (playerEntity && !isEntityAllowedForSnapshot(playerEntity)) {
        console.error('[SERVER_ENTITY_FILTER_BUG] PLAYER ENTITY FILTERED OUT', {
          playerId: player.id,
          entityId: playerEntity.id,
          entityType: playerEntity.type,
          tick: this.tick,
          timestamp: Date.now(),
        });
      }
    }

    DiagnosticsHelper.logSnapshotAudit('world_delta', this.tick, allEntities, entitiesToBroadcast);

    // ─ AOI SPATIAL HASH: Build grid once per tick, query per player ─
    // This replaces the O(N²) linear relevance scan with O(1) grid queries.
    // The grid is rebuilt from the current entity set, then each player's
    // relevant entities are collected from the 9 cells surrounding them.
    this.aoiBroadcaster.buildGrid(entitiesToBroadcast);

    this.snapshotDiagnostics = broadcastWorldDelta({
      tick: this.tick,
      timestamp,
      round: this.roundState,
      events,
      players: this.players.values(),
      entities: entitiesToBroadcast,
      snapshots: this.snapshots,
      snapshotDiagnostics: this.snapshotDiagnostics,
      relevanceRadius: SNAPSHOT_RELEVANCE_RADIUS,
      // The grid was built every tick and thrown away (never passed) — the
      // scan list fell back to every entity. Passing it activates the
      // designed narrowing; the 72 m distance test below it is unchanged.
      aoi: this.aoiBroadcaster,
      // Overworld interest management: strangers replicate within 160 m,
      // nearest 32; party/raid members are priority at any distance.
      ...(this.isAureliaFrontierSession() ? {
        playerInterestRadiusM: PLAYER_INTEREST_RADIUS_M,
        maxReplicatedRemotePlayers: MAX_REPLICATED_REMOTE_PLAYERS,
        priorityPlayerIdsFor: (viewerId: string) => {
          const party = this.hooks?.getGroupMemberIds?.(viewerId, 'party');
          const raid = this.hooks?.getGroupMemberIds?.(viewerId, 'raid');
          if (!party && !raid) return null;
          return new Set([...(party ?? []), ...(raid ?? [])]);
        },
        aoiKnownByPlayer: this.aoiKnownByPlayer,
      } : {}),
      canSendToPlayer: (player) => player.ws?.readyState === WebSocket.OPEN,
      sendToPlayer: (player, payload) => {
        if (player.ws) {
          player.ws.send(payload);
        }
      },
      lastProcessedInputSeqForPlayer: (player) => player.lastProcessedInputSeq,
      lastProcessedInputTickForPlayer: (player) => player.lastProcessedInputTick,
      cloneStatusMovementModifier: (modifier) => cloneStatusMovementModifier(modifier as PlayerStatusMovementModifier),
      statusMovementModifiersEqual: (left, right) => statusMovementModifiersEqual(
        (left as PlayerStatusMovementModifier | null | undefined) ?? null,
        (right as PlayerStatusMovementModifier | null | undefined) ?? null,
      ),
      // ─ POINT 17: server-side line of sight ──
      //
      // `collisionAuthority` is the authority that already validates movement and
      // adjudicates hits, and its static layout carries the frontier's buildings
      // as SIGHT geometry (`blocksMovement: false`, see `MapCollisionLayout`). The
      // probe borrows only the raycast half, which that field's docblock says is
      // safe before the geometry has been verified against the client's meshes.
      //
      // Owning the memory per session rather than per module is deliberate: a
      // stale pair would outlive the player it was remembered for, and the next
      // session to be handed the same string would inherit it.
      visibility: {
        probe: this.visibilityProbe,
        memory: this.visibilityMemory,
      },
    });
  }

  private purgeDisallowedReplicatedObjects(source: string): void {
    const removedEntityIds: string[] = [];
    for (const [entityId, entity] of [...this.entities.entries()]) {
      if (isEntityAllowedForSnapshot(entity)) {
        continue;
      }
      
      // ─ CRITICAL SAFETY: Never purge player entities while player is connected ─
      if (this.players.has(entityId)) {
        console.error('[SERVER_ASSERTION_ERROR] Attempted to purge connected player entity', {
          source,
          playerId: entityId,
          entityType: entity.type,
          isAllowed: isEntityAllowedForSnapshot(entity),
          timestamp: Date.now(),
        });
        continue;
      }
      
      this.entities.delete(entityId);
      removedEntityIds.push(entityId);
    }

    const removedWorldObjectIds: string[] = [];
    for (const [objectId, worldObject] of [...this.worldObjects.entries()]) {
      if (isWorldObjectAllowedForSnapshot(worldObject)) {
        continue;
      }
      this.worldObjects.delete(objectId);
      this.collisionAuthority.removeDynamicCollider(objectId);
      removedWorldObjectIds.push(objectId);
    }

    if (removedEntityIds.length === 0 && removedWorldObjectIds.length === 0) {
      return;
    }

    for (const entityId of removedEntityIds) {
      this._broadcastAll({ type: 'ENTITY_DESTROY', entityId });
    }

    for (const objectId of removedWorldObjectIds) {
      this._broadcastAll({ type: 'ENTITY_DESTROY', entityId: objectId });
      this._broadcastAll({ type: 'WORLD_OBJECT_REMOVE', id: objectId });
    }

    console.warn('[ServerSnapshotPurge] Removed disallowed replicated objects', {
      source,
      removedEntityIds,
      removedWorldObjectIds,
      allowedTypes: [...SNAPSHOT_ALLOWED_ENTITY_TYPES],
      timestamp: Date.now(),
    });
  }

  private _broadcastScoreUpdate(): void {
    this._broadcastAll({
      type: 'SCORE_UPDATE',
      players: Array.from(this.players.values()).map((player) => buildPlayerScoreSummary(player)),
    });
  }

  private _isActorPositionUsable(position: Vec3, collisionRadius: number): boolean {
    return isActorPositionUsable(
      position,
      collisionRadius,
      (candidate, nextCollisionRadius) => this.collisionAuthority.isPositionValid(candidate, nextCollisionRadius),
      this.players.values(),
      PLAYER_COLLISION_RADIUS,
    );
  }

  private _updatePlayerStatusMovementModifiers(now: number): void {
    const stepSec = this._lastMountUpdateMs === null ? 0 : (now - this._lastMountUpdateMs) / 1000;
    this._lastMountUpdateMs = now;
    for (const player of this.players.values()) {
      const mountState = this.playerMountStates?.get(player.id);
      // E4: summon cast flips to active once its timer elapses; the mount is
      // rideable (and its multiplier applies) only then.
      if (mountState?.status === 'casting' && mountState.castUntilMs !== undefined && now >= mountState.castUntilMs) {
        mountState.status = 'active';
        mountState.castUntilMs = undefined;
        this._syncPlayerEntity(player.id);
      }
      const riding = mountState?.status === 'active';
      player.mountVariantId = riding ? mountState.variantId : null;
      // Gallop: toggled by `mount_gallop`, drained while galloping, regen when idle.
      if (riding && stepSec > 0) {
        const variantStats = getMountVariantStats(mountState.variantId);
        const gallopCost = variantStats?.gallopStaminaCostPerSec ?? 20;
        const regen = variantStats?.staminaRegenPerSec ?? 15;
        if (mountState.isGalloping) {
          mountState.stamina = Math.max(0, mountState.stamina - gallopCost * stepSec);
          if (mountState.stamina <= 0) mountState.isGalloping = false;
        } else {
          mountState.stamina = Math.min(mountState.maxStamina, mountState.stamina + regen * stepSec);
        }
      }
      player.mountGalloping = riding && mountState.isGalloping;

      if (refreshPlayerStatusMovementModifier(player, now)) {
        this._syncPlayerEntity(player.id);
      }
    }
  }

  private _toEntityState(player: PlayerState): EntityState {
    const weaponState = this.weaponStates.get(player.id);
    // Resolved once: the snapshot path runs per entity per tick, and two lookups per player
    // would double the store reads for fields that always travel together.
    const sessionCharacter = this.characterForPlayer(player.id);
    return {
      id: player.id,
      type: 'player',
      position: { ...player.position },
      rotation: { ...player.rotation },
      velocity: { ...player.velocity },
      isCrouching: player.isCrouching,
      isGrounded: !player.isAirborne,
      isAirborne: player.isAirborne,
      health: player.health,
      maxHealth: player.maxHealth,
      shield: player.armor,
      maxShield: player.maxArmor,
      mana: player.mana,
      maxMana: player.maxMana,
      // Sheet speed. Alongside `shield`/`maxArmor` here because this whitelist
      // is the actual wire payload: a field the server derives but does not
      // name here never leaves the process, however authoritative it is on
      // `PlayerState`. That was already true of `damageReduction`,
      // `damageMultiplier` and `attackSpeed`, which the server computes and
      // stores but has never replicated.
      moveSpeed: player.moveSpeed,
      // These three have been server-authoritative since the character sheet
      // landed, and `_toEntityState` simply never named them. The client holds
      // matching `@Replicated()` properties on `PlayerStats`, so the decorator
      // was live and the payload was empty — the fields were written to the
      // wire only for the first time here.
      damageReduction: player.damageReduction,
      damageMultiplier: player.damageMultiplier,
      // The per-class companion to `damageReduction`. The client's prediction
      // uses it for `HealthSystem.applyDamage`; without it the local player's
      // prediction and the server's authority would disagree the moment a
      // weapon carries a physical split.
      physicalArmor: player.physicalArmor ?? null,
      attackSpeed: player.attackSpeed,
      dead: player.dead,
      name: player.name,
      archetypeId: player.archetypeId,
      archetypeName: player.archetypeName,
      kills: player.kills,
      deaths: player.deaths,
      level: player.level,
      exp: player.exp,
      skillCredits: sessionCharacter?.skillCredits ?? 0,
      skills: { ...(sessionCharacter?.skills ?? {}) },
      ping: player.ping,
      equipment: [...player.equipment],
      activeWeaponId: this.heldItemIds.has(player.id)
        ? this.heldItemIds.get(player.id)!
        : weaponState?.equippedWeaponId ?? player.equipment[0] ?? 'pistol',
      currentAmmo: weaponState?.currentAmmo,
      reserveAmmo: weaponState?.reserveAmmo,
      isReloading: weaponState?.isReloading,
      isBot: player.isBot === true,
      // Life-state fields travel only when meaningful: the binary codec
      // skips undefined fields, so an alive/idle player stays byte-identical
      // to the pre-G1 record shape.
      ...(player.lifeState !== undefined && player.lifeState !== 'ALIVE'
        ? { lifeState: player.lifeState }
        : {}),
      ...(player.reviveProgress !== undefined && player.reviveProgress > 0
        ? { reviveProgress: player.reviveProgress }
        : {}),
      ...(player.lifeState === 'DOWNED' && player.downedUntilMs !== null && player.downedUntilMs !== undefined
        ? { downedRemainingSec: Math.max(0, Math.ceil((player.downedUntilMs - Date.now()) / 1000)) }
        : {}),
      // RP identity travels like lifeState: race/vocation constant per
      // session (delta sends them once), emote/wanted only while meaningful.
      raceId: player.raceId ?? 'human_male',
      vocationId: player.vocationId ?? 'vagabond',
      ...(player.emoteId && player.emoteId !== 'none' ? { emoteId: player.emoteId } : {}),
      ...(player.wantedLevel ? { wantedLevel: player.wantedLevel } : {}),
      ...(player.appearance ? { appearance: player.appearance } : {}),
      statusMovementModifier: player.statusMovementModifier ? cloneStatusMovementModifier(player.statusMovementModifier) : null,
       IS_PLAYER_CONTROLLED: player.isBot !== true,
    };
  }

  private _canUseWeapons(player: PlayerState): boolean {
    return !player.dead && this.roundState.status === 'active';
  }

  private _syncPlayerEntity(playerId: string): void {
    const player = this.players.get(playerId);
    if (!player) return;
    this.entities.set(playerId, this._toEntityState(player));
  }

  private _handleHeldItemSelect(actor: PlayerState, data: Record<string, unknown>): void {
    const itemId = data.itemId;
    if (typeof itemId !== 'string') {
      this._sendTo(actor.ws, { type: 'HELD_ITEM_SELECT_REJECTED', reason: 'Invalid item id' });
      return;
    }

    if (itemId === '') {
      this.heldItemIds.set(actor.id, '');
      this._syncPlayerEntity(actor.id);
      return;
    }

    const definition = CATALOG_MAP.get(itemId);
    const inventory = inventoryManager.get(this.inventoryIdFor(actor.id));
    const ownsItem = inventory?.items.some((item) => item.itemId === itemId) ?? false;
    if (!definition || (definition.type !== 'weapon' && definition.type !== 'misc') || !ownsItem) {
      this._sendTo(actor.ws, {
        type: 'HELD_ITEM_SELECT_REJECTED',
        reason: 'Item is not an owned toolbar item',
      });
      return;
    }

    this.heldItemIds.set(actor.id, itemId);
    this._syncPlayerEntity(actor.id);
  }

  private _readFiniteNumber(value: unknown): number | undefined {
    return readFiniteNumber(value);
  }

  private _captureHistoryFrame(timestamp: number): void {
    this.entityHistoryFrames.push(captureEntityHistoryFrame(this.entities, this.tick, timestamp));
    this.collisionHistoryFrames.push(this.collisionAuthority.captureCollisionHistoryFrame(this.tick, timestamp));
    const maxFrames = Math.max(1, this.tickRate * 2);
    while (this.entityHistoryFrames.length > maxFrames) {
      this.entityHistoryFrames.shift();
    }
    while (this.collisionHistoryFrames.length > maxFrames) {
      this.collisionHistoryFrames.shift();
    }
  }

  private _findEntityHistoryFrame(timestamp: number): EntityHistoryFrame | null {
    return findClosestHistoryFrame(this.entityHistoryFrames, timestamp);
  }

  private _findCollisionHistoryFrame(timestamp: number): CollisionHistoryFrame | null {
    return findClosestHistoryFrame(this.collisionHistoryFrames, timestamp);
  }

  private _validateHitscan(playerId: string, weaponId: string, origin: Vec3, direction: Vec3, timestamp: number): string | null {
    return validateHitscan(playerId, weaponId, origin, direction, timestamp, {
      collisionAuthority: this.collisionAuthority,
      gameSession: {
        findEntityHistoryFrame: (ts) => this._findEntityHistoryFrame(ts),
        findCollisionHistoryFrame: (ts) => this._findCollisionHistoryFrame(ts),
        players: this.players,
        entities: this.entities,
        abilityCooldowns: this.abilityCooldowns,
        activeSummons: this.activeSummons,
      },
    });
  }

  private _getWorldObjectHalfExtents(worldObject: WorldObjectState): Vec3 {
    return getWorldObjectHalfExtents(worldObject, (value: unknown) => readFiniteNumber(value));
  }

  /**
   * Run one authoritative world-object intent.
   *
   * `now` is read from the server clock at the moment of handling, never from
   * the packet: the speed budget is `maxSpeed * elapsed`, and a client that
   * could choose its own `elapsed` would get an unbounded move for the price of
   * a single field in the JSON.
   */
  private _handleWorldObjectCommand(
    actor: PlayerState,
    command: Parameters<typeof executeWorldObjectCommand>[0]['command'],
    data: Record<string, unknown>,
  ): void {
    const accepted = executeWorldObjectCommand({
      store: this.worldObjectStore,
      actor,
      command,
      data,
      now: Date.now(),
      ports: createWorldObjectIntentPorts({
        distanceBetween: (left, right) => distance(left, right),
        isPositionValid: (position, radius, halfHeight) => this.collisionAuthority.isPositionValid(position, radius, undefined, halfHeight),
      }),
      broadcastAll: (message) => this._broadcastAll(message),
      syncCollider: (object) => this._syncWorldObjectCollider(object),
      onRejected: (reason) => {
        this.worldObjectCommandStats.rejected += 1;
        if (reason === 'held_by_other' || reason === 'invalid_position') {
          // The only two rejections worth a line per occurrence. The rest are
          // ordinary noise from a client that clicked slightly too late.
          console.warn('[GameSession] World-object intent rejected', { command, reason, playerId: actor.id, objectId: data.id });
        }
      },
    });

    if (accepted) {
      this.worldObjectCommandStats.accepted += 1;
    }
  }

  /** Keep the collision authority's view of an object aligned with the store. */
  private _syncWorldObjectCollider(object: ManagedWorldObject): void {
    const halfExtents = objectHalfExtents(object);
    this.collisionAuthority.upsertDynamicCollider(object.id, object.position, halfExtents);
  }

  /**
   * Place a rolled drop into the world and register its pickup state.
   *
   * The world object is server-owned from the moment it is created, which is
   * what stops a client from moving a corpse. That matters mechanically, not
   * just conceptually: a movable drop is a drop two players can drag apart
   * before either reaches it, and the cooldown then blocks the winner for
   * reasons they cannot see.
   */
  private _placeLootDrop(drop: {
    worldObjectId: string;
    itemId: string;
    quantity: number;
    position: Vec3;
    /** Legacy smith outcome (v1) */
    enhancementLevel?: number;
    isCorrupted?: boolean;
    affixes?: string[];
    sourceTableId?: string;
    /** Rolled/marketable identity (v2, server-derived at death) */
    version?: number;
    instanceId?: string;
    seed?: number;
    colorSeed?: number;
    rarity?: string;
    baseItemId?: string;
    gasAffixes?: Array<{ templateId: string; tier: number | string; rollMultiplier: number }>;
  }): void {
    const now = Date.now();
    const hasRolledIdentity =
      drop.version === 2
      || typeof drop.instanceId === 'string'
      || typeof drop.seed === 'number'
      || typeof drop.colorSeed === 'number'
      || typeof drop.rarity === 'string'
      || (Array.isArray(drop.gasAffixes) && drop.gasAffixes.length > 0);
    const metadata = (drop.enhancementLevel === undefined && !hasRolledIdentity)
      ? undefined
      : {
          ...(drop.enhancementLevel !== undefined ? { enhancementLevel: drop.enhancementLevel } : {}),
          ...(drop.isCorrupted !== undefined ? { isCorrupted: drop.isCorrupted } : {}),
          ...(drop.affixes !== undefined ? { affixes: [...drop.affixes] } : {}),
          ...(drop.sourceTableId !== undefined ? { sourceTableId: drop.sourceTableId } : {}),
          ...(hasRolledIdentity || drop.version !== undefined ? { version: drop.version ?? 2 } : {}),
          ...(typeof drop.instanceId === 'string' ? { instanceId: drop.instanceId } : {}),
          ...(typeof drop.seed === 'number' ? { seed: drop.seed } : {}),
          ...(typeof drop.colorSeed === 'number' ? { colorSeed: drop.colorSeed } : {}),
          ...(typeof drop.rarity === 'string' ? { rarity: drop.rarity } : {}),
          ...(typeof drop.baseItemId === 'string' ? { baseItemId: drop.baseItemId } : {}),
          ...(Array.isArray(drop.gasAffixes) && drop.gasAffixes.length > 0 ? { gasAffixes: drop.gasAffixes.map((e) => ({ ...e })) } : {}),
        };
    const worldObject = buildDropWorldObject(
      drop.worldObjectId,
      drop.itemId,
      drop.quantity,
      drop.position,
      now + PICKUP_COOLDOWN_MS,
      metadata,
    );

    this.worldObjects.withWriteMeta({ ownerPlayerId: null, serverAuthoritative: true }, () => {
      this.worldObjects.set(worldObject.id, worldObject);
    });
    this.dropPickupStore.registerDrop(
      worldObject.id,
      drop.itemId,
      drop.quantity,
      now,
      PICKUP_COOLDOWN_MS,
    );
    // NO COLLIDER, and this is a movement blocker, not decoration.
    //
    // `upsertDynamicCollider` feeds `CollisionAuthoritySystem.getMovementBlockingBoxes`,
    // and `isPositionValid` computes dx = dz = 0 for any candidate position inside
    // the box, so a drop-sized collider at the actor's own position (which is
    // where `_handleInventoryDrop` places it — the position is the server's
    // decision) makes every nearby candidate invalid: the player drops an item
    // and cannot walk away until they pick it back up. A corpse's drop did the
    // same to anyone within `PLAYER_COLLISION_RADIUS`.
    //
    // Nothing needs the collider: the pickup range check compares the actor to the
    // drop's POSITION, and the client creates the drop without a collider too — a
    // mismatch here would show the player standing inside an object the server
    // refuses to let them step out of.
    this._broadcastAll({ type: 'WORLD_OBJECT_PLACE', object: worldObject });
  }

  /**
   * Handle `inventory_drop`: consume the item and PLACE it, in that order, as one
   * server-authoritative operation.
   *
   * WHAT THIS REPLACES
   * ------------------
   * `InventoryManager.dropItem` only ever removed the row and saved the file. The
   * client was left to spawn the ground entity itself, and the client comment
   * claiming "a confirmed server drop already put the object in the world via
   * WORLD_OBJECT_PLACE" was not true of any code path. So a connected drop consumed
   * the item and put NOTHING anywhere — which is indistinguishable, to a player,
   * from a destroy button.
   *
   * WHY THE POSITION IS NOT TAKEN FROM THE CLIENT
   * ---------------------------------------------
   * The client knows where the camera was aiming, and accepting that number would
   * let anyone drop an item anywhere in the world — into a sealed vault, across a
   * wall, on a table four rooms away. The drop lands at the ACTOR's own position
   * instead. The client's aim still decides the cosmetic ray the ghost follows;
   * the server decides where the item actually is, which is the only arrangement in
   * which the pickup range check means anything.
   *
   * ORDER, AND WHY IT IS NOT THE OTHER WAY ROUND
   * ---------------------------------------------
   * Consume, then place. Placing first and failing to consume would spawn a free
   * item; consuming first and failing to place would be a delete. Only the first
   * ordering is safe, and it is safe because `_placeLootDrop` cannot fail — the id
   * is generated here and the store write is unconditional.
   */
  private _handleInventoryDrop(actor: PlayerState, data: Record<string, unknown>): void {
    const instanceId = typeof data.instanceId === 'string' ? data.instanceId.trim() : '';
    if (!instanceId) return;

    // Read BEFORE consuming. `dropItem` returns `{ ok, reason, inventory }` and no
    // description of what it removed, so the itemId and quantity have to come from
    // the player's own inventory while the row is still there.
    const inventoryId = this.inventoryIdFor(actor.id);
    const before = inventoryManager.get(inventoryId);
    const item = before?.items.find((i) => i.instanceId === instanceId);
    if (!item) {
      this._sendTo(actor.ws, { type: 'INVENTORY_ERROR', reason: 'Item instance not found' });
      this._sendTo(actor.ws, { type: 'INVENTORY_SYNC', inventory: inventoryManager.getOrCreate(inventoryId) });
      return;
    }

    const itemId = item.itemId;
    const quantity = Math.max(1, Math.trunc(item.quantity ?? 1));

    // The smith roll rides OUT with the drop. Without this a +12 corrupted weapon
    // dropped by hand lands as a plain stackable and is credited through `givePlain`
    // on pickup, so the roll is gone for good — the same silent loss
    // `ServerInventoryWriter` exists to prevent, reached by a different door. The
    // mob-kill path has always forwarded it; this is the hand-drop path catching up.
    const instanceMetadata = sanitizeCreditedItemMetadata(item.metadata);

    const result = inventoryManager.dropItem(inventoryId, instanceId);
    if (!result.ok) {
      this._sendTo(actor.ws, { type: 'INVENTORY_ERROR', reason: result.reason });
      this._sendTo(actor.ws, { type: 'INVENTORY_SYNC', inventory: result.inventory });
      return;
    }

    // Where the item IS, as opposed to where it was aimed.
    const position: Vec3 = {
      x: actor.position.x,
      y: actor.position.y,
      z: actor.position.z,
    };

    this._placeLootDrop({
      worldObjectId: this._nextWorldObjectId(actor.id),
      itemId,
      quantity,
      position,
      // `undefined` rather than a spread, because `buildDropWorldObject` treats an
      // absent level and `enhancementLevel: 0` as different things: the first is a
      // stackable plain item, the second is a distinct +0 instance.
      ...(instanceMetadata ?? {}),
    });

    this._sendTo(actor.ws, { type: 'INVENTORY_SYNC', inventory: result.inventory });
  }

  /**
   * Handle `item_pickup_intent`.
   *
   * The credit port is the important part: it is a no-op returning false until
   * the server has an inventory writer. Returning false means the drop is NOT
   * consumed, so a pickup that cannot be honoured leaves the loot on the ground
   * rather than deleting it. The player is told why, which is the difference
   * between "the game ate my drop" and "loot pickup is not wired to the server
   * inventory yet".
   */
  /**
   * The player's toolbar pin arrangement, as a server fact.
   *
   * BEFORE: `ToolbarSystem` kept a `Map` in client RAM. It was the last piece of
   * loadout state the server did not own, which meant the hotbar reset to inventory
   * order on every reconnect — a "cosmetic" detail that quietly determines which
   * slot your best gun is on when a fight starts.
   *
   * The whole map arrives, not a delta: the client owns the arrangement while the
   * player drags it, it knows the complete state, and "unpin everything" has no
   * expression as a single-pin message.
   *
   * Validation is entirely `setToolbarPins`'s — bad slot keys, non-instance values,
   * one instance in two slots, and a pin on an item the player does not hold are all
   * dropped there, not filtered here. Filtering twice is how the two copies drift.
   * A refused pin therefore does not fail the whole request: the client's optimistic
   * map is replaced by the sync that follows, so a pin the server would not take
   * visibly reverts instead of silently disagreeing.
   */
  private _handleToolbarPins(actor: PlayerState, data: Record<string, unknown>): void {
    const raw = (data as { pins?: unknown }).pins;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      // Not an error worth a dedicated message: the client always sends an object,
      // and a malformed one is replaced by the sync below either way.
      this._sendTo(actor.ws, { type: 'INVENTORY_SYNC', inventory: inventoryManager.getOrCreate(this.inventoryIdFor(actor.id)) });
      return;
    }

    inventoryManager.setToolbarPins(this.inventoryIdFor(actor.id), raw);
    // The answer rides on the ordinary inventory sync rather than a new message
    // type: the pins ARE part of the inventory document now, so a second channel
    // carrying them would be a second source of truth for one fact.
    this._sendTo(actor.ws, { type: 'INVENTORY_SYNC', inventory: inventoryManager.getOrCreate(this.inventoryIdFor(actor.id)) });
  }

  // ── W8: Bank ─────────────────────────────────────────────────────────────
  private _handleBankDeposit(playerId: string, itemId: string, count: number): { ok: boolean; reason?: string } {
    const player = this.players.get(playerId);
    const invId = this.inventoryIdFor(playerId);
    // Commit the bank only after the inventory move succeeds — see bankTransfer.
    // The old code "reverted" against the un-mutated pre-deposit state and
    // deleted pre-existing bank items of the same id.
    const transfer = depositFromInventory(this.bankState, inventoryManager, invId, playerId, itemId, count);
    if (!transfer.ok) {
      if (player?.ws) this._sendTo(player.ws, { type: 'BANK_RESULT', ok: false, reason: transfer.reason });
      return { ok: false, reason: transfer.reason };
    }
    this.bankState = transfer.bankState;
    if (player?.ws) {
      this._sendTo(player.ws, { type: 'BANK_RESULT', ok: true, slot: transfer.slot });
      this._sendTo(player.ws, { type: 'BANK_STATE', slots: getSlots(this.bankState, playerId) });
      this._sendTo(player.ws, { type: 'INVENTORY_SYNC', inventory: inventoryManager.getOrCreate(invId) });
    }
    return { ok: true };
  }

  private _handleBankWithdraw(playerId: string, itemId: string, count: number): { ok: boolean; reason?: string } {
    const player = this.players.get(playerId);
    const invId = this.inventoryIdFor(playerId);
    // Commit the bank only after the inventory grant succeeds — see bankTransfer.
    // The old code "reverted" against the un-mutated pre-withdraw state and
    // deposited the stack a second time, duplicating it.
    const transfer = withdrawToInventory(this.bankState, inventoryManager, invId, playerId, itemId, count);
    if (!transfer.ok) {
      if (player?.ws) this._sendTo(player.ws, { type: 'BANK_RESULT', ok: false, reason: transfer.reason });
      return { ok: false, reason: transfer.reason };
    }
    this.bankState = transfer.bankState;
    if (player?.ws) {
      this._sendTo(player.ws, { type: 'BANK_RESULT', ok: true, slot: transfer.slot });
      this._sendTo(player.ws, { type: 'BANK_STATE', slots: getSlots(this.bankState, playerId) });
      this._sendTo(player.ws, { type: 'INVENTORY_SYNC', inventory: inventoryManager.getOrCreate(invId) });
    }
    return { ok: true };
  }

  private _handleBankState(playerId: string): void {
    const player = this.players.get(playerId);
    if (!player?.ws) return;
    this._sendTo(player.ws, { type: 'BANK_STATE', slots: getSlots(this.bankState, playerId) });
  }

  // ── W8: Player trading ───────────────────────────────────────────────────
  private _handleTradeOffer(fromPlayerId: string, toPlayerId: string, offeredItems: readonly TradeOfferedItem[], requestedItems: readonly TradeOfferedItem[]): { ok: boolean; reason?: string; tradeId?: string } {
    const tradeId = `trade_${fromPlayerId}_${toPlayerId}_${Date.now()}`;
    const { result, nextState } = createTrade(this.tradeState, tradeId, fromPlayerId, toPlayerId, offeredItems, requestedItems);
    if (!result.ok) {
      const player = this.players.get(fromPlayerId);
      if (player?.ws) this._sendTo(player.ws, { type: 'TRADE_RESULT', ok: false, reason: result.reason });
      return { ok: false, reason: result.reason };
    }
    this.tradeState = nextState;
    const toPlayer = this.players.get(toPlayerId);
    if (toPlayer?.ws) this._sendTo(toPlayer.ws, { type: 'TRADE_OFFER', trade: result.trade });
    const fromPlayer = this.players.get(fromPlayerId);
    if (fromPlayer?.ws) this._sendTo(fromPlayer.ws, { type: 'TRADE_OFFER', trade: result.trade });
    return { ok: true, tradeId };
  }

  private _handleTradeAccept(playerId: string, tradeId: string): { ok: boolean; reason?: string } {
    const { result, nextState } = acceptTrade(this.tradeState, tradeId, this.tradePorts);
    if (!result.ok) {
      const player = this.players.get(playerId);
      if (player?.ws) this._sendTo(player.ws, { type: 'TRADE_RESULT', ok: false, reason: result.reason, trade: result.trade });
      return { ok: false, reason: result.reason };
    }
    this.tradeState = nextState;
    const trade = result.trade!;
    for (const pid of [trade.fromPlayerId, trade.toPlayerId]) {
      const p = this.players.get(pid);
      if (p?.ws) {
        this._sendTo(p.ws, { type: 'TRADE_RESULT', ok: true, trade });
        this._sendTo(p.ws, { type: 'INVENTORY_SYNC', inventory: inventoryManager.getOrCreate(this.inventoryIdFor(pid)) });
      }
    }
    return { ok: true };
  }

  private _handleTradeDecline(playerId: string, tradeId: string): { ok: boolean; reason?: string } {
    const { result, nextState } = declineTrade(this.tradeState, tradeId);
    if (!result.ok) return { ok: false, reason: result.reason };
    this.tradeState = nextState;
    const trade = result.trade!;
    for (const pid of [trade.fromPlayerId, trade.toPlayerId]) {
      const p = this.players.get(pid);
      if (p?.ws) this._sendTo(p.ws, { type: 'TRADE_RESULT', ok: true, trade });
    }
    return { ok: true };
  }

  private _handleTradeCancel(playerId: string, tradeId: string): { ok: boolean; reason?: string } {
    const { result, nextState } = cancelTrade(this.tradeState, tradeId);
    if (!result.ok) return { ok: false, reason: result.reason };
    this.tradeState = nextState;
    const trade = result.trade!;
    for (const pid of [trade.fromPlayerId, trade.toPlayerId]) {
      const p = this.players.get(pid);
      if (p?.ws) this._sendTo(p.ws, { type: 'TRADE_RESULT', ok: true, trade });
    }
    return { ok: true };
  }

  // ── W3: Caravan (server-authoritative Silkroad convoy) ───────────────────
  //
  // The client predicts wagon movement (CaravanSystem.advanceConvoy) and
  // reports discrete events. The server validates each one and owns the
  // authoritative convoy: ownership, the waypoint chain order, wagon HP and
  // arrival. Every command is fail-closed — an unknown convoy, a non-owner, or
  // an out-of-order waypoint is ignored, never applied.
  private _caravanBroadcast(convoy: CaravanInstance): void {
    this._broadcastAll({
      type: 'CARAVAN_STATE',
      convoyId: convoy.id,
      ownerId: convoy.ownerId,
      state: convoy.state,
      currentWaypointIndex: convoy.currentWaypointIndex,
      wagonHp: convoy.wagonHp,
      wagonMaxHp: convoy.wagonMaxHp,
      contestedBy: convoy.contestedBy,
      x: convoy.x,
      z: convoy.z,
    });
  }

  private _handleCaravanStart(playerId: string, convoyId: string, waypointId: string): void {
    if (this.caravans.has(convoyId)) return;
    const waypoint = resolveWaypointById(waypointId || 'castle_gate');
    if (!waypoint) return;
    // The King gates departures: a convoy may only be STARTED at castle_gate.
    if (waypoint.id !== 'castle_gate') {
      const p = this.players.get(playerId);
      if (p?.ws) this._sendTo(p.ws, { type: 'CARAVAN_RESULT', ok: false, reason: 'wrong_departure_point' });
      return;
    }
    const convoy: CaravanInstance = {
      id: convoyId,
      ownerId: playerId,
      seats: { 0: playerId },
      state: 'idle',
      currentWaypointIndex: 0,
      wagonHp: DEFAULT_WAGON_STATS.maxHp,
      wagonMaxHp: DEFAULT_WAGON_STATS.maxHp,
      contestedBy: null,
      contestedSince: null,
      x: waypoint.x,
      z: waypoint.z,
      vx: 0,
      vz: 0,
      updatedAt: Date.now(),
    };
    this.caravans.set(convoyId, convoy);
    this._caravanBroadcast(convoy);
  }

  private _handleCaravanWaypoint(playerId: string, convoyId: string, waypointId: string): void {
    const convoy = this.caravans.get(convoyId);
    if (!convoy || convoy.ownerId !== playerId) return;
    if (convoy.state !== 'idle' && convoy.state !== 'moving') return;
    // Validate the claimed waypoint is the next one in the authored chain. A
    // client cannot skip ahead or teleport the wagon.
    const next = CARAVAN_ROUTE_WAYPOINTS[convoy.currentWaypointIndex + 1];
    if (!next || next.id !== waypointId) return;
    convoy.currentWaypointIndex += 1;
    convoy.x = next.x;
    convoy.z = next.z;
    convoy.state = 'moving';
    convoy.updatedAt = Date.now();
    this._caravanBroadcast(convoy);
  }

  private _handleCaravanAttack(playerId: string, convoyId: string, damage: number): void {
    const convoy = this.caravans.get(convoyId);
    if (!convoy) return;
    if (convoy.ownerId === playerId) return; // cannot attack your own wagon
    if (convoy.state !== 'moving' && convoy.state !== 'contested') return;
    const applied = Math.max(0, Math.min(Math.floor(damage), convoy.wagonHp));
    if (applied <= 0) return;
    convoy.wagonHp -= applied;
    convoy.updatedAt = Date.now();
    if (convoy.wagonHp <= 0) {
      convoy.state = 'broken';
      convoy.contestedBy = playerId;
      this._caravanBroadcast(convoy);
      this._broadcastAll({
        type: 'CARAVAN_RESOLVED',
        convoyId,
        ownerId: convoy.ownerId,
        state: 'broken',
        wagonHp: 0,
        wagonMaxHp: convoy.wagonMaxHp,
      });
      return;
    }
    convoy.state = 'contested';
    convoy.contestedBy = playerId;
    convoy.contestedSince = Date.now();
    this._caravanBroadcast(convoy);
  }

  private _handleCaravanLoot(playerId: string, convoyId: string): void {
    const convoy = this.caravans.get(convoyId);
    if (!convoy || convoy.state !== 'broken') return;
    const gold = Math.floor(convoy.wagonMaxHp * 4);
    const looter = this.players.get(playerId);
    if (looter?.ws) {
      this._sendTo(looter.ws, { type: 'CARAVAN_LOOT', convoyId, gold, x: convoy.x, z: convoy.z });
    }
    this.caravans.delete(convoyId);
    this._broadcastAll({ type: 'CARAVAN_RESOLVED', convoyId, ownerId: convoy.ownerId, state: 'broken' });
  }

  private _handleCaravanArrived(playerId: string, convoyId: string): void {
    const convoy = this.caravans.get(convoyId);
    if (!convoy || convoy.ownerId !== playerId) return;
    if (convoy.state === 'broken') return;
    // Only an intact wagon that reached the terminal waypoint may "arrive".
    if (!isRouteComplete(convoy.currentWaypointIndex)) {
      const p = this.players.get(playerId);
      if (p?.ws) this._sendTo(p.ws, { type: 'CARAVAN_RESULT', ok: false, reason: 'route_incomplete' });
      return;
    }
    const owner = this.players.get(playerId);
    // E4: everyone aboard an intact wagon that reaches the destination is paid
    // — driver and passengers alike — plus reputation for the convoy run.
    const aboard = Object.values(convoy.seats).filter((pid): pid is string => !!pid);
    const rewardGold = DEFAULT_WAGON_STATS.cargoGold;
    const rewardXp = DEFAULT_WAGON_STATS.cargoXp;
    for (const passengerId of aboard) {
      const passenger = this.players.get(passengerId);
      if (passenger?.ws) {
        this._sendTo(passenger.ws, {
          type: 'CARAVAN_LOOT',
          convoyId,
          gold: rewardGold,
          xp: passengerId === playerId ? rewardXp : 0,
          x: convoy.x,
          z: convoy.z,
        });
      }
      // Convoy reputation (E4): persists beyond the session as the player's
      // caravan standing; kept server-side so it cannot be client-forged.
      const key = `convoy_rep_${passengerId}`;
      this.convoyReputation.set(key, (this.convoyReputation.get(key) ?? 0) + (passengerId === playerId ? 200 : 100));
    }
    this.caravans.delete(convoyId);
    this._broadcastAll({
      type: 'CARAVAN_RESOLVED',
      convoyId,
      ownerId: convoy.ownerId,
      state: 'arrived',
      wagonHp: convoy.wagonHp,
      wagonMaxHp: convoy.wagonMaxHp,
    });
  }

  /** E5: the character backing a session player (one character per session). */
  private _sessionCharacter(playerId: string): { characterId: string; name: string } | null {
    const player = this.players.get(playerId);
    if (!player || !player.characterId) return null;
    return { characterId: player.characterId, name: player.name };
  }

  /** E5: push the full guild snapshot to every online member of a guild. */
  private _broadcastGuildSnapshot(guildId: string, excludeActorId?: string): void {
    const guild = sqliteAccountDatabase.findGuild(guildId);
    if (!guild) return;
    const members = sqliteAccountDatabase.findMembersByGuild(guildId).map((m) => ({
      characterId: m.characterId, id: m.characterId, name: m.characterName, rank: m.rank,
      joinedAt: m.joinedAt, contributedXp: m.contributedXp, contributedGold: m.contributedGold,
    }));
    const vault = sqliteAccountDatabase.findVaultByGuild(guildId).map((v) => ({
      slot: v.slot, itemId: v.itemId, itemName: v.itemName, quantity: v.quantity,
      depositedBy: v.depositedBy, depositedAt: v.depositedAt,
    }));
    const payload = {
      type: 'GUILD_STATE',
      guild: {
        id: guild.id, name: guild.name, tag: guild.tag, createdBy: guild.createdBy,
        createdAt: guild.createdAt, level: guild.level, xp: guild.xp,
        maxMembers: guild.maxMembers, bannerColor: guild.bannerColor,
      },
      members, vault,
    } as const;
    for (const m of members) {
      if (m.characterId === excludeActorId) continue;
      const player = [...this.players.values()].find((p) => p.characterId === m.characterId);
      if (player?.ws) this._sendTo(player.ws, payload);
    }
  }

  /**
   * E4: bandit ambushes roll against moving convoys outside settlements.
   * Deterministic (seeded RNG), server-owned: clients only get the broadcast
   * after the mobs are already spawned.
   */
  private _tickCaravans(now: number): void {
    for (const convoy of this.caravans.values()) {
      if (convoy.state !== 'moving') continue;
      const nextAmbush = this.caravanAmbushAt.get(convoy.id) ?? now + 15000;
      if (now < nextAmbush) continue;
      this.caravanAmbushAt.set(convoy.id, now + 15000 + Math.floor(this.frontierMobRandom() * 30000));
      const waypoint = CARAVAN_ROUTE_WAYPOINTS[convoy.currentWaypointIndex];
      if (waypoint?.settlement) continue;
      const archetype =
        PACK_ARCHETYPES_BY_ID.get('pack_bandit') ??
        PACK_ARCHETYPES_BY_ID.get('pack_common_mid') ??
        PACK_ARCHETYPES_BY_ID.get('pack_elite');
      if (!archetype) continue;
      const count = 2 + Math.floor(this.frontierMobRandom() * 2);
      for (let i = 0; i < count; i += 1) {
        const angle = this.frontierMobRandom() * Math.PI * 2;
        const radius = 8 + this.frontierMobRandom() * 12;
        this.frontierPackRuntime.spawnAuthoredMob(
          archetype.id,
          { x: convoy.x + Math.cos(angle) * radius, y: 0, z: convoy.z + Math.sin(angle) * radius },
          'caravan_ambush',
          1,
          false,
        );
      }
      this._broadcastAll({
        type: 'CARAVAN_AMBUSH',
        convoyId: convoy.id,
        x: convoy.x,
        z: convoy.z,
        banditCount: count,
      });
    }
  }

  // ── W8: Gathering ────────────────────────────────────────────────────────
  private _handleGather(playerId: string, nodeId: string): { ok: boolean; reason?: string; yields?: readonly { itemId: string; count: number }[] } {
    const player = this.players.get(playerId);
    // E3: the node must be a place the player is actually standing at. The
    // shared `gather` proves cooldown/level/night; the SESSION proves place,
    // because only it knows where the player is.
    const node = getNode(this.gatheringState, nodeId);
    if (node && player) {
      const dx = player.position.x - node.x;
      const dz = player.position.z - node.z;
      if (dx * dx + dz * dz > 100) {
        if (player.ws) this._sendTo(player.ws, { type: 'GATHER_RESULT', ok: false, reason: 'too-far' });
        return { ok: false, reason: 'too-far' };
      }
    }
    const { result, nextState } = gather(
      this.gatheringState,
      playerId,
      nodeId,
      Date.now(),
      this.timeOfDaySystem.getState().timeOfDay,
    );
    if (!result.ok) {
      if (player?.ws) this._sendTo(player.ws, { type: 'GATHER_RESULT', ok: false, reason: result.reason });
      return { ok: false, reason: result.reason };
    }
    this.gatheringState = nextState;
    const invId = this.inventoryIdFor(playerId);
    for (const y of result.yields) {
      inventoryManager.giveItem(invId, y.itemId, y.count);
    }
    if (player?.ws) {
      this._sendTo(player.ws, { type: 'GATHER_RESULT', ok: true, yields: result.yields, xpGained: result.xpGained, level: result.level });
      this._sendTo(player.ws, { type: 'INVENTORY_SYNC', inventory: inventoryManager.getOrCreate(invId) });
    }
    return { ok: true, yields: result.yields };
  }

  // ── W8: Bestiary ─────────────────────────────────────────────────────────
  private _getBestiaryState(playerId: string): BestiaryState {
    let s = this.bestiaryStates.get(playerId);
    if (!s) {
      s = createBestiaryState();
      this.bestiaryStates.set(playerId, s);
    }
    return s;
  }

  private _handleBestiarySight(playerId: string, variantId: string): void {
    // Guard, don't cast: `as any` skipped the only validation in the path and
    // fed an arbitrary client string to a function typed to a known-variant
    // union. An unknown variant is ignored here rather than typed over.
    if (!isBestiaryVariantId(variantId)) return;
    const state = this._getBestiaryState(playerId);
    const next = onFirstSight(state, variantId);
    this.bestiaryStates.set(playerId, next);
    if (next !== state) {
      const player = this.players.get(playerId);
      if (player?.ws) this._sendTo(player.ws, { type: 'BESTIARY_UNLOCK', variantId });
    }
  }

  private _handleBestiaryKill(playerId: string, variantId: string): void {
    if (!isBestiaryVariantId(variantId)) return;
    const state = this._getBestiaryState(playerId);
    const next = onFirstKill(state, variantId);
    this.bestiaryStates.set(playerId, next);
    if (next !== state) {
      const player = this.players.get(playerId);
      if (player?.ws) this._sendTo(player.ws, { type: 'BESTIARY_UNLOCK', variantId });
    }
  }

  private _handleBestiaryState(playerId: string): void {
    const player = this.players.get(playerId);
    if (!player?.ws) return;
    const state = this._getBestiaryState(playerId);
    this._sendTo(player.ws, { type: 'BESTIARY_STATE', unlocked: [...state.unlocked] });
  }

  // ── W8: Social lists ─────────────────────────────────────────────────────
  /**
   * Push the caller's full social list.
   *
   * The SINGLE way the client learns about a mutation: add, remove and the
   * explicit `social_state` all end here. Sending the whole list rather than a
   * per-action delta is deliberate — a delta has to be folded by the client,
   * and "added" vs "removed" read identically through a result envelope unless
   * the client re-derives the operation from the payload. The list is tiny and
   * the server is the only owner of it, so replacing wholesale removes the
   * whole class of "the client and server disagree about one entry" bugs.
   */
  private _sendSocialState(playerId: string): void {
    const player = this.players.get(playerId);
    if (!player?.ws) return;
    this._sendTo(player.ws, { type: 'SOCIAL_STATE', entries: listEntries(this.socialListState, playerId) });
  }

  private _sendSocialError(playerId: string, reason: string): void {
    const player = this.players.get(playerId);
    if (player?.ws) this._sendTo(player.ws, { type: 'SOCIAL_RESULT', ok: false, reason });
  }

  private _handleSocialAddFriend(playerId: string, friendId: string, note?: string): { ok: boolean; reason?: string } {
    const result = addFriend(this.socialListState, playerId, friendId, Date.now(), note);
    if (!result.ok) {
      this._sendSocialError(playerId, result.reason);
      return { ok: false, reason: result.reason };
    }
    this.socialListState = result.nextState;
    this._sendSocialState(playerId);
    return { ok: true };
  }

  private _handleSocialAddIgnore(playerId: string, targetId: string): { ok: boolean; reason?: string } {
    const result = addIgnore(this.socialListState, playerId, targetId, Date.now());
    if (!result.ok) {
      this._sendSocialError(playerId, result.reason);
      return { ok: false, reason: result.reason };
    }
    this.socialListState = result.nextState;
    this._sendSocialState(playerId);
    return { ok: true };
  }

  private _handleSocialRemoveFriend(playerId: string, friendId: string): { ok: boolean; reason?: string } {
    const result = removeFriend(this.socialListState, playerId, friendId);
    if (!result.ok) {
      this._sendSocialError(playerId, result.reason);
      return { ok: false, reason: result.reason };
    }
    this.socialListState = result.nextState;
    this._sendSocialState(playerId);
    return { ok: true };
  }

  private _handleSocialRemoveIgnore(playerId: string, targetId: string): { ok: boolean; reason?: string } {
    const result = removeIgnore(this.socialListState, playerId, targetId);
    if (!result.ok) {
      this._sendSocialError(playerId, result.reason);
      return { ok: false, reason: result.reason };
    }
    this.socialListState = result.nextState;
    this._sendSocialState(playerId);
    return { ok: true };
  }

  private _handleSocialState(playerId: string): void {
    this._sendSocialState(playerId);
  }

  // ── W8: Social mechanics activation ──────────────────────────────────────
  private _handleSocialMechanicActivate(playerId: string, mechanicId: string, x: number, z: number): { ok: boolean; reason?: string } {
    if (!isValidSocialMechanicId(mechanicId)) {
      const player = this.players.get(playerId);
      if (player?.ws) this._sendTo(player.ws, { type: 'SOCIAL_MECHANIC_RESULT', ok: false, reason: 'Unknown mechanic' });
      return { ok: false, reason: 'Unknown mechanic' };
    }
    const mech = resolveSocialMechanic(mechanicId as SocialMechanicId)!;
    const now = Date.now();
    let cdMap = this.socialMechanicCooldowns.get(playerId);
    if (!cdMap) { cdMap = new Map(); this.socialMechanicCooldowns.set(playerId, cdMap); }
    const until = cdMap.get(mechanicId) ?? 0;
    if (now < until) {
      const player = this.players.get(playerId);
      if (player?.ws) this._sendTo(player.ws, { type: 'SOCIAL_MECHANIC_RESULT', ok: false, reason: 'On cooldown' });
      return { ok: false, reason: 'On cooldown' };
    }
    cdMap.set(mechanicId, now + mech.cooldownSeconds * 1000);
    this._broadcastAll({ type: 'SOCIAL_MECHANIC_ACTIVATED', mechanicId, playerId, x, z, range: mech.range, durationSeconds: mech.durationSeconds, visualEffect: mech.visualEffect, audioSting: mech.audioSting });
    const player = this.players.get(playerId);
    if (player?.ws) this._sendTo(player.ws, { type: 'SOCIAL_MECHANIC_RESULT', ok: true, cooldownUntil: cdMap.get(mechanicId) });
    return { ok: true };
  }

  private _handleItemPickupIntent(actor: PlayerState, data: Record<string, unknown>): void {
    const dropId = typeof data.id === 'string' ? data.id.trim() : '';
    if (!dropId) return;

    const result = resolveItemPickup({
      store: this.dropPickupStore,
      actor,
      request: { playerId: actor.id, dropId, now: Date.now() },
      isDrop: (worldObjectId) => this.dropPickupStore.getDrop(worldObjectId) !== undefined,
      getDropPosition: (worldObjectId) => this.worldObjects.get(worldObjectId)?.position ?? null,
      distanceBetween: (left, right) => distance(left, right),
      // Phase 4, previously the last missing switch: this was `() => false`,
      // which is why every drop spawned, replicated, and stayed on the ground.
      //
      // It stayed on the ground because `resolveItemPickup` consumes a drop ONLY
      // after this returns true — the stub made "cannot pick up loot" the
      // failure mode instead of "loot vanishes", which is the correct direction
      // to fail while the feature is being built.
      //
      // Note what is NOT threaded through here: the smith roll happened
      // upstream in `_placeLootDrop`, and its outcome reached the drop as a
      // world-object component. This port receives the persisted metadata; it
      // never accepts an `enhancementLevel` from the client, because the client
      // does not know it and a client that could send it would be handing
      // itself +12 scrap weapons.
      creditItem: (playerId, itemId, quantity) => this._creditItemToPlayer(
        playerId,
        itemId,
        quantity,
        this._readDropMetadata(dropId),
      ),
    });

    if (!result.accepted) {
      this._sendTo(actor.ws, {
        type: 'ITEM_PICKUP_REJECTED',
        dropId,
        reason: result.reason,
        availableAt: result.availableAt ?? null,
      });
      if (result.reason === 'drop_not_found' || result.reason === 'on_cooldown' || result.reason === 'credit_failed') {
        console.log('[GameSession] Pickup refused', { dropId, playerId: actor.id, reason: result.reason });
      }
      return;
    }

    // Reached only once a credit port exists and reported success.
    this.worldObjects.delete(dropId);
    this.dropPickupStore.forgetDrop(dropId);
    this.collisionAuthority.removeDynamicCollider(dropId);
    this._broadcastAll({ type: 'WORLD_OBJECT_REMOVE', id: dropId });
    // The credit landed in the SERVER's inventory, and the client did not grant it
    // locally: `InventoryPickupService` only takes the local path for drops the
    // server has never heard of, precisely so a server-credited item is not
    // minted twice. Which means this sync is the ONLY thing that puts the item in
    // the picker's bag.
    //
    // It was not sent, so a confirmed pickup removed the drop, showed "collected",
    // and left the grid unchanged until some unrelated mutation happened to push a
    // sync. The server had the item the whole time. Entity data and world state
    // disagreeing while the log looks clean is the failure this whole transport
    // work exists to end, one layer further in.
    this._sendTo(actor.ws, { type: 'INVENTORY_SYNC', inventory: inventoryManager.getOrCreate(this.inventoryIdFor(actor.id)) });
    this._sendTo(actor.ws, {
      type: 'ITEM_PICKUP_CONFIRMED',
      dropId,
      itemId: result.itemId,
      quantity: result.quantity,
    });
  }

  /**
   * Read a placed drop's persisted metadata for the inventory writer.
   *
   * Reads the world object's own metadata rather than a side table, so there is
   * one record of what a drop is. A side table would be a second truth, and the
   * two would disagree the moment a drop is rebuilt or re-synced.
   *
   * Every field is validated here rather than trusted. The metadata is
   * server-written, but it round-trips through the snapshot, so a value that
   * survived the wire is not automatically a value worth crediting.
   */
  private _readDropMetadata(dropId: string): CreditedItemMetadata | undefined {
    return sanitizeCreditedItemMetadata(this.worldObjects.get(dropId)?.metadata);
  }

  /**
   * Eligibility snapshot for one player: server-side level + allocation +
   * archetype, for `ServerTomeService`. Allocation is sanitized through the
   * shared parser (an unreadable allocation closes attribute gates rather
   * than trusting raw session bytes); level is the session record the server
   * itself maintains from the character row and XP awards.
   */
  private _tomePlayerSnapshot(playerId: string): TomePlayerSnapshot {
    const player = this.players.get(playerId);
    const allocation = sanitizeFrontierAllocation(player?.allocation)
      ?? { strength: 0, dexterity: 0, vitality: 0, energy: 0 };
    const rawArchetype = player?.frontierArchetypeId;
    const archetypeId: FrontierArchetypeId | undefined =
      typeof rawArchetype === 'string' && rawArchetype in FRONTIER_ARCHETYPES
        ? (rawArchetype as FrontierArchetypeId)
        : undefined;
    return { level: player?.level ?? 1, allocation, archetypeId };
  }

  /** Push the player's current inventory after a tome mutation changed an instance. */
  private _syncInventoryTo(playerId: string): void {
    const player = this.players.get(playerId);
    if (!player) return;
    this._sendTo(player.ws, { type: 'INVENTORY_SYNC', inventory: inventoryManager.getOrCreate(this.inventoryIdFor(playerId)) });
  }

  /**
   * Credit a picked-up item into the player's server inventory.
   *
   * Returns false on every failure, and the caller does not consume the drop.
   * That ordering is load-bearing: a full grid, an unknown item, or an
   * out-of-range enhancement level all leave the loot on the ground where it
   * can be retried after the player frees a slot, rather than deleting it.
   */
  private _creditItemToPlayer(
    playerId: string,
    itemId: string,
    quantity: number,
    metadata: CreditedItemMetadata | undefined,
  ): boolean {
    // Mint per-instance payloads the credit itself does not know about: a
    // fresh tome state for tome drops, a rolled skin seed for weapons. One
    // mint site (ServerTomeService) so no credit path can produce a
    // stateless tome or a skinless weapon by forgetting to ask.
    const enrichedMetadata = this._tomeService.prepareCreditMetadata(itemId, metadata);
    return creditItem({ playerId, itemId, quantity, metadata: enrichedMetadata }, {
      givePlain: (id, item, qty) => inventoryManager.giveItem(this.inventoryIdFor(id), item, qty),
      giveInstance: (id, item, qty, bag) =>
        inventoryManager.giveInstance(this.inventoryIdFor(id), item, qty, bag as unknown as Record<string, unknown>),
    });
  }

  /**
   * The gold ports, wired once.
   *
   * `get()` and NOT `getOrCreate()`, and that is a deliberate asymmetry with
   * every other inventory read in this file. `getOrCreate` seeds a default kit
   * for an id it has never seen and caches it, so using it here would mean asking
   * "how much gold does this player have" could CREATE a phantom inventory for a
   * player who has never connected — and then price that phantom as a real one.
   * `get` returns `null` for an unloaded player, and `getGoldBalance` reports that
   * as `known: false` rather than as zero.
   *
   * A `null` here is the fail-closed direction: `canAfford` refuses, so an
   * unreadable player is never treated as a rich one.
   */
  private readonly goldPorts: GoldBalancePorts = {
    getInventory: (playerId) => inventoryManager.get(this.inventoryIdFor(playerId)),
    removeItem: (playerId, itemId, quantity) =>
      inventoryManager.removeItem(this.inventoryIdFor(playerId), itemId, quantity).ok,
    addItem: (playerId, itemId, quantity) =>
      inventoryManager.giveItem(this.inventoryIdFor(playerId), itemId, quantity).ok,
  };

  private readonly tradePorts: TradePorts = {
    hasItems: (playerId, items) => {
      const inv = inventoryManager.get(this.inventoryIdFor(playerId));
      if (!inv) return false;
      return items.every((item) => {
        const total = inv.items.filter((i) => i.itemId === item.itemId).reduce((s, i) => s + (i.quantity || 0), 0);
        return total >= item.count;
      });
    },
    applyDelta: (playerId, delta) => {
      const inventoryId = this.inventoryIdFor(playerId);
      for (const d of delta) {
        if (d.count > 0) {
          const res = inventoryManager.giveItem(inventoryId, d.itemId, d.count);
          if (!res.ok) return false;
        } else if (d.count < 0) {
          const res = inventoryManager.removeItem(inventoryId, d.itemId, -d.count);
          if (!res.ok) return false;
        }
      }
      this._sendTo(this.players.get(playerId)?.ws as WebSocket, { type: 'INVENTORY_SYNC', inventory: inventoryManager.getOrCreate(inventoryId) });
      return true;
    },
  };

  /**
   * Apply plus-tier steps to the player's HELD weapon.
   *
   * A step is not an item and not a number on the player: the weapon system owns
   * the plus ladder and decides what a step means for the weapon in hand. So this
   * refuses when there is no held weapon, rather than banking the step somewhere
   * and hoping it is applied later.
   *
   * The refusal is deliberate and worth stating, because the alternative is a
   * player who drops their weapon, claims a quest, gets nothing, and has no way
   * to tell that apart from a quest whose reward failed. Banking would also make
   * "how many steps do I have" a second, invisible balance that disagrees with
   * the weapon's actual tier.
   *
   * `FrontierSmithRoll.getPlusBand` is the band table if this ever needs to
   * report which band a step falls in; it is deliberately NOT consulted here,
   * because a quest reward is a flat grant and not a roll.
   */
  private _grantPlusTierSteps(playerId: string, steps: number): boolean {
    const player = this.players.get(playerId);
    const heldWeaponId = player?.equipment?.[0];

    // The item's own enhancement level lives in the inventory grid's metadata, and
    // writing it is a per-instance operation: every weapon in the bag is a distinct
    // instance with its own level. `ServerInventoryWriter` refuses an out-of-range
    // level, so the ceiling is applied by the planner rather than discovered as a
    // refusal.
    //
    // `get` and not `getOrCreate`, for the same reason the gold ports use `get`:
    // asking "what may this reward upgrade" must never CREATE an inventory for a
    // player who has none.
    const inventory = inventoryManager.get(this.inventoryIdFor(playerId));
    const plan = planPlusTierStepGrant(inventory, heldWeaponId ?? null, steps);
    if (!plan.ok || plan.instanceId === null || plan.metadata === null) {
      return false;
    }

    // In place, on the SAME instance. `giveInstance` would have created a second
    // weapon, and cleaning that up afterwards is a `removeItem` that cannot tell
    // the two copies apart. The full bag is written, because `setInstanceMetadata`
    // REPLACES rather than merges — a partial write would strip the affixes.
    return inventoryManager
      .setInstanceMetadata(playerId, plan.instanceId, plan.metadata)
      .ok;
  }

  /**
   * Release everything `playerId` carried and replicate the change.
   *
   * Called from `removePlayer`. The broadcast is unconditional rather than
   * conditional on the count, because a client that never learns a crate was
   * released keeps rendering the last position it was told about — and that
   * position may be inside a wall, if the holder died there.
   */
  private _releaseWorldObjectsHeldBy(playerId: string, reason: string): void {
    const released = this.worldObjectStore.releaseAllFor(playerId);
    if (released.length === 0) return;

    for (const object of released) {
      this._syncWorldObjectCollider(object);
      this._broadcastAll({ type: 'WORLD_OBJECT_UPDATE', object: toReplicated(object) });
    }
    console.log('[GameSession] Released world objects', { playerId, reason, count: released.length });
  }

  /** The store's ownership-aware view of an object, for the writer rule. */
  private _getManagedWorldObject(id: string): ManagedWorldObject | undefined {
    if (!id) return undefined;
    return this.worldObjectStore.get(id);
  }

  private _createWorldObjectFromRequest(data: Record<string, unknown>, actorId: string): WorldObjectState | null {
    return createWorldObjectFromRequest(
      data,
      actorId,
      (nextActorId: string) => this._nextWorldObjectId(nextActorId),
      (value: unknown) => readFiniteNumber(value),
    );
  }

  private _nextWorldObjectId(actorId: string): string {
    this.worldObjectSequence += 1;
    return nextWorldObjectId(this.sessionId, this.worldObjectSequence, actorId);
  }



  private _broadcastOthers(excludePlayerId: string, message: unknown): void {
    broadcastOthers(excludePlayerId, message, { players: this.players });
  }

  /**
   * Tell the rest of THIS session that a player left.
   *
   * Public because the disconnect path lives in the server's socket handler,
   * not here, and it used to announce the departure through the process-wide
   * `clients` set. Every other in-session message goes through
   * `_broadcastOthers`, so the leave notice was the single one that reached
   * unrelated rooms.
   *
   * Must be called AFTER `removePlayer`, so the departing player is already
   * out of `this.players` and cannot receive their own leave notice.
   */
  notifyOthersPlayerLeft(playerId: string): void {
    this._broadcastOthers(playerId, { type: 'PLAYER_LEAVE', playerId });
  }

  private _broadcastAll(message: unknown): void {
    broadcastAll(message, { players: this.players });
  }

  private inventoryIdFor(playerId: string): string {
    return this.inventoryIdByPlayer.get(playerId) ?? accountIdOfSessionPlayerId(playerId);
  }

  private characterForPlayer(playerId: string) {
    return characterStore.findSessionCharacter(accountIdOfSessionPlayerId(playerId));
  }

  private _sendTo(ws: WebSocket, message: unknown): void {
    sendTo(ws, message);
  }

  private _resolvePlayerSpawnPoint(index: number, excludePlayerId?: string): Vec3 {
    // ─ SPATIAL SPAWNING: Use SpawnPointRegistry for deterministic offsets ─
    const registeredIndex = this.spawnPointRegistry.registerPlayerSpawn(excludePlayerId || `player_${index}`);
    
    // Get base spawn point from standard algorithm
    const baseSpawn = getPlayerSpawnPoint({
      startIndex: index,
      spawnPoints: this.room.spawnPoints,
      selectedMap: this.room.selectedMap,
      players: this.players.entries(),
      excludePlayerId,
      isPositionValid: (position, radius) => this.collisionAuthority.isPositionValid(position, radius),
      playerCollisionRadius: PLAYER_COLLISION_RADIUS,
    });

    // Apply deterministic offset based on registry index
    const offsetSpawn = this.spawnPointRegistry.calculateDeterministicOffset(registeredIndex, baseSpawn);
    
    console.log('[SpawnPointRegistry] Resolved spawn point', {
      playerId: excludePlayerId,
      registeredIndex,
      baseSpawn,
      offsetSpawn,
      timestamp: Date.now(),
    });
    
    // Verify offset position is usable; fall back to base if not
    if (this.collisionAuthority.isPositionValid(offsetSpawn, PLAYER_COLLISION_RADIUS)) {
      return offsetSpawn;
    }
    
    return baseSpawn;
  }

  private _getRespawnDelayMs(): number {
    return 2000 + Math.floor(Math.random() * 3000);
  }

/**
 * The handshake, as sent in `GAME_START.protocol` and `JOIN_ACK.protocol`.
 *
 * The RETURN TYPE used to narrow `collisionAuthority` to `{version, checksum}`,
 * which was a lie about the wire: `getHandshake()` has returned three fields since
 * the geometry fingerprint was added, TypeScript annotations do not strip
 * properties at runtime, and `colliderChecksum` was therefore already reaching
 * clients while the type said it was not there.
 *
 * That is the worst kind of wrong — the annotation actively discouraged anyone from
 * reading the field, which is exactly how "the client never checks the geometry"
 * would have survived a refactor. The type now names the whole shape.
 *
 * The `simulation` block rides along on the same envelope (LEAD REQUEST from B1,
 * applied during the merge pass). The client reads the server's tick rate from
 * it instead of assuming 60, which is what lets a 20 Hz server tick be a
 * configuration change rather than a client change. `withSimulationProfile` is
 * the ONLY way an envelope acquires the block, so there is one place to look
 * for "what does the client learn about the simulation".
 */
  getProtocolHandshake(playerId?: string): {
    collisionAuthority: {
      version: number;
      checksum: string;
      colliderChecksum: string;
    };
    snapshotSchemaVersion: number;
  } & { simulation: SimulationProfile } {
    const worldMapState = playerId
      ? marshalWorldMapState(this.worldMapLedger.state)
      : undefined;
    return withSimulationProfile({
      collisionAuthority: this.collisionAuthority.getHandshake(),
      snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
      worldSeed: this.room.worldSeed,
      worldMapState,
    });
  }

  getNetworkDiagnostics(): Record<string, unknown> {
    // `heldWorldObjectCount` is the number to watch during multiplayer testing:
    // it should equal the number of objects currently held, and any object
    // stuck in that state after its holder left is a stranded-prop bug.
    let heldWorldObjectCount = 0;
    for (const object of this.worldObjectStore.values()) {
      if (object.holderPlayerId) heldWorldObjectCount += 1;
    }

    // Keep the aggregate player/entity counts fresh for /status consumers.
    this.snapshotDiagnostics.playerCount = this.players.size;
    this.snapshotDiagnostics.entityCount = this.entities.size;

    return {
      sessionId: this.sessionId,
      tickRate: this.tickRate,
      worldObjectCount: this.worldObjects.size,
      heldWorldObjectCount,
      worldObjectCommands: { ...this.worldObjectCommandStats },
      actorRuntime: this.actorRuntime.getDiagnostics(),
      // Frontier pack telemetry, previously unreachable.
      //
      // `FrontierPackRuntime.getDiagnostics()` has existed since Phase 3 and was
      // called from NOTHING, so `occupancyRatio` — the measurement the sprint plan
      // asked for instead of an assumption — has never once been observable. It
      // also carries the two allocator invariants worth watching:
      // `mobCount + freeSlotCount === maxActors` (a slot leak) and
      // `slotGenerationsExhausted` (the ABA window no longer closed).
      //
      // Aggregate only: no per-mob positions, no player identity.
      frontierPack: this.frontierPackRuntime.getDiagnostics(),
      // The bandwidth number the AoI filter is judged against. Only meaningful
      // while `frontierPackAoi.enabled` is false: with the filter on, nothing
      // goes through this sender and the figures go flat at zero. The comparison
      // is `frontierPackSender.bytesPerSecond` (one shared stream) against
      // `frontierPackAoi.estimatedBytes` per second DIVIDED BY the player count —
      // see `scripts/measure-pack-aoi.mjs`.
      frontierPackSender: this.packSnapshotSender.getDiagnostics(),
      // Point 7 telemetry. Aggregate counts only, same rule as above: no player
      // ids and no positions reach `/status`.
      //
      // `deliveredRatio` is the number the bandwidth claim rests on — the share
      // of mob records actually put on the wire against what an unfiltered
      // broadcast would have carried. With the filter off, `deliveredRatio` is
      // 1 and `withheldMobRecords` is 0, which is what makes the two runs
      // comparable.
      frontierPackAoi: {
        enabled: this.packAoiEnabled,
        ...this.packAoiRouter.getDiagnostics(),
      },
      // Point 17 telemetry. Aggregate counts only — same rule as the two blocks
      // above, and for the same reason: `/status` is unauthenticated.
      //
      // `blocked` is the number that says whether the gate is doing anything at
      // all. A frontier where it stays at zero is either genuinely flat ground
      // or the boxes are not in the layout the server reads, and those two look
      // identical from here — which is why `staticLayoutBoxes` is reported
      // alongside it. `grantedByGrace` is the cost of the anti-flicker latch:
      // targets still replicated after they stopped being visible.
      serverVisibility: {
        staticLayoutBoxes: this.collisionAuthority.getStaticBoxCount(),
        ...this.visibilityProbe.getDiagnostics(),
        ...this.visibilityMemory.getDiagnostics(),
      },
      // Quest counts, NOT quest contents.
      //
      // `/status` is UNAUTHENTICATED (`index.ts`, no `requireAdminApi`, unlike
      // `/inventory/give`), so anything added here is readable by anyone who can
      // reach the port. `getDebugState()` is session-level counts with no player
      // ids and no objective progress — deliberately, because the per-player quest
      // log is private and `_pushQuestState` is socket-scoped for that reason.
      // Do NOT add `getState(playerId)` or a gold balance to this method: a live
      // per-player economic figure on an open endpoint is the exact leak the
      // quest log's privacy depends on not happening.
      quests: this.questRuntime.getDebugState(),
      ...this.snapshotDiagnostics,
    };
  }

  getPlayerCount(): number { return this.players.size; }
  getEntityCount(): number { return this.entities.size; }
  getRoundState(): RoundState { return { ...this.roundState }; }

  /**
   * Is this a WORLD rather than a match?
   *
   * The caller needs it, and it cannot be inferred from anything the session exposes. The
   * nearest things are all wrong answers: player count zero happens to every arena between
   * rounds, the round status is `active` for a frontier and also for an arena, and the map
   * is the frontier for a solo frontier launch and also for a hosted arena on the same
   * world. Only the flag the host asked for says what this session is FOR.
   *
   * Read from the room rather than from `roundState` because the room is what the host
   * asked for and the round state is what the session derived from it. They are set
   * together in `startRound`, so they agree — but the room is the one that survives a
   * round ending, which is exactly the moment a caller wants to ask.
   */
  isPersistentWorld(): boolean {
    return this.room.persistent === true;
  }

  /**
   * Capture the mob population for persistence, or null when there is nothing to capture.
   *
   * Null until the zone table has been armed, which is the honest answer rather than an empty
   * population: a session whose zones are not yet set has no world to save, and writing an empty
   * snapshot would overwrite a good one with nothing.
   */
  exportFrontierPackState(): FrontierPackWorldState | null {
    if (!this.frontierPackZonesArmed) return null;
    return this.frontierPackRuntime.exportMobState();
  }

  /**
   * Restore a captured population. Mob records in zones this build does not define are dropped,
   * and the count is returned so the caller can report it.
   *
   * THE ZONE CHECK IS NOT DEFENSIVENESS, IT IS CORRECTNESS. Zones come from the shared contract
   * at build time and are deliberately NOT persisted, so a mob standing in a zone that no longer
   * exists would have no anchor to return to and a wander radius measured from nothing. Dropping
   * is observable; restoring it anyway is not.
   */
  importFrontierPackState(state: FrontierPackWorldState): { restored: number; dropped: number } | null {
    // ARMS THE ZONES FIRST, rather than returning null because they are not armed yet.
    //
    // `_armFrontierPackZones` is idempotent and derived entirely from `AURELIA_SPAWN_ZONES`, so
    // calling it here is safe — and it has to happen here, because "which zones exist" is exactly
    // what decides which saved mobs may be restored. Waiting for the first tick meant this method
    // returned null on the only call anyone makes, which is a restore that silently does nothing
    // and logs nothing.
    this._armFrontierPackZones();
    const known = new Set(this.frontierPackRuntime.getZones().map((zone) => zone.id));
    return this.frontierPackRuntime.importMobState(state, (mob) => known.has(mob.zoneId));
  }
}