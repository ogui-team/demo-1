/**
 * FrontierQuestContent — the Aurelia frontier's authored quests.
 *
 * WHY CONTENT LIVES APART FROM THE SYSTEM
 * --------------------------------------
 * The quest RUNTIME knows the shapes in `QuestContracts` and nothing about
 * Aurelia. This file is the only place that knows the frontier has ten zones, a
 * Sunwell bounty board and a weaponsmith who takes a thousand-and-a-half gold.
 * Re-tuning the kill ladder is an edit here and cannot break the progression
 * rules, because the rules are not in this file.
 *
 * WHY THIS LIVES IN SHARED-CONTRACTS (moved 2026-10-02 from the client)
 * ---------------------------------------------------------------------
 * Quests became SERVER-AUTHORITATIVE. The server adjudicates acceptance,
 * progress and payout, so the server has to know what the quests ARE — and the
 * alternative was a second copy of this table in `server/src`, which is the
 * duplication this project already suffers from on the plus-band table, the item
 * catalogs and the gold vocabulary.
 *
 * The client import path survives as a re-export shell, so no existing importer
 * had to change.
 *
 * THE TWO KINDS OF QUEST, AND WHY THEY BEHAVE DIFFERENTLY
 * ------------------------------------------------------
 * The kill ladder is a `once` chain: rung `n` opens when rung `n - 1` was
 * claimed. The daily is `chains: false`, which means it is never gated — that is
 * deliberate and it is the point of having both. A player who finishes the ladder
 * has nothing left to do but dailies, and a player who is stuck on rung 3 has a
 * daily to run meanwhile. Gating the daily behind the ladder would remove the one
 * quest that is always available.
 *
 * THE LADDER SHAPE
 * ---------------
 * 50 / 500 / 1000 is the shape the request asked for, and it is deliberately
 * NOT geometrically spaced. The jump from 50 to 500 is ten times; 500 to 1000 is
 * two. That is intentional — the first rung is a tutorial, the second is a
 * session, the third is a reason to come back tomorrow. Even spacing would make
 * all three feel like the same chore at different sizes.
 *
 * NO GOLD ON THE LADDER, DELIBERATELY
 * ----------------------------------
 * The ladder pays items and weapon steps, not gold. Gold is the currency the
 * daily spends, so a ladder that paid it would be paying the player in the one
 * thing the player needs in order to keep doing dailies — which is a treadmill
 * with a visible price tag rather than a reward.
 */

import type { QuestDefinition } from './quest-contracts';

/** The bounty board NPC that hands out the kill ladder. */
export const SUNWELL_BOARD_NPC_ID = 'npc_sunwell_bounty_board';

/** The weaponsmith who takes gold and gives weapon progression. */
export const SUNWELL_SMITH_NPC_ID = 'npc_sunwell_smith';

/**
 * The daily's price, in this economy's units.
 *
 * THE NUMBER IS DERIVED, NOT CHOSEN
 * ---------------------------------
 * `AURELIA_GOLD_DROPS` pays 8 (decay-husk), 11 (canopy-stalker) and 14 (rot-mask)
 * per kill — about 11 average. 1,500 is therefore roughly 135 kills: a session's
 * worth of frontier work, a day of play rather than a week.
 *
 * If the intent really is a Silkroad-scaled 10,000, the thing to change is
 * `AURELIA_GOLD_DROPS`, not this constant: gold drops would need to go up by
 * roughly 7x before 10,000 is a daily rather than a career goal.
 *
 * The daily is charged by the VENDOR, not by this quest. The quest shapes have no
 * concept of a cost, only a reward, and putting one in would mean a second
 * payment path with its own idea of who may pay.
 */
export const DAILY_WEAPON_STEP_PRICE_GOLD = 1_500;

/**
 * The refinement elixir the daily pays out with.
 *
 * Named here so the daily's reward row and the ladder's higher rungs cannot
 * disagree about which item is the frontier's weapon-upgrade currency.
 *
 * EXISTS IN BOTH ITEM CATALOGS as of 2026-10-02. It did not used to: the client
 * `FALLBACK_ITEM_CATALOG` had it and the server catalog did not, so a
 * server-authoritative payout of this reward was refused by `creditItem` with
 * `Unknown item id` — the same silent failure fourteen loot ids suffered.
 */
export const FRONTIER_REFINE_ELIXIR_ID = 'frontier_elixir';
/** Compat alias used by loot/runtime code; same id as the refinement elixir. */
export const FRONTIER_REFINEMENT_ELIXIR_ID = FRONTIER_REFINE_ELIXIR_ID;

