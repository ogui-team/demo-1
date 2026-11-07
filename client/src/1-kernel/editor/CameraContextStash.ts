// File: client/src/1-kernel/editor/CameraContextStash.ts
// Phase 2 / P1 — Editor State & History.
//
// Data-driven stash for camera contexts. Used by Eject Mode ("Tweak & Keep"):
// the gameplay camera is stashed before the player enters editor fly-cam, the
// fly-cam is tweaked freely, and on exit the stashed context is restored so the
// camera returns exactly to where it was — no drift, no guesswork.
//
// Each context is a plain data object; restore() returns a deep copy so the
// caller cannot mutate a stored context through the returned reference.
//
// Design rules:
//  - Data-driven only: no render, gameplay, or runtime imports.
//  - Plain objects, no three.js, no DOM, no camera class coupling.
//  - Deep-copy on write and read to prevent aliasing bugs.

export type CameraMode = 'editor' | 'gameplay' | 'fly';

export interface CameraContext {
  /** Context name (e.g. 'gameplay-cam', 'editor-fly', 'inspector-closeup'). */
  readonly name: string;
  readonly mode: CameraMode;
  readonly position: { x: number; y: number; z: number };
  readonly rotation: { x: number; y: number; z: number }; // Euler degrees
  readonly target: { x: number; y: number; z: number };
  readonly fov: number;
  readonly near: number;
  readonly far: number;
  readonly timestamp: number;
}

function cloneVec3(v: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  return { x: v.x, y: v.y, z: v.z };
}

function cloneContext(ctx: CameraContext): CameraContext {
  return {
    name: ctx.name,
    mode: ctx.mode,
    position: cloneVec3(ctx.position),
    rotation: cloneVec3(ctx.rotation),
    target: cloneVec3(ctx.target),
    fov: ctx.fov,
    near: ctx.near,
    far: ctx.far,
    timestamp: ctx.timestamp,
  };
}

function nowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export interface CameraContextStashOptions {
  /** Maximum number of contexts to keep (oldest evicted). Default 32. */
  maxContexts?: number;
}

/**
 * Named camera-context stash with deep-copy isolation.
 *
 * stash(name, ctx)   — store a context under a name (replaces existing)
 * restore(name)      — deep copy of the stored context, or undefined
 * pop(name)          — remove and return a deep copy, or undefined
 * active(name)       — mark a context as the current one
 * activeContext()    — deep copy of the active context, or undefined
 * list()             — names of all stashed contexts
 * has(name)          — membership test
 * clear()            — drop all contexts
 */
export class CameraContextStash {
  private readonly contexts = new Map<string, CameraContext>();
  private activeName: string | null = null;
  private readonly maxContexts: number;

  constructor(options: CameraContextStashOptions = {}) {
    this.maxContexts = options.maxContexts ?? 32;
  }

  /** Number of stashed contexts. */
  get count(): number {
    return this.contexts.size;
  }

  /** The name of the active context, or null. */
  get active(): string | null {
    return this.activeName;
  }

  /**
   * Store (or replace) a camera context under `name`.
   *
   * A deep copy is stored, so later mutation of `ctx` does not alter the stash.
   * When the stash is full, the oldest-inserted context is evicted.
   */
  stash(name: string, ctx: CameraContext): void {
    const stored: CameraContext = {
      name,
      mode: ctx.mode,
      position: cloneVec3(ctx.position),
      rotation: cloneVec3(ctx.rotation),
      target: cloneVec3(ctx.target),
      fov: ctx.fov,
      near: ctx.near,
      far: ctx.far,
      timestamp: ctx.timestamp ?? nowMs(),
    };

    if (this.contexts.has(name)) {
      // Replace in place, preserving insertion order position is not needed;
      // delete and re-add to mark as most-recently used for eviction.
      this.contexts.delete(name);
    } else if (this.contexts.size >= this.maxContexts) {
      // Evict the oldest-inserted context.
      const firstKey = this.contexts.keys().next().value;
      if (firstKey !== undefined) this.contexts.delete(firstKey);
    }
    this.contexts.set(name, stored);
  }

  /** True when a context is stored under `name`. */
  has(name: string): boolean {
    return this.contexts.has(name);
  }

  /**
   * Return a deep copy of the stored context, or undefined when absent.
   *
   * The caller may freely mutate the returned object without affecting the stash.
   */
  restore(name: string): CameraContext | undefined {
    const stored = this.contexts.get(name);
    return stored ? cloneContext(stored) : undefined;
  }

  /** Remove and return a deep copy of the context, or undefined when absent. */
  pop(name: string): CameraContext | undefined {
    const stored = this.contexts.get(name);
    if (!stored) return undefined;
    this.contexts.delete(name);
    if (this.activeName === name) this.activeName = null;
    return cloneContext(stored);
  }

  /** Mark `name` as the active context. Returns true when the name exists. */
  setActive(name: string): boolean {
    if (!this.contexts.has(name)) return false;
    this.activeName = name;
    return true;
  }

  /**
   * Deep copy of the active context, or undefined when none is active.
   */
  activeContext(): CameraContext | undefined {
    if (this.activeName === null) return undefined;
    return this.restore(this.activeName);
  }

  /** Names of all stashed contexts (insertion order). */
  list(): string[] {
    return [...this.contexts.keys()];
  }

  /** Drop all contexts and clear the active reference. */
  clear(): void {
    this.contexts.clear();
    this.activeName = null;
  }
}

export const cameraContextStash = new CameraContextStash();
