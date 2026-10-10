import * as THREE from 'three';
import { type Entity, type Vector3 } from '@engine/1-kernel/core/public-api';
import type { MaterialManager } from '../../2-systems/gameplay/systems/assets/MaterialManager';
import type { PrefabDefinition } from '../../2-systems/gameplay/systems/spawning/PrefabSystem';
import type { SpatialCellBounds } from '../../2-systems/gameplay/systems/physics/SpatialGridSystem';
import type { SerializedSceneEntity } from '../editor/SceneSerializationSystem';
import type {
  BiomeSpawnTableEntry,
  CinematicCueDefinition,
  CoopRuntimeDefinition,
  PrefabEditorMetadata,
  PrefabRuntimeMetadata,
  RuntimeAuthoringDefinition,
  RuntimePrefabVariantDefinition,
  WorldBounds2D,
  WorldProductionGeneratedState,
  WorldProductionRuntimeState,
  WorldProductionSyncPayload,
  WorldProductionTransientState,
} from '@shared/contracts';
import {
  buildWorldProductionBundleDependencyGraph,
  computeWorldProductionContentHash,
  createDefaultProductionAuthorityPolicy,
  createEmptyWorldProductionGeneratedState,
  createEmptyWorldProductionReplayJournal,
  createEmptyWorldProductionTransientState,
  createDeterministicRandom,
  createDeterministicSeed,
  pickWeightedEntry,
} from '@shared/contracts';

export function createEmptyProductionState(): WorldProductionRuntimeState {
  return createEmptyRuntimeState();
}

export function createEmptyGeneratedState(): WorldProductionGeneratedState {
  return {
    ...createEmptyWorldProductionGeneratedState(),
    authorityRole: 'server',
    authorityPolicy: createDefaultProductionAuthorityPolicy(),
    replayJournal: createEmptyWorldProductionReplayJournal(),
  };
}

export function createEmptyRuntimeState(): WorldProductionTransientState {
  return createEmptyWorldProductionTransientState();
}

export function mergeAuthoring(
  current: RuntimeAuthoringDefinition | null,
  next: RuntimeAuthoringDefinition,
): RuntimeAuthoringDefinition {
  const merged: RuntimeAuthoringDefinition = {
    ...(current ?? {}),
    ...clonePlain(next),
    liveEditableChunkIds: mergeUniqueStrings(current?.liveEditableChunkIds, next.liveEditableChunkIds),
    prefabVariants: mergePrefabVariants(current?.prefabVariants, next.prefabVariants),
    batchProfiles: mergeBatchProfiles(current?.batchProfiles, next.batchProfiles),
    assetTags: { ...(current?.assetTags ?? {}), ...(next.assetTags ?? {}) },
  };
  return merged;
}

export function mergePrefabVariants(
  current: RuntimeAuthoringDefinition['prefabVariants'],
  next: RuntimeAuthoringDefinition['prefabVariants'],
): RuntimeAuthoringDefinition['prefabVariants'] {
  const variants = new Map<string, RuntimePrefabVariantDefinition>();
  for (const variant of current ?? []) {
    variants.set(variant.id, clonePlain(variant));
  }
  for (const variant of next ?? []) {
    variants.set(variant.id, clonePlain(variant));
  }
  return [...variants.values()];
}

export function mergeBatchProfiles(
  current: RuntimeAuthoringDefinition['batchProfiles'],
  next: RuntimeAuthoringDefinition['batchProfiles'],
): RuntimeAuthoringDefinition['batchProfiles'] {
  const profiles = new Map<string, NonNullable<RuntimeAuthoringDefinition['batchProfiles']>[number]>();
  for (const profile of current ?? []) {
    profiles.set(profile.id, clonePlain(profile));
  }
  for (const profile of next ?? []) {
    profiles.set(profile.id, clonePlain(profile));
  }
  return [...profiles.values()];
}

export function matchesMaterialLayer(entity: Entity, layer: { entityTypes?: string[]; prefabIds?: string[]; tags?: string[] }): boolean {
  if (layer.entityTypes?.length && !layer.entityTypes.includes(entity.type)) {
    return false;
  }
  const prefabName = resolveEntityPrefabName(entity);
  if (layer.prefabIds?.length && (!prefabName || !layer.prefabIds.includes(prefabName))) {
    return false;
  }
  if (layer.tags?.length) {
    const tags = resolveEntityTags(entity, prefabName);
    return layer.tags.some((tag) => tags.has(tag));
  }
  return true;
}

