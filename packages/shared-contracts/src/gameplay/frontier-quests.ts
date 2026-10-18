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

/** The plant resource the meadow gather quest asks for. */
export const PLANT_X_RESOURCE_ID = 'plant_x';

/** The stone resource the castle repair quest asks for. */
export const CASTLE_REPAIR_RESOURCE_ID = 'castle_stone';

/** The meadow merchant who sells starter ammo and weapons. */
export const MEADOW_MERCHANT_NPC_ID = 'npc_meadow_merchant';

/** The castle soldier who gates the throne-room main quest. */
export const CASTLE_SOLDIER_NPC_ID = 'npc_castle_soldier';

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
    objectives: [{ kind: 'visit', npcId: 'skyclasp_obelisk', required: 1 }],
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
 * Welcome to the Meadow — first contact with the merchant.
 *
 * A trivial visit quest that points new players at the Meadow Merchant and
 * teaches the visit-objective shape before they tackle the gather quest.
 */
export const MEADOW_WELCOME_QUEST: readonly QuestDefinition[] = [
  {
    id: 'frontier_meet_the_merchant',
    title: 'Welcome to Sunwell Meadow',
    summary:
      'The merchant at the edge of the meadow has been expecting you. '
      + 'Introduce yourself and hear what the frontier needs.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 0,
    objectives: [{ kind: 'visit', npcId: MEADOW_MERCHANT_NPC_ID, required: 1 }],
    rewards: {
      gold: 25,
      items: [{ itemId: 'stim_pack', count: 1 }],
      weaponPlusTierSteps: 0,
      xp: 50,
    },
  },
];

/**
 * Meadow gather quest — dual-path gather.
 *
 * The meadow merchant asks for 50 plant X. Two paths pay into the same
 * gather objective:
 *   - foliage melee: walk up to a plant and strike it  -> gatherFoliage()
 *   - kill enemy: slay a mob that drops the resource   -> creditKillAsGather()
 *
 * Both call `questSystem.recordGather(playerId, PLANT_X_RESOURCE_ID, 1)`,
 * so a "collect N plant X" quest advances identically whichever path the player
 * chooses. The quest does not care how the resource was acquired — only that it
 * was.
 */
export const MEADOW_GATHER_QUEST: readonly QuestDefinition[] = [
  {
    id: 'frontier_gather_plant_x',
    title: 'Meadow Foraging',
    summary:
      'The merchant needs fifty stalks of plant X for the apothecary. Chop the '
      + 'foliage in the meadow, or bring him what the mobs drop — either path '
      + 'fills the sack.',
    giverNpcId: MEADOW_MERCHANT_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 0,
    objectives: [{ kind: 'gather', resourceId: PLANT_X_RESOURCE_ID, required: 50 }],
    rewards: {
      gold: 50,
      items: [{ itemId: 'health_potion_sm', count: 2 }],
      weaponPlusTierSteps: 0,
      xp: 100,
    },
  },
];

/**
 * Castle repair quest — flying red tower fragments.
 *
 * The castle soldier at Castle Gate reports red tower fragments that broke loose
 * and flew into the meadow. The player collects them (they drift, marked red) and
 * returns them. Once repaired, the King's throne-room main quest opens.
 */
export const CASTLE_REPAIR_QUEST: readonly QuestDefinition[] = [
  {
    id: 'frontier_castle_repair',
    title: 'Tower Repair',
    summary:
      'Red tower fragments broke loose above Castle Gate and fell into the meadow. '
      + 'Collect the drifting red pieces and bring them to the soldier so the tower '
      + 'can be rebuilt before the caravan road reopens.',
    giverNpcId: CASTLE_SOLDIER_NPC_ID,
    cadence: 'once',
    chains: true,
    tier: 0,
    objectives: [{ kind: 'gather', resourceId: CASTLE_REPAIR_RESOURCE_ID, required: 5 }],
    rewards: {
      gold: 100,
      items: [{ itemId: 'health_potion_sm', count: 1 }],
      weaponPlusTierSteps: 0,
      xp: 150,
    },
  },
];

