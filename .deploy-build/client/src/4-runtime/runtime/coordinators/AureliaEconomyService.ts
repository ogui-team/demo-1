/**
 * Aurelia Frontier economy.
 *
 * A small, self-contained placeholder economy that reuses the existing
 * inventory stack rather than introducing a second currency system:
 *   â€¢ Gold is a real stackable inventory item (`gold_coin`).
 *   â€¢ Enemies drop gold on death through the existing loot pipeline.
 *   â€¢ Vendors buy and sell against the player's gold total.
 *   â€¢ Skills are unlockable with gold and grant passive stat modifiers.
 *
 * Everything here is deterministic-friendly (no Date.now, no Math.random) and
 * fully disposable, so it can be torn down with the level like any other
 * runtime system.
 */

import { DAILY_WEAPON_STEP_PRICE_GOLD } from '../../../2-systems/gameplay/systems/frontier/FrontierQuestContent';
// Imported as VALUES as well as re-exported, because this module CALLS
// `isGoldItemId`, sums over `GOLD_ITEM_IDS`, and names `GOLD_ITEM_ID` in the drain
// order below. A bare `export ... from` re-exports without putting a name in
// scope â€” the same trap the terrain module's re-exports are already split around,
// and the compiler finds it immediately.
import { GOLD_ITEM_ID, GOLD_ITEM_IDS, isGoldItemId } from '@shared/contracts';

/**
 * The daily commission's price.
 *
 * Re-exported here because this is where the vendor economy lives and a vendor is
 * what a player will ask "what does he want for it" â€” but the number is AUTHORED
 * in `FrontierQuestContent` next to the quest that costs it. One number, two
 * readers, and the direction of that dependency is the point: the content owns it.
 *
 * Not used by a vendor ROW, deliberately â€” see the smith's comment.
 */
export { DAILY_WEAPON_STEP_PRICE_GOLD };

/**
 * Every id that counts as gold, plus the membership test and the plain-coin
 * denomination.
 *
 * RE-EXPORTED from `packages/shared-contracts/src/gameplay/frontier-gold.ts`.
 *
 * This was a MIRROR of `server/src/data/itemCatalog.ts` `GOLD_ITEM_IDS`, and both
 * files carried a paragraph saying they had to stay in step and that no
 * cross-boundary test could enforce it â€” because they were separate packages with
 * separate build targets. They are the same package now. One list, imported by
 * both sides, and `test/shared/frontierGoldVocabulary.test.ts` fails if the two
 * ever resolve to different arrays.
 *
 * WHY A LIST AND NOT A PREFIX TEST
 * --------------------------------
 * `startsWith('gold')` would admit `goldsmith_contract`, which is a quest item
 * and not a wage. Five ids, spelled out.
 *
 * WHY FIVE AND NOT ONE â€” and what it cost when it was one
 * -------------------------------------------------------
 * The server's `FrontierLootTable` pays ONLY the tiered ids; `gold_coin` appears
 * in no drop table at all. They exist so a per-tier quantity fits in one weighted
 * row, and they are NOT four currencies.
 *
 * This client used to read `countItem('gold_coin')` and nothing else. In
 * singleplayer that was merely harmless â€” no client loot table names a tiered id,
 * so nothing could produce one. In MULTIPLAYER it was a split brain on the same
 * balance: the server credited `gold_elite` into the grid and priced that player
 * correctly, while the client HUD read `GOLD 0`, every vendor row said "Need more
 * gold", and the gold throw silently did nothing. Two numbers, never agreeing,
 * and the wrong one is the one on screen.
 *
 * The full reasoning lives with the definition.
 */
export { GOLD_ITEM_ID, GOLD_ITEM_IDS, isGoldItemId };

export const GOLD_ITEM_MAX_STACK = 999;

