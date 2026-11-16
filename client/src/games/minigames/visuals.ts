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

/** Vibrant game color palette (arcade/GBA-inspired high contrast). */
export const PALETTE = {
  neonPink: 0xff3fb4,
  neonCyan: 0x24e0ff,
  neonYellow: 0xffe34d,
  neonGreen: 0x39ff88,
  neonOrange: 0xff9f1c,
  neonRed: 0xff4d5a,
  neonPurple: 0x9d6cff,
  deepBlack: 0x0b1020,
  slateGray: 0x4a5568,
  gold: 0xffd166,
  silver: 0xd8dee9,
  bronze: 0xd97706,
  ink: 0x101820,
  cream: 0xfff4d6,
  sky: 0x7dd3fc,
  lime: 0xb7ff4a,
  magenta: 0xff2ea6,
  uiBlue: 0x2b6cb0,
  uiGreen: 0x2f855a,
  uiRed: 0xc53030,
};

/** Create a crisp retro-style material (flat lambert, optional emissive tint). */
export function retroMat(color: number, emissive?: number, emissiveIntensity = 0.15): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({
    color,
    flatShading: true,
    emissive: new THREE.Color(emissive ?? 0x000000),
    emissiveIntensity,
  });
}

/** Add a subtle outline shell for a mesh (GBA/cartoon readability). Caller must manage disposal/scene. */
export function createOutlineShell(mesh: THREE.Mesh, color = PALETTE.ink, scale = 1.06): THREE.Mesh | null {
  if (!mesh.geometry) return null;
  const mat = new THREE.MeshBasicMaterial({ color, side: THREE.BackSide });
  const shell = new THREE.Mesh(mesh.geometry, mat);
  shell.position.copy(mesh.position);
  shell.quaternion.copy(mesh.quaternion);
  shell.scale.copy(mesh.scale).multiplyScalar(scale);
  shell.renderOrder = (mesh.renderOrder ?? 0) - 1;
  return shell;
}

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

const rnd = (): number => ((globalThis as any).Engine?.random?.next?.() ?? Math.random());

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
  for (let i = 0; i < count; i++) {
    const m = new THREE.Mesh(geo, mat(color));
    m.position.set(cx, cy, cz);
    m.userData = {
      vx: (rnd() - 0.5) * 4,
      vy: (rnd() - 0.5) * 4,
      vz: (rnd() - 0.5) * 4,
      life: 1,
    };
    meshes.push(m);
  }
  return { meshes, geo };
}

/** Spawn a larger, more energetic burst for impacts/wins. */
export function bigBurst(
  cx: number,
  cy: number,
  cz: number,
  color: number,
  count = 16,
): { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry } {
  const meshes: THREE.Mesh[] = [];
  const geo = new THREE.SphereGeometry(0.16, 6, 6);
  for (let i = 0; i < count; i++) {
    const m = new THREE.Mesh(geo, glowMaterial(color, 1.2));
    m.position.set(cx, cy, cz);
    const speed = 2 + rnd() * 5;
    const a = rnd() * Math.PI * 2;
    const e = (rnd() - 0.3) * Math.PI;
    m.userData = {
      vx: Math.cos(a) * Math.cos(e) * speed,
      vy: Math.sin(e) * speed + 1.5,
      vz: Math.sin(a) * Math.cos(e) * speed,
      life: 1 + rnd() * 0.5,
    };
    meshes.push(m);
  }
  return { meshes, geo };
}

/** Create a pulsing emissive ring marker. */
export function ringMarker(color: number, inner = 0.4, outer = 0.55): THREE.Mesh {
  const geo = new THREE.RingGeometry(inner, outer, 24);
  const m = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geo, m);
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}

/** Oscillating emissive intensity helper for phong materials. */
export function glowPulse(time: number, base = 1, amp = 0.6, speed = 4): number {
  return base + Math.sin(time * speed) * amp;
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
      const mat = m.material;
      if (Array.isArray(mat)) mat.forEach((m2) => m2.dispose());
      else mat.dispose();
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
