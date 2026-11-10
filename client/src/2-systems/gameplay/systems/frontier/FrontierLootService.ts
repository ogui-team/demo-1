/**
 * FrontierLootService — turns an elite death into inventory items.
 *
 * SUBSCRIBES, DOES NOT FORK
 * -------------------------
 * `DummyEnemySystem` already emits `DUMMY_ENEMY_KILLED` and the Aurelia gold
 * economy already listens to it. This service adds a third listener rather
 * than a second death path, so a kill can never pay out twice through two
 * different routes.
 *
 * WHAT AN ELITE DROPS
 * -------------------
 * Per the brief: guaranteed gold, plus one equipment item carrying 1..2 rolled
 * affixes, or a Frontier elixir. Gold goes through `AureliaEconomyService`
 * (the same sink every other gold payout uses), and the item goes through the
 * real inventory grid, with its affixes carried in `GridItem.metadata` so the
 * kernel's inventory contract stays untouched.
 *
 * Affix bonuses reach the player through the SAME function that seeds the D2
 * primaries at spawn (`applyFrontierPrimaryAttributes`'s pattern): written as
 * attribute BASES, never as modifiers, because a modifier re-applies on every
 * effect flush and compounds without bound.
 */

import { random as engineRandom } from '@engine/0-foundation/foundation/EngineGlobals';
import {
  FRONTIER_ELITE_CONSUMABLE_CHANCE,
  FRONTIER_CONSUMABLE_DROP_TABLE,
  FRONTIER_CONSUMABLE_DROP_TABLE_IDS,
  FRONTIER_ELITE_DROP_TABLE,
  FRONTIER_ELITE_DROP_TABLE_IDS,
  FRONTIER_ELITE_GOLD_MAX,
  FRONTIER_ELITE_GOLD_MIN,
  FRONTIER_HUSK_DROP_CHANCE,
  FRONTIER_HUSK_DROP_TABLE,
  FRONTIER_HUSK_DROP_TABLE_IDS,
  FRONTIER_LOOT_AFFIXES,
  FRONTIER_TRASH_DROP_CHANCE,
  getLootDamageBonus,
  rollConsumableId,
  rollEliteDropItemId,
  rollLootAffixes,
  rollWeightedLootEntry,
  type FrontierLootAffixId,
} from './FrontierLootContract';
import { isRollableFrontierGear, rollFrontierGearPayload, type RolledGearPayload } from './FrontierRolledDrop';

import { FRONTIER_REFINEMENT_ELIXIR_ID } from '@shared/contracts';

/** The inventory item id for the refinement elixir, matching the vendor stock. */
export { FRONTIER_REFINEMENT_ELIXIR_ID };

/** A clean data-only view of an elite, so this service never imports the system. */
export interface FrontierLootEliteView {
  readonly handle: number;
  readonly isElite: boolean;
  readonly affix: 'cold' | 'extraFast' | 'lightning' | null;
  readonly position: { x: number; y: number; z: number };
}

export interface FrontierLootPorts {
  /** Credits gold. Returns the amount actually granted. */
  grantGold(amount: number): number;
  /** Adds an item to the grid. Returns the new stack count, or 0 on failure. */
  addItem(itemId: string, quantity?: number): number;
  /**
   * Adds a rolled, non-stacking per-instance item with metadata. Returns the
   * stable instanceId, or null on failure. When present, rolled gear grants
   * MUST use this (never `addItem`) so uniqueness/metadata survive.
   */
  addRolledItem?(itemId: string, metadata: Record<string, unknown>, quantity?: number): string | null;
  /**
   * Applies an item's affixes to the local player's GAS attribute container.
   * Injected so this service never reaches for the attribute store itself.
   */
  applyAffixes(affixIds: readonly FrontierLootAffixId[]): boolean;
  /** True when the inventory has room; used to avoid a dropped-item overflow. */
  hasRoom(): boolean;
  notify?: ((message: string, seconds: number) => void) | null;
}

