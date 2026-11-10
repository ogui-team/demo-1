/**
 * Aurelia Frontier terrain elevation â€” HEADLESS.
 *
 * WHY THIS FILE IS IN shared-contracts AND NOT IN THE CLIENT
 * --------------------------------------------------------
 * The height function has exactly one job: given (x, z), return a number. It is
 * pure, deterministic and side-effect free, and it decides three things that MUST
 * agree or the game breaks in ways that look like something else:
 *
 *   - where the player's capsule rests (collision authority)
 *   - where the terrain MESH is drawn
 *   - where a spawn or respawn point is placed
 *
 * When the first two lived on the client and the third was decided by a
 * callback, the third had no way to ask the same question: the server could not
 * validate a spawn, could not not know whether a client was standing in a
 * citadel wall, and every consumer that wanted the height had to import a
 * client module to get it. The spawn fallback that put a player inside the
 * Crownspire keep was the visible end of that.
 *
 * So the mathematics lives here, where the server, the client mesh generator and
 * the spawn resolver all call the SAME function. There is no client copy to drift.
 *
 * WHAT IS DELIBERATELY NOT HERE
 * -----------------------------
 * No `TerrainHeightProvider`. That class exists because the EDITOR can edit the
 * terrain at runtime, and an edited heightfield has to be able to override the
 * authored one. It stays on the client, it layers on top of this function, and
 * nothing in this file knows or cares that it exists â€” which is what keeps this
 * file importable from Node with no Three.js, no DOM and no engine.
 *
 * No memoisation, no cache, no module state. This is a function of two numbers,
 * and a function with module state cannot be trusted to be a function.
 */

// Kemnader authored terrain data (Part A of the Kemnader plan). Merged into
// the Aurelia config arrays below — one height function, no parallel heightfield.
import {
  KEMNADER_FLAT_ZONES,
  KEMNADER_LANDFORMS,
  KEMNADER_ROADS,
  isAureliaKemnaderLake,
  isAureliaSwimmable,
} from './kemnader-terrain';

/** Where the ocean starts taking over from the beach. */
export const AURELIA_OCEAN_EDGE = -430;
/** Where the deep forest starts. */
export const AURELIA_FOREST_EDGE = 430;

export const AURELIA_SEA_LEVEL = -1.6;

/**
 * Height of the player's feet above the terrain when a spawn or respawn point
 * is relocated. Matches the launch coordinator's `GROUND_SPAWN_CLEARANCE` so both
 * paths drop the player onto the surface identically.
 */
export const AURELIA_SPAWN_CLEARANCE = 1.0;

export interface AureliaFlatZone {
  x: number;
  z: number;
  radius: number;
  feather: number;
  height: number;
}

export interface AureliaRoadSegment {
  a: { x: number; z: number };
  b: { x: number; z: number };
  width: number;
  /** How far the road corridor is cut below the surrounding terrain, in metres.
   *  Deepest at the centre line, feathering to zero at the corridor edge.
   *  Optional: defaults to 0.35 m when omitted. */
  readonly depth?: number;
}

/**
 * One authored watercourse. The TERRAIN-side half of a river: the channel is cut
 * here, and the water surface the client draws is draped over the result, so the
 * bed and the water cannot disagree.
 *
 * WHY THIS EXISTS. The river was drawn as a ribbon at `groundAt + 0.3`, i.e. it
 * rode on top of whatever the terrain happened to be. That was exact while the
 * lowlands were a 3 m slab â€” the river was visible everywhere. It stopped being
 * exact the moment the terrain rolled: the ribbon now crosses 10-20 m of relief,
 * and wherever the ground rises past it the "river" is buried under solid earth
 * and the visible stream is a handful of disconnected puddles.
 */
export interface AureliaRiver {
  readonly id: string;
  /**
   * Centreline waypoints, strictly ordered in Z. Sampled from the client's
   * `riverPath` formula (`z = -420 + t*840`, `x = 244 + sin(t*2.4Ï€)*46`) at
   * t = 0â€¦1 â€” the same curve the ribbon and the three bridges are built from,
   * so a change to that formula has to be mirrored here or the channel drifts.
   */
  readonly path: ReadonlyArray<{ readonly x: number; readonly z: number }>;
  /** Metres from the centreline to the bank. */
  readonly width: number;
  /** How far the bed is cut below the surrounding ground. */
  readonly depth: number;
}

/**
 * One authored hill or hollow â€” the relief a landmark stands on.
 *
 * `radius` is the SUMMIT: inside it the lift is at full `height`. `feather` is
 * the slope out to the base terrain. A hill is a positive height and a hollow a
 * negative one, and the falloff is the SAME `smoothstep` the settlement pads
 * use, so an authored form has the rim of a town pad rather than the spike a
 * linear cone gives. That is deliberate: one profile for every authored
 * landform is what stops a hill from reading as a geometry mistake.
 *
 * WHY THIS IS DATA AND NOT A CONSTANT
 * -----------------------------------
 * Probed at seventeen landmark sites on 2026-10-09, the natural lowland
 * terrain spanned [-0.50, +3.00] metres. The two base fbm octaves are centred
 * on zero while the sea sits at -1.6, so more than half the lowland was
 * authored below the water line â€” and the dry-floor guard then compressed all
 * of it back into a 3 m band pinned to the knee. Every hill on the map came
 * from the four BANDS (Spine, shoulder, Downs, highlands); the 10 km in
 * between was a slab, and a monument standing on it floated on a flat plane
 * with nothing rising to meet its base. Relief has to be AUTHORED, and it has
 * to be authored where the height function can see it, because this is the one
 * function the mesh, the collision authority and the spawn resolver all read.
 */
/**
 * A floating island: a rock with a flat walkable cap that hovers at a fixed height.
 *
 * THE TERRAIN IS NOT CARVED FOR THESE, and that is the whole design. A floating
 * island's `y` is authored absolutely and the height function returns exactly that y
 * inside its footprint, so the summit is a number in this table rather than a value
 * the noise happens to produce. Every other landform on this map sits ON the terrain;
 * a floating island that also followed the terrain would just be a hill.
 *
 * The underside is a tapering cone, which is what makes it read as a torn piece of
 * ground rather than a platform on a pillar. `rootDepth` is how far below the cap the
 * taper reaches.
 */
export interface AureliaIsland {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  /** Radius of the flat walkable cap, in metres. */
  readonly radius: number;
  /** The cap's height. This is what `surfaceHeightAt` returns inside the radius. */
  readonly y: number;
  /** How far the tapering underside extends below the cap. */
  readonly rootDepth: number;
}

export interface AureliaLandform {
  /** Designer label, cited in the placement test's failure text. */
  readonly id: string;
  readonly x: number;
  readonly z: number;
  /** Metres from the centre to where the falloff begins. The level summit. */
  readonly radius: number;
  /** Metres over which the form blends back into the base terrain. */
  readonly feather: number;
  /** Lift at the centre, in metres. Negative is a hollow. */
  readonly height: number;
}

