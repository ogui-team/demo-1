import { gameBus, type Entity, type EntityManager, type SystemCapabilities, type SystemContext, type Vector3 } from '@engine/1-kernel/core/public-api';
import type { EntityRenderer } from '@engine/2-systems/render/EntityRenderer';
import type { SaveLoadManager, SavedEntity, SavedWorldState } from '../../1-kernel/core/SaveLoadManager';
import type { EditorMenu, EditorSpawnEntry } from '../editor/EditorMenu';
import type { DeserializeSceneOptions, SceneSerializationSystem, SerializedSceneEntity } from '../editor/SceneSerializationSystem';
import type { PrefabDefinition, PrefabSystem } from '../../2-systems/gameplay/systems/spawning/PrefabSystem';
import type { SpawnSystem } from '../../2-systems/gameplay/systems/spawning/SpawnSystem';
import type { MaterialManager } from '../../2-systems/gameplay/systems/assets/MaterialManager';
import type { GameAudioManager } from '../../2-systems/gameplay/systems/audio/GameAudioManager';
import type { PathfindingSystem } from '../../2-systems/gameplay/systems/ai/PathfindingSystem';
import type { SpatialCellBounds, SpatialGridSystem } from '../../2-systems/gameplay/systems/physics/SpatialGridSystem';
import { getAsset, listRuntimeAssets, registerAsset, getAssetRecord } from '../../2-systems/gameplay/systems/assets/AssetRegistry';
import { validateModelIntegrity } from '../../2-systems/gameplay/systems/assets/ModelIntegrity';
import { setEntityRuntimeLifecycleState } from '../../2-systems/gameplay/systems/world/RuntimeLifecycle';
import { BUILTIN_PREFABS } from '../../assets/prefabs';
import {
  createDefaultModTrustPolicy,
} from '@shared/contracts';
import type {
  BiomeRegionDefinition,
  RuntimePrefabVariantDefinition,
  WorldEventGraphRuntimeState,
  WorldModManifest,
  WorldProductionBundle,
  WorldProductionSyncPayload,
} from '@shared/contracts';
import {
  TitanWorldProductionRuntime,
  type TitanAssignChunkOwnersOptions,
  type TitanEnvironmentController,
  type TitanPrefabBatchPatch,
  type TitanWorldProductionSnapshot,
  type TitanWorldProductionState,
} from './TitanWorldProductionRuntime';
import type { TitanWorldProductionQueries } from './TitanProductionQueryLayer';
import { BUILTIN_MODULAR_CONTENT_BUNDLE } from './builtinWorldProductionBundle';
import type { RuntimeEventSink } from '../runtime/RuntimeEventQueue';
import { NullRuntimeDeterminismTraceSink, type RuntimeDeterminismTraceSink } from '../runtime/RuntimeSimulationContracts';
import { TitanChunkSerializer } from './TitanChunkSerializer';
import { TitanStreamingSystem } from './TitanStreamingSystem';
import {
  buildWorldStorageKey,
  buildWorldAssetId,
  buildChunkAssetId,
  collectProceduralCellIds,
  resolveCellBounds,
  parseChunkWorldId,
  parseChunkCellId,
  sanitizeChunkCellId,
  compareSerializedEntities,
  isTitanWorldAsset,
  countWorldEntities,
  createSavedWorldInfo,
  derivePrefabCategory,
  derivePrefabGlyph,
  derivePrefabColor,
  buildPrefabRenderData,
  cloneJson,
} from './TitanContentPipelineUtils';
import { throttledWarn } from '../debug/Logger';

const TITAN_WORLD_STORAGE_PREFIX = 'titan_world_';
const TITAN_WORLD_FORMAT = 'titan-world-v1';
const TITAN_CHUNK_FORMAT = 'titan-chunk-v1';
const TITAN_PREFAB_FORMAT = 'titan-prefab-v1';

import type {
  TitanChunkAsset,
  TitanChunkManifestEntry,
  TitanModPackage,
  TitanPrefabAsset,
  TitanWorldAsset,
} from './TitanTypes';
export type { TitanChunkAsset, TitanChunkManifestEntry, TitanModPackage, TitanPrefabAsset, TitanWorldAsset };

interface TitanChunkLoadResult {
  recreated: number;
  entityIds: string[];
}