/**
 * Sunspire warning — prove the island is reachable and hostile.
 *
 * A kill-plus-visit: thin the mobs around the base of Sunspire Isle, then stand
 * at the obelisk to confirm the summit is occupied. Gates nothing; exists to
 * give players a reason to walk the eastern downs.
 */
export const SUNSPIRE_WARNING_QUEST: readonly QuestDefinition[] = [
  {
    id: 'frontier_sunspire_warning',
    title: 'Sunspire Watch',
    summary:
      'Something is stirring on Sunspire Isle. Kill twenty of the beasts around '
      + 'its base, then stand at the obelisk and report back to the board.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 1,
    objectives: [
      { kind: 'kill', enemyFamily: null, required: 20 },
      { kind: 'visit', npcId: 'skyclasp_obelisk', required: 1 },
    ],
    rewards: {
      gold: 150,
      items: [{ itemId: 'charm_hunters_tooth', count: 1 }],
      weaponPlusTierSteps: 0,
      xp: 200,
    },
  },
];

/**
 * Willowmere watch — gather in the orchard zone.
 *
 * The orchard needs plant X for its apothecary, same as the meadow merchant.
 * A pure gather quest with no kill requirement, for players who prefer
 * harvesting to hunting.
 */
export const WILLOWMERE_WATCH_QUEST: readonly QuestDefinition[] = [
  {
    id: 'frontier_willowmere_watch',
    title: "Willowmere's Harvest",
    summary:
      "The orchard's apothecary needs plant X from the Willowmere folds. "
      + 'Gather ten stalks and bring them back.',
    giverNpcId: MEADOW_MERCHANT_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 0,
    objectives: [{ kind: 'gather', resourceId: PLANT_X_RESOURCE_ID, required: 10 }],
    rewards: {
      gold: 40,
      items: [{ itemId: 'health_potion_sm', count: 1 }],
      weaponPlusTierSteps: 0,
      xp: 80,
    },
  },
];

/**
 * Zone greeting quests — one visit per hub NPC, teaching the player that each
 * district has a person who knows something about it.
 *
 * Every zone NPC added to `AURELIA_NPCS` gets exactly one visit quest here, so
 * no NPC stands in the world without a reason to walk to them. The `giverNpcId`
 * is always the board (the player learns of the NPC there), and the objective
 * names the zone NPC — a deliberate two-hop so the board stays the single
 * discovery point.
 *
 * Levels track the zone they point at; rewards scale with it. `chains: false`
 * keeps every one open from the start — a player who walks to High Kirk at
 * level 1 can talk to the chaplain, same as a player who has finished the
 * kill ladder.
 */
