// File: client/src/2-gameplay/world/WorldChunkOrchestrator.ts
// Phase 5 — World Chunk Streaming Orchestrator.
//
// Integrates TerrainSystemCore (terrain math + raycaster + poisson scatter),
// SpatialHashGrid3D, AIMobSpawnerOrchestrator, and PlayerTradeStallService.
// Manages dynamic chunk loading/unloading, prop population, and active player
// tracking per chunk.
//
// Pure data; no DOM, no UI, no rendering. Deterministic given caller-supplied
// timestamps and player positions.
//
// Layer rule: imports from 0-foundation, 1-kernel, and within 2-gameplay.

import { SpatialHashGrid3D } from '@engine/1-kernel/spatial/SpatialHashGrid3D';
import * as HeightfieldRaycaster from '@engine/1-kernel/terrain/HeightfieldRaycaster';
import type { HeightSampler, RaycastHit } from '@engine/1-kernel/terrain/HeightfieldRaycaster';
import { poissonDiskScatter, type PoissonPoint } from '@engine/1-kernel/terrain/PoissonDiskScatter';
import { AIMobSpawnerOrchestrator, type SpawnZone, type MobTemplate } from '../ai/AIMobSpawnerOrchestrator';
import { PlayerTradeStallService, type StallDef } from '@engine/1-kernel/economy/PlayerTradeStallService';
import { GameplayTagSystem } from '@engine/1-kernel/gameplay/GameplayTagSystem';
import { EventBus } from '@engine/0-foundation/foundation/EventBus';

export type ChunkId = string;
export type ChunkState = 'unloaded' | 'loading' | 'active' | 'unloading';

export interface ChunkCoord {
  readonly x: number;
  readonly z: number;
}

export interface ChunkDef {
  readonly id: ChunkId;
  readonly coord: ChunkCoord;
  readonly terrainHeightSampler: HeightSampler;
  readonly spawnZoneId?: string;
  readonly stallDef?: StallDef;
}

export interface ChunkSnapshot {
  readonly id: ChunkId;
  readonly coord: ChunkCoord;
  readonly state: ChunkState;
  readonly propCount: number;
  readonly mobCount: number;
  readonly playerCount: number;
  readonly hasStall: boolean;
}

export interface ActivePlayer {
  readonly id: string;
  readonly position: { x: number; y: number; z: number };
  readonly chunkCoord: ChunkCoord;
}

export interface WorldChunkOrchestratorOptions {
  /** Chunk size in metres. Default 64. */
  readonly chunkSize: number;
  /** Load radius in chunks around player. Default 2. */
  readonly loadRadius: number;
  /** Unload radius in chunks. Default 4. */
  readonly unloadRadius: number;
  /** Props per chunk via Poisson disk. Default 12. */
  readonly defaultPropCount: number;
}

const DEFAULT_OPTIONS: Required<WorldChunkOrchestratorOptions> = {
  chunkSize: 64,
  loadRadius: 2,
  unloadRadius: 4,
  defaultPropCount: 12,
};

export class WorldChunkOrchestrator {
  private readonly eventBus: EventBus<Record<string, unknown>>;
  private readonly opts: Required<WorldChunkOrchestratorOptions>;
  private spatialGrid: SpatialHashGrid3D;
  private readonly mobSpawner: AIMobSpawnerOrchestrator;
  private readonly stallService: PlayerTradeStallService;

  private readonly chunks = new Map<ChunkId, ChunkDef>();
  private readonly chunkStates = new Map<ChunkId, ChunkState>();
  private readonly chunkProps = new Map<ChunkId, PoissonPoint[]>();
  private readonly players = new Map<string, ActivePlayer>();
  private readonly playerChunk = new Map<string, ChunkId>();

  constructor(options: Partial<WorldChunkOrchestratorOptions>, eventBus?: EventBus<Record<string, unknown>>) {
    this.eventBus = eventBus ?? new EventBus<Record<string, unknown>>();
    this.opts = { ...DEFAULT_OPTIONS, ...options };
    this.spatialGrid = new SpatialHashGrid3D(this.opts.chunkSize);
    this.mobSpawner = new AIMobSpawnerOrchestrator({
      worldSeed: 0x12345678,
      cellSize: this.opts.chunkSize,
    });
    this.stallService = new PlayerTradeStallService(new GameplayTagSystem());
  }

  /** Subscribe to chunk events. Returns an unsubscribe function. */
  on<K extends string & keyof Record<string, unknown>>(
    event: K,
    cb: (payload: Record<string, unknown>) => void,
  ): () => void {
    return this.eventBus.on(event as any, cb as any);
  }

  /** Emit a chunk event. */
  emit(event: string, payload: Record<string, unknown>): void {
    this.eventBus.emit(event as any, payload as any);
  }

  /** Spatial hash grid for broadphase queries. */
  getGrid(): SpatialHashGrid3D {
    return this.spatialGrid;
  }

