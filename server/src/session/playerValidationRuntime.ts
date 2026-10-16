import { type Vec3 } from '../sessionContracts';
import { PHYSICS_CONSTANTS, getAbilityMovementImpulse } from '@shared/contracts';
<<<<<<< Updated upstream
import { resolveSkillDefinition, type SkillId } from '@shared/contracts';
import { type PlayerState } from '../core/GameSession';
=======
import { resolveSkillDefinition, hasTomeForTag } from '@shared/contracts';
import { type PlayerState } from '../core/GameSession';
>>>>>>> Stashed changes
import { validatePlayerRayTarget, type EntityHistoryFrame } from './combatValidationRuntime';
import { type CollisionHistoryFrame, CollisionAuthoritySystem } from '../collision/CollisionAuthoritySystem';
import { getWeaponRule, sanitizeWeaponId } from '../rules/WeaponRules';
import { type EntityState } from '../core/GameSession';
import { ABILITY_REQUIRED_TAGS, ABILITY_VALIDATION_PROFILES } from '../rules/AbilityRules';
import { derivePlayerConditionTags } from './playerSessionRuntime';

const PLAYER_COLLISION_RADIUS = PHYSICS_CONSTANTS.PLAYER_COLLISION_RADIUS;
const PLAYER_EYE_HEIGHT = PHYSICS_CONSTANTS.PLAYER_EYE_HEIGHT;
const SHIELD_DASH_HORIZONTAL_IMPULSE = PHYSICS_CONSTANTS.SHIELD_DASH_HORIZONTAL_IMPULSE;

export interface PlayerValidationRuntimeOptions {
  collisionAuthority: CollisionAuthoritySystem;
  gameSession: {
    findEntityHistoryFrame: (timestamp: number) => EntityHistoryFrame | null;
    findCollisionHistoryFrame: (timestamp: number) => CollisionHistoryFrame | null;
    players: Map<string, PlayerState>;
    entities: Map<string, EntityState>;
    abilityCooldowns: Map<string, Map<string, number>>;
    activeSummons: Map<string, Array<{ abilityId: string; expiresAt: number }>>;
  };
}

/**
 * Sanitize a rotation angle to the range [-π, π]
 */
export function sanitizeAngle(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.atan2(Math.sin(value), Math.cos(value));
}

/**
 * Sanitize a pitch angle to the range [-π/2.5, π/2.5]
 */
export function sanitizePitch(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(-Math.PI / 2.5, Math.min(Math.PI / 2.5, value));
}

/**
 * Sanitize optional Vec3 from user input
 */
export function sanitizeOptionalVec3(value: unknown): Vec3 | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<Vec3>;
  if (![candidate.x, candidate.y, candidate.z].every((axis) => typeof axis === 'number' && Number.isFinite(axis))) {
    return null;
  }
  return { x: candidate.x as number, y: candidate.y as number, z: candidate.z as number };
}

/**
 * Sanitize origin position from user input, with fallback to player eye height
 */
export function sanitizeOrigin(player: PlayerState, raw: unknown): Vec3 {
  const fallback = { x: player.position.x, y: player.position.y + PLAYER_EYE_HEIGHT, z: player.position.z };
  if (!raw || typeof raw !== 'object') return fallback;
  const candidate = raw as Partial<Vec3>;
  if (![candidate.x, candidate.y, candidate.z].every((value) => typeof value === 'number' && Number.isFinite(value))) {
    return fallback;
  }

  const dx = (candidate.x as number) - fallback.x;
  const dy = (candidate.y as number) - fallback.y;
  const dz = (candidate.z as number) - fallback.z;
  const distanceSq = dx * dx + dy * dy + dz * dz;
  if (distanceSq > 36) return fallback; // Max 6 units from player eye

  return { x: candidate.x as number, y: candidate.y as number, z: candidate.z as number };
}

/**
 * Sanitize direction vector, normalizing and validating
 */