/**
 * Turns a grid item id into something readable in a one-line notification.
 *
 * `ammo_12ga` → `ammo 12ga`. Not a label — a proper one lives in the grid
 * catalog, and reaching into it from a loot roll would couple this system to the
 * inventory's storage for the sake of a string. Splitting on the separator is
 * the most that can be done without that, and it is enough to stop the message
 * reading like a filename.
 */
function humaniseItemId(itemId: string): string {
  return itemId.replace(/_/g, ' ');
}

export interface FrontierLootResult {
  readonly gold: number;
  readonly itemId: string | null;
  readonly affixIds: readonly FrontierLootAffixId[];
  readonly label: string;
  /**
   * A consumable paid out ALONGSIDE `itemId`, never instead of it.
   *
   * `null` is the overwhelmingly common case for a husk and the common-but-not-
   * universal one for an elite, so it is explicit rather than an empty array:
   * the caller is deciding whether to place a second thing in a container, and
   * an empty array would make "nothing" and "not rolled yet" the same value.
   */
  readonly consumableId: string | null;
  /**
   * What this drop OWNS, if it was not handed to the player directly.
   *
   * Null on every immediate drop. Non-null exactly when the roll ran with
   * `deferGrant`, which is how a ground drop works: the roll decides WHAT is in
   * it and this carries the whole payout to whoever picks the drop up.
   *
   * This field exists because the alternative is a double drop. The roll used to
   * grant through the ports the moment it decided something, so a ground drop
   * built on top of it would hand over the item twice — once instantly, once on
   * pickup — and the player would find two war scythes in a pack where there was
   * one. Splitting "decide" from "grant" is what makes the drop a container
   * rather than a decoration.
   */
  readonly pending: FrontierLootPending | null;
  /** Full seeded roll for marketable gear (GAS rarity/affixes, +level, id). */
  readonly rolled?: RolledGearPayload | null;
}

/**
 * A rolled drop that has not been paid out yet.
 *
 * Everything the ports would have been asked for, in one plain object, so the
 * collector can settle it in one place instead of the roll and the pickup each
 * deciding half of it.
 */
export interface FrontierLootPending {
  /** Gold to credit on pickup. Zero for a husk. */
  readonly gold: number;
  /** Grid item id to add, or null for a gold-only drop. */
  readonly itemId: string | null;
  /** Affixes to apply to the character. Empty for anything but an elite weapon. */
  readonly affixIds: readonly FrontierLootAffixId[];
  /** An elixir skips affixes, because there is no weapon for them to sit on. */
  readonly isElixir: boolean;
  /** A second consumable, paid alongside `itemId`. */
  readonly consumableId: string | null;
  /**
   * Seeded, marketable per-instance roll (GAS rarity/affixes, +level, identity,
   * metadata). When present the item MUST be granted as a non-stacking rolled
   * instance (`addRolledItem`/metadata), never as a plain stacked `addItem`.
   */
  readonly rolled?: RolledGearPayload | null;
}

/** How a roll should be paid out. */
export interface RollDropOptions {
  /**
   * Decide what dropped, but do not hand it over.
   *
   * The result carries a `pending` payload and the ports are NOT touched: no
   * gold, no item, no affixes, no notification. A host that defers is
   * responsible for settling it — see `FrontierGroundDropSystem`.
   *
   * Counters still advance, because "this kill dropped something" is a fact
   * about the ROLL and must not change based on how the payout was routed.
   */
  deferGrant?: boolean;
}

export class FrontierLootService {
  private readonly ports: FrontierLootPorts;
  private disposed = false;

  /** Counters for the admin panel. */
  private eliteDrops = 0;
  private affixesRolled = 0;
  /**
   * Non-elite consumables granted.
   *
   * Separate from `eliteDrops` because the two answer different questions and
   * one counter cannot do both: a rising husk count is the signal that the
   * ordinary drop rate is tuned, and it would be invisible if every husk rolled
   * the elite path or if the caller kept calling `rollEliteDrop` directly and
   * this stayed at zero.
   */
  private trashDrops = 0;

