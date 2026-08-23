import { gameBus, type Entity, type EntityManager, type GameEvents, type Vector3 } from '@engine/1-kernel/core/public-api';
import type { TitanChunkAsset, TitanWorldAsset } from './TitanContentPipeline';
import type { DeserializeSceneOptions } from '../editor/SceneSerializationSystem';
import type { PrefabSystem } from '../../2-systems/gameplay/systems/PrefabSystem';
import type { SpatialGridSystem } from '../../2-systems/gameplay/systems/SpatialGridSystem';
import { getAssetFromRegistry as getAsset } from '../../2-systems/gameplay/systems/AssetRegistry';
import { setEntityRuntimeLifecycleState } from '../../2-systems/gameplay/systems/RuntimeLifecycle';
import type { RuntimeEventSink } from '../runtime/RuntimeEventQueue';
import { NullRuntimeDeterminismTraceSink, type RuntimeDeterminismTraceSink } from '../runtime/RuntimeSimulationContracts';
import { parseChunkWorldId, parseChunkCellId } from './TitanContentPipelineUtils';

interface TitanChunkLoadResult {
  recreated: number;
  entityIds: string[];
}

export class TitanStreamingSystem {
  private readonly loadedChunks = new Map<string, string[]>();
  private world: TitanWorldAsset | null = null;
  private timer = 0;
  private lastQueueSize = 0;
  private runtimeEventSink: RuntimeEventSink | null = null;
  private runtimeTraceSink: RuntimeDeterminismTraceSink = NullRuntimeDeterminismTraceSink;

  constructor(
    private readonly chunkSerializer: { loadChunk(chunk: TitanChunkAsset, options: DeserializeSceneOptions): TitanChunkLoadResult },
    private readonly entityManager: EntityManager,
    private readonly getFocusPosition: () => Vector3 | null,
    private readonly spatialGridSystem: SpatialGridSystem | null,
    private readonly prefabSystem: PrefabSystem,
    private readonly loadRadiusCells: number,
    private readonly streamingInterval: number,
  ) {}

  setWorld(world: TitanWorldAsset | null, options: DeserializeSceneOptions = {}): TitanChunkLoadResult {
    this.unloadAll();
    this.world = world;
    if (!world) {
      return { recreated: 0, entityIds: [] };
    }
    return this.loadVisibleChunks(options);
  }

  update(dt: number, options: DeserializeSceneOptions = {}): void {
    if (!this.world) return;
    this.timer += dt;
    if (this.timer < this.streamingInterval) return;
    this.timer = 0;
    this.loadVisibleChunks(options);
  }

  getLoadedChunkIds(): string[] {
    return [...this.loadedChunks.keys()].sort();
  }

  setRuntimeEventSink(runtimeEventSink: RuntimeEventSink | null): void {
    this.runtimeEventSink = runtimeEventSink;
  }

  setRuntimeDeterminismTraceSink(runtimeTraceSink: RuntimeDeterminismTraceSink): void {
    this.runtimeTraceSink = runtimeTraceSink;
  }

  forEachLoadedChunkCell(visitor: (cellId: string, chunkId: string) => void): void {
    for (const chunkId of this.loadedChunks.keys()) {
      const chunkCellId = parseChunkCellId(chunkId);
      if (!chunkCellId) {
        continue;
      }
      visitor(chunkCellId, chunkId);
    }
  }

  getQueueSize(): number {
    return this.lastQueueSize;
  }

  unloadAll(): void {
    for (const chunkId of [...this.loadedChunks.keys()]) {
      this.unloadChunk(chunkId);
    }
    this.loadedChunks.clear();
  }

