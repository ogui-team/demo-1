import type { DungeonRunModifier, DungeonRunRank, PerkId } from '../gameplay/dungeonRun';
import type { WorldWeather } from '../world/time-of-day';
import type { PlayerLifeState } from '../gameplay/lifeState';
import type { RoundState } from '../gameplay/session';
import type { AuthProvider } from '../sdk/auth-contracts';
import type { ProtocolVersion } from './capabilities';

/**
 * Who the authenticated connection is, as carried on the wire. Single source
 * of truth for the shape: the server's `auth/types.ts` imports this type, so
 * the snapshot the server mints and the snapshot the client adopts cannot
 * drift apart. (`AuthProvider` itself is owned by `sdk/auth-contracts`.)
 */
export interface IdentitySnapshot {
  userId: string;
  isGuest: boolean;
  permissions: string[];
  provider: AuthProvider;
  sessionId: string | null;
}

/**
 * The hydration payload. There is no separate `PLAYER_HYDRATE` wire message:
 * hydration IS the adoption of an `IdentitySnapshot`, carried by
 * `AUTH_CONTEXT` (on connect), `JOIN_ACK`, and `GAME_START`. The client
 * applies it in exactly one place (`_applyIdentitySnapshot`), and typing a
 * message nobody sends would be a field that lies.
 */
export type PlayerHydratePayload = IdentitySnapshot;

/**
 * Server -> client, sent on every WebSocket handshake. Carries the refreshed
 * game JWT (the token ages from the last handshake, not from sign-in) and
 * the protocol version this server speaks.
 */
export interface AuthContextEvent {
  type: 'AUTH_CONTEXT';
  identitySnapshot: IdentitySnapshot;
  sessionId: string | null;
  gameApiJwt: string;
  expiresAtSeconds: number;
  protocolVersion: ProtocolVersion;
}

/**
 * Auth rejection reasons, carried as `ErrorEvent.code` on the pre-join
 * socket rejection. The distinction is load-bearing: `AUTH_EXPIRED` means
 * "fetch a new token and retry"; `AUTH_INVALID` means "stop".
 */
export type AuthFailureCode = 'AUTH_EXPIRED' | 'AUTH_INVALID';

export interface JoinAckEvent {
  type: 'JOIN_ACK';
  /** @deprecated The account id. Read `accountId`; kept for wire compatibility. */
  playerId: string;
  /** Persistent account identity (survives reconnects). Owns persistence-shaped state. */
  accountId: string;
  /** Connection-scoped room identity. Owns live routing/transforms for this session. */
  sessionPlayerId: string;
  roomId: string;
  hosted?: boolean;
  identitySnapshot?: IdentitySnapshot | null;
  protocolVersion: ProtocolVersion;
  protocol?: Record<string, unknown>;
}

export interface LobbyUpdateEvent {
  type: 'LOBBY_UPDATE';
  lobby: Record<string, unknown>;
}

export interface GameStartEvent {
  type: 'GAME_START';
  map: string;
  mode: string;
  sessionId: string;
  playerId?: string;
  /** Persistent account identity, when the server stamps it on this path. */
  accountId?: string;
  /** Connection-scoped room identity the client must adopt as its local id. */
  sessionPlayerId?: string;
  identitySnapshot?: IdentitySnapshot | null;
  protocolVersion?: ProtocolVersion;
  late?: boolean;
  dungeon?: {
    portalId: string;
    dungeonId: string;
    instanceId: string;
    returnToMap: string;
  };
  protocol?: Record<string, unknown>;
}

export interface SnapshotEnvelopeEvent {
  type: 'AUTHORITATIVE_SNAPSHOT' | 'WORLD_DELTA' | 'FULL_SYNC_DATA';
  schemaVersion?: number;
  deltaMode?: string;
  tick?: number;
  ack?: number;
  timestamp?: number;
  entities?: unknown;
  events?: unknown;
  round?: RoundState | unknown;
  lastProcessedInput?: number;
  lastProcessedInputTick?: number;
  localPlayerId?: string;
}

export interface InitialMapSyncEvent {
  type: 'INITIAL_MAP_SYNC';
  mapData: Record<string, unknown>;
}

export interface PlayerLeaveEvent {
  type: 'PLAYER_LEAVE';
  playerId: string;
}

export interface PlayerKilledEvent {
  type: 'PLAYER_KILLED';
  killerId: string;
  targetId: string;
  stats?: unknown;
}

export interface PlayerDiedEvent {
  type: 'PLAYER_DIED';
  playerId: string;
  killedBy: string;
}

/**
 * Authoritative life-state transition for one player. Sent on down
 * (fatal damage in a downable session), revive start/cancel/complete,
 * bleedout/give-up respawn, and post-revive grace start. `playerId` is
 * the session player id the subject plays under. Progress updates ride
 * the snapshot; this event carries the transitions and deadlines.
 */
export interface PlayerLifeEvent {
  type: 'PLAYER_LIFE_EVENT';
  playerId: string;
  lifeState: PlayerLifeState;
  downedUntilMs: number | null;
  reviveProgress: number;
  revivedByPlayerId: string | null;
  invulnerableUntilMs: number | null;
}

export interface DungeonRunPlayerSummary {
  playerId: string;
  name: string;
  kills: number;
  damageDealt: number;
  damageTaken: number;
  revives: number;
  deaths: number;
  mvp: boolean;
}

