import { gameBus } from '@engine/1-kernel/core/public-api';
import type { Object3D } from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import type { SaveLoadManager, SavedWorldState } from '../../1-kernel/core/SaveLoadManager';
import type { SceneSerializationSystem, SerializedSceneMap } from '../editor/SceneSerializationSystem';

interface EntityAdapter {
  id: string;
  active: boolean;
  type?: string;
  hasComponent?(name: string): boolean;
  addComponent?(component: { name: string; data: Record<string, unknown> }): void;
  getPosition?(): { x: number; y: number; z: number };
  setPosition?(position: { x: number; y: number; z: number }): void;
  setVelocity?(velocity: { x: number; y: number; z: number }): void;
}

interface EntityManagerAdapter {
  createEntity?(type: string, transform?: Record<string, unknown>): EntityAdapter | null | undefined;
  getEntity(entityId: string): EntityAdapter | null | undefined;
  getEntities?(): EntityAdapter[];
  destroyEntity?(idOrEntity: string | EntityAdapter): boolean;
}

interface EntityRendererAdapter {
  syncEntity(entity: EntityAdapter): void;
  rebindSceneMeshes?(liveScene: Object3D): void;
}

interface PhysicsCommitAdapter {
  update(positions: Map<string, { x: number; y: number; z: number }>, deltaTime: number): Map<string, { x: number; y: number; z: number }>;
  getBody?(entityId: string): { isStatic?: boolean } | undefined;
  setVelocity?(entityId: string, velocity: { x: number; y: number; z: number }): void;
  raycastFirst?(
    origin: { x: number; y: number; z: number },
    direction: { x: number; y: number; z: number },
    options: { maxDistance: number; layerMask?: string[]; ignore?: string[] },
  ): { entityId: string; point: { x: number; y: number; z: number }; normal: { x: number; y: number; z: number } } | null;
}

interface SceneGraphNode {
  entityId: string;
}

interface SceneGraphAdapter {
  getAllNodes(): Map<string, Readonly<SceneGraphNode>>;
  unregisterEntity(entityId: string): void;
  getWorldTransform?(entityId: string): { position: { x: number; y: number; z: number }; rotation?: { x: number; y: number; z: number }; scale?: { x: number; y: number; z: number } };
  setWorldPosition?(entityId: string, position: { x: number; y: number; z: number }): void;
}

export interface ActiveWorldBuffer {
  version: 'active-world-v2';
  reason: string;
  builtAt: number;
  includeLights: boolean;
  prunedNodeIds: string[];
  scene: SerializedSceneMap;
  runtimeWorld: SavedWorldState;
  sceneRoot: Object3D | null;
  /**
   * Whether the authored world had a MESH ground (a level-builder surface, not
   * an entity) at the moment the buffer was taken.
   *
   * A mesh ground is not an ECS entity, so `deserializeWorld` cannot recreate
   * it, and the raw `sceneRoot` snapshot is not a guarantee either: on the
   * editor -> play path the level group that owned it is detached
   * (`setActiveLevelGroup(null)`), and the player enters a world with a sky and
   * no floor. This flag is what lets {@link WorldBuildService.restoreAuthoredGroundIfMissing}
   * tell "this world was authored on a surface" from "this world never had one",
   * instead of guessing from an empty scene.
   *
   * Optional because buffers captured before this field existed are still valid
   * worlds; they simply cannot be repaired, and `false` is the conservative
   * reading (never add a ground the author did not have).
   */
  hasMeshGround?: boolean;
}

export interface WorldBuildOptions {
  includeLights?: boolean;
}

export interface WorldBuildServiceConfig {
  sceneSerializationSystem: SceneSerializationSystem | null;
  saveLoadManager: SaveLoadManager | null;
  sceneGraph: SceneGraphAdapter | null;
  entityManager: EntityManagerAdapter | null;
  entityRenderer?: EntityRendererAdapter | null;
  physicsSystem?: PhysicsCommitAdapter | null;
  snapshotSceneRoot?: (() => Object3D | null) | null;
  setSceneRoot?: ((root: Object3D) => void) | null;
  onWorldApplied?: (() => void) | null;
  /** Invoked AFTER restoreEditorWorldFromBuffer finishes — the editor world
   * is stable here, making it the correct point to materialize persistent
   * editor representations (e.g. the player start marker). */
  onEditorWorldRestored?: (() => void) | null;
  /**
   * Builds the world's default ground surface, for worlds authored over a MESH
   * ground rather than over a ground entity.
   *
   * Injected rather than imported so this service stays a service: the terrain
   * belongs to whichever level builder produced it, and there is one call site
   * that can answer "what does the default ground look like". See
   * {@link WorldBuildServiceConfig.restoreAuthoredGroundIfMissing}'s caller in
   * `applyActiveWorldBuffer`.
   */
  createDefaultGround?: (() => Object3D | null) | null;
  /**
   * Reads the live engine scene. Defaults to `Engine.getEngineScene()`.
   *
   * Injected so the ground restore can be exercised without booting a renderer:
   * the restore's whole contract is "look at the scene, and if the authored
   * surface is not in it, put it back", which is only assertable against a scene
   * you control.
   */
  getScene?: (() => Object3D | null) | null;
}

export interface WorldBuildResult {
  success: boolean;
  buffer: ActiveWorldBuffer | null;
  reason?: string;
}

export class WorldBuildService {
  private readonly sceneSerializationSystem: SceneSerializationSystem | null;
  private readonly saveLoadManager: SaveLoadManager | null;
  private readonly sceneGraph: SceneGraphAdapter | null;
  private readonly entityManager: EntityManagerAdapter | null;
  private readonly entityRenderer: EntityRendererAdapter | null;
  private readonly physicsSystem: PhysicsCommitAdapter | null;
  private readonly snapshotSceneRoot: (() => Object3D | null) | null;
  private readonly setSceneRoot: ((root: Object3D) => void) | null;
  private readonly onWorldApplied: (() => void) | null;
  private readonly onEditorWorldRestored: (() => void) | null;
  private readonly createDefaultGround: (() => Object3D | null) | null;
  private readonly getScene: () => Object3D | null;
  private activeWorldBuffer: ActiveWorldBuffer | null = null;
  /**
   * Entities the physgun dropped during the current play session. The
   * editor-granted physgun is an editing tool: on play->edit restore, ONLY
   * these transforms merge back into the buffer (player/physics/enemies
   * still discard). Cleared when a new buffer is captured at play entry.
   * App-lifetime subscription: this service is constructed once per boot.
   */
  private readonly physgunTouchedEntityIds = new Set<string>();

