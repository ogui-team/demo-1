/**
 * 2-systems/minigames/quadrants/q1/critical-bypass/CriticalBypassGame.ts
 * Game 07 — Critical Bypass. Route power through nodes to reach the core.
 * Click nodes to activate. Move camera with arrows/WASD.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class CriticalBypassGame implements Minigame {
  readonly id = minigameId('q1_critical_bypass');

  private scene: THREE.Group | null = null;
  private core: THREE.Mesh | null = null;
  private nodes: THREE.Mesh[] = [];
  private active = 0;
  private time = 0;
  private camX = 0;
  private camZ = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(30, 30);
    const floorMat = ghostMat(PALETTE.deepBlack, 0.7);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const cGeo = new THREE.SphereGeometry(0.8, 16, 16);
    const cMat = glowMaterial(PALETTE.neonPurple, 2);
    this.core = new THREE.Mesh(cGeo, cMat);
    this.core.position.set(0, 1, 0);
    ctx.scene.add(this.core);
    ctx.registerTeardown(cGeo);
    ctx.registerTeardown(cMat);

    for (let i = 0; i < 8; i++) {
      const nGeo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
      const nMat = mat(PALETTE.slateGray);
      const node = new THREE.Mesh(nGeo, nMat);
      node.position.set(-6 + Math.random() * 12, 0.5, -6 + Math.random() * 12);
      (node.userData as { active: boolean }).active = false;
      ctx.scene.add(node);
      ctx.registerTeardown(nGeo);
      ctx.registerTeardown(nMat);
      this.nodes.push(node);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    const left = keys.has('ArrowLeft') || keys.has('KeyA');
    const right = keys.has('ArrowRight') || keys.has('KeyD');
    const up = keys.has('ArrowUp') || keys.has('KeyW');
    const down = keys.has('ArrowDown') || keys.has('KeyS');
    this.camX += ((right ? 1 : 0) - (left ? 1 : 0)) * 3 * dt;
    this.camZ += ((down ? 1 : 0) - (up ? 1 : 0)) * 3 * dt;

    if (this.core) {
      this.core.position.y = 1 + bob(this.time, 2, 0.15);
      spin(this.core, dt, 1);
      (this.core.material as THREE.MeshPhongMaterial).emissiveIntensity = pulse(this.time, 3, 1, 2.5);
    }

    for (const node of this.nodes) {
      spin(node, dt, 0.7);
      if ((node.userData as { active: boolean }).active) {
        (node.material as THREE.MeshLambertMaterial).color.setHex(PALETTE.neonGreen);
        (node.material as THREE.MeshLambertMaterial).emissive = new THREE.Color(PALETTE.neonGreen);
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.core) { ctx.scene?.remove(this.core); this.core = null; }
    for (const n of this.nodes) ctx.scene?.remove(n);
    this.nodes = [];
  }
}
