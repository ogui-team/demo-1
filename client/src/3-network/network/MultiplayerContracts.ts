import type { PlayerLifeState, TropicalHorrorArchetypeId, Vector3 as Vec3, MountSnapshot, MountActionType } from '@shared/contracts';
import type { PlayerRuntimeState, RoundState } from '../../2-systems/gameplay/game/PlayerState';
import type { StatusMovementModifier } from './MovementModifierContracts';

export interface LobbyPlayer {
  id: string;
  name: string;
  ping: number;
  ready: boolean;
  isHost: boolean;
  archetypeId?: TropicalHorrorArchetypeId;
  team?: 'attacker' | 'defender' | 'vampire' | 'human';
}

export interface LobbyState {
  roomId?: string;
  roomName?: string;
  players: LobbyPlayer[];
  selectedMap: string;
  selectedMode: string;
  status?: 'waiting' | 'countdown' | 'in_game';
  countdown: number;
  killLimit?: number;
  roundDurationSec?: number;
  maxPlayers?: number;
}

export interface WorldEntity {
  id: string;
  type?: string;
  name?: string;
  position?: Vec3;
  rotation?: Vec3;
  velocity?: Vec3;
  isCrouching?: boolean;
  isAirborne?: boolean;
  health?: number;
  maxHealth?: number;
  shield?: number;
  maxShield?: number;
  mana?: number;
  maxMana?: number;
  state?: string;
  dead?: boolean;
  kills?: number;
  deaths?: number;
  level?: number;
  exp?: number;
  skillCredits?: number;
  skills?: Record<string, number>;
  ping?: number;
  equipment?: string[];
  activeWeaponId?: string;
  currentAmmo?: number;
  reserveAmmo?: number;
  isReloading?: boolean;
  isBot?: boolean;
  statusMovementModifier?: StatusMovementModifier;
  /** Wire life state (binary schema v3+); absent means ALIVE. */
  lifeState?: PlayerLifeState;
  reviveProgress?: number;
  downedRemainingSec?: number;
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
  timestamp?: number;
}

export interface AuthoritativeSnapshotPayload {
  tick: number;
  ack: number;
  lastProcessedInput?: number;
  lastProcessedInputTick?: number;
  entities: WorldEntity[];
  round?: RoundState;
  events: AuthoritativeGameplayEvent[];
  timestamp?: number;
}

export interface WorldObjectData {
  id: string;
  entityType: string;
  position: Vec3;
  rotation: Vec3;
  renderData: {
    meshType: string;
    color: number;
    geometry: Record<string, unknown>;
  };
  components?: Record<string, Record<string, unknown>>;
  /**
   * Who the server says is carrying this object, or null when it is at rest.
   *
   * The signal that turns "I may move this locally" into "the server owns this
   * transform right now". A client must not act on its own physics for an
   * object with a non-null holder, even when the holder is itself.
   */
  holderPlayerId?: string | null;
  /**
   * Server-derived velocity, meters per second.
   *
   * Never computed from client input and never trusted when received. It exists
   * so a receiving client can extrapolate a released object for a frame or two
   * instead of watching it hang in the air until the next packet.
   */
  velocity?: Vec3;
}

export interface GameplayCommandTransport {
  connected?: boolean;
  sendGameplayCommand(type: string, payload: Record<string, unknown>): void;
}

export interface MultiplayerEventMap {
  connected: { playerId: string; roomId: string; hosted?: boolean };
  disconnected: { reason: string };
  lobby_update: LobbyState;
  game_start: { map: string; mode: string; sessionId: string; late?: boolean };
  authoritative_snapshot: AuthoritativeSnapshotPayload;
  player_leave: { playerId: string };
  player_killed: { killerId: string; targetId: string; stats?: unknown };
  player_died: { playerId: string; killedBy: string };
  player_respawn: { playerId: string; position: Vec3 };
  player_shoot: { shooterId: string; origin: Vec3; direction: Vec3; hitId: string | null; weapon: string };
  player_reload: { playerId: string; weaponId: string };
  player_equip: { playerId: string; weaponId: string; equipment: string[] };
  round_start: { round: RoundState };
  round_end: { round: RoundState; winner?: { id?: string } | null };
  score_update: { players: PlayerRuntimeState[] };
  pong: { rtt: number };
  world_object_place: { object: WorldObjectData };
  world_object_update: { object: WorldObjectData };
  world_object_remove: { id: string };
  world_state: { objects: WorldObjectData[] };
  /**
   * The server granted or revoked a holder lock.
   *
   * Separate from `world_object_update` so the UI can react to *who* is
   * holding something without diffing transforms every packet. Fired on both
   * grant and revoke, with the current holder.
   */
  world_object_holder_changed: { objectId: string; holderPlayerId: string | null };
  /**
   * The server-authoritative mob population.
   *
   * A separate event from `authoritative_snapshot` because the mob list is a
   * population with its own cadence (20 Hz) and its own delta shape, and
   * folding it into the 60 Hz entity snapshot would spend bandwidth on mobs the
   * player cannot see.
   */
  frontier_pack_snapshot: { snapshot: FrontierPackSnapshotPayload };
  /**
   * The local player's shot connected with a server-authoritative mob.
   *
   * Separate from `player_shoot` on the client even though it rides the same
   * wire message, because the consumers are different: tracers listen to every
   * shot, hit feedback listens only to this.
   */
  frontier_pack_hit: { shotId: string; mobIndex: number; mobGeneration: number; mobDistance: number; damage: number };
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
}

