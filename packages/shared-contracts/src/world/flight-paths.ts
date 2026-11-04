/**
 * Flight paths — fast travel routes between regions.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * One table of "which regions are connected by a flight path, how long it
 * takes, and what it costs", shared so the client's map screen and the
 * server's teleport validation agree on the same routes. A flight-path table
 * the server cannot read is a table the client can invent routes on — the
 * same authority-inversion shape that put the region and connection tables
 * in shared-contracts.
 *
 * Zero engine imports. Pure types + one authored table + three lookup helpers.
 */

export interface FlightPath {
  /** Stable id of the flight path. */
  readonly id: string;
  /** Origin region id (must match a WORLD_REGIONS id). */
  readonly from: string;
  /** Destination region id (must match a WORLD_REGIONS id). */
  readonly to: string;
  /** Travel time in seconds. */
  readonly travelTimeSec: number;
  /** Cost in gold (one of GOLD_ITEM_IDS denominations). */
  readonly cost: number;
  /** One-way if true; round-trip available if false. */
  readonly oneWay: boolean;
  /** Whether the path is currently operational. */
  readonly active: boolean;
}

/** The authored flight path table. */
export type FlightPathTable = readonly FlightPath[];

/**
 * The authored flight paths.
 *
 * Six paths linking the eight regions in a loose hub-and-spoke around
 * Sunwell Meadow and Crownspire. Placeholder content — the flight system
 * itself is not yet wired.
 */
export const FLIGHT_PATHS: FlightPathTable = [
  {
    id: 'flight_sunwell_willowmere',
    from: 'region_sunwell_meadow',
    to: 'region_willowmere_orchard',
    travelTimeSec: 15,
    cost: 25,
    oneWay: false,
    active: true,
  },
  {
    id: 'flight_willowmere_greenford',
    from: 'region_willowmere_orchard',
    to: 'region_greenford_fields',
    travelTimeSec: 20,
    cost: 35,
    oneWay: false,
    active: true,
  },
  {
    id: 'flight_greenford_crownspire',
    from: 'region_greenford_fields',
    to: 'region_crownspire_approach',
    travelTimeSec: 18,
    cost: 40,
    oneWay: false,
    active: true,
  },
  {
    id: 'flight_crownspire_verdant',
    from: 'region_crownspire_approach',
    to: 'region_verdant_hollow',
    travelTimeSec: 25,
    cost: 55,
    oneWay: false,
    active: true,
  },
  {
    id: 'flight_verdant_ash',
    from: 'region_verdant_hollow',
    to: 'region_ash_wastes',
    travelTimeSec: 22,
    cost: 50,
    oneWay: false,
    active: true,
  },
  {
    id: 'flight_ash_grey_harbour',
    from: 'region_ash_wastes',
    to: 'region_grey_harbour',
    travelTimeSec: 30,
    cost: 70,
    oneWay: false,
    active: true,
  },
  {
    id: 'flight_grey_high_kirk',
    from: 'region_grey_harbour',
    to: 'region_high_kirk',
    travelTimeSec: 35,
    cost: 85,
    oneWay: false,
    active: true,
  },
  {
    id: 'flight_sunwell_crownspire',
    from: 'region_sunwell_meadow',
    to: 'region_crownspire_approach',
    travelTimeSec: 40,
    cost: 60,
    oneWay: false,
    active: false,
  },
];

const PATHS_BY_ID: ReadonlyMap<string, FlightPath> = new Map(
  FLIGHT_PATHS.map((path) => [path.id, path]),
);

const PATHS_FROM_REGION: ReadonlyMap<string, readonly FlightPath[]> = new Map(
  (() => {
    const map = new Map<string, FlightPath[]>();
    for (const path of FLIGHT_PATHS) {
      if (!path.active) continue;
      const existing = map.get(path.from) ?? [];
      map.set(path.from, [...existing, path]);
    }
    return map;
  })(),
);

/** Look up a flight path by id. Null when no such path exists. */
export function getFlightPath(id: string): FlightPath | null {
  return PATHS_BY_ID.get(id) ?? null;
}

/** All active flight paths departing from a region. Empty array when none. */
export function getAvailableFlights(fromRegionId: string): readonly FlightPath[] {
  return PATHS_FROM_REGION.get(fromRegionId) ?? [];
}

/**
 * Calculate the travel time for a flight path.
 *
 * Returns the path's travelTimeSec in seconds, or null when the path id is
 * unknown.
 */
export function calculateTravelTime(pathId: string): number | null {
  const path = PATHS_BY_ID.get(pathId);
  if (!path) return null;
  return path.travelTimeSec;
}

/** All flight paths in the table. */
export function getAllFlightPaths(): readonly FlightPath[] {
  return FLIGHT_PATHS;
}
