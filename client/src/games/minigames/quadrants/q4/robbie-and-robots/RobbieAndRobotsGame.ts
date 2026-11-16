/**
 * 2-systems/minigames/quadrants/q4/robbie-and-robots/RobbieAndRobotsGame.ts
 * Game 51 â€” Robbie and the Robots. Collect batteries, avoid robots.
 * Move: arrows/WASD.
 *
 * Upgraded: actual models, environment props, hit feedback.
 * MinigameStage provides camera, lights, floor and sky â€” this game builds
 * content only.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../../../types';
import { PALETTE, mat, glowMaterial, bob, pulse, spin } from '../../../visuals';
import { createBestAvailableInstance } from '../../../../../2-systems/gameplay/systems/assets/GltfModelCache';
import { spawnBurst, updateBursts } from '../../../minigameHelpers';
import { PatrolHazard } from '../../../../../2-systems/gameplay/systems/ai/PatrolHazard';

export class RobbieAndRobotsGame implements Minigame {
  readonly id = minigameId('q4_robbie_and_robots');

  private scene: THREE.Group | null = null;
  private robbie: THREE.Object3D | null = null;
  private batteries: THREE.Object3D[] = [];
  private robots: THREE.Object3D[] = [];
  private score = 0;
  private time = 0;
  private burstEntries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[] = [];
  private patrolHazard: PatrolHazard | null = null;

  setup(ctx: MinigameContext): void {
    this.scene = ctx.scene;
    this.robbie = null;
    this.batteries = [];
    this.robots = [];
    this.score = 0;
    this.time = 0;
    this.burstEntries = [];
    this.patrolHazard = null;

    // â”€â”€ Environment: trees around the arena â”€â”€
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

    // â”€â”€ Rocks â”€â”€
    for (let i = 0; i < 8; i++) {
      const rock = createBestAvailableInstance('model_rock_large');
      if (rock) {
        rock.position.set((((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 28, 0.2, (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * 28);
        rock.scale.setScalar(0.5 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 0.6);
        ctx.scene.add(rock);
        ctx.registerTeardown(() => ctx.scene?.remove(rock));
      }
    }

    // â”€â”€ Robbie: player avatar model â”€â”€
    const robbieModel = createBestAvailableInstance('model_player_avatar');
    if (robbieModel) {
      robbieModel.position.set(0, 0.6, 0);
      robbieModel.scale.setScalar(0.8);
      this.robbie = robbieModel;
      ctx.scene.add(this.robbie);
      ctx.registerTeardown(() => ctx.scene?.remove(this.robbie!));
    } else {
      const rGeo = new THREE.CapsuleGeometry(0.3, 0.9, 4, 8);
      const rMat = glowMaterial(PALETTE.neonCyan, 1.2);
      this.robbie = new THREE.Mesh(rGeo, rMat);
      this.robbie.position.set(0, 0.6, 0);
      ctx.scene.add(this.robbie);
      ctx.registerTeardown(rGeo);
      ctx.registerTeardown(rMat);
    }

    this.patrolHazard = new PatrolHazard({
      waypoints: [
        { x: -6, y: 0.5, z: -6 },
        { x: 6, y: 0.5, z: -6 },
        { x: 6, y: 0.5, z: 6 },
        { x: -6, y: 0.5, z: 6 },
      ],
      speed: 2.0,
      waypointJitter: 0.5,
      loop: true,
      random: () => ((globalThis as any).Engine?.random?.next?.() ?? Math.random()),
    });

    // â”€â”€ Batteries: tiki witchdoctor models â”€â”€
    for (let i = 0; i < 8; i++) {
      const battery = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (battery) {
        battery.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.3, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        battery.scale.setScalar(0.3);
        ctx.scene.add(battery);
        ctx.registerTeardown(() => ctx.scene?.remove(battery));
        this.batteries.push(battery);
      } else {
        const bGeo = new THREE.CylinderGeometry(0.2, 0.2, 0.5, 8);
        const bMat = glowMaterial(PALETTE.neonYellow, 1);
        const battery = new THREE.Mesh(bGeo, bMat);
        battery.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.3, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        ctx.scene.add(battery);
        ctx.registerTeardown(bGeo);
        ctx.registerTeardown(bMat);
        this.batteries.push(battery);
      }
    }
    // â”€â”€ Robots: tiki witchdoctor models â”€â”€
    for (let i = 0; i < 5; i++) {
      const robot = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
      if (robot) {
        robot.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.5, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        robot.scale.setScalar(0.6);
        ctx.scene.add(robot);
        ctx.registerTeardown(() => ctx.scene?.remove(robot));
        this.robots.push(robot);
      } else {
        const roGeo = new THREE.BoxGeometry(0.5, 0.8, 0.5);
        const roMat = mat(PALETTE.neonRed);
        const robot = new THREE.Mesh(roGeo, roMat);
        robot.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.5, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
        ctx.scene.add(robot);
        ctx.registerTeardown(roGeo);
        ctx.registerTeardown(roMat);
        this.robots.push(robot);
      }
    }
  }

  tick(ctx: MinigameContext, dt: number, input?: { keys: ReadonlySet<string>; pointerDown: boolean }): void {
    this.time += dt;
    const keys = input?.keys ?? new Set<string>();

    if (this.robbie) {
      const left = keys.has('ArrowLeft') || keys.has('KeyA');
      const right = keys.has('ArrowRight') || keys.has('KeyD');
      const up = keys.has('ArrowUp') || keys.has('KeyW');
      const down = keys.has('ArrowDown') || keys.has('KeyS');
      this.robbie.position.x += ((right ? 1 : 0) - (left ? 1 : 0)) * 5 * dt;
      this.robbie.position.z += ((down ? 1 : 0) - (up ? 1 : 0)) * 5 * dt;
      this.robbie.position.x = Math.min(Math.max(this.robbie.position.x, -8), 8);
      this.robbie.position.z = Math.min(Math.max(this.robbie.position.z, -8), 8);
      this.robbie.position.y = 0.6 + bob(this.time, 3, 0.08);
      spin(this.robbie, dt, 1.5);
    }

    const rbox = new THREE.Box3().setFromObject(this.robbie!);
    for (let i = this.batteries.length - 1; i >= 0; i--) {
      const b = this.batteries[i];
      spin(b, dt, 2);
      b.position.y = 0.3 + Math.sin(this.time + i) * 0.1;
      if (rbox.intersectsBox(new THREE.Box3().setFromObject(b))) {
        this.scene?.remove(b);
        this.batteries.splice(i, 1);
        this.score += 2;
        // Hit feedback: particle burst
        const { meshes, geo } = spawnBurst(
          ctx.scene,
          b.position.x,
          b.position.y,
          b.position.z,
          PALETTE.neonYellow,
          8,
        );
        this.burstEntries.push({ meshes, geo });

        const nb = createBestAvailableInstance('model_enemy_tiki_witchdoctor');
        if (nb) {
          nb.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.3, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
          nb.scale.setScalar(0.3);
          ctx.scene.add(nb);
          ctx.registerTeardown(() => ctx.scene?.remove(nb));
          this.batteries.push(nb);
        } else {
          const bGeo = new THREE.CylinderGeometry(0.2, 0.2, 0.5, 8);
          const bMat = glowMaterial(PALETTE.neonYellow, 1);
          const nb = new THREE.Mesh(bGeo, bMat);
          nb.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.3, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
          ctx.scene.add(nb);
          ctx.registerTeardown(bGeo);
          ctx.registerTeardown(bMat);
          this.batteries.push(nb);
        }
      }
    }
    for (const ro of this.robots) {
      spin(ro, dt, 0.8);
      const patrolPos = this.patrolHazard?.step(dt);
      if (patrolPos) {
        ro.position.set(patrolPos.x, 0.5, patrolPos.z);
      }
      ro.position.x += (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * dt;
      ro.position.z += (((globalThis as any).Engine?.random?.next?.() ?? Math.random()) - 0.5) * dt;
      if (rbox.intersectsBox(new THREE.Box3().setFromObject(ro))) {
        this.score = Math.max(0, this.score - 1);
        ro.position.set(-8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16, 0.5, -8 + ((globalThis as any).Engine?.random?.next?.() ?? Math.random()) * 16);
      }
    }

    // Particle burst updates.
    updateBursts(this.scene, this.burstEntries, dt);
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return this.score;
  }
  teardown(ctx: MinigameContext): void {
    if (this.robbie) { ctx.scene?.remove(this.robbie); this.robbie = null; }
    for (const b of this.batteries) ctx.scene?.remove(b);
    for (const ro of this.robots) ctx.scene?.remove(ro);
    this.batteries = [];
    this.robots = [];
    for (const e of this.burstEntries) ctx.scene?.remove(...e.meshes);
    this.burstEntries = [];
  }
}
