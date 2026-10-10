/**
 * FrontierSupportPulseFx — the visible ring for a SUPPORT_SHAMAN heal aura.
 *
 * WHY THIS EXISTS
 * ---------------
 * A heal with no visual is indistinguishable from the game ignoring your damage.
 * The player empties a shotgun into a 2.6x tank, watches its bar refill, and
 * concludes the health system is broken — which is a worse outcome than the
 * heal itself, because a heal the player can see is a mechanic and a heal they
 * cannot is a bug.
 *
 * So the ring is not decoration. It is the readable that tells the player the
 * tank is a SUPPORT TARGET rather than a damage sponge, which is the difference
 * between them switching to the shaman and them unloading everything into the
 * tank forever.
 *
 * WHY POOLED RINGS AND NOT PARTICLES
 * ----------------------------------
 * Four concurrent pulses is the realistic maximum (shamans pulse every 5 s, and
 * a pack has five of them), so a pool of four is not a compromise — it is the
 * true maximum. A particle system would be more code and more GPU work to draw
 * a single expanding disc.
 *
 * GEOMETRY IS SHARED
 * ------------------
 * Every ring is the same unit-radius `RingGeometry`, and the pulse is expressed
 * by SCALING it. Building a per-radius geometry would mean a new vertex buffer
 * per pulse; scaling a unit ring costs nothing and looks identical for an
 * expanding disc.
 */

import * as THREE from 'three';

/** How long one ring takes to expand and fade, in seconds. */
const PULSE_DURATION = 0.85;
/**
 * Fraction of the radius the ring reaches by the end of its life.
 * 1.0 exactly would put the visible edge on the heal boundary, which is what we
 * want to communicate; the small inset keeps the fading edge inside it so the
 * ring never appears to overshoot its own effect.
 */
const PULSE_END_SCALE = 0.96;
/** Opacity at the moment the ring is spawned. */
const PULSE_START_OPACITY = 0.8;
/**
 * Ring thickness as a fraction of its radius — thinner when large.
 * Applied to the unit geometry at construction, so it is baked into the shared
 * buffer and costs nothing per frame.
 */
const PULSE_THICKNESS = 0.06;
/** Fraction of the heal radius the ring occupies at the start of its life. */
const PULSE_START_SCALE = 0.22;

/**
 * A ring is a flat quad-ish geometry; one per slot, reused forever. `segments`
 * is low because the ring is scaled, never re-tessellated, and 48 segments is
 * indistinguishable from 96 at these radii.
 */
const RING_SEGMENTS = 48;

interface PulseSlot {
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  /** Seconds remaining, or 0 when the slot is idle. */
  remaining: number;
  /**
   * Authoritative radius of the live pulse, in meters.
   *
   * Stored rather than recovered from the mesh scale, because the scale is a
   * DERIVED value that is recomputed every frame from the ease curve. Reading it
   * back would be an inverse of that curve, and a bug in the two would compound
   * every frame instead of showing up once.
   */
  radius: number;
}

export class FrontierSupportPulseFx {
  private readonly getScene: () => THREE.Scene | null;
  private readonly poolSize: number;
  private readonly slots: PulseSlot[] = [];
  private group: THREE.Group | null = null;
  private readonly geometry: THREE.RingGeometry;
  private liveCount = 0;

  constructor(options: { getScene: () => THREE.Scene | null; poolSize?: number }) {
    this.getScene = options.getScene;
    this.poolSize = Math.max(1, options.poolSize ?? 4);
    // Unit outer radius. `innerRadius` is relative, so a thicker-looking ring
    // comes from scaling the whole mesh rather than from a second geometry.
    this.geometry = new THREE.RingGeometry(1 - PULSE_THICKNESS, 1, RING_SEGMENTS);
    // Rotated flat: `RingGeometry` is built in the XY plane, and a heal radius is
    // a ground-plane effect. Without this the ring stands up vertically and reads
    // as a halo around the shaman.
    this.geometry.rotateX(-Math.PI / 2);
  }

  private ensureGroup(): THREE.Group | null {
    const scene = this.getScene();
    if (!scene) return null;
    if (this.group !== null && this.group.parent === scene) return this.group;
    if (this.group !== null) this.group.removeFromParent();
    this.group = new THREE.Group();
    this.group.name = 'FrontierSupportPulses';
    scene.add(this.group);
    return this.group;
  }