  constructor(config: WorldBuildServiceConfig) {
    gameBus.on('PHYSGUN_ENTITY_DROPPED', ({ entityId }) => {
      this.physgunTouchedEntityIds.add(entityId);
    });
    this.sceneSerializationSystem = config.sceneSerializationSystem;
    this.saveLoadManager = config.saveLoadManager;
    this.sceneGraph = config.sceneGraph;
    this.entityManager = config.entityManager;
    this.entityRenderer = config.entityRenderer ?? null;
    this.physicsSystem = config.physicsSystem ?? null;
    this.snapshotSceneRoot = config.snapshotSceneRoot ?? null;
    this.setSceneRoot = config.setSceneRoot ?? null;
    this.onWorldApplied = config.onWorldApplied ?? null;
    this.onEditorWorldRestored = config.onEditorWorldRestored ?? null;
    this.createDefaultGround = config.createDefaultGround ?? null;
    this.getScene = config.getScene ?? (() => Engine.getEngineScene());
  }

  async buildActiveWorldBuffer(reason: string, options: WorldBuildOptions = {}): Promise<WorldBuildResult> {
    if (!this.sceneSerializationSystem || !this.saveLoadManager) {
      return {
        success: false,
        buffer: null,
        reason: `World build dependencies are unavailable: ${[
          !this.sceneSerializationSystem ? 'SceneSerializationSystem' : null,
          !this.saveLoadManager ? 'SaveLoadManager' : null,
        ].filter(Boolean).join(', ')}`,
      };
    }

    const includeLights = options.includeLights ?? true;
    const prunedNodeIds = this.pruneTransientEditorNodes();
    this.ensureEnvironmentEntities();
    const scene = this.sceneSerializationSystem.serializeScene('object');
    const runtimeWorld = this.serializeRuntimeWorld({ includeLights });

    if (scene.entityCount === 0 || runtimeWorld.entities.length === 0) {
      console.error(`[WorldBuildService] Active world buffer is empty for reason "${reason}"; refusing to keep an empty play world and falling back to the runtime arena.`);
      return {
        success: false,
        buffer: null,
        reason: `Active world buffer is empty (sceneEntities=${scene.entityCount}, runtimeEntities=${runtimeWorld.entities.length})`,
      };
    }

    if (!this.hasSpawnCandidate(scene)) {
      console.warn(`[WorldBuildService] Active world buffer (reason: "${reason}") has no PlayerSpawnPoint/spawn-tagged entity; spawn will rely on the editor camera position or default fallback spawn ring`);
    }
    const buffer: ActiveWorldBuffer = {
      version: 'active-world-v2',
      reason,
      builtAt: Date.now(),
      includeLights,
      prunedNodeIds,
      scene,
      runtimeWorld,
      sceneRoot: this.captureSceneRoot({ includeLights }),
      hasMeshGround: this.hasSceneMeshGround(),
    };

    this.activeWorldBuffer = buffer;
    this.physgunTouchedEntityIds.clear();
    gameBus.emit('stateMutation', {
      source: 'WorldBuildService',
      path: 'runtime.activeWorldBuffer',
      changedCount: Math.max(1, buffer.scene.entityCount),
    });

    await this.waitForWorldStabilization(buffer.runtimeWorld.entities.length);

    return { success: true, buffer };
  }

  hasActiveWorldBuffer(): boolean {
    return this.activeWorldBuffer !== null;
  }

  getActiveWorldBuffer(): ActiveWorldBuffer | null {
    return this.activeWorldBuffer;
  }

  /** Materialize baseline floor/sky/light entities without touching user content. */
  ensureEditorEnvironment(): void {
    this.ensureEnvironmentEntities();
  }

  /**
   * Merge ONLY physgun-touched entity transforms from the live play world
   * into the editor buffer, ahead of restore. Returns merged count.
   */
  private mergePhysgunTouchedIntoBuffer(): number {
    const buffer = this.activeWorldBuffer;
    if (!buffer || !this.saveLoadManager || this.physgunTouchedEntityIds.size === 0) return 0;
    const baselineIds = new Set(buffer.runtimeWorld.entities.map((entity) => entity.id));
    const snapshot = this.saveLoadManager.serializeWorld({ includeRuntimeEntities: false, excludeEditorOnlyEntities: true });
    const touchedEntities = snapshot.entities.filter(
      (entity) => this.physgunTouchedEntityIds.has(entity.id) && baselineIds.has(entity.id) && !this.isPlayerEntity(entity),
    );
    this.physgunTouchedEntityIds.clear();
    if (touchedEntities.length === 0) return 0;

    const merged = this.mergeWorldStates(buffer.runtimeWorld, { ...snapshot, entities: touchedEntities });
    buffer.runtimeWorld = merged.runtimeWorld;

    const refreshed = this.sceneSerializationSystem?.serializeScene('object') ?? null;
    if (refreshed) {
      const refreshedById = new Map(refreshed.entities.map((entry) => [entry.sourceEntityId, entry]));
      const touchedIds = new Set(touchedEntities.map((entity) => entity.id));
      buffer.scene = {
        ...buffer.scene,
        entities: buffer.scene.entities.map((entry) => {
          const updated = refreshedById.get(entry.sourceEntityId);
          return updated && touchedIds.has(entry.sourceEntityId) && this.isValidWorldPosition(updated.transform?.position)
            ? updated
            : entry;
        }),
      };
    }

    if (buffer.sceneRoot) {
      const transformById = new Map(touchedEntities.map((entity) => [entity.id, entity.transform] as const));
      buffer.sceneRoot.traverse((object) => {
        if (!object.name.startsWith('entity_')) return;
        const transform = transformById.get(object.name.slice('entity_'.length));
        if (!transform?.position) return;
        object.position.set(transform.position.x, transform.position.y, transform.position.z);
        if (transform.rotation) object.rotation.set(transform.rotation.x, transform.rotation.y, transform.rotation.z);
        if (transform.scale) object.scale.set(transform.scale.x, transform.scale.y, transform.scale.z);
      });
    }
    return touchedEntities.length;
  }

