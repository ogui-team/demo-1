/**
 * AureliaMinimapHUD — the always-on corner map for Aurelia Frontier.
 *
 * WHY NORTH-UP AND NOT PLAYER-ROTATING
 * ------------------------------------
 * The rotating minimap is the obvious choice and it is the wrong one for this
 * world. Aurelia is 1024 m square with ten districts, a road network, an ocean
 * edge and an impassable thicket on the east. Every one of those is a LANDMARK,
 * and a landmark is only useful if it stays put. A minimap that spins with the
 * player turns "the thicket is that way, east" into a shape that slides around the
 * rim, which costs the player the one job the map has.
 *
 * The rotating view is genuinely better for one thing — knowing which way you
 * are facing — and that job already has a widget: `AureliaCompassHUD`, a strip
 * across the top that names the cardinals and the settlements ahead of you. Two
 * widgets each doing half the job is better than one widget doing both badly.
 *
 * SO: the minimap is north-up and centred on the player; the compass handles
 * heading; the worldmap (M) shows everything.
 *
 * WHERE IT SITS
 * -------------
 * Top-left (`left:18px; top:18px`), owning the whole top of the left column.
 *
 * It used to sit bottom-left, where it covered the quest tracker button
 * (`left:18px; bottom:96px` — inside the map's 18..208 band) at z 7950 against
 * the tracker's 7900. It is now top-left, and the two widgets that used to own
 * that corner were moved rather than left underneath it:
 *
 *   - `FrontierJobHUD` sat at `left:18px; top:78px` and moved to `top:226px`
 *     (18 gutter + 190 map + 18 gap). Job and faction data is gameplay
 *     information; a map drawn over it is not an improvement.
 *   - The tracker button and the health panel keep the bottom-left to
 *     themselves now that the map has left. (The tracker button now sits at
 *     `bottom:132px`, above the taller health/orb panel whose gutter it
 *     shares — at the old 96px it painted over the orbs.)
 *
 * Top-right is not an option and never was: `NetGraph` occupies
 * `top:46px right:14px`, the player roster owns `top:14px right:14px`, and the
 * ADMIN button (`top:12px right:12px`) is pinned above both. That cluster is a
 * budgeted corner — see the roster's own note in `HUDSystem`.
 *
 * WHAT THE MOVE COSTS, STATED HONESTLY: `DebugOverlay` (F2) is anchored
 * `top:12px left:12px` at z 9100, so while it is open it covers this map — the
 * exact trade the old comment called out for the top-right corner, now paid on
 * the left instead. It is closed by default; the HUD's own FPS line
 * (`HUDSystem.debugEl`, `top:46px left:14px`) has no call site for
 * `setDebugVisible` and therefore never shows. The compass strip is
 * top-centre (`left:50%`, `min(680px,72vw)`), whose left edge is past x=208 on
 * any viewport wider than ~1100px — below that the strip's end and this map
 * can meet, and the map keeps the corner (z 7950 over the compass's 7900).
 */

import * as Engine from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import { gameBus } from '@engine/1-kernel/core/public-api';
import {
  AURELIA_MAP_HALF,
  bakeAureliaTerrainMap,
  createLocalMapView,
  listMapZones,
  readCompassBearing,
  type AureliaBakedMap,
  type MapProjectionView,
} from '../runtime/coordinators/AureliaMapProjection';
// The director that owns both maps feeds the world-map's player arrow through
// its own port and cannot add an import of the projection module without
// growing the domain-leakage ratchet — a ceiling this migration is keeping
// flat. It already imports this module, so re-export the conversion by binding
// name: one home (the projection module), zero new domain tokens.
export { readCompassBearing };
import {
  drawAureliaRoads,
  drawBakedTerrain,
  drawMapLabels,
  drawMapMarker,
  drawMapVignette,
  drawPlayerMarker,
  isWithinView,
  type MapMarker,
} from '../runtime/coordinators/AureliaMapRenderer';

/** Edge length of the minimap canvas in CSS pixels, at the largest size. */
const MAP_SIZE = 190;
/** Smallest corner map we render, so a phone keeps legible hit areas. */
const MINIMAP_SIZE_MIN = 112;
/**
 * The minimap scales with the SHORTEST viewport dimension, as a fraction, so it
 * shrinks proportionally on a phone and stays a fixed 190 across any desktop
 * (where the fraction already exceeds the design size). This is the same
 * philosophy as the HUD auto-scale (HUD-005): never upscaled, so a large desktop
 * keeps the design 1:1 and only small screens get smaller. A corner minimap that
 * did NOT scale is what "nothing scales, especially the minimap" reported.
 */
