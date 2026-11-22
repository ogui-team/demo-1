/**
 * AureliaWorldMapOverlay — the fullscreen map, on the M key.
 *
 * WHY A SEPARATE OVERLAY AND NOT A BIGGER MINIMAP
 * ----------------------------------------------
 * They answer different questions. The minimap answers "what is around me right
 * now" at a glance, without a keypress and without interrupting play. The
 * worldmap answers "where am I in this 1024 m world, what have I found, and where
 * did I not go" — a planning question, asked rarely, worth pausing for.
 *
 * Sizing the minimap up to answer the second question would make the first one
 * worse: a large map on screen all the time is a map the player stops reading.
 *
 * THE M KEY
 * ---------
 * Bound through `InputRouter`, not through a raw `document.addEventListener`. The
 * router knows which context is active — play, editor, menu, typing — and a
 * listener that fires the map open while the player is naming their character
 * would be a bug that only shows up during character creation.
 *
 * `p` (the editor toggle) is the existing precedent for a global key that
 * survives context changes, and it captures at the same phase. The map is
 * deliberately NOT global: there is no reason to open a world map from inside
 * the editor viewport.
 */

import {
  AURELIA_MAP_HALF,
  bakeAureliaTerrainMap,
  createWorldMapView,
  listMapZones,
  pixelToWorld,
  worldToPixel,
  zonePixelRadius,
  type AureliaBakedMap,
  type MapProjectionView,
} from '../runtime/coordinators/AureliaMapProjection';
import {
  drawAureliaRoads,
  drawBakedTerrain,
  drawMapConnection,
  drawMapGate,
  drawMapLabels,
  drawMapMarker,
  drawMapRegion,
  drawMapVignette,
  drawPlayerMarker,
  isWithinView,
  type MapMarker,
} from '../runtime/coordinators/AureliaMapRenderer';
import { FRONTIER_WAYPOINTS, getDiscoveredWaypointDefs, type AureliaBiome } from '@shared/contracts';
import {
  WORLD_CONNECTIONS,
  getRegion,
  isConnectionWalked,
  isGateUnlocked,
  isRegionDiscovered,
  type WorldMapState,
} from '@shared/contracts';
import { OGUI } from '@engine/2-systems/render/ui/OGUITheme';
import type { MinimapFigure } from './AureliaMinimapHUD';

const PANEL_SIZE = 720;

/** Guard band between the panel edge and the viewport, as a fraction. */
const VIEWPORT_MARGIN = 0.94;
/** Vertical chrome (title bar + legend/hint row) deducted from the height budget. */
const CHROME_HEIGHT = 76;
/** Smallest map we will render, so it never collapses into an unreadable stamp. */
const MIN_SIZE = 260;

/** Fill RGB for each biome, used for region polygons. Alpha applied at draw time. */
const REGION_RGB: Record<AureliaBiome, [number, number, number]> = {
  lowland: [78, 107, 65],
  deepwood: [47, 70, 48],
  shore: [138, 127, 94],
  marsh: [90, 110, 100],
  citadel: [154, 144, 128],
  road: [156, 138, 99],
  mountain: [140, 130, 120],
  downs: [130, 140, 110],
  coast: [100, 120, 130],
};

/**
 * The map edge for a viewport: the 720 design size, capped to 94% of the
 * viewport width and (94% of height minus the title/legend chrome), never
 * below MIN_SIZE.
 *
 * EXPORTED and PURE so the fog-layering suite derives its scale from the
 * same function the overlay used. The suite used to re-derive the scale from
 * the 720 constant alone, which was correct exactly as long as the map was
 * not responsive — and the moment it became viewport-derived the test
 * disagreed with the code by the size ratio and failed on a radius. One
 * function, two readers, no drift.
 */
export function computeMapEdgeSize(viewportWidth: number, viewportHeight: number): number {
  const byWidth = Math.floor(viewportWidth * VIEWPORT_MARGIN);
  const byHeight = Math.floor(viewportHeight * VIEWPORT_MARGIN) - CHROME_HEIGHT;
  return Math.max(MIN_SIZE, Math.min(PANEL_SIZE, byWidth, byHeight));
}