  async restoreEditorWorldFromBuffer(): Promise<{ success: boolean; entitiesCreated: number; settingsApplied: number }> {
    if (!this.activeWorldBuffer || !this.saveLoadManager) {
      return { success: false, entitiesCreated: 0, settingsApplied: 0 };
    }
    this.mergePhysgunTouchedIntoBuffer();

    // The mounted scene-root snapshot contains meshes named `entity_<id>`. To
    // avoid orphaned duplicates, restore must be ID-preserving so
    // rebindSceneMeshes/syncEntity bind to those meshes instead of creating new
    // ones for fresh IDs. SceneSerializationSystem.deserializeScene recreates
    // entities with new IDs and runs placement/finalize flows that can re-apply
    // pivot/ground normalization, which left snapshot meshes behind and could
    // shift restored transforms. Reuse the runtime-world restore path instead.
    this.purgeRuntimeEntitiesForEditorRestore();

    if (this.activeWorldBuffer.sceneRoot && this.setSceneRoot) {
      const orderedRoot = this.orderSceneRootForApply(this.activeWorldBuffer.sceneRoot, this.activeWorldBuffer.includeLights);
      // CRITICAL: reset every top-level child's position to world origin BEFORE
      // setSceneRoot clones them into the live scene. The captured scene root may
      // carry the floating-origin offset (`-origin`) applied to `activeLevelGroup`
      // during the last play frame. Without this reset, every level object —
      // terrain, ground, props — is displaced by `origin.y` after play→editor,
      // and placed entities read as floating at Y=270 above the ground.
      // The editor's render loop never re-applies the offset
      // (applyRenderOriginToLevelGroup only runs during play).
      //
      // TOP-LEVEL CHILDREN ONLY. The old `traverse` visited every descendant and
      // zeroed their positions too, collapsing props/entities onto their parent's
      // origin — a different way to displace the same objects. The offset lives on
      // the level group and the entity root (the scene root's direct children);
      // their children keep their authored local transforms.
      for (const child of orderedRoot.children) {
        if (child.position) {
          child.position.set(0, 0, 0);
        }
      }
      this.setSceneRoot(orderedRoot);
      this.rebindEntityRendererToLiveScene('restoreEditorWorldFromBuffer');
    }

    const result = this.saveLoadManager.deserializeWorld(
      this.orderRuntimeWorldForApply(this.activeWorldBuffer.runtimeWorld),
    );
    // The editor restore has the SAME disposed-geometry problem as the play
    // restore: it re-mounts a captured scene root whose meshes share the
    // geometry `clearActiveLevel` released. Only the play path rebuilt the
    // ground, so returning to the editor showed a world with a ground object
    // that drew nothing and no collision floor under it — and pressing play
    // again made the terrain "reappear", which made it look like a render bug
    // rather than a missing rebuild.
    this.restoreAuthoredGroundIfMissing();
    this.ensureEnvironmentEntities();
    await this.waitForWorldStabilization(this.activeWorldBuffer.runtimeWorld.entities.length);
    this.rebindWorldVisuals();
    this.onWorldApplied?.();
    // Persistent editor representations (player start marker) materialize
    // AFTER the editor world is restored and stable — after purge ran, so
    // the marker is not destroyed as a runtime entity.
    this.onEditorWorldRestored?.();
    return {
      success: true,
      entitiesCreated: result.entitiesCreated,
      settingsApplied: result.settingsApplied,
    };
  }

  async applyActiveWorldBuffer(): Promise<{ success: boolean; entitiesCreated: number; settingsApplied: number }> {
    if (!this.activeWorldBuffer || !this.saveLoadManager) {
      console.warn('[WorldBuildService] Cannot apply active world buffer', {
        hasBuffer: !!this.activeWorldBuffer,
        hasSaveLoadManager: !!this.saveLoadManager,
      });
      return { success: false, entitiesCreated: 0, settingsApplied: 0 };
    }

    // Restore THREE.js scene geometry from the pre-play snapshot so that
    // EntityRenderer can rebind to existing scene objects after hard reset.
    if (this.activeWorldBuffer.sceneRoot && this.setSceneRoot) {
      const orderedRoot = this.orderSceneRootForApply(this.activeWorldBuffer.sceneRoot, this.activeWorldBuffer.includeLights);
      console.info('[WorldBuildService] Applying scene root', {
        childCount: orderedRoot.children.length,
        includeLights: this.activeWorldBuffer.includeLights,
        reason: this.activeWorldBuffer.reason,
      });
      this.setSceneRoot(orderedRoot);
      this.rebindEntityRendererToLiveScene('applyActiveWorldBuffer');
    } else {
      console.warn('[WorldBuildService] Active world has no scene root; keeping generated runtime arena', {
        hasSceneRoot: !!this.activeWorldBuffer.sceneRoot,
        hasSceneRootSetter: !!this.setSceneRoot,
      });
    }

    const result = this.saveLoadManager.deserializeWorld(this.orderRuntimeWorldForApply(this.activeWorldBuffer.runtimeWorld));
    this.restoreAuthoredGroundIfMissing();
    this.ensureEnvironmentEntities();
    await this.waitForWorldStabilization(this.activeWorldBuffer.runtimeWorld.entities.length);
    this.rebindWorldVisuals();
    this.onWorldApplied?.();
    return {
      success: true,
      entitiesCreated: result.entitiesCreated,
      settingsApplied: result.settingsApplied,
    };
  }

