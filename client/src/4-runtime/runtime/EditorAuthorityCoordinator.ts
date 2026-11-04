import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { gameBus } from '../../1-kernel/core/EventBus';
import type { PrefabSystem } from '../../2-systems/gameplay/systems/spawning/PrefabSystem';
import type { SpawnSystem } from '../../2-systems/gameplay/systems/spawning/SpawnSystem';
import { validateModelIntegrity } from '../../2-systems/gameplay/systems/assets/ModelIntegrity';
import { resolvePrefabVisualSource } from '../../2-systems/gameplay/systems/assets/PrefabVisualSource';
import type { MultiplayerClient } from '../../3-network/network/MultiplayerClient';
import type { SpawnLibraryMetadata } from '../ui/SpawnLibraryMetadata';
import type { UndoRedoSystem } from '@engine/1-kernel/core/public-api';
import type { SaveLoadManager } from '@engine/1-kernel/core/public-api';
import type { WorldObjectAuthorityService } from '../../2-systems/gameplay/game/WorldObjectAuthorityService';
import type { ClientWorldRuntimeCoordinator } from './coordinators/ClientWorldRuntimeCoordinator';
import {
  DeleteEntityCommand,
  SpawnEntityCommand,
  TransformEntityCommand,
  type EditorEntityCommandServices,
} from '../editor/commands/EditorEntityTransactions';

interface EditorMenuAdapter {
  setSpawnLibrary(entries: Array<SpawnLibraryMetadata & {
    spawn: (position: { x: number; y: number; z: number }) => any;
    buildSpawnRequest?: (position: { x: number; y: number; z: number }) => {
      entityType: string;
      position: { x: number; y: number; z: number };
      rotation: { x: number; y: number; z: number };
      renderData: {
        meshType: string;
        color: number;
        geometry: Record<string, unknown>;
      };
    } | null;
  }>): void;
  refreshSelectedEntity(): void;
  // The five handlers below all accept `| null`, because `destroy()` detaches
  // them. Detaching on teardown is a normal lifecycle operation, not an
  // exceptional one, so the port has to be able to express it. Without `| null`
  // the only ways to make `setOnX(null)` compile are an `any` cast or an
  // `as never` — both of which switch off the type check that exists to stop
  // someone later invoking a detached handler. The concrete `EditorMenu`
  // setters already accept null; this adapter was the stricter, and wrong, side
  // of the contract.
  setOnEntityRemoveRequest(handler: ((entity: { id: string; type: string; hasComponent(name: string): boolean }) => boolean) | null): void;
  setOnSpawnRequested(handler: ((data: {
    entityType: string;
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number };
    renderData: {
      meshType: string;
      color: number;
      geometry: Record<string, unknown>;
    };
  }) => boolean) | null): void;
  setOnEntityPlaced(handler: ((data: {
    id: string;
    entityType: string;
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number };
    renderData?: Record<string, unknown>;
  }) => void) | null): void;
  setOnEntityRemoved(handler: ((id: string) => void) | null): void;
  setOnTransformApplied(handler: ((data: {
    id: string;
    before: unknown;
    after: unknown;
  }) => void) | null): void;
}

interface GizmoTransformCommit {
  id: string;
  position: { x: number; y: number; z: number };
  rotation: { x: number; y: number; z: number };
  scale: { x: number; y: number; z: number };
  previousPosition: { x: number; y: number; z: number };
  previousRotation: { x: number; y: number; z: number };
  previousScale: { x: number; y: number; z: number };
}

interface GizmoSystemAdapter {
  // `| null` for the same reason as the five `EditorMenuAdapter` handlers:
  // `destroy()` detaches. The concrete `GizmoSystem` setter has accepted null
  // all along (GizmoSystem.ts:298) — this adapter was the side of the contract
  // that had drifted.
  setOnEntityTransformCommitted(handler: ((data: {
    primaryId: string;
    entities: GizmoTransformCommit[];
  }) => void) | null): void;
}