interface TitanContentPipelineConfig {
  saveLoadManager: SaveLoadManager;
  sceneSerializationSystem: SceneSerializationSystem | null;
  prefabSystem: PrefabSystem;
  spawnSystem: SpawnSystem;
  spatialGridSystem: SpatialGridSystem | null;
  entityManager: EntityManager;
  entityRenderer?: EntityRenderer | null;
  materialManager?: MaterialManager | null;
  audioManager?: GameAudioManager | null;
  pathfindingSystem?: PathfindingSystem | null;
  environmentController?: TitanEnvironmentController | null;
  editorMenu?: EditorMenu | null;
  getFocusPosition: () => Vector3 | null;
  loadRadiusCells?: number;
  streamingInterval?: number;
}

export class TitanContentPipeline {
  private readonly chunkSerializer: TitanChunkSerializer | null;
  private readonly streamingSystem: TitanStreamingSystem | null;
  private readonly productionRuntime: TitanWorldProductionRuntime;
  private systemContext: SystemContext | null = null;
  private currentWorldId: string | null = null;
  private materialSyncTimer = 0;
  private readonly registeredAssets = new Set<string>();

  constructor(private readonly config: TitanContentPipelineConfig) {
    this.chunkSerializer = config.sceneSerializationSystem
      ? new TitanChunkSerializer(config.sceneSerializationSystem, config.spatialGridSystem)
      : null;
    this.streamingSystem = this.chunkSerializer
      ? new TitanStreamingSystem(
          this.chunkSerializer,
          config.entityManager,
          config.getFocusPosition,
          config.spatialGridSystem,
          config.prefabSystem,
          Math.max(1, config.loadRadiusCells ?? 1),
          Math.max(0.05, config.streamingInterval ?? 0.2),
        )
      : null;
    this.productionRuntime = new TitanWorldProductionRuntime({
      prefabSystem: config.prefabSystem,
      spawnSystem: config.spawnSystem,
      entityManager: config.entityManager,
      getFocusPosition: config.getFocusPosition,
      materialManager: config.materialManager,
      audioManager: config.audioManager,
      pathfindingSystem: config.pathfindingSystem,
      entityRenderer: config.entityRenderer,
      environmentController: config.environmentController,
    });

    this.productionRuntime.registerBundle(BUILTIN_MODULAR_CONTENT_BUNDLE);
    // Frame-budgeted, non-blocking registration so editor launch doesn't
    // freeze the main thread. Fire-and-forget: critical paths (serializeWorld)
    // use refreshAssetRegistry() (sync) for immediate completion.
    void this.refreshAssetRegistryAsync();
    config.editorMenu?.setSpawnLibrary(this.buildEditorSpawnLibrary());
  }

  init(ctx: SystemContext): void {
    this.systemContext = ctx;
  }

  setSystemContext(ctx: SystemContext): void {
    this.init(ctx);
  }

  update(dt: number): void {
    this.streamingSystem?.update(dt, {
      authority: 'local',
      skipAuthoritySync: true,
    });
    this.productionRuntime.update(dt);
    this.materialSyncTimer += dt;
    if (this.materialSyncTimer >= 0.5) {
      this.materialSyncTimer = 0;
      this.productionRuntime.applyActiveMaterialLayers();
    }
  }

  getCapabilities(): SystemCapabilities {
    return {
      usesEventBus: true,
      usesReplication: true,
      exposesDebug: true,
      hasDebugIntegration: true,
      deterministic: false,
      usesSystemContext: this.systemContext !== null,
      usesNetworkFacade: false,
    };
  }

  getDebugState(): Record<string, unknown> {
    const productionMetrics = this.productionRuntime.getDebugMetrics();
    return {
      status: 'active',
      active: true,
      metrics: {
        currentWorldId: this.currentWorldId,
        prefabAssets: listRuntimeAssets('prefab').length,
        worldAssets: listRuntimeAssets('world').length,
        chunkAssets: listRuntimeAssets('chunk').length,
        loadedChunks: this.streamingSystem?.getLoadedChunkIds().length ?? 0,
        streamingQueueSize: this.streamingSystem?.getQueueSize() ?? 0,
        ...productionMetrics,
      },
    };
  }

  setRuntimeEventSink(runtimeEventSink: RuntimeEventSink | null): void {
    this.streamingSystem?.setRuntimeEventSink(runtimeEventSink);
  }

  setRuntimeDeterminismTraceSink(runtimeTraceSink: RuntimeDeterminismTraceSink): void {
    this.streamingSystem?.setRuntimeDeterminismTraceSink(runtimeTraceSink);
  }