  mergeRuntimeWorldIntoActiveBuffer(reason = 'onExitPlayMode'): { success: boolean; mergedEntities: number; newEntityIds: string[]; rejectedEntityIds: string[] } {
    if (!this.activeWorldBuffer || !this.saveLoadManager) {
      return { success: false, mergedEntities: 0, newEntityIds: [], rejectedEntityIds: [] };
    }

    const baselineEntityIds = new Set(this.activeWorldBuffer.runtimeWorld.entities.map((entity) => entity.id));
    this.validateRuntimeTransforms(reason, baselineEntityIds);
    const runtimeSnapshot = this.saveLoadManager.serializeWorld({ includeRuntimeEntities: false, excludeEditorOnlyEntities: true });
    // Exclude player entities from the merge: the play entry path spawns its
    // own local player, so persisting a player from a previous session into
    // the buffer duplicated the player on every P cycle.
    const sanitizedSnapshot: SavedWorldState = {
      ...runtimeSnapshot,
      entities: runtimeSnapshot.entities.filter((entity) => !this.isPlayerEntity(entity)),
    };
    const merged = this.mergeWorldStates(this.activeWorldBuffer.runtimeWorld, sanitizedSnapshot);
    const refreshedScene = this.sceneSerializationSystem?.serializeScene('object') ?? this.activeWorldBuffer.scene;
    const mergedScene = this.mergeSceneMaps(this.activeWorldBuffer.scene, refreshedScene);
    this.activeWorldBuffer = {
      ...this.activeWorldBuffer,
      reason,
      builtAt: Date.now(),
      scene: mergedScene,
      runtimeWorld: merged.runtimeWorld,
      sceneRoot: this.captureSceneRoot({ includeLights: this.activeWorldBuffer.includeLights }),
    };

    return {
      success: true,
      mergedEntities: this.activeWorldBuffer.runtimeWorld.entities.length,
      newEntityIds: merged.newEntityIds,
      rejectedEntityIds: merged.rejectedEntityIds,
    };
  }

  commitRuntimePhysics(_reason: string): { success: boolean; updatedEntities: number } {
    if (!this.physicsSystem?.update || !this.entityManager?.getEntities) {
      return { success: false, updatedEntities: 0 };
    }

    const positions = new Map<string, { x: number; y: number; z: number }>();
    const entities = [...this.entityManager.getEntities()];
    for (const entity of entities) {
      const position = entity.getPosition?.();
      if (position) positions.set(entity.id, { ...position });
    }

    try {
      const updated = this.physicsSystem.update(positions, 1 / 60);
      for (const [entityId, position] of updated) {
        const entity = this.entityManager.getEntity?.(entityId);
        if (!entity || !entity.setPosition || !this.isValidWorldPosition(position)) continue;
        this.setEntityWorldPosition(entity, position);
        this.physicsSystem.setVelocity?.(entityId, { x: 0, y: 0, z: 0 });
      }
      return { success: true, updatedEntities: updated.size };
    } catch (error) {
      console.warn('[WorldBuildService] Final physics tick failed; preserving last stable ECS transforms', error);
      return { success: false, updatedEntities: 0 };
    }
  }

  private hasSpawnCandidate(scene: SerializedSceneMap): boolean {
    return scene.entities.some((entity) => {
      const typeLower = entity.entityType.toLowerCase();
      if (typeLower === 'playerspawnpoint' || typeLower === 'prefab_playerspawnpoint') return true;
      if (entity.prefabId === 'player_spawn_point') return true;
      const gameplayMarker = (entity.components?.prefab as { metadata?: { gameplay?: { markerType?: unknown } } } | undefined)
        ?.metadata?.gameplay?.markerType;
      return gameplayMarker === 'player_spawn';
    });
  }

  private serializeRuntimeWorld(options: { includeLights: boolean }): SavedWorldState {
    const runtime = this.saveLoadManager!.serializeWorld({ includeRuntimeEntities: false, excludeEditorOnlyEntities: true });
    if (options.includeLights) {
      return runtime;
    }

    const filtered = runtime.entities.filter((entity) => !this.isLightEntity(entity));
    return {
      ...runtime,
      entities: filtered,
      hierarchy: this.filterHierarchy(runtime.hierarchy, new Set(filtered.map((entity) => entity.id))),
    };
  }

  private captureSceneRoot(options: { includeLights: boolean }): Object3D | null {
    const root = this.snapshotSceneRoot?.() ?? null;
    if (!root || options.includeLights) {
      return root;
    }

    const clone = root.clone(true);
    clone.children = clone.children.filter((child) => !this.isLightObject(child));
    return clone;
  }

  private orderRuntimeWorldForApply(runtimeWorld: SavedWorldState): SavedWorldState {
    const lightEntities = runtimeWorld.entities.filter((entity) => this.isLightEntity(entity));
    const nonLightEntities = runtimeWorld.entities.filter((entity) => !this.isLightEntity(entity));
    return {
      ...runtimeWorld,
      entities: [...lightEntities, ...nonLightEntities],
    };
  }

  private orderSceneRootForApply(sceneRoot: Object3D, includeLights: boolean): Object3D {
    if (!includeLights) {
      return sceneRoot;
    }

    const ordered = sceneRoot.clone(true);
    const lightChildren = ordered.children.filter((child) => this.isLightObject(child));
    const geometryChildren = ordered.children.filter((child) => !this.isLightObject(child));
    ordered.clear();
    ordered.add(...lightChildren, ...geometryChildren);
    return ordered;
  }

  private isLightEntity(entity: SavedWorldState['entities'][number]): boolean {
    return Boolean(entity.components?.light) || entity.type.toLowerCase().includes('light');
  }

  private isValidWorldPosition(position: { x: number; y: number; z: number } | null | undefined): boolean {
    if (!position) return false;
    if (![position.x, position.y, position.z].every((value) => Number.isFinite(value))) return false;
    return Math.max(Math.abs(position.x), Math.abs(position.y), Math.abs(position.z)) <= 1_000_000;
  }

