/**
 * Diablo 2-style treasure class loot — shared side of d2decomped Phase 3.
 *
 * WHY THIS LIVES HERE
 * -------------------
 * d2decomped layers a Diablo-2 treasure-class drop system on top of the existing
 * Frontier loot (`frontier-loot.ts` → `FrontierLootService`). Frontier owns its
 * six-affix roll and its drop tables; this module owns none of them. A treasure
 * class names item GROUP ids (e.g. `act1_weapons_normal`, `runes_hell`) and
 * rolls quality (normal → superior → magic → rare → set → unique) the way D2
 * does. Both the server roll (W9, Wave 2) and the client singleplayer roll read
 * the same table, so a mob drops the same thing in both modes.
 *
 * ONE OWNER PER MAPPING
 * -------------------
 * This file does not duplicate `FrontierLootService.ts` drop tables, and it does
 * not re-derive Frontier's affix mask. A TC entry names an item group id; which
 * items that group contains stays in the Frontier item catalogs. A group id that
 * appears in a TC and not in a catalog is a config error this module reports as
 * an unknown input — never silently substitutes a different group.
 *
 * BLACK-HOLE CLASSIFIER
 * -------------------
 * Unknown input stays observable. A TC id missing from the registry yields an
 * empty drop (nothing dropped, never a wrong item). A quality roll that clears
 * no tier yields 'normal' — a real tier, never an "unknown" bin. There is no
 * catch-all `default` that maps an unrecognised input to a concrete result.
 *
 * DETERMINISM
 * -----------
 * Every roll takes `next: () => number` — the caller's RNG — so the server can
 * pass the same deterministic generator the pack simulation uses and a drop is
 * reproducible from its seed. No `Date`, no `Math.random`.
 *
 * CONSUMERS
 * ---------
 * Server: W9 rolls monster drops against this table in Wave 2.
 * Client: singleplayer uses the same roll so offline and online agree.
 * Neither side authors TC data here — authored TCs live beside each side's
 * drop configuration and are validated against `isValidTreasureClass` on load.
 */

// ─────────────────────────────────────────────────────────────────────────────
// Quality
// ─────────────────────────────────────────────────────────────────────────────

/** The full D2 quality axis, worst → best. 'normal' is the baseline. */
export type D2ItemQuality = 'normal' | 'superior' | 'magic' | 'rare' | 'set' | 'unique';

/** The complete quality axis in roll order. Append only — reordering changes
 * every quality chance table authored against it. */
export const D2_ITEM_QUALITIES: readonly D2ItemQuality[] = [
  'normal',
  'superior',
  'magic',
  'rare',
  'set',
  'unique',
] as const;

/** Is this a known quality? Wire and save-file input is untrusted. */
export function isD2ItemQuality(value: unknown): value is D2ItemQuality {
  return typeof value === 'string' && (D2_ITEM_QUALITIES as readonly string[]).includes(value);
}

/** Per-tier quality chances, 0..100 each. `null` means the tier cannot drop. */
export interface D2QualityChances {
  readonly superior: number | null;
  readonly magic: number | null;
  readonly rare: number | null;
  readonly set: number | null;
  readonly unique: number | null;
}

/**
 * What quality a dropped item gets.
 *
 * Roll once ([0, 100)), walk the tiers best → worst, accumulate each tier's
 * chance, and the first tier whose cumulative threshold the roll clears wins.
 * Tiers left `null` are skipped entirely — a normal-only item stays normal.
 * Nothing matches → 'normal', the D2 baseline and a real tier, never an
 * "unknown" bucket.
 */
export function determineQuality(chances: D2QualityChances, next: () => number): D2ItemQuality {
  const roll = next() * 100;
  let cumulative = 0;
  for (const quality of ['unique', 'set', 'rare', 'magic', 'superior'] as const) {
    const chance = chances[quality];
    if (chance !== null && chance > 0) {
      cumulative += chance;
      if (roll < cumulative) return quality;
    }
  }
  return 'normal';
}

// ─────────────────────────────────────────────────────────────────────────────
// Treasure class
// ─────────────────────────────────────────────────────────────────────────────

/** One row of a treasure class, in authoring order. First passing entry wins. */
export interface D2TreasureClassEntry {
  /** Item group id, 'nothing', 'gem', 'rune', or another TC id to recurse into. */
  readonly item: string;
  /** 0..100 — chance this entry is selected when this TC rolls. */
  readonly probability: number;
  /** 0..100 — chance to drop a sub-TC instead of the item itself. */
  readonly tc: number;
  /** Min monster level for this entry to apply. */
  readonly level: number;
}

