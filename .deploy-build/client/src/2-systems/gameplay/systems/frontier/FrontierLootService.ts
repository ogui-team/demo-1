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
  FRONTIER_CONSUMABLE_DROP_TABLE_IDS,
  FRONTIER_ELITE_DROP_TABLE,
  FRONTIER_ELITE_DROP_TABLE_IDS,
  FRONTIER_ELITE_GOLD_MAX,
  FRONTIER_ELITE_GOLD_MIN,
  FRONTIER_LOOT_AFFIXES,
  FRONTIER_TRASH_DROP_CHANCE,
  getLootDamageBonus,
  rollConsumableId,
  rollEliteDropItemId,
  rollLootAffixes,
  type FrontierLootAffixId,
} from './FrontierLootContract';

/** The inventory item id for the refinement elixir, matching the vendor stock. */
export const FRONTIER_REFINEMENT_ELIXIR_ID = 'frontier_elixir';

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
   * is a single low-chance consumable and nothing else.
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
      gold: 0, itemId: null, affixIds: [], label: '', consumableId: null, pending: null,
    };
    if (engineRandom.next() >= FRONTIER_TRASH_DROP_CHANCE) return nothing;
    const consumableId = rollConsumableId(() => engineRandom.next());
    if (!consumableId) return nothing;

    this.trashDrops += 1;
    // The label is humanised because it reaches the player in a notification and
    // in a ground-drop prompt. The service has no catalog to read a proper label
    // from — the ids live in the grid catalog, and reaching across into it from a
    // loot roll would couple this system to the inventory's storage. `ammo_12ga`
    // un-humanised reads as a filename; as "ammo 12ga" it at least reads as an
    // object.
    const label = humaniseItemId(consumableId);
    // `consumableId` is null HERE, and that is the whole point.
    //
    // `itemId` and `consumableId` are two different ROLES — "the drop" and "a
    // consumable paid alongside the drop" — and `settle` pays out both. An earlier
    // version of this method put the same id in both fields, because the result
    // type wanted a `consumableId` and the id was already to hand. The effect was
    // a silent double: every husk kill granted TWO of whatever it dropped, and
    // nothing reported it, because `addItem` returning a larger stack count is
    // indistinguishable from success.
    //
    // A husk's whole drop is one consumable. There is no second one.
    return this.settle(
      { gold: 0, itemId: consumableId, affixIds: [], isElixir: false, consumableId: null },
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

    // ── Item, 1..2 affixes ──────────────────────────────────────────────
    const affixes = rollLootAffixes(() => engineRandom.next());
    this.affixesRolled += affixes.ids.length;

    // One drop in four is an elixir instead of gear. Rolled AFTER the affixes
    // so the affix roll is never wasted: if the elixir wins, the affixes are
    // simply not used, and the next gear drop rolls fresh.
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
      return { gold: goldRoll, itemId: null, affixIds: [], label: '', consumableId: null, pending: null };
    }

    // An elixir has no weapon for affixes to sit on, so they are dropped rather
    // than applied — the same rule the immediate path always used.
    const appliedAffixes = isElixir ? [] : affixes.ids;
    const suffix = isElixir
      ? ''
      : affixes.ids.map((id) => FRONTIER_LOOT_AFFIXES[id].label).join(' ');
    const label = suffix.length > 0 ? `${itemId} ${suffix}` : itemId;

    // ── Consumable, INDEPENDENT of the item roll ─────────────────────────
    // Rolled after the item so a full pack cannot swallow it silently, and
    // carried in the SAME pending payload — a ground drop that showed the war
    // scythe and quietly dropped the bandage would be a worse bug than the full
    // pack was.
    let consumableId: string | null = null;
    if (engineRandom.next() < FRONTIER_ELITE_CONSUMABLE_CHANCE) {
      consumableId = rollConsumableId(() => engineRandom.next());
    }

    return this.settle(
      { gold: goldRoll, itemId, affixIds: appliedAffixes, isElixir, consumableId },
      label,
      consumableId !== null
        ? `Elite champion: ${goldRoll} gold, a ${label}, and a ${humaniseItemId(consumableId)}.`
        : isElixir
          ? `Elite champion: ${goldRoll} gold and a refinement elixir.`
          : `Elite champion: ${goldRoll} gold and a ${label}.`,
    );
  }
}
