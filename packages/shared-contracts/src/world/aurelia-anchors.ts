/**
 * Aurelia's spawn and respawn ANCHORS, as authored data the server can read.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * These are the positions a player is placed at and returned to. They lived only
 * in `client/src/4-runtime/runtime/coordinators/AureliaFrontierTerrain.ts`, which
 * is a file the server cannot import, and that made the one thing the server most
 * needs to check into the one thing it could not check at all.
 *
 * The failure this prevents is not hypothetical, and it is the same shape as the
 * one that put the zone table in `aurelia-zones.ts`: the server could not read
 * the per-district levels, so it hard-coded `tier = 1` for every pack zone and a
 * player in Verdant Hollow met level-1 mobs. An anchor table the server cannot
 * read has two available outcomes and both are wrong — either the server trusts
 * the client to name where it is putting people, which is not authority at all, or
 * somebody maintains a second copy in `server/src` and the two drift the first time
 * a settlement moves.
 *
 * WHY THE Y VALUE IS NOT HERE
 * ---------------------------
 * Because it cannot be. The anchors carry `x`, `z`, `groundOffset` and nothing
 * else; the Y of each anchor is sampled from the heightfield at load time by
 * `resolveAureliaAnchorPositions`, which stays client-side. That ordering is not
 * an accident — `crownspire-court` stands on a built terrace slab whose top
 * surface is above bare terrain, so a constant Y read from this table would put a
 * respawn inside the foundation. The function that samples it, and the reason it
 * is a function rather than a constant list, are documented where it lives.
 *
 * WHY IT IS IN SHARED-CONTRACTS
 * -----------------------------
 * Same reason as `aurelia-terrain.ts`, `aurelia-zones.ts` and `aurelia-npcs.ts`:
 * the server cannot import `client/src/4-runtime`, so anything it must agree
 * with the client about has to live somewhere both can read. The client re-exports
 * these from its terrain module, so all existing call sites are unchanged and the
 * array identity is shared rather than copied — there is one table, not two.
 */

import { AURELIA_STARTING_SPAWN } from './aurelia-zones';

export interface AureliaAnchor {
  id: string;
  label: string;
  x: number;
  z: number;
  /** Player eye/centre offset above the ground surface. */
  groundOffset: number;
  kind: 'settlement' | 'citadel' | 'outpost' | 'fort';
}

/**
 * Player spawn and respawn anchors.
 *
 * Transcribed from `AureliaFrontierTerrain`, which remains the client-side
 * authority for where these are DRAWN and for how they resolve against the
 * heightfield. This file is the authority for where they ARE.
 */
export const AURELIA_ANCHORS: readonly AureliaAnchor[] = [
  { id: 'willowmere-gate', label: 'Willowmere Gate', x: -318, z: 268, groundOffset: 0.8, kind: 'settlement' },
  { id: 'willowmere-square', label: 'Willowmere Square', x: -300, z: 246, groundOffset: 0.8, kind: 'settlement' },
  { id: 'emberfall-square', label: 'Emberfall Square', x: 296, z: -262, groundOffset: 0.8, kind: 'settlement' },
  { id: 'crownspire-gate', label: 'Crownspire Gate', x: 0, z: 66, groundOffset: 0.8, kind: 'citadel' },
  { id: 'crownspire-court', label: 'Crownspire Court', x: 0, z: 18, groundOffset: 0.8, kind: 'citadel' },
  { id: 'greenford-square', label: 'Greenford', x: -58, z: 316, groundOffset: 0.8, kind: 'settlement' },
  { id: 'greenward', label: 'Greenward', x: -196, z: 92, groundOffset: 0.8, kind: 'outpost' },
  { id: 'sunwell', label: 'Sunwell', x: 178, z: 128, groundOffset: 0.8, kind: 'outpost' },
  { id: 'ash-watch', label: 'Ash Watch', x: -142, z: -236, groundOffset: 0.8, kind: 'outpost' },
  { id: 'riverwatch', label: 'Riverwatch', x: 196, z: -104, groundOffset: 0.8, kind: 'outpost' },
  { id: 'saltgate', label: 'Saltgate', x: 22, z: -128, groundOffset: 0.8, kind: 'outpost' },
  { id: 'verdant-hollow', label: 'Verdant Hollow', x: 356, z: 292, groundOffset: 0.8, kind: 'fort' },

  // ── The four corridors (2026-10-09) ────────────────────────────────────
  // Anchors are the destinations; zones are what lives on the way. The
  // compass derives every marker from THIS table, so a new anchor is a new
  // wayfinding point with no HUD edit — and the two settlements plus the fort
  // become respawn anchors automatically (`kind !== 'outpost'`), which is what
  // makes dying at the far end of a corridor a setback rather than a march
  // back across the whole map.
  //
  // Kinds: `outpost` for the mid-corridor stations (compass reveals them
  // within 320 m, so they reward arrival rather than pre-announcing the
  // route), `settlement` for the two terminus hubs where a pilgrim can rest,
  // and `fort` for the High Kirk — the monastery is the north corridor's
  // destination and a legitimate place to come back to.
  { id: 'stonecrag-waystation', label: 'Stonecrag Waystation', x: -60, z: -780, groundOffset: 0.8, kind: 'outpost' },
  { id: 'briar-hedgepost', label: 'Briar Hedgepost', x: 760, z: 330, groundOffset: 0.8, kind: 'outpost' },
  { id: 'elder-shrine', label: 'The Elder Shrine', x: 1950, z: 330, groundOffset: 0.8, kind: 'outpost' },
  { id: 'wayfarers-fold', label: "Wayfarer's Fold", x: 60, z: 2200, groundOffset: 0.8, kind: 'outpost' },
  { id: 'cliff-road-station', label: 'Cliff Road Station', x: -1550, z: 180, groundOffset: 0.8, kind: 'outpost' },
  { id: 'grey-harbour', label: 'Grey Harbour', x: -3150, z: 150, groundOffset: 0.8, kind: 'settlement' },
  { id: 'sunward-abbey', label: 'The Sunward Abbey', x: -160, z: 3050, groundOffset: 0.8, kind: 'settlement' },
  { id: 'high-kirk', label: 'The High Kirk', x: 170, z: -3250, groundOffset: 0.8, kind: 'fort' },
];

