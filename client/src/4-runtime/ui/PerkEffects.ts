/**
 * PerkEffects — pooled transient VFX for server-fired perks (G3-T3).
 *
 * The server executes perk math and broadcasts PERK_TRIGGERED; this file
 * only draws. Pools are FIXED-size (arcs and bursts created once, reused,
 * hidden on expiry) — no per-trigger allocation, no leaked helpers:
 * chain-lightning arcs jitter mid-points into a preallocated position
 * buffer, frost bursts expand-and-fade a shared ring geometry.
 *
 * Dash-boots and vampiric triggers have no world-space geometry of their
 * own; the director re-emits those on the game bus for FeelLayer/audio
 * hooks. This file draws only arc/burst perks.
 */

import * as THREE from 'three';
import type { PerkTriggeredEvent } from '@shared/contracts';

const ARC_COUNT = 4;
const ARC_POINTS = 8;
const ARC_LIFETIME_MS = 260;
const BURST_COUNT = 4;
const BURST_LIFETIME_MS = 450;

interface ArcSlot {
  line: THREE.Line;
  material: THREE.LineBasicMaterial;
  positions: THREE.BufferAttribute;
  expiresAt: number;
}

interface BurstSlot {
  ring: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  expiresAt: number;
}

export class PerkEffects {
  private readonly arcs: ArcSlot[] = [];
  private readonly bursts: BurstSlot[] = [];
  private ringGeometry: THREE.RingGeometry | null = null;
  private arcCursor = 0;
  private burstCursor = 0;
  private disposed = false;

  constructor(private readonly getScene: () => THREE.Object3D | null) {
    const scene = this.getScene();
    if (!scene) return;
    for (let i = 0; i < ARC_COUNT; i++) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute(
        'position',
        new THREE.BufferAttribute(new Float32Array(ARC_POINTS * 3), 3).setUsage(THREE.DynamicDrawUsage),
      );
      const material = new THREE.LineBasicMaterial({
        color: 0x7fd8ff, transparent: true, opacity: 0, depthWrite: false,
      });
      const line = new THREE.Line(geometry, material);
      line.visible = false;
      line.frustumCulled = false;
      scene.add(line);
      this.arcs.push({
        line,
        material,
        positions: geometry.getAttribute('position') as THREE.BufferAttribute,
        expiresAt: 0,
      });
    }
    const ringGeometry = new THREE.RingGeometry(0.6, 1, 28);
    this.ringGeometry = ringGeometry;
    for (let i = 0; i < BURST_COUNT; i++) {
      const material = new THREE.MeshBasicMaterial({
        color: 0x9fe8ff, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide,
      });
      const ring = new THREE.Mesh(ringGeometry, material);
      ring.rotation.x = -Math.PI / 2;
      ring.visible = false;
      scene.add(ring);
      this.bursts.push({ ring, material, expiresAt: 0 });
    }
  }

  trigger(payload: PerkTriggeredEvent): void {
    if (this.disposed) return;
    const now = performance.now();
    if (payload.perkId === 'chain_lightning') {
      const slot = this.arcs[this.arcCursor % this.arcs.length];
      this.arcCursor += 1;
      if (!slot) return;
      for (let i = 0; i < ARC_POINTS; i++) {
        const t = i / (ARC_POINTS - 1);
        const jitter = i === 0 || i === ARC_POINTS - 1 ? 0 : (Math.random() - 0.5) * 0.7;
        slot.positions.setXYZ(
          i,
          payload.x + (payload.x2 - payload.x) * t,
          payload.y + (payload.y2 - payload.y) * t + 0.4 + jitter,
          payload.z + (payload.z2 - payload.z) * t + jitter,
        );
      }
      slot.positions.needsUpdate = true;
      slot.material.opacity = 0.95;
      slot.line.visible = true;
      slot.expiresAt = now + ARC_LIFETIME_MS;
    } else if (payload.perkId === 'frost_nova') {
      const slot = this.bursts[this.burstCursor % this.bursts.length];
      this.burstCursor += 1;
      if (!slot) return;
      slot.ring.position.set(payload.x, payload.y + 0.3, payload.z);
      slot.ring.scale.setScalar(0.5);
      slot.material.opacity = 0.85;
      slot.ring.visible = true;
      slot.expiresAt = now + BURST_LIFETIME_MS;
    }
  }

  /** Fade/expire pooled effects. Transform+opacity writes only. */
  update(): void {
    if (this.disposed) return;
    const now = performance.now();
    for (const slot of this.arcs) {
      if (!slot.line.visible) continue;
      const remaining = slot.expiresAt - now;
      if (remaining <= 0) {
        slot.line.visible = false;
        slot.material.opacity = 0;
      } else {
        slot.material.opacity = 0.95 * (remaining / ARC_LIFETIME_MS);
      }
    }
    for (const slot of this.bursts) {
      if (!slot.ring.visible) continue;
      const remaining = slot.expiresAt - now;
      if (remaining <= 0) {
        slot.ring.visible = false;
        slot.material.opacity = 0;
      } else {
        const t = 1 - remaining / BURST_LIFETIME_MS;
        slot.ring.scale.setScalar(0.5 + t * 4.5);
        slot.material.opacity = 0.85 * (1 - t);
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const slot of this.arcs) {
      slot.line.removeFromParent();
      slot.line.geometry.dispose();
      slot.material.dispose();
    }
    this.arcs.length = 0;
    for (const slot of this.bursts) {
      slot.ring.removeFromParent();
      slot.material.dispose();
    }
    this.bursts.length = 0;
    this.ringGeometry?.dispose();
  }
}