  registerProductionBundle(bundle: WorldProductionBundle): void {
    this.productionRuntime.registerBundle(bundle);
    this.refreshAssetRegistry();
    this.config.editorMenu?.setSpawnLibrary(this.buildEditorSpawnLibrary());
  }

  importProductionBundle(json: string): boolean {
    try {
      const parsed = JSON.parse(json) as WorldProductionBundle;
      this.registerProductionBundle(parsed);
      return true;
    } catch (error) {
      console.error('[TitanContentPipeline] Failed to import production bundle', error);
      return false;
    }
  }

  exportProductionBundle(bundleId?: string): string {
    const bundles = bundleId
      ? [this.productionRuntime.getBundle(bundleId)].filter((bundle): bundle is WorldProductionBundle => bundle !== null)
      : this.productionRuntime.getBundles();
    return JSON.stringify(bundleId ? bundles[0] ?? null : bundles, null, 2);
  }

  listProductionBundles(): string[] {
    return this.productionRuntime.listBundles();
  }

  unloadProductionBundle(bundleId: string): { success: boolean; reason?: string } {
    return this.productionRuntime.unloadBundle(bundleId);
  }

  getWorldProductionState(): TitanWorldProductionSnapshot {
    return this.productionRuntime.getSnapshot();
  }

  getProductionQueries(): TitanWorldProductionQueries {
    return this.productionRuntime.getQueries();
  }

  applyNetworkProductionSync(payload: WorldProductionSyncPayload | null | undefined): { accepted: boolean; reason?: string } {
    return this.productionRuntime.replaceSync(payload ?? null);
  }

  resolveBiomeAtPosition(position?: Vector3 | null): BiomeRegionDefinition | null {
    return this.productionRuntime.resolveBiomeAtPosition(position ?? this.config.getFocusPosition());
  }

  materializeProceduralChunk(bundleId: string, cellId: string, worldId: string = this.currentWorldId ?? 'runtime_world'): TitanChunkAsset | null {
    const bounds = resolveCellBounds(this.config.spatialGridSystem, cellId, bundleId);
    const generated = this.productionRuntime.buildProceduralChunk(bundleId, cellId, bounds);
    if (!generated) {
      return null;
    }

    const chunk: TitanChunkAsset = {
      format: TITAN_CHUNK_FORMAT,
      version: 1,
      id: buildChunkAssetId(worldId, generated.cellId),
      worldId,
      cellId: generated.cellId,
      savedAt: Engine.time.now(),
      bounds: { ...generated.bounds },
      entities: [...generated.entities],
    };
    registerAsset({
      id: chunk.id,
      type: 'chunk',
      path: `/assets/worlds/${worldId}/${sanitizeChunkCellId(chunk.cellId)}.titanchunk`,
      data: chunk,
      metadata: {
        worldId,
        cellId: chunk.cellId,
        entityCount: chunk.entities.length,
        procedural: true,
      },
    });
    return chunk;
  }

  startEventGraph(graphId: string): WorldEventGraphRuntimeState | null {
    return this.productionRuntime.startEventGraph(graphId);
  }

  triggerProductionEvent(eventId: string, payload?: Record<string, unknown>): WorldEventGraphRuntimeState[] {
    return this.productionRuntime.triggerEvent(eventId, payload);
  }

  playCinematic(sequenceId: string): boolean {
    return this.productionRuntime.playCinematic(sequenceId);
  }

  registerPrefabVariant(variant: RuntimePrefabVariantDefinition): PrefabDefinition | null {
    const prefab = this.productionRuntime.registerPrefabVariant(variant);
    if (prefab) {
      this.refreshAssetRegistry();
      this.config.editorMenu?.setSpawnLibrary(this.buildEditorSpawnLibrary());
    }
    return prefab;
  }

  batchUpdatePrefabs(prefabIds: string[], patch: TitanPrefabBatchPatch): number {
    const updated = this.productionRuntime.batchUpdatePrefabs(prefabIds, patch);
    if (updated > 0) {
      this.refreshAssetRegistry();
      this.config.editorMenu?.setSpawnLibrary(this.buildEditorSpawnLibrary());
    }
    return updated;
  }

  tagAssets(assetIds: string[], tags: string[]): number {
    return this.productionRuntime.tagAssets(assetIds, tags);
  }

  assignChunkOwners(options: TitanAssignChunkOwnersOptions): Record<string, string> {
    return this.productionRuntime.assignChunkOwners(options);
  }

  applyPersistentBiomeMutation(biomeId: string, mutation: Record<string, unknown>): boolean {
    return this.productionRuntime.applyPersistentBiomeMutation(biomeId, mutation);
  }

