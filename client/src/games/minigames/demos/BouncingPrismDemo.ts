/**
 * 2-systems/minigames/demos/BouncingPrismDemo.ts
 * Tech demo: a prism that bobs up and down and spins.
 *
 * Registers its geometry/material with the context teardown registry so the
 * harness disposes them on swap. Removes its mesh from the scene graph on
 * teardown; the harness strips its input listener and disposes GPU resources.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../types';

export class BouncingPrismDemo implements Minigame {
  readonly id = minigameId('bouncing_prism');

  public mesh: THREE.Mesh | null = null;
  public geometry: THREE.CylinderGeometry | null = null;
  public material: THREE.MeshLambertMaterial | null = null;
  private time = 0;

  setup(ctx: MinigameContext): void {
    this.geometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 4);
    this.material = new THREE.MeshLambertMaterial({ color: 0x00aa00 });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.position.set(0, 0.6, 0);
    this.mesh.castShadow = true;
    ctx.scene.add(this.mesh);

    ctx.registerTeardown(this.geometry);
    ctx.registerTeardown(this.material);

    ctx.addEventListener('keydown', (event) => {
      if (event.key === 'r' && this.material) {
        this.material.color.setHex(0xaa0000);
      }
    });
  }

  tick(ctx: MinigameContext, dt: number): void {
    this.time += dt;
    if (!this.mesh) return;
    this.mesh.position.y = 0.6 + Math.sin(this.time * 2.5) * 0.35;
    this.mesh.rotation.z += dt * 0.5;
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return 0;
  }
  teardown(ctx: MinigameContext): void {
    if (this.mesh) {
      ctx.scene.remove(this.mesh);
      this.mesh = null;
    }
    // geometry/material are disposed by the harness teardown registry
  }
}