// ─────────────────────────────────────────────────────────────────────────────
// REWARD IDS AND COUNTS ARE CHECKED AGAINST THE REAL CATALOG
//
// Two catalogs exist and they are not identical: `server/src/data/itemCatalog.ts`
// and the client's `FALLBACK_ITEM_CATALOG` in `InventoryGridManager`. Only an id
// present in BOTH can be granted in a connected session, because the payout goes
// through the server inventory. Every id below was read out of the client table
// and `QuestSystem.test.ts` asserts both their existence and their `maxStack`, so
// the next id added here cannot reintroduce an ungrantable reward.
//
// The stacks are small and deliberate: `health_potion_sm` and `health_small` cap
// at 3, `stim_pack` at 4, `frontier_elixir` at 20.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Kill ladder.
 *
 * `chains: true` on every rung, and tiers 0..3, so rung 1 unlocks on rung 0
 * being CLAIMED. `enemyFamily: null` on the lower rungs: a player who has not
 * learned the zone rosters should not be told a quest failed because they killed
 * the wrong kind of mob.
 */
export const FRONTIER_KILL_LADDER: readonly QuestDefinition[] = [
  {
    id: 'frontier_kill_50',
    title: 'Bounty: 50 Slain',
    summary: 'The board pays out for bodies. Fifty of them, any breed.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: true,
    tier: 0,
    objectives: [{ kind: 'kill', enemyFamily: null, required: 50 }],
    rewards: {
      gold: 0,
      // `health_potion_sm`, maxStack 3 — one full stack, no more.
      items: [{ itemId: 'health_potion_sm', count: 3 }],
      weaponPlusTierSteps: 0,
      xp: 50,
    },
  },
  {
    id: 'frontier_kill_500',
    title: 'Bounty: 500 Slain',
    summary: 'The board has stopped asking. Just bring the count.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: true,
    tier: 1,
    objectives: [{ kind: 'kill', enemyFamily: null, required: 500 }],
    rewards: {
      gold: 0,
      items: [
        { itemId: 'stim_pack', count: 4 },
        { itemId: 'health_small', count: 2 },
      ],
      weaponPlusTierSteps: 1,
      xp: 100,
    },
  },
  {
    id: 'frontier_kill_1000',
    title: 'Bounty: 1000 Slain',
    summary: 'A thousand dead in one frontier. The board stops counting after this.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: true,
    tier: 2,
    objectives: [{ kind: 'kill', enemyFamily: null, required: 1000 }],
    rewards: {
      gold: 0,
      items: [
        { itemId: 'health_potion_sm', count: 3 },
        { itemId: 'stim_pack', count: 4 },
        { itemId: FRONTIER_REFINE_ELIXIR_ID, count: 1 },
      ],
      weaponPlusTierSteps: 2,
      xp: 150,
    },
  },
  {
    id: 'frontier_kill_mid_1000',
    title: 'Bounty: 1000 Stalkers',
    summary:
      'Not any mob — a thousand of the Old Growth breed. They come out of the '
      + 'deepwood and the marsh, so this one is a walk as much as a fight.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: true,
    tier: 3,
    // The filter the lower rungs deliberately do not have. By this point the
    // player has killed a thousand of anything and knows what a stalker looks
    // like, so the constraint is a destination rather than a surprise.
    //
    // RETARGETED 2026-10-02 from `canopy-stalker` to `pack_common_mid`.
    //
    // `canopy-stalker` is a CLIENT zone-roster variant. The server has never
    // heard of it: `AURELIA_SPAWN_ZONES[].roster` is read by the client's spawn
    // evaluator and skipped entirely by `_armFrontierPackZones`, which maps zone
    // geometry and tier only. Server mobs carry an `archetypeId`
    // (`pack_common_low` / `_mid` / `_high` / `pack_elite`) chosen by tier, so a
    // quest filtering on `canopy-stalker` could never be advanced by anything the
    // server does. It would have sat at 0/1000 forever with no error anywhere —
    // the same dead-objective class a quest with an empty `npcId` is refused for,
    // reached by a different road.
    //
    // `pack_common_mid` is labelled "Old Growth Stalker" in `PACK_ARCHETYPES`, so
    // the flavour survives and the target is one the authority can actually
    // produce. Both spellings of the family vocabulary are accepted by
    // `resolveQuestEnemyFamily`, because the singleplayer path still speaks
    // variant ids and the multiplayer path speaks archetype ids.
    objectives: [{ kind: 'kill', enemyFamily: 'pack_common_mid', required: 1000 }],
    rewards: {
      gold: 0,
      items: [
        { itemId: 'stim_pack', count: 4 },
        { itemId: 'health_small', count: 2 },
        { itemId: FRONTIER_REFINE_ELIXIR_ID, count: 2 },
      ],
      weaponPlusTierSteps: 3,
      xp: 200,
    },
  },
];

