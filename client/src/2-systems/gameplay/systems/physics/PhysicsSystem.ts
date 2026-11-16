/**
 * PhysicsSystem
 * AABB and Sphere collision detection, raycasting, and physics body management.
 *
 * Integrates with TransformSystem (reads/writes entity positions via Vector3) and
 * SceneGraph (spatial queries). No external physics library — intentionally kept
 * simple for PS1-era game-feel.
 *
 * Usage:
 *   import { PhysicsSystem } from './systems/PhysicsSystem';
 *
 *   const physics = new PhysicsSystem();
 *   physics.addBody(entity.id, { shape: 'aabb', halfExtents: { x: 0.5, y: 1, z: 0.5 }, layer: 'player' });
 *   physics.onCollision((a, b, info) => { ... });
 *   onUpdate((dt) => physics.update(entityPositionMap, dt));
 */

import { Vector3 } from '@engine/1-kernel/core/public-api';
import { gameBus } from '@engine/1-kernel/core/public-api';
import { RapierPhysicsKernel } from '@engine/2-systems/gameplay/systems/physics/RapierPhysicsKernel';
import { SpatialGridSoA } from './SpatialGridSoA';
import { slideVelocity, wallSplatVelocity } from '@engine/2-systems/gameplay/systems/feel/WallSlide';
import {
  COLLISION_MATRIX,
  CollisionGroupRegistry,
  type CollisionLayer,
} from './CollisionGroups';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

// ─── Collision layers ─────────────────────────────────────────────────────────

/**
 * The collision layer type and the interaction matrix live in
 * `./CollisionGroups`, which is the ONE owner of the layer → interaction
 * mapping: the legacy narrow phase and the Rapier backend both read it, and
 * neither of them keeps a copy.
 */
export type { CollisionLayer };
export { COLLISION_MATRIX };

export type PhysicsBackendMode = 'legacy' | 'rapier';

/**
 * Rapier backend surface. PhysicsSystem delegates to whichever implementation is
 * bound: the local `RapierPhysicsKernel` (2-systems) by default, or a
 * `WorkerRapierBackend` (4-runtime) that runs Rapier off the main thread.
 * Layers stay intact: 2-systems only knows the interface; 4-runtime owns the
 * worker client.
 */
export interface RapierBackend {
  isReady(): boolean;
  step(dt?: number): void;
  syncBodyPose(entityId: string, position: Vector3): void;
  getBodyPosition(entityId: string): Vector3 | null;
  getBodyVelocity(entityId: string): Vector3 | null;
  upsertBody(entityId: string, config: PhysicsBodyConfig, bodySnapshot: PhysicsBody): void;
  removeBody(entityId: string): void;
  clear(): void;
  onGravityChanged(nextGravity: Vector3): void;
  /**
   * Wake a body so the solver re-evaluates it on the next step.
   *
   * OPTIONAL: a backend whose solver never sleeps does not need it, and the
   * legacy path has no sleeping bodies at all.
   */
  wakeUp?(entityId: string): boolean;
  raycast(origin: Vector3, direction: Vector3, cfg?: RaycastConfig): RaycastHit[] | null;
  getDiagnostics(): Record<string, unknown>;
}

/**
 * The interaction matrix and the Rapier collision groups derived from it.
 *
 * ONE owner: `CollisionGroupRegistry` reads `COLLISION_MATRIX` and hands the
 * same answer to the legacy narrow phase (`interacts`) and to the Rapier
 * backend (`groupsFor`).
 */
const collisionGroups = new CollisionGroupRegistry(COLLISION_MATRIX);

// ─── Body shapes ──────────────────────────────────────────────────────────────

export interface AABBShape {
  shape: 'aabb';
  /** Half-extents from the body's centre. */
  halfExtents: Vector3;
}

export interface SphereShape {
  shape: 'sphere';
  radius: number;
}

export type CollisionShape = AABBShape | SphereShape;

export interface PhysicsBodyConfig {
  shape: 'aabb' | 'sphere';
  /** For AABB */
  halfExtents?: Vector3;
  /** For Sphere */
  radius?: number;
  layer?: CollisionLayer;
  /** Static bodies never move but everything still collides with them. */
  isStatic?: boolean;
  /** isTrigger = no resolution, only events. */
  isTrigger?: boolean;
  /** Bodies with isSensor only raise events, not collision responses. Same as trigger. */
  isSensor?: boolean;
}

export interface PhysicsBody {
  entityId: string;
  shape: CollisionShape;
  layer: CollisionLayer;
  isStatic: boolean;
  isTrigger: boolean;
  /** Set by PhysicsSystem every frame from the entity position map. */
  position: Vector3;
  /** Velocity applied to dynamic bodies. In world units/second. */
  velocity: Vector3;
  /** Accumulated forces (applied once then cleared). */
  force: Vector3;
  mass: number;
  /** Friction coefficient 0..1 */
  friction: number;
  /** Gravity scale multiplier (0 = no gravity) */
  gravityScale: number;
  /** Whether this body is touching the ground. */
  grounded: boolean;
}

export interface CollisionInfo {
  /** Normalised separation axis pointing from B toward A. */
  normal: Vector3;
  /** Overlap depth along the normal. */
  depth: number;
}

export interface CollisionEvent {
  entityA: string;
  entityB: string;
  info: CollisionInfo;
}

export type CollisionCallback = (event: CollisionEvent) => void;

// ─── Raycast ──────────────────────────────────────────────────────────────────

export interface RaycastHit {
  entityId: string;
  /** Distance from ray origin. */
  distance: number;
  /** World-space hit point. */
  point: Vector3;
  /** Surface normal at hit point. */
  normal: Vector3;
}

export interface RaycastConfig {
  /** Maximum ray distance. Default 1000. */
  maxDistance?: number;
  /** Only test bodies on these layers. */
  layerMask?: CollisionLayer[];
  /** Entities to skip. */
  ignore?: string[];
}

export interface OverlapQueryConfig {
  /** Only include bodies on these layers. */
  layerMask?: CollisionLayer[];
  /** Entity IDs to skip from results. */
  ignore?: string[];
  /** Include trigger/sensor bodies in results. Default false. */
  includeTriggers?: boolean;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function v3add(a: Vector3, b: Vector3): Vector3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}
