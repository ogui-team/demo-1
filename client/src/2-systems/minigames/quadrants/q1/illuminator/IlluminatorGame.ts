/**
 * 2-systems/minigames/quadrants/q1/illuminator/IlluminatorGame.ts
 * Game 03 — Illuminator. Light up dark orbs by moving your light over them.
 * Move: arrows/WASD. Your glow reveals and activates orbs.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin } from '../../../visuals';

export class IlluminatorGame implements Minigame {
  readonly id = minigameId('q1_illuminator');

  private scene: THREE.Group | null = null;
  private light: THREE.Mesh | null = null;
  private orbs: THREE.Mesh[] = [];
  private activated = 0;
  private time = 0;
  private moveX = 0;
  private moveZ = 0;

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

    const lightGeo = new THREE.SphereGeometry(0.35, 12, 12);
    const lightMat = glowMaterial(PALETTE.neonYellow, 2);
    this.light = new THREE.Mesh(lightGeo, lightMat);
    this.light.position.set(0, 0.8, 0);
    ctx.scene.add(this.light);
    ctx.registerTeardown(lightGeo);
    ctx.registerTeardown(lightMat);

    for (let i = 0; i < 10; i++) {
      const oGeo = new THREE.SphereGeometry(0.4, 10, 10);
      const oMat = mat(PALETTE.slateGray);
      const orb = new THREE.Mesh(oGeo, oMat);
      orb.position.set(-8 + Math.random() * 16, 0.4, -8 + Math.random() * 16);
      ctx.scene.add(orb);
      ctx.registerTeardown(oGeo);
      ctx.registerTeardown(oMat);
      this.orbs.push(orb);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.light) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.light.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.light.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.light.position.x = Math.min(Math.max(this.light.position.x, -9), 9);
      this.light.position.z = Math.min(Math.max(this.light.position.z, -9), 9);
      this.light.position.y = 0.8 + bob(this.time, 2, 0.1);
    }

    const lightBox = new THREE.Box3().setFromObject(this.light!);
    for (const orb of this.orbs) {
      const ob = new THREE.Box3().setFromObject(orb);
      if (lightBox.intersectsBox(ob) && (orb.material as THREE.MeshLambertMaterial).color.getHex() !== PALETTE.neonYellow) {
        (orb.material as THREE.MeshLambertMaterial).color.setHex(PALETTE.neonYellow);
        (orb.material as THREE.MeshLambertMaterial).emissive = new THREE.Color(PALETTE.neonYellow);
        this.activated++;
      }
      spin(orb, dt, 0.5);
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.light) { ctx.scene?.remove(this.light); this.light = null; }
    for (const o of this.orbs) ctx.scene?.remove(o);
    this.orbs = [];
  }
}
