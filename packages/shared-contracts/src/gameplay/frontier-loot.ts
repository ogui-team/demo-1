/**
 * Frontier loot — the affix identity both sides of the wire must agree on.
 *
 * WHY THIS IS HERE AND NOT IN `frontier-pack.ts`
 * ---------------------------------------------
 * `frontier-pack.ts` holds the data both sides read to SIMULATE and DRAW the same
 * world. This holds the data both sides must agree on to mean the same THING: which
 * affix exists, and which bit stands for it. The distinction matters — an affix's
 * EFFECT (which attribute it moves, by how much) stays client-side in
 * `FrontierLootContract.ts`, because only the client applies attributes. What
 * crosses the wire is only ever the affix's identity.
 *
 * WHY IT IS HERE AT ALL
 * ---------------------
 * Because the drop roll is going to move to the server, and a server-side roll needs
 * to know the universe. Until then the client owns the roll
 * (`FrontierLootService.ts` → `rollLootAffixes`), which means a player can walk away
 * from a drop and reroll it — the exact failure `FrontierLootDrop.enhancementLevel`
 * documents at length and then does nothing about.
 *
 * WHY A BIT MASK AND NOT THE STRINGS
 * ----------------------------------
 * There are exactly six affixes and `rollLootAffixes` draws without replacement
 * (`pool.splice`), so an affix set is a SUBSET of a six-element universe. That is
 * six bits — one byte — and it is lossless, order-independent, and needs no
 * dictionary to decode on the server. The string form costs up to ~100 bytes of JSON
 * per drop for the same information.
 *
 * Note that this is a better answer than the `BigUint64` the audit originally
 * proposed: a u64 for "type, rarity, affixes, socket" spends eight bytes to carry
 * six bits of affix, and over JSON a BigUint64 is a string, not a number, so it buys
 * nothing on the wire this project actually has.
 *
 * BIT ORDER IS PERMANENT
 * ----------------------
 * Appending is safe. Reordering or removing is not: a mask written by one build and
 * read by another would silently decode a different affix set, which is worse than a
 * version mismatch because nothing would report it. `isFrontierLootAffixId` and the
 * unknown-bit tolerance in `decodeFrontierAffixMask` exist so a NEW affix in a NEW
 * build degrades to "the affixes this build knows about" instead of corrupting the
 * ones it does.
 */

/**
 * The affix universe, in bit order.
 *
 * Do not reorder, do not remove. Append only.
 */
export const FRONTIER_LOOT_AFFIX_IDS = [
  'of_the_ox',
  'of_the_falcon',
  'of_the_bear',
  'of_the_owl',
  'of_the_fox',
  'of_the_lion',
] as const;

export type FrontierLootAffixId = (typeof FRONTIER_LOOT_AFFIX_IDS)[number];

/** How many affixes fit, i.e. how wide a mask may be. Six today. */
export const FRONTIER_LOOT_AFFIX_COUNT = FRONTIER_LOOT_AFFIX_IDS.length;

/**
 * The bit of an affix, or -1.
 *
 * A lookup in the tuple rather than a `{ id: bit }` map, on purpose. A map keyed by
 * save-file input is a prototype hole waiting to happen — `isFrontierLootAffixId('toString')`
 * is the test that pins this down — whereas `indexOf` compares values and cannot be
 * fooled by anything on `Object.prototype`. Six entries make the linear scan free, and
 * it removes the cast a typed `Record` would have needed.
 */
function affixBit(id: string): number {
  return (FRONTIER_LOOT_AFFIX_IDS as readonly string[]).indexOf(id);
}

/**
 * Is this a known affix?
 *
 * The wire and the save file are both untrusted, and the client already applies this
 * rule where it reads a metadata bag ("filter unknown ids rather than rejecting the
 * whole item", `FrontierLootContract.ts`). Kept here so the server applies the same one.
 */
export function isFrontierLootAffixId(value: unknown): value is FrontierLootAffixId {
  return typeof value === 'string' && affixBit(value) !== -1;
}

/**
 * Pack affix ids into a mask. Unknown ids are dropped rather than throwing, for the
 * same reason `isFrontierLootAffixId` exists — one bad id must not cost the whole item.
 * Duplicate ids collapse, which is lossless here because the set cannot contain one.
 */
export function encodeFrontierAffixMask(ids: readonly FrontierLootAffixId[]): number {
  let mask = 0;
  for (const id of ids) {
    const bit = affixBit(id);
    if (bit !== -1) mask |= 1 << bit;
  }
  return mask;
}

/**
 * Unpack a mask. Bits outside the universe are ignored, so a mask from a newer build
 * yields the affixes this build understands instead of nonsense.
 */