  constructor(ports: FrontierLootPorts) {
    this.ports = ports;
  }

  getDebugState(): Record<string, unknown> {
    return {
      systemId: 'frontier.loot',
      eliteDrops: this.eliteDrops,
      trashDrops: this.trashDrops,
      affixesRolled: this.affixesRolled,
      dropTableSize: FRONTIER_ELITE_DROP_TABLE_IDS.length,
      // The rarest rows, so a tester can see what a long chase should look like
      // without having to kill enough elites to find one by luck.
      rarestDrop: FRONTIER_ELITE_DROP_TABLE_IDS.slice(-3),
      consumablePoolSize: FRONTIER_CONSUMABLE_DROP_TABLE_IDS.length,
      goldRange: [FRONTIER_ELITE_GOLD_MIN, FRONTIER_ELITE_GOLD_MAX],
      // A zero here is the tell that the caller is still on `rollEliteDrop`
      // instead of `rollDrop`: husks would then pay gold through the economy
      // and nothing else, and the console would look perfectly healthy.
      trashChance: FRONTIER_TRASH_DROP_CHANCE,
      eliteConsumableChance: FRONTIER_ELITE_CONSUMABLE_CHANCE,
    };
  }

  dispose(): void {
    this.disposed = true;
  }

  /**
   * Re-enables drops after a `dispose()`.
   *
   * The loot service is owned by the director, which lives for the whole
   * session, but `unbindFrontierSystems` resets frontier state on every mode
   * EXIT. Calling plain `dispose()` there would silently kill elite loot for
   * the rest of the process, and the second P-toggle would have no drops at
   * all — a bug that only shows up on the third world entry.
   */
  revive(): void {
    this.disposed = false;
  }

  /**
   * Rolls one mob's drop, elite or not.
   *
   * The single decision point, and it is tiered rather than a special case for
   * elites. The two tiers differ in WHAT they pay, never in WHETHER they pay:
   *
   *   • GOLD comes from `AureliaEconomyService.grantKillReward`, which every
   *     kill already passes through and which is NOT elite-gated — a husk pays
   *     6..14 by variant today. So this method must NOT grant gold for a husk,
   *     or a second base payment appears. An elite's `FRONTIER_ELITE_GOLD_MIN`
   *     is a BONUS on top of that base, and is only rolled here.
   *   • AFFIXES are character-sheet attribute BASES. Granting them per husk
   *     would be compounding power on every mob in a pack fight, so they stay
   *     elite-only.
   *   • WEAPONS come from `FRONTIER_ELITE_DROP_TABLE`, elite-only, because a
   *     rifle per few husks would collapse the archetype economy.
   *   • CONSUMABLES are the one thing a husk may drop, and rarely.
   *
   * @param view The mob that died. Non-elites are NOT a null case any more.
   * @returns null only when this service is disposed.
   */
  rollDrop(view: FrontierLootEliteView, options: RollDropOptions = {}): FrontierLootResult | null {
    if (this.disposed) return null;
    this.deferGrant = options.deferGrant === true;
    try {
      return view.isElite ? this.rollEliteDrop(view) : this.rollConsumableDrop();
    } finally {
      this.deferGrant = false;
    }
  }