/**
 * Every id that counts as gold, mirrored from the server's `GOLD_ITEM_IDS`.
 *
 * WHY THIS IS A LIST AND NOT A PREFIX TEST
 * ---------------------------------------
 * The server's `FrontierLootTable` pays ONLY the tiered ids â€” `gold_coin`
 * appears in no drop table at all:
 *
 *   gold_small  weight 55   3-12      loot_low
 *   gold_medium weight 45   8-30      loot_low / loot_mid
 *   gold_large  weight 40   25-90     loot_mid / loot_high
 *   gold_elite  weight 30   100-400   loot_high / loot_elite
 *
 * They exist so a per-tier quantity fits in one weighted row. They are NOT four
 * currencies. The server has always summed all five (`GoldBalance.getGoldBalance`)
 * because a balance that only counted `gold_coin` would read ZERO for a player
 * holding 400 elite gold â€” and that is the most valuable money in the game.
 *
 * This client read `countItem('gold_coin')` and nothing else. In singleplayer that
 * was merely harmless: no client loot table names a tiered id, so nothing could
 * ever produce one. In MULTIPLAYER it is a split brain on the same balance â€” the
 * server credits `gold_elite` into the grid and prices that player correctly,
 * while the client HUD reads `GOLD 0`, every vendor row says "Need more gold", and
 * the gold throw silently does nothing. Two numbers, never agreeing, and the
 * wrong one is the one on screen.
 *
 * A `startsWith('gold')` test would have "fixed" it and also admitted
 * `goldsmith_contract`, which is a quest item and not a wage. Five ids, spelled
 * out.
 *
 * MUST STAY IN STEP with `server/src/data/itemCatalog.ts` `GOLD_ITEM_IDS`. There
 * is no cross-boundary test that can enforce that â€” the two catalogs are separate
 * packages with separate build targets â€” so it is stated here as loudly as it can
 * be.
 */
/** Vendor markup and cut, as fractions. */
const VENDOR_BUY_RATE = 0.5;
const VENDOR_SELL_MARKUP = 1.0;

export interface AureliaVendorEntry {
  id: string;
  itemId: string;
  price: number;
  stock: number;
  /** Skills are granted permanently rather than added to the bag. */
  kind: 'item' | 'skill';
  description: string;
}

export interface AureliaVendorDefinition {
  id: string;
  name: string;
  x: number;
  z: number;
  faction: 'crown' | 'verdant' | 'neutral';
  inventory: AureliaVendorEntry[];
}

export interface AureliaSkillDefinition {
  id: string;
  name: string;
  description: string;
  price: number;
  /** Permanent stat modifiers applied once the skill is learned. */
  modifiers: {
    maxHealthBonus?: number;
    maxShieldBonus?: number;
    moveSpeedMultiplier?: number;
    damageMultiplierBonus?: number;
    /** AGI: additive reload-speed fraction (0.15 = 15% faster). */
    agiReloadSpeedBonus?: number;
    /** TEC: additive magazine-size fraction (0.20 = +20% mag). Also used for recoil scaling. */
    tecMagazineBonus?: number;
  };
}

export interface AureliaSkillGrant {
  skillId: string;
  skillName: string;
  cost: number;
  remainingGold: number;
}

export interface AureliaPurchaseResult {
  success: boolean;
  reason?: string;
  remainingGold?: number;
  granted?: AureliaSkillGrant;
}

/**
 * The demo skill tree. Prices are tuned so a full clear is needed for the
 * expensive entries, which keeps the gold drops meaningful.
 */
export const AURELIA_SKILLS: readonly AureliaSkillDefinition[] = [
  {
    id: 'frontier-conditioning',
    name: 'Frontier Conditioning',
    description: 'Hardened by the road. +40 maximum health.',
    price: 120,
    modifiers: { maxHealthBonus: 40 },
  },
  {
    id: 'wayfarer-instinct',
    name: 'Wayfarer Instinct',
    description: 'You read the land faster. +12% movement speed.',
    price: 200,
    modifiers: { moveSpeedMultiplier: 1.12 },
  },
  {
    id: 'marksman-drill',
    name: 'Marksman Drill',
    description: 'Steady hands at range. +18% weapon damage.',
    price: 320,
    modifiers: { damageMultiplierBonus: 0.18 },
  },
  {
    id: 'bulwark-oath',
    name: 'Bulwark Oath',
    description: 'Sworn to hold the line. +30 maximum shield.',
    price: 450,
    modifiers: { maxShieldBonus: 30 },
  },
  {
    id: 'frontier-wrath',
    name: 'Frontier Wrath',
    description: 'Veteran of the old roads. +30% weapon damage, +20 health.',
    price: 700,
    modifiers: { damageMultiplierBonus: 0.3, maxHealthBonus: 20 },
  },
];

