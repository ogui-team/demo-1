/**
 * WeaponTrail — a ring-buffered ribbon for weapon swooshes.
 *
 * WHY A RING BUFFER AND NOT REBUILT GEOMETRY
 * -------------------------------------------
 * A trail is the highest-frequency geometry in the game: it changes every frame,
 * it lives for a few hundred milliseconds, and there can be several per weapon.
 * Rebuilding it means allocating a BufferGeometry per frame per trail, which is
 * exactly the garbage the rest of this layer exists to avoid, and it churns the
 * GPU upload path for a mesh whose size never changes.
 *
 * So the geometry is allocated ONCE at a fixed segment count and never
 * reallocated. Each frame the tip and base positions are pushed into a ring; the
 * CPU writes only the two vertices that changed, and the ribbon index buffer is
 * permanent. Nothing is created, nothing is resized, and after the first frame
 * the only per-frame cost is two vertex writes plus a draw-range adjustment.
 *
 * WHY IT IS A CLASS AND NOT A SHADER TRICK
 * ---------------------------------------
 * Because the layer has to stay testable without three.js. The geometry layout,
 * the ring arithmetic, the fade curve and the draw-range bookkeeping are all
 * here, in plain typed arrays, and `FeelLayer.test.ts` asserts them headlessly.
 * The three.js surface is a thin adapter at the bottom of the file.
 *
 * THE FADE
 * --------
 * Alpha falls off exponentially along the ribbon's age. A linear ramp reads as a
 * solid wedge with a hard leading edge — it looks like a piece of geometry
 * rather than like displaced air. Exponential reads as a dissipation.
 *
 * `getCoalescedEvents`-style input smoothing does not apply here: the positions
 * come from the weapon's transform, and any gap between samples is exactly the
 * motion the ribbon is meant to show, so it is preserved rather than smoothed.
 */

import * as THREE from 'three';

export interface WeaponTrailConfig {
  /** Ribbon segments. The spec's 64 is a good default; total vertices = 2*(n+1). */
  segments: number;
  /**
   * Seconds for a segment to go from fully opaque to fully transparent. Short
   * enough that the ribbon reads as a swing, long enough to see the arc.
   */
  lifetime: number;
  /** Peak alpha at the head of the ribbon. */
  headAlpha: number;
  /** Whether the ribbon stays visible when the weapon is not swinging. */
  idleVisible: boolean;
  /** Colour of the ribbon. */
  color: THREE.ColorRepresentation;
  /** Per-vertex brightness multiplier at the head, for a hot leading edge. */
  headBrightness: number;
}

export const DEFAULT_WEAPON_TRAIL_CONFIG: WeaponTrailConfig = {
  segments: 64,
  lifetime: 0.18,
  headAlpha: 0.9,
  idleVisible: false,
  color: 0xbfe6ff,
  headBrightness: 1.6,
};

/**
 * The CPU-side ring. No three.js, fully testable.
 *
 * Vertices are stored as [tipX, tipY, tipZ, baseX, baseY, baseZ, age] per
 * segment — seven floats, interleaved, because the three streams are always
 * written together and three separate arrays would mean three cache lines per
 * segment instead of one.
 */
export class WeaponTrailBuffer {
  readonly segments: number;
  private readonly data: Float32Array;
  /** Index of the newest segment. */
  private head = -1;
  private filled = 0;
  private readonly config: WeaponTrailConfig;

  constructor(config: Partial<WeaponTrailConfig> = {}) {
    this.config = { ...DEFAULT_WEAPON_TRAIL_CONFIG, ...config };
    const requested = Math.floor(this.config.segments);
    // A ribbon needs at least two segments to enclose a quad; a zero or
    // negative count would produce an empty index buffer and a silent
    // nothing-drawing mesh, which is much harder to notice than a throw here.
    this.segments = Math.max(2, Number.isFinite(requested) ? requested : 64);
    this.data = new Float32Array(this.segments * 7);
    // Ages start negative so a not-yet-used segment reads as "older than the
    // ribbon's lifetime" and therefore fully transparent, instead of alpha 1.
    for (let i = 0; i < this.segments; i++) this.data[i * 7 + 6] = -1;
  }

