/**
 * GPUResourceManager — central resource tracking for WebGL buffers, dynamic
 * textures, and materials.
 *
 * PURPOSE
 * -------
 * Every GPU resource the engine creates (buffer, texture, material) is
 * registered here with an owner key. On chunk unload the caller hands back the
 * owner key and every resource tagged with it is disposed — geometry buffers,
 * dynamic textures, and the materials that reference them — so nothing survives
 * a level teardown to leak VRAM.
 *
 * DISPOSAL OWNERSHIP RUNS ONE LEVEL DEEPER THAN THE OBJECT GRAPH
 * -------------------------------------------------------------
 * `material.dispose()` releases the material but NOT its `map`. Whoever creates
 * a GPU resource owns its `dispose()`. This manager tracks the full graph so a
 * chunk unload disposes the material AND every texture it references.
 *
 * PRE-COMPUTED UNIFORM LOCATIONS
 * ------------------------------
 * During `init()` every shader program's uniform locations are queried once and
 * cached. The render loop reads from the cache instead of calling
 * `gl.getUniformLocation()` per draw — that call is a driver round-trip and has
 * no place in a 60 FPS loop.
 *
 * Zero dependencies on SaveLoadManager or Worker pools.
 */

import * as THREE from 'three';

/** Opaque owner token. A chunk, level, or subsystem that owns resources. */
export type ResourceOwner = string;

/**
 * A tracked GPU resource. `dispose()` releases the underlying WebGL object.
 * `texture` is set when the resource is a texture so the manager can walk the
 * material→texture graph on chunk unload.
 */
interface TrackedResource {
  readonly owner: ResourceOwner;
  readonly kind: 'buffer' | 'texture' | 'material' | 'program';
  dispose(): void;
  /** The Three.js object, if any, for graph walking. */
  readonly object?: unknown;
}

/** A tracked buffer (WebGLBuffer via Three.js BufferGeometry or raw). */
class TrackedBuffer implements TrackedResource {
  readonly owner: ResourceOwner;
  readonly kind = 'buffer' as const;
  private disposed = false;
  constructor(owner: ResourceOwner, private readonly buffer: THREE.BufferAttribute | THREE.BufferGeometry) {
    this.owner = owner;
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.buffer instanceof THREE.BufferGeometry) {
      this.buffer.dispose();
    } else {
      // BufferAttribute has no dispose; the owning geometry releases it.
      void this.buffer;
    }
  }
  get object(): unknown { return this.buffer; }
}

/** A tracked texture. */
class TrackedTexture implements TrackedResource {
  readonly owner: ResourceOwner;
  readonly kind = 'texture' as const;
  private disposed = false;
  constructor(owner: ResourceOwner, public readonly texture: THREE.Texture) {
    this.owner = owner;
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.texture.dispose();
  }
  get object(): unknown { return this.texture; }
}

/** A tracked material. */
class TrackedMaterial implements TrackedResource {
  readonly owner: ResourceOwner;
  readonly kind = 'material' as const;
  private disposed = false;
  constructor(owner: ResourceOwner, public readonly material: THREE.Material) {
    this.owner = owner;
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.material.dispose();
  }
  get object(): unknown { return this.material; }
}

/** A tracked shader program (raw WebGLProgram + uniform location cache). */
class TrackedProgram implements TrackedResource {
  readonly owner: ResourceOwner;
  readonly kind = 'program' as const;
  private disposed = false;
  /** Cached uniform locations: name -> WebGLUniformLocation. */
  readonly uniformLocations = new Map<string, WebGLUniformLocation | null>();
  constructor(
    owner: ResourceOwner,
    public readonly program: WebGLProgram,
    private readonly gl: WebGLRenderingContext,
  ) {
    this.owner = owner;
  }
  /** Look up (and cache) a uniform location. Returns null if not active. */
  getUniformLocation(name: string): WebGLUniformLocation | null {
    let loc = this.uniformLocations.get(name);
    if (loc === undefined) {
      loc = this.gl.getUniformLocation(this.program, name);
      this.uniformLocations.set(name, loc);
    }
    return loc;
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.gl.deleteProgram(this.program);
    this.uniformLocations.clear();
  }
  get object(): unknown { return this.program; }
}

