/**
 * Frontier soulstones — the one-hour upgrade stations.
 *
 * WHAT A SOULSTONE STATION IS
 * ------------------------------------
 * A fixed place on the map where a player may fuse
 * enhancement materials and spend the result:
 *
 *   1. FUSE: a Tempering Shard and a Wardstone, dragged
 *      together, become a Soulstone — a stone that
 *      guarantees one upgrade.
 *   2. UPGRADE: an item and a stone. A Soulstone makes
 *      the attempt certain; a Tempering Shard is the
 *      ordinary, rollable path (the smith's rules).
 *
 * A station may be used ONCE, then rests for
 * `FRONTIER_SOULSTONE_COOLDOWN_MS`. The cooldown is the
 * pacing mechanic: six stations across a 6 km map means
 * the guarantee is a resource you travel for, not a
 * button you spam.
 *
 * WHY THE TABLE IS HERE AND NOT IN THE CLIENT
 * --------------------------------------------
 * The stations are world content, exactly like
 * `AURELIA_SPAWN_ZONES` and `FRONTIER_SMITH_ANCHORS`:
 * the server has to validate "is this player at this
 * station" and "is this station on cooldown for this
 * player", and a client that could edit the station
 * table could edit where the guarantee is available.
 * Positions are `{ x, z }` — the zone table's own
 * convention — because a station is a place on the
 * map, not a physics body.
 *
 * THE COOLDOWN CLOCK
 * ------------------
 * `now` is INJECTED everywhere. A cooldown is
 * wall-clock by nature — it is not part of the
 * simulation the determinism shim covers — so the
 * clock is a port, never `Date.now()` inside the
 * rules. The server passes its clock; a test passes
 * a scripted one.
 */

/** One station, as authored content. */
export interface FrontierSoulstoneStation {
  readonly id: string;
  readonly name: string;
  /** Map coordinates, in the zone table's convention. */
  readonly x: number;
  readonly z: number;
  /** Interaction radius in metres. */
  readonly radius: number;
}

/**
 * The stations, placed at the three settlements and in
 * three far districts.
 *
 * The settlement three sit ON the smith anchors
 * (`FRONTIER_SMITH_ANCHORS` in `FrontierSmithRoll.ts`):
 * the soulstone is the smith's premium sibling, and a
 * player who walked to the anvil should not walk again.
 * The wild three anchor the endgame districts — the
 * Ashen Wastes, the Elder Grove and Grey Harbour — so
 * the guarantee exists in the field where the +10..+12
 * grind happens, not only in town.
 */
export const FRONTIER_SOULSTONE_STATIONS: readonly FrontierSoulstoneStation[] = [
  { id: 'soulstone_crownspire', name: 'Crownspire Soulstone', x: 0, z: 96, radius: 6 },
  { id: 'soulstone_willowmere', name: 'Willowmere Soulstone', x: -180, z: 120, radius: 6 },
  { id: 'soulstone_sunwell', name: 'Sunwell Soulstone', x: 120, z: -60, radius: 6 },
  { id: 'soulstone_ashwastes', name: 'Ashen Soulstone', x: -142, z: -236, radius: 8 },
  { id: 'soulstone_eldergrove', name: 'Elder Soulstone', x: 1950, z: 330, radius: 8 },
  { id: 'soulstone_greyharbour', name: 'Harbour Soulstone', x: -3150, z: 150, radius: 8 },
  // Test-Station direkt am Sunwell Meadow Spawn (Zone level 1, x:178 z:128).
  // In der Nähe des Smith-Ankers, aber deutlich gemacht als separate Interaktions-Station.
  { id: 'soulstone_sunwell_spawn', name: 'Sunwell Spawn Soulstone', x: 178, z: 128, radius: 8 },
];

/** Station ids, for the guard that wants the list, not the rows. */
export const FRONTIER_SOULSTONE_STATION_IDS: readonly string[] =
  FRONTIER_SOULSTONE_STATIONS.map((station) => station.id);

/**
 * How long a station rests after one use: one hour.
 *
 * Long enough that a player cannot camp one station
 * through a +12 climb, short enough that the three
 * settlement stations together still pay for a session's
 * guarantees. The number is a balance, and it is DATA
 * here so a retune is one edit.
 */
export const FRONTIER_SOULSTONE_COOLDOWN_MS = 60 * 60 * 1000;

/**
 * The fusion recipe, as data.
 *
 * One Tempering Shard plus one Wardstone, at a station,
 * becomes one Soulstone. The recipe is shared because
 * the server validates it and the client renders it —
 * a second copy of "what fuses into what" is the
 * drift this project keeps paying for.
 */
export const FRONTIER_SOULSTONE_FUSION = {
  shardId: 'material_tempering_shard',
  wardstoneId: 'material_wardstone',
  resultId: 'material_soulstone',
} as const;

/** Is this a station id? */
export function isSoulstoneStationId(id: string): boolean {
  return (FRONTIER_SOULSTONE_STATION_IDS as readonly string[]).includes(id);
}

/**
 * The station closest to a map position, or null when
 * none is within its own interaction radius.
 *
 * Each station is screened by ITS radius, not a shared
 * one: the settlement stones are small and precise, the
 * wild stones are broad landmarks. A shared radius would
 * make a 6 m settlement stone as easy to hit as an 8 m
 * wayside shrine, which is not how either reads.
 */
export function nearestSoulstoneStation(
  x: number,
  z: number,
): FrontierSoulstoneStation | null {
  let nearest: FrontierSoulstoneStation | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const station of FRONTIER_SOULSTONE_STATIONS) {
    const dx = x - station.x;
    const dz = z - station.z;
    const distanceSquared = dx * dx + dz * dz;
    if (distanceSquared > station.radius * station.radius) continue;
    if (distanceSquared < nearestDistance) {
      nearestDistance = distanceSquared;
      nearest = station;
    }
  }
  return nearest;
}

/**
 * The cooldown still on a station, in milliseconds, or 0
 * when it is ready.
 *
 * `lastUsedAt` of 0 means "never used" — the epoch, not
 * a real timestamp — so a never-used station is always
 * ready, and a station used exactly at the epoch is
 * ready an hour later like any other.
 */
export function soulstoneCooldownRemainingMs(
  lastUsedAt: number,
  now: number,
): number {
  if (lastUsedAt <= 0) return 0;
  const elapsed = now - lastUsedAt;
  if (elapsed >= FRONTIER_SOULSTONE_COOLDOWN_MS) return 0;
  return FRONTIER_SOULSTONE_COOLDOWN_MS - elapsed;
}

/**
 * Format a cooldown for a human: "59m", "1h 01m".
 *
 * Whole minutes, because a one-hour cooldown does not
 * reward a seconds readout, and a clock that ticks
 * every second is a clock the player watches instead
 * of the world.
 */
export function formatSoulstoneCooldown(remainingMs: number): string {
  const totalMinutes = Math.ceil(remainingMs / 60_000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return `${minutes}m`;
  if (minutes <= 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}
