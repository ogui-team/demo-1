// File: client/src/1-kernel/crafting/HoradricCubeCraftingEngine.ts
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
import { LootTableManager, type LootDrop } from '../loot/LootTableManager';

export type CubeRecipeType =
  | 'gem_upgrade'
  | 'rune_upgrade'
  | 'item_reroll'
  | 'socket_add'
  | 'item_upgrade';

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
  /** Output quantity. Default 1. */
  readonly outputQuantity: number;
  /** Deterministic success chance 0..1 (1 = always). */
  readonly successChance: number;
  /** Consumes inputs on failure. Default true. */
  readonly consumeOnFailure: boolean;
  /** Minimum character level. Default 1. */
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
  /** WorldSeed domain kind. Default 'cube'. */
  readonly seedKind?: WorldSeedKind;
  /** Derivation index offset. Default 0. */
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

  /** Register a custom recipe. Re-registering overwrites. */
  registerRecipe(recipe: CubeRecipe): void {
    this.recipes.set(recipe.id, recipe);
    let list = this.recipesByType.get(recipe.type);
    if (!list) {
      list = [];
      this.recipesByType.set(recipe.type, list);
    }
    // Replace existing with same id.
    const idx = list.findIndex((r) => r.id === recipe.id);
    if (idx >= 0) list[idx] = recipe;
    else list.push(recipe);
  }

  /** Get a recipe by id. */
  getRecipe(id: string): CubeRecipe | null {
    return this.recipes.get(id) ?? null;
  }

  /** All recipes of a type. */
  getRecipesByType(type: CubeRecipeType): ReadonlyArray<CubeRecipe> {
    return this.recipesByType.get(type) ?? [];
  }

  /** All registered recipes. */
  get allRecipes(): ReadonlyArray<CubeRecipe> {
    return [...this.recipes.values()];
  }

  /**
   * Check whether `inputs` match a recipe, returning the best match.
   * Inputs are GridItem[]; matching considers requiredItemIds / requiredTiers /
   * requiredCount.
   */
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
        return { recipe, matchedInputs: match as GridItem[] };
      }
    }
    return null;
  }

  /**
   * Transmute inputs using a matched recipe. Deterministic given WorldSeed.
   * Consumes matched inputs; on success adds output (caller places into grid).
   */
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

  /**
   * Consume matched inputs from an ItemInventoryGrid and place the output.
   * Returns the result plus any output GridItem placement info.
   */
  transmuteAndApply(
    grid: ItemInventoryGrid,
    inputIds: ReadonlyArray<string>,
    characterLevel = 1,
  ): {
    readonly result: CubeTransmutationResult;
    readonly placedOutput?: { readonly id: string; readonly x: number; readonly y: number; readonly rotation: 0 | 1 };
  } {
    const inputs: GridItem[] = [];
    for (const id of inputIds) {
      const item = grid.getItem(id);
      if (!item) {
        return {
          result: {
            ok: false,
            recipeId: '',
            outputItemId: null,
            outputQuantity: 0,
            consumedInputs: [],
            reason: 'input_not_in_grid',
            seedUsed: WorldSeed.getSeed() ?? 0,
          },
        };
      }
      inputs.push(item);
    }

    const result = this.transmute(inputs, characterLevel);
    if (!result.ok || !result.outputItemId) {
      return { result };
    }

    // Try to place output in an empty spot.
    const spot = grid.findEmptySpot(1, 1, true);
    let placedOutput:
      | { readonly id: string; readonly x: number; readonly y: number; readonly rotation: 0 | 1 }
      | undefined;
    if (spot) {
      const outputId = `cube_out_${result.seedUsed}_${result.recipeId}`;
      // Caller registers the output item into the grid; we return placement info.
      placedOutput = { id: outputId, x: spot.x, y: spot.y, rotation: spot.rotation };
    }

    return { result, placedOutput };
  }

  /** Reroll an item using the LootTableManager (deterministic). */
  rerollItem(
    item: GridItem,
    source: 'normal' | 'magic' | 'rare' | 'unique' | 'chest',
    lootTable: LootTableManager,
    characterLevel: number,
  ): {
    readonly ok: boolean;
    readonly drops: ReadonlyArray<import('../loot/LootTableManager').LootDrop>;
    readonly seedUsed: number;
    readonly reason?: string;
  } {
    const rng = WorldSeed.createRNG(this.seedKind, this.indexOffset + this.counter);
    this.counter += 1;
    const seedUsed = rng.next();

    const drops = lootTable.generateLoot({
      source,
      level: characterLevel,
      rolls: 1,
      forceDrop: true,
    });

    return {
      ok: drops.length > 0,
      drops,
      seedUsed,
      reason: drops.length === 0 ? 'no_loot_generated' : undefined,
    };
  }

  /** Number of recipes registered. */
  get recipeCount(): number {
    return this.recipes.size;
  }

  /** Transmutation counter (for replay/debugging). */
  get transmutationCount(): number {
    return this.counter;
  }

  /** Reset counter (tests / hot-reload only). */
  resetCounter(): void {
    this.counter = 0;
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private tryMatchInputs(
    recipe: CubeRecipe,
    inputs: ReadonlyArray<GridItem>,
  ): GridItem[] | null {
    // Exact id match first.
    const inputIds = inputs.map((i) => i.id);
      const required = [...(recipe.requiredItemIds ?? [])];

    if (required.length === recipe.requiredCount && required.length === inputs.length) {
      // Check multiset equality.
      const requiredCopy = [...required];
      for (const id of inputIds) {
        const idx = requiredCopy.indexOf(id);
        if (idx < 0) break;
        requiredCopy.splice(idx, 1);
      }
      if (requiredCopy.length === 0) return inputs as GridItem[];
    }

    // Tier-based matching: each input must fall into one required tier slot.
    if (recipe.requiredTiers && recipe.requiredTiers.length === recipe.requiredCount) {
      const tierSlots = [...recipe.requiredTiers];
      const used = new Array(inputs.length).fill(false);
      const matched: GridItem[] = [];

      for (let s = 0; s < tierSlots.length; s += 1) {
        const allowed = tierSlots[s];
        let found = -1;
        for (let i = 0; i < inputs.length; i += 1) {
          if (used[i]) continue;
          // GridItem doesn't carry tier; infer from id prefix (tier name).
          const itemTier = this.inferTierFromItemId(inputs[i].id);
          if (itemTier && allowed.includes(itemTier)) {
            found = i;
            break;
          }
        }
        if (found < 0) return null;
        used[found] = true;
        matched.push(inputs[found]);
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
    // Gem upgrades: 3 lower gems -> 1 higher gem.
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

    // Rune upgrade: 2 lower runes -> 1 higher rune.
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

    // Item reroll: magic item -> rerolled magic item (chance-based).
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

    // Socket addition: white item + gem -> socketed item.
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
    });

    // Item upgrade: normal -> exceptional.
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
    });
  }
}