export function decodeFrontierAffixMask(mask: number): FrontierLootAffixId[] {
  if (!Number.isFinite(mask) || mask <= 0) return [];
  const ids: FrontierLootAffixId[] = [];
  for (let bit = 0; bit < FRONTIER_LOOT_AFFIX_COUNT; bit += 1) {
    if ((mask & (1 << bit)) !== 0) ids.push(FRONTIER_LOOT_AFFIX_IDS[bit]);
  }
  return ids;
}

/**
 * How many affixes a rolled item gets. A flat range, NOT per loot tier.
 *
 * This is the client's existing tuning, moved here verbatim rather than redesigned —
 * the loot tables have no rarity-to-affix-count mapping today, and inventing one would
 * be a difficulty change dressed up as a refactor. When the drop roll moves
 * server-side this is the number that keeps the distribution identical to what the
 * client produces on its own.
 */
export const FRONTIER_LOOT_MIN_AFFIXES = 1;
export const FRONTIER_LOOT_MAX_AFFIXES = 2;

/**
 * Roll an affix mask, drawing without replacement.
 *
 * Returns the mask, not ids: the caller decodes into whatever shape it stores. The
 * draw is a partial Fisher-Yates over at most `MAX - MIN + 1` picks, so the cost is
 * trivial and no array is allocated per call.
 *
 * `next` is the caller's RNG so this stays pure and testable, and so the server can
 * pass the same deterministic generator the rest of the pack simulation uses — which
 * is what makes a drop reproducible from its roll.
 *
 * The decoded order is BIT order, not draw order. Nothing depends on draw order
 * (`getLootDamageBonus` sums, `describeLootAffixes` joins), and bit order has the
 * better property that the same item always reads the same way.
 */
export function rollFrontierAffixMask(next: () => number): number {
  const span = FRONTIER_LOOT_MAX_AFFIXES - FRONTIER_LOOT_MIN_AFFIXES + 1;
  const count = FRONTIER_LOOT_MIN_AFFIXES + Math.floor(next() * span);

  const pool = [...FRONTIER_LOOT_AFFIX_IDS];
  let mask = 0;
  for (let index = 0; index < count && pool.length > 0; index += 1) {
    const pick = Math.floor(next() * pool.length);
    const [id] = pool.splice(pick, 1);
    if (id !== undefined) mask |= 1 << affixBit(id);
  }
  return mask;
}

/**
 * Item id prefixes that are gear an affix can sit on.
 *
 * The singleplayer rule is that an elixir has "no weapon for affixes to sit on" and the affixes are
 * dropped instead (`FrontierLootService.ts:370`). The server has to make the same decision or the
 * two modes disagree about what a drop is, so the predicate lives here.
 *
 * It is a PREFIX test against the id convention, not a lookup in the item catalog — the catalog is
 * client-side (`DataRegistry.ts`) and importing it into the server or duplicating it into
 * shared-contracts would be worse than the convention it reads. Gear is `weapon_*` / `armor_*` /
 * `tome_*` (tomes carry spell power/rolled identity and can bear affixes), and currency, ammo,
 * potions, runes and elixirs are none of those.
 *
 * A wrong answer here is visible rather than silent in one direction only: a consumable that wrongly
 * counts as gear gets affixes nobody can read, and gear that wrongly does not is an elite that drops
 * plain. `test/server/FrontierLootTable.test.ts` pins it against the real table.
 */
const AFFIXABLE_ITEM_PREFIXES = ['weapon_', 'armor_', 'tome_'] as const;

/**
 * The affixable prefixes, exported because the grind item classifier
 * (`frontier-items.ts`) has to agree with this predicate about what a
 * weapon and an armour are. One list, two consumers — a second copy
 * here would be the drift the drift tests exist to prevent.
 */
export const FRONTIER_AFFIXABLE_ITEM_PREFIXES = AFFIXABLE_ITEM_PREFIXES;

/** Can this item carry affixes? See the id-convention note above. */
export function isFrontierAffixableItem(itemId: string): boolean {
  return AFFIXABLE_ITEM_PREFIXES.some((prefix) => itemId.startsWith(prefix));
}

/**
 * What a drop carries once the server has rolled it.
 *
 * This is the shape `FrontierLootDrop` grows when the roll moves server-side; it is
 * declared here so both sides can be written against it before either one is changed.
 * `affixMask` rather than `affixes: string[]` because of the header above — and because
 * a drop is broadcast to every client, so this is the one loot field whose size is
 * multiplied by the player count.
 */
export interface FrontierLootDropRoll {
  /** Plus level rolled at death. Not the anvil roll — see `FrontierSmithRoll.ts`. */
  readonly enhancementLevel: number;
  /** Set when the roll produced a corrupted weapon. Blocks it at the gate. */
  readonly isCorrupted: boolean;
  /** `encodeFrontierAffixMask` of the rolled affix ids. */
  readonly affixMask: number;
  /** Which table produced this drop, so a rebuild does not guess. */
  readonly sourceTableId: string;
}