import type { DeserializeSceneOptions, SceneSerializationSystem, SerializedSceneEntity } from '../editor/SceneSerializationSystem';
import type { SpatialGridSystem } from '../../2-systems/gameplay/systems/physics/SpatialGridSystem';
import type { TitanChunkAsset } from './TitanContentPipeline';
import { buildChunkAssetId, compareSerializedEntities } from './TitanContentPipelineUtils';

interface TitanChunkLoadResult {
  recreated: number;
  entityIds: string[];
}

export class TitanChunkSerializer {
  constructor(
    private readonly sceneSerializationSystem: SceneSerializationSystem,
    private readonly spatialGridSystem: SpatialGridSystem | null,
  ) {}

  serializeWorldChunks(worldId: string): { chunks: TitanChunkAsset[]; unassigned: SerializedSceneEntity[] } {
    const entries = this.sceneSerializationSystem.serializeEntities();
    if (!this.spatialGridSystem) {
      return { chunks: [], unassigned: entries };
    }

    const chunkEntries = new Map<string, SerializedSceneEntity[]>();
    const unassigned: SerializedSceneEntity[] = [];

    for (const entry of entries) {
      const cellId = this.spatialGridSystem.getCellForEntity(entry.sourceEntityId);
      if (!cellId) {
        unassigned.push(entry);
        continue;
      }
      const bucket = chunkEntries.get(cellId) ?? [];
      bucket.push(entry);
      chunkEntries.set(cellId, bucket);
    }

    const savedAt = Engine.time.now();
    const chunks: TitanChunkAsset[] = [];

    for (const [cellId, serializedEntities] of chunkEntries.entries()) {
      const cell = this.spatialGridSystem.getCell(cellId);
      if (!cell) {
        unassigned.push(...serializedEntities);
        continue;
      }
      chunks.push({
        format: 'titan-chunk-v1',
        version: 1,
        id: buildChunkAssetId(worldId, cellId),
        worldId,
        cellId,
        savedAt,
        bounds: { ...cell.bounds },
        entities: [...serializedEntities].sort(compareSerializedEntities),
      });
    }

    chunks.sort((left, right) => left.cellId.localeCompare(right.cellId));
    unassigned.sort(compareSerializedEntities);
    return { chunks, unassigned };
  }

  loadChunk(chunk: TitanChunkAsset, options: DeserializeSceneOptions): TitanChunkLoadResult {
    return this.sceneSerializationSystem.deserializeEntities(chunk.entities, options);
  }
}
