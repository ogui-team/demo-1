import type * as THREE from 'three';
import { EditorController, PlayController, getSystem } from '../BootstrapKit';
import { enableEditorRuntimeLifecycle, disableEditorRuntimeLifecycle, enablePlayRuntimeLifecycle, disablePlayRuntimeLifecycle } from '../../../0-foundation/foundation/EngineLifecycleManager';
import { getInventoryGridManager } from '../../../0-foundation/foundation/EngineRuntimeApi';
import { SelectionSystem } from '../../editor/tools/SelectionSystem';
import { EditorToolCoordinator } from '../../editor/tools/EditorToolCoordinator';
import { ComponentInspector } from '../../editor/ComponentInspector';
import { GizmoSystem } from '../../editor/tools/GizmoSystem';
import { PrefabPlacementSystem } from '../../editor/tools/PrefabPlacementSystem';
import { EditorPainterSystem } from '../../editor/tools/EditorPainterSystem';
import { TriggerVolumeTool } from '../../editor/tools/TriggerVolumeTool';
import { TerrainPenTool } from '../../editor/tools/TerrainPenTool';
import { WallDraftingTool } from '../../editor/tools/WallDraftingTool';
import { SplineDraftingTool } from '../../editor/tools/SplineDraftingTool';
import { InputRouter, InputManager, type SystemCapabilities } from '@engine/1-kernel/core/public-api';
import { TeardownRegistry } from '../../../1-kernel/core/TeardownRegistry';

interface ModeManager {
  registerListener(listener: { onEnterPlay(): void; onExitPlay(): void; onEnterEditor(): void; onExitEditor(): void }): void;
}

export interface EditorToolsBootstrapContext {
  readonly engine: {
    getEngineScene: () => THREE.Scene | null;
    getEntityManager: () => unknown | null;
    getEngineCamera: () => THREE.Camera | null;
    getSceneGraph: () => unknown | null;
    getEngineRenderer: () => { domElement: HTMLCanvasElement | null } | null;
    getToolbarSystem: () => unknown | null | undefined;
    getBiomeSystem: () => unknown | null | undefined;
    getWallDraftingTool: () => WallDraftingTool | null | undefined;
    getSelectionSystem: () => SelectionSystem | null;
    getEditorToolCoordinator: () => EditorToolCoordinator | null;
    getComponentInspector: () => ComponentInspector | null;
    getPrefabPlacementSystem: () => PrefabPlacementSystem | null;
    getEditorPainterSystem: () => EditorPainterSystem | null;
    getTriggerVolumeTool: () => TriggerVolumeTool | null;
    getGizmoSystem: () => GizmoSystem | null;
    getPlayController: () => PlayController | null;
    getInputRouter: () => InputRouter | null;
    getInputManager: () => InputManager | null;
    getEngineMode: () => 'editor' | 'play' | undefined;
    getNetworkManager: () => unknown | null;
    bindExternalSystemContext: (id: string, system: unknown, capabilities?: Partial<SystemCapabilities>) => void;
    registerRuntimeSystem: (id: string, system: unknown, phase?: string) => void;
  };
  readonly modeManager: ModeManager | null;
  readonly stateManager: unknown;
  readonly engineController: unknown;
  readonly teardownRegistry: TeardownRegistry;
  readonly getSystem: (key: string) => unknown;
}

export interface EditorToolsResult {
  readonly selectionSystem: SelectionSystem | null;
  readonly editorToolCoordinator: EditorToolCoordinator | null;
  readonly componentInspector: ComponentInspector | null;
  readonly gizmoSystem: GizmoSystem | null;
  readonly prefabPlacementSystem: PrefabPlacementSystem | null;
  readonly editorPainterSystem: EditorPainterSystem | null;
  readonly triggerVolumeTool: TriggerVolumeTool | null;
  readonly terrainPenTool: TerrainPenTool | null;
  readonly editorController: EditorController | null;
  readonly playController: PlayController | null;
  readonly wallDraftingTool: WallDraftingTool | null;
  readonly splineDraftingTool: SplineDraftingTool | null;
  readonly inputRouter: InputRouter | null;
  readonly inputManager: InputManager | null;
  readonly sceneSerializationSystem: unknown | null;
  readonly deferredBindings: Array<{ id: string; system: unknown; capabilities?: Partial<SystemCapabilities> | undefined }>;
}

