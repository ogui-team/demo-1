/**
 * ENTITY TYPE DEFINITIONS
 * 
 * Shared Player and Entity State interfaces for Client/Server DOD parity.
 * These define the memory layout for entity components and snapshot serialization.
 * 
 * CRITICAL: Do NOT change field types or ordering - it affects byte-offsets!
 */

import type { TropicalHorrorArchetypeId } from './archetypes';
import type { FrontierArchetypeId } from './frontier-archetypes';
import type { PlayerLifeState, WorldReturnAnchor } from './lifeState';

/**
 * Vector3 type for position, rotation, velocity
 */
export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * PlayerState - Full entity state for players on SERVER
 * This represents a player's complete runtime state including movement, health, equipment.
 * 
 * CRITICAL: Field ordering and types must remain stable for CRC32 determinism!
 * 
 * NOTE: Some fields like currentInput, activeMovementStatuses, and statusMovementModifier
 * are typed as Record<string, unknown> or any to avoid import conflicts with
 * environment-specific definitions (each environment may have its own PlayerInputState shape).
 */
import type { PhysicalArmorProfile } from './physical-armor';
import type { EmoteId } from './avatar-emote';
import type { RaceId, VocationId } from './character-identity';

export interface PlayerState {
  id: string;
  name: string;
  appearance?: Record<string, unknown> | null;
  archetypeId: TropicalHorrorArchetypeId;
  /**
   * The D2 sheet class (`vanguard` / `ranger` / `arcanist`) from
   * `@shared/contracts`. Decides the player's STATS.
   *
   * `archetypeId` above is the TropicalHorror id and decides the player's
   * APPEARANCE. They used to be the same decision and were the same string,
   * which is how two unrelated class systems drifted apart unnoticed. Both
   * survive until the UI consolidation removes one deliberately — collapsing
   * them now would silently reset everyone's chosen avatar.
   */
  frontierArchetypeId: FrontierArchetypeId | string | null;
  /**
   * The spent attribute points, verbatim from the join payload.
   *
   * Stored UNVALIDATED and never read for numbers: `playerSessionRuntime`
   * sanitises and derives from it. Stored so a respawn
   * (`resetPlayerRuntimeState`) can re-derive the same character rather than
   * falling back to a default sheet mid-session.
   */
  allocation: unknown;
  archetypeName: string;
  position: Vec3;
  rotation: Vec3;
  velocity: Vec3;
  isCrouching: boolean;
  isAirborne: boolean;
  groundHeight: number;
  jumpHeld: boolean;
  currentInput: any; // PlayerInputState (environment-specific shape)
  jumpBufferRemaining: number;
  coyoteTimeRemaining: number;
  /**
   * Air jumps left in this airborne spell. Server-authoritative twin of the client's
   * prediction counter — both reset from `PHYSICS_CONSTANTS.PLAYER_AIR_JUMPS_MAX`.
   * Not on the wire: derived per-tick on both sides from the same rule.
   */
  airJumpsRemaining: number;
  pendingMovementIntent?: any | null; // PlayerMovementIntent (environment-specific)
  activeMovementStatuses?: any[]; // PlayerMovementStatus[] (environment-specific)
  statusMovementModifier?: any | null; // PlayerStatusMovementModifier (environment-specific)
  debugStatusOverride?: any | null; // PlayerDebugStatusOverride (environment-specific)
  /**
   * The mount variant this player is riding, or null.
   *
   * THE VARIANT ID, NOT THE MULTIPLIER, for the same reason `airJumpsRemaining`
   * is a counter and not a speed: `getMountedSpeedMultiplier` reads the variant
   * table, so a rebalance lands on one read rather than on a value copied onto
   * every player. `StatusRuntime` composes it into `statusMovementModifier`, and
   * the client predicts the same composition from its own mount snapshot.
   *
   * Refreshed per tick by `GameSession._updatePlayerStatusMovementModifiers`
   * from the same `playerMountStates` the `MOUNT_STATE` broadcast reads — so the
   * movement and the snapshot cannot disagree about whether the player is riding.
   * Not on the wire: each side derives it from its own mount state.
   */
  mountVariantId?: string | null;
  /**
   * Whether this player's mount is currently galloping.
   *
   * Derived per tick from `playerMountStates[].isGalloping` on the server and
   * from the client's own mount snapshot for prediction — never on the wire.
   * Composed into `statusMovementModifier.speedMultiplier` by
   * `buildStatusMovementModifier` (multiplied AFTER status reductions, like
   * the mount multiplier itself).
   */
  mountGalloping?: boolean;
  health: number;
  maxHealth: number;
  armor: number;
  maxArmor: number;
  /**
   * Per-class flat + percent physical absorption profile.
   * Server-authoritative; replicated on the wire for client prediction.
   * Null when no profile is configured.
   */
  physicalArmor?: PhysicalArmorProfile | null;
  /**
   * Server-clock timestamp of the last damage this player took.
   *
   * Distinct from `lastUpdate`, which movement rewrites every tick. A shield
   * regeneration delay keyed off `lastUpdate` would therefore never expire,
   * because the field is refreshed continuously and is never more than one tick
   * old — the pool would refill constantly and the "wait before it comes back"
   * rule would be silent fiction. Only the damage path writes this field.
   *
   * Not on the wire: it is server-local state and carries no meaning for a
   * remote client.
   */
  lastDamageAt?: number;
  mana: number;
  maxMana: number;
  damageReduction: number;
  damageMultiplier: number;
  attackSpeed: number;
  /**
   * Movement speed in units/second, derived from the Frontier sheet's
   * `vitals.moveSpeed + dexterity * moveSpeedPerDexterity`.
   *
   * Added because this value was previously write-only on the client: the spawn
   * loadout carried it (via `deriveFrontierStats`) but the server had no
   * field for it, so the authoritative state and the replication payload both
   * omitted it. A joining client therefore kept its own locally seeded speed
   * until something else happened to correct it, which is exactly the class of
   * Frame-0 divergence the server-authority work set out to remove.
   *
   * It is a SHEET stat, not a movement input: `statusMovementModifier` is the
   * per-tick scalar applied on top of this.
   */
  moveSpeed: number;
  dead: boolean;
  lastUpdate: number;
  lastInputSeq: number;
  lastProcessedInputSeq: number;
  lastProcessedInputTick: number;
  lastMoveCommandAt: number;
  kills: number;
  deaths: number;
  level: number;
  exp: number;
  ping: number;
  equipment: string[];
  respawnAt: number | null;
  ws?: any; // WebSocket reference (server-only)
  isBot?: boolean;
  /**
   * Authoritative life state. Absent on legacy/hand-built states means
   * ALIVE. Server-owned; clients render from it, never write it.
   */
  lifeState?: PlayerLifeState;
  /** Bleedout deadline (server clock, ms) while DOWNED; null otherwise. */
  downedUntilMs?: number | null;
  /** Revive channel progress 0..1 while a revive is in flight on this player. */
  reviveProgress?: number;
  /** Session id of the player who last revived this one. */
  revivedByPlayerId?: string | null;
  /** Post-revive grace deadline (server clock, ms); damage is ignored until then. */
  invulnerableUntilMs?: number | null;
  /** Lifetime revives performed by this player in this session. */
  revivesCount?: number;
  /** Dungeon-exit anchor; set on entry, consumed + cleared on hub return. */
  returnAnchor?: WorldReturnAnchor | null;
  /**
   * RP identity/state (appended last — field order above is load-bearing).
   * All optional: bots and legacy states simply have none. `raceId`/
   * `vocationId` seed from the character record at join; `emoteId` is the
   * persistent pose replicated like `lifeState`; `wantedLevel` derives from
   * session offences (`wantedLevelForInfamy` tiers); `cuffedUntilMs` is the
   * constable arrest hold; `blessingUntilMs` the pilgrim boon deadline.
   */
  raceId?: RaceId;
  vocationId?: VocationId;
  emoteId?: EmoteId;
  wantedLevel?: number;
  cuffedUntilMs?: number;
  blessingUntilMs?: number;
  lastOffenseAtMs?: number;
  /** The character instance this session player is currently playing (session-local). */
  characterId?: string;
  /** E11: is the player currently gliding (server-authoritative). */
  isGliding?: boolean;
}

