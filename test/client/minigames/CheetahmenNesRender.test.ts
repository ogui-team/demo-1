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

      // Tile frames carry deliberate colours (not the hash assignment that
      // made the ground near-black navy and water brown).
      const pxAt = (id: (typeof NES_FRAME_IDS)[number], dx: number, dy: number) => {
        const r = atlas.frames.get(id)!;
        const idx = ((r.y + dy) * 256 + (r.x + dx)) * 4;
        return [data[idx], data[idx + 1], data[idx + 2]];
      };
      expect(pxAt('tile_ground', 3, 3)).toEqual([0x50, 0x30, 0x00]);
      expect(pxAt('tile_brick', 3, 3)).toEqual([0xf8, 0x78, 0x00]);
      expect(pxAt('tile_water', 3, 3)).toEqual([0x00, 0x78, 0xf8]);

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

  it('draws the tile backdrop: brick band, ladders and secret-entrance columns', () => {
    const scene = new THREE.Group();
    const camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.1, 200);
    const game = new CheetahmenNesGame();
    const ctx = makeCtx(scene, camera);
    game.setup(ctx);
    const sprites = (game as unknown as { buildSprites(): Array<{ uvRect: { x: number } }> }).buildSprites();
    const atlas = buildCheetahmenNesAtlas();
    const brickU0 = atlas.frames.get('tile_brick')!.u0;
    const ladderU0 = atlas.frames.get('tile_ladder')!.u0;
    const waterU0 = atlas.frames.get('tile_water')!.u0;
    atlas.dispose();
    // Brick band spans the whole view width (3 rows), drawn before the actors.
    expect(sprites.filter((s) => s.uvRect.x === brickU0).length).toBeGreaterThan(30);
    // Stage 1's waterfall secret (x=46) is dressed with water tiles when in view.
    game.debugTeleport(46);
    const nearSecret = (game as unknown as { buildSprites(): Array<{ uvRect: { x: number } }> }).buildSprites();
    expect(nearSecret.some((s) => s.uvRect.x === waterU0)).toBe(true);
    expect(nearSecret.some((s) => s.uvRect.x === ladderU0)).toBe(true);
    game.teardown(ctx);
  });
});