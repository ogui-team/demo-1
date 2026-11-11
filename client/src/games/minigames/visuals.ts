/**
 * MinigameVisuals — shared procedural visual helpers for all 52 minigames.
 *
 * Provides vibrant color palettes, emissive glow materials, pulsing/bobbing
 * animation helpers, and particle burst spawning. Every helper returns objects
 * the caller must register via ctx.registerTeardown() (Doctrine #10).
 *
 * All visuals use MeshLambertMaterial + flatShading per engine doctrine,
 * with MeshPhongMaterial reserved for hit-flash / emissive exceptions.
 */

import * as THREE from 'three';

/** Vibrant game color palette. */
export const PALETTE = {
  neonPink: 0xff00ff,
  neonCyan: 0x00ffff,
  neonYellow: 0xffff00,
  neonGreen: 0x00ff00,
  neonOrange: 0xff8c00,
  neonRed: 0xff0000,
  neonPurple: 0x8a2be2,
  deepBlack: 0x111111,
  slateGray: 0x555555,
  gold: 0xffd700,
  silver: 0xc0c0c0,
  bronze: 0xcd7f32,
};

/** Create a glow (emissive) material — Phong exception for hit-flash. */
export function glowMaterial(color: number, intensity = 1): THREE.Material {
  return new THREE.MeshPhongMaterial({
    color,
    emissive: color,
    emissiveIntensity: intensity,
    shininess: 60,
  });
}

/** Create a structural (lambert) material. */
export function mat(color: number, flat = true): THREE.Material {
  return new THREE.MeshLambertMaterial({ color, flatShading: flat });
}

/** Create a transparent material for ghosts / trails / energy. */
export function ghostMat(color: number, opacity = 0.4): THREE.Material {
  return new THREE.MeshLambertMaterial({ color, transparent: true, opacity });
}

/** Bob a mesh up/down over time. Returns the y offset. */
export function bob(time: number, speed = 2, amplitude = 0.15): number {
  return Math.sin(time * speed) * amplitude;
}

/** Pulse scale over time. Returns scalar 0.85..1.15. */
export function pulse(time: number, speed = 3, min = 0.85, max = 1.15): number {
  const s = (Math.sin(time * speed) + 1) / 2;
  return min + s * (max - min);
}

/** Spin a mesh around Y over time. */
export function spin(object: THREE.Object3D, dt: number, speed = 2): void {
  object.rotation.y += speed * dt;
}

/** Spawn a particle burst at a position. Returns the particle meshes. */
export function burst(
  cx: number,
  cy: number,
  cz: number,
  color: number,
  count = 8,
): { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry } {
  const meshes: THREE.Mesh[] = [];
  const geo = new THREE.SphereGeometry(0.12, 6, 6);
  const rand = (globalThis as unknown as { Engine?: { random?: { next?: () => number } } }).Engine?.random?.next;
  const next = typeof rand === 'function' ? () => rand.call((globalThis as any).Engine.random) : () => Math.random();
  for (let i = 0; i < count; i++) {
    const m = new THREE.Mesh(geo, mat(color));
    m.position.set(cx, cy, cz);
    m.userData = {
      vx: (next() - 0.5) * 4,
      vy: (next() - 0.5) * 4,
      vz: (next() - 0.5) * 4,
      life: 1,
    };
    meshes.push(m);
  }
  return { meshes, geo };
}

/** Update burst particles; returns false when all dead. */
export function updateBurst(
  meshes: THREE.Mesh[],
  dt: number,
  scene: THREE.Group | null,
): boolean {
  let alive = false;
  for (let i = meshes.length - 1; i >= 0; i--) {
    const m = meshes[i];
    const ud = m.userData as { vx: number; vy: number; vz: number; life: number };
    m.position.x += ud.vx * dt;
    m.position.y += ud.vy * dt;
    m.position.z += ud.vz * dt;
    m.scale.setScalar(ud.life);
    ud.life -= dt * 2;
    if (ud.life <= 0) {
      scene?.remove(m);
      meshes.splice(i, 1);
    } else {
      alive = true;
    }
  }
  return alive;
}

/** Flash a material emissive then fade. */
export function flash(mat: THREE.MeshPhongMaterial, dt: number): boolean {
  if (mat.emissiveIntensity <= 0) return false;
  mat.emissiveIntensity = Math.max(0, mat.emissiveIntensity - dt * 4);
  return mat.emissiveIntensity > 0;
}
