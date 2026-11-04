/**
 * AureliaMapRenderer Ã¢â‚¬â€ the drawing half of Aurelia's maps, still ENGINE-FREE.
 *
 * WHY THIS IS A SEPARATE FILE FROM THE PROJECTION
 * ----------------------------------------------
 * `AureliaMapProjection` owns arithmetic: worldÃ¢â€ â€™pixel, colour, zone tests. This
 * owns paint: terrain blit, roads, discs, markers, labels. Splitting them means
 * the projection stays trivially testable with a fake context, and the paint can
 * evolve Ã¢â‚¬â€ a glow, a pulsing discovered-zone ring Ã¢â‚¬â€ without touching geometry.
 *
 * WHY IT IS WRITTEN FOR REUSE BEYOND AURELIA
 * ------------------------------------------
 * Nothing in here names a zone, a road or a colour that only Aurelia has. The
 * markers are described by a small neutral shape vocabulary (dot, diamond,
 * triangle, ring, label) and the caller decides what a marker MEANS.
 *
 * That is a deliberate bet on the question "could this be engine-wide?" Ã¢â‚¬â€ yes,
 * and the bet is that the reuse seam is the marker vocabulary, not a generic
 * `renderMap(worldData)` that every mode would have to configure. The expensive,
 * genuinely reusable part is the machinery: projection, terrain blit, label
 * collision, viewport culling and the fade of off-screen markers. All of that is
 * here and none of it knows what a zone is.
 *
 * So a second world gets: a bake, a projection, and a list of markers. It does
 * not get to invent label placement or marker culling a second time.
 */

import {
  AURELIA_MAP_COLORS,
  drawAureliaRoads,
  isWithinView,
  worldToPixel,
  zonePixelRadius,
  type MapProjectionView,
} from './AureliaMapProjection';

/**
 * A marker on the map.
 *
 * Neutral by design: `shape` is a visual form and `tone` is an intent, and
 * neither names a game concept. The caller maps its own world onto these.
 */
export interface MapMarker {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly shape: MapMarkerShape;
  readonly tone: MapMarkerTone;
  /** Shown next to the marker when the view is large enough. */
  readonly label?: string;
  /**
   * When false the marker is not drawn, but a "ghost" outline may still be.
   * Undiscovered-but-known locations (a zone you have not walked into) want that;
   * a marker for something that does not exist yet wants nothing.
   */
  readonly visible: boolean;
  /** Radius in metres; drawn as a ring for `shape: 'ring'`. */
  readonly radiusMeters?: number;
}

export type MapMarkerShape = 'dot' | 'diamond' | 'triangle' | 'ring' | 'square';

export type MapMarkerTone = 'neutral' | 'player' | 'ally' | 'danger' | 'objective' | 'muted';

const TONE_STROKE: Record<MapMarkerTone, string> = {
  neutral: 'rgba(245,235,205,0.92)',
  player: '#f2d06b',
  ally: '#7fd4a0',
  danger: '#e2603f',
  objective: '#8fb5c8',
  muted: 'rgba(245,235,205,0.45)',
};

const TONE_FILL: Record<MapMarkerTone, string> = {
  neutral: 'rgba(245,235,205,0.95)',
  player: '#f2d06b',
  ally: '#7fd4a0',
  danger: '#e2603f',
  objective: '#8fb5c8',
  muted: 'rgba(245,235,205,0.35)',
};

/**
 * Draw the baked terrain bitmap across the whole view.
 *
 * The bitmap covers the WORLD, and the view covers a WINDOW of the world, so the
 * destination rect is generally larger than the canvas and has to be offset by
 * however far the view has panned. Getting that offset wrong slides the terrain
 * relative to the markers while leaving both looking individually correct Ã¢â‚¬â€ the
 * single most confusing failure a map can have, because each layer is fine.
 */