/**
 * The daily.
 *
 * Not a kill count — the ladder already measures that — but a daily errand at the
 * smith's. The objective is a VISIT, which is the honest shape for it: the player
 * walks to the smith and talks to him, and that is the whole requirement. An
 * earlier draft made this `kill: 1`, which would have made the daily demand a
 * corpse as its price for a conversation.
 *
 * The gold is NOT paid by this quest. The smith takes it through the vendor path
 * (`AureliaVendorEntry`, priced from `DAILY_WEAPON_STEP_PRICE_GOLD`), and the
 * quest rewards the step itself. Splitting it that way keeps one owner per
 * number: the price is the vendor's, the reward is the quest's, and neither has
 * to trust the other's copy.
 *
 * THE REWARD IS THE EXISTING ELIXIR, NOT A NEW "UPGRADE STONE" ITEM
 * ----------------------------------------------------------------
 * "A level-up stone" was the request, and the thing already exists:
 * `frontier_elixir` ("Refinement Elixir") is described in the catalog as
 * "Consumed by the smith when attempting a +roll", maxStack 20, and
 * `FrontierAlchemySystem` already spends it on every refinement attempt. That IS
 * the frontier's weapon-upgrade currency, and it is what the daily pays in.
 *
 * The quest also grants a plus-tier STEP directly, so a player who has no elixir
 * to spend still feels the daily. That is the belt to the elixir's braces: the
 * elixir is the durable currency the smith takes, the step is today's consolation.
 *
 * `chains: false` is what makes the daily the one quest that is always open — see
 * the header.
 */
export const FRONTIER_DAILY: readonly QuestDefinition[] = [
  {
    id: 'frontier_daily_smith',
    title: "Smith's Errand",
    summary:
      'The smith sets aside one commission a day. Pay him, and an elixir and a '
      + 'step go into whatever you are carrying.',
    giverNpcId: SUNWELL_SMITH_NPC_ID,
    cadence: 'daily',
    // The daily is the one quest that is never behind a ladder rung.
    chains: false,
    tier: 0,
    objectives: [{ kind: 'visit', npcId: SUNWELL_SMITH_NPC_ID, required: 1 }],
    rewards: {
      gold: 0,
      items: [{ itemId: FRONTIER_REFINE_ELIXIR_ID, count: 1 }],
      weaponPlusTierSteps: 1,
      xp: 75,
    },
  },
];

/** Everything the frontier offers, in board order. */
/**
 * The floating-island proof of concept: climb to the Skyclasp waypoint.
 *
 * A isit objective against the island's own obelisk rather than a kill,
 * because what is being proved is that a player can REACH a place the height
 * function puts in the air. A kill count would pass whether or not the island
 * was reachable, which is the one property this quest exists to demonstrate.
 *
 * chains: false and 	ier: 0 keep it out of the ladder: it is a one-off, and
 * gating it behind a rung would hide the very thing it proves.
 */
export const FRONTIER_ISLAND_PROBE: readonly QuestDefinition[] = [
  {
    id: 'quest_skyclasp_ascent',
    title: 'The Sunspire Ascent',
    summary:
      'A rock hangs above the eastern downs with an obelisk on its back. '
      + 'Find a way up, and stand where it stands.',
    giverNpcId: 'skyclasp_warden',
    cadence: 'once',
    chains: false,
    tier: 0,
    objectives: [{ kind: 'visit', npcId: 'skyclasp_warden', required: 1 }],
    rewards: {
      gold: 120,
      items: [{ itemId: 'charm_ancient_sigil', count: 1 }],
      weaponPlusTierSteps: 0,
      xp: 250,
    },
  },
];

/**
 * Castle King quest chain — gated behind meeting the King at Castle Gate.
 *
 * Tier 0: meet the King (visit objective at Castle Gate).
 * Tier 1: supply the caravan (kill 50 mobs to gather provisions, then visit the King to deliver).
 * Once tier 1 is claimed, the King authorises caravan departures — the caravan
 * start command is refused until this quest is claimed.
 *
 * chains: true on both rungs, so the King's quest opens only after the player
 * has walked to Castle Gate and spoken to him.
 */
export const CASTLE_KING_QUESTS: readonly QuestDefinition[] = [
  {
    id: 'frontier_meet_the_king',
    title: 'An Audience with the King',
    summary:
      'The bounty board says the King holds court at Castle Gate. Walk to the castle '
      + 'and introduce yourself — he decides who may travel the caravan road.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: true,
    tier: 0,
    objectives: [{ kind: 'visit', npcId: 'npc_castle_king', required: 1 }],
    rewards: {
      gold: 100,
      items: [{ itemId: 'health_potion_sm', count: 1 }],
      weaponPlusTierSteps: 0,
      xp: 100,
    },
  },
  {
    id: 'frontier_supply_the_caravan',
    title: 'Provisions for the Road',
    summary:
      "The King's wagon needs supplies before it can leave. Kill fifty of the "
      + "frontier's beasts to stock the larder, then return to the King with "
      + "proof of your hunt.",
    giverNpcId: 'npc_castle_king',
    cadence: 'once',
    chains: true,
    tier: 1,
    objectives: [
      { kind: 'kill', enemyFamily: null, required: 50 },
      { kind: 'visit', npcId: 'npc_castle_king', required: 1 },
    ],
    rewards: {
      gold: 200,
      items: [{ itemId: 'stim_pack', count: 2 }],
      weaponPlusTierSteps: 1,
      xp: 200,
    },
  },
];