  resolveEncounter(encounterId: string, resolvedBy: string): boolean {
    return this.productionRuntime.resolveEncounter(encounterId, resolvedBy);
  }

  getProductionReplayJournal() {
    return this.productionRuntime.getReplayJournal();
  }

  exportModPackage(modId: string): string | null {
    const manifest = this.productionRuntime.listMods().includes(modId)
      ? this.productionRuntime.getBundles().flatMap((bundle) => bundle.mods ?? []).find((entry) => entry.id === modId) ?? null
      : null;
    if (!manifest) {
      return null;
    }

    const prefabs = (manifest.prefabIds ?? [])
      .map((prefabId) => this.createPrefabAsset(prefabId))
      .filter((asset): asset is TitanPrefabAsset => asset !== null);
    const bundles = (manifest.bundleIds ?? [])
      .map((bundleId) => this.productionRuntime.getBundle(bundleId))
      .filter((bundle): bundle is WorldProductionBundle => bundle !== null);

    return JSON.stringify({ manifest, prefabs, bundles } as TitanModPackage, null, 2);
  }

  importModPackage(json: string): { success: boolean; prefabCount: number; bundleCount: number } {
    try {
      const parsed = JSON.parse(json) as TitanModPackage;
      const trustPolicy = createDefaultModTrustPolicy();
      const rawBytes = new TextEncoder().encode(json).byteLength;
      if (rawBytes > trustPolicy.replicationSafePayloadRules.maxPayloadBytes) {
        throw new Error(`Mod package exceeds replication-safe payload budget (${rawBytes} bytes)`);
      }

      let prefabCount = 0;
      for (const prefab of parsed.prefabs ?? []) {
        this.config.prefabSystem.registerPrefab(prefab.id, prefab.definition);
        prefabCount += 1;
      }
      for (const bundle of parsed.bundles ?? []) {
        const bundleBytes = new TextEncoder().encode(JSON.stringify(bundle)).byteLength;
        const bundleTrustPolicy = bundle.trustPolicy ?? trustPolicy;
        if (bundleBytes > bundleTrustPolicy.sandboxLimits.maxBundleBytes) {
          throw new Error(`Bundle '${bundle.id}' exceeds sandbox budget (${bundleBytes} bytes)`);
        }
        for (const forbiddenHook of bundleTrustPolicy.forbiddenRuntimeHooks) {
          if (JSON.stringify(bundle).includes(forbiddenHook)) {
            throw new Error(`Bundle '${bundle.id}' violates trust boundary via '${forbiddenHook}'`);
          }
        }
        this.registerProductionBundle(bundle);
      }
      if (parsed.manifest) {
        this.productionRuntime.registerMod(parsed.manifest);
      }
      this.refreshAssetRegistry();
      this.config.editorMenu?.setSpawnLibrary(this.buildEditorSpawnLibrary());
      return {
        success: true,
        prefabCount,
        bundleCount: parsed.bundles?.length ?? 0,
      };
    } catch (error) {
      console.error('[TitanContentPipeline] Failed to import mod package', error);
      return {
        success: false,
        prefabCount: 0,
        bundleCount: 0,
      };
    }
  }

  forEachLoadedChunkCell(visitor: (cellId: string, chunkId: string) => void): void {
    this.streamingSystem?.forEachLoadedChunkCell(visitor);
  }

  getStreamingQueueSize(): number {
    return this.streamingSystem?.getQueueSize() ?? 0;
  }

  // Public sync registration - used by serializeWorld and other critical
  // paths that need assets registered immediately before proceeding.
  refreshAssetRegistry(): void {
    // Invalidate the spawn-library cache: the caller is about to rebuild it from
    // the (possibly changed) catalog, and re-scanning 384 prefabs on every call
    // was a repeated multi-hundred-ms long task.
    this.spawnLibraryCache = null;
    this.refreshAssetRegistrySync();
  }

