/**
 * 2-systems/minigames/quadrants/q1/fire-breathers/FireBreathersGame.ts
 * Game 01 — Fire Breathers. Dragon breathes neon fire at targets. Move with
 * arrow keys / WASD, breathe fire with Space or pointer.
 *
 * Upgraded: actual models, environment props, hit feedback.
 * MinigameStage provides camera, lights, floor and sky — this game builds
 * content only.
 *
 * ENGINE FEATURE: `vfx-particle-burst` (wave 1) — every hit burst is an
 * `VFXMaker` preset emitter parented to this game's content group. The game
 * only *names* a preset and an origin; pooling, instancing, aging and the
 * disposal of spent emitters all live in the engine module.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import {
  PALETTE, mat, glowMaterial, bob, pulse, spin, glowPulse,
} from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { VFXMaker } from '@engine/2-systems/gameplay/systems/rendering/VFXMaker';
import { createStatusBeacon } from '../../../minigameHelpers';

export class FireBreathersGame implements Minigame {
  readonly id = minigameId('q1_fire_breathers');

  private dragon: THREE.Object3D | null = null;
  private fire: THREE.Mesh | null = null;
  private targets: THREE.Object3D[] = [];
  private fireActive = false;
  private fireTimer = 0;
  private score = 0;
  private time = 0;
  private vfx: VFXMaker | null = null;
  private statusBeacon: THREE.Mesh | null = null;

  setup(ctx: MinigameContext): void {
    this.dragon = null;
    this.fire = null;
    this.targets = [];
    this.fireActive = false;
    this.fireTimer = 0;
    this.score = 0;
    this.time = 0;
    this.vfx = null;
    this.statusBeacon = null;

    // One VFXMaker per game instance, parented to the harness content group.
    // `camera = null` is deliberate: the stage owns the camera and hands it to
    // the game nowhere, and VFXMaker falls back to identity orientation for
    // billboards in that case.
    this.vfx = new VFXMaker(ctx.scene, null);
    ctx.registerTeardown(() => this.vfx?.clear());

    // ── Environment: trees around the arena ──
    const treePositions: [number, number][] = [];
    for (let i = 0; i < 16; i++) {
      const angle = (i / 16) * Math.PI * 2;
      const radius = 22 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 4;
      treePositions.push([Math.cos(angle) * radius, Math.sin(angle) * radius]);
    }
    for (let i = 0; i < treePositions.length; i++) {
      const [x, z] = treePositions[i];
      const tree = i % 2 === 0
        ? createBestAvailableInstance('model_tree_pine')
        : createBestAvailableInstance('model_tree_dead');
      if (tree) {
        tree.position.set(x, 0.2, z);
        tree.scale.setScalar(0.6 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.4);
        ctx.scene.add(tree);
        ctx.registerTeardown(() => ctx.scene?.remove(tree));
      }
    }

    // ── Rocks ──
    for (let i = 0; i < 8; i++) {
      const rock = createBestAvailableInstance('model_rock_large');
      if (rock) {
        rock.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 28, 0.2, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 28);
        rock.scale.setScalar(0.5 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.6);
        ctx.scene.add(rock);
        ctx.registerTeardown(() => ctx.scene?.remove(rock));
      }
    }

    // ── Dragon: player avatar model ──
    const dragonModel = createBestAvailableInstance('model_player_avatar');
    if (dragonModel) {
      dragonModel.position.set(-5, 1.2, 0);
      this.dragon = dragonModel;
      ctx.scene.add(this.dragon);
      ctx.registerTeardown(() => ctx.scene?.remove(this.dragon!));
    } else {
      const headGeo = new THREE.SphereGeometry(0.7, 14, 14);
      const headMat = mat(PALETTE.neonOrange);
      this.dragon = new THREE.Mesh(headGeo, headMat);
      this.dragon.position.set(-5, 1.2, 0);
      ctx.scene.add(this.dragon);
      ctx.registerTeardown(headGeo);
      ctx.registerTeardown(headMat);
    }

    // ── Fire breath ──
    const fireGeo = new THREE.ConeGeometry(0.5, 2.5, 10);
    const fireMat = glowMaterial(PALETTE.neonOrange, 1.5);
    this.fire = new THREE.Mesh(fireGeo, fireMat);
    this.fire.position.set(-3, 1.2, 0);
    this.fire.rotation.x = -Math.PI / 2;
    this.fire.visible = false;
    ctx.scene.add(this.fire);
    ctx.registerTeardown(fireGeo);
    ctx.registerTeardown(fireMat);

    // ── Targets: tiki witchdoctor models ──
    for (let i = 0; i < 6; i++) {
      const target = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (target) {
        target.position.set(3 + i * 3, 1, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 6);
        target.scale.setScalar(0.6);
        ctx.scene.add(target);
        ctx.registerTeardown(() => ctx.scene?.remove(target));
        this.targets.push(target);
      } else {
        const tGeo = new THREE.TorusGeometry(0.45, 0.12, 8, 12);
        const tMat = glowMaterial(PALETTE.neonCyan, 1);
        const target = new THREE.Mesh(tGeo, tMat);
        target.position.set(3 + i * 3, 1, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 6);
        ctx.scene.add(target);
        ctx.registerTeardown(tGeo);
        ctx.registerTeardown(tMat);
        this.targets.push(target);
      }
    }

    this.statusBeacon = createStatusBeacon(PALETTE.neonOrange, 0.22);
    this.statusBeacon.position.set(0, 2.5, 0);
    ctx.scene.add(this.statusBeacon);
    ctx.registerTeardown((this.statusBeacon.geometry as THREE.BufferGeometry));
    ctx.registerTeardown((this.statusBeacon.material as THREE.Material));
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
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
          this.score++;
          // Hit feedback: an engine preset emitter. A unique id per hit lets
          // an in-flight burst finish its own life — VFXMaker retires a
          // non-looping emitter itself once its last particle dies.
          this.vfx?.triggerPreset(`q1_fire_hit_${this.score}`, 'fireballImpactBurst', {
            x: target.position.x,
            y: target.position.y,
            z: target.position.z,
          });

          target.position.set(3 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 12, 1, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 8);
          break;
        }
      }
    }

    if (this.statusBeacon) {
      this.statusBeacon.position.y = 2.5 + bob(this.time, 2.2, 0.1);
      this.statusBeacon.rotation.y += dt * 1.5;
      const sm = this.statusBeacon.material as THREE.MeshPhongMaterial & { emissiveIntensity?: number };
      if ('emissiveIntensity' in sm) sm.emissiveIntensity = glowPulse(this.time, this.fireActive ? 1.3 : 0.9, 0.4, 5);
      const c = this.fireActive ? PALETTE.neonYellow : (this.score > 0 && this.score % 5 === 0 ? PALETTE.gold : PALETTE.neonOrange);
      sm.color?.setHex?.(c);
      (sm as any).emissive?.setHex?.(c);
    }

    // Retire spent emitters and advance the live ones.
    this.vfx?.update(dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.dragon) { ctx.scene?.remove(this.dragon); this.dragon = null; }
    if (this.fire) { ctx.scene?.remove(this.fire); this.fire = null; }
    if (this.statusBeacon) { ctx.scene?.remove(this.statusBeacon); this.statusBeacon = null; }
    for (const target of this.targets) ctx.scene?.remove(target);
    this.targets = [];
    // Emitters were added to ctx.scene, so they leave with the group even if
    // clear() never runs; clearing here disposes their geometry/material too.
    this.vfx?.clear();
    this.vfx = null;
  }
}