interface EditorAuthorityCoordinatorConfig {
  prefabSystem: PrefabSystem;
  spawnSystem: SpawnSystem;
  mpClient: MultiplayerClient;
  undoRedoSystem: UndoRedoSystem;
  saveLoadManager: SaveLoadManager | null;
  worldObjectAuthorityService: WorldObjectAuthorityService;
  worldRuntime: ClientWorldRuntimeCoordinator;
  editorMenu: EditorMenuAdapter | null;
  gizmoSystem: GizmoSystemAdapter | null;
}

export class EditorAuthorityCoordinator {
  private readonly prefabSystem: PrefabSystem;
  private readonly spawnSystem: SpawnSystem;
  private readonly mpClient: MultiplayerClient;
  private readonly undoRedoSystem: UndoRedoSystem;
  private readonly saveLoadManager: SaveLoadManager | null;
  private readonly worldObjectAuthorityService: WorldObjectAuthorityService;
  private readonly worldRuntime: ClientWorldRuntimeCoordinator;
  private readonly editorMenu: EditorMenuAdapter | null;
  private readonly gizmoSystem: GizmoSystemAdapter | null;
  private lastEditorSnapshot: unknown = null;
  private wired = false;

  constructor(config: EditorAuthorityCoordinatorConfig) {
    this.prefabSystem = config.prefabSystem;
    this.spawnSystem = config.spawnSystem;
    this.mpClient = config.mpClient;
    this.undoRedoSystem = config.undoRedoSystem;
    this.saveLoadManager = config.saveLoadManager;
    this.worldObjectAuthorityService = config.worldObjectAuthorityService;
    this.worldRuntime = config.worldRuntime;
    this.editorMenu = config.editorMenu;
    this.gizmoSystem = config.gizmoSystem;
  }

  setLastEditorSnapshot(snapshot: unknown): void {
    this.lastEditorSnapshot = snapshot ?? this.lastEditorSnapshot;
    this.syncEditorPrefabLibrary();
  }

  getLastEditorSnapshot(): unknown {
    return this.lastEditorSnapshot;
  }

