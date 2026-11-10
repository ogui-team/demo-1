/**
 * Kemnader Stausee authored terrain data for the Aurelia hubworld.
 *
 * Part A of the plan: data-only landforms, roads, river, and flat zone for the
 * Kemnader lake district. All heights flow through the single Aurelia height
 * function (`getAureliaSurfaceHeight`) — there is no parallel heightfield (D1).
 *
 * The Kemnader lake bowl and surrounding hills are authored as landforms and
 * merged into `AURELIA_LANDFORMS`, so they run inside `naturalHeight` before
 * roads and pads — satisfying D4 (Kemnader applied before roads/pads).
 * Roads, rivers, and flat zones are merged into their respective config arrays
 * and processed by the existing corridor/channel/pad logic.
 *
 * Kemnader center is placed at Aurelia (3000, -1500) — Verdant Deep, east side
 * (x > +2100), within playable bounds (±4900).
 */

import {
  KEMNADER_AURELIA_OFFSET_X,
  KEMNADER_AURELIA_OFFSET_Z,
  kemnaderToAurelia,
  KEMNADER_WATER_SURFACE_Y,
} from './kemnader-geo';
import type { AureliaFlatZone, AureliaLandform, AureliaRoadSegment, AureliaRiver } from './aurelia-terrain';

/** Water surface elevation for the Kemnader lake, in metres (~72 m ü. NN at stauziel). */
export const KEMNADER_WATER_Y = KEMNADER_WATER_SURFACE_Y;

/** Lake footprint radius (metres). Half of the ~3 km real length, authored for Part A. */
export const KEMNADER_LAKE_RADIUS = 1200;
/** Feather over which the lake bowl blends into surrounding terrain. */
export const KEMNADER_LAKE_FEATHER = 200;
/** Depth of the lake bowl below the base terrain at its centre. */
export const KEMNADER_LAKE_DEPTH = 60;

/**
 * Kemnader landforms: the lake bowl (negative) and surrounding hills (positive).
 *
 * Placed with `kemnaderToAurelia` so local offsets from Kemnader centre become
 * absolute Aurelia world coordinates. All forms are clear of each other and of
 * every existing Aurelia landform (outer edge to outer edge > 0), and all have
 * feather >= 50 m as required by the landform placement test.
 */
export const KEMNADER_LANDFORMS: readonly AureliaLandform[] = [
  // Lake bowl: hollow carved below the surrounding hills, water sits at 72 m.
  {
    id: 'kemnader-lake-bed',
    ...kemnaderToAurelia(0, 0),
    radius: KEMNADER_LAKE_RADIUS,
    feather: KEMNADER_LAKE_FEATHER,
    height: -KEMNADER_LAKE_DEPTH,
  },
  // Kiesberg — hill north of the lake.
  {
    id: 'kemnader-hill-north',
    ...kemnaderToAurelia(0, -2200),
    radius: 200,
    feather: 200,
    height: 100,
  },
  // Ruhr valley hill south of the lake.
  {
    id: 'kemnader-hill-south',
    ...kemnaderToAurelia(0, 2200),
    radius: 200,
    feather: 200,
    height: 100,
  },
  // Hill east of the lake, above the dam.
  {
    id: 'kemnader-hill-east',
    ...kemnaderToAurelia(1850, 0),
    radius: 200,
    feather: 200,
    height: 100,
  },
];

/** Shoreline road (RuhrtalRadweg): loop around the lake plus a connector from the centre. */
export const KEMNADER_ROADS: readonly AureliaRoadSegment[] = [
  // Connector: centre of Aurelia out to the Kemnader dam (west end of the lake).
  { a: { x: 0, z: 18 }, b: { x: 700, z: -500 }, width: 9 },
  { a: { x: 700, z: -500 }, b: { x: 1400, z: -1000 }, width: 8 },
  { a: { x: 1400, z: -1000 }, b: { x: 1500, z: -1500 }, width: 7 },
  // Shoreline loop, octagon at radius ~1500 around the lake centre.
  { a: { x: 4500, z: -1500 }, b: { x: 4061, z: -2561 }, width: 7 },
  { a: { x: 4061, z: -2561 }, b: { x: 3000, z: -3000 }, width: 7 },
  { a: { x: 3000, z: -3000 }, b: { x: 1939, z: -2561 }, width: 7 },
  { a: { x: 1939, z: -2561 }, b: { x: 1500, z: -1500 }, width: 7 },
  { a: { x: 1500, z: -1500 }, b: { x: 1939, z: -439 }, width: 7 },
  { a: { x: 1939, z: -439 }, b: { x: 3000, z: 0 }, width: 7 },
  { a: { x: 3000, z: 0 }, b: { x: 4061, z: -439 }, width: 7 },
  { a: { x: 4061, z: -439 }, b: { x: 4500, z: -1500 }, width: 7 },
];

/** Ruhr inflow/outflow channel: enters at Heveney (east), dam/weir at Oveney (west). */
export const KEMNADER_RIVERS: readonly AureliaRiver[] = [
  {
    id: 'ruhr-kemnader',
    width: 40,
    depth: 2.5,
    path: [
      { x: 4200.0, z: -2200.0 },
      { x: 3600.0, z: -1800.0 },
      { x: 3000.0, z: -1500.0 },
      { x: 2400.0, z: -1200.0 },
      { x: 1800.0, z: -800.0 },
    ],
  },
];

/** Dam/weir flat zone at Oveney (west end of the lake), level at the water surface. */
export const KEMNADER_FLAT_ZONES: readonly AureliaFlatZone[] = [
  { x: 1500, z: -1500, radius: 20, feather: 600, height: KEMNADER_WATER_Y },
];

/**
 * True when (x, z) is inside the Kemnader lake footprint (radius + feather).
 * The lake is enterable / swimmable — not unwalkable ocean.
 */
export function isAureliaKemnaderLake(x: number, z: number): boolean {
  const dx = x - KEMNADER_AURELIA_OFFSET_X;
  const dz = z - KEMNADER_AURELIA_OFFSET_Z;
  return Math.hypot(dx, dz) < KEMNADER_LAKE_RADIUS + KEMNADER_LAKE_FEATHER;
}

/**
 * True when (x, z) is within the Kemnader lake — swimmable water.
 * Swimming mechanic is future work; the lake is built for it (walkable surface
 * at the lake bed until swimming ships).
 */
export function isAureliaSwimmable(x: number, z: number): boolean {
  return isAureliaKemnaderLake(x, z);
}