/**
 * Everything the height function needs to know about a map.
 *
 * WHY A CONFIG OBJECT AND NOT A PARAMETER
 * --------------------------------------
 * The function used to take `worldHalf: number`. That is one Aurelia assumption
 * in the signature, and it means a caller on a different map still has to know
 * the SHAPE of Aurelia's world to ask the right question â€” the server would have
 * to import `AURELIA_WORLD_HALF` to compute Aurelia's ground, which is the
 * coupling this file was extracted to remove, one level up.
 *
 * With a config the caller describes ITS OWN map and this function never learns
 * Aurelia's name. It is also the shape that scales: a second map needs a second
 * config, not a second fork of the noise composition, and the two cannot disagree
 * because there is only one implementation.
 *
 * EVERY FIELD IS REQUIRED, deliberately. An optional field with a default is a
 * field whose default has to be Aurelia-shaped, and a heightfield generated with
 * the wrong sea level is a map where the shoreline is somewhere it should not be.
 *
 * The `seed` is what makes two servers (or a server and a client) generate the
 * SAME world. Mix it into `hash2` so every noise call is keyed off it â€” the
 * same seed yields identical terrain on every machine, which is the whole point
 * of a shared-contracts heightfield.
 */
export interface TerrainFormulaConfig {
  /** Half the world extent in meters. 512 for a 1024 m map. */
  readonly worldHalf: number;
  /** Height of the water plane. Terrain below it is ocean. */
  readonly seaLevel: number;
  /** Normalised X where the ocean basin takes over. Negative, west. */
  readonly oceanEdge: number;
  /** Normalised X where the deep forest highlands begin. Positive, east. */
  readonly forestEdge: number;
  /** Settlements, keeps and fields: level ground with a feathered edge. */
  readonly flatZones: readonly AureliaFlatZone[];
  /** Road corridors, flattened and smoothed along their length. */
  readonly roads: readonly AureliaRoadSegment[];
  /**
   * Authored hills and hollows â€” the relief under the landmarks.
   *
   * Applied BEFORE the regional bands and BEFORE the dry-floor guard, so a
   * valley's floor is still subject to "no land under the water plane" and a
   * summit still gets the Spine's or the Downs' contribution on top of it.
   * Applied AFTER nothing: this is the first thing that happens to the base
   * fbm, which is what makes an authored form the ground truth and the noise
   * the variation.
   */
  readonly landforms: readonly AureliaLandform[];
  /**
   * Authored watercourses â€” the channel is CUT here, so the drawn water surface
   * and the bed it sits on are the same answer.
   */
  readonly rivers: readonly AureliaRiver[];
  readonly islands: readonly AureliaIsland[];
  /**
   * A built slab the terrain has to yield to â€” the Crownspire courtyard.
   *
   * Inside this rectangle the walkable surface is the SLAB, not the heightfield,
   * and it sits `topLift` above the lowest ground beneath it. That is why
   * `getAureliaWalkableSurfaceHeightAt` exists at all: bare terrain inside the
   * courtyard puts a spawn inside the foundation, with the visible floor above
   * the player's head.
   *
   * OPTIONAL, and optional because most maps have no raised slab. A map without
   * one gets `getDeterministicSurfaceHeight` and no special case.
   */
  readonly slab?: {
    readonly halfWidth: number;
    readonly halfDepth: number;
    readonly topLift: number;
  };
  /**
   * World seed. Mixed into every noise call via `hash2`, so the same seed
   * produces identical terrain on every client and on the server. Zero means
   * "no seed" â€” the legacy deterministic behaviour.
   */
  seed: number;
}

/**
 * The Crownspire citadel pad.
 *
 * Named and exported because it is the one settlement the terrain bugs were all
 * about: it is the map centre, it is where a naive spawn fallback lands, and it
 * is the pad that the road blend used to undo. Exported so a test can assert
 * against it â€” its authored height cannot change without the courtyard
 * following it.
 */
export const FLAT_ZONE_CITADEL: AureliaFlatZone = { x: 0, z: 0, radius: 45, feather: 64, height: 10 };

/** Lower town terrace around the citadel keep — houses at the middle level. */
export const FLAT_ZONE_CITADEL_TOWN: AureliaFlatZone = { x: 0, z: 0, radius: 120, feather: 64, height: 6 };

/**
 * The Crownspire courtyard slab — just the keep courtyard, not the whole district.
 *
 * Inside this radius the terrain is the castle terrace (height 10), so the
 * slab's lowest ground sample is at the keep level and the courtyard floor sits
 * flush with it.
 */
export const CITADEL_TERRACE = {
  width: 60,
  depth: 60,
  halfWidth: 30,
  halfDepth: 30,
  topLift: 0,
} as const;

/**
 * Settlements, keeps, and fields must sit on level ground, otherwise roads and
 * buildings float over the noise. Each zone overrides the height near its centre
 * and feathers back into the natural terrain.
 */
  // Feathers are sized against the relief they blend INTO, not against the pad.
  // Every height here is absolute, so a pad is a hole cut in whatever the
  // natural terrain now does â€” and with the lowlands rolling 0-14 m, a short
  // feather is a berm: at the authored values five of the ten pads stood at
  // 16-22% at the rim (saltgate 22%, greenford 18%, riverwatch 17%), which the
  // player reads as a wall around a village. Widened until each rim sits under
  // about 12%, which is a slope you walk up without noticing.
  const FLAT_ZONES: readonly AureliaFlatZone[] = [
    // Lower town terrace first â€” covers the whole citadel district at height 6.
    FLAT_ZONE_CITADEL_TOWN,
    // Castle keep terrace on top â€” overrides the centre at height 14.
    FLAT_ZONE_CITADEL,
    { x: -318, z: 268, radius: 52, feather: 64, height: 1.4 },
    { x: 296, z: -262, radius: 52, feather: 66, height: 2.2 },
    { x: 356, z: 292, radius: 62, feather: 52, height: 6.5 },
    { x: -58, z: 316, radius: 44, feather: 60, height: 1.8 },
    { x: -196, z: 92, radius: 26, feather: 28, height: 2.4 },
    { x: 178, z: 128, radius: 26, feather: 24, height: 3.9 },
    { x: -142, z: -236, radius: 26, feather: 24, height: 3.4 },
    { x: 196, z: -104, radius: 26, feather: 50, height: 2.6 },
    { x: 22, z: -128, radius: 24, feather: 40, height: 1.1 },
    ...KEMNADER_FLAT_ZONES,
  ];

