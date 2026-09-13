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
  const prefabPlacementSystem = Engine.getPrefabPlacementSystem();

  if (!scene) {
    console.error('[EditorDraftingStack] Not bound: engine scene unavailable');
    return null;
  }

  const editorToolCoordinator = new EditorToolCoordinator();
  const wallDraftingTool = new WallDraftingTool(scene, options.canvas, editorToolCoordinator, {
    gridSize: 1.0,
    vertexRadius: 0.08,
    lineColor: 0x00ff88,
    vertexColor: 0x00ff88,
    wallHeight: 3,
    wallThickness: 0.5,
    entityManager: entityManager ?? undefined,
    entityRenderer: entityRenderer ?? undefined,
    placementFinalizer: prefabPlacementSystem as unknown as any,
    sceneGraph: sceneGraph ?? undefined,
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
    placementFinalizer: prefabPlacementSystem as unknown as any,
  });

  // Context binding state transition (not lazy getter registration).
  Engine.bindEngineEditorStack({ editorToolCoordinator, wallDraftingTool, splineDraftingTool });

  // Constraint 6 — deterministic teardown.
  options.teardown.register(() => {
    wallDraftingTool.disable();
    splineDraftingTool.disable();
  });

  // Mode transitions (mirror EngineBootstrapper wiring): drafting tools are
  // disabled while playing; overlays re-shown when returning to editor.
  if (options.modeManager) {
    const unsubscribe = options.modeManager.registerListener({
      onEnterPlay: () => {
        wallDraftingTool.disable();
        splineDraftingTool.disable();
      },
      onExitPlay: () => {
        wallDraftingTool.setOverlayVisible(true);
        splineDraftingTool.setOverlayVisible(true);
      },
    }) as (() => void) | void;
    if (typeof unsubscribe === 'function') {
      options.teardown.register(unsubscribe as () => void);
    }
  }

  console.log('[EditorDraftingStack] Bound EditorToolCoordinator + WallDraftingTool + SplineDraftingTool at runtime bootstrap phase');

  return { editorToolCoordinator, wallDraftingTool, splineDraftingTool };
}