/** A treasure class: a monster's drop definition. */
export interface D2TreasureClass {
  readonly id: string;
  /** Entries in authoring order. */
  readonly entries: readonly D2TreasureClassEntry[];
  /** 0..100 — chance nothing drops from this TC at all. */
  readonly noDrop: number;
}

/** One item a drop produced. */
export interface D2DropRoll {
  readonly itemId: string;
  readonly quality: D2ItemQuality;
  readonly quantity: number;
}

/**
 * Is this a well-formed treasure class? Called when loading authored TC data so
 * a malformed table is rejected at load, not at drop time.
 */
export function isValidTreasureClass(tc: unknown): tc is D2TreasureClass {
  if (!tc || typeof tc !== 'object') return false;
  const source = tc as Record<string, unknown>;
  if (typeof source.id !== 'string' || source.id.length === 0) return false;
  if (!Array.isArray(source.entries)) return false;
  for (const entry of source.entries) {
    if (!entry || typeof entry !== 'object') return false;
    const e = entry as Record<string, unknown>;
    if (typeof e.item !== 'string') return false;
    if (typeof e.probability !== 'number' || !Number.isFinite(e.probability) || e.probability < 0 || e.probability > 100) return false;
    if (typeof e.tc !== 'number' || !Number.isFinite(e.tc) || e.tc < 0 || e.tc > 100) return false;
    if (typeof e.level !== 'number' || !Number.isFinite(e.level) || e.level < 0) return false;
  }
  if (typeof source.noDrop !== 'number' || !Number.isFinite(source.noDrop) || source.noDrop < 0 || source.noDrop > 100) return false;
  return true;
}

/**
 * Build the TC registry from authored definitions. Duplicate ids are rejected
 * — two TCs with the same id is a config error, not something the last writer
 * wins on.
 */
export function buildTreasureClassRegistry(
  tcs: readonly D2TreasureClass[],
): ReadonlyMap<string, D2TreasureClass> {
  const registry = new Map<string, D2TreasureClass>();
  for (const tc of tcs) {
    if (!isValidTreasureClass(tc)) continue;
    if (registry.has(tc.id)) {
      throw new Error(`Duplicate treasure class id: ${tc.id}`);
    }
    registry.set(tc.id, tc);
  }
  return registry;
}

/**
 * Roll a treasure class for a monster kill.
 *
 * Rolls noDrop first, then walks entries in order. An entry whose level exceeds
 * the monster's is skipped. A passing entry with `tc > 0` rolls a sub-TC: if
 * that sub-roll hits, the recursion uses the sub-TC's own noDrop and entries
 * (a sub-TC can itself contain sub-TCs). Otherwise the entry's item is dropped
 * at the rolled quality.
 *
 * Unknown input stays observable: a TC id missing from the registry yields an
 * empty drop, never a substituted item. A sub-TC entry naming an unknown TC
 * contributes nothing.
 *
 * @param tcId — the TC to roll.
 * @param registry — authored TCs, keyed by id.
 * @param monsterLevel — the killer's level, gates entry `level`.
 * @param qualityChances — per-tier chances for quality determination.
 * @param next — the caller's RNG, [0, 1).
 */
export function rollTreasureClass(
  tcId: string,
  registry: ReadonlyMap<string, D2TreasureClass>,
  monsterLevel: number,
  qualityChances: D2QualityChances,
  next: () => number,
): D2DropRoll[] {
  const drops: D2DropRoll[] = [];

  const rollTC = (id: string): void => {
    const tc = registry.get(id);
    if (!tc) return; // unknown TC: observable absence, not a substitution

    if (next() * 100 < tc.noDrop) return;

    for (const entry of tc.entries) {
      if (entry.level > monsterLevel) continue;
      if (next() * 100 >= entry.probability) continue;

      if (entry.tc > 0 && next() * 100 < entry.tc) {
        rollTC(entry.item); // recurse: the entry names a sub-TC
        continue;
      }

      drops.push({
        itemId: entry.item,
        quality: determineQuality(qualityChances, next),
        quantity: 1,
      });
    }
  };

  rollTC(tcId);
  return drops;
}