export const AURELIA_ROADS: readonly AureliaRoadSegment[] = [
  { a: { x: -300, z: 268 }, b: { x: -58, z: 120 }, width: 11 },
  { a: { x: -58, z: 120 }, b: { x: 0, z: 18 }, width: 11 },
  { a: { x: 0, z: 18 }, b: { x: 190, z: -96 }, width: 11 },
  { a: { x: 0, z: 18 }, b: { x: -22, z: 180 }, width: 10 },
  { a: { x: -22, z: 180 }, b: { x: -58, z: 316 }, width: 10 },
  { a: { x: 0, z: 18 }, b: { x: 210, z: 210 }, width: 9 },
  { a: { x: 210, z: 210 }, b: { x: 356, z: 292 }, width: 9 },
  { a: { x: 0, z: 18 }, b: { x: 296, z: -262 }, width: 10 },
  { a: { x: 0, z: 18 }, b: { x: -196, z: 92 }, width: 7 },
  { a: { x: 0, z: 18 }, b: { x: 178, z: 128 }, width: 7 },
  { a: { x: 0, z: 18 }, b: { x: -142, z: -236 }, width: 7 },
  { a: { x: 0, z: 18 }, b: { x: 196, z: -104 }, width: 7 },
  { a: { x: 0, z: 18 }, b: { x: 22, z: -128 }, width: 7 },

  // â”€â”€ The four corridors (2026-10-09) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Each road runs OUT OF the lowlands and THROUGH its corridor's zone
  // centres, so the road, the district chain and the map overlay all describe
  // the same route. Roads do four things automatically from this one table:
  // flatten a walkable grade (terrain), clear props off the way (builder),
  // draw the ribbon mesh (builder) and bake onto the world map
  // (`AureliaMapProjection`). No count assertion exists on this table, so
  // appending segments is data-only work.
  //
  // Widths taper 9 â†’ 6 outward: a highway out of the citadel narrows to a
  // track at the far station, which is what makes distance legible on the map.
  //
  // NORTH â€” Stonecrag: citadel â†’ verge â†’ pass â†’ spine â†’ the High Kirk.
  { a: { x: 0, z: 18 }, b: { x: -30, z: -420 }, width: 9 },
  { a: { x: -30, z: -420 }, b: { x: -60, z: -780 }, width: 8 },
  { a: { x: -60, z: -780 }, b: { x: -140, z: -1500 }, width: 8 },
  { a: { x: -140, z: -1500 }, b: { x: -40, z: -2350 }, width: 7 },
  { a: { x: -40, z: -2350 }, b: { x: 170, z: -3250 }, width: 6 },
  // EAST - Verdant Deep: removed 2026-10-10 together with the four districts it served (see the roadmap note in aurelia-zones.ts).
  // EAST - Verdant Deep: removed 2026-10-10 with the four districts it
  // served. Under the measured forest gradient the east is closed canopy
  // thicket, so a ribbon into it is a road no player can walk; the
  // corridor's zones are gone from `aurelia-zones.ts` (removal note there).
  // SOUTH â€” Sunward Downs: greenford â†’ crossing â†’ folds â†’ fold â†’ abbey â†’ vigil.
  { a: { x: -58, z: 316 }, b: { x: -70, z: 820 }, width: 8 },
  { a: { x: -70, z: 820 }, b: { x: -330, z: 1450 }, width: 7 },
  { a: { x: -330, z: 1450 }, b: { x: 60, z: 2200 }, width: 7 },
  { a: { x: 60, z: 2200 }, b: { x: -160, z: 3050 }, width: 7 },
  { a: { x: -160, z: 3050 }, b: { x: -180, z: 3750 }, width: 6 },
  // WEST â€” the coast: junction â†’ march â†’ cliff â†’ wrack â†’ Grey Harbour.
  { a: { x: -58, z: 120 }, b: { x: -820, z: 90 }, width: 8 },
  { a: { x: -820, z: 90 }, b: { x: -1550, z: 180 }, width: 7 },
  { a: { x: -1550, z: 180 }, b: { x: -2350, z: 60 }, width: 7 },
  { a: { x: -2350, z: 60 }, b: { x: -3150, z: 150 }, width: 6 },

  // â”€â”€ The pilgrim approach (2026-10-09) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Last stretch of the north road, from the High Kirk anchor to the foot
  // of the Bergkloster: it ends 5 m short of the rock's south face, where
  // the relic shrine stands off to the west. Deliberate terminal geometry â€”
  // the monastery test requires a road ENDPOINT near the rock and keeps
  // every other landmark clear of corridors.
  { a: { x: 170, z: -3250 }, b: { x: 170, z: -3560 }, width: 7 },
  ...KEMNADER_ROADS,
];
/**
 * The two floating islands, placed by the same sweep as everything else: dry,
 * inside the playable bounds, and clear of every spawn disc.
 *
 * The first carries the Skyclasp waypoint and is the objective of
 * quest_skyclasp_ascent; the second is the same idea with no quest attached,
 * so the map has a floating landmark you can see from the first.
 */
export const AURELIA_ISLANDS: readonly AureliaIsland[] = [
  {
    id: 'sunspire-isle',
    x: 980,
    z: 1180,
    radius: 46,
    // 132 m is well clear of the tallest ridge beneath it, so the island reads
    // as a separate object rather than a bump on a mountain.
    y: 132,
    rootDepth: 90,
  },
  {
    id: 'verdant-drift',
    x: -1340,
    z: 1520,
    radius: 38,
    y: 104,
    rootDepth: 74,
  },
];

/**
 * THE AUTHORED RELIEF, as data â€” one hill or hollow per landmark that used to
 * stand on the slab.
 *
 * HOW TO READ A ROW. `radius` is the level summit a building can stand on,
 * `feather` is the walk up to it, `height` is the rise. The Sunward Abbey is
 * the brief as written: a small but steep hill, 22 m over 64 m of falloff,
 * which is ~19Â° at the steepest point â€” a hill you climb rather than a ramp
 * you walk up, with a 24 m level pad on top for the cloister itself.
 *
 * TWO RULES THIS TABLE OBEYS, both enforced by
 * `test/shared/aurelia-landforms.test.ts`:
 *
 *   1. NO SUMMIT INSIDE A SETTLEMENT PAD. A landform whose centre falls inside
 *      a flat zone's radius is overridden by it (`lerp` weight 1), so the
 *      authored rise is replaced by the pad's absolute height and the hill
 *      becomes a RING â€” a cliff you cannot walk down and a hollow you cannot
 *      walk out of. The road blend would smooth it; the pad does not.
 *   2. KEEP THE FEATHER OVER 50 m. The terrain mesh is 512 segments across
 *      10 km, one quad per 19.5 m. A shorter falloff is a two-quad spike that
 *      the player walks through as a step, and the road ribbon (drawn from the
 *      same samples) would show it as a crease.
 *
 * A road through a form is fine and intentional: the corridor blend keeps 64%
 * of the authored rise and cuts a bench up the middle, which is what a road
 * through a hill looks like.
 */
