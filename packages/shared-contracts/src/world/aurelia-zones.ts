/**
 * Aurelia Frontier spawn zones.
 *
 * Design intent: the world is not uniformly seeded with enemies. Instead it is
 * divided into themed zones, each with its own enemy roster, level band, and
 * discovery lock. The player starts in the central lowlands and unlocks the
 * rest of the map by walking, which is what turns Aurelia from a sandbox into
 * something with progression and a sense of place.
 *
 * WHY THIS LIVES IN shared-contracts
 * ----------------------------------
 * This is authored CONTENT, not behaviour, and it is the same content the
 * server needs. Before Phase 3 the server hard-coded `tier = 1` for every pack
 * zone because it had no way to know the real levels — and a hard-coded 1 is
 * not a conservative default, it is a second, wrong, silent answer to "how hard
 * is this district". A player in Verdant Hollow (level 12) met level-1 mobs
 * because the server could not read the table.
 *
 * So the table moved rather than being copied. A copy would drift, and a
 * drifted spawn table is worse than a missing one: it looks correct and is
 * wrong in a way only playtesting reveals. The content module has no engine
 * imports, so moving it costs nothing and the engine still cannot reach the
 * server's behaviour through it.
 *
 * `client/src/4-runtime/content/AureliaSpawnZones.ts` re-exports everything
 * here, so the eight existing import sites keep working unchanged.
 */

import type { EnemyVariantId } from '../gameplay/enemy-variants';

/**
 * A biome/theme grouping. Zones share a biome's flavour and roster style.
 *
 * `mountain`, `downs` and `coast` joined on 2026-10-09 with the four-corridor
 * expansion. The three new members are presentation-only today (the spawner
 * component, the discovery log and the zone editor all CARRY `biome` and none
 * of them switches on it), which is what made widening the union free — had
 * any consumer been exhaustive over it, the compiler would have listed them,
 * which is the property the closed union exists to provide.
 */
export type AureliaBiome =
  | 'lowland'
  | 'deepwood'
  | 'shore'
  | 'marsh'
  | 'citadel'
  | 'road'
  | 'mountain'
  | 'downs'
  | 'coast';

/**
 * The map id the lobby and the session key on to recognise the frontier.
 *
 * Shared rather than client-owned because the SERVER is the authority on which
 * map a session is running, and it was hard-coding a string test
 * (`selectedMap?.includes('aurelia')`) against a value the client chose. A
 * client that could pick the map id could pick one that turned the pack
 * runtime on, or off, in any session.
 *
 * The `includes` form is kept as a predicate below for existing callers, but
 * `AURELIA_MAP_ID` is the value to compare against.
 */
export const AURELIA_MAP_ID = 'aurelia_frontier';

/**
 * The canonical frontier map id.
 *
 * The frontier is addressed by several historical spellings across the codebase and
 * `isAureliaFrontierMap` matches on the substring `aurelia` rather than one exact string,
 * so a typo would not crash — it would quietly build a room under the wrong map name.
 * That leniency is the problem this constant addresses: it means nothing anywhere will
 * tell you the id is wrong until someone plays the wrong world.
 *
 * Used by anything that CREATES a frontier (a menu item, a host config, a dev autostart)
 * rather than anything that CONSUMES one. Consumers keep using `isAureliaFrontierMap`,
 * which is deliberately loose so the old ids keep working.
 */
export const AURELIA_FRONTIER_MAP_ID = 'aurelia_frontier';

/**
 * Is this map id the frontier?
 *
 * Substring matching, deliberately, because the frontier is addressed by
 * several historical ids across the codebase (`aurelia`,
 * `aurelia_frontier`, and the autostart query's own spelling). Tightening it to
 * an exact match is a behaviour change and belongs with a migration of those
 * call sites, not with the addition of the multiplayer entry point.
 */
export function isAureliaFrontierMap(mapId: string | null | undefined): boolean {
  if (typeof mapId !== 'string') return false;
  return mapId.includes('aurelia');
}

/**
 * Total world extent, edge to edge, in metres.
 *
 * Paired with `AURELIA_TERRAIN_CONFIG.worldHalf` in
 * `packages/shared-contracts/src/spatial/aurelia-terrain.ts`; the two literals
 * are kept separate deliberately (no cross-import) and
 * `test/shared/aurelia-terrain.test.ts` pins them equal.
 */
export const AURELIA_WORLD_SIZE = 10000;

/** Half of `AURELIA_WORLD_SIZE`. */
export const AURELIA_WORLD_HALF = AURELIA_WORLD_SIZE / 2;

/**
 * Solid level barrier. Players and AI agents cannot move beyond this box.
 *
 * Shared for the same reason as the map id: the server uses this as the
 * authoritative world boundary, and a client-side copy of "how far can you
 * walk" is a copy the client could edit.
 */
export const AURELIA_PLAYABLE_HALF = 4900;

export type AureliaZoneId =
  | 'sunwell-meadow'
  | 'willowmere-orchard'
  | 'greenford-fields'
  | 'old-road'
  | 'crownspire-approach'
  | 'verdant-hollow'
  | 'ash-wastes'
  | 'riverwatch-bend'
  | 'saltgate-shore'
  | 'emberfall-approach'
  // ── Four corridors, 2026-10-09 ──────────────────────────────────────────
  // North: Stonecrag. East: Verdant Deep (removed 2026-10-10 — unreachable
  // under the measured forest gradient; see the removal note in the table).
  // South: Sunward Downs. West: coast.
  // ids are stable content keys — quests, spawns and persistence reference
  // them by string, so renaming one is a migration, not an edit.
  | 'stonecrag-verge'
  | 'windfold-pass'
  | 'stonecrag-spine'
  | 'high-kirk'
  | 'southdown-cross'
  | 'harvest-folds'
  | 'wayfarers-fold'
  | 'sunward-abbey'
  | 'downs-vigil'
  | 'west-march'
  | 'cliff-road'
  | 'tide-wrack'
  | 'grey-harbour';