export function resolveEntityPrefabName(entity: Entity): string | null {
  const prefabData = entity.getComponent('prefab')?.data as { prefabName?: string } | undefined;
  return typeof prefabData?.prefabName === 'string' ? prefabData.prefabName : null;
}

export function resolveEntityTags(entity: Entity, prefabName: string | null): Set<string> {
  const tags = new Set<string>();
  const entityTags = entity.getComponent('tags')?.data as { values?: unknown } | undefined;
  const rawValues = entityTags?.values;
  const values: unknown[] = Array.isArray(rawValues) ? rawValues : [];
  for (const tag of values) {
    if (typeof tag === 'string') {
      tags.add(tag);
    }
  }
  const prefabTags = entity.getComponent('prefab')?.data?.tags as string[] | undefined;
  if (Array.isArray(prefabTags)) {
    for (const tag of prefabTags) {
      if (typeof tag === 'string') {
        tags.add(tag);
      }
    }
  }
  if (prefabName) {
    tags.add(prefabName);
  }
  tags.add(entity.type);
  return tags;
}

export function applyMaterialLayer(mesh: THREE.Object3D, layer: any, materialManager: MaterialManager): void {
  if (layer.profileId) {
    materialManager.applyProfile(mesh, layer.profileId);
  }
  mesh.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) {
      return;
    }
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      if ('color' in material && layer.tint !== undefined) {
        (material as THREE.MeshStandardMaterial).color.setHex(layer.tint);
      }
      if ('emissive' in material && layer.emissive !== undefined) {
        (material as THREE.MeshStandardMaterial).emissive.setHex(layer.emissive);
      }
      if ('opacity' in material && layer.opacity !== undefined) {
        material.transparent = layer.opacity < 1;
        material.opacity = layer.opacity;
      }
      if ('wireframe' in material && layer.wireframe !== undefined) {
        material.wireframe = layer.wireframe;
      }
      if ('side' in material && layer.doubleSided) {
        material.side = THREE.DoubleSide;
      }
      material.needsUpdate = true;
    }
  });
}

export function animateMaterialLayer(mesh: THREE.Object3D, layer: any, timeSeconds: number): void {
  if (layer.emissivePulseHz === undefined && layer.dissolveAmount === undefined) {
    return;
  }

  mesh.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) {
      return;
    }
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    for (const material of materials) {
      const pulse = layer.emissivePulseHz !== undefined
        ? 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(timeSeconds * Math.PI * 2 * layer.emissivePulseHz))
        : 1;
      if ('emissiveIntensity' in material && layer.emissivePulseHz !== undefined) {
        (material as THREE.MeshStandardMaterial).emissiveIntensity = pulse;
      }
      if ('opacity' in material && layer.dissolveAmount !== undefined) {
        material.transparent = true;
        material.opacity = Math.max(0.08, 1 - layer.dissolveAmount * (0.5 + 0.5 * Math.sin(timeSeconds * Math.PI)));
      }
      material.needsUpdate = true;
    }
  });
}

export function createProceduralPrefabEntity(
  cellId: string,
  index: number,
  countIndex: number,
  entry: BiomeSpawnTableEntry,
  bounds: SpatialCellBounds,
  random: () => number,
): SerializedSceneEntity {
  const position = randomPosition(bounds, random);
  const isEnemyPopulationZone = !entry.prefabId && Boolean(entry.enemyType);
  return {
    sourceEntityId: `procedural:${cellId}:${index}:${countIndex}`,
    kind: isEnemyPopulationZone ? 'entity' : 'prefab',
    entityType: isEnemyPopulationZone ? 'TitanEnemyPopulationZone' : entry.prefabId ?? 'procedural_prefab',
    prefabId: entry.prefabId ?? null,
    authority: 'local',
    transform: {
      position,
      rotation: {
        x: 0,
        y: random() * Math.PI * 2,
        z: 0,
      },
      scale: { x: 1, y: 1, z: 1 },
    },
    components: isEnemyPopulationZone
      ? {
        enemySpawner: {
          zone: `titan:${cellId}:${index}`,
          maxAlive: Math.max(1, Math.min(24, entry.maxCount ?? entry.minCount ?? 1)),
          spawnRadius: Math.max(2, Math.min(18, entry.maxSpacing ?? 8)),
          spawnIntervalSec: Math.max(2, Math.min(30, entry.minSpacing ?? 4)),
          hideInPlay: true,
          spatialDormancy: true,
          enemyPool: [{
            enemyType: entry.enemyType,
            variantId: entry.enemyVariantId,
          }],
        },
        editorPlacement: {
          serialize: true,
          kind: 'entity',
          entityType: 'TitanEnemyPopulationZone',
          authority: 'local',
        },
      }
      : {},
  };
}

