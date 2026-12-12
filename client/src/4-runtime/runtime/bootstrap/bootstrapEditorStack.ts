/**
 * Editor Drafting Stack Bootstrap (Hazard C topology)
 *
 * The minimal kernel bootstrap is mode-agnostic; the editor drafting tools
 * (WallDraftingTool, SplineDraftingTool) and their EditorToolCoordinator were
 * ONLY constructed on the never-called full path (EngineBootstrapper.ts:507+),
 * so Engine.getWallDraftingTool() returned null on the live boot route and the
 * P-menu editor had no wall/spline placement tooling.
 *
 * This module runs during the extended runtime bootstrap and constructs +
 * binds the drafting stack at the editor-adjacent boundary. Mode transitions
 * disable the drafting tools on play entry and re-show overlays on exit,
 * mirroring EngineBootstrapper's modeManager wiring (lines 566-619).
 *
 * Registration happens through Engine.bindEngineEditorStack() — a context
 * binding state transition, never a lazy getter (Constraint 2). Teardown is
 * registered symmetrically (Constraint 6).
 */

import * as THREE from 'three';
import { WallDraftingTool } from '@engine/4-runtime/editor/tools/WallDraftingTool';
import { SplineDraftingTool } from '@engine/4-runtime/editor/tools/SplineDraftingTool';
import { EditorToolCoordinator } from '@engine/4-runtime/editor/tools/EditorToolCoordinator';
import { EditorPainterSystem } from '@engine/4-runtime/editor/tools/EditorPainterSystem';
import { TerrainPenTool } from '@engine/4-runtime/editor/tools/TerrainPenTool';
import { TexturePaintTool } from '@engine/4-runtime/editor/tools/TexturePaintTool';
import { TriggerVolumeTool } from '@engine/4-runtime/editor/tools/TriggerVolumeTool';
import { BiomeSystem } from '@engine/4-runtime/editor/tools/BiomeSystem';
import { RoomGroupingSystem } from '@engine/4-runtime/editor/tools/RoomGroupingSystem';
import { PrefabPlacementSystem } from '@engine/4-runtime/editor/tools/PrefabPlacementSystem';
import { SelectionSystem, type SelectionModeManagerFacade } from '@engine/4-runtime/editor/tools/SelectionSystem';
import { GizmoSystem } from '@engine/4-runtime/editor/tools/GizmoSystem';
import { ComponentInspector } from '@engine/4-runtime/editor/ComponentInspector';
import { EditorEventRouter } from '@engine/4-runtime/editor/EditorEventRouter';
import { gameBus } from '@engine/1-kernel/core/public-api';
import type { RoutedInputHandler, UndoRedoSystem } from '@engine/1-kernel/core/public-api';
import { TerrainStrokeCommand, TextureStrokeCommand } from '@engine/4-runtime/editor/commands/EditorEntityTransactions';
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';

export interface GameplayEditorStack {
  editorToolCoordinator: EditorToolCoordinator;
  wallDraftingTool: WallDraftingTool;
  splineDraftingTool: SplineDraftingTool | null;
}

export interface BootstrapEditorStackOptions {
  canvas: HTMLCanvasElement;
  teardown: { register: (callback: () => void) => void };
  /** Live editor history; terrain strokes record TerrainStrokeCommands here. */
  undoRedoSystem?: UndoRedoSystem | null;
  modeManager?: {
    registerListener(listener: {
      onEnterPlay?(): void;
      onExitPlay?(): void;
      onEnterEditor?(): void;
      onExitEditor?(): void;
    }): unknown;
  } | null;
}

/**
 * Yield to the browser frame paint so the viewport canvas renders before
 * the next batch of heavy UI construction. Prevents main-thread freeze
 * during editor launch (Task E.3).
 */
function yieldToFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/**
 * Construct and bind the editor drafting stack. Idempotent: if the engine
 * already exposes a wall drafting tool (full bootstrap ran first), the
 * existing stack is returned.
 *
 * Async with frame-budgeted phases: after each major construction block,
 * yields to `requestAnimationFrame` so the browser can paint the viewport
 * canvas before mounting the next set of heavy panels.
 */
