/**
 * 2-systems/minigames/quadrants/q2/streemerz/StreemerzGame.ts
 * Game 21 — Streemerz. Navigate a neon tunnel.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const TUNNEL_COLOR = 0x00ffff;
const BEAM_COLOR = 0xff00ff;

export class StreemerzGame implements Minigame {
  readonly id = minigameId('q2_streemerz');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private beams: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const pGeo = new THREE.SphereGeometry(0.3, 12, 12);
    const pMat = new THREE.MeshLambertMaterial({ color: TUNNEL_COLOR });
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0, -8);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 20; i++) {
      const bGeo = new THREE.CylinderGeometry(0.1, 0.1, 10);
      const bMat = new THREE.MeshLambertMaterial({ color: BEAM_COLOR });
      const beam = new THREE.Mesh(bGeo, bMat);
      beam.position.set((Math.random() - 0.5) * 6, 0, -4 - i * 0.5);
      ctx.scene.add(beam);
      ctx.registerTeardown(bGeo);
      ctx.registerTeardown(bMat);
      this.beams.push(beam);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.player) return;

    this.player.position.x += this.moveX * 4 * dt;
    this.player.position.z += this.moveZ * 4 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -6), 6);
    this.player.position.z = Math.min(Math.max(this.player.position.z, -6), 6);

    const playerBox = new THREE.Box3().setFromObject(this.player);
    for (let i = this.beams.length - 1; i >= 0; i--) {
      const beam = this.beams[i];
      beam.position.z -= 2 * dt;
      if (beam.position.z < -10) {
        this.scene?.remove(beam);
        this.beams.splice(i, 1);
        this.score++;
      } else if (playerBox.intersectsBox(new THREE.Box3().setFromObject(beam))) {
        this.scene?.remove(beam);
        this.beams.splice(i, 1);
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const beam of this.beams) {
      ctx.scene?.remove(beam);
    }
    this.beams = [];
  }
}