/** Dungeon clear scoreboard, broadcast to the whole instance party. */
export interface DungeonRunSummaryEvent {
  type: 'DUNGEON_RUN_SUMMARY';
  dungeonId: string;
  modifier: DungeonRunModifier;
  clearTimeMs: number;
  rank: DungeonRunRank;
  isServerRecord: boolean;
  previousBestMs: number | null;
  goldBonus: number;
  players: DungeonRunPlayerSummary[];
}

/**
 * A perk fired (server-authoritative). `x,y,z` is the primary point
 * (victim / player); `x2,y2,z2` the secondary point for arcs (chain
 * target), zero when the perk has none.
 */
export interface PerkTriggeredEvent {
  type: 'PERK_TRIGGERED';
  perkId: PerkId;
  sourceId: string;
  targetIds: string[];
  x: number;
  y: number;
  z: number;
  x2: number;
  y2: number;
  z2: number;
}

/** Outcome of a VENDOR_BUY. `remainingGold` is the server balance after (or unchanged on refusal). */
export interface VendorResultEvent {
  type: 'VENDOR_RESULT';
  ok: boolean;
  reason: string | null;
  entryId: string;
  remainingGold: number;
}

export interface PlayerRespawnEvent {
  type: 'PLAYER_RESPAWN';
  playerId: string;
  position?: { x: number; y: number; z: number };
}

export interface RoundStartEvent {
  type: 'ROUND_START';
  round: RoundState;
}

export interface RoundEndEvent {
  type: 'ROUND_END';
  round: RoundState;
  winner?: { id?: string } | null;
}

export interface ScoreUpdateEvent {
  type: 'SCORE_UPDATE';
  players: unknown[];
}

export interface InventorySyncEvent {
  type: 'INVENTORY_SYNC';
  inventory: Record<string, unknown>;
}

export interface InventoryErrorEvent {
  type: 'INVENTORY_ERROR';
  reason: string;
}

export interface PongEvent {
  type: 'PONG';
  clientTs: number;
}

export interface EnvironmentSyncEvent {
  type: 'ENVIRONMENT_SYNC';
  timeOfDay: number;
  sunAzimuth: number;
  sunElevation: number;
  moonAzimuth: number;
  moonElevation: number;
  moonPhase: number;
  /**
   * Server-authoritative weather (E2). OPTIONAL: a server built before E2
   * does not send it, and the client then keeps its local sky preset instead
   * of inventing weather. Absence must never read as 'clear'.
   */
  weather?: WorldWeather;
  timestamp: number;
}

export interface TickSyncEvent {
  type: 'TICK_SYNC';
  tick: number;
  timestamp: number;
  targetTickRate?: number;
}

/**
 * Phase 7: world map — a connection was walked by a player.
 *
 * Server -> client broadcast. The walk is credited server-side first; this
 * message is the notification that it happened, so other clients can draw the
 * walked line without polling.
 */
export interface WorldMapConnectionWalkedEvent {
  type: 'WORLD_MAP_CONNECTION_WALKED';
  playerId: string;
  connectionId: string;
}

/**
 * Phase 7: world map — an act was completed by a player.
 */
export interface WorldMapActCompletedEvent {
  type: 'WORLD_MAP_ACT_COMPLETED';
  playerId: string;
  actId: string;
}

/**
 * Phase 7: world map — a gate was unlocked by a player.
 */
export interface WorldMapGateUnlockedEvent {
  type: 'WORLD_MAP_GATE_UNLOCKED';
  playerId: string;
  gateId: string;
}

export interface ErrorEvent {
  type: 'ERROR';
  message?: string;
  code?: string;
}

export interface CombatEvent {
  type: 'COMBAT_EVENT';
  shooterId: string;
  serverTick: number;
  sequence: number;
  weaponId: string;
  origin: [number, number, number];
  target: [number, number, number] | null;
  hitEntityId: string | null;
  hitPoint?: [number, number, number] | null;
}

/**
 * WebRTC signaling, relayed by the server from another player in the same
 * room (voice chat, WO-1).
 *
 * `from` is the SENDER's session player id, stamped by the server from the
 * sending socket — it is never the client's own claim. `payload` is opaque to
 * the client's network layer: only the voice system interprets it.
 */
export interface VoiceSignalEvent {
  type: 'VOICE_SIGNAL';
  kind: 'offer' | 'answer' | 'candidate';
  from: string;
  payload: string;
}

export type ServerToClientMessage =
  | AuthContextEvent
  | JoinAckEvent
  | LobbyUpdateEvent
  | GameStartEvent
  | SnapshotEnvelopeEvent
  | InitialMapSyncEvent
  | PlayerLeaveEvent
  | PlayerKilledEvent
  | PlayerDiedEvent
  | PlayerLifeEvent
  | DungeonRunSummaryEvent
  | PerkTriggeredEvent
  | VendorResultEvent
  | PlayerRespawnEvent
  | RoundStartEvent
  | RoundEndEvent
  | ScoreUpdateEvent
  | InventorySyncEvent
  | InventoryErrorEvent
  | PongEvent
  | TickSyncEvent
  | CombatEvent
  | ErrorEvent
  | VoiceSignalEvent
    | EnvironmentSyncEvent
    | WorldMapConnectionWalkedEvent
    | WorldMapActCompletedEvent
    | WorldMapGateUnlockedEvent
| ({ type: string } & Record<string, unknown>);

export type ServerToClientMessageType = ServerToClientMessage['type'];