export const ZONE_GREETING_QUESTS: readonly QuestDefinition[] = [
  {
    id: 'frontier_zone_willowmere',
    title: "Willowmere's Warden",
    summary: 'The warden at Willowmere Orchard keeps the husks honest. Introduce yourself.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 3,
    objectives: [{ kind: 'visit', npcId: 'npc_willowmere_warden', required: 1 }],
    rewards: { gold: 40, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 60 },
  },
  {
    id: 'frontier_zone_greenford',
    title: 'Greenford Fields',
    summary: "The squire at Greenford knows what moves between the furrows.",
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 3,
    objectives: [{ kind: 'visit', npcId: 'npc_greenford_squire', required: 1 }],
    rewards: { gold: 40, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 60 },
  },
  {
    id: 'frontier_zone_crownspire',
    title: 'Crownspire Approach',
    summary: 'The guard at the crownspire gate holds the road. Speak with them.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 6,
    objectives: [{ kind: 'visit', npcId: 'npc_crownspire_guard', required: 1 }],
    rewards: { gold: 60, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 90 },
  },
  {
    id: 'frontier_zone_emberfall',
    title: 'Emberfall Approach',
    summary: 'The ranger watches the ash wastes from the approach. Find them.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 7,
    objectives: [{ kind: 'visit', npcId: 'npc_emberfall_ranger', required: 1 }],
    rewards: { gold: 70, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 110 },
  },
  {
    id: 'frontier_zone_ash_wastes',
    title: 'Ash Wastes',
    summary: 'A hermit lives in the wastes where everything has burned. Seek them out.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 8,
    objectives: [{ kind: 'visit', npcId: 'npc_ash_wastes_hermit', required: 1 }],
    rewards: { gold: 80, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 120 },
  },
  {
    id: 'frontier_zone_riverwatch',
    title: 'Riverwatch Bend',
    summary: 'The keeper knows what the reeds hide. Walk to the bend and listen.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 5,
    objectives: [{ kind: 'visit', npcId: 'npc_riverwatch_keeper', required: 1 }],
    rewards: { gold: 50, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 80 },
  },
  {
    id: 'frontier_zone_saltgate',
    title: 'Saltgate Shore',
    summary: 'The coastguard stands where the tide brings more than water.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 6,
    objectives: [{ kind: 'visit', npcId: 'npc_saltgate_coastguard', required: 1 }],
    rewards: { gold: 60, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 90 },
  },
  {
    id: 'frontier_zone_stonecrag_verge',
    title: 'Stonecrag Verge',
    summary: 'The sentry watches the standing stones on the mountain\'s edge.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 5,
    objectives: [{ kind: 'visit', npcId: 'npc_stonecrag_sentry', required: 1 }],
    rewards: { gold: 50, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 80 },
  },
  {
    id: 'frontier_zone_stonecrag_spine',
    title: 'The Stonecrag Spine',
    summary: 'An anchorite dwells on the spine, where the wind carries a bell.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 11,
    objectives: [{ kind: 'visit', npcId: 'npc_stonecrag_anchorite', required: 1 }],
    rewards: { gold: 90, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 140 },
  },
  {
    id: 'frontier_zone_high_kirk',
    title: 'The High Kirk',
    summary: 'The chaplain rings bells that have not stopped. Level 14, apex of the mountain chain.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 14,
    objectives: [{ kind: 'visit', npcId: 'npc_high_kirk_chaplain', required: 1 }],
    rewards: { gold: 120, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 180 },
  },
  {
    id: 'frontier_zone_southdown',
    title: 'Southdown Crossing',
    summary: "The guide waits where the road south is longer than it looks.",
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 5,
    objectives: [{ kind: 'visit', npcId: 'npc_southdown_guide', required: 1 }],
    rewards: { gold: 50, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 80 },
  },
  {
    id: 'frontier_zone_harvest_folds',
    title: 'The Harvest Folds',
    summary: 'The steward binds sheaves in rows of nine. Find the fold.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 7,
    objectives: [{ kind: 'visit', npcId: 'npc_harvest_steward', required: 1 }],
    rewards: { gold: 70, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 110 },
  },
  {
    id: 'frontier_zone_sunward_abbey',
    title: 'The Sunward Abbey',
    summary: "The abbess faces the wrong sun, and it is warm. Level 12 downs apex.",
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 12,
    objectives: [{ kind: 'visit', npcId: 'npc_sunward_abbess', required: 1 }],
    rewards: { gold: 100, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 150 },
  },
  {
    id: 'frontier_zone_west_march',
    title: 'The West March',
    summary: 'The lookout watches where the land ends in salt and silence.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 5,
    objectives: [{ kind: 'visit', npcId: 'npc_west_march_lookout', required: 1 }],
    rewards: { gold: 50, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 80 },
  },
  {
    id: 'frontier_zone_cliff_road',
    title: 'Cliff Road',
    summary: 'The beacon-keeper knows which wrecks were not shipwrecks.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 7,
    objectives: [{ kind: 'visit', npcId: 'npc_cliff_road_beacon', required: 1 }],
    rewards: { gold: 70, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 110 },
  },
  {
    id: 'frontier_zone_tide_wrack',
    title: 'Tide Wrack',
    summary: 'The dredger knows what the sea returns, changed.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 9,
    objectives: [{ kind: 'visit', npcId: 'npc_tide_wrack_dredger', required: 1 }],
    rewards: { gold: 80, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 130 },
  },
  {
    id: 'frontier_zone_grey_harbour',
    title: 'Grey Harbour',
    summary: 'The mast-warden stands where every sail flies no flag.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 11,
    objectives: [{ kind: 'visit', npcId: 'npc_grey_harbour_mast', required: 1 }],
    rewards: { gold: 90, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 140 },
  },
];