const STYLE = {
  overlay: [
    'position:fixed',
    'inset:0',
    // Above the character gate (13000)? No — BELOW it, deliberately. The gate is
    // a modal the player must answer before the world exists, and a map opened
    // over it would show a world the player has not entered yet.
    // OGUI.zDialog - 1000 puts the map above gameplay HUD (7900) and below any modal gate.
    'z-index:' + String(OGUI.zDialog - 1000),
    'display:none',
    'align-items:center',
    'justify-content:center',
    'background:rgba(6,8,10,0.82)',
    'font-family:Georgia,serif',
    'color:#efe4c8',
  ].join(';'),
  panel: [
    'position:relative',
    'width:' + PANEL_SIZE + 'px',
    'max-width:94vw',
    'border:1px solid rgba(242,208,107,0.4)',
    'border-radius:8px',
    'box-shadow:0 30px 90px rgba(0,0,0,0.7)',
    'overflow:hidden',
  ].join(';'),
  title: [
    'padding:12px 18px',
    'font-size:13px',
    'letter-spacing:4px',
    'color:#f2d06b',
    'border-bottom:1px solid rgba(242,208,107,0.25)',
    'background:rgba(14,13,11,0.95)',
    'display:flex',
    'justify-content:space-between',
    'align-items:center',
  ].join(';'),
  legend: [
    'position:absolute',
    'left:12px',
    'bottom:12px',
    'display:flex',
    'gap:12px',
    'flex-wrap:wrap',
    'padding:7px 11px',
    'font-size:10px',
    'letter-spacing:1px',
    'color:rgba(245,235,205,0.86)',
    'background:rgba(10,8,6,0.82)',
    'border:1px solid rgba(242,208,107,0.22)',
    'border-radius:5px',
  ].join(';'),
  hint: [
    'position:absolute',
    'right:12px',
    'bottom:12px',
    'font-size:10px',
    'letter-spacing:1px',
    'color:rgba(245,235,205,0.6)',
    'background:rgba(10,8,6,0.82)',
    'padding:6px 10px',
    'border-radius:5px',
  ].join(';'),
} as const;

export interface AureliaWorldMapPorts {
  getRemoteFigures?: () => MinimapFigure[] | null;
  getDiscoveredZoneIds?: () => string[] | null;
  getDiscoveredWaypointIds?: () => string[] | null;
  /**
   * The player's world map progress, from the server handshake.
   *
   * A GETTER, like the other ports: the handshake can arrive after the overlay
   * is constructed, and a plain value would freeze at "nothing discovered".
   * When absent (singleplayer, or a server predating the field) the authored
   * connections draw in their undiscovered style rather than disappearing.
   */
  getWorldMapState?: () => WorldMapState | null;
  /**
   * The local player's id, which keys the world map progress.
   *
   * Separate from `getLocalPlayer` because that port answers a POSITION and a
   * bearing; the ledger is keyed by id, and guessing one from the other would
   * silently read another player's row (or none).
   */
  getLocalPlayerId?: () => string | null;
  /** Compass frame: `atan2(dx, -dz)`. Read from the entity, not recomputed. */
  getLocalPlayer?: () => { x: number; z: number; bearing: number } | null;
  getCurrentZoneLabel?: () => string | null;
}

