/**
 * CharacterStats — the derived-sheet maths and the stamina runtime.
 *
 * WHY THIS MODULE
 * ---------------
 * The character stats screen (`CharacterStatsPanel`, C key) needs numbers that
 * do not exist anywhere yet: attack rating, a stamina pool. Both are DERIVED
 * from data the engine already has (Dexterity/Vitality, the weapon table), the
 * way D2 derives them. Every formula lives here ONCE — the panel, the sprint
 * gate and the tests import the same functions, and no second reader may
 * re-derive "how much stamina do I have" with worse constants.
 *
 * AUTHORITY SCOPE
 * ---------------
 * Everything here is client-local. The server tracks the primaries (point
 * totals) and validates spends (`POST /auth/characters/:id/attributes`);
 * stamina and attack rating are presentation-layer derivations with no wire
 * presence. The sprint gate stays honest for authority by the SAME property
 * the rest of prediction uses: it decides the FLAG the intent carries
 * (`input.sprint`), and intent is what prediction AND the server command both
 * read — so a gated sprint is one decision, not a physics divergence.
 */

import type { ICharacterProfile } from '../frontier/FrontierContracts';

// ─────────────────────────────────────────────────────────────────────────────
// Attack rating
// ─────────────────────────────────────────────────────────────────────────────

/** The weapon-agnostic base of the accuracy roll, while no weapon carries its own. */
export const ATTACK_RATING_BASE = 50;

/** Attack rating gained per point of Dexterity (D2's five-per-dex, scaled to this engine). */
export const ATTACK_RATING_PER_DEXTERITY = 5;

/**
 * Probe a weapon for its authored accuracy, or null when it has none.
 *
 * The weapon table does not carry `accuracy` yet, which is exactly why the
 * read is a probe rather than a typed field — the type system is right that
 * today's definitions promise no such number. THIS is the one place cast past
 * that guarantee: when the table grows the field, it starts feeding the
 * formula through here with no call-site change, and a caller cannot invent
 * its own noisier probe.
 */
export function readWeaponAccuracy(weapon: unknown): number | null {
  if (typeof weapon !== 'object' || weapon === null) return null;
  const accuracy = (weapon as { accuracy?: unknown }).accuracy;
  return typeof accuracy === 'number' && Number.isFinite(accuracy) && accuracy > 0 ? accuracy : null;
}

/**
 * Attack Rating — the chance-weighted accuracy number the sheet shows.
 *
 * `weaponAccuracy` is the weapon's OWN accuracy when the table one day carries
 * it (via `readWeaponAccuracy`) and null today; the null branch is the
 * weapon-agnostic base. The branch is here rather than an `undefined` shortcut
 * so the seam and the formula read one line apart.
 */
export function deriveAttackRating(dexterity: number, weaponAccuracy?: number | null): number {
  const dexterityPart = Number.isFinite(dexterity) && dexterity > 0 ? dexterity : 0;
  const weaponPart = Number.isFinite(weaponAccuracy) && (weaponAccuracy as number) > 0
    ? weaponAccuracy as number
    : ATTACK_RATING_BASE;
  return Math.round(weaponPart + ATTACK_RATING_PER_DEXTERITY * dexterityPart);
}

/** Melee/ranged hit chance as a 0..1 fraction, for the sheet's hover line. D2's hidden roll. */
export function attackRatingToHitChance(attackRating: number): number {
  if (!Number.isFinite(attackRating) || attackRating <= 0) return 0;
  // Curve choice: 2·AR/(2·AR+95) — monotone, saturating, never 1. A 100 AR
  // newcomer hits ~68% of the time, a 500 AR veteran ~91%, and the 0.95 cap
  // is reached only far out (AR ≈ 1800), so on-sheet numbers keep moving the
  // percentage instead of pinning it at the ceiling.
  const clamped = Math.max(0, attackRating);
  return Math.min(0.95, (2 * clamped) / (2 * clamped + 95));
}

// ─────────────────────────────────────────────────────────────────────────────
// Stamina
// ─────────────────────────────────────────────────────────────────────────────

/** Vitality→stamina conversion for the sheet's max-stamina line. */
export const STAMINA_PER_VITALITY = 4;

/** The pool a zero-vitality entity still breathes on, so the bar is never a flat 0. */
export const STAMINA_BASE = 20;

/** Drained per second of SPRINTING while actually moving forward. */
export const SPRINT_STAMINA_DRAIN_PER_SEC = 6;

/** Restored per second when not sprinting. ~1.5× the drain: recovery is quick, sprinting finite. */
export const SPRINT_STAMINA_REGEN_PER_SEC = 10;

/**
 * The pool must climb back past this before sprint unblocks.
 *
 * Without a floor, a pool hovering at exactly 0 flaps open/shut every other
 * frame — the same clamp-oscillation the adaptive-quality loop died of. The
 * floor is small (fits inside ~half a second of regen) so emptying the pool
 * still reads as "I can't sprint" rather than "I must stop and count".
 */
export const SPRINT_STAMINA_RESUME_FLOOR = 4;

/** Derived maximum for a vitality value. Infinity/NaN of any provenance degrades to the base. */
export function deriveMaxStamina(vitality: number): number {
  const v = Number.isFinite(vitality) && vitality > 0 ? vitality : 0;
  return Math.round(STAMINA_BASE + STAMINA_PER_VITALITY * v);
}

