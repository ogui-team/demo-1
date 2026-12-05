/**
 * Frontier map projection — the shared, ENGINE-FREE half of the maps.
 *
 * WHY IT IS ENGINE-FREE
 * ---------------------
 * Every piece of frontier map logic has to answer "where is X on screen",
 * and the two maps answer it differently: the minimap is north-up and zoomed to
 * a local window, the worldmap is north-up and shows the whole 10 km world. The
 * projection is the same arithmetic in both cases, and it is the part most worth
 * testing. So it lives here, with no engine imports, and the HUD classes stay
 * thin wrappers that own a canvas and a position.
 *
 * WHY NOT SAMPLE THE HEIGHTFIELD PER FRAME
 * ----------------------------------------
 * A naive minimap calls `getAureliaSurfaceHeight` for every pixel, every frame.
 * At 128x128 that is 16384 calls per frame, each one an fbm evaluation — enough
 * to halve the frame rate on its own, for a picture that never changes.
 *
 * The terrain is static. So it is rendered ONCE into an offscreen canvas and
 * blitted afterwards, and per-frame work is drawing markers on top of a finished
 * bitmap. That is the difference between a map that costs nothing and a map that
 * costs a frame.
 *
 * MEMOISATION IS NOT A SUBSTITUTE
 * -------------------------------
 * The client's `getAureliaTerrainHeight` wraps the shared heightfield in a
 * build-scoped memo keyed at 0.5 m. That memo is correct for the world builder —
 * it asks thousands of times about nearby points — and WRONG here: it is torn
 * down after a build, so the map could ask it nothing once the loading screen
 * is gone. So the renderer calls the un-memoised shared function directly and
 * quantises the colour, not the position.
 *
 * The canvas touchpoints are TYPED STRUCTURALLY (see {@link CanvasSource} and
 * {@link Canvas2DRenderer}) rather than with the DOM's `HTMLCanvasElement` /
 * `CanvasRenderingContext2D`, so this module stays headless-compilable: the
 * server type-checks the shared package without a DOM lib, and the browser
 * passes its real canvas, which satisfies these shapes.
 */

import {
  AURELIA_FOREST_EDGE,
  AURELIA_SEA_LEVEL,
  AURELIA_ROADS,
  getAureliaSurfaceHeight,
  getDeterministicForestDensityAtAurelia,
} from '../spatial/aurelia-terrain';
import {
  AURELIA_SPAWN_ZONES,
  AURELIA_WORLD_HALF,
  type AureliaSpawnZone,
} from './aurelia-zones';

// ─────────────────────────────────────────────────────────────────────────────
// Canvas touchpoints (structural, DOM-free)
// ─────────────────────────────────────────────────────────────────────────────

/** The pixel buffer a 2D context hands back from `createImageData`. */
export interface CanvasImageDataLike {
  readonly data: Uint8ClampedArray;
}

/**
 * The slice of a 2D canvas context this module draws into.
 *
 * Every member is one the bake or the road overlay actually uses. The
 * write-only style properties are `unknown` so the browser's wider
 * `string | CanvasGradient | CanvasPattern` is assignable to them.
 */
export interface Canvas2DRenderer {
  imageSmoothingEnabled: boolean;
  strokeStyle: unknown;
  lineWidth: number;
  lineCap: unknown;
  lineJoin: unknown;
  save(): void;
  restore(): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
  createImageData(width: number, height: number): CanvasImageDataLike;
  putImageData(image: CanvasImageDataLike, dx: number, dy: number): void;
  drawImage(image: unknown, dx: number, dy: number, dWidth: number, dHeight: number): void;
}