/**
 * One mob in a pack snapshot. Field names are single characters because this
 * list is the highest-volume thing the frontier sends; `archetypeId` becomes
 * `a` for a 30% smaller payload, which at 8 mobs x 2 clients is not much and at
 * 50 mobs is the difference between comfortable and not.
 */
export interface FrontierPackMobSnapshot {
  /**
   * The mob's SoA slot. NOT unique — slots are recycled when a mob dies, so this
   * identifies a slot, never a mob. Always read together with `g`.
   */
  i: number;
  /**
   * Generation of slot `i`, bumped server-side on every release. A record whose
   * `g` differs from the generation the client already holds for that slot
   * belongs to a different mob and must be dropped, not merged.
   */
  g: number;
  /** Archetype id. */
  a: string;
  x: number;
  y: number;
  z: number;
  /** Yaw only. */
  r: number;
  /** State bitmask; see the server's `PackStateBits`. */
  s: number;
  /** HP, present only when the mob changed since the last snapshot. */
  h?: number;
  /**
   * Level, present only when this record introduces the slot's occupant.
   *
   * The client keeps the last level it saw for a given `i` + `g`, exactly as it
   * keeps the last health — a level never changes for a living mob, so it is not
   * worth a byte per tick.
   */
  lv?: number;
}

export interface FrontierPackSnapshotPayload {
  tick: number;
  timestamp: number;
  mobs: FrontierPackMobSnapshot[];
  /** Replace the mob list wholesale rather than merge into it. */
  full: boolean;
}

/**
 * The mob half of a shot, echoed back to the shooter.
 *
 * Travels on `player_shoot` rather than as its own event for two reasons: one
 * packet per trigger pull instead of two, and `shotId` is already the
 * correlation key, so a hit arriving after its shot was superseded can be
 * dropped instead of being credited to the wrong trigger pull.
 */
export interface FrontierPackHitResult {
  mobIndex: number;
  /**
   * Generation of `mobIndex` at the moment the server raycast the shot.
   *
   * The client discards a hit whose generation is not the one it is currently
   * drawing for that slot. A shot takes a round trip, the mob can die in it,
   * and the slot can be handed to a new mob before the confirmation lands —
   * without this the spark and the damage tick land on a live, unrelated mob.
   */
  mobGeneration: number;
  /** How far along the shot the mob was, in metres. Drives the impact VFX. */
  mobDistance: number;
  damage: number;
}

export interface MultiplayerEventSource extends GameplayCommandTransport {
  playerId?: string;
  on<K extends keyof MultiplayerEventMap>(event: K, listener: (payload: MultiplayerEventMap[K]) => void): void;
  off<K extends keyof MultiplayerEventMap>(event: K, listener: (payload: MultiplayerEventMap[K]) => void): void;
}

export interface WorldObjectTransport extends MultiplayerEventSource {
  sendWorldObjectPlace(object: WorldObjectData): void;
  sendWorldObjectUpdate(object: WorldObjectData): void;
  sendWorldObjectRemove(id: string): void;
  /**
   * Take the server-side holder lock on an object.
   *
   * Refused server-side unless the player is within grab range. A refusal is
   * not reported back as an error; the next replicated transform simply does
   * not come, and the client falls back to local ownership on its own.
   */
  sendWorldObjectGrab(id: string): void;
  /**
   * Ask the server to move a held object to `position`.
   *
   * An *intent*, not a write. The server clamps the delta to a speed budget and
   * drops anything that would end inside geometry, so the value sent here is
   * what the client wants, never what the client gets.
   */
  sendWorldObjectMoveIntent(id: string, position: Vec3): void;
  /** Give up the holder lock. The object stays where it was released. */
  sendWorldObjectRelease(id: string): void;
  /**
   * Ask the server to loot a drop.
   *
   * A request, never a claim. The server checks range and the per-drop
   * cooldown, credits the inventory, and only then removes the world object —
   * so a rejected pickup leaves the loot on the ground rather than deleting it.
   */
  sendItemPickupIntent(dropId: string): void;
}