/**
 * A themed region of the world that owns its own spawners.
 *
 * `level` is the base level for the zone; individual spawns roll within
 * `levelVariance` either side of it. A forest zone set to 8 means a player who
 * walks in is meeting meaningfully harder enemies than the level-2 meadow,
 * which is the entire point of zoning the world.
 */
export interface AureliaSpawnZone {
  id: AureliaZoneId;
  label: string;
  biome: AureliaBiome;
  /** Centre of the zone in world XZ. */
  x: number;
  z: number;
  /** Radius in metres. Spawners are scattered inside this disc. */
  radius: number;
  /** Base enemy level for the zone. */
  level: number;
  /** Enemies roll in [level - variance, level + variance], clamped to >= 1. */
  levelVariance: number;
  /** How many spawners this zone seeds. */
  spawnerCount: number;
  /** Concurrent enemies allowed across the whole zone. */
  populationCap: number;
  /** Radius around each spawner that enemies may appear in. */
  spawnRadius: number;
  /** Candidate enemies. Only types that fit the biome appear here. */
  roster: readonly AureliaZoneEnemy[];
  /**
   * Distance from the zone centre the player must reach to discover it.
   * Infinity means the zone is known from the start.
   */
  discoveryRadius: number;
  /**
   * Hard gate: the zone produces nothing until it is discovered. This is the
   * "one spawn point in the middle, the rest unlock by walking" behaviour.
   */
  locked: boolean;
  /** Short line shown when the zone is discovered. */
  discoveryLine: string;
}

/**
 * Pack role, mirroring `FrontierPackManifest`'s `PackRole` numbering.
 *
 * A plain number rather than an import to the client's manifest: this module is
 * authored content with no engine imports at all, and the numbering is asserted
 * where the two are joined, in `DummyEnemySystem.createVisualEntity`. Left
 * undefined it means SWARMER, which is what every zone entry did before roles
 * existed here.
 */
export type AureliaZoneRole = 0 | 1 | 2 | 3 | 4;

/** One entry in a zone's weighted enemy roster. */
export interface AureliaZoneEnemy {
  enemyType: 'default' | 'flyingMask';
  /** The shared variant union — see `gameplay/enemy-variants.ts`. */
  variantId: EnemyVariantId;
  /** Relative selection weight within the zone. */
  weight: number;
  /**
   * What this entry IS for, not just what it looks like.
   *
   * Until this existed a zone could only express "which mesh", so every enemy
   * Aurelia produced was a SWARMER: the shaman and kiter logic existed, was
   * tested, and was reachable only from the single automatic pack that spawns
   * once at mode start. A district therefore produced an endless stream of
   * identical grunts and never a healer, which is why the smarter enemies read
   * as missing rather than as rare.
   *
   * 0 swarmer, 1 tank, 2 ranged kiter, 3 support shaman, 4 flying harasser.
   */
  packRole?: AureliaZoneRole;
}

/** Runtime state of a zone, owned by the spawn system. */
export interface AureliaZoneState {
  id: AureliaZoneId;
  discovered: boolean;
  /** Number of live enemies attributed to this zone. */
  alive: number;
}

/**
 * Zone table.
 *
 * Placement notes:
 * - `sunwell-meadow` sits near the origin and is the only unlocked zone, so
 *   the opening minutes of the game are a calm, readable lowland.
 * - Levels ramp outward from that start: meadow 1, neighbouring towns 3, the
 *   roads and citadel approach 4-6, the wastes and shore 6-8, and the deepwood
 *   fort 12. Walking east therefore always trends upward in danger.
 * - Every zone centre is on reachable ground well inside
 *   AURELIA_PLAYABLE_HALF (4900), and discovery radii are 70-110m, so a zone is
 *   always unlocked by the time its compass marker is plausibly reachable.
 * - Radii are 64-160m and the simulation tiers are NOT a flat distance cut:
 *   dormancy is measured against each zone's own diameter, so a mob never goes
 *   dormant while the player is inside the district it belongs to. A zone radius
 *   is therefore a DENSITY and REACH decision only — raising one does not make
 *   its far half invisible, which is what used to happen and what emptied the
 *   meadow (see the note on `sunwell-meadow`).
 * - Rosters are biome-flavoured: `canopy-stalker` dominates deepwood and
 *   marsh, `rot-mask` (the ranged flying mask) clusters on the shore, the
 *   roads, and the citadel approach, and `decay-husk` fills the open lowlands.
 */