/**
 * Vendor stock. Prices are intentionally simple integers so the placeholder
 * economy reads clearly during a demo.
 */
export const AURELIA_VENDORS: readonly AureliaVendorDefinition[] = [
  {
    id: 'willowmere-vendor',
    name: 'Willowmere Trader',
    x: -296,
    z: 236,
    faction: 'crown',
    inventory: [
      { id: 'willowmere-health', itemId: 'health_small', price: 25, stock: 12, kind: 'item', description: 'Restores 25 HP.' },
      { id: 'willowmere-stim', itemId: 'stim_pack', price: 15, stock: 12, kind: 'item', description: 'Restores 10 HP.' },
      { id: 'willowmere-ammo', itemId: 'ammo_9mm', price: 30, stock: 20, kind: 'item', description: '15-round box of 9 mm ammo.' },
      { id: 'willowmere-shells', itemId: 'shotgun_shells', price: 35, stock: 20, kind: 'item', description: '8 shotgun shells.' },
      { id: 'willowmere-sword', itemId: 'weapon_longsword', price: 650, stock: 1, kind: 'item', description: 'Heavy two-handed blade.' },
      { id: 'willowmere-elixir', itemId: 'frontier_elixir', price: 180, stock: 12, kind: 'item', description: 'Refinement elixir. The smith needs one per +roll.' },
      { id: 'skill-conditioning', itemId: 'skill:frontier-conditioning', price: 120, stock: 1, kind: 'skill', description: '+40 maximum health.' },
      { id: 'skill-instinct', itemId: 'skill:wayfarer-instinct', price: 200, stock: 1, kind: 'skill', description: '+12% movement speed.' },
      { id: 'skill-marksman', itemId: 'skill:marksman-drill', price: 320, stock: 1, kind: 'skill', description: '+18% weapon damage.' },
    ],
  },
  {
    id: 'emberfall-vendor',
    name: 'Emberfall Quartermaster',
    x: 306,
    z: -288,
    faction: 'crown',
    inventory: [
      { id: 'emberfall-health', itemId: 'health_small', price: 25, stock: 12, kind: 'item', description: 'Restores 25 HP.' },
      { id: 'emberfall-ammo', itemId: 'ammo_9mm', price: 30, stock: 20, kind: 'item', description: '15-round box of 9 mm ammo.' },
      { id: 'emberfall-shells', itemId: 'shotgun_shells', price: 35, stock: 20, kind: 'item', description: '8 shotgun shells.' },
      { id: 'skill-bulwark', itemId: 'skill:bulwark-oath', price: 450, stock: 1, kind: 'skill', description: '+30 maximum shield.' },
    ],
  },
  {
    // The frontier's one weaponsmith.
    //
    // He SELLS elixirs rather than a weapon, because the +roll already exists
    // (`FrontierAlchemySystem` spends `frontier_elixir` on every attempt) and the
    // frontier's weapon progression therefore already has a currency. This is
    // where it comes from.
    //
    // WHAT IS DELIBERATELY NOT HERE: a "commission" row. The daily is a QUEST
    // (`frontier_daily_smith`), and the obvious shortcut â€” a vendor entry priced
    // at `DAILY_WEAPON_STEP_PRICE_GOLD` that the player buys â€” would need a
    // `weapon_commission` ITEM, and no such item exists in either catalog. A
    // vendor row naming an item the catalog cannot resolve is exactly the silent
    // no-op `FrontierLootContract` documents, and `QuestSystem.test.ts` asserts
    // the absence of that class of bug for quest rewards. Charging the player here
    // would also create a second payment path beside the quest's own claim, and
    // two of those disagree the first time one of them is refunded.
    //
    // So the smith takes the gold as part of turning the daily in, and this table
    // only carries what he actually sells.
    //
    // MOVED TO SUNWELL 2026-10-02, from (-288, 244).
    //
    // He stood in Willowmere with a comment saying the position was PROVISIONAL
    // and "must be moved to his own settlement before the daily reads as a walk
    // rather than a corner". That move is this edit. The stated reason it had not
    // been made â€” "Sunwell's settlement centre was not located in this pass" â€” is
    // no longer true: three tables agree it is (178, 128), and
    // `AURELIA_STARTING_SPAWN` is derived from one of them.
    //
    // WHY IT MATTERED MORE THAN IT LOOKS: `frontier_daily_smith` is a `visit`
    // objective on `npc_sunwell_smith`. With the smith 480 m away in the wrong
    // village, the frontier's one always-available daily could not be completed
    // at all â€” and nothing reported it, because the quest system was correct and
    // the world was wrong.
    //
    // This coordinate is `npc_sunwell_smith` from `aurelia-npcs.ts`: (178 - 10, 128 + 10).
    //
    // 10 m off the settlement centre, not 5. `AURELIA_STARTING_SPAWN` IS (178, 128),
    // and the vendor HUD auto-opens inside `VENDOR_INTERACT_RANGE` (9 m) â€” so at a
    // 5 m offset the smith stood 7.07 m from the spawn point and EVERY singleplayer
    // session began with a shop panel already open. These two numbers are the same
    // number for a reason and must move together.
    id: 'sunwell-smith',
    name: 'Sunwell Smith',
    x: 168,
    z: 138,
    faction: 'crown',
    inventory: [
      { id: 'sunwell-elixir', itemId: 'frontier_elixir', price: 180, stock: 12, kind: 'item', description: 'Refinement elixir. The smith needs one per +roll.' },
      // Mount gear — crafted at the smith
      { id: 'sunwell-saddle-leather', itemId: 'mount_gear_saddle_leather', price: 450, stock: 2, kind: 'item', description: 'Leather Saddle (+5% speed, +10 stamina).' },
      { id: 'sunwell-saddle-reinforced', itemId: 'mount_gear_saddle_reinforced', price: 1200, stock: 1, kind: 'item', description: 'Reinforced Saddle (+10% speed, +25 stamina, +2 regen).' },
      { id: 'sunwell-saddle-masterwork', itemId: 'mount_gear_saddle_masterwork', price: 3500, stock: 1, kind: 'item', description: 'Masterwork Saddle (+15% speed, +40 stamina, +5 regen).' },
      { id: 'sunwell-barding-leather', itemId: 'mount_gear_barding_leather', price: 400, stock: 2, kind: 'item', description: 'Leather Barding (+8 armour, -5% speed).' },
      { id: 'sunwell-barding-chain', itemId: 'mount_gear_barding_chain', price: 1000, stock: 1, kind: 'item', description: 'Chain Barding (+18 armour, -10% speed).' },
      { id: 'sunwell-barding-plate', itemId: 'mount_gear_barding_plate', price: 3000, stock: 1, kind: 'item', description: 'Plate Barding (+35 armour, -18% speed).' },
      { id: 'sunwell-bags-simple', itemId: 'mount_gear_bags_simple', price: 300, stock: 3, kind: 'item', description: 'Simple Saddlebags (+4 inventory).' },
      { id: 'sunwell-bags-reinforced', itemId: 'mount_gear_bags_reinforced', price: 800, stock: 2, kind: 'item', description: 'Reinforced Saddlebags (+8 inventory, +15 stamina).' },
      { id: 'sunwell-bags-expedition', itemId: 'mount_gear_bags_expedition', price: 2500, stock: 1, kind: 'item', description: 'Expedition Saddlebags (+12 inventory, +25 stamina, +3 regen).' },
    ],
  },
  {
    id: 'verdant-vendor',
    name: 'Verdant Hollow Trader',
    x: 330,
    z: 268,
    faction: 'verdant',
    inventory: [
      { id: 'verdant-health', itemId: 'health_small', price: 25, stock: 12, kind: 'item', description: 'Restores 25 HP.' },
      { id: 'verdant-stim', itemId: 'stim_pack', price: 15, stock: 12, kind: 'item', description: 'Restores 10 HP.' },
      { id: 'verdant-sword', itemId: 'weapon_shortsword', price: 320, stock: 1, kind: 'item', description: 'Balanced one-handed blade.' },
      { id: 'verdant-elixir', itemId: 'frontier_elixir', price: 180, stock: 8, kind: 'item', description: 'Refinement elixir. The smith needs one per +roll.' },
      { id: 'skill-wrath', itemId: 'skill:frontier-wrath', price: 700, stock: 1, kind: 'skill', description: '+30% weapon damage, +20 health.' },
    ],
  },
];

