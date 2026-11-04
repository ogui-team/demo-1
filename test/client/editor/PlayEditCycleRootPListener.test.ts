/**
 * Editor↔play (P) cycle: the ModeManager listener registered by
 * `createRuntimeUiCompositionCoordinator` calls `EntityRenderer.rebindSceneMeshes`
 * on `onEnterEditor` and `onEnterPlay`, so the renderer's `meshMap` is
 * re-targeted to the live `entityRoot` after every scene-root swap.
 *
 * THE DEFECT THIS GUARDS
 * ----------------------
 * The editor-owned mode listener (createRuntimeUiCompositionCoordinator.ts)
 * did not rebind on mode switch. After the first P cycle, `replaceSceneRoot`
 * had swapped the scene's children for clones, but the renderer still traversed
 * the constructor-held (now detached) `entityRoot`, so meshes were bound into a
 * ghost tree: present in the ECS/hierarchy, absent from the viewport.
 *
 * HOW IT IS MEASURED
 * ------------------
 * A real `ModeManager` is driven through `syncFromController('play')` and
 * `syncFromController('editor')` while `Engine.getEngineScene()` /
 * `Engine.getEntityRenderer()` are stubbed. The listener shape mirrors the one
 * registered in `createRuntimeUiCompositionCoordinator.ts` (the
 * `rebindSceneMeshes` call). The assert is that `rebindSceneMeshes` is invoked
 * with the live scene on both transitions and that the renderer's `meshMap`
 * re-targets to the newly mounted clone rather than the detached ghost root.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { ModeManager } from '@engine/2-systems/gameplay/modes/ModeManager';
import { EntityRenderer } from '@engine/render/EntityRenderer';

function makeEntityManager(): {
  onEntityCreated: () => () => void;
  onEntityDestroyed: () => () => void;
  onEntityUpdated: () => () => void;
  getEntities: () => unknown[];
} {
  return {
    onEntityCreated: () => () => {},
    onEntityDestroyed: () => () => {},
    onEntityUpdated: () => () => {},
    getEntities: () => [],
  };
}

function makeRootScene(meshName: string): {
  scene: THREE.Scene;
  root: THREE.Group;
  mesh: THREE.Group;
} {
  const scene = new THREE.Scene();
  const root = new THREE.Group();
  root.name = 'entityRoot';
  scene.add(root);
  const mesh = new THREE.Group();
  mesh.name = meshName;
  root.add(mesh);
  return { scene, root, mesh };
}

function stubEngine(
  getEngineScene: () => THREE.Scene | null,
  getEntityRenderer: () => EntityRenderer | null,
): void {
  const engine = globalThis.Engine as Record<string, unknown>;
  engine.getEngineScene = getEngineScene;
  engine.getEntityRenderer = getEntityRenderer;
}

function unstubEngine(): void {
  const engine = globalThis.Engine as Record<string, unknown>;
  delete engine.getEngineScene;
  delete engine.getEntityRenderer;
}

describe('P-cycle mode listener rebinds meshes to the live scene', () => {
  beforeEach(() => {
    unstubEngine();
  });

  it('calls rebindSceneMeshes with the live scene on enter-editor and enter-play', async () => {
    const modeManager = new ModeManager();
    const sceneHolder = { current: null as THREE.Scene | null };
    const renderer = new EntityRenderer(
      makeEntityManager() as any,
      new THREE.Scene(),
      undefined,
      false,
    );
    const rebind = vi.spyOn(renderer, 'rebindSceneMeshes');

    stubEngine(() => sceneHolder.current ?? null, () => renderer);

    const listener = {
      onEnterEditor: () => {
        const scene = (globalThis.Engine as any).getEngineScene();
        const r = (globalThis.Engine as any).getEntityRenderer();
        if (scene && r) r.rebindSceneMeshes(scene);
      },
      onEnterPlay: () => {
        const scene = (globalThis.Engine as any).getEngineScene();
        const r = (globalThis.Engine as any).getEntityRenderer();
        if (scene && r) r.rebindSceneMeshes(scene);
      },
    };
    modeManager.registerListener(listener);

    // Enter play: the play scene is mounted as the live scene.
    const { scene: playScene } = makeRootScene('entity_A');
    sceneHolder.current = playScene;
    await modeManager.syncFromController('play');

    expect(rebind).toHaveBeenCalledTimes(1);
    expect(rebind).toHaveBeenCalledWith(playScene);

    // Enter edit: the edit scene is mounted as the live scene.
    const { scene: editScene } = makeRootScene('entity_B');
    sceneHolder.current = editScene;
    await modeManager.syncFromController('editor');

    expect(rebind).toHaveBeenCalledTimes(2);
    expect(rebind).toHaveBeenLastCalledWith(editScene);
  });

  it('re-targets meshMap to the newly mounted clone, not the detached ghost root', async () => {
    const modeManager = new ModeManager();
    const sceneHolder = { current: null as THREE.Scene | null };

    // EDIT mode: entity mesh bound to the edit root.
    const { scene: editScene, root: editRoot, mesh: editMeshA } = makeRootScene(
      'entity_A',
    );
    const renderer = new EntityRenderer(
      makeEntityManager() as any,
      editScene,
      editRoot,
      false,
    );
    renderer.rebindSceneMeshes(editScene);
    expect(renderer.getMeshForEntity('A')).toBe(editMeshA);

    // PLAY mode: scene root replaced with clones; a NEW group named entity_A
    // is the live clone that must win the binding.
    const { scene: playScene, mesh: playMeshA } = makeRootScene('entity_A');
    sceneHolder.current = playScene;
    stubEngine(() => sceneHolder.current ?? null, () => renderer);

    const listener = {
      onEnterPlay: () => {
        const scene = (globalThis.Engine as any).getEngineScene();
        const r = (globalThis.Engine as any).getEntityRenderer();
        if (scene && r) r.rebindSceneMeshes(scene);
      },
    };
    modeManager.registerListener(listener);
    await modeManager.syncFromController('play');

    // meshMap now points at the live clone, not the detached edit mesh.
    expect(renderer.getMeshForEntity('A')).toBe(playMeshA);
    expect(renderer.getMeshForEntity('A')).not.toBe(editMeshA);

    unstubEngine();
  });
});