/**
 * THE 2026-09-30 DOUBLING — read this before tuning any single zone
 * ----------------------------------------------------------
 * `radius`, `spawnRadius` and `populationCap` were all doubled, in every zone,
 * in one pass. That is not three independent changes, and doing only the
 * radius would have made the world EMPTIER, which is the opposite of the
 * intent.
 *
 * Zone density is `populationCap / (π · radius²)`. Doubling the radius alone
 * quarters the density per square metre while the mob COUNT stays exactly as
 * it was: the same 85 mobs, spread over four times the ground, so every
 * district reads emptier and the world looks less alive rather than more.
 * The radius is how far a district reaches; `populationCap` is how much lives
 * in it. "Bigger districts, more to find in them" is both numbers moving.
 *
 * Moving `populationCap` is what makes the intent testable: Σ caps goes 85 →
 * 170, still comfortably inside `MAX_FRONTIER_PACK_ACTORS` (256), which is a
 * SESSION-wide cap and so does not need raising. A player standing in a
 * district now sees roughly twice the mob count over roughly twice the area,
 * so the world reads as populated rather than as one encounter spread thin.
 *
 * `spawnRadius` moves with them because it is the radius of the cluster a
 * single spawner owns. Holding it fixed while the district grew fourfold would
 * have left each district as a few tight clumps in a much larger disc — the
 * mobs would still be "in" the zone and the zone would still look empty, which
 * is the exact symptom the meadow's radius comment above describes having
 * already been fixed once.
 *
 * What doubling does NOT change, and was checked before doing it:
 *
 *  - Spawn legality. The server samples within `spawnRadius` of an authored
 *    spawner, not across the whole disc, so the reach from a zone centre is
 *    `radius/(spawnerCount+1) + spawnRadius` — 71 m at worst here, well inside
 *    `AURELIA_PLAYABLE_HALF` (4900).
 *  - Client spawner-site placement. Acceptance stays between 55% and 100% per
 *    candidate with 60 rejection attempts, i.e. a margin of ~10²⁵, and
 *    `maxAlive` compensates for any shortfall anyway.
 *  - Session totals. 170 < 256, so the actor cap is not in play.
 *
 * What it DID change, and what had to be fixed alongside it:
 *
 *  - The mob LEASH is `zone.radius` (`DummyEnemySpawnerEvaluator`), and the mob
 *    integration path runs no bounds test of its own — a leash circle that left
 *    the world would park mobs on impassable ground deliberately. The leash is
 *    now clamped to the playable half-extent; see `resolveAureliaLeashRadius`.
 *  - Zone discs now overlap, and `AureliaZoneRegistry` attributed a mob to the
 *    FIRST zone whose disc contained it. Widening the discs made that
 *    mis-attribution far more reachable: Sunwell Meadow is index 0, so its
 *    doubled disc swallowed Verdant Hollow's inner region and Verdant Hollow
 *    read as unpopulated while full of mobs. Attribution is now NEAREST-CENTRE.
 *  - The dormancy cut is the zone's own diameter, so it roughly doubled too
 *    (281-321 m → 441-641 m). On a map where every district sits within ~700 m
 *    of the origin that means far-field districts stop ever going dormant,
 *    which is a load increase rather than a bug, and it is why the doubling
 *    should be read as "the whole world is awake".
 */
