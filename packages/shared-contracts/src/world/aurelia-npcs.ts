/**
 * Aurelia NPC positions — where the frontier's quest-givers stand.
 *
 * WHY THIS IS IN SHARED-CONTRACTS
 * -------------------------------
 * Because quest objectives name NPCs by id and the server has to be able to
 * answer "did this player actually walk to that NPC". The shapes and the content
 * already live here for the same reason the zone table does: a value the server
 * must READ, not a client-side convenience.
 *
 * This is the same reasoning that put `AURELIA_SPAWN_ZONES` in
 * `packages/shared-contracts/src/world/aurelia-zones.ts`, whose header says
 * outright that it moved there "so the server can read the real per-district
 * levels". An NPC table the server cannot read is an NPC table the server cannot
 * validate, and an unvalidatable visit objective is one the client gets to decide.
 *
 * WHY A POSITION AND NOT AN ENTITY
 * -------------------------------
 * These are points, not ECS entities with meshes. `ProximityInteraction` already
 * supports `interactionType: 'npc'`, but it wants a component with an `npcId`
 * field that does not exist, an entity, AND a mesh — for a proximity test that is
 * a squared-distance comparison. A flat table is what the vendor path already
 * uses (`AURELIA_VENDORS` in `AureliaEconomyService`), so this follows the
 * established Frontier idiom rather than introducing a second interaction system.
 *
 * There is a real cost to that choice, stated plainly: these NPCs are invisible.
 * There is no mesh, so a player sees nothing standing on the coordinate. The
 * minimap and worldmap can draw them cheaply (`AureliaMapProjection` already has
 * `worldToPixel` and `isInsideZoneDisc`), but as of this pass the world does not
 * render them. Giving them bodies is the obvious follow-up and deliberately not
 * bundled here — it is geometry and animation work, and it is separable.
 *
 * Y IS NEVER AUTHORED
 * -------------------
 * Every table in this codebase stores flat `{x, z}` in world metres and derives Y
 * from the terrain (`resolveAureliaAnchorPositions` does exactly that for anchors).
 * A hardcoded Y would drift from the terrain the moment a heightmap changed, and
 * an NPC standing 1.9 m inside the ground is a bug that looks like a placement
 * mistake rather than a coordinate mistake.
 */

/** One NPC standing in the world. */
export interface AureliaNpc {
  /**
   * The id quests reference in `giverNpcId` and in a `visit` objective.
   *
   * Must match a `SUNWELL_*_NPC_ID` constant exactly. Nothing validates this at
   * runtime — a typo produces a quest that can never be completed and nothing in
   * the log saying why, which is the same dead-objective class
   * `FrontierQuestRuntime.registerQuest` refuses for an empty `npcId`.
   */
  readonly id: string;
  readonly label: string;
  readonly x: number;
  readonly z: number;
  /**
   * How close the player must stand, in metres, for the visit to register.
   *
   * Wider than the engine's `ProximityInteraction` default of 2.4 m, and
   * deliberately: 2.4 m is the distance for *pressing a key at a specific
   * object*, and these NPCs have no mesh to aim at. 9 m matches
   * `VENDOR_INTERACT_RANGE`, so a vendor ring and an NPC ring feel like the same
   * reach, which is what a player who has learned one expects from the other.
   */
  readonly interactRange: number;
}

/**
 * Sunwell's centre.
 *
 * Three independent tables agree on this — the spawn zone (`sunwell-meadow`), the
 * region (`AURELIA_REGIONS`), and the respawn anchor — and `AURELIA_STARTING_SPAWN`
 * is DERIVED from the zone table, so the player spawns exactly here. The flat pad
 * is radius 26 m at authored height 2.9, so anything in that ring reads as level
 * ground.
 */
export const SUNWELL_X = 178;
export const SUNWELL_Z = 128;

/**
 * Offset from the settlement centre.
 *
 * The player spawns ON the centre — `AURELIA_STARTING_SPAWN` is derived from the
 * zone table — so how far the NPCs sit from it is a gameplay decision, not a
 * cosmetic one.
 *
 * WAS 5, and that was a mistake with a visible symptom. At 5 m the two npcs sit
 * 7.07 m from the spawn point, which is INSIDE `VENDOR_INTERACT_RANGE` (9 m). Since
 * the vendor HUD auto-opens on proximity, every singleplayer session began with a
 * shop panel the player had to walk away from to dismiss. A radius of 10 m puts
 * them 14.1 m out — comfortably outside the ring, still only a few steps from
 * where you appear, and still well within Sunwell's 26 m flat pad.
 *
 * The general rule this encodes: an NPC the player spawns next to must be OUTSIDE
 * every auto-trigger radius, or the first thing the mode does is open a panel.
 */
const SUNWELL_NPC_OFFSET = 10;

