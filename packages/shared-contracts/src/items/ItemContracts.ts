/**
 * Typed per-instance item payloads — the shared vocabulary for what an item
 * INSTANCE carries beyond its catalog template.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * Before this file, per-instance state had exactly one home: the server's
 * `GridItem.metadata?: Record<string, unknown>`. Every consumer that needed to
 * know "is this a tome, and what is its rank?" had to cast and pray. A loose
 * record is a field that lies: it accepts anything at write time and promises
 * nothing at read time, so a typo'd key is a silent feature deletion.
 *
 * This file defines the typed payloads instead:
 *
 *   - `TomeInstanceState` — a spell tome's progression (skill, rank, xp,
 *     unspent points, purchased upgrades). Tomes are NOT one-time consumables:
 *     they are possession-bound artifacts. Their progression lives ON the item
 *     instance, survives the tome leaving the inventory, and is only *usable*
 *     while the owner holds the tome and meets its requirements (see
 *     `skills/TomeContracts.ts`, `evaluateTomeEligibility`).
 *
 *   - `WeaponAppearanceSeed` — a weapon skin's deterministic seed. The server
 *     rolls it once at drop time; the client renders it. Both sides interpret
 *     the same seed through `resolveWeaponAppearanceRecipe` below, so a
 *     client's skin can never disagree with the server's record of it.
 *
 * `ItemInstance` is the shared instance shape: the server's grid item plus
 * these two typed payloads, next to (not instead of) the legacy `metadata`
 * bag, which stays for existing consumers. New per-instance state goes in a
 * typed payload, never in `metadata`.
 *
 * DETERMINISM
 * -----------
 * Everything here is pure. `mulberry32` is the one PRNG both sides share —
 * it wraps `createSeededRng` in `gameplay/dungeonRun.ts`, the existing
 * implementation, rather than forking a second copy of the same 32-bit
 * algorithm. `resolveWeaponAppearanceRecipe` derives every output number
 * from (templateId, skinSeed, wear, finishTier) only: same input, same
 * recipe, on every machine, forever. No `Math.random`, no engine imports —
 * shared-contracts stays engine-free, so the client can call this in its
 * render path (cached per item instance) and the server can call it at drop
 * time and get the identical answer.
 */

import { createSeededRng } from '../gameplay/dungeonRun';

// ─────────────────────────────────────────────────────────────────────────────
// Tome instance state
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Progression state carried by ONE spell-tome item instance.
 *
 * Lives on the item, not on the player: drop the tome and the state goes with
 * it (unusable, but preserved); pick the same tome back up and rank/xp/upgrades
 * are exactly where they were left. Two copies of the same tome id are two
 * different books with two different histories — which is why this is instance
 * data and not a per-player flag.
 */
export interface TomeInstanceState {
  /** The skill this tome teaches. Must match the tome's `TomeSkillLink`. */
  readonly skillId: string;
  /** Tome rank (1-based). Doubles as the level gate for upgrade nodes. */
  readonly rank: number;
  /** Total XP earned by this tome instance (casts, hits, kills, study). */
  readonly xp: number;
  /** Points granted by rank-ups and not yet spent on upgrades. */
  readonly unspentPoints: number;
  /** Purchased upgrade points by axis ('damage' | 'cooldown' | ...). */
  readonly upgrades: Readonly<Record<string, number>>;
  /** Optional deterministic seed for tome-instance identity/rolls. */
  readonly tomeSeed?: number;
}

/** A fresh, rank-1 tome state — what a newly dropped tome starts with. */
export function createFreshTomeState(skillId: string, tomeSeed?: number): TomeInstanceState {
  return {
    skillId,
    rank: 1,
    xp: 0,
    unspentPoints: 0,
    upgrades: {},
    ...(tomeSeed !== undefined ? { tomeSeed } : {}),
  };
}

/**
 * Coerce untrusted data (wire payload, save file) into a tome state, or `null`.
 *
 * Returns `null` rather than a default for the same reason
 * `sanitizeFrontierAllocation` does: a silently-substituted rank-1 tome would
 * look like a fresh book to the player who lost a rank-40 one. Unknown input
 * stays observable; the caller decides what rejection means.
 *
 * `NaN` is rejected per-field (`Number.isFinite`): a `NaN` rank propagates
 * through every scaling formula without ever tripping a comparison.
 */
