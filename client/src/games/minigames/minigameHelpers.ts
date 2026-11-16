/**
 * 2-systems/minigames/minigameHelpers.ts
 * Shared helpers for building minigames that look like real games.
 *
 * The MinigameStage (4-runtime/ui/MinigameStage.ts) already provides:
 *   - Camera auto-framing to all content
 *   - Key + fill point lights
 *   - Apron floor with distance fade
 *   - Sky dome
 *   - Layer isolation
 *
 * Games must NOT build their own lights or floors — the stage owns those.
 * Games should build content only: models, props, enemies, UI overlays.
 */

import * as THREE from 'three';
import { createBestAvailableInstance } from '../../2-systems/gameplay/systems/assets/GltfModelCache';
import { PALETTE, mat, glowMaterial, ghostMat, bob, pulse, spin, burst, bigBurst, updateBurst, flash } from './visuals';
import type { TeardownTarget } from '@engine/0-foundation/public-api';
import type { MinigameContext } from './types';

/** Spawn a registered model by key, with a primitive fallback. Returns the mesh/group. */
export function spawnModel(
  key: string,
  fallback: () => THREE.Object3D,
  position?: { x: number; y: number; z: number },
  scale?: number,
): THREE.Object3D {
  const model = createBestAvailableInstance(key);
  if (model) {
    if (scale) model.scale.setScalar(scale);
    if (position) model.position.set(position.x, position.y, position.z);
    return model;
  }
  const fb = fallback();
  if (position) fb.position.set(position.x, position.y, position.z);
  return fb;
}

/** Spawn a model as a THREE.Mesh (for single-mesh fallbacks). */
export function spawnMesh(
  key: string,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  position?: { x: number; y: number; z: number },
  scale?: number,
): THREE.Mesh {
  const model = createBestAvailableInstance(key);
  if (model && (model as THREE.Mesh).isMesh) {
    const m = model as THREE.Mesh;
    if (scale) m.scale.setScalar(scale);
    if (position) m.position.set(position.x, position.y, position.z);
    return m;
  }
  const m = new THREE.Mesh(geometry, material);
  if (scale) m.scale.setScalar(scale);
  if (position) m.position.set(position.x, position.y, position.z);
  return m;
}

/** Aurelia-style health bar: background + left-anchored green fill sprite above a target. */
export class HealthBar {
  private bg!: THREE.Sprite;
  private fill!: THREE.Sprite;
  private readonly barW: number;
  private readonly barH: number;
  private readonly offsetY: number;
  private maxHealth: number;
  private health: number;
  private target: THREE.Object3D | null = null;

  constructor(
    scene: THREE.Group | null,
    barW = 1.6,
    barH = 0.18,
    offsetY = 2.6,
    maxHealth = 10,
    health = 10,
  ) {
    this.barW = barW;
    this.barH = barH;
    this.offsetY = offsetY;
    this.maxHealth = maxHealth;
    this.health = health;

    if (!scene) return;
    const bgMat = new THREE.SpriteMaterial({ color: 0x111111, opacity: 0.8, transparent: true });
    this.bg = new THREE.Sprite(bgMat);
    this.bg.scale.set(barW, barH, 1);
    this.bg.renderOrder = 901;
    scene.add(this.bg);

    const fillMat = new THREE.SpriteMaterial({ color: PALETTE.neonGreen });
    this.fill = new THREE.Sprite(fillMat);
    this.fill.center.set(0, 0.5); // left-anchored: shrinks from right edge
    this.fill.scale.set(barW, barH, 1);
    this.fill.position.set(-barW * 0.5, offsetY, 0);
    this.fill.renderOrder = 902;
    scene.add(this.fill);

    this._update();
  }

  setTarget(target: THREE.Object3D): void {
    this.target = target;
  }

  setHealth(health: number): void {
    this.health = Math.max(0, Math.min(this.maxHealth, health));
    this._update();
  }

  setMaxHealth(maxHealth: number): void {
    this.maxHealth = maxHealth;
    if (this.health > maxHealth) this.health = maxHealth;
    this._update();
  }

  getHealth(): number { return this.health; }
  getMaxHealth(): number { return this.maxHealth; }

  getTeardownTargets(): readonly THREE.Material[] {
    return [this.bg.material, this.fill.material];
  }

  private _update(): void {
    const ratio = this.health / this.maxHealth;
    this.fill.scale.set(Math.max(0, ratio) * this.barW, this.barH, 1);
  }

  update(dt: number): void {
    if (!this.target) return;
    this.bg.position.copy(this.target.position);
    this.bg.position.y = this.offsetY + bob(Date.now() * 0.001, 2, 0.05);
    this.fill.position.copy(this.bg.position);
  }

  dispose(scene: THREE.Group | null): void {
    scene?.remove(this.bg);
    scene?.remove(this.fill);
    (this.bg.material as THREE.SpriteMaterial).dispose();
    (this.fill.material as THREE.SpriteMaterial).dispose();
  }
}

/** Simple particle burst at a position. Returns meshes to track. */
export function spawnBurst(
  scene: THREE.Group | null,
  x: number, y: number, z: number,
  color: number,
  count = 8,
): { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry } {
  const { meshes, geo } = burst(x, y, z, color, count);
  for (const m of meshes) scene?.add(m);
  return { meshes, geo };
}

/** Larger, more energetic burst for impacts, milestones, wins/losses. */
export function spawnBigBurst(
  scene: THREE.Group | null,
  x: number, y: number, z: number,
  color: number,
  count = 16,
): { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry } {
  const { meshes, geo } = bigBurst(x, y, z, color, count);
  for (const m of meshes) scene?.add(m);
  return { meshes, geo };
}

/** Update all bursts; remove dead ones. Returns false when all dead. */
export function updateBursts(
  scene: THREE.Group | null,
  entries: { meshes: THREE.Mesh[]; geo: THREE.BufferGeometry }[],
  dt: number,
): boolean {
  let anyAlive = false;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    const alive = updateBurst(e.meshes, dt, scene);
    if (!alive) {
      scene?.remove(...e.meshes);
      entries.splice(i, 1);
    } else {
      anyAlive = true;
    }
  }
  return anyAlive;
}

/** Teardown helper: remove all objects from scene and dispose materials/geometries. */
export function disposeGroupObjects(scene: THREE.Group | null, objects: THREE.Object3D[]): void {
  for (const obj of objects) scene?.remove(obj);
  objects.length = 0;
}

/** Simple in-scene status beacon (GBA-like readable state indicator). */
export function createStatusBeacon(color: number, size = 0.35): THREE.Mesh {
  const geo = new THREE.OctahedronGeometry(size, 0);
  const m = glowMaterial(color, 1.1);
  return new THREE.Mesh(geo, m);
}

/** Create a floating banner panel (colored slab) for objective/win/lose feedback. */
export function createBannerPanel(width = 4.2, height = 0.7, color = PALETTE.uiBlue): THREE.Mesh {
  const geo = new THREE.BoxGeometry(width, height, 0.12);
  const m = new THREE.MeshLambertMaterial({ color, flatShading: true, emissive: new THREE.Color(color), emissiveIntensity: 0.12 });
  return new THREE.Mesh(geo, m);
}
