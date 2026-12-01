import * as THREE from 'three';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';
import { Entity, FeatureManager, FeatureKey, FEATURE_META } from '@engine/1-kernel/core/public-api';
import { gameBus, logEvent } from '@engine/1-kernel/core/public-api';import { editorWarn, editorInfo, editorError } from '../../editor/EditorLogger';import { getEditorRuntimeContext } from '../../editor/EditorRuntimeContext';import { PrefabDefinition } from '../../../2-systems/gameplay/systems/spawning/PrefabSystem';
import { getSavedLevelNames, loadLevelFromStorage, runWithLoading } from '../../ui/LevelPersistence';
import type { GameModeSystem } from '../../../2-systems/gameplay/game/GameModeSystem';
import type { GameLaunchCoordinator } from '@engine/4-runtime/runtime/GameLaunchCoordinator';
import type { ScriptedLevelSystem } from '../../../2-systems/gameplay/game/ScriptedLevelSystem';
import type { MultiplayerClient } from '../../../3-network/network/MultiplayerClient';
import type { GameAudioManager } from '../../../2-systems/gameplay/systems/audio/GameAudioManager';
import type { MenuIdentitySystem } from '../../ui/MenuIdentitySystem';
import type { UICompositionCoordinator } from '../../ui/UICompositionCoordinator';
import type { ClientWorldRuntimeCoordinator } from '../coordinators/ClientWorldRuntimeCoordinator';
import { stopVerdantHubAtmosphere } from '../verdant/VerdantHubAtmosphere';
import type { MultiplayerRuntimeCoordinator } from '../coordinators/MultiplayerRuntimeCoordinator';
import { EditorDockLayout } from '../../ui/docking/EditorDockLayout';
import { AuthAvatarBadge } from '../../ui/docking/AuthAvatarBadge';
import { CommandPalette } from '../../ui/docking/CommandPalette';
import { EditorSelectionStore } from '../../ui/docking/EditorSelectionStore';
import { GridSpawnLibrary } from '../../ui/docking/GridSpawnLibrary';
import { ModelBrowserPanel } from '../../ui/docking/ModelBrowserPanel';
import * as AssetRegistry from '@engine/2-systems/gameplay/systems/assets/AssetRegistry';
import { HierarchyPanel } from '../../ui/docking/HierarchyPanel';
import { InspectorPanel } from '../../ui/docking/InspectorPanel';
import { SystemsPanel } from '../../ui/docking/SystemsPanel';
import { TabbedBottomPanel } from '../../ui/docking/TabbedBottomPanel';
import { ThemeManager } from '../../ui/docking/ThemeManager';
import { TopActionBar } from '../../ui/docking/TopActionBar';
import { PrefabGeneratorPanel } from '../../ui/prefab-generator/PrefabGeneratorPanel';
import { ModelBuilderPanel } from '../../ui/model-builder/ModelBuilderPanel';
import type { LifecycleOrchestrator } from '../../debug/LifecycleOrchestrator';
import { RendererRebindService } from '../RendererRebindService';
import type { WorldBuildService } from '../WorldBuildService';
import { EditorSyncBackListener } from '../EditorSyncBackListener';
import type { ItemSpawnService } from '../spawn/ItemSpawnService';
import type { UndoRedoSystem } from '../../../1-kernel/core/UndoRedoSystem';
import { EditorInputSafetyGuard } from '../../editor/EditorInputSafetyGuard';
import { WorldEnvironmentService } from '../../editor/WorldEnvironmentService';
import type { SpawnLibraryMetadata } from '../../../4-runtime/ui/SpawnLibraryMetadata';

/**
 * `Entity.createEntity(type, transform)` requires BOTH position and rotation;
 * a position-only literal does not satisfy the `Transform` contract. Logical
 * groups/folders have no meaningful transform, so they are created at the
 * origin with a zeroed rotation.
 */
const IDENTITY_TRANSFORM = {
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0 },
} as const;

interface CreateRuntimeUiCompositionCoordinatorOptions {
  modeManager: ReturnType<typeof Engine.getModeManger> | null;
  engineController: NonNullable<ReturnType<typeof Engine.getEngineController>>;
  mpClient: MultiplayerClient;
  gameLaunchCoordinator: GameLaunchCoordinator;
  audioManager: GameAudioManager;
  worldRuntime: ClientWorldRuntimeCoordinator;
  multiplayerRuntime: MultiplayerRuntimeCoordinator;
  scriptedLevelSystem: ScriptedLevelSystem | null;
  engineGameModes: GameModeSystem;
  menuIdentitySystem: MenuIdentitySystem;
  debugManager: { enable: () => void };
  lifecycleOrchestrator: LifecycleOrchestrator;
  worldBuildService: WorldBuildService | null;
  levelPersistenceService: import('../LevelPersistenceService').LevelPersistenceService | null;
  rendererRebindService: RendererRebindService | null;
  undoRedoSystem: UndoRedoSystem;
  itemSpawnService: ItemSpawnService;
  editorAuthorityCoordinator: import('../EditorAuthorityCoordinator').EditorAuthorityCoordinator;
  getPlayExitPolicy?: () => 'discard' | 'keep';
  setPlayExitPolicy?: (policy: 'discard' | 'keep') => void;
}