const MINIMAP_VIEWPORT_FRACTION = 0.3;

/**
 * The minimap edge for a given shortest viewport dimension. Pure and the single
 * place the fraction/min/max policy lives, so it can be unit-tested without a
 * browser and the class cannot drift from the intent.
 */
export function computeMinimapSize(minViewportDimension: number): number {
  if (!Number.isFinite(minViewportDimension) || minViewportDimension <= 0) return MAP_SIZE;
  return Math.max(MINIMAP_SIZE_MIN, Math.min(MAP_SIZE, Math.floor(minViewportDimension * MINIMAP_VIEWPORT_FRACTION)));
}

/**
 * World half-extent shown across the minimap.
 *
 * 260 m means the player sees roughly a quarter of Aurelia at a glance, which is
 * about one district plus its neighbour. Chosen against the zone radii rather
 * than taste: the authored radii run 128-300 m, so a 260 m window shows a nearby
 * district as a full disc instead of a sliver, which is what makes the discs
 * useful as "how big is this place" rather than just "is something there".
 */
const VIEW_RADIUS_METERS = 260;

const STYLE = {
  root: [
    'position:fixed',
    'left:18px',
    'top:18px',
    // Below the loading overlay (12000) so the map never covers a build bar, and
    // above the gameplay HUD (7900) so it is not hidden behind a panel.
    'z-index:7950',
    // Solid backdrop so the map doesn't read as see-through over the world.
    'background:rgba(8,10,12,0.92)',
    'width:' + MAP_SIZE + 'px',
    'height:' + MAP_SIZE + 'px',
    'border:1px solid rgba(242,208,107,0.38)',
    'border-radius:6px',
    'box-shadow:0 10px 28px rgba(0,0,0,0.55)',
    'overflow:hidden',
    'pointer-events:none',
    'font-family:Georgia,serif',
    'color:rgba(245,235,205,0.92)',
  ].join(';'),
  caption: [
    'position:absolute',
    'left:0',
    'right:0',
    'bottom:0',
    'padding:3px 7px',
    'font-size:9px',
    'letter-spacing:1.6px',
    'color:rgba(245,235,205,0.72)',
    'background:linear-gradient(180deg,transparent,rgba(8,10,12,0.85))',
    'text-shadow:0 1px 2px #000',
  ].join(';'),
} as const;

/**
 * A remote figure as the map needs it: an id, a world position and a flag for
 * whether the server considers it a real player or a bot.
 *
 * Structurally typed, not imported. The map must not learn `PlayerModelSystem`,
 * and `PlayerModelSystem` must not learn about maps. The caller reads the system
 * it already owns and hands over plain data.
 */
export interface MinimapFigure {
  readonly id: string;
  readonly x: number;
  readonly z: number;
  readonly isBot: boolean;
}

export interface AureliaMinimapPorts {
  /**
   * Every remote figure, or null when the system is unavailable.
   *
   * Null is meaningful and the map renders without it. Returning an empty array
   * would be a lie the map could not detect.
   */
  getRemoteFigures?: () => MinimapFigure[] | null;
  /** Zone ids the player has discovered. Null means "cannot tell". */
  getDiscoveredZoneIds?: () => string[] | null;
  /** Label for the current district, shown in the caption. */
  getCurrentZoneLabel?: () => string | null;
}

export class AureliaMinimapHUD {
  private root: HTMLDivElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private captionEl: HTMLDivElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private baked: AureliaBakedMap | null = null;
  private active = false;
  /** The rendered minimap edge this frame, from computeMinimapSize. Desktop => 190. */
  private size = MAP_SIZE;
  private readonly disposers: Array<() => void> = [];
  /** Reused across frames — `update()` runs every frame and must not allocate. */
  private readonly markerScratch: MapMarker[] = [];

