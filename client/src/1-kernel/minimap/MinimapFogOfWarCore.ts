// File: client/src/1-kernel/minimap/MinimapFogOfWarCore.ts
// Phase 3 & 4 — ARPG Minimap / Fog of War Core.
//
// Spatial Minimap Grid & Fog-of-War (2D bitmask reveal around player position
// radius), dynamic map markers (Waypoints, Portals, Quest NPCs, Party Members,
// Bosses, Loot drops), minimap zoom/scale math and coordinate transformation
// (World 3D -> Minimap 2D).
//
// Pure data; no DOM, no UI, no rendering. All reveal math is deterministic
// given player position and timestamp.
//
// Layer rule: imports only from 0-foundation and 1-kernel.

import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type MinimapMarkerType =
  | 'waypoint'
  | 'portal'
  | 'quest_npc'
  | 'party_member'
  | 'boss'
  | 'loot_drop'
  | 'exit'
  | 'entrance';

export interface MinimapMarker {
  readonly id: string;
  readonly type: MinimapMarkerType;
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly label: string;
  readonly visible: boolean;
  readonly worldToMap: (world: { x: number; z: number }) => { x: number; y: number };
}

export interface FogCell {
  readonly x: number;
  readonly y: number;
  /** 0 = unrevealed, 1 = revealed (ever seen), 2 = currently visible (in LOS). */
  readonly state: 0 | 1 | 2;
}

export interface MinimapGridOptions {
  /** Grid width in cells. Default 64. */
  readonly width: number;
  /** Grid height in cells. Default 64. */
  readonly height: number;
  /** World units per cell. Default 4. */
  readonly cellSize: number;
  /** Reveal radius around player in world units. Default 12. */
  readonly revealRadius: number;
}

const DEFAULT_OPTIONS: Required<MinimapGridOptions> = {
  width: 64,
  height: 64,
  cellSize: 4,
  revealRadius: 12,
};

export interface WorldToMapTransform {
  /** Convert world (x, z) to minimap (x, y) cell coords. */
  toMap(worldX: number, worldZ: number): { x: number; y: number };
  /** Convert minimap (x, y) cell coords back to world (x, z). */
  toWorld(mapX: number, mapY: number): { x: number; z: number };
  /** Zoom level (cells per world unit). Default 1/cellSize. */
  readonly zoom: number;
  /** Apply zoom scale. */
  setZoom(zoom: number): void;
}

export interface MinimapState {
  readonly gridWidth: number;
  readonly gridHeight: number;
  readonly cellSize: number;
  readonly revealRadius: number;
  readonly revealedCellCount: number;
  readonly visibleCellCount: number;
  readonly markers: ReadonlyArray<MinimapMarker>;
}

export interface RevealResult {
  readonly newlyRevealed: number;
  readonly cells: ReadonlyArray<FogCell>;
}

export class MinimapFogOfWarCore {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly opts: Required<MinimapGridOptions>;
  private readonly grid: Int8Array; // 0 = unrevealed, 1 = revealed, 2 = visible
  private readonly markers = new Map<string, MinimapMarker>();
  private centerX = 0;
  private centerZ = 0;
  private zoom = 1 / DEFAULT_OPTIONS.cellSize;

  constructor(options: Partial<MinimapGridOptions> = {}, eventBus?: EventBus<Record<string, unknown>>) {
    this.opts = { ...DEFAULT_OPTIONS, ...options };
    this.grid = new Int8Array(this.opts.width * this.opts.height);
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.zoom = 1 / this.opts.cellSize;
  }

  /** Subscribe to minimap events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a minimap event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Grid width in cells. */
  get width(): number {
    return this.opts.width;
  }

  /** Grid height in cells. */
  get height(): number {
    return this.opts.height;
  }

  /** Cell size in world units. */
  get cellSize(): number {
    return this.opts.cellSize;
  }

  /** Reveal radius in world units. */
  get revealRadius(): number {
    return this.opts.revealRadius;
  }

  /** Current zoom level. */
  get currentZoom(): number {
    return this.zoom;
  }

  /** World-to-map transform. */
  get transform(): WorldToMapTransform {
    return {
      toMap: (worldX: number, worldZ: number) => this.worldToMap(worldX, worldZ),
      toWorld: (mapX: number, mapY: number) => this.mapToWorld(mapX, mapY),
      zoom: this.zoom,
      setZoom: (z: number) => {
        this.zoom = Math.max(0.01, Math.min(10, z));
      },
    };
  }

  /** Set the player (center) world position. */
  setCenter(worldX: number, worldZ: number): void {
    this.centerX = worldX;
    this.centerZ = worldZ;
  }

