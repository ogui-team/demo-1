import type { SavedEntity, SavedWorldState } from '../../1-kernel/core/SaveLoadManager';
import type { SerializedSceneEntity } from '../editor/SceneSerializationSystem';
import type { PrefabDefinition } from '../../2-systems/gameplay/systems/spawning/PrefabSystem';
import type { SpatialCellBounds, SpatialGridSystem } from '../../2-systems/gameplay/systems/physics/SpatialGridSystem';
import type { Vector3 } from '@engine/1-kernel/core/public-api';
import { resolvePrefabVisualSource } from '@engine/2-systems/gameplay/systems/assets/PrefabVisualSource';

export function buildWorldStorageKey(name: string): string {
  return `titan_world_${name}`;
}

export function buildWorldAssetId(name: string): string {
  return `world:${name}`;
}

export function buildChunkAssetId(worldId: string, cellId: string): string {
  return `chunk:${worldId}:${cellId}`;
}

export function collectProceduralCellIds(bundle: { proceduralWorld?: { generatedCellIds?: string[]; chunkOverrides?: { cellId: string }[] } } | null): string[] {
  if (!bundle?.proceduralWorld) {
    return [];
  }
  const cellIds = new Set<string>(bundle.proceduralWorld.generatedCellIds ?? []);
  for (const override of bundle.proceduralWorld.chunkOverrides ?? []) {
    cellIds.add(override.cellId);
  }
  return [...cellIds].sort();
}

export function resolveCellBounds(
  spatialGridSystem: SpatialGridSystem | null,
  cellId: string,
  bundleId: string,
): SpatialCellBounds {
  const existing = spatialGridSystem?.getCell(cellId);
  if (existing) {
    return { ...existing.bounds };
  }
  const cellSize = spatialGridSystem?.getCellSize() ?? 64;
  const [rawX, rawZ] = cellId.split(':');
  const cellX = Number(rawX);
  const cellZ = Number(rawZ);
  const x = Number.isFinite(cellX) ? cellX : 0;
  const z = Number.isFinite(cellZ) ? cellZ : 0;
  void bundleId;
  return {
    minX: x * cellSize,
    maxX: (x + 1) * cellSize,
    minZ: z * cellSize,
    maxZ: (z + 1) * cellSize,
  };
}

export function parseChunkWorldId(chunkId: string): string {
  const match = /^chunk:([^:]+):/.exec(chunkId);
  return match?.[1] ?? 'runtime';
}

export function parseChunkCellId(chunkId: string): string | null {
  const match = /^chunk:[^:]+:(.+)$/.exec(chunkId);
  return match?.[1] ?? null;
}

export function sanitizeChunkCellId(cellId: string): string {
  return `chunk_${cellId.replace(/:/g, '_')}`;
}

export function compareSerializedEntities(left: SerializedSceneEntity, right: SerializedSceneEntity): number {
  return [
    left.kind.localeCompare(right.kind),
    (left.prefabId ?? '').localeCompare(right.prefabId ?? ''),
    left.entityType.localeCompare(right.entityType),
    left.transform.position.x - right.transform.position.x,
    left.transform.position.y - right.transform.position.y,
    left.transform.position.z - right.transform.position.z,
  ].find((value) => value !== 0) ?? 0;
}

export function isTitanWorldAsset(value: unknown): value is { format?: unknown } {
  return typeof value === 'object'
    && value !== null
    && (value as { format?: unknown }).format === 'titan-world-v1';
}

export function countWorldEntities(world: { unassignedEntities: unknown[]; chunkManifest: { entityCount: number }[] }): number {
  return world.unassignedEntities.length + world.chunkManifest.reduce((total, chunk) => total + chunk.entityCount, 0);
}