  /**
   * Frame-budgeted async asset registration (Task E.1).
   *
   * Registers prefab assets in micro-batches, yielding to the browser via
   * `requestAnimationFrame` whenever a frame budget (default 8ms) is
   * consumed. This keeps the main thread responsive during editor launch
   * instead of blocking the event loop while every prefab is registered.
   *
   * Safe to call multiple times: `registeredAssets` de-duplicates, and
   * `registerAsset` is idempotent for matching type/id.
   */
  async refreshAssetRegistryAsync(frameBudgetMs = 8): Promise<void> {
    const savedAt = Engine.time.now();
    let skippedAlreadyRegistered = 0;
    const prefabNames = this.config.prefabSystem.listPrefabs();

    const processOne = (prefabName: string): void => {
      if (this.registeredAssets.has(prefabName)) {
        skippedAlreadyRegistered += 1;
        return;
      }

      const definition = this.config.prefabSystem.getPrefab(prefabName);
      if (!definition) {
        skippedAlreadyRegistered += 1;
        return;
      }

      const existing = getAssetRecord(prefabName);
      if (existing) {
        this.registeredAssets.add(prefabName);
        skippedAlreadyRegistered += 1;
        return;
      }

      const runtimeMetadata = definition.metadata?.runtimeMetadata ?? {};
      const asset: TitanPrefabAsset = {
        format: TITAN_PREFAB_FORMAT,
        version: 1,
        id: prefabName,
        savedAt,
        source: prefabName in BUILTIN_PREFABS ? 'builtin' : 'runtime',
        definition,
      };

      try {
        registerAsset({
          id: prefabName,
          type: 'prefab',
          path: `/assets/prefabs/${prefabName}.prefab`,
          data: asset,
          metadata: {
            entityType: definition.entityType,
            assetKey: definition.assetKey ?? null,
            category: derivePrefabCategory(definition),
            builtin: prefabName in BUILTIN_PREFABS,
            affinities: runtimeMetadata.affinities ?? null,
            surfaceType: runtimeMetadata.audioSurfaceType ?? null,
            streamingCost: runtimeMetadata.streamingCost ?? null,
            gpuInstancing: runtimeMetadata.gpuInstancing ?? null,
            buildMetadata: definition.metadata ?? {},
          },
        });
        this.registeredAssets.add(prefabName);
      } catch (error) {
        this.registeredAssets.add(prefabName);
        console.warn('[TitanContentPipeline] Skipping runtime asset registration for', prefabName, error);
      }
    };

    let index = 0;
    let frameStart = performance.now();

    while (index < prefabNames.length) {
      processOne(prefabNames[index]);
      index += 1;

      if (performance.now() - frameStart >= frameBudgetMs) {
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        frameStart = performance.now();
      }
    }

    if (skippedAlreadyRegistered > 0) {
      console.log(`[TitanContentPipeline] Skipped ${skippedAlreadyRegistered} already-registered assets`);
    }
  }

  private refreshAssetRegistrySync(): void {
    const savedAt = Engine.time.now();
    let skippedAlreadyRegistered = 0;
    for (const prefabName of this.config.prefabSystem.listPrefabs()) {
      const definition = this.config.prefabSystem.getPrefab(prefabName);
      if (!definition) continue;

      if (this.registeredAssets.has(prefabName)) {
        skippedAlreadyRegistered += 1;
        continue;
      }

      const runtimeMetadata = definition.metadata?.runtimeMetadata ?? {};
      const asset: TitanPrefabAsset = {
        format: TITAN_PREFAB_FORMAT,
        version: 1,
        id: prefabName,
        savedAt,
        source: prefabName in BUILTIN_PREFABS ? 'builtin' : 'runtime',
        definition,
      };

      const existing = getAssetRecord(prefabName);
      if (existing) {
        this.registeredAssets.add(prefabName);
        skippedAlreadyRegistered += 1;
        continue;
      }

      try {
        registerAsset({
          id: prefabName,
          type: 'prefab',
          path: `/assets/prefabs/${prefabName}.prefab`,
          data: asset,
          metadata: {
            entityType: definition.entityType,
            assetKey: definition.assetKey ?? null,
            category: derivePrefabCategory(definition),
            builtin: prefabName in BUILTIN_PREFABS,
            affinities: runtimeMetadata.affinities ?? null,
            surfaceType: runtimeMetadata.audioSurfaceType ?? null,
            streamingCost: runtimeMetadata.streamingCost ?? null,
            gpuInstancing: runtimeMetadata.gpuInstancing ?? null,
            buildMetadata: definition.metadata ?? {},
          },
        });
        this.registeredAssets.add(prefabName);
      } catch (error) {
        this.registeredAssets.add(prefabName);
        skippedAlreadyRegistered += 1;
      }
    }
    if (skippedAlreadyRegistered > 0) {
      console.log(`[TitanContentPipeline] Skipped ${skippedAlreadyRegistered} already-registered assets`);
    }
  }

  private spawnLibraryCache: EditorSpawnEntry[] | null = null;

