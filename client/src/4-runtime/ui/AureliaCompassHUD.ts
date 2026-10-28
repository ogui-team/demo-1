import * as THREE from 'three';
import { gameBus } from '@engine/1-kernel/core/public-api';
import * as Engine from '@engine/4-runtime/runtime/foundation/EngineRuntimeApi';
import { AURELIA_ANCHORS, type AureliaAnchor } from '../runtime/coordinators/AureliaFrontierTerrain';
// No OGUI import: this HUD is Frontier-themed (Georgia on warm cream with a
// gold rule), matching FrontierJobHUD and AureliaVendorHUD. It deliberately
// does not use the neutral engine palette.

interface CompassPoi {
  id: string;
  label: string;
  x: number;
  z: number;
  kind: 'settlement' | 'citadel' | 'outpost' | 'fort';
}

function toCompassPoi(anchor: AureliaAnchor): CompassPoi {
  return {
    id: anchor.id,
    label: anchor.label,
    x: anchor.x,
    z: anchor.z,
    kind: anchor.kind === 'fort' ? 'fort' : anchor.kind,
  };
}

/**
 * Compass POIs are derived from the shared terrain anchors, so the compass can
 * never point at a stale coordinate after the world moves. Square-level
 * duplicates of a town's gate are collapsed to a single marker.
 */
const ALL_POIS: CompassPoi[] = AURELIA_ANCHORS
  .filter((anchor) => !anchor.id.endsWith('-square'))
  .map(toCompassPoi);

const PRIMARY_POIS: CompassPoi[] = ALL_POIS.filter(
  (poi) => poi.kind === 'citadel' || poi.id === 'willowmere-gate',
);

const ENEMY_OUTPOSTS: CompassPoi[] = ALL_POIS.filter(
  (poi) => poi.kind === 'outpost' || poi.kind === 'fort',
);

const TOWN_POIS: CompassPoi[] = ALL_POIS.filter(
  (poi) => poi.kind === 'settlement' && poi.id !== 'willowmere-gate',
);

/** Outposts are only worth showing when the player is reasonably close. */
const OUTPOST_REVEAL_DISTANCE = 320;

/**
 * The eight compass points, as bearings in degrees.
 *
 * Two defects lived in this list. `NE` and `NW` both carried 135, so the
 * north-east and north-west labels were drawn on the same bearing — half the
 * compass was duplicated and a quarter of it was missing. And the list ran to
 * nine entries with `NW` at both ends, so a player walking a full circle saw
 * north-west pass the centre twice.
 *
 * `atan2(x, -z)` puts north at 0 and runs clockwise, so the bearings below are
 * in that frame: E is +90, S is ±180, W is −90.
 */
const CARDINALS = [
  { label: 'N',  bearing: 0 },
  { label: 'NE', bearing: 45 },
  { label: 'E',  bearing: 90 },
  { label: 'SE', bearing: 135 },
  { label: 'S',  bearing: 180 },
  { label: 'SW', bearing: -135 },
  { label: 'W',  bearing: -90 },
  { label: 'NW', bearing: -45 },
] as const;

function normalizeAngle(radians: number): number {
  let angle = radians;
  while (angle > Math.PI) angle -= Math.PI * 2;
  while (angle < -Math.PI) angle += Math.PI * 2;
  return angle;
}

/** Disposal-safe, mode-scoped navigation compass for Aurelia Frontier. */
export class AureliaCompassHUD {
  private root: HTMLDivElement | null = null;
  private strip: HTMLDivElement | null = null;
  private active = false;
  private readonly disposers: Array<() => void> = [];
  private readonly forward = new THREE.Vector3();

  constructor() {
    this.disposers.push(gameBus.on('gameModeStarted', ({ modeName }) => {
      this.setActive(modeName === 'aurelia_frontier');
    }));
    this.disposers.push(gameBus.on('gameModeEnded', ({ modeName }) => {
      if (modeName === 'aurelia_frontier') this.setActive(false);
    }));
  }

  update(): void {
    if (!this.active || !this.strip) return;
    const camera = Engine.getEngineCamera();
    const player = Engine.getEntityManager()?.getEntities().find((entity) => entity.hasComponent('localPlayer'));
    if (!camera || !player) return;

    const position = player.getPosition();
    camera.getWorldDirection(this.forward);
    const cameraBearing = Math.atan2(this.forward.x, -this.forward.z);
    this.renderCardinals(cameraBearing);
    this.renderPois(cameraBearing, position);
  }