export function randomPosition(bounds: SpatialCellBounds, random: () => number): Vector3 {
  return {
    x: lerp(bounds.minX, bounds.maxX, random()),
    y: 0,
    z: lerp(bounds.minZ, bounds.maxZ, random()),
  };
}

export function jitterAround(anchor: Vector3, minDistance: number, maxDistance: number, random: () => number): Vector3 {
  const angle = random() * Math.PI * 2;
  const distance = lerp(minDistance, maxDistance, random());
  return {
    x: anchor.x + Math.cos(angle) * distance,
    y: anchor.y,
    z: anchor.z + Math.sin(angle) * distance,
  };
}

export function resolveChunkOwner(
  policy: NonNullable<CoopRuntimeDefinition['chunkOwnerPolicy']>,
  cellId: string,
  index: number,
  playerIds: string[],
  playerPositions?: Record<string, Vector3>,
): string {
  switch (policy) {
    case 'lowest-player-id':
      return playerIds[0] ?? 'host';
    case 'round-robin':
      return playerIds[index % playerIds.length] ?? playerIds[0] ?? 'host';
    case 'nearest-player': {
      const center = parseCellCenter(cellId);
      let bestPlayerId = playerIds[0] ?? 'host';
      let bestDistance = Number.POSITIVE_INFINITY;
      for (const playerId of playerIds) {
        const position = playerPositions?.[playerId];
        if (!position) {
          continue;
        }
        const distance = squaredDistanceXZ(position, center);
        if (distance < bestDistance) {
          bestDistance = distance;
          bestPlayerId = playerId;
        }
      }
      return bestPlayerId;
    }
    case 'host':
    default:
      return playerIds[0] ?? 'host';
  }
}

export function parseCellCenter(cellId: string): Vector3 {
  const [rawX, rawZ] = cellId.split(':');
  const x = Number(rawX);
  const z = Number(rawZ);
  return {
    x: Number.isFinite(x) ? x : 0,
    y: 0,
    z: Number.isFinite(z) ? z : 0,
  };
}

export function pointInBounds(position: Vector3, bounds: WorldBounds2D): boolean {
  return position.x >= bounds.minX
    && position.x <= bounds.maxX
    && position.z >= bounds.minZ
    && position.z <= bounds.maxZ;
}

export function getBoundsCenter(bounds: SpatialCellBounds): Vector3 {
  return {
    x: (bounds.minX + bounds.maxX) / 2,
    y: 0,
    z: (bounds.minZ + bounds.maxZ) / 2,
  };
}

export function squaredDistanceXZ(left: Vector3, right: Vector3): number {
  const dx = left.x - right.x;
  const dz = left.z - right.z;
  return dx * dx + dz * dz;
}

export function migrateLegacyVariantMetadata(metadata: Record<string, unknown>): {
  runtimeMetadata: Partial<PrefabRuntimeMetadata>;
  editorMetadata: Partial<PrefabEditorMetadata>;
} {
  const runtimeMetadata: Record<string, unknown> = {};
  const editorMetadata: Record<string, unknown> = {};
  const legacyRuntimeKeys = new Set([
    'biomeCompatibility',
    'audioSurfaceType',
    'streamingCost',
    'gpuInstancing',
    'renderCompatibility',
    'destruction',
    'traversal',
    'collisionClass',
    'aiMetadata',
    'gameplay',
    'materialAffinity',
    'encounterAffinity',
    'surfaceTypes',
    'affinities',
    'traits',
    'navigationFlags',
  ]);
  const legacyEditorKeys = new Set(['category', 'displayName', 'description', 'iconKey', 'tags']);

  for (const key of Object.keys(metadata)) {
    const value = metadata[key];
    if (legacyRuntimeKeys.has(key)) {
      runtimeMetadata[key] = value;
      continue;
    }
    if (legacyEditorKeys.has(key)) {
      editorMetadata[key] = value;
      continue;
    }
    if (key === 'runtimeMetadata' && typeof value === 'object' && value !== null) {
      Object.assign(runtimeMetadata, value as Record<string, unknown>);
      continue;
    }
    if (key === 'editorMetadata' && typeof value === 'object' && value !== null) {
      Object.assign(editorMetadata, value as Record<string, unknown>);
      continue;
    }
  }

  return {
    runtimeMetadata: runtimeMetadata as Partial<PrefabRuntimeMetadata>,
    editorMetadata: editorMetadata as Partial<PrefabEditorMetadata>,
  };
}

