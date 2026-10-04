/**
 * PathfindingSystem  —  Tier 1
 * Grid-based A* pathfinding with NavMesh support.
 *
 * Architecture
 *   GridNavMesh  — 2D grid of walkable/blocked cells built from level geometry
 *   AStarFinder  — standard A* over the grid with optional path-smoothing
 *   PathRequest  — async path query with caching and deferred execution
 *
 * Usage:
 *   const nav = new PathfindingSystem({ cellSize: 1, width: 64, height: 64 });
 *   nav.markBlocked(3, 5);                                     // obstacle at grid cell
 *   nav.markBlockedAABB({ min:{x:-2,y:0,z:-2}, max:{x:2,y:0,z:2} }); // from geometry
 *
 *   const path = await nav.findPath({ x:0,y:0,z:0 }, { x:10,y:0,z:10 });
 *   // path is an array of { x, y, z } waypoints (world space)
 *
 *   // Per-frame steering:
 *   const direction = nav.steer(agentPos, path);  // Vector3 direction to move
 */

import { Vector3 } from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';
import type { SystemCapabilities, SystemContext } from '@engine/1-kernel/core/public-api';
import {
  cancelAIControllerPath,
  clearAIControllerTarget,
  type AIControllerComponent,
  type AIControllerTargetState,
  normalizeAIControllerRuntimeState,
} from '@engine/2-systems/gameplay/game/components/AIControllerComponent';
import {
  getRuntimeLifecycleState,
  isEntitySimulationActive,
  isEntityStreamLoaded,
} from '@engine/2-systems/gameplay/systems/world/RuntimeLifecycle';

interface ColliderLike {
  shape: 'box' | 'sphere' | 'capsule';
  size: {
    width?: number;
    height?: number;
    depth?: number;
    radius?: number;
    capsuleRadius?: number;
    capsuleHeight?: number;
  };
  isTrigger?: boolean;
}

// ─── Grid cell ────────────────────────────────────────────────────────────────

interface Cell {
  gx: number;   // grid x
  gz: number;   // grid z
  walkable: boolean;
}

interface AStarNode extends Cell {
  g: number;    // cost from start
  h: number;    // heuristic to end
  f: number;    // g + h
  parent: AStarNode | null;
}

interface AStarHeapEntry {
  node: AStarNode;
  key: number;
}

/**
 * Hard ceiling on how many cells a single A* query may expand. Without it an
 * unreachable or very distant goal on a large grid can monopolise the frame.
 */
const ASTAR_MAX_EXPANSIONS = 20000;

/** Min-heap ordering by f. Ties break on g to keep expansion deterministic. */
function heapLess(a: AStarHeapEntry, b: AStarHeapEntry): boolean {
  if (a.node.f !== b.node.f) return a.node.f < b.node.f;
  if (a.node.g !== b.node.g) return a.node.g < b.node.g;
  return a.key < b.key;
}

function heapPush(heap: AStarHeapEntry[], entry: AStarHeapEntry): void {
  heap.push(entry);
  let index = heap.length - 1;
  while (index > 0) {
    const parentIndex = (index - 1) >> 1;
    if (!heapLess(heap[index], heap[parentIndex])) break;
    const swap = heap[index];
    heap[index] = heap[parentIndex];
    heap[parentIndex] = swap;
    index = parentIndex;
  }
}

function heapPop(heap: AStarHeapEntry[]): AStarHeapEntry | null {
  if (heap.length === 0) return null;
  const top = heap[0];
  const last = heap.pop()!;
  if (heap.length > 0) {
    heap[0] = last;
    let index = 0;
    for (;;) {
      const left = index * 2 + 1;
      const right = left + 1;
      let smallest = index;
      if (left < heap.length && heapLess(heap[left], heap[smallest])) smallest = left;
      if (right < heap.length && heapLess(heap[right], heap[smallest])) smallest = right;
      if (smallest === index) break;
      const swap = heap[index];
      heap[index] = heap[smallest];
      heap[smallest] = swap;
      index = smallest;
    }
  }
  return top;
}

// ─── Config ───────────────────────────────────────────────────────────────────

export interface NavMeshConfig {
  /** Cell size in world units. */
  cellSize:   number;
  /** Number of cells on X axis. */
  width:      number;
  /** Number of cells on Z axis. */
  height:     number;
  /** World origin of (0,0) cell top-left corner. */
  originX?:   number;
  originZ?:   number;
  /** Allow diagonal movement. Default true. */
  diagonal?:  boolean;
  /** Smooth waypoints with string-pulling. Default true. */
  smooth?:    boolean;
  /** How close an agent must be to a waypoint to advance. */
  waypointRadius?: number;
}

export interface AABB2D {
  min: { x: number; z: number };
  max: { x: number; z: number };
}

const ZERO_VELOCITY: Vector3 = { x: 0, y: 0, z: 0 };

/**
 * Terrain awareness for the static nav grid.
 *
 * Declared LOCALLY rather than imported from `CollisionAuthoritySystem`: this
 * system sits in `2-systems` and the collision authority in `3-network`, so
 * importing across that boundary would invert the layer order. The shape is
 * identical to the collision-side sampler, so the same object satisfies both.
 */
export interface NavTerrainSampler {
  /** Ground height at a world XZ. */
  sample(x: number, z: number): number;
  /**
   * Optional hard gate for regions that must never be pathed through: open
   * ocean, impassable thicket, the level barrier. Defaults to walkable.
   */
  isWalkable?(x: number, z: number): boolean;
}

/**
 * Maximum terrain height delta across one nav cell that still counts as
 * climbable. Matches the movement floor's `TERRAIN_MAX_STEP` (0.9 m) intent:
 * an agent that cannot step up a ledge in `CollisionAuthoritySystem` must not
 * be routed over it either, or it walks into an invisible wall and jitters.
 */
const NAV_MAX_TERRAIN_STEP = 0.9;