  dispose(): void {
    while (this.disposers.length > 0) {
      this.disposers.pop()?.();
    }
    this.root?.remove();
    this.root = null;
    this.strip = null;
    this.active = false;
  }

  private setActive(active: boolean): void {
    this.active = active;
    if (!active) {
      this.root?.remove();
      this.root = null;
      this.strip = null;
      return;
    }
    if (this.root || typeof document === 'undefined') return;
    this.root = document.createElement('div');
    this.root.id = 'aurelia-compass-hud';
    // The Frontier palette: Georgia on warm cream with a gold rule.
    //
    // I moved this to the neutral OGUI grey earlier on the grounds that Georgia
    // "belongs to the loading screen, not the HUD". That was half the picture.
    // `FrontierJobHUD` and `AureliaVendorHUD` are both Georgia-and-gold too, and
    // they are Frontier HUD panels, not menus — so converting only the compass
    // split one themed family across two palettes and left the compass looking
    // like an unrelated widget bolted onto a Frontier screen.
    //
    // The functional fixes stay: the cardinal bearings are correct, the POI
    // markers are recycled so they stop outliving their range, and the two
    // marker kinds no longer overwrite each other. Only the palette is reverted.
    this.root.style.cssText = [
      'position:fixed',
      'left:50%',
      'top:18px',
      'transform:translateX(-50%)',
      'width:min(680px,72vw)',
      'height:38px',
      'overflow:hidden',
      'pointer-events:none',
      'z-index:7900',
      'font-family:Georgia,serif',
      'color:rgba(245,235,205,0.92)',
      'text-shadow:0 1px 3px #000',
      'border-top:1px solid rgba(242,208,107,0.32)',
      'border-bottom:1px solid rgba(242,208,107,0.32)',
      'background:linear-gradient(90deg,transparent,rgba(12,18,22,0.66) 15%,rgba(12,18,22,0.66) 85%,transparent)',
    ].join(';');
    this.strip = document.createElement('div');
    this.strip.style.cssText = 'position:relative;width:100%;height:100%;';
    this.root.appendChild(this.strip);
    document.body.appendChild(this.root);
  }

  private renderCardinals(cameraBearing: number): void {
    if (!this.strip) return;
    // Collected, not indexed positionally.
    //
    // The cardinals and the POI markers are siblings in one strip, so
    // `children[index]` handed back POI markers as soon as the first village
    // came into range: the compass wrote "N" onto a village label, and the real
    // cardinal nodes — which sit at the end of the child list by then — were
    // never touched again. Collecting the cardinals explicitly is what keeps
    // the two marker kinds from writing over each other.
    const markers: HTMLElement[] = [];
    for (const child of Array.from(this.strip.children)) {
      if (child instanceof HTMLElement && child.dataset['cardinal'] !== undefined) markers.push(child);
    }
    while (markers.length < CARDINALS.length) {
      const marker = document.createElement('span');
      marker.dataset['cardinal'] = '';
      marker.style.cssText = 'position:absolute;top:10px;transform:translateX(-50%);font-size:11px;letter-spacing:1px;';
      this.strip.appendChild(marker);
      markers.push(marker);
    }
    CARDINALS.forEach((entry, index) => {
      const marker = markers[index];
      if (!marker) return;
      const relative = normalizeAngle((entry.bearing * Math.PI) / 180 - cameraBearing);
      marker.textContent = entry.label;
      marker.style.left = `${this.markerPercent(relative)}%`;
      // Fades towards the edges but stays legible, for the same reason the POI
      // markers do: a cardinal at the edge of the strip is still the direction
      // you are facing.
      marker.style.opacity = String(Math.max(0.3, 1 - Math.abs(relative) / Math.PI));
    });
  }