export function parseTomeInstanceState(value: unknown): TomeInstanceState | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const skillId = raw.skillId;
  if (typeof skillId !== 'string' || skillId.length === 0) return null;

  const readNonNegative = (key: string, fallback: number): number | null => {
    const field = raw[key];
    if (field === undefined) return fallback;
    if (typeof field !== 'number' || !Number.isFinite(field) || field < 0) return null;
    return field;
  };

  const rank = readNonNegative('rank', 1);
  const xp = readNonNegative('xp', 0);
  const unspentPoints = readNonNegative('unspentPoints', 0);
  if (rank === null || xp === null || unspentPoints === null) return null;

  const upgrades: Record<string, number> = {};
  const rawUpgrades = raw.upgrades;
  if (rawUpgrades !== undefined) {
    if (typeof rawUpgrades !== 'object' || rawUpgrades === null) return null;
    for (const [axis, points] of Object.entries(rawUpgrades as Record<string, unknown>)) {
      if (typeof points !== 'number' || !Number.isFinite(points) || points < 0) return null;
      if (points > 0) upgrades[axis] = Math.floor(points);
    }
  }

  const tomeSeed = raw.tomeSeed;
  return {
    skillId,
    rank: Math.max(1, Math.floor(rank)),
    xp: Math.floor(xp),
    unspentPoints: Math.floor(unspentPoints),
    upgrades,
    ...(typeof tomeSeed === 'number' && Number.isFinite(tomeSeed) ? { tomeSeed: Math.floor(tomeSeed) } : {}),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Weapon appearance seed
// ─────────────────────────────────────────────────────────────────────────────

/** Finish tiers a weapon skin can carry, cheapest to rarest. */
export type WeaponFinishTier = 'standard' | 'etched' | 'gilded' | 'void_prismatic';

/** Every finish tier, in ascending order. */
export const WEAPON_FINISH_TIERS: readonly WeaponFinishTier[] = [
  'standard',
  'etched',
  'gilded',
  'void_prismatic',
];

/**
 * A weapon instance's appearance seed — rolled once by the server at drop
 * time, persisted on the instance, rendered by the client.
 *
 * `wear` is 0 (mint) .. 1 (battle-worn). `skinSeed` is an opaque uint32 the
 * recipe resolver expands into hues/patterns deterministically.
 */
export interface WeaponAppearanceSeed {
  readonly skinSeed: number;
  /** 0..1. Clamped at resolve time; stored raw. */
  readonly wear: number;
  readonly finishTier: WeaponFinishTier;
}

/** Coerce untrusted data into an appearance seed, or `null`. See the tome parser for why null, not a default. */
export function parseWeaponAppearanceSeed(value: unknown): WeaponAppearanceSeed | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as Record<string, unknown>;
  const skinSeed = raw.skinSeed;
  const wear = raw.wear;
  const finishTier = raw.finishTier;
  if (typeof skinSeed !== 'number' || !Number.isFinite(skinSeed)) return null;
  if (typeof wear !== 'number' || !Number.isFinite(wear)) return null;
  if (typeof finishTier !== 'string' || !(WEAPON_FINISH_TIERS as readonly string[]).includes(finishTier)) {
    return null;
  }
  return {
    skinSeed: Math.floor(skinSeed) >>> 0,
    wear,
    finishTier: finishTier as WeaponFinishTier,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Item instance
// ─────────────────────────────────────────────────────────────────────────────

/**
 * One owned item: catalog template (`itemId`) + instance identity + grid
 * placement + the typed per-instance payloads above.
 *
 * This is the shared shape both sides read. The server's `GridItem` is
 * structurally this shape (plus its persistence concerns); tomes and skinned
 * weapons carry their state in `tomeState` / `weaponAppearance`, never in
 * `metadata` — `metadata` remains only for legacy per-instance data that has
 * no typed home yet, and new state must not be added there.
 */
export interface ItemInstance {
  readonly instanceId: string;
  readonly itemId: string;
  readonly quantity: number;
  readonly equipped: boolean;
  readonly gridX: number;
  readonly gridY: number;
  /** Legacy loose bag. Kept for existing consumers; new state belongs in the typed payloads. */
  readonly metadata?: Readonly<Record<string, unknown>>;
  /** Present iff this instance is a spell tome with progression. */
  readonly tomeState?: TomeInstanceState;
  /** Present iff this instance is a weapon with a rolled skin. */
  readonly weaponAppearance?: WeaponAppearanceSeed;
}

// ─────────────────────────────────────────────────────────────────────────────
// Deterministic PRNG + recipe resolution
// ─────────────────────────────────────────────────────────────────────────────

/**
 * mulberry32 — the shared deterministic PRNG.
 *
 * One implementation, deliberately: this wraps `createSeededRng` from
 * `gameplay/dungeonRun.ts` (the same 32-bit algorithm, bit-identical
 * output) instead of forking a second copy that could drift. New code reads
 * the name the algorithm is known by; the implementation stays single.
 */
export const mulberry32: (seed: number) => () => number = createSeededRng;

/**
 * FNV-1a 32-bit hash of a template id — the deterministic salt that makes the
 * same `skinSeed` render differently on different weapon templates, and that
 * gives seed-less (legacy) items a stable default appearance.
 */
export function hashTemplateId(templateId: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < templateId.length; i += 1) {
    hash ^= templateId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Material scalars per finish tier — the one table both renderers read. */
const FINISH_MATERIALS: Readonly<Record<WeaponFinishTier, {
  readonly roughness: number;
  readonly metalness: number;
  readonly emissiveStrength: number;
}>> = {
  standard: { roughness: 0.65, metalness: 0.35, emissiveStrength: 0 },
  etched: { roughness: 0.45, metalness: 0.6, emissiveStrength: 0.05 },
  gilded: { roughness: 0.25, metalness: 0.9, emissiveStrength: 0.1 },
  void_prismatic: { roughness: 0.15, metalness: 0.8, emissiveStrength: 0.8 },
};

/**
 * A weapon skin as pure data — what the client renderer's material setup
 * consumes. No Three.js types here: this package is engine-free, and a
 * recipe that named a material class could not be read by the server that
 * rolled the seed. All channels are plain numbers in fixed ranges.
 */
export interface WeaponAppearanceRecipe {
  readonly templateId: string;
  readonly finishTier: WeaponFinishTier;
  /** Primary skin tint hue, 0..1 around the colour wheel. */
  readonly baseHue: number;
  /** Secondary (edge/trim) tint hue, 0..1. */
  readonly accentHue: number;
  /** Pattern/noise seed for the renderer's procedural detail pass. uint32. */
  readonly patternSeed: number;
  /** Visible scratch count, 0..24. Driven by `wear`. */
  readonly scratchCount: number;
  /** 0..1 grey blend desaturating the tints. Driven by `wear`. */
  readonly dullness: number;
  readonly roughness: number;
  readonly metalness: number;
  /** Emissive glow strength (`void_prismatic` only; 0 otherwise). */
  readonly emissiveStrength: number;
}

/**
 * Resolve a weapon instance's appearance into its render recipe.
 *
 * PURE and TOTAL: same (templateId, seed) → identical recipe on every machine;
 * a missing seed (legacy item) resolves to the deterministic template default
 * rather than throwing, because a skin is cosmetic and a crash over cosmetics
 * would take the frame down with it.
 *
 * The client must CACHE the result per instance (keyed by templateId +
 * skinSeed + wear + finishTier) and call this off the frame tick — it
 * allocates one small object per call, which is fine at equip/loot time and a
 * per-frame garbage source if called uncached. That discipline belongs to the
 * caller; the function itself stays allocation-honest and side-effect free.
 */
export function resolveWeaponAppearanceRecipe(
  templateId: string,
  appearance: WeaponAppearanceSeed | null | undefined,
): WeaponAppearanceRecipe {
  const templateHash = hashTemplateId(templateId);
  const finishTier: WeaponFinishTier = appearance?.finishTier ?? 'standard';
  const wear = appearance ? Math.min(1, Math.max(0, appearance.wear)) : 0;
  const skinSeed = appearance ? appearance.skinSeed >>> 0 : templateHash;

  const rng = mulberry32((templateHash ^ skinSeed) >>> 0);
  const baseHue = rng();
  let accentHue = rng();
  // Keep trim visibly distinct from the body tint — a same-hue accent renders
  // as "no accent" and reads as a flat grey weapon. Hues live on a CIRCLE:
  // 0.95 and 0.05 are neighbours, so the test is circular distance, not the
  // linear gap a naive subtraction reports.
  const linearGap = Math.abs(accentHue - baseHue);
  const circularGap = Math.min(linearGap, 1 - linearGap);
  if (circularGap < 0.12) accentHue = (accentHue + 0.5) % 1;
  const patternSeed = Math.floor(rng() * 4294967296) >>> 0;

  const materials = materialsFor(finishTier);
  return {
    templateId,
    finishTier,
    baseHue,
    accentHue,
    patternSeed,
    scratchCount: Math.floor(wear * 24),
    dullness: wear * 0.6,
    roughness: materials.roughness,
    metalness: materials.metalness,
    emissiveStrength: materials.emissiveStrength,
  };
}

function materialsFor(tier: WeaponFinishTier): { roughness: number; metalness: number; emissiveStrength: number } {
  return FINISH_MATERIALS[tier];
}