  /**
   * Starts a ring at a world position.
   *
   * Silently reuses the oldest live ring if every slot is busy. That is the right
   * failure: dropping the pulse entirely would hide a heal that happened, which
   * is the exact confusion this class exists to prevent, and two overlapping
   * rings for one frame is invisible.
   */
  spawn(x: number, y: number, z: number, radius: number): void {
    const group = this.ensureGroup();
    if (group === null) return;
    const safeRadius = Number.isFinite(radius) && radius > 0 ? radius : 1;
    const slot = this.acquire();
    slot.remaining = PULSE_DURATION;
    slot.radius = safeRadius;
    slot.mesh.visible = true;
    slot.mesh.position.set(x, y + 0.12, z);
    // Starts small and lands on the heal radius. Starting at full size would
    // read as a static disc rather than as a pulse travelling outward, and the
    // direction of travel is what tells the player the effect is centred on the
    // shaman.
    slot.mesh.scale.setScalar(safeRadius * PULSE_START_SCALE);
    slot.material.opacity = PULSE_START_OPACITY;
  }

  private acquire(): PulseSlot {
    for (let i = 0; i < this.slots.length; i += 1) {
      if (this.slots[i].remaining <= 0) return this.slots[i];
    }
    if (this.slots.length < this.poolSize) {
      const slot = this.createSlot();
      this.slots.push(slot);
      return slot;
    }
    // Every slot is live: steal the one with the least time left, i.e. the one
    // the player is least likely to still be looking at.
    let oldest = this.slots[0];
    for (let i = 1; i < this.slots.length; i += 1) {
      if (this.slots[i].remaining < oldest.remaining) oldest = this.slots[i];
    }
    return oldest;
  }

  private createSlot(): PulseSlot {
    const group = this.group as THREE.Group;
    const material = new THREE.MeshBasicMaterial({
      // Green because it is a heal, and green is the one colour the health bars
      // are not using for damage.
      color: 0x6fe07a,
      transparent: true,
      opacity: PULSE_START_OPACITY,
      side: THREE.DoubleSide,
      depthWrite: false,
      // Additive so the ring reads as light rather than as a painted decal, and
      // so it does not occlude the mob standing inside it.
      blending: THREE.AdditiveBlending,
    });
    const mesh = new THREE.Mesh(this.geometry, material);
    mesh.visible = false;
    // Above the ground decal but below the UI overlays, so a ring never draws
    // through a health bar.
    mesh.renderOrder = 880;
    group.add(mesh);
    return { mesh, material, remaining: 0, radius: 0 };
  }

  /**
   * Advances every live ring.
   *
   * @param dt seconds since the last call. Clamped, because a tab that was
   * backgrounded hands back a multi-second `dt` and a single un-clamped step
   * would teleport every ring to its final size and pop it out of existence.
   */
  update(dt: number): void {
    if (this.slots.length === 0) return;
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    if (step === 0) return;
    let live = 0;
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i];
      if (slot.remaining <= 0) {
        if (slot.mesh.visible) slot.mesh.visible = false;
        continue;
      }
      slot.remaining -= step;
      if (slot.remaining <= 0) {
        slot.remaining = 0;
        slot.mesh.visible = false;
        continue;
      }
      live += 1;
      // Ease-out on both the scale and the fade, so the ring decelerates into
      // the heal boundary and the last third of its life is a soft dissolve.
      // Linear in both reads as a hard cut plus a linear wipe.
      const progress = 1 - slot.remaining / PULSE_DURATION;
      const eased = 1 - (1 - progress) * (1 - progress);
      const scale = slot.radius * (PULSE_START_SCALE
        + (PULSE_END_SCALE - PULSE_START_SCALE) * eased);
      slot.mesh.scale.setScalar(scale);
      // Fades on the same eased curve, squared again: the ring stays legible
      // through most of its travel and then goes quickly, so it does not linger
      // as a faint ring the player reads as a stray decal.
      slot.material.opacity = PULSE_START_OPACITY * (1 - eased) * (1 - eased);
    }
    this.liveCount = live;
  }

  dispose(): void {
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i];
      slot.mesh.removeFromParent();
      // Materials are per-slot, so this is one leak per slot per mode change
      // without it. The GEOMETRY is shared and disposed once, below.
      slot.material.dispose();
    }
    this.slots.length = 0;
    this.geometry.dispose();
    this.group?.removeFromParent();
    this.group = null;
    this.liveCount = 0;
  }

  getDebugState(): { pooled: number; live: number } {
    return { pooled: this.slots.length, live: this.liveCount };
  }
}
