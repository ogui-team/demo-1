import type {
  TropicalHorrorArchetypeId,
  FrontierArchetypeId,
  Vector3,
  WorldProductionSyncPayload,
  GameModeId,
  RoundState,
  ClientToServerMessage,
  CombatEvent,
  EquipmentSlot,
  PlayerFireCommand,
  PlayerReloadCommand,
  WeaponSwitchCommand,
  VoiceSignalCommand,
  // Phase 5: the client renders quest state, it does not compute it. The shapes
  // come from shared-contracts so the server's resolution and the client's display
  // of it cannot describe different structures.
  QuestView,
  // Mount system (Phase 6)
  MountSnapshot,
  MountActionType,
  // Party membership (server-owned roster).
  PartyCommand,
  PlayerLifeState,
  DungeonRunSummaryEvent,
  PerkTriggeredEvent,
  VendorResultEvent,
  PartyInviteState,
  PartyState,
  ChatMessage,
  RaidCommand,
  RaidGroupState,
  RaidReadyCheck,
  BossSoakTelegraph,
  PlayerEnterAoiMessage,
  RPChatChannel,
} from '@shared/contracts';
// A VALUE import, deliberately outside the `import type` block above: it is
// called at runtime by `isFrontierSessionActive`, and a type-only import of a
// function is erased — the call site then reads `isAureliaFrontierMap is not
// defined` with nothing in any log to say the import had been dropped.
import { isAureliaFrontierMap, decodeSnapshotBinary, isBinarySnapshot, PROTOCOL_VERSION } from '@shared/contracts';
import type { WorldMapLedger } from '@shared/contracts';
export type { Vector3 as Vec3 } from '@shared/contracts';
type Vec3 = Vector3;
import { gameBus } from '@engine/1-kernel/core/public-api';
import { appEventBus } from '@engine/0-foundation/foundation/AppEventBus';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import { logEvent } from '@engine/1-kernel/core/public-api';
import { SNAPSHOT_DELTA_MODE, SNAPSHOT_SCHEMA_VERSION, isSupportedSnapshotSchema } from './SnapshotContract';
import { networkTrafficDebugger } from './NetworkTrafficDebugger';
import {
  MqttTransportSocket,
  WebSocketTransportSocket,
  type MqttTransportCredential,
  type MultiplayerTransportSocket,
} from './MultiplayerTransportSocket';
import { InputRedundancyWindow, MAX_REDUNDANCY_MESSAGES_PER_SECOND, type RedundantInputCommand } from './InputRedundancy';
import { validateSnapshotPositionHash } from './SnapshotHashValidator';
import { DEFAULT_SERVER_TICK_RATE_HZ, readSimulationProfile } from './NetworkManager';
import type { FrontierPackSnapshotPayload } from './MultiplayerContracts';

/**
 * Where the game API JWT lives in `localStorage`.
 *
 * NAMED HERE because `AuthPlugin` writes the same key, and two writers on one credential is
 * the failure mode this whole change exists to remove: a refresh landing in one of them while
 * the other re-presents the old token would be indistinguishable, from the outside, from the
 * lockout it is meant to fix. One key, one name, two writers who both mean it.
 */
const JWT_STORAGE_KEY = 'sdk.auth.jwt';

/**
 * Read the world map progress block out of a validated handshake.
 *
 * The envelope is `JSON.parse` output, so the block is `unknown`: it can be
 * missing, an array, or an object of the wrong shape. Every field is narrowed
 * on its own terms; a field that fails its narrowing is simply omitted, so a
 * malformed ledger never becomes a phantom player's progress. A non-frontier
 * session (or a server older than the field) leaves the result undefined,
 * which consumers read as "no progress reported".
 */
export function readWorldMapLedger(protocol: Record<string, unknown> | undefined): WorldMapLedger | undefined {
  if (!protocol || typeof protocol !== 'object' || Array.isArray(protocol)) {
    return undefined;
  }
  const block = protocol['worldMapState'];
  if (!block || typeof block !== 'object' || Array.isArray(block)) {
    return undefined;
  }
  const ledger = block as Record<string, unknown>;
  const readSet = (key: string): [string, readonly string[]][] => {
    const entries = ledger[key];
    if (!Array.isArray(entries)) return [];
    const out: [string, readonly string[]][] = [];
    for (const entry of entries) {
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const [playerId, ids] = entry as [unknown, unknown];
      if (typeof playerId !== 'string' || !Array.isArray(ids)) continue;
      const cleanIds = ids.filter((id): id is string => typeof id === 'string');
      out.push([playerId, cleanIds]);
    }
    return out;
  };
  return {
    discoveredRegions: readSet('discoveredRegions'),
    completedActs: readSet('completedActs'),
    walkedConnections: readSet('walkedConnections'),
    unlockedGates: readSet('unlockedGates'),
  };
}

/**
 * The slice of the collision authority this file needs.
 *
 * The fingerprint methods are REQUIRED, not optional. An optional method would let
 * a test double — or a future refactor that renames one — silently skip the
 * comparison, and a protocol check that quietly stops running is indistinguishable
 * from a protocol check that passes. A missing method is a compile error instead,
 * which is the useful kind.
 */
interface CollisionAuthorityAdapter {
  getHandshake(): { version: number; checksum: string };
  /**
   * FNV-1a over the boxes this client expects to collide with.
   *
   * THE ARGUMENTS ARE LOAD-BEARING. The fingerprint describes ONE layout — the
   * frontier table, the builder's boxes, or an arena's `mapColliders.json` set
   * plus its session-seeded crates — so a claim about "the geometry" is only
   * meaningful once the MAP is named. With no arguments it answers the frontier
   * question (the builder's boxes if it has run, the shared table if not),
   * which is what every pre-map caller wants.
   *
   * `sessionId` matters only for maps that seed geometry from it (`map_default`,
   * `forest_arena`): both sides run the same RNG over the same string, so the
   * hash matches only when the string does.
   */
  getLocalColliderChecksum(mapId?: string, sessionId?: string): string;
  /**
   * False while the fingerprint is the shared table compared against itself,
   * which is all that is available before the world builder has run.
   */
  isStructureFingerprintAuthoritative(): boolean;
  /**
   * Hand the server's advertised fingerprint to the collision authority so the
   * POST-BUILD comparison can use it.
   *
   * The protocol-time check below cannot do that job: it runs before the world
   * builder exists, so its local side is still the shared table compared against
   * itself. This is how the real comparison — builder's boxes vs the server's —
   * gets its remote half.
   */
  noteRemoteColliderChecksum(checksum: string, mapId: string): void;
}

export interface ServerInfo {
  id: string;
  name: string;
  map: string;
  mode: string;
  players: number;
  maxPlayers: number;
  status: string;
  killLimit: number;
  roundDurationSec: number;
  ping: number;
  backendFingerprint?: string;
}

export interface LobbyPlayer {
  id: string;
  name: string;
  ping: number;
  ready: boolean;
  isHost: boolean;
  isBot?: boolean;
  archetypeId?: TropicalHorrorArchetypeId;
  /**
   * The frontier sheet class ('vanguard' | 'ranger' | 'arcanist'), seeded from the
   * player's staged character at join. Distinct axis from `archetypeId` above —
   * that one is the tropical-horror ALTAR pick and decides avatar APPEARANCE, this
   * one decides the stats the server spawns. The server broadcasts both; a roster
   * that renders only the altar half shows every frontier player as RAVAGER.
   */
  frontierArchetypeId?: FrontierArchetypeId | string | null;
  team?: 'attacker' | 'defender' | 'vampire' | 'human';
}

export interface LobbyState {
  roomId?: string;
  roomName?: string;
  backendFingerprint?: string;
  players: LobbyPlayer[];
  selectedMap: string;
  selectedMode: string;
  status?: 'waiting' | 'countdown' | 'in_game';
  countdown: number;
  killLimit?: number;
  roundDurationSec?: number;
  maxPlayers?: number;
  /** See `HostedRoomConfig.persistent`. */
  persistent?: boolean;
}

export interface WorldEntity {
  id: string;
  type?: string;
  name?: string;
  position?: Vec3;
  rotation?: Vec3;
  velocity?: Vec3;
  isCrouching?: boolean;
  isGrounded?: boolean;
  isAirborne?: boolean;
  health?: number;
  maxHealth?: number;
  shield?: number;
  maxShield?: number;
  mana?: number;
  maxMana?: number;
  /**
   * Authoritative combat scalars, carried since `GameSession._toEntityState`
   * began naming them. The transport is a cast (`msg.entities as WorldEntity[]`,
   * see `_normalizeSnapshotPayload`), so these keys reached the client at
   * runtime long before they were declared here — the type, not the pipeline,
   * was the only thing keeping them invisible, and they were dropped one level
   * up in the snapshot whitelists.
   *
   * UNIT CONTRACT: `damageReduction` is a FRACTION [0, 0.95] and multiplies
   * incoming damage. `shield`/`maxShield` are the ABSOLUTE absorb POOL in hit
   * points. The two are separate concepts that once shared a name on the wire.
   */
  moveSpeed?: number;
  damageReduction?: number;
  damageMultiplier?: number;
  attackSpeed?: number;
  state?: string;
  dead?: boolean;
  kills?: number;
  deaths?: number;
  level?: number;
  exp?: number;
  ping?: number;
  equipment?: string[];
  activeWeaponId?: string;
  currentAmmo?: number;
  reserveAmmo?: number;
  isReloading?: boolean;
  isBot?: boolean;
  isPlayerControlled?: boolean;
  /** Wire life state (binary schema v3+); absent means ALIVE. */
  lifeState?: PlayerLifeState;
  reviveProgress?: number;
  downedRemainingSec?: number;
}

/** The skill-XP delta the server attaches to a successful `use_ability`. */
export interface ServerSkillProgress {
  skillId: string;
  newLevel?: number;
  newPoints?: number;
  newXp?: number;
}

export interface AuthoritativeGameplayEvent {
  type: 'weapon_equip' | 'weapon_reload' | 'player_shoot' | 'use_ability';
  playerId?: string;
  shooterId?: string;
  weaponId?: string;
  equipment?: string[];
  origin?: Vec3;
  direction?: Vec3;
  hitId?: string | null;
  shotId?: string;
  abilityId?: string;
  cooldown?: number;
  /** Server-authoritative skill-XP delta attached by `GameplayCommands`. */
  skillProgress?: ServerSkillProgress;
  movementIntent?: {
    horizontalImpulse: number;
    direction: Vec3;
    jump?: boolean;
    crouch?: boolean;
    verticalImpulse?: number;
  };
  timestamp?: number;
  /**
   * Phase 3: present only when this shot connected with a server-authoritative
   * pack mob.
   *
   * Typed structurally rather than imported from the shared contract, because
   * this is the network boundary and what the *wire* carries is not always what
   * the pack runtime means by the same field names. The one thing both sides
   * must agree on is `shotId`, which is the correlation key.
   */
  mobHit?: { mobIndex: number; mobGeneration: number; mobDistance: number; damage: number };
}

export interface AuthoritativeSnapshotPayload {
  tick: number;
  ack: number;
  lastProcessedInput?: number;
  lastProcessedInputTick?: number;
  localPlayerId?: string;
  entities: WorldEntity[];
  round?: RoundState;
  events: AuthoritativeGameplayEvent[];
  timestamp?: number;
  /**
   * The server's determinism fingerprint of the player positions in this
   * snapshot. Present on every hundredth tick.
   */
  positionHash?: string;
}

interface SnapshotEnvelope {
  schemaVersion?: number;
  deltaMode?: string;
  tick?: number;
  ack?: number;
  lastProcessedInput?: number;
  lastProcessedInputTick?: number;
  localPlayerId?: string;
  entities?: unknown;
  round?: unknown;
  events?: unknown;
  timestamp?: number;
  positionHash?: unknown;
}

export interface WorldObjectData {
  id: string;
  entityType: string;
  position: Vec3;
  rotation: Vec3;
  renderData: { meshType: string; color: number; geometry: Record<string, unknown> };
  components?: Record<string, Record<string, unknown>>;
}

export interface InitialMapSyncPayload {
  version: 'editor-scene-v1';
  savedAt: number;
  entityCount: number;
  entities: Array<{
    sourceEntityId: string;
    kind: 'prefab' | 'triggerVolume' | 'light' | 'entity';
    entityType: string;
    prefabId?: string | null;
    authority: 'local' | 'replicated';
    transform: {
      position: Vec3;
      rotation: Vec3;
      scale: Vec3;
    };
    components: Record<string, Record<string, unknown>>;
  }>;
  productionSync?: WorldProductionSyncPayload | null;
}

export interface InputState {
  forward: boolean;
  backward: boolean;
  left: boolean;
  right: boolean;
  jump?: boolean;
  sprint?: boolean;
  crouch?: boolean;
  movementIntent?: {
    jump?: boolean;
    crouch?: boolean;
  };
  airControl?: boolean;
  yaw: number;
  pitch?: number;
  predictedPos?: Vec3;
}

export type MultiplayerModeId = GameModeId;
export type { RoundState };

export interface HostedRoomConfig {
  name: string;
  map: string;
  mode: MultiplayerModeId;
  killLimit: number;
  roundDurationSec: number;
  maxPlayers: number;
  botCount?: number;
  /**
   * A world rather than a match — no round clock, no kill limit, no teardown when the
   * room empties.
   *
   * NOT expressible as `killLimit: 0`. The server clamps with
   * `Math.max(1, Math.min(100, killLimit))`, so a zero becomes 1 and a `roundDurationSec`
   * of zero becomes 30: the client would ask for "never ends" and get an arena that ends
   * on the first kill. See `RoundState.persistent` in `@shared/contracts`.
   */
  persistent?: boolean;
}

export interface InventorySyncPayload {
  inventory: Record<string, unknown>;
}

export interface MultiplayerDebugStats {
  pingMs: number;
  packetsInPerSec: number;
  packetsOutPerSec: number;
  latencySimulation: string;
  interpolationDelayMs: number;
  /**
   * How many snapshots arrived whose determinism hash did not describe the
   * payload it came with.
   *
   * It is a counter because a mismatch is a fact about the wire, and a fact
   * that only lives in a console line is a fact nobody acts on.
   */
  snapshotHashMismatches: number;
  /**
   * The bytes received from the server in the last second.
   *
   * The server's outbound cap (`SNAPSHOT_MAX_BYTES`) is what keeps this
   * number down, and the number is what says whether it is working: a cap
   * nobody measures is a cap nobody notices has stopped working.
   */
  bytesInPerSec: number;
  /**
   * The bytes sent to the server in the last second.
   */
  bytesOutPerSec: number;
}

export interface MultiplayerProtocolDiagnostics {
  recentIncoming: Array<{
    receivedAt: number;
    type: string;
    parseOk: boolean;
    rawPreview: string;
  }>;
}