/** Gold granted per enemy kill, by variant. */
export const AURELIA_GOLD_DROPS: Readonly<Record<string, number>> = {
  'decay-husk': 8,
  'canopy-stalker': 11,
  'rot-mask': 14,
  'bog-witch': 17,
  'rootscourge': 15,
  'nightmare-raptor': 19,
  'bog-fiend': 13,
  'ash-covenant': 12,
  'drowned-court': 14,
  'obsidian-choir': 18,
  'harpy-clutch': 16,
  'sun-adept': 17,
  'caiman-warden': 20,
  'drake-ascendant': 15,
  'kraken-tide': 22,
  'jungle-titan': 21,
  'blood-monarch': 19,
  'abyssal-lords': 26,
};

export const DEFAULT_GOLD_DROP = 6;

/** Total earned this session, kept for the HUD. */
export interface AureliaEconomyTotals {
  goldEarned: number;
  goldSpent: number;
  enemiesFarmed: number;
}

export type AureliaEconomySnapshot = AureliaEconomyTotals & {
  gold: number;
  learnedSkillIds: string[];
  totalModifiers: {
    maxHealthBonus: number;
    maxShieldBonus: number;
    moveSpeedMultiplier: number;
    damageMultiplierBonus: number;
    /** AGI: additive reload-speed fraction, e.g. 0.15 = 15% faster reload. */
    agiReloadSpeedBonus: number;
    /** TEC: additive magazine-size fraction, e.g. 0.20 = +20% mag.  Also used for recoil. */
    tecMagazineBonus: number;
  };
};

