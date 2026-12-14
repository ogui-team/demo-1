import type { PlayerState } from '../core/GameSession';
import type { Vec3 } from '../sessionContracts';
import {
  emptyPhysicalArmor,
  physicalTotal,
  resolvePhysicalDamage,
  scalePhysicalSplit,
  type PhysicalDamageSplit,
} from '@shared/contracts';
import { PVP_KILL_XP, levelForXp, DOWNED_DURATION_HUB_MS } from '@shared/contracts';
import { hitZoneDamageMultiplier, scaleDamageByZone, type HitLocation } from '../rules/hitLocation';
import { buildPlayerScoreSummary, hasReachedKillLimit } from './roundLifecycle';
import { resetPlayerRuntimeState } from './playerSessionRuntime';
import { ensureWeaponState, resetWeaponState, type WeaponRuntimeState } from '../rules/WeaponRuntime';

interface ApplyPlayerDamageOptions {
  players: Map<string, PlayerState>;
  targetId: string;
  amount: number;
  sourceId: string;
  /**
   * Where on the body the hit landed, when the caller could tell.
   *
   * The server resolves this from the AUTHORITATIVE capsule (never a
   * client-supplied zone) and applies the same head/limb multiplier the client
   * predicts. Absent means torso, which is the identity.
   */
  hitLocation?: HitLocation;
  /**
   * Physical damage split by class, when the weapon carries one.
   *
   * When present, `amount` is ignored as the pre-mitigation number — the split
   * is the packet — and the player's `physicalArmor` replaces the scalar
   * `damageReduction` for this hit. When absent, the legacy scalar path runs.
   */
  physical?: PhysicalDamageSplit;
  /**
   * The round's kill limit and whether it has one at all. Passed as the two fields
   * `hasReachedKillLimit` needs rather than as a bare number, because a persistent round
   * has no kill limit and this function is the only place that decides whether one was
   * reached. A bare `killLimit` made that decision at the call site, where a persistent
   * world would have compared `kills >= 1` and ended on the first kill.
   */
  killLimit: number;
  persistent?: boolean;
  now: number;
  getRespawnDelayMs: () => number;
  syncPlayerEntity: (playerId: string) => void;
  broadcastAll: (message: unknown) => void;
  broadcastScoreUpdate: () => void;
  scheduleRespawn: (playerId: string) => void;
  onKillLimitReached: () => void;
  sendDamageTaken: (player: PlayerState, payload: { amount: number; sourceId: string; health: number; armor: number }) => void;
  /**
   * Award kill XP to a killer's persistent character. Optional so bare-arena callers (tests,
   * legacy modes without characters) keep working: without it the session-local fallback
   * applies. GameSession wires this to the character store + level-up broadcast.
   */
  awardKillXp?: (killerPlayerId: string, amount: number) => void;
  /**
   * Whether a fatal hit downs the player instead of killing them outright.
   * Persistent hub/frontier and dungeon sessions enable it; arena/FPS
   * rounds keep the classic instant-death respawn. Duration comes from the
   * session (hub bleedout vs dungeon bleedout).
   */
  downable?: boolean;
  downedDurationMs?: number;
  /** Fired with the post-mitigation, post-shield amount actually removed from health. */
  onDamageAccounted?: (player: PlayerState, appliedToHealth: number) => void;
}

interface ScheduleRespawnOptions {
  playerId: string;
  getPlayer: (playerId: string) => PlayerState | undefined;
  isRoundActive: () => boolean;
  respawnPlayer: (playerId: string) => void;
}

interface ProcessRespawnsOptions {
  players: Iterable<PlayerState>;
  now: number;
  isRoundActive: () => boolean;
  respawnPlayer: (playerId: string) => void;
}

interface RespawnPlayerOptions {
  playerId: string;
  players: Map<string, PlayerState>;
  weaponStates: Map<string, WeaponRuntimeState>;
  resolveSpawnPoint: (index: number, excludePlayerId?: string) => Vec3;
  syncPlayerEntity: (playerId: string) => void;
  broadcastAll: (message: unknown) => void;
  broadcastScoreUpdate: () => void;
}