function v3sub(a: Vector3, b: Vector3): Vector3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}
function v3scale(v: Vector3, s: number): Vector3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}
function v3dot(a: Vector3, b: Vector3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}
function v3len(v: Vector3): number {
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}
function v3norm(v: Vector3): Vector3 {
  const l = v3len(v);
  if (l === 0) return { x: 0, y: 1, z: 0 };
  return v3scale(v, 1 / l);
}
function v3lerp(a: Vector3, b: Vector3, t: number): Vector3 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
}

function resolvePhysicsBackendMode(): PhysicsBackendMode {
  const globalOverride = (globalThis as any).__physicsBackend;
  if (globalOverride === 'rapier' || globalOverride === 'legacy') {
    return globalOverride;
  }

  const envValue = typeof process !== 'undefined'
    ? ((process as any).env?.PHYSICS_BACKEND ?? null)
    : null;
  if (envValue === 'rapier') {
    return 'rapier';
  }

  // Default to Rapier for current physics behavior/falling character support.
  return 'rapier';
}

// ─── Narrow-phase ─────────────────────────────────────────────────────────────

function aabbVsAabb(
  posA: Vector3, extA: Vector3,
  posB: Vector3, extB: Vector3,
): CollisionInfo | null {
  const dx = posB.x - posA.x;
  const dy = posB.y - posA.y;
  const dz = posB.z - posA.z;
  const ox = extA.x + extB.x - Math.abs(dx);
  const oy = extA.y + extB.y - Math.abs(dy);
  const oz = extA.z + extB.z - Math.abs(dz);
  if (ox <= 0 || oy <= 0 || oz <= 0) return null;

  // Minimum overlap axis
  let nx = 0, ny = 0, nz = 0, depth = 0;
  if (ox <= oy && ox <= oz) { depth = ox; nx = dx < 0 ? 1 : -1; }
  else if (oy <= ox && oy <= oz) { depth = oy; ny = dy < 0 ? 1 : -1; }
  else { depth = oz; nz = dz < 0 ? 1 : -1; }

  return { normal: { x: nx, y: ny, z: nz }, depth };
}

function sphereVsSphere(
  posA: Vector3, rA: number,
  posB: Vector3, rB: number,
): CollisionInfo | null {
  const d = v3sub(posA, posB);
  const dist = v3len(d);
  const sumR = rA + rB;
  if (dist >= sumR) return null;
  const depth = sumR - dist;
  const normal = dist > 0 ? v3norm(d) : { x: 0, y: 1, z: 0 };
  return { normal, depth };
}

function sphereVsAabb(
  spherePos: Vector3, radius: number,
  aabbPos: Vector3, extents: Vector3,
): CollisionInfo | null {
  // Closest point on AABB to sphere centre
  const cx = Math.max(aabbPos.x - extents.x, Math.min(spherePos.x, aabbPos.x + extents.x));
  const cy = Math.max(aabbPos.y - extents.y, Math.min(spherePos.y, aabbPos.y + extents.y));
  const cz = Math.max(aabbPos.z - extents.z, Math.min(spherePos.z, aabbPos.z + extents.z));
  const d = v3sub(spherePos, { x: cx, y: cy, z: cz });
  const dist = v3len(d);
  if (dist >= radius) return null;
  const depth = radius - dist;
  const normal = dist > 0 ? v3norm(d) : { x: 0, y: 1, z: 0 };
  return { normal, depth };
}

/**
 * A high-speed impact against static geometry. A REPORT — the physics layer does
 * not apply damage or stun, because it does not own either.
 */
export interface WallSplatEvent {
  entityId: string;
  /** Speed along the contact normal, in m/s, always positive. */
  impactSpeed: number;
  mass: number;
  /** `mass * impactSpeed * PhysicsSystem.wallSplatDamageFactor`. */
  damage: number;
  /** `wallSplatStunBase + impactSpeed * wallSplatStunFactor`. */
  stunSeconds: number;
  normalX: number;
  normalY: number;
  normalZ: number;
}

export type WallSplatCallback = (event: WallSplatEvent) => void;

// ─── PhysicsSystem ────────────────────────────────────────────────────────────

export class PhysicsSystem {
  private bodies: Map<string, PhysicsBody> = new Map();
  private collisionCallbacks: CollisionCallback[] = [];
  private triggerEnterCallbacks: CollisionCallback[] = [];
  private triggerExitCallbacks: CollisionCallback[] = [];
  private lastCollisionCount = 0;
  private lastTriggerEnterCount = 0;
  private lastTriggerExitCount = 0;
  private lastDynamicBodyCount = 0;
  private backendMode: PhysicsBackendMode;
  private rapierKernel: RapierBackend | null;
  private lastMirroredGravity: Vector3 = { x: 0, y: -9.8, z: 0 };

  /** Pairs currently touching (for trigger-enter/exit tracking). */
  private activePairs: Set<string> = new Set();

  /** Broadphase spatial hash over body positions (XZ). Rebuilt each pass. */
  private grid: SpatialGridSoA = new SpatialGridSoA({
    capacity: 8192,
    cellSize: 16,
    bucketCount: 1 << 16,
  });
  /** Reused candidate buffer for grid queries (grown when a cluster overflows it). */
  private pairScratch: Int32Array = new Int32Array(256);

  /** Gravity vector. Default: -9.8 m/s² downward. */
  gravity: Vector3 = { x: 0, y: -9.8, z: 0 };

  /** Maximum slope angle (degrees) treated as ground. */
  maxSlopeAngle: number = 46;

  /**
   * Re-integrate the motion that survives a wall contact, instead of only
   * projecting the velocity for the next frame.
   *
   * WHY THIS IS NEEDED
   * -----------------
   * `update()` integrates position from velocity at line 432 and only THEN runs
   * collision resolution, which depenetrates and cancels the normal velocity
   * component. The tangential motion of the current frame has therefore already
   * been computed and is thrown away — the body stops dead at a wall even when it
   * is travelling mostly ALONG it. That is the classic browser-ARPG sticky wall,
   * and it is invisible in the velocity maths, which is why the resolver looks
   * correct on its own.
   *
   * WHY THE FLAG EXISTS
   * -------------------
   * Because this is a feel change, not a bug fix, and the only honest way to ship
   * a feel change to someone else's game is to let them turn it off. It defaults
   * on because sliding is the correct behaviour; set it false to A/B.
   *
   * Also note it is INERT when Rapier is authoritative: `_resolve` is not called
   * in that mode (`update` passes `!rapierIsAuthoritative`), so the map below is
   * never written. Nothing about the Rapier path changes.
   */
  enableWallSlide: boolean = true;

  // ─── Wall splat ─────────────────────────────────────────────────────────────

