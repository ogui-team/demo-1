/**
 * Silkroad Lore — waypoint and route descriptions for the Castle → Aurelia
 * caravan route (~800–1000 m). Pure content, no gameplay logic.
 *
 * These descriptions are read by UI panels, tooltips and world billboards
 * along the caravan route. They do NOT introduce new item ids, so they cannot
 * drift the client/server item catalogs (see frontier-items.test.ts).
 */

export const SILKROAD_ROUTE_LORE: readonly SilkroadWaypointLore[] = Object.freeze([
  {
    waypointId: 'castle_gate',
    name: 'Castle Gate',
    shortDescription: 'Ironbound arch where every caravan begins.',
    lore: `The Castle Gate was raised during the first Silkroad survey, when the
    Verdant Deep was still a mapped blank. Its ironbound arch has seen ten
    thousand wagons pass, and not one has ever returned claiming the gate was
    locked behind them. The toll here is silence — speak above a whisper and
    the stones remember.`,
  },
  {
    waypointId: 'crossroads',
    name: 'Crossroads',
    shortDescription: 'Where the high road splits toward three fates.',
    lore: `Three roads meet beneath a standing stone older than the castle.
    Merchants say the stone points not to destinations, but to choices: the
    road to Aurelia, the road to the bog, and the road that walks back on
    itself. Most caravans pause here to check their axles — and their luck.`,
  },
  {
    waypointId: 'old_bridge',
    name: 'Old Bridge',
    shortDescription: 'Stone arch spanning the blackwater, half-sunk into silt.',
    lore: `The bridge predates the Silkroad itself — or so the ferrymen claim,
    charging double for those afraid to cross. Its keystone bears a carving no
    two travelers agree upon: a face, a mask, or an empty eye-socket. Wagons
    creak louder here than anywhere else on the route.`,
  },
  {
    waypointId: 'village_outskirts',
    name: 'Village Outskirts',
    shortDescription: 'Last hearth-smoke before the frontier marches.',
    lore: `The outskirts are not quite wilderness and not quite village — a
    line of tenant farms where the fields stop being planted and start being
    reclaimed. Children leave offerings at the roadside post, and no one says
    who they are for. The last safe bed before Aurelia.`,
  },
  {
    waypointId: 'aurelia_frontier',
    name: 'Aurelia Frontier',
    shortDescription: 'End of the road, beginning of the march.',
    lore: `Aurelia does not welcome caravans so much as tolerate them. The
    frontier gate opens once per watch, and the road ends in a plaza paved with
    cobblestones that were not there last season. Here the Silkroad ends — and
    whatever comes next begins on foot.`,
  },
]);

export interface SilkroadWaypointLore {
  readonly waypointId: string;
  readonly name: string;
  readonly shortDescription: string;
  readonly lore: string;
}

export function getSilkroadWaypointLore(waypointId: string): SilkroadWaypointLore | null {
  for (const entry of SILKROAD_ROUTE_LORE) {
    if (entry.waypointId === waypointId) return entry;
  }
  return null;
}

export function getAllSilkroadLore(): readonly SilkroadWaypointLore[] {
  return SILKROAD_ROUTE_LORE;
}