/**
 * Shield regeneration, per second, and the quiet window before it starts.
 *
 * WHY THIS FILE, AND WHY IT IS ARMOUR-NAMED-DESPITE-ABSORBING
 * -----------------------------------------------------------
 * The pool on the wire is called `shield`/`maxShield`. The player state field it
 * comes from is `armor`, because it is the same absolute hit-point pool that
 * used to be armour and only the wire name was renamed. It is an ABSOLUTE pool,
 * not a fraction: `damageReduction` is the fraction, and the two are multiplied
 * in a fixed order (see `applyPlayerDamage`).
 *
 * The values match the client's `HealthSystem` registration exactly —
 * `shieldRegenRate: 4, shieldRegenDelay: 4` in
 * `ClientWorldRuntimeCoordinatorPlayerRuntime`. They are duplicated rather than
 * shared for the same reason `FrontierSmithRoll`'s plus bands are duplicated: a
 * shared module is a file the client can edit, and this number is authoritative
 * for damage absorption. Drift would mean the client drawing a pool the server
 * never refills, which is precisely the bug this closes.
 *
 * Health regenerates NOT here. It never did on this server, in any mode, and
 * inventing a rate for it would be a design decision rather than a bug fix.
 * Only the shield pool gets a tick, and only because the client already
 * advertised one and the server silently overwriting it every snapshot made the
 * advertised regeneration a lie.
 */
export const SHIELD_REGEN_RATE_PER_SECOND = 4;
export const SHIELD_REGEN_DELAY_SECONDS = 4;

interface RegenPlayerState {
  id: string;
  dead: boolean;
  armor: number;
  maxArmor: number;
  /**
   * `lastUpdate` is the server's own write timestamp, NOT "when this player
   * last took damage" — movement updates it every Tick. Using it here would
   * zero the delay forever and turn the pool into an always-on refill.
   * `lastDamageAt` is therefore a dedicated field, written only by
   * `applyPlayerDamage`.
   */
  lastDamageAt?: number;
}

interface RegenShieldOptions {
  players: Iterable<RegenPlayerState>;
  now: number;
  /** Tick length in seconds, so the refill is framerate-independent. */
  step: number;
  syncPlayerEntity: (playerId: string) => void;
}

export function regenPlayerShields(options: RegenShieldOptions): void {
  const rate = SHIELD_REGEN_RATE_PER_SECOND * options.step;
  if (rate <= 0) return;

  for (const player of options.players) {
    if (player.dead) continue;

    const maxArmor = Number.isFinite(player.maxArmor) ? player.maxArmor : 0;
    if (maxArmor <= 0) continue;

    // Defensive, matching `applyPlayerDamage`'s treatment of `damageReduction`:
    // a legacy or hand-built player state can carry `undefined` here, and
    // `undefined + rate` is NaN — which would then be clamped into `maxArmor`
    // by the `Math.min` below and read as a FULL pool on a player who never had
    // one. Silently, and forever.
    const armor = Number.isFinite(player.armor) ? player.armor : 0;
    if (armor >= maxArmor) continue;

    if (player.lastDamageAt !== undefined && options.now - player.lastDamageAt < SHIELD_REGEN_DELAY_SECONDS * 1000) {
      continue;
    }

    player.armor = Math.min(maxArmor, armor + rate);
    options.syncPlayerEntity(player.id);
  }
}

