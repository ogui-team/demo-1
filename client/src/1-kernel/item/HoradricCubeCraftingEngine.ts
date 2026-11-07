// File: client/src/1-kernel/item/HoradricCubeCraftingEngine.ts
// Phase 3 & 4 — Horadric Cube Transmutation Engine.
//
// D2-Style Horadric Cube transmutation: Gem Upgrades, Rune Upgrades, Item
// Rerolling, Socket Addition. Deterministic outcomes based on WorldSeed /
// item input tiers. Integrates with ItemInventoryGrid (consume inputs, place
// outputs) and LootTableManager (item reroll source).
//
// Pure data; no DOM, no UI. Deterministic: same inputs + seed → same output.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { WorldSeed, type WorldSeedKind, SeededRNG } from '@engine/0-foundation/public-api';
import type { ItemInventoryGrid } from '../inventory/ItemInventoryGrid';
import type { GridItem } from '../inventory/ItemInventoryGrid';

export type CubeRecipeType = 'gem_upgrade' | 'rune_upgrade' | 'item_reroll' | 'socket_add' | 'item_upgrade';

export interface CubeRecipe {
  readonly id: string;
  readonly name: string;
  readonly type: CubeRecipeType;
  /** Required input item ids (exact match). Optional when using requiredTiers. */
  readonly requiredItemIds?: ReadonlyArray<string>;
  /** Required input item tiers (any of these tiers acceptable per slot). */
  readonly requiredTiers?: ReadonlyArray<ReadonlyArray<string>>;
  /** Required number of input items. */
  readonly requiredCount: number;
  /** Output item id / descriptor. */
  readonly outputItemId: string;
  /** Output quantity. */
  readonly outputQuantity: number;
  /** Deterministic success chance 0..1 (1 = always). */
  readonly successChance: number;
  /** Consumes inputs on failure. */
  readonly consumeOnFailure: boolean;
  /** Minimum character level. */
  readonly minLevel: number;
}

export interface CubeTransmutationResult {
  readonly ok: boolean;
  readonly recipeId: string;
  readonly outputItemId: string | null;
  readonly outputQuantity: number;
  readonly consumedInputs: ReadonlyArray<string>;
  readonly reason?: string;
  readonly seedUsed: number;
}

export interface HoradricCubeOptions {
  readonly seedKind?: WorldSeedKind;
  readonly indexOffset?: number;
}

export class HoradricCubeCraftingEngine {
  private readonly seedKind: WorldSeedKind;
  private readonly indexOffset: number;
  private readonly recipes = new Map<string, CubeRecipe>();
  private readonly recipesByType = new Map<CubeRecipeType, CubeRecipe[]>();
  private counter = 0;

  constructor(options: HoradricCubeOptions = {}) {
    this.seedKind = options.seedKind ?? 'cube';
    this.indexOffset = options.indexOffset ?? 0;
    if (!WorldSeed.hasSeed()) {
      throw new Error('HoradricCubeCraftingEngine: WorldSeed must be set before transmuting.');
    }
    this.registerDefaultRecipes();
  }

  registerRecipe(recipe: CubeRecipe): void {
    this.recipes.set(recipe.id, recipe);
    let list = this.recipesByType.get(recipe.type);
    if (!list) {
      list = [];
      this.recipesByType.set(recipe.type, list);
    }
    const idx = list.findIndex((r) => r.id === recipe.id);
    if (idx >= 0) list[idx] = recipe;
    else list.push(recipe);
  }

  getRecipe(id: string): CubeRecipe | null {
    return this.recipes.get(id) ?? null;
  }

  getRecipesByType(type: CubeRecipeType): ReadonlyArray<CubeRecipe> {
    return this.recipesByType.get(type) ?? [];
  }

  get allRecipes(): ReadonlyArray<CubeRecipe> {
    return [...this.recipes.values()];
  }

  findMatchingRecipe(
    inputs: ReadonlyArray<GridItem>,
    characterLevel = 1,
  ): { readonly recipe: CubeRecipe; readonly matchedInputs: GridItem[] } | null {
    if (inputs.length === 0) return null;

    for (const recipe of this.recipes.values()) {
      if (characterLevel < recipe.minLevel) continue;
      if (inputs.length < recipe.requiredCount) continue;

      const match = this.tryMatchInputs(recipe, inputs);
      if (match) {
        return { recipe, matchedInputs: match.map((i) => ({ ...i })) };
      }
    }
    return null;
  }

  transmute(
    inputs: ReadonlyArray<GridItem>,
    characterLevel = 1,
  ): CubeTransmutationResult {
    const match = this.findMatchingRecipe(inputs, characterLevel);
    if (!match) {
      return {
        ok: false,
        recipeId: '',
        outputItemId: null,
        outputQuantity: 0,
        consumedInputs: [],
        reason: 'no_matching_recipe',
        seedUsed: WorldSeed.getSeed() ?? 0,
      };
    }

    const { recipe, matchedInputs } = match;
    const rng = WorldSeed.createRNG(this.seedKind, this.indexOffset + this.counter);
    this.counter += 1;
    const seedUsed = rng.next();

    const success = rng.nextFloat() < recipe.successChance;

    if (!success) {
      const consumed = recipe.consumeOnFailure ? matchedInputs.map((i) => i.id) : [];
      return {
        ok: false,
        recipeId: recipe.id,
        outputItemId: null,
        outputQuantity: 0,
        consumedInputs: consumed,
        reason: 'transmutation_failed',
        seedUsed,
      };
    }

    return {
      ok: true,
      recipeId: recipe.id,
      outputItemId: recipe.outputItemId,
      outputQuantity: recipe.outputQuantity,
      consumedInputs: matchedInputs.map((i) => i.id),
      reason: undefined,
      seedUsed,
    };
  }

