import { type Vec3 } from '../sessionContracts';

export type MovementStatusId = 'status_rooted' | 'status_chilled' | 'status_electrocuted' | 'status_slowed' | 'status_campfire_warmth' | 'status_torch_warmth';

export interface PlayerMovementStatus {
  statusId: MovementStatusId;
  expiresAt: number;
  sourceAbilityId?: string;
}

export interface PlayerStatusMovementModifier {
  speedMultiplier?: number;
  blockMovement?: boolean;
  impulseOverride?: Vec3;
}

export interface PlayerDebugStatusOverride {
  rooted: boolean;
  chilled: boolean;
  electrocuted: boolean;
  speedMultiplier: number;
  impulseMagnitude: number;
}

export interface AbilityStatusApplicationProfile {
  kind: 'aoe_sphere' | 'aoe_ring' | 'hitscan';
  statusId: MovementStatusId;
  radius?: number;
  innerRadius?: number;
  range?: number;
}

export type AbilityDelivery = 'Hitscan' | 'Projectile' | 'AoE' | 'Summon' | 'Self';

/**
 * Condition tags an ability demands before the server will honour the cast.
 *
 * WHY THIS TABLE EXISTS ON THE SERVER AT ALL
 * ------------------------------------------
 * The client enforces these through GAS (`AbilitySystem.hasAllTags`), and it
 * enforces them correctly. That is exactly the problem: the client enforcing a
 * rule the server does not know about is not authorisation, it is a suggestion.
 * A client that dropped the check, or replayed the `use_ability` message
 * directly, could cast anything in this table — and the server validated only
 * mana, cooldown, distance and delivery geometry, so the cast succeeded.
 *
 * `ability_fireball` is the concrete case: it is granted solely by the Arcanist
 * staff (`grantsTag: 'HasFireball'` on `spiritSwarmStaff`). Before this table the
 * server accepted the cast from a Vanguard.
 *
 * The values are duplicated from the client's ability definitions rather than
 * imported, for the reason `FrontierSmithRoll`'s plus bands are duplicated: the
 * server must not resolve a security-relevant table through a module the client
 * can ship a different version of. A drift test pins the two tables.
 *
 * `null` means "any player may cast this" and is explicit rather than absent, so
 * a forgotten entry reads as a decision instead of an oversight.
 */
export const ABILITY_REQUIRED_TAGS: Readonly<Record<string, readonly string[] | null>> = {
  ability_fireball: ['HasFireball'],
};

export interface AbilityValidationProfile {
  delivery: AbilityDelivery;
  cooldownSec: number;
  manaCost: number;
  maxRange?: number;
  maxRadius?: number;
  projectileSpeed?: number;
  maxLifetimeSec?: number;
  maxActiveSummons?: number;
  /**
   * The ability's base damage, for a delivery whose hit the SERVER resolves.
   *
   * Present for the projectile abilities, whose hit is decided here
   * (`resolveAbilityProjectileTarget`) and whose damage used to be the literal
   * `25` in `GameplayCommands` — one number for every projectile ability, equal
   * to the fireball's client literal by coincidence rather than by design. A
   * grenade launcher (85) and an ice lance (55) dealt the same 25 as each other.
   *
   * DELIBERATELY DUPLICATED from the client's `DataRegistry`, exactly as
   * `cooldownSec` and `manaCost` are: the server must not resolve a
   * damage figure through a module the client can ship a different version of.
   * `test/server/AbilityRules.test.ts` pins the two tables so the duplication
   * cannot drift unnoticed.
   */
  damage?: number;
}

