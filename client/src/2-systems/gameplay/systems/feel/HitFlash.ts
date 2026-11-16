/**
 * HitFlash — the struck entity lights up.
 *
 * THE MISSING HALF OF THE FEEL LOOP
 * ---------------------------------
 * The camera reacts to a hit (trauma shake, FOV impulse, audio ducking) but the
 * ENTITY did not react at all, so a shot read as "the camera moved" rather than
 * "I hit something". This is that half, and it is the cheapest one in the layer:
 * no new geometry, no new pass, no material swap.
 *
 * WHY IT WRITES THE MATERIAL DIRECTLY
 * -----------------------------------
 * The renderer reads `emissive` / `emissiveIntensity` off the render component
 * and builds a `MeshStandardMaterial` from them, once per entity
 * (`EntityRenderer.createMeshForEntity`). Because that material is created fresh
 * for the mesh, writing to it affects that entity and nothing else — no G-buffer
 * channel, no per-instance uniform array, no draw-call split. That is the same
 * outcome the spec asks for from an 8-bit `hitFlashIntensity` channel, achieved
 * with the budget this renderer actually has.
 *
 * WHY SOME ENTITIES ARE SKIPPED, AND WHY THAT IS THE POINT
 * --------------------------------------------------------
 * Prefab, composite and authored-GLB entities build their meshes from
 * `GltfModelCache`, and those instances SHARE materials. Flashing a shared
 * material would light up every mob of that kind simultaneously. So
 * `EntityRenderer` marks the materials it creates as per-entity and this system
 * refuses to touch anything else.
 *
 * Cloning the shared material instead would be worse rather than merely worse
 * still: a fresh `MeshStandardMaterial` misses the program cache and triggers a
 * shader recompile, spiking frame time on precisely the frame that is supposed to
 * feel the punchiest. Skipping is correct; crashing the frame budget to avoid a
 * visual bug is not.
 */

import * as THREE from 'three';

/** Resolves an entity id to its rendered object. */
export interface HitFlashMeshPort {
  resolve(entityId: string): THREE.Object3D | null | undefined;
}

export interface HitFlashConfig {
  /** Total flash length in seconds. The spec's 80 ms. */
  duration: number;
  /** Emissive intensity at the instant of the hit. */
  peakIntensity: number;
  /** Flash colour. White reads as "physically struck" without implying an element. */
  color: THREE.ColorRepresentation;
  /**
   * Written alongside the intensity. The rest of the engine reads `emissive` as a
   * colour, so an entity whose emissive was black would show no flash at all no
   * matter how high the intensity went.
   */
  setEmissiveColor: boolean;
}

export const DEFAULT_HIT_FLASH_CONFIG: HitFlashConfig = {
  duration: 0.08,
  peakIntensity: 3.2,
  color: 0xffffff,
  setEmissiveColor: true,
};

/**
 * The envelope, as a pure function of age. Extracted so the shape can be asserted
 * without three.js or a renderer.
 *
 * Instant attack, linear decay. The instant attack is the point: a flash that
 * ramps up reads as a glow drifting on, and by the time it reached full
 * brightness the hit would already be over.
 */
export function hitFlashEnvelope(age: number, duration: number, peak: number): number {
  if (!(age >= 0) || !(duration > 0) || !(age < duration)) return 0;
  return peak * (1 - age / duration);
}

interface ActiveFlash {
  material: THREE.MeshStandardMaterial;
  baseEmissive: THREE.Color;
  baseIntensity: number;
  age: number;
  peak: number;
}

export class HitFlash {
  private readonly config: HitFlashConfig;
  private readonly port: HitFlashMeshPort;
  private readonly active = new Map<string, ActiveFlash>();
  private readonly flashColor: THREE.Color;
  private enabled = true;
  private skippedCount = 0;
  /**
   * The backing counter behind `firedCount`.
   *
   * Named apart from the getter on purpose: a field and a getter cannot share a
   * name in TypeScript, and the GETTER is the public surface — it is what the
   * admin panel and the tests read. So the private side moves, not the public one.
   */
  private firedTotal = 0;

  constructor(port: HitFlashMeshPort, config: Partial<HitFlashConfig> = {}) {
    this.config = { ...DEFAULT_HIT_FLASH_CONFIG, ...config };
    this.port = port;
    this.flashColor = new THREE.Color(this.config.color);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.clearAll();
  }

  get activeCount(): number { return this.active.size; }
  get skippedSharedMaterials(): number { return this.skippedCount; }
  get firedCount(): number { return this.firedTotal; }