  /**
   * Push one segment. Call once per rendered frame with the weapon's current tip
   * and base positions in world space.
   */
  push(tipX: number, tipY: number, tipZ: number, baseX: number, baseY: number, baseZ: number): void {
    this.head = (this.head + 1) % this.segments;
    if (this.filled < this.segments) this.filled++;

    const o = this.head * 7;
    const d = this.data;
    d[o] = tipX; d[o + 1] = tipY; d[o + 2] = tipZ;
    d[o + 3] = baseX; d[o + 4] = baseY; d[o + 5] = baseZ;
    d[o + 6] = 0;
  }

  /** Advance ages. Fixed dt — the ribbon must fade identically at any frame rate. */
  update(fixedDt: number): void {
    const limit = this.segments;
    for (let i = 0; i < limit; i++) {
      const o = i * 7 + 6;
      if (this.data[o] >= 0) this.data[o] += fixedDt;
    }
  }

  /** Drop the whole ribbon — on swap, stow, or a teleport that would streak a line. */
  clear(): void {
    for (let i = 0; i < this.segments; i++) this.data[i * 7 + 6] = -1;
    this.head = -1;
    this.filled = 0;
  }

  /** True while any segment is still partly visible. */
  get isAlive(): boolean {
    if (this.filled === 0) return false;
    const limit = this.segments;
    for (let i = 0; i < limit; i++) {
      const age = this.data[i * 7 + 6];
      if (age >= 0 && age < this.config.lifetime) return true;
    }
    return false;
  }

  get segmentCount(): number { return this.filled; }
  get vertexCount(): number { return (this.segments + 1) * 2; }

  /**
   * Segment `i` counting BACK from the head, i.e. 0 is newest. Returns false
   * when the index addresses a segment that was never pushed.
   */
  readFromHead(i: number, out: WeaponTrailSegment): boolean {
    if (i < 0 || i >= this.filled) return false;
    const index = this.head - i;
    const wrapped = ((index % this.segments) + this.segments) % this.segments;
    const o = wrapped * 7;
    const d = this.data;
    out.tipX = d[o]; out.tipY = d[o + 1]; out.tipZ = d[o + 2];
    out.baseX = d[o + 3]; out.baseY = d[o + 4]; out.baseZ = d[o + 5];
    out.age = d[o + 6];
    return true;
  }

  /**
   * Alpha for a segment of the given age. Exponential dissipation, not a linear
   * ramp — see the file header for why.
   */
  alphaForAge(age: number): number {
    if (age < 0 || age >= this.config.lifetime) return 0;
    const t = 1 - age / this.config.lifetime;
    return this.config.headAlpha * t * t;
  }

  /**
   * How many segments are still visible, newest first. This is the draw range:
   * shrinking it is cheaper than pushing degenerate triangles for faded-out
   * segments, and it stops the ribbon from spanning the whole ring buffer as a
   * streak across the world between two unrelated swings.
   */
  visibleSegments(): number {
    if (this.filled === 0) return 0;
    let count = 0;
    const limit = this.filled;
    for (let i = 0; i < limit; i++) {
      const index = this.head - i;
      const wrapped = ((index % this.segments) + this.segments) % this.segments;
      const age = this.data[wrapped * 7 + 6];
      if (age >= 0 && age < this.config.lifetime) count++;
      else break;
    }
    return Math.max(0, count - 1);
  }

  /** Merged, defaulted configuration. Not named `config` — that is the field. */
  get settings(): WeaponTrailConfig { return this.config; }
}

export interface WeaponTrailSegment {
  tipX: number; tipY: number; tipZ: number;
  baseX: number; baseY: number; baseZ: number;
  age: number;
}

/**
 * three.js adapter. Owns one Mesh whose BufferGeometry is allocated once.
 *
 * The geometry is NOT rebuilt per frame. Positions and alphas are written into
 * pre-allocated attributes and flagged `needsUpdate`; the index buffer is written
 * exactly once, in the constructor.
 */
export class WeaponTrail {
  readonly buffer: WeaponTrailBuffer;
  readonly mesh: THREE.Mesh;
  private active = false;

  private readonly positions: Float32Array;
  private readonly alphas: Float32Array;
  private readonly positionAttr: THREE.BufferAttribute;
  private readonly alphaAttr: THREE.BufferAttribute;
  private readonly scratch: WeaponTrailSegment = {
    tipX: 0, tipY: 0, tipZ: 0, baseX: 0, baseY: 0, baseZ: 0, age: 0,
  };

