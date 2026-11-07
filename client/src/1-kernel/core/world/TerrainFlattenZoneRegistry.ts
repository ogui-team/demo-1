// File: client/src/1-kernel/core/world/TerrainFlattenZoneRegistry.ts
// Phase 2 / P1 — World Data & Persistence.
//
// Registry of terrain flatten zones. A flatten zone is a region (bounding box
// or radius) in which the terrain height is flattened to a target height and
// procedural vegetation is automatically hidden. Used by building placement:
// a structure flattens the ground beneath it so it does not float or sink.
//
// Design rules:
//  - Data-driven only: no render, gameplay, or runtime imports.
//  - Deterministic zone ids via WorldSeed.
//  - Grid-cell spatial index (8 m) so point queries are O(1) per cell.
//  - Zones may span multiple cells; registration writes to every touched cell.

import { WorldSeed, type WorldSeedKind } from '@engine/0-foundation/public-api';

export const FLATTEN_KIND: WorldSeedKind = 'flatten';

export type FlattenZoneType = 'box' | 'radius';

export interface FlattenZoneBase {
  readonly zoneId: string;
  readonly type: FlattenZoneType;
  readonly targetHeight: number;
  readonly ts: number;
}

export interface BoxFlattenZone extends FlattenZoneBase {
  readonly type: 'box';
  readonly centerX: number;
  readonly centerZ: number;
  readonly halfSizeX: number;
  readonly halfSizeZ: number;
}

export interface RadiusFlattenZone extends FlattenZoneBase {
  readonly type: 'radius';
  readonly centerX: number;
  readonly centerZ: number;
  readonly radius: number;
}

export type FlattenZone = BoxFlattenZone | RadiusFlattenZone;

export type FlattenZoneInput =
  | Omit<BoxFlattenZone, 'zoneId' | 'ts'>
  | Omit<RadiusFlattenZone, 'zoneId' | 'ts'>;

interface FlattenIndex {
  byId: Map<string, FlattenZone>;
  byCell: Map<string, string[]>;
}

function flattenCellKey(x: number, z: number): string {
  return `${Math.floor(x / 8)},${Math.floor(z / 8)}`;
}

let _flattenCounter = 0;

function allocateZoneId(x: number, z: number): string {
  const derived = WorldSeed.derive(FLATTEN_KIND, _flattenCounter);
  _flattenCounter += 1;
  return `flatten_${derived >>> 0}_${Math.floor(x)}_${Math.floor(z)}`;
}

function touchesCellBox(zone: BoxFlattenZone, cx: number, cz: number): boolean {
  const minX = zone.centerX - zone.halfSizeX;
  const maxX = zone.centerX + zone.halfSizeX;
  const minZ = zone.centerZ - zone.halfSizeZ;
  const maxZ = zone.centerZ + zone.halfSizeZ;
  const cellMinX = cx * 8;
  const cellMaxX = cellMinX + 8;
  const cellMinZ = cz * 8;
  const cellMaxZ = cellMinZ + 8;
  return maxX >= cellMinX && minX <= cellMaxX && maxZ >= cellMinZ && minZ <= cellMaxZ;
}

function touchesCellRadius(
  centerX: number,
  centerZ: number,
  radius: number,
  cx: number,
  cz: number,
): boolean {
  const cellMinX = cx * 8;
  const cellMaxX = cellMinX + 8;
  const cellMinZ = cz * 8;
  const cellMaxZ = cellMinZ + 8;
  const closestX = Math.max(cellMinX, Math.min(centerX, cellMaxX));
  const closestZ = Math.max(cellMinZ, Math.min(centerZ, cellMaxZ));
  const dx = centerX - closestX;
  const dz = centerZ - closestZ;
  return dx * dx + dz * dz <= radius * radius;
}

function zoneTouchesCell(zone: FlattenZone, cx: number, cz: number): boolean {
  if (zone.type === 'box') return touchesCellBox(zone, cx, cz);
  return touchesCellRadius(zone.centerX, zone.centerZ, zone.radius, cx, cz);
}

function cellsTouchedByZone(zone: FlattenZone): [number, number][] {
  let minX: number, maxX: number, minZ: number, maxZ: number;
  if (zone.type === 'box') {
    minX = zone.centerX - zone.halfSizeX;
    maxX = zone.centerX + zone.halfSizeX;
    minZ = zone.centerZ - zone.halfSizeZ;
    maxZ = zone.centerZ + zone.halfSizeZ;
  } else {
    minX = zone.centerX - zone.radius;
    maxX = zone.centerX + zone.radius;
    minZ = zone.centerZ - zone.radius;
    maxZ = zone.centerZ + zone.radius;
  }
  const cells: [number, number][] = [];
  const cx0 = Math.floor(minX / 8);
  const cx1 = Math.floor(maxX / 8);
  const cz0 = Math.floor(minZ / 8);
  const cz1 = Math.floor(maxZ / 8);
  for (let cx = cx0; cx <= cx1; cx += 1) {
    for (let cz = cz0; cz <= cz1; cz += 1) {
      if (zoneTouchesCell(zone, cx, cz)) cells.push([cx, cz]);
    }
  }
  return cells;
}