export const AURELIA_SPAWN_ZONES: readonly AureliaSpawnZone[] = [  {
    id: 'sunwell-meadow',
    label: 'Sunwell Meadow',
    biome: 'lowland',
    x: 178,
    z: 128,
    // The player spawns at the centre of this zone (see AURELIA_STARTING_SPAWN).
    //
    // 64 m is a DENSITY choice, not a workaround, and it used to be a workaround.
    // It was once 150, and the symptom was an apparently empty meadow: the
    // spawn system's dormancy cut was a flat 100 m, so a spawner 120 m out was
    // dormant and refused to spawn, and the ones that did spawn in the 50-100 m
    // band were throttled while still occupying the zone's population cap. The
    // zone read as full and looked empty at the same time. The fix at the time
    // was to shrink this ONE zone below the cut, which worked and was also why
    // the other nine kept the bug.
    //
    // The cut is now the zone's own diameter
    // (`resolveDormantDistanceSquared` in DummyEnemySpawnerEvaluator), so a mob
    // cannot go dormant while the player is inside the district it belongs to,
    // and a dormant mob no longer occupies the cap.
    //
    // DOUBLED 2026-09-30, along with every other zone's radius, spawnRadius and
    // populationCap — see the block note above AURELIA_SPAWN_ZONES for why all
    // three had to move together rather than the radius alone.
    radius: 128,
    level: 1,
    levelVariance: 1,
    spawnerCount: 3,
    populationCap: 8,
    spawnRadius: 24,
    roster: [
      { enemyType: 'default', variantId: 'decay-husk', weight: 4 },
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 1 },
      { enemyType: 'default', variantId: 'harpy-clutch', weight: 2 },
      { enemyType: 'default', variantId: 'sun-adept', weight: 2 },
      { enemyType: 'default', variantId: 'obsidian-choir', weight: 1 },
    ],
    // Known from the start: this is the starting zone.
    discoveryRadius: 0,
    locked: false,
    discoveryLine: 'The meadow around Sunwell is quiet. For now.',
  },
  {
    id: 'willowmere-orchard',
    label: 'Willowmere Orchard',
    biome: 'lowland',
    x: -318,
    z: 268,
    radius: 280,
    level: 3,
    levelVariance: 1,
    spawnerCount: 4,
    populationCap: 14,
    spawnRadius: 26,
    roster: [
      { enemyType: 'default', variantId: 'decay-husk', weight: 4 },
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 2 },
      // First kiter the player can meet. Weight 1 against a 6 total, so roughly
      // one in seven spawns in this district is the thing that shoots at you —
      // often enough to teach the pattern, rare enough that the orchard is
      // still mostly husks.
      { enemyType: 'default', variantId: 'rot-mask', weight: 1, packRole: 2 },
      { enemyType: 'default', variantId: 'rootscourge', weight: 2 },
      // One marsh body at weight 1, so a low-level player meets the set early
      // without the district's difficulty moving.
      { enemyType: 'default', variantId: 'bog-fiend', weight: 1 },
    ],
    discoveryRadius: 90,
    locked: true,
    discoveryLine: 'Willowmere Orchard. The husks are bolder here.',
  },
  {
    id: 'greenford-fields',
    label: 'Greenford Fields',
    biome: 'lowland',
    x: -58,
    z: 316,
    radius: 300,
    level: 3,
    levelVariance: 1,
    spawnerCount: 3,
    populationCap: 12,
    spawnRadius: 28,
    roster: [
      { enemyType: 'default', variantId: 'decay-husk', weight: 5 },
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 2 },
      // The first shaman in the world. Greenford is the second district the
      // player unlocks, so this is where "not everything here is trying to hit
      // me" gets introduced — one in eight spawns, and it never walks at you.
      { enemyType: 'default', variantId: 'rot-mask', weight: 1, packRole: 3 },
      // Same idea as the orchard: one early sighting, at the lowest weight.
      { enemyType: 'default', variantId: 'bog-witch', weight: 1 },
    ],
    discoveryRadius: 100,
    locked: true,
    discoveryLine: 'Greenford Fields. Something moves between the furrows.',
  },
  {
    id: 'old-road',
    label: 'The Old Road',
    biome: 'road',
    x: 20,
    z: 40,
    radius: 260,
    level: 4,
    levelVariance: 2,
    spawnerCount: 5,
    populationCap: 18,
    spawnRadius: 30,
    roster: [
      { enemyType: 'default', variantId: 'decay-husk', weight: 3 },
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 3 },
      { enemyType: 'flyingMask', variantId: 'rot-mask', weight: 1 },
      // A ground shaman under the drifting masks. The masks are the visible
      // threat here; the shaman is the reason a fight you were winning keeps
      // not being over.
      { enemyType: 'default', variantId: 'rot-mask', weight: 1, packRole: 3 },
    ],
    discoveryRadius: 70,
    locked: true,
    discoveryLine: 'The Old Road. Masks drift above the stones.',
  },
  {
    id: 'crownspire-approach',
    label: 'Crownspire Approach',
    biome: 'citadel',
    x: 0,
    z: 96,
    radius: 220,
    level: 6,
    levelVariance: 2,
    spawnerCount: 5,
    populationCap: 20,
    spawnRadius: 24,
    roster: [
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 4 },
      { enemyType: 'flyingMask', variantId: 'rot-mask', weight: 3 },
      // The citadel approach is where the player meets a mob that holds back
      // and shoots rather than one that closes. It is the role that teaches
      // "distance is a resource" before Crownspire itself asks for it.
      { enemyType: 'default', variantId: 'rot-mask', weight: 2, packRole: 2 },
    ],
    discoveryRadius: 80,
    locked: true,
    discoveryLine: 'The Crownspire Approach. Hold your nerve.',
  },
  {
    id: 'emberfall-approach',
    label: 'Emberfall Approach',
    biome: 'lowland',
    x: 296,
    z: -262,
    radius: 290,
    level: 7,
    levelVariance: 2,
    spawnerCount: 4,
    populationCap: 18,
    spawnRadius: 26,
    roster: [
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 4 },
      { enemyType: 'default', variantId: 'decay-husk', weight: 2 },
      { enemyType: 'flyingMask', variantId: 'rot-mask', weight: 1 },
      { enemyType: 'default', variantId: 'rot-mask', weight: 1, packRole: 3 },
      // The approach to the ash wastes, so it carries a taste of them.
      { enemyType: 'default', variantId: 'ash-covenant', weight: 1 },
    ],
    discoveryRadius: 95,
    locked: true,
    discoveryLine: 'Emberfall Approach. The ground is hot underfoot.',
  },
  {
    id: 'ash-wastes',
    label: 'The Ash Wastes',
    biome: 'lowland',
    x: -142,
    z: -236,
    radius: 320,
    level: 8,
    levelVariance: 2,
    spawnerCount: 5,
    populationCap: 22,
    spawnRadius: 32,
    roster: [
      { enemyType: 'default', variantId: 'decay-husk', weight: 4 },
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 3 },
      { enemyType: 'flyingMask', variantId: 'rot-mask', weight: 2 },
      // The Wastes is where the roster stops being a crowd. A brute to break
      // your approach and a shaman behind it to undo whatever you do about that
      // is the first district that asks for target priority, and it is the last
      // one before Verdant Hollow stops playing fair.
      { enemyType: 'default', variantId: 'decay-husk', weight: 2, packRole: 1 },
      { enemyType: 'default', variantId: 'rot-mask', weight: 1, packRole: 3 },
      // The ash set. An ash district with no ash covenant in it was the one
      // place on the map where the biome promised something the roster did not.
      { enemyType: 'default', variantId: 'ash-covenant', weight: 2 },
      { enemyType: 'default', variantId: 'abyssal-lords', weight: 1 },
    ],
    discoveryRadius: 105,
    locked: true,
    discoveryLine: 'The Ash Wastes. Everything here has burned at least once.',
  },
  {
    id: 'riverwatch-bend',
    label: 'Riverwatch Bend',
    biome: 'marsh',
    x: 196,
    z: -104,
    radius: 240,
    level: 5,
    levelVariance: 2,
    spawnerCount: 3,
    populationCap: 14,
    spawnRadius: 24,
    roster: [
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 4 },
      { enemyType: 'default', variantId: 'decay-husk', weight: 2 },
      { enemyType: 'default', variantId: 'rot-mask', weight: 1, packRole: 2 },
      { enemyType: 'default', variantId: 'bog-witch', weight: 3 },
      { enemyType: 'default', variantId: 'nightmare-raptor', weight: 2 },
      { enemyType: 'default', variantId: 'bog-fiend', weight: 3 },
      { enemyType: 'default', variantId: 'drowned-court', weight: 2 },
    ],
    discoveryRadius: 80,
    locked: true,
    discoveryLine: 'Riverwatch Bend. The reeds hide more than birds.',
  },
  {
    id: 'saltgate-shore',
    label: 'Saltgate Shore',
    biome: 'shore',
    x: 22,
    z: -128,
    radius: 260,
    level: 6,
    levelVariance: 2,
    spawnerCount: 4,
    populationCap: 16,
    spawnRadius: 30,
    roster: [
      { enemyType: 'default', variantId: 'decay-husk', weight: 4 },
      { enemyType: 'flyingMask', variantId: 'rot-mask', weight: 3 },
      { enemyType: 'default', variantId: 'rot-mask', weight: 1, packRole: 3 },
      { enemyType: 'default', variantId: 'bog-witch', weight: 2 },
      { enemyType: 'default', variantId: 'bog-fiend', weight: 2 },
      { enemyType: 'default', variantId: 'harpy-clutch', weight: 2 },
    ],
    discoveryRadius: 85,
    locked: true,
    discoveryLine: 'Saltgate Shore. The tide brings more than water.',
  },
  {
    id: 'verdant-hollow',
    label: 'Verdant Hollow',
    biome: 'deepwood',
    x: 356,
    z: 292,
    radius: 300,
    level: 12,
    levelVariance: 3,
    spawnerCount: 6,
    populationCap: 28,
    spawnRadius: 28,
    roster: [
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 5 },
      { enemyType: 'default', variantId: 'decay-husk', weight: 3 },
      { enemyType: 'flyingMask', variantId: 'rot-mask', weight: 2 },
      // The full spread, at the deepest level in the game: something to kill at
      // range, something that will not let you kill it at range, and something
      // in the way while you try.
      { enemyType: 'default', variantId: 'rot-mask', weight: 2, packRole: 2 },
      { enemyType: 'default', variantId: 'rot-mask', weight: 2, packRole: 3 },
      { enemyType: 'default', variantId: 'decay-husk', weight: 2, packRole: 1 },
    
      { enemyType: 'default', variantId: 'nightmare-raptor', weight: 2 },
      // THE TITAN, rare, and back on purpose.
      //
      // It was removed from three zone rosters in `2d8ea8f9` with the note
      // "boss is not a regular mob" - and the boss path that implies was
      // never built. `FrontierBossControllerSystem` REACTS to a `boss_`-prefixed
      // variant arriving; nothing SENDS one, and the encounter table that
      // would (`BiomeEncounterDefinition` in `world-production.ts`) belongs to
      // the procedural-chunk world, not to Aurelia's rosters.
      //
      // So the removal left a fully authored archetype - pack archetypes in
      // all three bands, a prefab, a model, two items that reference it - that
      // no player could ever meet. It is back here at weight 1, as a tank, in
      // the deepest district in the game: rare enough to read as an
      // encounter, present enough that the content is not dead.
      //
      // When the boss encounter lands, THIS entry is the thing to remove - and
      // `FrontierZoneRosterVariants.test.ts` pins both halves, so neither can
      // be forgotten.
      { enemyType: 'default', variantId: 'jungle-titan', weight: 1, packRole: 1 },
      { enemyType: 'default', variantId: 'caiman-warden', weight: 2 },
      { enemyType: 'default', variantId: 'blood-monarch', weight: 2 },
    ],
    discoveryRadius: 110,
    locked: true,
    discoveryLine: 'Verdant Hollow. The old-growth has its own rulers now.',
  },

  /* ────────────────────────────────────────────────────────────────────────
   * THE FOUR CORRIDORS — added 2026-10-09
   *
   * The ten zones above sit inside a ~700 m disc at the origin: about 1.5 %
   * of a 100 km² world. Everything past that disc was authored terrain with
   * nothing in it, which reads as "the map is empty" no matter how good the
   * centre is.
   *
   * These seventeen extend that centre outward along FOUR CORRIDORS — north
   * (Stonecrag), east (Verdant Deep), south (Sunward Downs), west (coast) —
   * with one zone every 600-900 m, so a player who walks in any direction
   * meets the NEXT district before the current one runs out. A chain of
   * districts rather than scattered islands: the walk between them is the
   * content, and the far zones are the destinations.
   *
   * Level ramp: the low bands start at 5 where a corridor leaves the
   * lowlands and climb outward; the east corridor is the steepest (13 → 17)
   * because it runs into the old-growth, which is the map's hardest ground.
   *
   * CAPS: these thirteen sum to 170 on top of the original 170 = 340, inside
   * `MAX_FRONTIER_PACK_ACTORS` (512). The sum is asserted, not eyeballed —
   * `test/shared/aurelia-zones.test.ts` fails if a future edit pushes it over,
   * because the failure mode (table-order tail zones never spawning) is
   * silent at runtime. (Four Verdant Deep districts were removed 2026-10-10
   * as unreachable content — see the removal note in the table — which took
   * the corridor sum from 230 to 170.)
   *
   * PLACEMENT RULES, verified by `test/client/AureliaZonePlacement.test.ts`
   * against the REAL `isAureliaWalkable`:
   *   - east stops at x ≈ 2450: past that the deep-forest thicket
   *     (density > 0.35) is unwalkable ground, and a zone there would spawn
   *     mobs no player can reach;
   *   - west stops at x ≈ -3150: the ocean basin begins at x = -3500;
   *   - north/south run to the mountain band and the downs, which are walkable
   *     by design (the terrain module's contract: hills are always walkable).
   * ──────────────────────────────────────────────────────────────────────── */

  // ── NORTH: Stonecrag corridor ───────────────────────────────────────────
  {
    id: 'stonecrag-verge',
    label: 'Stonecrag Verge',
    biome: 'mountain',
    x: -60,
    z: -780,
    radius: 240,
    level: 5,
    levelVariance: 2,
    spawnerCount: 4,
    populationCap: 12,
    spawnRadius: 26,
    roster: [
      { enemyType: 'default', variantId: 'decay-husk', weight: 5 },
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 2 },
      { enemyType: 'default', variantId: 'rot-mask', weight: 1, packRole: 3 },
      { enemyType: 'default', variantId: 'rootscourge', weight: 1 },
      { enemyType: 'default', variantId: 'obsidian-choir', weight: 2 },
      { enemyType: 'default', variantId: 'drake-ascendant', weight: 2 },
      { enemyType: 'default', variantId: 'caiman-warden', weight: 2 },
    ],
    discoveryRadius: 90,
    locked: true,
    discoveryLine: 'Stonecrag Verge. The standing stones are set on purpose.',
  },
  {
    id: 'windfold-pass',
    label: 'Windfold Pass',
    biome: 'mountain',
    x: -140,
    z: -1500,
    radius: 250,
    level: 8,
    levelVariance: 2,
    spawnerCount: 4,
    populationCap: 13,
    spawnRadius: 26,
    roster: [
      { enemyType: 'default', variantId: 'decay-husk', weight: 4 },
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 3 },
      { enemyType: 'flyingMask', variantId: 'rot-mask', weight: 1 },
      { enemyType: 'default', variantId: 'rot-mask', weight: 1, packRole: 2 },
    ],
    discoveryRadius: 95,
    locked: true,
    discoveryLine: 'Windfold Pass. Count the cairns before you climb.',
  },
  {
    id: 'stonecrag-spine',
    label: 'The Stonecrag Spine',
    biome: 'mountain',
    x: -40,
    z: -2350,
    radius: 260,
    level: 11,
    levelVariance: 3,
    spawnerCount: 5,
    populationCap: 14,
    spawnRadius: 28,
    roster: [
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 4 },
      { enemyType: 'default', variantId: 'decay-husk', weight: 3 },
      { enemyType: 'flyingMask', variantId: 'rot-mask', weight: 2 },
      { enemyType: 'default', variantId: 'decay-husk', weight: 2, packRole: 1 },
      { enemyType: 'default', variantId: 'rot-mask', weight: 1, packRole: 3 },
      // The upper crag. A mountain district without its drake is unfinished.
      { enemyType: 'default', variantId: 'drake-ascendant', weight: 2 },
    ],
    discoveryRadius: 100,
    locked: true,
    discoveryLine: 'The Stonecrag Spine. The wind carries a bell you cannot place.',
  },
  {
    id: 'high-kirk',
    label: 'The High Kirk',
    biome: 'mountain',
    x: 170,
    z: -3250,
    radius: 260,
    level: 14,
    levelVariance: 3,
    spawnerCount: 5,
    populationCap: 15,
    spawnRadius: 28,
    roster: [
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 4 },
      { enemyType: 'default', variantId: 'decay-husk', weight: 3 },
      { enemyType: 'flyingMask', variantId: 'rot-mask', weight: 2, packRole: 4 },
      { enemyType: 'default', variantId: 'decay-husk', weight: 2, packRole: 1 },
      { enemyType: 'default', variantId: 'rot-mask', weight: 2, packRole: 3 },
      // Apex of the mountain chain, level 14.
      { enemyType: 'default', variantId: 'drake-ascendant', weight: 2 },
      { enemyType: 'default', variantId: 'blood-monarch', weight: 1 },
    ],
    discoveryRadius: 110,
    locked: true,
    discoveryLine: 'The High Kirk. Its bells have not stopped, and no one climbs to silence them.',
  },

  // ── EAST: removed 2026-10-10 ─────────────────────────────────────────────
  // The Verdant Deep corridor (briar-reach 13, deepwood-edge 14, elder-grove
  // 16, thicket-verge 17) was removed as UNREACHABLE CONTENT. Under the
  // measured forest gradient — `base = smoothstep(-0.45, 0.85, nx)`, the
  // deliberate art direction that took the map from ~3,200 to ~7,300 trees —
  // everything east of verdant-hollow is closed-canopy thicket
  // (density 0.51…0.96 at those four centres, > the 0.35 impassable
  // threshold). A census of walkable discs found ZERO homes of any size
  // east of x ≈ 380, even at 40 % of the authored radii, so there was no
  // position the districts could be moved TO: the server would have armed
  // them, the spawners would have sat inside thicket cells the nav grid
  // blocks, and no player could ever arrive — the "spawns but nobody can
  // reach it" class this file's placement test exists to catch. The level
  // 13-17 content is re-authorable from git history once the map's forest
  // design has walkable ground for it.

  // ── SOUTH: Sunward Downs corridor ───────────────────────────────────────
  {
    id: 'southdown-cross',
    label: 'Southdown Crossing',
    biome: 'downs',
    x: -70,
    z: 820,
    radius: 260,
    level: 5,
    levelVariance: 2,
    spawnerCount: 4,
    populationCap: 12,
    spawnRadius: 26,
    roster: [
      { enemyType: 'default', variantId: 'decay-husk', weight: 5 },
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 2 },
      { enemyType: 'default', variantId: 'rot-mask', weight: 1, packRole: 2 },
      { enemyType: 'default', variantId: 'bog-witch', weight: 2 },
      { enemyType: 'default', variantId: 'ash-covenant', weight: 3 },
      { enemyType: 'default', variantId: 'abyssal-lords', weight: 1 },
    ],
    discoveryRadius: 90,
    locked: true,
    discoveryLine: 'Southdown Crossing. The road south is longer than it looks.',
  },
  {
    id: 'harvest-folds',
    label: 'The Harvest Folds',
    biome: 'downs',
    x: -330,
    z: 1450,
    radius: 280,
    level: 7,
    levelVariance: 2,
    spawnerCount: 4,
    populationCap: 14,
    spawnRadius: 28,
    roster: [
      { enemyType: 'default', variantId: 'decay-husk', weight: 5 },
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 2 },
      { enemyType: 'flyingMask', variantId: 'rot-mask', weight: 1 },
      { enemyType: 'default', variantId: 'rot-mask', weight: 1, packRole: 3 },
    ],
    discoveryRadius: 95,
    locked: true,
    discoveryLine: 'The Harvest Folds. The sheaves are bound in rows of nine.',
  },
  {
    id: 'wayfarers-fold',
    label: "Wayfarer's Fold",
    biome: 'downs',
    x: 60,
    z: 2200,
    radius: 280,
    level: 9,
    levelVariance: 2,
    spawnerCount: 4,
    populationCap: 14,
    spawnRadius: 28,
    roster: [
      { enemyType: 'default', variantId: 'decay-husk', weight: 4 },
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 3 },
      { enemyType: 'flyingMask', variantId: 'rot-mask', weight: 2 },
      { enemyType: 'default', variantId: 'rot-mask', weight: 1, packRole: 3 },
    ],
    discoveryRadius: 100,
    locked: true,
    discoveryLine: "Wayfarer's Fold. Someone has left bread on the wayside marker.",
  },
  {
    id: 'sunward-abbey',
    label: 'The Sunward Abbey',
    biome: 'downs',
    x: -160,
    z: 3050,
    radius: 260,
    level: 12,
    levelVariance: 3,
    spawnerCount: 4,
    populationCap: 13,
    spawnRadius: 26,
    roster: [
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 4 },
      { enemyType: 'default', variantId: 'decay-husk', weight: 3 },
      { enemyType: 'flyingMask', variantId: 'rot-mask', weight: 2 },
      { enemyType: 'default', variantId: 'decay-husk', weight: 1, packRole: 1 },
      { enemyType: 'default', variantId: 'rot-mask', weight: 1, packRole: 3 },
      // The high downs. Apex bodies only from here up.
      { enemyType: 'default', variantId: 'blood-monarch', weight: 1 },
      { enemyType: 'default', variantId: 'abyssal-lords', weight: 1 },
    ],
    discoveryRadius: 100,
    locked: true,
    discoveryLine: 'The Sunward Abbey. Its windows face the wrong sun, and it is warm.',
  },
  {
    id: 'downs-vigil',
    label: 'The Downs Vigil',
    biome: 'downs',
    x: -180,
    z: 3750,
    radius: 250,
    level: 14,
    levelVariance: 3,
    spawnerCount: 4,
    populationCap: 13,
    spawnRadius: 26,
    roster: [
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 4 },
      { enemyType: 'default', variantId: 'decay-husk', weight: 3 },
      { enemyType: 'flyingMask', variantId: 'rot-mask', weight: 2, packRole: 4 },
      { enemyType: 'default', variantId: 'rot-mask', weight: 2, packRole: 3 },
      // The end of the downs line, level 14.
      { enemyType: 'default', variantId: 'blood-monarch', weight: 2 },
      { enemyType: 'default', variantId: 'abyssal-lords', weight: 1 },
    ],
    discoveryRadius: 105,
    locked: true,
    discoveryLine: 'The Downs Vigil. A fire has been kept here with no keeper.',
  },

  // ── WEST: the coast corridor ────────────────────────────────────────────
  {
    id: 'west-march',
    label: 'The West March',
    biome: 'lowland',
    x: -820,
    z: 90,
    radius: 260,
    level: 5,
    levelVariance: 2,
    spawnerCount: 4,
    populationCap: 12,
    spawnRadius: 26,
    roster: [
      { enemyType: 'default', variantId: 'decay-husk', weight: 5 },
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 2 },
      { enemyType: 'default', variantId: 'rot-mask', weight: 1, packRole: 3 },
    ],
    discoveryRadius: 90,
    locked: true,
    discoveryLine: 'The West March. West of here the land ends in salt and silence.',
  },
  {
    id: 'cliff-road',
    label: 'Cliff Road',
    biome: 'coast',
    x: -1550,
    z: 180,
    radius: 280,
    level: 7,
    levelVariance: 2,
    spawnerCount: 4,
    populationCap: 13,
    spawnRadius: 28,
    roster: [
      { enemyType: 'default', variantId: 'decay-husk', weight: 4 },
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 3 },
      { enemyType: 'flyingMask', variantId: 'rot-mask', weight: 2 },
      { enemyType: 'default', variantId: 'rot-mask', weight: 1, packRole: 2 },
      { enemyType: 'default', variantId: 'nightmare-raptor', weight: 2 },
      { enemyType: 'default', variantId: 'drowned-court', weight: 2 },
      { enemyType: 'default', variantId: 'kraken-tide', weight: 2 },
    ],
    discoveryRadius: 95,
    locked: true,
    discoveryLine: 'Cliff Road. The wrecks below are not all from shipwrecks.',
  },
  {
    id: 'tide-wrack',
    label: 'Tide Wrack',
    biome: 'coast',
    x: -2350,
    z: 60,
    radius: 260,
    level: 9,
    levelVariance: 2,
    spawnerCount: 4,
    populationCap: 13,
    spawnRadius: 26,
    roster: [
      { enemyType: 'default', variantId: 'decay-husk', weight: 4 },
      { enemyType: 'flyingMask', variantId: 'rot-mask', weight: 3, packRole: 4 },
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 2 },
      { enemyType: 'default', variantId: 'rot-mask', weight: 1, packRole: 3 },
      // Coast at level 9: the tide set, at last.
      { enemyType: 'default', variantId: 'kraken-tide', weight: 1 },
      { enemyType: 'default', variantId: 'drowned-court', weight: 1 },
    ],
    discoveryRadius: 95,
    locked: true,
    discoveryLine: 'Tide Wrack. The sea returns what it takes, changed.',
  },
  {
    id: 'grey-harbour',
    label: 'Grey Harbour',
    biome: 'coast',
    x: -3150,
    z: 150,
    radius: 240,
    level: 11,
    levelVariance: 3,
    spawnerCount: 4,
    populationCap: 12,
    spawnRadius: 26,
    roster: [
      { enemyType: 'default', variantId: 'decay-husk', weight: 4 },
      { enemyType: 'flyingMask', variantId: 'rot-mask', weight: 3, packRole: 4 },
      { enemyType: 'default', variantId: 'canopy-stalker', weight: 2 },
      { enemyType: 'default', variantId: 'rot-mask', weight: 2, packRole: 3 },
      // The harbour is the deepest coast district, so it gets the deeper set.
      { enemyType: 'default', variantId: 'kraken-tide', weight: 2 },
      { enemyType: 'default', variantId: 'caiman-warden', weight: 1 },
    ],
    discoveryRadius: 100,
    locked: true,
    discoveryLine: 'Grey Harbour. Every sail in this harbour flies no flag.',
  },
];