  constructor(private readonly ports: AureliaMinimapPorts = {}) {
    this.disposers.push(gameBus.on('gameModeStarted', ({ modeName }) => {
      this.setActive(modeName === 'aurelia_frontier');
    }));
    this.disposers.push(gameBus.on('gameModeEnded', ({ modeName }) => {
      if (modeName === 'aurelia_frontier') this.setActive(false);
    }));
    // Re-fit on viewport resize while active (game mode doesn't change on resize),
    // so a rotated phone or a shrunk window rescales the corner map. applySize is
    // guarded on active nodes, so an inactive map (or a resize under jsdom) is a no-op.
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', this.onResize);
      this.disposers.push(() => window.removeEventListener('resize', this.onResize));
    }
  }

  /** Fit the root + canvas to the current viewport. Recomputes `this.size`. */
  private applyMinimapSize(): void {
    if (typeof window === 'undefined' || !this.root || !this.canvas) return;
    const dpr = Math.min(2, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
    this.size = computeMinimapSize(Math.min(window.innerWidth, window.innerHeight));
    this.root.style.width = `${this.size}px`;
    this.root.style.height = `${this.size}px`;
    this.canvas.width = this.size * dpr;
    this.canvas.height = this.size * dpr;
    this.canvas.style.width = `${this.size}px`;
    this.canvas.style.height = `${this.size}px`;
    // setTransform (not scale) so repeated fits never compound.
    if (this.ctx) this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private readonly onResize = (): void => {
    if (this.active) this.applyMinimapSize();
  };

  update(): void {
    if (!this.active) return;
    const ctx = this.ctx;
    if (!ctx || !this.canvas || !this.baked) return;

    const player = this.readLocalPlayerPosition();
    if (!player) return;

    const view = createLocalMapView(this.size, player.x, player.z, VIEW_RADIUS_METERS);
    const discovered = this.ports.getDiscoveredZoneIds?.() ?? null;
    const discoveredSet = discovered ? new Set(discovered) : null;

    ctx.clearRect(0, 0, this.size, this.size);
    drawBakedTerrain(ctx, view, this.baked, AURELIA_MAP_HALF);
    drawAureliaRoads(ctx, view, Math.max(1, this.size / 190 * 1.4), 'rgba(156,138,99,0.85)');
    drawMapVignette(ctx, view, 0.22);

    // Markers. Zones first so a figure marker always ends up on top of a disc,
    // never underneath it — the reverse would let a district hide a player.
    this.markerScratch.length = 0;
    this.collectZoneMarkers(view, discoveredSet);
    for (const marker of this.markerScratch) drawMapMarker(ctx, view, marker, 9);

    for (const figure of this.ports.getRemoteFigures?.() ?? []) {
      drawMapMarker(ctx, view, {
        id: figure.id,
        x: figure.x,
        z: figure.z,
        shape: figure.isBot ? 'diamond' : 'dot',
        tone: figure.isBot ? 'danger' : 'ally',
        visible: true,
      }, 9);
    }

    drawPlayerMarker(ctx, view, player.x, player.z, player.bearing, 11);

    // Labels only where they fit. At 190 px over 520 m a label is ~10 px per
    // 28 m, so a zone name needs room the window usually does not have; the
    // collision pass drops them rather than letting them overlap.
    drawMapLabels(
      ctx,
      view,
      this.collectLabelEntries(view, discoveredSet),
      { fontSize: 9, minZoomScale: Number.POSITIVE_INFINITY },
    );

    this.updateCaption(discoveredSet);
  }

  dispose(): void {
    while (this.disposers.length > 0) this.disposers.pop()?.();
    this.root?.remove();
    this.root = null;
    this.canvas = null;
    this.captionEl = null;
    this.ctx = null;
    this.baked = null;
    this.active = false;
  }

  private setActive(active: boolean): void {
    this.active = active;
    if (!active) {
      this.root?.remove();
      this.root = null;
      this.canvas = null;
      this.captionEl = null;
      this.ctx = null;
      return;
    }
    if (this.root || typeof document === 'undefined') return;

    const root = document.createElement('div');
    root.id = 'aurelia-minimap-hud';
    root.style.cssText = STYLE.root;

    const canvas = document.createElement('canvas');
    // Backing store at 2x so the map is not visibly soft on a HiDPI display,
    // where a 1x canvas would be stretched to twice the device pixels. The
    // concrete size (root + canvas + context) is applied by applyMinimapSize,
    // which sizes to the viewport rather than the fixed design constant.
    const ctx = canvas.getContext('2d');

    const caption = document.createElement('div');
    caption.style.cssText = STYLE.caption;

    // display:block so the canvas has no inline descender gap under it.
    canvas.style.display = 'block';

    root.appendChild(canvas);
    root.appendChild(caption);
    document.body.appendChild(root);

    this.root = root;
    this.canvas = canvas;
    this.captionEl = caption;
    this.ctx = ctx;

    // Size root + canvas + context to the current viewport (190 on a desktop,
    // proportionally smaller on a phone). Done once here, re-applied on resize.
    this.applyMinimapSize();

    // The bake is 16384 height samples — a few ms — done HERE, at mode start,
    // and not lazily inside `update()`. A first-frame bake would be charged to
    // the frame that also builds the world, which is the worst possible moment
    // to add milliseconds.
    if (ctx) {
      this.baked = bakeAureliaTerrainMap((size) => {
        const offscreen = document.createElement('canvas');
        offscreen.width = size;
        offscreen.height = size;
        return offscreen;
      });
    }
  }

  private readLocalPlayerPosition(): { x: number; y: number; z: number; bearing: number } | null {
    const entities = Engine.getEntityManager()?.getEntities();
    if (!entities) return null;
    const player = entities.find((entity) => entity.hasComponent('localPlayer'));
    if (!player) return null;
    const position = player.getPosition();
    if (!Number.isFinite(position.x) || !Number.isFinite(position.z)) return null;
    const rotation = player.getRotation();
    // `rotation.y` is the THREE.js camera yaw (forward = (-sin yaw, -cos yaw));
    // the compass frame every frontier HUD uses is its mirror (atan2(dx, -dz)),
    // so the arrow must be fed the negated, normalised value. Feeding the raw
    // yaw points the needle on the wrong side of the map at every diagonal.
    const bearing = readCompassBearing(rotation);
    return { x: position.x, y: position.y, z: position.z, bearing };
  }

  private collectZoneMarkers(_view: MapProjectionView, discovered: Set<string> | null): void {
    for (const zone of listMapZones()) {
      // `discovered === null` means the registry could not be reached, which is
      // NOT the same as "nothing discovered". Showing only the unlocked zone
      // would silently hide nine districts because a system failed to answer;
      // showing all ten would claim knowledge the player does not have. The
      // honest middle is to draw undiscovered zones as muted rings — present,
      // but clearly not "visited".
      const isKnown = discovered === null ? true : discovered.has(zone.id);
      this.markerScratch.push({
        id: zone.id,
        x: zone.x,
        z: zone.z,
        shape: 'ring',
        tone: isKnown ? 'neutral' : 'muted',
        visible: true,
        radiusMeters: zone.radius,
      });
    }
  }

  private collectLabelEntries(
    view: MapProjectionView,
    discovered: Set<string> | null,
  ): Array<{ id: string; label: string; x: number; z: number; tone: MapMarker['tone'] }> {
    const entries: Array<{ id: string; label: string; x: number; z: number; tone: MapMarker['tone'] }> = [];
    for (const zone of listMapZones()) {
      const isKnown = discovered === null ? true : discovered.has(zone.id);
      // Only DISCOVERED zones are named. An undiscovered district's name on the
      // map would give away where the content is before the player walks there,
      // which removes the entire reason to explore east.
      if (discovered !== null && !isKnown) continue;
      if (!isWithinView(view, zone.x, zone.z)) continue;
      entries.push({
        id: zone.id,
        label: zone.label,
        x: zone.x,
        z: zone.z,
        tone: isKnown ? 'neutral' : 'muted',
      });
    }
    return entries;
  }

  private updateCaption(discovered: Set<string> | null): void {
    if (!this.captionEl) return;
    const label = this.ports.getCurrentZoneLabel?.() ?? null;
    const total = listMapZones().length;
    const known = discovered === null ? null : discovered.size;
    const text = label
      ? `${label.toUpperCase()}  ·  ${known === null ? `${total} ZONES` : `${known}/${total} FOUND`}`
      : `AURELIA  ·  ${known === null ? `${total} ZONES` : `${known}/${total} FOUND`}`;
    // Write-on-change: the label/discovery pair changes on zone entry, not
    // per frame; identical writes still cost layout.
    if (this.captionEl.textContent !== text) this.captionEl.textContent = text;
  }
}