/**
 * 2-systems/render/effects/HitFlashEffect.ts
 * Hit flash effect - flashes a material emissive then fades.
 *
 * Used by: Silver Sword (sword hit), Slashers (enemy hit), Billy Bob (target hit),
 * Dedant (sugar collect), and more.
 */

import * as THREE from 'three';

export interface HitFlashConfig {
  color?: number;
  intensity?: number;
  duration?: number;
  fadeSpeed?: number;
}

export class HitFlashEffect {
  private material: THREE.MeshPhongMaterial;
  private active = false;
  private remaining = 0;
  private readonly config: Required<HitFlashConfig>;

  constructor(material: THREE.MeshPhongMaterial, config: HitFlashConfig = {}) {
    this.material = material;
    this.config = {
      color: config.color ?? 0xffffff,
      intensity: config.intensity ?? 3,
      duration: config.duration ?? 0.15,
      fadeSpeed: config.fadeSpeed ?? 8,
    };
  }

  trigger(): void {
    this.active = true;
    this.remaining = this.config.duration;
    this.material.emissive.setHex(this.config.color);
    this.material.emissiveIntensity = this.config.intensity;
  }

  update(dt: number): void {
    if (!this.active) return;
    this.remaining -= dt;
    if (this.remaining <= 0) {
      this.active = false;
      this.material.emissiveIntensity = 0;
    } else {
      const t = this.remaining / this.config.duration;
      this.material.emissiveIntensity = this.config.intensity * t;
    }
  }

  isActive(): boolean {
    return this.active;
  }

  destroy(): void {
    this.material.emissiveIntensity = 0;
    this.active = false;
  }
}