export function applyPlayerDamage(options: ApplyPlayerDamageOptions): void {
  const player = options.players.get(options.targetId);
  if (!player || player.dead) return;

  // Post-revive / post-exit grace: damage is ignored outright until the
  // deadline. Server-stamped only; a client cannot extend its own grace.
  if (player.invulnerableUntilMs !== undefined && player.invulnerableUntilMs !== null
    && options.now < player.invulnerableUntilMs) {
    return;
  }

  // Defensive: damageReduction may be absent on legacy player states; a raw
  // undefined would poison the whole pipeline with NaN.
  const damageReduction = Number.isFinite(player.damageReduction)
    ? Math.max(0, Math.min(0.95, player.damageReduction))
    : 0;

  // The hit ZONE is a damage fact, not feedback: head 1.75x, limb 0.65x, from
  // the same table the client predicts with. It is resolved from the
  // authoritative capsule by the caller, never from a client-supplied zone.
  const zoneMultiplier = options.hitLocation ? hitZoneDamageMultiplier(options.hitLocation) : 1;
  const split = options.physical ? scalePhysicalSplit(options.physical, zoneMultiplier) : null;
  const rawAmount = split ? physicalTotal(split) : scaleDamageByZone(options.amount, options.hitLocation);

  // Per-class armour when the weapon supplies a split; the legacy scalar
  // fraction otherwise. The two are deliberately exclusive, not stacked.
  const armorProfile = player.physicalArmor ?? emptyPhysicalArmor();
  const mitigatedAmount = split
    ? resolvePhysicalDamage(split, armorProfile).final
    : Math.max(0, rawAmount * (1 - damageReduction));
  const absorbed = Math.min(player.armor, mitigatedAmount);
  player.armor -= absorbed;
  player.health -= mitigatedAmount - absorbed;
  player.lastUpdate = options.now;
  // The ONLY writer of `lastDamageAt`. `lastUpdate` cannot serve this role —
  // movement rewrites it every tick, so a regen delay keyed off it would never
  // expire. See the note on `RegenPlayerState`.
  player.lastDamageAt = options.now;
  options.onDamageAccounted?.(player, mitigatedAmount - absorbed);

  if (player.health <= 0) {
    player.health = 0;

    if (options.downable) {
      // DOWNED, not dead: `dead` stays true so every existing input/combat
      // gate keeps applying, but there is no respawn schedule and no death
      // credit — a teammate can still bring this player back. Bleedout and
      // give-up are processed by the session tick (GameSession), which owns
      // the revive channels this transition may interrupt.
      player.dead = true;
      player.lifeState = 'DOWNED';
      player.downedUntilMs = options.now + (options.downedDurationMs ?? DOWNED_DURATION_HUB_MS);
      player.respawnAt = null;
      player.reviveProgress = 0;
      player.velocity = { x: 0, y: 0, z: 0 };
      options.syncPlayerEntity(player.id);
      options.broadcastAll({
        type: 'PLAYER_LIFE_EVENT',
        playerId: player.id,
        lifeState: 'DOWNED',
        downedUntilMs: player.downedUntilMs,
        reviveProgress: 0,
        revivedByPlayerId: null,
        invulnerableUntilMs: null,
      });
      return;
    }

    player.dead = true;
    player.velocity = { x: 0, y: 0, z: 0 };
    player.deaths += 1;
    player.respawnAt = options.now + options.getRespawnDelayMs();

    const killer = options.players.get(options.sourceId);
    if (killer && killer.id !== player.id) {
      killer.kills += 1;
      // PvP XP through the shared curve (not the old flat 100/250 formula), with the record
      // award when wired. Without `awardKillXp` the session-local fallback applies — same
      // numbers the mob path uses, so arena and frontier agree on what a kill is worth.
      if (options.awardKillXp) {
        options.awardKillXp(killer.id, PVP_KILL_XP);
      } else {
        killer.exp += PVP_KILL_XP;
        killer.level = levelForXp(killer.exp);
      }
      options.syncPlayerEntity(killer.id);
      options.broadcastAll({
        type: 'PLAYER_KILLED',
        killerId: killer.id,
        targetId: player.id,
        stats: buildPlayerScoreSummary(killer),
      });
    }

    options.syncPlayerEntity(player.id);
    options.broadcastAll({ type: 'PLAYER_DIED', playerId: options.targetId, killedBy: options.sourceId });
    options.broadcastScoreUpdate();

    if (killer && hasReachedKillLimit(killer.kills, { killLimit: options.killLimit, persistent: options.persistent })) {
      options.onKillLimitReached();
      return;
    }

    options.scheduleRespawn(player.id);
    return;
  }

  options.syncPlayerEntity(player.id);
  options.sendDamageTaken(player, {
    amount: mitigatedAmount - absorbed,
    sourceId: options.sourceId,
    health: player.health,
    armor: player.armor,
  });
}

export function processRespawns(options: ProcessRespawnsOptions): void {
  if (!options.isRoundActive()) {
    return;
  }

  for (const player of options.players) {
    if (player.dead && player.respawnAt && player.respawnAt <= options.now) {
      options.respawnPlayer(player.id);
    }
  }
}

export function scheduleRespawn(options: ScheduleRespawnOptions): void {
  const player = options.getPlayer(options.playerId);
  if (!player || !player.respawnAt) return;

  const delay = Math.max(0, player.respawnAt - Date.now());
  setTimeout(() => {
    const current = options.getPlayer(options.playerId);
    if (!current || !current.dead || !options.isRoundActive()) return;
    options.respawnPlayer(options.playerId);
  }, delay);
}

export function respawnPlayer(options: RespawnPlayerOptions): void {
  const player = options.players.get(options.playerId);
  if (!player) return;

  const spawn = options.resolveSpawnPoint(player.deaths + player.kills, player.id);
  resetPlayerRuntimeState(player, spawn);

  const weaponId = player.equipment[0] ?? 'pistol';
  const weaponState = ensureWeaponState(options.weaponStates, player.id, weaponId);
  weaponState.isReloading = false;
  weaponState.reloadEndsAt = 0;
  weaponState.lastShotAt = 0;
  resetWeaponState(options.weaponStates, player.id, weaponId);

  options.syncPlayerEntity(player.id);
  options.broadcastAll({ type: 'PLAYER_RESPAWN', playerId: player.id, position: { ...player.position } });
  options.broadcastScoreUpdate();
}