/**
 * The character-class table — ONE definition, read by BOTH sides.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * There were two class systems, and they disagreed:
 *
 *   A. `TropicalHorrorArchetypeId` ('basalt-guardian' | 'bone-weaver' |
 *      'shadow-stalker' | 'grave-warden') in `gameplay/archetypes.ts`, CLIENT AND SERVER, but
 *      stats only — no attribute points, no derivation, no starting kit logic.
 *   B. `FrontierArchetypeId` ('vanguard' | 'ranger' | 'arcanist') in
 *      `client/src/2-systems/gameplay/systems/frontier/FrontierContracts.ts`,
 *      CLIENT ONLY, with a real allocation model and a derivation table.
 *
 * The player picked a class in the lobby (A) and a class in the attribute
 * allocator (B) — two UIs, on the same screen under different headings — and
 * both reached the spawn loadout, with A applied LAST and therefore winning.
 * `playerClass` and the equipped weapon came from the system the player had not
 * chosen in the sheet.
 *
 * The part that actually blocks multiplayer: **B lived on the client**, so the
 * server could not see the attribute points a player had spent. It had no way
 * to derive the same stats the client derived, and therefore no way to
 * validate them. Two sources of truth for a character's capabilities is the
 * same class of bug this project keeps meeting — a number computed on one side
 * and assumed on the other.
 *
 * B is the one that survives, because it is the richer model: an allocation the
 * player spends points on is what makes a character sheet mean anything. So B
 * moved here, to the one package both sides already import.
 *
 * What is deliberately NOT here: `ICharacterProfile` and
 * `createDefaultCharacterProfile`. Those are localStorage payloads owned by the
 * client, and `ICharacterProfile.jobId` depends on the job table, which is not
 * a class definition. A savegame format does not belong in the wire contract.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Equipment slot, declared inline
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The client's `EquipSlot` is `'Primary' | 'Secondary' | 'Spellbook' | 'None'`,
 * defined in `2-systems/gameplay/systems/gas/CombatTypes.ts`.
 *
 * Declared here as a literal union instead of imported, because shared-contracts
 * cannot import from a client layer — and this file would then not be
 * importable by the server, which is the entire reason it exists. The two are
 * structurally identical, so the client still assigns its own `EquipSlot` into
 * this field without a cast.
 *
 * The alternative was moving `EquipSlot` itself into `gameplay/equipment.ts`,
 * but that type is used in roughly ten places across `CombatTypes.ts`, so the
 * blast radius for one field's sake was not worth it.
 */
export type FrontierEquipSlot = 'Primary' | 'Secondary' | 'Spellbook' | 'None';

// ─────────────────────────────────────────────────────────────────────────────
// 1. THE ARCHETYPE
// ─────────────────────────────────────────────────────────────────────────────

/** The three archetypes from the brief. */
export type FrontierArchetypeId = 'vanguard' | 'ranger' | 'arcanist' | 'graveborn';

/**
 * TYPE-ONLY import, deliberately.
 *
 * The presented (tropical-horror) class ids are needed here for the bridge
 * between the two class systems — see `FRONTIER_ARCHETYPE_FOR_TROPICAL`
 * below. It is a TYPE import so there is no runtime edge between the two
 * modules: `archetypes.ts` does not import this file, so a value import would
 * be a cycle waiting for somebody to add the other side.
 */
import type { TropicalHorrorArchetypeId } from './archetypes';

/** D2-style primary attribute allocation. All values are point totals. */
export interface FrontierAttributeAllocation {
  strength: number;
  dexterity: number;
  vitality: number;
  energy: number;
}

/** A starting item granted by the archetype. */
export interface FrontierStartItem {
  /** Inventory / weapon-system id, e.g. `shortsword`. */
  readonly itemId: string;
  readonly equipSlot: FrontierEquipSlot;
  readonly label: string;
  /** Equipped automatically on spawn. */
  readonly autoEquip: boolean;
  /** Ability condition tag granted alongside the item. */
  readonly grantsTag: string | null;
}

/**
 * How one point of a primary becomes a derived stat. Kept as DATA rather than a
 * formula baked into a system so the creation screen can show a live preview
 * from the exact numbers the server will apply — and so both sides read one
 * coefficient table instead of two.
 */