  buildEditorSpawnLibrary(): EditorSpawnEntry[] {
    if (this.spawnLibraryCache) return this.spawnLibraryCache;
    validateModelIntegrity(this.config.prefabSystem);
    const entries = this.config.prefabSystem.getSpawnCatalog().map((catalogEntry) => {
      const definition = this.config.prefabSystem.getPrefab(catalogEntry.id);
      return {
        id: catalogEntry.id,
        label: catalogEntry.label,
        category: catalogEntry.category,
        glyph: catalogEntry.glyph,
        accentColor: catalogEntry.accentColor,
        description: catalogEntry.description,
        prefabId: catalogEntry.id,
        entityType: catalogEntry.entityType,
        assetUrl: catalogEntry.assetUrl,
        // NOT propagated: `defaultScale` and `colliderType`.
        //
        // They were being written here, and neither `SpawnLibraryMetadata` nor
        // `PrefabSpawnCatalogEntry` declares them — so on a spawn library entry
        // those two writes were excess properties that no reader could ever see.
        // Removing them is the honest fix rather than adding two fields to a shared
        // editor interface on the strength of a mapping nobody reads. If a default
        // scale is wanted for the spawn library, it belongs in the prefab's
        // `previewRenderData`, which already carries what the grid draws.
        aliases: catalogEntry.aliases,
        spawn: (position: Vector3) => this.spawnPrefab(catalogEntry.id, position),
        buildSpawnRequest: definition ? (position: Vector3) => ({
          entityType: catalogEntry.entityType,
          position,
          rotation: { x: 0, y: 0, z: 0 },
          renderData: buildPrefabRenderData(definition),
        }) : undefined,
      };
    });
    this.spawnLibraryCache = entries;
    return entries;
  }

  spawnPrefab(prefabId: string, position: Vector3): Entity | null {
    try {
      return this.config.spawnSystem.spawnPrefab(prefabId, { position });
    } catch (error) {
      console.error('[TitanContentPipeline] Failed to spawn prefab', { prefabId, position, error });
      return null;
    }
  }

  saveMap(name: string): boolean {
    try {
      const world = this.serializeWorld(name);
      localStorage.setItem(buildWorldStorageKey(name), JSON.stringify(world));
      registerAsset({
        id: buildWorldAssetId(name),
        type: 'world',
        path: `/assets/worlds/${name}.titanworld`,
        data: world,
        metadata: {
          entityCount: countWorldEntities(world),
          chunkCount: world.chunkManifest.length,
        },
      });
      this.currentWorldId = name;
      return true;
    } catch (error) {
      console.error('[TitanContentPipeline] Failed to save world', error);
      return false;
    }
  }

  loadMap(name: string): { success: boolean; entitiesCreated: number; settingsApplied: number } {
    const json = localStorage.getItem(buildWorldStorageKey(name));
    if (!json) {
      return this.config.saveLoadManager.loadMap(name);
    }

    try {
      const parsed = JSON.parse(json) as TitanWorldAsset;
      return this.loadWorld(parsed, name);
    } catch (error) {
      console.error('[TitanContentPipeline] Failed to parse titan world, falling back to legacy loader', error);
      return this.config.saveLoadManager.loadMap(name);
    }
  }