  private setEntityWorldPosition(entity: EntityAdapter, position: { x: number; y: number; z: number }): void {
    if (this.sceneGraph?.getWorldTransform && this.sceneGraph.setWorldPosition) {
      this.sceneGraph.setWorldPosition(entity.id, position);
      return;
    }
    entity.setPosition?.({ ...position });
  }

  private validateRuntimeTransforms(reason: string, baselineEntityIds: Set<string>): void {
    if (!this.entityManager?.getEntities || !this.physicsSystem?.raycastFirst) return;
    const floorRays: Array<{ entity: EntityAdapter; origin: { x: number; y: number; z: number } }> = [];

    for (const entity of this.entityManager.getEntities()) {
      if (this.isRuntimePlayerEntity(entity)) continue;
      const position = entity.getPosition?.();
      if (!position || !this.isValidWorldPosition(position)) {
        console.warn('[WorldBuildService] Rejecting invalid runtime transform during editor commit', {
          reason,
          entityId: entity.id,
          position,
        });
        continue;
      }
      const localPosition = position;
      const worldPosition = this.sceneGraph?.getWorldTransform?.(entity.id)?.position;
      const validPosition = worldPosition && this.isValidWorldPosition(worldPosition)
        ? worldPosition
        : localPosition;
      if (this.sceneGraph?.setWorldPosition) this.setEntityWorldPosition(entity, validPosition);
      if (!baselineEntityIds.has(entity.id)) {
        floorRays.push({ entity, origin: { x: validPosition.x, y: validPosition.y, z: validPosition.z } });
      }
    }

    let snapped = 0;
    for (const candidate of floorRays) {
      const body = this.physicsSystem.getBody?.(candidate.entity.id);
      if (body?.isStatic || candidate.entity.type?.toLowerCase().includes('skybox')) continue;
      const hit = this.physicsSystem.raycastFirst(
        { x: candidate.origin.x, y: candidate.origin.y + 4, z: candidate.origin.z },
        { x: 0, y: -1, z: 0 },
        { maxDistance: 32, layerMask: ['environment'], ignore: [candidate.entity.id] },
      );
      if (hit && Math.abs(hit.normal.y) >= 0.45) {
        this.setEntityWorldPosition(candidate.entity, hit.point);
      } else {
        // No nearby physics surface is not permission to persist a sky spawn.
        this.setEntityWorldPosition(candidate.entity, { x: candidate.origin.x, y: 0.05, z: candidate.origin.z });
      }
      this.physicsSystem.setVelocity?.(candidate.entity.id, { x: 0, y: 0, z: 0 });
      snapped += 1;
    }
    if (snapped > 0) {
      console.info('[WorldBuildService] Ground-snapped play-mode objects before editor commit', { reason, snapped });
    }
  }

  /**
   * Mirrors the player type/marker set from purgeRuntimeEntitiesForEditorRestore
   * so the merge path and the purge path agree on what counts as a player.
   */
  private isPlayerEntity(entity: SavedWorldState['entities'][number]): boolean {
    const typeLower = entity.type.toLowerCase();
    if (typeLower === 'localplayer' || typeLower === 'player' || typeLower === 'remoteplayer') {
      return true;
    }
    const components = entity.components as Record<string, { localPlayer?: unknown; dodPlayerAvatar?: unknown; editorPlayerMarker?: unknown }> | undefined;
    return Boolean(components?.localPlayer || components?.dodPlayerAvatar || components?.editorPlayerMarker);
  }

  private isRuntimePlayerEntity(entity: EntityAdapter): boolean {
    const typeLower = entity.type?.toLowerCase() ?? '';
    return typeLower === 'localplayer' || typeLower === 'player' || typeLower === 'remoteplayer'
      || entity.hasComponent?.('localPlayer') === true
      || entity.hasComponent?.('dodPlayerAvatar') === true
      || entity.hasComponent?.('editorPlayerMarker') === true;
  }

  private isLightObject(object: Object3D): boolean {
    const candidate = object as Object3D & { isLight?: boolean };
    return candidate.isLight === true
      || object.name.toLowerCase().includes('light')
      || object.userData?.light === true;
  }

  private mergeWorldStates(base: SavedWorldState, runtime: SavedWorldState): { runtimeWorld: SavedWorldState; newEntityIds: string[]; rejectedEntityIds: string[] } {
    const mergedById = new Map(base.entities.map((entity) => [entity.id, entity]));
    const newEntityIds: string[] = [];
    const rejectedEntityIds: string[] = [];

    for (const runtimeEntity of runtime.entities) {
      if (!this.isValidWorldPosition(runtimeEntity.transform?.position)) {
        rejectedEntityIds.push(runtimeEntity.id);
        continue;
      }
      if (!mergedById.has(runtimeEntity.id)) {
        newEntityIds.push(runtimeEntity.id);
      }
      mergedById.set(runtimeEntity.id, runtimeEntity);
    }

    const mergedEntities = [...mergedById.values()];
    const allowedIds = new Set(mergedEntities.map((entity) => entity.id));

    const mergedHierarchy = {
      ...(base.hierarchy ?? {}),
      ...(runtime.hierarchy ?? {}),
    };

    return {
      runtimeWorld: {
        ...base,
        ...runtime,
        entities: mergedEntities,
        hierarchy: this.filterHierarchy(mergedHierarchy, allowedIds),
      },
      newEntityIds,
      rejectedEntityIds,
    };
  }

  private mergeSceneMaps(base: SerializedSceneMap, updated: SerializedSceneMap): SerializedSceneMap {
    const mergedById = new Map(base.entities.map((entry) => [entry.sourceEntityId, entry]));
    for (const entry of updated.entities) {
      if (this.isValidWorldPosition(entry.transform?.position)) {
        mergedById.set(entry.sourceEntityId, entry);
      }
    }

    const mergedEntities = [...mergedById.values()];

    return {
      version: base.version,
      savedAt: Date.now(),
      entityCount: mergedEntities.length,
      entities: mergedEntities,
    };
  }