  private renderPois(cameraBearing: number, position: { x: number; z: number }): void {
    if (!this.strip) return;

    const visible: CompassPoi[] = [...PRIMARY_POIS, ...TOWN_POIS];
    for (const poi of ENEMY_OUTPOSTS) {
      if (Math.hypot(poi.x - position.x, poi.z - position.z) <= OUTPOST_REVEAL_DISTANCE) {
        visible.push(poi);
      }
    }

    // Markers are RECYCLED, and this loop is what makes the distance gate
    // reversible.
    //
    // Outposts are only added to `visible` within OUTPOST_REVEAL_DISTANCE, but
    // nothing ever removed a marker that had been added on an earlier frame.
    // So walking out of an outpost's range left its marker on the compass for
    // the rest of the session, pointing at a place you had deliberately been
    // kept from seeing — the one POI kind whose whole point is that its
    // distance is information.
    const poiMarkers = this.ensurePoiMarkerPool(visible.length);

    for (let index = 0; index < poiMarkers.length; index++) {
      const marker = poiMarkers[index];
      const poi = visible[index];
      if (!poi) {
        // Pool slot with nothing to show: hidden, but kept for reuse.
        marker.style.display = 'none';
        marker.dataset['poiId'] = '';
        continue;
      }
      this.updatePoiMarker(marker, poi, cameraBearing, position);
    }
  }

  /**
   * Grows the POI marker pool to `needed` and returns exactly the POI markers,
   * in order.
   *
   * Returns the markers rather than letting `updatePoiMarker` look one up by id
   * per POI per frame, which is what the previous implementation did. The
   * markers are interchangeable — position and colour are rewritten every
   * frame anyway — so indexing into a stable pool is both simpler and cheaper
   * than a `querySelector` per POI on every compass update.
   */
  private ensurePoiMarkerPool(needed: number): HTMLSpanElement[] {
    if (!this.strip) return [];
    const markers: HTMLSpanElement[] = [];
    for (const child of Array.from(this.strip.children)) {
      if (child instanceof HTMLSpanElement && child.dataset['poiId'] !== undefined) {
        markers.push(child);
      }
    }
    while (markers.length < needed) {
      const marker = document.createElement('span');
      marker.dataset['poiId'] = '';
      marker.style.cssText = [
        'position:absolute',
        'top:23px',
        'transform:translateX(-50%)',
        'font-size:9px',
        'letter-spacing:0.6px',
        'padding:1px 4px',
        'background:rgba(7,10,12,0.66)',
        // The label must not wrap, or a long POI name becomes a two-line block
        // that overlaps the cardinal row above it.
        'white-space:nowrap',
      ].join(';');
      this.strip.appendChild(marker);
      markers.push(marker);
    }
    return markers;
  }

  private updatePoiMarker(
    marker: HTMLSpanElement,
    poi: CompassPoi,
    cameraBearing: number,
    position: { x: number; z: number },
  ): void {
    marker.style.display = '';
    marker.dataset['poiId'] = poi.id;
    const targetBearing = Math.atan2(poi.x - position.x, -(poi.z - position.z));
    const relative = normalizeAngle(targetBearing - cameraBearing);
    const distance = Math.round(Math.hypot(poi.x - position.x, poi.z - position.z));
    // `poi.kind === 'enemy'` was dead code. `CompassPoi.kind` is derived from
    // `AureliaAnchor.kind` (toCompassPoi) and every list built from ALL_POIS
    // filters on `settlement | citadel | outpost | fort` — nothing ever
    // produces 'enemy'. The marker therefore always fell through to the '◆'
    // glyph and the green colour, and enemy outposts looked identical to
    // neutral ones.
    //
    // The dead branch is removed rather than 'fixed' by adding 'enemy' to the
    // union: `toCompassPoi` could never return it, so widening the type would
    // assert a value the data cannot contain and would keep the misleading
    // branch alive.
    //
    // The citadel is now marked by the word rather than by a '♜' chess-rook
    // glyph, which rendered in the platform's symbol font at a weight and size
    // this HUD never chose — the one marker the player most needs to read at a
    // glance was the one that looked least deliberate.
    const isCitadel = poi.kind === 'citadel';
    const label = isCitadel ? `◆ ${poi.label}` : `· ${poi.label}`;
    marker.textContent = `${label} ${distance}m`;
    marker.style.left = `${this.markerPercent(relative)}%`;
    // Warm gold for the citadel, a desaturated green for everything else —
    // the pair this HUD has always used, matching the Frontier palette in
    // `FrontierJobHUD` and `AureliaVendorHUD`.
    marker.style.color = isCitadel ? '#f2d06b' : '#9ed6ab';
    // Fades out towards the edges of the strip, but never to nothing: a
    // destination at the very edge of the view is still a destination, and a
    // fully transparent marker reads as "nothing that way".
    marker.style.opacity = String(Math.max(0.35, 1 - Math.abs(relative) / (Math.PI * 0.72)));
  }

  private markerPercent(relative: number): number {
    return 50 + (relative / (Math.PI * 0.72)) * 50;
  }
}