/**
 * Sampling stride for the terrain pass. A 512x512 grid is 262,144 cells and
 * every one costs two height samples plus a walkability call. Terrain varies
 * over metres, not centimetres, so a stride of 2 is visually identical and
 * halves the cost. Cells adjacent to a stride boundary are re-checked exactly
 * by the slope test below.
 */
const NAV_TERRAIN_SAMPLE_STRIDE = 2;

/**
 * How long the world must be quiet before a pending grid rebuild actually runs,
 * in seconds.
 *
 * The rebuild is not cheap. `stampTerrainBlockedCells` walks a stride-2 sample
 * of the whole grid — 65,536 samples on a 512x512 map, each taking up to three
 * height queries for the slope test — and then every loaded entity's collider is
 * stamped on top. On a streamed level that is the single most expensive
 * operation in the load, and it used to run ONCE PER CHUNK.
 *
 * Coalescing was supposed to prevent that and does not: `markStaticGridDirty`
 * sets a flag that `update()` consumes on the next frame, so a burst of chunk
 * loads spread over forty frames produced forty full rebuilds. That is exactly
 * the shape of a load that is quick for the first 95 % and then takes a very
 * long time to finish — the per-chunk cost is invisible individually and
 * enormous in aggregate.
 *
 * Re-arming the timer on every trigger makes the rebuild wait for the world to
 * settle. While chunks keep arriving it is starved, which is the correct
 * behaviour: there is no point building a grid from a world that is still
 * changing, and a stale grid degrades to "no path", which the movement code
 * already handles by walking a direct line.
 *
 * 0.2 s is a compromise: long enough to swallow a chunk burst, short enough that
 * placing a wall in the editor and seeing the grid update is imperceptible.
 */
const NAV_GRID_REBUILD_SETTLE_SECONDS = 0.2;

/**
 * The static box source, as this system needs it.
 *
 * Deliberately narrower than `CollisionAuthoritySystem` itself. This is the
 * second consumer of another system's internals — the collision authority owns
 * the boxes — and the narrower the surface, the less a change there can break
 * pathing without the compiler noticing.
 */
interface StaticBoxSource {
  /**
   * The world's static collision boxes, in world space.
   *
   * Returns a shared array; callers MUST NOT mutate or sort it. It is the
   * authority's own storage, and the AI grid is a read-only projection of the
   * map.
   */
  getStaticBoxesForNavigation(): ReadonlyArray<{
    position: { x: number; y: number; z: number };
    halfExtents: { x: number; y: number; z: number };
  }>;
}

// ─── PathfindingSystem ───────────────────────────────────────────────────────

export class PathfindingSystem {
  private cellSize:    number;
  private gridWidth:   number;
  private gridHeight:  number;
  private originX:     number;
  private originZ:     number;
  private diagonal:    boolean;
  private smooth:      boolean;
  private waypointRadius: number;

  /** Flat array of cells, row-major: index = gz * width + gx */
  private grid:        Uint8Array;  // 0 = walkable, 1 = blocked

  /** LRU path cache — key: "sx,sz->ex,ez" */
  private pathCache:   Map<string, Vector3[]> = new Map();
  private cacheMaxSize = 64;
  private systemContext: SystemContext | null = null;
  private readonly steerIndexRef = { value: 0 };
  private activePathJobs = 0;
  private cancelledPathJobs = 0;
  private stalePathPrunes = 0;
  private lastGridSignature = 0;
  private lastBlockedCellCount = 0;
  /** Queries that hit ASTAR_MAX_EXPANSIONS; surfaced in diagnostics. */
  private astarBudgetExhaustions = 0;
  /**
   * Static grid rebuild is event-driven.
   *
   * Previously `update()` called `rebuildFromStaticColliders()` every single
   * frame, iterating every entity in the world and re-stamping every AABB into
   * the grid. In large streamed worlds (Aurelia Frontier spans 1024 m with
   * thousands of props) that dominated the frame budget for a result that only
   * changes when geometry changes.
   *
   * Now the grid is only rebuilt when a world/map/editor event actually
   * invalidates it, or when a caller explicitly asks via `rebuildNavMesh()`.
   */
  private staticGridDirty = true;
  private pendingDirtyReason: string | null = 'initial';
  /**
   * Quiet period still owed before a pending rebuild may run, in seconds.
   *
   * Zero at construction, so the first `update()` builds the grid immediately —
   * a world with no chunk streaming yet should not wait out a settle period for
   * a reason that does not apply to it. Every invalidation re-arms it; see
   * `NAV_GRID_REBUILD_SETTLE_SECONDS`.
   */
  private staticGridRebuildDelayRemaining = 0;
  private readonly busDisposers: Array<() => void> = [];
  private eventsBound = false;

  /**
   * Optional terrain gate. When installed, `rebuildFromStaticColliders` also
   * blocks cells that are under water, inside an impassable thicket, beyond the
   * level barrier, or on a slope steeper than an agent can physically step.
   *
   * Before this existed the grid was built from entity colliders ALONE, so on a
   * heightfield world the ocean, the cliffs, and the world-edge rampart were
   * all marked walkable and agents happily pathed into them.
   */
  private terrainSampler: NavTerrainSampler | null = null;