export const ABILITY_VALIDATION_PROFILES: Readonly<Record<string, AbilityValidationProfile>> = {
  ability_shoot_pistol: { delivery: 'Hitscan', cooldownSec: 0.4, manaCost: 0, maxRange: 90 },
  ability_shoot_shotgun: { delivery: 'Hitscan', cooldownSec: 1.05, manaCost: 0, maxRange: 34 },
  ability_assault_rifle: { delivery: 'Hitscan', cooldownSec: 0.12, manaCost: 0, maxRange: 140 },
  ability_sniper_shot: { delivery: 'Hitscan', cooldownSec: 2.5, manaCost: 15, maxRange: 180 },
  ability_lightning_chain: { delivery: 'Hitscan', cooldownSec: 3.5, manaCost: 35, maxRange: 26 },
  ability_launch_grenade: { delivery: 'Projectile', cooldownSec: 1.33, manaCost: 20, maxRange: 60, projectileSpeed: 18, maxLifetimeSec: 3, damage: 85 },
  ability_fireball:       { delivery: 'Projectile', cooldownSec: 1.8, manaCost: 0,  maxRange: 90, projectileSpeed: 30, maxLifetimeSec: 3, damage: 56 },
  ability_flare_shot: { delivery: 'Projectile', cooldownSec: 1.0, manaCost: 10, maxRange: 80, projectileSpeed: 24, maxLifetimeSec: 3.5, damage: 40 },
  ability_ice_lance: { delivery: 'Projectile', cooldownSec: 2.2, manaCost: 18, maxRange: 70, projectileSpeed: 28, maxLifetimeSec: 2.5, damage: 55 },
  ability_arcane_burst: { delivery: 'AoE', cooldownSec: 5, manaCost: 30, maxRange: 14, maxRadius: 8 },
  ability_poison_nova: { delivery: 'AoE', cooldownSec: 7, manaCost: 40, maxRange: 10, maxRadius: 10 },
  ability_shield_dash: { delivery: 'AoE', cooldownSec: 6, manaCost: 25, maxRange: 12, maxRadius: 5 },
  ability_holy_smite: { delivery: 'AoE', cooldownSec: 6, manaCost: 28, maxRange: 18, maxRadius: 6 },
  ability_incineration_cone: { delivery: 'AoE', cooldownSec: 4.2, manaCost: 22, maxRange: 16, maxRadius: 7 },
  ability_arc_ring: { delivery: 'AoE', cooldownSec: 5.4, manaCost: 24, maxRange: 16, maxRadius: 8 },
  ability_summon_skeleton: { delivery: 'Summon', cooldownSec: 8, manaCost: 30, maxRange: 6, maxActiveSummons: 3, maxLifetimeSec: 30 },
  ability_summon_fire_imp: { delivery: 'Summon', cooldownSec: 12, manaCost: 45, maxRange: 8, maxActiveSummons: 2, maxLifetimeSec: 45 },
  ability_summon_ice_golem: { delivery: 'Summon', cooldownSec: 20, manaCost: 60, maxRange: 8, maxActiveSummons: 1, maxLifetimeSec: 60 },
  ability_summon_shadow_wraith: { delivery: 'Summon', cooldownSec: 18, manaCost: 50, maxRange: 10, maxActiveSummons: 2, maxLifetimeSec: 45 },
  ability_summon_guardian_drone: { delivery: 'Summon', cooldownSec: 14, manaCost: 40, maxRange: 10, maxActiveSummons: 2, maxLifetimeSec: 40 },

  // ── New skill-evolution layer (client SKILL_DEFINITIONS) ──
  // Server mirrors base numbers so it can validate mana/cooldown/range
  // independently of the client. Damage and scaling come from the resolved
  // build on the client; the server trusts the resolved delivery type only.
  fireball:        { delivery: 'Projectile', cooldownSec: 1.2, manaCost: 25, maxRange: 40, projectileSpeed: 22, maxLifetimeSec: 3, damage: 60 },
  storm:           { delivery: 'AoE', cooldownSec: 8, manaCost: 40, maxRange: 60, maxRadius: 12 },
  'shadow-clone':  { delivery: 'Summon', cooldownSec: 20, manaCost: 60, maxRange: 15, maxActiveSummons: 3, maxLifetimeSec: 30 },
  'poison-seed':   { delivery: 'AoE', cooldownSec: 6, manaCost: 30, maxRange: 30, maxRadius: 5 },
  'laser-bolt':    { delivery: 'Hitscan', cooldownSec: 1.5, manaCost: 35, maxRange: 500 },
  'root-grasp':    { delivery: 'AoE', cooldownSec: 12, manaCost: 45, maxRange: 40, maxRadius: 30 },
  snowstorm:       { delivery: 'AoE', cooldownSec: 10, manaCost: 50, maxRange: 50, maxRadius: 60 },
  'spirit-walk':   { delivery: 'Self', cooldownSec: 15, manaCost: 40, maxRange: 0 },
  'curse-of-one':  { delivery: 'Self', cooldownSec: 60, manaCost: 80, maxRange: 25 },
};

export const MOVEMENT_STATUS_DURATIONS_MS: Readonly<Record<MovementStatusId, number>> = {
  status_rooted: 2000,
  status_chilled: 3000,
  status_electrocuted: 800,
  // Matches the client's `hit_zone_limb_slow` template (4 s, MoveSpeed ×0.75).
  // The two sides keep their own copy of the number because they live in
  // different processes; `HitZoneSlow.test.ts` pins them together.
  status_slowed: 4000,
  // Campfire warmth is refreshed every tick by the session aura while in
  // radius; this duration is only the fallback for direct application.
  status_campfire_warmth: 2000,
  // Torch warmth (E2): same aura-refresh contract as the campfire.
  status_torch_warmth: 2000,
};

export const ABILITY_STATUS_APPLICATIONS: Readonly<Partial<Record<string, AbilityStatusApplicationProfile>>> = {
  ability_arcane_burst: { kind: 'aoe_sphere', statusId: 'status_rooted', radius: 6 },
  ability_arc_ring: { kind: 'aoe_ring', statusId: 'status_electrocuted', innerRadius: 3, radius: 9 },
  ability_lightning_chain: { kind: 'hitscan', statusId: 'status_electrocuted', range: 18 },
};