/**
 * CraftingService — server-authoritative crafting over injected ports (E3).
 *
 * The recipes live in shared-contracts (`crafting.ts`); this service is the
 * only place they become inventory mutations. Atomicity contract: spend gold
 * and materials FIRST, grant the output LAST, and roll every spend back if a
 * later step refuses — a failed craft never eats materials, and a successful
 * one never pays twice. All ports are synchronous, so between the pre-check
 * (`evaluateCraft`) and the spends no other code can interleave on the tick.
 */

import {
  evaluateCraft,
  getCraftingRecipe,
  type CraftRejection,
  type GatheringSkillId,
  type ResourceYield,
} from '@shared/contracts';

export interface CraftingPorts {
  getSkillLevel: (playerId: string, skillId: GatheringSkillId) => number;
  getItemCount: (playerId: string, itemId: string) => number;
  getGold: (playerId: string) => number;
  spendGold: (playerId: string, amount: number) => boolean;
  creditGold: (playerId: string, amount: number) => boolean;
  removeItem: (playerId: string, itemId: string, count: number) => boolean;
  giveItem: (playerId: string, itemId: string, count: number) => boolean;
  /** Grant skill XP; returns the new level. */
  grantXp: (playerId: string, skillId: GatheringSkillId, xp: number) => number;
}

export interface CraftResult {
  readonly ok: boolean;
  readonly reason?: CraftRejection;
  readonly recipeId: string;
  readonly output?: ResourceYield;
  readonly skillLevel?: number;
  readonly missing?: readonly ResourceYield[];
}

export class CraftingService {
  constructor(private readonly ports: CraftingPorts) {}

  craft(playerId: string, recipeId: string): CraftResult {
    const recipe = getCraftingRecipe(recipeId);
    if (!recipe) return { ok: false, reason: 'unknown-recipe', recipeId };

    const counts = new Map<string, number>();
    for (const input of recipe.inputs) {
      counts.set(input.itemId, this.ports.getItemCount(playerId, input.itemId));
    }
    const evaluation = evaluateCraft(
      recipe,
      this.ports.getSkillLevel(playerId, recipe.skillId),
      counts,
      this.ports.getGold(playerId),
    );
    if (!evaluation.ok) {
      return { ok: false, reason: evaluation.reason, recipeId, missing: evaluation.missing };
    }

    const refundGold = (): void => {
      if (recipe.goldCost > 0) this.ports.creditGold(playerId, recipe.goldCost);
    };

    if (recipe.goldCost > 0 && !this.ports.spendGold(playerId, recipe.goldCost)) {
      return { ok: false, reason: 'insufficient-gold', recipeId };
    }

    const spent: ResourceYield[] = [];
    for (const input of recipe.inputs) {
      if (!this.ports.removeItem(playerId, input.itemId, input.count)) {
        for (const done of spent) this.ports.giveItem(playerId, done.itemId, done.count);
        refundGold();
        return { ok: false, reason: 'missing-materials', recipeId };
      }
      spent.push(input);
    }

    if (!this.ports.giveItem(playerId, recipe.output.itemId, recipe.output.count)) {
      for (const done of spent) this.ports.giveItem(playerId, done.itemId, done.count);
      refundGold();
      return { ok: false, reason: 'inventory-full', recipeId };
    }

    const skillLevel = this.ports.grantXp(playerId, recipe.skillId, recipe.xpGained);
    return { ok: true, recipeId, output: recipe.output, skillLevel };
  }
}