  private filterHierarchy(
    hierarchy: SavedWorldState['hierarchy'] | undefined,
    allowedIds: Set<string>,
  ): SavedWorldState['hierarchy'] {
    if (!hierarchy) {
      return hierarchy;
    }

    const filtered: NonNullable<SavedWorldState['hierarchy']> = {};
    for (const [entityId, node] of Object.entries(hierarchy)) {
      if (!allowedIds.has(entityId)) {
        continue;
      }
      filtered[entityId] = {
        parentId: node.parentId && allowedIds.has(node.parentId) ? node.parentId : null,
        children: (node.children ?? []).filter((childId) => allowedIds.has(childId)),
      };
    }
    return filtered;
  }

  validateExportPayload(json: string): { success: boolean; reason?: string } {
    if (!json || typeof json !== 'string' || !json.trim()) {
      return { success: false, reason: 'Export payload is empty.' };
    }

    try {
      const parsed = JSON.parse(json) as Partial<SavedWorldState> | Record<string, unknown>;
      const record = parsed as Record<string, unknown>;
      const entities = Array.isArray((parsed as SavedWorldState).entities);
      const settings = typeof (parsed as SavedWorldState).settings === 'object' && (parsed as SavedWorldState).settings !== null;
      const titanFormat = typeof record.format === 'string' && Array.isArray(record.chunkManifest);

      if (!titanFormat && (!entities || !settings)) {
        return { success: false, reason: 'Export JSON does not match a supported world schema.' };
      }

      return { success: true };
    } catch (error) {
      return {
        success: false,
        reason: error instanceof Error ? error.message : 'Export JSON is invalid.',
      };
    }
  }

  private pruneTransientEditorNodes(): string[] {
    if (!this.sceneGraph || !this.entityManager) {
      return [];
    }

    const prunedNodeIds: string[] = [];
    for (const [entityId] of this.sceneGraph.getAllNodes()) {
      const entity = this.entityManager.getEntity(entityId);
      // Only prune truly orphaned graph nodes.
      // Inactive entities can still be valid editor prefabs and must survive build/apply.
      if (entity) {
        continue;
      }

      this.sceneGraph.unregisterEntity(entityId);
      prunedNodeIds.push(entityId);
    }

    return prunedNodeIds;
  }

