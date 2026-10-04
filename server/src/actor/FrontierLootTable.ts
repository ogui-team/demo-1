/**
 * FrontierLootTable — server-authoritative drops.
 *
 * WHY THIS IS SERVER-SIDE AND NOT A SHARED CONSTANT
 * -------------------------------------------------
 * A drop table is only "shared" in the sense of a number in a file. What makes
 * it authoritative is *who rolls it*: if the client rolls, a modified client
 * rolls better, and the server cannot detect the difference because it never
 * saw the roll. That is the entire argument, and it is why the plan puts loot
 * in Phase 4 rather than treating it as data.
 *
 * Determinism: every roll comes from the injected PRNG, never `Math.random()`.
 * Two clients that both re-derive a drop must agree on it, and the mob's death
 * is already a server event, so the roll must be reproducible from the seed.
 *
 * THIS DELIBERATELY DOES NOT YET INCLUDE THE SMITHY (+1..+12)
 * -----------------------------------------------------------
 * The forge roll is a separate problem: it consumes per-item metadata that the
 * inventory grid does not currently carry over the wire. Rolling it here
 * without that would mean trusting a client-sent metadata bag, which is worse
 * than not having the feature. See the plan's Phase 4 and its open question 4.
 */

import {
  PACK_ARCHETYPES_BY_ID,
  type FrontierLootDrop,
  type PackMobArchetype,
} from './FrontierPackRuntime';
import { type Vec3 } from '../sessionContracts';
import {
  decodeFrontierAffixMask,
  isFrontierAffixableItem,
  rollFrontierAffixMask,
} from '@shared/contracts';

export interface LootEntry {
  itemId: string;
  /** Relative weight. Not normalised — the sum is what matters. */
  weight: number;
  minQuantity: number;
  maxQuantity: number;
}

export interface LootTable {
  id: string;
  entries: LootEntry[];
  /** Chance that a mob drops nothing at all, in [0, 1]. */
  nothingChance: number;
  /** How many rolls this table gets per kill. */
  rollsPerKill: number;
}

/**
 * The three non-elite tables.
 *
 * Numbers are deliberately conservative and unremarkable. Balance is deferred;
 * what matters for the sprint is that the mechanism is server-side, bounded and
 * reproducible. A drop table tuned to be exciting is a drop table that has to be
 * re-tuned twice — once for feel, once for economy — and the economy half is
 * Phase 4's problem.
 */
export const LOOT_TABLES: readonly LootTable[] = [
  {
    id: 'loot_low',
    nothingChance: 0.35,
    rollsPerKill: 1,
    entries: [
      { itemId: 'gold_small', weight: 55, minQuantity: 3, maxQuantity: 12 },
      { itemId: 'health_small', weight: 25, minQuantity: 1, maxQuantity: 2 },
      { itemId: 'ammo_9mm', weight: 20, minQuantity: 4, maxQuantity: 16 },
    ],
  },
  {
    id: 'loot_mid',
    nothingChance: 0.2,
    rollsPerKill: 1,
    entries: [
      { itemId: 'gold_medium', weight: 45, minQuantity: 8, maxQuantity: 30 },
      { itemId: 'health_medium', weight: 25, minQuantity: 1, maxQuantity: 3 },
      { itemId: 'weapon_scimitar', weight: 12, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'ammo_9mm', weight: 18, minQuantity: 10, maxQuantity: 40 },
    ],
  },
  {
    id: 'loot_high',
    nothingChance: 0.12,
    rollsPerKill: 2,
    entries: [
      { itemId: 'gold_large', weight: 40, minQuantity: 25, maxQuantity: 90 },
      { itemId: 'weapon_bow', weight: 15, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'armor_leather', weight: 15, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'health_large', weight: 15, minQuantity: 2, maxQuantity: 4 },
      { itemId: 'ammo_rifle', weight: 15, minQuantity: 20, maxQuantity: 80 },
    ],
  },
  {
    id: 'loot_elite',
    nothingChance: 0,
    rollsPerKill: 3,
    entries: [
      { itemId: 'gold_elite', weight: 30, minQuantity: 100, maxQuantity: 400 },
      { itemId: 'weapon_bow', weight: 14, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'armor_chain', weight: 14, minQuantity: 1, maxQuantity: 1 },
      { itemId: 'potion_focus', weight: 12, minQuantity: 1, maxQuantity: 3 },
      { itemId: 'potion_heal', weight: 12, minQuantity: 1, maxQuantity: 3 },
      { itemId: 'rune_shard', weight: 10, minQuantity: 1, maxQuantity: 2 },
      { itemId: 'health_large', weight: 8, minQuantity: 3, maxQuantity: 6 },
    ],
  },
];

export const LOOT_TABLES_BY_ID: ReadonlyMap<string, LootTable> = new Map(
  LOOT_TABLES.map((table) => [table.id, table]),
);

/**
 * Cooldown before a dropped item may be picked up, in milliseconds.
 *
 * Exists so two players cannot both grab the same corpse. Without it the loser's
 * pick silently fails after they already saw the loot window open, which reads
 * as a bug rather than as the rule it is.
 */
export const PICKUP_COOLDOWN_MS = 2500;

