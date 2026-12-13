/**
 * AccentLightPool — budgeted dynamic point lights for PS2-era environments.
 *
 * Three.js forward rendering evaluates every active `PointLight` across
 * materials, and exceeding ~4–8 lights causes shader recompilations or blows
 * uniform budgets on mobile/laptops. This pool enforces a STRICT cap of 4
 * active lights in the frustum at any time.
 *
 * Strategy:
 *  - Lanterns/torches register as "candidates" with a position, colour,
 *    intensity and (optional) range.
 *  - Each frame the pool sorts candidates by (distance to camera, then
 *    luminance) and promotes only the nearest/brightest N to real
 *    `THREE.PointLight` instances.
 *  - Distant/faint candidates are NOT given real lights; callers should render
 *    them as emissive geometry + vertex colour tinting instead.
 *
 * The pool owns the lights it creates and disposes them on teardown.
 */

import * as THREE from 'three';

export const ACCENT_LIGHT_CAP = 4;

export interface AccentLightCandidate {
  id: string;
  position: THREE.Vector3;
  color: number;
  /** Legacy-domain intensity (decay=1 falloff); the pool pins decay=1 so
   *  authored values keep their meaning under physical lights (r155+). */
  intensity: number;
  distance?: number;
}

export class AccentLightPool {
  /**
   * Parent the promoted lights are attached to.
   *
   * `THREE.Object3D`, not `THREE.Scene`: the only scene operations used here
   * are `add()`/`remove()` (in `update()` and `dispose()`), which every
   * Object3D has. The engine's callers pass a Scene; a minigame passes its
   * content group (`MinigameContext.scene`), which is the whole world that
   * game renders into. Widening keeps both call sites honest instead of
   * casting at the one that is not a Scene.
   */
  private readonly scene: THREE.Object3D;
  private readonly cap: number;
  private readonly lights = new Map<string, THREE.PointLight>();
  private candidates: AccentLightCandidate[] = [];
  private cameraPosition = new THREE.Vector3();

  constructor(scene: THREE.Object3D, cap: number = ACCENT_LIGHT_CAP) {
    this.scene = scene;
    this.cap = Math.max(0, Math.min(cap, ACCENT_LIGHT_CAP));
  }

  /** Replace the candidate set for this frame. */
  setCandidates(candidates: AccentLightCandidate[]): void {
    this.candidates = candidates.slice();
  }

  /** Update the camera position used for distance sorting. */
  setCameraPosition(pos: THREE.Vector3): void {
    this.cameraPosition.copy(pos);
  }

  /**
   * Promote the best candidates to real lights, demote the rest.
   * Returns the set of candidate ids that are currently lit.
   */
  update(): Set<string> {
    // Sort by distance (asc), then luminance (desc).
    const sorted = this.candidates
      .map((c) => ({
        c,
        dist: c.position.distanceTo(this.cameraPosition),
        lum: c.intensity * (c.distance ? 1 / Math.max(1, c.distance) : 1),
      }))
      .sort((a, b) => (a.dist !== b.dist ? a.dist - b.dist : b.lum - a.lum));

    const promoted = new Set<string>();
    for (let i = 0; i < sorted.length && promoted.size < this.cap; i++) {
      promoted.add(sorted[i].c.id);
    }

    // Demote lights no longer promoted.
    for (const [id, light] of this.lights) {
      if (!promoted.has(id)) {
        this.scene.remove(light);
        light.dispose();
        this.lights.delete(id);
      }
    }

    // Promote newly promoted.
    for (const item of sorted) {
      if (!promoted.has(item.c.id)) continue;
      if (this.lights.has(item.c.id)) {
        const existing = this.lights.get(item.c.id)!;
        existing.position.copy(item.c.position);
        existing.color.set(item.c.color);
        existing.intensity = item.c.intensity;
        if (item.c.distance) existing.distance = item.c.distance;
        continue;
      }
      const light = new THREE.PointLight(item.c.color, item.c.intensity, item.c.distance ?? 0, 1);
      light.position.copy(item.c.position);
      this.scene.add(light);
      this.lights.set(item.c.id, light);
    }

    return promoted;
  }

  /** Number of currently active lights. */
  getActiveCount(): number {
    return this.lights.size;
  }

  /** Dispose all owned lights. */
  dispose(): void {
    for (const light of this.lights.values()) {
      this.scene.remove(light);
      light.dispose();
    }
    this.lights.clear();
    this.candidates = [];
  }
}