  /** Reveal fog around `center` at `radius` world units. Returns newly revealed cells. */
  revealAround(
    centerX: number,
    centerZ: number,
    radius?: number,
  ): RevealResult {
    const r = radius ?? this.opts.revealRadius;
    const rCells = Math.ceil(r / this.opts.cellSize);
    const cx = this.worldToMapCell(centerX);
    const cz = this.worldToMapCell(centerZ);
    const newlyRevealed: FogCell[] = [];
    let newCount = 0;

    const rSq = rCells * rCells;
    for (let dy = -rCells; dy <= rCells; dy += 1) {
      for (let dx = -rCells; dx <= rCells; dx += 1) {
        if (dx * dx + dy * dy > rSq) continue;
        const mx = cx + dx;
        const my = cz + dy;
        if (mx < 0 || mx >= this.opts.width || my < 0 || my >= this.opts.height) continue;
        const idx = my * this.opts.width + mx;
        if (this.grid[idx] === 0) {
          this.grid[idx] = 1;
          newlyRevealed.push({ x: mx, y: my, state: 1 });
          newCount += 1;
        }
      }
    }

    this.centerX = centerX;
    this.centerZ = centerZ;
    this.emit('fog_revealed', { centerX, centerZ, radius: r, newlyRevealed: newCount });
    return { newlyRevealed: newCount, cells: newlyRevealed };
  }

  /** Mark cells visible (in line of sight) this frame. Call each frame. */
  setVisibleCells(cells: ReadonlyArray<{ x: number; y: number }>): void {
    // Reset previous visibility (state 2 -> 1).
    for (let i = 0; i < this.grid.length; i += 1) {
      if (this.grid[i] === 2) this.grid[i] = 1;
    }
    for (const c of cells) {
      const idx = c.y * this.opts.width + c.x;
      if (idx >= 0 && idx < this.grid.length) this.grid[idx] = 2;
    }
  }

  /** Get cell state. */
  getCell(x: number, y: number): 0 | 1 | 2 {
    if (x < 0 || x >= this.opts.width || y < 0 || y >= this.opts.height) return 0;
    return this.grid[y * this.opts.width + x] as 0 | 1 | 2;
  }

  /** Register a dynamic map marker. */
  registerMarker(marker: MinimapMarker): void {
    this.markers.set(marker.id, marker);
    this.emit('marker_registered', { markerId: marker.id, type: marker.type });
  }

  /** Remove a marker. */
  removeMarker(markerId: string): boolean {
    const had = this.markers.delete(markerId);
    if (had) this.emit('marker_removed', { markerId });
    return had;
  }

  /** Get a marker by id. */
  getMarker(markerId: string): MinimapMarker | null {
    return this.markers.get(markerId) ?? null;
  }

  /** All markers. */
  get allMarkers(): ReadonlyArray<MinimapMarker> {
    return [...this.markers.values()];
  }

  /** Markers within map rect. */
  markersInRect(minX: number, minY: number, maxX: number, maxY: number): ReadonlyArray<MinimapMarker> {
    return [...this.markers.values()].filter((m) => {
      const p = this.worldToMap(m.position.x, m.position.z);
      return p.x >= minX && p.x <= maxX && p.y >= minY && p.y <= maxY;
    });
  }

  /** Clear all fog (set everything unrevealed). */
  clearFog(): void {
    for (let i = 0; i < this.grid.length; i += 1) this.grid[i] = 0;
    this.emit('fog_cleared', {});
  }

  /** Full minimap state snapshot. */
  getState(): MinimapState {
    let revealed = 0;
    let visible = 0;
    for (let i = 0; i < this.grid.length; i += 1) {
      if (this.grid[i] === 1) revealed += 1;
      else if (this.grid[i] === 2) visible += 1;
    }
    return {
      gridWidth: this.opts.width,
      gridHeight: this.opts.height,
      cellSize: this.opts.cellSize,
      revealRadius: this.opts.revealRadius,
      revealedCellCount: revealed,
      visibleCellCount: visible,
      markers: [...this.markers.values()],
    };
  }

  // ─── Internal ──────────────────────────────────────────────────────────

  private worldToMapCell(worldX: number): number {
    return Math.floor((worldX - this.centerX) * this.zoom + this.opts.width * 0.5);
  }

  private worldToMap(worldX: number, worldZ: number): { x: number; y: number } {
    return {
      x: Math.floor((worldX - this.centerX) * this.zoom + this.opts.width * 0.5),
      y: Math.floor((worldZ - this.centerZ) * this.zoom + this.opts.height * 0.5),
    };
  }

  private mapToWorld(mapX: number, mapY: number): { x: number; z: number } {
    return {
      x: this.centerX + (mapX - this.opts.width * 0.5) / this.zoom,
      z: this.centerZ + (mapY - this.opts.height * 0.5) / this.zoom,
    };
  }
}