  constructor(config: Partial<WeaponTrailConfig> = {}) {
    this.buffer = new WeaponTrailBuffer(config);
    const merged = this.buffer.settings;
    const vertexCount = this.buffer.vertexCount;

    this.positions = new Float32Array(vertexCount * 3);
    this.alphas = new Float32Array(vertexCount);

    const geometry = new THREE.BufferGeometry();
    this.positionAttr = new THREE.BufferAttribute(this.positions, 3);
    this.alphaAttr = new THREE.BufferAttribute(this.alphas, 1);
    // DynamicDrawUsage is the whole point: without it three.js asks the driver
    // whether the buffer can be assumed static, and we rewrite it every frame.
    this.positionAttr.setUsage(THREE.DynamicDrawUsage);
    this.alphaAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', this.positionAttr);
    geometry.setAttribute('trailAlpha', this.alphaAttr);

    // Index buffer, written ONCE. Two triangles per ribbon quad.
    const quadCount = this.buffer.segments;
    // Uint16 addresses 65 535 vertices; past ~32 k segments a 16-bit index buffer
    // would silently wrap and stitch the ribbon into garbage rather than fail.
    const IndexArray = vertexCount <= 0xffff ? Uint16Array : Uint32Array;
    const indices = new IndexArray(quadCount * 6);
    for (let q = 0; q < quadCount; q++) {
      const v = q * 2;
      const o = q * 6;
      indices[o] = v; indices[o + 1] = v + 1; indices[o + 2] = v + 3;
      indices[o + 3] = v; indices[o + 4] = v + 3; indices[o + 5] = v + 2;
    }
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));

    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: TRAIL_VERT,
      fragmentShader: TRAIL_FRAG,
      uniforms: {
        uColor: { value: new THREE.Color(merged.color) },
        uHeadBrightness: { value: merged.headBrightness },
      },
    });

    this.mesh = new THREE.Mesh(geometry, material);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 2;
  }

  setActive(active: boolean): void {
    this.active = active;
    if (!active) this.buffer.clear();
  }

  get isActive(): boolean { return this.active; }

  push(tip: { x: number; y: number; z: number }, base: { x: number; y: number; z: number }): void {
    this.buffer.push(tip.x, tip.y, tip.z, base.x, base.y, base.z);
  }

  update(fixedDt: number): void {
    this.buffer.update(fixedDt);

    const visible = this.buffer.visibleSegments();
    const show = this.active || this.buffer.settings.idleVisible;
    if (!show || visible < 1) {
      this.mesh.visible = false;
      return;
    }

    // Vertex 0/1 is the newest segment's tip/base, and the pair walks BACK in
    // age. Writing them in that order is what lets a shrinking draw range cut
    // the tail without disturbing the geometry.
    let written = 0;
    for (let i = 0; i <= visible && written < this.buffer.vertexCount / 2; i++) {
      if (!this.buffer.readFromHead(i, this.scratch)) break;
      const t = this.scratch;
      const alpha = this.buffer.alphaForAge(t.age);
      const vo = written * 2;

      this.positions[(vo) * 3] = t.tipX;
      this.positions[(vo) * 3 + 1] = t.tipY;
      this.positions[(vo) * 3 + 2] = t.tipZ;
      this.alphas[vo] = alpha;

      this.positions[(vo + 1) * 3] = t.baseX;
      this.positions[(vo + 1) * 3 + 1] = t.baseY;
      this.positions[(vo + 1) * 3 + 2] = t.baseZ;
      this.alphas[vo + 1] = alpha;

      written++;
    }

    this.positionAttr.needsUpdate = true;
    this.alphaAttr.needsUpdate = true;
    this.mesh.geometry.setDrawRange(0, visible * 6);
    this.mesh.visible = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    const material = this.mesh.material;
    if (Array.isArray(material)) material.forEach((m) => m.dispose());
    else material.dispose();
  }
}

const TRAIL_VERT = /* glsl */ `
attribute float trailAlpha;
varying float vAlpha;
void main() {
  vAlpha = trailAlpha;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const TRAIL_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uHeadBrightness;
varying float vAlpha;
void main() {
  if (vAlpha <= 0.001) discard;
  // The head is brighter than the tail, which is what makes a sweep read as
  // having a leading edge rather than as a uniform sheet of colour.
  gl_FragColor = vec4(uColor * uHeadBrightness, vAlpha);
}
`;
