/**
 * 2-systems/minigames/quadrants/q1/alfredo/AlfredoGame.ts
 * Game 09 — Alfredo and the Fettucini. Launch pasta at targets.
 * Aim: arrows/WASD. Fire: Space/pointer.
 * Hero visual: ballistic projectile arc with trail + hit flash on impact.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, spin } from '../../../visuals';
import { TrailEffect } from '../../../../../2-systems/render/effects/TrailEffect';
import { HitFlashEffect } from '../../../../../2-systems/render/effects/HitFlashEffect';
import { BallisticArc } from '../../../../../2-systems/gameplay/systems/physics/BallisticArc';

export class AlfredoGame implements Minigame {
  readonly id = minigameId('q1_alfredo');

  private scene: THREE.Group | null = null;
  private launcher: THREE.Mesh | null = null;
  private projectiles: { mesh: THREE.Mesh; arc: BallisticArc }[] = [];
  private targets: THREE.Mesh[] = [];
  private fireTimer = 0;
  private score = 0;
  private time = 0;
  private hitFlash: HitFlashEffect | null = null;
  private floor: THREE.Mesh | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;

    const floorGeo = new THREE.PlaneGeometry(30, 30);
    const floorMat = ghostMat(PALETTE.slateGray, 0.4);
    this.floor = new THREE.Mesh(floorGeo, floorMat);
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.y = -0.5;
    ctx.scene.add(this.floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    const lGeo = new THREE.CylinderGeometry(0.3, 0.3, 0.6, 8);
    const lMat = glowMaterial(PALETTE.neonOrange, 1.2);
    this.launcher = new THREE.Mesh(lGeo, lMat);
    this.launcher.position.set(0, 0.5, 0);
    ctx.scene.add(this.launcher);
    ctx.registerTeardown(lGeo);
    ctx.registerTeardown(lMat);

    this.hitFlash = new HitFlashEffect(lMat as THREE.MeshPhongMaterial, {
      color: PALETTE.neonOrange,
      intensity: 3,
      duration: 0.15,
      fadeSpeed: 8,
    });

    for (let i = 0; i < 6; i++) {
      const tGeo = new THREE.SphereGeometry(0.3, 8, 8);
      const tMat = glowMaterial(PALETTE.neonCyan, 1);
      const target = new THREE.Mesh(tGeo, tMat);
      target.position.set(-8 + Math.random() * 16, 0.5, -8 + Math.random() * 16);
      ctx.scene.add(target);
      ctx.registerTeardown(tGeo);
      ctx.registerTeardown(tMat);
      this.targets.push(target);
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.launcher) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.launcher.rotation.y += ((right ? 1 : 0) - (left ? 1 : 0)) * 2 * dt;
      this.launcher.rotation.x += ((down ? 1 : 0) - (up ? 1 : 0)) * 2 * dt;
      this.launcher.rotation.x = Math.min(Math.max(this.launcher.rotation.x, -0.8), 0.8);
      this.launcher.position.y = 0.5 + bob(this.time, 2, 0.05);
    }

    this.fireTimer += dt;
    if ((keys.has('Space') || input?.pointerDown === true) && this.fireTimer > 0.4 && this.launcher) {
      this.fireTimer = 0;
      const pGeo = new THREE.SphereGeometry(0.15, 6, 6);
      const pMat = mat(PALETTE.neonYellow);
      const projectile = new THREE.Mesh(pGeo, pMat);
      projectile.position.copy(this.launcher.position);
      const dir = new THREE.Vector3(0, 0, 1);
      dir.applyEuler(new THREE.Euler(this.launcher.rotation.x, this.launcher.rotation.y, 0)); // doctrine-allow: dir is a fresh Vector3, consumed immediately, no aliasing risk
      const arc = new BallisticArc();
      arc.launch(
        this.launcher.position,
        { x: dir.x * 8, y: dir.y * 8 + 4, z: dir.z * 8 },
      );
      ctx.scene.add(projectile);
      ctx.registerTeardown(pGeo);
      ctx.registerTeardown(pMat);
      this.projectiles.push({ mesh: projectile, arc });
    }

    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const entry = this.projectiles[i];
      const alive = entry.arc.step(dt);
      const pos = entry.arc.getPosition();
      entry.mesh.position.set(pos.x, pos.y, pos.z);
      if (!alive || entry.mesh.position.y < 0) {
        ctx.scene?.remove(entry.mesh);
        this.projectiles.splice(i, 1);
        continue;
      }
      const pbox = new THREE.Box3().setFromObject(entry.mesh);
      for (let j = this.targets.length - 1; j >= 0; j--) {
        const t = this.targets[j];
        if (pbox.intersectsBox(new THREE.Box3().setFromObject(t))) {
          ctx.scene?.remove(entry.mesh);
          this.projectiles.splice(i, 1);
          this.score++;
          if (this.hitFlash) this.hitFlash.trigger();
          t.position.set(-8 + Math.random() * 16, 0.5, -8 + Math.random() * 16);
          break;
        }
      }
    }

    for (const t of this.targets) spin(t, dt, 1);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.hitFlash) { this.hitFlash.destroy(); this.hitFlash = null; }
    if (this.floor) { ctx.scene?.remove(this.floor); this.floor = null; }
    if (this.launcher) { ctx.scene?.remove(this.launcher); this.launcher = null; }
    for (const p of this.projectiles) ctx.scene?.remove(p.mesh);
    this.projectiles = [];
    for (const t of this.targets) ctx.scene?.remove(t);
    this.targets = [];
  }
}
