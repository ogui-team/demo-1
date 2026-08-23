import * as THREE from 'three';
import * as Engine from '../../../0-foundation/foundation/Engine';
import { Entity, FeatureManager, FeatureKey, FEATURE_META, gameBus, logEvent, matchesRaycastLayers } from '@engine/1-kernel/core/public-api';
import { getSavedLevelNames, loadLevelFromStorage, runWithLoading } from '../../ui/LevelPersistence';
import type { GameModeSystem } from '../../../2-systems/gameplay/game/GameModeSystem';
import type { GameLaunchCoordinator } from '../../../2-systems/gameplay/game/GameLaunchCoordinator';
import type { ScriptedLevelSystem } from '../../../2-systems/gameplay/game/ScriptedLevelSystem';
import type { MultiplayerClient } from '../../../3-network/network/MultiplayerClient';
import type { GameAudioManager } from '../../../2-systems/gameplay/systems/GameAudioManager';
import type { MenuIdentitySystem } from '../../ui/MenuIdentitySystem';
import type { UICompositionCoordinator } from '../../ui/UICompositionCoordinator';
import type { ClientWorldRuntimeCoordinator } from '../coordinators/ClientWorldRuntimeCoordinator';
import * as AssetLoader from '../../../2-systems/gameplay/systems/AssetLoader';
import { MapModeManager } from '../../../2-systems/gameplay/game/MapModeManager';
import type { MultiplayerRuntimeCoordinator } from '../coordinators/MultiplayerRuntimeCoordinator';
import { EditorDockLayout } from '../../ui/docking/EditorDockLayout';
import { AuthAvatarBadge } from '../../ui/docking/AuthAvatarBadge';
import { CommandPalette } from '../../ui/docking/CommandPalette';
import { EditorSelectionStore } from '../../ui/docking/EditorSelectionStore';
import { GridSpawnLibrary } from '../../ui/docking/GridSpawnLibrary';
import { HierarchyPanel } from '../../ui/docking/HierarchyPanel';
import { InspectorPanel } from '../../ui/docking/InspectorPanel';
import { SystemsPanel } from '../../ui/docking/SystemsPanel';
import { TabbedBottomPanel } from '../../ui/docking/TabbedBottomPanel';
import { ThemeManager } from '../../ui/docking/ThemeManager';
import { TopActionBar } from '../../ui/docking/TopActionBar';
import type { LifecycleOrchestrator } from '../../debug/LifecycleOrchestrator';
import { RendererRebindService } from '../RendererRebindService';
import type { WorldBuildService } from '../WorldBuildService';
import { EditorSyncBackListener } from '../EditorSyncBackListener';
import type { UndoRedoSystem } from '../../../1-kernel/core/UndoRedoSystem';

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
  rendererRebindService: RendererRebindService | null;
  undoRedoSystem: UndoRedoSystem;
}

