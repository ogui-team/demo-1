/**
 * WeaponStatCalculator — the single place where a weapon's EFFECTIVE stats are
 * derived.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Before this, every combat number was read straight off the shared
 * `WeaponDefinition` table at the moment of use:
 *
 *     fireHitscan   -> amount: definition.damage
 *     executeShot   -> fireCooldown = 1 / definition.fireRate
 *     spawnProjectile-> projectile.damage = definition.damage
 *
 * A definition is per WEAPON TYPE and is shared by every copy in the world, so
 * there was nowhere for a per-ITEM modifier to live. A +12 rifle and a +0
 * rifle were literally the same object to the combat layer. `FrontierAlchemy`
 * could compute `getPlusStats()` and nothing ever read the result.
 *
 * This module is the fix, and it is deliberately a PURE function writing into a
 * caller-owned block. Nothing here allocates during a call, and the frame tick
 * never calls it at all: the block is recomputed only when the item changes
 * (grant, equip, smith success), never per frame. That is what keeps
 * `fire()` allocation-free while still being able to read `stats.damage`.
 *
 * THE CURVES
 * ----------
 * Damage:  multiplicative per level, 1.06^12 = 2.012, i.e. +101% base. Matches
 *          the Silkroad expectation the brief asked for.
 * Fire rate: DEGRESSIVE and capped, 1 + level * 0.016, i.e. +19.2% at +12.
 *          Deliberately NOT 1.06^12. A +101% rate would quadruple the shots per
 *          second on top of the damage and the weapon becomes strictly
 *          dominant; 2.012 * 1.192 = 2.40 DPS growth is already a lot. The two
 *          multipliers must never be the same curve.
 * Skill bonus: additive percentage on top, so the purchased 'Marksman Drill'
 *          (+18%) and 'Frontier Wrath' (+30%) skills finally reach the damage
 *          they advertise. They were computed and dropped on the floor before.
 */

import type { WeaponDefinition } from './WeaponContracts';

export const MAX_ENHANCEMENT_LEVEL = 12;
export const ENHANCEMENT_DAMAGE_MULTIPLIER_PER_LEVEL = 1.06;
export const ENHANCEMENT_FIRE_RATE_PER_LEVEL = 0.016;
export const DEFAULT_WEAPON_DURABILITY = 100;

/** Lowest fire rate the combat layer will accept, in shots per second. */
const MIN_FIRE_RATE = 0.05;

/**
 * The per-item inputs. Kept separate from the definition so the same
 * calculator serves a +0 spawn pistol and a +12 crowned longsword.
 */
export interface WeaponStatModifier {
  /** 0..MAX_ENHANCEMENT_LEVEL. */
  enhancementLevel: number;
  isCorrupted: boolean;
  /** Additive fraction from affixes, e.g. 0.06 for one 'of the Lion'. */
  affixDamageBonus: number;
  /** Additive fraction from learned skills, e.g. 0.18. */
  skillDamageBonus: number;
  /** Additive fraction from AGI, e.g. 0.15 = 15% faster reload. */
  agiReloadSpeedBonus: number;
  /** Additive fraction from TEC, e.g. 0.20 = +20% magazine. Also used for recoil. */
  tecMagazineBonus: number;
}

export const IDENTITY_WEAPON_STAT_MODIFIER: Readonly<WeaponStatModifier> = {
  enhancementLevel: 0,
  isCorrupted: false,
  affixDamageBonus: 0,
  skillDamageBonus: 0,
  agiReloadSpeedBonus: 0,
  tecMagazineBonus: 0,
};

/**
 * The resolved numbers the combat layer reads. Mutable on purpose: it is owned
 * by one `WeaponInventoryState` and rewritten IN PLACE on a stat change, so
 * recomputation never allocates and `fire()` never builds anything.
 */
export interface EffectiveWeaponStats {
  damage: number;
  fireRate: number;
  magazineSize: number;
  reserveAmmoCap: number;
  reloadTime: number;
  range: number;
  spread: number;
  pellets: number;
  ammoPerShot: number;
  splashRadius: number;
  splashDamage: number;
  /** Reduced permanently by corruption, through the alchemy durability port. */
  maxDurability: number;
  /** The raw plus-level damage multiplier, for UI readouts. */
  damageMultiplier: number;
}

/** Allocates a block for a state to own. Called once per weapon instance. */
export function createEffectiveWeaponStats(): EffectiveWeaponStats {
  return {
    damage: 0,
    fireRate: 0,
    magazineSize: -1,
    reserveAmmoCap: -1,
    reloadTime: 0,
    range: 0,
    spread: 0,
    pellets: 1,
    ammoPerShot: 1,
    splashRadius: 0,
    splashDamage: 0,
    maxDurability: DEFAULT_WEAPON_DURABILITY,
    damageMultiplier: 1,
  };
}

/** The plus-level damage multiplier alone, as a plain number. */
export function getEnhancementDamageMultiplier(enhancementLevel: number): number {
  const clamped = Math.max(0, Math.min(MAX_ENHANCEMENT_LEVEL, Math.floor(enhancementLevel)));
  if (clamped === 0) return 1;
  return Math.pow(ENHANCEMENT_DAMAGE_MULTIPLIER_PER_LEVEL, clamped);
}

