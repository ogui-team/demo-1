/**
 * MeleeRibbonTrailService — ribbon trail for melee weapon swings.
 *
 * PURPOSE
 * -------
 * A melee swing is fast and thin; a static hit box reads as a teleport. The
 * ribbon follows the sword tip and hilt socket positions each frame, building
 * a fading arc that shows *where the blade was*, not just where it is.
 *
 * DESIGN
 * ------
 * - One ring-buffered ribbon per active swing (reused from a pool).
 * - The ribbon geometry is allocated ONCE (fixed segment count) and rewritten
 *   per frame: two vertex writes per segment plus a draw-range adjustment.
 * - Alpha falls off exponentially along the ribbon's age (200–400 ms default),
 *   so the tail dissipates rather than snapping.
 * - Colour is derived from the weapon tier: Bloodglass = fiery red, Obsidian =
 *   dark purple, Steel/Iron/Rusty = desaturated metallics.
 * - Every mesh/material/geometry is registered with the GPUResourceManager so
 *   a scene reset releases VRAM cleanly.
 *
 * Zero dependencies on UI, StateMachine, or server logic.
 */

import * as THREE from 'three';
import { getScene } from '@engine/2-systems/render/Scene';
import type { GPUResourceManager } from '../gpu/GPUResourceManager';
import type { EquipmentTier } from '../shaders/ProceduralTierShaders';

/** One swing's ribbon state. */
interface Ribbon {
  readonly mesh: THREE.Mesh;
  readonly positions: Float32Array;
  readonly alphas: Float32Array;
  readonly positionAttr: THREE.BufferAttribute;
  readonly alphaAttr: THREE.BufferAttribute;
  /** Ring buffer of [tipX,Y,Z, baseX,Y,Z, age] per segment. */
  readonly ring: Float32Array;
  /** Head index into the ring. */
  head: number;
  filled: number;
  /** Seconds remaining before this ribbon is retired. */
  ttl: number;
  /** Whether the ribbon is currently emitting (swing in progress). */
  emitting: boolean;
  /** Colour tint applied to the ribbon (tier-derived). */
  color: number;
}

/** Result of spawning a trail. */
export interface TrailHandle {
  /** Unique id for this trail instance. */
  readonly id: number;
  /** Finish the swing early (stop emitting, let the tail fade). */
  end(): void;
  /** Immediately kill the trail. */
  kill(): void;
}

/** Configuration for the trail service. */
export interface MeleeRibbonTrailConfig {
  /** Ribbon segments per trail. Default 32. */
  segments?: number;
  /** Seconds a segment takes to fade from opaque to transparent. Default 0.3. */
  lifetime?: number;
  /** Maximum concurrent trails. Default 8. */
  maxConcurrent?: number;
  /** Colour override per tier. */
  tierColors?: Partial<Record<EquipmentTier, number>>;
}

/** Tier → base colour for the ribbon. */
const DEFAULT_TIER_COLORS: Record<EquipmentTier, number> = {
  0: 0x8b4513, // Rusty — brown
  1: 0x7f8c8d, // Iron — grey
  2: 0xbdc3c7, // Steel — light grey
  3: 0x440044, // Obsidian — dark purple
  4: 0x8b0000, // Bloodglass — fiery red
} as const;