type EventMap = {
  auth_context: {
    identitySnapshot: { userId: string; isGuest: boolean; permissions: string[] };
    sessionId: string | null;
  };
  connected: { playerId: string; roomId: string; hosted?: boolean };
  /**
   * The server's handshake, validated and published.
   *
   * The `simulation` block inside it carries the server's tick rate, which is
   * CONSTANT for the life of the session. The server used to broadcast that
   * number 60 times a second in a `TICK_SYNC` message; it is now stated once,
   * here, and read by everyone who needs it.
   *
   * `tickRateHz` is the rate this client actually adopted — the value from
   * the handshake, or the documented fallback if the server did not advertise
   * one. It is included so a consumer never has to re-derive it, and so a
   * consumer can never disagree with another about which value is in force.
   */
  server_handshake: {
    protocol: Record<string, unknown>;
    tickRateHz: number;
    worldSeed?: number;
    worldMapState?: WorldMapLedger;
  };
  disconnected: { reason: string };
  connection_lost: { reason: string; code?: number; wasClean?: boolean };
  lobby_update: LobbyState;
  game_start: { map: string; mode: string; sessionId: string; late?: boolean };
  sync_required: { map: string; mode: string; sessionId: string; late?: boolean };
  authoritative_snapshot: AuthoritativeSnapshotPayload;
  /**
   * The server's determinism fingerprint did not describe the snapshot it
   * arrived with. The client has already discarded its accumulated view and
   * asked for a fresh one by the time this fires.
   */
  snapshot_hash_mismatch: {
    tick: number;
    expected: string | null;
    calculated: string;
    entityIds: string[];
  };
  full_sync_data: {
    playerId: string | null;
    tick: number;
    ack: number;
    entityCount: number;
    timestamp: number;
    entities: WorldEntity[];
    localPlayerId?: string;
  };
  entity_spawned: { entityId: string; playerId: string | null; position?: Vec3; isPlayerControlled?: boolean; timestamp: number };
  player_leave: { playerId: string };
  player_killed: { killerId: string; targetId: string; stats?: unknown };
  player_leveled_up: { playerId: string; level: number; levelsGained: number; creditsEarned: number; skillCredits: number };
  player_died: { playerId: string; killedBy: string };
  player_respawn: { playerId: string; position: Vec3 };
  dungeon_run_summary: DungeonRunSummaryEvent;
  perk_triggered: PerkTriggeredEvent;
  vendor_result: VendorResultEvent;
  player_life_event: {
    playerId: string;
    lifeState: PlayerLifeState;
    reviveProgress: number;
    downedRemainingSec: number;
    downedUntilMs: number | null;
    revivedByPlayerId: string | null;
    invulnerableUntilMs: number | null;
  };
  player_shoot: { shooterId: string; origin: Vec3; direction: Vec3; hitId: string | null; weapon: string; shotId?: string };
  player_reload: { playerId: string; weaponId: string };
  player_equip: { playerId: string; weaponId: string; equipment: string[] };
  round_start: { round: RoundState };
  round_end: { round: RoundState; winner?: { id?: string } | null };
  score_update: { players: unknown[] };
  horde_start_confirmed: { playerId: string; timestamp: number };
  inventory_sync: InventorySyncPayload;
  inventory_error: { reason: string };
  damage_taken: { amount: number; sourceId: string; health: number; armor: number };
  pong: { rtt: number };
  error: { message: string; code?: string };
  world_object_place: { object: WorldObjectData };
  world_object_remove: { id: string };
  world_object_update: { object: WorldObjectData };
  // Phase 1. Present in `MultiplayerContracts`'s map since the holder lock
  // landed, but never added to THIS one — so the `emit` below has been
  // failing to typecheck since, and no consumer ever heard about a grant or a
  // revoke. Two maps for the same wire format is the actual bug; this entry
  // papers over the symptom. The two maps should be one.
  world_object_holder_changed: { objectId: string; holderPlayerId: string | null };
  frontier_pack_snapshot: { snapshot: FrontierPackSnapshotPayload };
  /**
   * Phase 3: this player's shot connected with a pack mob.
   *
   * Only ever emitted for the LOCAL shooter — see the emit site. A hit
   * confirmation for someone else's bullet would flash a crosshair the player
   * did not earn.
   */
  frontier_pack_hit: { shotId: string; mobIndex: number; mobGeneration: number; mobDistance: number; damage: number };
  item_pickup_confirmed: { dropId: string; itemId: string; quantity: number };
  item_pickup_rejected: { dropId: string; reason: string; availableAt: number | null };
  /**
   * Phase 5: this player's quest state, resolved by the server.
   *
   * An AUTHORITY, not a hint. In a connected session the client computes nothing
   * about a quest — no chain state, no daily rollover, no counters — and renders
   * whatever arrives here. That is the point of the server authority: two clients
   * cannot disagree about a quest log when only one of them is allowed to have
   * an opinion.
   *
   * Pushed after every accept, claim and credited kill, because a kill can
   * complete a quest and a panel that read state only on open would sit at 49/50
   * until the player reopened it.
   */
  quest_state: { quests: QuestView[]; millisUntilDailyReset: number };
  /**
   * A quest action was refused, with the reason.
   *
   * Separate from an empty `quest_state` because the client cannot derive WHY: it
   * has no copy of the chain state, so a refusal that only said "nothing changed"
   * would read as a bug in the bounty board rather than as a locked ladder rung.
   */
  quest_refused: { questId: string; reason: string; message: string };
  /** Short player-facing quest message, e.g. "ready to turn in". */
  quest_notify: { message: string };
  world_state: { objects: WorldObjectData[] };
  initial_map_sync: { mapData: InitialMapSyncPayload; timestamp: number };
  action_sent: { action: string; data: Record<string, unknown> };
  ability_state_sync: {
    playerId: string;
    abilityId: string;
    cooldown?: number;
    /** Forwarded from the server's `use_ability` event; consumed by SkillXPSystem. */
    skillProgress?: ServerSkillProgress;
    tags?: string[];
    movementIntent?: {
      horizontalImpulse: number;
      direction: Vec3;
      jump?: boolean;
      crouch?: boolean;
      verticalImpulse?: number;
    };
  };
  // Phase 6: Mount system
  /**
   * Mount state update from the server.
   *
   * Authoritative snapshot of the local player's mount (summoned, dismissed,
   * stamina, gear). The client renders and predicts from this.
   */
  mount_state: { snapshot: MountSnapshot };
  /**
   * Mount action was refused by the server.
   *
   * Includes the reason so the client can show feedback (combat lock, cooldown,
   * invalid variant, etc.).
   */
  mount_error: { action: MountActionType; reason: string; cooldownMs?: number };
  /**
   * The mount was dismissed. Carries NO mount state, which is exactly why it
   * has its own event: the dismissal changes what the client knows (no mount)
   * without sending a snapshot that says so. A consumer that only listens for
   * `mount_state` keeps its mounted flag forever.
   */
  mount_dismissed: { playerId: string };
  ammo_state_sync: {
    playerId: string;
    weaponId: string;
    current?: number;
    max?: number;
    reserve?: number;
    isReloading?: boolean;
  };
  inventory_state_sync: { playerId: string; equipped?: string[]; activeSlot?: string };
  attribute_state_sync: {
    playerId: string;
    health?: number;
    maxHealth?: number;
    shield?: number;
    maxShield?: number;
    mana?: number;
    maxMana?: number;
  };
  /** â”€ AUTHORITY-BASED BINDING: Server confirmed authority mapping for local player */
  spawn_authority: {
    playerId: string;
    entityId: string;
    authority: string;
    timestamp: number;
  };
  /** Emitted when a remote player broadcasts their AvatarAppearance. */
  player_appearance: {
    playerId: string;
    appearance: {
      modelVariant?: string;
      gender?: string;
      raceId?: string;
      vocationId?: string;
      boneColor?: number;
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
  /**
   * Chat + RP traffic. These cases existed on the wire for a long time with
   * no handler here — the switch's `default: break` dropped every
   * CHAT_MESSAGE the server sent, so the chat window, bubbles and emotes
   * were built against an emitter that never fired (§3 shape: the answer
   * existed, installed after the only consumer had asked). The server is
   * authoritative for the text and the routing; this client only forwards.
   */
  chat_message: { message: ChatMessage };
  chat_history_sync: { messages: ChatMessage[] };
  avatar_emote: { playerId: string; emoteId: string; durationMs: number };
  player_status: { playerId: string; status: string };
  raid_state: { raid: RaidGroupState | null };
  raid_ready_check: { check: RaidReadyCheck };
  raid_event: { message: string };
  raid_error: { reason: string; message: string };
  player_enter_aoi: { message: PlayerEnterAoiMessage };
  player_leave_aoi: { playerId: string };
  boss_soak_telegraph: { telegraph: BossSoakTelegraph };
  boss_soak_resolved: { bossEntityId: string; satisfied: boolean };
  rp_notice_board: { entries: unknown[] };
  rp_campfire_state: { campfires: unknown[] };
  rp_result: { command: string; ok: boolean; message?: string; character?: unknown };
  tick_sync: { tick: number; timestamp: number; tickRate: number };
  environment_sync: { timeOfDay: number; sunAzimuth: number; sunElevation: number; moonAzimuth: number; moonElevation: number; moonPhase: number; weather?: string; timestamp: number };
  combat_event: { shooterId: string; serverTick: number; sequence: number; weaponId: string; origin: [number, number, number]; target: [number, number, number] | null; hitEntityId: string | null };
  entity_registry_teardown: { timestamp: number };
  /**
   * The server dropped a replicated object and said so.
   *
   * The server has always sent this; the client had no case for it, so the
   * message was parsed and dropped. Consumers remove the object on receipt —
   * for a player id that means `PlayerModelSystem.removePlayer`, which is the
   * only reliable way a departed peer stops being drawn.
   */
  entity_destroyed: { entityId: string | null; timestamp: number };
  waypoint_discovered: { playerId: string; waypointId: string };
  waypoint_teleport: { playerId: string; targetWaypointId: string; position: { x: number; y: number; z: number } };
  /** Explicit MMO portal/instance transition result from the server. */
  dungeon_portal_result: { ok: boolean; portalId: string; dungeonId?: string; instanceId?: string; roomId?: string; map?: string; seed?: number; reason?: string; message?: string; topology?: string };
  /** Party membership, replicated by the server on every change. */
  party_state: { party: PartyState | null };
  party_invite: { invite: PartyInviteState };
  party_event: { message: string };
  party_error: { reason: string; message: string };
  /**
   * WebRTC signaling from another player in the room, relayed verbatim by the
   * server (voice chat, WO-1). `from` is the server-stamped sender session id.
   * Only the voice system interprets `payload`; nothing in simulation does.
   */
  voice_signal: { kind: 'offer' | 'answer' | 'candidate'; from: string; payload: string };
};

type EventCallback<K extends keyof EventMap> = (data: EventMap[K]) => void;

function isMqttTransportCredential(value: unknown): value is MqttTransportCredential {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Record<string, unknown>;
  return typeof candidate.url === 'string'
    && /^wss?:\/\//i.test(candidate.url)
    && typeof candidate.username === 'string'
    && typeof candidate.password === 'string'
    && typeof candidate.clientId === 'string'
    && typeof candidate.inputTopic === 'string'
    && typeof candidate.outputTopic === 'string'
    && typeof candidate.disconnectTopic === 'string'
    && typeof candidate.expiresAt === 'number'
    && Number.isFinite(candidate.expiresAt)
    && candidate.expiresAt > Date.now()
    && candidate.expiresAt <= Date.now() + 600_000;
}

export class MultiplayerClient {
  private ws: MultiplayerTransportSocket | null = null;
  private _connectGeneration = 0;
  private listeners: Map<string, Set<Function>> = new Map();

  /** Optional hook to the client world runtime coordinator (set at bootstrap). */
  private _clientWorldRuntimeCoordinator: { cleanupRemotePlayers?: () => void } | null = null;

  /**
   * The id THIS CONNECTION plays under: a provisional random id from
   * `_connect`, replaced by the server-stamped `sessionPlayerId` on
   * JOIN_ACK/GAME_START (the only places session identity binds). Owns live
   * routing — entity ids, snapshot `localPlayerId`, lobby slot for this
   * connection. It is NOT the account id and must never be used as one.
   */
  private _playerId = '';
  /**
   * The persistent ACCOUNT id (`usr_…` / `guest_…`), stamped only by the
   * auth gate: `AUTH_CONTEXT`/`JOIN_ACK`/`GAME_START` identity snapshots and
   * the `accountId` wire field. Session bindings never write it, so it
   * survives reconnects and dungeon transfers unchanged. Persistence-shaped
   * consumers (who am I across sessions) read this; live-world consumers
   * read `_playerId`.
   */
  private _accountPlayerId = '';
  private _roomId = '';
  private _connected = false;
  private _inGame = false;
  private _rtt = 0;
  private _lastPingTs = 0;

  private _serverUrl = '';
  /**
   * The server's tick rate, as this client understands it.
   *
   * It is the value from the handshake's `simulation` block once one has
   * arrived, and the documented fallback before that. It is NEVER assumed to
   * be 60 because 60 is what the server used to do — the server states the
   * rate once, in the handshake, and this is where the client reads it.
   */
  private _serverTickRateHz: number = DEFAULT_SERVER_TICK_RATE_HZ;
  /**
   * Whether the rate came from a HANDSHAKE.
   *
   * It matters because the two sources have a priority: the handshake states
   * the rate once and is authoritative, while the per-tick message is a
   * legacy fallback for a server that sends no handshake. Without this flag
   * the client could not tell "60 because the handshake said so" from "60
   * because nothing said anything", and it would have to prefer one of them
   * blindly.
   */
  private _serverTickRateFromHandshake = false;
  private _worldSeed: number | undefined;
  /**
   * The server's world map progress for this player, from the handshake.
   *
   * Undefined when the server sent no `worldMapState` block — a session that
   * is not an Aurelia frontier (see `GameSession` handshake), or a server older
   * than the field. Consumers must treat undefined as "no progress reported",
   * which is exactly what the player has seen.
   */
  private _worldMapState: WorldMapLedger | undefined;
  private _playerName = '';
  private _pendingJoinRoomId: string | undefined;
  private _pendingAllowLateJoin = false;
  private _pendingHostConfig: HostedRoomConfig | null = null;
  private _reconnectAttempts = 0;
  private readonly _maxReconnectAttempts = 5;
  private _reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private _pingInterval: ReturnType<typeof setInterval> | null = null;
  private _pongTimeout: ReturnType<typeof setTimeout> | null = null;
  private _lastPongAt = 0;
  private readonly _pongTimeoutMs = 60_000;
  private readonly _pingIntervalMs = 2000;
  private _collisionAuthoritySystem: CollisionAuthorityAdapter | null = null;
  private _reconnectSuspended = false;
  private systemContext: SystemContext | null = null;

  private _incomingPacketTimes: number[] = [];
  private _outgoingPacketTimes: number[] = [];
  private _lastWorldDeltaAt = 0;
  private _interpolationDelayMs = 0;
  private _latencySimulationLabel = 'off';
  private _entitySyncCache: Map<string, Partial<WorldEntity>> = new Map();
  /**
   * The rolling window of recent input commands.
   *
   * It is NOT pruned by the server's acknowledgement: the acknowledgement is
   * the HIGHEST sequence the server processed, so a command that was lost —
   * and therefore never processed — sits below it and would be pruned by an
   * ack-driven rule even though the server has still never seen it. The
   * window is bounded by COUNT, which is what "recover one lost packet"
   * means.
   */
  private readonly _inputRedundancyWindow = new InputRedundancyWindow();
  /**
   * How many snapshots arrived whose determinism hash did not describe them.
   */
  private _snapshotHashMismatches = 0;
  /**
   * When the last FULL_SYNC_REQ was sent because of a hash mismatch.
   */
  private _lastSnapshotHashRecoveryAt = 0;
  /**
   * The byte counters for the one-second bandwidth windows.
   */
  private _bytesInWindowStartedAt = 0;
  private _bytesInCurrentWindow = 0;
  private _bytesOutWindowStartedAt = 0;
  private _bytesOutCurrentWindow = 0;
  /**
   * The PLAYER_INPUT redundancy budget for the current second.
   */
  private _redundancyWindowStartedAt = 0;
  private _redundancyMessageCount = 0;
  /**
   * The sequence number of the newest command already sent on the wire, and
   * the wall-clock time of the FIRST send in the current budget window.
   *
   * Both are what the ONE SECOND WINDOW is measured against. The window is a
   * rate budget, so it must slide with the traffic it bounds: restarting it on
   * the first command after a fixed 1000 ms would reset the counter early (in
   * the middle of a burst) or late (never, if traffic paused). Sliding from
   * the oldest send in the window keeps the counter equal to the messages in
   * the current second, which is the question the budget asks.
   */
  private _lastSentSeq = 0;
  private _oldestSentAtInWindow = 0;
  private _spawnDiagnosticsSeenPlayers = new Set<string>();
  private _lastLobbyState: LobbyState | null = null;
  /**
   * The map the server put us in, as carried by `GAME_START`.
   *
   * A late joiner never receives `JOIN_ACK` or `LOBBY_UPDATE` — the server sends
   * `GAME_START` the moment the room is found in-game — so `_lastLobbyState` is
   * null for exactly the player who most needs to know which world he is in.
   * Every consumer that resolves "which map is this session" has to fall back to
   * this field, or it answers `null` for a late joiner and the frontier map id
   * for the host of the same session.
   */
  private _lastGameStartMap: string | null = null;
  private _lastRoundState: RoundState | null = null;
  private _lastAuthoritativeSnapshot: AuthoritativeSnapshotPayload | null = null;
  private _lastAuthoritativeSnapshotAt = 0;
  private _lastValidSnapshotTick: number | null = null;
  private _lastEmptySnapshotRecoveryAt = 0;
  private _pendingEmptySnapshotRecovery = false;
  private _recentIncoming: Array<{ receivedAt: number; type: string; parseOk: boolean; rawPreview: string }> = [];
  private _pendingJoinAppearance: Record<string, unknown> | null = null;
  private _pendingJoinArchetypeId: TropicalHorrorArchetypeId | null = null;
  private _pendingCharacterId: string | null = null;
  private _identitySnapshot: { userId: string; isGuest: boolean; permissions: string[] } | null = null;
  /**
   * Latest authoritative life state per session player id, fed by
   * PLAYER_LIFE_EVENT transitions and snapshot life fields alike (either
   * channel alone leaves a late joiner or a lost event blind). Server-owned;
   * this map is a mirror for rendering/HUD decisions only.
   */
  private _lifeStates = new Map<string, {
    lifeState: PlayerLifeState;
    reviveProgress: number;
    downedRemainingSec: number;
    downedUntilMs: number | null;
    revivedByPlayerId: string | null;
    invulnerableUntilMs: number | null;
  }>();
  /** Set while a `POST /auth/refresh` is outstanding. Guards against a second one. */
  private _jwtRefreshInFlight = false;
  /** Set while a connect is parked behind that refresh, so it happens once. */
  private _connectAfterRefreshScheduled = false;

  on<K extends keyof EventMap>(event: K, callback: EventCallback<K>): void {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)?.add(callback);
  }

  off<K extends keyof EventMap>(event: K, callback: EventCallback<K>): void {
    this.listeners.get(event)?.delete(callback);
  }

  private emit<K extends keyof EventMap>(event: K, data: EventMap[K]): void {
    const callbacks = this.listeners.get(event);
    if (!callbacks) return;
    for (const callback of callbacks) {
      (callback as EventCallback<K>)(data);
    }
  }

  async fetchServers(httpUrl: string): Promise<ServerInfo[]> {
    try {
      const baseUrl = httpUrl.replace(/\/$/, '');
      const response = await fetch(`${baseUrl}/servers`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      // `response.ok` is NOT sufficient here. When `httpUrl` accidentally points
      // at the webpack dev server, `historyApiFallback` answers every unknown
      // path with index.html and HTTP 200 — so `ok` is true and `res.json()`
      // throws on `<!doctype html>`. The catch below would swallow that and
      // report "0 servers" for a backend that is actually running. Gating on
      // the content type turns the mistake into an honest, readable error.
      const contentType = response.headers.get('content-type') ?? '';
      if (!contentType.includes('application/json')) {
        throw new Error(`Expected JSON, got "${contentType || 'no content-type'}" — is ${baseUrl} the API port?`);
      }
      const json = await response.json();
      return (json.servers ?? []) as ServerInfo[];
    } catch (error) {
      console.error('[MultiplayerClient] Failed to fetch servers', { httpUrl, error });
      return [];
    }
  }

  joinRoom(wsUrl: string, playerName: string, roomId?: string, allowLateJoin = false): void {
    this._pendingHostConfig = null;
    this._pendingJoinRoomId = roomId;
    this._pendingAllowLateJoin = allowLateJoin;
    gameBus.emit('networkLifecycle', {
      source: 'MultiplayerClient',
      state: 'join_requested',
      detail: wsUrl,
      playerId: this._playerId,
      roomId: roomId ?? null,
    });
    this._connect(wsUrl, playerName, allowLateJoin);
  }

  setPendingJoinAppearance(appearance: Record<string, unknown> | null): void {
    this._pendingJoinAppearance = appearance ? { ...appearance } : null;
  }

  setPendingJoinArchetypeId(archetypeId: TropicalHorrorArchetypeId | null): void {
    this._pendingJoinArchetypeId = archetypeId;
  }

  /**
   * Stage WHICH CHARACTER the next HOST_GAME / PLAYER_JOIN payload claims to be.
   *
   * AN ID, not a sheet. This used to take `frontierArchetypeId` + `allocation` and put them on
   * the wire, which made the character per-browser: the same account had a different one on
   * another machine, the server stored nothing, and a server restart lost the sheet along with
   * the `usr_` id it was filed under. The sheet is now the server's, fetched from
   * `POST /characters`.
   *
   * The server does not believe this string — it looks the sheet up by the identity its own
   * handshake resolved — so this is an assertion it checks and reports on, not an input. Which
   * is why it is still worth sending: a mismatch is the only signal that a client and a server
   * disagree about who somebody is.
   */
  setPendingCharacterId(characterId: string | null): void {
    this._pendingCharacterId = characterId;
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    if (!this._collisionAuthoritySystem) {
      this._collisionAuthoritySystem = (ctx.systems.collisionAuthoritySystem as CollisionAuthorityAdapter | null | undefined) ?? null;
    }
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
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

  getDebugState(): Record<string, unknown> {
    return {
      status: this._connected ? 'connected' : 'idle',
      active: this._connected,
      metrics: {
        playerId: this._playerId,
        roomId: this._roomId,
        inGame: this._inGame,
        reconnectAttempts: this._reconnectAttempts,
        hasCollisionAuthority: this._collisionAuthoritySystem !== null,
        hasSystemContext: this.systemContext !== null,
        ...this.getDebugStats(),
      },
    };
  }

  setCollisionAuthoritySystem(system: CollisionAuthorityAdapter | null): void {
    this._collisionAuthoritySystem = system;
  }

  hostRoom(wsUrl: string, playerName: string, config: HostedRoomConfig): void {
    this._pendingJoinRoomId = undefined;
    this._pendingAllowLateJoin = false;
    this._pendingHostConfig = config;
    gameBus.emit('networkLifecycle', {
      source: 'MultiplayerClient',
      state: 'host_requested',
      detail: wsUrl,
      playerId: this._playerId,
    });
    this._connect(wsUrl, playerName);
  }

  /**
   * Sever a transport socket completely: every handler nulled BEFORE close,
   * so no late callback (message, error, or a close racing a reconnect) can
   * fire into the next session. Nulling only `onclose` — the previous
   * behaviour — left `onmessage` live on a socket the client had forgotten.
   */
  private _detachTransportSocket(socket: MultiplayerTransportSocket): void {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    try {
      socket.close();
    } catch {
      // Already closed; detachment is about handlers, not the close itself.
    }
    if (this.ws === socket) this.ws = null;
  }

  disconnect(): void {
    this._connectGeneration += 1;
    if (this._reconnectTimer) {
      Engine.timer.clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this._stopPing();
    this._reconnectAttempts = this._maxReconnectAttempts;
    this._reconnectSuspended = true;
    if (this.ws) {
      this._detachTransportSocket(this.ws);
    }
    this._connected = false;
    this._inGame = false;
    this._resetSessionCaches();
    this.emit('disconnected', { reason: 'disconnected_by_client' });
    gameBus.emit('networkLifecycle', {
      source: 'MultiplayerClient',
      state: 'disconnected',
      playerId: this._playerId,
      roomId: this._roomId,
    });
  }

  dispose(): void {
    this.disconnect();
    this.listeners.clear();
    this._entitySyncCache.clear();
    this._spawnDiagnosticsSeenPlayers.clear();
    this._incomingPacketTimes.length = 0;
    this._outgoingPacketTimes.length = 0;
    this._recentIncoming.length = 0;
    this._pendingHostConfig = null;
    this._pendingJoinRoomId = undefined;
    this._pendingJoinAppearance = null;
    this._pendingJoinArchetypeId = null;
    // The staged character must be cleared alongside the appearance archetype: it is consumed
    // by the next join payload, so leaving it set would let a second join attempt replay the
    // PREVIOUS player's character.
    this._pendingCharacterId = null;
    this.systemContext = null;
    this._collisionAuthoritySystem = null;
  }

  /**
   * Send the player's input — TOGETHER WITH THE COMMANDS THAT PRECEDED IT.
   *
   * The old body sent one command per packet: the state the player was
   * holding at that instant. The server was strictly "latest wins", so a
   * packet that never arrived took its RISING EDGE with it — a jump pressed
   * on a lost packet was never seen, and nothing could recover it, because
   * the client only ever sent the state it was holding NOW.
   *
   * The window re-sends the last few commands with every packet, in
   * ASCENDING SEQUENCE ORDER, so a lost packet's command arrives with the
   * next one and the server can honour its rising edge. See
   * `./InputRedundancy.ts` for why the window is three and what it costs.
   */
  sendMovementCommand(command: { seq: number; ts: number; input: InputState }): void {
    if (!this._connected || !this._inGame) {
      return;
    }

    this._inputRedundancyWindow.push({
      seq: command.seq,
      ts: command.ts,
      input: command.input as unknown as Record<string, unknown>,
    });

    const safeCap = Math.min(MAX_REDUNDANCY_MESSAGES_PER_SECOND, 55);
    this._rollRedundancyBudget(Date.now(), command.seq);

    const windowCommands = this._inputRedundancyWindow.snapshot();
    const newest = windowCommands[windowCommands.length - 1];
    if (!newest) {
      return;
    }

    // The window re-sends the last few commands with every packet, in
    // ASCENDING SEQUENCE ORDER, so a lost packet's command arrives with the
    // next one and the server can honour its rising edge. See
    // `./InputRedundancy.ts` for why the window is three and what it costs.
    //
    // THE WINDOW IS A SUFFIX OF THE COMMAND STREAM, AND THE MESSAGES ARE THE
    // STREAM. `InputRedundancyWindow.snapshot()` returns the window WITH the
    // newest command in it, so the newest is the last entry and the ones before
    // it are the redundancy. The old code sent the window's entries first and
    // then the newest a SECOND time (the window already contained it), so every
    // message carried a duplicate of the sequence it was about to process —
    // which the server correctly rejects as a duplicate and, worse, which made
    // the packet that followed re-send an older command than the one it was
    // carrying, so the wire walked backwards instead of forward.
    const redundant = windowCommands.slice(0, -1);

    // Reserve budget for newest input first so total messages stay safely below server rate limit
    // The redundancy is what gives when the budget is spent, never the input.
    // When only one slot is left, send it and nothing else.
    const budgetLeft = safeCap - this._redundancyMessageCount;
    // slice(-0) is slice(0) — the whole array — so an exhausted budget must
    // short-circuit to [] explicitly; computing -budgetLeft would re-send the
    // entire window precisely when the budget says stop.
    const toSend: RedundantInputCommand[] = budgetLeft <= 0
      ? []
      : redundant.slice(-Math.min(budgetLeft, redundant.length));
    for (const command of toSend) {
      this._redundancyMessageCount += 1;
      this._send({
        type: 'PLAYER_INPUT',
        seq: command.seq,
        ts: command.ts,
        input: command.input,
      });
    }

    this._send({
      type: 'PLAYER_INPUT',
      seq: newest.seq,
      ts: newest.ts,
      input: newest.input,
    });
  }

  /**
   * Report the per-second redundancy usage, for diagnostics.
   *
   * The budget is a BUDGET, not a quota: when it is spent the redundant
   * re-sends stop and the input itself still goes out (that is the whole point
   * of the newest-first order above). The counter is therefore a gauge of how
   * close to the server's 90 PLAYER_INPUT/second limit a client runs, which is
   * what the outbound cap should be measured against — a client at 200
   * commands/second with a full window would otherwise look fine.
   */
  getRedundancyBudgetUsage(): { used: number; cap: number } {
    return {
      used: this._redundancyMessageCount,
      cap: Math.min(MAX_REDUNDANCY_MESSAGES_PER_SECOND, 55),
    };
  }

  /**
   * Keep the ONE-SECOND REDUNDANCY BUDGET aligned with the traffic it bounds.
   *
   * The budget is "at most N PLAYER_INPUT messages per second". The old
   * implementation reset the counter whenever the wall clock had moved 1000 ms
   * past the start of the window — a fixed 1000 ms from the FIRST command, not
   * a sliding window. Two consequences:
   *
   *   · A burst of 200 commands inside one millisecond spent the whole budget
   *     and then never got a fresh one until the fixed 1 s elapsed, because
   *     the reset only happened on the next send and the reset condition was
   *     checked BEFORE the counter was compared, so the first 15 sent were all
   *     that ever went out.
   *   · The window start and the count could be in different seconds, so a
   *     send that should have been blocked was not, or the reverse.
   *
   * This slides the window from the newest command actually sent: the window
   * restarts when the newest send is more than a second behind the first send
   * of the window. The counter is then the exact number of messages in the
   * current second, which is the question the budget asks.
   */
  private _rollRedundancyBudget(now: number, seq: number): void {
    if (this._redundancyWindowStartedAt === 0) {
      this._redundancyWindowStartedAt = now;
      this._oldestSentAtInWindow = now;
      this._redundancyMessageCount = 0;
    }

    if (seq <= this._lastSentSeq) {
      // A command older than the newest one already sent: a replay or a late
      // enqueue. It does not extend the window, and it is not a fresh second.
      return;
    }

    if (now - this._oldestSentAtInWindow >= 1000) {
      this._redundancyWindowStartedAt = now;
      this._oldestSentAtInWindow = now;
      this._redundancyMessageCount = 0;
    }

    // Only REDUNDANT sends draw on the budget (incremented at the send site
    // above); the newest command always goes out and is not counted here, or
    // the budget would charge twice for it and starve redundancy at half the
    // rate the cap intends (`MAX_REDUNDANCY_MESSAGES_PER_SECOND` is the count
    // of redundant messages, per InputRedundancy.ts).
    this._lastSentSeq = seq;
  }

  setReady(ready: boolean): void {
    // The action name MUST be 'LOBBY_READY': that is the only name the server's
    // lobby-action set (`index.ts` `lobbyActions`) admits, and the only name
    // `LobbyManager.handleLobbyAction` switches on to flip `actor.ready` and
    // run `_checkAllReady`. A bare 'READY' is not in that set, so it falls
    // through to `sessions.get(sessionId)?.handleAction(...)` — and while the
    // room is still 'waiting' there is no session, so the action is dropped in
    // silence. The player never becomes ready, the countdown never starts, no
    // GAME_START is ever sent, and the client's sync gate stays 'locked' for
    // the whole session: input is blocked and the player cannot move.
    //
    // An earlier WIP pass changed this to 'READY' under a comment claiming
    // 'LOBBY_READY' was dropped as an unknown action. That was the drift: the
    // server-side set and switch have always used 'LOBBY_READY'. See
    // `test/client/engine/network/MultiplayerClient.readyAction.test.ts`.
    this.sendLobbyAction('LOBBY_READY', { ready });
  }

  sendLobbyTeam(team: 'attacker' | 'defender' | 'vampire' | 'human'): void {
    this.emit('action_sent', { action: 'LOBBY_TEAM', data: { team } });
    this._send({ type: 'ACTION', action: 'LOBBY_TEAM', data: { team } });
  }

  sendLobbyAction(action: string, data: Record<string, unknown>): void {
    this.emit('action_sent', { action, data });
    this._send({ type: 'ACTION', action, data });
  }

  sendGameplayCommand(command: string, data: Record<string, unknown>): void {
    this.emit('action_sent', { action: `gameplay:${command}`, data });
    
    // Track outgoing command for network sync debugging
    networkTrafficDebugger.trackOutgoing(
      'GAMEPLAY_COMMAND',
      data,
      command,
      this._playerId,
      (data.entityId as string | undefined) || undefined,
    );
    
    this._send({ type: 'GAMEPLAY_COMMAND', command, data });
  }

  /**
   * Send a dev-only command to the server (DEV_COMMAND). The server ignores
   * these in production. Used by the admin panel to drive server-authoritative
   * state that the client cannot own — e.g. `set_time` for the day/night cycle.
   */
  sendDevCommand(command: string, data?: Record<string, unknown>): void {
    this.emit('action_sent', { action: `dev:${command}`, data: data ?? {} });
    this._send({ type: 'DEV_COMMAND', command, data });
  }

  /**
   * Broadcast local player avatar appearance to all peers in the room.
   * The server must handle ACTION: PLAYER_APPEARANCE and forward it as
   * PLAYER_APPEARANCE to all other clients.
   */
  sendAppearance(appearance: {
    modelVariant?: string;
    gender?: string;
    raceId?: string;
    vocationId?: string;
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
  }): void {
    this._send({ type: 'ACTION', action: 'PLAYER_APPEARANCE', data: { appearance } });
  }

  /**
   * Additive sync hook for ability runtime state (cooldowns/tags/current cast).
   */
  sendAbilityStateSync(data: {
    abilityId: string;
    cooldown?: number;
    tags?: string[];
  }): void {
    this.sendLobbyAction('ABILITY_STATE_SYNC', {
      playerId: this._playerId,
      ...data,
    });
  }

  /**
   * Additive sync hook for inventory/equipment snapshots.
   */
  sendInventoryStateSync(data: {
    equipped?: string[];
    activeSlot?: string;
  }): void {
    this.sendLobbyAction('INVENTORY_STATE_SYNC', {
      playerId: this._playerId,
      ...data,
    });
  }

  /**
   * Additive sync hook for vitals channels (health/shield/mana).
   */
  sendAttributeStateSync(data: {
    health?: number;
    maxHealth?: number;
    shield?: number;
    maxShield?: number;
    mana?: number;
    maxMana?: number;
  }): void {
    this.sendLobbyAction('ATTRIBUTE_STATE_SYNC', {
      playerId: this._playerId,
      ...data,
    });
  }

  setMap(mapId: string): void {
    this._send({ type: 'ACTION', action: 'LOBBY_MAP', data: { mapId } });
  }

  setMode(mode: MultiplayerModeId): void {
    this._send({ type: 'ACTION', action: 'LOBBY_MODE', data: { mode } });
  }

  updateSettings(settings: Partial<HostedRoomConfig>): void {
    this._send({ type: 'ACTION', action: 'LOBBY_SETTINGS', data: settings });
  }

  sendDamage(targetId: string, amount = 25): void {
    this._send({ type: 'ACTION', action: 'PLAYER_DAMAGE', data: { targetId, amount } });
  }

  requestRespawn(): void {
    this._send({ type: 'ACTION', action: 'RESPAWN_REQUEST', data: {} });
  }

  requestFullSync(): void {
    this._send({ type: 'FULL_SYNC_REQ' });
  }

  markGameplayReady(): void {
    this._inGame = true;
  }

  sendWorldObjectPlace(obj: WorldObjectData): void {
    this._send({ type: 'ACTION', action: 'WORLD_OBJECT_PLACE', data: obj });
  }

  sendWorldObjectRemove(id: string): void {
    this._send({ type: 'ACTION', action: 'WORLD_OBJECT_REMOVE', data: { id } });
  }

  sendWorldObjectUpdate(obj: WorldObjectData): void {
    this._send({ type: 'ACTION', action: 'WORLD_OBJECT_UPDATE', data: obj });
  }

  sendWorldObjectGrab(id: string): void {
    this._send({ type: 'ACTION', action: 'world_object_grab', data: { id } });
  }

  sendWorldObjectMoveIntent(id: string, position: Vec3): void {
    this._send({ type: 'ACTION', action: 'world_object_move', data: { id, position } });
  }

  sendWorldObjectRelease(id: string): void {
    this._send({ type: 'ACTION', action: 'world_object_release', data: { id } });
  }

  /**
 * Ask the server to accept a pickup of `dropId`.
 *
 * Returns whether the message actually left, like the inventory sends. A caller
 * that cannot tell "sent" from "silently dropped into a closed socket" has no way
 * to distinguish "the server is thinking about it" from "the server never heard of
 * this drop", and those need opposite answers about whether the item is still on
 * the ground.
 */
sendItemPickupIntent(dropId: string): boolean {
    if (!this.isSocketOpen()) return false;
    this._send({ type: 'ACTION', action: 'item_pickup_intent', data: { id: dropId } });
    return true;
  }

  /**
   * True when a message would actually leave this client.
   *
   * Exists because `_send` drops silently when the socket is not open, and every
   * inventory mutation is request/response: the client applies its optimistic
   * change, sends, and waits for the server's `INVENTORY_SYNC`. A dropped send is
   * therefore not a no-op, it is a permanent divergence — the item moved on this
   * machine and not on the server's. Callers check this and fall back to the REST
   * path rather than waiting forever for an answer that is not coming.
   */
  isSocketOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  /**
   * Inventory mutations over the socket.
   *
   * WHY THESE EXIST AND WHY THE SERVER ALREADY HANDLED THEM
   * =======================================================
   * `server/src/index.ts` has handled `INVENTORY_REQUEST`, `INVENTORY_MOVE`,
   * `INVENTORY_EQUIP` and `INVENTORY_DROP` from the start, and derives the player id
   * from the CONNECTION. No client ever sent one: the inventory went over HTTP
   * `POST /inventory/:playerId/move|equip|drop` instead, where `:playerId` is
   * whatever the caller put in the path and nothing checks it. Any anonymous caller
   * could move, equip or drop any player's inventory by id.
   *
   * So this is not a new protocol. It is the existing one, connected to the client
   * that was missing from it — and it retires the IDOR as a side effect rather
   * than as a separate patch.
   *
   * All four return whether the message went out, for the reason above.
   */
  sendInventoryRequest(): boolean {
    if (!this.isSocketOpen()) return false;
    this._send({ type: 'INVENTORY_REQUEST' });
    return true;
  }

  sendInventoryMove(instanceId: string, toX: number, toY: number): boolean {
    if (!this.isSocketOpen()) return false;
    this._send({ type: 'INVENTORY_MOVE', instanceId, toX, toY });
    return true;
  }

  /**
   * Toggles an item into or out of an equipment slot.
   *
   * Typed as `EquipmentSlot` rather than `string` even though the server validates
   * with `isEquipmentSlot` and substitutes `weapon` for anything else. The server
   * check is the security boundary; this type is the compile-time half, and letting
   * a bare `string` through here would mean the only thing keeping a nonsense slot
   * off the wire was a runtime guard on the other machine.
   */
  sendInventoryEquip(instanceId: string, slot: EquipmentSlot): boolean {
    if (!this.isSocketOpen()) return false;
    this._send({ type: 'INVENTORY_EQUIP', instanceId, slot });
    return true;
  }

  /**
 * Ask the server to drop an item, which means: consume it AND put it in the world.
 *
 * SENT AS A SESSION ACTION, NOT AS THE TOP-LEVEL `INVENTORY_DROP` MESSAGE.
 * The top-level message is handled by the connection layer, which has no world and
 * could only ever delete the row — so a "confirmed" drop through that path removed
 * the item and placed nothing anywhere. `GameSession._handleInventoryDrop` consumes
 * and places in one authoritative step, at the actor's own position rather than at
 * a position the client supplies, and broadcasts `WORLD_OBJECT_PLACE` so the item
 * appears for everyone.
 *
 * The top-level `INVENTORY_DROP` handler has been removed for that reason: two drop
 * paths where one deletes and one places is exactly the split this transport work
 * exists to end.
 */
  sendInventoryDrop(instanceId: string): boolean {
    if (!this.isSocketOpen()) return false;
    this._send({ type: 'ACTION', action: 'inventory_drop', data: { instanceId } });
    return true;
  }

  /**
   * Tell the server the player's toolbar pin arrangement, as a session action.
   *
   * The WHOLE map, not a delta. The client owns the arrangement while the player is
   * dragging it and knows the complete state, and "unpin everything" has no
   * expression as a single-pin message — which is why there is no `instanceId: null`
   * verb here and no separate unpin path on the server.
   *
   * Returns whether the message left, like every other inventory send. A pin set
   * that never reaches the server is not a cosmetic loss: it is a hotbar that
   * reverts on the next reload, and the caller has to be able to say so.
   */
  sendToolbarPins(pins: Record<string, string>): boolean {
    if (!this.isSocketOpen()) return false;
    this._send({ type: 'ACTION', action: 'inventory_toolbar_pins', data: { pins } });
    return true;
  }

  /**
   * Ask the server to accept a quest.
   *
   * A REQUEST, never a local accept. The client used to be able to open a quest
   * on its own, which is what made a quest log diverge between two players in the
   * same session; this is the whole point of the server authority, so there is
   * deliberately no local counterpart that could apply optimistically. The server
   * answers with `QUEST_STATE` or `QUEST_REFUSED`.
   */
  sendQuestAccept(questId: string): void {
    this._send({ type: 'GAMEPLAY_COMMAND', command: 'quest_accept', data: { questId } });
  }

  /**
   * Ask the server to turn a finished quest in.
   *
   * The reward is paid by the server, into the server inventory, and the client
   * learns about it through the resulting `INVENTORY_SYNC`. So this is never
   * followed by a local grant: a client-side grant here would mint a second copy
   * of every reward item.
   */
  sendQuestClaim(questId: string): void {
    this._send({ type: 'GAMEPLAY_COMMAND', command: 'quest_claim', data: { questId } });
  }

  /**
   * Report that the player entered an NPC's ring.
   *
   * An INTENT. The server checks the player's own position against the shared
   * `AURELIA_NPCS` table before crediting, so this cannot be used to complete the
   * daily from a field — a client allowed to *assert* a visit would make the whole
   * server authority decorative.
   *
   * Sent once per entry, not per frame: the director edge-latches on the NPC set,
   * so standing in a ring produces one message rather than sixty a second.
   */
  sendQuestVisit(npcId: string): void {
    this._send({ type: 'GAMEPLAY_COMMAND', command: 'quest_visit', data: { npcId } });
  }

  /**
   * Report that the player arrived in a zone (reach-zone quest intent).
   *
   * An INTENT. The server validates the player's position against the zone's
   * discovery boundary before crediting.
   */
  sendQuestReachZone(zoneId: string): void {
    this._send({ type: 'GAMEPLAY_COMMAND', command: 'quest_reach_zone', data: { zoneId } });
  }

  /**
   * Report that the player activated a waypoint (discovery intent).
   *
   * An INTENT. The server validates the player's position against the waypoint's
   * interaction radius before crediting. Includes current position so the server
   * can verify without reading stale state.
   */
  sendWaypointDiscover(waypointId: string, x: number, z: number): void {
    this._send({ type: 'GAMEPLAY_COMMAND', command: 'waypoint_discover', data: { waypointId, x, z } });
  }

  /**
   * Request a teleport to another discovered waypoint.
   *
   * An INTENT. The server validates position, discovery state, and combat lock.
   * Includes current position so the server can verify the source waypoint.
   */
  sendWaypointTeleport(targetWaypointId: string, x: number, z: number): void {
    this._send({ type: 'GAMEPLAY_COMMAND', command: 'waypoint_teleport', data: { targetWaypointId, x, z } });
  }

  /**
   * Phase 7: world map — report that the player walked a region connection.
   *
   * An INTENT. The session validates the connection id against the authored
   * table and credits the walk; the server is the sole owner of the ledger.
   * Without this method the three `worldmap_*` server handlers were wired to
   * their options and reachable by NOTHING on the client — the classic shape
   * of a server feature with no wire.
   */
  sendWorldMapWalkConnection(connectionId: string): void {
    this._send({ type: 'GAMEPLAY_COMMAND', command: 'worldmap_walk_connection', data: { connectionId } });
  }

  /**
   * Phase 7: world map — report that the player completed an act.
   */
  sendWorldMapCompleteAct(actId: string): void {
    this._send({ type: 'GAMEPLAY_COMMAND', command: 'worldmap_complete_act', data: { actId } });
  }

  /**
   * Phase 7: world map — request that a gate be unlocked.
   */
  sendWorldMapUnlockGate(gateId: string): void {
    this._send({ type: 'GAMEPLAY_COMMAND', command: 'worldmap_unlock_gate', data: { gateId } });
  }

  /**
   * Request entry into an instanced dungeon via an authored portal.
   * Server validates authoritative position/proximity and provisions a separate
   * dungeon instance session, then replies with `dungeon_portal_result` and a
   * `GAME_START` for the dungeon map when accepted.
   */
  sendEnterDungeonPortal(portalId: string): void {
    this._send({ type: 'ENTER_DUNGEON_PORTAL', portalId });
  }

  /** Latest authoritative life state for a session player, or ALIVE if never reported. */
  getLifeState(sessionPlayerId: string): PlayerLifeState {
    return this._lifeStates.get(sessionPlayerId)?.lifeState ?? 'ALIVE';
  }

  getLifeStateEntry(sessionPlayerId: string) {
    return this._lifeStates.get(sessionPlayerId) ?? null;
  }

  isLocalPlayerDowned(): boolean {
    return this._playerId !== '' && this.getLifeState(this._playerId) === 'DOWNED';
  }

  /** Session ids currently DOWNED (server-reported). */
  getDownedPlayerIds(): string[] {
    const out: string[] = [];
    for (const [id, entry] of this._lifeStates) {
      if (entry.lifeState === 'DOWNED') out.push(id);
    }
    return out;
  }

  /** Begin holding a revive on a downed teammate (server validates range/state). */
  sendReviveStart(targetSessionPlayerId: string): void {
    this._send({ type: 'REVIVE_START', targetSessionPlayerId });
  }

  sendReviveCancel(): void {
    this._send({ type: 'REVIVE_CANCEL' });
  }

  /** Give up while downed: respawn now at the zone respawn point. */
  sendGiveUpRespawn(): void {
    this._send({ type: 'GIVE_UP_RESPAWN' });
  }

  /** Server-authoritative vendor purchase (hub MP path). */
  sendVendorBuy(vendorId: string, entryId: string): void {
    this._send({ type: 'VENDOR_BUY', vendorId, entryId });
  }

  /** Party membership command. The server answers with `party_state`/`party_error`. */
  sendPartyCommand(command: PartyCommand): void {
    this._send({ type: 'PARTY_COMMAND', command });
  }

  /** Raid command. The server answers with `raid_state`/`raid_ready_check`. */
  sendRaidCommand(command: RaidCommand): void {
    this._send({ type: 'GAMEPLAY_COMMAND', command: 'raid_command', data: { raid: command } });
  }

  /** RP proximity speech on one of the six RP channels. The wire channel
   *  stays the chat channel the server already routes (`say` rides `local`);
   *  the RP channel travels alongside so the server applies ITS range table,
   *  not the client's. */
  sendRPChat(channel: RPChatChannel, text: string): void {
    this._send({ type: 'GAMEPLAY_COMMAND', command: 'chat_send', data: { channel, rpChannel: channel, text } });
  }

  // ─── Phase 6: Mount system ─────────────────────────────────────────────────
  /**
   * Request to summon the player's mount.
   *
   * An INTENT. The server validates combat lock, cooldown, and variant ownership.
   * Includes current position so the server spawns the mount at the right place.
   */
  sendMountSummon(variantId: string, x: number, y: number, z: number): void {
    this._send({ type: 'GAMEPLAY_COMMAND', command: 'mount_summon', data: { variantId, x, y, z } });
  }

  /**
   * Request to dismiss the player's mount.
   *
   * An INTENT. The server validates ownership and applies the dismiss cooldown.
   */
  sendMountDismiss(): void {
    this._send({ type: 'GAMEPLAY_COMMAND', command: 'mount_dismiss', data: {} });
  }

  /**
   * Request to equip mount gear.
   *
   * An INTENT. The server validates ownership, slot compatibility, and inventory.
   */
  sendMountGearEquip(gearId: string, slot: string): void {
    this._send({ type: 'GAMEPLAY_COMMAND', command: 'mount_gear_equip', data: { gearId, slot } });
  }

  /**
   * Request to unequip mount gear.
   *
   * An INTENT. The server validates ownership and slot.
   */
  sendMountGearUnequip(slot: string): void {
    this._send({ type: 'GAMEPLAY_COMMAND', command: 'mount_gear_unequip', data: { slot } });
  }

  get playerId(): string { return this._playerId; }
  get accountPlayerId(): string { return this._accountPlayerId; }
  get roomId(): string { return this._roomId; }
  get connected(): boolean { return this._connected; }
  get worldSeed(): number | undefined { return this._worldSeed; }
  /**
   * The server's world map progress, as learned from the handshake.
   *
   * The same value published on the `server_handshake` event, readable by a
   * consumer that missed the event (a late subscriber, or one that constructs
   * after the handshake has already arrived).
   */
  getWorldMapState(): WorldMapLedger | undefined { return this._worldMapState; }
  get inGame(): boolean { return this._inGame; }
  get rtt(): number { return this._rtt; }
  get identitySnapshot(): { userId: string; isGuest: boolean; permissions: string[] } | null {
    return this._identitySnapshot
      ? {
          userId: this._identitySnapshot.userId,
          isGuest: this._identitySnapshot.isGuest,
          permissions: [...this._identitySnapshot.permissions],
        }
      : null;
  }
  getLastLobbyState(): LobbyState | null { return this._lastLobbyState ? { ...this._lastLobbyState, players: [...this._lastLobbyState.players] } : null; }
  /**
   * The map of the session this socket is in, or null before any `GAME_START`.
   *
   * Prefer `getLastLobbyState()?.selectedMap` when it exists — it is the
   * server's room state mirrored back, and it is the field the rest of the
   * client already reads. This is the fallback for the one arrival path that
   * has no lobby state at all.
   */
  getSessionMap(): string | null {
    return this._lastLobbyState?.selectedMap ?? this._lastGameStartMap ?? null;
  }
  /**
   * Whether the server currently owns the mob population.
   *
   * Mirrors `GameSession.isAureliaFrontierSession()` on the server, which reads
   * `room.selectedMap`. The client has two ways to know that map and must use
   * both: gating on the lobby state alone left a late joiner — who has none —
   * running the singleplayer spawner inside a session the server was already
   * simulating, so he fought a local zombie population the host never saw.
   */
  isFrontierSessionActive(): boolean {
    if (!this._connected) return false;
    return isAureliaFrontierMap(this.getSessionMap());
  }
  getLastRoundState(): RoundState | null { return this._lastRoundState ? { ...this._lastRoundState } : null; }
  getLastAuthoritativeSnapshot(): AuthoritativeSnapshotPayload | null {
    return this._lastAuthoritativeSnapshot
      ? {
          ...this._lastAuthoritativeSnapshot,
          entities: this._lastAuthoritativeSnapshot.entities.map((entity) => ({ ...entity })),
          events: this._lastAuthoritativeSnapshot.events.map((event) => ({ ...event })),
          round: this._lastAuthoritativeSnapshot.round ? { ...this._lastAuthoritativeSnapshot.round } : undefined,
        }
      : null;
  }
  getLastAuthoritativeSnapshotAgeMs(): number | null {
    return this._lastAuthoritativeSnapshotAt > 0 ? Engine.time.now() - this._lastAuthoritativeSnapshotAt : null;
  }
  getLastValidSnapshotTick(): number | null {
    return this._lastValidSnapshotTick;
  }

  getServerHttpBaseUrl(): string | null {
    if (!this._serverUrl) return null;
    try {
      const parsed = new URL(this._serverUrl, window.location.href);
      parsed.protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:';
      parsed.pathname = '';
      parsed.search = '';
      parsed.hash = '';
      return parsed.toString().replace(/\/$/, '');
    } catch {
      return null;
    }
  }

  getProtocolDiagnostics(): MultiplayerProtocolDiagnostics {
    return {
      recentIncoming: this._recentIncoming.map((entry) => ({ ...entry })),
    };
  }

  setLatencySimulationLabel(label: string): void {
    this._latencySimulationLabel = label;
  }

  getDebugStats(): MultiplayerDebugStats {
    // Packet-rate windows use WALL time: the deterministic simulation clock
    // does not advance 1:1 with real time, which collapsed the 1s window and
    // made packetsInPerSec read 0 despite live traffic (harness gate m6).
    const now = Date.now();
    this._pruneIncomingPacketTimes(now);
    this._outgoingPacketTimes = this._outgoingPacketTimes.filter((ts) => now - ts <= 1000);
    if (this._lastWorldDeltaAt > 0) {
      this._interpolationDelayMs = now - this._lastWorldDeltaAt;
    }

    return {
      pingMs: this._rtt,
      packetsInPerSec: this._incomingPacketTimes.length,
      packetsOutPerSec: this._outgoingPacketTimes.length,
      latencySimulation: this._latencySimulationLabel,
      interpolationDelayMs: this._interpolationDelayMs,
      snapshotHashMismatches: this._snapshotHashMismatches,
      bytesInPerSec: this._bytesInWindow(now),
      bytesOutPerSec: this._bytesOutWindow(now),
    };
  }

  /**
   * The bytes received in the current one-second window.
   *
   * A window, not a running total: the question is "how much is coming at
   * me right now", which is the question the server's outbound cap answers.
   */
  private _bytesInWindow(now: number): number {
    if (now - this._bytesInWindowStartedAt >= 1000) {
      this._bytesInWindowStartedAt = now;
      this._bytesInCurrentWindow = 0;
    }
    return this._bytesInCurrentWindow;
  }

  /**
   * Count the bytes of one received frame.
   */
  private _recordIncomingBytes(byteLength: number): void {
    const now = Date.now();
    if (now - this._bytesInWindowStartedAt >= 1000) {
      this._bytesInWindowStartedAt = now;
      this._bytesInCurrentWindow = 0;
    }
    this._bytesInCurrentWindow += byteLength;
  }

  /**
   * The bytes sent in the current one-second window.
   */
  private _bytesOutWindow(now: number): number {
    if (now - this._bytesOutWindowStartedAt >= 1000) {
      this._bytesOutWindowStartedAt = now;
      this._bytesOutCurrentWindow = 0;
    }
    return this._bytesOutCurrentWindow;
  }

  private _connect(wsUrl: string, playerName: string, allowLateJoin = false): void {
    if (this.ws) this.disconnect();

    this._serverUrl = wsUrl;
    this._playerName = playerName;
    // Player identity MUST come from real (non-deterministic) entropy.
    // The previous generation used Engine.time.now() + Engine.random (the
    // deterministic simulation clock + seeded RNG): two fresh clients booting
    // the same build produced IDENTICAL ids, so a join overwrote the host in
    // every playerId-keyed map on the server (one ghost player, host
    // GAME_START lost). Use Web Crypto / Math.random (non-seeded) instead.
    this._playerId = `player_${Date.now()}_${(typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 6))}`;
    this._reconnectAttempts = 0;
    this._reconnectSuspended = false;
    this._doConnect(allowLateJoin);
  }

  private _getProtocolHandshake(): Record<string, unknown> {
    const collisionHandshake = this._collisionAuthoritySystem?.getHandshake();
    return {
      collisionAuthority: collisionHandshake
        ? {
            version: collisionHandshake.version,
            checksum: collisionHandshake.checksum,
          }
        : undefined,
      snapshotSchemaVersion: SNAPSHOT_SCHEMA_VERSION,
    };
  }

  /**
   * The server-stamped wire protocol version (`AUTH_CONTEXT` / `JOIN_ACK` /
   * `GAME_START`). Present-and-incompatible is a loud stop: suspend reconnect,
   * surface the mismatch, close the socket — the same fate as a handshake
   * mismatch. Absent is tolerated (a server predating the field); the
   * snapshot/collision handshake in `_validateServerProtocol` still gates.
   */
  private _validateProtocolVersion(value: unknown): boolean {
    if (typeof value !== 'number') return true;
    if (Math.floor(value) === PROTOCOL_VERSION) return true;
    this._handleProtocolMismatch(
      `Protocol version mismatch: client ${PROTOCOL_VERSION} vs server ${value}`,
    );
    return false;
  }

  private _handleProtocolMismatch(message: string, code = 'PROTOCOL_MISMATCH'): void {
    this._reconnectSuspended = true;
    this._reconnectAttempts = this._maxReconnectAttempts;
    this.emit('error', { message, code });
    gameBus.emit('networkLifecycle', {
      source: 'MultiplayerClient',
      state: 'protocol_mismatch',
      detail: message,
      playerId: this._playerId,
      roomId: this._roomId,
    });
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.close();
    }
  }

  /**
 * @param protocol   The server's handshake envelope.
 * @param mapId      The map this handshake is for, when the caller knows it.
   JOIN_ACK carries no map, so it arrives `undefined` and the value is corrected by
   the GAME_START call that follows — which is also the one that matters, because the
   world builder runs after that.
 * @param sessionId  The room id the server seeded the map's geometry with. Required
   alongside `mapId` for maps that seed crates from it; when either is missing there
   is no layout on this side that can be hashed, so the GEOMETRY check is deferred to
   the call that does have both rather than refused.
 */
  private _validateServerProtocol(
    protocol: Record<string, unknown> | undefined,
    mapId?: string,
    sessionId?: string,
  ): boolean {
    if (!protocol) return true;
    // THE HANDSHAKE IS WHERE THE SERVER'S TICK RATE IS LEARNED.
    //
    // This runs on every validated handshake, and it is the ONLY place the
    // client learns the rate: the server stopped broadcasting it 60 times a
    // second, so a client that did not read it here would be ASSUMING 60
    // forever — against a 20 Hz server, every interpolation window and every
    // state-send cadence would be wrong by a factor of three.
    //
    // It runs BEFORE the version and checksum checks, so a handshake that is
    // REJECTED still published what it said — and the rejection path below
    // closes the session anyway, so a rate learned from a rejected handshake
    // is never acted on for longer than the rejection takes.
    this._applyServerHandshake(protocol);
    const snapshotSchemaVersion = typeof protocol.snapshotSchemaVersion === 'number'
      ? protocol.snapshotSchemaVersion
      : undefined;
    if (!isSupportedSnapshotSchema(snapshotSchemaVersion)) {
      this._handleProtocolMismatch(`Unsupported snapshot schema version: ${String(snapshotSchemaVersion)}`);
      return false;
    }

    const expectedCollision = this._collisionAuthoritySystem?.getHandshake();
    const serverCollision = protocol.collisionAuthority as Record<string, unknown> | undefined;
    if (expectedCollision && serverCollision) {
      const serverVersion = typeof serverCollision.version === 'number' ? serverCollision.version : undefined;
      const serverChecksum = typeof serverCollision.checksum === 'string' ? serverCollision.checksum : undefined;
      if (serverVersion !== expectedCollision.version || serverChecksum !== expectedCollision.checksum) {
        this._handleProtocolMismatch('Collision authority checksum mismatch');
        return false;
      }

      // The GEOMETRY check, and a different question from the one above.
      //
      // `checksum` hashes `mapColliders.json`, which contains no Aurelia buildings
      // at all — those are computed — so two builds whose frontier walls disagree
      // still report the same `checksum`. `colliderChecksum` hashes the boxes
      // themselves and is the only field that describes what the server will
      // actually block shots with.
      //
      // THIS STAGE PROVES VERSION PARITY ONLY. It runs at protocol time, before the
      // world builder has registered anything, so the local side is still the shared
      // table compared against itself. Catching the builder drifting away from that
      // table needs the post-build comparison in
      // `CollisionAuthoritySystem.verifyRemoteColliderChecksum`, which has the
      // builder's own boxes to compare. Both are needed: this one is the only one
      // that runs early enough to stop a stale bundle entering the session at all.
      //
      // AND IT IS A CLAIM ABOUT ONE MAP. `colliderChecksum` hashes the boxes of the
      // map THIS room is running: the frontier's 219 buildings, an arena's authored
      // boxes plus its session-seeded crates, or the synthesized floor of an
      // unrecognised map id. Comparing it against the frontier table unconditionally
      // — which is what this did — made every non-frontier room fail its own
      // handshake and drop the player back to the server browser, because the table
      // describes a map the server is not running. So the local claim is now built
      // from the same `mapId` + `sessionId` the server hashed, and the check is
      // skipped while either is unknown rather than answered with the wrong map's
      // boxes.
      const serverColliderChecksum = typeof serverCollision.colliderChecksum === 'string'
        ? serverCollision.colliderChecksum
        : undefined;
      if (serverColliderChecksum === undefined) {
        // Absent, not mismatched. A server too old to send it cannot be checked, and
        // refusing here would lock out every un-updated peer rather than letting this
        // one client proceed — so it is reported and not fatal.
        this.emit('error', {
          message: 'Server did not advertise a collider geometry checksum; frontier line-of-sight '
            + 'cannot be verified for this session.',
          code: 'COLLIDER_CHECKSUM_UNAVAILABLE',
        });
      } else if (mapId === undefined || sessionId === undefined) {
        // Unknown, not mismatched — and logged rather than dropped, because a check
        // that silently stops running is indistinguishable from one that passes.
        // JOIN_ACK carries `roomId` but no map, so this is the normal path there;
        // GAME_START carries both and runs the real comparison below, still before
        // the world builder touches anything.
        console.info('[MultiplayerClient] Deferring collider geometry check until the map is known', {
          mapId: mapId ?? null,
          sessionId: sessionId ?? null,
        });
      } else if (this._collisionAuthoritySystem) {
        const localChecksum = this._collisionAuthoritySystem.getLocalColliderChecksum(mapId, sessionId);
        if (serverColliderChecksum !== localChecksum) {
          // Routed through the EXISTING mismatch path rather than a bare `throw`.
          // That path suspends reconnect, emits `error`, and closes the socket — so
          // the session does not stay half-alive in a state where hits are judged
          // against walls this client cannot render. `MultiplayerRuntimeCoordinator`
          // already turns that `error` event into a HUD notification, so the player
          // finds out. A throw here would be louder but survivable, which is the
          // worse outcome: a visible, ignored exception instead of a closed socket.
          this._handleProtocolMismatch(
            `ERR_COLLIDER_SCHEMA_MISMATCH: server geometry for map '${mapId}' `
            + `(${serverColliderChecksum}) does not match this client's ${localChecksum}.`,
            'ERR_COLLIDER_SCHEMA_MISMATCH',
          );
          return false;
        }

        // Hand the remote fingerprint over for the comparison that CANNOT happen
        // here. This runs before the world builder, so the check above only proved
        // version parity; the builder's own boxes arrive later and are compared
        // against this value once the world is built.
        this._collisionAuthoritySystem.noteRemoteColliderChecksum(serverColliderChecksum, mapId);
      }
    }

    return true;
  }

  private _buildWebSocketUrl(): string {
    const jwt = this._readStoredJwt();
    if (!jwt) {
      return this._serverUrl;
    }

    try {
      const parsed = new URL(this._serverUrl, window.location.href);
      parsed.searchParams.set('token', jwt);
      return parsed.toString();
    } catch {
      return this._serverUrl;
    }
  }

  private _readStoredJwt(): string | null {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }

    try {
      return window.localStorage.getItem(JWT_STORAGE_KEY);
    } catch {
      return null;
    }
  }

  /**
   * Persist a token the server just issued.
   *
   * Same key `AuthPlugin` writes, so the two cannot end up holding different tokens — two
   * writers on one credential would mean a refresh landing in one and the other re-presenting
   * the old one, which is the bug this is fixing.
   */
  private _storeJwt(token: string): void {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    try {
      window.localStorage.setItem(JWT_STORAGE_KEY, token);
    } catch {
      // A full or disabled localStorage costs the player a refresh, not their session: the
      // cookie path still authenticates the handshake. Not worth failing a connection over.
    }
  }

  /**
   * Forget the stored token.
   *
   * EXISTS FOR ONE SITUATION, and it is the one that locked people out: the refresh
   * failed, so there is no way back to that identity.
   *
   * A guest never had a way back. `/auth/refresh` mints from a 7-day server-side
   * session delivered as an HttpOnly cookie, and a guest has no session — the
   * endpoint answers 401 by design, because a caller it cannot authenticate must
   * not be handed a `guest_` identity *there*. So a guest whose 15-minute token
   * expired sat on a dead credential forever: every handshake re-presented it, every
   * handshake was refused with `AUTH_EXPIRED`, and the only way out was clearing
   * localStorage by hand. Fifteen minutes of playing, then a lockout, for someone
   * who never signed in.
   *
   * The dead token is worth nothing — an expired token is exactly the thing that
   * proves nothing, which is why `/auth/refresh` refuses to revive one. Sending it
   * again can only fail. Dropping it means the next handshake carries no token, and
   * `resolveAuthFromRequest` mints a guest identity from the connection.
   *
   * THE COST, stated plainly: a new guest id is a new player, so anything keyed to
   * the old one — the guest's inventory above all — is not carried over. That is a
   * real loss, and it is strictly smaller than being locked out of the client
   * entirely. A signed-in player with a live session never reaches this: their
   * refresh succeeds.
   */
  private _clearStoredJwt(): void {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    try {
      window.localStorage.removeItem(JWT_STORAGE_KEY);
    } catch {
      // Nothing to do: the next handshake simply presents whatever is still there,
      // which is the behaviour this method exists to improve, not to guarantee.
    }
  }

  /**
   * Has this token already run out?
   *
   * Read from the token's OWN `exp` claim rather than from a separately stored expiry, so the
   * question cannot be answered by a stale copy. A token whose payload will not decode is
   * treated as expired: sending a token we cannot read is how the original lockout happened,
   * and the refresh costs one request.
   */
  /**
   * Seconds until the token's `exp`, or null when the payload will not decode.
   * Diagnostic companion to `_isStoredJwtExpired`: when the server refuses a
   * presented token as expired although the pre-connect check passed it, the
   * two sides' readings of the same `exp` are the whole story — logging the
   * client's reading at presentation time is what tells them apart next run.
   */
  private _jwtSecondsUntilExpiry(token: string): number | null {
    try {
      const parts = token.split('.');
      if (parts.length !== 3) return null;
      const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: unknown };
      if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return null;
      return payload.exp - Math.floor(Date.now() / 1000);
    } catch {
      return null;
    }
  }

  private _isStoredJwtExpired(token: string): boolean {
    const parts = token.split('.');
    if (parts.length !== 3) return true;
    try {
      const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: unknown };
      if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return true;
      // 30s of slack, so a token does not expire in the gap between this check and the socket
      // opening. Without it, a connection started one second before expiry is refused one
      // second after — which is exactly the retry loop this is meant to end.
      return payload.exp - 30 <= Math.floor(Date.now() / 1000);
    } catch {
      return true;
    }
  }

  /**
   * The server's tick rate, as this client understands it.
   *
   * It is the value from the handshake's `simulation` block once one has
   * arrived, and the documented fallback before that. It is NEVER assumed to
   * be 60 because 60 is what the server used to do.
   */
  getServerTickRateHz(): number {
    return this._serverTickRateHz;
  }

  /**
   * Read the server's simulation profile out of a validated handshake and
   * publish it.
   *
   * THE RATE IS STATED ONCE. The server used to broadcast `TICK_SYNC` to every
   * client on every tick, carrying a number that cannot change for the life
   * of the session; the handshake states it once instead, and this is where
   * the client picks it up.
   *
   * A FALLBACK IS A REPORTED DECISION. A server that advertises no rate
   * leaves this client on the documented default, and that is logged — a
   * client quietly assuming 60 against a 20 Hz server is indistinguishable
   * from "the tick rate change did not work", which is exactly the failure
   * this read exists to prevent.
   */
  private _applyServerHandshake(protocol: Record<string, unknown> | undefined): void {
    const profile = readSimulationProfile(protocol);
    if (profile.tickRateHz !== undefined) {
      this._serverTickRateHz = profile.tickRateHz;
      this._serverTickRateFromHandshake = true;
    } else {
      console.info(
        '[MultiplayerClient] Handshake carried no simulation.tickRateHz; keeping the default server tick rate',
        { tickRateHz: this._serverTickRateHz },
      );
    }

    // Published, so that every consumer of the rate reads the SAME value
    // from the SAME place. A consumer that re-derived it from the protocol
    // would be a second owner of a number that the server states once.
    this._worldSeed = profile.worldSeed;
    // World map progress is published HERE, alongside the seed, for the same
    // reason: the server states it once in the handshake and every consumer
    // reads it from this one event. Before this, the server marshalled the
    // whole ledger into the handshake (`GameSession` ~:4415) and NO client
    // read it — the gate-hint layer in `AureliaFrontierRuntimeDirector` was
    // fed a `worldMapState` that was never assigned, so it returned on its
    // first line every frame. A correct payload nobody reads is the same
    // defect as a field nobody writes.
    this._worldMapState = readWorldMapLedger(protocol);
    this.emit('server_handshake', {
      protocol: protocol ?? {},
      tickRateHz: this._serverTickRateHz,
      worldSeed: profile.worldSeed,
      worldMapState: this._worldMapState,
    });
  }


  /**
   * Ask the server for a fresh token, using the session cookie.
   *
   * The cookie is the credential here and the expired token is not — which is why this
   * endpoint exists at all, and why the session store has to outlive the process.
   *
   * `credentials: 'include'` is not optional. Without it the browser omits the cookie on a
   * cross-origin request, the server answers 401, and the client is exactly where it started.
   * One retry, then give up and say so: a silent failure here would look like a network fault.
   */
  private async _refreshJwt(httpOrigin: string): Promise<boolean> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await fetch(`${httpOrigin}/auth/refresh`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
        });
        if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
          return false;
        }
        const body = await response.json() as { gameApiJwt?: unknown };
        if (typeof body.gameApiJwt !== 'string' || body.gameApiJwt.length === 0) {
          return false;
        }
        this._storeJwt(body.gameApiJwt);
        return true;
      } catch {
        // Fall through to the retry. A `fetch` rejection is a transport problem and is
        // frequently transient; a 401 is not, and returns above rather than looping.
      }
    }
    return false;
  }

  /** The http origin for a `ws(s)://` server URL, for the one endpoint that needs HTTP. */
  private _httpOriginFor(wsUrl: string): string | null {
    try {
      return new URL(wsUrl, window.location.href).origin.replace(/^ws/, 'http');
    } catch {
      return null;
    }
  }

  /**
   * Make sure this browser has a guest id cookie, and return it.
   *
   * Sixteen random bytes, base64url — which is 22 characters and inside the server's
   * `[A-Za-z0-9_-]{16,64}` without any encoding of ours. Generating it here rather
   * than asking the server for one is what makes it per-BROWSER: two profiles on one
   * machine each generate their own, which is the whole point.
   *
   * `crypto.randomUUID` is deliberately not used: it contains hyphens, which the
   * server's pattern happens to allow, but a 36-char uuid would sit at the top of the
   * accepted range and this is a label, not an identity document. `getRandomValues` is
   * used directly because a missing `crypto` must not take the connection down — the
   * server's IP fallback exists for exactly that case.
   */
  private _ensureGuestIdentityCookie(): string | null {
    if (typeof document === 'undefined') return null;
    const existing = /(?:^|;\s*)guest_id=([A-Za-z0-9_-]{16,64})(?:;|$)/.exec(document.cookie)?.[1];
    if (existing) return existing;

    try {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      let binary = '';
      for (const byte of bytes) binary += String.fromCharCode(byte);
      const id = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      // SameSite=Lax rather than Strict: this cookie rides a cross-origin WebSocket
      // handshake from the dev server on another port, and Strict would withhold it.
      // Lax still excludes cross-site requests, which is what a label needs.
      document.cookie = `guest_id=${id}; path=/; max-age=31536000; SameSite=Lax`;
      return id;
    } catch (error) {
      // No `crypto`, or cookies disabled. The server falls back to its network
      // fingerprint, which is the old behaviour — degraded, not broken.
      console.warn('[MultiplayerClient] Could not claim a guest identity cookie', error);
      return null;
    }
  }

  private _doConnect(allowLateJoin = this._pendingAllowLateJoin): void {
    // Claim a guest identity BEFORE the socket opens.
    //
    // A guest used to be identified by the server from the request's IP address, which
    // made the identity a property of the NETWORK: two browsers on one machine were
    // one player — a hosted room logged the same `playerId` for host and joiner, and
    // the lobby showed one person because the second person was the first — and every
    // device behind one router shared one `userId`, which is the inventory filename, so
    // a household shared one save.
    //
    // A cookie is per browser profile, which is the granularity a player reasons about,
    // and it survives a reload so the identity is stable within a browser. It is a
    // LABEL and not a credential: a guest has no session and no authority, and the
    // server validates the shape before using it.
    this._ensureGuestIdentityCookie();
    // Refresh BEFORE opening the socket, not after it is refused.
    //
    // The alternative is what this used to do: connect, get `AUTH_EXPIRED`, reconnect, get it
    // again. Each attempt costs a round trip and the reconnect budget is five, so a player who
    // had been away for a while burned the whole budget on a token the server had already told
    // them how to replace. Checking `exp` locally is free and the refresh is one request.
    if (!this._ensureFreshJwtBeforeConnect()) {
      this._connectNow(allowLateJoin);
      return;
    }
    this._connectWhenJwtReady(allowLateJoin);
  }

  /**
   * Returns true when a refresh is in flight and the caller must WAIT rather than connect.
   *
   * A boolean rather than a callback because the two outcomes are not symmetric: "connect now"
   * and "connect after the refresh resolves, if it worked" are different paths, and returning
   * a promise to be ignored would silently take the first one.
   */
  private _ensureFreshJwtBeforeConnect(): boolean {
    if (this._jwtRefreshInFlight) return true;

    const token = this._readStoredJwt();
    if (!token || !this._isStoredJwtExpired(token)) return false;

    const httpOrigin = this._httpOriginFor(this._serverUrl);
    if (!httpOrigin) return false;

    this._jwtRefreshInFlight = true;
    void this._refreshJwt(httpOrigin).then((refreshed) => {
      this._jwtRefreshInFlight = false;
      if (!refreshed) {
        // NO WAY BACK TO THIS IDENTITY, so stop pretending the token is worth
        // anything. It used to emit an error and stop, which for a guest was a
        // permanent lockout: `/auth/refresh` needs a session cookie, a guest has
        // no session, and the endpoint answers 401 by design. Every reconnect then
        // re-presented the same dead credential.
        //
        // Dropping it reconnects as a guest, which is what this client already does
        // for someone with no token at all. The notice says THAT, rather than
        // "sign in again" — which is advice a guest cannot follow and which sends
        // them looking for a login they never used.
        this._clearStoredJwt();
        this.emit('error', {
          message: 'Sign-in expired and could not be refreshed — reconnecting as a guest.',
          code: 'AUTH_REFRESH_FAILED',
        });
        console.warn('[MultiplayerClient] Token refresh failed; continuing as a guest with a new identity');
      }
      this._connectWhenJwtReady(this._pendingAllowLateJoin);
    });
    return true;
  }

  private _connectWhenJwtReady(allowLateJoin: boolean): void {
    // A second call means a connect was requested while the refresh was running. The refresh's
    // own `.then` will connect, so this one is dropped rather than opening two sockets.
    if (this._connectAfterRefreshScheduled) return;
    this._connectAfterRefreshScheduled = true;
    Promise.resolve().then(() => {
      this._connectAfterRefreshScheduled = false;
      if (!this._jwtRefreshInFlight && this.ws?.readyState !== WebSocket.OPEN) {
        this._connectNow(allowLateJoin);
      }
    });
  }

  private _connectNow(allowLateJoin: boolean): void {
    // An expired token is a dead credential. Presenting it gets a PRE-OPEN
    // AUTH_EXPIRED (the socket never opens), which burns a reconnect and leaves
    // the first hub join to time out while a manual join with a fresh token
    // works. Drop it here and connect as a guest immediately.
    const token = this._readStoredJwt();
    if (token && this._isStoredJwtExpired(token)) {
      this._clearStoredJwt();
    } else if (token) {
      const secondsLeft = this._jwtSecondsUntilExpiry(token);
      if (secondsLeft === null || secondsLeft < 300) {
        console.warn(
          `[MultiplayerClient] AUTH-DIAG presenting stored JWT with ${secondsLeft === null ? 'unreadable exp' : `${secondsLeft}s until exp`} (pre-connect check passed it as fresh)`,
        );
      }
    }
    const generation = ++this._connectGeneration;
    void this._connectWithMqttFallback(allowLateJoin, generation);
  }

  private async _connectWithMqttFallback(allowLateJoin: boolean, generation: number): Promise<void> {
    const credential = await this._requestMqttCredential();
    if (generation !== this._connectGeneration || this._reconnectSuspended) return;
    if (credential) {
      try {
        this._attachTransportSocket(
          await MqttTransportSocket.create(credential),
          allowLateJoin,
          generation,
          true,
        );
        return;
      } catch (error) {
        console.warn('[MultiplayerClient] MQTT connection could not be created; falling back to WebSocket.', error);
      }
    }
    this._openWebSocketFallback(allowLateJoin, generation);
  }

  private async _requestMqttCredential(): Promise<MqttTransportCredential | null> {
    const origin = this._httpOriginFor(this._serverUrl);
    if (!origin || typeof fetch !== 'function') return null;
    const headers: Record<string, string> = {};
    const jwt = this._readStoredJwt();
    if (jwt) headers.Authorization = `Bearer ${jwt}`;
    try {
      const response = await fetch(`${origin}/auth/mqtt-credential`, {
        method: 'POST',
        credentials: 'include',
        headers,
      });
      if (!response.ok) {
        if (response.status !== 503) {
          console.warn('[MultiplayerClient] MQTT credential request was rejected; using WebSocket fallback.', {
            status: response.status,
          });
        }
        return null;
      }
      const contentType = response.headers.get('content-type') ?? '';
      if (!contentType.includes('application/json')) {
        console.error('[MultiplayerClient] MQTT credential endpoint returned a non-JSON response.', { contentType });
        return null;
      }
      const value: unknown = await response.json();
      if (!isMqttTransportCredential(value)) {
        console.error('[MultiplayerClient] MQTT credential endpoint returned an invalid response.');
        return null;
      }
      return value;
    } catch (error) {
      console.warn('[MultiplayerClient] MQTT credential request failed; using WebSocket fallback.', error);
      return null;
    }
  }

  private _openWebSocketFallback(allowLateJoin: boolean, generation: number): void {
    try {
      this._attachTransportSocket(
        new WebSocketTransportSocket(this._buildWebSocketUrl()),
        allowLateJoin,
        generation,
        false,
      );
    } catch (error) {
      this.emit('error', { message: `Connection failed: ${String(error)}` });
    }
  }

  private _attachTransportSocket(
    socket: MultiplayerTransportSocket,
    allowLateJoin: boolean,
    generation: number,
    mqttTransport: boolean,
  ): void {
    // A new attach supersedes any previous socket: sever it first, or two
    // live sockets dispatch into one client (the generation guard on
    // onopen/onclose does not cover onmessage, and an already-open stale
    // socket never re-fires onopen to learn it is stale).
    if (this.ws && this.ws !== socket) {
      this._detachTransportSocket(this.ws);
    }
    this.ws = socket;
    // Binary frames arrive as ArrayBuffer rather than Blob. Without this the
    // server's `SNAPSHOT_BINARY=1` frames arrive undecodable — the browser
    // default is 'blob', and a Blob cannot be read synchronously here.
    socket.binaryType = 'arraybuffer';

    let didOpen = false;
    let fellBack = false;
    const fallbackBeforeOpen = (): void => {
      if (!mqttTransport || didOpen || fellBack || generation !== this._connectGeneration) return;
      fellBack = true;
      this._detachTransportSocket(socket);
      this._openWebSocketFallback(allowLateJoin, generation);
    };

    socket.onopen = () => {
      if (generation !== this._connectGeneration) {
        socket.close();
        return;
      }
      didOpen = true;
      this._connected = true;
      this._reconnectAttempts = 0;
      logEvent('network', 'WebSocket connected');
      gameBus.emit('networkLifecycle', {
        source: 'MultiplayerClient',
        state: 'connected',
        playerId: this._playerId,
        roomId: this._roomId,
      });
      if (this._pendingHostConfig) {
        this._send({
          type: 'HOST_GAME',
          playerId: this._playerId,
          name: this._playerName,
          settings: this._pendingHostConfig,
          appearance: this._pendingJoinAppearance,
          archetypeId: this._pendingJoinArchetypeId,
          characterId: this._pendingCharacterId,
          protocolVersion: PROTOCOL_VERSION,
          protocol: this._getProtocolHandshake(),
        });
      } else {
        this._send({
          type: 'PLAYER_JOIN',
          playerId: this._playerId,
          name: this._playerName,
          roomId: this._pendingJoinRoomId,
          allowLateJoin,
          appearance: this._pendingJoinAppearance,
          archetypeId: this._pendingJoinArchetypeId,
          characterId: this._pendingCharacterId,
          protocolVersion: PROTOCOL_VERSION,
          protocol: this._getProtocolHandshake(),
        });
      }
      this._startPing();
    };

    socket.onmessage = (event: MessageEvent) => {
      // Stale-socket guard, defense in depth behind handler detachment: a
      // frame from a superseded generation must never dispatch.
      if (generation !== this._connectGeneration) return;
      // Frames arrive in one of two encodings. The server sends JSON text
      // for everything, and BINARY for WORLD_DELTA when `SNAPSHOT_BINARY=1`
      // is set on the server. `String(event.data)` on an ArrayBuffer is
      // `"[object ArrayBuffer]"`, which JSON.parse rejects as a parse
      // error — so the old single path ate binary frames silently while
      // every server-side subsystem reported them sent. The client sees a
      // frozen world and nothing names the cause.
      //
      // Both paths end in the SAME dispatcher with the SAME message shape,
      // so no consumer downstream can tell the two encodings apart.
      if (event.data instanceof ArrayBuffer) {
        const bytes = new Uint8Array(event.data);
        if (!isBinarySnapshot(bytes)) {
          this._recordIncoming('[binary]', 'unknown', false);
          return;
        }
        const decoded = decodeSnapshotBinary(bytes);
        if (decoded === null) {
          this._recordIncoming('[binary]', 'parse_error', false);
          return;
        }
        this._incomingPacketTimes.push(Date.now());
        this._pruneIncomingPacketTimes(Date.now());
        this._recordIncomingBytes(bytes.byteLength);
        this._recordIncoming('[binary]', decoded.type, true);
        this._dispatchMessage(decoded);
        return;
      }
      if (typeof event.data === 'string') {
        this._handleMessage(event.data);
        return;
      }
      // A Blob (a runtime that ignored `binaryType = 'arraybuffer'`) or
      // anything else this client cannot read synchronously. Recorded and
      // dropped, never coerced into a string.
      this._recordIncoming('[binary]', 'unknown', false);
    };

    socket.onclose = (event: CloseEvent) => {
      if (generation !== this._connectGeneration || fellBack) return;
      if (!didOpen && mqttTransport) {
        fallbackBeforeOpen();
        return;
      }
      this._connected = false;
      this._inGame = false;
      this._stopPing();
      this.teardownEntityRegistry();
      const closeReason = event.reason || 'connection_closed';
      const closeCode = event.code ?? 0;
      logEvent('network', 'WebSocket disconnected', { closeCode, closeReason });
      // A PRE-OPEN AUTH_EXPIRED is the server saying the stored token is dead.
      // Discard it and reconnect WITHOUT it. Re-presenting the same token is what
      // burned the reconnect budget.
      if (!didOpen && /AUTH_EXPIRED/i.test(closeReason)) {
        this._clearStoredJwt();
        this._reconnectAttempts = 0;
        this._reconnectSuspended = false;
        this._tryReconnect();
        return;
      }
      // A pre-open 401 often carries NO reason (the browser hides the HTTP body).
      // If a token was presented and the socket never opened, the credential is
      // the suspect: drop it and retry once as a guest.
      //
      // BUT ONLY WHEN IT HAS ACTUALLY RUN OUT. A pre-open close with a code that
      // is not 1000/1001 is also what a NETWORK failure looks like (ECONNREFUSED,
      // a server restart, a dropped handshake) — and a fresh token is not the
      // suspect there. Discarding it would undo a refresh that just succeeded:
      // the player would come back as a guest after a transient outage, which is
      // the exact lockout `_refreshJwt` exists to end. The local `exp` check is
      // free and is the one thing that tells a dead credential from a live one;
      // a non-expired token that keeps failing the handshake falls through to the
      // normal reconnect budget instead of being thrown away on the first try.
      const presented = this._readStoredJwt();
      if (
        !didOpen
        && closeCode !== 1000
        && closeCode !== 1001
        && presented
        && this._isStoredJwtExpired(presented)
      ) {
        this._clearStoredJwt();
        this._reconnectAttempts = 0;
        this._reconnectSuspended = false;
        this._tryReconnect();
        return;
      }
      const expectedClose = this._reconnectSuspended || closeCode === 1000 || closeCode === 1001;
      console.warn(`[MultiplayerClient] WebSocket closed | code=${closeCode} | reason="${closeReason}" | wasClean=${event.wasClean} | didOpen=${didOpen}`);
      const payload = { reason: closeReason, code: closeCode, wasClean: event.wasClean };
      const willReconnect = !this._reconnectSuspended && this._reconnectAttempts < this._maxReconnectAttempts;
      if (willReconnect) {
        this.emit('connection_lost', payload);
      } else {
        this.emit('disconnected', { reason: closeReason });
      }
      gameBus.emit('networkLifecycle', {
        source: 'MultiplayerClient',
        state: 'connection_closed',
        playerId: this._playerId,
        roomId: this._roomId,
        closeCode,
        closeReason,
        wasClean: event.wasClean,
      });
      if (!this._reconnectSuspended && this.ws?.readyState !== WebSocket.OPEN) {
        this._tryReconnect();
      }
    };

    socket.onerror = () => {
      if (generation !== this._connectGeneration) return;
      if (!didOpen && mqttTransport) {
        fallbackBeforeOpen();
        return;
      }
      logEvent('network', 'WebSocket error');
      this.emit('error', { message: 'WebSocket error' });
    };
  }

  private _handleMessage(raw: string): void {
    this._incomingPacketTimes.push(Date.now());
    this._pruneIncomingPacketTimes(Date.now());
    this._recordIncomingBytes(raw.length);
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      this._recordIncoming(raw, 'parse_error', false);
      return;
    }

    this._recordIncoming(raw, typeof msg?.type === 'string' ? msg.type : 'unknown', true);
    this._dispatchMessage(msg);
  }

  /**
   * The one dispatch path for BOTH encodings.
   *
   * The JSON path parses text into a message object; the binary path hands
   * over the object `decodeSnapshotBinary` produced. Everything below this
   * line is encoding-agnostic, which is the property that keeps a format
   * change from being a behaviour change.
   */
  private _dispatchMessage(msg: any): void {

switch (msg.type) {
      case 'AUTH_CONTEXT': {
        if (!this._validateProtocolVersion(msg.protocolVersion)) break;
        const identitySnapshot = this._normalizeIdentitySnapshot(msg.identitySnapshot);
        if (!identitySnapshot) {
          break;
        }
        // One applier owns snapshot adoption (identity store, account-id
        // stamp, window globals) — AUTH_CONTEXT used to duplicate it inline.
        this._applyIdentitySnapshot(identitySnapshot);
        // THE SERVER REFRESHES THE TOKEN ON EVERY HANDSHAKE, AND THIS IS WHERE IT IS KEPT.
        //
        // `resolveAuthFromRequest` mints a new `gameApiJwt` for whichever identity it resolved
        // and the server now ships it in `AUTH_CONTEXT`. Before that it was minted and
        // discarded, so the client went on presenting the token from sign-in until its 900s TTL
        // ran out — at which point the socket was refused and the player was locked out until
        // they repeated the whole OAuth flow. Storing it makes the credential age from the last
        // connection instead of from the login.
        //
        // Only a STRING is stored. `AUTH_CONTEXT` also carries `expiresAtSeconds`, and writing
        // that next to the token would be a second copy of the same fact that could disagree
        // with the token's own `exp` claim — and the disagreement would be invisible.
        if (typeof msg.gameApiJwt === 'string' && msg.gameApiJwt.length > 0) {
          this._storeJwt(msg.gameApiJwt);
        }
        this.emit('auth_context', {
          identitySnapshot,
          sessionId: typeof msg.sessionId === 'string' ? msg.sessionId : null,
        });
        break;
      }
      case 'LOBBY_UPDATE':
        this._lastLobbyState = msg.lobby as LobbyState;
        this.emit('lobby_update', msg.lobby as LobbyState);
        break;
      case 'JOIN_ACK':
        if (!this._validateProtocolVersion(msg.protocolVersion)) break;
        if (!this._validateServerProtocol(msg.protocol as Record<string, unknown> | undefined)) break;
        if (this._pendingJoinRoomId && msg.roomId !== this._pendingJoinRoomId) {
          console.warn('[MultiplayerClient] JOIN_ACK room mismatch; rejecting stale/foreign lobby ack', {
            expectedRoomId: this._pendingJoinRoomId,
            receivedRoomId: msg.roomId,
            playerId: msg.playerId,
          });
          this.emit('error', {
            message: 'Join acknowledgement did not match the requested room',
            code: 'JOIN_ROOM_MISMATCH',
          });
          this.disconnect();
          break;
        }
        this._applyIdentitySnapshot(msg.identitySnapshot);
        this._bindAccountPlayerIdFromWire(msg);
        // The id this connection plays under in the room/session. Prefer the
        // session-scoped id when the server provides one (collision/late-join
        // safe) so local bindings, snapshots and entity ownership agree.
        this._playerId = (typeof msg.sessionPlayerId === 'string' && msg.sessionPlayerId.length > 0)
          ? msg.sessionPlayerId
          : msg.playerId;
        this._roomId = msg.roomId;
        this._pendingJoinRoomId = msg.roomId;
        if (!this._connected) {
          this._connected = true;
        }
        logEvent('network', `JOIN_ACK ${this._roomId}`);
        console.log('[MultiplayerClient] JOIN_ACK', {
          playerId: this._playerId,
          roomId: this._roomId,
          hosted: msg.hosted,
          identitySnapshot: msg.identitySnapshot,
          protocol: msg.protocol,
        });
        this.emit('connected', { playerId: this._playerId, roomId: this._roomId, hosted: msg.hosted });
        break;
      case 'GAME_START':
        if (!this._validateProtocolVersion(msg.protocolVersion)) break;
        if (!this._validateServerProtocol(
          msg.protocol as Record<string, unknown> | undefined,
          typeof msg.map === 'string' ? msg.map : undefined,
          // The room id the server seeded the map's geometry with — `room.id` on
          // the server side, `msg.sessionId` here. Absent means the caller cannot
          // name the layout, which defers the check instead of hashing with the
          // wrong seed; the session-mismatch guard below then rejects it anyway.
          typeof msg.sessionId === 'string' ? msg.sessionId : undefined,
        )) break;
        if (!msg.late) {
          const gameSessionId = typeof msg.sessionId === 'string' ? msg.sessionId : '';
          const expectedSessionId = this._roomId || this._pendingJoinRoomId || '';
          const hasDungeonTransfer = !!msg.dungeon || (typeof msg.sessionPlayerId === 'string' && msg.sessionPlayerId.length > 0 && !!expectedSessionId && gameSessionId !== '' && gameSessionId !== expectedSessionId);
          if ((!expectedSessionId || gameSessionId !== expectedSessionId) && !hasDungeonTransfer) {
            console.warn('[MultiplayerClient] Ignoring GAME_START due to session mismatch', {
              expectedSessionId,
              receivedSessionId: gameSessionId,
              late: !!msg.late,
              playerId: this._playerId,
            });
            this.emit('error', {
              message: 'Ignored GAME_START for mismatched or unknown room session',
              code: 'GAME_START_SESSION_MISMATCH',
            });
            break;
          }
          if (!this._playerId && !hasDungeonTransfer) {
            console.warn('[MultiplayerClient] Ignoring GAME_START because local player identity is not bound yet');
            this.emit('error', {
              message: 'Ignored GAME_START before JOIN_ACK identity binding completed',
              code: 'GAME_START_BEFORE_JOIN_ACK',
            });
            break;
          }
          // Explicit server-authorized instance transfer (e.g. overworld -> dungeon).
          // Adopt the new room/session and session-scoped player identity before sync/launch.
          if (hasDungeonTransfer) {
            const transferSessionPlayerId =
              (typeof msg.sessionPlayerId === 'string' && msg.sessionPlayerId.length > 0)
                ? msg.sessionPlayerId
                : (typeof msg.playerId === 'string' && msg.playerId.length > 0 ? msg.playerId : this._playerId);
            if (transferSessionPlayerId) this._playerId = transferSessionPlayerId;
            if (gameSessionId) {
              this._roomId = gameSessionId;
              this._pendingJoinRoomId = gameSessionId;
            }
            if (!this._connected) {
              this._connected = true;
              gameBus.emit('networkLifecycle', {
                source: 'MultiplayerClient',
                state: 'connected',
                playerId: this._playerId,
                roomId: this._roomId,
              });
            }
            this.emit('connected', { playerId: this._playerId, roomId: this._roomId, hosted: false });
          }
        }
        this._applyIdentitySnapshot(msg.identitySnapshot);
        this._bindAccountPlayerIdFromWire(msg);
        this._inGame = false;
        this._entitySyncCache.clear();
        // Recorded on EVERY game start, not only the late one: the normal path
        // has a lobby state to agree with it, and the two must not be able to
        // disagree about which world the session is in.
        this._lastGameStartMap = typeof msg.map === 'string' && msg.map.length > 0 ? msg.map : null;
        logEvent('network', `GAME_START ${msg.map ?? 'unknown'}`);
        console.log('[MultiplayerClient] GAME_START', {
          map: msg.map,
          mode: msg.mode,
          sessionId: msg.sessionId,
          late: !!msg.late,
          playerId: msg.playerId,
          sessionPlayerId: msg.sessionPlayerId,
          identitySnapshot: msg.identitySnapshot,
          protocol: msg.protocol,
          dungeon: msg.dungeon,
        });
        // Late join: server sends identity + room/session directly in GAME_START.
        if (msg.late) {
          const lateSessionPlayerId =
            (typeof msg.sessionPlayerId === 'string' && msg.sessionPlayerId.length > 0)
              ? msg.sessionPlayerId
              : (typeof msg.playerId === 'string' && msg.playerId.length > 0 ? msg.playerId : this._playerId);
          this._playerId = lateSessionPlayerId;
          this._roomId = typeof msg.sessionId === 'string' ? msg.sessionId : this._roomId;
          this._pendingJoinRoomId = this._roomId;
          if (!this._connected) {
            this._connected = true;
            gameBus.emit('networkLifecycle', {
              source: 'MultiplayerClient',
              state: 'connected',
              playerId: this._playerId,
              roomId: this._roomId,
            });
          }
          this.emit('connected', { playerId: this._playerId, roomId: this._roomId, hosted: false });
        }
        this.emit('sync_required', { map: msg.map, mode: msg.mode, sessionId: msg.sessionId, late: !!msg.late });
        this.emit('game_start', { map: msg.map, mode: msg.mode, sessionId: msg.sessionId, late: !!msg.late });
        break;
      case 'DUNGEON_PORTAL_RESULT': {
        this.emit('dungeon_portal_result', {
          ok: msg.ok === true,
          portalId: typeof msg.portalId === 'string' ? msg.portalId : '',
          dungeonId: typeof msg.dungeonId === 'string' ? msg.dungeonId : undefined,
          instanceId: typeof msg.instanceId === 'string' ? msg.instanceId : undefined,
          roomId: typeof msg.roomId === 'string' ? msg.roomId : undefined,
          map: typeof msg.map === 'string' ? msg.map : undefined,
          seed: typeof msg.seed === 'number' ? msg.seed : undefined,
          reason: typeof msg.reason === 'string' ? msg.reason : undefined,
          message: typeof msg.message === 'string' ? msg.message : undefined,
          topology: typeof msg.topology === 'string' ? msg.topology : undefined,
        });
        break;
      }
      case 'AUTHORITATIVE_SNAPSHOT':
        this._handleAuthoritativeSnapshot(msg);
        break;
      case 'FULL_SYNC_DATA': {
        const payload = this._normalizeSnapshotPayload(msg);
        console.log('[MultiplayerClient] FULL_SYNC_DATA', {
          localPlayerId: payload.localPlayerId,
          connectedPlayerId: this._playerId,
          roomId: this._roomId,
          tick: payload.tick,
          entityCount: payload.entities.length,
          hasRound: !!payload.round,
        });
        const shouldEmitAsAuthoritative = this._lastValidSnapshotTick == null
          || payload.tick > this._lastValidSnapshotTick;
        if (shouldEmitAsAuthoritative) {
          this._emitSnapshotPayload(payload);
        }
        const snapshotLocalPlayerId = typeof payload.localPlayerId === 'string' ? payload.localPlayerId : null;
        if (snapshotLocalPlayerId && !this._playerId) {
          console.log('[MultiplayerClient] Resolved local player id from full sync payload', {
            snapshotLocalPlayerId,
          });
          this._playerId = snapshotLocalPlayerId;
        }
        const resolvedLocalPlayerId = snapshotLocalPlayerId ?? (this._playerId || null);
        const eventPayload = {
          playerId: resolvedLocalPlayerId,
          tick: payload.tick,
          ack: payload.ack,
          entityCount: payload.entities.length,
          timestamp: payload.timestamp ?? Engine.time.now(),
          entities: payload.entities.map((entity) => ({ ...entity })),
          localPlayerId: snapshotLocalPlayerId ?? undefined,
        };
        this.emit('full_sync_data', eventPayload);
        gameBus.emit('FULL_SYNC_DATA', {
          playerId: resolvedLocalPlayerId,
          tick: eventPayload.tick,
          entityCount: eventPayload.entityCount,
          timestamp: eventPayload.timestamp,
          entities: eventPayload.entities.map((entity) => ({ ...entity })),
          localPlayerId: eventPayload.localPlayerId ?? resolvedLocalPlayerId,
        });
        gameBus.emit('FULL_SYNC_READY', {
          tick: eventPayload.tick,
          entityCount: eventPayload.entityCount,
          timestamp: eventPayload.timestamp,
        });
        gameBus.emit('FORCE_SNAPSHOT', {
          source: 'full_sync_data',
          timestamp: eventPayload.timestamp,
          snapshot: this._toForcedNetworkSnapshot(payload),
        });
        break;
      }
      case 'INITIAL_MAP_SYNC': {
        const payload = {
          mapData: msg.mapData as InitialMapSyncPayload,
          timestamp: typeof msg.timestamp === 'number' ? msg.timestamp : Engine.time.now(),
        };
        this.emit('initial_map_sync', payload);
        gameBus.emit('INITIAL_MAP_SYNC', payload);
        break;
      }
      case 'ENTITY_SPAWNED': {
        const spawnEvent = {
          entityId: String(msg.entityId ?? ''),
          playerId: typeof msg.playerId === 'string' ? msg.playerId : null,
          position: msg.position as Vec3 | undefined,
          isPlayerControlled: typeof msg.isPlayerControlled === 'boolean' ? msg.isPlayerControlled : undefined,
          timestamp: typeof msg.timestamp === 'number' ? msg.timestamp : Engine.time.now(),
        };
        this.emit('entity_spawned', spawnEvent);
        gameBus.emit('ENTITY_SPAWNED', {
          ...spawnEvent,
          source: 'server_entity_spawned',
        });
        break;
      }
      case 'WORLD_DELTA':
        this._handleLegacyWorldDelta(msg);
        break;
      case 'PLAYER_LEAVE':
        this.emit('player_leave', { playerId: msg.playerId });
        break;
      // The server emits this from `purgeDisallowedReplicatedObjects` for every
      // replicated object it drops (GameSession), and it had NO case here, so it
      // fell through to `default: break` and vanished. A destroyed player
      // avatar therefore stayed on screen until the next full sync or teardown.
      case 'ENTITY_DESTROY':
        this.emit('entity_destroyed', {
          entityId: typeof msg.entityId === 'string' ? msg.entityId : null,
          timestamp: Date.now(),
        });
        break;
      case 'PLAYER_KILLED':
        this.emit('player_killed', { killerId: msg.killerId, targetId: msg.targetId, stats: msg.stats });
        break;
      case 'PLAYER_LEVELED_UP':
        this.emit('player_leveled_up', {
          playerId: msg.playerId,
          level: msg.level,
          levelsGained: msg.levelsGained,
          creditsEarned: msg.creditsEarned,
          skillCredits: msg.skillCredits,
        });
        break;
      case 'PLAYER_DIED':
        this.emit('player_died', { playerId: msg.playerId, killedBy: msg.killedBy });
        break;
      case 'PLAYER_RESPAWN':
        this.emit('player_respawn', { playerId: msg.playerId, position: msg.position });
        break;
      case 'DUNGEON_RUN_SUMMARY':
        this.emit('dungeon_run_summary', msg);
        break;
      case 'PERK_TRIGGERED':
        this.emit('perk_triggered', msg);
        break;
      case 'VENDOR_RESULT':
        this.emit('vendor_result', msg);
        break;
      case 'PLAYER_LIFE_EVENT': {
        const downedUntilMs = typeof msg.downedUntilMs === 'number' ? msg.downedUntilMs : null;
        const entry = {
          lifeState: (msg.lifeState ?? 'ALIVE') as PlayerLifeState,
          reviveProgress: typeof msg.reviveProgress === 'number' ? msg.reviveProgress : 0,
          // Seed the countdown from the absolute deadline so the HUD is
          // correct between snapshots (and if the snapshot field is ever
          // absent); snapshot remaining-seconds then take over as truth.
          downedRemainingSec: downedUntilMs !== null
            ? Math.max(0, Math.ceil((downedUntilMs - Date.now()) / 1000))
            : 0,
          downedUntilMs,
          revivedByPlayerId: typeof msg.revivedByPlayerId === 'string' ? msg.revivedByPlayerId : null,
          invulnerableUntilMs: typeof msg.invulnerableUntilMs === 'number' ? msg.invulnerableUntilMs : null,
        };
        this._lifeStates.set(String(msg.playerId), entry);
        this.emit('player_life_event', { playerId: msg.playerId, ...entry });
        break;
      }
      case 'PLAYER_SHOOT':
        this.emit('player_shoot', {
          shooterId: msg.shooterId,
          origin: msg.origin as Vec3,
          direction: msg.direction as Vec3,
          hitId: msg.hitId ?? null,
          weapon: msg.weapon ?? 'pistol',
        });
        break;
      case 'COMBAT_EVENT':
        this.emit('combat_event', msg as CombatEvent);
        gameBus.emit('COMBAT_EVENT', msg);
        break;
      case 'AUDIO_EVENT':
        gameBus.emit('AUDIO_EVENT', {
          type: msg.subType,
          soundKey: msg.soundKey,
          category: msg.category,
          position: msg.position,
          volume: msg.volume,
          loop: msg.loop,
          durationMs: msg.durationMs,
          entityId: msg.entityId,
          trackId: msg.trackId,
          timestamp: msg.timestamp,
        });
        break;
      case 'HORDE_START_CONFIRMED':
        this.emit('horde_start_confirmed', {
          playerId: msg.playerId as string,
          timestamp: typeof msg.timestamp === 'number' ? msg.timestamp : Engine.time.now(),
        });
        gameBus.emit('horde_start_confirmed', {
          playerId: msg.playerId as string,
          timestamp: typeof msg.timestamp === 'number' ? msg.timestamp : Engine.time.now(),
        });
        // ONE canonical bus name. This used to also emit 'HORDE_START_CONFIRMED'
        // on the game bus — two names for one fact, whose only subscriber was
        // the never-constructed AIBehaviorSystem. Single name, single owner.
        break;
      case 'PLAYER_RELOAD':
        this.emit('player_reload', {
          playerId: msg.playerId as string,
          weaponId: (msg.weaponId as string) ?? 'pistol',
        });
        break;
      case 'PLAYER_EQUIP':
        this.emit('player_equip', {
          playerId: msg.playerId as string,
          weaponId: (msg.weaponId as string) ?? 'pistol',
          equipment: Array.isArray(msg.equipment) ? msg.equipment as string[] : [],
        });
        break;
      case 'ROUND_START':
        this._lastRoundState = msg.round as RoundState;
        this.emit('round_start', { round: msg.round as RoundState });
        break;
      case 'ROUND_END':
        this._lastRoundState = msg.round as RoundState;
        this.emit('round_end', { round: msg.round as RoundState, winner: msg.winner ?? null });
        break;
      case 'SCORE_UPDATE':
        this.emit('score_update', { players: msg.players ?? [] });
        break;
      case 'INVENTORY_SYNC':
        const inventorySyncPayload = { inventory: (msg.inventory ?? {}) as Record<string, unknown> };
        this.emit('inventory_sync', inventorySyncPayload);
        // BRIDGE to gameBus: Enable all domains (InventorySystem, UI, diagnostics, etc) to hear this event
        gameBus.emit('networkInventorySyncReceived', {
          inventory: inventorySyncPayload.inventory,
          timestamp: Engine.time.now(),
        });
        break;
      case 'INVENTORY_ERROR':
        const inventoryErrorPayload = { reason: (msg.reason as string) ?? 'unknown' };
        this.emit('inventory_error', inventoryErrorPayload);
        gameBus.emit('networkInventoryError', {
          reason: inventoryErrorPayload.reason,
          timestamp: Engine.time.now(),
        });
        break;
      case 'DAMAGE_TAKEN':
        this.emit('damage_taken', { amount: msg.amount, sourceId: msg.sourceId, health: msg.health, armor: msg.armor });
        break;
      case 'WORLD_OBJECT_PLACE':
        this.emit('world_object_place', { object: msg.object as WorldObjectData });
        break;
      case 'WORLD_OBJECT_REMOVE':
        this.emit('world_object_remove', { id: msg.id as string });
        break;
      case 'WORLD_OBJECT_UPDATE':
        this.emit('world_object_update', { object: msg.object as WorldObjectData });
        // The holder is announced separately from the transform so listeners
        // can react to ownership changes without diffing positions. Fired
        // after the update, so a listener reading the object map sees the
        // matching transform rather than the previous one.
        this.emit('world_object_holder_changed', {
          objectId: (msg.object as { id?: string } | undefined)?.id ?? '',
          holderPlayerId: ((msg.object as { holderPlayerId?: string | null } | undefined)?.holderPlayerId) ?? null,
        });
        break;
      case 'WORLD_STATE':
        this.emit('world_state', { objects: (msg.objects ?? []) as WorldObjectData[] });
        break;
      case 'FRONTIER_PACK_SNAPSHOT':
        this.emit('frontier_pack_snapshot', { snapshot: msg.snapshot as FrontierPackSnapshotPayload });
        break;
      case 'ITEM_PICKUP_CONFIRMED':
        this.emit('item_pickup_confirmed', {
          dropId: msg.dropId as string,
          itemId: msg.itemId as string,
          quantity: (typeof msg.quantity === 'number' ? msg.quantity : 0),
        });
        break;
      case 'ITEM_PICKUP_REJECTED':
        this.emit('item_pickup_rejected', {
          dropId: msg.dropId as string,
          reason: (msg.reason as string) ?? 'unknown',
          availableAt: (typeof msg.availableAt === 'number' ? msg.availableAt : null),
        });
        break;
      case 'QUEST_STATE': {
        const quests = (msg.quests as QuestView[]) ?? [];
        this.emit('quest_state', {
          quests,
          millisUntilDailyReset: (typeof msg.millisUntilDailyReset === 'number' ? msg.millisUntilDailyReset : 0),
        });
        // Cross-phase mirror on the AppEventBus: a HUD badge can subscribe to
        // 'quest:updated' without importing the network client. The typed
        // `quest_state` event above remains the payload-carrying channel.
        appEventBus.emit('quest:updated', { questCount: quests.length });
        break;
      }
      case 'QUEST_REFUSED':
        this.emit('quest_refused', {
          questId: (msg.questId as string) ?? '',
          reason: (msg.reason as string) ?? 'unknown',
          message: (msg.message as string) ?? '',
        });
        break;
      case 'QUEST_NOTIFY':
        this.emit('quest_notify', {
          message: (msg.message as string) ?? '',
        });
        break;
      // Party replies. The EventMap declared these four events and the server
      // has always sent the messages, but nothing dispatched them — so
      // PartyClient (which subscribes through bootstrap wiring) could never
      // observe a roster, an invite, or a refusal. Field names are the
      // PartyServerMessage union's in shared-contracts.
      case 'PARTY_STATE':
        this.emit('party_state', { party: (msg.party as PartyState | null) ?? null });
        break;
      case 'PARTY_INVITE':
        this.emit('party_invite', { invite: msg.invite as PartyInviteState });
        break;
      case 'PARTY_EVENT':
        this.emit('party_event', { message: (msg.message as string) ?? '' });
        break;
      case 'PARTY_ERROR':
        this.emit('party_error', {
          reason: (msg.reason as string) ?? 'unknown',
          message: (msg.message as string) ?? '',
        });
        break;
      case 'WAYPOINT_DISCOVERED':
        this.emit('waypoint_discovered', {
          playerId: (msg.playerId as string) ?? '',
          waypointId: (msg.waypointId as string) ?? '',
        });
        break;
      case 'WAYPOINT_TELEPORT':
        this.emit('waypoint_teleport', {
          playerId: (msg.playerId as string) ?? '',
          targetWaypointId: (msg.targetWaypointId as string) ?? '',
          position: (msg.position as { x: number; y: number; z: number }) ?? { x: 0, y: 0, z: 0 },
        });
        break;
      case 'VOICE_SIGNAL': {
        // The server has already validated the envelope and stamped `from`;
        // a missing kind or payload is dropped HERE rather than reaching the
        // voice system, which would have nothing valid to hand a peer
        // connection.
        const voiceKind = msg.kind as 'offer' | 'answer' | 'candidate' | undefined;
        const voiceFrom = typeof msg.from === 'string' ? msg.from : '';
        const voicePayload = typeof msg.payload === 'string' ? msg.payload : '';
        if (!voiceFrom || !voicePayload
          || (voiceKind !== 'offer' && voiceKind !== 'answer' && voiceKind !== 'candidate')) {
          console.warn('[MultiplayerClient] Dropped malformed VOICE_SIGNAL', {
            kind: voiceKind ?? null,
            hasFrom: !!voiceFrom,
            hasPayload: !!voicePayload,
          });
          break;
        }
        this.emit('voice_signal', { kind: voiceKind, from: voiceFrom, payload: voicePayload });
        break;
      }
      case 'MOUNT_STATE':
        // `mount` is the key the server broadcasts (`GameSession._broadcastAll`
        // sends `{ type, playerId, mount }`); `snapshot` is what this case used
        // to read, and read nothing. Both are accepted so a server on either
        // shape works: a payload under a different name is silently undefined
        // here, and the first thing the consumer does with it is dereference
        // `snapshot.variantId` — which throws inside `ws.onmessage`, where
        // nothing catches it.
        const mountState = (msg.mount ?? msg.snapshot) as MountSnapshot | undefined;
        if (mountState) {
          this.emit('mount_state', { snapshot: mountState });
        }
        break;
      case 'MOUNT_ERROR':
        this.emit('mount_error', {
          action: msg.action as MountActionType,
          reason: (msg.reason as string) ?? 'Unknown error',
          cooldownMs: typeof msg.cooldownMs === 'number' ? msg.cooldownMs : undefined,
        });
        break;
      case 'MOUNT_DISMISSED':
        // The server broadcasts this INSTEAD of a null-instanceId
        // `MOUNT_STATE` (see `GameSession._handleMountDismiss`). Without this
        // case the message is dropped on the floor and the client's mounted
        // flag is never cleared — see `MountSystem.bindNetworkEvents`.
        this.emit('mount_dismissed', {
          playerId: (msg.playerId as string) ?? '',
        });
        break;
      case 'ABILITY_STATE_SYNC':
        this.emit('ability_state_sync', {
          playerId: msg.playerId as string,
          abilityId: msg.abilityId as string,
          cooldown: typeof msg.cooldown === 'number' ? msg.cooldown : undefined,
          tags: Array.isArray(msg.tags) ? msg.tags as string[] : undefined,
          movementIntent: this.parseMovementIntent(msg.movementIntent),
        });
        break;
      case 'AMMO_STATE_SYNC':
        this.emit('ammo_state_sync', {
          playerId: msg.playerId as string,
          weaponId: msg.weaponId as string,
          current: typeof msg.current === 'number' ? msg.current : undefined,
          max: typeof msg.max === 'number' ? msg.max : undefined,
          reserve: typeof msg.reserve === 'number' ? msg.reserve : undefined,
          isReloading: typeof msg.isReloading === 'boolean' ? msg.isReloading : undefined,
        });
        break;
      case 'INVENTORY_STATE_SYNC':
        this.emit('inventory_state_sync', {
          playerId: msg.playerId as string,
          equipped: Array.isArray(msg.equipped) ? msg.equipped as string[] : undefined,
          activeSlot: typeof msg.activeSlot === 'string' ? msg.activeSlot : undefined,
        });
        // BRIDGE to gameBus: Notify all domains of inventory state changes
        gameBus.emit('networkInventorySyncReceived', {
          inventory: {
            playerId: msg.playerId,
            equipped: msg.equipped,
            activeSlot: msg.activeSlot,
          },
          timestamp: Engine.time.now(),
        });
        break;
      case 'ATTRIBUTE_STATE_SYNC':
        this.emit('attribute_state_sync', {
          playerId: msg.playerId as string,
          health: typeof msg.health === 'number' ? msg.health : undefined,
          maxHealth: typeof msg.maxHealth === 'number' ? msg.maxHealth : undefined,
          shield: typeof msg.shield === 'number' ? msg.shield : undefined,
          maxShield: typeof msg.maxShield === 'number' ? msg.maxShield : undefined,
          mana: typeof msg.mana === 'number' ? msg.mana : undefined,
          maxMana: typeof msg.maxMana === 'number' ? msg.maxMana : undefined,
        });
        break;
      case 'PLAYER_APPEARANCE':
        // Broadcast from server when a peer changes their avatar appearance.
        if (typeof msg.playerId === 'string' && msg.appearance && typeof msg.appearance === 'object') {
          this.emit('player_appearance', {
            playerId: msg.playerId as string,
            appearance: msg.appearance as Record<string, unknown>,
          });
        }
        break;

      // ── Chat / RP / raid / AOI ──────────────────────────────────────────
      // Each of these previously fell into `default: break` and vanished.
      // Chat additionally reaches the gameBus, which is where ChatIntegration
      // (window) and the bubble/nameplate wiring actually listen — the
      // client-local event below is for diagnostics and tests.
      case 'CHAT_MESSAGE': {
        const m = msg.message as ChatMessage | undefined;
        if (m && typeof m.id === 'string' && typeof m.text === 'string') {
          this.emit('chat_message', { message: m });
          gameBus.emit('CHAT_MESSAGE_RECEIVED', { message: m });
        }
        break;
      }
      case 'CHAT_HISTORY_SYNC': {
        const messages = (Array.isArray(msg.messages) ? msg.messages : []) as ChatMessage[];
        this.emit('chat_history_sync', { messages });
        gameBus.emit('CHAT_HISTORY_SYNC', { messages });
        break;
      }
      case 'AVATAR_EMOTE':
        if (typeof msg.playerId === 'string' && typeof msg.emoteId === 'string') {
          this.emit('avatar_emote', {
            playerId: msg.playerId,
            emoteId: msg.emoteId,
            durationMs: typeof msg.durationMs === 'number' && Number.isFinite(msg.durationMs) ? msg.durationMs : 3000,
          });
        }
        break;
      case 'PLAYER_STATUS':
        if (typeof msg.playerId === 'string' && typeof msg.status === 'string') {
          this.emit('player_status', { playerId: msg.playerId, status: msg.status });
        }
        break;
      case 'RAID_STATE':
        this.emit('raid_state', { raid: (msg.raid as RaidGroupState | null) ?? null });
        break;
      case 'RAID_READY_CHECK':
        if (msg.check && typeof msg.check === 'object') {
          this.emit('raid_ready_check', { check: msg.check as RaidReadyCheck });
        }
        break;
      case 'RAID_EVENT':
        this.emit('raid_event', { message: typeof msg.message === 'string' ? msg.message : '' });
        break;
      case 'RAID_ERROR':
        this.emit('raid_error', {
          reason: typeof msg.reason === 'string' ? msg.reason : 'unknown',
          message: typeof msg.message === 'string' ? msg.message : '',
        });
        break;
      case 'PLAYER_ENTER_AOI':
        this.emit('player_enter_aoi', { message: msg as unknown as PlayerEnterAoiMessage });
        break;
      case 'PLAYER_LEAVE_AOI':
        if (typeof msg.playerId === 'string') {
          this.emit('player_leave_aoi', { playerId: msg.playerId });
        }
        break;
      case 'BOSS_SOAK_TELEGRAPH':
        if (msg.telegraph && typeof msg.telegraph === 'object') {
          this.emit('boss_soak_telegraph', { telegraph: msg.telegraph as BossSoakTelegraph });
        }
        break;
      case 'BOSS_SOAK_RESOLVED':
        this.emit('boss_soak_resolved', {
          bossEntityId: typeof msg.bossEntityId === 'string' ? msg.bossEntityId : '',
          satisfied: msg.satisfied === true,
        });
        break;
      case 'RP_NOTICE_BOARD':
        this.emit('rp_notice_board', { entries: Array.isArray(msg.entries) ? msg.entries : [] });
        break;
      case 'RP_CAMPFIRE_STATE':
        this.emit('rp_campfire_state', { campfires: Array.isArray(msg.campfires) ? msg.campfires : [] });
        break;
      case 'RP_RESULT':
        this.emit('rp_result', {
          command: typeof msg.command === 'string' ? msg.command : '',
          ok: msg.ok === true,
          message: typeof msg.message === 'string' ? msg.message : undefined,
          character: msg.character,
        });
        break;

      case 'SPAWN_AUTHORITY':
        // â”€ AUTHORITY-BASED BINDING: Server confirms which entity belongs to which player
        if (typeof msg.playerId === 'string') {
          console.log('[MultiplayerClient] SPAWN_AUTHORITY received', {
            playerId: msg.playerId,
            entityId: msg.entityId,
            authority: msg.authority,
            timestamp: msg.timestamp,
            localPlayerId: this._playerId,
          });

          // â”€ CRITICAL VALIDATION: Only accept SPAWN_AUTHORITY if playerId matches our local player ID.
          // In rare races, the authority packet may arrive before the JOIN_ACK has finished processing.
          if (msg.playerId === this._playerId || !this._playerId) {
            if (!this._playerId) {
              console.warn('[MultiplayerClient] SPAWN_AUTHORITY accepted before JOIN_ACK; assigning local playerId from authority packet', {
                receivedPlayerId: msg.playerId,
              });
              this._playerId = msg.playerId;
            }

            this.emit('spawn_authority', {
              playerId: msg.playerId,
              entityId: msg.entityId as string,
              authority: msg.authority,
              timestamp: msg.timestamp,
            });
            gameBus.emit('SPAWN_AUTHORITY_VALIDATED', {
              playerId: msg.playerId,
              entityId: msg.entityId,
              authority: msg.authority,
            });
          } else {
            console.warn('[MultiplayerClient] SPAWN_AUTHORITY rejected: playerId mismatch', {
              expectedPlayerId: this._playerId,
              receivedPlayerId: msg.playerId,
            });
          }
        }
        break;

      case 'COMMAND_AUTHORIZED':
        // Server validates and broadcasts back the authorized command to all clients
        // This ensures clients see their commands executed by the authoritative server
        networkTrafficDebugger.trackIncoming(
          'COMMAND_AUTHORIZED',
          msg.data ?? {},
          msg.command,
          msg.playerId,
          (msg.data?.entityId as string | undefined) || undefined,
        );
        gameBus.emit('networkLifecycle', {
          source: 'MultiplayerClient',
          state: 'command_authorized',
          detail: msg.command,
          playerId: msg.playerId,
        });
        break;

   case 'PONG': {
        const rtt = Date.now() - Number(msg.clientTs ?? this._lastPingTs);
        this._rtt = rtt;
        this._lastPongAt = Date.now();
        this.emit('pong', { rtt });
        break;
      }
        case 'TICK_SYNC': {
          // A legacy server may still broadcast this. The RATE comes from the
          // HANDSHAKE when there was one — the handshake states the rate
          // once, and it is authoritative — and from the message only when
          // there was no handshake to learn from.
          //
          // So the order is: the handshake wins, the per-tick message is the
          // fallback, and the documented default is the last resort. The
          // literal 60 that used to be the middle case is gone: a client
          // that assumes 60 against a 20 Hz server has every interpolation
          // window wrong by a factor of three.
          const serverTick = typeof msg.tick === 'number' ? msg.tick : null;
          const serverTimestamp = typeof msg.timestamp === 'number' ? msg.timestamp : null;
          const serverTickRate = this._serverTickRateFromHandshake
            ? this._serverTickRateHz
            : (typeof msg.targetTickRate === 'number' ? msg.targetTickRate : this._serverTickRateHz);
          if (serverTick !== null && serverTimestamp !== null) {
            this.emit('tick_sync', { tick: serverTick, timestamp: serverTimestamp, tickRate: serverTickRate });
          }
          break;
        }
      case 'ENVIRONMENT_SYNC': {
        this.emit('environment_sync', {
          timeOfDay: msg.timeOfDay,
          sunAzimuth: msg.sunAzimuth,
          sunElevation: msg.sunElevation,
          moonAzimuth: msg.moonAzimuth,
          moonElevation: msg.moonElevation,
          moonPhase: msg.moonPhase,
          weather: msg.weather,
          timestamp: msg.timestamp,
        });
        break;
      }
      case 'ERROR':
        if (msg.code === 'PROTOCOL_MISMATCH') {
          this._handleProtocolMismatch(msg.message ?? 'Protocol mismatch', 'PROTOCOL_MISMATCH');
          break;
        }
        if (msg.code === 'AUTH_EXPIRED') {
          // THE SERVER NAMED A RECOVERABLE FAILURE, AND UNTIL NOW NOTHING READ IT.
          //
          // `socketRejectionFor` (`server/src/auth/request-auth.ts`) splits this from
          // `AUTH_INVALID` for exactly one reason, stated in its own docblock: "the client's
          // response depends on it — AUTH_EXPIRED means fetch a new token and try once more,
          // AUTH_INVALID means stop." The `ERROR` case below implemented neither. It fell
          // through to the generic `emit('error')`, leaving the credential the server had just
          // refused sitting in localStorage — and the reconnect loop then re-presented it on
          // every attempt until the five-attempt budget ran out. Five round trips to be told
          // the same thing five times, which is what the split was built to prevent.
          //
          // Discarding is the documented behaviour (`_clearStoredJwt`), and it is the only
          // move left: the server has already inspected this token and refused it, so
          // re-sending it can only fail again. `rejectSocket` also closes the socket right
          // after this frame, so `onclose` fires and reconnects — now with no token, which
          // `resolveAuthFromRequest` mints a guest from.
          //
          // A guest's inventory does not follow a new guest id. That cost is unchanged from
          // the pre-connect path and is the smaller loss next to being locked out.
          this._clearStoredJwt();
          this.emit('error', {
            message: 'Auth token expired. The client will discard it and continue as a guest.',
            code: 'AUTH_EXPIRED',
          });
          break;
        }
        if (msg.code === 'ROOM_UNAVAILABLE' || msg.code === 'NO_ROOMS_AVAILABLE') {
          // Ensure failed lobby joins do not linger on a half-open socket.
          this._reconnectSuspended = true;
          if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.close();
          }
        }
        this.emit('error', { message: msg.message ?? 'Unknown server error', code: typeof msg.code === 'string' ? msg.code : undefined });
        break;
      default:
        break;
    }
  }

  private _normalizeIdentitySnapshot(value: unknown): { userId: string; isGuest: boolean; permissions: string[] } | null {
    if (!value || typeof value !== 'object') {
      return null;
    }

    const candidate = value as { userId?: unknown; isGuest?: unknown; permissions?: unknown };
    if (typeof candidate.userId !== 'string') {
      return null;
    }

    return {
      userId: candidate.userId,
      isGuest: Boolean(candidate.isGuest),
      permissions: Array.isArray(candidate.permissions)
        ? candidate.permissions.filter((permission): permission is string => typeof permission === 'string')
        : [],
    };
  }

  /**
   * Stamp the persistent account id from a join wire message. Prefer the
   * explicit `accountId` field; fall back to the snapshot already applied
   * (AUTH_CONTEXT/JOIN_ACK), then to the legacy `playerId` field on old
   * servers. Session bindings never call this — account identity comes
   * from the auth gate only.
   */
  private _bindAccountPlayerIdFromWire(msg: { accountId?: unknown; playerId?: unknown }): void {
    if (typeof msg.accountId === 'string' && msg.accountId.length > 0) {
      this._accountPlayerId = msg.accountId;
      return;
    }
    if (!this._accountPlayerId && typeof msg.playerId === 'string' && msg.playerId.length > 0) {
      this._accountPlayerId = msg.playerId;
    }
  }

  private _applyIdentitySnapshot(value: unknown): void {
    const identitySnapshot = this._normalizeIdentitySnapshot(value);
    if (!identitySnapshot) {
      return;
    }

    this._identitySnapshot = identitySnapshot;
    this._accountPlayerId = identitySnapshot.userId;
    (window as { __serverIdentitySnapshot?: unknown }).__serverIdentitySnapshot = identitySnapshot;
    if (typeof (window as { __applyServerIdentitySnapshot?: (snapshot: unknown, guest: string | null) => void }).__applyServerIdentitySnapshot === 'function') {
      (window as unknown as { __applyServerIdentitySnapshot: (snapshot: unknown, guest: string | null) => void }).__applyServerIdentitySnapshot(identitySnapshot, identitySnapshot.isGuest ? 'guest' : null);
    }
  }

  private _pruneIncomingPacketTimes(now: number): void {
    this._incomingPacketTimes = this._incomingPacketTimes.filter((ts) => now - ts <= 1000);
  }

  private _recordIncoming(raw: string, type: string, parseOk: boolean): void {
    this._recentIncoming.push({
      receivedAt: Engine.time.now(),
      type,
      parseOk,
      rawPreview: raw.slice(0, 160),
    });
    while (this._recentIncoming.length > 20) {
      this._recentIncoming.shift();
    }
  }

  private _handleAuthoritativeSnapshot(msg: SnapshotEnvelope): void {
    if (!isSupportedSnapshotSchema(typeof msg.schemaVersion === 'number' ? msg.schemaVersion : undefined)) {
      this._handleProtocolMismatch(`Unsupported snapshot schema version: ${String(msg.schemaVersion)}`);
      return;
    }
    if (msg.deltaMode !== SNAPSHOT_DELTA_MODE) {
      this._handleProtocolMismatch(`Unsupported snapshot delta mode: ${String(msg.deltaMode)}`);
      return;
    }
    const payload = this._normalizeSnapshotPayload(msg);
    const snapshotLocalPlayerId = typeof payload.localPlayerId === 'string' ? payload.localPlayerId : null;
    if (snapshotLocalPlayerId && !this._playerId) {
      console.log('[MultiplayerClient] Resolved local player id from authoritative snapshot', {
        snapshotLocalPlayerId,
      });
      this._playerId = snapshotLocalPlayerId;
    }
    this._emitSnapshotPayload(payload);
  }

  private _handleLegacyWorldDelta(msg: SnapshotEnvelope): void {
    this._emitSnapshotPayload(this._normalizeSnapshotPayload(msg));
  }

  private _normalizeSnapshotPayload(msg: SnapshotEnvelope): AuthoritativeSnapshotPayload {
    const entities = Array.isArray(msg.entities) ? msg.entities as WorldEntity[] : [];
    const round = msg.round && typeof msg.round === 'object' ? msg.round as RoundState : undefined;
    const events = Array.isArray(msg.events) ? msg.events as AuthoritativeGameplayEvent[] : [];

    return {
      tick: typeof msg.tick === 'number' ? msg.tick : 0,
      ack: typeof msg.ack === 'number' ? msg.ack : 0,
      lastProcessedInput: typeof (msg as { lastProcessedInput?: unknown }).lastProcessedInput === 'number'
        ? (msg as { lastProcessedInput: number }).lastProcessedInput
        : undefined,
      lastProcessedInputTick: typeof msg.lastProcessedInputTick === 'number' ? msg.lastProcessedInputTick : undefined,
      localPlayerId: typeof msg.localPlayerId === 'string' ? msg.localPlayerId : undefined,
      entities,
      round,
      events,
      timestamp: typeof msg.timestamp === 'number' ? msg.timestamp : undefined,
      positionHash: typeof msg.positionHash === 'string' ? msg.positionHash : undefined,
    };
  }

  private _emitSnapshotPayload(payload: AuthoritativeSnapshotPayload): void {
    if (payload.entities.length === 0) {
      this._lastWorldDeltaAt = Date.now();
      this._shouldRecoverFromEmptySnapshot(payload);
      return;
    }

    this._pendingEmptySnapshotRecovery = false;
    this._lastWorldDeltaAt = Date.now();
    this._lastAuthoritativeSnapshot = {
      ...payload,
      entities: payload.entities.map((entity) => ({ ...entity })),
      events: payload.events.map((event) => ({ ...event })),
      round: payload.round ? { ...payload.round } : undefined,
    };
    this._lastAuthoritativeSnapshotAt = this._lastWorldDeltaAt;
    this._lastValidSnapshotTick = payload.tick;

    const playerEntities = payload.entities.filter((entity) => entity.type === 'player');
    for (const entity of playerEntities) {
      if (this._spawnDiagnosticsSeenPlayers.has(entity.id)) continue;
      this._spawnDiagnosticsSeenPlayers.add(entity.id);
      console.log('[SpawnDiagnostics] PLAYER SPAWN REQUEST', {
        source: 'multiplayer_client_snapshot',
        playerId: entity.id,
        type: entity.type,
        hasPosition: !!entity.position,
        hasRotation: !!entity.rotation,
        equipment: entity.equipment ?? [],
        activeWeaponId: entity.activeWeaponId ?? null,
      });
    }

    if (payload.round) {
      this._lastRoundState = payload.round;
    }

    this.emit('authoritative_snapshot', payload);

    for (const entity of payload.entities) {
      this._emitDerivedEntitySyncEvents(entity);
    }
    for (const event of payload.events) {
      this._emitAuthoritativeGameplayEvent(event);
    }

    // THE SERVER'S DETERMINISM HASH, CHECKED AGAINST THE CLIENT'S OWN VIEW
    // OF THE PLAYERS. This is the only place a `positionHash` was ever read.
    //
    // It runs AFTER the merge, so the positions it hashes are the ones the
    // client has actually accumulated — not the numbers that arrived in the
    // frame. Hashing the frame's own numbers would answer the question "is
    // the payload self-consistent", and the answer would be yes by
    // construction. Hashing the client's own view answers the question that
    // matters: "does the state this client has built up still agree with
    // the server's fingerprint of the world".
    this._checkSnapshotPositionHash(payload);
  }

  /**
   * CHECK THE SERVER'S DETERMINISM HASH AGAINST THE PAYLOAD.
   *
   * Every hundredth tick the server fingerprints the player positions it
   * sent. Until now nothing read that field: the hash was computed, put on
   * the wire, and dropped — and the computation was over an EMPTY set,
   * because it filtered the DELTA payload by `type === 'player'` and a
   * delta does not carry `type`. It was the same constant for every player
   * on every tick.
   *
   * The server now fingerprints the player entities it actually included and
   * puts `type` on every player record, so the client can reproduce the
   * fingerprint from the payload alone. When the two disagree, the snapshot
   * does not describe itself, and the client's own accumulated view cannot be
   * checked against it — so the client throws the accumulated view away and
   * asks for a fresh one.
   *
   * THE CORRECTION IS VISIBLE, NOT A LOG LINE
   * -----------------------------------------
   * The mismatch is counted, emitted as an event, and answered with a
   * FULL_SYNC_REQ on the wire. A correction that only prints is a correction
   * nobody can assert on.
   */
  private _checkSnapshotPositionHash(payload: AuthoritativeSnapshotPayload): void {
    if (!payload.positionHash) {
      return;
    }

    const result = validateSnapshotPositionHash(
      payload.entities,
      payload.positionHash,
      this._clientPlayerPositions(),
    );
    if (result.valid) {
      return;
    }

    this._snapshotHashMismatches += 1;
    console.error('[SnapshotHash] Server determinism hash does not describe the snapshot it came with', {
      tick: payload.tick,
      expected: result.expected,
      calculated: result.calculated,
      entityIds: result.entityIds,
      entityCount: payload.entities.length,
      timestamp: Date.now(),
    });
    this.emit('snapshot_hash_mismatch', {
      tick: payload.tick,
      expected: result.expected,
      calculated: result.calculated,
      entityIds: result.entityIds,
    });

    // THE CLIENT'S OWN VIEW IS DISCARDED. The fingerprint and the payload
    // disagree, so the state the client accumulated from earlier frames
    // cannot be reconciled against the server's — and the equipment
    // signatures with it, because they are diffs against that same state.
    this._entitySyncCache.clear();
    this._forcedSnapshotEquipmentSignatures.clear();

    // …AND A FRESH ONE IS ASKED FOR. Throttled, because a mismatching
    // server would otherwise be asked once per frame.
    const now = Date.now();
    if (now - this._lastSnapshotHashRecoveryAt >= 1000) {
      this._lastSnapshotHashRecoveryAt = now;
      this.requestFullSync();
    }
  }

  /**
   * The CLIENT'S OWN positions for the players it knows about.
   *
   * This is the client's accumulated view — the merge of every frame it has
   * received — and it is what the server's fingerprint is checked against.
   * A player the client has never seen is absent, and the validator falls
   * back to the frame's number for it.
   */
  private _clientPlayerPositions(): Map<string, { x: number; y: number; z: number }> {
    const positions = new Map<string, { x: number; y: number; z: number }>();
    for (const [id, entity] of this._entitySyncCache) {
      const position = entity.position;
      if (!position) continue;
      if (!Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z)) {
        continue;
      }
      positions.set(id, { x: position.x, y: position.y, z: position.z });
    }
    return positions;
  }

  private _shouldRecoverFromEmptySnapshot(payload: AuthoritativeSnapshotPayload): void {
    if (payload.entities.length > 0) {
      this._pendingEmptySnapshotRecovery = false;
      return;
    }

    const lifecyclePhase = typeof window !== 'undefined'
      ? (window as { lifecycleOrchestrator?: { getPhase?: () => string | null } }).lifecycleOrchestrator?.getPhase?.() ?? null
      : null;
    const snapshotLocalPlayerId = typeof payload.localPlayerId === 'string' ? payload.localPlayerId : null;
    const effectiveLocalPlayerId = snapshotLocalPlayerId ?? (this._playerId || null);
    const lastSnapshotHadLocalPlayer = !!effectiveLocalPlayerId && !!this._lastAuthoritativeSnapshot?.entities.some(
      (entity) => entity.id === effectiveLocalPlayerId || entity.isPlayerControlled === true,
    );
    const hasCommittedNonEmptySnapshot = (this._lastAuthoritativeSnapshot?.entities.length ?? 0) > 0;
    const entityMapDiverged = this._inGame
      && !!effectiveLocalPlayerId
      && (
        snapshotLocalPlayerId === this._playerId
        || snapshotLocalPlayerId === null
        || lastSnapshotHadLocalPlayer
        || this._entitySyncCache.size > 0
      );
    const now = Engine.time.now();

    if (hasCommittedNonEmptySnapshot) {
      return;
    }

    if (
      entityMapDiverged
      && !this._pendingEmptySnapshotRecovery
      && now - this._lastEmptySnapshotRecoveryAt >= 750
    ) {
      this._lastEmptySnapshotRecoveryAt = now;
      this._pendingEmptySnapshotRecovery = true;
      console.warn('[SnapshotReconciliation] Empty snapshot diverged from local entity map; requesting FULL_SYNC_REQ', {
        tick: payload.tick,
        ack: payload.ack,
        lifecyclePhase,
        playerId: this._playerId || null,
        snapshotLocalPlayerId,
        lastSnapshotHadLocalPlayer,
        cachedEntityCount: this._entitySyncCache.size,
        timestamp: now,
      });
      this.requestFullSync();
      return;
    }

    console.info('[SnapshotReconciliation] Empty snapshot received, maintaining current world state', {
      tick: payload.tick,
      ack: payload.ack,
      lifecyclePhase,
      playerId: this._playerId || null,
      snapshotLocalPlayerId,
      entityMapDiverged,
      timestamp: now,
      reason: entityMapDiverged
        ? 'Full sync request already throttled; preserving current state until reply arrives'
        : 'Empty snapshot is normal; server entity relevance filtering at work',
    });
  }

  /**
   * Per-entity `equipment` signature already forwarded, keyed by entity id.
   *
   * Delta suppression only. `equipment` is re-sent as a fresh array on every
   * full snapshot, and `ReplicationSystem.hasDelta` compares replicated values
   * with `Object.is`, which is never true for two distinct arrays. Forwarding it
   * unconditionally would mark every player changed on every tick. The server
   * does the element-wise compare in `computeDelta` (SnapshotBroadcast.ts:463);
   * this is the same guard on the receiving side of a full-sync path that has
   * no server delta stage in front of it.
   */
  private readonly _forcedSnapshotEquipmentSignatures = new Map<string, string>();

  private _toForcedNetworkSnapshot(payload: AuthoritativeSnapshotPayload): {
    tick: number;
    timestamp: number;
    ackInputSeq: number;
    lastProcessedInput?: number;
    lastProcessedInputTick?: number;
    entities: Array<{
      entityId: string;
      tick: number;
      transform?: {
        position: Vec3;
        rotation?: Vec3;
      };
      velocity?: Vec3;
      replicated?: Record<string, unknown>;
    }>;
  } {
    return {
      tick: payload.tick,
      timestamp: payload.timestamp ?? Engine.time.now(),
      ackInputSeq: payload.ack,
      ...(typeof payload.lastProcessedInput === 'number' && { lastProcessedInput: payload.lastProcessedInput }),
      ...(typeof payload.lastProcessedInputTick === 'number' && { lastProcessedInputTick: payload.lastProcessedInputTick }),
      entities: payload.entities
        // `position && rotation` was the bug the coordinator's copy already
        // documents: a partial delta that moved a player but did not turn him
        // carries no rotation, and the filter threw the whole entity away — the
        // receiver kept the last position it had. Position alone is the minimum
        // required for a transform update; absent rotation stays absent so
        // `ReplicationSystem.applySnapshot` preserves the last-known value
        // instead of coercing it to zero yaw.
        .filter((entity) => entity.position)
        .map((entity) => {
          const replicated: Record<string, unknown> = {
            movementState: {
              ...(entity.isCrouching !== undefined && { isCrouching: entity.isCrouching === true }),
              ...(entity.isGrounded !== undefined && { isGrounded: entity.isGrounded === true }),
              ...(entity.isAirborne !== undefined && { isAirborne: entity.isAirborne === true }),
            },
          };

          if (entity.isPlayerControlled !== undefined) replicated.isPlayerControlled = entity.isPlayerControlled;
          if (entity.isBot !== undefined) replicated.isBot = entity.isBot;

          // Authoritative scalars. Presence tests, never defaults: this path
          // feeds `applyReplicatedState`, which keys off `hasOwnProperty`, so a
          // forwarded default would overwrite a live value on every full sync.
          if (entity.health !== undefined) replicated.health = entity.health;
          if (entity.maxHealth !== undefined) replicated.maxHealth = entity.maxHealth;
          if (entity.shield !== undefined) replicated.shield = entity.shield;
          if (entity.maxShield !== undefined) replicated.maxShield = entity.maxShield;
          if (entity.mana !== undefined) replicated.mana = entity.mana;
          if (entity.maxMana !== undefined) replicated.maxMana = entity.maxMana;
          if (entity.moveSpeed !== undefined) replicated.moveSpeed = entity.moveSpeed;
          if (entity.damageReduction !== undefined) replicated.damageReduction = entity.damageReduction;
          if (entity.damageMultiplier !== undefined) replicated.damageMultiplier = entity.damageMultiplier;
          if (entity.attackSpeed !== undefined) replicated.attackSpeed = entity.attackSpeed;
          if (entity.level !== undefined) replicated.level = entity.level;
          if (entity.name !== undefined) replicated.name = entity.name;
          if (entity.dead !== undefined) replicated.dead = entity.dead === true;
          if (entity.lifeState !== undefined) replicated.lifeState = entity.lifeState;
          if (entity.reviveProgress !== undefined) replicated.reviveProgress = entity.reviveProgress;
          if (entity.downedRemainingSec !== undefined) replicated.downedRemainingSec = entity.downedRemainingSec;
          // Mirror into the life-state map so transitions are visible even
          // between PLAYER_LIFE_EVENTs (and to late joiners, whose first
          // snapshot is the only life-state they ever receive).
          if (entity.lifeState !== undefined || entity.reviveProgress !== undefined || entity.downedRemainingSec !== undefined) {
            const prev = this._lifeStates.get(entity.id);
            this._lifeStates.set(entity.id, {
              lifeState: (entity.lifeState ?? prev?.lifeState ?? 'ALIVE') as PlayerLifeState,
              reviveProgress: typeof entity.reviveProgress === 'number' ? entity.reviveProgress : (prev?.reviveProgress ?? 0),
              downedRemainingSec: typeof entity.downedRemainingSec === 'number' ? entity.downedRemainingSec : (prev?.downedRemainingSec ?? 0),
              downedUntilMs: prev?.downedUntilMs ?? null,
              revivedByPlayerId: prev?.revivedByPlayerId ?? null,
              invulnerableUntilMs: prev?.invulnerableUntilMs ?? null,
            });
          }
          if (entity.activeWeaponId !== undefined) replicated.activeWeaponId = entity.activeWeaponId;

          if (Array.isArray(entity.equipment)) {
            const signature = entity.equipment.join(' ');
            if (this._forcedSnapshotEquipmentSignatures.get(entity.id) !== signature) {
              this._forcedSnapshotEquipmentSignatures.set(entity.id, signature);
              replicated.equipment = entity.equipment;
            }
          }

          return {
            entityId: entity.id,
            tick: payload.tick,
            transform: {
              position: entity.position!,
              rotation: entity.rotation,
            },
            velocity: entity.velocity,
            replicated,
          };
        }),
    };
  }

  private _emitDerivedEntitySyncEvents(entity: WorldEntity): void {
    const previous: Partial<WorldEntity> = this._entitySyncCache.get(entity.id) ?? {};
    const merged: WorldEntity = { ...previous, ...entity };
    this._entitySyncCache.set(entity.id, merged);

    const equipmentChanged = JSON.stringify(merged.equipment ?? []) !== JSON.stringify(previous.equipment ?? []);
    const activeWeaponChanged = merged.activeWeaponId !== previous.activeWeaponId;
    if ((equipmentChanged || activeWeaponChanged) && merged.activeWeaponId) {
      this.emit('inventory_state_sync', {
        playerId: entity.id,
        equipped: merged.equipment,
        activeSlot: merged.activeWeaponId,
      });
    }

    const ammoChanged = merged.currentAmmo !== previous.currentAmmo
      || merged.reserveAmmo !== previous.reserveAmmo
      || merged.isReloading !== previous.isReloading
      || merged.activeWeaponId !== previous.activeWeaponId;
    if (ammoChanged && merged.activeWeaponId) {
      this.emit('ammo_state_sync', {
        playerId: entity.id,
        weaponId: merged.activeWeaponId,
        current: merged.currentAmmo,
        reserve: merged.reserveAmmo,
        isReloading: merged.isReloading,
      });
    }

    const vitalsChanged = merged.health !== previous.health
      || merged.maxHealth !== previous.maxHealth
      || merged.shield !== previous.shield
      || merged.maxShield !== previous.maxShield
      || merged.mana !== previous.mana
      || merged.maxMana !== previous.maxMana;
    if (vitalsChanged) {
      this.emit('attribute_state_sync', {
        playerId: entity.id,
        health: merged.health,
        maxHealth: merged.maxHealth,
        shield: merged.shield,
        maxShield: merged.maxShield,
        mana: merged.mana,
        maxMana: merged.maxMana,
      });
    }
  }

  private _emitAuthoritativeGameplayEvent(event: AuthoritativeGameplayEvent): void {
    switch (event.type) {
      case 'weapon_equip':
        this.emit('player_equip', {
          playerId: event.playerId ?? '',
          weaponId: event.weaponId ?? 'pistol',
          equipment: event.equipment ?? [],
        });
        break;
      case 'weapon_reload':
        this.emit('player_reload', {
          playerId: event.playerId ?? '',
          weaponId: event.weaponId ?? 'pistol',
        });
        break;
      case 'player_shoot':
        this.emit('player_shoot', {
          shooterId: event.shooterId ?? event.playerId ?? '',
          origin: event.origin ?? { x: 0, y: 0, z: 0 },
          direction: event.direction ?? { x: 0, y: 0, z: -1 },
          hitId: event.hitId ?? null,
          weapon: event.weaponId ?? 'pistol',
          shotId: event.shotId,
        });
        // Phase 3: the mob result is re-emitted on its own channel so hit
        // feedback does not have to know that it shares a message with every
        // shot in the firefight. Guarded on `shooterId` because a hit
        // confirmation for someone else's bullet would put a crosshair flash
        // on this client that the player did not earn.
        if (event.mobHit && event.shotId && (event.shooterId ?? event.playerId) === this._playerId) {
          this.emit('frontier_pack_hit', {
            shotId: event.shotId,
            mobIndex: event.mobHit.mobIndex,
            mobGeneration: event.mobHit.mobGeneration,
            mobDistance: event.mobHit.mobDistance,
            damage: event.mobHit.damage,
          });
        }
        break;
      case 'use_ability':
        if (!event.playerId || !event.abilityId) break;
        this.emit('ability_state_sync', {
          playerId: event.playerId,
          abilityId: event.abilityId,
          cooldown: event.cooldown,
          // Without this forward the server's confirmed XP never reaches the
          // client progression store — the field was dropped on the floor here.
          skillProgress: event.skillProgress,
          movementIntent: event.movementIntent,
        });
        break;
      default:
        break;
    }
  }

  private _tryReconnect(): void {
    if (this._reconnectAttempts >= this._maxReconnectAttempts) return;
    // Single-timer invariant: clear any pending attempt before scheduling,
    // so racing close/error paths cannot stack two reconnects.
    if (this._reconnectTimer) {
      Engine.timer.clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this._reconnectAttempts += 1;
    // Exponential backoff WITH jitter: a pure power-of-two backoff makes every
    // client that disconnected at the same time (e.g. after a server restart)
    // hammer the server in lockstep. Jitter spreads the attempts so the server
    // is not thundering-herded back to death.
    const baseDelay = Math.min(1000 * Math.pow(2, this._reconnectAttempts - 1), 10000);
    const jitter = Math.floor(Math.random() * baseDelay * 0.25); // up to ±25%
    const delay = baseDelay + jitter;
    this._reconnectTimer = Engine.timer.setTimeout(() => {
      gameBus.emit('networkLifecycle', {
        source: 'MultiplayerClient',
        state: 'reconnect_attempt',
        detail: String(this._reconnectAttempts),
        playerId: this._playerId,
        roomId: this._roomId,
      });
      this._doConnect();
    }, delay);
  }

  private _resetSessionCaches(): void {
    this._entitySyncCache.clear();
    // The redundancy window holds input commands addressed to the PREVIOUS
    // session's server. Re-sending them after a reconnect would make the new
    // session process commands whose sequences belong to the old one.
    this._inputRedundancyWindow.clear();
    // Same reason as `_entitySyncCache`: a stale signature suppresses the first
    // real equipment change after a reconnect, so the remote avatar would keep
    // rendering the dead session's gear until the player changed weapons twice.
    this._forcedSnapshotEquipmentSignatures.clear();
    this._lastLobbyState = null;
    this._lastGameStartMap = null;
    this._lastRoundState = null;
    this._lastAuthoritativeSnapshot = null;
    this._lastAuthoritativeSnapshotAt = 0;
    this._lastValidSnapshotTick = null;
    this._lastEmptySnapshotRecoveryAt = 0;
    this._pendingEmptySnapshotRecovery = false;
    this._recentIncoming = [];
    this._incomingPacketTimes = [];
    this._outgoingPacketTimes = [];
    this._lastWorldDeltaAt = 0;
    this._interpolationDelayMs = 0;
  }

  private _startPing(): void {
    this._stopPing();
    this._lastPongAt = Date.now();
    this._pingInterval = Engine.timer.setInterval(() => {
      this._lastPingTs = Date.now();
      this._send({ type: 'PING', ts: this._lastPingTs, rtt: this._rtt });
      this._schedulePongTimeout();
    }, this._pingIntervalMs);
    this._schedulePongTimeout();
  }

  private _schedulePongTimeout(): void {
    if (this._pongTimeout) {
      Engine.timer.clearTimeout(this._pongTimeout);
      this._pongTimeout = null;
    }
    this._pongTimeout = Engine.timer.setTimeout(() => {
      const silentMs = Date.now() - this._lastPongAt;
      if (silentMs >= this._pongTimeoutMs) {
        logEvent('network', 'Pong timeout — closing dead socket', { silentMs });
        this.ws?.close();if (silentMs >= this._pongTimeoutMs) {
     console.warn('[MultiplayerClient] CLIENT PONG TIMEOUT -> closing socket', { silentMs });
     logEvent('network', 'Pong timeout — closing dead socket', { silentMs });
     this.ws?.close();
   }
      }
    }, this._pongTimeoutMs);
  }

  private _stopPing(): void {
    if (this._pingInterval) {
      Engine.timer.clearInterval(this._pingInterval);
      this._pingInterval = null;
    }
    if (this._pongTimeout) {
      Engine.timer.clearTimeout(this._pongTimeout);
      this._pongTimeout = null;
    }
  }

  private parseMovementIntent(raw: unknown): { horizontalImpulse: number; direction: Vec3 } | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const candidate = raw as {
      horizontalImpulse?: unknown;
      direction?: Partial<Vec3>;
    };
    if (typeof candidate.horizontalImpulse !== 'number') return undefined;
    const direction = candidate.direction;
    if (!direction || typeof direction.x !== 'number' || typeof direction.y !== 'number' || typeof direction.z !== 'number') {
      return undefined;
    }
    return {
      horizontalImpulse: candidate.horizontalImpulse,
      direction: { x: direction.x, y: direction.y, z: direction.z },
    };
  }

  /** Register the world runtime coordinator so teardown can clean up remote players. */
  public setClientWorldRuntimeCoordinator(coordinator: { cleanupRemotePlayers?: () => void } | null): void {
    this._clientWorldRuntimeCoordinator = coordinator;
  }

  public teardownEntityRegistry(): void {
    if (this._clientWorldRuntimeCoordinator) {
      try {
        (this._clientWorldRuntimeCoordinator as { cleanupRemotePlayers?: () => void })?.cleanupRemotePlayers?.();
      } catch (err) {
        console.error('[MultiplayerClient] Error in cleanupRemotePlayers', err);
      }
    }
    this._resetSessionCaches();
    this.emit('entity_registry_teardown', { timestamp: Engine.time.now() });
    gameBus.emit('networkLifecycle', {
      source: 'MultiplayerClient',
      state: 'entity_registry_teardown',
      playerId: this._playerId,
      roomId: this._roomId,
    });
  }

  public sendPlayerFire(command: Omit<PlayerFireCommand, 'type'>): void {
    this._send({
      type: 'PLAYER_FIRE',
      ...command,
    });
  }

  public sendPlayerReload(command: Omit<PlayerReloadCommand, 'type'>): void {
    this._send({
      type: 'PLAYER_RELOAD',
      ...command,
    });
  }

  public sendWeaponSwitch(command: Omit<WeaponSwitchCommand, 'type'>): void {
    this._send({
      type: 'WEAPON_SWITCH',
      ...command,
    });
  }

  /**
   * Relay one WebRTC signaling step (offer / answer / ICE candidate) to the
   * player seated at `to` (voice chat, WO-1).
   *
   * The server stamps `from` from this socket's seat, so the argument
   * deliberately cannot carry one — see `VoiceSignalCommand`.
   */
  public sendVoiceSignal(command: Omit<VoiceSignalCommand, 'type'>): void {
    this._send({
      type: 'VOICE_SIGNAL',
      ...command,
    });
  }

  private _send(message: ClientToServerMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this._outgoingPacketTimes.push(Date.now());
      const payload = JSON.stringify(message);
      const now = Date.now();
      if (now - this._bytesOutWindowStartedAt >= 1000) {
        this._bytesOutWindowStartedAt = now;
        this._bytesOutCurrentWindow = 0;
      }
      this._bytesOutCurrentWindow += payload.length;
      this.ws.send(payload);
    }
  }
}