export const EMPTY_AURELIA_MODIFIERS: AureliaEconomySnapshot['totalModifiers'] = {
  maxHealthBonus: 0,
  maxShieldBonus: 0,
  moveSpeedMultiplier: 1,
  damageMultiplierBonus: 0,
  agiReloadSpeedBonus: 0,
  tecMagazineBonus: 0,
};

/**
 * Owns gold totals, vendor stock, and learned skills. It deliberately does not
 * own the inventory: gold lives in the inventory stack, and this service only
 * reads and mutates it through the narrow adapter below.
 */
export class AureliaEconomyService {
  private readonly disposers: Array<() => void> = [];
  private readonly learnedSkills = new Map<string, AureliaSkillDefinition>();
  private readonly soldStock = new Map<string, number>();
  private readonly soldSkills = new Set<string>();
  private readonly totals: AureliaEconomyTotals = {
    goldEarned: 0,
    goldSpent: 0,
    enemiesFarmed: 0,
  };
  private inventoryAdapter: AureliaGoldInventoryAdapter | null = null;
  private purchaseObserver: AureliaPurchaseObserver | null = null;

  setInventoryAdapter(adapter: AureliaGoldInventoryAdapter | null): void {
    this.inventoryAdapter = adapter;
  }

  /**
   * Registers a callback fired after every successful purchase so the runtime
   * can grant weapons and re-apply skill modifiers. Passing null clears it.
   */
  setPurchaseObserver(observer: AureliaPurchaseObserver | null): void {
    this.purchaseObserver = observer;
  }

  /** Registers a disposer with the owning runtime teardown registry. */
  addDisposer(disposer: () => void): void {
    this.disposers.push(disposer);
  }

  dispose(): void {
    while (this.disposers.length > 0) {
      this.disposers.pop()?.();
    }
    this.learnedSkills.clear();
    this.soldStock.clear();
    this.soldSkills.clear();
    this.inventoryAdapter = null;
    this.purchaseObserver = null;
  }

  /**
   * The player's balance, summed across EVERY gold denomination.
   *
   * Not `countItem(GOLD_ITEM_ID)`: the server's loot tables pay only the tiered
   * ids, so a multiplayer player holding `gold_elite` is genuinely rich while this
   * method reports them as penniless. See `GOLD_ITEM_IDS`.
   *
   * Reads the ADAPTER directly rather than going through the grid manager, because
   * this service is bound to a narrow adapter and must not learn the concrete
   * manager. A missing adapter is zero â€” same as an unbound grid, and the same
   * direction as the pre-fix behaviour, so an unbound service cannot look rich.
   */
  getGold(): number {
    const adapter = this.inventoryAdapter;
    if (!adapter) return 0;
    let total = 0;
    for (const itemId of GOLD_ITEM_IDS) {
      total += adapter.getItemCount(itemId);
    }
    return total;
  }