  private async waitForWorldStabilization(expectedEntityCount: number): Promise<void> {
    const targetCount = Math.max(0, expectedEntityCount);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await this.nextFrame();
      const liveCount = this.entityManager?.getEntities?.().length;
      if (typeof liveCount !== 'number' || liveCount >= targetCount) {
        return;
      }
    }
  }

  /**
   * One frame, with the same hidden-tab guarantee `yieldToFrame` provides.
   *
   * WHY THIS NEEDS THE GUARD — and it is not hypothetical
   * ---------------------------------------------------
   * `requestAnimationFrame` does not fire in a hidden tab. The browser throttles
   * it to zero. This method is awaited by `waitForWorldStabilization`, which
   * loops up to FOUR times, and that in turn is awaited by
   * `buildActiveWorldBuffer` — which sits directly in the frontier launch path,
   * between the finished world build and the player's spawn.
   *
   * Observed consequence, measured: a frontier launch in a background tab
   * reached 100% "Ready" with the world fully built (`[129]` scene nodes) and
   * then stopped dead — zero entities, not even a player, overlay never
   * dismissed, no exception, no rejection. The launch trace pinned it to this
   * exact await.
   *
   * So the symptom is a launch that silently stops between two steps that both
   * report success. The frame request is kept, because on a visible tab the real
   * frame must still win and the stabilisation poll must observe a genuine
   * frame; the timer only decides the outcome when the browser has told us it
   * will not paint at all.
   */
  private async nextFrame(): Promise<void> {
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = (): void => {
          if (settled) return;
          settled = true;
          clearTimeout(guard);
          resolve();
        };
        // 250 ms is ~15 frames at 60 Hz: never reached on a visible tab, so the
        // real frame keeps its meaning; reached only when rAF is throttled out.
        const guard = setTimeout(finish, 250);
        window.requestAnimationFrame(finish);
      });
      return;
    }

    await Promise.resolve();
  }

  /**
   * Re-bind the entity renderer to the live scene root.
   *
   * The generated-world editor handoff keeps the generated level alive, so it
   * never runs `restoreEditorWorldFromBuffer` — which is the only other caller
   * of `rebindWorldVisuals`. Without this, spawn-library placement writes into
   * the gameplay scene root and the object appears in the hierarchy but not the
   * editor viewport.
   */
  rebindEditorVisuals(): void {
    this.rebindWorldVisuals();
  }

  private rebindWorldVisuals(): void {
    this.rebindEntityRendererToLiveScene('rebindWorldVisuals');

    if (!this.entityRenderer || !this.entityManager?.getEntities) {
      return;
    }

    for (const entity of this.entityManager.getEntities()) {
      if (!entity?.hasComponent?.('render')) {
        continue;
      }
      this.entityRenderer.syncEntity(entity);
    }
  }

  /**
   * Points `EntityRenderer`'s render root at the scene the viewport renders.
   *
   * Every caller just mounted a captured scene root (`setSceneRoot`), which
   * detaches the entity-root group the renderer held since bootstrap. The
   * rebind must therefore happen AGAINST THE LIVE SCENE, not as an argless
   * re-traversal of the stale reference: the stale traverse bound `meshMap`
   * to objects outside the scene graph, so restored entities updated invisible
   * copies while the viewport showed frozen clones, and anything placed after
   * the first play cycle appeared in the hierarchy but not in the viewport.
   * `Engine.getEngineScene()` is the module scene the renderer actually draws,
   * and `rebindSceneMeshes` resolves the live `entityRoot` group within it.
   */
  private rebindEntityRendererToLiveScene(reason: string): void {
    if (!this.entityRenderer?.rebindSceneMeshes) return;
    const engineScene = Engine.getEngineScene();
    if (!engineScene) {
      console.warn('[WorldBuildService] Skipping entity renderer rebind: no live engine scene', { reason });
      return;
    }
    this.entityRenderer.rebindSceneMeshes(engineScene);
  }

  /**
   * Puts a LIVE authored ground surface under the world after a scene rebuild.
   *
   * Two callers: `applyActiveWorldBuffer` (entering play) and
   * `restoreEditorWorldFromBuffer` (coming back). Both mount the captured scene
   * root, so both inherit the disposed geometry described below — the rebuild is
   * the same answer to the same question, which is why neither path may own its
   * own copy of it.
   *
   * WHY THIS EXISTS
   * ---------------
   * The editor's default world is authored over a MESH ground: a displaced
   * `static_level_ground` in the level group, deliberately not an entity, so it
   * has a real surface to raycast, paint and place on. Entering play then does
   * two things in a row:
   *
   *   1. `hardResetRuntimeState` -> `clearActiveLevel` traverses the level group
   *      and **disposes every geometry and material** in it, and
   *   2. `applyActiveWorldBuffer` restores the raw scene snapshot, whose meshes
   *      are CLONES that share those same geometry and material instances
   *      (`Object3D.clone()` copies references, not GPU buffers).
   *
   * So the restored ground was not missing from the scene graph — it was
   * present, in the right place, with geometry whose buffers had been deleted.
   * It rendered as nothing, and the player fell through a world that had "a
   * ground" if you only counted objects.
   *
   * THAT is why this does not trust what it finds. When the buffer says the
   * world was authored on a mesh ground, any inherited ground is removed and a
   * fresh one is built from the same builder the editor uses. Two consequences,
   * both deliberate:
   *
   *   - the play ground and the editor ground cannot drift, because there is one
   *     function that makes either of them, and
   *   - a stale ground is never left in the graph to z-fight with the new one.
   *
   * Silent when: the world had no mesh ground (nothing to restore), or no
   * builder was injected (a host that does not own terrain).
   */
  private restoreAuthoredGroundIfMissing(): void {
    if (this.activeWorldBuffer?.hasMeshGround !== true) return;

    const scene = this.getScene();
    const ground = this.createDefaultGround?.() ?? null;
    if (!scene || !ground) {
      console.warn('[WorldBuildService] World was authored on a mesh ground and no default ground builder is available', {
        reason: this.activeWorldBuffer.reason,
      });
      return;
    }

    const inherited = this.findMeshGroundObjects();
    for (const stale of inherited) {
      // Removed, never disposed: the geometry is the torn-down level group's,
      // which `clearActiveLevel` has already released. Disposing it a second time
      // would be harmless in three.js and wrong in principle — this service did
      // not create it.
      const parent = stale.parent;
      parent?.remove(stale);
      this.pruneEmptyAncestors(parent);
    }

    scene.add(ground);
    console.info('[WorldBuildService] Rebuilt the authored mesh ground for the applied world', {
      reason: this.activeWorldBuffer.reason,
      ground: ground.name,
      replaced: inherited.length,
    });
  }

  /**
   * Every mesh ground currently mounted in the scene.
   *
   * Keyed on `isStaticLevelGround`, the same flag `hasSceneMeshGround` and the
   * culling registry read, so "what counts as the ground" has one definition.
   */
  private findMeshGroundObjects(): Object3D[] {
    const scene = this.getScene();
    if (!scene) return [];
    const found: Object3D[] = [];
    scene.traverse((object) => {
      if (object.userData?.isStaticLevelGround === true) found.push(object);
    });
    return found;
  }

  /**
   * Walks up from a node that has just been emptied and removes the empty
   * groups it leaves behind, stopping at anything that still holds content (or
   * at the scene, which is never removed).
   *
   * The stale ground lives inside the restored level group. Removing only the
   * mesh would leave that whole group mounted with a dead skybox and nothing
   * else — and the group name is what the hierarchy panel lists, so an empty
   * "flat_test_map_editor_preview" row would read as a level that is still
   * there.
   */
  private pruneEmptyAncestors(start: Object3D | null): void {
    const scene = this.getScene();
    let node = start;
    while (node && node !== scene && node.parent && node.children.length === 0) {
      const parent = node.parent;
      parent.remove(node);
      node = parent;
    }
  }

  /**
   * Detect a mesh-based static ground (e.g. from buildFlatTestMap level
   * groups) in the live scene. The entity-type check alone misses these, and
   * creating the entity-based WorldGround on top of a mesh ground rendered
   * two coincident ground planes (z-fighting).
   */
  private hasSceneMeshGround(): boolean {
    return this.findMeshGroundObjects().length > 0;
  }

  private ensureEnvironmentEntities(): void {
    if (!this.entityManager || !this.entityManager.getEntities || !this.entityManager.createEntity || !this.entityRenderer) {
      return;
    }

    const existing = new Set<string>();
    for (const entity of this.entityManager.getEntities()) {
      if (entity?.type) {
        existing.add(entity.type);
      }
    }

    if (!existing.has('Skybox')) {
      const skyboxEntity = this.entityManager.createEntity('Skybox', {
        position: { x: 0, y: 70, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
      });
      if (skyboxEntity?.addComponent) {
        skyboxEntity.addComponent({
          name: 'render',
          data: {
            meshType: 'box',
            // Sky-blue, but the important part is `transparent` + low opacity
            // below: this box ENCLOSES the player. It was rendered fully opaque
            // and lit, so it read as a giant white wall filling the screen that
            // the player could walk straight through — it has no collider, by
            // design. Rendering it as a faint, unlit shell keeps the horizon
            // tint without occluding play.
            //
            // SIZE: 12km x 400m x 12km. The old 520x220x520 fit the legacy
            // 1km² flat test map. On Aurelia Frontier (10km x 10km playable)
            // the old box was TINY — the player walked through its walls and
            // saw them as a "giant transparent wall" at eye level. The new
            // size encloses the full playable area with 1km margin on every
            // side and enough vertical clearance for the tallest peaks.
            color: 0x8eb6d8,
            geometry: { width: 12000, height: 400, depth: 12000 },
            transparent: true,
            opacity: 0.08,
            emissive: 0x8eb6d8,
            emissiveIntensity: 1,
            roughness: 1,
            metalness: 0,
            flatShading: false,
          },
        });
        skyboxEntity.addComponent({
          name: 'editorPlacement',
          data: {
            serialize: true,
            kind: 'entity',
            entityType: 'Skybox',
            authority: 'local',
            label: 'Skybox',
          },
        });
      }
      if (skyboxEntity) {
        this.entityRenderer.syncEntity(skyboxEntity);
      }
    }

    const hasGroundEntity = existing.has('WorldGround') || existing.has('EditorObject_Floor');
    if (!hasGroundEntity && this.hasSceneMeshGround()) {
      // The checkerboard/editor level ground can be mesh-only. Expose it as a
      // non-rendering ECS marker so it appears as a locked WORLD FLOOR row in
      // the hierarchy without creating duplicate geometry.
      const groundMarker = this.entityManager.createEntity('WorldGround', {
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
      });
      groundMarker?.addComponent?.({
        name: 'locked',
        data: { reason: 'static_ground', immovable: true },
      });
      groundMarker?.addComponent?.({
        name: 'editorPlacement',
        data: {
          serialize: true,
          kind: 'entity',
          entityType: 'WorldGround',
          authority: 'local',
          label: 'WORLD FLOOR',
        },
      });
    } else if (!hasGroundEntity) {
      const groundEntity = this.entityManager.createEntity('WorldGround', {
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: -Math.PI / 2, y: 0, z: 0 },
      });
      groundEntity?.addComponent?.({
        name: 'render',
        data: {
          meshType: 'plane',
          color: 0xd4d4d4,
          geometry: {
            width: 160,
            height: 160,
            widthSegments: 64,
            heightSegments: 64,
          },
          texture: {
            type: 'checkerboard',
            colorA: '#d4d4d4',
            colorB: '#999999',
            repeat: { x: 64, y: 64 },
          },
        },
      });
      groundEntity?.addComponent?.({
        name: 'locked',
        data: {
          reason: 'static_ground',
          immovable: true,
        },
      });
      groundEntity?.addComponent?.({
        name: 'editorPlacement',
        data: {
          serialize: true,
          kind: 'entity',
          entityType: 'WorldGround',
          authority: 'local',
          label: 'Ground',
        },
      });
      if (groundEntity) {
        this.entityRenderer.syncEntity(groundEntity);
      }
    }

    // A single "Skylight" is the editor baseline. `Skylight` and `SkyLight` are
    // the SAME authored light (the capitalisation differs in the type string),
    // but the two guards below were written independently and each created its
    // own entity, so every world ended up with two directional lights: a
    // "Skylight" and a "Sky Light" row in the hierarchy. Treat the pair as one
    // slot and create only the canonical `Skylight`.
    const hasSkylightEntity = existing.has('Skylight')
      || existing.has('WorldSkylight')
      || existing.has('SkyLight');
    if (!hasSkylightEntity) {
      const skylightEntity = this.entityManager.createEntity('Skylight', {
        position: { x: 0, y: 40, z: 0 },
        rotation: { x: -0.8, y: 0.6, z: 0 },
      });
      skylightEntity?.addComponent?.({
        name: 'light',
        data: {
          type: 'directional',
          color: 0xb8d7ff,
          intensity: 1.1,
          // FALSE. This is the editor BASELINE light — it exists so a scene is never
          // black before anything is authored, not to be a level's shadow authority.
          //
          // It said `true`, and `ensureEditorEnvironment()` runs from
          // `LevelPersistenceService` on every level load, so this stacked a third
          // shadow map onto every loaded level. It earned nothing for it: an entity
          // directional light's shadow camera is three's default ortho, a 10 m box at
          // the origin. A real shadow pass per frame for a postage stamp, darkening
          // the spawn area where the player starts and looking everywhere else.
          //
          // Whatever ends up casting the world's shadows, it is not a placeholder
          // nobody asked to be one — that is the level's own sun via
          // `createLevelSun`, or the global camera-following fallback.
          castShadow: false,
        },
      });
      skylightEntity?.addComponent?.({
        name: 'editorPlacement',
        data: {
          serialize: true,
          kind: 'light',
          entityType: 'Skylight',
          authority: 'local',
          label: 'Skylight',
        },
      });
      if (skylightEntity) {
        this.entityRenderer.syncEntity(skylightEntity);
      }
    }
    // The former `SkyLight` spotlight block was removed here. It duplicated the
    // `Skylight` directional light above (only the type-name capitalisation
    // differed), which is why the hierarchy showed both a "Sky Light" and a
    // "Skylight" row. The canonical `Skylight` above owns the baseline light.
  }

  private purgeRuntimeEntitiesForEditorRestore(): void {
    const entities = this.entityManager?.getEntities?.() ?? [];
    const destroyEntity = this.entityManager?.destroyEntity;
    if (!destroyEntity || entities.length === 0) {
      return;
    }

    // The editor world is fully restored from the active world buffer immediately
    // after this purge (setSceneRoot + deserializeScene), so every runtime entity
    // created during the play session must go. Removing only player entities left
    // non-player runtime entities (props, mobs, loot) orphaned in the ECS — their
    // THREE.js objects were replaced by the buffer's scene root, but their ECS
    // entries survived, producing ghost entities the gizmo could not select and
    // the hierarchy could not delete.
    let removed = 0;
    for (const entity of entities) {
      if (destroyEntity.call(this.entityManager, entity.id)) {
        removed += 1;
      }
    }

    if (removed > 0) {
      gameBus.emit('stateMutation', {
        source: 'WorldBuildService',
        path: 'entities.runtimeCleanup',
        changedCount: removed,
      });
    }
  }
}