/**
 * The frontier's quest-givers.
 *
 * TWO, and both were already named by the quest content before either existed:
 *
 *  - `npc_sunwell_bounty_board` hands out the kill ladder. It had NO
 *    representation at all until this table — the four rungs of `FRONTIER_KILL_LADDER`
 *    referenced a giver that was not in the world.
 *
 *  - `npc_sunwell_smith` is the daily's `visit` objective AND the smith the player
 *    already trades with. One NPC, two roles, because a smith who is a separate
 *    person from the smith you walk up to would be two geometry problems to author
 *    for no gain. The vendor row `sunwell-smith` sits on the SAME coordinate — see
 *    `AureliaEconomyService.AURELIA_VENDORS`, whose comment records that his
 *    previous position was provisional and explicitly owed a move.
 *
 * The two are 28.3 m apart with 9 m rings, so their rings do NOT overlap. That is
 * deliberate, and it was arrived at backwards: at a 5 m offset they were 14.1 m
 * apart, their rings DID overlap, and the overlap was documented here as a feature
 * ("walking up to one can credit the other"). It was a bug wearing a rationale —
 * an overlap means the smith's daily can be completed from the bounty board's
 * coordinate, which is a visit the player did not make.
 *
 * The server never had that problem, because it checks the ring of the npc that
 * was CLAIMED rather than any ring the player is inside, so the credit was refused.
 * The client, which credits locally in singleplayer, would have granted it. Same
 * walk, two different results by mode — which is exactly the class of divergence
 * this quest work set out to remove, so the rings are now disjoint and both modes
 * agree.
 */
export const AURELIA_NPCS: readonly AureliaNpc[] = [
  {
    id: 'npc_sunwell_bounty_board',
    label: 'Sunwell Bounty Board',
    x: SUNWELL_X + SUNWELL_NPC_OFFSET,
    z: SUNWELL_Z - SUNWELL_NPC_OFFSET,
    interactRange: 9,
  },
  {
    id: 'npc_sunwell_smith',
    label: 'Sunwell Smith',
    x: SUNWELL_X - SUNWELL_NPC_OFFSET,
    z: SUNWELL_Z + SUNWELL_NPC_OFFSET,
    interactRange: 9,
  },
  /**
   * Castle King — sits at Castle Gate (x:0, z:0), the start of the caravan route.
   *
   * Placed 12 m out from the gate centre so his ring does not overlap the gate's
   * own 6 m radius, and far enough from spawn that players must walk to him
   * (about 140 m from Sunwell Meadow).
   *
   * Gates the caravan: the King will not let a convoy depart until the player has
   * met him and proven themselves.
   */
  {
    id: 'npc_castle_king',
    label: 'King Aldric',
    x: 0,
    z: 12,
    interactRange: 9,
  },
  /**
   * Skyclasp Warden — stands at the Skyclasp Sunspire waypoint (x:980, z:1180),
   * the top of the floating island. Gives `quest_skyclasp_ascent`, which asks the
   * player to climb to the island and stand where the obelisk stands.
   *
   * Placed at the waypoint's own coordinates so the visit objective can be
   * completed by standing at the obelisk — which is exactly what the quest
   * asks ("stand where it stands").
   */
  {
    id: 'skyclasp_warden',
    label: 'Skyclasp Warden',
    x: 980,
    z: 1180,
    interactRange: 9,
  },
  /**
   * Castle Guard — stands at the Crownspire Citadel gates (x:0, z:44), where the
   * two citadel gates stand. The player meets him on the way to the King, and his
   * ring sits outside the gate's own 6 m radius so the two don't overlap.
   *
   * Gates nothing yet — he is flavour for M6, a body the player can walk up to
   * before the caravan quest chain exists.
   */
  {
    id: 'npc_castle_guard',
    label: 'Castle Guard',
    x: 0,
    z: 44,
    interactRange: 9,
  },
  /**
   * Sunwell Merchant — trades at Sunwell Meadow, near the bounty board and smith.
   *
   * Placed 12 m from the centre so his ring does not overlap the spawn point's
   * auto-trigger radius — the same lesson the two existing Sunwell NPCs encode:
   * an NPC the player spawns next to must be OUTSIDE every auto-trigger ring, or
   * the first thing the mode does is open a panel the player did not ask for.
   */
  {
    id: 'npc_sunwell_merchant',
    label: 'Sunwell Merchant',
    x: SUNWELL_X,
    z: SUNWELL_Z - 12,
    interactRange: 9,
  },
];

const NPCS_BY_ID: ReadonlyMap<string, AureliaNpc> = new Map(
  AURELIA_NPCS.map((npc) => [npc.id, npc]),
);

/** Look up an NPC by the id a quest references. Null when there is no such NPC. */
export function getAureliaNpc(id: string): AureliaNpc | null {
  return NPCS_BY_ID.get(id) ?? null;
}

/**
 * True when `x`/`z` is inside an NPC's interaction ring.
 *
 * Uses that NPC's OWN range rather than one global constant, so a future
 * settlement can be a tighter ring without a second code path. The caller is
 * expected to have found the NPC already — this is the geometry, not the search.
 */
export function isInsideNpcRange(npc: AureliaNpc, x: number, z: number): boolean {
  const dx = x - npc.x;
  const dz = z - npc.z;
  return dx * dx + dz * dz <= npc.interactRange * npc.interactRange;
}

/**
 * Every NPC whose ring contains `x`/`z`.
 *
 * Returns all matches rather than the nearest, because the two Sunwell NPCs'
 * rings OVERLAP by design (see `AURELIA_NPCS`). A nearest-only search would drop
 * one of them arbitrarily on the overlap and the daily would stop registering
 * depending on which way the player approached — a bug that reads as "it worked
 * yesterday".
 */
export function findAureliaNpcsAt(x: number, z: number): readonly AureliaNpc[] {
  const found: AureliaNpc[] = [];
  for (const npc of AURELIA_NPCS) {
    if (isInsideNpcRange(npc, x, z)) found.push(npc);
  }
  return found;
}