  listMaps(): string[] {
    const maps = new Set<string>(this.config.saveLoadManager.listMaps());
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (!key || !key.startsWith(TITAN_WORLD_STORAGE_PREFIX)) {
        continue;
      }
      maps.add(key.slice(TITAN_WORLD_STORAGE_PREFIX.length));
    }
    return [...maps].sort();
  }

  deleteMap(name: string): boolean {
    const titanKey = buildWorldStorageKey(name);
    const hadTitanMap = localStorage.getItem(titanKey) !== null;
    if (hadTitanMap) {
      localStorage.removeItem(titanKey);
    }
    const deletedLegacy = this.config.saveLoadManager.deleteMap(name);
    return hadTitanMap || deletedLegacy;
  }

  exportMap(name?: string): string {
    if (!name) {
      return JSON.stringify(this.serializeWorld(this.currentWorldId ?? 'runtime_world'), null, 2);
    }

    const json = localStorage.getItem(buildWorldStorageKey(name));
    if (json) {
      return json;
    }
    return this.config.saveLoadManager.exportMap(name);
  }

  importMap(json: string, name?: string): { success: boolean; entitiesCreated: number; settingsApplied: number } {
    try {
      const parsed = JSON.parse(json) as TitanWorldAsset | SavedWorldState;
      if (isTitanWorldAsset(parsed)) {
        if (name) {
          localStorage.setItem(buildWorldStorageKey(name), JSON.stringify(parsed));
        }
        return this.loadWorld(parsed, name ?? parsed.id);
      }
    } catch {
      // Fall back to legacy import below.
    }

    return this.config.saveLoadManager.importMap(json, name);
  }

  getMapInfo(name: string): SavedWorldState | null {
    const json = localStorage.getItem(buildWorldStorageKey(name));
    if (!json) {
      return this.config.saveLoadManager.getMapInfo(name);
    }

    try {
      const parsed = JSON.parse(json) as TitanWorldAsset;
      return createSavedWorldInfo(parsed);
    } catch {
      return null;
    }
  }

  private serializeWorld(name: string): TitanWorldAsset {
    this.refreshAssetRegistry();
    const legacyWorld = this.config.saveLoadManager.serializeWorld();
    if (!this.config.sceneSerializationSystem || !this.chunkSerializer) {
      return this.appendProceduralChunks(name, {
        format: TITAN_WORLD_FORMAT,
        version: 1,
        id: name,
        savedAt: Engine.time.now(),
        settings: legacyWorld.settings,
        engineState: legacyWorld.engineState,
        systemData: legacyWorld.systemData,
        unassignedEntities: [],
        chunkManifest: [],
        chunks: [],
        productionSync: this.productionRuntime.getSnapshot(),
        productionBundles: this.productionRuntime.getBundles(),
        productionBundleIds: this.productionRuntime.listBundles(),
        productionState: this.productionRuntime.getState(),
      });
    }

    const { chunks, unassigned } = this.chunkSerializer.serializeWorldChunks(name);
    for (const chunk of chunks) {
      registerAsset({
        id: chunk.id,
        type: 'chunk',
        path: `/assets/worlds/${name}/${sanitizeChunkCellId(chunk.cellId)}.titanchunk`,
        data: chunk,
        metadata: {
          worldId: name,
          cellId: chunk.cellId,
          entityCount: chunk.entities.length,
        },
      });
    }

    return this.appendProceduralChunks(name, {
      format: TITAN_WORLD_FORMAT,
      version: 1,
      id: name,
      savedAt: Engine.time.now(),
      settings: legacyWorld.settings,
      engineState: legacyWorld.engineState,
      systemData: legacyWorld.systemData,
      unassignedEntities: unassigned,
      chunkManifest: chunks.map((chunk) => ({
        id: chunk.id,
        cellId: chunk.cellId,
        path: `/assets/worlds/${name}/${sanitizeChunkCellId(chunk.cellId)}.titanchunk`,
        bounds: { ...chunk.bounds },
        entityCount: chunk.entities.length,
      })),
      chunks,
      productionSync: this.productionRuntime.getSnapshot(),
      productionBundles: this.productionRuntime.getBundles(),
      productionBundleIds: this.productionRuntime.listBundles(),
      productionState: this.productionRuntime.getState(),
    });
  }

  private loadWorld(world: TitanWorldAsset, name: string): { success: boolean; entitiesCreated: number; settingsApplied: number } {
    const productionSync = world.productionSync ?? this.buildLegacyProductionSync(world);
    if (productionSync) {
      const hydration = this.productionRuntime.hydrateSnapshot(productionSync);
      if (!hydration.accepted) {
        console.error('[TitanContentPipeline] Rejected production snapshot during world load', hydration.reason);
      }
    } else {
      for (const bundle of world.productionBundles ?? []) {
        this.productionRuntime.registerBundle(bundle);
      }
      this.productionRuntime.hydrate(world.productionState);
    }
    const hydratedWorld = this.appendProceduralChunks(name, world);

    const baseWorld: SavedWorldState = {
      version: '2.0',
      timestamp: hydratedWorld.savedAt,
      entities: [],
      engineState: hydratedWorld.engineState,
      hierarchy: undefined,
      systemData: hydratedWorld.systemData,
      settings: hydratedWorld.settings,
    };

    const baseResult = this.config.saveLoadManager.deserializeWorld(baseWorld);
    for (const chunk of hydratedWorld.chunks) {
      registerAsset({
        id: chunk.id,
        type: 'chunk',
        path: `/assets/worlds/${name}/${sanitizeChunkCellId(chunk.cellId)}.titanchunk`,
        data: chunk,
        metadata: {
          worldId: name,
          cellId: chunk.cellId,
          entityCount: chunk.entities.length,
        },
      });
    }

    let created = 0;
    if (this.config.sceneSerializationSystem) {
      const unassigned = this.config.sceneSerializationSystem.deserializeEntities(hydratedWorld.unassignedEntities, {
        authority: 'local',
        skipAuthoritySync: true,
      });
      for (const entityId of unassigned.entityIds) {
        const entity = this.config.entityManager.getEntity(entityId);
        if (!entity) continue;
        setEntityRuntimeLifecycleState(entity, 'loaded', {
          chunkId: null,
          reason: 'world_loaded',
        });
      }
      created += unassigned.recreated;
    }

    if (this.streamingSystem && hydratedWorld.chunkManifest.length > 0) {
      const streamResult = this.streamingSystem.setWorld(hydratedWorld, {
        authority: 'local',
        skipAuthoritySync: true,
      });
      created += streamResult.recreated;
    } else if (this.chunkSerializer) {
      for (const chunk of hydratedWorld.chunks) {
        const result = this.chunkSerializer.loadChunk(chunk, {
          authority: 'local',
          skipAuthoritySync: true,
        });
        created += result.recreated;
      }
    }

    this.currentWorldId = name;
    registerAsset({
      id: buildWorldAssetId(name),
      type: 'world',
      path: `/assets/worlds/${name}.titanworld`,
      data: hydratedWorld,
      metadata: {
        entityCount: countWorldEntities(hydratedWorld),
        chunkCount: hydratedWorld.chunkManifest.length,
        loaded: true,
      },
    });
    this.productionRuntime.applyActiveMaterialLayers();

    gameBus.emit('persistenceLifecycle', {
      action: 'load',
      name,
      success: true,
      entitiesCreated: created,
      settingsApplied: baseResult.settingsApplied,
    });

    return {
      success: true,
      entitiesCreated: created,
      settingsApplied: baseResult.settingsApplied,
    };
  }

  private appendProceduralChunks(worldId: string, world: TitanWorldAsset): TitanWorldAsset {
    const nextWorld: TitanWorldAsset = {
      ...world,
      chunkManifest: [...world.chunkManifest],
      chunks: [...world.chunks],
      productionSync: world.productionSync ? cloneJson(world.productionSync) : undefined,
      productionBundles: world.productionBundles ? [...world.productionBundles] : undefined,
      productionBundleIds: world.productionBundleIds ? [...world.productionBundleIds] : undefined,
      productionState: world.productionState ? { ...world.productionState } : undefined,
    };
    const bundleIds = nextWorld.productionSync?.authoredBundles.map((bundle) => bundle.id)
      ?? nextWorld.productionBundleIds
      ?? nextWorld.productionBundles?.map((bundle) => bundle.id)
      ?? [];
    for (const bundleId of bundleIds) {
      const bundle = this.productionRuntime.getBundle(bundleId);
      const cellIds = collectProceduralCellIds(bundle);
      for (const cellId of cellIds) {
        if (nextWorld.chunkManifest.some((entry) => entry.cellId === cellId)) {
          continue;
        }
        const chunk = this.materializeProceduralChunk(bundleId, cellId, worldId);
        if (!chunk) {
          continue;
        }
        nextWorld.chunks.push(chunk);
        nextWorld.chunkManifest.push({
          id: chunk.id,
          cellId: chunk.cellId,
          path: `/assets/worlds/${worldId}/${sanitizeChunkCellId(chunk.cellId)}.titanchunk`,
          bounds: { ...chunk.bounds },
          entityCount: chunk.entities.length,
        });
      }
    }
    return nextWorld;
  }

  private buildLegacyProductionSync(world: TitanWorldAsset): TitanWorldProductionSnapshot | null {
    if (!world.productionBundles?.length) {
      return null;
    }

    for (const bundle of world.productionBundles) {
      this.productionRuntime.registerBundle(bundle);
    }
    if (world.productionState) {
      this.productionRuntime.hydrate(world.productionState);
    }
    return this.productionRuntime.getSnapshot();
  }

  private createPrefabAsset(prefabId: string): TitanPrefabAsset | null {
    const definition = this.config.prefabSystem.getPrefab(prefabId);
    if (!definition) {
      return null;
    }
    return {
      format: TITAN_PREFAB_FORMAT,
      version: 1,
      id: prefabId,
      savedAt: Engine.time.now(),
      source: prefabId in BUILTIN_PREFABS ? 'builtin' : 'runtime',
      definition,
    };
  }
}