  /** Mob spawner for chunk mob population. */
  getMobSpawner(): AIMobSpawnerOrchestrator {
    return this.mobSpawner;
  }

  /** Stall service for hub trade stalls. */
  getStallService(): PlayerTradeStallService {
    return this.stallService;
  }

  /** Chunk size in metres. */
  get chunkSize(): number {
    return this.opts.chunkSize;
  }

  /** All chunk definitions. */
  get allChunks(): ReadonlyArray<ChunkDef> {
    return [...this.chunks.values()];
  }

  /** All active players. */
  get allPlayers(): ReadonlyArray<ActivePlayer> {
    return [...this.players.values()];
  }

  /** Register a chunk definition. */
  registerChunk(def: ChunkDef): void {
    this.chunks.set(def.id, def);
    this.chunkStates.set(def.id, 'unloaded');
    this.emit('chunk_registered', { chunkId: def.id, coord: def.coord });
  }

  /** Get a chunk definition. */
  getChunk(chunkId: ChunkId): ChunkDef | null {
    return this.chunks.get(chunkId) ?? null;
  }

  /** Get chunk state. */
  getChunkState(chunkId: ChunkId): ChunkState | null {
    return this.chunkStates.get(chunkId) ?? null;
  }

  /** Get all props in a chunk. */
  getChunkProps(chunkId: ChunkId): ReadonlyArray<PoissonPoint> {
    return this.chunkProps.get(chunkId) ?? [];
  }

  /** Coord → chunk id. */
  coordToChunkId(cx: number, cz: number): ChunkId {
    return `chunk_${cx}_${cz}`;
  }

  /** World position → chunk coord. */
  positionToCoord(x: number, z: number): ChunkCoord {
    const cx = Math.floor(x / this.opts.chunkSize);
    const cz = Math.floor(z / this.opts.chunkSize);
    return { x: cx, z: cz };
  }

  /** Chunk coord → world centre. */
  coordToCentre(cx: number, cz: number): { x: number; z: number } {
    return { x: cx * this.opts.chunkSize + this.opts.chunkSize * 0.5, z: cz * this.opts.chunkSize + this.opts.chunkSize * 0.5 };
  }

  /**
   * Main update call. Invoke every frame with player positions and monotonic
   * ms. Loads chunks within loadRadius, unloads beyond unloadRadius, spawns
   * mobs in active zones, and returns chunk state changes.
   */
  update(
    players: ReadonlyArray<{ id: string; x: number; y: number; z: number }>,
    nowMs: number,
  ): ReadonlyArray<{ chunkId: ChunkId; state: ChunkState }> {
    const changes: Array<{ chunkId: ChunkId; state: ChunkState }> = [];

    // Update player positions and track their chunks.
    const activeChunkCoords = new Set<string>();
    for (const p of players) {
      this.setPlayerPosition(p.id, p.x, p.y, p.z, nowMs);
      const coord = this.positionToCoord(p.x, p.z);
      activeChunkCoords.add(`${coord.x},${coord.z}`);
    }

    // Determine which chunks should be active.
    const wanted = new Set<string>();
    for (const coordStr of activeChunkCoords) {
      const [cx, cz] = coordStr.split(',').map(Number) as [number, number];
      for (let dz = -this.opts.loadRadius; dz <= this.opts.loadRadius; dz += 1) {
        for (let dx = -this.opts.loadRadius; dx <= this.opts.loadRadius; dx += 1) {
          wanted.add(`${cx + dx},${cz + dz}`);
        }
      }
    }

    // Load wanted chunks.
    for (const coordStr of wanted) {
      const [cx, cz] = coordStr.split(',').map(Number) as [number, number];
      const chunkId = this.coordToChunkId(cx, cz);
      const def = this.chunks.get(chunkId);
      if (!def) continue;

      const state = this.chunkStates.get(chunkId);
      if (state !== 'active' && state !== 'loading') {
        this.chunkStates.set(chunkId, 'loading');
        this.populateChunk(chunkId, def, nowMs);
        this.chunkStates.set(chunkId, 'active');
        changes.push({ chunkId, state: 'active' });
        this.emit('chunk_loaded', { chunkId, coord: def.coord, at: nowMs });
      }
    }

    // Unload chunks beyond unloadRadius.
    for (const [chunkId, state] of this.chunkStates) {
      if (state === 'unloaded') continue;
      const def = this.chunks.get(chunkId);
      if (!def) continue;

      const coord = def.coord;
      const dist = Math.max(
        Math.abs(coord.x - Math.floor(players[0]?.x ?? 0 / this.opts.chunkSize)),
        Math.abs(coord.z - Math.floor(players[0]?.z ?? 0 / this.opts.chunkSize)),
      );
      if (dist > this.opts.unloadRadius) {
        this.chunkStates.set(chunkId, 'unloaded');
        this.chunkProps.delete(chunkId);
        changes.push({ chunkId, state: 'unloaded' });
        this.emit('chunk_unloaded', { chunkId, coord: def.coord, at: nowMs });
      }
    }

    return changes;
  }