export async function bootstrapEditorDraftingStack(options: BootstrapEditorStackOptions): Promise<GameplayEditorStack | null> {
  const existingWall = Engine.getWallDraftingTool();
  if (existingWall) {
    return {
      editorToolCoordinator: Engine.getEditorToolCoordinator() ?? new EditorToolCoordinator(),
      wallDraftingTool: existingWall,
      splineDraftingTool: Engine.getSplineDraftingTool() ?? null,
    };
  }

  const scene = Engine.getEngineScene() as THREE.Scene | null;
  const entityManager = Engine.getEntityManager();
  const entityRenderer = Engine.getEntityRenderer();
  const sceneGraph = Engine.getSceneGraph();
  const camera = Engine.getEngineCamera();
  const existingPlacement = Engine.getPrefabPlacementSystem();

  if (!scene) {
    console.error('[EditorDraftingStack] Not bound: engine scene unavailable');
    return null;
  }

  // ─ PHASE 1: Core coordinator + biome/room grouping ─
  const editorToolCoordinator = new EditorToolCoordinator();
  const biomeSystem = new BiomeSystem();
  const roomGroupingSystem = sceneGraph ? new RoomGroupingSystem(sceneGraph) : null;

  await yieldToFrame();

  // ─ PHASE 2: Selection + Gizmo ─
  const modeManagerAdapter = options.modeManager as SelectionModeManagerFacade | null;
  let selectionSystem = Engine.getSelectionSystem();
  let gizmoSystem = Engine.getGizmoSystem();
  if (!selectionSystem && entityManager && camera) {
    selectionSystem = new SelectionSystem(scene, entityManager, modeManagerAdapter, camera, {
      enableLogging: false,
      raycastDistance: 10000,
    });
    selectionSystem.setToolCoordinator(editorToolCoordinator);
    if (sceneGraph) selectionSystem.setSceneGraph(sceneGraph);
    console.log('[EditorDraftingStack] Constructed missing SelectionSystem (minimal boot path)');
  }
  if (!gizmoSystem && entityManager && camera && selectionSystem && Engine.getStateManagerInstance()) {
    gizmoSystem = new GizmoSystem(scene, Engine.getStateManagerInstance()!, modeManagerAdapter as any, camera, {
      enableLogging: false,
      gizmoSize: 1,
      axisLength: 2,
    });
    gizmoSystem.setEntityManager(entityManager);
    gizmoSystem.setEntityRenderer(entityRenderer);
    gizmoSystem.setToolCoordinator(editorToolCoordinator);
    if (sceneGraph) gizmoSystem.setSceneGraph(sceneGraph);
    const activeSelectionSystem = selectionSystem;
    selectionSystem.bindGizmoTransformChangeSource(gizmoSystem);
    const selectUnsub = activeSelectionSystem.onSelect(() => {
      gizmoSystem?.setSelectedEntityIds(activeSelectionSystem.getSelectedIds());
    });
    const deselectUnsub = activeSelectionSystem.onDeselect(() => {
      gizmoSystem?.setSelectedEntityIds(activeSelectionSystem.getSelectedIds());
    });
    options.teardown.register(selectUnsub);
    options.teardown.register(deselectUnsub);
    console.log('[EditorDraftingStack] Constructed missing GizmoSystem (minimal boot path)');
  }

  await yieldToFrame();

  // ─ PHASE 3: Component Inspector ─
  let componentInspector = Engine.getComponentInspector();
  const ownsComponentInspector = componentInspector === null;
  if (!componentInspector && entityManager && selectionSystem) {
    componentInspector = new ComponentInspector({
      selectionSystem,
      entityManager,
      enableLogging: false,
    });
    Engine.bindExternalSystemContext('componentInspector', componentInspector);
    console.log('[EditorDraftingStack] Constructed missing ComponentInspector (minimal boot path)');
  }

  await yieldToFrame();

  // ─ PHASE 4: Prefab Placement + Drafting/Painting tools ─
  const prefabPlacementSystem = existingPlacement ?? (() => {
    if (!entityManager || !entityRenderer || !camera || !selectionSystem) {
      return null;
    }
    const placement = new PrefabPlacementSystem({
      selectionSystem,
      toolCoordinator: editorToolCoordinator,
      entityManager,
      entityRenderer,
      camera,
      scene,
      enableLogging: false,
    });
    return placement;
  })();

  // Late-bind the real SelectionSystem. The runtime bootstrap constructs the
  // PrefabPlacementSystem before the SelectionSystem exists (Engine.getSelectionSystem()
  // is still null there), so it holds a null selection; a drop then threw in
  // getEditorCommandServices AFTER creating the entity, the caller saw a failure
  // and spawned a SECOND copy — the "drag-in appears twice stacked" bug.
  prefabPlacementSystem?.setSelectionSystem(selectionSystem);

  const wallDraftingTool = new WallDraftingTool(scene, options.canvas, editorToolCoordinator, {
    gridSize: 1.0,
    vertexRadius: 0.08,
    lineColor: 0x00ff88,
    vertexColor: 0x00ff88,
    wallHeight: 3,
    wallThickness: 0.5,
    entityManager: entityManager ?? undefined,
    entityRenderer: entityRenderer ?? undefined,
    placementFinalizer: (prefabPlacementSystem ?? existingPlacement) as unknown as any,
    sceneGraph: sceneGraph ?? undefined,
    roomGroupingSystem: roomGroupingSystem ?? undefined,
    biomeSystem,
  });

  const splineDraftingTool = new SplineDraftingTool(scene, options.canvas, editorToolCoordinator, {
    gridSize: 1.0,
    pointRadius: 0.08,
    lineColor: 0x00aaff,
    pointColor: 0x00aaff,
    defaultSplineType: 'road',
    defaultWidth: 2.0,
    defaultHeight: 0.2,
    entityManager: entityManager ?? undefined,
    entityRenderer: entityRenderer ?? undefined,
    placementFinalizer: (prefabPlacementSystem ?? existingPlacement) as unknown as any,
  });

  const editorPainterSystem = prefabPlacementSystem
    ? new EditorPainterSystem({
      toolCoordinator: editorToolCoordinator,
      placementSystem: prefabPlacementSystem,
      scene,
      enableLogging: false,
    })
    : null;

  // Holder so the stroke callback (fired long after construction) can reach
  // the tool instance without a self-referential initializer.
  const terrainPenRef: { current: TerrainPenTool | null } = { current: null };
  const terrainPenTool = camera
    ? new TerrainPenTool({
      scene,
      camera,
      brushRadius: 4,
      brushStrength: 0.08,
      enabled: true,
      canPaint: () => editorToolCoordinator.getActiveTool() === 'TERRAIN',
      onStrokeCompleted: ({ mesh, beforeY, afterY }) => {
        const history = options.undoRedoSystem;
        if (!history) return;
        history.pushCompletedAction(new TerrainStrokeCommand(
          beforeY,
          afterY,
          (heights) => terrainPenRef.current?.applyHeightData(mesh, heights),
        ));
      },
    })
    : null;
  terrainPenRef.current = terrainPenTool;
  const texturePaintTool = camera
    ? new TexturePaintTool(scene, camera, () => editorToolCoordinator.getActiveTool() === 'TEXTURE')
    : null;
  texturePaintTool?.setOnStrokeCompleted(({ mesh, before, after }) => {
    const history = options.undoRedoSystem;
    if (!history) return;
    history.pushCompletedAction(new TextureStrokeCommand(
      before,
      after,
      (snapshot) => texturePaintTool.applyTextureSnapshot(mesh, snapshot),
    ));
  });

  const triggerVolumeTool = entityManager && entityRenderer && prefabPlacementSystem
    ? new TriggerVolumeTool({
      scene,
      toolCoordinator: editorToolCoordinator,
      placementSystem: prefabPlacementSystem!,
      entityManager,
      entityRenderer,
      camera,
      enableLogging: false,
    })
    : null;

  await yieldToFrame();

  // ─ PHASE 5: Editor Event Router + shortcuts + binding ─
  if (Engine.getEngineController()?.getRuntimeMode?.() === 'editor') {
    selectionSystem?.enable();
    gizmoSystem?.enable();
  }

  const editorEventRouter = new EditorEventRouter({
    canvas: options.canvas,
    onTrace: (msg) => console.log(msg),
  });

  const registerTool = (id: string, handler: RoutedInputHandler | null | undefined, priority: number): void => {
    if (handler) {
      editorEventRouter.registerToolHandler(id, handler, priority);
    }
  };
  registerTool('selection', selectionSystem ?? undefined, 10);
  registerTool('gizmo', gizmoSystem ?? undefined, 20);
  registerTool('prefabPlacement', prefabPlacementSystem ?? undefined, 50);
  registerTool('wallDrafting', wallDraftingTool ?? undefined, 60);
  registerTool('splineDrafting', splineDraftingTool ?? undefined, 60);
  registerTool('editorPainter', editorPainterSystem ?? undefined, 70);
  registerTool('terrainPen', terrainPenTool ?? undefined, 80);
  registerTool('texturePaint', texturePaintTool ?? undefined, 80);
  registerTool('triggerVolume', triggerVolumeTool ?? undefined, 90);

  editorEventRouter.registerShortcut({
    id: 'delete_selected',
    key: 'Delete',
    description: 'Delete selected entities',
    global: true,
    handler: () => {
      const sel = selectionSystem?.getSelectedIds?.() ?? (selectionSystem?.getSelectedEntity() ? [selectionSystem.getSelectedEntity()!.id] : []);
      if (sel.length === 0) return false;
      for (const id of sel) gameBus.emit('EDITOR_DELETE_ENTITY_REQUESTED', { entityId: id, timestamp: Engine.time.now() });
      return true;
    },
  });
  editorEventRouter.registerShortcut({
    id: 'duplicate_selected',
    key: 'D',
    ctrlKey: true,
    description: 'Duplicate selected entities',
    global: true,
    handler: () => {
      const selectedIds = selectionSystem?.getSelectedIds?.() ?? (selectionSystem?.getSelectedEntity() ? [selectionSystem.getSelectedEntity()!.id] : []);
      const duplicatable = selectedIds.filter((id) => {
        const entity = Engine.getEntityManager()?.getEntity(id);
        return !!entity && !entity.getComponent('locked')?.data?.immovable;
      });
      if (duplicatable.length === 0) return false;
      for (const entityId of duplicatable) {
        gameBus.emit('EDITOR_DUPLICATE_ENTITY_REQUESTED', { entityId, timestamp: Engine.time.now() } as any);
      }
      return true;
    },
  });

  Engine.bindEngineEditorStack({
    editorToolCoordinator,
    wallDraftingTool,
    splineDraftingTool,
    editorEventRouter,
    editorPainterSystem,
    terrainPenTool,
    texturePaintTool,
    triggerVolumeTool,
    biomeSystem,
    roomGroupingSystem,
    prefabPlacementSystem: prefabPlacementSystem ?? null,
    selectionSystem,
    gizmoSystem,
  });

  // Constraint 6 — deterministic teardown.
  options.teardown.register(() => {
    editorEventRouter.destroy();
    wallDraftingTool.disable();
    splineDraftingTool.disable();
    editorPainterSystem?.disable();
    editorPainterSystem?.destroy();
    terrainPenTool?.setEnabled(false);
    texturePaintTool?.dispose();
    triggerVolumeTool?.destroy();
    if (ownsComponentInspector) componentInspector?.destroy();
  });

  // Mode transitions.
  if (options.modeManager) {
    const unsubscribe = options.modeManager.registerListener({
      onEnterPlay: () => {
        wallDraftingTool.disable();
        splineDraftingTool.disable();
        editorPainterSystem?.disable();
        terrainPenTool?.setEnabled(false);
        triggerVolumeTool?.disable();
        selectionSystem?.disable();
        gizmoSystem?.disable();
        editorEventRouter?.disable();
      },
      onExitPlay: () => {
        wallDraftingTool.setOverlayVisible(true);
        splineDraftingTool.setOverlayVisible(true);
        terrainPenTool?.setEnabled(true);
        selectionSystem?.enable();
        gizmoSystem?.enable();
        editorEventRouter?.enable();
      },
    }) as (() => void) | void;
    if (typeof unsubscribe === 'function') {
      options.teardown.register(unsubscribe as () => void);
    }
  }

  console.log('[EditorDraftingStack] Bound EditorToolCoordinator + WallDraftingTool + SplineDraftingTool + EditorPainterSystem + TerrainPenTool + WhiteboxTool + Biome/RoomGrouping at runtime bootstrap phase');

  return { editorToolCoordinator, wallDraftingTool, splineDraftingTool };
}