/**
 * Town NPC quests — Castle Guard and Sunwell Merchant hand out small jobs
 * that teach the player the waypoint network and the caravan route.
 *
 * chains: false on both — they are side content, not gated behind the King.
 */
export const TOWN_NPC_QUESTS: readonly QuestDefinition[] = [
  {
    id: 'frontier_guard_introduction',
    title: 'The Gates Keep Watch',
    summary:
      'The Castle Guard stands at the keep\'s gates and has seen every '
      + 'traveler who has passed through. Report to him and learn what '
      + 'lies beyond the walls.',
    giverNpcId: 'npc_castle_guard',
    cadence: 'once',
    chains: false,
    tier: 0,
    objectives: [{ kind: 'visit', npcId: 'npc_castle_guard', required: 1 }],
    rewards: {
      gold: 50,
      items: [{ itemId: 'health_potion_sm', count: 1 }],
      weaponPlusTierSteps: 0,
      xp: 75,
    },
  },
  {
    id: 'frontier_merchant_supplies',
    title: "Sunwell's Provisions",
    summary:
      'The Sunwell Merchant trades at the meadow, near the bounty board. '
      + 'He keeps a ledger of every caravan that has passed and knows '
      + 'which waypoints are safe to rest at.',
    giverNpcId: 'npc_sunwell_merchant',
    cadence: 'once',
    chains: false,
    tier: 0,
    objectives: [{ kind: 'visit', npcId: 'npc_sunwell_merchant', required: 1 }],
    rewards: {
      gold: 60,
      items: [{ itemId: 'stim_pack', count: 1 }],
      weaponPlusTierSteps: 0,
      xp: 85,
    },
  },
];

/** Everything the frontier offers, in board order. */
export const FRONTIER_QUESTS: readonly QuestDefinition[] = [
  ...FRONTIER_KILL_LADDER,
  ...FRONTIER_DAILY,
  ...FRONTIER_ISLAND_PROBE,
  ...CASTLE_KING_QUESTS,
  ...TOWN_NPC_QUESTS,
];

/**
 * A kill an enemy family name maps to.
 *
 * A family that a mob does not have must become `null`, NOT an unmatched string:
 * an unmatched string means a quest whose target can never be advanced, and the
 * player sees a bar that sits at zero forever with nothing explaining it.
 *
 * TWO VOCABULARIES, DELIBERATELY (2026-10-02)
 * -----------------------------------------
 * The client spawns mobs from a zone ROSTER and names them by variant
 * (`decay-husk`). The server simulates its own pack and names them by ARCHETYPE
 * (`pack_common_mid`) — `_armFrontierPackZones` never reads the roster, so the
 * two sides genuinely do not share a name for the same creature.
 *
 * Both are accepted, and NEITHER is translated into the other. A translation
 * table would have to claim `pack_common_mid` and `canopy-stalker` are the same
 * mob, and they are not: the archetype is chosen by zone tier, so a
 * `pack_common_mid` can spawn in a zone whose roster lists only husks.
 * Translating would make a server quest count client kills it never saw.
 *
 * A consumer must therefore match against the vocabulary IT produces. The
 * `enemyFamily: null` rungs match either way, which is why three of the four
 * ladder rungs were never affected by this split.
 */
export const FRONTIER_CLIENT_ENEMY_FAMILIES: readonly string[] = [
  'decay-husk',
  'canopy-stalker',
  'rot-mask',
];

/** Archetypes the SERVER pack can spawn, from `PACK_ARCHETYPES`. */
export const FRONTIER_SERVER_ENEMY_FAMILIES: readonly string[] = [
  'pack_common_low',
  'pack_common_mid',
  'pack_common_high',
  'pack_elite',
];

export function resolveQuestEnemyFamily(family: string | null | undefined): string | null {
  if (typeof family !== 'string' || family.length === 0) return null;
  if (FRONTIER_CLIENT_ENEMY_FAMILIES.includes(family)) return family;
  if (FRONTIER_SERVER_ENEMY_FAMILIES.includes(family)) return family;
  console.warn(
    `[FrontierQuestContent] '${family}' is neither a frontier client variant nor a `
    + 'server pack archetype; counting it as any mob rather than as an unreachable target.',
  );
  return null;
}