  /**
   * Turns a pending payout into a result, paying it unless the caller deferred.
   *
   * ONE settle point for both tiers. The roll decides what dropped; this decides
   * whether the player already has it. Keeping the decision here is what stops
   * the two from drifting: a third call site that wanted a different notify
   * string could not accidentally skip a `grantGold`, because there is no second
   * place that grants anything.
   *
   * A deferred drop is NOT notified about. A message saying you received a war
   * scythe, standing over a war scythe nobody has picked up yet, is a lie the
   * player will notice.
   */
  private settle(pending: FrontierLootPending, label: string, headline: string): FrontierLootResult {
    const base = { gold: pending.gold, itemId: pending.itemId, affixIds: pending.affixIds, label };
    const deferred: FrontierLootResult = {
      ...base,
      consumableId: pending.consumableId,
      pending,
    };
    if (this.deferGrant) return deferred;

    if (pending.gold > 0) this.ports.grantGold(pending.gold);
    if (pending.itemId !== null) this.ports.addItem(pending.itemId, 1);
    if (pending.affixIds.length > 0) this.ports.applyAffixes(pending.affixIds);
    if (pending.consumableId !== null) this.ports.addItem(pending.consumableId, 1);
    this.ports.notify?.(headline, 6);
    return { ...base, consumableId: pending.consumableId, pending: null };
  }

  /**
   * Set while a roll is running, so `settle` knows whether the caller deferred.
   *
   * A field rather than a parameter because `settle` is called from two roll
   * methods that each already have the answer, and threading it through both for
   * one boolean would put the flag in three signatures instead of two.
   *
   * Not re-entrant, and deliberately not made so: nothing in the roll path can
   * call back into it, and a second flag would be a second way for the two to
   * disagree.
   */
  private deferGrant = false;

  /**
   * Rolls an ordinary mob's drop: gold is already handled elsewhere, so this
   * is a single low-chance consumable, weapon, or tome and nothing else.
   *
   * Takes no mob view on purpose. Every field an ordinary kill could branch on
   * today — variant, position, affix — is either already used elsewhere or would
   * be a fourth source of drop policy, and a parameter that arrives unused is
   * an invitation to branch on it later without reading this comment.
   *
   * No notification on the common miss. A message on every 72 % husk kill would
   * bury the elite and vendor lines, which are the ones a player needs to read.
   */
  private rollConsumableDrop(): FrontierLootResult | null {
    const nothing: FrontierLootResult = {
      gold: 0, itemId: null, affixIds: [], label: '', consumableId: null, pending: null, rolled: null,
    };
    if (engineRandom.next() >= FRONTIER_HUSK_DROP_CHANCE) return nothing;

    // One in four drops is a weapon or tome from the husk table; the rest are
    // consumables. This keeps husk kills mostly about gold and ammo, with a real
    // but rare shot at a first skill tome or a melee weapon.
    const rollTable = engineRandom.next() < 0.25
      ? FRONTIER_HUSK_DROP_TABLE
      : FRONTIER_CONSUMABLE_DROP_TABLE;
    const entry = rollWeightedLootEntry(rollTable, () => engineRandom.next());
    if (!entry) return nothing;

    this.trashDrops += 1;
    const baseLabel = humaniseItemId(entry.itemId);
    const rolled = isRollableFrontierGear(entry.itemId)
      ? rollFrontierGearPayload(entry.itemId, 'husk', () => engineRandom.next(), 0x4855534b)
      : null;
    const label = rolled
      ? `${rolled.enhancementLevel > 0 ? `+${rolled.enhancementLevel} ` : ''}${baseLabel}${rolled.isCorrupted ? ' (Corrupted)' : ''} [${rolled.rarity}]`
      : baseLabel;
    // Same role split as before: `itemId` is the drop, `consumableId` is null.
    return this.settle(
      { gold: 0, itemId: entry.itemId, affixIds: rolled ? [...rolled.affixIds] : [], isElixir: false, consumableId: null, rolled },
      label,
      `Found ${label}.`,
    );
  }

