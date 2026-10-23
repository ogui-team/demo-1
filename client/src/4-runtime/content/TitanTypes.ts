import type { PrefabDefinition } from '../../2-systems/gameplay/systems/spawning/PrefabSystem';
import type { SpatialCellBounds } from '../../2-systems/gameplay/systems/physics/SpatialGridSystem';
import type { SerializedSceneEntity } from '../editor/SceneSerializationSystem';
import type { SavedWorldState } from '../../1-kernel/core/SaveLoadManager';
import type { TitanWorldProductionSnapshot, TitanWorldProductionState } from './TitanWorldProductionRuntime';
import type { WorldProductionBundle, WorldModManifest } from '@shared/contracts';

export interface TitanPrefabAsset {
  format: 'titan-prefab-v1';
  version: 1;
  id: string;
  savedAt: number;
  source: 'builtin' | 'runtime';
  definition: PrefabDefinition;
}

export interface TitanChunkAsset {
  format: 'titan-chunk-v1';
  version: 1;
  id: string;
  worldId: string;
  cellId: string;
  savedAt: number;
  bounds: SpatialCellBounds;
  entities: SerializedSceneEntity[];
}

export interface TitanChunkManifestEntry {
  id: string;
  cellId: string;
  path: string;
  bounds: SpatialCellBounds;
  entityCount: number;
}

export interface TitanWorldAsset {
  format: 'titan-world-v1';
  version: 1;
  id: string;
  savedAt: number;
  settings: SavedWorldState['settings'];
  engineState?: Record<string, any>;
  systemData?: Record<string, unknown>;
  unassignedEntities: SerializedSceneEntity[];
  chunkManifest: TitanChunkManifestEntry[];
  chunks: TitanChunkAsset[];
  productionSync?: TitanWorldProductionSnapshot;
  productionBundles?: WorldProductionBundle[];
  productionBundleIds?: string[];
  productionState?: TitanWorldProductionState;
}

export interface TitanModPackage {
  manifest: WorldModManifest;
  prefabs?: TitanPrefabAsset[];
  bundles?: WorldProductionBundle[];
}