  rerollItem(
    item: GridItem,
    source: 'normal' | 'magic' | 'rare' | 'unique' | 'chest',
    lootTable: { generateLoot: (options: { source: string; level: number; rolls?: number; forceDrop?: boolean }) => readonly { source: string; level: number; kind: string }[] },
    characterLevel: number,
  ): { readonly ok: boolean; readonly drops: ReadonlyArray<{ source: string; level: number; kind: string }>; readonly seedUsed: number; readonly reason?: string } {
    const rng = WorldSeed.createRNG(this.seedKind, this.indexOffset + this.counter);
    this.counter += 1;
    const seedUsed = rng.next();

    const drops = lootTable.generateLoot({ source, level: characterLevel, rolls: 1, forceDrop: true });

    return {
      ok: drops.length > 0,
      drops,
      seedUsed,
      reason: drops.length === 0 ? 'no_loot_generated' : undefined,
    };
  }

  get recipeCount(): number {
    return this.recipes.size;
  }

  get transmutationCount(): number {
    return this.counter;
  }

  resetCounter(): void {
    this.counter = 0;
  }

  private tryMatchInputs(
    recipe: CubeRecipe,
    inputs: ReadonlyArray<GridItem>,
  ): GridItem[] | null {
    const inputIds = inputs.map((i) => i.id);
    const required = [...(recipe.requiredItemIds ?? [])];

    if (required.length === recipe.requiredCount && required.length === inputs.length) {
      const requiredCopy = [...required];
      for (const id of inputIds) {
        const idx = requiredCopy.indexOf(id);
        if (idx < 0) break;
        requiredCopy.splice(idx, 1);
      }
      if (requiredCopy.length === 0) return inputs.map((i) => ({ ...i }));
    }

    if (recipe.requiredTiers && recipe.requiredTiers.length === recipe.requiredCount) {
      const tierSlots = [...recipe.requiredTiers];
      const used = new Array(inputs.length).fill(false);
      const matched: GridItem[] = [];

      for (let s = 0; s < tierSlots.length; s += 1) {
        const allowed = tierSlots[s];
        let found = -1;
        for (let i = 0; i < inputs.length; i += 1) {
          if (used[i]) continue;
          const itemTier = this.inferTierFromItemId(inputs[i].id);
          if (itemTier && allowed.includes(itemTier)) {
            found = i;
            break;
          }
        }
        if (found < 0) return null;
        used[found] = true;
        matched.push({ ...inputs[found] });
      }
      return matched;
    }

    return null;
  }

  private inferTierFromItemId(itemId: string): string | null {
    const tiers = ['Rusty', 'Iron', 'Steel', 'Obsidian', 'Bloodglass'];
    const lower = itemId.toLowerCase();
    for (const t of tiers) {
      if (lower.includes(t.toLowerCase())) return t;
    }
    return null;
  }

  private registerDefaultRecipes(): void {
    this.registerRecipe({
      id: 'gem_upgrade_fire',
      name: 'Upgrade Fire Gem',
      type: 'gem_upgrade',
      requiredItemIds: ['gem_fire_chipped', 'gem_fire_chipped', 'gem_fire_chipped'],
      requiredCount: 3,
      outputItemId: 'gem_fire_flawed',
      outputQuantity: 1,
      successChance: 1,
      consumeOnFailure: true,
      minLevel: 1,
    });
    this.registerRecipe({
      id: 'gem_upgrade_cold',
      name: 'Upgrade Cold Gem',
      type: 'gem_upgrade',
      requiredItemIds: ['gem_cold_chipped', 'gem_cold_chipped', 'gem_cold_chipped'],
      requiredCount: 3,
      outputItemId: 'gem_cold_flawed',
      outputQuantity: 1,
      successChance: 1,
      consumeOnFailure: true,
      minLevel: 1,
    });
    this.registerRecipe({
      id: 'rune_upgrade_el',
      name: 'Upgrade El Rune',
      type: 'rune_upgrade',
      requiredItemIds: ['rune_el', 'rune_el'],
      requiredCount: 2,
      outputItemId: 'rune_eld',
      outputQuantity: 1,
      successChance: 1,
      consumeOnFailure: true,
      minLevel: 1,
    });
    this.registerRecipe({
      id: 'item_reroll_magic',
      name: 'Reroll Magic Item',
      type: 'item_reroll',
      requiredItemIds: [],
      requiredTiers: [['Magic']],
      requiredCount: 1,
      outputItemId: 'rerolled_magic_item',
      outputQuantity: 1,
      successChance: 0.9,
      consumeOnFailure: false,
      minLevel: 5,
    });
    this.registerRecipe({
      id: 'socket_add_white',
      name: 'Add Socket to White Item',
      type: 'socket_add',
      requiredTiers: [['White', 'Normal'], ['gem_*']],
      requiredCount: 2,
      outputItemId: 'socketed_item',
      outputQuantity: 1,
      successChance: 0.75,
      consumeOnFailure: true,
      minLevel: 10,
      requiredItemIds: [],
    });
    this.registerRecipe({
      id: 'item_upgrade_normal',
      name: 'Upgrade Normal to Exceptional',
      type: 'item_upgrade',
      requiredTiers: [['Normal']],
      requiredCount: 1,
      outputItemId: 'exceptional_item',
      outputQuantity: 1,
      successChance: 1,
      consumeOnFailure: false,
      minLevel: 25,
      requiredItemIds: [],
    });
  }
}
