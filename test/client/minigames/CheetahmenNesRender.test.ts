// @vitest-environment happy-dom
/**
 * CheetahmenNesRender.test.ts — proves the NES game actually SUBMITS sprites to
 * the instanced batch, frames the camera on the play area (through the stage
 * group's world matrix), and that the procedural atlas has real pixels with
 * half-texel-inset UVs (no border bleed). The structural QA scorer cannot see
 * pixels; this can.
 */

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { buildCheetahmenNesAtlas } from '@engine/games/minigames/cheetahmen-nes/CheetahmenNesBuilder';
import { CheetahmenNesGame } from '@engine/games/minigames/cheetahmen-nes/CheetahmenNesGame';
import { NES_FRAME_IDS } from '@engine/games/minigames/cheetahmen-nes/CheetahmenNesTypes';
import type { MinigameContext } from '@engine/games/minigames/types';
import { installAudioContextStub } from './audioContextStub';

installAudioContextStub();

const IDLE = { keys: new Set<string>(), pointerDown: false };
const CAM_DIST = 15 / 2 / Math.tan((30 * Math.PI) / 360);

function makeCtx(scene: THREE.Group, camera: THREE.PerspectiveCamera): MinigameContext {
  return {
    id: 'render-test' as never,
    scene,
    camera,
    registerTeardown: () => () => {},
    addEventListener: () => () => {},
    emit: () => {},
  } as unknown as MinigameContext;
}

describe('CheetahmenNes atlas', () => {
  it('has real pixels, transparent backgrounds and inset UVs per frame', () => {
    const atlas = buildCheetahmenNesAtlas();
    try {
      expect(atlas.frames.size).toBe(NES_FRAME_IDS.length);
      const data = atlas.texture.image.data as unknown as Uint8Array;
      let opaque = 0;
      let transparent = 0;
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] === 255) opaque += 1;
        else if (data[i] === 0) transparent += 1;
      }
      expect(opaque).toBeGreaterThan(0);
      expect(transparent).toBeGreaterThan(0);
      expect(atlas.texture.magFilter).toBe(THREE.NearestFilter);
      expect(atlas.texture.generateMipmaps).toBe(false);

      for (const id of NES_FRAME_IDS) {
        const r = atlas.frames.get(id)!;
        expect(r.u0).toBeGreaterThanOrEqual(r.x / 256);
        expect(r.u1).toBeLessThanOrEqual((r.x + r.width) / 256);
        // Inset: the sampled span is strictly inside the 32px cell.
        expect(r.u1 - r.u0).toBeLessThan(r.width / 256);
        expect(r.v1 - r.v0).toBeLessThan(r.height / 256);
      }
    } finally {
      atlas.dispose();
    }
  });
});

describe('CheetahmenNes render path', () => {
  it('submits sprites and frames the camera through the group world matrix', () => {
    const scene = new THREE.Group();
    // The live stage group is translated to the menu player position; the camera
    // must follow the sprites into that space, not frame world origin.
    scene.position.set(100, 0, 50);
    const camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.1, 200);
    const game = new CheetahmenNesGame();
    const ctx = makeCtx(scene, camera);
    game.setup(ctx);
    game.tick(ctx, 1 / 60, IDLE);

    const stats = game.debugGetRenderStats();
    expect(stats.spriteCount).toBeGreaterThan(10);
    expect(stats.instanceCount).toBe(stats.spriteCount);
    expect(stats.meshVisible).toBe(true);
    expect(stats.cameraFov).toBe(30);

    scene.updateWorldMatrix(true, false);
    const expected = new THREE.Vector3(stats.playerX, stats.groundY + 7.5, CAM_DIST).applyMatrix4(scene.matrixWorld);
    expect(camera.position.distanceTo(expected)).toBeLessThan(0.01);

    game.teardown(ctx);
    expect(scene.children.length).toBe(0);
  });
});