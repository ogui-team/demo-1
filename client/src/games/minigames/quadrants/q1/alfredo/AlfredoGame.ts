/**
 * 2-systems/minigames/quadrants/q1/alfredo/AlfredoGame.ts
 * Game 09 — Alfredo and the Fettucini. Launch pasta at targets.
 * Aim: arrows/WASD. Fire: Space/pointer.
 *
 * ENGINE FEATURE: `ballistic-projectile-arc` — each toss is integrated by the
 * engine's BallisticArc (gravity + scripted path state), not a hand-written sine.
 * The arc trail is rendered as a visible ribbon so the physics is legible.
 */
import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext, type MinigameInput } from '../../../types';
import { PALETTE, mat, glowMaterial, ghostMat, bob, spin, glowPulse } from '../../../visuals';
import { TrailEffect } from '../../../../../2-systems/render/effects/TrailEffect';
import { HitFlashEffect } from '../../../../../2-systems/render/effects/HitFlashEffect';
import { BallisticArc } from '../../../../../2-systems/gameplay/systems/physics/BallisticArc';
import { createStatusBeacon, spawnBurst, spawnBigBurst, updateBursts } from '../../../minigameHelpers';

interface ProjectileEntry {
  mesh: THREE.Mesh;
  arc: BallisticArc;
  trail: TrailEffect | null;
}

export class AlfredoGame implements Minigame {
  readonly id = minigameId('q1_alfredo');

  private scene: THREE.Group | null = null;
  private launcher: THREE.Group | null = null;
  private launcherCore: THREE.Mesh | null = null;
  private projectiles: ProjectileEntry[] = [];
  private targets: THREE.Object3D[] = [];
  private fireTimer = 0;
  private score = 0;
  private time = 0;
  private hitFlash: HitFlashEffect | null = null;
  private floor: THREE.Mesh | null = null;
  private statusBeacon: THREE.Mesh | null = null;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private aimDir = new THREE.Vector3(0, 0.25, 1).normalize();

  private rnd(): number {
    return (globalThis as any).Engine?.random?.next?.() ?? Math.random();
  }

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.launcher = null;
    this.launcherCore = null;
    this.projectiles = [];
    this.targets = [];
    this.fireTimer = 0;
    this.score = 0;
    this.time = 0;
    this.hitFlash = null;
    this.floor = null;
    this.statusBeacon = null;
    this.burstEntries = [];
    this.aimDir.set(0, 0.25, 1).normalize();

    const floorGeo = new THREE.PlaneGeometry(34, 34);
    const floorMat = ghostMat(PALETTE.slateGray, 0.35);
    this.floor = new THREE.Mesh(floorGeo, floorMat);
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.y = -0.5;
    ctx.scene.add(this.floor);
    ctx.registerTeardown(floorGeo);
    ctx.registerTeardown(floorMat);