  /**
   * Report a high-speed impact against static geometry instead of applying it.
   *
   * ON by default with a deliberately high threshold. At 18 m/s this is a body
   * being THROWN into a wall — a sprint is around 7 m/s, so ordinary running,
   * jumping and every bit of player locomotion stays far below it. That gap is
   * the whole safety margin: an automatic damage-on-wall-hit that also fires for
   * the player walking into a rock is a mechanic nobody asked for.
   */
  enableWallSplat: boolean = true;

  /** Impact speed, in m/s, at which a static contact becomes a splat. */
  wallSplatSpeedThreshold: number = 18;

  /**
   * Restitution applied to the blocked component on a splat. Low on purpose: the
   * combat-feel rule is that the kinetic energy is NOT discarded and the body
   * does not bounce off like rubber. A small return plus tangential friction reads
   * as hitting something solid.
   */
  wallSplatRestitution: number = 0.25;

  /** Tangential friction applied on a splat, matching a scrape rather than a skid. */
  wallSplatFriction: number = 0.7;

  /** Damage scalar: `damage = mass * impactSpeed * this`. */
  wallSplatDamageFactor: number = 0.05;

  /** Stun scalar: `stunSeconds = wallSplatStunBase + impactSpeed * this`. */
  wallSplatStunFactor: number = 0.05;
  wallSplatStunBase: number = 0.25;

  private wallSplatCallbacks: WallSplatCallback[] = [];

  /**
   * Fired when a body hits static geometry above the splat threshold.
   *
   * A REPORT, not an effect. Physics does not own health, damage or stun, and a
   * system that quietly decides how much damage running into a rock costs is a
   * system nobody can retune without editing the solver. The payload carries
   * everything a gameplay layer needs to decide.
   */
  onWallSplat(cb: WallSplatCallback): () => void {
    this.wallSplatCallbacks.push(cb);
    return () => { this.wallSplatCallbacks = this.wallSplatCallbacks.filter((c) => c !== cb); };
  }

  /**
   * Best slide candidate per body for the current step, keyed by entity id, with
   * the contact DEPTH that won the slot.
   *
   * Only the deepest contact is kept rather than summing every contact. Summing
   * over-estimates badly in a corner — a body wedged into two walls would be
   * displaced twice, once per plane, which reads as being ejected sideways. The
   * deepest contact is the wall the body is actually leaning on, and sliding along
   * THAT plane is what the player is asking for.
   */
  private slideCandidates: Map<string, { depth: number; slide: Vector3 }> = new Map();

  /** Reused so `slideVelocity` itself never allocates; the candidate record does. */
  private readonly slideScratch: Vector3 = { x: 0, y: 0, z: 0 };

  /** Reused by the splat path so a fast body does not allocate per contact. */
  private readonly splatScratch: Vector3 = { x: 0, y: 0, z: 0 };

  constructor() {
    this.backendMode = 'legacy';
    this.rapierKernel = null;
    this.switchBackend(resolvePhysicsBackendMode());
  }

  /**
   * Inject a rapier backend (e.g. a `WorkerRapierBackend` from the 4-runtime
   * layer that runs Rapier in a Web Worker). Replaces the local kernel; pass
   * `null` to restore the default local `RapierPhysicsKernel`.
   */
  setRapierBackend(backend: RapierBackend | null): void {
    this.rapierKernel?.clear();
    this.rapierKernel = backend ?? null;
    if (this.backendMode === 'rapier') {
      this.rapierKernel?.onGravityChanged?.(this.gravity);
    }
  }

  getBackendMode(): PhysicsBackendMode {
    return this.backendMode;
  }

  switchBackend(nextMode: PhysicsBackendMode): void {
    if (this.backendMode === nextMode) {
      return;
    }

    this.rapierKernel?.clear();
    // Reuse an injected worker-backed backend; only build a local kernel when
    // none is bound, keeping layers intact (2-systems never imports 4-runtime).
    if (!this.rapierKernel && nextMode === 'rapier') {
      this.rapierKernel = new RapierPhysicsKernel(this.gravity);
    }
    this.backendMode = nextMode;
    this.lastMirroredGravity = { ...this.gravity };
    if (nextMode === 'rapier') {
      this.rapierKernel?.onGravityChanged?.(this.gravity);
    }
  }

  // ─── Body management ────────────────────────────────────────────────────────

  addBody(entityId: string, config: PhysicsBodyConfig): PhysicsBody {
    let shape: CollisionShape;
    if (config.shape === 'sphere') {
      shape = { shape: 'sphere', radius: config.radius ?? 0.5 };
    } else {
      shape = { shape: 'aabb', halfExtents: config.halfExtents ?? { x: 0.5, y: 0.5, z: 0.5 } };
    }

    const body: PhysicsBody = {
      entityId,
      shape,
      layer: config.layer ?? 'environment',
      isStatic: config.isStatic ?? false,
      isTrigger: (config.isTrigger || config.isSensor) ?? false,
      position: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      force: { x: 0, y: 0, z: 0 },
      mass: 1,
      friction: 0.85,
      gravityScale: config.isStatic ? 0 : 1,
      grounded: false,
    };

    this.bodies.set(entityId, body);
    this.rapierKernel?.upsertBody(entityId, config, body);
    gameBus.emit('stateMutation', {
      source: 'PhysicsSystem',
      path: 'physics.bodyAdded',
      changedCount: 1,
    });
    return body;
  }

  removeBody(entityId: string): void {
    this.bodies.delete(entityId);
    this.rapierKernel?.removeBody(entityId);
    // Remove any active pair involving this entity
    this.activePairs.forEach((key) => {
      if (key.includes(entityId)) this.activePairs.delete(key);
    });
    gameBus.emit('stateMutation', {
      source: 'PhysicsSystem',
      path: 'physics.bodyRemoved',
      changedCount: 1,
    });
  }

  getBody(entityId: string): PhysicsBody | undefined {
    return this.bodies.get(entityId);
  }

  setGravityY(gravityY: number): void {
    this.gravity = { ...this.gravity, y: Number.isFinite(gravityY) ? gravityY : -9.81 };
    this.rapierKernel?.onGravityChanged(this.gravity);
    this.lastMirroredGravity = { ...this.gravity };
  }

  hasBody(entityId: string): boolean {
    return this.bodies.has(entityId);
  }

  getBodyIds(): string[] {
    return [...this.bodies.keys()];
  }

  // ─── Forces & velocity ───────────────────────────────────────────────────────