export const AURELIA_LANDFORMS: readonly AureliaLandform[] = [
  // â”€â”€ The cloister hill â€” the Sunward Abbey â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // The brief, verbatim: a small but steep hill. The road runs through the
  // summit, so the corridor blend trims the rise to about two thirds along the
  // centre line and leaves the full 22 m on the shoulders.
  { id: 'sunward-abbey-hill', x: -160, z: 3050, radius: 24, feather: 64, height: 22 },

  // â”€â”€ The four corridor landmarks that stood on the slab â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  { id: 'nelken-ridge', x: -300, z: -600, radius: 46, feather: 84, height: 19 },
  { id: 'ossuarium-knoll', x: 1200, z: 1000, radius: 52, feather: 88, height: 24 },
  { id: 'diamantenstrand-hill', x: -3200, z: -200, radius: 58, feather: 96, height: 26 },
  { id: 'stonecrag-bench', x: -60, z: -780, radius: 40, feather: 76, height: 18 },
  { id: 'briar-hill', x: 760, z: 330, radius: 46, feather: 84, height: 18 },
  { id: 'elder-shrine-knoll', x: 1950, z: 330, radius: 52, feather: 90, height: 21 },
  { id: 'cliff-bench', x: -1550, z: 180, radius: 50, feather: 86, height: 12 },

  // â”€â”€ The mills, which read as silhouettes only when the ground shapes them â”€â”€
  { id: 'pilgrims-mill-knoll', x: 100, z: -2790, radius: 34, feather: 70, height: 16 },
  { id: 'resin-mill-hill', x: -170, z: 1145, radius: 38, feather: 76, height: 17 },
  { id: 'wrack-bench', x: -2020, z: 150, radius: 54, feather: 92, height: 20 },
  { id: 'wayfarers-fold-hill', x: 60, z: 2200, radius: 44, feather: 80, height: 15 },

  // â”€â”€ The Crownlands, where the flatness was reported â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Moved west out of the spawn meadow. It was authored at (92, 236) â€” 110 m
  // from the Sunwell smith with 16 m of rise under it, which read as a hill
  // dropped behind the starting village and served no landmark. The Crownlands
  // keep their relief; the meadow keeps its open ground.
  { id: 'west-march-knoll', x: -420, z: 430, radius: 42, feather: 78, height: 16 },
  { id: 'ash-watch-knoll', x: -266, z: -300, radius: 40, feather: 76, height: 14 },
  { id: 'verdant-approach-hill', x: 322, z: 470, radius: 44, feather: 82, height: 15 },

  // â”€â”€ The hollows â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // Negative height. THE POSITIONS ARE MEASURED, NOT CHOSEN: a hollow can only
  // be as deep as the base terrain under it is high, because the dry floor
  // compresses everything below the knee (see `naturalHeight`). These three sit
  // on the highest bare ground in the Crownlands â€” probed at 8.4â€¦10.9 m â€” so an
  // authored -9 m lands as a real 8â€¦10 m bowl. `briar-hollow` was first
  // authored at (620, 470) on a base of 0.98 m and measured 1.7 m deep: the
  // row said -8 and the map showed a dent.
  { id: 'verdant-basin', x: 600, z: -200, radius: 54, feather: 90, height: -9 },
  { id: 'downs-basin', x: 60, z: 500, radius: 50, feather: 86, height: -9 },
  { id: 'greenward-hollow', x: -330, z: 40, radius: 48, feather: 84, height: -8 },
  // The menhirs' hill. Chosen with the site, by the same sweep: dry, in bounds,
  // 239 m clear of the nearest spawn-zone disc and 257 m from the Sunward road,
  // so the circle stands on a summit and is reachable on foot. Radius 46 is the
  // ring's own kerb (25) plus the walk around it, which is what keeps the stones
  // on level ground instead of stepping down the falloff.
  { id: 'downs-menhir-hill', x: 200, z: 2700, radius: 46, feather: 88, height: 20 },

  // ── The Verdant Temple hill ──────────────────────────────────────────────
  // A hill east of Verdant Hollow, outside its 300 m spawn disc. The temple
  // landmark stands on its summit — a stepped pyramid visible from the road.
  // Placed at (850, 600) to clear briar-hill (760, 330) by ~15 m outer-edge
  // to outer-edge, which the landforms overlap test enforces.
  { id: 'verdant-temple-hill', x: 850, z: 600, radius: 50, feather: 90, height: 20 },
  ...KEMNADER_LANDFORMS,
];

/**
 * THE RIVER CHANNEL. The water ribbon the client draws is 26 m wide
 * (`halfWidth` 13), so the channel is cut 40 m wide and 2.5 m deep: a bank on
 * each side of the water rather than a slot the player drops into.
 *
 * The waypoints are the client's own `riverPath` curve, sampled every 42 m.
 * `riverCarve` runs AFTER the regional bands so the channel cuts whatever is
 * there and BEFORE the dry floor so a bed can never be lifted above its water.
 */
export const AURELIA_RIVERS: readonly AureliaRiver[] = [
  {
    id: 'emberspring',
    width: 20,
    depth: 2.5,
    path: [
      { x: 244.0, z: -420.0 },
      { x: 260.9, z: -378.0 },
      { x: 275.5, z: -336.0 },
      { x: 285.6, z: -294.0 },
      { x: 289.9, z: -252.0 },
      { x: 287.7, z: -210.0 },
      { x: 279.4, z: -168.0 },
      { x: 266.2, z: -126.0 },
      { x: 249.8, z: -84.0 },
      { x: 232.6, z: -42.0 },
      { x: 217.0, z: 0.0 },
      { x: 205.2, z: 42.0 },
      { x: 198.8, z: 84.0 },
      { x: 198.8, z: 126.0 },
      { x: 205.2, z: 168.0 },
      { x: 217.0, z: 210.0 },
      { x: 232.6, z: 252.0 },
      { x: 249.8, z: 294.0 },
      { x: 266.2, z: 336.0 },
      { x: 279.4, z: 378.0 },
      { x: 287.7, z: 420.0 },
    ],
  },
];

// Kemnader Ruhr channel is authored as standalone data in kemnader-terrain.ts.
// It is not yet wired into riverCarve (the seaLevel + 0.5 clamp in naturalHeight
// would truncate the cut inside the deep lake bowl). Wire it when the swimming
// mechanic ships; the data is ready.

/**
 * THE AURELIA CONFIG, as data.
 *
 * Exported rather than inlined at the call sites so that the client and the
 * server cannot each assemble their own version of "what Aurelia looks like" â€”
 * which is the exact failure that put a player inside a citadel.
 *
 * PLACED AFTER THE CONSTANTS IT READS, and that ordering is load-bearing. This
 * object referenced `FLAT_ZONES`, `AURELIA_ROADS` and `CITADEL_TERRACE` from
 * above its own declaration site, which is a temporal-dead-zone read: `const`
 * bindings are not initialised until their declaration executes, so the
 * module threw `Cannot access 'FLAT_ZONES' before initialization` on load â€” 14
 * TypeScript errors and, at runtime, a terrain module that never finished
 * evaluating. Declaring it last makes the dependency order match the source
 * order; the alternative (hoisting, or a getter) would only hide the ordering
 * constraint instead of satisfying it.
 */
// 10km map configuration - world half is 5000m (total 10km diameter)
export const AURELIA_TERRAIN_CONFIG: TerrainFormulaConfig = {
  worldHalf: 5000,
  seaLevel: AURELIA_SEA_LEVEL,
  oceanEdge: AURELIA_OCEAN_EDGE,
  forestEdge: AURELIA_FOREST_EDGE,
  flatZones: FLAT_ZONES,
  roads: AURELIA_ROADS,
  landforms: AURELIA_LANDFORMS,
  rivers: AURELIA_RIVERS,
  islands: AURELIA_ISLANDS,
  slab: {
    halfWidth: CITADEL_TERRACE.halfWidth,
    halfDepth: CITADEL_TERRACE.halfDepth,
    topLift: CITADEL_TERRACE.topLift,
  },
  seed: 0,
};