/**
 * Damage multiplier for a weapon whose durability has run out.
 *
 * Deliberately a flat, deterministic factor: no randomness, no per-shot wear,
 * no degradation curve. The rule is "broken is half as good and loses its plus
 * stats" and nothing else, so a player can predict exactly what a broken weapon
 * does. If a wear curve is ever added, it belongs behind this constant rather
 * than scattered through the formula.
 */
export const BROKEN_WEAPON_DAMAGE_FACTOR = 0.5;

/**
 * Fills `out` with the effective stats for one weapon instance.
 *
 * `out` is caller-owned and mutated in place. Passing a REUSED block is what
 * makes the smith path allocation-free: upgrading a weapon rewrites its own
 * block rather than producing a second one.
 *
 * @param currentDurability the WORN durability, or undefined for a caller that
 *   does not track it (a definition-level preview, a HUD readout). `undefined`
 *   means INTACT — otherwise every stat readout in the game would render a
 *   pristine weapon as broken.
 */
export function computeEffectiveWeaponStats(
  definition: WeaponDefinition,
  modifier: WeaponStatModifier,
  out: EffectiveWeaponStats,
  baseDurability?: number,
  currentDurability?: number,
): EffectiveWeaponStats {
  // BROKEN.
  //
  // `currentDurability` was the one input this function never saw, and the
  // consequence was that a weapon ground down to zero by the alchemy port fought
  // EXACTLY as well as a pristine one. The rule is the simplest defensible one:
  // at zero durability the item's own plus stats go inert and its base damage
  // halves.
  const isBroken = currentDurability !== undefined && currentDurability <= 0;

  // The plus ladder is inert on a broken weapon, and `level = 0` is what makes
  // it so: the damage multiplier falls to 1 AND the fire-rate bonus disappears,
  // both from this one clamp, so the two cannot drift apart.
  const level = isBroken
    ? 0
    : Math.max(0, Math.min(MAX_ENHANCEMENT_LEVEL, Math.floor(modifier.enhancementLevel)));
  const damageMultiplier = getEnhancementDamageMultiplier(level);

  // Affixes are the ITEM's plus stats and go inert along with it.
  // `skillDamageBonus` is the PLAYER's and survives: a broken rifle is still a
  // rifle in a trained pair of hands, and letting the skill bonus vanish would
  // punish the player for the weapon's condition rather than reward them for
  // the repair. That split is a decision, not a derivation — it is written down
  // here so the next reader can see it was chosen and change it deliberately.
  //
  // Affixes and skills are both additive FRACTIONS on the base, then the plus
  // multiplier is applied. Order matters only in that the multiplier must not
  // compound itself: 1.06^12 * (1 + 0.06) is the intended read, never
  // (1.06 * 1.06 ... * 1.06) applied to an already-affixed base.
  const additiveBonus = 1 + (isBroken ? 0 : modifier.affixDamageBonus) + modifier.skillDamageBonus;

  out.damageMultiplier = damageMultiplier;
  out.damage = definition.damage * damageMultiplier * additiveBonus
    * (isBroken ? BROKEN_WEAPON_DAMAGE_FACTOR : 1);
  out.fireRate = Math.max(
    MIN_FIRE_RATE,
    definition.fireRate * (1 + level * ENHANCEMENT_FIRE_RATE_PER_LEVEL),
  );
  out.magazineSize = definition.magazineSize ?? -1;
  // -1 is this codebase's sentinel for "unlimited" (see resetPlayerState and
  // beginReload). It must survive the write verbatim or infinite-ammo weapons
  // would clamp to a finite mag.
  // TEC vergrößert das Magazin: -1 (unbegrenzt) bleibt unverändert.
  if (modifier.tecMagazineBonus > 0 && out.magazineSize > -1) {
    // Runden auf volle Munition, um keine halben Patronen zu erzeugen.
    out.magazineSize = Math.ceil(out.magazineSize * (1 + modifier.tecMagazineBonus));
  }
  out.reloadTime = definition.reloadTime ?? 0;
  // AGI macht das Nachladen schneller: schneller = kleinerer Wert.
  // Eine additive Fraktion von 0.15 bedeutet 15 % weniger Reload-Time.
  if (modifier.agiReloadSpeedBonus > 0) {
    out.reloadTime *= 1 - modifier.agiReloadSpeedBonus;
  }
  out.range = definition.range ?? 0;
  out.spread = definition.spread ?? 0;
  out.pellets = Math.max(1, definition.pellets ?? 1);
  out.ammoPerShot = Math.max(1, definition.ammoPerShot ?? 1);
  out.splashRadius = definition.projectile?.splashRadius ?? 0;
  out.splashDamage = definition.projectile?.splashDamage ?? out.damage;

  // Durability is the WORN base, already halved by every past corruption
  // through the alchemy port. The corruption flag therefore does not apply a
  // second factor here — doing so would halve twice per corruption.
  out.maxDurability = Math.max(1, baseDurability ?? definition.maxDurability ?? DEFAULT_WEAPON_DURABILITY);

  return out;
}

/** Human-readable plus tag, e.g. `+7` or `` for an unplussed item. */
export function formatEnhancementLevel(level: number): string {
  const clamped = Math.floor(level);
  return clamped > 0 ? `+${clamped}` : '';
}