/**
 * Gather quests per zone — the merchant buys what each district grows.
 *
 * Dual-path: plant X from foliage melee, or kill mobs that drop it. The gather
 * objective advances on either path.
 */
export const ZONE_GATHER_QUESTS: readonly QuestDefinition[] = [
  {
    id: 'frontier_gather_willowmere',
    title: "Willowmere's Harvest",
    summary: "The orchard needs ten stalks of plant X for its apothecary.",
    giverNpcId: MEADOW_MERCHANT_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 3,
    objectives: [{ kind: 'gather', resourceId: PLANT_X_RESOURCE_ID, required: 10 }],
    rewards: { gold: 45, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 90 },
  },
  {
    id: 'frontier_gather_greenford',
    title: 'Greenford Furrows',
    summary: "Greenford's fields yield plant X for the apothecary. Gather fifteen stalks.",
    giverNpcId: MEADOW_MERCHANT_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 3,
    objectives: [{ kind: 'gather', resourceId: PLANT_X_RESOURCE_ID, required: 15 }],
    rewards: { gold: 50, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 100 },
  },
  {
    id: 'frontier_gather_emberfall',
    title: 'Emberfall Ash-Gather',
    summary: 'The ash wastes yield cinder-root. Gather twenty stalks from the approach.',
    giverNpcId: MEADOW_MERCHANT_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 7,
    objectives: [{ kind: 'gather', resourceId: PLANT_X_RESOURCE_ID, required: 20 }],
    rewards: { gold: 75, items: [{ itemId: 'health_potion_sm', count: 1 }], weaponPlusTierSteps: 0, xp: 130 },
  },
];

/**
 * Kill quests per zone — prove you can survive the district.
 */
export const ZONE_KILL_QUESTS: readonly QuestDefinition[] = [
  {
    id: 'frontier_kill_willowmere',
    title: 'Willowmere Cull',
    summary: 'Thin the husks around Willowmere. Fifteen kills.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 3,
    objectives: [{ kind: 'kill', enemyFamily: null, required: 15 }],
    rewards: { gold: 50, items: [{ itemId: 'stim_pack', count: 1 }], weaponPlusTierSteps: 0, xp: 100 },
  },
  {
    id: 'frontier_kill_ash_wastes',
    title: 'Wastes Cull',
    summary: 'The ash covenant has taken the wastes. Kill twenty of them.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 8,
    objectives: [{ kind: 'kill', enemyFamily: null, required: 20 }],
    rewards: { gold: 80, items: [{ itemId: 'stim_pack', count: 2 }], weaponPlusTierSteps: 0, xp: 140 },
  },
  {
    id: 'frontier_kill_high_kirk',
    title: 'High Kirk Vigil',
    summary: 'The mountain apex holds blood-monarchs. Kill fifteen.',
    giverNpcId: SUNWELL_BOARD_NPC_ID,
    cadence: 'once',
    chains: false,
    tier: 14,
    objectives: [{ kind: 'kill', enemyFamily: null, required: 15 }],
    rewards: { gold: 130, items: [{ itemId: 'stim_pack', count: 2 }], weaponPlusTierSteps: 0, xp: 200 },
  },
];

/** Everything the frontier offers, in board order. */
export const FRONTIER_QUESTS: readonly QuestDefinition[] = [
  ...FRONTIER_KILL_LADDER,
  ...FRONTIER_DAILY,
  ...FRONTIER_ISLAND_PROBE,
  ...CASTLE_KING_QUESTS,
  ...MEADOW_WELCOME_QUEST,
  ...MEADOW_GATHER_QUEST,
  ...CASTLE_REPAIR_QUEST,
  ...SUNSPIRE_WARNING_QUEST,
  ...WILLOWMERE_WATCH_QUEST,
  ...ZONE_GREETING_QUESTS,
  ...ZONE_GATHER_QUESTS,
  ...ZONE_KILL_QUESTS,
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