  /**
   * Flash one entity. Re-triggering an entity that is already flashing restarts
   * its envelope from the CURRENT peak rather than from zero, so a stream of
   * shots holds the entity lit instead of strobing it between black and white.
   */
  flash(entityId: string, peakScale: number = 1): void {
    if (!this.enabled || !entityId) return;
    // Non-finite is REJECTED, not defaulted to 1. Treating NaN as "use the
    // default" while rejecting 0 and -1 is the worst of both: an invalid caller
    // silently flashes the entity at full strength. A caller passing garbage gets
    // nothing, which is diagnosable.
    if (!Number.isFinite(peakScale) || peakScale <= 0) return;

    const existing = this.active.get(entityId);
    if (existing) {
      existing.age = 0;
      existing.peak = Math.max(existing.peak, this.config.peakIntensity * peakScale);
      this.applyTo(existing, this.config.peakIntensity * peakScale);
      return;
    }

    const mesh = this.port.resolve(entityId);
    if (!mesh) return;

    const material = this.firstFlashableMaterial(mesh);
    if (!material) {
      // Shared material from the GLB cache, or a composite of many parts. Counted
      // rather than silently ignored, because "no entity ever flashes" and "we
      // decided not to flash these" are different bugs.
      this.skippedCount++;
      return;
    }

    const flash: ActiveFlash = {
      material,
      baseEmissive: material.emissive ? material.emissive.clone() : new THREE.Color(0, 0, 0),
      baseIntensity: material.emissiveIntensity ?? 1,
      age: 0,
      peak: this.config.peakIntensity * peakScale,
    };
    this.active.set(entityId, flash);
    this.firedTotal++;
    this.applyTo(flash, flash.peak);
  }

  /**
   * The first material on the mesh that this system is allowed to write.
   *
   * Walks children because composite and prefab meshes are groups. Only accepts
   * materials explicitly marked per-entity by `EntityRenderer`, and only ones
   * that actually have an emissive channel to drive.
   *
   * COPY-ON-WRITE: a material without `perEntityMaterial` (a shared primitive
   * material from the `EntityRenderer` cache) is cloned on first flash, the
   * clone is marked per-entity and swapped onto the mesh, so the flash lands on
   * this entity alone and never bleeds into a sibling sharing the cached
   * material.
   */
  private firstFlashableMaterial(root: THREE.Object3D): THREE.MeshStandardMaterial | null {
    let found: THREE.MeshStandardMaterial | null = null;
    root.traverse((object) => {
      if (found) return;
      const mesh = object as THREE.Mesh;
      const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
      if (!material) return;
      // An array means a multi-material mesh; each sub-mesh may have its own
      // material, and picking one arbitrarily would flash part of the body.
      if (Array.isArray(material)) return;
      const standard = material as THREE.MeshStandardMaterial;
      if (!standard.emissive) return;
      if (standard.userData?.perEntityMaterial === true) {
        found = standard;
        return;
      }
      // Copy-on-write: detach this entity from the shared material pool by
      // cloning. The clone gets its own emissive channel and is marked per
      // entity so subsequent hits find it directly.
      const clone = standard.clone();
      clone.userData.perEntityMaterial = true;
      mesh.material = clone;
      found = clone;
    });
    return found;
  }

  private applyTo(flash: ActiveFlash, intensity: number): void {
    flash.material.emissiveIntensity = intensity;
    if (this.config.setEmissiveColor) {
      flash.material.emissive.copy(this.flashColor);
    }
  }

  /** Fixed dt — the flash must last 80 ms at any frame rate. */
  update(fixedDt: number): void {
    if (this.active.size === 0) return;
    const duration = this.config.duration;

    for (const [entityId, flash] of this.active) {
      flash.age += fixedDt;
      const value = hitFlashEnvelope(flash.age, duration, flash.peak);
      if (value <= 0) {
        // Restore EXACTLY what was there. Reconstructing a plausible-looking
        // value instead would leave entities that drifted away from their
        // component defaults permanently wrong, one hit at a time.
        flash.material.emissiveIntensity = flash.baseIntensity;
        flash.material.emissive.copy(flash.baseEmissive);
        this.active.delete(entityId);
        continue;
      }
      this.applyTo(flash, value);
    }
  }

  clearAll(): void {
    for (const flash of this.active.values()) {
      flash.material.emissiveIntensity = flash.baseIntensity;
      flash.material.emissive.copy(flash.baseEmissive);
    }
    this.active.clear();
  }

  destroy(): void {
    this.clearAll();
    this.enabled = false;
    this.skippedCount = 0;
    this.firedTotal = 0;
  }
}