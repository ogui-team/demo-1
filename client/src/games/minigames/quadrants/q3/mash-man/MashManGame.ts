/**
 * 2-systems/minigames/quadrants/q3/mash-man/MashManGame.ts
 * Game 37 — Mash Man. Mash the buttons as they light up.
 * Move cursor: arrows/WASD. Mash lit button: Space/pointer.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';
import { TimedTarget } from '../../../../../2-systems/gameplay/systems/timing/TimedTarget';

export class MashManGame implements Minigame {
  readonly id = minigameId('q3_mash_man');

  private scene: THREE.Group | null = null;
  private floor: THREE.Mesh | null = null;
  private cursor: THREE.Mesh | null = null;
  private buttons: THREE.Mesh[] = [];
  private litIndex = -1;
  private litTimer = 0;
  private score = 0;
  private time = 0;
  private timedTarget: TimedTarget | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(20, 20);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.6);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    this.floor = floor;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const cGeo = new THREE.SphereGeometry(0.25, 8, 8);
    const cMat = mat(PALETTE.neonCyan);
    this.cursor = new THREE.Mesh(cGeo, cMat);
    this.cursor.position.set(0, 0.4, 0);
    ctx.scene.add(this.cursor);
    ctx.registerTeardown(cGeo);
    ctx.registerTeardown(cMat);

    const positions = [
      [-2, 2], [0, 2], [2, 2], [-2, 0], [0, 0], [2, 0], [-2, -2], [0, -2], [2, -2],
    ];
    for (let i = 0; i < 9; i++) {
      const bGeo = new THREE.BoxGeometry(0.7, 0.2, 0.7);
      const bMat = mat(PALETTE.slateGray);
      const btn = new THREE.Mesh(bGeo, bMat);
      btn.position.set(positions[i][0], 0.15, positions[i][1]);
      ctx.scene.add(btn);
      ctx.registerTeardown(bGeo);
      ctx.registerTeardown(bMat);
      this.buttons.push(btn);
    }

    this.timedTarget = new TimedTarget({
      targetCount: 9,
      minInterval: 0.8,
      maxInterval: 2.0,
      seed: 99,
    });
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.cursor) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.cursor.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 6 * dt;
      this.cursor.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 6 * dt;
      this.cursor.position.x = Math.min(Math.max(this.cursor.position.x, -2.6), 2.6);
      this.cursor.position.z = Math.min(Math.max(this.cursor.position.z, -2.6), 2.6);
      this.cursor.position.y = 0.4 + bob(this.time, 3, 0.05);
    }

    this.litTimer += dt;
    if (this.litTimer > 1) {
      this.litTimer = 0;
      const changed = this.timedTarget?.step(dt);
      if (changed) {
        this.litIndex = this.timedTarget!.getActiveTarget();
      }
      for (let i = 0; i < this.buttons.length; i++) {
        if (i === this.litIndex) {
          (this.buttons[i].material as THREE.MeshLambertMaterial).color.setHex(PALETTE.neonGreen);
          (this.buttons[i].material as THREE.MeshLambertMaterial).emissive = new THREE.Color(PALETTE.neonGreen);
        } else {
          (this.buttons[i].material as THREE.MeshLambertMaterial).color.setHex(PALETTE.slateGray);
          (this.buttons[i].material as THREE.MeshLambertMaterial).emissive = new THREE.Color(0);
        }
      }
    }

    if (this.cursor) {
      const cbox = new THREE.Box3().setFromObject(this.cursor);
      if ((keys.has('Space') || input?.pointerDown === true) && this.litIndex >= 0) {
        const btn = this.buttons[this.litIndex];
        if (cbox.intersectsBox(new THREE.Box3().setFromObject(btn))) {
          this.score++;
          this.litIndex = -1;
          (btn.material as THREE.MeshLambertMaterial).color.setHex(PALETTE.slateGray);
          (btn.material as THREE.MeshLambertMaterial).emissive = new THREE.Color(0);
        }
      }
      spin(this.cursor, dt, 2);
    }
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.floor) { ctx.scene?.remove(this.floor); this.floor = null; }
    if (this.cursor) { ctx.scene?.remove(this.cursor); this.cursor = null; }
    for (const b of this.buttons) ctx.scene?.remove(b);
    this.buttons = [];
  }
}