export async function createRuntimeUiCompositionCoordinator(
  options: CreateRuntimeUiCompositionCoordinatorOptions,
): Promise<UICompositionCoordinator> {
  const t0 = performance.now();
  const editorSyncBackListener = new EditorSyncBackListener(options.modeManager as any, options.gameLaunchCoordinator);
  const { UICompositionCoordinator } = await import('../../ui/UICompositionCoordinator');
  const themeManager = new ThemeManager();
  themeManager.applySlateTheme();

  const dockLayout = new EditorDockLayout();
  const selectionStore = new EditorSelectionStore();
  const cleanupFns: Array<() => void> = [];
  cleanupFns.push(() => editorSyncBackListener.destroy());
  const placementLifecycleController = new AbortController();
  const placementSignal = placementLifecycleController.signal;
  cleanupFns.push(() => placementLifecycleController.abort());
  const applyEditorUndo = (): void => {
    options.undoRedoSystem.undo();
  };
  const applyEditorRedo = (): void => {
    options.undoRedoSystem.redo();
  };
  const defaultMapName = (): string => `editor-map-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}`;
  let persistenceActionInFlight = false;
  const buildWorld = async (reason: string): Promise<boolean> => {
    const result = await (options.worldBuildService?.buildActiveWorldBuffer(reason) ?? Promise.resolve({ success: false, reason: 'WorldBuildService unavailable.' }));
    if (!result.success) {
      window.alert(result.reason ?? 'Build World failed.');
      return false;
    }

    Engine.getSelectionSystem()?.clearSelection();
    selectionStore.clear();
    return true;
  };
  const RECOVERY_STORAGE_KEY = 'editor-auto-recovery-v2';
  const RECOVERY_STATUS_KEY = 'editor-auto-recovery-v2:ready';
  const MAX_RECOVERY_PAYLOAD_CHARS = 2 * 1024 * 1024;
  const RECOVERY_AUTOSAVE_DELAY_MS = 1200;
  let isDirty = false;
  let recoveryAvailable = false;
  let recoverySnapshotTimer: number | null = null;
  let isWritingRecoverySnapshot = false;
  const statusBadge = document.createElement('div');
  statusBadge.style.cssText = 'font-size:11px;color:var(--suite-fg-1);padding:4px 8px;border:1px solid var(--suite-border);border-radius:4px;background:var(--suite-bg-1);';
  const recoveryButton = document.createElement('button');
  recoveryButton.type = 'button';
  recoveryButton.textContent = 'Restore Recovery';
  recoveryButton.style.cssText = 'height:26px;padding:0 10px;border:1px solid var(--suite-border);background:var(--suite-bg-2);color:var(--suite-fg-0);cursor:pointer;display:none;';
  recoveryButton.addEventListener('click', async () => {
    if (!recoveryAvailable) return;
    if (!isLocalStorageAvailable()) return;
    const recoveryJson = window.localStorage.getItem(RECOVERY_STORAGE_KEY);
    if (!recoveryJson) return;
    const result = Engine.importMap(recoveryJson, 'editor-auto-recovery');
    if (!result.success) {
      window.alert(`Recovery failed: ${result.entitiesCreated} entities restored, ${result.settingsApplied} settings applied.`);
      return;
    }
    isDirty = true;
    updateStatusBadge();
    window.alert('Editor recovery loaded. Save the map to commit the restored work.');
  });

  const updateStatusBadge = (): void => {
    const dirtyText = isDirty ? 'Unsaved changes' : 'Clean';
    const snapText = placementSnapEnabled ? 'Snap On' : 'Snap Off';
    const recoveryText = recoveryAvailable ? ' · Recovery available' : '';
    statusBadge.textContent = `${dirtyText} · ${snapText}${recoveryText}`;
    recoveryButton.style.display = recoveryAvailable ? 'inline-flex' : 'none';
  };

  const clearRecoverySnapshotTimer = (): void => {
    if (recoverySnapshotTimer === null) {
      return;
    }
    window.clearTimeout(recoverySnapshotTimer);
    recoverySnapshotTimer = null;
  };

  const saveRecoverySnapshot = (): void => {
    if (!isLocalStorageAvailable()) return;
    if (isWritingRecoverySnapshot) return;
    try {
      isWritingRecoverySnapshot = true;
      const exported = Engine.exportMap('editor-auto-recovery');
      if (exported.length > MAX_RECOVERY_PAYLOAD_CHARS) {
        window.localStorage.removeItem(RECOVERY_STORAGE_KEY);
        window.localStorage.removeItem(RECOVERY_STATUS_KEY);
        recoveryAvailable = false;
        updateStatusBadge();
        console.warn('[EditorRecovery] Skipping recovery snapshot because the payload is too large.', {
          length: exported.length,
          maxLength: MAX_RECOVERY_PAYLOAD_CHARS,
        });
        return;
      }
      window.localStorage.setItem(RECOVERY_STORAGE_KEY, exported);
      window.localStorage.setItem(RECOVERY_STATUS_KEY, String(Date.now()));
      recoveryAvailable = true;
      updateStatusBadge();
    } catch (error) {
      console.warn('[EditorRecovery] Unable to serialize recovery snapshot.', error);
    } finally {
      isWritingRecoverySnapshot = false;
    }
  };

  const scheduleRecoverySnapshot = (): void => {
    if (typeof window === 'undefined') return;
    clearRecoverySnapshotTimer();
    recoverySnapshotTimer = window.setTimeout(() => {
      recoverySnapshotTimer = null;
      saveRecoverySnapshot();
    }, RECOVERY_AUTOSAVE_DELAY_MS);
  };

  const shouldTrackDirtyMutation = (payload: { path?: string; paths?: string[] }): boolean => {
    if (isWritingRecoverySnapshot || options.engineController.getRuntimeMode() !== 'editor') {
      return false;
    }

    const paths = [payload.path, ...(payload.paths ?? [])]
      .filter((path): path is string => typeof path === 'string' && path.length > 0);
    if (paths.length === 0) {
      return true;
    }

    return paths.some((path) => {
      if (path.startsWith('editorController.')) return false;
      if (path.startsWith('camera.')) return false;
      if (path.startsWith('runtime.')) return false;
      if (path.startsWith('menu.')) return false;
      if (path.startsWith('playController.')) return false;
      return true;
    });
  };

  const markDirty = (): void => {
    if (!isDirty) {
      isDirty = true;
      updateStatusBadge();
    }
    scheduleRecoverySnapshot();
  };

  const markClean = (): void => {
    clearRecoverySnapshotTimer();
    if (!isDirty) return;
    isDirty = false;
    if (isLocalStorageAvailable()) {
      window.localStorage.removeItem(RECOVERY_STORAGE_KEY);
      window.localStorage.removeItem(RECOVERY_STATUS_KEY);
      recoveryAvailable = false;
    }
    updateStatusBadge();
  };

  const loadRecoveryState = (): void => {
    if (!isLocalStorageAvailable()) return;
    const recoveryMarker = window.localStorage.getItem(RECOVERY_STATUS_KEY);
    if (!recoveryMarker) return;
    recoveryAvailable = true;
    updateStatusBadge();
  };

  const promptForMapName = (action: 'Save' | 'Save As' | 'Export' | 'Import', fallbackNameOverride?: string): string | null => {
    const fallbackName = fallbackNameOverride ?? defaultMapName();
    let name: string | null = fallbackName;
    try {
      if (typeof window.prompt === 'function') {
        name = window.prompt(`${action} map as:`, fallbackName);
      }
    } catch (error) {
      console.warn(`[RuntimeUIBootstrap] ${action} prompt unavailable, using default name`, error);
      name = fallbackName;
    }
    if (name === null) {
      return null;
    }
    const trimmed = name.trim();
    return trimmed.length > 0 ? trimmed : fallbackName;
  };

  const isLocalStorageAvailable = (): boolean => {
    try {
      return typeof window !== 'undefined' && window.localStorage != null && typeof window.localStorage.getItem === 'function';
    } catch {
      return false;
    }
  };

  const saveCurrentMap = async (workspaceName?: string): Promise<void> => {
    if (persistenceActionInFlight) return;
    persistenceActionInFlight = true;
    try {
      const persistence = options.levelPersistenceService;
      if (persistence) {
        // Ctrl+S / "Save World" keeps ONE working slot; `saveCurrentMapAs`
        // writes a NAMED VERSION. The hardcoded 'autosave_level' this used to
        // always write made "save a version and keep reiterating" impossible:
        // every save overwrote the same slot, and the slot was invisible to
        // the load list because `getSavedLevelNames()`/`Engine.listMaps()`
        // only enumerate the `world_`/`titan_world_` prefixes.
        const slot = workspaceName?.trim() || 'autosave_level';
        const result = await persistence.save(slot);
        if (!result.success) {
          window.alert(result.reason ?? 'Save World failed.');
          return;
        }
        markClean();
        console.info(`[LevelPersistence] Saved slot "${result.slot}" (${result.entityCount ?? 0} entities)`);
        return;
      }
      if (!await buildWorld('save')) return;
      const name = promptForMapName('Save');
      if (!name) return;
      const saved = Engine.saveMap(name);
      if (!saved) {
        window.alert(`Unable to save map "${name}".`);
        return;
      }
      markClean();
    } finally {
      persistenceActionInFlight = false;
    }
  };
  /**
   * Save the current level under a NEW name so versions accumulate. Defaults
   * to `<level>_v<n>` so a marathon of edits keeps a trail without a dialog
   * every time; the user can type any name.
   */
  const saveCurrentMapAs = async (): Promise<void> => {
    const persistence = options.levelPersistenceService;
    const existing = persistence?.listSlotsSync() ?? [];
    const base = (options.worldRuntime.getActiveLevelGroup()?.name || 'my_level')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'my_level';
    let version = 1;
    while (existing.includes(`${base}_v${version}`)) version += 1;
    const name = promptForMapName('Save As', `${base}_v${version}`);
    if (!name) return;
    await saveCurrentMap(name);
  };
  const loadCurrentSlot = async (): Promise<void> => {
    const persistence = options.levelPersistenceService;
    if (!persistence) {
      window.alert('Level persistence service is unavailable.');
      return;
    }
    // The working slot first; when it is absent (fresh browser, or the user
    // only ever saved named versions) offer the saved slots instead of
    // failing on the hardcoded name.
    let slot = 'autosave_level';
    if (!(await persistence.hasSlot(slot))) {
      const slots = persistence.listSlotsSync();
      if (slots.length === 0) {
        window.alert('No saved level was found. Use Save World or Save As first.');
        return;
      }
      const picked = window.prompt(`Load which saved level?\nSaved: ${slots.join(', ')}`, slots[0]);
      if (!picked) return;
      slot = picked.trim();
    }
    const result = await persistence.load(slot);
    if (!result.success) {
      window.alert(result.reason ?? 'Load World failed.');
      return;
    }
    markDirty();
    hierarchyPanel.renderRows();
    getEditorRuntimeContext().notifySpawnLibraryUpdated();
  };
  const newLevel = (): void => {
    const persistence = options.levelPersistenceService;
    if (!persistence) {
      window.alert('Level persistence service is unavailable.');
      return;
    }
    const cleared = persistence.clearLevel();
    Engine.getSelectionSystem()?.clearSelection();
    selectionStore.clear();
    markDirty();
    hierarchyPanel.renderRows();
    getEditorRuntimeContext().notifySpawnLibraryUpdated();
    console.info('[LevelPersistence] New level created', cleared);
  };
  const exportCurrentMap = async (): Promise<void> => {
    if (persistenceActionInFlight) return;
    persistenceActionInFlight = true;
    try {
      const persistence = options.levelPersistenceService;
      const name = promptForMapName('Export', 'level');
      if (!name) return;
      let exported = persistence?.exportJson() ?? '';
      if (!exported) {
        if (!await buildWorld('export')) return;
        try {
          exported = Engine.exportMap(name);
        } catch (error) {
          window.alert(error instanceof Error ? error.message : 'Export failed.');
          return;
        }
      }
      const validation = options.worldBuildService?.validateExportPayload(exported) ?? { success: !!exported, reason: 'Export validation unavailable.' };
      if (!exported || !validation.success) {
        window.alert(`Unable to export map "${name}".`);
        return;
      }

      const blob = new Blob([exported], { type: 'application/json' });
      const url = window.URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `${name}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.URL.revokeObjectURL(url);
    } finally {
      persistenceActionInFlight = false;
    }
  };
  const importMapFromJson = async (): Promise<void> => {
    if (persistenceActionInFlight) return;
    persistenceActionInFlight = true;
    try {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'application/json,.json';
      const file = await new Promise<File | null>((resolve) => {
        input.onchange = () => {
          const selected = input.files && input.files.length > 0 ? input.files[0] : null;
          resolve(selected);
        };
        input.click();
      });
      if (!file) return;

      const json = await file.text();
      const validation = options.worldBuildService?.validateExportPayload(json) ?? { success: !!json, reason: 'Import validation unavailable.' };
      if (!validation.success) {
        window.alert(`Invalid map JSON: ${validation.reason ?? 'Unknown format.'}`);
        return;
      }

      const fallbackName = ((typeof file.name === 'string' ? file.name : '') || '').replace(/\.json$/i, '').trim() || 'imported_map';
      const mapName = promptForMapName('Import', fallbackName) ?? fallbackName;
      const result = options.levelPersistenceService
        ? await options.levelPersistenceService.importJson(json, mapName)
        : Engine.importMap(json, mapName);
      if (!result.success) {
        window.alert(`Import failed for "${mapName}".`);
        return;
      }

      markDirty();
      selectionStore.clear();
      hierarchyPanel.renderRows();
      getEditorRuntimeContext().notifySpawnLibraryUpdated();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Import failed.');
    } finally {
      persistenceActionInFlight = false;
    }
  };
  const importLevelFileByDrop = async (file: File): Promise<void> => {
    if (persistenceActionInFlight) return;
    persistenceActionInFlight = true;
    try {
      const json = await file.text();
      const validation = options.worldBuildService?.validateExportPayload(json) ?? { success: !!json, reason: 'Export validation unavailable.' };
      if (!validation.success) {
        window.alert(`Invalid map JSON: ${validation.reason ?? 'Unknown format.'}`);
        return;
      }
      const slot = (file.name || 'imported_map').replace(/\.json$/i, '').trim() || 'imported_map';
      const result = options.levelPersistenceService
        ? await options.levelPersistenceService.importJson(json, slot)
        : Engine.importMap(json, slot);
      if (!result.success) {
        window.alert(`Import failed for "${slot}".`);
        return;
      }
      markDirty();
      selectionStore.clear();
      hierarchyPanel.renderRows();
      getEditorRuntimeContext().notifySpawnLibraryUpdated();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Import failed.');
    } finally {
      persistenceActionInFlight = false;
    }
  };
  const editorContext = getEditorRuntimeContext();
  cleanupFns.push(editorContext.onSave(() => { void saveCurrentMap(); }));
  cleanupFns.push(editorContext.onSaveAs(() => { void saveCurrentMapAs(); }));
  // Seed the slot cache so the first map list already includes saved versions.
  void options.levelPersistenceService?.refreshSlots();
  const selectionSystem = Engine.getSelectionSystem();
  // Wire the editor input router so left-clicks reach the SelectionSystem
  // instead of being consumed by EditorController for camera rotation.
  // (EditorController only owns right-click for flycam look; left-click must
  // fall through to editorSelection for object selection.)
  const inputRouter = Engine.getInputRouter();
  if (inputRouter && selectionSystem) {
    inputRouter.setEditorHandlers({
      editorSelection: selectionSystem,
      editorGizmo: Engine.getGizmoSystem() ?? undefined,
    });
  }
  const getEntityLabel = (entity: Entity | null | undefined): string => {
    if (!entity) return 'Unknown Entity';
    try {
      const placement = entity.getComponent('editorPlacement')?.data as { label?: string } | undefined;
      if (typeof placement?.label === 'string') {
        const trimmed = (placement.label || '').trim();
        if (trimmed !== '') return trimmed;
      }
    } catch (error) {
      console.warn('[getEntityLabel] Error extracting label:', error);
    }
    return entity.type || 'Unknown Entity';
  };
  const getHierarchyRowState = (entity: Entity) => {
    const placement = entity.getComponent('editorPlacement')?.data as { kind?: unknown } | undefined;
    const properties = entity.getComponent('editorProperties')?.data as { visible?: unknown } | undefined;
    const locked = entity.getComponent('locked')?.data as { immovable?: unknown } | undefined;
    // Folder-ness is CONTAINERSHIP, not an entity type. Rooms and their
    // Walls/Floor/Decorations groups are stamped `kind: 'entity'` by
    // RoomGroupingSystem, so keying this off `EditorObject_Group` /
    // `kind === 'group'` alone made the eye toggle non-recursive on every
    // room: it wrote one meshless entity's `visible` and hid nothing.
    const isRoomContainer = entity.type === 'EditorObject_Room'
      || entity.type === 'EditorObject_RoomWalls'
      || entity.type === 'EditorObject_RoomFloor'
      || entity.type === 'EditorObject_RoomDecorations';
    const hasChildren = sceneGraph ? sceneGraph.getChildren(entity.id).length > 0 : false;
    return {
      visible: properties?.visible !== false,
      transformLocked: locked?.immovable === true,
      isFolder: entity.type === 'EditorObject_Group'
        || placement?.kind === 'group'
        || isRoomContainer
        || hasChildren,
    };
  };

  if (selectionSystem) {
    let syncingFromRuntimeSelection = false;

    const syncSelectionStoreFromRuntime = (): void => {
      const selectedIds = selectionSystem.getSelectedIds();
      if (selectedIds.length === 0) {
        selectionStore.clear();
        return;
      }

      const labels = selectedIds.map((entityId) => {
        const entity = Engine.getEntityManager()?.getEntity(entityId);
        return getEntityLabel(entity);
      });

      if (selectedIds.length === 1) {
        console.log('[SelectionBridge] Forwarding selected entity to Inspector:', selectedIds[0]);
        selectionStore.selectEntity(selectedIds[0], labels[0]);
        return;
      }

      selectionStore.selectEntities(selectedIds, `${selectedIds.length} selected`);
    };

    const sameSelectionIds = (left: string[], right: string[]): boolean => {
      if (left.length !== right.length) return false;
      return left.every((id, index) => id === right[index]);
    };

    selectionSystem.onSelect(() => {
      syncingFromRuntimeSelection = true;
      try {
        syncSelectionStoreFromRuntime();
      } finally {
        syncingFromRuntimeSelection = false;
      }
    });
    selectionSystem.onDeselect(() => {
      syncingFromRuntimeSelection = true;
      try {
        syncSelectionStoreFromRuntime();
      } finally {
        syncingFromRuntimeSelection = false;
      }
    });

    selectionStore.subscribe((state) => {
      if (syncingFromRuntimeSelection) {
        return;
      }

      if (state.type !== 'none' && state.type !== 'entity' && state.type !== 'entities') {
        return;
      }

      const nextIds = state.selectedIds ?? (state.nodeId ? [state.nodeId] : []);
      const runtimeIds = selectionSystem.getSelectedIds();
      if (sameSelectionIds(nextIds, runtimeIds)) {
        return;
      }

      selectionSystem.setSelectedIds(nextIds);
    });

    syncSelectionStoreFromRuntime();
  }
  const entityManager = Engine.getEntityManager();
  cleanupFns.push(gameBus.on('stateMutation', (payload) => {
    if (!shouldTrackDirtyMutation(payload)) {
      return;
    }
    markDirty();
  }));
  cleanupFns.push(gameBus.on('EDITOR_PREFAB_PLACED', ({ entityId }) => {
    if (placementSnapEnabled) {
      Engine.getPrefabPlacementSystem()?.snapEntityToFloor(entityId);
    }
    markDirty();
  }));
  if (entityManager) {
    cleanupFns.push(entityManager.onEntityDestroyed((entity) => {
      const state = selectionStore.getState();
      const selectedIds = state.selectedIds ?? (state.nodeId ? [state.nodeId] : []);
      if (selectedIds.includes(entity.id)) {
        selectionStore.clear();
      }
    }));
  }
  // Shared predicate so all hierarchy adapters use the same rule.
  // NOTE: 'editorPlacement' must be checked at hierarchy-render time, not in onEntityCreated,
  // because components are attached after the entity-created event fires during deserialization.
  const isHierarchyEntity = (entity: { hasComponent: (k: string) => boolean; type: string }) =>
    entity.hasComponent('editorPlacement')
    || entity.type === 'LocalPlayer'
    || entity.type === 'StaticLevelMarker'
    || entity.type === 'EditorObject_Room'
    || entity.type === 'EditorObject_RoomWalls'
    || entity.type === 'EditorObject_RoomFloor'
    || entity.type === 'EditorObject_RoomDecorations'
    || entity.type === 'EditorObject_Group';

  const sceneGraph = Engine.getSceneGraph();
  const groupSelected = (entityIds: string[]): string | null => {
    if (!sceneGraph || !entityManager || entityIds.length < 2) return null;

    // Capture original parents before reparenting, for undo.
    const originalParents = new Map<string, string | null>();
    for (const entityId of entityIds) {
      originalParents.set(entityId, sceneGraph.getParent(entityId) ?? null);
    }

    const group = entityManager.createEntity('EditorObject_Group', IDENTITY_TRANSFORM);
    group.addComponent({ name: 'editorPlacement', data: { serialize: true, kind: 'group', label: 'Folder' } });
    group.addComponent({ name: 'editorProperties', data: { visible: true } });
    for (const entityId of entityIds) sceneGraph.reparent(entityId, group.id);
    gameBus.emit('EDITOR_HIERARCHY_INVALIDATED', { groupId: group.id });

    options.undoRedoSystem.execute({
      label: 'Group selected',
      undo(): void {
        for (const entityId of entityIds) {
          const originalParent = originalParents.get(entityId);
          sceneGraph.reparent(entityId, originalParent ?? undefined);
        }
        entityManager.destroyEntity(group.id);
        gameBus.emit('EDITOR_HIERARCHY_INVALIDATED', { groupId: group.id });
      },
      redo(): void {
        for (const entityId of entityIds) sceneGraph.reparent(entityId, group.id);
        gameBus.emit('EDITOR_HIERARCHY_INVALIDATED', { groupId: group.id });
      },
    });

    return group.id;
  };
  const createFolder = (parentId: string | null): string | null => {
    if (!entityManager) return null;
    const folder = entityManager.createEntity('EditorObject_Group', IDENTITY_TRANSFORM);
    folder.addComponent({ name: 'editorPlacement', data: { serialize: true, kind: 'group', label: 'Folder' } });
    folder.addComponent({ name: 'editorProperties', data: { visible: true } });
    if (parentId && sceneGraph) sceneGraph.reparent(folder.id, parentId);
    gameBus.emit('EDITOR_HIERARCHY_INVALIDATED', { entityId: folder.id, parentId });
    selectionStore.selectEntity(folder.id, 'Folder');
    return folder.id;
  };
  const collectSubtree = (entityId: string): string[] => {
    if (!sceneGraph) return [entityId];
    return [entityId, ...sceneGraph.getChildren(entityId).flatMap(collectSubtree)];
  };
  const setHierarchyVisibility = (entityId: string, visible: boolean, recursive: boolean): boolean => {
    if (!entityManager) return false;
    // Static level markers own no entity mesh; the eye icon must drive the
    // real level-group meshes behind the row.
    if (options.worldRuntime.setStaticLevelMarkerVisible(entityId, visible)) {
      gameBus.emit('stateMutation', { source: 'EditorHierarchy', path: 'staticLevel.visible', changedCount: 1 });
      return true;
    }
    const ids = recursive ? collectSubtree(entityId) : [entityId];
    for (const id of ids) {
      const entity = entityManager.getEntity(id);
      if (!entity) continue;
      const properties = entity.getComponent('editorProperties');
      entity.addComponent({
        name: 'editorProperties',
        data: { ...(properties?.data ?? {}), visible },
      });
      const mesh = Engine.getEntityRenderer()?.getMeshForEntity(id);
      if (mesh) {
        mesh.userData.editorHidden = !visible;
        mesh.visible = visible && mesh.userData.forceHidden !== true;
      }
      entity.touch();
    }
    gameBus.emit('stateMutation', { source: 'EditorHierarchy', path: 'entities.editorProperties.visible', changedCount: ids.length });
    return true;
  };
  const setHierarchyTransformLocked = (entityId: string, locked: boolean, recursive: boolean): boolean => {
    if (!entityManager) return false;
    const ids = recursive ? collectSubtree(entityId) : [entityId];
    for (const id of ids) {
      const entity = entityManager.getEntity(id);
      if (!entity || entity.type === 'WorldGround' || entity.type === 'EditorObject_Floor') continue;
      if (entity.type === 'EditorObject_Group') continue;
      if (locked) entity.addComponent({ name: 'locked', data: { reason: 'editor_hierarchy', immovable: true } });
      else entity.removeComponent('locked');
      entity.touch();
    }
    Engine.getGizmoSystem()?.refreshSelectedTransform();
    gameBus.emit('stateMutation', { source: 'EditorHierarchy', path: 'entities.locked', changedCount: ids.length });
    return true;
  };
  const renameHierarchyEntity = (entityId: string, newName: string): boolean => {
    const entity = entityManager?.getEntity(entityId);
    const oldName = entity?.getComponent('editorPlacement')?.data?.label as string | undefined;
    if (oldName === newName) return true;

    gameBus.emit('EDITOR_RENAME_ENTITY_REQUESTED', { entityId, newName, timestamp: Date.now() });

    options.undoRedoSystem.execute({
      label: 'Rename entity',
      undo(): void {
        gameBus.emit('EDITOR_RENAME_ENTITY_REQUESTED', { entityId, newName: oldName ?? entityId, timestamp: Date.now() });
      },
      redo(): void {
        gameBus.emit('EDITOR_RENAME_ENTITY_REQUESTED', { entityId, newName, timestamp: Date.now() });
      },
    });

    return true;
  };
  const reparentEntity = (entityId: string, parentId: string | null): boolean => {
    if (!sceneGraph) return false;
    const oldParent = sceneGraph.getParent(entityId) ?? null;
    sceneGraph.reparent(entityId, parentId ?? undefined);
    gameBus.emit('EDITOR_HIERARCHY_INVALIDATED', { entityId, parentId });

    options.undoRedoSystem.execute({
      label: 'Reparent entity',
      undo(): void {
        sceneGraph.reparent(entityId, oldParent ?? undefined);
        gameBus.emit('EDITOR_HIERARCHY_INVALIDATED', { entityId, parentId: oldParent });
      },
      redo(): void {
        sceneGraph.reparent(entityId, parentId ?? undefined);
        gameBus.emit('EDITOR_HIERARCHY_INVALIDATED', { entityId, parentId });
      },
    });

    return true;
  };
  const ungroupEntity = (entityId: string): boolean => {
    if (!sceneGraph || !entityManager) return false;
    const group = entityManager.getEntity(entityId);
    if (!group || group.type !== 'EditorObject_Group') return false;
    const children = [...sceneGraph.getChildren(entityId)];
    for (const childId of children) {
      sceneGraph.reparent(childId, undefined);
    }
    entityManager.destroyEntity(entityId);
    gameBus.emit('EDITOR_HIERARCHY_INVALIDATED', { entityId });

    options.undoRedoSystem.execute({
      label: 'Ungroup entity',
      undo(): void {
        const restored = entityManager.createEntity('EditorObject_Group', IDENTITY_TRANSFORM);
        restored.addComponent({ name: 'editorPlacement', data: { serialize: true, kind: 'group', label: 'Folder' } });
        restored.addComponent({ name: 'editorProperties', data: { visible: true } });
        for (const childId of children) sceneGraph.reparent(childId, restored.id);
        gameBus.emit('EDITOR_HIERARCHY_INVALIDATED', { entityId: restored.id });
      },
      redo(): void {
        for (const childId of children) sceneGraph.reparent(childId, undefined);
        entityManager.destroyEntity(entityId);
        gameBus.emit('EDITOR_HIERARCHY_INVALIDATED', { entityId });
      },
    });

    return true;
  };

  /**
   * Export a selection of entities as a prefab that can be placed later.
   * Serializes the selected entities and their hierarchy, saves them as a
   * PrefabDefinition in the PrefabSystem, and returns the new prefab name.
   */
  const exportSelectionAsPrefab = async (entityIds: string[], name?: string): Promise<string | null> => {
    if (!entityManager || !sceneGraph || entityIds.length === 0) return null;

    const prefabSystem = Engine.getPrefabSystem();
    if (!prefabSystem) {
      editorWarn('[createRuntimeUiCompositionCoordinator] PrefabSystem not available');
      return null;
    }

    // Generate a unique name if not provided
    const prefabName = name?.trim() || `CustomPrefab_${Date.now()}`;

    // Check if name already exists
    if (prefabSystem.getPrefabDefinition(prefabName)) {
      editorWarn('[createRuntimeUiCompositionCoordinator] Prefab name already exists', { name: prefabName });
      // Auto-suffix with number
      let counter = 1;
      while (prefabSystem.getPrefabDefinition(`${prefabName}_${counter}`)) counter++;
      return exportSelectionAsPrefab(entityIds, `${prefabName}_${counter}`);
    }

    // Collect all entities in the selection and their descendants
    const allEntityIds = new Set<string>();
    for (const id of entityIds) {
      const subtree = collectSubtree(id);
      for (const id of subtree) allEntityIds.add(id);
    }

    // Build the prefab definition from the selected entities
    const children: PrefabDefinition[] = [];
    let prefabPosition = { x: 0, y: 0, z: 0 };
    let entityCount = 0;

    for (const entityId of allEntityIds) {
      const entity = entityManager.getEntity(entityId);
      if (!entity) continue;

      const placement = entity.getComponent('editorPlacement')?.data as Record<string, unknown> | undefined;
      if (!placement) continue;

      // Get the entity's world position
      const position = entity.getPosition();
      const rotation = entity.getRotation();
      const scale = entity.getScale();

      // For the root entity (first one), use its position as the prefab origin
      if (entityCount === 0) {
        prefabPosition = { ...position };
      }

      // Calculate relative position to prefab origin
      const relPos = {
        x: position.x - prefabPosition.x,
        y: position.y - prefabPosition.y,
        z: position.z - prefabPosition.z,
      };

      const prefabData: PrefabDefinition = {
        name: entity.type,
        entityType: entity.type,
        offset: relPos,
        components: entity.getComponents().map(c => ({ name: c.name, data: c.data })),
        children: [],
        tags: [],
        metadata: {
          editorMetadata: {
            displayName: entity.getComponent('editorPlacement')?.data?.['label'] as string || entity.type,
            category: 'Structures',
            tags: ['user-created'],
          },
        },
      };

      children.push(prefabData);
      entityCount++;
    }

    if (entityCount === 0) {
      editorWarn('[exportSelectionAsPrefab] No valid entities to export');
      return null;
    }

    // Create the root prefab definition
    const rootPrefab: PrefabDefinition = {
      name: prefabName,
      entityType: 'Composite',
      children,
      tags: ['user-created', 'structure'],
metadata: {
          editorMetadata: {
            displayName: prefabName,
            category: 'Structures_Set',
            tags: ['user-created', 'structure'],
          },
        },
    };

    try {
      // Register the prefab
      const prefabSystem = Engine.getPrefabSystem();
      if (!prefabSystem) {
        editorWarn('[exportSelectionAsPrefab] PrefabSystem not available');
        return null;
      }

      prefabSystem.registerPrefab(prefabName, rootPrefab);
      
      editorInfo(`[exportSelectionAsPrefab] Exported ${entityCount} entities as prefab "${prefabName}"`);
      return prefabName;
    } catch (error) {
      editorError('[exportSelectionAsPrefab] Failed to export prefab:', { error: String(error) });
      return null;
    }
  };

  const hierarchyPanel = new HierarchyPanel({
    selectionStore,
    gameBus,
    sceneGraph: sceneGraph
      ? {
          getChildren: (entityId) => sceneGraph.getChildren(entityId),
          getParent: (entityId) => sceneGraph.getParent(entityId),
          onHierarchyChanged: (callback) => sceneGraph.onHierarchyChanged(() => callback()),
        }
      : undefined,
    groupSelected,
    reparentEntity,
    ungroupEntity,
    createFolder,
    exportSelectionAsPrefab,
    setVisibility: setHierarchyVisibility,
    setTransformLocked: setHierarchyTransformLocked,
    renameEntity: renameHierarchyEntity,
    entityManager: {
      // Surface editor-placed entities AND the local player entity (if present).
      // The LocalPlayer type is the runtime avatar — show it so the user can see
      // where the player is in the scene after returning from play mode.
      getEntities: () => Array.from(entityManager?.getEntities() ?? [])
        .filter(isHierarchyEntity)
        .map((entity) => ({
          id: entity.id,
          type: entity.type,
          label: entity.type === 'LocalPlayer' ? 'Player' : getEntityLabel(entity),
          ...getHierarchyRowState(entity),
        })),
      onEntityCreated: (callback) => entityManager?.onEntityCreated((entity) => {
        queueMicrotask(() => {
          if (!isHierarchyEntity(entity)) return;
          callback({
            id: entity.id,
            type: entity.type,
            label: entity.type === 'LocalPlayer' ? 'Player' : getEntityLabel(entity),
            ...getHierarchyRowState(entity),
          });
        });
      }) ?? (() => {}),
      onEntityUpdated: (callback) => entityManager?.onEntityUpdated((entity) => {
        queueMicrotask(() => {
          if (!isHierarchyEntity(entity)) return;
          callback({
            id: entity.id,
            type: entity.type,
            label: entity.type === 'LocalPlayer' ? 'Player' : getEntityLabel(entity),
            ...getHierarchyRowState(entity),
          });
        });
      }) ?? (() => {}),
      onEntityDestroyed: (callback) => entityManager?.onEntityDestroyed(callback) ?? (() => {}),
    },
  });
  const topActionBar = new TopActionBar({
    selectionStore,
    onSelectTool: (tool) => {
      if (tool === 'SPLINE') {
        gameBus.emit('EDITOR_MODE_CHANGE_REQUESTED', {
          mode: 'SPLINE_DRAFTING',
          reason: 'dock_toolbar',
          source: 'ui',
          timestamp: Engine.time.now(),
        });
        return;
      }
      gameBus.emit('EDITOR_TOOL_CHANGE_REQUESTED', {
        tool,
        reason: 'dock_toolbar',
        source: 'ui',
        timestamp: Engine.time.now(),
      });
    },
    getGameModes: () => options.engineGameModes.listModes().map((id) => {
      const mode = options.engineGameModes.getMode(id);
      return { id, label: mode?.displayName ?? id.toUpperCase() };
    }),
    getCurrentGameMode: () => options.engineController.getGameMode(),
    onGameModeChange: (modeId) => {
      if (!options.engineGameModes.getMode(modeId)) return;
      options.engineController.setGameMode(modeId, 'editor-toolbar');
      logEvent('engine', `Gamemode set to ${modeId} (editor toolbar)`);
    },
    onUndo: () => {
      applyEditorUndo();
    },
    onRedo: () => {
      applyEditorRedo();
    },
    onSetGizmoMode: (mode) => {
      Engine.getGizmoSystem()?.setMode(mode);
    },
    onToggleGizmoOrientation: () => {
      Engine.getGizmoSystem()?.toggleOrientationMode();
    },
    onToggleGizmoSnap: () => {
      const gizmoSystem = Engine.getGizmoSystem();
      if (!gizmoSystem) return;
      const snapSettings = gizmoSystem.getSnapSettings();
      gizmoSystem.setSnapSettings({ enabled: !snapSettings.enabled });
    },
    onSetGridSnap: (translate) => {
      Engine.getGizmoSystem()?.setSnapSettings({ translate, enabled: translate > 0 || Engine.getGizmoSystem()?.getSnapSettings().enabled === true });
    },
    onSetAngleSnap: (rotate) => {
      Engine.getGizmoSystem()?.setSnapSettings({ rotate, enabled: rotate > 0 || Engine.getGizmoSystem()?.getSnapSettings().enabled === true });
    },
    onSetScaleSnap: (scale) => {
      Engine.getGizmoSystem()?.setSnapSettings({ scale, enabled: scale > 0 || Engine.getGizmoSystem()?.getSnapSettings().enabled === true });
    },
    getGizmoState: () => {
      const gizmoSystem = Engine.getGizmoSystem();
      const snap = gizmoSystem?.getSnapSettings();
      const mode = gizmoSystem?.getMode() ?? 'translate';
      return {
        mode,
        orientation: mode === 'scale' ? 'local' : gizmoSystem?.getOrientationMode() ?? 'world',
        snapEnabled: snap?.enabled ?? false,
        translateSnap: snap?.translate ?? 0,
        rotateSnap: snap?.rotate ?? 0,
        scaleSnap: snap?.scale ?? 0,
      };
    },
    onToggleWallDraftingMode: () => {
      const toolCoordinator = Engine.getEditorToolCoordinator();
      const currentMode = toolCoordinator?.getEditorMode() ?? 'OBJECT_SELECT';
      const newMode = currentMode === 'WALL_DRAFTING' ? 'OBJECT_SELECT' : 'WALL_DRAFTING';
      gameBus.emit('EDITOR_MODE_CHANGE_REQUESTED', {
        mode: newMode,
        reason: 'toolbar',
        source: 'ui',
        timestamp: Engine.time.now(),
      });
    },
    onGetEditorMode: () => {
      const toolCoordinator = Engine.getEditorToolCoordinator();
      return toolCoordinator?.getEditorMode() ?? 'OBJECT_SELECT';
    },
    onClearDraft: () => {
      gameBus.emit('WALL_DRAFTING_CLEAR_REQUESTED', {
        source: 'ui',
        timestamp: Engine.time.now(),
      });
    },
    onCommitDraftRoom: () => {
      gameBus.emit('WALL_DRAFTING_COMMIT_REQUESTED', {
        source: 'ui',
        timestamp: Engine.time.now(),
      });
    },
    onToggleEditorPlay: () => {
      editorContext.requestToggleEditorPlay();
    },
    getPlayExitPolicy: options.getPlayExitPolicy ?? (() => 'discard'),
    setPlayExitPolicy: options.setPlayExitPolicy ?? (() => {}),
    getDayNightState: () => {
      const scene = Engine.getEngineScene();
      const fog = scene?.fog;
      return fog instanceof THREE.FogExp2 && fog.density > 0.015;
    },
    onToggleDayNight: () => {
      const scene = Engine.getEngineScene();
      const fog = scene?.fog;
      if (!(fog instanceof THREE.FogExp2)) return;
      // Day uses a light authored density; night uses dense near-black fog.
      fog.density = fog.density > 0.015 ? 0.045 : 0.008;
      fog.color.setHex(fog.density > 0.015 ? 0x05070e : 0xb0d4e8);
    },
    onBuildWorld: () => {
      void buildWorld('toolbar');
    },
    onSave: () => { void saveCurrentMap(); },
    onSaveAs: () => { void saveCurrentMapAs(); },
    onLoad: () => { void loadCurrentSlot(); },
    onNewLevel: newLevel,
    onExport: () => { void exportCurrentMap(); },
    onImport: () => { void importMapFromJson(); },
    onImportFile: (file) => { void importLevelFileByDrop(file); },
  });

  let placementSnapEnabled = true;
  const placementSnapButton = document.createElement('button');
  placementSnapButton.type = 'button';
  placementSnapButton.textContent = 'Snap On';
  placementSnapButton.style.cssText = 'height:26px;padding:0 10px;border:1px solid var(--suite-border);background:var(--suite-bg-2);color:var(--suite-fg-0);cursor:pointer;';
  placementSnapButton.addEventListener('click', () => {
    placementSnapEnabled = !placementSnapEnabled;
    placementSnapButton.textContent = placementSnapEnabled ? 'Snap On' : 'Snap Off';
    updateStatusBadge();
  });

  const statusContainer = document.createElement('div');
  statusContainer.style.cssText = 'display:flex;align-items:center;gap:10px;';
  statusContainer.append(statusBadge, placementSnapButton, recoveryButton);
  updateStatusBadge();
  topActionBar.mountRight(statusContainer);

  const inputSafetyGuard = new EditorInputSafetyGuard(
    () => isDirty,
    () => (typeof options.engineController.getRuntimeMode === 'function'
      ? options.engineController.getRuntimeMode() === 'editor'
      // 'editor' is a RUNTIME MODE, not an AppState. AppState has no such
      // member, so `is('editor')` was always false and the guard never armed.
      : options.engineController.is('play_in_editor')
        || options.engineController.is('menu'))
      || options.engineController.is('play_in_editor'),
  );
  if (typeof window !== 'undefined') {
    inputSafetyGuard.attach();
    loadRecoveryState();
  }

  const worldEnvironmentService = new WorldEnvironmentService({ modeManager: options.modeManager });
  cleanupFns.push(() => worldEnvironmentService.destroy());

  const authAvatarBadge = new AuthAvatarBadge();
  const inspectorPanel = new InspectorPanel({
    selectionStore,
    toggleFeature: (feature) => {
      FeatureManager.toggle(feature as FeatureKey);
    },
    requestTool: (tool) => {
      if (tool === 'SPLINE') {
        const coordinator = Engine.getEditorToolCoordinator();
        coordinator?.setEditorMode('SPLINE_DRAFTING', 'inspector_tool', 'ui');
        return;
      }
      const coordinator = Engine.getEditorToolCoordinator();
      if (coordinator) {
        coordinator.setActiveTool(tool, 'inspector_tool', 'ui');
        return;
      }
      gameBus.emit('EDITOR_TOOL_CHANGE_REQUESTED', {
        tool,
        reason: 'inspector_tool',
        source: 'ui',
        timestamp: Engine.time.now(),
      });
    },
  });

  // Create GridSpawnLibrary early so it can be used by syncInspectorSpawnLibrary
  const spawnLibraryEntryAt = (prefabId: string, position: { x: number; y: number; z: number }): Entity | null => {
    const spawned = options.itemSpawnService.spawnAt(prefabId, position, 'ui');
    if (spawned) return spawned;

    // Legacy built-in primitives/whitebox entries are not registered in the
    // asset-backed PrefabSystem. Preserve their click/drop placement path via
    // EditorMenu while procedural primitives use the authoritative prefab path.
    const entry = Engine.getEditorMenu()?.getSpawnLibraryEntries()
      ?.find((candidate) => candidate.prefabId === prefabId || candidate.id === prefabId);
    const fallbackEntity = entry?.spawn?.(position) ?? null;
    if (fallbackEntity) {
      Engine.getSelectionSystem()?.selectEntity(fallbackEntity.id);
    }
    return fallbackEntity;
  };

  const gridSpawnLibrary = new GridSpawnLibrary({
    entries: [],
    onSpawn: (prefabId) => {
      const renderer = Engine.getEngineRenderer();
      if (!renderer) return;
      const rect = renderer.domElement.getBoundingClientRect();
      // A zero-sized canvas (dock not yet laid out, panel collapsed) makes the
      // screen-space projection meaningless, and previously the ray then hit
      // nothing and the object was created at a bogus world position. Fall back
      // to the validated camera placement path in that case.
      const hasUsableRect = rect.width > 0 && rect.height > 0;
      const viewportCenter = hasUsableRect
        ? options.itemSpawnService.resolveEditorScreenPosition(
            rect.left + rect.width * 0.5,
            rect.top + rect.height * 0.5,
          )
        : null;
      const position = viewportCenter
        ?? options.itemSpawnService.resolveGameplayCameraPosition();
      spawnLibraryEntryAt(prefabId, position);
    },
  });

  const syncInspectorSpawnLibrary = (entries?: Array<{
    id: string;
    label: string;
    category: string;
    description?: string;
    glyph?: string;
    accentColor?: string;
    previewRenderData?: SpawnLibraryMetadata['previewRenderData'];
    buildSpawnRequest?: (position: { x: number; y: number; z: number }) => {
      entityType: string;
      position: { x: number; y: number; z: number };
      rotation: { x: number; y: number; z: number };
      renderData: { meshType: string; color: number; geometry: Record<string, unknown> };
    } | null;
  }>): void => {
    // `buildSpawnRequest` only exists on the editor-menu's live entries
    // (`EditorSpawnEntry`), never on the projected `SpawnLibraryMetadata`, so the
    // canonical catalog alone never carries it. Resolve it from the live entries
    // keyed by id so every grid card gets its `previewRenderData` from the
    // `buildSpawnRequest` render data — otherwise `previewRenderData` stays
    // undefined and every card falls back to a generic drawn thumbnail instead
    // of a real 3D model preview.
    const liveById = new Map(
      (Engine.getEditorMenu()?.getSpawnLibraryEntries() ?? []).map((e) => [e.id, e])
    );
    const sourceEntries = entries ?? Engine.getEditorMenu()?.getCanonicalSpawnCatalog() ?? [];
    gridSpawnLibrary.setEntries(sourceEntries.map((entry) => {
      // `buildSpawnRequest` only exists on the editor-menu catalog, not on the
      // asset-backed SpawnLibraryMetadata. Narrow before touching it.
      const withSpawnRequest = entry as SpawnLibraryMetadata & {
        buildSpawnRequest?: (position: { x: number; y: number; z: number }) => {
          renderData: { meshType: string; color: number; geometry: Record<string, unknown> };
        } | null;
      };
      const buildRequest = withSpawnRequest.buildSpawnRequest ?? liveById.get(entry.id)?.buildSpawnRequest;
      return {
        ...entry,
        previewRenderData: entry.previewRenderData
          ?? buildRequest?.({ x: 0, y: 0, z: 0 })?.renderData
          ?? undefined,
      };
    }));
  };
  // Defer spawn library population so it doesn't block editor open.
  // The grid cards render Three.js previews for every entry - that work
  // happens after the editor UI is painted, not during it.
  setTimeout(() => syncInspectorSpawnLibrary(), 0);
  // Typed channel: listener re-reads the catalogue from its owner.
  const spawnLibraryUpdatedHandler = (): void => {
    syncInspectorSpawnLibrary();
  };
  cleanupFns.push(getEditorRuntimeContext().onSpawnLibraryUpdated(spawnLibraryUpdatedHandler));
  cleanupFns.push(gameBus.on('EDITOR_PREFAB_PLACED', () => hierarchyPanel.renderRows()));
  cleanupFns.push(gameBus.on('EDITOR_HIERARCHY_INVALIDATED', () => hierarchyPanel.renderRows()));

  const renderer = Engine.getEngineRenderer();
  const viewportElement = renderer?.domElement ?? null;

  const viewportContextMenu = document.createElement('div');
  viewportContextMenu.dataset.uiInteractive = 'true';
  viewportContextMenu.dataset.pointerBarrier = 'true';
  viewportContextMenu.style.cssText = [
    'position:fixed',
    'display:none',
    'min-width:180px',
    'border:1px solid var(--suite-border)',
    'background:color-mix(in srgb, var(--suite-bg-0) 98%, transparent)',
    'box-shadow:var(--suite-shadow)',
    'z-index:9999',
    'padding:4px',
    'box-sizing:border-box',
  ].join(';');

  const getSelectedEntityIds = (): string[] => {
    const state = selectionStore.getState();
    if (state.type === 'entity' || state.type === 'entities') {
      return state.selectedIds ?? (state.nodeId ? [state.nodeId] : []);
    }
    return [];
  };

  const applyEntityTransform = (entityId: string, update: (entity: Entity) => void): void => {
    const entity = Engine.getEntityManager()?.getEntity(entityId);
    if (!entity) return;
    update(entity);
    Engine.getEntityRenderer()?.syncEntity(entity);
  };

  const snapEntityToGrid = (entityId: string, gridSize = 1): void => {
    applyEntityTransform(entityId, (entity) => {
      const position = entity.getPosition();
      entity.setPosition({
        x: Math.round(position.x / gridSize) * gridSize,
        y: Math.round(position.y / gridSize) * gridSize,
        z: Math.round(position.z / gridSize) * gridSize,
      });
    });
  };

  const resetEntityRotation = (entityId: string): void => {
    applyEntityTransform(entityId, (entity) => {
      entity.setRotation({ x: 0, y: 0, z: 0 });
    });
  };

  const resetEntityScale = (entityId: string): void => {
    applyEntityTransform(entityId, (entity) => {
      entity.setScale({ x: 1, y: 1, z: 1 });
    });
  };

  const hideViewportContextMenu = (): void => {
    viewportContextMenu.style.display = 'none';
  };

  const openViewportContextMenu = (x: number, y: number): void => {
    const buffer = 8;
    const menuWidth = 180;
    const menuHeight = 160;
    const maxX = Math.max(window.innerWidth - menuWidth - buffer, buffer);
    const maxY = Math.max(window.innerHeight - menuHeight - buffer, buffer);
    viewportContextMenu.style.left = `${Math.min(Math.max(x, buffer), maxX)}px`;
    viewportContextMenu.style.top = `${Math.min(Math.max(y, buffer), maxY)}px`;
    viewportContextMenu.style.display = 'block';
  };

  const createViewportMenuItem = (label: string, action: () => void): HTMLButtonElement => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.style.cssText = [
      'display:block',
      'width:100%',
      'height:28px',
      'border:0',
      'background:transparent',
      'color:var(--suite-fg-0)',
      'text-align:left',
      'padding:0 10px',
      'cursor:pointer',
      'font-size:12px',
    ].join(';');
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      hideViewportContextMenu();
      action();
    });
    button.addEventListener('mouseenter', () => {
      button.style.background = 'var(--suite-accent-soft)';
    });
    button.addEventListener('mouseleave', () => {
      button.style.background = 'transparent';
    });
    return button;
  };

  const buildViewportContextMenu = (): void => {
    viewportContextMenu.replaceChildren(
      createViewportMenuItem('Reset Rotation', () => {
        getSelectedEntityIds().forEach(resetEntityRotation);
      }),
      createViewportMenuItem('Reset Scale', () => {
        getSelectedEntityIds().forEach(resetEntityScale);
      }),
      createViewportMenuItem('Snap to Grid', () => {
        getSelectedEntityIds().forEach((entityId) => snapEntityToGrid(entityId, 1));
      }),
      createViewportMenuItem('Duplicate Object', () => {
        const selectedIds = getSelectedEntityIds();
        if (selectedIds.length === 0) return;
        for (const entityId of selectedIds) {
          gameBus.emit('EDITOR_DUPLICATE_ENTITY_REQUESTED', { entityId, timestamp: Engine.time.now() } as any);
        }
      }),
      createViewportMenuItem('Delete Object', () => {
        getSelectedEntityIds().forEach((entityId) => {
          gameBus.emit('EDITOR_DELETE_ENTITY_REQUESTED', { entityId, timestamp: Engine.time.now() });
        });
      }),
    );
  };

  buildViewportContextMenu();
  document.body.appendChild(viewportContextMenu);
  cleanupFns.push(() => viewportContextMenu.remove());

  const onViewportContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
    event.stopPropagation();
    const selectedIds = getSelectedEntityIds();
    if (selectedIds.length === 0) {
      hideViewportContextMenu();
      return;
    }
    openViewportContextMenu(event.clientX, event.clientY);
  };

  const onGlobalClick = (): void => {
    hideViewportContextMenu();
  };

  viewportElement?.addEventListener('contextmenu', onViewportContextMenu);
  window.addEventListener('click', onGlobalClick);
  window.addEventListener('blur', onGlobalClick);
  cleanupFns.push(() => viewportElement?.removeEventListener('contextmenu', onViewportContextMenu));
  cleanupFns.push(() => window.removeEventListener('click', onGlobalClick));
  cleanupFns.push(() => window.removeEventListener('blur', onGlobalClick));

  type PlacementSessionState = 'idle' | 'previewing' | 'committing' | 'cancelled';
  interface PlacementSession {
    state: PlacementSessionState;
    prefabId: string | null;
    position: { x: number; y: number; z: number } | null;
    previewMesh: THREE.Mesh | null;
  }

  const placementSession: PlacementSession = {
    state: 'idle',
    prefabId: null,
    position: null,
    previewMesh: null,
  };

  // Track the dragged prefabId via custom event because dataTransfer.getData()
  // returns empty string during 'dragover' (browser security restriction).
  let activeDragPrefabId: string | null = null;
  const offDragStart = editorContext.onSpawnLibraryDragStart((prefabId) => {
    activeDragPrefabId = prefabId;
    if (prefabId) {
      const prefabSystem = Engine.getPrefabSystem();
      if (prefabSystem && !prefabSystem.getPrefab(prefabId) && AssetRegistry.hasAsset(prefabId)) {
        prefabSystem.registerModelPrefab(prefabId);
        options.editorAuthorityCoordinator.syncEditorPrefabLibrary();
      }
    }
  });
  const offDragEnd = editorContext.onSpawnLibraryDragEnd(() => {
    activeDragPrefabId = null;
  });
  placementSignal.addEventListener('abort', () => {
    offDragStart();
    offDragEnd();
  }, { once: true });

  const releasePlacementSession = (): void => {
    placementSession.state = 'idle';
    placementSession.prefabId = null;
    placementSession.position = null;
    placementSession.previewMesh = null;
  };

  const removePlacementPreview = (): void => {
    if (!placementSession.previewMesh) return;
    const scene = Engine.getEngineScene();
    if (scene && scene.children.includes(placementSession.previewMesh)) {
      scene.remove(placementSession.previewMesh);
    }
    placementSession.previewMesh.geometry.dispose();
    if (placementSession.previewMesh.material instanceof THREE.Material) {
      placementSession.previewMesh.material.dispose();
    }
    placementSession.previewMesh = null;
  };

  const createPlacementPreview = (prefabId: string): void => {
    removePlacementPreview();
    const scene = Engine.getEngineScene();
    if (!scene) return;

    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const material = new THREE.MeshBasicMaterial({
      color: 0x44ccff,
      transparent: true,
      opacity: 0.28,
      wireframe: true,
      depthWrite: false,
    });
    const previewMesh = new THREE.Mesh(geometry, material);
    previewMesh.name = 'editor_drag_preview';
    previewMesh.renderOrder = 999;
    previewMesh.visible = true;
    scene.add(previewMesh);

    placementSession.state = 'previewing';
    placementSession.prefabId = prefabId;
    placementSession.position = null;
    placementSession.previewMesh = previewMesh;
  };

  const updatePlacementPreview = (clientX: number, clientY: number): void => {
    if (!placementSession.previewMesh || placementSession.state !== 'previewing') return;
    const worldPosition = options.itemSpawnService.resolveEditorScreenPosition(clientX, clientY);
    const material = placementSession.previewMesh.material as THREE.MeshBasicMaterial;
    if (worldPosition) {
      // Restored here because `updatePlacementPreview` is the only thing that
      // hides the preview, and a drag that passes over empty sky and then back
      // onto valid ground must show its ghost again.
      placementSession.previewMesh.visible = true;
      placementSession.previewMesh.position.set(worldPosition.x, worldPosition.y + 0.1, worldPosition.z);
      material.color.set(0x44ccff);
      material.opacity = 0.28;
      placementSession.position = worldPosition;
    } else {
      // Hidden rather than parked at the origin. The preview used to move to
      // (0, 0.1, 0) when the ray missed, which drew a valid-looking ghost in the
      // middle of the scene — so an invalid drop looked *confirmed* right up to
      // the moment the object appeared there.
      placementSession.previewMesh.visible = false;
      material.color.set(0xff6644);
      material.opacity = 0.16;
      placementSession.position = null;
    }
  };

  const cancelPlacementSession = (reason: string): void => {
    if (placementSession.state === 'idle') return;
    removePlacementPreview();
    releasePlacementSession();
    console.log('[EditorPlacement] Placement session cancelled:', reason);
  };

  const finishPlacementSession = (clientX: number, clientY: number, droppedPrefabId?: string): void => {
    const prefabId = droppedPrefabId ?? placementSession.prefabId ?? activeDragPrefabId;
    if (!prefabId) {
      cleanupPlacementSession();
      return;
    }
    if (placementSession.state === 'previewing') {
      placementSession.state = 'committing';
      updatePlacementPreview(clientX, clientY);
    }

    // A miss must NOT become the world origin. The old `{ x: 0, y: 0.05, z: 0 }`
    // fallback placed every unresolvable drop in the middle of the scene, which
    // reads as "the drag dropped it in the wrong place" rather than "the drag had
    // no ground under it". Refusing is the honest outcome, and the warning names
    // the prefab so the gap is traceable.
    const position = placementSession.position
      ?? options.itemSpawnService.resolveEditorScreenPosition(clientX, clientY);
    removePlacementPreview();
    releasePlacementSession();

    if (!position) {
      console.warn('[EditorPlacement] Drop resolved to no ground point; nothing placed.', { prefabId, clientX, clientY });
      return;
    }

    // Arm auto-select before the event so it is guaranteed set when EDITOR_PREFAB_PLACED fires.
    autoSelectNextPlacedPrefab = true;
    // Routed through `spawnLibraryEntryAt`, NOT `itemSpawnService.spawnAt`.
    //
    // These are two different resolvers and only one of them can place
    // everything the library lists. `spawnAt` goes straight to `placePrefab`,
    // which resolves prefab ids through `PrefabSystem` and procedural
    // primitives through its own table — and answers `false` for the legacy
    // editor entries. `arch` (label "Arch", category "Structures") is exactly
    // such an entry: `canResolvePrefab('arch') === false` while
    // `canResolvePrefab('castle_arch') === true`, so dragging the arch did
    // nothing at all while every primitive and every real prefab worked.
    //
    // `spawnLibraryEntryAt` already carries the fallback to
    // `EditorMenu.getSpawnLibraryEntries().spawn`, which is what makes those
    // entries placeable at all — and the click-to-spawn path already used it.
    // The drag path was the only one bypassing it, which is why dragging worked
    // for some entries and silently did nothing for others.
    if (!spawnLibraryEntryAt(prefabId, position)) {
      console.warn('[EditorPlacement] Entry resolved but placed no entity.', { prefabId });
    }
  };

  const cleanupPlacementSession = (): void => {
    if (placementSession.state === 'idle') return;
    cancelPlacementSession('cleanup');
  };

  // Viewport drop routing is the single owner for prefab spawn commits.
  // Engine global drop hooks are intentionally not responsible for final placement.
  //
  // These listeners are bound in the CAPTURE phase on purpose. The editor dock
  // stacks a CSS grid (z-index 2) above the canvas viewport layer (z-index 1)
  // with `pointer-events: none`. A non-capturing listener still receives the
  // events, but any future overlay that stops propagation in the bubble phase
  // would silently kill the drop. Capture guarantees the viewport sees the
  // drag first, and the gate below keeps it from swallowing unrelated drags
  // (e.g. level-file imports) that other handlers own.
  const hasPrefabPayloadTypes = (dataTransfer: DataTransfer | null | undefined): boolean => {
    const types = dataTransfer?.types ? Array.from(dataTransfer.types) : [];
    return types.includes('EDITOR_SPAWN_PREFAB')
      || types.includes('application/x-editor-prefab')
      || types.includes('application/json')
      || types.includes('text/plain');
  };
  const isPrefabDragActive = (dataTransfer?: DataTransfer | null): boolean => {
    return activeDragPrefabId !== null || hasPrefabPayloadTypes(dataTransfer);
  };

  viewportElement?.addEventListener('dragover', (event) => {
    if (!isPrefabDragActive(event.dataTransfer)) {
      return;
    }
    // getData() returns '' during dragover (browser security) — use activeDragPrefabId instead.
    const prefabId = activeDragPrefabId
      || event.dataTransfer?.getData('EDITOR_SPAWN_PREFAB')
      || event.dataTransfer?.getData('application/x-editor-prefab');
    if (!prefabId) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
    if (placementSession.state === 'idle' || placementSession.prefabId !== prefabId) {
      createPlacementPreview(prefabId);
    }
    updatePlacementPreview(event.clientX, event.clientY);
  }, { signal: placementSignal, capture: true });
  viewportElement?.addEventListener('dragleave', (event) => {
    if (!viewportElement) return;
    if (event.relatedTarget instanceof Node && viewportElement.contains(event.relatedTarget)) {
      return;
    }
    cancelPlacementSession('viewport_leave');
  }, { signal: placementSignal });
  viewportElement?.addEventListener('drop', (event) => {
    if (!isPrefabDragActive(event.dataTransfer)) return;
    // Accept the drop before resolving the payload: browsers may withhold
    // dataTransfer.getData() during the drop event for security reasons.
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';

    let prefabId = event.dataTransfer?.getData('EDITOR_SPAWN_PREFAB')
      || event.dataTransfer?.getData('application/x-editor-prefab')
      || activeDragPrefabId;
    if (!prefabId) {
      try {
        const rawPayload = event.dataTransfer?.getData('application/json');
        const decoded = rawPayload ? JSON.parse(rawPayload) as { prefabId?: string; id?: string } : null;
        prefabId = decoded?.prefabId || decoded?.id || event.dataTransfer?.getData('text/plain') || null;
      } catch {
        prefabId = event.dataTransfer?.getData('text/plain') || activeDragPrefabId;
      }
    }
    if (!prefabId) return;
    const prefabSystem = Engine.getPrefabSystem();
    if (prefabSystem && !prefabSystem.getPrefab(prefabId) && AssetRegistry.hasAsset(prefabId)) {
      prefabSystem.registerModelPrefab(prefabId);
      options.editorAuthorityCoordinator.syncEditorPrefabLibrary();
    }
    finishPlacementSession(event.clientX, event.clientY, prefabId);
  }, { signal: placementSignal, capture: true });

  // WINDOW-level safety net for the prefab drop.
  //
  // This replaces a fallback that was bound to the dock root, which cannot work:
  // the dock is a grid of `pointer-events: none` layers (the root, the grid, every
  // slot, the center workspace) with only the panels and handles set to `auto`.
  // A listener on such an element is still reached by events that *bubble* up
  // from a hit-tested descendant, but it is never itself a hit target — so a drag
  // that ends over one of the transparent regions (the gap between panels, the
  // empty band above the bottom panel) had `event.target === body`, and no
  // listener in the dock subtree could see the drop at all.
  //
  // The window is the only ancestor that cannot be defeated by layering. Both
  // handlers are in the CAPTURE phase and sit outside every element the editor
  // can mount, so no future overlay, z-index or pointer-events change can move a
  // prefab drop out of reach.
  //
  // The `viewportElement` guard is what keeps this a NET rather than a second
  // owner: a drop that landed on the canvas is already committed by the canvas
  // listener above, and committing it twice would place two entities.
  const isCanvasOwnedDrag = (target: EventTarget | null): boolean => {
    if (!viewportElement || !(target instanceof Node)) return false;
    return target === viewportElement || viewportElement.contains(target);
  };

  // Tighter gate than the canvas path on purpose. `isPrefabDragActive` also
  // accepts a bare `text/plain` / `application/json` drag, which is safe for an
  // element only the spawn library can reach but not at window altitude: a text
  // selection dragged in from another tab would otherwise be committed to the
  // world as a placement. The editor's own drag signal is the only payload
  // trustworthy from up here, and the same `editor:spawn-library-drag-start` event
  // that arms the canvas path sets it.
  //
  // Both handlers read `activeDragPrefabId` rather than `dataTransfer.getData()`:
  // the browser blocks `getData()` for the whole `dragover` phase, so a payload
  // read there would be an empty string and the drag would be rejected with
  // nothing to show for it.
  window.addEventListener('dragover', (event) => {
    const prefabId = activeDragPrefabId;
    if (!prefabId) return;
    if (isCanvasOwnedDrag(event.target)) return; // Already handled by the canvas listener.
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    // Drive the preview here too, not just on the canvas. A preview created only
    // in the canvas `dragover` is invisible for the whole stretch where the drag
    // has left the panel but not yet reached the viewport, which is exactly the
    // stretch where the user is deciding where to let go.
    if (placementSession.state === 'idle' || placementSession.prefabId !== prefabId) {
      createPlacementPreview(prefabId);
    }
    updatePlacementPreview(event.clientX, event.clientY);
  }, { signal: placementSignal, capture: true });

  window.addEventListener('drop', (event) => {
    const prefabId = activeDragPrefabId;
    if (!prefabId) return;
    if (isCanvasOwnedDrag(event.target)) return; // Canvas listener owns this drop.
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    finishPlacementSession(event.clientX, event.clientY, prefabId);
  }, { signal: placementSignal, capture: true });

  window.addEventListener('dragend', () => {
    cleanupPlacementSession();
  }, { capture: true, signal: placementSignal });

  let autoSelectNextPlacedPrefab = false;

  cleanupFns.push(gameBus.on('EDITOR_SPAWN_PREFAB', ({ source }) => {
    if (source === 'ui') {
      autoSelectNextPlacedPrefab = true;
    }
  }));

  cleanupFns.push(gameBus.on('EDITOR_PREFAB_PLACED', ({ entityId }) => {
    const entity = Engine.getEntityManager()?.getEntity(entityId);
    if (entity) {
      hierarchyPanel.updateRow(entityId, getEntityLabel(entity));
    }

    if (!autoSelectNextPlacedPrefab) {
      return;
    }

    autoSelectNextPlacedPrefab = false;
    Engine.getSelectionSystem()?.selectEntity(entityId);
  }));

  const placementSessionEscapeHandler = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    if (placementSession.state !== 'previewing') return;
    event.preventDefault();
    event.stopPropagation();
    cancelPlacementSession('escape');
  };
  cleanupFns.push(() => window.removeEventListener('keydown', placementSessionEscapeHandler, true));
  window.addEventListener('keydown', placementSessionEscapeHandler, true);
  const hardResetPlacementHandler = (): void => {
    autoSelectNextPlacedPrefab = false;
    cleanupPlacementSession();
  };
  cleanupFns.push(() => window.removeEventListener('ui:hard-reset-input-stack', hardResetPlacementHandler, true));
  window.addEventListener('ui:hard-reset-input-stack', hardResetPlacementHandler, true);
  cleanupFns.push(gameBus.on('ENGINE_RESET', () => {
    autoSelectNextPlacedPrefab = false;
    cleanupPlacementSession();
  }));

  const disposeModeListener = options.modeManager?.registerListener({
    onEnterEditor: () => {
      options.setPlayExitPolicy?.('discard');
      // Play-in-editor maps to runtime mode 'editor', so the stop controls are
      // owned by the PIE state — show them only while play_in_editor is active.
      topActionBar.setPlayControlsVisible(options.engineController.is('play_in_editor'));
      autoSelectNextPlacedPrefab = false;
      cleanupPlacementSession();
      const editorScene = Engine.getEngineScene();
      const editorRenderer = Engine.getEntityRenderer();
      if (editorScene && editorRenderer) editorRenderer.rebindSceneMeshes(editorScene);
    },
    onEnterPlay: () => {
      // Normal gameplay (in_game) maps to runtime mode 'play' — the editor's
      // PIE stop controls must NOT show here. They only belong in play_in_editor.
      topActionBar.setPlayControlsVisible(options.engineController.is('play_in_editor'));
      autoSelectNextPlacedPrefab = false;
      cleanupPlacementSession();
      const playScene = Engine.getEngineScene();
      const playRenderer = Engine.getEntityRenderer();
      if (playScene && playRenderer) playRenderer.rebindSceneMeshes(playScene);
    },
  });
  if (disposeModeListener) cleanupFns.push(disposeModeListener);
  const systemsPanel = new SystemsPanel();
  /**
   * Minecraft slice launch: a normal freeplay session with a block world on top.
   *
   * The order is load-bearing. A launch tears down and rebuilds the scene (level
   * group, world objects, player spawn), so installing the slice first would put
   * its meshes into a scene that is about to be cleared. Launching first also
   * means the freeplay world is already standing when the slice arrives, which
   * reads as a blocky island floating above it.
   *
   * `autoExitWithPlayMode` makes the slice tear itself down when the session
   * ends, so returning to the menu does not leave a block world and a pack of
   * mobs hovering over the main menu preview.
   *
   * Declared above the command palette on purpose: the palette entry below
   * closes over it, and that is only safe while nothing between the two can
   * await. Move it up if this ever grows an `await` in the middle.
   */
  const launchMinecraftSlice = async (): Promise<void> => {
    try {
      await Promise.resolve(options.gameLaunchCoordinator.startLocalFreeplay());
    } catch (error) {
      console.error('[MinecraftSlice] Freeplay launch failed, slice not installed:', error);
      return;
    }
    try {
      const { installMinecraftSlice } = await import('@engine/games/minecraft_slice/index');
      installMinecraftSlice({ autoExitWithPlayMode: true });
    } catch (error) {
      console.error('[MinecraftSlice] Install after launch failed:', error);
    }
  };

  const commandPalette = new CommandPalette({
    commands: [
      {
        id: 'save-project',
        label: 'Save Project',
        hint: 'Ctrl+S',
        run: () => { void saveCurrentMap(); },
      },
      {
        id: 'build-world',
        label: 'Build World',
        hint: 'Toolbar',
        run: () => { void buildWorld('command-palette'); },
      },
      {
        id: 'export-project',
        label: 'Export Project',
        hint: 'Build package',
        run: () => { void exportCurrentMap(); },
      },
      {
        id: 'import-project',
        label: 'Import Project JSON',
        hint: 'File picker',
        run: () => { void importMapFromJson(); },
      },
      {
        id: 'toggle-editor-play',
        label: 'Toggle Editor/Play',
        hint: 'P',
        run: () => {
          editorContext.requestToggleEditorPlay();
        },
      },
      {
        id: 'minecraft-slice',
        label: 'Minecraft Slice',
        hint: 'Block world sandbox',
        run: () => { void launchMinecraftSlice(); },
      },
      {
        id: 'undo-action',
        label: 'Undo',
        hint: 'Ctrl+Z',
        run: () => applyEditorUndo(),
      },
      {
        id: 'redo-action',
        label: 'Redo',
        hint: 'Ctrl+Y',
        run: () => applyEditorRedo(),
      },
      {
        id: 'gizmo-translate',
        label: 'Gizmo: Move',
        hint: 'Toolbar',
        run: () => Engine.getGizmoSystem()?.setMode('translate'),
      },
      {
        id: 'gizmo-rotate',
        label: 'Gizmo: Rotate',
        hint: 'Toolbar',
        run: () => Engine.getGizmoSystem()?.setMode('rotate'),
      },
      {
        id: 'gizmo-scale',
        label: 'Gizmo: Scale',
        hint: 'Toolbar',
        run: () => Engine.getGizmoSystem()?.setMode('scale'),
      },
      {
        id: 'gizmo-orientation',
        label: 'Gizmo: Toggle World/Local',
        hint: 'Toolbar',
        run: () => Engine.getGizmoSystem()?.toggleOrientationMode(),
      },
      {
        id: 'gizmo-snap',
        label: 'Gizmo: Toggle Snap',
        hint: 'Toolbar',
        run: () => {
          const gizmoSystem = Engine.getGizmoSystem();
          if (!gizmoSystem) return;
          const snapSettings = gizmoSystem.getSnapSettings();
          gizmoSystem.setSnapSettings({ enabled: !snapSettings.enabled });
        },
      },
    ],
  });
  const menuIdentityPanel = options.menuIdentitySystem.getElement();

  // Every registered model, previewable. Placed on a tab rather than replacing
  // the spawn library because the two answer different questions: the spawn
  // library is "what can I place", the model browser is "what does that look
  // like". The browser also surfaces unresolved asset keys as flagged cards, so
  // a declared-but-unbuilt model is visible here instead of only in a console
  // warning nobody reads.
  //
  // `reload()` is deferred: the panel measures zero size until the dock lays
  // out, and it skips rendering entirely when hidden, so the first real load
  // happens when the tab is actually opened.
  const modelBrowserPanel = new ModelBrowserPanel({
    onPick: (assetKey) => {
      const prefabSystem = Engine.getPrefabSystem();
      if (!prefabSystem) return;
      prefabSystem.registerModelPrefab(assetKey);
      options.editorAuthorityCoordinator.syncEditorPrefabLibrary();
      getEditorRuntimeContext().notifySpawnLibraryUpdated();
    },
  });

  // ORDER IS INTENTIONAL, AND THE ORDER *IS* THE FEATURE.
  //
  // `TabbedBottomPanel` activates the first entry in this array, so array order
  // decides both the button order and which tab opens. The Spawn Library leads
  // because it is the only one of the three that PLACES things — it is what a
  // level designer opens the editor to use.
  //
  // Systems used to lead, and it was the wrong default for two reasons: it is
  // entirely read-only (no row, header or cell is interactive), and it consumed
  // the full bottom dock to say so, which pushed the Spawn Library and Models
  // tabs out of view. Its contents are still reachable behind the Show toggle —
  // useful when something is misbehaving, which is exactly when you want it, and
  // not what you want to look at while building.
  const prefabGeneratorPanel = new PrefabGeneratorPanel({
    prefabSystem: Engine.getPrefabSystem()!,
    editorAuthorityCoordinator: options.editorAuthorityCoordinator,
    notify: (msg) => console.info('[PrefabGeneratorPanel]', msg),
  });

  const modelBuilderPanel = new ModelBuilderPanel({
    onSaveOverride: (override) => console.info('[ModelBuilderPanel] override', override),
    notify: (msg) => console.info('[ModelBuilderPanel]', msg),
  });

  const tabbedBottomPanel = new TabbedBottomPanel([
    {
      id: 'spawn-library-tab',
      label: 'Spawn Library',
      content: gridSpawnLibrary.getElement(),
    },
    {
      id: 'model-browser-tab',
      label: 'Models',
      content: modelBrowserPanel.getElement(),
    },
    {
      id: 'systems-tab',
      label: 'Systems',
      content: systemsPanel.getElement(),
    },
    {
      id: 'prefab-generator-tab',
      label: 'Prefab Generator',
      content: prefabGeneratorPanel.getElement(),
    },
    {
      id: 'model-builder-tab',
      label: 'Model Builder',
      content: modelBuilderPanel.getElement(),
    },
  ]);

  dockLayout.setPanel('left', 'Hierarchy', hierarchyPanel.getElement());
  dockLayout.setPanel('right', 'Inspector', inspectorPanel.getElement());
  // Panel title follows the LEADING tab, not the literal word "Systems". The
  // header is what a user reads first when the bottom dock is collapsed, and
  // labelling it "Systems" while the Spawn Library is showing is the same
  // wrong-default mistake one level up.
  dockLayout.setPanel('bottom', 'Spawn Library', tabbedBottomPanel.getElement());
  dockLayout.setTopbar(topActionBar.getElement());
  topActionBar.mountRight(authAvatarBadge.getElement());

  // Dedicated Play button in the viewport center — only visible in editor mode.
  dockLayout.onPlayClick(() => {
    window.dispatchEvent(new CustomEvent('ui:toggle-editor-play'));
  });

  const compositeAccessoryPanel = document.createElement('div');
  compositeAccessoryPanel.style.cssText = [
    'display:flex',
    'flex-direction:column',
    'gap:10px',
    'height:100%',
    'min-height:0',
  ].join(';');

  menuIdentityPanel.style.flex = '1 1 auto';
  menuIdentityPanel.style.minHeight = '0';
  compositeAccessoryPanel.appendChild(menuIdentityPanel);

  topActionBar.setPlayControlsVisible(options.engineController.is('play_in_editor'));

  const uiCoordinator = new UICompositionCoordinator({
    registerModeListener: (listener) => options.modeManager?.registerListener(listener),
    shortcuts: {
      undo: () => applyEditorUndo(),
      redo: () => applyEditorRedo(),
    },
    keyboard: {
      isInGame: () => options.engineController.is('in_game'),
      isPlayInEditor: () => options.engineController.is('play_in_editor'),
      canSwitchModes: () => !options.engineController.is('in_game')
        && !options.engineController.is('starting')
        && !options.engineController.is('post_game'),
      setEngineMode: (mode) => {
        options.engineController.setRuntimeMode(mode, 'ui-keyboard');
      },
      requestPlayPointerCapture: () => {
        Engine.getPlayController()?.beginPlaySessionPointerCapture();
      },
    },
    inGamePanel: {
      client: options.mpClient,
    },
    rendererRebind: options.rendererRebindService ?? undefined,
    stopVerdantAtmosphere: () => stopVerdantHubAtmosphere(),
    rebindEditorVisuals: () => options.worldBuildService?.rebindEditorVisuals(),
    // UI-002: pausing the match for an in-game Escape overlay. The loop is stopped
    // FIRST, because WeaponPresentationSystem.update() re-asserts
    // `viewModelRoot.visible = true` every frame from the camera + held weapon — a
    // viewmodel hide only sticks once nothing is ticking it (the "later pass undid
    // it" trap). The anchor is then read while the resolver still returns it — it
    // yields null once it is invisible — and hidden. Resume restarts the loop and
    // lets update() re-evaluate visibility: a held weapon returns, an empty hand
    // stays hidden, with no remembered "was visible" boolean to drift.
    pauseGameplay: () => {
      Engine.stopEngineLoop();
      const anchor = options.worldRuntime.getWeaponViewModelAnchor();
      if (anchor) anchor.visible = false;
    },
    resumeGameplay: () => {
      Engine.startEngineLoop();
    },
    mainMenu: {
      onLaunchMode: (modeId, launchOptions) => options.gameLaunchCoordinator.startLaunchMode(modeId, launchOptions),
      onLaunchMinecraftSlice: () => launchMinecraftSlice(),
      // Editor -> play resume: restores the already-built world from the active
      // world buffer instead of re-running the staged cold build.
      resumeGameMode: (modeId) => options.gameLaunchCoordinator.resumeGameMode(modeId),
      // Generating a procedural world and handing it to the editor is handled by
      // UICompositionCoordinator, which needs both the launch entry point and a
      // way to capture the built world before the level is torn down.
      onOpenModeInEditor: async (modeId, launchOptions) => {
        options.gameLaunchCoordinator.startLaunchMode(modeId, launchOptions);
      },
      buildActiveWorldBuffer: async (reason: string) => {
        return options.worldBuildService?.buildActiveWorldBuffer(reason)
          ?? { success: false, reason: 'WorldBuildService unavailable.' };
      },
      onFreeplay: (fromEditor) => options.gameLaunchCoordinator.startLocalFreeplay(fromEditor ?? false),
      onHorde: () => void options.gameLaunchCoordinator.startHorde(),
      onDriftBomb: () => options.gameLaunchCoordinator.startDriftBomb().then(() => {}),
      // QuickStart should remain editor-friendly and predictable.
      onQuickStart: () => options.gameLaunchCoordinator.startLocalFreeplay(),
      onStartLevel: (levelId) => options.gameLaunchCoordinator.startScriptedLevel(levelId),
      onExit: () => {
        options.gameLaunchCoordinator.closeSessionToMainMenu();
        if (typeof window !== 'undefined' && typeof window.location !== 'undefined') {
          window.location.reload();
        }
      },
      closeSessionForEditorTransition: () => {
        options.gameLaunchCoordinator.closeSessionForEditorTransition();
      },
      restoreEditorWorldFromBuffer: () => {
        return options.worldBuildService?.restoreEditorWorldFromBuffer()
          .then((result) => {
            // Always refresh the hierarchy after attempting to restore the editor world.
            hierarchyPanel.renderRows();
            return result.success;
          })
          .catch((error) => {
            console.error('[RuntimeUIBootstrap] Failed to restore editor world from active buffer', error);
            hierarchyPanel.renderRows();
            return false;
          })
          ?? Promise.resolve(false);
      },
      // The frontier map id was advertised by `getMaps` but missing here, so
      // selecting it skipped `buildBuiltInMap` and fell through to
      // `loadSavedMap` → `Engine.loadMap`, which has no such key: the map
      // listed in the menu could not be loaded at all.
      builtInMaps: ['forest_arena', 'map_default', 'aurelia_frontier'],
      configureEditorFeatures: () => {
        FeatureManager.configure({ debugTools: true });
      },
      stopMusic: () => {
        options.audioManager.stopMusic();
      },
      getHasActiveLevel: () => !!options.worldRuntime.getActiveLevelGroup(),
      buildEditorPreviewLevel: () => {
        try {
          return options.worldRuntime.buildFlatTestMap('editor_preview', true, 'editor_world');
        } catch (error) {
          console.error('[RuntimeUiCompositionCoordinator] Failed to build editor preview level:', error);
          return null;
        }
      },
      clearActiveLevel: () => options.worldRuntime.clearActiveLevel(),
      buildBuiltInMap: (mapId) => options.worldRuntime.buildMatchLevel(mapId, mapId),
      setActiveLevelGroup: (group) => {
        options.worldRuntime.setActiveLevelGroup(group);
      },
      loadSavedMap: async (name) => {
        // A persistence slot (Save World / Save As) is not a `world_` map, so
        // it never appeared in `getSavedLevelNames()` and the click fell
        // through to `Engine.loadMap`, which found no key and failed silently.
        const isPersistedSlot = options.levelPersistenceService?.listSlotsSync().includes(name) === true;
        if (getSavedLevelNames().includes(name) || isPersistedSlot) {
          await runWithLoading(async () => {
            if (isPersistedSlot) {
              const result = await options.levelPersistenceService!.load(name);
              if (!result.success) {
                console.warn(`[RuntimeUiCompositionCoordinator] Failed to load saved level: ${name}`, result.reason);
                } else if (name === 'drift_bomb_classic') {
                // The built-in classic slot ships empty; generate its ECS
                // entities (floor, walls, cover, spawn markers) so the editor
                // shows something the author can move with the gizmo.
                const entityManager = Engine.getEntityManager();
                const entityRenderer = Engine.getEntityRenderer();
                if (entityManager && entityRenderer && entityManager.getEntities().length === 0) {
                  const { buildDriftBombClassicMap } = await import('../../gameplay/modes/DriftBombClassicMapGenerator');
                  buildDriftBombClassicMap({
                    entityManager: {
                      createEntity: (type: string, transform?: { position?: { x: number; y: number; z: number }; rotation?: { x: number; y: number; z: number } }) => entityManager!.createEntity(type, transform as any),
                    },
                    entityRenderer,
                  });
                  console.log(`[Drift Bomb Classic] Generated editor geometry for slot "${name}".`);
                }
              }
              return;
            }
            if (!loadLevelFromStorage(name)) {
              console.warn(`[RuntimeUiCompositionCoordinator] Failed to load saved level: ${name}`);
            }
          });
          return;
        }

        await runWithLoading(() => {
          Engine.loadMap(name);
        });
      },
      saveMap: (name) => {
        Engine.saveMap(name);
      },
      setEngineMode: (mode) => {
        options.engineController.setRuntimeMode(mode, 'main-menu');
      },
      enableMultiplayerFeature: () => {
        FeatureManager.enable('multiplayer');
      },
      transitionState: (state, reason) => {
        if (state === 'lobby' && reason === 'open_multiplayer') {
          options.multiplayerRuntime.prepareMultiplayerLobby(reason);
        }
        options.multiplayerRuntime.transitionEngineState(state as 'menu' | 'lobby' | 'starting' | 'in_game' | 'post_game', reason);
      },
      getLevels: () => (options.scriptedLevelSystem?.listLevels() ?? []).map((level) => ({
        id: level.id,
        label: level.label,
        description: level.description,
      })),
      getMaps: () => {
        const engineMaps = Engine.listMaps();
        const savedMaps = getSavedLevelNames();
        // Include the level-persistence slots (Save World / Save As) — the
        // primary save backend. Without them the main-menu list showed the
        // built-ins and the `world_` saves only.
        const persistedSlots = options.levelPersistenceService?.listSlotsSync() ?? [];
        const builtInMaps = ['forest_arena', 'map_default', 'aurelia_frontier', 'drift_bomb_debug_map', 'drift_bomb_classic'];
        const nonPlayableMap = /(^|[_\-\s])(test|recovery|debug|fallback)([_\-\s]|$)/i;
        return Array.from(new Set([...engineMaps, ...savedMaps, ...persistedSlots, ...builtInMaps]))
          .filter((mapId) => mapId === 'drift_bomb_debug_map' || !nonPlayableMap.test(mapId));
      },
      getFeatures: () => {
        return (Object.keys(FEATURE_META) as FeatureKey[]).map((key) => ({
          key,
          label: FEATURE_META[key].label,
          enabled: FeatureManager.isEnabled(key),
        }));
      },
      toggleFeature: (key) => {
        FeatureManager.toggle(key as FeatureKey);
      },
      configureFeatures: (config) => {
        FeatureManager.configure(config as Partial<Record<FeatureKey, boolean>>);
        FeatureManager.save();
      },
      getAudioState: () => options.audioManager.getMixerState(),
      adjustAudio: (channel, delta) => {
        options.audioManager.adjustChannelVolume(channel, delta);
      },
      toggleAudioMute: () => {
        options.audioManager.toggleMute();
      },
      playUiSound: (kind) => {
        options.audioManager.playTrigger(kind === 'confirm' ? 'ui_confirm' : 'pickup_ping');
      },
      openDebug: () => {
        options.debugManager.enable();
      },
      onCustomize: () => {
        options.engineController.setRuntimeMode('editor', 'main-menu:customize');
      },
      onCustomizeExit: () => {
      },
      getCurrentMode: () => Engine.getEngineMode(),
      getCurrentGameMode: () => options.engineController.getGameMode(),
      getGameModes: () => options.engineGameModes.listModes().map((id) => {
        const mode = options.engineGameModes.getMode(id);
        return {
          id,
          label: mode?.displayName ?? id.toUpperCase(),
          description: `Internal id: ${id}`,
        };
      }),
      activateGameMode: (modeId) => {
        if (!options.engineGameModes.getMode(modeId)) return;
        options.engineController.setGameMode(modeId, 'main-menu');
        logEvent('engine', `Gamemode set to ${modeId} (menu)`);
        if (options.mpClient.connected) {
          options.mpClient.sendLobbyAction('GAME_MODE_SET', { mode: modeId });
        }
      },
      getIdentityPanel: () => compositeAccessoryPanel,
      getMenuIdentitySystem: () => options.menuIdentitySystem,
      deleteServerCharacter: async (characterId: string) => {
        const httpUrl = options.multiplayerRuntime.getServerHttpUrl();
        if (!httpUrl || typeof window === 'undefined') return false;
        try {
          const response = await fetch(`${httpUrl}/auth/characters/${encodeURIComponent(characterId)}`, {
            method: 'DELETE',
            credentials: 'include',
          });
          if (!response.headers.get('content-type')?.includes('application/json')) return false;
          return response.ok;
        } catch {
          return false;
        }
      },
      fetchServerCharacters: async () => {
        const httpUrl = options.multiplayerRuntime.getServerHttpUrl();
        if (!httpUrl || typeof window === 'undefined') return [];
        try {
          const response = await fetch(`${httpUrl}/auth/characters`, {
            method: 'GET',
            credentials: 'include',
          });
          // Same gate as every other character call: `historyApiFallback` serves index.html
          // with HTTP 200 for unknown paths, so content-type is the only honest check, and
          // an empty list means "no characters for this identity" — not an error.
          if (!response.headers.get('content-type')?.includes('application/json')) return [];
          if (!response.ok) return [];
          const body = await response.json() as { characters?: unknown };
          const rawList = Array.isArray(body.characters) ? body.characters : [];
          const entries: import('@engine/2-systems/gameplay/systems/frontier/FrontierContracts').ServerCharacterEntry[] = [];
          for (const raw of rawList) {
            if (typeof raw !== 'object' || raw === null) continue;
            const rec = raw as Record<string, unknown>;
            if (typeof rec.characterId !== 'string' || rec.characterId.length === 0) continue;
            // Validated by the allocator on adopt (`setProfile` falls back per field), so this
            // maps rather than trusts: a newer server's shape must degrade, not break the screen.
            const allocation = (rec.allocation ?? {}) as Record<string, unknown>;
            const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.floor(v)) : 0);
            const readSkillRanks = (rawRanks: unknown): Record<string, number> => {
              if (typeof rawRanks !== 'object' || rawRanks === null || Array.isArray(rawRanks)) return {};
              const out: Record<string, number> = {};
              for (const [nodeId, ranks] of Object.entries(rawRanks as Record<string, unknown>)) {
                if (typeof ranks === 'number' && Number.isFinite(ranks) && ranks > 0) {
                  out[nodeId] = Math.floor(ranks);
                }
              }
              return out;
            };
            entries.push({
              characterId: rec.characterId,
              profile: {
                version: 2 as const,
                name: typeof rec.name === 'string' ? rec.name : 'Wayfarer',
                archetypeId: rec.archetypeId as import('@engine/2-systems/gameplay/systems/frontier/FrontierContracts').ICharacterProfile['archetypeId'],
                allocation: {
                  strength: num(allocation['strength']),
                  dexterity: num(allocation['dexterity']),
                  vitality: num(allocation['vitality']),
                  energy: num(allocation['energy']),
                },
                hardcore: rec.hardcore === true,
                jobId: (typeof rec.jobId === 'string' ? rec.jobId : 'neutral') as import('@engine/2-systems/gameplay/systems/frontier/FrontierContracts').ICharacterProfile['jobId'],
                gender: (typeof rec.gender === 'string' ? rec.gender : 'neutral') as import('@engine/2-systems/gameplay/systems/frontier/FrontierContracts').ICharacterProfile['gender'],
                createdAtMs: typeof rec.createdAt === 'number' ? rec.createdAt : Date.now(),
                sessionId: 'server_character_fetch',
              },
              locked: typeof rec.playedAt === 'number',
              level: num(rec.level) >= 1 ? num(rec.level) : 1,
              exp: num(rec.exp),
              skillCredits: num(rec.skillCredits),
              skills: readSkillRanks(rec.skills),
            });
          }
          return entries;
        } catch {
          return [];
        }
      },
      log: (message) => {
        console.log(message);
      },
    },
    serverBrowser: {
      httpUrl: options.multiplayerRuntime.getServerHttpUrl(),
      wsUrl: options.multiplayerRuntime.getServerWsUrl(),
      client: options.mpClient,
      getMaps: () => {
        // `aurelia_frontier` is listed explicitly: the frontier is a MAP, not a
        // mode, and it is the multiplayer sprint's target world. Without this it
        // only appears if some save happens to produce that id, which made the
        // host dialog silently unable to host the thing it was built for.
        const builtIn = ['forest_arena', 'map_default', 'rts_test_arena', 'aurelia_frontier'];
        const saved = Engine.listMaps().filter((map) => !builtIn.includes(map));
        return [...builtIn, ...saved];
      },
      onClose: () => {
        options.multiplayerRuntime.transitionEngineState('menu', 'server_browser_close');
      },
      onGameStart: (data) => {
        options.multiplayerRuntime.handleGameStart(data);
      },
      onHostLobby: ({ playerName, config, wsUrl, httpUrl, backendFingerprint }) => {
        options.multiplayerRuntime.hostLobby({
          playerName,
          roomName: config.name,
          map: config.map,
          mode: config.mode,
          killLimit: config.killLimit,
          roundDurationSec: config.roundDurationSec,
          maxPlayers: config.maxPlayers,
          botCount: config.botCount,
          persistent: config.persistent,
          wsUrl,
          httpUrl,
          backendFingerprint,
        });
      },
      onJoinLobby: ({ playerName, roomId, wsUrl, httpUrl, backendFingerprint, allowLateJoin }) => {
        options.multiplayerRuntime.joinLobby({
          playerName,
          roomId,
          wsUrl,
          httpUrl,
          backendFingerprint,
          allowLateJoin,
        });
      },
      // "Play Online": character screen → the shared frontier, no lobby. The
      // runtime joins the shared room when one exists and hosts it (persistent)
      // when nobody has yet, so the first click creates the world and every
      // later click walks into the same one.
      onPlayOnline: ({ playerName, wsUrl, httpUrl, backendFingerprint }) => {
        void options.multiplayerRuntime.playOnline({
          playerName,
          wsUrl,
          httpUrl,
          backendFingerprint,
        }).catch((error) => {
          const message = error instanceof Error ? error.message : String(error);
          console.error('[RuntimeUI] Failed to start Aurelia online session', {
            error,
            wsUrl,
            httpUrl,
            message,
          });
          options.mpClient.disconnect();
          options.multiplayerRuntime.transitionEngineState('menu', 'play_online_failed');
        });
      },
    },
    dockLayout: {
      setEditorMode: (active: boolean) => {
        dockLayout.setEditorMode(active);
        dockLayout.setPlayButtonVisible(active);
      },
      toggleCommandPalette: () => {
        commandPalette.toggle();
      },
      getViewportLayer: () => dockLayout.getViewportLayer(),
      getViewportBounds: () => dockLayout.getViewportBounds(),
      getSlot: (slot) => dockLayout.getSlot(slot as any),
      destroy: () => {
        while (cleanupFns.length > 0) {
          cleanupFns.pop()?.();
        }
        clearRecoverySnapshotTimer();
        inputSafetyGuard.destroy();
        themeManager.destroy();
        commandPalette.destroy();
        inspectorPanel.destroy();
        systemsPanel.destroy();
        gridSpawnLibrary.destroy();
        // The model browser creates a throwaway WebGLRenderer per thumbnail, so
        // unlike the DOM-only panels above it leaks GPU resources if skipped.
        modelBrowserPanel.destroy();
        modelBuilderPanel.destroy();
        hierarchyPanel.destroy();
        topActionBar.destroy();
        authAvatarBadge.destroy();
        dockLayout.destroy();
      },
    },
  });

  const t1 = performance.now();
  console.info(`[EditorPerf] createRuntimeUiCompositionCoordinator: ${(t1 - t0).toFixed(0)}ms`);

  return uiCoordinator;
}