export async function createRuntimeUiCompositionCoordinator(
  options: CreateRuntimeUiCompositionCoordinatorOptions,
): Promise<UICompositionCoordinator> {
  const editorSyncBackListener = new EditorSyncBackListener(options.modeManager as any, options.gameLaunchCoordinator);
  const { UICompositionCoordinator } = await import('../../ui/UICompositionCoordinator');
  const themeManager = new ThemeManager();
  themeManager.applySlateTheme();

  const dockLayout = new EditorDockLayout();
  const selectionStore = new EditorSelectionStore();
  const cleanupFns: Array<() => void> = [];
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

  const handleBeforeUnload = (event: BeforeUnloadEvent): void => {
    if (!isDirty) return;
    event.preventDefault();
    event.returnValue = 'You have unsaved editor changes. Leave without saving?';
  };

  const loadRecoveryState = (): void => {
    if (!isLocalStorageAvailable()) return;
    const recoveryMarker = window.localStorage.getItem(RECOVERY_STATUS_KEY);
    if (!recoveryMarker) return;
    recoveryAvailable = true;
    updateStatusBadge();
  };

  const promptForMapName = (action: 'Save' | 'Export' | 'Import', fallbackNameOverride?: string): string | null => {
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

  const saveCurrentMap = async (): Promise<void> => {
    if (persistenceActionInFlight) return;
    persistenceActionInFlight = true;
    try {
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
  const exportCurrentMap = async (): Promise<void> => {
    if (persistenceActionInFlight) return;
    persistenceActionInFlight = true;
    try {
    if (!await buildWorld('export')) return;
    const name = promptForMapName('Export');
    if (!name) return;
    let exported = '';
    try {
      exported = Engine.exportMap(name);
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Export failed.');
      return;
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
      const result = Engine.importMap(json, mapName);
      if (!result.success) {
        window.alert(`Import failed for "${mapName}".`);
        return;
      }

      markDirty();
      selectionStore.clear();
      hierarchyPanel.renderRows();
      window.dispatchEvent(new CustomEvent('editor:spawn-library-updated'));
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'Import failed.');
    } finally {
      persistenceActionInFlight = false;
    }
  };

  const importModelFromGltf = async (): Promise<void> => {
    if (persistenceActionInFlight) return;
    persistenceActionInFlight = true;
    try {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = '.gltf,.glb';
      const file = await new Promise<File | null>((resolve) => {
        input.onchange = () => {
          const selected = input.files && input.files.length > 0 ? input.files[0] : null;
          resolve(selected);
        };
        input.click();
      });
      if (!file) return;

      const buffer = await file.arrayBuffer();
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      const loader = new GLTFLoader();
      const gltf = await new Promise<unknown>((resolve, reject) => {
        if (file.name.toLowerCase().endsWith('.glb')) {
          loader.parse(buffer, '', resolve, reject);
        } else {
          const text = new TextDecoder().decode(buffer);
          loader.parse(text, '', resolve, reject);
        }
      });

      const baseName = file.name.replace(/\.(gltf|glb)$/i, '').trim() || 'imported_model';
      let assetKey = baseName;
      let suffix = 1;
      while (AssetLoader.has(assetKey)) {
        assetKey = `${baseName}_${suffix++}`;
      }
      AssetLoader.register(assetKey, gltf as any);

      window.alert(`Imported model as asset key "${assetKey}". Use meshType "custom" and geometry.assetKey "${assetKey}" to render it.`);
    } catch (error) {
      console.error('[createRuntimeUiCompositionCoordinator] Failed to import model', error);
      window.alert(error instanceof Error ? error.message : 'Failed to import model.');
    } finally {
      persistenceActionInFlight = false;
    }
  };

  window.addEventListener('editor:save-shortcut', (() => { void saveCurrentMap(); }) as EventListener);
  const selectionSystem = Engine.getSelectionSystem();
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
    entity.hasComponent('editorPlacement') || entity.type === 'LocalPlayer' || entity.type === 'EditorObject_Room';

  const sceneGraph = Engine.getSceneGraph();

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
        })),
      onEntityCreated: (callback) => entityManager?.onEntityCreated((entity) => {
        if (!isHierarchyEntity(entity)) return;
        callback({ id: entity.id, type: entity.type, label: entity.type === 'LocalPlayer' ? 'Player' : getEntityLabel(entity) });
      }) ?? (() => {}),
      onEntityUpdated: (callback) => entityManager?.onEntityUpdated((entity) => {
        if (!isHierarchyEntity(entity)) return;
        callback({ id: entity.id, type: entity.type, label: entity.type === 'LocalPlayer' ? 'Player' : getEntityLabel(entity) });
      }) ?? (() => {}),
      onEntityDestroyed: (callback) => entityManager?.onEntityDestroyed(callback) ?? (() => {}),
    },
  });
  const topActionBar = new TopActionBar({
    selectionStore,
    onSelectTool: (tool) => {
      gameBus.emit('EDITOR_TOOL_CHANGE_REQUESTED', {
        tool,
        reason: 'dock_toolbar',
        source: 'ui',
        timestamp: Engine.time.now(),
      });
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
    getGizmoState: () => {
      const gizmoSystem = Engine.getGizmoSystem();
      return {
        mode: gizmoSystem?.getMode() ?? 'translate',
        orientation: gizmoSystem?.getOrientationMode() ?? 'world',
        snapEnabled: gizmoSystem?.getSnapSettings().enabled ?? false,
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
    getActiveTool: () => {
      const toolCoordinator = Engine.getEditorToolCoordinator();
      return toolCoordinator?.getActiveTool() ?? 'SELECT';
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
    onBuildWorld: () => {
      void buildWorld('toolbar');
    },
    onSave: () => { void saveCurrentMap(); },
    onExport: () => { void exportCurrentMap(); },
    onImport: () => { void importMapFromJson(); },
    onImportModel: () => { void importModelFromGltf(); },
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

  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', handleBeforeUnload, true);
    loadRecoveryState();
  }

  const authAvatarBadge = new AuthAvatarBadge();
  const inspectorPanel = new InspectorPanel({
    selectionStore,
    toggleFeature: (feature) => {
      FeatureManager.toggle(feature as FeatureKey);
    },
    requestTool: (tool) => {
      if (tool === 'SPLINE') {
        gameBus.emit('EDITOR_MODE_CHANGE_REQUESTED', {
          mode: 'SPLINE_DRAFTING',
          reason: 'inspector_tool',
          source: 'ui',
          timestamp: Engine.time.now(),
        });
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
  const gridSpawnLibrary = new GridSpawnLibrary({
    entries: [],
    onSpawn: (prefabId) => {
      // Randomize spawn position slightly to avoid debounce blocking repeated spawns
      const basePosition = { x: 0, y: 0, z: 0 };
      const randomOffset = 0.1;
      const spawnPosition = {
        x: basePosition.x + (Math.random() - 0.5) * randomOffset,
        y: basePosition.y,
        z: basePosition.z + (Math.random() - 0.5) * randomOffset,
      };
      gameBus.emit('EDITOR_SPAWN_PREFAB', {
        prefabId,
        position: spawnPosition,
        source: 'ui',
        timestamp: Engine.time.now(),
      });
    },
  });

  const syncInspectorSpawnLibrary = (entries?: Array<{
    id: string;
    label: string;
    category: string;
    description?: string;
    glyph?: string;
    accentColor?: string;
    buildSpawnRequest?: (position: { x: number; y: number; z: number }) => {
      entityType: string;
      position: { x: number; y: number; z: number };
      rotation: { x: number; y: number; z: number };
      renderData: { meshType: string; color: number; geometry: Record<string, unknown> };
    } | null;
  }>): void => {
    const sourceEntries = entries ?? Engine.getEditorMenu()?.getSpawnLibraryEntries() ?? [];
    gridSpawnLibrary.setEntries(sourceEntries.map((entry) => ({
      id: entry.id,
      label: entry.label,
      category: entry.category,
      description: entry.description,
      glyph: entry.glyph,
      accentColor: entry.accentColor,
      previewRenderData: entry.buildSpawnRequest?.({ x: 0, y: 0, z: 0 })?.renderData ?? undefined,
    })));
  };
  syncInspectorSpawnLibrary();
  window.addEventListener('editor:spawn-library-updated', ((event: Event) => {
    const detail = (event as CustomEvent<{ entries?: Array<{
      id: string;
      label: string;
      category: string;
      description?: string;
      glyph?: string;
      accentColor?: string;
    }> }>).detail;
    syncInspectorSpawnLibrary(detail?.entries);
  }) as EventListener);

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
        gameBus.emit('EDITOR_DUPLICATE_ENTITY_REQUESTED', { entityId: selectedIds[0], timestamp: Engine.time.now() });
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
  window.addEventListener('editor:spawn-library-drag-start', (evt) => {
    activeDragPrefabId = (evt as CustomEvent<{ prefabId: string }>).detail?.prefabId ?? null;
  }, true);
  window.addEventListener('editor:spawn-library-drag-end', () => {
    activeDragPrefabId = null;
  }, true);

  const viewportPreviewRaycaster = new THREE.Raycaster();
  const viewportPreviewMouse = new THREE.Vector2();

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
    previewMesh.userData.editorTransient = true;
    previewMesh.userData.isGizmo = true;
    previewMesh.traverse((child) => {
      child.userData.editorTransient = true;
      child.userData.isGizmo = true;
    });
    scene.add(previewMesh);

    placementSession.state = 'previewing';
    placementSession.prefabId = prefabId;
    placementSession.position = null;
    placementSession.previewMesh = previewMesh;
  };

  const findPlacementHitPoint = (camera: THREE.Camera, hitPoint: THREE.Vector3): THREE.Vector3 | null => {
    const scene = Engine.getEngineScene();
    if (scene) {
      const objects: THREE.Object3D[] = [];
      scene.traverseVisible((object) => {
        if (matchesRaycastLayers(object, ['world'])) {
          objects.push(object);
        }
      });
      const sceneIntersects = viewportPreviewRaycaster.intersectObjects(objects, true);
      if (sceneIntersects.length > 0) {
        return sceneIntersects[0].point.clone();
      }
    }

    const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    return viewportPreviewRaycaster.ray.intersectPlane(groundPlane, hitPoint)
      ? hitPoint.clone()
      : null;
  };

  const getFallbackSpawnPosition = (camera: THREE.Camera): { x: number; y: number; z: number } => {
    const cameraPosition = new THREE.Vector3();
    camera.getWorldPosition(cameraPosition);
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize().multiplyScalar(5);
    return {
      x: cameraPosition.x + forward.x,
      y: cameraPosition.y + forward.y,
      z: cameraPosition.z + forward.z,
    };
  };

  const updatePlacementPreview = (clientX: number, clientY: number): void => {
    if (!placementSession.previewMesh || placementSession.state !== 'previewing') return;
    const camera = Engine.getEngineCamera();
    const activeRenderer = Engine.getEngineRenderer();
    if (!camera || !activeRenderer) {
      return;
    }

    const rect = activeRenderer.domElement.getBoundingClientRect();
    viewportPreviewMouse.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    viewportPreviewMouse.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    viewportPreviewRaycaster.setFromCamera(viewportPreviewMouse, camera);

    const hitPoint = new THREE.Vector3();
    const worldHit = findPlacementHitPoint(camera, hitPoint);
    const material = placementSession.previewMesh.material as THREE.MeshBasicMaterial;

    if (worldHit) {
      placementSession.previewMesh.position.set(worldHit.x, worldHit.y + 0.1, worldHit.z);
      material.color.set(0x44ccff);
      material.opacity = 0.28;
      placementSession.position = { x: worldHit.x, y: worldHit.y, z: worldHit.z };
    } else {
      const fallback = getFallbackSpawnPosition(camera);
      placementSession.previewMesh.position.set(fallback.x, fallback.y + 0.1, fallback.z);
      material.color.set(0xff6644);
      material.opacity = 0.16;
      placementSession.position = fallback;
    }
  };

  const cancelPlacementSession = (reason: string): void => {
    if (placementSession.state === 'idle') return;
    removePlacementPreview();
    releasePlacementSession();
    console.log('[EditorPlacement] Placement session cancelled:', reason);
  };

  const finishPlacementSession = (clientX: number, clientY: number): void => {
    if (placementSession.state !== 'previewing' || !placementSession.prefabId) {
      releasePlacementSession();
      return;
    }

    placementSession.state = 'committing';
    updatePlacementPreview(clientX, clientY);

    const prefabId = placementSession.prefabId;
    let position = placementSession.position;
    if (!position) {
      const camera = Engine.getEngineCamera();
      position = camera ? getFallbackSpawnPosition(camera) : { x: 0, y: 1, z: 0 };
    }
    removePlacementPreview();
    releasePlacementSession();

    // Arm auto-select before the event so it is guaranteed set when EDITOR_PREFAB_PLACED fires.
    autoSelectNextPlacedPrefab = true;

    gameBus.emit('EDITOR_SPAWN_PREFAB', {
      prefabId,
      position,
      snapOffsetY: 0.05,
      source: 'ui',
      timestamp: Engine.time.now(),
    });
  };

  const cleanupPlacementSession = (): void => {
    if (placementSession.state === 'idle') return;
    cancelPlacementSession('cleanup');
  };

  // Viewport drop routing is the single owner for prefab spawn commits.
  // Engine global drop hooks are intentionally not responsible for final placement.
  viewportElement?.addEventListener('dragover', (event) => {
    const types = event.dataTransfer?.types ? Array.from(event.dataTransfer.types) : [];
    if (!types.includes('EDITOR_SPAWN_PREFAB') && !types.includes('application/x-editor-prefab') && !activeDragPrefabId) {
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
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'copy';
    }
    if (placementSession.state === 'idle' || placementSession.prefabId !== prefabId) {
      createPlacementPreview(prefabId);
    }
    updatePlacementPreview(event.clientX, event.clientY);
  });
  viewportElement?.addEventListener('dragleave', (event) => {
    if (!viewportElement) return;
    if (event.relatedTarget instanceof Node && viewportElement.contains(event.relatedTarget)) {
      return;
    }
    cancelPlacementSession('viewport_leave');
  });
  viewportElement?.addEventListener('drop', (event) => {
    const prefabId = event.dataTransfer?.getData('EDITOR_SPAWN_PREFAB')
      || event.dataTransfer?.getData('application/x-editor-prefab')
      || activeDragPrefabId;
    if (!prefabId) {
      return;
    }
    event.preventDefault();
    finishPlacementSession(event.clientX, event.clientY);
  });

  const windowDragEndHandler = (): void => {
    cleanupPlacementSession();
  };
  const windowBlurPlacementHandler = (): void => {
    cleanupPlacementSession();
  };

  window.addEventListener('dragend', windowDragEndHandler, true);
  window.addEventListener('blur', windowBlurPlacementHandler, true);
  cleanupFns.push(() => window.removeEventListener('dragend', windowDragEndHandler, true));
  cleanupFns.push(() => window.removeEventListener('blur', windowBlurPlacementHandler, true));

  let autoSelectNextPlacedPrefab = false;

  gameBus.on('EDITOR_SPAWN_PREFAB', ({ source }) => {
    if (source === 'ui') {
      autoSelectNextPlacedPrefab = true;
    }
  });

  gameBus.on('EDITOR_PREFAB_PLACED', ({ entityId }) => {
    const entity = Engine.getEntityManager()?.getEntity(entityId);
    if (entity) {
      hierarchyPanel.updateRow(entityId, getEntityLabel(entity));
    }

    if (!autoSelectNextPlacedPrefab) {
      return;
    }

    autoSelectNextPlacedPrefab = false;
    Engine.getSelectionSystem()?.selectEntity(entityId);
    if (entity) {
      Engine.getGizmoSystem()?.attachEntity(entity);
    }
  });

  const placementSessionEscapeHandler = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    if (placementSession.state !== 'previewing') return;
    event.preventDefault();
    event.stopPropagation();
    cancelPlacementSession('escape');
  };
  const hardResetInputStackHandler = (): void => {
    autoSelectNextPlacedPrefab = false;
    cleanupPlacementSession();
  };

  window.addEventListener('keydown', placementSessionEscapeHandler, true);
  window.addEventListener('ui:hard-reset-input-stack', hardResetInputStackHandler, true);
  cleanupFns.push(() => window.removeEventListener('keydown', placementSessionEscapeHandler, true));
  cleanupFns.push(() => window.removeEventListener('ui:hard-reset-input-stack', hardResetInputStackHandler, true));

  gameBus.on('ENGINE_RESET', () => {
    autoSelectNextPlacedPrefab = false;
    cleanupPlacementSession();
  });

  options.modeManager?.registerListener({
    onEnterEditor: () => {
      autoSelectNextPlacedPrefab = false;
      cleanupPlacementSession();
    },
    onEnterPlay: () => {
      autoSelectNextPlacedPrefab = false;
      cleanupPlacementSession();
    },
  });
  const systemsPanel = new SystemsPanel();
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
          window.dispatchEvent(new CustomEvent('ui:toggle-editor-play'));
        },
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

  // Create tabbed bottom panel with Systems and Spawn Library tabs
  const tabbedBottomPanel = new TabbedBottomPanel([
    {
      id: 'systems-tab',
      label: 'Systems',
      content: systemsPanel.getElement(),
    },
    {
      id: 'spawn-library-tab',
      label: 'Spawn Library',
      content: gridSpawnLibrary.getElement(),
    },
  ]);

  dockLayout.setPanel('left', 'Hierarchy', hierarchyPanel.getElement());
  dockLayout.setPanel('right', 'Inspector', inspectorPanel.getElement());
  dockLayout.setPanel('bottom', 'Systems', tabbedBottomPanel.getElement());
  dockLayout.setTopbar(topActionBar.getElement());
  topActionBar.mountRight(authAvatarBadge.getElement());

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

  const uiCoordinator = new UICompositionCoordinator({
    registerModeListener: (listener) => {
      options.modeManager?.registerListener(listener);
    },
    shortcuts: {
      undo: () => applyEditorUndo(),
      redo: () => applyEditorRedo(),
    },
    keyboard: {
      isInGame: () => options.engineController.is('in_game'),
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
    mainMenu: {
      onLaunchMode: (modeId, launchOptions) => options.gameLaunchCoordinator.startLaunchMode(modeId, launchOptions),
      onFreeplay: (fromEditor) => options.gameLaunchCoordinator.startLocalFreeplay(fromEditor ?? false),
      onHorde: () => options.gameLaunchCoordinator.startHorde(),
      onDriftBomb: () => options.gameLaunchCoordinator.startDriftBomb(),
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
      builtInMaps: MapModeManager.listAllPublicMapIds(),
      configureEditorFeatures: () => {
        FeatureManager.configure({ debugTools: true });
      },
      stopMusic: () => {
        options.audioManager.stopMusic();
      },
      getHasActiveLevel: () => !!options.worldRuntime.getActiveLevelGroup(),
      buildEditorPreviewLevel: () => options.worldRuntime.buildFlatTestMap('editor_preview', false),
      clearActiveLevel: () => options.worldRuntime.clearActiveLevel(),
      buildBuiltInMap: (mapId) => options.worldRuntime.buildMatchLevel(mapId, mapId),
      setActiveLevelGroup: (group) => {
        options.worldRuntime.setActiveLevelGroup(group);
      },
      loadSavedMap: (name) => {
        options.worldRuntime.clearActiveLevel();

        if (getSavedLevelNames().includes(name)) {
          void runWithLoading(() => {
            if (!loadLevelFromStorage(name)) {
              console.warn(`[RuntimeUiCompositionCoordinator] Failed to load saved level: ${name}`);
            }
          });
          return;
        }

        const targetMapId = MapModeManager.resolveInternalMapId(name);
        void runWithLoading(() => {
          Engine.loadMap(targetMapId);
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
        const builtInMaps = MapModeManager.listAllPublicMapIds();
        const engineMaps = Engine.listMaps().filter((map) => !builtInMaps.includes(map));
        return Array.from(new Set([...builtInMaps, ...engineMaps]));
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
      getHordeTeam: () => options.worldRuntime.getLocalHordeTeam(),
      setHordeTeam: (team) => {
        options.worldRuntime.applyLocalHordeTeam(team);
      },
      spawnDebugWall: () => {
        options.worldRuntime.spawnDebugWall();
      },
      spawnDebugGoldNode: () => {
        options.worldRuntime.spawnDebugGoldGenerator();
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
      log: (message) => {
        console.log(message);
      },
    },
    serverBrowser: {
      httpUrl: options.multiplayerRuntime.getServerHttpUrl(),
      wsUrl: options.multiplayerRuntime.getServerWsUrl(),
      client: options.mpClient,
      getMaps: () => {
        const modeMaps = MapModeManager.listAllPublicMapIds();
        const saved = Engine.listMaps().filter((map) => !modeMaps.includes(map));
        return Array.from(new Set([...modeMaps, ...saved]));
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
    },
    dockLayout: {
      setEditorMode: (active: boolean) => {
        dockLayout.setEditorMode(active);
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
        if (typeof window !== 'undefined') {
          window.removeEventListener('beforeunload', handleBeforeUnload, true);
        }
        themeManager.destroy();
        commandPalette.destroy();
        inspectorPanel.destroy();
        systemsPanel.destroy();
        gridSpawnLibrary.destroy();
        hierarchyPanel.destroy();
        topActionBar.destroy();
        authAvatarBadge.destroy();
        dockLayout.destroy();
      },
    },
  });

  void editorSyncBackListener;
  return uiCoordinator;
}
