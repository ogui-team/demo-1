// @vitest-environment happy-dom
//
// EngineShowcaseGame through the REAL harness, with the engine singletons
// (scene / renderer / camera / global lights) pointed at test doubles.
//
// What this pins beyond the degraded no-singleton path in
// Action52Catalogue.test.ts: with a live scene+renderer the FULL stack is
// constructed — EnvironmentInitializer (sky mesh, fog, lights), CSM cascade
// lights, biome terrain chunk, instanced foliage — every scene-root addition
// is stamped onto the stage group's layer (the stage camera cannot see
// layer 0), and teardown removes all of it and restores the fog verbatim.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { getScene } from '@engine/2-systems/render/Scene';
import { getRenderer } from '@engine/2-systems/render/Renderer';
import { getCamera } from '@engine/2-systems/render/Camera';
import { createAction52Registry } from '@engine/games/minigames/ALL_ACTION_52_GAMES';
import { MinigameHarness } from '@engine/games/minigames/MinigameHarness';
import { minigameId } from '@engine/games/minigames/types';

vi.mock('@engine/2-systems/render/Scene', () => ({
  getScene: vi.fn(),
  initScene: vi.fn(),
  snapshotSceneRoot: vi.fn(),
  replaceSceneRoot: vi.fn(),
  addToScene: vi.fn(),
  removeFromScene: vi.fn(),
  clearScene: vi.fn(),
}));

vi.mock('@engine/2-systems/render/Renderer', () => ({
  getRenderer: vi.fn(),
  initRenderer: vi.fn(),
  render: vi.fn(),
  setRendererSize: vi.fn(),
  disposeRenderer: vi.fn(),
  setRenderOrigin: vi.fn(),
  setSafeRendererSize: vi.fn(),
}));

vi.mock('@engine/2-systems/render/Camera', () => ({
  getCamera: vi.fn(),
}));

vi.mock('@engine/2-systems/render/Lights', () => ({
  getDirectionalLight: vi.fn(() => null),
  getAmbientLight: vi.fn(() => null),
  setSunAngles: vi.fn(),
  setAmbientIntensity: vi.fn(),
  setDirectionalIntensity: vi.fn(),
  setDirectionalColor: vi.fn(),
  getSunAngles: vi.fn(() => ({ elevation: 30, azimuth: 0 })),
}));

const STAGE_BIT = 7;

describe('EngineShowcaseGame (full stack, mocked singletons)', () => {
  let scene: THREE.Scene;
  let group: THREE.Group;
  let camera: THREE.PerspectiveCamera;
  let harness: MinigameHarness;

  beforeEach(() => {
    scene = new THREE.Scene();
    group = new THREE.Group();
    group.layers.set(STAGE_BIT);
    scene.add(group);
    camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.1, 5000);
    camera.position.set(26, 18, 26);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    vi.mocked(getScene).mockReturnValue(scene);
    vi.mocked(getCamera).mockReturnValue(camera);
    vi.mocked(getRenderer).mockReturnValue({
      getContext: () => ({}),
      shadowMap: { enabled: false, type: 0 },
    } as never);

    harness = new MinigameHarness(createAction52Registry(), group, camera);
  });

  afterEach(() => {
    harness.dispose();
    vi.mocked(getScene).mockReturnValue(null as never);
    vi.mocked(getCamera).mockReturnValue(null as never);
    vi.mocked(getRenderer).mockReturnValue(null as never);
  });

  function instancedMeshesWithCount(): THREE.InstancedMesh[] {
    const found: THREE.InstancedMesh[] = [];
    scene.traverse((o) => {
      if ((o as THREE.InstancedMesh).isInstancedMesh && (o as THREE.InstancedMesh).count > 0) {
        found.push(o as THREE.InstancedMesh);
      }
    });
    return found;
  }

  it('constructs the full environment stack and stamps it visible', () => {
    harness.switchTo(minigameId('engine_showcase'));

    const sky = scene.getObjectByName('environment_sky');
    expect(sky, 'sky dome').toBeTruthy();
    expect(sky!.layers.mask & (1 << STAGE_BIT)).not.toBe(0);

    const terrain = scene.getObjectByName('terrain_chunk_showcase');
    expect(terrain, 'biome terrain chunk').toBeTruthy();
    expect(terrain!.layers.mask & (1 << STAGE_BIT)).not.toBe(0);

    expect(scene.getObjectByName('csm_light_0'), 'CSM cascade light').toBeTruthy();
    expect(scene.fog, 'EnvInit fog').not.toBeNull();

    const foliage = instancedMeshesWithCount();
    expect(foliage.length, 'scattered foliage instances').toBeGreaterThan(0);

    // Game-owned props live in the harness group.
    expect(group.children.length).toBeGreaterThan(0);

    for (let frame = 0; frame < 60; frame++) harness.tick(1 / 60);
    const game = harness.getActiveGame();
    expect(game?.getScore() ?? 0).toBeGreaterThanOrEqual(1);
  });

  it('tears the whole stack down and restores the captured fog', () => {
    harness.switchTo(minigameId('engine_showcase'));
    expect(scene.fog).not.toBeNull();

    harness.dispose();

    expect(scene.fog, 'fog restored verbatim').toBeNull();
    expect(scene.getObjectByName('environment_sky')).toBeUndefined();
    expect(scene.getObjectByName('terrain_chunk_showcase')).toBeUndefined();
    expect(scene.getObjectByName('csm_light_0')).toBeUndefined();
    expect(instancedMeshesWithCount()).toHaveLength(0);
    expect(group.children.length).toBe(0);
  });
});
