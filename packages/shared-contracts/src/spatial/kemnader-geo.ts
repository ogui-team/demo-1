/**
 * Kemnader Stausee (reservoir near Witten/NRW, Germany) — WGS84 to Aurelia meters.
 *
 * Axis convention (from AureliaMapProjection): X positive = east, Z negative = north.
 * Origin (0, 0) = citadel center. World is ±5000 m, playable ±4900 m.
 *
 * Kemnader center: 51°25′23″N, 7°15′59″E ≈ 51.4231°N, 7.2664°E.
 * Placed on the east side of Aurelia in the Verdant Deep (x > +2100), per the plan.
 */

export const KEMNADER_CENTER_LAT = 51.4231;
export const KEMNADER_CENTER_LON = 7.2664;

/** Approximate meters per degree of latitude (constant everywhere). */
export const METERS_PER_DEGREE_LAT = 111_000;
/** Meters per degree of longitude at Kemnader's latitude. */
export const METERS_PER_DEGREE_LON_AT_KEMNADER = 111_000 * Math.cos((KEMNADER_CENTER_LAT * Math.PI) / 180);

/**
 * Converts a WGS84 lat/lon to meters relative to the Kemnader center.
 *
 * x = (lon - centerLon) * metersPerDegreeLon   (east positive)
 * z = -(lat - centerLat) * metersPerDegreeLat  (north = negative Z)
 */
export function latLonToAureliaMeters(lat: number, lon: number): { x: number; z: number } {
  return {
    x: (lon - KEMNADER_CENTER_LON) * METERS_PER_DEGREE_LON_AT_KEMNADER,
    z: -(lat - KEMNADER_CENTER_LAT) * METERS_PER_DEGREE_LAT,
  };
}

/**
 * Kemnader center placed at Aurelia world coordinates.
 *
 * Verdant Deep, east side (x > +2100), within playable bounds (±4900).
 */
export const KEMNADER_AURELIA_OFFSET_X = 3000;
export const KEMNADER_AURELIA_OFFSET_Z = -1500;

/**
 * Converts meters relative to Kemnader center into absolute Aurelia world coordinates.
 */
export function kemnaderToAurelia(dx: number, dz: number): { x: number; z: number } {
  return {
    x: KEMNADER_AURELIA_OFFSET_X + dx,
    z: KEMNADER_AURELIA_OFFSET_Z + dz,
  };
}

/**
 * Water surface elevation for the Kemnader lake, in meters (≈ 72 m ü. NN at stauziel).
 */
export const KEMNADER_WATER_SURFACE_Y = 72;