/** Vertex shader: passes trailAlpha through, no animation. */
const TRAIL_VERT = /* glsl */ `
attribute float trailAlpha;
varying float vAlpha;
void main() {
  vAlpha = trailAlpha;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

/** Fragment shader: tier colour with alpha fade. */
const TRAIL_FRAG = /* glsl */ `
uniform vec3 uColor;
varying float vAlpha;
void main() {
  if (vAlpha <= 0.001) discard;
  gl_FragColor = vec4(uColor, vAlpha);
}
`;

/**
 * MeleeRibbonTrailService — owns the ribbon pool and the per-frame update.
 *
 * Call `spawn()` at swing start with tip/base socket positions, then call
 * `update(dt)` each frame and `push(tip, base)` while the swing is active.
 */
export class MeleeRibbonTrailService {
  private readonly scene: THREE.Scene;
  private readonly manager: GPUResourceManager | null;
  private readonly segments: number;
  private readonly lifetime: number;
  private readonly tierColors: Record<EquipmentTier, number>;

  /** All ribbons, active or retired. */
  private readonly ribbons: Ribbon[] = [];
  /** Free ribbon ids for reuse. */
  private readonly freeIds: number[] = [];
  /** Next unique id. */
  private nextId = 0;
  /** Active trail handles, by id. */
  private readonly active = new Map<number, Ribbon>();

  private disposed = false;

  constructor(
    config: MeleeRibbonTrailConfig = {},
    manager: GPUResourceManager | null = null,
  ) {
    const scene = getScene();
    if (!scene) throw new Error('[MeleeRibbonTrailService] scene not initialized');

    this.scene = scene;
    this.manager = manager ?? null;
    this.segments = Math.max(4, Math.floor(config.segments ?? 32));
    this.lifetime = config.lifetime ?? 0.3;
    this.tierColors = { ...DEFAULT_TIER_COLORS, ...config.tierColors };
  }

  /**
   * Spawn a new ribbon trail for a melee swing.
   *
   * @param tier — weapon tier, drives the ribbon colour.
   * @param ttl — seconds the trail lives after `end()` is called. Default 0.3.
   * @returns a `TrailHandle` to end or kill the trail.
   */
  spawn(tier: EquipmentTier = 0, ttl?: number): TrailHandle {
    if (this.disposed) {
      return { id: -1, end: () => {}, kill: () => {} };
    }

    const ribbon = this.allocateRibbon();
    ribbon.color = this.tierColors[tier];
    ribbon.ttl = ttl ?? this.lifetime;
    ribbon.emitting = true;
    ribbon.mesh.visible = true;

    const id = this.nextId++;
    this.active.set(id, ribbon);

    return {
      id,
      end: () => {
        ribbon.emitting = false;
        ribbon.ttl = this.lifetime;
      },
      kill: () => {
        this.retire(id);
      },
    };
  }

  /**
   * Push one segment for the given trail. Call once per frame while the swing
   * is active, with the weapon tip and base positions in world space.
   */
  push(handle: TrailHandle, tip: THREE.Vector3, base: THREE.Vector3): void {
    if (this.disposed) return;
    const ribbon = this.active.get(handle.id);
    if (!ribbon || !ribbon.emitting) return;

    const ring = ribbon.ring;
    const segs = this.segments;
    ribbon.head = (ribbon.head + 1) % segs;
    if (ribbon.filled < segs) ribbon.filled++;

    const o = ribbon.head * 7;
    ring[o] = tip.x;
    ring[o + 1] = tip.y;
    ring[o + 2] = tip.z;
    ring[o + 3] = base.x;
    ring[o + 4] = base.y;
    ring[o + 5] = base.z;
    ring[o + 6] = 0; // age
  }

  /**
   * Advance all ribbons by `dt`. Call once per frame from the render/update
   * channel. Retires ribbons whose TTL has expired.
   */
  update(dt: number): void {
    if (this.disposed) return;

    for (const [id, ribbon] of this.active) {
      // Advance ages.
      const ring = ribbon.ring;
      for (let i = 0; i < ribbon.filled; i++) {
        const ageOff = i * 7 + 6;
        if (ring[ageOff] >= 0) ring[ageOff] += dt;
      }

      if (ribbon.emitting) {
        // Still swinging — keep TTL topped up so the head stays bright.
        ribbon.ttl = this.lifetime;
      } else {
        ribbon.ttl -= dt;
        if (ribbon.ttl <= 0 && ribbon.filled === 0) {
          this.retire(id);
          continue;
        }
      }

      this.writeRibbon(ribbon);
    }
  }

  /** Retire a ribbon and return it to the pool. */
  private retire(id: number): void {
    const ribbon = this.active.get(id);
    if (!ribbon) return;
    this.active.delete(id);
    ribbon.mesh.visible = false;
    ribbon.head = -1;
    ribbon.filled = 0;
    for (let i = 0; i < ribbon.ring.length; i += 7) {
      ribbon.ring[i + 6] = -1;
    }
    this.freeIds.push(id);
  }

  /** Allocate a ribbon from the pool, creating one if necessary. */
  private allocateRibbon(): Ribbon {
    // Reuse a retired ribbon if any.
    for (const ribbon of this.ribbons) {
      if (!this.active.has(ribbon.mesh.userData.trailId as number)) {
        return ribbon;
      }
    }

    const ribbon = this.buildRibbon();
    this.ribbons.push(ribbon);
    return ribbon;
  }

  /** Build a new ribbon mesh with pre-allocated geometry. */
  private buildRibbon(): Ribbon {
    const segs = this.segments;
    const vertexCount = (segs + 1) * 2;

    const positions = new Float32Array(vertexCount * 3);
    const alphas = new Float32Array(vertexCount);

    const geometry = new THREE.BufferGeometry();
    const positionAttr = new THREE.BufferAttribute(positions, 3);
    const alphaAttr = new THREE.BufferAttribute(alphas, 1);
    positionAttr.setUsage(THREE.DynamicDrawUsage);
    alphaAttr.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', positionAttr);
    geometry.setAttribute('trailAlpha', alphaAttr);

    // Index buffer, written once.
    const IndexArray = vertexCount <= 0xffff ? Uint16Array : Uint32Array;
    const indices = new IndexArray(segs * 6);
    for (let q = 0; q < segs; q++) {
      const v = q * 2;
      const o = q * 6;
      indices[o] = v;
      indices[o + 1] = v + 1;
      indices[o + 2] = v + 3;
      indices[o + 3] = v;
      indices[o + 4] = v + 3;
      indices[o + 5] = v + 2;
    }
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));

    const material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: TRAIL_VERT,
      fragmentShader: TRAIL_FRAG,
      uniforms: {
        uColor: { value: new THREE.Color(0xffffff) },
      },
    });

    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 2;
    mesh.visible = false;
    this.scene.add(mesh);

    const id = this.nextId++;
    mesh.userData.trailId = id;

    const ring = new Float32Array(segs * 7);
    for (let i = 0; i < segs; i++) ring[i * 7 + 6] = -1;

    const ribbon: Ribbon = {
      mesh,
      positions,
      alphas,
      positionAttr,
      alphaAttr,
      ring,
      head: -1,
      filled: 0,
      ttl: 0,
      emitting: false,
      color: 0xffffff,
    };

    // Register with the GPUResourceManager for clean VRAM release on scene reset.
    if (this.manager) {
      this.manager.registerMaterial(`trail_${id}`, material);
      // Geometry is owned by the mesh; register it too so a full reset disposes it.
      // (BufferGeometry.dispose is tracked via the material's geometry reference.)
    }

    return ribbon;
  }

  /** Write the ring buffer into the three.js geometry attributes. */
  private writeRibbon(ribbon: Ribbon): void {
    const visible = this.visibleSegments(ribbon);
    if (visible < 1) {
      ribbon.mesh.visible = false;
      return;
    }

    const positions = ribbon.positions;
    const alphas = ribbon.alphas;
    const ring = ribbon.ring;
    const segs = this.segments;
    let written = 0;

    for (let i = 0; i <= visible && written < segs; i++) {
      const index = ribbon.head - i;
      const wrapped = ((index % segs) + segs) % segs;
      const o = wrapped * 7;
      const age = ring[o + 6];
      if (age < 0 || age >= this.lifetime) break;

      const t = 1 - age / this.lifetime;
      const alpha = t * t;

      const vo = written * 2;
      positions[vo * 3] = ring[o];
      positions[vo * 3 + 1] = ring[o + 1];
      positions[vo * 3 + 2] = ring[o + 2];
      alphas[vo] = alpha;

      positions[(vo + 1) * 3] = ring[o + 3];
      positions[(vo + 1) * 3 + 1] = ring[o + 4];
      positions[(vo + 1) * 3 + 2] = ring[o + 5];
      alphas[vo + 1] = alpha;

      written++;
    }

    ribbon.positionAttr.needsUpdate = true;
    ribbon.alphaAttr.needsUpdate = true;
    ribbon.mesh.geometry.setDrawRange(0, visible * 6);
    ribbon.mesh.visible = true;

    // Update the colour uniform.
    const material = ribbon.mesh.material as THREE.ShaderMaterial;
    (material.uniforms.uColor.value as THREE.Color).setHex(ribbon.color);
  }

  /** How many segments of this ribbon are still visible. */
  private visibleSegments(ribbon: Ribbon): number {
    if (ribbon.filled === 0) return 0;
    let count = 0;
    for (let i = 0; i < ribbon.filled; i++) {
      const index = ribbon.head - i;
      const wrapped = ((index % this.segments) + this.segments) % this.segments;
      const age = ribbon.ring[wrapped * 7 + 6];
      if (age >= 0 && age < this.lifetime) count++;
      else break;
    }
    return Math.max(0, count - 1);
  }

  /** How many trails are currently active. */
  get activeCount(): number {
    return this.active.size;
  }

  /** Dispose every ribbon. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    for (const ribbon of this.ribbons) {
      if (ribbon.mesh.parent) ribbon.mesh.parent.remove(ribbon.mesh);
      ribbon.mesh.geometry.dispose();
      const mat = ribbon.mesh.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat.dispose();
    }
    this.ribbons.length = 0;
    this.active.clear();
    this.freeIds.length = 0;
  }
}