export class TerrainFlattenZoneRegistry {
  private readonly index: FlattenIndex = {
    byId: new Map(),
    byCell: new Map(),
  };

  /** Number of registered flatten zones. */
  get count(): number {
    return this.index.byId.size;
  }

  /**
   * Register a flatten zone. Returns the allocated zoneId.
   *
   * `type` is 'box' (centerX/centerZ/halfSizeX/halfSizeZ) or 'radius'
   * (centerX/centerZ/radius). `targetHeight` is the flattened terrain height.
   */
  registerFlattenZone(zone: FlattenZoneInput): string {
    const zoneId = allocateZoneId(zone.centerX, zone.centerZ);
    let full: FlattenZone;
    if (zone.type === 'box') {
      full = { ...zone, type: 'box', zoneId, ts: Date.now() };
    } else {
      full = { ...zone, type: 'radius', zoneId, ts: Date.now() };
    }
    this.index.byId.set(zoneId, full);
    for (const [cx, cz] of cellsTouchedByZone(full)) {
      const cell = flattenCellKey(cx * 8 + 4, cz * 8 + 4);
      const bucket = this.index.byCell.get(cell);
      if (bucket) bucket.push(zoneId);
      else this.index.byCell.set(cell, [zoneId]);
    }
    return zoneId;
  }

  /** True if (x, z) lies inside any flatten zone. */
  isFlattenedAt(x: number, z: number): boolean {
    const bucket = this.index.byCell.get(flattenCellKey(x, z));
    if (!bucket) return false;
    return bucket.some((zoneId) => {
      const zone = this.index.byId.get(zoneId);
      if (!zone) return false;
      if (zone.type === 'box') {
        return (
          Math.abs(x - zone.centerX) <= zone.halfSizeX &&
          Math.abs(z - zone.centerZ) <= zone.halfSizeZ
        );
      }
      const dx = x - zone.centerX;
      const dz = z - zone.centerZ;
      return dx * dx + dz * dz <= zone.radius * zone.radius;
    });
  }

  /** The flatten zone containing (x, z), if any. */
  getFlattenZoneAt(x: number, z: number): FlattenZone | undefined {
    const bucket = this.index.byCell.get(flattenCellKey(x, z));
    if (!bucket) return undefined;
    for (const zoneId of bucket) {
      const zone = this.index.byId.get(zoneId);
      if (!zone) continue;
      if (zone.type === 'box') {
        if (
          Math.abs(x - zone.centerX) <= zone.halfSizeX &&
          Math.abs(z - zone.centerZ) <= zone.halfSizeZ
        )
          return zone;
      } else {
        const dx = x - zone.centerX;
        const dz = z - zone.centerZ;
        if (dx * dx + dz * dz <= zone.radius * zone.radius) return zone;
      }
    }
    return undefined;
  }

  /** The target flatten height at (x, z), if inside a zone. */
  getFlattenHeightAt(x: number, z: number): number | undefined {
    const zone = this.getFlattenZoneAt(x, z);
    return zone?.targetHeight;
  }

  /** All registered zones. */
  getZones(): FlattenZone[] {
    return [...this.index.byId.values()];
  }

  /** Unregister a flatten zone. Returns true if something was removed. */
  unregisterFlattenZone(zoneId: string): boolean {
    const zone = this.index.byId.get(zoneId);
    if (!zone) return false;
    this.index.byId.delete(zoneId);
    for (const [cx, cz] of cellsTouchedByZone(zone)) {
      const cell = flattenCellKey(cx * 8 + 4, cz * 8 + 4);
      const bucket = this.index.byCell.get(cell);
      if (bucket) {
        bucket.splice(bucket.indexOf(zoneId), 1);
        if (bucket.length === 0) this.index.byCell.delete(cell);
      }
    }
    return true;
  }

  /** Clear all zones (world reset / new seed). */
  clear(): void {
    this.index.byId.clear();
    this.index.byCell.clear();
    _flattenCounter = 0;
  }
}

export const terrainFlattenZoneRegistry = new TerrainFlattenZoneRegistry();
