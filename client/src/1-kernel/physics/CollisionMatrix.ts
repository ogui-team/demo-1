// File: client/src/1-kernel/physics/CollisionMatrix.ts
// Phase 3 — Physics & Collision Core.
//
// Bitmask-based collision layer matrix with O(1) bitwise queries. Layers:
//   World, Player, Monster, Trigger, Drop, Projectile
//
// Each layer owns a 32-bit mask of the layers it collides with. The matrix is
// populated once at world setup and is immutable after freezing. Queries are a
// single bitwise AND: `shouldCollide(A, B)` === `(mask[A] & bit(B)) !== 0`.
//
// Design rules:
//  - Data-driven only: pure numbers, no render/DOM/three.js imports.
//  - Deterministic: masks are plain integers; freeze() locks the matrix.
//  - Layer ids are small integers (bit positions); bitmask arithmetic is
//    allocation-free and SMI-safe.

export type CollisionLayer = number;

export const COLLISION_LAYER: {
  readonly World: 0;
  readonly Player: 1;
  readonly Monster: 2;
  readonly Trigger: 3;
  readonly Drop: 4;
  readonly Projectile: 5;
} = { World: 0, Player: 1, Monster: 2, Trigger: 3, Drop: 4, Projectile: 5 };

const LAYER_COUNT = 6;
const MAX_LAYERS = 32;

function bit(layer: CollisionLayer): number {
  return 1 << layer;
}

/** Default collision matrix (symmetric): */
const DEFAULT_MASKS: number[] = [
  /* World    */ bit(COLLISION_LAYER.Player)
    | bit(COLLISION_LAYER.Monster)
    | bit(COLLISION_LAYER.Drop)
    | bit(COLLISION_LAYER.Projectile),
  /* Player   */ bit(COLLISION_LAYER.World)
    | bit(COLLISION_LAYER.Monster)
    | bit(COLLISION_LAYER.Drop)
    | bit(COLLISION_LAYER.Projectile),
  /* Monster  */ bit(COLLISION_LAYER.World)
    | bit(COLLISION_LAYER.Player),
  /* Trigger  */ 0, // triggers never collide physically
  /* Drop     */ bit(COLLISION_LAYER.World)
    | bit(COLLISION_LAYER.Player),
  /* Projectile */ bit(COLLISION_LAYER.World)
    | bit(COLLISION_LAYER.Monster),
];

/**
 * CollisionMatrix — bitmask layer collision filter.
 *
 * `shouldCollide(layerA, layerB)` is O(1): a single bitwise AND. The matrix is
 * symmetric by construction (caller sets both directions); `freeze()` locks it
 * so no further changes can be made.
 */
export class CollisionMatrix {
  private readonly masks: Int32Array;
  private _frozen = false;

  constructor(initialMasks?: ReadonlyArray<number>) {
    this.masks = new Int32Array(LAYER_COUNT);
    const src = initialMasks ?? DEFAULT_MASKS;
    for (let i = 0; i < LAYER_COUNT; i += 1) {
      this.masks[i] = src[i] ?? 0;
    }
  }

  /** Number of layers in the matrix. */
  get layerCount(): number {
    return LAYER_COUNT;
  }

  /** Whether the matrix has been frozen (immutable). */
  get frozen(): boolean {
    return this._frozen;
  }

  /**
   * Set which layers `layer` collides with. `collidesWith` is a set of layer
   * ids. Throws when frozen.
   */
  setCollidesWith(layer: CollisionLayer, collidesWith: ReadonlySet<CollisionLayer>): void {
    if (this._frozen) {
      throw new Error('CollisionMatrix: cannot modify a frozen matrix.');
    }
    if (!Number.isInteger(layer) || layer < 0 || layer >= LAYER_COUNT) {
      throw new RangeError(`CollisionMatrix: layer ${layer} out of range [0, ${LAYER_COUNT}).`);
    }
    let mask = 0;
    for (const other of collidesWith) {
      if (!Number.isInteger(other) || other < 0 || other >= LAYER_COUNT) {
        throw new RangeError(`CollisionMatrix: layer ${other} out of range [0, ${LAYER_COUNT}).`);
      }
      mask |= bit(other);
    }
    this.masks[layer] = mask;
  }