  /**
   * Rolls an elite's drop: a guaranteed gold BONUS, a rolled item with 1..2
   * affixes, and sometimes a consumable alongside.
   *
   * @param elite The elite that died.
   */
  rollEliteDrop(elite: FrontierLootEliteView): FrontierLootResult | null {
    if (this.disposed) return null;

    // ── Gold BONUS ──────────────────────────────────────────────────────
    // The base per-kill award was already paid by the economy service, which is
    // not elite-gated. This range is what an elite pays ON TOP of that.
    const goldSpan = FRONTIER_ELITE_GOLD_MAX - FRONTIER_ELITE_GOLD_MIN + 1;
    const goldRoll = FRONTIER_ELITE_GOLD_MIN + Math.floor(engineRandom.next() * goldSpan);

    // One drop in four is an elixir instead of gear.
    const isElixir = engineRandom.next() < 0.25;
    // Weighted, not a flat index into the table. The table is 26 rows now, and a
    // uniform roll would make the stone hammer exactly as likely as the pistol —
    // which is not a pool, it is a lottery that ignores what the player wants.
    const baseItemId = rollEliteDropItemId(() => engineRandom.next())
      ?? FRONTIER_ELITE_DROP_TABLE[0]?.itemId
      ?? null;

    const itemId = isElixir ? FRONTIER_REFINEMENT_ELIXIR_ID : baseItemId;
    this.eliteDrops += 1;

    // An empty drop table is a configuration error, not a gameplay outcome, and
    // it must never read as "the roll failed". The gold still pays, and the
    // message names the cause instead of blaming a full pack.
    if (!itemId) {
      if (!this.deferGrant) {
        this.ports.grantGold(goldRoll);
        this.ports.notify?.('Elite champion: the drop table is empty.', 6);
      }
      return { gold: goldRoll, itemId: null, affixIds: [], label: '', consumableId: null, pending: null, rolled: null };
    }

    // ── Full seeded roll (GAS rarity/affixes + D2 BASE affixes + +level/corruption/identity) ──
    // Gear gets the complete marketable roll; an elixir has no weapon/identity roll.
    const rolled = !isElixir && isRollableFrontierGear(itemId)
      ? rollFrontierGearPayload(itemId, 'elite', () => engineRandom.next(), 0x454c4954)
      : null;

    // D2 affixes applied as character BASE stats on pickup (preserved). For a
    // rolled gear drop the roller produced them; for non-rollable/legacy fall back
    // to the original 1..2 D2 roll so behavior never regresses.
    let appliedAffixes: readonly FrontierLootAffixId[] = [];
    if (isElixir) {
      appliedAffixes = [];
    } else if (rolled) {
      appliedAffixes = rolled.affixIds;
      this.affixesRolled += rolled.affixIds.length + rolled.gasAffixes.length;
    } else {
      const affixes = rollLootAffixes(() => engineRandom.next());
      appliedAffixes = affixes.ids;
      this.affixesRolled += affixes.ids.length;
    }

    const d2Suffix = appliedAffixes.map((id) => FRONTIER_LOOT_AFFIXES[id].label).join(' ');
    const plus = rolled && rolled.enhancementLevel > 0 ? `+${rolled.enhancementLevel} ` : '';
    const corrupt = rolled?.isCorrupted ? ' (Corrupted)' : '';
    const rarityTag = rolled ? ` [${rolled.rarity}]` : '';
    const baseName = humaniseItemId(itemId);
    const label = isElixir
      ? 'refinement elixir'
      : `${plus}${baseName}${d2Suffix ? ` ${d2Suffix}` : ''}${corrupt}${rarityTag}`;

    // ── Consumable, INDEPENDENT of the item roll ─────────────────────────
    let consumableId: string | null = null;
    if (engineRandom.next() < FRONTIER_ELITE_CONSUMABLE_CHANCE) {
      consumableId = rollConsumableId(() => engineRandom.next());
    }

    return this.settle(
      { gold: goldRoll, itemId, affixIds: appliedAffixes, isElixir, consumableId, rolled },
      label,
      consumableId !== null
        ? `Elite champion: ${goldRoll} gold, a ${label}, and a ${humaniseItemId(consumableId)}.`
        : isElixir
          ? `Elite champion: ${goldRoll} gold and a refinement elixir.`
          : `Elite champion: ${goldRoll} gold and a ${label}.`,
    );
  }
}