// 10km map world boundaries (suffixed to avoid conflict with aurelia-zones)
// Total world diameter: 10,000m
// Playable area: 9,800m (allows for edge rampart)
export const AURELIA_WORLD_HALF_10KM = 5000;
export const AURELIA_PLAYABLE_HALF_10KM = 4900;
export const AURELIA_WORLD_SIZE_10KM = 10000;

// â”€â”€ Noise primitives â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// All integer-based and deterministic across engines. `Math.imul` is required:
// the naive `a * b` overflows into a float beyond 2^53 and gives DIFFERENT noise
// on different engines, which is the classic way a "deterministic" world stops
// being one the moment a second machine generates it.

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function smoothstep(edge0: number, edge1: number, value: number): number {
  const t = clamp01((value - edge0) / (edge1 - edge0 || 1e-6));
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function hash2(ix: number, iz: number, seed: number): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iz | 0, 668265263) ^ (seed >>> 0);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function valueNoise(x: number, z: number, seed: number): number {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const fx = x - x0;
  const fz = z - z0;
  const u = fx * fx * (3 - 2 * fx);
  const v = fz * fz * (3 - 2 * fz);
  const a = hash2(x0, z0, seed);
  const b = hash2(x0 + 1, z0, seed);
  const c = hash2(x0, z0 + 1, seed);
  const d = hash2(x0 + 1, z0 + 1, seed);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}

/** Fractal Brownian motion in the range [-1, 1]. */
function fbm(x: number, z: number, octaves: number, seed: number): number {
  let amplitude = 1;
  let frequency = 1;
  let sum = 0;
  let norm = 0;
  for (let octave = 0; octave < octaves; octave += 1) {
    sum += (valueNoise(x * frequency, z * frequency, seed) * 2 - 1) * amplitude;
    norm += amplitude;
    amplitude *= 0.5;
    frequency *= 2.03;
  }
  return norm > 0 ? sum / norm : 0;
}

/** Sharp ridged noise used for the mountain spine. */
function ridge(x: number, z: number, octaves: number, seed: number): number {
  let amplitude = 1;
  let frequency = 1;
  let sum = 0;
  let norm = 0;
  for (let octave = 0; octave < octaves; octave += 1) {
    const n = 1 - Math.abs(valueNoise(x * frequency, z * frequency, seed) * 2 - 1);
    sum += n * n * amplitude;
    norm += amplitude;
    amplitude *= 0.5;
    frequency *= 2.11;
  }
  return norm > 0 ? sum / norm : 0;
}

function pointSegmentDistanceSquared(
  px: number, pz: number,
  ax: number, az: number,
  bx: number, bz: number,
): number {
  const abx = bx - ax;
  const abz = bz - az;
  const denominator = abx * abx + abz * abz;
  if (denominator === 0) return (px - ax) * (px - ax) + (pz - az) * (pz - az);
  const t = clamp01(((px - ax) * abx + (pz - az) * abz) / denominator);
  const dx = px - (ax + abx * t);
  const dz = pz - (az + abz * t);
  return dx * dx + dz * dz;
}

/** True when the point is on or beside a road corridor. */
export function isAureliaRoadPosition(x: number, z: number): boolean {
  for (const road of AURELIA_ROADS) {
    const corridor = road.width * 0.5 + 7;
    if (pointSegmentDistanceSquared(x, z, road.a.x, road.a.z, road.b.x, road.b.z) < corridor * corridor) {
      return true;
    }
  }
  return false;
}

/** Distance to the nearest road centre line, used for flattening. */
function roadDistance(config: TerrainFormulaConfig, x: number, z: number): number {
  let nearest = Number.POSITIVE_INFINITY;
  for (const road of config.roads) {
    const distance = Math.sqrt(pointSegmentDistanceSquared(x, z, road.a.x, road.a.z, road.b.x, road.b.z));
    nearest = Math.min(nearest, Math.max(0, distance - road.width * 0.5));
  }
  return nearest;
}

/**
 * The depth of the nearest road corridor at (x, z), and the raw centre-line
 * distance to it. The depth is deepest at the centre line and feathers to
 * zero past the corridor edge, so the road reads as a channel cut into the
 * ground rather than a ribbon laid on top of it.
 */
function roadDepthAt(
  config: TerrainFormulaConfig,
  x: number,
  z: number,
): { distance: number; depth: number } {
  let nearest = Number.POSITIVE_INFINITY;
  let depth = 0;
  for (const road of config.roads) {
    const distance = Math.sqrt(pointSegmentDistanceSquared(x, z, road.a.x, road.a.z, road.b.x, road.b.z));
    if (distance < nearest) {
      nearest = distance;
      depth = road.depth ?? 0.35;
    }
  }
  return { distance: nearest, depth };
}

/**
 * How far the base landform sits above the water line, and where the dry floor
 * takes over. See the base-lift comment in `naturalHeight`.
 *
 * The lift is sized against the noise it has to carry: the base fbm spans about
 * Â±10 m, so the lift has to put the whole band above the knee or the floor eats
 * the low half again.
 */
const AURELIA_LAND_BASE_LIFT = 8;
/** Below this the floor takes over. 0.5 m under the lift, so the lift is never clamped. */
const AURELIA_FLOOR_KNEE = AURELIA_LAND_BASE_LIFT - 0.5;
/** Asymptote of the floor, and the span the curve compresses into. Above the sea plane, so no inland pond is ever drawn. */
const AURELIA_DRY_FLOOR = AURELIA_SEA_LEVEL + 0.8;

/**
 * Authored relief: the sum of every landform that covers (x, z).
 *
 * The same contribution the road blend makes â€” `0.64 Ã— naturalHeight + 0.36 Ã— naturalDepth(x Â· 0.16, z Â· 0.16)`
 * â€” also passes through the landforms, so a road cutting a hill up the middle
 * keeps 64 % of the authored rise. That is the mechanism worth knowing: an
 * authored form is not deleted by the corridor, it is benched by it.
 *
  * A form can only ADD to the base, never average with a neighbour, so two
  * overlapping forms stack and would double the authored rise where they meet.
  * The placement test asserts both clearances that keep that from happening â€”
  * every form against every settlement pad, and every form against every other
  * form â€” because neither is visible in the numbers of a single row.
  */
/**
 * Authored river channels: a negative contribution, deepest at the centreline.
 *
 * The path is Z-ordered and near-uniformly spaced, so the nearest segment is
 * found by INDEX rather than by scanning every segment â€” three distance
 * measurements instead of twenty, checked one segment either side for the
 * zig-zag the sampling introduces. A linear scan here would add another 40
 * point-segment distances to every height call, which is the same cost the road
 * blend already carries and the one number this function can least afford.
 */