export class AureliaWorldMapOverlay {
  private root: HTMLDivElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private fogCanvas: HTMLCanvasElement | null = null;
  private fogCtx: CanvasRenderingContext2D | null = null;
  /**
   * The layer ABOVE the fog: markers, labels and the player arrow.
   *
   * Only the context is kept — not the element. The canvas node itself is
   * referenced by the stack it was appended to and lives as long as the panel,
   * so a second field holding the same node is a write with no reader.
   */
  private markerCtx: CanvasRenderingContext2D | null = null;
  private baked: AureliaBakedMap | null = null;
  private open = false;
  private disposed = false;
  /** Panning, in world metres from the world origin. */
  private centerX = 0;
  private centerZ = 0;
  /**
   * The map's rendered edge in CSS px, recomputed from the viewport each time it
   * opens (and on resize while open). The panel and all three canvases are sized
   * to this — NOT the 720 design constant. The panel used to carry
   * `max-width:94vw` while the canvases stayed 720px, so on any window narrower
   * than ~766 the map overflowed the panel and `overflow:hidden` cut the right
   * side off ("cut off at the halfway mark, becoming invisible").
   */
  private size = PANEL_SIZE;
  /** Wheel zoom, as a scale multiplier applied to the base full-world view. */
  private zoom = 1;
  private dragging = false;
  private dragOriginX = 0;
  private dragOriginY = 0;
  private dragCenterX = 0;
  private dragCenterZ = 0;

  private readonly markerScratch: MapMarker[] = [];

  constructor(private readonly ports: AureliaWorldMapPorts = {}) {}

  isOpen(): boolean {
    return this.open;
  }

  /**
   * Toggle from the input router. Returns whether the map is now open, so the
   * caller can suppress the key event.
   */
  toggle(): boolean {
    if (this.disposed) return false;
    if (typeof document === 'undefined') return false;
    if (!this.root) this.mount();
    this.open = !this.open;
    if (this.root) this.root.style.display = this.open ? 'flex' : 'none';
    if (this.open) {
      // Re-centre on the player every time it opens. A map that remembers where
      // you last panned is a map that can open on empty ocean; the player asked
      // "where am I", and the answer is always the player.
      const player = this.ports.getLocalPlayer?.() ?? null;
      if (player) {
        this.centerX = player.x;
        this.centerZ = player.z;
      } else {
        this.centerX = 0;
        this.centerZ = 0;
      }
      this.zoom = 1;
      // Re-fit to the current viewport on every open: the window may have been
      // resized since the map last mounted, and a stale size reintroduces the clip.
      this.size = this.computeMapSize();
      this.syncElementSizes();
      this.render();
    }
    return this.open;
  }

  /** Redraw while open. Called from the frontier frame loop. */
  update(): void {
    if (!this.open) return;
    this.render();
  }

  dispose(): void {
    this.disposed = true;
    this.open = false;
    if (typeof window !== 'undefined') window.removeEventListener('resize', this.resizeHandler);
    this.root?.remove();
    this.root = null;
    this.canvas = null;
    this.ctx = null;
    this.fogCanvas = null;
    this.fogCtx = null;
    this.markerCtx = null;
    this.baked = null;
  }

  /**
   * The map edge for the current viewport: the 720 design size, capped to 94% of
   * the viewport width and (94% of height minus the title/legend chrome), never
   * below MIN_SIZE.
   *
   * Delegates to the exported pure form so the fog-layering suite can derive
   * ITS scale from the same function rather than re-deriving it from the 720
   * constant and silently disagreeing the moment the map became responsive.
   */
  private computeMapSize(): number {
    if (typeof window === 'undefined') return PANEL_SIZE;
    return computeMapEdgeSize(window.innerWidth, window.innerHeight);
  }

  /**
   * While open, a viewport resize must resize the canvases too, otherwise the map
   * keeps the size it mounted at and the right-side clip returns. Recompute,
   * reapply, redraw.
   */
  private readonly resizeHandler = (): void => {
    if (!this.open || this.disposed) return;
    const next = this.computeMapSize();
    if (next === this.size) return;
    this.size = next;
    this.syncElementSizes();
    this.render();
  };

