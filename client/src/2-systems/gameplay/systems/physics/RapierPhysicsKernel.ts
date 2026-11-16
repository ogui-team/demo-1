import type { Vector3 } from '@engine/1-kernel/core/public-api';
import type {
  CollisionLayer,
  PhysicsBody,
  PhysicsBodyConfig,
  RaycastConfig,
  RaycastHit,
} from '@engine/2-systems/gameplay/systems/physics/PhysicsSystem';
import { CollisionGroupRegistry } from '@engine/2-systems/gameplay/systems/physics/CollisionGroups';
import { getEngineLogger } from '@engine/0-foundation/logging/EngineLogger';

export interface RapierWorld {
  createRigidBody: (desc: unknown) => unknown;
  createCollider: (desc: unknown, body?: unknown) => unknown;
  removeRigidBody: (body: unknown) => void;
  step: () => void;
  timestep?: number;
  intersectionsWithRay: (ray: unknown, maxToi: number, solid: boolean, callback: (collider: unknown, hit: unknown) => boolean) => void;
}

export interface RapierRuntime {
  World: new (gravity: { x: number; y: number; z: number }) => RapierWorld;
  RigidBodyDesc: {
    fixed: () => unknown;
    dynamic: () => unknown;
    kinematicPositionBased: () => unknown;
  };
  ColliderDesc: {
    cuboid: (hx: number, hy: number, hz: number) => unknown;
    ball: (r: number) => unknown;
  };
  Ray: new (...args: unknown[]) => unknown;
  init: (options?: unknown) => Promise<RapierRuntime> | Promise<void>;
}

/**
 * The collision groups, derived from the ONE interaction matrix.
 *
 * The legacy narrow phase and the Rapier backend used to answer "do these two
 * layers interact?" from two different places, and they disagreed: the legacy
 * path honoured the matrix, the Rapier path set no groups at all and so
 * collided everything with everything. Both read the matrix now.
 */
const collisionGroups = new CollisionGroupRegistry();

/**
 * The timestep used when a caller does not supply one.
 *
 * 1/60 s, the rate the server ticks at. A backend stepping at some other
 * rate would drift away from the server's authority, which is the one thing
 * the physics has to agree with.
 */
export const DEFAULT_RAPIER_TIMESTEP = 1 / 60;

interface RapierBodyRecord {
  body: unknown;
  collider: unknown;
}

interface RapierRayHit {
  toi?: number;
  normal?: { x?: number; y?: number; z?: number };
}

interface RapierBodyMeta {
  layer: CollisionLayer;
  isTrigger: boolean;
}