function riverCarve(config: TerrainFormulaConfig, x: number, z: number): number {
  for (const river of config.rivers) {
    const path = river.path;
    const segments = path.length - 1;
    if (segments <= 0) continue;
    const span = path[segments].z - path[0].z;
    if (span === 0) continue;
    const t = (z - path[0].z) / span;
    if (t < -0.05 || t > 1.05) continue;
    const index = Math.min(segments - 1, Math.max(0, Math.floor(t * segments)));
    let nearest = Number.POSITIVE_INFINITY;
    for (let step = Math.max(0, index - 1); step <= Math.min(segments - 1, index + 1); step += 1) {
      nearest = Math.min(
        nearest,
        Math.sqrt(pointSegmentDistanceSquared(x, z, path[step].x, path[step].z, path[step + 1].x, path[step + 1].z)),
      );
    }
    if (nearest >= river.width) continue;
    const weight = 1 - smoothstep(0, river.width, nearest);
    return -river.depth * weight;
  }
  return 0;
}

function landformLift(config: TerrainFormulaConfig, x: number, z: number): number {
  let lift = 0;
  for (const form of config.landforms) {
    const outer = form.radius + form.feather;
    // Reach test before the `hypot`, not after. `naturalHeight` runs once per
    // terrain vertex and up to three times per road sample, and with N forms a
    // `hypot`-first loop pays for all N even when one can reach. The box test is
    // four subtractions and two comparisons and rejects the same rows â€” 3.2x
    // faster on a benchmark of this loop over 18 forms.
    if (Math.abs(x - form.x) >= outer || Math.abs(z - form.z) >= outer) continue;
    const distance = Math.hypot(x - form.x, z - form.z);
    if (distance >= outer) continue;
    // Full height inside `radius`, 0 at `radius + feather`, ease in between.
    const weight = 1 - smoothstep(form.radius, outer, distance);
    lift += form.height * weight;
  }
  return lift;
}

/**
 * Natural (pre-flattening) terrain height.
 *
 * THE FORMULA. Given a config and two coordinates, the world's shape before any
 * settlement or road is applied. Read top to bottom this is the whole terrain:
 *
 *   rolling lowlands          two fbm octaves, the base landform
 *   authored relief           the hills and hollows of `config.landforms`
 *   river channels            the bed cut of `config.rivers`
 *   base lift                 off the water line, so the lowlands actually roll
 *   Stonecrag Spine           ridged noise across the northern edge
 *   north-west shoulder       a second, lower ridge so it is not one wall
 *   Sunward Downs             softer fbm band in the south
 *   Verdant Deep              highlands in the east
 *   beach shelf + basin       the ocean, in the west
 *   shoreline ramp            a blend down to the cap, not a step at one line
 *   dry floor                 monotone, so deep input dips instead of vanishing
 *   edge rampart              a rise at the boundary, so the edge is terrain
 *
 * The band edges are NORMALISED (`nx = x / worldHalf`), which is what makes one
 * implementation serve maps of different sizes: a 2 km map and a 20 km map get
 * the same silhouette, scaled.
 *
 * Every map-shaped number â€” which relief exists, where it is, how tall, where
 * the pads and roads are â€” comes from the config. The SHAPE constants (band
 * edges, the base lift, the floor curve) are the same on every map because they
 * describe a landscape, not a location, exactly as the band edges always were.
 */
/**
 * The floating island cap at (x, z), or null when there is none.
 *
 * Inside the cap's radius the answer is the authored `y` and nothing else � not
 * blended, not feathered. Outside it the answer is null, which means "the
 * ordinary terrain applies": an island must not drag a rim of influence behind
 * it, or the ground around the island would dip with every step away from it.
 */
function islandHeightAt(
  islands: readonly AureliaIsland[],
  x: number,
  z: number,
): number | null {
  for (const island of islands) {
    if (Math.hypot(x - island.x, z - island.z) <= island.radius) return island.y;
  }
  return null;
}

function naturalHeight(config: TerrainFormulaConfig, x: number, z: number): number {
  const nx = x / config.worldHalf;
  const nz = z / config.worldHalf;
  const seed = config.seed;

  // Base landform â€” broader rolling hills for the 10 km map.
  //
  // THE LIFT, AND WHY IT IS NOT A TUNING TWEAK. These two fbm octaves are
  // centred on zero while the sea sits at -1.6, so more than half of every
  // lowland octave was authored BELOW the water line â€” and the dry-floor guard
  // then compressed all of it back into a 3 m band pinned to the knee. Probed
  // at seventeen landmark sites on 2026-10-09, the natural lowland terrain
  // spanned [-0.50, +3.00] metres: the 10 km between the Spine and the Downs
  // was a slab, and every hill in the world came from one of the four BANDS.
  // Lifting the base puts the whole relief band above the knee, so the guard
  // has nothing left to compress and the lowlands roll as authored.
  let height = fbm(x * 0.0018, z * 0.0018, 4, seed) * 8.0;
  height += fbm(x * 0.0055, z * 0.0055, 3, seed) * 2.1;

  // Authored hills and hollows. First, so they are the ground truth and the
  // noise is the variation; and before every band, so a summit in the Downs
  // still gets the Downs' contribution on top of it.
  height += landformLift(config, x, z);

  height += AURELIA_LAND_BASE_LIFT;

  // Stonecrag Spine across the northern edge - huge mountains!
  const spineBand = smoothstep(0.52, 0.9, -nz);
  if (spineBand > 0) {
    // Amplified ridge for massive mountains: 80m base, up to 520m peaks
    const spine = ridge(x * 0.0025, z * 0.0025, 5, seed);
    height += spineBand * (80 + spine * 440);
  }

  // A second, lower ridge in the north-west so the map is not a single wall.
  const shoulderBand = smoothstep(0.62, 0.95, -nz) * smoothstep(0.15, 0.72, -nx);
  if (shoulderBand > 0) {
    // Moderate ridges extending from the spine
    height += shoulderBand * ridge(x * 0.004, z * 0.004, 3, seed) * 34;
  }

  // Sunward Downs in the south - softer rolling hills
  const downsBand = smoothstep(0.6, 0.94, nz);
  if (downsBand > 0) {
    height += downsBand * (7.0 + fbm(x * 0.003, z * 0.003, 3, seed) * 11.0);
  }

  // Verdant Deep highlands in the east - rolling foothills
  const forestBand = smoothstep(0.42, 0.92, nx);
  if (forestBand > 0) {
    height += forestBand * (9.0 + fbm(x * 0.004, z * 0.004, 3, seed) * 15.0);
  }

  // Beach shelf and ocean basin in the west.
  //
  // THE BAND EDGES ARE SHAPE CONSTANTS AND STAY HARD-CODED.
  // `config.oceanEdge` is the WORLD coordinate where water begins.
  const oceanBand = smoothstep(-0.7, -0.88, nx);
  if (oceanBand > 0) {
    const basin = -3.0 - oceanBand * 20 - fbm(x * 0.005, z * 0.005, 3, seed) * 3.0;
    height = lerp(height, basin, oceanBand);
  }

  // Keep the shoreline from spiking above the water line â€” and make the coast a
  // RAMP rather than a step. This used to be a hard clamp at one normalised
  // line: land 60 m inland stood at whatever the fbm gave it and land on the
  // line was forced down to the cap, so the west coast was a wall. Now the
  // blend-in ramps over the same span the ocean basin fades in over, which
  // makes the two continuous with each other at every point on the shore.
  if (nx < -0.7) {
    const cap = config.seaLevel + 1.2 + (-nx - 0.7) * 12;
    const ramp = smoothstep(-0.7, -0.88, nx);
    height = lerp(height, Math.min(height, cap), ramp);
  }

  // Outside the ocean basin the land must never dip under the water line, or the
  // single sea-level plane would show as random ponds across the lowlands.
  //
  // THE OLD GUARD FLATTENED THE MAP, and this is the pass the doctrine calls a
  // later reader silently undoing the builder: `minimumLand + (minimumLand -
  // height) * 0.14` maps EVERY depth to within a metre of the same knee, so the
  // fbm's entire lower half was compressed into a 3 m band and the lowlands
  // measured flat at seventeen sites. The guard was correct about the invariant
  // and wrong about the price: it kept the land dry by removing the relief.
  //
  // Now the floor is a MONOTONE soft clamp. The SPAN is the softness â€” one
  // derived number instead of a tuned one, and the shape that makes the curve
  // genuinely C1: the derivative at the knee is exp(0) = 1, which is exactly
  // the slope of the identity branch above it, so there is no kink where the
  // lowland base crosses the knee. Every input maps strictly between the dry
  // floor and the knee, so the invariant holds by construction: dry land, with
  // the relief still standing.
  //
  // It also compresses far less than the previous draft. `floor + (knee -
  // floor) * exp(-depth / softness)` with a tuned softness had slope 3.32 at
  // the knee and mapped a 0 m input to -0.39 â€” it ate 1.5 m out of every deep
  // dip, which is the bug this whole pass exists to fix, one size down. This
  // form maps the same input to about 2.6.
  if (oceanBand <= 0 && height < AURELIA_FLOOR_KNEE) {
    const span = AURELIA_FLOOR_KNEE - AURELIA_DRY_FLOOR;
    height = AURELIA_FLOOR_KNEE - span * (1 - Math.exp(-(AURELIA_FLOOR_KNEE - height) / span));
  }



  // Authored river channels â€” AFTER the dry floor, and floored at the waterline.
  //
  // ORDER IS THE WHOLE STORY and it was wrong first: cutting before the dry
  // floor let the floor lift the bed straight back out of the channel. At the
  // river's own mid-point the bare ground is 4.3 m and a 2.5 m cut measured
  // 0.8-1.3 m on the ground - the later pass quietly undoing the builder, in
  // the one function whose own docblock warns about exactly that.
  //
  // The bed is floored rather than the carve skipped: a bed that crossed the
  // sea plane would read as ocean (isDeterministicOcean refuses height <
  // seaLevel - 0.15) and be unwalkable. seaLevel + 0.5 keeps 0.65 m of
  // margin under that while still cutting deep on low ground.
  //
  // Gated ON THE CARVE, not on every height. An ungated Math.max here would
  // lift the ocean basin to the floor wherever the river is not - which is
  // everywhere west of -3500 - and the ocean vanishes.
  const channel = riverCarve(config, x, z);
  //
  if (channel < 0) {
    height = Math.max(height + channel, config.seaLevel + 0.5);
  }
  const islandCap = islandHeightAt(config.islands, x, z);
  if (islandCap !== null) return islandCap;

  return height;
}