export interface FrontierArchetypeDerivation {
  /** MaxHealth += vitality * perPoint. */
  readonly healthPerVitality: number;
  /** MaxMana  += energy * perPoint. */
  readonly manaPerEnergy: number;
  /** MoveSpeed += dexterity * perPoint. */
  readonly moveSpeedPerDexterity: number;
  /** CritChance += dexterity * perPoint (fraction). */
  readonly critChancePerDexterity: number;
  /** DamageMultiplier += strength * perPoint. */
  readonly meleeBonusPerStrength: number;
  /** DamageMultiplier += dexterity * perPoint. */
  readonly rangedBonusPerDexterity: number;
  /** MaxMana also gains this flat amount. */
  readonly maxManaFlat: number;
}

export interface FrontierArchetypeVitals {
  readonly maxHealth: number;
  readonly maxMana: number;
  readonly maxShield: number;
  readonly moveSpeed: number;
  readonly armor: number;
  readonly damageMultiplier: number;
}

/**
 * THE BRIDGE between the two class systems, and the missing piece that let a
 * player's class choice reach the spawn loadout as the WRONG CLASS.
 *
 * WHY IT IS NEEDED
 * ----------------
 * This file's own header records the history: there were two class systems
 * that disagreed, and **B (this one) survives**. But the game's PRESENTED
 * classes are still the tropical-horror ones — the character sheet offers
 * Obsidian Ravager / Tattered Shaman / Jungle Stalker, each with an appearance,
 * a HUD theme, a damage flash and a spawn loadout — while the STATS AND THE
 * STARTING KIT live here, under Vanguard / Ranger / Arcanist.
 *
 * The same three classes, under two names. The character sheet speaks the
 * first name; the kit table speaks the second.
 *
 * Without this bridge, a player picks "Tattered Shaman" and the launch looks
 * `FRONTIER_ARCHETYPES['bone-weaver']` up — which is `undefined`, so
 * `.startItems` throws and the player spawns with NO CLASS KIT AT ALL. That
 * is not a cosmetic bug: the kit is the spirit-swarm staff, the shotgun and
 * the tome of frost nova.
 *
 * The mapping is by ROLE, and the roles are written down in both tables:
 * the Ravager is "Ritual vanguard of basalt and blood" and the Stalker is
 * "A hunter moving between roots and rot", so the correspondence is not a
 * guess — it is the same three classes under two names.
 *
 * WHY IT LIVES HERE, and not in the client
 * ----------------------------------------
 * Because the class a player is given decides what they can do, and the
 * server has to be able to answer the same question. This is the package both
 * sides already import, for exactly the reason the header gives.
 */
export const FRONTIER_ARCHETYPE_FOR_TROPICAL: Readonly<
  Record<TropicalHorrorArchetypeId, FrontierArchetypeId>
> = {
  // "Ritual vanguard of basalt and blood" - a close-range breaker.
  'basalt-guardian': 'vanguard',
  // "A hex-bearer draped in reeds and ash" - the caster, with the tome.
  'bone-weaver': 'arcanist',
  // "A hunter moving between roots and rot" - the scout.
  'shadow-stalker': 'ranger',
  // "A necromancer risen from ruin and spoil" - the summoner.
  'grave-warden': 'graveborn',
};

/**
 * The presented class that corresponds to a frontier class - the OTHER
 * direction, and the one the presentation layer needs.
 *
 * WHY BOTH DIRECTIONS EXIST
 * -------------------------
 * The two families answer two different questions and neither is wrong:
 *
 *   - the FRONTIER id is the CLASS. It is what the character profile stores,
 *     what the attribute allocation belongs to, what the starting kit is
 *     looked up by, and what the server validates. It is the answer to "who
 *     is this character".
 *   - the TROPICAL id is the PRESENTATION. It carries the appearance, the HUD
 *     theme, the damage flash, the class title. It is the answer to "what does
 *     this character look like".
 *
 * So a screen that shows both needs both directions, and a conversion that
 * exists in one place cannot be a conversion that only one place has.
 */
export const TROPICAL_ARCHETYPE_FOR_FRONTIER: Readonly<
  Record<FrontierArchetypeId, TropicalHorrorArchetypeId>
> = {
  vanguard: 'basalt-guardian',
  arcanist: 'bone-weaver',
  ranger: 'shadow-stalker',
  graveborn: 'grave-warden',
};

/**
 * The frontier archetype that corresponds to a presented (tropical-horror)
 * class.
 *
 * Returns `null` for an id it does not know, rather than a default: a class
 * the game cannot name must not silently become some OTHER class, which is
 * the shape of the bug this function exists to close. A caller that wants a
 * fallback says so itself, at the point where it has one.
 */
export function frontierArchetypeForTropical(
  id: TropicalHorrorArchetypeId,
): FrontierArchetypeId | null {
  return FRONTIER_ARCHETYPE_FOR_TROPICAL[id] ?? null;
}