export function bootstrapEditorTools(ctx: EditorToolsBootstrapContext): EditorToolsResult {
  const { engine, modeManager, stateManager, engineController, teardownRegistry, getSystem } = ctx;
  const deferredBindings: Array<{ id: string; system: unknown; capabilities?: Partial<SystemCapabilities> | undefined }> = [];

  const registerRuntimeSystemWithDeferredBinding = (id: string, system: unknown, capabilities?: Partial<SystemCapabilities>): void => {
    engine.registerRuntimeSystem(id, system);
    deferredBindings.push({ id, system, capabilities });
  };

  const existingToolbarSystem = engine.getToolbarSystem();
  if (existingToolbarSystem) {
    registerRuntimeSystemWithDeferredBinding('toolbarSystem', existingToolbarSystem);
  }
  const existingBiomeSystem = engine.getBiomeSystem();
  if (existingBiomeSystem) {
    registerRuntimeSystemWithDeferredBinding('biomeSystem', existingBiomeSystem);
  }
  const existingWallDraftingToolRef = engine.getWallDraftingTool();
  if (existingWallDraftingToolRef) {
    registerRuntimeSystemWithDeferredBinding('wallDraftingTool', existingWallDraftingToolRef);
  }

  const existingSelectionSystem = engine.getSelectionSystem();
  const existingEditorToolCoordinator = engine.getEditorToolCoordinator();
  const existingComponentInspector = engine.getComponentInspector();
  const existingPrefabPlacementSystem = engine.getPrefabPlacementSystem();
  const existingEditorPainterSystem = engine.getEditorPainterSystem();
  const existingTriggerVolumeTool = engine.getTriggerVolumeTool();
  const existingGizmoSystem = engine.getGizmoSystem();

  const selectionSystem = existingSelectionSystem ?? new SelectionSystem(
    engine.getEngineScene()!,
    engine.getEntityManager()!,
    modeManager,
    engine.getEngineCamera()!,
    { enableLogging: false },
  );
  if (!existingSelectionSystem) {
    selectionSystem.enable();
    registerRuntimeSystemWithDeferredBinding('selectionSystem', selectionSystem);
  }

  const editorToolCoordinator = existingEditorToolCoordinator ?? new EditorToolCoordinator();
  if (!existingEditorToolCoordinator) {
    registerRuntimeSystemWithDeferredBinding('editorToolCoordinator', editorToolCoordinator);
  }

  const componentInspector = existingComponentInspector ?? new ComponentInspector({
    selectionSystem,
    entityManager: engine.getEntityManager()!,
    enableLogging: false,
  });
  if (!existingComponentInspector) {
    registerRuntimeSystemWithDeferredBinding('componentInspector', componentInspector);
  }

  if (selectionSystem && editorToolCoordinator) {
    selectionSystem.setToolCoordinator(editorToolCoordinator);
  }

  const gizmoSystem = existingGizmoSystem ?? new GizmoSystem(
    engine.getEngineScene()!,
    stateManager,
    modeManager,
    engine.getEngineCamera()!,
    { enableLogging: false, gizmoSize: 1, axisLength: 2 },
  );
  if (!existingGizmoSystem) {
    registerRuntimeSystemWithDeferredBinding('gizmoSystem', gizmoSystem);
  }
  if (gizmoSystem && editorToolCoordinator) {
    gizmoSystem.setToolCoordinator(editorToolCoordinator);
  }

  const sceneGraph = engine.getSceneGraph();
  if (sceneGraph && selectionSystem) {
    selectionSystem.setSceneGraph(sceneGraph);
  }
  if (selectionSystem && gizmoSystem) {
    const syncGizmoSelection = (): void => {
      gizmoSystem.setSelectedEntityIds(selectionSystem.getSelectedIds());
    };
    syncGizmoSelection();
    teardownRegistry.register(selectionSystem.onSelect(syncGizmoSelection));
    teardownRegistry.register(selectionSystem.onDeselect(syncGizmoSelection));
  }

  const prefabPlacementSystem = existingPrefabPlacementSystem ?? new PrefabPlacementSystem({
    selectionSystem,
    toolCoordinator: editorToolCoordinator,
    entityManager: engine.getEntityManager()!,
    entityRenderer: engine.getEntityManager()!, // TODO: verify this should be entityRenderer
    camera: engine.getEngineCamera()!,
    scene: engine.getEngineScene()!,
    enableLogging: false,
  });
  if (!existingPrefabPlacementSystem) {
    registerRuntimeSystemWithDeferredBinding('prefabPlacementSystem', prefabPlacementSystem);
  }

  const editorPainterSystem = existingEditorPainterSystem ?? new EditorPainterSystem({
    toolCoordinator: editorToolCoordinator,
    placementSystem: prefabPlacementSystem,
    scene: engine.getEngineScene()!,
    enableLogging: false,
  });
  if (!existingEditorPainterSystem) {
    registerRuntimeSystemWithDeferredBinding('editorPainterSystem', editorPainterSystem);
  }

  const triggerVolumeTool = existingTriggerVolumeTool ?? new TriggerVolumeTool({
    scene: engine.getEngineScene()!,
    toolCoordinator: editorToolCoordinator,
    placementSystem: prefabPlacementSystem,
    entityManager: engine.getEntityManager()!,
    entityRenderer: engine.getEntityManager()!, // TODO: verify this should be entityRenderer
    enableLogging: false,
  });
  if (!existingTriggerVolumeTool) {
    registerRuntimeSystemWithDeferredBinding('triggerVolumeTool', triggerVolumeTool);
  }

  const existingTerrainPenTool = getSystem('terrainPenTool') as TerrainPenTool | null ?? null;
  const terrainPenTool = existingTerrainPenTool ?? new TerrainPenTool({
    scene: engine.getEngineScene()!,
    camera: engine.getEngineCamera()!,
    brushRadius: 4,
    brushStrength: 0.08,
    enabled: true,
    canPaint: () => editorToolCoordinator?.getActiveTool() === 'TERRAIN',
  });
  if (!existingTerrainPenTool) {
    registerRuntimeSystemWithDeferredBinding('terrainPenTool', terrainPenTool);
  }

  const existingEditorController = getSystem('editorController') as EditorController | null ?? null;
  const existingPlayController = engine.getPlayController();
  const existingInputRouter = engine.getInputRouter();
  const existingInputManager = engine.getInputManager();
  const existingWallDraftingTool = engine.getWallDraftingTool();
  const existingSplineDraftingTool = getSystem('splineDraftingTool') as SplineDraftingTool | null ?? null;
  let inputRouter: InputRouter | null = existingInputRouter;
  let inputManager: InputManager | null = existingInputManager;

  const editorController = existingEditorController ?? new EditorController({
    moveSpeed: 8,
    forceSessionReset: (reason) => {
      (engineController as { setRuntimeMode?: (mode: string, reason: string) => void })?.setRuntimeMode?.('editor', `editor-controller:${reason}`);
    },
  });
  if (!existingEditorController) {
    registerRuntimeSystemWithDeferredBinding('editorController', editorController);
  }

  const playController = existingPlayController ?? new PlayController({ moveSpeed: 6 });
  if (!existingPlayController) {
    playController.setScene(engine.getEngineScene()!);
    registerRuntimeSystemWithDeferredBinding('playController', playController);
  }

  if (modeManager) {
    modeManager.registerListener({
      onEnterEditor: () => {
        enableEditorRuntimeLifecycle({
          editorController,
          playController,
          selectionSystem,
          editorToolCoordinator,
          editorPainterSystem,
          triggerVolumeTool,
          terrainPenTool,
        });
      },
      onExitEditor: () => {
        disableEditorRuntimeLifecycle({
          editorController,
          playController,
          selectionSystem,
          editorToolCoordinator,
          editorPainterSystem,
          triggerVolumeTool,
          terrainPenTool,
        }, 'exit_editor');
      },
      onEnterPlay: () => {
        enablePlayRuntimeLifecycle({
          playController,
          editorController,
          selectionSystem,
          physGunSystem: null,
          pickupSystem: null,
          inventoryGridManager: getInventoryGridManager(),
          inventoryGridUI: null,
          toolbarSystem: existingToolbarSystem ?? null,
          preferredRuntimePlayerId: null,
          networkManager: engine.getNetworkManager(),
        }, true);
      },
      onExitPlay: () => {
        disablePlayRuntimeLifecycle({
          playController,
          editorController,
          selectionSystem,
          physGunSystem: null,
          pickupSystem: null,
          inventoryGridManager: null,
          inventoryGridUI: null,
          toolbarSystem: existingToolbarSystem ?? null,
          preferredRuntimePlayerId: null,
          networkManager: engine.getNetworkManager(),
        });
        existingWallDraftingTool?.setOverlayVisible(true);
        existingSplineDraftingTool?.setOverlayVisible(true);
      },
    });
    if (engine.getEngineMode() === 'editor') {
      enableEditorRuntimeLifecycle({
        editorController,
        playController,
        selectionSystem,
        editorToolCoordinator,
        editorPainterSystem,
        triggerVolumeTool,
        terrainPenTool,
      });
      gizmoSystem?.enable();
    } else if (engine.getEngineMode() === 'play') {
      enablePlayRuntimeLifecycle({
        playController,
        editorController,
        selectionSystem,
        physGunSystem: null,
        pickupSystem: null,
        inventoryGridManager: getInventoryGridManager(),
        inventoryGridUI: null,
        toolbarSystem: existingToolbarSystem ?? null,
        preferredRuntimePlayerId: null,
        networkManager: engine.getNetworkManager(),
      }, true);
    }
  }

  const rendererCanvas = engine.getEngineRenderer()?.domElement as HTMLCanvasElement | null;
  const engineCanvas = rendererCanvas ?? (typeof document !== 'undefined' ? document.querySelector('canvas[data-engine-canvas="true"]') as HTMLCanvasElement | null : null) ?? (typeof document !== 'undefined' ? document.querySelector('canvas') as HTMLCanvasElement | null : null);

  let wallDraftingTool: WallDraftingTool | null = null;
  let splineDraftingTool: SplineDraftingTool | null = null;

  if (engineCanvas) {
    wallDraftingTool = existingWallDraftingTool ?? new WallDraftingTool(
      engine.getEngineScene()!,
      engineCanvas,
      editorToolCoordinator,
      {
        gridSize: 1.0,
        vertexRadius: 0.08,
        lineColor: 0x00ff88,
        vertexColor: 0x00ff88,
        wallHeight: 3,
        wallThickness: 0.5,
        entityManager: engine.getEntityManager()!,
        entityRenderer: engine.getEntityManager()!, // TODO: verify this should be entityRenderer
        placementFinalizer: prefabPlacementSystem,
        sceneGraph: sceneGraph ?? undefined,
      },
    );
    splineDraftingTool = existingSplineDraftingTool ?? new SplineDraftingTool(
      engine.getEngineScene()!,
      engineCanvas,
      editorToolCoordinator,
      {
        gridSize: 1.0,
        pointRadius: 0.08,
        lineColor: 0x00aaff,
        pointColor: 0x00aaff,
        defaultSplineType: 'road',
        defaultWidth: 2.0,
        defaultHeight: 0.2,
        entityManager: engine.getEntityManager()!,
        entityRenderer: engine.getEntityManager()!, // TODO: verify this should be entityRenderer
        placementFinalizer: prefabPlacementSystem,
      },
    );
    if (!existingWallDraftingTool && wallDraftingTool) {
      registerRuntimeSystemWithDeferredBinding('wallDraftingTool', wallDraftingTool);
    }
    if (wallDraftingTool) {
      wallDraftingTool.setBiomeSystem?.(engine.getBiomeSystem?.());
      wallDraftingTool.setRoomGroupingSystem?.((engine as unknown as { getRoomGroupingSystem?: () => unknown }).getRoomGroupingSystem?.());
    }
    if (!existingSplineDraftingTool && splineDraftingTool) {
      registerRuntimeSystemWithDeferredBinding('splineDraftingTool', splineDraftingTool);
    }

    inputRouter = existingInputRouter ?? new InputRouter({
      canvas: engineCanvas,
      editorTool: {
        handleKeyDown: (event) => splineDraftingTool?.handleKeyDown?.(event) || wallDraftingTool?.handleKeyDown?.(event) || prefabPlacementSystem.handleKeyDown?.(event),
        handleKeyUp: (event) => splineDraftingTool?.handleKeyUp?.(event) || wallDraftingTool?.handleKeyUp?.(event) || prefabPlacementSystem.handleKeyUp?.(event),
        handlePointerDown: (event) => splineDraftingTool?.handlePointerDown?.(event) || wallDraftingTool?.handlePointerDown?.(event) || triggerVolumeTool?.handlePointerDown?.(event) || editorPainterSystem.handlePointerDown?.(event) || terrainPenTool?.handlePointerDown?.(event),
        handlePointerMove: (event) => splineDraftingTool?.handlePointerMove?.(event) || wallDraftingTool?.handlePointerMove?.(event) || triggerVolumeTool?.handlePointerMove?.(event) || editorPainterSystem.handlePointerMove?.(event) || terrainPenTool?.handlePointerMove?.(event),
        handlePointerUp: (event) => splineDraftingTool?.handlePointerUp?.(event) || wallDraftingTool?.handlePointerUp?.(event) || triggerVolumeTool?.handlePointerUp?.(event) || editorPainterSystem.handlePointerUp?.(event) || terrainPenTool?.handlePointerUp?.(event),
        handleDoubleClick: (event) => splineDraftingTool?.handleDoubleClick?.(event) || wallDraftingTool?.handleDoubleClick?.(event) || triggerVolumeTool?.handleDoubleClick?.(event) || editorPainterSystem.handleDoubleClick?.(event),
        handleWheel: (event) => splineDraftingTool?.handleWheel?.(event) || wallDraftingTool?.handleWheel?.(event) || triggerVolumeTool?.handleWheel?.(event) || editorPainterSystem.handleWheel?.(event),
      },
      editorSelection: selectionSystem ?? undefined,
      editorGizmo: gizmoSystem ?? undefined,
      editorController,
      playController,
      enableDebugOverlay: false,
    });
    if (!existingInputRouter) {
      registerRuntimeSystemWithDeferredBinding('inputRouter', inputRouter);
    }

    inputManager = existingInputManager ?? new InputManager(inputRouter);
    if (!existingInputManager) {
      registerRuntimeSystemWithDeferredBinding('inputManager', inputManager);
      inputManager.enable();
      teardownRegistry.register(() => {
        inputManager.disable();
        inputManager.destroy();
      });
    }
  } else {
    console.warn('[bootstrapClientRuntime] No engine canvas found for wall/spline drafting tools.');
  }

  for (const binding of deferredBindings) {
    engine.bindExternalSystemContext(binding.id, binding.system, binding.capabilities);
  }

  return {
    selectionSystem,
    editorToolCoordinator,
    componentInspector,
    gizmoSystem,
    prefabPlacementSystem,
    editorPainterSystem,
    triggerVolumeTool,
    terrainPenTool,
    editorController,
    playController,
    wallDraftingTool,
    splineDraftingTool,
    inputRouter,
    inputManager,
    sceneSerializationSystem: null,
    deferredBindings,
  };
}