/** The zone the player spawns into; always unlocked. */
export const AURELIA_STARTING_ZONE_ID: AureliaZoneId = 'sunwell-meadow';

/**
 * The largest leash a zone may have without letting its mobs walk off the map.
 *
 * A leash is a disc CENTRED ON THE ZONE, and the mob integration path runs no
 * bounds test of its own — the ±`AURELIA_PLAYABLE_HALF` check lives in the
 * player's `resolveMovement` and is never reached for a mob. `applyLeash` then
 * writes its clamped position straight into the kernel buffer, so a leash
 * circle that hangs over the edge does not merely let a mob wander out there:
 * it deliberately parks the mob on impassable ground once the mob reaches the
 * circle, and the unstick branch tells a mob standing outside the walkable set
 * to keep moving without a geometry test.
 *
 * So the clamp has to be on the RADIUS, and it has to account for the zone's
 * own offset from the origin. The constraint is that the whole disc stays
 * inside the playable square, which is
 *
 *     radius <= min( HALF - |x| , HALF - |z| )
 *
 * — the tighter of the two axes, because the disc is symmetric and it is the
 * near edge of the world that matters on both.
 *
 * This is not a silent cap and it is not a rounding concern. On the 10 km map
 * the clamp is currently INERT — the tightest authored zone (Verdant Hollow,
 * centred 356 m out with a doubled 300 m leash) reaches x = 656, well inside
 * the 4900 m playable half — and the function is retained because it is the
 * only thing that keeps a future zone edit or radius retune from parking mobs
 * off the edge of the map. It DID bind on the old 1024 m map: Verdant Hollow's
 * 300 m leash clamped to 140 m there, undoing the doubling for that district.
 */