  applyForce(entityId: string, force: Vector3): void {
    const body = this.bodies.get(entityId);
    if (!body || body.isStatic) return;
    body.force.x += force.x;
    body.force.y += force.y;
    body.force.z += force.z;
  }

  setVelocity(entityId: string, vel: Vector3): void {
    const body = this.bodies.get(entityId);
    if (!body || body.isStatic) return;  // ← DEFENSIVE: Skip static bodies
    body.velocity = { ...vel };
  }

  addVelocity(entityId: string, delta: Vector3): void {
    const body = this.bodies.get(entityId);
    if (!body || body.isStatic) return;  // ← DEFENSIVE: Skip static bodies
    body.velocity.x += delta.x;
    body.velocity.y += delta.y;
    body.velocity.z += delta.z;
  }

  getVelocity(entityId: string): Vector3 {
    return { ...(this.bodies.get(entityId)?.velocity ?? { x: 0, y: 0, z: 0 }) };
  }

  // ─── Waking a body ───────────────────────────────────────────────────────────

  /**
   * Wake a body so the solver re-evaluates it on the next step.
   *
   * WHY THIS EXISTS
   * ---------------
   * `PlayerPossessionService.stabilizePhysicsAfterPossession` forces a player
   * body dynamic, restores gravity, clears the velocity and then asks the
   * physics system to "wake up body" — through `(physicsSystem as any).wakeUp`.
   * The `any` cast was hiding the fact that NO SUCH METHOD EXISTED: the guard
   * `if ((physicsSystem as any).wakeUp)` was always false and the call never
   * ran. A method reached through a cast whose existence nobody proved is a
   * method that does not exist.
   *
   * So it exists now, and it does the thing the caller wanted:
   *
   *   1. The kernel body is REBUILT from the current snapshot. The caller
   *      mutates `body.isStatic` and `body.gravityScale` DIRECTLY on the
   *      snapshot, and the kernel keeps its own copy of the body — so without
   *      the rebuild the solver would keep simulating a FIXED body that the
   *      caller had just made dynamic.
   *   2. The kernel body is woken, so Rapier re-evaluates its contacts on the
   *      next step instead of leaving it asleep.
   *
   * The legacy path has no sleeping bodies — every dynamic body is integrated
   * every step — so for it the rebuild is the whole of the work.
   *
   * Returns false when the body does not exist, so a caller can tell "woken"
   * from "there was nothing to wake".
   */
  wakeUp(entityId: string): boolean {
    const body = this.bodies.get(entityId);
    if (!body) return false;

    const kernel = this.rapierKernel;
    if (!kernel) return false;

    kernel.upsertBody(entityId, this.configForBody(body), body);
    kernel.wakeUp?.(entityId);
    return true;
  }

  /**
   * The body config the kernel needs, rebuilt from the CURRENT snapshot.
   *
   * `addBody` takes the config once and never looks at it again; the snapshot
   * is the live state. This is where the two are reconciled.
   */
  private configForBody(body: PhysicsBody): PhysicsBodyConfig {
    const config: PhysicsBodyConfig = {
      shape: body.shape.shape,
      layer: body.layer,
      isStatic: body.isStatic,
      isTrigger: body.isTrigger,
    };
    if (body.shape.shape === 'sphere') {
      config.radius = body.shape.radius;
    } else {
      config.halfExtents = { ...body.shape.halfExtents };
    }
    return config;
  }

  /**
   * The packed Rapier interaction groups for a layer.
   *
   * Exposed so the mapping can be asserted against the matrix rather than
   * inferred from it.
   */
  getCollisionGroups(layer: CollisionLayer): number {
    return collisionGroups.groupsFor(layer);
  }

  /**
   * Do these two layers interact, according to the matrix?
   */
  layersInteract(layerA: CollisionLayer, layerB: CollisionLayer): boolean {
    return collisionGroups.interacts(layerA, layerB);
  }

  // ─── Update ──────────────────────────────────────────────────────────────────

  /**
   * Main update. Call once per frame — or once per FIXED STEP, which is what
   * the game loop's fixed-step backbone wants.
   *
   * @param entityPositions  Current world positions keyed by entity ID.
   * @param deltaTime        Seconds since last frame.
   * @returns                New positions for dynamic bodies (caller applies them).
   *
   * THE DELTA IS THE TIMESTEP. It is handed to the Rapier backend unchanged
   * (after the integration cap), so `world.timestep` and the legacy solver
   * both advance by the same amount. A backend that ignores the delta and
   * steps at its own internal rate is a second clock, and the two disagree
   * exactly when it matters.
   */
  update(
    entityPositions: Map<string, Vector3>,
    deltaTime: number,
  ): Map<string, Vector3> {
    if (
      this.gravity.x !== this.lastMirroredGravity.x ||
      this.gravity.y !== this.lastMirroredGravity.y ||
      this.gravity.z !== this.lastMirroredGravity.z
    ) {
      this.rapierKernel?.onGravityChanged(this.gravity);
      this.lastMirroredGravity = { ...this.gravity };
    }

    const dt = Math.min(deltaTime, 0.05); // cap integration step

    // 1. Sync positions from the game world
    entityPositions.forEach((pos, id) => {
      const body = this.bodies.get(id);
      if (body) body.position = { ...pos };
      this.rapierKernel?.syncBodyPose(id, pos);
    });

    const rapierIsAuthoritative = this.backendMode === 'rapier' && this.rapierKernel?.isReady() === true;
    this.rapierKernel?.step(dt);

    if (rapierIsAuthoritative) {
      this.bodies.forEach((body) => {
        if (body.isStatic) return;
        const simulatedPosition = this.rapierKernel?.getBodyPosition(body.entityId);
        const simulatedVelocity = this.rapierKernel?.getBodyVelocity(body.entityId);
        if (simulatedPosition) body.position = simulatedPosition;
        if (simulatedVelocity) body.velocity = simulatedVelocity;
      });
    }

    // 2. Integrate legacy dynamic bodies only when Rapier is unavailable.
    // The legacy backend owns this step; Rapier already advanced the bodies.
    if (!rapierIsAuthoritative) this.bodies.forEach((body) => {
      if (body.isStatic) return;

      // Apply gravity
      body.velocity.x += this.gravity.x * body.gravityScale * dt;
      body.velocity.y += this.gravity.y * body.gravityScale * dt;
      body.velocity.z += this.gravity.z * body.gravityScale * dt;

      // Apply accumulated forces  (F = ma => a = F/m)
      //
      // Guarded against a zero mass. `0/0` is NaN, and a NaN velocity is terminal
      // for the body: every later integration step propagates it, the body leaves
      // the world, and nothing anywhere reports why. A body with no mass simply
      // cannot be accelerated by force, which is the honest answer.
      const inverseMass = body.mass > 1e-6 ? 1 / body.mass : 0;
      body.velocity.x += body.force.x * inverseMass * dt;
      body.velocity.y += body.force.y * inverseMass * dt;
      body.velocity.z += body.force.z * inverseMass * dt;
      body.force = { x: 0, y: 0, z: 0 };

      // Integrate
      body.position.x += body.velocity.x * dt;
      body.position.y += body.velocity.y * dt;
      body.position.z += body.velocity.z * dt;

      // Horizontal friction (when grounded)
      if (body.grounded) {
        body.velocity.x *= body.friction;
        body.velocity.z *= body.friction;
      }

      body.grounded = false; // reset each frame; collision resolution sets it back
    });

    // 3. Collision callbacks remain in the facade. Rapier owns solid
    // resolution; the legacy narrow phase still reports trigger/contact pairs.
    this._detectAndResolve(!rapierIsAuthoritative);

    // 3b. Re-integrate the motion that survived a wall contact.
    //
    // Placed after resolution and before the output map is built, so the slide is
    // part of the position the caller receives. Cleared every frame, and it is
    // empty by construction when Rapier is authoritative.
    this.applyWallSlide(dt);

    // 4. Build output position map for dynamic bodies
    const result = new Map<string, Vector3>();
    this.bodies.forEach((body) => {
      if (!body.isStatic) result.set(body.entityId, { ...body.position });
    });
    this.lastDynamicBodyCount = result.size;

    return result;
  }