export function sanitizeDirection(raw: unknown): Vec3 {
  const fallback = { x: 0, y: 0, z: -1 };
  if (!raw || typeof raw !== 'object') return fallback;
  const candidate = raw as Partial<Vec3>;
  if (![candidate.x, candidate.y, candidate.z].every((value) => typeof value === 'number' && Number.isFinite(value))) {
    return fallback;
  }

  const x = candidate.x as number;
  const y = candidate.y as number;
  const z = candidate.z as number;
  // True length is needed for the normalisation below, so the root stays.
  // sqrt (not hypot): faster for this shape, inputs are already finite-checked.
  const length = Math.sqrt(x * x + y * y + z * z);
  if (length <= 0.0001) return fallback;

  return { x: x / length, y: y / length, z: z / length };
}

/**
 * Sanitize timestamp, falling back to current time
 */
export function sanitizeTimestamp(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : Date.now();
}

/**
 * Read finite number from user input
 */
export function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * Clamp value to [0, 1] range
 */
export function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/**
 * Calculate distance between two 3D points.
 *
 * Intentionally Math.sqrt, not Math.hypot: measured ~1.5-2x faster on Node 24
 * for this shape, and the inputs (sanitised world coordinates) never need
 * hypot's overflow handling. For pure range CHECKS use `distanceSquared`
 * below and compare against `range * range` — no root at all.
 */
export function distance(a: Vec3, b: Vec3): number {
  return Math.sqrt(
    (a.x - b.x) * (a.x - b.x)
    + (a.y - b.y) * (a.y - b.y)
    + (a.z - b.z) * (a.z - b.z),
  );
}

/**
 * Squared distance between two 3D points, for comparisons without a root:
 * `distanceSquared(a, b) > range * range` instead of `distance(a, b) > range`.
 */