export function computeHash(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function stableStringify(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

export function mergeRuntimeMetadata(
  base?: PrefabRuntimeMetadata | null,
  variant?: Partial<PrefabRuntimeMetadata> | null,
): PrefabRuntimeMetadata | undefined {
  if (!base && !variant) return undefined;
  return {
    surfaceTypes: mergeUniqueStrings(base?.surfaceTypes, variant?.surfaceTypes),
    affinities: mergeUniqueStrings(base?.affinities, variant?.affinities),
    traits: mergeUniqueStrings(base?.traits, variant?.traits),
    navigationFlags: mergeUniqueStrings(base?.navigationFlags, variant?.navigationFlags),
    streamingCost: variant?.streamingCost ?? base?.streamingCost,
    encounterAffinity: mergeUniqueStrings(base?.encounterAffinity, variant?.encounterAffinity),
    materialAffinity: mergeUniqueStrings(base?.materialAffinity, variant?.materialAffinity),
    audioSurfaceType: variant?.audioSurfaceType ?? base?.audioSurfaceType,
    gpuInstancing: variant?.gpuInstancing ?? base?.gpuInstancing,
    renderCompatibility: mergeUniqueStrings(base?.renderCompatibility, variant?.renderCompatibility),
    destruction: variant?.destruction ?? base?.destruction,
    traversal: variant?.traversal ?? base?.traversal,
    collisionClass: variant?.collisionClass ?? base?.collisionClass,
    aiMetadata: variant?.aiMetadata ?? base?.aiMetadata,
    gameplay: variant?.gameplay ?? base?.gameplay,
  };
}

export function mergeEditorMetadata(
  base?: PrefabEditorMetadata | null,
  variant?: Partial<PrefabEditorMetadata> | null,
): PrefabEditorMetadata | undefined {
  if (!base && !variant) return undefined;
  return {
    category: variant?.category ?? base?.category,
    displayName: variant?.displayName ?? base?.displayName,
    description: variant?.description ?? base?.description,
    iconKey: variant?.iconKey ?? base?.iconKey,
    tags: mergeUniqueStrings(base?.tags, variant?.tags),
  };
}

export function normalizeTags(tags: (string | undefined | null)[] | undefined): string[] {
  const normalized: Set<string> = new Set();
  for (const tag of tags ?? []) {
    if (typeof tag !== 'string') continue;
    const clean = tag.trim().toLowerCase().replace(/\s+/g, '_');
    if (clean) normalized.add(clean);
  }
  return [...normalized].sort();
}

export function computePrefabHash(prefab: PrefabDefinition): string {
  const payload = {
    name: prefab.name,
    entityType: prefab.entityType,
    assetKey: prefab.assetKey,
    color: prefab.color,
    networked: prefab.networked,
    spawnWeight: prefab.spawnWeight,
    minSpacing: prefab.minSpacing,
    maxDrawDistance: prefab.maxDrawDistance,
    collider: prefab.collider,
    pickup: prefab.pickup,
    interactable: prefab.interactable,
    components: prefab.components,
    tags: normalizeTags(prefab.tags),
    metadata: prefab.metadata?.runtimeMetadata ?? {},
    children: prefab.children?.map((child) => ({ ...child, contentHash: undefined })),
  };
  return computeHash(stableStringify(payload));
}

export function mergePrefabComponents(
  current: PrefabDefinition['components'],
  next: RuntimePrefabVariantDefinition['components'],
): PrefabDefinition['components'] {
  const components = new Map<string, { name: string; data: Record<string, unknown> }>();
  for (const component of current ?? []) {
    components.set(component.name, clonePlain(component));
  }
  for (const component of next ?? []) {
    const previous = components.get(component.name);
    components.set(component.name, {
      name: component.name,
      data: {
        ...(previous?.data ?? {}),
        ...clonePlain(component.data),
      },
    });
  }
  return [...components.values()];
}

export function mergeUniqueStrings(current?: string[] | null, next?: string[] | null): string[] | undefined {
  const values = new Set<string>();
  for (const value of current ?? []) {
    values.add(value);
  }
  for (const value of next ?? []) {
    values.add(value);
  }
  return values.size > 0 ? [...values].sort() : undefined;
}

export function randomInt(min: number, max: number, random: () => number): number {
  const safeMin = Math.min(min, max);
  const safeMax = Math.max(min, max);
  return Math.floor(lerp(safeMin, safeMax + 1, random()));
}

export function lerp(start: number, end: number, alpha: number): number {
  return start + (end - start) * alpha;
}

export function clonePlain<T>(value: T): T {
  if (value === null || value === undefined) {
    return value;
  }
  return JSON.parse(JSON.stringify(value)) as T;
}