/**
 * The contract PlayController consults. Deliberately an interface, not the
 * class: the controller must not import a concrete runtime to make its sprint
 * honest, and a test can hand it a gate that never drains.
 */
export interface SprintStaminaGate {
  /** One tick per movement build. `intent.sprint` is the RAW held key, pre-gate. */
  update(dt: number, intent: { sprint: boolean; moving: boolean }): void;
  /** True when the pool is empty and has not recovered to the resume floor yet. */
  isSprintBlocked(): boolean;
  /** Live pool, for the sheet and the HUD bar. */
  readonly current: number;
  readonly max: number;
  /** Re-derive the cap when the sheet changes (spend, respawn, rebind). */
  setVitality(vitality: number): void;
}

/**
 * The stamina pool for ONE local player.
 *
 * DECISION MODEL — drain while the intent asks for sprint AND the body is
 * actually moving; regen otherwise. A key held while walking into a wall must
 * NOT cost time the player is not using, and standing still regenerates (D2's
 * behavior; the alternative made the pool a countdown to a permanent walk).
 *
 * TICKING OWNER — PlayController calls `update` once per frame from its
 * movement build, with the raw pre-gate intent. It is NOT ticked from inside
 * `getMovementInput()`, which other systems call more often than once a frame
 * (and tests call out of phase); per-frame bookkeeping belongs to the per-frame
 * function.
 */
export class StaminaRuntime implements SprintStaminaGate {
  private cap: number;
  private pool: number;
  private blocked = false;

  constructor(vitality: number) {
    this.cap = deriveMaxStamina(vitality);
    this.pool = this.cap;
  }

  get current(): number {
    return this.pool;
  }

  get max(): number {
    return this.cap;
  }

  setVitality(vitality: number): void {
    const next = deriveMaxStamina(vitality);
    // Scale, not clamp-to-full: a character spending vitality mid-session
    // should not have their current pool teleport from 8 to 36. The ratio is
    // computed against the OLD cap — after the reassignment below it would be
    // a ratio against the wrong denominator (the resize test failed on
    // exactly this ordering once).
    const ratio = this.cap > 0 ? this.pool / this.cap : 0;
    this.cap = next;
    this.pool = Math.max(0, Math.min(next, Math.round(next * ratio)));
    if (this.blocked && this.pool >= SPRINT_STAMINA_RESUME_FLOOR) this.blocked = false;
  }

  update(dt: number, intent: { sprint: boolean; moving: boolean }): void {
    if (!Number.isFinite(dt) || dt <= 0) return;
    const sprinting = intent.sprint === true && intent.moving === true && !this.blocked;
    if (sprinting) {
      this.pool -= SPRINT_STAMINA_DRAIN_PER_SEC * dt;
      if (this.pool <= 0) {
        this.pool = 0;
        this.blocked = true;
      }
    } else {
      this.pool = Math.min(this.cap, this.pool + SPRINT_STAMINA_REGEN_PER_SEC * dt);
      if (this.blocked && this.pool >= SPRINT_STAMINA_RESUME_FLOOR) this.blocked = false;
    }
  }

  isSprintBlocked(): boolean {
    return this.blocked;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Sheet row assembly
// ─────────────────────────────────────────────────────────────────────────────

/** The sheet's derivation source: the profile's owned row plus the GAS pool. */
export interface CharacterStatsContext {
  readonly profile: ICharacterProfile | null;
  /** Live GAS snapshot values, or null before gameplay phase. */
  readonly attributes: {
    Dexterity: number;
    Vitality: number;
    Strength: number;
    Energy: number;
    DamageMultiplier: number;
    AttackSpeed: number;
    CritChance: number;
    CritDamage: number;
    Armor: number;
    Resistance: number;
    FireResistance: number;
    LightningResistance: number;
    IceResistance: number;
    PoisonResistance: number;
  } | null;
}

/**
 * The four primaries AS THE SHEET DISPLAYS THEM: the profile's allocation when
 * it has one, else the GAS container's (which a spawned entity carries either
 * way through `applyFrontierPrimaryAttributes`). "Profile OR container" is the
 * honest fallback order: a player who never opened creation still HAS a row,
 * and a player whose in-game spend landed on the server may have the server
 * row as the fresher truth — the panel passes its server entry through here.
 */
export function resolvePrimaryAttributes(context: CharacterStatsContext): {
  strength: number;
  dexterity: number;
  vitality: number;
  energy: number;
} {
  const allocation = context.profile?.allocation ?? null;
  const attrs = context.attributes;
  return {
    strength: allocation?.strength ?? attrs?.Strength ?? 0,
    dexterity: allocation?.dexterity ?? attrs?.Dexterity ?? 0,
    vitality: allocation?.vitality ?? attrs?.Vitality ?? 0,
    energy: allocation?.energy ?? attrs?.Energy ?? 0,
  };
}

/** Weapon line for the sheet: the authored damage scaled by the GAS multiplier. */
export function weaponDamageLine(
  weapon: { readonly damage: number; readonly label?: string } | null,
  damageMultiplier: number,
): { label: string; damage: number } | null {
  if (!weapon || !Number.isFinite(weapon.damage) || weapon.damage <= 0) return null;
  const multiplier = Number.isFinite(damageMultiplier) && damageMultiplier > 0 ? damageMultiplier : 1;
  return {
    label: weapon.label ?? 'Unarmed',
    damage: Number((weapon.damage * multiplier).toFixed(1)),
  };
}