  /**
   * Credit gold.
   *
   * Always pays the DENOMINATION, never `GOLD_ITEM_ID`, because a payment made in
   * one currency and later read across five must land in one of the five. Paying
   * `gold_coin` here would reintroduce the split the moment the server pays out
   * anything else.
   *
   * `gold_coin` first, and deliberately: it is the denomination singleplayer pays
   * and the one a player is most likely to already be holding, so paying it first
   * tops up (or empties) the row that already exists rather than opening a new
   * one. All five denominations cap at 999 as of 2026-10-02, so this is a
   * preference rather than a necessity â€” but `removeGold` drains in the same
   * order, which is what makes a credit-then-debit round trip restore the grid.
   */
  private addGold(amount: number): boolean {
    if (amount <= 0) return true;
    return this.inventoryAdapter?.addItem(GOLD_ITEM_ID, amount) ?? false;
  }

  /**
   * Debit gold, drained across denominations.
   *
   * All-or-nothing: the balance is checked first and nothing is removed if the
   * player is short. A partial debit that quietly charged 900 of a1,500 price
   * would leave the player short of a charge they did not receive, and â€” because
   * the grid would then disagree with what was charged â€” with no way to tell.
   *
   * DRAIN ORDER: `gold_coin` FIRST, and that is a grid decision rather than a
   * value one â€” `addItemLocal` tops up partial stacks before opening a new one, so
   * emptying the denomination the player is most likely to already hold clears the
   * most rows in the fewest removals. Mirrors `addGold`'s order, so a
   * credit-then-debit round trip returns the grid to the shape it started in.
   *
   * All five denominations now cap at 999, so this order is a preference rather
   * than a necessity. It is kept explicit because `GOLD_ITEM_IDS` expresses
   * MEMBERSHIP and cannot express order â€” re-deriving this by sorting would
   * silently re-decide it on the next refactor.
   *
   * An earlier version of this comment said "largest denomination first" and the
   * code did something else â€” a comment/code contradiction that a test written
   * from the comment faithfully caught. The test now pins the ORDER, not just the
   * total, so the next reader cannot reintroduce the disagreement silently.
   */
  private removeGold(amount: number): boolean {
    if (amount <= 0) return true;
    const adapter = this.inventoryAdapter;
    if (!adapter) return false;
    if (this.getGold() < amount) return false;

    let remaining = amount;
    // Spelled out rather than derived from GOLD_ITEM_IDS: this is an ORDER that
    // `GOLD_ITEM_IDS` (a membership list) cannot express, and re-deriving it by
    // sorting would silently re-decide it on every refactor.
    const order = [GOLD_ITEM_ID, 'gold_elite', 'gold_large', 'gold_medium', 'gold_small'];
    for (const itemId of order) {
      if (remaining <= 0) break;
      const held = adapter.getItemCount(itemId);
      if (held <= 0) continue;
      const take = Math.min(held, remaining);
      if (!adapter.removeItem(itemId, take)) return false;
      remaining -= take;
    }
    return remaining <= 0;
  }

  /** Credits gold for a farmed enemy. Returns the amount actually granted. */
  grantKillReward(variantId: string): number {
    const amount = AURELIA_GOLD_DROPS[variantId] ?? DEFAULT_GOLD_DROP;
    if (!this.addGold(amount)) return 0;
    this.totals.goldEarned += amount;
    this.totals.enemiesFarmed += 1;
    return amount;
  }

  /**
   * Debug/admin credit of an exact gold amount.
   *
   * Distinct from grantKillReward(), which pays a FIXED amount derived from the
   * variant and also increments the "enemies farmed" counter â€” so it cannot be
   * reused to grant an arbitrary amount without corrupting that stat. This
   * path moves gold only and leaves farming telemetry untouched.
   *
   * @returns the amount actually granted (0 if no inventory is bound).
   */
  grantGold(amount: number): number {
    if (!Number.isFinite(amount) || amount === 0) return 0;
    if (amount > 0) {
      if (!this.addGold(amount)) return 0;
      this.totals.goldEarned += amount;
      return amount;
    }
    // Negative amounts clamp at zero rather than going debt-negative.
    const spendable = this.getGold();
    const applied = Math.min(spendable, Math.abs(amount));
    if (applied <= 0) return 0;
    if (!this.removeGold(applied)) return 0;
    this.totals.goldSpent += applied;
    return -applied;
  }

