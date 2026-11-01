/**
 * 2-systems/minigames/quadrants/q1/critical-bypass/CriticalBypassGame.ts
 * Game 07 — Critical Bypass. Navigate through gates.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';

const PLAYER_COLOR = 0x00ffff;
const GATE_COLOR = 0xffff00;

export class CriticalBypassGame implements Minigame {
  readonly id = minigameId('q1_critical_bypass');

  private scene: THREE.Group | null = null;
  private player: THREE.Mesh | null = null;
  private gates: THREE.Mesh[] = [];
  private moveX = 0;
  private moveZ = 0;
  private currentGate = 0;
  private score = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const pGeo = new THREE.SphereGeometry(0.3, 12, 12);
    const pMat = new THREE.MeshLambertMaterial({ color: PLAYER_COLOR });
    this.player = new THREE.Mesh(pGeo, pMat);
    this.player.position.set(0, 0.3, -6);
    ctx.scene.add(this.player);
    ctx.registerTeardown(pGeo);
    ctx.registerTeardown(pMat);

    for (let i = 0; i < 6; i++) {
      const gGeo = new THREE.TorusGeometry(1, 0.1, 8, 16);
      const gMat = new THREE.MeshLambertMaterial({ color: GATE_COLOR });
      const gate = new THREE.Mesh(gGeo, gMat);
      gate.position.set(0, 0.3, -12 - i * 6);
      gate.rotation.x = Math.PI / 2;
      ctx.scene.add(gate);
      ctx.registerTeardown(gGeo);
      ctx.registerTeardown(gMat);
      this.gates.push(gate);
    }
  }

  tick(_ctx: MinigameContext, dt: number): void {
    if (!this.player) return;

    this.player.position.x += this.moveX * 5 * dt;
    this.player.position.z += this.moveZ * 5 * dt;
    this.player.position.x = Math.min(Math.max(this.player.position.x, -6), 6);
    this.player.position.z = Math.min(Math.max(this.player.position.z, -8), -4);

    if (this.currentGate < this.gates.length) {
      const gate = this.gates[this.currentGate];
      const dist = this.player.position.distanceTo(gate.position);
      if (dist < 1.2) {
        this.currentGate++;
        this.score++;
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.player) { ctx.scene?.remove(this.player); this.player = null; }
    for (const gate of this.gates) {
      ctx.scene?.remove(gate);
    }
    this.gates = [];
  }
}