export interface RolledDrop {
  itemId: string;
  quantity: number;
}

/**
 * Roll one kill's drops.
 *
 * `roll` is the injected PRNG, NOT a fresh one: a per-call PRNG would make the
 * result depend on how many times this function had been called, which is
 * exactly the reproducibility the caller is trying to preserve.
 */
export function rollLootTable(tableId: string, roll: () => number): RolledDrop[] {
  const table = LOOT_TABLES_BY_ID.get(tableId);
  if (!table) return [];

  const out: RolledDrop[] = [];
  for (let attempt = 0; attempt < table.rollsPerKill; attempt += 1) {
    if (roll() < table.nothingChance) continue;

    const entry = pickWeighted(table.entries, roll);
    if (!entry) continue;

    const quantity = entry.minQuantity + Math.floor(roll() * (entry.maxQuantity - entry.minQuantity + 1));
    if (quantity <= 0) continue;
    out.push({ itemId: entry.itemId, quantity });
  }
  return out;
}

/**
 * Weighted pick over a table's entries.
 *
 * Returns null for an empty table rather than throwing, because a table with no
 * entries is a content bug, and a thrown error in a loot roll would take the
 * session down rather than dropping an empty corpse.
 */
function pickWeighted(entries: readonly LootEntry[], roll: () => number): LootEntry | null {
  if (entries.length === 0) return null;

  let total = 0;
  for (const entry of entries) total += entry.weight;
  if (total <= 0) return null;

  let ticket = roll() * total;
  for (const entry of entries) {
    ticket -= entry.weight;
    if (ticket <= 0) return entry;
  }
  // Float drift can leave a residual ticket past the last entry; the last entry
  // is then the correct answer, not an error.
  return entries[entries.length - 1];
}

/**
 * Build the loot roller the pack runtime takes as a port.
 *
 * The drop lands at the mob's position, nudged to the ground by its own
 * half-height. A drop at chest height reads as a bug to the player, and the
 * mob's half-extents are the only thing that knows where its feet are — the
 * loot table has no notion of a mob at all.
 *
 * WHAT IS ROLLED HERE, AND WHY IT IS ROLLED HERE
 * ----------------------------------------------
 * Affixes, for an elite's gear, at the moment of the drop. This is the piece that
 * used to be missing on the server, and the consequence was that the whole affix
 * and branding system was singleplayer-only: `FrontierLootService` runs off
 * `DUMMY_ENEMY_KILLED`, which the local `DummyEnemySystem` emits, so in multiplayer —
 * where the server simulates the pack — it never fired and an elite dropped a plain
 * item. Two modes, two very different drops.
 *
 * Rolling here fixes the parity AND the ownership question at once: the roll is
 * decided by the authority that simulates the mob, from the same RNG the rest of
 * the pack uses, and it rides out on the drop. Nobody re-rolls it later.
 *
 * The singleplayer behaviour this mirrors is deliberately partial, and the gap is
 * named rather than quietly papered over: `FrontierLootService.rollEliteDrop` pays a
 * gold BONUS on top of the base award and rolls an independent consumable. Neither
 * exists here. Those are loot-table design decisions, not missing wiring, so they are
 * left alone — see `docs/SCALE_AUDIT_30_POINTS.md` point 16.
 *
 * `enhancementLevel: 0` is not the same as absent, and that is the point:
 * `ServerInventoryWriter` treats a missing level as a stackable plain item and a
 * present one as a distinct instance. An affixed weapon has to be its own inventory
 * entry or it would stack with a plain one and the affixes would belong to whichever
 * copy the player picked up first.
 *
 * No `isCorrupted`: in singleplayer that comes from the anvil
 * (`FrontierAlchemySystem`), never from a drop, and inventing a drop-side corruption
 * roll would be a difficulty change.
 */
export function createLootRoller(
  nextWorldObjectId: () => string,
): (archetype: PackMobArchetype, position: Vec3, roll: () => number) => FrontierLootDrop[] {
  return (archetype, position, roll) => {
    const tableId = archetype.lootTableId;
    if (!LOOT_TABLES_BY_ID.has(tableId)) return [];

    const groundY = position.y - archetype.halfExtents.y;
    const isElite = archetype.eliteModifierId !== null;

    return rollLootTable(tableId, roll).map((drop) => {
      // Rolled per DROP, not per mob: one elite can drop two things, and only the
      // gear one carries affixes. A husk gets none — the same tiering
      // `FrontierLootService.rollDrop` applies when it splits elite from ordinary.
      const affixes = isElite && isFrontierAffixableItem(drop.itemId)
        ? decodeFrontierAffixMask(rollFrontierAffixMask(roll))
        : undefined;

      return {
        itemId: drop.itemId,
        quantity: drop.quantity,
        position: { x: position.x, y: groundY, z: position.z },
        worldObjectId: nextWorldObjectId(),
        ...(affixes === undefined
          ? {}
          : {
              enhancementLevel: 0,
              isCorrupted: false,
              affixes,
              sourceTableId: tableId,
            }),
      };
    });
  };
}

/**
 * The archetype lookup the loot path needs, re-exported so a session wiring
 * both modules does not have to import two places for one concept.
 */
export { PACK_ARCHETYPES_BY_ID };