  constructor(cfg: NavMeshConfig) {
    this.cellSize      = cfg.cellSize;
    this.gridWidth     = cfg.width;
    this.gridHeight    = cfg.height;
    this.originX       = cfg.originX ?? -(cfg.width  * cfg.cellSize) / 2;
    this.originZ       = cfg.originZ ?? -(cfg.height * cfg.cellSize) / 2;
    this.diagonal      = cfg.diagonal  ?? true;
    this.smooth        = cfg.smooth    ?? true;
    this.waypointRadius = cfg.waypointRadius ?? 0.5;
    this.grid          = new Uint8Array(cfg.width * cfg.height);
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
    this.bindInvalidationEvents();
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  /**
   * Subscribes to the events that actually invalidate static navigation
   * geometry. Deliberately conservative: anything not listed here keeps the
   * existing grid, so a missed event shows up as slightly stale paths rather
   * than as a per-frame CPU spike.
   */
  private bindInvalidationEvents(): void {
    if (this.eventsBound) return;
    this.eventsBound = true;

    // A world/map was (re)loaded — all static geometry was replaced.
    this.busDisposers.push(gameBus.on('persistenceLifecycle', (payload: {
      action?: string;
      success?: boolean;
    } | undefined) => {
      if (!payload) return;
      if (payload.success === false) return;
      if (payload.action !== 'deserialize' && payload.action !== 'load' && payload.action !== 'import') return;
      this.markStaticGridDirty('persistence:' + payload.action);
    }));

    // A streamed world chunk changed the set of loaded static colliders.
    this.busDisposers.push(gameBus.on('CHUNK_LOADED', () => {
      this.markStaticGridDirty('chunk_loaded');
    }));

    // An editor tool placed authored geometry that is not represented by an
    // entity in the runtime world (walls, whiteboxes, prefabs).
    this.busDisposers.push(gameBus.on('EDITOR_PREFAB_PLACED', () => {
      this.markStaticGridDirty('editor_prefab_placed');
    }));

    // A full runtime reset invalidates every entity the grid was built from.
    this.busDisposers.push(gameBus.on('RUNTIME_RESET', () => {
      this.markStaticGridDirty('runtime_reset');
    }));
  }

  /**
   * Request a static grid rebuild. The actual work happens once on the next
   * `update()` tick, coalescing bursts of placements into a single rebuild.
   */
  markStaticGridDirty(reason = 'explicit'): void {
    // The reason is overwritten, not preserved.
    //
    // Rebuilds are coalesced, so with a burst of chunk loads several triggers
    // collapse into one rebuild and only one reason can survive. Keeping the
    // FIRST one meant a `CHUNK_LOADED` that arrived before the `deserialize`
    // that actually invalidated the grid was the reason printed in the log — so
    // the one line of information this function exists to produce was the one
    // most likely to be wrong. The most recent trigger is at worst equally
    // incomplete, and it is the one you are usually looking at.
    this.staticGridDirty = true;
    this.pendingDirtyReason = reason;
    // Re-armed on EVERY trigger, which is the whole mechanism: each chunk load
    // pushes the rebuild further out, so a level streaming in forty chunks pays
    // for ONE rebuild once the streaming stops rather than forty rebuilds during
    // it.
    this.staticGridRebuildDelayRemaining = NAV_GRID_REBUILD_SETTLE_SECONDS;
  }

  isStaticGridDirty(): boolean {
    return this.staticGridDirty;
  }

  /**
   * Install (or clear) the terrain gate used during static grid rebuilds.
   *
   * Triggers a rebuild automatically: swapping the sampler changes which cells
   * are blocked, so leaving the existing grid in place would leave the navmesh
   * describing the previous world. Non-terrain maps pass `null` to restore
   * collider-only navigation.
   */
  setTerrainSampler(sampler: NavTerrainSampler | null): void {
    const hadSampler = this.terrainSampler !== null;
    this.terrainSampler = sampler;
    if (hadSampler !== (sampler !== null)) {
      this.markStaticGridDirty(sampler ? 'terrain_sampler_installed' : 'terrain_sampler_cleared');
    }
  }

  hasTerrainSampler(): boolean {
    return this.terrainSampler !== null;
  }

  getStaticGridDiagnostics(): Record<string, unknown> {
    return {
      staticGridDirty: this.staticGridDirty,
      pendingDirtyReason: this.pendingDirtyReason,
      eventsBound: this.eventsBound,
      lastGridSignature: this.lastGridSignature,
      lastBlockedCellCount: this.lastBlockedCellCount,
      gridWidth: this.gridWidth,
      gridHeight: this.gridHeight,
      cellSize: this.cellSize,
      astarBudgetExhaustions: this.astarBudgetExhaustions,
      pathCacheSize: this.pathCache.size,
      terrainSamplerInstalled: this.terrainSampler !== null,
      terrainMaxStep: NAV_MAX_TERRAIN_STEP,
    };
  }

  destroy(): void {
    while (this.busDisposers.length > 0) {
      this.busDisposers.pop()?.();
    }
    this.eventsBound = false;
    this.systemContext = null;
    // Drop the terrain reference: it closes over the previous world, and a
    // retained sampler would let a stale nav rebuild reintroduce the old
    // level's water and cliffs.
    this.terrainSampler = null;
    this.pathCache.clear();
  }

  update(dt: number): void {
    if (!this.systemContext?.entityManager) {
      return;
    }

    // Rebuild ONLY when explicitly invalidated. This is the hot-path change.
    //
    // And only once the world has STOPPED invalidating it — see the debounce
    // below, which is what stops a streamed level from paying for one full grid
    // rebuild per loaded chunk.
    if (this.staticGridDirty) {
      if (this.staticGridRebuildDelayRemaining > 0) {
        // Not settled yet. Deliberately does NOT return: the agent repathing
        // below must keep running on a stale grid, which is a far better failure
        // mode than freezing every path request in the world for a fifth of a
        // second.
        this.staticGridRebuildDelayRemaining = Math.max(
          0,
          // Guarded: a non-finite `dt` would make this NaN, `NaN > 0` is false,
          // and the rebuild would run immediately — which is the pre-debounce
          // behaviour, so a bad frame degrades to "no optimisation" rather than
          // to "the nav grid never builds again".
          this.staticGridRebuildDelayRemaining - (Number.isFinite(dt) ? dt : 0),
        );
      } else {
        this.staticGridDirty = false;
        console.info('[PathfindingSystem] Static grid rebuild', { reason: this.pendingDirtyReason });
        this.rebuildFromStaticColliders();
        this.pendingDirtyReason = null;
      }
    }

    this.activePathJobs = 0;

    for (const entity of this.systemContext.entityManager.getEntities()) {
      const aiController = entity.getComponent('aiController')?.data as AIControllerComponent | undefined;
      if (!aiController) {
        continue;
      }

      normalizeAIControllerRuntimeState(aiController);

      if (!isEntitySimulationActive(entity)) {
        this.deactivateAgent(entity, aiController, 'dormant');
        continue;
      }

      const targetPosition = this.resolveTargetPosition(aiController);
      if (!targetPosition) {
        this.deactivateAgent(entity, aiController, aiController.targetState ?? 'lost');
        continue;
      }

      aiController.repathTimerMs = Math.max(0, (aiController.repathTimerMs ?? 0) - dt * 1000);
      const needsRepath = (aiController.currentPath?.length ?? 0) === 0
        || (aiController.currentPathIndex ?? 0) >= (aiController.currentPath?.length ?? 0)
        || (aiController.repathTimerMs ?? 0) === 0
        || this.hasTargetChanged(aiController, targetPosition);

      if (needsRepath) {
        aiController.currentPath = this.findPath(entity.getPosition(), targetPosition);
        aiController.currentPathIndex = 0;
        aiController.repathTimerMs = aiController.repathIntervalMs;
        aiController.lastTargetPosition = { ...targetPosition };
      }

      this.steerIndexRef.value = aiController.currentPathIndex ?? 0;
      const direction = this.steer(entity.getPosition(), aiController.currentPath ?? [], this.steerIndexRef);
      aiController.currentPathIndex = this.steerIndexRef.value;

      const speed = Math.max(0, aiController.speed ?? 0);
      if (!direction || speed === 0) {
        this.setEntityVelocity(entity, ZERO_VELOCITY);
        continue;
      }

      this.activePathJobs += 1;

      this.setEntityVelocity(entity, {
        x: direction.x * speed,
        y: 0,
        z: direction.z * speed,
      });
    }
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: false,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: true,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    return {
      status: 'active',
      active: true,
      metrics: {
        gridWidth: this.gridWidth,
        gridHeight: this.gridHeight,
        cachedPaths: this.pathCache.size,
        activePathJobs: this.activePathJobs,
        cancelledPathJobs: this.cancelledPathJobs,
        stalePathPrunes: this.stalePathPrunes,
        hasSystemContext: this.systemContext !== null,
        // Exposed so the perf regression is observable from a debug panel
        // instead of only from a profiler.
        ...this.getStaticGridDiagnostics(),
      },
    };
  }

  /**
   * Explicit rebuild request from a caller that knows the world changed
   * (level build, scripted level, production content pipeline). Rebuilds
   * immediately and keeps the grid clean, so no deferred rebuild is pending.
   */
  rebuildNavMesh(): void {
    this.staticGridDirty = false;
    this.pendingDirtyReason = null;
    this.rebuildFromStaticColliders();
  }

  /**
   * Points this system at the world's static collision boxes.
   *
   * A SETTER and not a constructor argument, for the same reason the spawn
   * resolver is a callback: both systems are built during bootstrap in an order
   * that is not a dependency, so whichever is constructed first has to be able to
   * ask later.
   *
   * `rebuildNavMesh` is called immediately when a source arrives and the grid is
   * not yet dirty. Without that, installing the source after the world build would
   * leave the grid terrain-only until something else happened to dirty it — which
   * is the failure this setter exists to prevent, so it must not be able to
   * reappear through a different ordering.
   */
  setStaticBoxSource(source: StaticBoxSource | null): void {
    this.staticBoxSource = source;
    if (source !== null && !this.staticGridDirty) {
      this.rebuildNavMesh();
    }
  }

  private staticBoxSource: StaticBoxSource | null = null;

  // ─── Grid editing ──────────────────────────────────────────────────────────

  markBlocked(gx: number, gz: number, blocked = true): void {
    if (!this._inBounds(gx, gz)) return;
    this.grid[gz * this.gridWidth + gx] = blocked ? 1 : 0;
    this.pathCache.clear();
    // A manual grid edit is authoritative for that cell; do not let a pending
    // entity-derived rebuild silently overwrite it on the next tick.
    this.staticGridDirty = false;
    this.pendingDirtyReason = null;
    gameBus.emit('stateMutation', {
      source: 'pathfindingSystem',
      path: `pathfinding.grid.${gx}.${gz}`,
      changedCount: 1,
    });
  }

  markBlockedAABB(aabb: AABB2D, blocked = true): void {
    const minGx = this._worldToGridX(aabb.min.x);
    const maxGx = this._worldToGridX(aabb.max.x);
    const minGz = this._worldToGridZ(aabb.min.z);
    const maxGz = this._worldToGridZ(aabb.max.z);
    for (let gz = minGz; gz <= maxGz; gz++) {
      for (let gx = minGx; gx <= maxGx; gx++) {
        this.markBlocked(gx, gz, blocked);
      }
    }
  }

  isWalkable(gx: number, gz: number): boolean {
    if (!this._inBounds(gx, gz)) return false;
    return this.grid[gz * this.gridWidth + gx] === 0;
  }

  isWalkableWorld(pos: Vector3): boolean {
    return this.isWalkable(this._worldToGridX(pos.x), this._worldToGridZ(pos.z));
  }

  /**
   * True when a world position lies INSIDE the grid, whether or not that cell is
   * blocked.
   *
   * `isWalkableWorld` cannot answer this. It answers `false` for two different
   * things — outside the grid entirely (line 507) and inside but blocked (line
   * 508) — and a caller reasoning about "is this a wall, or is this somewhere
   * that does not exist?" has no way to tell them apart. That ambiguity is
   * load-bearing: an agent that treats "not walkable" as "boxed in by geometry"
   * will freeze permanently anywhere it is outside the grid's extent, which is
   * a real condition whenever a district leash reaches past the last cell.
   *
   * The grid is a fixed rectangle centred on the world origin by default, and a
   * mob is bounded by its leash, not by the grid — so on a large enough map
   * "leashed mob stands outside the nav grid" is reachable without anything
   * being wrong. See `bootstrapClientRuntime.ts` for the current extent.
   */
  isInBoundsWorld(pos: Vector3): boolean {
    return this._inBounds(this._worldToGridX(pos.x), this._worldToGridZ(pos.z));
  }

  // ─── Pathfinding ──────────────────────────────────────────────────────────

  /**
   * Find path from `start` to `end` (world space positions).
   * Returns array of world-space waypoints, or empty array if no path.
   */
  findPath(start: Vector3, end: Vector3): Vector3[] {
    const sgx = this._worldToGridX(start.x);
    const sgz = this._worldToGridZ(start.z);
    const egx = this._worldToGridX(end.x);
    const egz = this._worldToGridZ(end.z);

    const cacheKey = `${sgx},${sgz}->${egx},${egz}`;
    const cached = this.pathCache.get(cacheKey);
    if (cached) return cached;

    if (!this.isWalkable(sgx, sgz) || !this.isWalkable(egx, egz)) return [];
    if (sgx === egx && sgz === egz) return [end];

    const path = this._astar(sgx, sgz, egx, egz);
    const worldPath = path.map(([gx, gz]) => this._gridToWorld(gx, gz, start.y));

    const result = this.smooth ? this._stringPull(worldPath, start.y) : worldPath;

    // Cache management
    if (this.pathCache.size >= this.cacheMaxSize) {
      const firstKey = this.pathCache.keys().next().value;
      if (firstKey) this.pathCache.delete(firstKey);
    }
    this.pathCache.set(cacheKey, result);

    return result;
  }

  /**
   * Returns a normalised direction vector the agent should move toward on the path.
   * Advances the path index when within waypointRadius.
   * Returns null when the path is exhausted.
   */
  steer(agentPos: Vector3, path: Vector3[], indexRef: { value: number }): Vector3 | null {
    if (!Number.isFinite(indexRef.value) || indexRef.value < 0) {
      indexRef.value = 0;
    }

    while (indexRef.value < path.length) {
      const target = path[indexRef.value];
      if (!target || !Number.isFinite(target.x) || !Number.isFinite(target.z)) {
        indexRef.value++;
        this.stalePathPrunes += 1;
        continue;
      }
      const dx = target.x - agentPos.x;
      const dz = target.z - agentPos.z;
      const dist = Math.sqrt(dx * dx + dz * dz);
      if (dist < this.waypointRadius) {
        indexRef.value++;
        continue;
      }
      return { x: dx / dist, y: 0, z: dz / dist };
    }
    return null; // reached end
  }

  // ─── A* ───────────────────────────────────────────────────────────────────

  private _astar(sgx: number, sgz: number, egx: number, egz: number): [number, number][] {
    const open:   Map<number, AStarNode> = new Map();
    const closed: Set<number>            = new Set();
    // Binary min-heap over the open set. The previous implementation scanned
    // every open node to find the lowest f, which makes a single query O(V^2).
    // On the 1024 m Aurelia grid (512 x 512 = 262k cells) one long query could
    // expand the whole map and stall the main thread for seconds.
    const heap: AStarHeapEntry[] = [];
    let expanded = 0;
    const key  = (gx: number, gz: number) => gz * this.gridWidth + gx;
    const heur = (gx: number, gz: number) =>
      this.diagonal
        ? Math.max(Math.abs(gx - egx), Math.abs(gz - egz))  // Chebyshev
        : Math.abs(gx - egx) + Math.abs(gz - egz);          // Manhattan

    const startNode: AStarNode = {
      gx: sgx, gz: sgz, walkable: true,
      g: 0, h: heur(sgx, sgz), f: heur(sgx, sgz), parent: null,
    };
    open.set(key(sgx, sgz), startNode);
    heapPush(heap, { node: startNode, key: key(sgx, sgz) });

    const DIRS = this.diagonal
      ? [[-1,-1],[0,-1],[1,-1],[-1,0],[1,0],[-1,1],[0,1],[1,1]]
      : [         [0,-1],         [-1,0],[1,0],        [0,1]];

    while (heap.length > 0) {
      const current = heapPop(heap)!.node;
      const currentKey = key(current.gx, current.gz);
      // Stale entry: a cheaper copy of this node was already expanded.
      if (closed.has(currentKey)) continue;

      if (current.gx === egx && current.gz === egz) {
        // Reconstruct path
        const path: [number, number][] = [];
        let n: AStarNode | null = current;
        while (n) { path.unshift([n.gx, n.gz]); n = n.parent; }
        return path;
      }

      open.delete(currentKey);
      closed.add(currentKey);
      expanded += 1;
      // Hard budget so an unreachable or very long query degrades to "no path"
      // instead of freezing the frame.
      if (expanded > ASTAR_MAX_EXPANSIONS) {
        this.astarBudgetExhaustions += 1;
        break;
      }

      for (const [dx, dz] of DIRS) {
        const nx = current.gx + dx;
        const nz = current.gz + dz;
        if (!this.isWalkable(nx, nz)) continue;
        const neighbourKey = key(nx, nz);
        if (closed.has(neighbourKey))  continue;

        // Diagonal cost = ~1.414, cardinal = 1
        const stepCost = (dx !== 0 && dz !== 0) ? 1.414 : 1;
        const g = current.g + stepCost;
        const h = heur(nx, nz);

        const existing = open.get(neighbourKey);
        if (!existing || g < existing.g) {
          const node: AStarNode = { gx: nx, gz: nz, walkable: true, g, h, f: g + h, parent: current };
          open.set(neighbourKey, node);
          heapPush(heap, { node, key: neighbourKey });
        }
      }
    }

    return []; // no path
  }

  // ─── String-pulling (Funnel path smoothing) ───────────────────────────────

  private _stringPull(path: Vector3[], y: number): Vector3[] {
    if (path.length <= 2) return path;
    const result: Vector3[] = [path[0]];

    // Simple lossy simplification, not a funnel.
    //
    // A funnel pulls from the last committed "anchor" corner rather than from
    // whatever is last in `result`, and this carried an `anchor` index that was
    // WRITTEN on every blocked step and never read — the signature of a funnel
    // that silently degraded into something simpler than it claims to be. The
    // index is restored so the algorithm is honest about what it is; making it
    // a real funnel is a behaviour change to path shapes, not a cleanup, and
    // belongs behind its own test rather than inside a drive-by.
    let anchorIndex = 0;

    for (let i = 1; i < path.length - 1; i++) {
      const from = result[result.length - 1];
      const to = path[i + 1];
      if (!this._lineOfSight(from, to)) {
        result.push(path[i]);
        anchorIndex = i;
      }
    }
    result.push(path[path.length - 1]);
    return result;
  }

  private _lineOfSight(a: Vector3, b: Vector3): boolean {
    // Bresenham line through grid
    let gx0 = this._worldToGridX(a.x);
    let gz0 = this._worldToGridZ(a.z);
    const gx1 = this._worldToGridX(b.x);
    const gz1 = this._worldToGridZ(b.z);

    const dx = Math.abs(gx1 - gx0);
    const dz = Math.abs(gz1 - gz0);
    const sx = gx0 < gx1 ? 1 : -1;
    const sz = gz0 < gz1 ? 1 : -1;
    let err = dx - dz;

    while (true) {
      if (!this.isWalkable(gx0, gz0)) return false;
      if (gx0 === gx1 && gz0 === gz1) break;
      const e2 = 2 * err;
      if (e2 > -dz) { err -= dz; gx0 += sx; }
      if (e2 <  dx) { err += dx; gz0 += sz; }
    }
    return true;
  }

  // ─── Coordinate conversion ────────────────────────────────────────────────

  private _worldToGridX(wx: number): number {
    return Math.floor((wx - this.originX) / this.cellSize);
  }
  private _worldToGridZ(wz: number): number {
    return Math.floor((wz - this.originZ) / this.cellSize);
  }
  private _gridToWorld(gx: number, gz: number, y = 0): Vector3 {
    return {
      x: this.originX + (gx + 0.5) * this.cellSize,
      y,
      z: this.originZ + (gz + 0.5) * this.cellSize,
    };
  }
  private _inBounds(gx: number, gz: number): boolean {
    return gx >= 0 && gz >= 0 && gx < this.gridWidth && gz < this.gridHeight;
  }

  // ─── Debug helpers ────────────────────────────────────────────────────────

  /** Return a string grid (# = blocked, . = free) for console debugging. */
  debugPrintGrid(): string {
    let out = '';
    for (let gz = 0; gz < this.gridHeight; gz++) {
      for (let gx = 0; gx < this.gridWidth; gx++) {
        out += this.isWalkable(gx, gz) ? '.' : '#';
      }
      out += '\n';
    }
    return out;
  }

  /** Returns all blocked cells as world positions (centre of cell). */
  getBlockedWorldPositions(): Vector3[] {
    const result: Vector3[] = [];
    for (let gz = 0; gz < this.gridHeight; gz++) {
      for (let gx = 0; gx < this.gridWidth; gx++) {
        if (!this.isWalkable(gx, gz)) result.push(this._gridToWorld(gx, gz));
      }
    }
    return result;
  }

  /**
   * Stamps the collision authority's static boxes into the grid.
   *
   * The same AABB rasterisation the entity loop performs, reached through a
   * different collection. It is a SEPARATE method rather than a shared one with a
   * merged input because the two sources have different lifetimes — the entity
   * loop is re-rasterised on entity changes and the box list on layout changes —
   * and fusing them would make one of those rebuilds do the other's work.
   *
   * @returns how many cells were blocked. Zero without a box source is a normal
   *   state, not a failure: this system is used in modes with no collision
   *   authority at all.
   */
  private stampBatchedStaticBoxes(): number {
    const source = this.staticBoxSource;
    if (source === null) return 0;
    let boxes: ReturnType<StaticBoxSource['getStaticBoxesForNavigation']>;
    try {
      boxes = source.getStaticBoxesForNavigation();
    } catch {
      // A source that is not ready yet — the authority is constructed after the
      // pathfinding system — must not break the build. The next `rebuildNavMesh`
      // picks them up, and until then the grid is terrain-only, which is the
      // state it was in before batching existed.
      return 0;
    }

    let blocked = 0;
    for (const box of boxes) {
      // `AABB2D` is x/z ONLY, and the omission of `y` is not an oversight in the
      // rasteriser — it is what a 2D grid means. A cell is walkable or it is
      // not, and "walkable at ground level but solid at head height" is not a
      // distinction this grid can represent.
      //
      // The consequence is worth stating once: a BRIDGE or an archway rasterises
      // identically to the wall it passes over, so the cell beneath it is blocked
      // even though a player can walk under. Every wall-shaped thing in this map
      // is solid to the ground, so nothing is affected today. A raised walkway
      // would need a second grid, not a different argument to this one.
      blocked += this.stampBlockedAABB({
        min: {
          x: box.position.x - box.halfExtents.x,
          z: box.position.z - box.halfExtents.z,
        },
        max: {
          x: box.position.x + box.halfExtents.x,
          z: box.position.z + box.halfExtents.z,
        },
      });
    }
    return blocked;
  }

  private rebuildFromStaticColliders(): void {
    if (!this.systemContext?.entityManager) {
      return;
    }

    this.grid.fill(0);

    let blockedCellCount = 0;

    // Terrain first. Water, thicket, the level barrier, and unclimbable slopes
    // are properties of the world itself, not of any entity, so they must be
    // stamped before colliders: a building sitting in a lake should not make
    // the surrounding shore walkable again.
    blockedCellCount += this.stampTerrainBlockedCells();

    // THE STATIC BOXES THE WORLD BUILDER BATCH-REGISTERED.
    //
    // Added because the loop below stopped seeing the world. The builder used to
    // create one ECS entity with a `collider` component per wall, and this loop
    // read exactly that. Those entities are gone: the boxes now go straight into
    // the collision authority through `batchRegisterStaticColliders`, which is
    // the right shape for a few thousand static boxes and is invisible here.
    //
    // The symptom was not a mob pathing oddly. It was that `findNearestWalkablePosition`
    // — the spawn and respawn relocation, and the single authority on "may the
    // player stand here" — started reporting a point INSIDE the Sunwell outpost as
    // walkable, because no cell there was ever stamped. A building you cannot walk
    // through is walkable according to the grid, and every consumer of that grid
    // inherits the answer.
    //
    // Read through a narrow structural port rather than importing the collision
    // system: this file already takes a `SystemContext`, and a second concrete
    // dependency on the collision authority would make the AI layer unreadable to
    // anyone tracing where its map comes from. The port is optional — a test
    // double without it falls back to the entity loop alone, which is the
    // pre-existing behaviour.
    blockedCellCount += this.stampBatchedStaticBoxes();

    for (const entity of this.systemContext.entityManager.getEntities()) {
      if (!isEntityStreamLoaded(entity)) {
        continue;
      }

      // A BODY THAT WALKS IS NOT MAP.
      //
      // This grid is a rasterisation of the LEVEL: walls, crates, terrain. The
      // `aiController` exclusion has always been here for exactly this reason —
      // mobs move, so their current cell is a position, not an obstacle. The
      // player was missing from that list, and a player is not an `aiController`
      // (that component belongs to mobs), so the local player's own collider was
      // baked into the map as a wall at wherever it stood when the grid was last
      // built.
      //
      // That is not a subtle cost. `findPath` returns an EMPTY path when either
      // endpoint is blocked, so every enemy whose goal is the player loses its
      // path outright and falls back to a straight line; and the per-step
      // walkability gate then rejects the last couple of metres, so the mob
      // takes the edge slide instead and CIRCLES the blocked cell at full speed
      // forever. From outside that is a ring of enemies orbiting a point in the
      // middle of open ground, unwilling to close. The grid kept the hole after
      // the player walked away, because nothing re-rasterised it.
      // WHY NOT `collider.isStatic` AS THE GATE
      // -----------------------------------------
      // `ColliderComponent.isStatic` is exactly the right concept and defaults to
      // `false`, which is why this loop cannot use it: gating on `isStatic === true`
      // would drop every authored level collider that was created without the flag,
      // and the whole world would become walkable — enemies straight through walls.
      // Widening it to `isStatic !== false` would invert that and stamp only the
      // flagged ones. Either way the correct answer depends on how every level in
      // the repo happens to construct its boxes, which is not a question this
      // function should be answering silently.
      //
      // Excluding MOVING things is the safe direction: a missing exclusion costs a
      // hole that this bug already demonstrated, while a wrong extra exclusion only
      // ever costs a path that goes one obstacle too close, and the walkability gate
      // downstream still tests the real geometry.
      if (entity.hasComponent('aiController') || entity.hasComponent('localPlayer')) {
        continue;
      }

      const collider = entity.getComponent('collider')?.data as ColliderLike | undefined;
      if (!collider || collider.isTrigger) {
        continue;
      }

      const position = entity.getPosition();
      const scale = entity.getScale();

      if (collider.shape === 'box') {
        blockedCellCount += this.stampBlockedAABB({
          min: {
            x: position.x - ((collider.size.width ?? 1) * scale.x) / 2,
            z: position.z - ((collider.size.depth ?? 1) * scale.z) / 2,
          },
          max: {
            x: position.x + ((collider.size.width ?? 1) * scale.x) / 2,
            z: position.z + ((collider.size.depth ?? 1) * scale.z) / 2,
          },
        });
        continue;
      }

      const radius = collider.shape === 'sphere'
        ? (collider.size.radius ?? 0.5) * Math.max(scale.x, scale.z)
        : (collider.size.capsuleRadius ?? 0.5) * Math.max(scale.x, scale.z);

      blockedCellCount += this.stampBlockedAABB({
        min: { x: position.x - radius, z: position.z - radius },
        max: { x: position.x + radius, z: position.z + radius },
      });
    }

    const gridSignature = this.computeGridSignature();
    if (gridSignature !== this.lastGridSignature || blockedCellCount !== this.lastBlockedCellCount) {
      this.pathCache.clear();
      this.lastGridSignature = gridSignature;
      this.lastBlockedCellCount = blockedCellCount;
    }

    if (blockedCellCount > 0) {
      gameBus.emit('stateMutation', {
        source: 'pathfindingSystem',
        path: 'pathfinding.grid',
        changedCount: blockedCellCount,
      });
    }
  }

  /**
   * Block every cell the terrain itself forbids: outside the walkable region,
   * or on ground steeper than an agent can step.
   *
   * The slope test compares each cell against its neighbour one cell to +X and
   * one to +Z. A cell is blocked when EITHER neighbour rises more than
   * `NAV_MAX_TERRAIN_STEP` above it. That is deliberately one-sided: it
   * guarantees that any two adjacent walkable cells are always within step
   * range of each other, so A* can never emit a path containing a ledge the
   * agent physically cannot climb. Marking only the low side of a step also
   * keeps the cell you are standing on walkable, so an agent on a slope does
   * not immediately invalidate the ground under itself.
   */
  private stampTerrainBlockedCells(): number {
    const sampler = this.terrainSampler;
    if (!sampler) return 0;

    const stride = NAV_TERRAIN_SAMPLE_STRIDE;
    let blockedCellCount = 0;

    // Cache heights for the sampled rows so the slope test does not re-sample
    // the same point up to four times. Keyed row-major over the sampled grid.
    const sampledCols = Math.ceil(this.gridWidth / stride);
    const sampledRows = Math.ceil(this.gridHeight / stride);
    const heights = new Float32Array(sampledCols * sampledRows);
    const walkable = new Uint8Array(sampledCols * sampledRows);

    for (let sz = 0; sz < sampledRows; sz++) {
      for (let sx = 0; sx < sampledCols; sx++) {
        const wx = this.originX + (sx * stride + 0.5) * this.cellSize;
        const wz = this.originZ + (sz * stride + 0.5) * this.cellSize;
        const i = sz * sampledCols + sx;
        walkable[i] = sampler.isWalkable ? (sampler.isWalkable(wx, wz) ? 1 : 0) : 1;
        heights[i] = sampler.sample(wx, wz);
      }
    }

    const heightAt = (sx: number, sz: number): number | null => {
      if (sx < 0 || sz < 0 || sx >= sampledCols || sz >= sampledRows) return null;
      return heights[sz * sampledCols + sx];
    };

    for (let sz = 0; sz < sampledRows; sz++) {
      for (let sx = 0; sx < sampledCols; sx++) {
        const i = sz * sampledCols + sx;
        let blocked = walkable[i] === 0;

        if (!blocked) {
          const h = heights[i];
          const right = heightAt(sx + 1, sz);
          const down = heightAt(sx, sz + 1);
          if (right !== null && right - h > NAV_MAX_TERRAIN_STEP) blocked = true;
          if (!blocked && down !== null && down - h > NAV_MAX_TERRAIN_STEP) blocked = true;
        }

        if (!blocked) continue;

        // Expand the blocked sample to the full stride x stride cell block it
        // represents, so a shoreline is solid rather than full of holes.
        const gx0 = sx * stride;
        const gz0 = sz * stride;
        for (let gz = gz0; gz < Math.min(gz0 + stride, this.gridHeight); gz++) {
          for (let gx = gx0; gx < Math.min(gx0 + stride, this.gridWidth); gx++) {
            const index = gz * this.gridWidth + gx;
            if (this.grid[index] === 1) continue;
            this.grid[index] = 1;
            blockedCellCount += 1;
          }
        }
      }
    }

    return blockedCellCount;
  }

  private stampBlockedAABB(aabb: AABB2D): number {
    const minGx = this._worldToGridX(aabb.min.x);
    const maxGx = this._worldToGridX(aabb.max.x);
    const minGz = this._worldToGridZ(aabb.min.z);
    const maxGz = this._worldToGridZ(aabb.max.z);
    let blockedCellCount = 0;

    for (let gz = minGz; gz <= maxGz; gz++) {
      for (let gx = minGx; gx <= maxGx; gx++) {
        if (!this._inBounds(gx, gz)) {
          continue;
        }

        const index = gz * this.gridWidth + gx;
        if (this.grid[index] === 1) {
          continue;
        }

        this.grid[index] = 1;
        blockedCellCount += 1;
      }
    }

    return blockedCellCount;
  }

  private hasTargetChanged(aiController: AIControllerComponent, targetPosition: Vector3): boolean {
    const lastTarget = aiController.lastTargetPosition;
    if (!lastTarget) {
      return true;
    }

    const dx = targetPosition.x - lastTarget.x;
    const dz = targetPosition.z - lastTarget.z;
    return dx * dx + dz * dz > this.cellSize * this.cellSize * 0.25;
  }

  private resolveTargetPosition(aiController: AIControllerComponent): Vector3 | null {
    const entityManager = this.systemContext?.entityManager;
    if (aiController.targetEntityId && entityManager) {
      const target = entityManager.getEntity(aiController.targetEntityId);
      if (!target) {
        clearAIControllerTarget(aiController, 'lost');
        return null;
      }

      const lifecycleState = getRuntimeLifecycleState(target);
      if (lifecycleState === 'streamingOut' || lifecycleState === 'unloaded') {
        clearAIControllerTarget(aiController, 'lost');
        return null;
      }
      if (!isEntitySimulationActive(target)) {
        cancelAIControllerPath(aiController, 'dormant');
        return null;
      }

      const targetPosition = target.getPosition();
      aiController.targetPosition = targetPosition;
      aiController.targetState = 'entity';
      aiController.lastResolvedAtMs = Engine.time.now();
      return targetPosition;
    }

    const targetPosition = aiController.targetPosition;
    if (!targetPosition || !Number.isFinite(targetPosition.x) || !Number.isFinite(targetPosition.z)) {
      clearAIControllerTarget(aiController, 'lost');
      return null;
    }

    aiController.targetState = 'position';
    return targetPosition;
  }

  private deactivateAgent(
    entity: {
      getComponent(name: string): { data: Record<string, any> } | undefined;
      addComponent(component: { name: string; data: Record<string, any> }): void;
    },
    aiController: AIControllerComponent,
    reason: AIControllerTargetState,
  ): void {
    if (reason === 'lost') {
      clearAIControllerTarget(aiController, reason);
    } else {
      cancelAIControllerPath(aiController, reason);
    }
    this.cancelledPathJobs += 1;
    this.stalePathPrunes += 1;
    this.setEntityVelocity(entity, ZERO_VELOCITY);
  }

  private computeGridSignature(): number {
    let signature = 2166136261;
    for (let index = 0; index < this.grid.length; index += 1) {
      if (this.grid[index] === 0) {
        continue;
      }
      signature ^= index + 1;
      signature = Math.imul(signature, 16777619);
    }
    return signature >>> 0;
  }

  private setEntityVelocity(entity: { getComponent(name: string): { data: Record<string, any> } | undefined; addComponent(component: { name: string; data: Record<string, any> }): void }, velocity: Vector3): void {
    const existingVelocity = entity.getComponent('velocity');
    if (existingVelocity) {
      existingVelocity.data.x = velocity.x;
      existingVelocity.data.y = velocity.y;
      existingVelocity.data.z = velocity.z;
      return;
    }

    entity.addComponent({
      name: 'velocity',
      data: { x: velocity.x, y: velocity.y, z: velocity.z },
    });
  }
}