  private loadVisibleChunks(options: DeserializeSceneOptions): TitanChunkLoadResult {
    if (!this.world || !this.spatialGridSystem) {
      return { recreated: 0, entityIds: [] };
    }

    const focus = this.getFocusPosition();
    if (!focus) {
      return { recreated: 0, entityIds: [] };
    }

    const cellSize = this.spatialGridSystem.getCellSize();
    const baseX = Math.floor(focus.x / cellSize);
    const baseZ = Math.floor(focus.z / cellSize);
    const desiredCells = new Set<string>();

    for (let offsetX = -this.loadRadiusCells; offsetX <= this.loadRadiusCells; offsetX += 1) {
      for (let offsetZ = -this.loadRadiusCells; offsetZ <= this.loadRadiusCells; offsetZ += 1) {
        desiredCells.add(`${baseX + offsetX}:${baseZ + offsetZ}`);
      }
    }

    let recreated = 0;
    const entityIds: string[] = [];
    let pendingTransitions = 0;

    for (const chunkInfo of this.world.chunkManifest) {
      const shouldBeLoaded = desiredCells.has(chunkInfo.cellId);
      const isLoaded = this.loadedChunks.has(chunkInfo.id);
      if (shouldBeLoaded !== isLoaded) {
        pendingTransitions += 1;
      }

      if (!desiredCells.has(chunkInfo.cellId)) {
        this.unloadChunk(chunkInfo.id);
        continue;
      }
      if (this.loadedChunks.has(chunkInfo.id)) {
        continue;
      }

      const chunk = getAsset<TitanChunkAsset>(chunkInfo.id);
      if (!chunk) {
        continue;
      }

      const result = this.chunkSerializer.loadChunk(chunk, options);
      this.loadedChunks.set(chunkInfo.id, result.entityIds);

      for (const entityId of result.entityIds) {
        const entity = this.entityManager.getEntity(entityId);
        if (!entity) continue;
        setEntityRuntimeLifecycleState(entity, 'loaded', {
          chunkId: chunkInfo.cellId,
          reason: 'chunk_loaded',
        });
      }

      recreated += result.recreated;
      entityIds.push(...result.entityIds);
      gameBus.emit('stateMutation', {
        source: 'titanStreamingSystem',
        path: `content.chunks.${chunkInfo.cellId}`,
        changedCount: result.recreated,
      });
      this.emitRuntimeEvent('CHUNK_LOADED', {
        worldId: chunk.worldId,
        chunkId: chunk.id,
        cellId: chunk.cellId,
        entityIds: [...result.entityIds],
        recreated: result.recreated,
        timestamp: Engine.time.now(),
      }, { chunkId: chunk.cellId });
      this.runtimeTraceSink.recordChunkLifecycle('loaded', {
        worldId: chunk.worldId,
        chunkId: chunk.id,
        cellId: chunk.cellId,
        entityCount: result.entityIds.length,
      } as never);
    }

    this.lastQueueSize = pendingTransitions;

    for (const chunkId of [...this.loadedChunks.keys()]) {
      const manifest = this.world.chunkManifest.find((entry) => entry.id === chunkId);
      if (manifest && !desiredCells.has(manifest.cellId)) {
        this.unloadChunk(chunkId);
      }
    }

    return { recreated, entityIds };
  }

  private unloadChunk(chunkId: string): void {
    const entityIds = this.loadedChunks.get(chunkId);
    if (!entityIds) {
      return;
    }

    const worldId = parseChunkWorldId(chunkId);
    const cellId = parseChunkCellId(chunkId) ?? chunkId;
    this.runtimeEventSink?.clearChunk(cellId);

    for (const entityId of entityIds) {
      const entity = this.entityManager.getEntity(entityId);
      if (!entity) {
        continue;
      }
      setEntityRuntimeLifecycleState(entity, 'streamingOut', {
        chunkId,
        reason: 'chunk_unload',
      });
      if (entity.hasComponent('prefab')) {
        this.prefabSystem.remove(entity.id);
        continue;
      }
      this.entityManager.destroyEntity(entity);
    }

    this.loadedChunks.delete(chunkId);
    this.emitRuntimeEvent('CHUNK_UNLOADED', {
      worldId,
      chunkId,
      cellId,
      entityCount: entityIds.length,
      timestamp: Engine.time.now(),
    }, { chunkId: cellId });
    this.runtimeTraceSink.recordChunkLifecycle('unloaded', {
      worldId,
      chunkId,
      cellId,
      entityCount: entityIds.length,
    } as never);
  }

  private emitRuntimeEvent(
    type: 'CHUNK_LOADED' | 'CHUNK_UNLOADED',
    payload: GameEvents['CHUNK_LOADED'] | GameEvents['CHUNK_UNLOADED'],
    options: { chunkId?: string | null } = {},
  ): void {
    if (this.runtimeEventSink) {
      this.runtimeEventSink.enqueue(type, payload, options);
      return;
    }

    gameBus.emit(type, payload as never);
  }
}