/**
 * The authored terrain height of an arbitrary map. Two numbers in, one number
 * out.
 *
 * THE FUNCTION THE SERVER NEEDS. "Is (x, z) inside a wall", "where does a player
 * standing at (x, z) have their feet", "can a spawn go there" â€” all three are
 * this call, and all three were previously unavailable outside the client because
 * the arithmetic lived in 4-runtime where Node cannot import it.
 *
 * The CONFIG is what makes that true rather than merely possible. With a bare
 * `worldHalf` parameter the caller still had to know Aurelia's extent, which meant
 * importing `AURELIA_WORLD_HALF` from the contracts layer â€” the coupling this
 * file exists to remove, one level up. With a config the caller describes its own
 * map and nothing here learns Aurelia's name.
 *
 * PURE. No module state, no cache, no clock, no randomness that is not seeded by
 * the coordinates themselves. Calling it twice with the same arguments returns
 * the same number, on every engine, in every process â€” which is what "the same
 * function on both sides" means, and it is the property the whole extraction was
 * for.
 */
export function getDeterministicSurfaceHeight(
  x: number,
  z: number,
  config: TerrainFormulaConfig,
): number {
  let height = naturalHeight(config, x, z);

  // ORDER MATTERS: road corridors first, settlement pads second.
  //
  // It used to be the other way round â€” pads, then roads â€” and that silently
  // undid the pads. Nine roads converge on the citadel at (0, 18), well inside
  // the 78 m flat zone, and each one pulled the courtyard back toward the raw
  // fbm by up to 72 %. The citadel pad is authored at height 0 and came out of
  // the height function several metres away from it, while the citadel meshes were
  // placed against the same function â€” so the visual floor and the walkable floor
  // drifted apart, and a spawn computed from the function ended up inside the
  // foundation slab.
  //
  // Authored intent, from the top of the terrain module: "Settlements, keeps, and
  // fields must sit on level ground." A road arriving at a town should blend into
  // the town over its 54 m feather, not cut through it. Applying the pad last is
  // what makes that true.
  const roadOffset = roadDistance(config, x, z);
  if (roadOffset < 22) {
    const weight = 1 - smoothstep(6, 22, roadOffset);
    const smoothed =
      naturalHeight(config, x * 0.16, z * 0.16) * 0.5
      + naturalHeight(config, x, z) * 0.5;
    height = lerp(height, smoothed, weight * 0.72);
  }

  // Carve the road corridor into the terrain so the path sits IN the ground,
  // deepest at the centre line and feathering to zero at the corridor edge.
  // The same `groundAt` the path ribbon samples is this heightfield, so the
  // drawn path and the terrain it sits in cannot disagree about where the
  // channel bottom is.
  const { distance: roadCentreDistance, depth: roadDepth } = roadDepthAt(config, x, z);
  if (roadDepth > 0 && roadCentreDistance < 8) {
    const weight = 1 - smoothstep(0, 8, roadCentreDistance);
    height -= roadDepth * weight;
    // The channel bottom is floored at the water line so a carved road never
    // dips into the ocean plane. Only gated on the carve — an ungached clamp
    // would lift the whole ocean basin, exactly the river-carve bug this
    // pass exists to avoid repeating.
    height = Math.max(height, config.seaLevel + 0.5);
  }

  // Level the settlement footprints.
  for (const zone of config.flatZones) {
    const distance = Math.hypot(x - zone.x, z - zone.z);
    if (distance > zone.radius + zone.feather) continue;
    const weight = distance <= zone.radius
      ? 1
      : 1 - smoothstep(zone.radius, zone.radius + zone.feather, distance);
    height = lerp(height, zone.height, weight);
  }


  // Floating islands, LAST of the authored overrides. A cap is an absolute y,
  const islandCap = islandHeightAt(config.islands, x, z);
  if (islandCap !== null) return islandCap;

  // No height quantisation here, deliberately.
  //
  // `cca6cb94` ("fix: Safely access playerModelSystem when setting local avatar
  // visibility" - a commit about neither terrain nor elevation) added
  // `Math.round(height / 30) * 30` for 10 < height < 60. That replaces every
  // mid-elevation square metre with a 30 m or 60 m shelf and a 30 m wall at the
  // boundary, and because it ran after the roads, pads and river carves it
  // swallowed their work: the authored river channel came back refilled and
  // `verdant-basin` stopped subtracting its authored relief.
  // `test/shared/aurelia-landforms.test.ts` failed on both within one run;
  // `test/spatial/aureliaTerrain.test.ts` now pins the absence.

  return height;
}