function v3len(v: Vector3): number {
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

function v3norm(v: Vector3): Vector3 {
  const len = v3len(v);
  if (len <= 1e-8) {
    return { x: 0, y: 1, z: 0 };
  }
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

/**
 * Minimal Rapier scaffold that mirrors lifecycle calls from PhysicsSystem.
 *
 * WHAT THIS KERNEL IS, AND IS NOT
 * -------------------------------
 * It is the SOLVER for the bodies `PhysicsSystem` owns — mobs, projectiles,
 * world objects. It is NOT the authority for the player's movement: the
 * hand-rolled capsule solver in `3-network` (`CollisionAuthoritySystem` +
 * `NetworkMovementPrediction`) is, because it has server parity and this does
 * not. Nothing here may be wired in front of the capsule solver.
 *
 * Within `PhysicsSystem` itself, the backend IS authoritative for the bodies
 * it owns whenever the backend mode is `'rapier'` — which is the default. The
 * legacy narrow phase still runs, but only to REPORT trigger/contact pairs;
 * the solid resolution is Rapier's. (An earlier version of this file's header
 * claimed the opposite, and the claim was read as evidence during review.)
 */
export class RapierPhysicsKernel {
  private rapier: RapierRuntime | null = null;
  private world: RapierWorld | null = null;
  private readonly bodies = new Map<string, RapierBodyRecord>();
  private readonly bodyMeta = new Map<string, RapierBodyMeta>();
  private readonly colliderToEntity = new WeakMap<object, string>();
  private initialized = false;
  private readonly initPromise: Promise<void>;

  /**
   * @param gravity  The world's gravity.
   * @param runtime  An already-initialised Rapier runtime. When omitted the
   *                 kernel imports `@dimforge/rapier3d-compat` itself. The
   *                 seam exists so a caller that already has a runtime (or a
   *                 test with a stand-in world) does not have to pay for a
   *                 second, asynchronous initialisation.
   */
  constructor(private gravity: Vector3, runtime?: RapierRuntime) {
    if (runtime) {
      this.rapier = runtime;
      this.world = new runtime.World({ x: gravity.x, y: gravity.y, z: gravity.z });
      this.initialized = true;
      this.initPromise = Promise.resolve();
    } else {
      this.initPromise = this.bootstrap();
    }
  }

  private async bootstrap(): Promise<void> {
    try {
      const moduleRef = await import('@dimforge/rapier3d-compat');
      const initFn = (moduleRef as { init?: (opts?: unknown) => Promise<RapierRuntime> | Promise<void> }).init;
      if (typeof initFn === 'function') {
        await initFn({});
      }

      const rapier = ((moduleRef as unknown as { default?: RapierRuntime }).default ?? moduleRef) as RapierRuntime;
      if (!rapier || typeof rapier.World !== 'function') {
        throw new Error('Rapier runtime failed to initialize or export World');
      }

      this.rapier = rapier;
      this.world = new rapier.World({ x: this.gravity.x, y: this.gravity.y, z: this.gravity.z });
      this.initialized = true;
      getEngineLogger().debug('RapierPhysicsKernel', 'Initialized');
    } catch (error) {
      this.initialized = false;
      this.rapier = null;
      this.world = null;
      getEngineLogger().warn('RapierPhysicsKernel', 'Initialization failed; staying passive.', error);
    }
  }

  onGravityChanged(nextGravity: Vector3): void {
    this.gravity = { ...nextGravity };
    if (!this.world) {
      return;
    }
    if ('gravity' in this.world) {
      this.world.gravity = { x: nextGravity.x, y: nextGravity.y, z: nextGravity.z };
    }
  }

  upsertBody(entityId: string, config: PhysicsBodyConfig, bodySnapshot: PhysicsBody): void {
    if (!this.initialized || !this.rapier || !this.world) {
      return;
    }

    if (this.bodies.has(entityId)) {
      this.removeBody(entityId);
    }

    let bodyDesc: any;
    if (config.isStatic) {
      bodyDesc = this.rapier.RigidBodyDesc.fixed();
    } else if (config.isTrigger || config.isSensor) {
      bodyDesc = this.rapier.RigidBodyDesc.kinematicPositionBased();
    } else {
      bodyDesc = this.rapier.RigidBodyDesc.dynamic();
    }

    if (typeof bodyDesc.setTranslation === 'function') {
      bodyDesc = bodyDesc.setTranslation(
        bodySnapshot.position.x,
        bodySnapshot.position.y,
        bodySnapshot.position.z,
      );
    }

    const rigidBody = this.world.createRigidBody(bodyDesc);

    let colliderDesc: any;
    if (config.shape === 'sphere') {
      colliderDesc = this.rapier.ColliderDesc.ball(config.radius ?? 0.5);
    } else {
      const halfExtents = config.halfExtents ?? { x: 0.5, y: 0.5, z: 0.5 };
      colliderDesc = this.rapier.ColliderDesc.cuboid(halfExtents.x, halfExtents.y, halfExtents.z);
    }

    if (config.isTrigger || config.isSensor) {
      if (typeof colliderDesc.setSensor === 'function') {
        colliderDesc = colliderDesc.setSensor(true);
      }
    }

    // THE INTERACTION GROUPS COME FROM THE MATRIX.
    //
    // Without this the collider has the default groups — everything
    // interacts with everything — while the legacy narrow phase skips every
    // pair the matrix does not list. Two owners of one mapping, disagreeing.
    const layer = config.layer ?? bodySnapshot.layer;
    const groups = collisionGroups.groupsFor(layer);
    if (typeof colliderDesc.setCollisionGroups === 'function') {
      colliderDesc = colliderDesc.setCollisionGroups(groups);
    }

    const collider = this.world.createCollider(colliderDesc, rigidBody);
    this.bodies.set(entityId, { body: rigidBody, collider });
    this.bodyMeta.set(entityId, {
      layer,
      isTrigger: (config.isTrigger || config.isSensor) ?? false,
    });

    if (collider && typeof collider === 'object') {
      this.colliderToEntity.set(collider as object, entityId);
    }
  }

  syncBodyPose(entityId: string, position: Vector3): void {
    const record = this.bodies.get(entityId);
    if (!record) {
      return;
    }

    const body = record.body as any;
    if (typeof body.setTranslation === 'function') {
      body.setTranslation({ x: position.x, y: position.y, z: position.z }, true);
    }
  }

  getBodyPosition(entityId: string): Vector3 | null {
    const record = this.bodies.get(entityId);
    if (!record) return null;
    const body = record.body as any;
    const translation = typeof body?.translation === 'function' ? body.translation() : null;
    if (!translation || ![translation.x, translation.y, translation.z].every(Number.isFinite)) return null;
    return { x: translation.x, y: translation.y, z: translation.z };
  }

  getBodyVelocity(entityId: string): Vector3 | null {
    const record = this.bodies.get(entityId);
    if (!record) return null;
    const body = record.body as any;
    const velocity = typeof body?.linvel === 'function' ? body.linvel() : null;
    if (!velocity || ![velocity.x, velocity.y, velocity.z].every(Number.isFinite)) return null;
    return { x: velocity.x, y: velocity.y, z: velocity.z };
  }

  /**
   * Advance the world by `dt` seconds.
   *
   * THE TIMESTEP IS SET, NOT ASSUMED. `world.timestep` is what Rapier
   * integrates with, and it defaults to 1/60 — so a kernel that ignored the
   * caller's delta would silently run at 60 Hz whatever the caller asked
   * for, and the simulation would be frame-rate dependent in the one place
   * that was supposed to be fixed. The delta is also what the legacy solver
   * integrates with, so setting it keeps the two backends in step.
   */
  step(dt: number = DEFAULT_RAPIER_TIMESTEP): void {
    if (!this.initialized || !this.world) {
      return;
    }
    const timestep = Number.isFinite(dt) && dt > 0 ? dt : DEFAULT_RAPIER_TIMESTEP;
    if ('timestep' in this.world) {
      this.world.timestep = timestep;
    }
    if (typeof this.world.step === 'function') {
      this.world.step();
    }
  }

  /**
   * Wake a body so Rapier re-evaluates its contacts on the next step.
   *
   * Returns false when the body is unknown to this kernel.
   */
  wakeUp(entityId: string): boolean {
    const record = this.bodies.get(entityId);
    if (!record) return false;
    const body = record.body as any;
    if (typeof body.wakeUp === 'function') {
      body.wakeUp();
      return true;
    }
    // A runtime without sleeping bodies needs no wake: every dynamic body is
    // re-evaluated on every step.
    return true;
  }

  removeBody(entityId: string): void {
    if (!this.world) {
      this.bodies.delete(entityId);
      return;
    }
    const record = this.bodies.get(entityId);
    if (!record) {
      return;
    }

    const body = record.body as any;
    if (typeof this.world.removeRigidBody === 'function') {
      this.world.removeRigidBody(body);
    }

    this.bodies.delete(entityId);
    this.bodyMeta.delete(entityId);
  }

  clear(): void {
    for (const entityId of this.bodies.keys()) {
      this.removeBody(entityId);
    }
    this.bodies.clear();
    this.bodyMeta.clear();
  }

  isReady(): boolean {
    return this.initialized && this.world !== null;
  }

  raycast(origin: Vector3, direction: Vector3, cfg: RaycastConfig = {}): RaycastHit[] | null {
    if (!this.isReady() || !this.rapier || !this.world) {
      return null;
    }

    const RayCtor = (this.rapier as { Ray?: new (...args: unknown[]) => unknown }).Ray;
    if (typeof RayCtor !== 'function') {
      return null;
    }

    if (typeof this.world.intersectionsWithRay !== 'function') {
      return null;
    }

    const maxDistance = cfg.maxDistance ?? 1000;
    const ignore = new Set(cfg.ignore ?? []);
    const layerMask = cfg.layerMask ? new Set(cfg.layerMask) : null;
    const dir = v3norm(direction);
    const ray = new RayCtor(origin, dir);
    const hits: RaycastHit[] = [];

    try {
      this.world.intersectionsWithRay(
        ray,
        maxDistance,
        true,
        (collider: unknown, rawHit: unknown) => {
          const hit = rawHit as RapierRayHit;
          const entityId = this.resolveEntityId(collider);
          if (!entityId || ignore.has(entityId)) {
            return true;
          }

          const meta = this.bodyMeta.get(entityId);
          if (!meta) {
            return true;
          }
          if (layerMask && !layerMask.has(meta.layer)) {
            return true;
          }

          const toi = typeof hit?.toi === 'number' ? hit.toi : null;
          if (toi === null || !Number.isFinite(toi) || toi < 0 || toi > maxDistance) {
            return true;
          }

          hits.push({
            entityId,
            distance: toi,
            point: {
              x: origin.x + dir.x * toi,
              y: origin.y + dir.y * toi,
              z: origin.z + dir.z * toi,
            },
            normal: {
x: typeof hit?.normal?.x === 'number' ? hit.normal.x : 0,
y: typeof hit?.normal?.y === 'number' ? hit.normal.y : 1,
z: typeof hit?.normal?.z === 'number' ? hit.normal.z : 0,
            },
          });
          return true;
        },
      );
    } catch (error) {
      getEngineLogger().warn('RapierPhysicsKernel', 'Raycast failed; falling back to legacy raycast.', error);
      return null;
    }

    hits.sort((a, b) => a.distance - b.distance);
    return hits;
  }

  private resolveEntityId(collider: unknown): string | null {
    if (!collider) {
      return null;
    }

    if (typeof collider === 'object') {
      const byWeakMap = this.colliderToEntity.get(collider as object);
      if (byWeakMap) {
        return byWeakMap;
      }
    }

    const handle = typeof (collider as { handle?: unknown })?.handle === 'number' ? (collider as { handle: number }).handle : null;
    if (handle !== null) {
      for (const [entityId, record] of this.bodies) {
        const recordHandle = (record.collider as { handle?: number })?.handle;
        if (typeof recordHandle === 'number' && recordHandle === handle) {
          return entityId;
        }
      }
    }

    return null;
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      initialized: this.initialized,
      mirroredBodies: this.bodies.size,
      initPending: !this.initialized,
      hasWorld: this.world !== null,
      hasRayQuery: this.world !== null && typeof this.world.intersectionsWithRay === 'function',
      // The timestep the world is actually integrating with. A backend that
      // ignored the caller's delta would report Rapier's default here while
      // the caller believed it had asked for something else.
      worldTimestep: typeof this.world?.timestep === 'number' ? this.world.timestep : null,
      collisionGroupLayers: collisionGroups.knownLayers(),
      unencodableCollisionLayers: collisionGroups.unencodableLayers(),
    };
  }

  getInitPromise(): Promise<void> {
    return this.initPromise;
  }
}
