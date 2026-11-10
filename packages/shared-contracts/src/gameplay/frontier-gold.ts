/**
 * Gold is FIVE ids, and both sides of the wire have to agree on which five.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * The vocabulary used to be written out twice — `GOLD_ITEM_IDS` in
 * `server/src/data/itemCatalog.ts` and again, mirrored, in
 * `client/src/4-runtime/runtime/coordinators/AureliaEconomyService.ts` — with a
 * third copy of the single literal `gold_coin` in
 * `client/src/2-systems/gameplay/systems/inventory/ToolbarSystem.ts`, which could
 * not reach the 4-runtime service without breaking the layer order.
 *
 * Both catalogues said, in as many words, that they must stay in step and that
 * nothing enforced it. That is the shape AGENTS.md §3 calls a docblock asserting
 * a guarantee the code never provides, and it is worse than no comment: a comment
 * that says "this is enforced elsewhere" reads as evidence during review. It was
 * not enforced anywhere. It was enforced by the two lists happening to be equal,
 * which is not a property, it is a coincidence with a long life.
 *
 * The fix is structural rather than louder. There is now one list, both sides
 * import it, and `test/shared/frontierGoldVocabulary.test.ts` fails if the two
 * ever resolve to different arrays. A comment cannot rot; a missing export can.
 *
 * WHY A LIST AND NOT A PREFIX TEST
 * --------------------------------
 * `startsWith('gold')` would admit `goldsmith_contract`, which is a quest item
 * and not a wage. Spelled out, deliberately.
 *
 * WHY FIVE AND NOT ONE
 * --------------------
 * The server's `FrontierLootTable` pays ONLY the tiered ids — `gold_coin`
 * appears in no drop table at all:
 *
 *   gold_small  weight 55   3-12      loot_low
 *   gold_medium weight 45   8-30      loot_low / loot_mid
 *   gold_large  weight 40   25-90     loot_mid / loot_high
 *   gold_elite  weight 30   100-400   loot_high / loot_elite
 *
 * They exist so a per-tier quantity fits in one weighted row. They are NOT four
 * currencies. The server has always summed all five (`GoldBalance.getGoldBalance`)
 * because a balance counting only `gold_coin` reads ZERO for a player holding 400
 * elite gold — the most valuable money in the game.
 *
 * THE SPLIT BRAIN THIS CAUSED, since it is the reason to be careful
 * -----------------------------------------------------------------
 * The client used to read `countItem('gold_coin')` and nothing else. In
 * singleplayer that was merely harmless: no client loot table names a tiered id,
 * so nothing could ever produce one. In MULTIPLAYER it was a split brain on one
 * balance — the server credited `gold_elite` into the grid and priced that
 * player correctly, while the client HUD read `GOLD 0`, every vendor row said
 * "Need more gold", and the gold throw silently did nothing. Two numbers, never
 * agreeing, and the wrong one was the one on screen.
 *
 * WHAT IS *NOT* HERE, DELIBERATELY
 * --------------------------------
 * The DRAIN ORDER (`gold_coin` first) is a client-side UI decision and stays in
 * `AureliaEconomyService`. A membership list cannot express an order, and
 * re-deriving one from a list is how an ordering requirement quietly becomes a
 * default. Per-item stack caps stay in the two item catalogues, which own them.
 */

/** The denomination the client pays and drains first: the plain coin. */
export const GOLD_ITEM_ID = 'gold_coin';

/**
 * Every id that counts as gold.
 *
 * FIVE entries, and the count is load-bearing: a test asserts that every id here
 * exists in the server's `ITEM_CATALOG`, so adding an id to this list without
 * adding the item fails loudly rather than reading a player as broke.
 *
 * The first entry is `GOLD_ITEM_ID` rather than a restated literal, because
 * `ToolbarSystem` needs the single denomination and the list needs it too, and
 * two literals that are meant to be the same value is the exact thing this file
 * exists to delete.
 */
export const GOLD_ITEM_IDS: readonly string[] = [
  GOLD_ITEM_ID,
  'gold_small',
  'gold_medium',
  'gold_large',
  'gold_elite',
];

/** Fast membership test for the set above. */
const GOLD_ITEM_ID_SET: ReadonlySet<string> = new Set(GOLD_ITEM_IDS);

/**
 * Is this item id money?
 *
 * On the server this decides whether a balance counts a row; in the client it
 * decides whether the HUD, the vendor buy/sell guards and the gold throw treat an
 * item as currency. One implementation, so those three can never disagree about
 * what "gold" means — which is how a player ends up holding money the shop will
 * not accept.
 */
export function isGoldItemId(itemId: string): boolean {
  return GOLD_ITEM_ID_SET.has(itemId);
}

/**
 * The throwable gold-bag TOOL item id (not currency).
 *
 * Shared so toolbar/runtime wiring cannot drift from the catalog item id.
 * Gold currency is `GOLD_ITEM_ID`/`GOLD_ITEM_IDS`; this is the inventory tool a
 * player clicks/holds to throw gold from their balance.
 */
export const GOLD_BAG_ITEM_ID = 'gold_bag';