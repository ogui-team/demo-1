import type { Vector3 } from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';

interface SpatialEntityRecord {
  id: string;
  type: string;
  isActive: boolean;
  lastUsedTime: number;
  getPosition(): Vector3;
}

interface SpatialEntityManagerAdapter {
  getEntities(): SpatialEntityRecord[];
}

export interface SpatialEntry {
  id: string;
  position: Vector3;
  radius: number;
  tags: string[];
  isActive: boolean;
  lastUsedTime: number;
  cellKey: string;
}

export interface SpatialQueryOptions {
  tags?: string[];
  includeInactive?: boolean;
}

function distanceSquared(a: Vector3, b: Vector3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return dx * dx + dy * dy + dz * dz;
}

export class SpatialPartitionSystem {
  private readonly cellSize: number;
  private readonly entries = new Map<string, SpatialEntry>();
  private readonly cells = new Map<string, Set<string>>();
  private entityManager: SpatialEntityManagerAdapter | null = null;
  private debugDrawEnabled = false;
  private syncAccumulator = 0;
  private readonly syncInterval = 0.1;
  private systemContext: SystemContext | null = null;
  /** Describes the most recent `queryRadius`. Reset by each call; see `getLastQueryStats`. */
  private lastQueryStats = { cellsVisited: 0, candidatesExamined: 0, matchesFound: 0 };

  constructor(cellSize: number = 16) {
    this.cellSize = Math.max(1, cellSize);
  }