  /** Set a player's position and track their chunk. */
  setPlayerPosition(
    playerId: string,
    x: number,
    y: number,
    z: number,
    nowMs: number,
  ): void {
    const prevChunk = this.playerChunk.get(playerId);
    const coord = this.positionToCoord(x, z);
    const chunkId = this.coordToChunkId(coord.x, coord.z);

    this.players.set(playerId, { id: playerId, position: { x, y, z }, chunkCoord: coord });

    if (prevChunk !== chunkId) {
      if (prevChunk) {
        this.emit('player_left_chunk', { playerId, fromChunk: prevChunk, toChunk: chunkId, at: nowMs });
      }
      this.playerChunk.set(playerId, chunkId);
      this.emit('player_entered_chunk', { playerId, chunkId, at: nowMs });
    }
  }

  /** Get player chunk. */
  getPlayerChunk(playerId: string): ChunkId | null {
    return this.playerChunk.get(playerId) ?? null;
  }

  /** Get players in a chunk. */
  getPlayersInChunk(chunkId: ChunkId): ReadonlyArray<ActivePlayer> {
    return [...this.players.values()].filter((p) => this.playerChunk.get(p.id) === chunkId);
  }

  /** Get player count in a chunk. */
  getPlayerCountInChunk(chunkId: ChunkId): number {
    return this.getPlayersInChunk(chunkId).length;
  }

  /** Get chunk snapshot. */
  getChunkSnapshot(chunkId: ChunkId): ChunkSnapshot | null {
    const def = this.chunks.get(chunkId);
    if (!def) return null;
    const state = this.chunkStates.get(chunkId) ?? 'unloaded';
    const props = this.chunkProps.get(chunkId) ?? [];
    const mobCount = this.mobSpawner.mobCountInZone(def.spawnZoneId ?? '');
    const playerCount = this.getPlayerCountInChunk(chunkId);
    const hasStall = !!def.stallDef;
    return {
      id: def.id,
      coord: def.coord,
      state,
      propCount: props.length,
      mobCount,
      playerCount,
      hasStall,
    };
  }

  /** Get all chunk snapshots. */
  getAllChunkSnapshots(): ReadonlyArray<ChunkSnapshot> {
    return [...this.chunks.keys()].map((id) => this.getChunkSnapshot(id)).filter(Boolean) as ReadonlyArray<ChunkSnapshot>;
  }

  /** Raycast against terrain heightfield in a chunk. */
  raycastTerrain(
    chunkId: ChunkId,
    origin: { x: number; y: number; z: number },
    dir: { x: number; y: number; z: number },
    maxDistance: number,
  ): RaycastHit | null {
    const def = this.chunks.get(chunkId);
    if (!def) return null;
    return HeightfieldRaycaster.raycastHeightfield(origin, dir, maxDistance, def.terrainHeightSampler);
  }

  /** Sample terrain height at (x, z) in a chunk. */
  sampleTerrainHeight(chunkId: ChunkId, x: number, z: number): number | null {
    const def = this.chunks.get(chunkId);
    if (!def) return null;
    return def.terrainHeightSampler(x, z);
  }

  /** Populate a chunk with props via Poisson disk scatter. */
  private populateChunk(chunkId: ChunkId, def: ChunkDef, nowMs: number): void {
    const centre = this.coordToCentre(def.coord.x, def.coord.z);
    const props = poissonDiskScatter({
      width: this.opts.chunkSize,
      height: this.opts.chunkSize,
      radius: 3,
      maxPoints: this.opts.defaultPropCount,
      seedKind: 'chunk_prop',
      seedIndex: def.coord.x * 7919 + def.coord.z,
    });

    // Offset points to chunk world position.
    const worldProps: PoissonPoint[] = props.map((p) => ({
      x: centre.x + p.x,
      y: centre.z + p.y,
    }));

    this.chunkProps.set(chunkId, worldProps);
    this.emit('chunk_populated', { chunkId, propCount: worldProps.length, at: nowMs });

    // Spawn mobs if the chunk has a spawn zone.
    if (def.spawnZoneId) {
      this.mobSpawner.spawnZone(def.spawnZoneId, nowMs);
    }

    // Register stall if the chunk has one.
    if (def.stallDef) {
      this.stallService.registerStall(def.stallDef);
    }
  }

  /** Clear all chunks and players. */
  clear(): void {
    this.chunks.clear();
    this.chunkStates.clear();
    this.chunkProps.clear();
    this.players.clear();
    this.playerChunk.clear();
    this.spatialGrid = new SpatialHashGrid3D(this.opts.chunkSize);
  }
}