/**
 * The player's own starting point, promoted to a respawn anchor.
 *
 * Sunwell is authored as an `outpost`, so the `kind` filter below used to drop
 * it. The respawn policy picks the NEAREST candidate by XZ, so a player who died
 * in the opening minutes was thrown 188 m to Crownspire — the death read as being
 * teleported across the map, and the citadel was sealed by the gate barrier, so
 * they landed unable to move. The point the player starts at is always a
 * legitimate place to come back to.
 *
 * The coordinates are not written out here. `AURELIA_STARTING_SPAWN` is the
 * single source of truth for "where the player begins", so this anchor reads it
 * rather than restating it — the two were the same number once and a restatement
 * is exactly the kind of copy that goes stale silently.
 */
const STARTING_RESPAWN_ANCHOR: AureliaAnchor = {
  id: 'aurelia-start',
  label: 'Sunwell Meadow',
  x: AURELIA_STARTING_SPAWN.x,
  z: AURELIA_STARTING_SPAWN.z,
  groundOffset: 0.8,
  kind: 'outpost',
};

/** Respawn anchors: towns, the citadel, and the starting meadow. */
export const AURELIA_RESPAWN_ANCHORS: readonly AureliaAnchor[] = (() => {
  const base = AURELIA_ANCHORS.filter((anchor) => anchor.kind !== 'outpost');
  const alreadyCovered = base.some(
    (anchor) => anchor.x === STARTING_RESPAWN_ANCHOR.x && anchor.z === STARTING_RESPAWN_ANCHOR.z,
  );
  return alreadyCovered ? base : [...base, STARTING_RESPAWN_ANCHOR];
})();

// ─────────────────────────────────────────────────────────────────────────────
// Player-owned respawn anchor (2026-11-02)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A player-settable "my respawn point" that survives sessions.
 *
 * Scoped per `playerId`, matching `WaypointDiscoveryState`'s
 * `Map<playerId, Set<...>>` pattern. The anchor is set through an
 * anchor/waypoint interaction and consulted by the spawn resolver before
 * the world origin. Stored client-side and mirrored to the server save
 * state so it persists across sessions.
 *
 * Y is deliberately absent: it is sampled from the heightfield at spawn
 * time, the same way world anchors are resolved. Only XZ plus the zone
 * the anchor sits in travel here.
 */
export interface PlayerRespawnAnchor {
  readonly zoneId: string;
  readonly x: number;
  readonly z: number;
}

/** One player's personal anchor: `Map<playerId, PlayerRespawnAnchor>`. */
export type PlayerRespawnAnchorState = Map<string, PlayerRespawnAnchor>;