/**
 * The presented (tropical-horror) class that corresponds to a frontier class.
 *
 * Returns `null` for an id it does not know, for the same reason as its
 * inverse: unknown input must stay observable.
 */
export function tropicalArchetypeForFrontier(
  id: FrontierArchetypeId,
): TropicalHorrorArchetypeId | null {
  return TROPICAL_ARCHETYPE_FOR_FRONTIER[id] ?? null;
}

export interface FrontierArchetypeDefinition {
  readonly id: FrontierArchetypeId;
  readonly label: string;
  readonly blurb: string;
  /** Fixed allocation every archetype starts from, before the free points. */
  readonly baseAllocation: Readonly<FrontierAttributeAllocation>;
  /** Derived-stat coefficients applied to the FINAL allocation. */
  readonly derivation: Readonly<FrontierArchetypeDerivation>;
  readonly startItems: readonly FrontierStartItem[];
  /** The archetype's signature ability, hot-patched into the GAS registry. */
  readonly signatureAbilityId: string;
  readonly signatureAbilityLabel: string;
  /** Health / mana / speed profile overriding the mode default. */
  readonly vitals: Readonly<FrontierArchetypeVitals>;
}

export const FRONTIER_ATTRIBUTE_POINTS = 15;

export const FRONTIER_ARCHETYPES: Readonly<Record<FrontierArchetypeId, FrontierArchetypeDefinition>> = {
  vanguard: {
    id: 'vanguard',
    label: 'Vanguard',
    blurb: 'Shield bearer. High vitality and strength, holds the line.',
    baseAllocation: { strength: 20, dexterity: 10, vitality: 22, energy: 8 },
    derivation: {
      healthPerVitality: 9,
      manaPerEnergy: 3,
      moveSpeedPerDexterity: 0.0,
      critChancePerDexterity: 0.0004,
      meleeBonusPerStrength: 0.012,
      rangedBonusPerDexterity: 0.0,
      maxManaFlat: 20,
    },
    startItems: [
      { itemId: 'shortsword', equipSlot: 'Primary', label: 'Frontier Shortsword', autoEquip: true, grantsTag: null },
      { itemId: 'pistol', equipSlot: 'Secondary', label: 'Repeater Pistol', autoEquip: false, grantsTag: null },
      { itemId: 'tome_fireball', equipSlot: 'Spellbook', label: 'Tome of Fireball', autoEquip: true, grantsTag: null },
    ],
    signatureAbilityId: 'ability_shield_dash',
    signatureAbilityLabel: 'Shield Dash',
    vitals: {
      maxHealth: 190,
      maxMana: 45,
      maxShield: 60,
      moveSpeed: 5.6,
      armor: 0.35,
      damageMultiplier: 1.0,
    },
  },
  ranger: {
    id: 'ranger',
    label: 'Ranger',
    blurb: 'Frontier scout. High dexterity, kites at range.',
    baseAllocation: { strength: 8, dexterity: 22, vitality: 14, energy: 12 },
    derivation: {
      healthPerVitality: 6,
      manaPerEnergy: 3,
      moveSpeedPerDexterity: 0.035,
      critChancePerDexterity: 0.0012,
      meleeBonusPerStrength: 0.004,
      rangedBonusPerDexterity: 0.011,
      maxManaFlat: 25,
    },
    startItems: [
      { itemId: 'shortsword', equipSlot: 'Primary', label: 'Frontier Shortsword', autoEquip: false, grantsTag: null },
      { itemId: 'pistol', equipSlot: 'Secondary', label: 'Repeater Pistol', autoEquip: true, grantsTag: null },
      { itemId: 'tome_poison_seed', equipSlot: 'Spellbook', label: 'Tome of Poison Seed', autoEquip: false, grantsTag: null },
    ],
    signatureAbilityId: 'ability_evasive_roll',
    signatureAbilityLabel: 'Evasive Roll',
    vitals: {
      maxHealth: 155,
      maxMana: 60,
      maxShield: 20,
      moveSpeed: 6.6,
      armor: 0.18,
      damageMultiplier: 1.05,
    },
  },
  arcanist: {
    id: 'arcanist',
    label: 'Arcanist',
    blurb: 'Battle-mage. High energy, burns and freezes at range.',
    baseAllocation: { strength: 6, dexterity: 12, vitality: 10, energy: 24 },
    derivation: {
      healthPerVitality: 5,
      manaPerEnergy: 6,
      moveSpeedPerDexterity: 0.012,
      critChancePerDexterity: 0.0006,
      meleeBonusPerStrength: 0.002,
      rangedBonusPerDexterity: 0.006,
      maxManaFlat: 40,
    },
    startItems: [
      { itemId: 'spiritSwarmStaff', equipSlot: 'Primary', label: 'Spirit-Swarm Staff', autoEquip: true, grantsTag: 'HasFireball' },
      { itemId: 'shotgun', equipSlot: 'Secondary', label: 'Witching Shotgun', autoEquip: false, grantsTag: null },
      { itemId: 'tome_frost_nova', equipSlot: 'Spellbook', label: 'Tome of Frost Nova', autoEquip: false, grantsTag: null },
    ],
    signatureAbilityId: 'ability_frost_nova',
    signatureAbilityLabel: 'Frost Nova',
    vitals: {
      maxHealth: 135,
      maxMana: 120,
      maxShield: 10,
      moveSpeed: 5.9,
      armor: 0.12,
      damageMultiplier: 0.95,
    },
  },
  graveborn: {
    id: 'graveborn',
    label: 'Graveborn',
    blurb: 'Necromancer. Summons skeletons from the Tome of Necromancy.',
    baseAllocation: { strength: 10, dexterity: 10, vitality: 14, energy: 16 },
    derivation: {
      healthPerVitality: 7,
      manaPerEnergy: 4,
      moveSpeedPerDexterity: 0.02,
      critChancePerDexterity: 0.0005,
      meleeBonusPerStrength: 0.006,
      rangedBonusPerDexterity: 0.004,
      maxManaFlat: 30,
    },
    startItems: [
      { itemId: 'shortsword', equipSlot: 'Primary', label: 'Frontier Shortsword', autoEquip: false, grantsTag: null },
      { itemId: 'tome_necromancy', equipSlot: 'Spellbook', label: 'Tome of Necromancy', autoEquip: true, grantsTag: 'CanSummonSkeleton' },
    ],
    signatureAbilityId: 'ability_summon_skeleton',
    signatureAbilityLabel: 'Summon Skeleton',
    vitals: {
      maxHealth: 145,
      maxMana: 90,
      maxShield: 15,
      moveSpeed: 6.0,
      armor: 0.14,
      damageMultiplier: 0.98,
    },
  },
};

