/**
 * Crafting recipes — the ONE table both sides read (E3).
 *
 * The server spends the inputs and grants the output; the client renders
 * availability from the same rows. A recipe list duplicated per side is the
 * two-builders-one-mapping bug: the panel would show a craft the server
 * refuses (or silently pay out a different recipe than the one displayed).
 *
 * Pure data + one pure evaluation. Inventory mutation lives behind the
 * server's ports (`CraftingService`), never here.
 */

import type { GatheringSkillId, ResourceYield } from './gathering-skills';

export interface CraftingRecipe {
  readonly id: string;
  /** Skill that levels from crafting this (`cooking` for food/tonics). */
  readonly skillId: GatheringSkillId;
  /** Skill level required. */
  readonly levelRequired: number;
  /** Materials consumed. */
  readonly inputs: readonly ResourceYield[];
  /** Gold consumed on top of materials (0 = free). */
  readonly goldCost: number;
  /** What the craft produces. */
  readonly output: ResourceYield;
  /** XP granted to `skillId` on success. */
  readonly xpGained: number;
  /** Player-facing effect summary (client tooltip; the effect itself is the output item's stat). */
  readonly effectText: string;
}

const R = (itemId: string, count: number): ResourceYield => ({ itemId, count });

export const CRAFTING_RECIPES: readonly CraftingRecipe[] = [
  {
    id: 'craft_tonic_robust',
    skillId: 'cooking',
    levelRequired: 1,
    inputs: [R('sunroot', 2), R('silver_bass', 1)],
    goldCost: 0,
    output: R('tonic_robust', 1),
    xpGained: 25,
    effectText: 'Restores 80 HP.',
  },
  {
    id: 'craft_draught_arcane',
    skillId: 'cooking',
    levelRequired: 1,
    inputs: [R('moonflower', 2)],
    goldCost: 0,
    output: R('draught_arcane', 1),
    xpGained: 25,
    effectText: 'Restores 60 MP.',
  },
  {
    id: 'craft_stew_bodo',
    skillId: 'cooking',
    levelRequired: 3,
    inputs: [R('gold_carp', 1), R('sunroot', 2)],
    goldCost: 0,
    output: R('stew_bodo', 1),
    xpGained: 60,
    effectText: 'Party feast: +15% max HP for 20 minutes.',
  },
  {
    id: 'craft_elixir_night_hunter',
    skillId: 'cooking',
    levelRequired: 2,
    inputs: [R('cursed_eel', 1), R('moonflower', 1)],
    goldCost: 0,
    output: R('elixir_night_hunter', 1),
    xpGained: 50,
    effectText: 'Night sight and +crit instinct for 15 minutes.',
  },
  {
    id: 'craft_whetstone_starsteel',
    skillId: 'crafting',
    levelRequired: 2,
    inputs: [R('iron_ore', 2), R('starsteel_shard', 1)],
    goldCost: 0,
    output: R('whetstone_starsteel', 1),
    xpGained: 50,
    effectText: '+12% weapon damage for 15 minutes.',
  },
  {
    id: 'craft_polish_prismatic',
    skillId: 'crafting',
    levelRequired: 3,
    inputs: [R('starsteel_shard', 3)],
    goldCost: 50,
    output: R('polish_prismatic', 1),
    xpGained: 75,
    effectText: 'Prismatic shine for a soulstone setting or blade.',
  },
];

export function getCraftingRecipe(id: string): CraftingRecipe | null {
  return CRAFTING_RECIPES.find((recipe) => recipe.id === id) ?? null;
}

export type CraftRejection =
  | 'unknown-recipe'
  | 'level-too-low'
  | 'missing-materials'
  | 'insufficient-gold'
  | 'inventory-full';

export interface CraftEvaluation {
  readonly ok: boolean;
  readonly reason?: CraftRejection;
  /** Materials the player lacks (empty when the level/gold gate refused first). */
  readonly missing: readonly ResourceYield[];
}

/**
 * Pure pre-check: level, materials, gold — in that order, so the refusal
 * reason names the FIRST gate that failed. The caller still performs the
 * spend through ports; this decides nothing about inventory internals.
 */
export function evaluateCraft(
  recipe: CraftingRecipe,
  skillLevel: number,
  counts: ReadonlyMap<string, number>,
  gold: number,
): CraftEvaluation {
  if (skillLevel < recipe.levelRequired) {
    return { ok: false, reason: 'level-too-low', missing: [] };
  }
  const missing: ResourceYield[] = [];
  for (const input of recipe.inputs) {
    const have = counts.get(input.itemId) ?? 0;
    if (have < input.count) missing.push({ itemId: input.itemId, count: input.count - have });
  }
  if (missing.length > 0) {
    return { ok: false, reason: 'missing-materials', missing };
  }
  if (gold < recipe.goldCost) {
    return { ok: false, reason: 'insufficient-gold', missing: [] };
  }
  return { ok: true, missing: [] };
}