  isSkillLearned(skillId: string): boolean {
    return this.learnedSkills.has(skillId);
  }

  /** Aggregated permanent modifiers from every learned skill. */
  getTotalModifiers(): AureliaEconomySnapshot['totalModifiers'] {
    const totals = { ...EMPTY_AURELIA_MODIFIERS };
    for (const skill of this.learnedSkills.values()) {
      totals.maxHealthBonus += skill.modifiers.maxHealthBonus ?? 0;
      totals.maxShieldBonus += skill.modifiers.maxShieldBonus ?? 0;
      totals.moveSpeedMultiplier *= skill.modifiers.moveSpeedMultiplier ?? 1;
      totals.damageMultiplierBonus += skill.modifiers.damageMultiplierBonus ?? 0;
      totals.agiReloadSpeedBonus += skill.modifiers.agiReloadSpeedBonus ?? 0;
      totals.tecMagazineBonus += skill.modifiers.tecMagazineBonus ?? 0;
    }
    return totals;
  }

  getSnapshot(): AureliaEconomySnapshot {
    return {
      gold: this.getGold(),
      learnedSkillIds: [...this.learnedSkills.keys()],
      totalModifiers: this.getTotalModifiers(),
      ...this.totals,
    };
  }

  getVendor(vendorId: string): AureliaVendorDefinition | undefined {
    return AURELIA_VENDORS.find((vendor) => vendor.id === vendorId);
  }

  /** Effective stock for an entry, reduced by what the player already bought. */
  getRemainingStock(vendorId: string, entryId: string): number {
    const entry = this.findEntry(vendorId, entryId);
    if (!entry) return 0;
    if (entry.kind === 'skill') return this.soldSkills.has(entryId) ? 0 : 1;
    return Math.max(0, entry.stock - (this.soldStock.get(entryId) ?? 0));
  }

  private findEntry(vendorId: string, entryId: string): AureliaVendorEntry | undefined {
    return this.getVendor(vendorId)?.inventory.find((entry) => entry.id === entryId);
  }

  private resolveSkill(entry: AureliaVendorEntry): AureliaSkillDefinition | undefined {
    const skillId = entry.itemId.startsWith('skill:') ? entry.itemId.slice('skill:'.length) : null;
    return skillId ? AURELIA_SKILLS.find((skill) => skill.id === skillId) : undefined;
  }

  /**
   * Attempts a purchase. Item entries go into the inventory; skill entries are
   * learned permanently. Item sell-back is intentionally out of scope for the
   * placeholder economy.
   */
  purchase(vendorId: string, entryId: string): AureliaPurchaseResult {
    const entry = this.findEntry(vendorId, entryId);
    if (!entry) return { success: false, reason: 'Unknown vendor entry.' };
    if (this.getRemainingStock(vendorId, entryId) <= 0) {
      return { success: false, reason: 'Out of stock.' };
    }

    if (entry.kind === 'skill') {
      const skill = this.resolveSkill(entry);
      if (!skill) return { success: false, reason: 'Unknown skill.' };
      if (this.learnedSkills.has(skill.id)) {
        return { success: false, reason: 'Already learned.' };
      }
      const gold = this.getGold();
      if (gold < skill.price) {
        return { success: false, reason: 'Not enough gold.', remainingGold: gold };
      }
      if (!this.removeGold(skill.price)) {
        return { success: false, reason: 'Could not spend gold.', remainingGold: gold };
      }
      this.learnedSkills.set(skill.id, skill);
      this.soldSkills.add(entryId);
      this.totals.goldSpent += skill.price;
      const granted = {
        skillId: skill.id,
        skillName: skill.name,
        cost: skill.price,
        remainingGold: this.getGold(),
      };
      this.purchaseObserver?.({ success: true, remainingGold: granted.remainingGold, granted }, entry);
      return {
        success: true,
        remainingGold: granted.remainingGold,
        granted,
      };
    }

    const gold = this.getGold();
    if (gold < entry.price) {
      return { success: false, reason: 'Not enough gold.', remainingGold: gold };
    }
    if (!this.inventoryAdapter?.addItem(entry.itemId, 1)) {
      return { success: false, reason: 'Inventory full.', remainingGold: gold };
    }
    if (!this.removeGold(entry.price)) {
      // Roll the item back so the trade is atomic.
      this.inventoryAdapter?.removeItem(entry.itemId, 1);
      return { success: false, reason: 'Could not spend gold.', remainingGold: gold };
    }
    this.soldStock.set(entryId, (this.soldStock.get(entryId) ?? 0) + 1);
    this.totals.goldSpent += entry.price;
    const remaining = this.getGold();
    this.purchaseObserver?.({ success: true, remainingGold: remaining }, entry);
    return { success: true, remainingGold: remaining };
  }

