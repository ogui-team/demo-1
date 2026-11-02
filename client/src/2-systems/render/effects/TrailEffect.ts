/**
 * 2-systems/render/effects/TrailEffect.ts
 * Trail effect - leaves a fading particle trail behind a moving object.
 *
 * Used by: Star Evil (ship trail), Thrusters (afterburner), Chill Out (ice trail),
 * Sharks (water wake), Space Dreams (star trail), Streemerz (paint trail),
 * Meong (snake trail), Billy Bob (lasso trail), Ninja Assault (slash trail),
 * Robbie and the Robots (battery glow trail), and more.
 *
 * The trail is a pool of short-lived particles spawned at the owner's position
 * each frame. Each particle fades out and shrinks over its lifetime.
 */

import * as THREE from 'three';
import { PALETTE, mat } from '../../../2-systems/minigames/visuals';

interface TrailParticle {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
  vx: number;
  vy: number;
  vz: number;
}

export interface TrailEffectConfig {
  color?: number;
  countPerFrame?: number;
  maxLife?: number;
  speed?: number;
  size?: number;
  spread?: number;
  gravity?: number;
}

export class TrailEffect {
  private scene: THREE.Group | null = null;
  private particles: TrailParticle[] = [];
  private readonly config: Required<TrailEffectConfig>;
  private readonly geo: THREE.BufferGeometry;
  private readonly mat: THREE.Material;
  private emitTimer = 0;

  constructor(scene: THREE.Group | null, config: TrailEffectConfig = {}) {
    this.scene = scene;
    this.config = {
      color: config.color ?? PALETTE.neonCyan,
      countPerFrame: config.countPerFrame ?? 3,
      maxLife: config.maxLife ?? 0.4,
      speed: config.speed ?? 2,
      size: config.size ?? 0.15,
      spread: config.spread ?? 0.1,
      gravity: config.gravity ?? 0,
    };

    this.geo = new THREE.SphereGeometry(this.config.size, 6, 6);
    this.mat = new THREE.MeshLambertMaterial({ color: this.config.color, flatShading: true });
  }

  emit(x: number, y: number, z: number, vx = 0, vy = 0, vz = 0): void {
    if (!this.scene) return;
    const count = Math.floor(this.config.countPerFrame);
    for (let i = 0; i < count; i++) {
      const m = new THREE.Mesh(this.geo, this.mat);
      m.position.set(x, y, z);
      m.scale.setScalar(1);
      this.scene.add(m);
      this.particles.push({
        mesh: m,
        life: this.config.maxLife,
        maxLife: this.config.maxLife,
        vx: vx + (Math.random() - 0.5) * this.config.spread,
        vy: vy + (Math.random() - 0.5) * this.config.spread,
        vz: vz + (Math.random() - 0.5) * this.config.spread,
      });
    }
  }

  update(dt: number): void {
    if (!this.scene) return;
    this.emitTimer += dt;

    // Emit new particles
    const emitInterval = 1 / Math.max(1, this.config.countPerFrame);
    while (this.emitTimer >= emitInterval) {
      this.emitTimer -= emitInterval;
    }

    // Update existing particles
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      p.mesh.position.y += this.config.gravity * dt;
      const t = 1 - p.life / p.maxLife;
      p.mesh.scale.setScalar(1 - t);
      (p.mesh.material as THREE.MeshLambertMaterial).opacity = 1 - t;
      if (p.life <= 0) {
        this.scene.remove(p.mesh);
        this.particles.splice(i, 1);
      }
    }
  }

  setColor(color: number): void {
    (this.mat as THREE.MeshLambertMaterial).color.setHex(color);
  }

  destroy(): void {
    if (!this.scene) return;
    for (const p of this.particles) {
      this.scene.remove(p.mesh);
    }
    this.particles = [];
    this.geo.dispose();
    this.mat.dispose();
  }
}