  syncEditorPrefabLibrary(): void {
    if (!this.editorMenu) return;

    validateModelIntegrity(this.prefabSystem);

    const catalogEntries = this.prefabSystem.getSpawnCatalog?.() ?? this.prefabSystem.listPrefabs().map((prefabName) => {
      const prefab = this.prefabSystem.getPrefab(prefabName);
      return {
        id: prefabName,
        entityType: prefab?.entityType ?? prefabName,
        // The presentation fields are left EMPTY on purpose. The spawn library
        // below reads `catalogEntry.X || presentation.X`, and `presentation` is
        // `getPrefabSpawnPresentation`'s whole job — but a placeholder here is
        // truthy, so it won and every prefab in the editor was filed under
        // "Prefabs" with a grey square and the generic description, whichever
        // branch of the classifier it actually belonged to. An empty string is
        // the documented "unknown, derive it" value for these fields.
        label: '',
        category: '',
        description: '',
        glyph: '',
        accentColor: '',
        assetUrl: prefab?.assetKey ? `/assets/models/${prefab.assetKey}.glb` : null,
        tags: [...(prefab?.tags ?? [])],
        aliases: [],
      };
    });

    this.editorMenu.setSpawnLibrary(
      catalogEntries.filter((catalogEntry) => !this.shouldHideFromEditorSpawnLibrary(catalogEntry.id)).map((catalogEntry) => {
        const prefabName = catalogEntry.id;
        const prefab = this.prefabSystem.getPrefab(prefabName);
        const presentation = this.getPrefabSpawnPresentation(prefabName, prefab);
        return {
          id: prefabName,
          label: catalogEntry.label || presentation.label,
          category: catalogEntry.category || presentation.category,
          glyph: catalogEntry.glyph || presentation.glyph,
          accentColor: catalogEntry.accentColor || presentation.accentColor,
          description: catalogEntry.description || presentation.description,
          prefabId: prefabName,
          entityType: catalogEntry.entityType,
          assetUrl: catalogEntry.assetUrl,
          tags: catalogEntry.tags,
          aliases: catalogEntry.aliases,
          spawn: (position) => this.spawnSystem.spawnPrefab(prefabName, {
            position,
            clearance: Math.max(1.5, prefab?.minSpacing ?? 1.5),
            tag: 'prefab',
          }),
          buildSpawnRequest: (position) => {
            const color = prefab?.color ?? 0xffffff;
            const renderData = prefab
              ? (() => {
                  const visual = resolvePrefabVisualSource(prefab);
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
                    case 'primitive':
                      return {
                        meshType: 'box',
                        color,
                        geometry: { width: 1, height: 1, depth: 1 },
                      };
                    default:
                      console.warn('[EditorAuthorityCoordinator] unexpected visual kind:', visual.kind);
                      return {
                        meshType: 'box',
                        color,
                        geometry: { width: 1, height: 1, depth: 1 },
                      };
                  }
                })()
              : {
                  meshType: 'box',
                  color,
                  geometry: { width: 1, height: 1, depth: 1 },
                };

            return {
              entityType: prefab?.entityType ?? prefabName,
              position: { ...position },
              rotation: { x: 0, y: 0, z: 0 },
              renderData,
            };
          },
        };
      }),
    );
  }

  private shouldHideFromEditorSpawnLibrary(prefabName: string): boolean {
    const prefab = this.prefabSystem.getPrefab(prefabName);
    const tags = new Set((prefab?.tags ?? []).map((tag) => String(tag).toLowerCase()));
    const type = (prefab?.entityType ?? '').toLowerCase();
    return tags.has('runtime') && (type === 'player' || tags.has('player'));
  }

  wire(): void {
    if (this.wired) return;
    this.wired = true;
    if (this.gizmoSystem) {
      this.gizmoSystem.setOnEntityTransformCommitted((data) => {
        const entityManager = Engine.getEntityManager();
        const editableCommits = data.entities
          .map((commit) => ({
            commit,
            entity: entityManager?.getEntity(commit.id) ?? null,
          }))
          .filter((entry) => entry.entity && this.worldRuntime.isEditorEditableEntity(entry.entity));

        if (editableCommits.length === 0) return;

        const selectionSystem = Engine.getSelectionSystem();
        const sceneGraph = Engine.getSceneGraph();
        if (!entityManager) return;
        const services: EditorEntityCommandServices = {
          entityManager,
          entityRenderer: Engine.getEntityRenderer(),
          sceneGraph,
          selection: selectionSystem,
        };
        const transformCommand = new TransformEntityCommand(
          editableCommits.length === 1
            ? `Transform ${editableCommits[0].entity!.type}`
            : `Transform ${editableCommits.length} entities`,
          editableCommits.map(({ commit }) => ({
            id: commit.id,
            before: {
              position: { ...commit.previousPosition },
              rotation: { ...commit.previousRotation },
              scale: { ...commit.previousScale },
            },
            after: {
              position: { ...commit.position },
              rotation: { ...commit.rotation },
              scale: { ...commit.scale },
            },
          })),
          services,
        );
        if (!transformCommand.isEmpty()) {
          this.undoRedoSystem.pushCompletedAction(transformCommand);
        }

        this.editorMenu?.refreshSelectedEntity();
        if (!this.mpClient.connected) return;

        for (const { commit, entity } of editableCommits) {
          const renderData = entity!.getComponent('render')?.data;
          if (!renderData) {
            continue;
          }

          this.mpClient.sendWorldObjectUpdate({
            id: commit.id,
            entityType: entity!.type,
            position: commit.position,
            rotation: commit.rotation,
            renderData: renderData as { meshType: string; color: number; geometry: Record<string, unknown> },
          });
        }
      });
    }

    if (!this.editorMenu) return;

    this.editorMenu.setOnSpawnRequested((data) => {
      const prefabName = this.prefabSystem.findPrefabNameByEntityType(data.entityType)
        ?? (this.prefabSystem.getPrefab(data.entityType) ? data.entityType : null);
      if (prefabName) {
        gameBus.emit('EDITOR_SPAWN_PREFAB', {
          prefabId: prefabName,
          position: data.position,
          rotation: data.rotation,
          source: 'ui',
          timestamp: Engine.time.now(),
        });
        return true;
      }

      if (!this.mpClient.connected) return false;
      this.mpClient.sendWorldObjectPlace({
        id: `world_object_request_${Engine.time.now()}_${Engine.random.next().toString(36).slice(2, 8)}`,
        entityType: data.entityType,
        position: data.position,
        rotation: data.rotation,
        renderData: data.renderData,
      });
      return true;
    });

    this.editorMenu.setOnEntityRemoveRequest((entity) => {
      if (entity.hasComponent('prefab')) {
        this.prefabSystem.remove(entity.id);
        return true;
      }
      return Engine.getEntityManager()?.destroyEntity(entity as never) ?? false;
    });

    this.editorMenu.setOnEntityPlaced((data) => {
      const entity = Engine.getEntityManager()?.getEntity(data.id);
      if (entity) {
        this.worldObjectAuthorityService.sendPlacedEntity(entity, data.entityType);
        this.undoRedoSystem.pushCompletedAction(new SpawnEntityCommand(
          entity.toJSON(),
          this.getCommandServices(),
          `Spawn ${data.entityType}`,
        ));
      } else {
        this.worldObjectAuthorityService.trackLocalPlacement(data.id);
        if (this.mpClient.connected && data.renderData) {
          this.mpClient.sendWorldObjectPlace({
            id: data.id,
            entityType: data.entityType,
            position: data.position,
            rotation: data.rotation,
            renderData: data.renderData as { meshType: string; color: number; geometry: Record<string, unknown> },
          });
        }
      }
      this.lastEditorSnapshot = this.saveLoadManager?.serializeWorld({ includeRuntimeEntities: false }) ?? this.lastEditorSnapshot;
    });

    this.editorMenu.setOnEntityRemoved((id) => {
      const entity = Engine.getEntityManager()?.getEntity(id);
      if (entity) {
        const sceneGraph = Engine.getSceneGraph();
        this.undoRedoSystem.pushCompletedAction(new DeleteEntityCommand(
          entity.toJSON(),
          this.getCommandServices(),
          `Delete ${entity.type}`,
          sceneGraph?.getParent(id) ?? null,
        ));
      }
      this.worldObjectAuthorityService.sendRemovedAuthority(id);
      this.lastEditorSnapshot = this.saveLoadManager?.serializeWorld({ includeRuntimeEntities: false }) ?? this.lastEditorSnapshot;
    });

    this.editorMenu.setOnTransformApplied((data) => {
      // Prove the payload before it reaches the undo stack. See
      // `isTransformSnapshot` — without this the six reads below are untyped
      // and a malformed payload silently produces a broken undo entry.
      if (!this.isTransformSnapshot(data.before) || !this.isTransformSnapshot(data.after)) {
        console.warn(
          '[EditorAuthorityCoordinator] setOnTransformApplied: payload had no usable before/after ' +
            'transform; skipping the undo entry rather than recording a corrupted snapshot.',
        );
        return;
      }
      const entity = Engine.getEntityManager()?.getEntity(data.id);
      if (!entity) return;
      this.worldObjectAuthorityService.syncAuthorityTransformForEntity(data.id);
      this.undoRedoSystem.pushCompletedAction(new TransformEntityCommand(
        `Edit ${entity.type}`,
        [{
          id: entity.id,
          before: {
            position: { ...data.before.position },
            rotation: { ...data.before.rotation },
            scale: { ...data.before.scale },
          },
          after: {
            position: { ...data.after.position },
            rotation: { ...data.after.rotation },
            scale: { ...data.after.scale },
          },
        }],
        this.getCommandServices(),
      ));
      this.lastEditorSnapshot = this.saveLoadManager?.serializeWorld({ includeRuntimeEntities: false }) ?? this.lastEditorSnapshot;
    });
  }

  /**
   * Runtime type guard for the undo/redo transform payload.
   *
   * `setOnTransformApplied` declares `before`/`after` as `unknown`, so the six
   * property reads that build the undo entry could not be checked. The cast
   * that would silence this is exactly the "implicit any" the authority layer
   * must not contain: a transform snapshot arriving malformed would otherwise
   * be spread into a `TransformEntityCommand` and corrupt the undo stack with
   * `undefined` components.
   *
   * Numbers are checked but NaN is not rejected here, deliberately: a NaN in
   * an editor transform is a UI-level concern, and the command's own
   * validation is the right place to reject it. This guard's job is to prove
   * the SHAPE, which is all the type system can honestly promise.
   */
  private isTransformSnapshot(value: unknown): value is {
    position: { x: number; y: number; z: number };
    rotation: { x: number; y: number; z: number };
    scale: { x: number; y: number; z: number };
  } {
    if (typeof value !== 'object' || value === null) return false;
    const candidate = value as Record<string, unknown>;
    return (
      this.isVec3(candidate.position) &&
      this.isVec3(candidate.rotation) &&
      this.isVec3(candidate.scale)
    );
  }

  private isVec3(value: unknown): value is { x: number; y: number; z: number } {
    if (typeof value !== 'object' || value === null) return false;
    const candidate = value as Record<string, unknown>;
    return (
      typeof candidate.x === 'number' &&
      typeof candidate.y === 'number' &&
      typeof candidate.z === 'number'
    );
  }

  destroy(): void {
    if (!this.wired) return;
    this.wired = false;
    this.gizmoSystem?.setOnEntityTransformCommitted(null);
    this.editorMenu?.setOnEntityPlaced(null);
    this.editorMenu?.setOnEntityRemoved(null);
    this.editorMenu?.setOnEntityRemoveRequest(null);
    this.editorMenu?.setOnTransformApplied(null);
    this.editorMenu?.setOnSpawnRequested(null);
  }

  private getCommandServices(): EditorEntityCommandServices {
    return {
      entityManager: Engine.getEntityManager()!,
      entityRenderer: Engine.getEntityRenderer(),
      sceneGraph: Engine.getSceneGraph(),
      selection: Engine.getSelectionSystem(),
      onEntityRestored: () => this.prefabSystem.rebuildFromEntityManager(),
    };
  }

  private createSnapshotAction(label: string, before: unknown, after: unknown) {
    return {
      label,
      undo: () => {
        if (before && this.saveLoadManager) {
          this.saveLoadManager.deserializeWorld(before as never);
          this.worldRuntime.restoreRuntimeSnapshot(before, () => this.syncEditorPrefabLibrary());
        }
      },
      redo: () => {
        if (after && this.saveLoadManager) {
          this.saveLoadManager.deserializeWorld(after as never);
          this.worldRuntime.restoreRuntimeSnapshot(after, () => this.syncEditorPrefabLibrary());
        }
      },
    };
  }

  /**
   * Presentation data for one entry in the editor spawn library.
   *
   * `label` is added here rather than on each of the ~20 branch returns in
   * `resolvePrefabSpawnPresentation`, because the call site reads
   * `catalogEntry.label || presentation.label` and the right-hand operand did
   * not exist: the fallback was dead code, and the compiler was the only thing
   * that noticed. Adding the field per branch would mean 20 edits that can
   * silently drift apart; adding it once at the boundary cannot.
   */
  private getPrefabSpawnPresentation(prefabName: string, prefab: ReturnType<PrefabSystem['getPrefab']>): {
    label: string;
    category: string;
    glyph: string;
    accentColor: string;
    description: string;
  } {
    const presentation = this.resolvePrefabSpawnPresentation(prefabName, prefab);
    // The prefab id is the last-resort label. It is not prettified here on
    // purpose: the catalog entry's own `label` is the intended source and this
    // only fires when it is empty, at which point the raw id is more useful for
    // identifying the asset than a guessed display name.
    return { ...presentation, label: prefabName };
  }

  private resolvePrefabSpawnPresentation(prefabName: string, prefab: ReturnType<PrefabSystem['getPrefab']>): {
    category: string;
    glyph: string;
    accentColor: string;
    description: string;
  } {
    const tags = new Set(prefab?.tags ?? []);
    const name = prefabName.toLowerCase();
    const type = (prefab?.entityType ?? '').toLowerCase();

    if (name.includes('pickup') || tags.has('pickup') || type.includes('pickup')) {
      if (name.includes('ammo')) {
        return { category: 'Pickups', glyph: '◫', accentColor: '#d0a25e', description: 'Ammo pickup for combat and HUD validation.' };
      }
      if (name.includes('med')) {
        return { category: 'Pickups', glyph: '+', accentColor: '#d96d6d', description: 'Health pickup for recovery and inventory testing.' };
      }
      if (name.includes('shotgun')) {
        return { category: 'Pickups', glyph: '⌁', accentColor: '#d8b06d', description: 'Weapon pickup for loadout and toolbar validation.' };
      }
      return { category: 'Pickups', glyph: '◇', accentColor: '#c7a766', description: 'Gameplay pickup for interaction and inventory loops.' };
    }

    if (name.includes('light')) {
      return { category: 'Lighting', glyph: '✦', accentColor: '#e7d37e', description: 'Lighting prop for mood, readability, and VFX checks.' };
    }

    if (tags.has('altar') || name.includes('altar') || name.includes('chalice') || name.includes('pentagram')) {
      return { category: 'Tropical Horror/Altars & Rituals', glyph: '✹', accentColor: '#a54b3d', description: 'Occult altars and ritual props for dark jungle scenes.' };
    }

    if (tags.has('flora') || name.includes('palm') || name.includes('fern') || name.includes('mushroom') || name.includes('vine') || tags.has('plant')) {
      return { category: 'Tropical Horror/Flora', glyph: '🌿', accentColor: '#4d8f52', description: 'Cursed jungle flora for foliage, ambiance, and hazard dressing.' };
    }

    if (tags.has('fetish') || name.includes('mask') || name.includes('totem') || name.includes('effigy') || name.includes('rattle') || name.includes('scroll')) {
      return { category: 'Tropical Horror/Fetishes & Masks', glyph: '☯', accentColor: '#8f6f68', description: 'Tribal fetish props and voodoo masks for cinematic horror staging.' };
    }

    if (name.startsWith('fx_') || tags.has('fx') || name.includes('torch') || name.includes('glow') || name.includes('mist') || name.includes('spore') || name.includes('wisp')) {
      return { category: 'Tropical Horror/FX', glyph: '☄', accentColor: '#9050ff', description: 'Eldritch FX and ambient light props for horror atmosphere.' };
    }

    if (name.startsWith('enemy_') || tags.has('enemy') || type.includes('enemy')) {
      return { category: 'Tropical Horror/Abominations', glyph: '☠', accentColor: '#d96d6d', description: 'Cursed jungle enemies for combat, AI, and encounter testing.' };
    }

    if (name.includes('tree') || name.includes('rock')) {
      return { category: 'Environment', glyph: '△', accentColor: '#6fb082', description: 'Environment dressing for scale, silhouette, and scene readability.' };
    }

    if (name.includes('crate') || name.includes('barrel') || name.includes('locker') || tags.has('prop')) {
      return { category: 'Props', glyph: '▣', accentColor: '#8ea2c7', description: 'Physical scene prop for interaction, collision, and composition.' };
    }

    return {
      category: 'Prefabs',
      glyph: '◼',
      accentColor: '#8a8a8a',
      description: prefab?.tags?.length ? prefab.tags.join(' · ') : (prefab?.entityType ?? 'Registered prefab'),
    };
  }
}