  /**
   * Sells surplus loot back to a vendor for gold. Used as a gold sink of last
   * resort so a player is never hard-stuck with zero gold and full bags.
   */
  sellItem(vendorId: string, itemId: string, quantity = 1): AureliaPurchaseResult {
    if (!this.findVendorHasItem(vendorId, itemId)) {
      return { success: false, reason: 'This vendor does not buy that.' };
    }
    // ANY gold denomination, not just `gold_coin`.
    //
    // This guard was `itemId === GOLD_ITEM_ID`, which was sufficient while gold
    // was only ever `gold_coin`. It is not any more: the server pays `gold_elite`,
    // `gold_large`, `gold_medium` and `gold_small`, and a vendor that "buys" one
    // of those would remove it and pay out gold â€” so a player could sell 400
    // elite gold, receive gold for it, and repeat. Money from nothing, and the
    // guard that would have stopped it was testing for the wrong denomination.
    if (isGoldItemId(itemId)) return { success: false, reason: 'Cannot sell gold.' };
    const owned = this.inventoryAdapter?.getItemCount(itemId) ?? 0;
    if (owned < quantity) {
      return { success: false, reason: 'Not enough items.', remainingGold: this.getGold() };
    }
    const value = Math.max(1, Math.floor(quantity * this.getSellPrice(itemId) * VENDOR_BUY_RATE));
    if (!this.inventoryAdapter?.removeItem(itemId, quantity)) {
      return { success: false, reason: 'Could not remove item.', remainingGold: this.getGold() };
    }
    if (!this.addGold(value)) {
      this.inventoryAdapter?.addItem(itemId, quantity);
      return { success: false, reason: 'Could not receive gold.', remainingGold: this.getGold() };
    }
    this.totals.goldEarned += value;
    return { success: true, remainingGold: this.getGold() };
  }

  private getSellPrice(itemId: string): number {
    for (const vendor of AURELIA_VENDORS) {
      for (const entry of vendor.inventory) {
        if (entry.itemId === itemId && entry.kind === 'item') {
          return Math.round(entry.price * VENDOR_SELL_MARKUP);
        }
      }
    }
    return 10;
  }

  private findVendorHasItem(vendorId: string, itemId: string): boolean {
    return this.getVendor(vendorId)?.inventory.some((entry) => entry.itemId === itemId && entry.kind === 'item') ?? false;
  }

  /** Nearest vendor to a world position, or null when none are in range. */
  findNearestVendor(x: number, z: number, maxDistance = 8): AureliaVendorDefinition | null {
    let nearest: AureliaVendorDefinition | null = null;
    let nearestDistanceSq = maxDistance * maxDistance;
    for (const vendor of AURELIA_VENDORS) {
      const dx = x - vendor.x;
      const dz = z - vendor.z;
      const distanceSq = dx * dx + dz * dz;
      if (distanceSq <= nearestDistanceSq) {
        nearestDistanceSq = distanceSq;
        nearest = vendor;
      }
    }
    return nearest;
  }
}

/**
 * Narrow read/write surface the economy needs from the inventory. Keeping it
 * as an interface avoids coupling the service to the inventory internals.
 */
export interface AureliaGoldInventoryAdapter {
  getItemCount(itemId: string): number;
  addItem(itemId: string, quantity: number): boolean;
  removeItem(itemId: string, quantity: number): boolean;
}

/** Fired after a successful purchase so the runtime can apply its effects. */
export type AureliaPurchaseObserver = (
  result: AureliaPurchaseResult,
  entry: AureliaVendorEntry,
) => void;
