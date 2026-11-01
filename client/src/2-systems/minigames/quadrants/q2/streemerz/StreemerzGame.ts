/**
 * 2-systems/minigames/quadrants/q2/streemerz/StreemerzGame.ts
 * Game 21 — Streemerz. Spray paint the walls before time runs out.
 * Move: arrows/WASD. Paint: move over gray tiles.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class StreemerzGame implements Minigame {
  readonly id = minigameId('q2_streemerz');

  private scene: THREE.Group | null = null;
  private painter: THREE.Mesh | null = null;
  private tiles: THREE.Mesh[] = [];
  private painted = 0;
  private time = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(24, 24);
    const floorMat = ghostMat(PALETTE.slateGray, 0.4);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const pGeo = new THREE.SphereGeometry(0.3, 10, 10);
    const pMat = glowMaterial(PALETTE.neonPink, 1.2);
    this.painter = new THREE.Mesh(pGeo, pMat);
    this.painter.position.set(0, 0.4, 0);
    ctx.scene.add(this.painter);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 16; i++) {
      const tGeo = new THREE.BoxGeometry(1, 0.1, 1);
      const tMat = mat(PALETTE.slateGray);
      const tile = new THREE.Mesh(tGeo, tMat);
      tile.position.set(-7 + Math.random() * 14, 0.05, -7 + Math.random() * 14);
      (tile.userData as { painted: boolean }).painted = false;
      ctx.scene.add(tile);
      ctx.registerTeardown(tGeo);
      ctx.registerTeardown(tMat);
      this.tiles.push(tile);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.painter) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.painter.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.painter.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.painter.position.x = Math.min(Math.max(this.painter.position.x, -7), 7);
      this.painter.position.z = Math.min(Math.max(this.painter.position.z, -7), 7);
      this.painter.position.y = 0.4 + bob(this.time, 3, 0.05);
    }

    const pbox = new THREE.Box3().setFromObject(this.painter!);
    for (const t of this.tiles) {
      if (!(t.userData as { painted: boolean }).painted &&
          pbox.intersectsBox(new THREE.Box3().setFromObject(t))) {
        (t.userData as { painted: boolean }).painted = true;
        (t.material as THREE.MeshLambertMaterial).color.setHex(PALETTE.neonYellow);
        this.painted++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.painter) { ctx.scene?.remove(this.painter); this.painter = null; }
    for (const t of this.tiles) ctx.scene?.remove(t);
    this.tiles = [];
  }
}
