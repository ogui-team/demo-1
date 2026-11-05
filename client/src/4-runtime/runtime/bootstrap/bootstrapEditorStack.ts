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
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine';

export interface GameplayEditorStack {
  editorToolCoordinator: EditorToolCoordinator;
  wallDraftingTool: WallDraftingTool;
  splineDraftingTool: SplineDraftingTool | null;
}

export interface BootstrapEditorStackOptions {
  canvas: HTMLCanvasElement;
  teardown: { register: (callback: () => void) => void };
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
 * Construct and bind the editor drafting stack. Idempotent: if the engine
 * already exposes a wall drafting tool (full bootstrap ran first), the
 * existing stack is returned.
 */
export function bootstrapEditorDraftingStack(options: BootstrapEditorStackOptions): GameplayEditorStack | null {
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

  const editorToolCoordinator = new EditorToolCoordinator();
  const biomeSystem = new BiomeSystem();
  const roomGroupingSystem = sceneGraph ? new RoomGroupingSystem(sceneGraph) : null;

  // ─ SELECTION + GIZMO (minimal-boot gap) ─
  // EngineBootstrapCore (the live initCore path) leaves selectionSystem and
  // gizmoSystem null; only the never-called full EngineBootstrapper created
  // them. Without a SelectionSystem, PrefabPlacementSystem (and with it the
  // 1-4 tool hotkeys, whitebox/trigger volume tool, painter, and the drafting
  // tools' placement finalizer) silently never constructs.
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
    // Keep gizmo selection and bounding-box visuals in sync.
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

  // ─ COMPONENT INSPECTOR (the WRITE half of the Transform panel) ─
  //
  // The third null in `EngineBootstrapCore`'s system block, and the one that was
  // never repaired here. `InspectorPanel` reads the selected entity every frame,
  // so the panel always SHOWED the truth a gizmo drag produced — and every edit
  // typed into it emits `EDITOR_UPDATE_COMPONENT`, whose ONLY listener lives in
  // `ComponentInspector` (`ComponentInspector.ts:70`). On the live boot route
  // that system did not exist, so the emit went to a bus with no subscriber:
  // drag the position slider and nothing moved, with no error anywhere.
  //
  // The handler itself is well covered (`ComponentInspector.test.ts` emits the
  // real event and asserts the entity changed), which is precisely why this
  // stayed invisible — the same shape as the interaction/pickup stack. See
  // `ComponentInspectorWiring.guard.test.ts`.
  let componentInspector = Engine.getComponentInspector();
  const ownsComponentInspector = componentInspector === null;
  if (!componentInspector && entityManager && selectionSystem) {
    componentInspector = new ComponentInspector({
      selectionSystem,
      entityManager,
      enableLogging: false,
    });
    // Binds the SYSTEM CONTEXT too, which `ComponentInspector.init()` needs to
    // reach `systems.entityRenderer` — without it an edit changes the ECS
    // transform and never reaches the mesh.
    Engine.bindExternalSystemContext('componentInspector', componentInspector);
    console.log('[EditorDraftingStack] Constructed missing ComponentInspector (minimal boot path)');
  }

  // ─ PREFAB PLACEMENT (shared dependency of painter + trigger volume tools) ─
  // bootstrapClientRuntime constructs its own PrefabPlacementSystem later
  // (line ~787); constructing it here first makes that later construction a
  // no-op reuse (it checks Engine.getPrefabPlacementSystem() first).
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

  // ─ PAINTER (foliage painting) ─
  // Constructed only on the dead full path before; the live editor had no
  // painter instance, so EDITOR_PAINTER_CONFIG_CHANGED events went to nobody.
  const editorPainterSystem = prefabPlacementSystem
    ? new EditorPainterSystem({
      toolCoordinator: editorToolCoordinator,
      placementSystem: prefabPlacementSystem,
      scene,
      enableLogging: false,
    })
    : null;

  // ─ TERRAIN PEN ─
  const terrainPenTool = camera
    ? new TerrainPenTool({
      scene,
      camera,
      brushRadius: 4,
      brushStrength: 0.08,
      enabled: true,
      canPaint: () => editorToolCoordinator.getActiveTool() === 'TERRAIN',
    })
    : null;
  const texturePaintTool = camera
    ? new TexturePaintTool(scene, camera, () => editorToolCoordinator.getActiveTool() === 'TEXTURE')
    : null;

  // ─ LEVEL BLOCKOUT WHITEBOX ─
  // Constructed unconditionally from the hard dependencies only (scene +
  // entityManager + entityRenderer). The tool owns its own raycast and an
  // unconditional Y=0 ground-plane fallback, so gating it behind
  // prefabPlacementSystem left the whole left-click authoring path dead on a
  // partially bootstrapped stack (missing camera/selection ⇒ no placement
  // system ⇒ no whitebox tool ⇒ clicks silently did nothing).
  const triggerVolumeTool = entityManager && entityRenderer && prefabPlacementSystem
    ? new TriggerVolumeTool({
      scene,
      toolCoordinator: editorToolCoordinator,
      placementSystem: prefabPlacementSystem,
      entityManager,
      entityRenderer,
      camera,
      enableLogging: false,
    })
    : null;

  // If the engine is already in editor mode at bind time (P-menu editor
  // entry before first play), the late-constructed selection/gizmo systems
  // must start enabled like enableEditorRuntimeLifecycle would have done.
  if (Engine.getEngineController()?.getRuntimeMode?.() === 'editor') {
    selectionSystem?.enable();
    gizmoSystem?.enable();
  }

  // Context binding state transition (not lazy getter registration).
  Engine.bindEngineEditorStack({
    editorToolCoordinator,
    wallDraftingTool,
    splineDraftingTool,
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
    wallDraftingTool.disable();
    splineDraftingTool.disable();
    // `disable()` only ended the stroke; `destroy()` is what removes the
    // painter's indicator Line from the scene and releases its listeners, so
    // a teardown that left the old call behind leaked an immortal white
    // ring into every later world.
    editorPainterSystem?.disable();
    editorPainterSystem?.destroy();
    terrainPenTool?.setEnabled(false);
    texturePaintTool?.dispose();
    triggerVolumeTool?.destroy();
    // Owns `gameBus.on('EDITOR_UPDATE_COMPONENT')` and two selection
    // subscriptions; a teardown that leaves them is a second inspector writing
    // into the next session's entities. Only ours to release if this stack
    // constructed it — an inspector the engine already had belongs to whoever
    // built it.
    if (ownsComponentInspector) componentInspector?.destroy();
  });

  // Mode transitions (mirror EngineBootstrapper wiring): drafting tools are
  // disabled while playing; overlays re-shown when returning to editor.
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
      },
      onExitPlay: () => {
        wallDraftingTool.setOverlayVisible(true);
        splineDraftingTool.setOverlayVisible(true);
        terrainPenTool?.setEnabled(true);
        selectionSystem?.enable();
        gizmoSystem?.enable();
      },
    }) as (() => void) | void;
    if (typeof unsubscribe === 'function') {
      options.teardown.register(unsubscribe as () => void);
    }
  }

  console.log('[EditorDraftingStack] Bound EditorToolCoordinator + WallDraftingTool + SplineDraftingTool + EditorPainterSystem + TerrainPenTool + WhiteboxTool + Biome/RoomGrouping at runtime bootstrap phase');

  return { editorToolCoordinator, wallDraftingTool, splineDraftingTool };
}