  /**
   * Apply the recorded wall-slide displacements, then clear them.
   *
   * Cleared every step. A candidate left over from a step where the body was not
   * in contact would be applied again, and a body would drift away from a wall it
   * is still pressed against.
   */
  private applyWallSlide(dt: number): void {
    if (this.slideCandidates.size === 0) return;

    this.slideCandidates.forEach((candidate, entityId) => {
      const body = this.bodies.get(entityId);
      if (!body || body.isStatic) return;
      body.position.x += candidate.slide.x * dt;
      body.position.y += candidate.slide.y * dt;
      body.position.z += candidate.slide.z * dt;
      // Rapier, when it owns the step, reads its pose from `syncBodyPose` on the
      // next update; keeping the two in step here avoids a one-frame pop if the
      // backend is switched at runtime.
      this.rapierKernel?.syncBodyPose(entityId, body.position);
    });

    this.slideCandidates.clear();
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      status: 'ok',
      active: true,
      metrics: {
        backendMode: this.backendMode,
        bodyCount: this.bodies.size,
        activePairs: this.activePairs.size,
        dynamicBodies: this.lastDynamicBodyCount,
        lastCollisionCount: this.lastCollisionCount,
        lastTriggerEnterCount: this.lastTriggerEnterCount,
        lastTriggerExitCount: this.lastTriggerExitCount,
        gravity: this.gravity,
        maxSlopeAngle: this.maxSlopeAngle,
        // Surfaced so a "walls feel sticky" report can be answered with the flag
        // instead of a guess.
        wallSlideEnabled: this.enableWallSlide,
        pendingWallSlides: this.slideCandidates.size,
        wallSplatEnabled: this.enableWallSplat,
        wallSplatThreshold: this.wallSplatSpeedThreshold,
        rapier: this.rapierKernel?.getDiagnostics() ?? null,
      },
    };
  }

  // ─── Raycasting ──────────────────────────────────────────────────────────────

  /**
   * Cast a ray and return all hits sorted by distance.
   */
  raycast(origin: Vector3, direction: Vector3, cfg: RaycastConfig = {}): RaycastHit[] {
    if (this.backendMode === 'rapier' && this.rapierKernel?.isReady()) {
      const rapierHits = this.rapierKernel?.raycast(origin, direction, cfg);
      if (rapierHits) {
        return rapierHits;
      }
    }

    const maxDist = cfg.maxDistance ?? 1000;
    const dir = v3norm(direction);
    const hits: RaycastHit[] = [];

    this.bodies.forEach((body) => {
      if (cfg.ignore?.includes(body.entityId)) return;
      if (cfg.layerMask && !cfg.layerMask.includes(body.layer)) return;

      const hit = this._rayVsBody(origin, dir, maxDist, body);
      if (hit) hits.push(hit);
    });

    hits.sort((a, b) => a.distance - b.distance);
    return hits;
  }

  /** Convenience: return only the closest hit or null. */
  raycastFirst(origin: Vector3, direction: Vector3, cfg: RaycastConfig = {}): RaycastHit | null {
    const hits = this.raycast(origin, direction, cfg);
    return hits[0] ?? null;
  }

  // ─── Events ──────────────────────────────────────────────────────────────────

  onCollision(cb: CollisionCallback): () => void {
    this.collisionCallbacks.push(cb);
    return () => { this.collisionCallbacks = this.collisionCallbacks.filter((c) => c !== cb); };
  }

  onTriggerEnter(cb: CollisionCallback): () => void {
    this.triggerEnterCallbacks.push(cb);
    return () => { this.triggerEnterCallbacks = this.triggerEnterCallbacks.filter((c) => c !== cb); };
  }

  onTriggerExit(cb: CollisionCallback): () => void {
    this.triggerExitCallbacks.push(cb);
    return () => { this.triggerExitCallbacks = this.triggerExitCallbacks.filter((c) => c !== cb); };
  }

  // ─── Private ─────────────────────────────────────────────────────────────────

  private _pairKey(a: string, b: string): string {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  }

  private _shouldTest(layerA: CollisionLayer, layerB: CollisionLayer): boolean {
    return collisionGroups.interacts(layerA, layerB);
  }

  private _testPair(bodyA: PhysicsBody, bodyB: PhysicsBody): CollisionInfo | null {
    const sA = bodyA.shape;
    const sB = bodyB.shape;

    if (sA.shape === 'aabb' && sB.shape === 'aabb') {
      return aabbVsAabb(bodyA.position, sA.halfExtents, bodyB.position, sB.halfExtents);
    }
    if (sA.shape === 'sphere' && sB.shape === 'sphere') {
      return sphereVsSphere(bodyA.position, sA.radius, bodyB.position, sB.radius);
    }
    if (sA.shape === 'sphere' && sB.shape === 'aabb') {
      return sphereVsAabb(bodyA.position, sA.radius, bodyB.position, sB.halfExtents);
    }
    if (sA.shape === 'aabb' && sB.shape === 'sphere') {
      const info = sphereVsAabb(bodyB.position, sB.radius, bodyA.position, sA.halfExtents);
      if (info) return { normal: v3scale(info.normal, -1), depth: info.depth };
      return null;
    }
    return null;
  }

  private _detectAndResolve(resolveSolidCollisions = true): void {
    const bodies = Array.from(this.bodies.values());
    const newActivePairs = new Set<string>();
    let collisionCount = 0;
    let triggerEnterCount = 0;
    let triggerExitCount = 0;

    const count = bodies.length;

    // Largest body extent this pass; the broadphase query radius must cover the
    // largest possible partner so no colliding pair is missed.
    let maxRadius = 0;
    for (let i = 0; i < count; i += 1) {
      const b = bodies[i];
      const r =
        b.shape.shape === 'sphere'
          ? b.shape.radius
          : Math.max(b.shape.halfExtents.x, b.shape.halfExtents.y, b.shape.halfExtents.z);
      if (r > maxRadius) maxRadius = r;
    }
    const queryRadius = maxRadius * 2 + 1;

    // Rebuild the grid from current body positions (XZ). Grows once when the
    // population exceeds capacity; steady state is allocation-free.
    if (count > this.grid.capacity) {
      this.grid = new SpatialGridSoA({ capacity: count, cellSize: 16, bucketCount: 1 << 16 });
      this.pairScratch = new Int32Array(Math.max(256, count));
    } else {
      this.grid.clear();
    }
    // The scratch buffer must hold every candidate of a single query (at most
    // `count - 1`), so grow it when the population outgrew it.
    if (this.pairScratch.length < count) {
      this.pairScratch = new Int32Array(Math.max(256, count));
    }
    for (let i = 0; i < count; i += 1) {
      const b = bodies[i];
      this.grid.insert(i, b.position.x, b.position.z);
    }

    // Broadphase: each body queries its cell neighbourhood for candidate
    // partners. Each unordered pair is tested exactly once (lower dense index
    // wins), so static bodies are tested as partners but never as sources of
    // duplicate work.
    for (let i = 0; i < count; i += 1) {
      const a = bodies[i];
      const n = this.grid.queryRadius(a.position.x, a.position.z, queryRadius, this.pairScratch);
      for (let k = 0; k < n; k += 1) {
        const j = this.pairScratch[k];
        if (j === i || j <= i) continue;
        const b = bodies[j];
        if (!this._shouldTest(a.layer, b.layer)) continue;
        if (a.isStatic && b.isStatic) continue;

        const info = this._testPair(a, b);
        if (!info) continue;

        const key = this._pairKey(a.entityId, b.entityId);
        const isTrigger = a.isTrigger || b.isTrigger;

        if (isTrigger) {
          if (!this.activePairs.has(key)) {
            triggerEnterCount += 1;
            this.triggerEnterCallbacks.forEach((cb) => cb({ entityA: a.entityId, entityB: b.entityId, info }));
          }
          newActivePairs.add(key);
        } else {
          // Rapier already resolved solid contacts; keep the facade callbacks
          // without applying a second legacy impulse.
          if (resolveSolidCollisions) this._resolve(a, b, info);
          collisionCount += 1;
          this.collisionCallbacks.forEach((cb) => cb({ entityA: a.entityId, entityB: b.entityId, info }));
        }
      }
    }

    // Trigger exit
    this.activePairs.forEach((key) => {
      if (!newActivePairs.has(key)) {
        const [idA, idB] = key.split('|');
        const a = this.bodies.get(idA);
        const b = this.bodies.get(idB);
        const info: CollisionInfo = { normal: { x: 0, y: 1, z: 0 }, depth: 0 };
        if (a && b) {
          triggerExitCount += 1;
          this.triggerExitCallbacks.forEach((cb) => cb({ entityA: idA, entityB: idB, info }));
        }
      }
    });
    this.activePairs = newActivePairs;
    this.lastCollisionCount = collisionCount;
    this.lastTriggerEnterCount = triggerEnterCount;
    this.lastTriggerExitCount = triggerExitCount;
  }

  private _resolve(a: PhysicsBody, b: PhysicsBody, info: CollisionInfo): void {
    const { normal, depth } = info;

    // ── Wall splat, BEFORE the ordinary impulse ──
    //
    // Ordering is load-bearing. The block below cancels the velocity component
    // along the normal, which leaves nothing for a reflection to work with — the
    // splat has to read the PRE-IMPULSE relative velocity, or every impact would
    // be below the threshold by the time it was measured.
    const splat = this.enableWallSplat ? this.tryWallSplat(a, b, normal) : null;

    // Push apart — distribute based on mass (static = infinite mass)
    const totalMass = (a.isStatic ? 0 : 1) + (b.isStatic ? 0 : 1);
    if (totalMass === 0) return;

    const ratioA = a.isStatic ? 0 : 1 / totalMass;
    const ratioB = b.isStatic ? 0 : 1 / totalMass;
    const push = depth + 0.001; // small bias to prevent re-collision next frame

    if (!a.isStatic) {
      a.position.x += normal.x * push * ratioA;
      a.position.y += normal.y * push * ratioA;
      a.position.z += normal.z * push * ratioA;
    }
    if (!b.isStatic) {
      b.position.x -= normal.x * push * ratioB;
      b.position.y -= normal.y * push * ratioB;
      b.position.z -= normal.z * push * ratioB;
    }

    // Stop velocity component along normal (inelastic collision), UNLESS a splat
    // already produced the correct post-impact velocity for this body.
    const relVel = v3sub(a.velocity, b.velocity);
    const relVelAlongNormal = v3dot(relVel, normal);
    if (relVelAlongNormal < 0) {
      const impulse = relVelAlongNormal;
      if (!a.isStatic && splat?.body !== a) {
        a.velocity.x -= normal.x * impulse * ratioA;
        a.velocity.y -= normal.y * impulse * ratioA;
        a.velocity.z -= normal.z * impulse * ratioA;
      }
      if (!b.isStatic && splat?.body !== b) {
        b.velocity.x += normal.x * impulse * ratioB;
        b.velocity.y += normal.y * impulse * ratioB;
        b.velocity.z += normal.z * impulse * ratioB;
      }
    }

    // Mark grounded when normal has significant upward component
    const upDot = v3dot(normal, { x: 0, y: 1, z: 0 });
    const slopeThreshold = Math.cos((this.maxSlopeAngle * Math.PI) / 180);
    if (!a.isStatic && upDot > slopeThreshold)  a.grounded = true;
    if (!b.isStatic && upDot < -slopeThreshold) b.grounded = true;

    if (!this.enableWallSlide) return;

    // The impulse above already preserved the tangential VELOCITY. What is still
    // missing is the tangential POSITION for this frame, and that needs the dt
    // this method does not have — so the slide is recorded here and applied in
    // `update()`, which does.
    //
    // Skipped for a body that just splatted: its velocity was set to a reflected
    // value, and projecting that onto the plane again would strip the small
    // rebound the splat deliberately left.
    if (!a.isStatic && splat?.body !== a) this.recordSlideCandidate(a, normal, depth);
    if (!b.isStatic && splat?.body !== b) this.recordSlideCandidate(b, normal, depth);
  }

  /**
   * A static contact above the splat speed, resolved and reported.
   *
   * Returns null for everything else: no threshold, a body hitting another body
   * (two mobs colliding is not a wall), a body already separating, or the feature
   * being off. The caller uses the returned `body` to suppress the ordinary
   * impulse for exactly that body, so a dynamic-vs-dynamic pair where one of them
   * happens to be fast keeps the normal behaviour.
   */
  private tryWallSplat(
    a: PhysicsBody,
    b: PhysicsBody,
    normal: Vector3,
  ): { body: PhysicsBody } | null {
    if (a.isStatic === b.isStatic) return null; // body-vs-body is not a wall
    const body = a.isStatic ? b : a;
    if (body.isStatic) return null;

    const other = a.isStatic ? a : b;
    const relVelX = body.velocity.x - other.velocity.x;
    const relVelY = body.velocity.y - other.velocity.y;
    const relVelZ = body.velocity.z - other.velocity.z;

    // `normal` points from the surface toward the body, so moving into it is a
    // NEGATIVE dot product. Same convention as the slide path.
    const into = relVelX * normal.x + relVelY * normal.y + relVelZ * normal.z;
    if (into >= 0) return null;

    const speed = -into;
    if (speed < this.wallSplatSpeedThreshold) return null;

    // The reflection, replacing the plain normal-cancel: a small restitution on
    // the blocked axis, then tangential friction. The combat-feel rule is
    // explicitly that this energy is not discarded and the body is not set to
    // zero.
    wallSplatVelocity(
      { x: relVelX, y: relVelY, z: relVelZ },
      normal,
      this.wallSplatRestitution,
      this.splatScratch,
      // The cap exists so an unclamped projection cannot make a body faster than
      // it could move in open space. Raised to the impact speed here because the
      // DEFAULT 40 m/s cap would flatten every splat into the same velocity,
      // which is the opposite of what a 200 m/s impact should feel like.
      { maxSlideSpeed: speed * 2 },
    );

    // Tangential friction, applied to whatever survived ALONG the wall. Applied
    // here rather than inside `wallSplatVelocity` because that function is a pure
    // reflection and the friction here is this system's tuning, not the
    // feel-layer's default.
    const intoAfter = this.splatScratch.x * normal.x
      + this.splatScratch.y * normal.y
      + this.splatScratch.z * normal.z;
    const tangX = this.splatScratch.x - normal.x * intoAfter;
    const tangY = this.splatScratch.y - normal.y * intoAfter;
    const tangZ = this.splatScratch.z - normal.z * intoAfter;
    const friction = this.wallSplatFriction;

    body.velocity.x = normal.x * intoAfter + tangX * friction;
    body.velocity.y = normal.y * intoAfter + tangY * friction;
    body.velocity.z = normal.z * intoAfter + tangZ * friction;

    const mass = body.mass;
    const damage = mass * speed * this.wallSplatDamageFactor;
    const stunSeconds = this.wallSplatStunBase + speed * this.wallSplatStunFactor;

    if (this.wallSplatCallbacks.length > 0) {
      const event = {
        entityId: body.entityId,
        impactSpeed: speed,
        mass,
        damage,
        stunSeconds,
        normalX: normal.x,
        normalY: normal.y,
        normalZ: normal.z,
      };
      for (const cb of this.wallSplatCallbacks) {
        try {
          cb(event);
        } catch {
          // A listener must not be able to break the solver for every other body.
        }
      }
    }

    return { body };
  }

  private recordSlideCandidate(body: PhysicsBody, normal: Vector3, depth: number): void {
    slideVelocity(body.velocity, normal, this.slideScratch);
    const existing = this.slideCandidates.get(body.entityId);
    if (existing && existing.depth >= depth) return;
    this.slideCandidates.set(body.entityId, {
      depth,
      slide: { x: this.slideScratch.x, y: this.slideScratch.y, z: this.slideScratch.z },
    });
  }

  private _rayVsBody(
    origin: Vector3,
    dir: Vector3,
    maxDist: number,
    body: PhysicsBody,
  ): RaycastHit | null {
    if (body.shape.shape === 'sphere') {
      return this._rayVsSphere(origin, dir, maxDist, body);
    }
    return this._rayVsAabb(origin, dir, maxDist, body);
  }

  private _rayVsAabb(
    origin: Vector3,
    dir: Vector3,
    maxDist: number,
    body: PhysicsBody,
  ): RaycastHit | null {
    const ext = (body.shape as AABBShape).halfExtents;
    const min = v3sub(body.position, ext);
    const max = v3add(body.position, ext);

    let tMin = 0;
    let tMax = maxDist;
    let hitNormal: Vector3 = { x: 0, y: 1, z: 0 };

    const axes: Array<keyof Vector3> = ['x', 'y', 'z'];
    for (const axis of axes) {
      const d = dir[axis];
      const o = origin[axis];
      const mn = min[axis];
      const mx = max[axis];
      if (Math.abs(d) < 1e-10) {
        if (o < mn || o > mx) return null;
      } else {
        let t1 = (mn - o) / d;
        let t2 = (mx - o) / d;
        let n: Vector3 = { x: 0, y: 0, z: 0 };
        if (t1 > t2) { [t1, t2] = [t2, t1]; n[axis] = 1; } else { n[axis] = -1; }
        if (t1 > tMin) { tMin = t1; hitNormal = n; }
        tMax = Math.min(tMax, t2);
        if (tMin > tMax) return null;
      }
    }
    if (tMin < 0) return null;
    const point = v3add(origin, v3scale(dir, tMin));
    return { entityId: body.entityId, distance: tMin, point, normal: hitNormal };
  }

  private _rayVsSphere(
    origin: Vector3,
    dir: Vector3,
    maxDist: number,
    body: PhysicsBody,
  ): RaycastHit | null {
    const r = (body.shape as SphereShape).radius;
    const oc = v3sub(origin, body.position);
    const b = v3dot(oc, dir);
    const c = v3dot(oc, oc) - r * r;
    const disc = b * b - c;
    if (disc < 0) return null;
    const t = -b - Math.sqrt(disc);
    if (t < 0 || t > maxDist) return null;
    const point = v3add(origin, v3scale(dir, t));
    const normal = v3norm(v3sub(point, body.position));
    return { entityId: body.entityId, distance: t, point, normal };
  }

  // ─── Spatial queries ─────────────────────────────────────────────────────────

  private _sphereIntersectsBody(centre: Vector3, radius: number, body: PhysicsBody): boolean {
    if (body.shape.shape === 'sphere') {
      const d = v3len(v3sub(centre, body.position));
      return d < radius + body.shape.radius;
    }
    return sphereVsAabb(centre, radius, body.position, body.shape.halfExtents) !== null;
  }

  /** All entities whose bodies overlap this sphere. */
  overlapSphere(centre: Vector3, radius: number, layerMask?: CollisionLayer[]): string[] {
    const results: string[] = [];
    this.bodies.forEach((body) => {
      if (layerMask && !layerMask.includes(body.layer)) return;
      if (body.isStatic) return;  // ← DEFENSIVE: Exclude static/editor objects
      if (this._sphereIntersectsBody(centre, radius, body)) {
        results.push(body.entityId);
      }
    });
    return results;
  }

  /**
   * Filterable sphere overlap query that preserves the existing overlapSphere API.
   */
  overlapSphereFiltered(centre: Vector3, radius: number, query: OverlapQueryConfig = {}): string[] {
    const results: string[] = [];
    this.bodies.forEach((body) => {
      if (query.layerMask && !query.layerMask.includes(body.layer)) return;
      if (query.ignore?.includes(body.entityId)) return;
      if (!query.includeTriggers && body.isTrigger) return;
      if (body.isStatic) return;  // ← DEFENSIVE: Exclude static/editor objects
      if (this._sphereIntersectsBody(centre, radius, body)) {
        results.push(body.entityId);
      }
    });
    return results;
  }

  /**
   * Ring/donut query in XZ space.
   * Includes entities with distance in [innerRadius, outerRadius].
   */
  overlapRing(
    centre: Vector3,
    innerRadius: number,
    outerRadius: number,
    query: OverlapQueryConfig = {},
  ): string[] {
    const results: string[] = [];
    const minR = Math.max(0, Math.min(innerRadius, outerRadius));
    const maxR = Math.max(innerRadius, outerRadius);

    this.bodies.forEach((body) => {
      if (query.layerMask && !query.layerMask.includes(body.layer)) return;
      if (query.ignore?.includes(body.entityId)) return;
      if (!query.includeTriggers && body.isTrigger) return;

      const dx = body.position.x - centre.x;
      const dz = body.position.z - centre.z;
      const dist = Math.sqrt(dx * dx + dz * dz);
      const bodyRadius = body.shape.shape === 'sphere'
        ? (body.shape as SphereShape).radius
        : v3len((body.shape as AABBShape).halfExtents);

      if (dist + bodyRadius >= minR && dist <= maxR + bodyRadius) {
        results.push(body.entityId);
      }
    });

    return results;
  }

  /**
   * Cone query in XZ space, useful for directional AoE / cleave attacks.
   */
  overlapCone(
    origin: Vector3,
    direction: Vector3,
    range: number,
    angleDeg: number,
    query: OverlapQueryConfig = {},
  ): string[] {
    const results: string[] = [];
    const dir = v3norm({ x: direction.x, y: 0, z: direction.z });
    const cosHalf = Math.cos((Math.max(0, angleDeg) * Math.PI) / 360);

    this.bodies.forEach((body) => {
      if (query.layerMask && !query.layerMask.includes(body.layer)) return;
      if (query.ignore?.includes(body.entityId)) return;
      if (!query.includeTriggers && body.isTrigger) return;

      const to = {
        x: body.position.x - origin.x,
        y: 0,
        z: body.position.z - origin.z,
      };
      const dist = v3len(to);
      if (dist > range) return;
      if (dist <= 1e-5) {
        results.push(body.entityId);
        return;
      }

      const toNorm = v3norm(to);
      const dot = dir.x * toNorm.x + dir.z * toNorm.z;
      if (dot >= cosHalf) results.push(body.entityId);
    });

    return results;
  }

  /** Convenience: are two specific bodies currently overlapping? */
  isOverlapping(entityA: string, entityB: string): boolean {
    const a = this.bodies.get(entityA);
    const b = this.bodies.get(entityB);
    if (!a || !b) return false;
    return this._testPair(a, b) !== null;
  }

  /** Linearly interpolate a body toward a target position (used by AI). */
  moveToward(entityId: string, target: Vector3, speed: number, dt: number): void {
    const body = this.bodies.get(entityId);
    if (!body) return;
    const dir = v3sub(target, body.position);
    const dist = v3len(dir);
    if (dist < 0.01) return;
    const step = Math.min(speed * dt, dist);
    const norm = v3scale(dir, 1 / dist);
    body.position = v3lerp(body.position, v3add(body.position, v3scale(norm, step)), 1);
  }

  /**
   * TIER 0B: Clear all physics state for mode transition cleanup
   * Removes all bodies and resets collision tracking
   * Called during ModeTransitionManager cleanup sequence (STEP 5)
   */
  clear(): void {
    // Clear all physics bodies
    this.bodies.clear();
    this.rapierKernel?.clear();

    // Clear collision tracking
    this.activePairs.clear();

    // Clear callback arrays
    this.collisionCallbacks = [];
    this.triggerEnterCallbacks = [];
    this.triggerExitCallbacks = [];

    // Reset statistics
    this.lastCollisionCount = 0;
    this.lastTriggerEnterCount = 0;
    this.lastTriggerExitCount = 0;
    this.lastDynamicBodyCount = 0;

    getEngineLogger().debug('PhysicsSystem', 'Cleared all physics state (TIER 0B cleanup)');
  }
}