export function drawBakedTerrain(
  ctx: CanvasRenderingContext2D,
  view: MapProjectionView,
  baked: { size: number; render(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void },
  bakedWorldHalf: number,
): void {
  // Where the world's top-left corner lands on this canvas.
  const topLeft = worldToPixel(view, -bakedWorldHalf, -bakedWorldHalf);
  // The world's full extent in pixels at this view's scale.
  const extent = (bakedWorldHalf * 2) / view.scale;
  baked.render(ctx, topLeft.x, topLeft.y, extent);
}

/**
 * Draw a translucent dark backing so markers stay legible over bright terrain.
 *
 * Without it a gold player marker on the pale settlement plateau is nearly
 * invisible, and the settlement plateau is exactly where the player most needs
 * to see themselves.
 */
export function drawMapVignette(
  ctx: CanvasRenderingContext2D,
  view: MapProjectionView,
  strength = 0.28,
): void {
  const gradient = ctx.createLinearGradient(0, 0, 0, view.height);
  gradient.addColorStop(0, `rgba(8,10,12,${strength})`);
  gradient.addColorStop(1, `rgba(8,10,12,${strength * 0.6})`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, view.width, view.height);
}

/**
 * Draw one marker at its world position.
 *
 * Returns whether anything was drawn, so a caller can lay out labels only for
 * markers that made it on screen.
 */
export function drawMapMarker(
  ctx: CanvasRenderingContext2D,
  view: MapProjectionView,
  marker: MapMarker,
  size: number,
): boolean {
  if (!marker.visible) return false;
  const pixel = worldToPixel(view, marker.x, marker.z);
  if (pixel.x < -size || pixel.y < -size || pixel.x > view.width + size || pixel.y > view.height + size) {
    return false;
  }

  ctx.save();
  ctx.lineWidth = Math.max(1, size * 0.14);
  ctx.strokeStyle = TONE_STROKE[marker.tone];
  ctx.fillStyle = TONE_FILL[marker.tone];

  switch (marker.shape) {
    case 'ring': {
      const radius = marker.radiusMeters !== undefined
        ? Math.max(2, marker.radiusMeters / view.scale)
        : size * 0.5;
      ctx.globalAlpha = 0.5;
      ctx.beginPath();
      ctx.arc(pixel.x, pixel.y, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(pixel.x, pixel.y, size * 0.22, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'diamond':
      drawPolygon(ctx, pixel.x, pixel.y, size * 0.42, 4, Math.PI / 4);
      ctx.fill();
      ctx.stroke();
      break;
    case 'square':
      drawPolygon(ctx, pixel.x, pixel.y, size * 0.36, 4, 0);
      ctx.fill();
      ctx.stroke();
      break;
    case 'triangle':
      // Points UP by default, i.e. toward north, which is what a location marker
      // should do on a north-up map. The player marker rotates separately.
      drawPolygon(ctx, pixel.x, pixel.y, size * 0.46, 3, -Math.PI / 2);
      ctx.fill();
      ctx.stroke();
      break;
    case 'dot':
    default:
      ctx.beginPath();
      ctx.arc(pixel.x, pixel.y, size * 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      break;
  }

  ctx.restore();
  return true;
}

/**
 * Draw the player's own marker as a direction-aware triangle.
 *
 * Separate from `drawMapMarker` because it ROTATES, and rotation is the one
 * thing a location marker must never do: a zone that spins with the player is no
 * longer telling them where north is, which is the entire value of a north-up
 * map.
 *
 * `bearing` is the compass frame used everywhere else in the frontier
 * (`atan2(dx, -dz)`), so the arrow agrees with `AureliaCompassHUD` instead of
 * disagreeing with it by a constant angle.
 */
export function drawPlayerMarker(
  ctx: CanvasRenderingContext2D,
  view: MapProjectionView,
  x: number,
  z: number,
  bearing: number,
  size: number,
): void {
  const pixel = worldToPixel(view, x, z);
  ctx.save();
  ctx.translate(pixel.x, pixel.y);
  // Canvas rotation is clockwise-positive about +X, and the map's +Y is world +Z,
  // so this maps the compass bearing straight onto a canvas rotation with no
  // sign flip. Getting this wrong points the arrow backwards, which is the
  // sort of bug that reads as "the map is mirrored" rather than as a maths slip.
  ctx.rotate(bearing);
  ctx.beginPath();
  ctx.moveTo(0, -size * 0.72);
  ctx.lineTo(size * 0.5, size * 0.55);
  ctx.lineTo(0, size * 0.22);
  ctx.lineTo(-size * 0.5, size * 0.55);
  ctx.closePath();
  ctx.fillStyle = TONE_FILL.player;
  ctx.strokeStyle = 'rgba(20,16,10,0.85)';
  ctx.lineWidth = Math.max(1, size * 0.12);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/**
 * Draw labels, skipping any that would collide with one already placed.
 *
 * COLLISION, because a worldmap with ten zone labels plus settlement names plus
 * player names becomes an unreadable pile the moment two are near each other Ã¢â‚¬â€
 * and the crowding is worst exactly where the player is looking. A greedy
 * first-wins pass in table order is enough: the authored order puts the starting
 * zone first, so the place the player knows best keeps its label when space is
 * tight, which is the right thing to lose everything else to.
 *
 * Greedy is not optimal and does not need to be. Optimal label placement is a
 * research problem with a bad failure mode (it drops the label the player most
 * wants), and "no overlaps, authored priority" is the whole requirement.
 */
export function drawMapLabels(
  ctx: CanvasRenderingContext2D,
  view: MapProjectionView,
  entries: Array<{ id: string; label: string; x: number; z: number; tone: MapMarkerTone }>,
  options: { fontSize?: number; minZoomScale?: number } = {},
): string[] {
  const fontSize = options.fontSize ?? 10;
  // Below this scale the world is too zoomed out for text to be legible against
  // 8 m terrain texels, and a label that cannot be read is worse than none.
  const minScale = options.minZoomScale ?? Number.POSITIVE_INFINITY;
  if (view.scale > minScale) return [];

  const placed: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
  const drawn: string[] = [];

  ctx.save();
  ctx.font = `${fontSize}px Georgia, serif`;
  ctx.textBaseline = 'middle';

  for (const entry of entries) {
    const pixel = worldToPixel(view, entry.x, entry.z);
    const width = ctx.measureText(entry.label).width;
    const pad = 3;
    const box = {
      x0: pixel.x + 8 - pad,
      y0: pixel.y - fontSize / 2 - pad,
      x1: pixel.x + 8 + width + pad,
      y1: pixel.y + fontSize / 2 + pad,
    };

    if (box.x1 < 0 || box.y1 < 0 || box.x0 > view.width || box.y0 > view.height) continue;
    if (placed.some((other) => overlaps(other, box))) continue;
    placed.push(box);

    ctx.fillStyle = 'rgba(8,10,12,0.72)';
    ctx.fillRect(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0);
    ctx.fillStyle = TONE_STROKE[entry.tone];
    ctx.fillText(entry.label, pixel.x + 8, pixel.y);
    drawn.push(entry.id);
  }

  ctx.restore();
  return drawn;
}

function overlaps(
  left: { x0: number; y0: number; x1: number; y1: number },
  right: { x0: number; y0: number; x1: number; y1: number },
): boolean {
  return !(left.x1 <= right.x0 || right.x1 <= left.x0 || left.y1 <= right.y0 || right.y1 <= left.y0);
}

function drawPolygon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  sides: number,
  rotation: number,
): void {
  ctx.beginPath();
  for (let index = 0; index < sides; index += 1) {
    const angle = rotation + (index / sides) * Math.PI * 2;
    const px = cx + Math.cos(angle) * radius;
    const py = cy + Math.sin(angle) * radius;
    if (index === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}


/**.Draw a filled region disc for a zone, centred on its world XZ.
 *
 * The disc uses the zone authored radius rendered at this view scale.
 * It is drawn BEFORE the fog so fog holes cut through it, and before markers
 * so zone pins sit on top of their own region. Muted alpha keeps regions
 * readable without crowding terrain underneath.
 *
 * Returns false when nothing is drawn (off-screen regions are culled).
 */
function drawMapRegion(
  ctx: CanvasRenderingContext2D,
  view: MapProjectionView,
  x: number,
  z: number,
  radiusMeters: number,
  color: string,
): boolean {
  const pixel = worldToPixel(view, x, z);
  const radius = Math.max(2, radiusMeters / view.scale);
  if (pixel.x < -radius || pixel.y < -radius || pixel.x > view.width + radius || pixel.y > view.height + radius) {
    return false;
  }
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(pixel.x, pixel.y, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  return true;
}

/**
 * Draw a connection line between two world XZ points.
 *
 * Used for zone-to-zone borders, road adjuncts and flight-path segments.
 * Culled when both endpoints are off-screen; partially visible segments still draw.
 */
function drawMapConnection(
  ctx: CanvasRenderingContext2D,
  view: MapProjectionView,
  fromX: number,
  fromZ: number,
  toX: number,
  toZ: number,
  color: string,
  lineWidth = 1.5,
): void {
  const a = worldToPixel(view, fromX, fromZ);
  const b = worldToPixel(view, toX, toZ);
  if ((a.x < 0 && b.x < 0) || (a.x > view.width && b.x > view.width) ||
      (a.y < 0 && b.y < 0) || (a.y > view.height && b.y > view.height)) {
    return;
  }
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x, b.y);
  ctx.stroke();
  ctx.restore();
}

/**
 * Draw a gate icon: filled ring with central dot, for teleport waypoints.
 *
 * Distinct from zone triangle and waypoint square so teleport network reads
 * as its own layer. Returns false when nothing is drawn.
 */
function drawMapGate(
  ctx: CanvasRenderingContext2D,
  view: MapProjectionView,
  x: number,
  z: number,
  size: number,
  color: string,
): boolean {
  const pixel = worldToPixel(view, x, z);
  if (pixel.x < -size || pixel.y < -size || pixel.x > view.width + size || pixel.y > view.height + size) {
    return false;
  }
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = Math.max(1, size * 0.14);
  const outer = size * 0.4;
  const inner = size * 0.16;
  ctx.beginPath();
  ctx.arc(pixel.x, pixel.y, outer, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(pixel.x, pixel.y, inner, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
  return true;
}

/** Convenience re-export so a map HUD needs one import for the common path. */
export { AURELIA_MAP_COLORS, drawAureliaRoads, drawMapRegion, drawMapConnection, drawMapGate, isWithinView, worldToPixel, zonePixelRadius };

export type { MapProjectionView };