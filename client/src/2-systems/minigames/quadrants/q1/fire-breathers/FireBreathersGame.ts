/**
 * 2-systems/minigames/quadrants/q1/fire-breathers/FireBreathersGame.ts
 * Game 01 — Fire Breathers. Dragon breathes neon fire at targets. Move with
 * arrow keys / WASD, breathe fire with Space or pointer.
 * Implements Minigame with full teardown disposal (Doctrine #10).
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import {
  PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin,
} from '../../../visuals';

export class FireBreathersGame implements Minigame {
  readonly id = minigameId('q1_fire_breathers');

  private scene: THREE.Group | null = null;
  private dragon: THREE.Mesh | null = null;
  private fire: THREE.Mesh | null = null;
  private targets: THREE.Mesh[] = [];
  private fireActive = false;
  private fireTimer = 0;
  private score = 0;
  private time = 0;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(30, 30);
    const floorMat = ghostMat(PALETTE.slateGray, 0.3);
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.5;
    ctx.scene.add(floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const headGeo = new THREE.SphereGeometry(0.7, 14, 14);
    const headMat = mat(PALETTE.neonOrange);
    this.dragon = new THREE.Mesh(headGeo, headMat);
    this.dragon.position.set(-5, 1.2, 0);
    ctx.scene.add(this.dragon);
    ctx.registerTeardown(headGeo);
    ctx.registerTeardown(headMat);

    const fireGeo = new THREE.ConeGeometry(0.5, 2.5, 10);
    const fireMat = glowMaterial(PALETTE.neonOrange, 1.5);
    this.fire = new THREE.Mesh(fireGeo, fireMat);
    this.fire.position.set(-3, 1.2, 0);
    this.fire.rotation.x = -Math.PI / 2;
    this.fire.visible = false;
    ctx.scene.add(this.fire);
    ctx.registerTeardown(fireGeo);
    ctx.registerTeardown(fireMat);

    for (let i = 0; i < 6; i++) {
      const tGeo = new THREE.TorusGeometry(0.45, 0.12, 8, 12);
      const tMat = glowMaterial(PALETTE.neonCyan, 1);
      const target = new THREE.Mesh(tGeo, tMat);
      target.position.set(3 + i * 3, 1, (Math.random() - 0.5) * 6);
      ctx.scene.add(target);
      ctx.registerTeardown(tGeo);
      ctx.registerTeardown(tMat);
      this.targets.push(target);
    }
  }

  tick(_ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.dragon) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.dragon.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.dragon.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.dragon.position.x = Math.min(Math.max(this.dragon.position.x, -7), 7);
      this.dragon.position.z = Math.min(Math.max(this.dragon.position.z, -7), 7);
      this.dragon.position.y = 1.2 + bob(this.time, 2, 0.1);
      spin(this.dragon, dt, 1);
    }

    const firePressed = keys.has('Space') || input?.pointerDown === true;
    this.fireTimer += dt;
    if (firePressed && this.fireTimer > 0.15) {
      this.fireTimer = 0;
      this.fireActive = !this.fireActive;
      if (this.fire) this.fire.visible = this.fireActive;
    }

    if (this.fireActive && this.fire && this.dragon) {
      this.fire.position.set(
        this.dragon.position.x + 1.3, this.dragon.position.y, this.dragon.position.z,
      );
      this.fire.scale.setScalar(pulse(this.time, 4, 0.7, 1.3));
      (this.fire.material as THREE.MeshPhongMaterial).emissiveIntensity = pulse(this.time, 4, 0.8, 2);

      const fireBox = new THREE.Box3().setFromObject(this.fire);
      for (let i = this.targets.length - 1; i >= 0; i--) {
        const target = this.targets[i];
        if (fireBox.intersectsBox(new THREE.Box3().setFromObject(target))) {
          this.scene?.remove(target);
          this.targets.splice(i, 1);
          this.score++;
          const tGeo = new THREE.TorusGeometry(0.45, 0.12, 8, 12);
          const tMat = glowMaterial(PALETTE.neonCyan, 1);
          const nt = new THREE.Mesh(tGeo, tMat);
          nt.position.set(3 + Math.random() * 12, 1, (Math.random() - 0.5) * 8);
          ctx.scene.add(nt);
          ctx.registerTeardown(tGeo);
          ctx.registerTeardown(tMat);
          this.targets.push(nt);
        }
      }
    }
  }

  teardown(ctx: MinigameContext): void {
    if (this.dragon) { ctx.scene?.remove(this.dragon); this.dragon = null; }
    if (this.fire) { ctx.scene?.remove(this.fire); this.fire = null; }
    for (const target of this.targets) ctx.scene?.remove(target);
    this.targets = [];
  }
}