  bindEntityManager(entityManager: SpatialEntityManagerAdapter): void {
    this.entityManager = entityManager;
    for (const entity of entityManager.getEntities()) {
      this.updateEntry(entity.id, entity.getPosition(), {
        radius: 1,
        tags: [entity.type],
        isActive: entity.isActive,
        lastUsedTime: entity.lastUsedTime,
      });
    }
    gameBus.emit('stateMutation', {
      source: 'spatialPartitionSystem',
      path: 'spatialPartition.entityManager',
      changedCount: 1,
    });
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    if (!this.entityManager && ctx.entityManager) {
      this.bindEntityManager(ctx.entityManager as SpatialEntityManagerAdapter);
    }
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: true,
      usesSystemContext: true,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'active',
      active: true,
      metrics: {
        ...this.getDiagnostics(),
        hasEntityManager: this.entityManager !== null,
        hasSystemContext: this.systemContext !== null,
      },
    };
  }

  updateEntry(id: string, position: Vector3, options: {
    radius?: number;
    tags?: string[];
    isActive?: boolean;
    lastUsedTime?: number;
  } = {}): void {
    const nextCellKey = this.getCellKey(position);
    const existing = this.entries.get(id);
    const isNewEntry = !existing;
    const didCellChange = existing?.cellKey !== nextCellKey;
    if (existing && existing.cellKey !== nextCellKey) {
      this.cells.get(existing.cellKey)?.delete(id);
    }

    const entry: SpatialEntry = {
      id,
      position: { ...position },
      radius: options.radius ?? existing?.radius ?? 1,
      tags: [...(options.tags ?? existing?.tags ?? [])],
      isActive: options.isActive ?? existing?.isActive ?? true,
      lastUsedTime: options.lastUsedTime ?? existing?.lastUsedTime ?? Engine.time.now(),
      cellKey: nextCellKey,
    };
    this.entries.set(id, entry);
    if (!this.cells.has(nextCellKey)) {
      this.cells.set(nextCellKey, new Set());
    }
    this.cells.get(nextCellKey)!.add(id);
    if (isNewEntry || didCellChange) {
      gameBus.emit('stateMutation', {
        source: 'spatialPartitionSystem',
        path: `spatialPartition.entries.${id}`,
        changedCount: 1,
      });
    }
  }

  removeEntry(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.cells.get(entry.cellKey)?.delete(id);
    this.entries.delete(id);
    gameBus.emit('stateMutation', {
      source: 'spatialPartitionSystem',
      path: `spatialPartition.entries.${id}`,
      changedCount: 1,
    });
  }

  setActive(id: string, isActive: boolean): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.isActive = isActive;
    entry.lastUsedTime = Engine.time.now();
    gameBus.emit('stateMutation', {
      source: 'spatialPartitionSystem',
      path: `spatialPartition.entries.${id}.active`,
      changedCount: 1,
    });
  }

  markUsed(id: string, timestamp: number = Engine.time.now()): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.lastUsedTime = timestamp;
  }

  queryRadius(center: Vector3, radius: number, options: SpatialQueryOptions = {}): SpatialEntry[] {
    const minX = Math.floor((center.x - radius) / this.cellSize);
    const maxX = Math.floor((center.x + radius) / this.cellSize);
    const minY = Math.floor((center.y - radius) / this.cellSize);
    const maxY = Math.floor((center.y + radius) / this.cellSize);
    const minZ = Math.floor((center.z - radius) / this.cellSize);
    const maxZ = Math.floor((center.z + radius) / this.cellSize);
    const radiusSq = radius * radius;
    const matches: SpatialEntry[] = [];

    // WORK ACTUALLY DONE, not time taken. See `lastQueryStats`.
    let cellsVisited = 0;
    let candidatesExamined = 0;

    for (let x = minX; x <= maxX; x += 1) {
      for (let y = minY; y <= maxY; y += 1) {
        for (let z = minZ; z <= maxZ; z += 1) {
          const cell = this.cells.get(`${x}:${y}:${z}`);
          if (!cell) continue;
          cellsVisited += 1;
          for (const id of cell) {
            candidatesExamined += 1;
            const entry = this.entries.get(id);
            if (!entry) continue;
            if (!options.includeInactive && !entry.isActive) continue;
            if (options.tags && options.tags.length > 0 && !options.tags.some((tag) => entry.tags.includes(tag))) continue;
            if (distanceSquared(center, entry.position) <= radiusSq + entry.radius * entry.radius) {
              matches.push({ ...entry, position: { ...entry.position }, tags: [...entry.tags] });
            }
          }
        }
      }
    }

    this.lastQueryStats = { cellsVisited, candidatesExamined, matchesFound: matches.length };
    return matches;
  }

  /**
   * What the most recent `queryRadius` actually looked at.
   *
   * WHY THIS EXISTS RATHER THAN A TIMING THRESHOLD
   * ----------------------------------------------
   * The obvious way to test "a spatial query is fast" is to time it and assert a
   * millisecond budget. That test is not about the code. It measures the machine, the
   * load on it, and how many other test workers are competing for the same cores — so it
   * fails at random in a full parallel run and passes on an idle one, which is the worst
   * possible property for a regression test to have.
   *
   * `candidatesExamined` is the thing that actually determines the cost, and it is
   * deterministic: it is the number of entities in the cells overlapping the query
   * radius. The property worth pinning is therefore "growing the world tenfold does not
   * grow the work", which is both stable and the claim the partitioning exists to make.
   *
   * Reset by every `queryRadius` call, so it always describes the most recent one.
   */
  getLastQueryStats(): { cellsVisited: number; candidatesExamined: number; matchesFound: number } {
    return { ...this.lastQueryStats };
  }

  getEntitiesInRadius(center: Vector3, radius: number, options: SpatialQueryOptions = {}): SpatialEntry[] {
    return this.queryRadius(center, radius, options);
  }

  getRelevantEntityIds(center: Vector3, radius: number, options: SpatialQueryOptions = {}): string[] {
    return this.queryRadius(center, radius, options).map((entry) => entry.id);
  }

  /** Caller-owned output: fills `out` with matching ids, returns count written. Zero allocations. */
  collectIds(center: Vector3, radius: number, out: string[], options: SpatialQueryOptions = {}): number {
    return this.queryIdsInto(center, radius, out, options);
  }

  queryIdsInto(center: Vector3, radius: number, out: string[], options: SpatialQueryOptions = {}): number {
    const minX = Math.floor((center.x - radius) / this.cellSize);
    const maxX = Math.floor((center.x + radius) / this.cellSize);
    const minY = Math.floor((center.y - radius) / this.cellSize);
    const maxY = Math.floor((center.y + radius) / this.cellSize);
    const minZ = Math.floor((center.z - radius) / this.cellSize);
    const maxZ = Math.floor((center.z + radius) / this.cellSize);
    const radiusSq = radius * radius;
    const tags = options.tags;
    const includeInactive = options.includeInactive === true;

    let found = 0;
    const limit = out.length;
    outer: for (let x = minX; x <= maxX; x += 1) {
      for (let y = minY; y <= maxY; y += 1) {
        for (let z = minZ; z <= maxZ; z += 1) {
          const cell = this.cells.get(`${x}:${y}:${z}`);
          if (!cell) continue;
          for (const id of cell) {
            if (found >= limit) break outer;
            const entry = this.entries.get(id);
            if (!entry) continue;
            if (!includeInactive && !entry.isActive) continue;
            if (tags && tags.length > 0 && !tags.some((tag) => entry.tags.includes(tag))) continue;
            const dx = center.x - entry.position.x;
            const dy = center.y - entry.position.y;
            const dz = center.z - entry.position.z;
            if (dx * dx + dy * dy + dz * dz <= radiusSq + entry.radius * entry.radius) {
              out[found] = entry.id;
              found += 1;
            }
          }
        }
      }
    }
    return found;
  }

  /** Caller-owned output: fills `out` with matching entries, returns count written. */
  queryRadiusInto(center: Vector3, radius: number, out: SpatialEntry[], options: SpatialQueryOptions = {}): number {
    return this.queryInto(center, radius, out, options);
  }

  queryInto(center: Vector3, radius: number, out: SpatialEntry[], options: SpatialQueryOptions = {}): number {
    const minX = Math.floor((center.x - radius) / this.cellSize);
    const maxX = Math.floor((center.x + radius) / this.cellSize);
    const minY = Math.floor((center.y - radius) / this.cellSize);
    const maxY = Math.floor((center.y + radius) / this.cellSize);
    const minZ = Math.floor((center.z - radius) / this.cellSize);
    const maxZ = Math.floor((center.z + radius) / this.cellSize);
    const radiusSq = radius * radius;
    const tags = options.tags;
    const includeInactive = options.includeInactive === true;

    let found = 0;
    const limit = out.length;
    outer: for (let x = minX; x <= maxX; x += 1) {
      for (let y = minY; y <= maxY; y += 1) {
        for (let z = minZ; z <= maxZ; z += 1) {
          const cell = this.cells.get(`${x}:${y}:${z}`);
          if (!cell) continue;
          for (const id of cell) {
            if (found >= limit) break outer;
            const entry = this.entries.get(id);
            if (!entry) continue;
            if (!includeInactive && !entry.isActive) continue;
            if (tags && tags.length > 0 && !tags.some((tag) => entry.tags.includes(tag))) continue;
            const dx = center.x - entry.position.x;
            const dy = center.y - entry.position.y;
            const dz = center.z - entry.position.z;
            if (dx * dx + dy * dy + dz * dz <= radiusSq + entry.radius * entry.radius) {
              // reuse provided entry object if present
              const target = out[found];
              if (target) {
                target.id = entry.id;
                target.position.x = entry.position.x;
                target.position.y = entry.position.y;
                target.position.z = entry.position.z;
                target.radius = entry.radius;
                target.tags.length = 0;
                for (let t = 0; t < entry.tags.length; t += 1) target.tags.push(entry.tags[t]);
                target.isActive = entry.isActive;
                target.lastUsedTime = entry.lastUsedTime;
                target.cellKey = entry.cellKey;
              } else {
                out[found] = {
                  id: entry.id,
                  position: { x: entry.position.x, y: entry.position.y, z: entry.position.z },
                  radius: entry.radius,
                  tags: entry.tags.slice(),
                  isActive: entry.isActive,
                  lastUsedTime: entry.lastUsedTime,
                  cellKey: entry.cellKey,
                };
              }
              found += 1;
            }
          }
        }
      }
    }
    return found;
  }

  fillQuery(center: Vector3, radius: number, out: SpatialEntry[], options: SpatialQueryOptions = {}): number {
    return this.queryInto(center, radius, out, options);
  }

  queryRadiusBuffer(center: Vector3, radius: number, out: SpatialEntry[], options: SpatialQueryOptions = {}): number {
    return this.queryInto(center, radius, out, options);
  }

  getInactiveEntityIds(maxIdleMs: number, now: number = Engine.time.now()): string[] {
    const matches: string[] = [];
    for (const entry of this.entries.values()) {
      if (!entry.isActive || now - entry.lastUsedTime >= maxIdleMs) {
        matches.push(entry.id);
      }
    }
    return matches;
  }

  update(dt: number): void {
    this.syncAccumulator += dt;
    if (this.syncAccumulator < this.syncInterval || !this.entityManager) return;
    this.syncAccumulator = 0;

    const liveIds = new Set<string>();
    for (const entity of this.entityManager.getEntities()) {
      liveIds.add(entity.id);
      this.updateEntry(entity.id, entity.getPosition(), {
        radius: this.entries.get(entity.id)?.radius ?? 1,
        tags: this.entries.get(entity.id)?.tags ?? [entity.type],
        isActive: entity.isActive,
        lastUsedTime: entity.lastUsedTime,
      });
    }

    for (const id of [...this.entries.keys()]) {
      if (!liveIds.has(id) && id.startsWith('entity_')) {
        this.removeEntry(id);
      }
    }
  }

  setDebugDrawEnabled(enabled: boolean): void {
    this.debugDrawEnabled = enabled;
    gameBus.emit('stateMutation', {
      source: 'spatialPartitionSystem',
      path: 'spatialPartition.debugDrawEnabled',
      changedCount: 1,
    });
  }

  isDebugDrawEnabled(): boolean {
    return this.debugDrawEnabled;
  }

  getDiagnostics(): Record<string, unknown> {
    let activeEntries = 0;
    let inactiveEntries = 0;
    for (const entry of this.entries.values()) {
      if (entry.isActive) activeEntries += 1;
      else inactiveEntries += 1;
    }

    return {
      cellSize: this.cellSize,
      entryCount: this.entries.size,
      activeCells: this.cells.size,
      activeEntries,
      inactiveEntries,
      debugDrawEnabled: this.debugDrawEnabled,
    };
  }

  private getCellKey(position: Vector3): string {
    const x = Math.floor(position.x / this.cellSize);
    const y = Math.floor(position.y / this.cellSize);
    const z = Math.floor(position.z / this.cellSize);
    return `${x}:${y}:${z}`;
  }
}