/**
 * 2-systems/minigames/demos/VoidDodgerDemo.ts
 * Tech demo: dodge falling boxes. Move with the arrow keys; a hit ends the run.
 *
 * Registers all geometries/materials with the context teardown registry so the
 * harness disposes them on swap. Removes its meshes from the scene graph on
 * teardown; the harness strips its input listener and disposes GPU resources.
 */

import * as THREE from 'three';
import { minigameId, type Minigame, type MinigameContext } from '../types';

const OBSTACLE_COUNT = 6;
const SPAWN_Y = 6;
const DESPAWN_Y = -3;
const FALL_SPEED = 4;
const MOVE_SPEED = 6;

interface Obstacle {
  mesh: THREE.Mesh;
  geometry: THREE.BoxGeometry;
  material: THREE.MeshLambertMaterial;
}

export class VoidDodgerDemo implements Minigame {
  readonly id = minigameId('void_dodger');

  public player: THREE.Mesh | null = null;
  public playerGeometry: THREE.BoxGeometry | null = null;
  public playerMaterial: THREE.MeshLambertMaterial | null = null;
  private obstacles: Obstacle[] = [];
  private moveX = 0;
  private gameOver = false;

  setup(ctx: MinigameContext): void {
    this.playerGeometry = new THREE.BoxGeometry(0.5, 0.5, 0.5);
    this.playerMaterial = new THREE.MeshLambertMaterial({ color: 0x00aa00 });
    this.player = new THREE.Mesh(this.playerGeometry, this.playerMaterial);
    this.player.position.set(0, 0.35, 0);
    ctx.scene.add(this.player);
    ctx.registerTeardown(this.playerGeometry);
    ctx.registerTeardown(this.playerMaterial);

    for (let i = 0; i < OBSTACLE_COUNT; i++) {
      this.spawnObstacle(ctx, i / OBSTACLE_COUNT);
    }

    ctx.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowLeft') this.moveX = -1;
      else if (event.key === 'ArrowRight') this.moveX = 1;
    });
    ctx.addEventListener('keyup', (event) => {
      if (event.key === 'ArrowLeft' && this.moveX < 0) this.moveX = 0;
      else if (event.key === 'ArrowRight' && this.moveX > 0) this.moveX = 0;
    });
  }

  tick(ctx: MinigameContext, dt: number): void {
    if (this.gameOver || !this.player) return;

    const player = this.player;
    player.position.x += this.moveX * MOVE_SPEED * dt;
    player.position.x = Math.min(Math.max(player.position.x, -4), 4);

    const playerBox = new THREE.Box3().setFromObject(player);
    for (const obstacle of this.obstacles) {
      const mesh = obstacle.mesh;
      mesh.position.y -= FALL_SPEED * dt;
      if (mesh.position.y < DESPAWN_Y) {
        mesh.position.y = SPAWN_Y;
        mesh.position.x = (Engine.random.next() * 2 - 1) * 8;
      }
      if (new THREE.Box3().setFromObject(mesh).intersectsBox(playerBox)) {
        this.gameOver = true;
      }
    }
  }

  
  /** Score earned in the current session. */
  getScore(): number {
    return 0;
  }
  teardown(ctx: MinigameContext): void {
    if (this.player) {
      ctx.scene.remove(this.player);
      this.player = null;
    }
    for (const obstacle of this.obstacles) {
      ctx.scene.remove(obstacle.mesh);
    }
    this.obstacles = [];
    // geometries/materials are disposed by the harness teardown registry
  }

  private spawnObstacle(ctx: MinigameContext, offset: number): void {
    const geometry = new THREE.BoxGeometry(0.7, 0.7, 0.7);
    const material = new THREE.MeshLambertMaterial({ color: 0xaa0000 });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set((Engine.random.next() * 2 - 1) * 8, SPAWN_Y + offset * 3, 0);
    ctx.scene.add(mesh);
    ctx.registerTeardown(geometry);
    ctx.registerTeardown(material);
    this.obstacles.push({ mesh, geometry, material });
  }
}
