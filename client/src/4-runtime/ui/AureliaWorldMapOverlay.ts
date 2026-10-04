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
  type AureliaBakedMap,
  type AureliaMapView,
} from '../runtime/coordinators/AureliaMapProjection';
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
import type { MinimapFigure } from './AureliaMinimapHUD';

const PANEL_SIZE = 720;

const STYLE = {
  overlay: [
    'position:fixed',
    'inset:0',
    // Above the character gate (13000)? No — BELOW it, deliberately. The gate is
    // a modal the player must answer before the world exists, and a map opened
    // over it would show a world the player has not entered yet. 8500 puts the
    // map above gameplay HUD (7900) and below any modal gate.
    'z-index:8500',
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
  /** Compass frame: `atan2(dx, -dz)`. Read from the entity, not recomputed. */
  getLocalPlayer?: () => { x: number; z: number; bearing: number } | null;
  getCurrentZoneLabel?: () => string | null;
}

export class AureliaWorldMapOverlay {
  private root: HTMLDivElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private baked: AureliaBakedMap | null = null;
  private open = false;
  private disposed = false;
  /** Panning, in world metres from the world origin. */
  private centerX = 0;
  private centerZ = 0;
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
    this.root?.remove();
    this.root = null;
    this.canvas = null;
    this.ctx = null;
    this.baked = null;
  }

  private mount(): void {
    const root = document.createElement('div');
    root.id = 'aurelia-worldmap-overlay';
    root.style.cssText = STYLE.overlay;
    // Clicking the backdrop closes, clicking the panel does not. Without the
    // stopPropagation a player who clicks the map to inspect a district closes
    // the map, which is the opposite of what they meant.
    root.addEventListener('click', () => this.toggle());
    root.addEventListener('wheel', (event) => this.handleWheel(event), { passive: false });

    const panel = document.createElement('div');
    panel.style.cssText = STYLE.panel;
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
    canvas.width = PANEL_SIZE * dpr;
    canvas.height = PANEL_SIZE * dpr;
    canvas.style.cssText = `display:block;width:${PANEL_SIZE}px;height:${PANEL_SIZE}px;cursor:grab;`;
    const ctx = canvas.getContext('2d');
    if (ctx) ctx.scale(dpr, dpr);
    this.attachDrag(canvas);

    const legend = document.createElement('div');
    legend.style.cssText = STYLE.legend;
    legend.innerHTML = [
      '<span style="color:#7fd4a0">● PLAYER</span>',
      '<span style="color:#8fb5c8">▲ DISCOVERED</span>',
      '<span style="color:rgba(245,235,205,0.45)">○ UNFOUND</span>',
      '<span style="color:#e2603f">◆ BOT</span>',
    ].join('');

    const hint = document.createElement('div');
    hint.style.cssText = STYLE.hint;
    hint.textContent = 'DRAG PAN · WHEEL ZOOM · M / ESC CLOSE';

    panel.appendChild(title);
    panel.appendChild(canvas);
    panel.appendChild(legend);
    panel.appendChild(hint);
    root.appendChild(panel);
    document.body.appendChild(root);

    this.root = root;
    this.canvas = canvas;
    this.ctx = ctx;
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

  private currentView(): AureliaMapView {
    const base = createWorldMapView(PANEL_SIZE, this.centerX, this.centerZ);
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

  private render(): void {
    const ctx = this.ctx;
    if (!ctx || !this.baked || !this.root) return;
    const view = this.currentView();

    ctx.clearRect(0, 0, PANEL_SIZE, PANEL_SIZE);
    drawBakedTerrain(ctx, view, this.baked, AURELIA_MAP_HALF);
    drawAureliaRoads(ctx, view, 1.6, 'rgba(156,138,99,0.9)');
    drawMapVignette(ctx, view, 0.24);

    const discovered = this.ports.getDiscoveredZoneIds?.() ?? null;
    const discoveredSet = discovered ? new Set(discovered) : null;

    this.markerScratch.length = 0;
    for (const zone of listMapZones()) {
      // A zone the player has not found is drawn as a faint ring and NOT named.
      // Naming it would hand over the map's own content before the player has
      // earned it, which removes the reason to walk east at all.
      const isKnown = discoveredSet === null ? false : discoveredSet.has(zone.id);
      if (discoveredSet !== null && !isKnown) {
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
    for (const marker of this.markerScratch) drawMapMarker(ctx, view, marker, 13);

    for (const figure of this.ports.getRemoteFigures?.() ?? []) {
      drawMapMarker(ctx, view, {
        id: figure.id,
        x: figure.x,
        z: figure.z,
        shape: figure.isBot ? 'diamond' : 'dot',
        tone: figure.isBot ? 'danger' : 'ally',
        visible: true,
      }, 11);
    }

    const player = this.ports.getLocalPlayer?.() ?? null;
    if (player) drawPlayerMarker(ctx, view, player.x, player.z, player.bearing, 15);

    // The worldmap is the one place labels reliably fit, so the collision pass
    // runs with a real scale ceiling rather than being switched off.
    drawMapLabels(
      ctx,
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

    this.updateCounter(discoveredSet);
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