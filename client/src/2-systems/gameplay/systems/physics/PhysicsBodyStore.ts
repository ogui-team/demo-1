/**
 * 2-systems/gameplay/systems/physics/PhysicsBodyStore.ts
 *
 * SoA body store keyed by dense index. Parallel arrays for position, velocity,
 * shape, layer, flags. Replaces Map<string, PhysicsBody> hot-path lookups.
 *
 * Zero-allocation: all buffers allocated once in the constructor.
 */

export interface PhysicsBodyStoreConfig {
  capacity: number;
}

export class PhysicsBodyStore {
  readonly capacity: number;

  // SoA fields
  readonly px: Float32Array;
  readonly py: Float32Array;
  readonly pz: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  readonly vz: Float32Array;
  readonly radius: Float32Array;
  readonly halfExtentsX: Float32Array;
  readonly halfExtentsY: Float32Array;
  readonly halfExtentsZ: Float32Array;
  readonly layer: Uint8Array;
  readonly flags: Uint32Array;
  readonly active: Uint8Array;

  // handle <-> dense mapping via generational slot map (optional)
  private count_ = 0;

  constructor(config: PhysicsBodyStoreConfig | number) {
    const cap = typeof config === 'number' ? config : config.capacity;
    if (!Number.isInteger(cap) || cap <= 0) throw new Error('[PhysicsBodyStore] capacity must be positive integer');
    this.capacity = cap;
    this.px = new Float32Array(cap);
    this.py = new Float32Array(cap);
    this.pz = new Float32Array(cap);
    this.vx = new Float32Array(cap);
    this.vy = new Float32Array(cap);
    this.vz = new Float32Array(cap);
    this.radius = new Float32Array(cap);
    this.halfExtentsX = new Float32Array(cap);
    this.halfExtentsY = new Float32Array(cap);
    this.halfExtentsZ = new Float32Array(cap);
    this.layer = new Uint8Array(cap);
    this.flags = new Uint32Array(cap);
    this.active = new Uint8Array(cap);
  }

  get count(): number {
    return this.count_;
  }

  /** Add/activate a body at dense index. Returns index or -1 if full. */
  addBody(index: number): number {
    if (index < 0 || index >= this.capacity) return -1;
    this.active[index] = 1;
    if (index >= this.count_) this.count_ = index + 1;
    return index;
  }

  removeBody(index: number): void {
    if (index < 0 || index >= this.capacity) return;
    this.active[index] = 0;
  }

  isActive(index: number): boolean {
    return index >= 0 && index < this.capacity && this.active[index] === 1;
  }

  /** Write position. */
  setPosition(index: number, x: number, y: number, z: number): void {
    this.px[index] = x; this.py[index] = y; this.pz[index] = z;
  }

  /** Write velocity. */
  setVelocity(index: number, x: number, y: number, z: number): void {
    this.vx[index] = x; this.vy[index] = y; this.vz[index] = z;
  }

  /** Swap-and-pop removal of a body, keeping dense array contiguous. Caller must remap indices. */
  swapRemove(index: number): number {
    // returns the index that was moved into `index` (or -1 if none)
    if (index < 0 || index >= this.count_) return -1;
    const last = this.count_ - 1;
    if (index === last) {
      this.active[index] = 0;
      this.count_ -= 1;
      return -1;
    }
    // copy last -> index
    this.px[index] = this.px[last];
    this.py[index] = this.py[last];
    this.pz[index] = this.pz[last];
    this.vx[index] = this.vx[last];
    this.vy[index] = this.vy[last];
    this.vz[index] = this.vz[last];
    this.radius[index] = this.radius[last];
    this.halfExtentsX[index] = this.halfExtentsX[last];
    this.halfExtentsY[index] = this.halfExtentsY[last];
    this.halfExtentsZ[index] = this.halfExtentsZ[last];
    this.layer[index] = this.layer[last];
    this.flags[index] = this.flags[last];
    this.active[index] = this.active[last];
    this.active[last] = 0;
    this.count_ -= 1;
    return last;
  }

  clear(): void {
    this.active.fill(0);
    this.count_ = 0;
  }

  /** Broadphase: pairs from neighboring cells using a SpatialGridSoA of body indices. */
  // (left to caller; this store only holds data)
}

export { PhysicsBodyStore as BodyStore };
export default PhysicsBodyStore;