  /**
   * Push `this.size` onto the panel, the stack and all three canvas layers (both
   * the backing store and the CSS box) and their context transforms. The canvases
   * and the view/draw math must always agree on ONE size, or the fog holes, the
   * markers and the wheel-zoom anchor drift off the terrain again.
   */
  private syncElementSizes(): void {
    const dpr = Math.min(2, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
    const size = this.size;
    const panel = this.root?.firstElementChild as HTMLElement | null;
    if (panel) panel.style.width = `${size}px`;
    const stack = this.canvas?.parentElement as HTMLElement | null;
    if (stack) {
      stack.style.width = `${size}px`;
      stack.style.height = `${size}px`;
    }
    const layers: Array<[HTMLCanvasElement | null, CanvasRenderingContext2D | null]> = [
      [this.canvas, this.ctx],
      [this.fogCanvas, this.fogCtx],
      // The marker canvas node lives in the stack; only its context is retained.
      [(this.markerCtx?.canvas as HTMLCanvasElement | undefined) ?? null, this.markerCtx],
    ];
    for (const [canvas, ctx] of layers) {
      if (!canvas) continue;
      canvas.width = size * dpr;
      canvas.height = size * dpr;
      canvas.style.width = `${size}px`;
      canvas.style.height = `${size}px`;
      if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  private mount(): void {
    this.size = this.computeMapSize();
    const root = document.createElement('div');
    root.id = 'aurelia-worldmap-overlay';
    root.style.cssText = STYLE.overlay;
    // Clicking the backdrop closes, clicking the panel does not. Without the
    // stopPropagation a player who clicks the map to inspect a district closes
    // the map, which is the opposite of what they meant.
    root.addEventListener('click', () => this.toggle());
    root.addEventListener('wheel', (event) => this.handleWheel(event), { passive: false });
    // While open, a viewport resize must resize the canvases too, or the map
    // reverts to the stale size it mounted at and the right-side clip returns.
    window.addEventListener('resize', this.resizeHandler);

    const panel = document.createElement('div');
    panel.style.cssText = STYLE.panel;
    panel.style.width = `${this.size}px`;
    panel.addEventListener('click', (event) => event.stopPropagation());

    const title = document.createElement('div');
    title.style.cssText = STYLE.title;
    const heading = document.createElement('span');
    heading.textContent = 'AURELIA FRONTIER';
    const counter = document.createElement('span');
    counter.id = 'aurelia-worldmap-counter';
    counter.style.cssText = 'font-size:11px;letter-spacing:1.5px;color:rgba(245,235,205,0.72);';
    title.appendChild(heading);
    title.appendChild(counter);

    const canvas = document.createElement('canvas');
    const dpr = Math.min(2, typeof devicePixelRatio === 'number' ? devicePixelRatio : 1);
    canvas.width = this.size * dpr;
    canvas.height = this.size * dpr;
    canvas.style.cssText = `display:block;width:${this.size}px;height:${this.size}px;cursor:grab;`;
    const ctx = canvas.getContext('2d');
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.attachDrag(canvas);

    // ONE STACKING BOX FOR ALL THREE PAINT LAYERS.
    //
    // The map is not one canvas, it is three, in a fixed order:
    //
    //   1. terrain    — baked land, roads, vignette      (static, in flow)
    //   2. fog        — the dark overlay + its holes     (absolute, 0,0)
    //   3. markers    — zones, waypoints, players, player arrow, labels (absolute, 0,0)
    //
    // Both overlays are positioned against THIS box, never against the panel.
    // They used to be positioned against the panel, which is one title bar
    // taller than the terrain: every fog hole was cut ~40 px above the
    // district it was meant to reveal, the player arrow never landed inside its
    // own reveal, the title itself sat under the fog, and the bottom sliver of
    // the map had no fog at all.
    //
    // And the markers used to be drawn on the TERRAIN canvas, which put them
    // UNDER the fog: at 0.95 alpha that left a near-black rectangle with a
    // handful of 10 px holes in it. The map read as "not visible", which is
    // exactly what it was. The fog hides the LAND; the answer to "where am I"
    // must never be under the thing that hides the world.
    const stack = document.createElement('div');
    stack.style.cssText = `position:relative;width:${this.size}px;height:${this.size}px;line-height:0;`;
    stack.appendChild(canvas);

    // Fog of war canvas — same size, over the terrain and UNDER the markers.
    const fogCanvas = document.createElement('canvas');
    fogCanvas.width = this.size * dpr;
    fogCanvas.height = this.size * dpr;
    fogCanvas.style.cssText = `position:absolute;top:0;left:0;display:block;width:${this.size}px;height:${this.size}px;pointer-events:none;`;
    const fogCtx = fogCanvas.getContext('2d');
    if (fogCtx) fogCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    stack.appendChild(fogCanvas);

    // Marker canvas — the one layer that must survive the fog.
    const markerCanvas = document.createElement('canvas');
    markerCanvas.width = this.size * dpr;
    markerCanvas.height = this.size * dpr;
    markerCanvas.style.cssText = `position:absolute;top:0;left:0;display:block;width:${this.size}px;height:${this.size}px;pointer-events:none;`;
    const markerCtx = markerCanvas.getContext('2d');
    if (markerCtx) markerCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    stack.appendChild(markerCanvas);

    const legend = document.createElement('div');
    legend.style.cssText = STYLE.legend;
    legend.innerHTML = [
      '<span style="color:#7fd4a0">● PLAYER</span>',
      '<span style="color:#8fb5c8">▲ DISCOVERED</span>',
      '<span style="color:rgba(245,235,205,0.45)">○ UNFOUND</span>',
      '<span style="color:#e2603f">◆ BOT</span>',
      '<span style="color:#06b6d4">■ WAYPOINT</span>',
    ].join('');

    const hint = document.createElement('div');
    hint.style.cssText = STYLE.hint;
    hint.textContent = 'DRAG PAN · WHEEL ZOOM · M / ESC CLOSE';

    panel.appendChild(title);
    // The stack, not the individual canvases: the title must never share a
    // containing block with a layer that has to line up with the terrain.
    panel.appendChild(stack);
    panel.appendChild(legend);
    panel.appendChild(hint);
    root.appendChild(panel);
    document.body.appendChild(root);

    this.root = root;
    this.canvas = canvas;
    this.ctx = ctx;
    this.fogCanvas = fogCanvas;
    this.fogCtx = fogCtx;
    // The marker CANVAS goes into the stack like any other node; only its
    // context outlives `mount`, and it is `render` that needs it.
    this.markerCtx = markerCtx;
    this.baked = bakeAureliaTerrainMap((size) => {
      const offscreen = document.createElement('canvas');
      offscreen.width = size;
      offscreen.height = size;
      return offscreen;
    });
  }

  private attachDrag(canvas: HTMLCanvasElement): void {
    canvas.addEventListener('pointerdown', (event) => {
      this.dragging = true;
      this.dragOriginX = event.clientX;
      this.dragOriginY = event.clientY;
      this.dragCenterX = this.centerX;
      this.dragCenterZ = this.centerZ;
      canvas.setPointerCapture(event.pointerId);
      canvas.style.cursor = 'grabbing';
    });
    canvas.addEventListener('pointermove', (event) => {
      if (!this.dragging) return;
      const view = this.currentView();
      // Dragging right moves the MAP right, which means the view centre moves
      // LEFT in world space. Getting this sign backwards produces a map that
      // scrolls the opposite way to the cursor — technically functional and
      // immediately reads as broken.
      this.centerX = this.dragCenterX - (event.clientX - this.dragOriginX) * view.scale;
      this.centerZ = this.dragCenterZ - (event.clientY - this.dragOriginY) * view.scale;
      this.render();
    });
    const end = (event: PointerEvent) => {
      if (!this.dragging) return;
      this.dragging = false;
      canvas.style.cursor = 'grab';
      if (canvas.hasPointerCapture?.(event.pointerId)) {
        canvas.releasePointerCapture(event.pointerId);
      }
    };
    canvas.addEventListener('pointerup', end);
    canvas.addEventListener('pointercancel', end);
  }

  private handleWheel(event: WheelEvent): void {
    event.preventDefault();
    // Zoom toward the cursor, which is what every map does and what makes
    // zooming feel anchored instead of drifting away from what you aimed at.
    const view = this.currentView();
    const before = pixelToWorld(view, event.offsetX, event.offsetY);
    this.zoom = Math.max(1, Math.min(6, this.zoom * (event.deltaY < 0 ? 1.18 : 0.85)));
    const after = this.currentView();
    const afterPixel = worldToPixel(after, before.x, before.z);
    this.centerX += (event.offsetX - afterPixel.x) * after.scale;
    this.centerZ += (event.offsetY - afterPixel.y) * after.scale;
    this.render();
  }

  private currentView(): MapProjectionView {
    const base = createWorldMapView(this.size, this.centerX, this.centerZ);
    if (this.zoom === 1) return base;
    // Zoom by shrinking the scale while keeping the centre fixed, then let the
    // terrain blit and marker projection follow. Rebuilding the view rather than
    // scaling the canvas keeps every marker the same SIZE at every zoom, which
    // is the readable behaviour: zooming in should reveal detail, not fatten
    // the pins.
    const scale = base.scale / this.zoom;
    return {
      width: base.width,
      height: base.height,
      originX: this.centerX - (base.width / 2) * scale,
      originZ: this.centerZ - (base.height / 2) * scale,
      scale,
      centerX: this.centerX,
      centerZ: this.centerZ,
    };
  }

  /**
   * Three passes, three canvases, one fixed order — see the stacking box in
   * `mount()`. The order is the whole point: terrain UNDER fog UNDER markers.
   */
  private render(): void {
    const ctx = this.ctx;
    const fogCtx = this.fogCtx;
    const markerCtx = this.markerCtx;
    if (!ctx || !fogCtx || !markerCtx || !this.baked || !this.root) return;
    const view = this.currentView();

    // Clear all three canvases
    ctx.clearRect(0, 0, this.size, this.size);
    fogCtx.clearRect(0, 0, this.size, this.size);
    markerCtx.clearRect(0, 0, this.size, this.size);

    // Get discovered zones and waypoints. Read once, used by all three passes,
    // so a port that answers differently between two reads in the same frame
    // cannot put the fog's holes and the markers' shapes out of agreement.
    const discoveredZones = this.ports.getDiscoveredZoneIds?.() ?? null;
    const discoveredZoneSet = discoveredZones ? new Set(discoveredZones) : null;
    const discoveredWaypoints = this.ports.getDiscoveredWaypointIds?.() ?? null;
    const discoveredWaypointSet = discoveredWaypoints ? new Set(discoveredWaypoints) : null;

    // ── Region polygons: filled zone discs, under fog ──────────────────────
    for (const zone of listMapZones()) {
      const isKnown = discoveredZoneSet === null ? true : discoveredZoneSet.has(zone.id);
      const [r, g, b] = REGION_RGB[zone.biome];
      const alpha = isKnown ? 0.15 : 0.05;
      drawMapRegion(ctx, view, zone.x, zone.z, zone.radius, `rgba(${r},${g},${b},${alpha})`);
    }

    // ── Pass 1: the land ───────────────────────────────────────────────────
    drawBakedTerrain(ctx, view, this.baked, AURELIA_MAP_HALF);
    drawAureliaRoads(ctx, view, 1.6, 'rgba(156,138,99,0.9)');
    drawMapVignette(ctx, view, 0.24);

    // ── Pass 2: the fog, with holes for what has been found ────────────────
    // Fill entire view with dark fog
    fogCtx.fillStyle = 'rgba(8, 10, 12, 0.95)';
    fogCtx.fillRect(0, 0, this.size, this.size);

    if (discoveredZoneSet !== null) {
      fogCtx.globalCompositeOperation = 'destination-out';
      for (const zone of listMapZones()) {
        if (!discoveredZoneSet.has(zone.id)) continue;
        const pixel = worldToPixel(view, zone.x, zone.z);
        const radius = Math.max(8, zonePixelRadius(view, zone) * 1.15); // Slightly larger than zone marker
        fogCtx.beginPath();
        fogCtx.arc(pixel.x, pixel.y, radius, 0, Math.PI * 2);
        fogCtx.fill();
      }

      // Cut holes for discovered waypoints
      if (discoveredWaypointSet !== null) {
        for (const wp of FRONTIER_WAYPOINTS) {
          if (!discoveredWaypointSet.has(wp.id)) continue;
          const pixel = worldToPixel(view, wp.x, wp.z);
          const radius = Math.max(10, wp.radius / view.scale * 2.5); // Waypoint reveals larger area
          fogCtx.beginPath();
          fogCtx.arc(pixel.x, pixel.y, radius, 0, Math.PI * 2);
          fogCtx.fill();
        }
      }
      fogCtx.globalCompositeOperation = 'source-over';
    } else {
      // No discovery data — reveal everything (editor/debug)
      fogCtx.globalCompositeOperation = 'destination-out';
      fogCtx.beginPath();
      fogCtx.arc(this.size / 2, this.size / 2, this.size, 0, Math.PI * 2);
      fogCtx.fill();
      fogCtx.globalCompositeOperation = 'source-over';
    }

    // ── Connection lines: the AUTHORED world connections ───────────────────
    //
    // This used to draw a line between every pair of zones within 500 m, which
    // is a connection web the world does not have: it invented links the server
    // will never validate and drew none of the ones it will. `WORLD_CONNECTIONS`
    // is the one owner of "which regions are linked", and the server credits
    // walks against that same table — so the map and the authority now agree.
    //
    // Style encodes progress, cheapest-read first:
    //   walked       → solid, bright (the player has been this way)
    //   known, unwalked → solid, dim
    //   undiscovered → hidden
    // With no progress data at all (editor / debug, or a server that predates
    // the field) the whole authored web draws in the "known" style, which is
    // what the map showed before progress existed.
    const worldMapState = this.ports.getWorldMapState?.() ?? null;
    const activePlayerId = this.ports.getLocalPlayerId?.() ?? null;
    for (const conn of WORLD_CONNECTIONS) {
      const fromRegion = getRegion(conn.from);
      const toRegion = getRegion(conn.to);
      if (!fromRegion || !toRegion) continue;

      const walked = worldMapState !== null && activePlayerId !== null
        && isConnectionWalked(worldMapState, activePlayerId, conn.id);
      const known = worldMapState === null || activePlayerId === null
        || (isRegionDiscovered(worldMapState, activePlayerId, conn.from)
          && isRegionDiscovered(worldMapState, activePlayerId, conn.to));
      if (!walked && !known) continue;

      drawMapConnection(
        markerCtx,
        view,
        fromRegion.x,
        fromRegion.z,
        toRegion.x,
        toRegion.z,
        walked ? 'rgba(6,182,212,0.7)' : 'rgba(156,138,99,0.28)',
        walked ? 2 : 1,
      );

      // A locked connection gets a gate icon at the midpoint, open once the
      // player has unlocked it. This is the only place the authored `locked`
      // flag becomes visible — before, the map drew gates for waypoints only.
      if (conn.locked && known) {
        const unlocked = worldMapState !== null && activePlayerId !== null
          && isGateUnlocked(worldMapState, activePlayerId, conn.id);
        drawMapGate(
          markerCtx,
          view,
          (fromRegion.x + toRegion.x) / 2,
          (fromRegion.z + toRegion.z) / 2,
          9,
          unlocked ? '#06b6d4' : 'rgba(148,163,184,0.9)',
        );
      }
    }

    // Flight paths between discovered waypoints
    const flightWaypoints = FRONTIER_WAYPOINTS.filter(
      (wp) => discoveredWaypointSet === null || discoveredWaypointSet.has(wp.id)
    );
    for (let i = 0; i < flightWaypoints.length; i += 1) {
      for (let j = i + 1; j < flightWaypoints.length; j += 1) {
        drawMapConnection(
          markerCtx,
          view,
          flightWaypoints[i].x,
          flightWaypoints[i].z,
          flightWaypoints[j].x,
          flightWaypoints[j].z,
          'rgba(6,182,212,0.25)',
          1,
        );
      }
    }

    // ── Pass 3: the markers, ABOVE the fog ─────────────────────────────────
    // Draw zone markers
    this.markerScratch.length = 0;
    for (const zone of listMapZones()) {
      const isKnown = discoveredZoneSet === null ? false : discoveredZoneSet.has(zone.id);
      if (discoveredZoneSet !== null && !isKnown) {
        this.markerScratch.push({
          id: zone.id,
          x: zone.x,
          z: zone.z,
          shape: 'ring',
          tone: 'muted',
          visible: true,
          radiusMeters: zone.radius,
        });
        continue;
      }
      this.markerScratch.push({
        id: zone.id,
        x: zone.x,
        z: zone.z,
        shape: 'triangle',
        tone: 'objective',
        visible: true,
        label: zone.label,
        radiusMeters: zone.radius,
      });
    }

    // ── Zone audio indicators: subtle dot on each discovered zone ────────────
    for (const zone of listMapZones()) {
      const isKnown = discoveredZoneSet === null ? false : discoveredZoneSet.has(zone.id);
      if (!isKnown) continue;
      const pixel = worldToPixel(view, zone.x, zone.z);
      const [r, g, b] = REGION_RGB[zone.biome];
      markerCtx.save();
      markerCtx.fillStyle = `rgba(${r},${g},${b},0.75)`;
      markerCtx.beginPath();
      markerCtx.arc(pixel.x, pixel.y, 3, 0, Math.PI * 2);
      markerCtx.fill();
      markerCtx.restore();
    }

    // Draw waypoint markers as gate icons (ring + dot), distinct from zone triangles
    for (const wp of FRONTIER_WAYPOINTS) {
      const isDiscovered = discoveredWaypointSet === null ? false : discoveredWaypointSet.has(wp.id);
      drawMapGate(markerCtx, view, wp.x, wp.z, 13, isDiscovered ? '#06b6d4' : 'rgba(6,182,212,0.35)');
      if (isDiscovered) {
        this.markerScratch.push({
          id: wp.id,
          x: wp.x,
          z: wp.z,
          shape: 'square',
          tone: 'objective',
          visible: true,
          label: wp.name,
          radiusMeters: wp.radius,
        });
      }
    }

    // Draw all markers
    for (const marker of this.markerScratch) drawMapMarker(markerCtx, view, marker, 13);

    // Draw remote players/bots
    for (const figure of this.ports.getRemoteFigures?.() ?? []) {
      drawMapMarker(markerCtx, view, {
        id: figure.id,
        x: figure.x,
        z: figure.z,
        shape: figure.isBot ? 'diamond' : 'dot',
        tone: figure.isBot ? 'danger' : 'ally',
        visible: true,
      }, 11);
    }

    // Draw player marker
    const player = this.ports.getLocalPlayer?.() ?? null;
    if (player) drawPlayerMarker(markerCtx, view, player.x, player.z, player.bearing, 15);

    // Draw labels
    drawMapLabels(
      markerCtx,
      view,
      this.markerScratch
        .filter((marker) => marker.label !== undefined && isWithinView(view, marker.x, marker.z))
        .map((marker) => ({
          id: marker.id,
          label: marker.label!,
          x: marker.x,
          z: marker.z,
          tone: marker.tone,
        })),
      { fontSize: 11, minZoomScale: Number.POSITIVE_INFINITY },
    );

    this.updateCounter(discoveredZoneSet);
  }

  private updateCounter(discovered: Set<string> | null): void {
    const counter = this.root?.querySelector('#aurelia-worldmap-counter');
    if (!counter) return;
    const total = listMapZones().length;
    const zoneLabel = this.ports.getCurrentZoneLabel?.() ?? null;
    const found = discovered === null ? '—' : `${discovered.size}/${total}`;
    counter.textContent = zoneLabel ? `${zoneLabel.toUpperCase()}  ·  ZONES FOUND ${found}` : `ZONES FOUND ${found}`;
  }
}