    // Launcher: multi-part silhouette so aim reads clearly (GBA readability).
    this.launcher = new THREE.Group();
    this.launcher.position.set(0, 0.5, 0);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.7, 0.35, 8), mat(PALETTE.slateGray));
    base.position.y = -0.15;
    const coreGeo = new THREE.CylinderGeometry(0.28, 0.32, 0.7, 8);
    const coreMat = glowMaterial(PALETTE.neonOrange, 1.2);
    this.launcherCore = new THREE.Mesh(coreGeo, coreMat);
    const barrel = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.18, 0.9), mat(PALETTE.gold));
    barrel.position.set(0, 0.15, 0.55);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.05, 8, 16), glowMaterial(PALETTE.neonYellow, 0.8));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.05;
    this.launcher.add(base, this.launcherCore, barrel, ring);
    ctx.scene.add(this.launcher);
    ctx.registerTeardown(base.geometry);
    ctx.registerTeardown(base.material as THREE.Material);
    ctx.registerTeardown(coreGeo);
    ctx.registerTeardown(coreMat);
    ctx.registerTeardown(barrel.geometry);
    ctx.registerTeardown(barrel.material as THREE.Material);
    ctx.registerTeardown(ring.geometry);
    ctx.registerTeardown(ring.material as THREE.Material);

    this.hitFlash = new HitFlashEffect(coreMat as THREE.MeshPhongMaterial, {
      color: PALETTE.neonYellow,
      intensity: 3,
      duration: 0.15,
      fadeSpeed: 8,
    });

    // Targets: bright plates with cores for clear silhouette + state.
    for (let i = 0; i < 7; i++) {
      const group = new THREE.Group();
      const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.45, 0.12, 10), glowMaterial(PALETTE.neonCyan, 0.9));
      const core = new THREE.Mesh(new THREE.SphereGeometry(0.18, 8, 8), glowMaterial(PALETTE.cream, 1.2));
      core.position.y = 0.18;
      group.add(plate, core);
      this.placeTarget(group);
      ctx.scene.add(group);
      ctx.registerTeardown(plate.geometry);
      ctx.registerTeardown(plate.material as THREE.Material);
      ctx.registerTeardown(core.geometry);
      ctx.registerTeardown(core.material as THREE.Material);
      this.targets.push(group);
    }

    this.statusBeacon = createStatusBeacon(PALETTE.neonOrange, 0.24);
    this.statusBeacon.position.set(0, 2.4, 0);
    ctx.scene.add(this.statusBeacon);
    ctx.registerTeardown(this.statusBeacon.geometry as THREE.BufferGeometry);
    ctx.registerTeardown(this.statusBeacon.material as THREE.Material);
  }

  private placeTarget(target: THREE.Object3D): void {
    target.position.set(-9 + this.rnd() * 18, 0.35 + this.rnd() * 0.6, -9 + this.rnd() * 18);
    target.rotation.y = this.rnd() * Math.PI * 2;
  }

  tick(ctx: MinigameContext, dt: number, input?: MinigameInput): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.launcher) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA') || keys.has('a');
      const right = keys.has('ArrowRight') || keys.has('KeyD') || keys.has('d');
      const up = keys.has('ArrowUp') || keys.has('KeyW') || keys.has('w');
      const down = keys.has('ArrowDown') || keys.has('KeyS') || keys.has('s');
      this.launcher.rotation.y += ((left ? 1 : 0) - (right ? 1 : 0)) * 2.2 * dt;
      const pitch = THREE.MathUtils.clamp(this.launcher.rotation.x + ((down ? 1 : 0) - (up ? 1 : 0)) * 1.8 * dt, -0.9, 0.2);
      this.launcher.rotation.x = pitch;
      this.launcher.position.y = 0.5 + bob(this.time, 2, 0.05);
      // Aim direction derived from launcher pose; BallisticArc integrates the toss.
      this.aimDir.set(0, 0.35, 1).applyEuler(new THREE.Euler(pitch, this.launcher.rotation.y, 0, 'YXZ')).normalize();
    }

    this.fireTimer += dt;
    if ((keys.has('Space') || keys.has(' ') || input?.pointerDown === true) && this.fireTimer > 0.35 && this.launcher) {
      this.fireTimer = 0;
      const pGeo = new THREE.SphereGeometry(0.16, 8, 8);
      const pMat = glowMaterial(PALETTE.neonYellow, 1.1);
      const projectile = new THREE.Mesh(pGeo, pMat);
      projectile.position.copy(this.launcher.position).add(new THREE.Vector3(0, 0.2, 0));
      const arc = new BallisticArc();
      // BallisticArc owns the gravity-integrated trajectory (engine feature).
      arc.launch(projectile.position, { x: this.aimDir.x * 9, y: this.aimDir.y * 9 + 4.5, z: this.aimDir.z * 9 });
      ctx.scene.add(projectile);
      ctx.registerTeardown(pGeo);
      ctx.registerTeardown(pMat);
      // TrailEffect owns a pooled particle ribbon: emit at the owner position each
      // frame, advance it with dt, and release it with destroy(). There is no
      // `maxLength` option and no `clear()`/`dispose()` — see TrailEffect.ts.
      const trail = new TrailEffect(ctx.scene, {
        color: PALETTE.neonOrange,
        countPerFrame: 2,
        maxLife: 0.4,
        size: 0.12,
      });
      this.projectiles.push({ mesh: projectile, arc, trail });
      if (this.hitFlash) this.hitFlash.trigger();
    }

    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const entry = this.projectiles[i];
      const alive = entry.arc.step(dt);
      const pos = entry.arc.getPosition();
      entry.mesh.position.set(pos.x, pos.y, pos.z);
      entry.trail?.emit(pos.x, pos.y, pos.z);
      entry.trail?.update(dt);
      if (!alive || entry.mesh.position.y < -0.6) {
        this.removeProjectile(ctx, i);
        continue;
      }
      const pbox = new THREE.Box3().setFromObject(entry.mesh);
      for (let j = 0; j < this.targets.length; j++) {
        const t = this.targets[j];
        if (pbox.intersectsBox(new THREE.Box3().setFromObject(t))) {
          const impact = t.position.clone();
          this.removeProjectile(ctx, i);
          this.score++;
          if (this.hitFlash) this.hitFlash.trigger();
          this.placeTarget(t);
          const big = this.score % 5 === 0;
          const b = big ? spawnBigBurst(ctx.scene, impact.x, impact.y, impact.z, PALETTE.gold, 18) : spawnBurst(ctx.scene, impact.x, impact.y, impact.z, PALETTE.neonCyan, 10);
          this.burstEntries.push(b);
          break;
        }
      }
    }

    for (let ti = 0; ti < this.targets.length; ti++) {
      const t = this.targets[ti];
      spin(t, dt, 1.2 + ti * 0.05);
      t.position.y = 0.35 + bob(this.time + ti, 2.2, 0.08);
    }

    if (this.statusBeacon) {
      this.statusBeacon.position.y = 2.4 + bob(this.time, 2.0, 0.12);
      this.statusBeacon.rotation.y += dt * 1.6;
      const sm = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
      if ('emissiveIntensity' in sm) sm.emissiveIntensity = glowPulse(this.time, 1.0, 0.4, 4);
      const c = this.score > 0 && this.score % 5 === 0 ? PALETTE.gold : PALETTE.neonOrange;
      sm.color?.setHex?.(c);
      (sm as any).emissive?.setHex?.(c);
    }

    updateBursts(this.scene, this.burstEntries, dt);
  }

  private removeProjectile(ctx: MinigameContext, index: number): void {
    const entry = this.projectiles[index];
    if (!entry) return;
    ctx.scene?.remove(entry.mesh);
    entry.trail?.destroy();
    this.projectiles.splice(index, 1);
  }

  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }

  teardown(ctx: MinigameContext): void {
    if (this.hitFlash) { this.hitFlash.destroy(); this.hitFlash = null; }
    if (this.floor) { ctx.scene?.remove(this.floor); this.floor = null; }
    if (this.statusBeacon) { ctx.scene?.remove(this.statusBeacon); this.statusBeacon = null; }
    if (this.launcher) { ctx.scene?.remove(this.launcher); this.launcher = null; }
    this.launcherCore = null;
    for (let i = this.projectiles.length - 1; i >= 0; i--) this.removeProjectile(ctx, i);
    this.projectiles = [];
    for (const t of this.targets) ctx.scene?.remove(t);
    this.targets = [];
    for (const e of this.burstEntries) { for (const m of e.meshes) ctx.scene?.remove(m); e.geo.dispose(); }
    this.burstEntries = [];
    this.scene = null;
  }
}