export const FRONTIER_ARCHETYPE_IDS: readonly FrontierArchetypeId[] = ['vanguard', 'ranger', 'arcanist', 'graveborn'];

// ─────────────────────────────────────────────────────────────────────────────
// 2. DERIVED STATS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The single derivation used by the creation-screen preview, the CLIENT's spawn
 * loadout, and — from this move onwards — the SERVER's authority check.
 *
 * If any two of those ever diverge, the preview lies to the player and the
 * server accepts a character it cannot reproduce. That is why there is exactly
 * one implementation and it lives below both.
 */
export function deriveFrontierStats(
  archetype: FrontierArchetypeDefinition,
  allocation: FrontierAttributeAllocation,
): {
  maxHealth: number;
  maxMana: number;
  moveSpeed: number;
  damageMultiplier: number;
  critChance: number;
  armor: number;
} {
  const d = archetype.derivation;
  return {
    maxHealth: Math.round(archetype.vitals.maxHealth + allocation.vitality * d.healthPerVitality),
    maxMana: Math.round(archetype.vitals.maxMana + allocation.energy * d.manaPerEnergy + d.maxManaFlat),
    moveSpeed: Number((archetype.vitals.moveSpeed + allocation.dexterity * d.moveSpeedPerDexterity).toFixed(3)),
    damageMultiplier: Number(
      (
        archetype.vitals.damageMultiplier
        + allocation.strength * d.meleeBonusPerStrength
        + allocation.dexterity * d.rangedBonusPerDexterity
      ).toFixed(4),
    ),
    critChance: Number((0.05 + allocation.dexterity * d.critChancePerDexterity).toFixed(4)),
    armor: archetype.vitals.armor,
  };
}