/** The slice of a canvas element this module needs: a 2D context factory. */
export interface CanvasSource {
  getContext(contextId: '2d'): Canvas2DRenderer | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// World extents
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The map covers the FULL world, not the playable half.
 *
 * `AURELIA_PLAYABLE_HALF` is where the player may WALK. `AURELIA_WORLD_HALF`
 * (this constant's source) is where the terrain actually ENDS. A map cut at
 * the playable half would clip the coastline off the western edge and make
 * the ocean — a real, walkable-looking boundary the player is turned back at —
 * invisible, which reads as "the map is broken" rather than "the map is cropped".
 *
 * DERIVED, not a literal: this constant used to duplicate the old 512 m world
 * half, and a duplicated extent is exactly how a map ends up disagreeing with
 * the world it draws — the player marker walks off the edge the moment the
 * player passes the stale number.
 */
export const AURELIA_MAP_HALF = AURELIA_WORLD_HALF;

/**
 * Resolution of the baked terrain bitmap.
 *
 * 128 against the 10 km world is ~78 m per texel — a deliberate trade: at this
 * size the features a map READS at a glance (the ocean basin, the Stonecrag
 * spine, the Verdant Deep) are all hundreds of metres across, and the zones are
 * named by vector markers drawn on top, not sampled from the bitmap. The cost
 * side is unchanged and still the binding constraint: one pass of 16384 height
 * samples, once, off the critical path — 256 would be four times that for
 * detail the minimap is too small to show and the worldmap only just benefits
 * from; 64 turns the coast into a pure staircase.
 *
 * The old arithmetic (one texel = 8 m, a settlement pad = 8 texels across)
 * belonged to the 1024 m map. If the coastline reads badly at 78 m, raise THIS
 * number before touching the projection.
 */
export const AURELIA_MAP_BAKE_SIZE = 128;

/** Metres per texel of the baked bitmap. */
export const AURELIA_MAP_TEXEL_METRES = (AURELIA_MAP_HALF * 2) / AURELIA_MAP_BAKE_SIZE;

// ─────────────────────────────────────────────────────────────────────────────
// Projection
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A world-XZ → canvas-pixel mapping for one map view.
 *
 * Built by `createMapView` rather than assembled by hand at each call site,
 * because the two maps need the same four numbers and getting the world→pixel
 * flip wrong is the classic map bug: north (negative Z) must land at the TOP,
 * which in canvas coordinates means INVERTING Z. Invert it the wrong way and the
 * map is mirrored about the horizontal axis, which looks plausible enough to
 * ship and is completely wrong.
 */
export interface MapProjectionView {
  /** Canvas width in CSS pixels. */
  readonly width: number;
  /** Canvas height in CSS pixels. */
  readonly height: number;
  /** World X at the left edge. */
  readonly originX: number;
  /** World Z at the top edge. */
  readonly originZ: number;
  /** World metres per canvas pixel. */
  readonly scale: number;
  /** Horizontal centre of the view in world XZ. */
  readonly centerX: number;
  readonly centerZ: number;
}

export function createMapView(
  width: number,
  height: number,
  centerX: number,
  centerZ: number,
  scale: number,
): MapProjectionView {
  return {
    width,
    height,
    originX: centerX - (width / 2) * scale,
    originZ: centerZ - (height / 2) * scale,
    scale,
    centerX,
    centerZ,
  };
}

/**
 * A view covering the whole world at the given pixel size.
 *
 * `scale` is derived from WIDTH, not from the smaller dimension, because the
 * world is square and a square canvas must not letterbox. If a caller passes a
 * non-square canvas the map is centred and the excess is ocean margin — which
 * is the honest rendering of "the world does not fill this box", and far better
 * than the alternative of stretching X and Z by different factors, which turns
 * every circle on the map into an ellipse.
 */
export function createWorldMapView(size: number, centerX = 0, centerZ = 0): MapProjectionView {
  return createMapView(size, size, centerX, centerZ, (AURELIA_MAP_HALF * 2) / size);
}

/**
 * A view centred on a point, showing `radiusMeters` of world across its width.
 *
 * `radiusMeters` is the HALF-extent. Passing a full width by accident is the
 * easiest mistake at this call site, so the parameter is named for what it is
 * and the minimap passes its own configured radius explicitly.
 */
export function createLocalMapView(
  size: number,
  centerX: number,
  centerZ: number,
  radiusMeters: number,
): MapProjectionView {
  return createMapView(size, size, centerX, centerZ, (radiusMeters * 2) / size);
}

/**
 * Convert an entity's `rotation.y` into the compass frame used by every frontier
 * HUD (`atan2(dx, -dz)`: north at 0, east at +PI/2, running clockwise).
 *
 * THE TWO FRAMES ARE MIRRORS, AND THIS FUNCTION IS THE ONLY HAND-OFF.
 * ----------------------------------------------------------------------
 * The entity yaw is the three.js body/camera yaw: forward = (-sin(y), -cos(y)),
 * so east is -PI/2 and north is 0. That is what `NetworkPlayerInput` writes as
 * `rotation.y` (`yaw: this.lookRotation.y` in `PlayController`), it is the frame
 * `NetworkMovementPrediction` moves on (`wishVelocity -= sin(yaw), cos(yaw)`),
 * and it is the frame the pack presenter aims with
 * (`FrontierPackPresenter.resolveChaseFacing` uses `Math.atan2(-dx, -dz)`).
 *
 * The compass frame is the NEGATIVE of that: `Math.atan2(dx, -dz)` puts east at
 * +PI/2. Feeding the raw yaw into anything that expects a compass bearing — the
 * player arrow in both maps, which does `ctx.rotate(bearing)` with north drawn
 * up — mirrors the needle about the north-south axis. Facing east (yaw -PI/2),
 * the needle is drawn at -PI/2, i.e. pointing west; at intermediate headings it
 * lies on the wrong side of the map while the compass strip above it tells the
 * truth. A mirror is easy to misread as "the arrow is upside down".
 *
 * The normalisation keeps the value in (-PI, PI]; `ctx.rotate` tolerates any
 * magnitude, but the player's yaw accumulates across a long session and a
 * caller doing arithmetic (or a test) should not have to think about it.
 */
export function yawToCompassBearing(yaw: number): number {
  const x = -yaw;
  return ((x + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
}

/**
 * Bearing, in the compass frame, of an entity rotation (or null).
 *
 * The ONLY reader both map HUDs use for the player arrow. Nullable is not "no
 * heading": the map is drawn every frame and a dead reader would leave the
 * needle parked wherever it last pointed, so the fallback is north (0) — the
 * same fallback the raw `rotation?.y ?? 0` had, kept identical on purpose.
 */
export function readCompassBearing(rotation: { y?: number } | null | undefined): number {
  return yawToCompassBearing(typeof rotation?.y === 'number' && Number.isFinite(rotation.y) ? rotation.y : 0);
}

/** World XZ → canvas pixel. Z is inverted so north is up. */
export function worldToPixel(view: MapProjectionView, x: number, z: number): { x: number; y: number } {
  return {
    x: (x - view.originX) / view.scale,
    y: (z - view.originZ) / view.scale,
  };
}

/** Canvas pixel → world XZ. The inverse of {@link worldToPixel}. */
export function pixelToWorld(view: MapProjectionView, px: number, py: number): { x: number; z: number } {
  return {
    x: view.originX + px * view.scale,
    z: view.originZ + py * view.scale,
  };
}

/** True when a world XZ falls inside the canvas rect of `view`. */
export function isWithinView(view: MapProjectionView, x: number, z: number): boolean {
  const pixel = worldToPixel(view, x, z);
  return pixel.x >= 0 && pixel.y >= 0 && pixel.x <= view.width && pixel.y <= view.height;
}

/**
 * The compass bearing from `from` to `to`, in radians.
 *
 * `atan2(dx, -dz)`, which puts north (negative Z) at 0 and runs clockwise. This
 * is the same frame the compass HUD uses, deliberately: two widgets computing
 * bearings in different frames disagree by a constant angle, and the player
 * reads that as one of them being broken.
 */
export function bearingBetween(
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
): number {
  return Math.atan2(toX - fromX, -(toZ - fromZ));
}

// ─────────────────────────────────────────────────────────────────────────────
// Palette
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Map colours, as 24-bit RGB integers for the terrain bake.
 *
 * Integers rather than strings because the bake writes them into an
 * `ImageData` one pixel at a time; building a `rgb(...)` string per texel would
 * allocate 16384 strings to draw one image.
 */
export const AURELIA_MAP_COLORS = {
  /** Deep water, below the shoreline. */
  deepWater: 0x14323f,
  /** Shallow water, near the water line. */
  shallowWater: 0x2f6076,
  /** Wet sand at the shore. */
  shore: 0x8a7f5e,
  /** Lowland, the default ground. */
  lowland: 0x4e6b41,
  /** Grassland, a little lighter. */
  grass: 0x5c7a46,
  /** Dry / high ground. */
  dry: 0x8a7f4e,
  /** Rock, the highest ground. */
  rock: 0x9a9080,
  /** Old-growth thicket, the impassable east. */
  forest: 0x2f4630,
  /** Settlement pads — flattened, so they read as a distinct plateau. */
  settlement: 0x7d7358,
  /** Roads. */
  road: 0x9c8a63,
} as const;

/**
 * Terrain height below which a texel is water.
 *
 * `AURELIA_SEA_LEVEL` is the water line the WALKABILITY test uses
 * (`isAureliaOcean` rejects anything more than 0.15 m below it). The map uses
 * the water line itself so that the visible shoreline and the walkable boundary
 * are the same line — a player who cannot walk into the water should be able to
 * see exactly where that is.
 */
const WATER_LINE = AURELIA_SEA_LEVEL;

/**
 * The colour for one terrain height.
 *
 * A four-stop ramp rather than a single lerp, because a single lerp across a
 * 40 m range produces one flat mid-tone over most of the map and the relief
 * disappears. The stops are chosen to match what the world actually looks like
 * from above: green lowland, drying with height, grey rock on the peaks.
 */
export function terrainColorAt(x: number, z: number, height: number): number {
  if (height <= WATER_LINE) {
    // Two stops so the shallows fade instead of ending at a hard edge.
    const depth = Math.min(1, (WATER_LINE - height) / 12);
    return depth > 0.55 ? AURELIA_MAP_COLORS.deepWater : AURELIA_MAP_COLORS.shallowWater;
  }

  // The impassable thicket is a REGION, not a height, so it cannot come out of
  // the height ramp — it has to be tested separately or the map shows walkable
  // forest where the player is actually turned back.
  if (x >= AURELIA_FOREST_EDGE && isForestAt(x, z)) {
    return AURELIA_MAP_COLORS.forest;
  }

  return rampColor(height);
}

function rampColor(height: number): number {
  if (height < 2) return AURELIA_MAP_COLORS.lowland;
  if (height < 10) return AURELIA_MAP_COLORS.grass;
  if (height < 24) return AURELIA_MAP_COLORS.dry;
  return AURELIA_MAP_COLORS.rock;
}

/**
 * Whether (x, z) is inside the impassable thicket.
 *
 * Samples the SHARED density function and applies the SAME 0.35 threshold
 * `isAureliaDeepForest` uses on the client. Re-deriving a continuous density
 * here would be a second implementation of the thicket boundary that could
 * drift from the first — the same class of bug as two engines disagreeing about
 * a point four decimals in. One predicate, called from both places.
 */
function isForestAt(x: number, z: number): boolean {
  return getDeterministicForestDensityAtAurelia(x, z) > 0.35;
}

// ─────────────────────────────────────────────────────────────────────────────
// Terrain bake
// ─────────────────────────────────────────────────────────────────────────────

export interface AureliaBakedMap {
  readonly size: number;
  /** `true` when this bake came from the cache rather than being computed. */
  readonly cached: boolean;
  render(ctx: Canvas2DRenderer, destX: number, destY: number, destSize: number): void;
}

/**
 * Bake the frontier's terrain into an offscreen bitmap, ONCE per map instance.
 *
 * There is deliberately NO persistent cache here. A data-URL cache would need a
 * synchronous image decode to be usable during a frame, and there isn't one —
 * `createImageBitmap` is async and an `<img>` loads later, which produces
 * exactly the "draws blank until the image arrives" failure this design exists
 * to avoid. So the bake happens in memory, once, and lives as long as the HUD
 * that owns it. 16384 height samples is a few milliseconds, paid at mode start.
 *
 * What WOULD be worth caching, if the bake ever shows up in a profile, is the
 * raw height GRID rather than a PNG: a Float32Array of 16384 entries is 64 KB
 * and encodes into JSON without a codec. That is a real optimisation with a
 * real cost, so it waits for a measurement rather than going in now.
 */
export function bakeAureliaTerrainMap(
  createCanvas: (size: number) => CanvasSource,
): AureliaBakedMap {
  const size = AURELIA_MAP_BAKE_SIZE;

  const canvas = createCanvas(size);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    // Without a 2D context there is no map. An empty bitmap is better than a
    // throw inside the frame loop, and the HUD checks for it.
    return { size, cached: false, render: () => undefined };
  }

  const image = ctx.createImageData(size, size);
  const data = image.data;
  const metresPerTexel = AURELIA_MAP_TEXEL_METRES;
  // Sample the CENTRE of each texel, not its corner. Corner sampling shifts the
  // whole map half a texel (4 m) north-west, which puts the coastline in the
  // wrong place relative to the player marker — a half-texel error is invisible
  // in the picture and obvious once a marker sits on it.
  const half = metresPerTexel / 2;

  for (let ty = 0; ty < size; ty += 1) {
    const worldZ = -AURELIA_MAP_HALF + ty * metresPerTexel + half;
    for (let tx = 0; tx < size; tx += 1) {
      const worldX = -AURELIA_MAP_HALF + tx * metresPerTexel + half;
      const height = getAureliaSurfaceHeight(worldX, worldZ);
      const color = terrainColorAt(worldX, worldZ, height);
      const offset = (ty * size + tx) * 4;
      data[offset] = (color >> 16) & 0xff;
      data[offset + 1] = (color >> 8) & 0xff;
      data[offset + 2] = color & 0xff;
      data[offset + 3] = 255;
    }
  }

  ctx.putImageData(image, 0, 0);

  // Roads go on top of the terrain, not baked into it. Baking them in would mean
  // a road is one texel wide at minimap zoom and therefore mostly missing —
  // `isAureliaRoadPosition` is a point test, and a 11 m road sampled at 8 m per
  // texel is hit or miss. Drawn as vectors afterwards they stay crisp at every
  // zoom, which is the whole reason they are vectors.
  return { size, cached: false, render: makeTerrainRenderer(canvas) };
}

function makeTerrainRenderer(canvas: CanvasSource): AureliaBakedMap['render'] {
  return (ctx, destX, destY, destSize) => {
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(canvas, destX, destY, destSize, destSize);
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Roads and zones
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Draw the road network as vectors.
 *
 * The bake deliberately does not include roads (see `bakeAureliaTerrainMap`), so
 * this runs per frame over 12 segments. Twelve `moveTo`/`lineTo` pairs is
 * nothing, and they stay crisp where a baked road would alias.
 */
export function drawAureliaRoads(
  ctx: Canvas2DRenderer,
  view: MapProjectionView,
  lineWidth: number,
  color: string,
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const road of AURELIA_ROADS) {
    const a = worldToPixel(view, road.a.x, road.a.z);
    const b = worldToPixel(view, road.b.x, road.b.z);
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
  }
  ctx.stroke();
  ctx.restore();
}

/** The zones, in table order. Exported so a caller can filter without re-importing. */
export function listMapZones(): readonly AureliaSpawnZone[] {
  return AURELIA_SPAWN_ZONES;
}

/**
 * Radius of a zone's disc on the map, in pixels.
 *
 * The AUTHORED radius, not the pack-mob leash. Those are different things that
 * happen to share a number in the zone table: `radius` is how far the district
 * reaches, and the leash is clamped separately by `resolveAureliaLeashRadius`.
 * Drawing the leash would tell the player where mobs stop moving, which is not
 * what a zone boundary means.
 */
export function zonePixelRadius(view: MapProjectionView, zone: AureliaSpawnZone): number {
  return zone.radius / view.scale;
}

/**
 * Whether a point is inside a zone's authored disc.
 *
 * Duplicates the zone registry's `discoverNear` test exactly — same radius,
 * same fallback to the zone radius when `discoveryRadius` is 0. If the two ever
 * disagree, the map uncovers a district a frame before the game does, and the
 * player is told a zone exists before they have walked into it. One rule, called
 * from both places.
 */
export function isInsideZoneDisc(zone: AureliaSpawnZone, x: number, z: number): boolean {
  const radius = zone.discoveryRadius > 0 ? zone.discoveryRadius : zone.radius;
  const dx = x - zone.x;
  const dz = z - zone.z;
  return dx * dx + dz * dz <= radius * radius;
}