/**
 * The authored terrain height at AURELIA's world coordinates.
 *
 * A named convenience over `getDeterministicSurfaceHeight(x, z,
 * AURELIA_TERRAIN_CONFIG)`, and nothing more. It exists so the client call sites
 * read `getAureliaSurfaceHeight(x, z)` rather than repeating the config
 * argument â€” and so that a caller who forgets the config gets a type error
 * rather than a height computed against the wrong map.
 */
export function getAureliaSurfaceHeight(x: number, z: number): number {
  return getDeterministicSurfaceHeight(x, z, AURELIA_TERRAIN_CONFIG);
}

/**
 * Lowest terrain under the configured slab.
 *
 * Not cached, deliberately. The client CAN edit the terrain at runtime through
 * `TerrainHeightProvider`, and this function sits below that layer, so a cache
 * here would seat spawns against a surface that no longer exists. Forty-nine
 * samples of a pure function is not worth trading correctness for, and this is
 * reached only by spawn and anchor resolution, never per frame.
 *
 * `worldHalf` is no longer a parameter here and the reason is a bug this would
 * otherwise have hidden: it was threaded through unchanged while the slab it
 * sampled AROUND stayed Aurelia's. A caller on a different map got that map's
 * terrain with Aurelia's courtyard dimensions.
 */
function lowestSlabGroundSample(config: TerrainFormulaConfig): number {
  const slab = config.slab;
  if (slab === undefined) return Number.NEGATIVE_INFINITY;
  let lowest = Number.POSITIVE_INFINITY;
  const samples = 3;
  for (let ix = -samples; ix <= samples; ix += 1) {
    for (let iz = -samples; iz <= samples; iz += 1) {
      const px = (ix / samples) * slab.halfWidth;
      const pz = (iz / samples) * slab.halfDepth;
      lowest = Math.min(lowest, getDeterministicSurfaceHeight(px, pz, config));
    }
  }
  return lowest;
}

/**
 * The height of the surface a player actually stands on, which is not always the
 * bare terrain.
 *
 * Bare terrain is the ground OUTSIDE built structures. A raised slab â€” the
 * Crownspire courtyard â€” is the floor inside its rectangle, and sampling terrain
 * there put spawns and respawn anchors inside the foundation, with the visible
 * floor above their head.
 *
 * Returns the higher of the two surfaces, which is the one a capsule would
 * actually rest on: the collision floor prefers whichever is above, so this
 * mirrors that choice rather than inventing a second rule.
 *
 * THIS IS THE FUNCTION THE SERVER NEEDS. "Is (x, z) inside the citadel?" is not
 * answerable from a height alone â€” it is answerable from this one, and the spawn
 * resolver is a caller of it rather than a reimplementation.
 */
export function getWalkableSurfaceHeightAt(
  x: number,
  z: number,
  config: TerrainFormulaConfig,
): number {
  const terrain = getDeterministicSurfaceHeight(x, z, config);
  const slab = config.slab;
  // A map with no slab takes the early return and pays nothing. That is the
  // common case and it is why `slab` is optional rather than required.
  if (slab === undefined) return terrain;
  if (Math.abs(x) > slab.halfWidth || Math.abs(z) > slab.halfDepth) return terrain;
  return Math.max(terrain, lowestSlabGroundSample(config) + slab.topLift);
}

/** The walkable surface at Aurelia's world coordinates. */
export function getAureliaWalkableSurfaceHeightAt(x: number, z: number): number {
  return getWalkableSurfaceHeightAt(x, z, AURELIA_TERRAIN_CONFIG);
}

/**
 * 0 = open lowland, 1 = dense old-growth forest.
 *
 * The settlement clearings use the SAME `smoothstep` expression the client used,
 * not an algebraically-equal rearrangement. `1 - weight` happens to evaluate
 * identically, and "happens to" is exactly the word that describes every terrain
 * bug which came from two engines disagreeing about a point four decimals in.
 *
 * THE EAST-WEST GRADIENT IS THE ART DIRECTION, and it is measured rather than
 * assumed. `base` starts at the west coast (nx = -0.45, so x <= -2250 is open)
 * and saturates at nx = 0.85 (x >= 4250), which puts the closed canopy in the
 * Verdant Deep and leaves the western sea-board the sparse half the windmill
 * brief asks for ("rotten wooden skeletons on the west coast"). The old
 * `smoothstep(0.3, 0.95, nx)` started at x = +1500, so the western 60% of the
 * map -- Crownlands included -- had NO forest at all and only the 4% floor the
 * builder applies kept it from being bare. Measured on a 100 m grid over the
 * whole world the change takes the map from about 3,200 trees to about 7,300,
 * with the Crownlands going from treeless to 1,030 scattered copses and the
 * Verdant Deep staying at saturation.
 */
export function getDeterministicForestDensity(
  x: number,
  z: number,
  config: TerrainFormulaConfig,
): number {
  const nx = x / config.worldHalf;
  const base = smoothstep(-0.45, 0.85, nx);
  const clumps = fbm(x * 0.0075, z * 0.0075, 3, config.seed) * 0.5 + 0.5;
  let density = clamp01(base * (0.7 + clumps * 1.0));

  for (const zone of config.flatZones) {
    const distance = Math.hypot(x - zone.x, z - zone.z);
    if (distance > zone.radius + zone.feather) continue;
    density *= smoothstep(zone.radius, zone.radius + zone.feather, distance);
  }
  return clamp01(density);
}

/** True when the sample point is below the water line (open ocean). */
export function isDeterministicOcean(x: number, z: number, config: TerrainFormulaConfig): boolean {
  return getDeterministicSurfaceHeight(x, z, config) < config.seaLevel - 0.15;
}

/** True when Aurelia's water covers (x, z). */
export function isAureliaOceanAt(x: number, z: number): boolean {
  return isDeterministicOcean(x, z, AURELIA_TERRAIN_CONFIG);
}

/** Forest density at Aurelia's world coordinates. */
export function getDeterministicForestDensityAtAurelia(x: number, z: number): number {
  return getDeterministicForestDensity(x, z, AURELIA_TERRAIN_CONFIG);
}

/** The authored flat zones of a config, read-only. */
export function getFlatZoneList(config: TerrainFormulaConfig): readonly AureliaFlatZone[] {
  return config.flatZones;
}

/** Aurelia's flat zones, read-only. */
export function getAureliaFlatZoneList(): readonly AureliaFlatZone[] {
  return AURELIA_TERRAIN_CONFIG.flatZones;
}

export { isAureliaKemnaderLake, isAureliaSwimmable } from './kemnader-terrain';
