/**
 * client/src/games/minigames/cheetahmen-nes/CheetahmenNesRenderer.ts
 * One instanced SpriteBatch2D draws the whole NES scene from the pixel atlas.
 */

import * as THREE from 'three';
import { SpriteBatch2D, type BatchedSprite2D } from '@engine/2-systems/render/2d/SpriteBatch2D';
import type { NesAtlas } from './CheetahmenNesBuilder';

export class CheetahmenNesRenderer {
  private readonly batch: SpriteBatch2D;
  private disposed = false;

  constructor(atlas: NesAtlas) {
    this.batch = new SpriteBatch2D(atlas.texture, 4096);
  }

  getMesh(): THREE.Mesh {
    return this.batch.getMesh();
  }

  /** Upload this frame's sprite list to the single instanced draw. */
  update(sprites: BatchedSprite2D[]): void {
    this.batch.updateSprites(sprites);
  }

  /** Idempotent: safe to call from both teardown() and the harness registry. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.batch.dispose();
  }
}