export function distanceSquared(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Normalize planar direction with fallback to player's facing direction
 */
export function normalizePlanarDirection(direction: Vec3, fallbackYaw: number): Vec3 {
  const length = Math.hypot(direction.x, direction.z);
  if (length <= 0.00001) {
    return {
      x: -Math.sin(fallbackYaw),
      y: 0,
      z: -Math.cos(fallbackYaw),
    };
  }
  return {
    x: direction.x / length,
    y: 0,
    z: direction.z / length,
  };
}

/**
 * Validate hitscan attack from player
 */
export function validateHitscan(
  playerId: string,
  weaponId: string,
  origin: Vec3,
  direction: Vec3,
  timestamp: number,
  options: PlayerValidationRuntimeOptions,
): string | null {
  const rule = getWeaponRule(weaponId);
  return validatePlayerRayTargetFn(playerId, origin, direction, rule.range, timestamp, options);
}

/**
 * Validate player ray target (for hitscan and abilities)
 */
export function validatePlayerRayTargetFn(
  playerId: string,
  origin: Vec3,
  direction: Vec3,
  range: number,
  timestamp: number,
  options: PlayerValidationRuntimeOptions,
): string | null {
  const entityFrame = options.gameSession.findEntityHistoryFrame(timestamp);
  const collisionFrame = options.gameSession.findCollisionHistoryFrame(timestamp);
  return validatePlayerRayTarget({
    playerId,
    players: options.gameSession.players,
    entities: options.gameSession.entities,
    entityFrame,
    collisionFrame,
    collisionAuthority: options.collisionAuthority,
    origin,
    direction,
    range,
  });
}

/**
 * Validate ability usage (cooldown, mana, range, delivery method, class tags)
 */
export function validateAbilityUse(
  player: PlayerState,
  abilityId: string,
  data: Record<string, unknown>,
  now: number,
  options: PlayerValidationRuntimeOptions,
): { accepted: boolean; cooldownSec: number; manaCost: number } {
  const profile = ABILITY_VALIDATION_PROFILES[abilityId];
  if (!profile) return { accepted: false, cooldownSec: 0, manaCost: 0 };

<<<<<<< Updated upstream
  // ── Weapon affinity gate ──
  // Skills declared in SKILL_DEFINITIONS may require a matching equipped weapon.
  // No class locks: anyone can equip anything, but the skill refuses without the
  // right affinity weapon in hand.
  // (affinity field not yet on SkillDefinitionEntry — gate is a no-op until authored)
  const skillDef = resolveSkillDefinition(abilityId as SkillId);
=======
  // ── Tome gate ──
  // Skills declared in SKILL_DEFINITIONS may require a matching equipped tome.
  // No class locks: anyone can equip any tome, but the skill refuses without the
  // right tome tag in hand.
  const skillDef = resolveSkillDefinition(abilityId as any);
  if (skillDef?.requiredTomeTag && !hasTomeForTag(player.equipment, skillDef.requiredTomeTag)) {
    return { accepted: false, cooldownSec: 0, manaCost: 0 };
  }
>>>>>>> Stashed changes

  // Class gate, FIRST — before mana, before cooldown, before geometry.
  //
  // ORDER MATTERS AND IS NOT COSMETIC. Every check below this line MUTATES or
  // CONSUMES something: mana is deducted in the caller, cooldowns are stamped.
  // A gate placed after them would let a rejected cast still cost the player
  // mana and burn the cooldown, which reads as "the ability fired but did
  // nothing" — a strictly worse bug than a clean refusal.
  //
  // The tags are derived from the ARCHETYPE'S OWN START ITEMS in
  // `@shared/contracts`, never from a field on the wire. See
  // `derivePlayerConditionTags`.
  const requiredTags = ABILITY_REQUIRED_TAGS[abilityId];
  if (requiredTags) {
    const granted = derivePlayerConditionTags(player.frontierArchetypeId, player.equipment);
    for (const tag of requiredTags) {
      if (!granted.has(tag)) return { accepted: false, cooldownSec: 0, manaCost: 0 };
    }
  }

  if (player.mana < profile.manaCost) return { accepted: false, cooldownSec: 0, manaCost: 0 };

  const cooldowns = options.gameSession.abilityCooldowns.get(player.id) ?? new Map<string, number>();
  const readyAt = cooldowns.get(abilityId) ?? 0;
  if (readyAt > now) return { accepted: false, cooldownSec: 0, manaCost: 0 };

  const origin = sanitizeOrigin(player, data.origin);
  const direction = sanitizeDirection(data.direction);
  const distanceFromCasterSq = distanceSquared(origin, {
    x: player.position.x,
    y: player.position.y + PLAYER_EYE_HEIGHT,
    z: player.position.z,
  });
  if (distanceFromCasterSq > 6 * 6) return { accepted: false, cooldownSec: 0, manaCost: 0 };

  if (profile.delivery === 'Hitscan') {
    const maxRange = profile.maxRange ?? 40;
    const geometryHitDistance = options.collisionAuthority.raycast(origin, direction, maxRange)?.distance ?? null;
    if (geometryHitDistance !== null && geometryHitDistance < maxRange * 0.1) {
      return { accepted: false, cooldownSec: 0, manaCost: 0 };
    }
  }

  if (profile.delivery === 'Projectile') {
    const projectileSpeed = readFiniteNumber(data.projectileSpeed) ?? profile.projectileSpeed ?? 0;
    const projectileLifetime = readFiniteNumber(data.lifetime) ?? profile.maxLifetimeSec ?? 0;
    if (projectileSpeed > (profile.projectileSpeed ?? projectileSpeed) * 1.1) {
      return { accepted: false, cooldownSec: 0, manaCost: 0 };
    }
    if (projectileLifetime > (profile.maxLifetimeSec ?? projectileLifetime) * 1.1) {
      return { accepted: false, cooldownSec: 0, manaCost: 0 };
    }
    const projectileResult = options.collisionAuthority.simulateProjectile(origin, direction, projectileSpeed, projectileLifetime);
    if (projectileResult.hit && projectileResult.distance < Math.max(0.5, projectileSpeed * 0.05)) {
      return { accepted: false, cooldownSec: 0, manaCost: 0 };
    }
  }

  if (profile.delivery === 'AoE') {
    const radius = readFiniteNumber(data.radius) ?? profile.maxRadius ?? 0;
    if (profile.maxRadius && radius > profile.maxRadius) {
      return { accepted: false, cooldownSec: 0, manaCost: 0 };
    }
    const targetPosition = sanitizeOptionalVec3(data.targetPosition) ?? origin;
    const aoeReach = (profile.maxRange ?? 0) + PLAYER_EYE_HEIGHT;
    if (distanceSquared(player.position, targetPosition) > aoeReach * aoeReach) {
      return { accepted: false, cooldownSec: 0, manaCost: 0 };
    }
  }

  if (profile.delivery === 'Summon') {
    const summonPosition = sanitizeOptionalVec3(data.targetPosition) ?? player.position;
    const summonReach = (profile.maxRange ?? 0) + PLAYER_COLLISION_RADIUS;
    if (distanceSquared(player.position, summonPosition) > summonReach * summonReach) {
      return { accepted: false, cooldownSec: 0, manaCost: 0 };
    }
    const active = (options.gameSession.activeSummons.get(player.id) ?? []).filter((summon) => summon.expiresAt > now);
    if (profile.maxActiveSummons && active.filter((summon) => summon.abilityId === abilityId).length >= profile.maxActiveSummons) {
      return { accepted: false, cooldownSec: 0, manaCost: 0 };
    }
    active.push({ abilityId, expiresAt: now + Math.round((profile.maxLifetimeSec ?? 30) * 1000) });
    options.gameSession.activeSummons.set(player.id, active);
  }

  const newCooldown = now + Math.round(profile.cooldownSec * 1000);
  const newCooldowns = new Map(cooldowns);
  newCooldowns.set(abilityId, newCooldown);
  options.gameSession.abilityCooldowns.set(player.id, newCooldowns);
  return { accepted: true, cooldownSec: profile.cooldownSec, manaCost: profile.manaCost };
}

/**
 * Build movement intent from shield dash ability
 *
 * The impulse is NOT written here. It used to be a bare `25` with a comment
 * naming a constant that lived on the client as `10`, so the client predicted a
 * 10-impulse dash offline and the server applied a 25-impulse one online — the
 * reconciliation moved the player 2.5× further than predicted on every dash.
 * Both sides now read `getAbilityMovementImpulse`, and
 * `test/server/AbilityRules.test.ts` pins that they agree.
 *
 * The ROLL case is new and is not a tuning change: the movement-intent sink is
 * suppressed on the client during a live session (so the server's answer wins),
 * and there was no server answer for a roll, so the ability simply did not move
 * the player in multiplayer. This is the answer it was waiting for.
 */
export function buildAbilityMovementIntent(player: PlayerState, abilityId: string, data: Record<string, unknown>): { horizontalImpulse: number; direction: Vec3; jump: boolean; crouch: boolean } | undefined {
  const impulse = getAbilityMovementImpulse(abilityId);
  if (impulse <= 0) return undefined;
  const direction = sanitizeDirection(data.direction);
  const planarDirection = normalizePlanarDirection(direction, player.rotation.y);

  switch (abilityId) {
    case 'ability_shield_dash': {
      return {
        horizontalImpulse: impulse,
        direction: planarDirection,
        jump: false,
        crouch: false,
      };
    }
    case 'ability_evasive_roll': {
      // A roll is a BACKWARD dodge, matching the client's negation: rolling
      // away from where the player is looking is the disengage, and a roll in
      // the look direction is a dash with extra steps.
      return {
        horizontalImpulse: impulse,
        direction: { x: -planarDirection.x, y: 0, z: -planarDirection.z },
        jump: false,
        crouch: false,
      };
    }
    default:
      return undefined;
  }
}