export function createSavedWorldInfo(world: {
  format: string;
  savedAt: number;
  unassignedEntities: unknown[];
  chunks: { entities: unknown[] }[];
  engineState?: Record<string, any>;
  systemData?: Record<string, unknown>;
  settings?: any;
}): SavedWorldState {
  return {
    version: world.format,
    timestamp: world.savedAt,
    entities: flattenWorldEntities(world),
    engineState: world.engineState as Record<string, any> | undefined,
    systemData: world.systemData as Record<string, unknown> | undefined,
    settings: (world.settings as SavedWorldState['settings']) ?? {
      fog: { density: 0.02, color: 0x000000, enabled: true },
      lighting: { ambientIntensity: 0.5, directionalIntensity: 1.0 },
      camera: { position: { x: 0, y: 5, z: 10 }, rotation: { x: 0, y: 0, z: 0 }, fov: 60 },
      atmosphericEffects: {},
      mode: 'normal',
    },
  };
}

export function flattenWorldEntities(world: { unassignedEntities: unknown[]; chunks: { entities: unknown[] }[] }): SavedEntity[] {
  const entries = [...world.unassignedEntities, ...world.chunks.flatMap((chunk) => chunk.entities)];
  return entries.map((entry, index) => ({
    id: (entry as { sourceEntityId?: string }).sourceEntityId || `serialized-${index}`,
    type: (entry as { entityType: string }).entityType,
    active: true,
    transform: {
      position: (entry as { transform: { position: Vector3 } }).transform.position,
      rotation: (entry as { transform: { rotation: Vector3 } }).transform.rotation,
      scale: (entry as { transform: { scale: Vector3 } }).transform.scale,
    },
    components: { ...((entry as { components?: Record<string, unknown> }).components ?? {}) },
  }));
}

export function derivePrefabCategory(prefab: PrefabDefinition): string {
  const category = prefab.metadata?.editorMetadata?.category as string | undefined;
  if (category) return category;
  if (prefab.pickup) return 'Pickups';
  if (prefab.entityType.includes('player')) return 'Characters';
  if (prefab.entityType.includes('tree') || prefab.entityType.includes('rock') || prefab.entityType.includes('light')) return 'World';
  if (prefab.tags?.includes('castle') || prefab.tags?.includes('dungeon') || prefab.tags?.includes('vegetation')) return 'Environment';
  return 'Gameplay';
}

export function derivePrefabGlyph(prefab: PrefabDefinition): string {
  if (prefab.pickup) return '◌';
  if (prefab.entityType.includes('player')) return '▲';
  if (prefab.entityType.includes('tree')) return '♣';
  if (prefab.entityType.includes('rock')) return '◆';
  if (prefab.entityType.includes('light')) return '✦';
  return '□';
}

export function derivePrefabColor(prefab: PrefabDefinition): string {
  const color = prefab.color ?? 0x9aa7b3;
  return `#${color.toString(16).padStart(6, '0')}`;
}

export function buildPrefabDescription(prefab: PrefabDefinition): string {
  const parts = [prefab.entityType];
  const runtimeMetadata = prefab.metadata?.runtimeMetadata ?? {};
  if (runtimeMetadata.affinities) {
    const biomeList = Array.isArray(runtimeMetadata.affinities)
      ? runtimeMetadata.affinities.join(', ')
      : String(runtimeMetadata.affinities);
    parts.push(`affinities: ${biomeList}`);
  }
  if (prefab.assetKey) {
    parts.push(`asset ${prefab.assetKey}`);
  }
  if (prefab.pickup) {
    parts.push('pickup');
  }
  return parts.join(' · ');
}

export function buildPrefabRenderData(prefab: PrefabDefinition): {
  meshType: string;
  color: number;
  geometry: Record<string, unknown>;
} {
  const visual = resolvePrefabVisualSource(prefab);
  const color = prefab.color ?? 0xffffff;
  switch (visual.kind) {
    case 'model':
      return {
        meshType: 'custom',
        color,
        geometry: { assetKey: visual.assetKey ?? '' },
      };
    case 'composite':
      return {
        meshType: 'composite',
        color,
        geometry: { compositeParts: visual.compositeParts },
      };
    default:
      return {
        meshType: 'box',
        color,
        geometry: { width: 1, height: 1, depth: 1 },
      };
  }
}

export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function humanizeId(value: string): string {
  return value
    .split(/[_\-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}