export function resolveAureliaLeashRadius(
  zone: Pick<AureliaSpawnZone, 'x' | 'z' | 'radius'>,
): number {
  const marginX = AURELIA_PLAYABLE_HALF - Math.abs(zone.x);
  const marginZ = AURELIA_PLAYABLE_HALF - Math.abs(zone.z);
  const worldLimit = Math.max(0, Math.min(marginX, marginZ));
  return Math.max(2, Math.min(zone.radius, worldLimit));
}

/** Zones that are known to the player before they have walked anywhere. */
export function getInitiallyDiscoveredZoneIds(): AureliaZoneId[] {
  return AURELIA_SPAWN_ZONES.filter((zone) => !zone.locked).map((zone) => zone.id);
}

export function getAureliaSpawnZone(zoneId: AureliaZoneId): AureliaSpawnZone | null {
  return AURELIA_SPAWN_ZONES.find((zone) => zone.id === zoneId) ?? null;
}

/**
 * Roll a level for one spawn in a zone.
 * Deterministic given `random01` so tests can pin it.
 */
export function rollZoneLevel(zone: AureliaSpawnZone, random01: number): number {
  const span = zone.levelVariance * 2;
  const offset = (random01 - 0.5) * span;
  return Math.max(1, Math.round(zone.level + offset));
}

/** Pick one enemy from a zone roster by weight. */
export function pickZoneEnemy(zone: AureliaSpawnZone, random01: number): AureliaZoneEnemy {
  const roster = zone.roster;
  let total = 0;
  for (const entry of roster) total += Math.max(0, entry.weight);
  if (total <= 0) return { enemyType: 'default', variantId: 'decay-husk', weight: 1 };
  let cursor = Math.max(0, Math.min(0.999999, random01)) * total;
  for (const entry of roster) {
    cursor -= Math.max(0, entry.weight);
    if (cursor <= 0) return entry;
  }
  return roster[roster.length - 1];
}

/**
 * The starting spawn point: the Crownspire square, in front of the citadel
 * gate (curtain wall z = 44, gate on x = 0). Deliberately NOT derived from
 * `AURELIA_SPAWN_ZONES[0]` — that array is the mob roster, and coupling the
 * player spawn to it meant moving the spawn reordered a district's enemies.
 */
export const AURELIA_STARTING_SPAWN: { x: number; z: number } = {
  x: 0,
  z: 54,
};