/**
 * EntityState - Generic entity representation for snapshot serialization
 * This includes world objects, players, and other replicated entities.
 * 
 * CRITICAL: Field ordering and types must remain stable for CRC32 determinism!
 */
export interface EntityState {
  id: string;
  type: string;
  position: Vec3;
  rotation: Vec3;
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
   * Sheet movement speed, forwarded from `PlayerState.moveSpeed`.
   *
   * This is the field that actually crosses the wire. `computeDelta`'s
   * `comparableFields` only decides WHETHER a changed value is included; the
   * value has to be present on the entity first, or the comparator reads
   * `undefined` on both sides, sees no change, and the delta is dropped.
   */
  moveSpeed?: number;
  /**
   * Fraction of incoming damage reduced (0..1), NOT an armour pool.
   *
   * `shield`/`maxShield` carry the absorb POOL; this carries the multiplier.
   * The two were the same concept on the client and are separate on the
   * server, which is why the server's own comment warns against reading one as
   * the other. Replicated so the client stops deriving it independently.
   */
  damageReduction?: number;
  /** Global damage output multiplier (1.0 = base). */
  damageMultiplier?: number;
  /** Attack speed multiplier. The Frontier sheet defines none, so this is 1. */
  attackSpeed?: number;
  state?: string;
  dead?: boolean;
  name?: string;
  kills?: number;
  deaths?: number;
  level?: number;
  exp?: number;
  /** Spendable skill-credit balance. Replicated so the skill panel needs no refetch. */
  skillCredits?: number;
  /** Spent ranks per skill node id. Small map; replicated whole on change. */
  skills?: Record<string, number>;
  ping?: number;
  archetypeId?: string;
  archetypeName?: string;
  equipment?: string[];
  activeWeaponId?: string;
  currentAmmo?: number;
  reserveAmmo?: number;
  isReloading?: boolean;
  statusMovementModifier?: any | null; // PlayerStatusMovementModifier (environment-specific)
  IS_PLAYER_CONTROLLED?: boolean;
  /** Wire life state (binary schema v3+). Absent means ALIVE. */
  lifeState?: PlayerLifeState;
  /** Revive channel progress 0..1 (binary: permille). */
  reviveProgress?: number;
  /** Seconds of bleedout remaining, as of this snapshot (binary v3+). */
  downedRemainingSec?: number;
  [key: string]: unknown;
}

/**
 * PlayerPrefabDefinition - Static prefab loaded from JSON for spawn system
 * Defines default component values for a player archetype.
 */
export interface PlayerPrefabDefinition {
  id: string;
  entityType: string;
  flags?: {
    isPlayerControlled?: boolean;
  };
  dodComponents?: {
    health?: {
      hp?: number;
      maxHp?: number;
    };
    inventory?: {
      loadout?: string[];
      equipped?: string;
    };
  };
}

/**
 * PlayerSpawnResult - Return value from spawn system
 */
export interface PlayerSpawnResult {
  player: PlayerState;
  entity: EntityState;
}