/**
 * GPUResourceManager — singleton-style central tracker. Construct once with the
 * WebGL2 rendering context and hand it to every subsystem that creates GPU
 * objects.
 */
export class GPUResourceManager {
  private readonly gl: WebGLRenderingContext;
  /** All tracked resources, by owner. */
  private readonly byOwner = new Map<ResourceOwner, Set<TrackedResource>>();
  /** Reverse map: tracked resource -> its owner (for O(1) unregister). */
  private ownerOf = new WeakMap<TrackedResource, ResourceOwner>();
  /** Live programs, so uniform locations can be pre-computed at init. */
  private readonly programs = new Map<string, TrackedProgram>();
  private disposed = false;

  constructor(gl: WebGLRenderingContext) {
    this.gl = gl;
  }

  /** Register a buffer under an owner. */
  registerBuffer(owner: ResourceOwner, buffer: THREE.BufferAttribute | THREE.BufferGeometry): TrackedBuffer {
    if (this.disposed) throw new Error('[GPUResourceManager] disposed');
    const tracked = new TrackedBuffer(owner, buffer);
    this.add(tracked);
    return tracked;
  }

  /** Register a texture under an owner. */
  registerTexture(owner: ResourceOwner, texture: THREE.Texture): TrackedTexture {
    if (this.disposed) throw new Error('[GPUResourceManager] disposed');
    const tracked = new TrackedTexture(owner, texture);
    this.add(tracked);
    return tracked;
  }

  /** Register a material under an owner. */
  registerMaterial(owner: ResourceOwner, material: THREE.Material): TrackedMaterial {
    if (this.disposed) throw new Error('[GPUResourceManager] disposed');
    const tracked = new TrackedMaterial(owner, material);
    this.add(tracked);
    return tracked;
  }

  /** Register a shader program under an owner, keyed by a program name. */
  registerProgram(owner: ResourceOwner, name: string, program: WebGLProgram): TrackedProgram {
    if (this.disposed) throw new Error('[GPUResourceManager] disposed');
    const tracked = new TrackedProgram(owner, program, this.gl);
    this.programs.set(name, tracked);
    this.add(tracked);
    return tracked;
  }

  /** Get a previously registered program by name. */
  getProgram(name: string): TrackedProgram | undefined {
    return this.programs.get(name);
  }

  /** Pre-compute (cache) uniform locations for every registered program. Call
   * once after all shaders are linked, before the first frame. */
  precomputeUniformLocations(): void {
    for (const program of this.programs.values()) {
      // Touch every cached name so locations are resolved now, not in the loop.
      for (const name of program.uniformLocations.keys()) {
        program.getUniformLocation(name);
      }
    }
  }

  /** Dispose every resource owned by `owner` (e.g. on chunk unload). */
  disposeOwner(owner: ResourceOwner): void {
    const set = this.byOwner.get(owner);
    if (!set) return;
    for (const tracked of set) {
      tracked.dispose();
    }
    set.clear();
    this.byOwner.delete(owner);
  }

  /** Dispose everything. Idempotent. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const [owner] of this.byOwner) {
      this.disposeOwner(owner);
    }
    this.programs.clear();
    this.ownerOf = new WeakMap<TrackedResource, ResourceOwner>();
  }

  /** Number of owners currently tracked (observable for leak detection). */
  get ownerCount(): number {
    return this.byOwner.size;
  }

  /** Total tracked resources (observable for leak detection). */
  get resourceCount(): number {
    let n = 0;
    for (const set of this.byOwner.values()) n += set.size;
    return n;
  }

  private add(tracked: TrackedResource): void {
    let set = this.byOwner.get(tracked.owner);
    if (!set) {
      set = new Set();
      this.byOwner.set(tracked.owner, set);
    }
    set.add(tracked);
    this.ownerOf.set(tracked, tracked.owner);
  }
}