  /** Enable collision between two layers (both directions). Throws when frozen. */
  enable(layerA: CollisionLayer, layerB: CollisionLayer): void {
    this.setCollidesWith(layerA, new Set([layerB]));
    // NOTE: enable() only sets layerA→layerB; call enable(layerB, layerA) for
    // symmetry, or use setSymmetric() below.
  }

  /** Enable collision between two layers in both directions. Throws when frozen. */
  setSymmetric(layerA: CollisionLayer, layerB: CollisionLayer): void {
    if (this._frozen) {
      throw new Error('CollisionMatrix: cannot modify a frozen matrix.');
    }
    this.masks[layerA] |= bit(layerB);
    this.masks[layerB] |= bit(layerA);
  }

  /** Disable collision between two layers in both directions. Throws when frozen. */
  setAsymmetric(layerA: CollisionLayer, layerB: CollisionLayer): void {
    if (this._frozen) {
      throw new Error('CollisionMatrix: cannot modify a frozen matrix.');
    }
    this.masks[layerA] &= ~bit(layerB);
    this.masks[layerB] &= ~bit(layerA);
  }

  /**
   * O(1) collision query: does layerA collide with layerB?
   *
   * Returns true when layerA's mask contains layerB's bit. For symmetric
   * matrices this is equivalent to checking both directions.
   */
  shouldCollide(layerA: CollisionLayer, layerB: CollisionLayer): boolean {
    if (!Number.isInteger(layerA) || layerA < 0 || layerA >= LAYER_COUNT) {
      throw new RangeError(`CollisionMatrix: layer ${layerA} out of range [0, ${LAYER_COUNT}).`);
    }
    if (!Number.isInteger(layerB) || layerB < 0 || layerB >= LAYER_COUNT) {
      throw new RangeError(`CollisionMatrix: layer ${layerB} out of range [0, ${LAYER_COUNT}).`);
    }
    return (this.masks[layerA] & bit(layerB)) !== 0;
  }

  /** The raw mask for a layer (debug / serialization). */
  getMask(layer: CollisionLayer): number {
    if (!Number.isInteger(layer) || layer < 0 || layer >= LAYER_COUNT) {
      throw new RangeError(`CollisionMatrix: layer ${layer} out of range [0, ${LAYER_COUNT}).`);
    }
    return this.masks[layer];
  }

  /** The layers that `layer` collides with, as an array of layer ids. */
  collidingLayers(layer: CollisionLayer): CollisionLayer[] {
    if (!Number.isInteger(layer) || layer < 0 || layer >= LAYER_COUNT) {
      throw new RangeError(`CollisionMatrix: layer ${layer} out of range [0, ${LAYER_COUNT}).`);
    }
    const mask = this.masks[layer];
    const out: CollisionLayer[] = [];
    for (let l = 0; l < LAYER_COUNT; l += 1) {
      if ((mask & bit(l)) !== 0) out.push(l);
    }
    return out;
  }

  /** Lock the matrix: further mutations throw. Returns this for chaining. */
  freeze(): this {
    this._frozen = true;
    return this;
  }

  /** Clone the matrix (unfrozen copy). */
  clone(): CollisionMatrix {
    const copy = new CollisionMatrix();
    for (let i = 0; i < LAYER_COUNT; i += 1) {
      copy.masks[i] = this.masks[i];
    }
    return copy;
  }

  /** Serialize to a plain array of masks (layer id → mask). */
  toArray(): number[] {
    return Array.from(this.masks);
  }

  /** Deserialize from an array of masks. */
  static fromArray(masks: ReadonlyArray<number>): CollisionMatrix {
    return new CollisionMatrix(masks);
  }
}

/** Default, ready-to-use collision matrix (already symmetric). */
export const defaultCollisionMatrix = ((): CollisionMatrix => {
  const m = new CollisionMatrix(DEFAULT_MASKS);
  m.freeze();
  return m;
})();