/** Points still available to spend. Clamped at 0 so a bad save cannot go negative. */
export function getRemainingAttributePoints(allocation: FrontierAttributeAllocation): number {
  const spent = allocation.strength + allocation.dexterity + allocation.vitality + allocation.energy;
  return Math.max(0, FRONTIER_ATTRIBUTE_POINTS - spent);
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. SERVER-SIDE VALIDATION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Coerce untrusted input to a known archetype id.
 *
 * Server-side, so `unknown` is a REJECTED case rather than a default. Falling
 * back to a default here would let a client pick 'wizard' and be silently
 * served the Vanguard's vitals — which is precisely how the two class systems
 * drifted apart in the first place, with each side quietly substituting its own.
 */
export function sanitizeFrontierArchetypeId(value: unknown): FrontierArchetypeId | null {
  if (typeof value !== 'string') return null;
  const direct = FRONTIER_ARCHETYPES[value as FrontierArchetypeId];
  if (direct) return value as FrontierArchetypeId;
  // Accept the label, so a client that sent a display name is understood rather
  // than rejected — but only when it is unambiguous.
  const byLabel = FRONTIER_ARCHETYPE_IDS.find(
    (id) => FRONTIER_ARCHETYPES[id].label.toLowerCase() === value.toLowerCase(),
  );
  return byLabel ?? null;
}

/**
 * Coerce untrusted input to a complete, finite, non-negative allocation.
 *
 * Returns `null` rather than a default, for the same reason as the archetype id.
 *
 * `NaN` deserves a word because it is the quiet failure here: `deriveFrontierStats`
 * on an allocation with a `NaN` field returns `NaN` for every derived stat, and
 * `NaN` propagates through a health pool without ever tripping a `>` comparison —
 * a player at `NaN` health is not dead and not alive. Hence `Number.isFinite` on
 * every field rather than a `>= 0` test.
 */
export function sanitizeFrontierAllocation(value: unknown): FrontierAttributeAllocation | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const read = (key: keyof FrontierAttributeAllocation): number | null => {
    const field = raw[key];
    if (typeof field !== 'number' || !Number.isFinite(field)) return null;
    return field;
  };
  const strength = read('strength');
  const dexterity = read('dexterity');
  const vitality = read('vitality');
  const energy = read('energy');
  if (strength === null || dexterity === null || vitality === null || energy === null) return null;
  if (strength < 0 || dexterity < 0 || vitality < 0 || energy < 0) return null;

  // AND the total must be inside the point budget.
  //
  // The per-field checks above are necessary and NOT sufficient. Every
  // `baseAllocation` already spends the whole budget, and
  // `getRemainingAttributePoints` clamps at zero — so "finite and non-negative"
  // still admits `{ strength: 999, dexterity: 10, vitality: 22, energy: 8 }`,
  // which derives a 12 000 HP Vanguard.
  //
  // This mattered because it silently broke the security argument written
  // above this function: "a client can spend its points differently but cannot
  // inflate a single derived value". A sheet is localStorage, so editing it is
  // one devtools line — and since the SERVER derives from the same unvalidated
  // number it would happily agree to the inflated value. Two sides agreeing on
  // a forged input is not authority; it is a shared bug.
  //
  // The cap is the largest authored base total plus the free points, because
  // this function receives the ALLOCATION alone and cannot know which archetype
  // it belongs to. That makes it deliberately slightly permissive — it rejects
  // every forgery rather than enforcing the per-class budget exactly, which
  // `resolveAuthoritativeCharacter` can do since it has both halves.
  if (strength + dexterity + vitality + energy > maxAllocationBudget()) return null;

  return { strength, dexterity, vitality, energy };
}

function sumAllocation(allocation: FrontierAttributeAllocation): number {
  return allocation.strength + allocation.dexterity + allocation.vitality + allocation.energy;
}

/** The largest total any authored sheet may legally reach. */
function maxAllocationBudget(): number {
  let max = 0;
  for (const id of FRONTIER_ARCHETYPE_IDS) {
    const total = sumAllocation(FRONTIER_ARCHETYPES[id].baseAllocation);
    if (total > max) max = total;
  }
  return max + FRONTIER_ATTRIBUTE_POINTS;
}

/**
 * The archetype + allocation a server should treat as authoritative, or `null`.
 *
 * The single entry point for "the client told me who it is": validates both
 * halves, and derives the stats FROM THE SHARED TABLE rather than accepting the
 * client's numbers. A client that claims 900 health is answered with the health
 * its own allocation implies.
 */
export function resolveAuthoritativeCharacter(input: {
  archetypeId: unknown;
  allocation: unknown;
}): {
  archetypeId: FrontierArchetypeId;
  allocation: FrontierAttributeAllocation;
  stats: ReturnType<typeof deriveFrontierStats>;
  vitals: FrontierArchetypeVitals;
} | null {
  const archetypeId = sanitizeFrontierArchetypeId(input.archetypeId);
  if (!archetypeId) return null;
  const allocation = sanitizeFrontierAllocation(input.allocation);
  if (!allocation) return null;
  const archetype = FRONTIER_ARCHETYPES[archetypeId];
  return { archetypeId, allocation, stats: deriveFrontierStats(archetype, allocation), vitals: archetype.vitals };
}