import type { ActorMotionProfile, ActorRecord } from './ActorContract';
import type { Vector3 as Vec3 } from '@shared/contracts';
export type { Vec3 };

export interface RuntimeWorldObjectState {
  id: string;
  entityType: string;
  position: Vec3;
  rotation: Vec3;
  renderData: {
    meshType: string;
    color: number;
    geometry: Record<string, unknown>;
  };
}

export interface AuthoritativeActorRuntimeHost {
  sessionId: string;
  hasActiveActors(): boolean;
  resolveMovement(actor: RuntimeActorRecord, desiredStep: Vec3, halfExtents: Vec3, collisionRadius: number): Vec3;
  upsertWorldObject(object: RuntimeWorldObjectState, halfExtents: Vec3): boolean;
  removeWorldObject(id: string): boolean;
  broadcastWorldObjectPlacedOrUpdated(object: RuntimeWorldObjectState, existed: boolean): void;
  broadcastWorldObjectRemoved(id: string): void;
}

export interface AuthoritativeActorProfile {
  id: string;
  entityType: string;
  halfExtents: Vec3;
  collisionRadius: number;
  renderData: RuntimeWorldObjectState['renderData'];
  motion: ActorMotionProfile;
  createObjectId(sessionId: string): string;
  resolveSpawnPosition(): Vec3;
  /**
   * Where this actor wants to be, and how close counts as arrived.
   *
   * `dt` is passed so a profile can advance its own timers correctly. A profile
   * that keeps time internally by assuming a fixed 60 Hz step is wrong at every
   * tick rate other than 60 — and the server tick rate is a constructor
   * parameter, so that is a real configuration, not a hypothetical.
   */
  resolveGoal(actor: RuntimeActorRecord, dt: number): { position: Vec3; stopRange: number };
  /**
   * How many live instances this profile may have at once.
   *
   * Optional, defaulting to one, so every existing profile keeps its current
   * meaning. Phase 2 needs this because a frontier pack is many mobs of the
   * SAME archetype, not one mob per archetype — without a cap the runtime
   * would happily spawn an unbounded population and the tick cost would scale
   * with whatever the spawner happened to ask for.
   */
  maxInstances?: number;
  /**
   * Only spawn an instance when the session can afford another one.
   *
   * The budget check lives on the profile rather than inside the runtime
   * because "can this session afford another mob" is a property of the world's
   * population, not of the actor system. Returning false means the spawn is
   * simply skipped; nothing is torn down and nothing is queued, because a
   * deferred spawn queue is exactly the kind of state that turns a dropped
   * frame into a stampede a few ticks later.
   */
  canSpawnInstance?: (liveInstances: number) => boolean;
}

export interface RuntimeActorRecord extends ActorRecord {
  halfExtents: Vec3;
  collisionRadius: number;
}

export class AuthoritativeActorRuntime {
  private readonly host: AuthoritativeActorRuntimeHost;
  private readonly profiles = new Map<string, AuthoritativeActorProfile>();
  private readonly actors = new Map<string, RuntimeActorRecord>();
  private lastUpdatedActors = 0;
  private lastMovedActors = 0;
  private lastSpawnBudgetRefusals = 0;

  constructor(host: AuthoritativeActorRuntimeHost) {
    this.host = host;
  }

  registerProfile(profile: AuthoritativeActorProfile): void {
    this.profiles.set(profile.id, profile);
  }

  /**
   * Spawn one more instance of a profile, up to its cap.
   *
   * THE SIBLING OF `ensureSingleton`, not its replacement.
   *
   * `ensureSingleton` keys actors by `profileId`, so a second call is a no-op —
   * which is why a 50-mob pack could never be expressed. This keys by a unique
   * instance id instead, so N calls produce N actors. The tick driver, the
   * lifecycle and the broadcast path are shared, because they were never the
   * thing that limited the population; the *identity key* was.
   *
   * The id scheme is `profileId#n` rather than a random string on purpose:
   * spawn order must be reproducible for the determinism hash, and a counter
   * is reproducible where `Math.random()` is not. See
   * docs/AURELIA_MP_SPRINT_MARATHON.md — the frontier world builder is
   * explicitly forbidden from using `Math.random()` for the same reason.
   */
  ensureInstance(profileId: string): RuntimeActorRecord | null {
    if (!this.host.hasActiveActors()) return null;

    const profile = this.profiles.get(profileId);
    if (!profile) return null;

    const liveInstances = this.countInstances(profileId);
    const cap = profile.maxInstances ?? 1;
    if (liveInstances >= cap) return null;
    if (profile.canSpawnInstance && !profile.canSpawnInstance(liveInstances)) {
      // Counted, not logged per occurrence: a refused spawn is the system
      // working, and a 60 Hz tick would otherwise print thousands of lines
      // for a cap that is behaving exactly as designed.
      this.lastSpawnBudgetRefusals += 1;
      return null;
    }

    const instanceId = `${profileId}#${liveInstances + 1}`;
    const spawnPosition = profile.resolveSpawnPosition();
    const actor: RuntimeActorRecord = {
      id: instanceId,
      profileId,
      entityType: profile.entityType,
      lifecycleState: 'spawned',
      objectId: profile.createObjectId(this.host.sessionId),
      position: { ...spawnPosition },
      rotation: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      spawnPosition: { ...spawnPosition },
      motion: { ...profile.motion },
      halfExtents: { ...profile.halfExtents },
      collisionRadius: profile.collisionRadius,
      x: 0,
      y: 0,
      z: 0,
    };

    this.actors.set(instanceId, actor);
    const worldObject = this.toWorldObject(profile, actor);
    const existed = this.host.upsertWorldObject(worldObject, actor.halfExtents);
    this.host.broadcastWorldObjectPlacedOrUpdated(worldObject, existed);
    actor.lifecycleState = 'active';
    return actor;
  }

  /**
   * Fill a profile up to its cap in one call.
   *
   * The form the tick driver wants: "keep this profile at N" rather than
   * "make one, and hope the caller calls again next tick". Re-entrant calls
   * would otherwise spread a single pack across several ticks and the client
   * would watch it pop in.
   */
  ensureInstanceCount(profileId: string, targetCount: number): number {
    const profile = this.profiles.get(profileId);
    if (!profile) return 0;

    const cap = Math.min(targetCount, profile.maxInstances ?? 1);
    let spawned = 0;
    // The cap is re-read every iteration rather than trusted once: the budget
    // hook can lower the effective cap mid-loop, and spawning past it would
    // defeat the very check it was written for.
    for (;;) {
      if (this.countInstances(profileId) >= cap) break;
      if (!this.ensureInstance(profileId)) break;
      spawned += 1;
    }
    return spawned;
  }

  /** How many live actors a profile currently has. */
  countInstances(profileId: string): number {
    let count = 0;
    for (const actor of this.actors.values()) {
      if (actor.profileId === profileId) count += 1;
    }
    return count;
  }

  /** Every live actor of a profile, in stable spawn order. */
  listInstances(profileId: string): RuntimeActorRecord[] {
    const out: RuntimeActorRecord[] = [];
    for (const actor of this.actors.values()) {
      if (actor.profileId === profileId) out.push(actor);
    }
    return out;
  }

  /**
   * Despawn a profile's instances above `keepCount`, newest first.
   *
   * Newest-first so shrinking a pack removes the most recently added mobs,
   * which are the ones the client has seen for least time. Removing the oldest
   * instead would make distant spawn points flicker as the cap oscillated.
   */
  trimProfile(profileId: string, keepCount: number): number {
    const instances = this.listInstances(profileId);
    if (instances.length <= keepCount) return 0;

    const doomed = instances.slice(keepCount);
    for (const actor of doomed) {
      this.destroyActorById(actor.id);
    }
    return doomed.length;
  }

  ensureSingleton(profileId: string): RuntimeActorRecord | null {
    if (!this.host.hasActiveActors()) {
      this.destroyActor(profileId);
      return null;
    }

    const existing = this.actors.get(profileId);
    if (existing) return existing;

    const profile = this.profiles.get(profileId);
    if (!profile) return null;

    const spawnPosition = profile.resolveSpawnPosition();
    const actor: RuntimeActorRecord = {
      id: profileId,
      profileId,
      entityType: profile.entityType,
      lifecycleState: 'spawned',
      objectId: profile.createObjectId(this.host.sessionId),
      position: { ...spawnPosition },
      rotation: { x: 0, y: 0, z: 0 },
      velocity: { x: 0, y: 0, z: 0 },
      spawnPosition: { ...spawnPosition },
      motion: { ...profile.motion },
      halfExtents: { ...profile.halfExtents },
      collisionRadius: profile.collisionRadius,
      x: 0,
      y: 0,
      z: 0,
    };

    this.actors.set(profileId, actor);
    const worldObject = this.toWorldObject(profile, actor);
    const existed = this.host.upsertWorldObject(worldObject, actor.halfExtents);
    this.host.broadcastWorldObjectPlacedOrUpdated(worldObject, existed);
    actor.lifecycleState = 'active';
    return actor;
  }

  /**
   * Destroy one actor by its runtime id.
   *
   * Separate from `destroyActor` because the two address different keys:
   * `destroyActor(profileId)` is the singleton path and looks up the profile id
   * directly, while an instance lives under `profileId#n`. Routing both through
   * one lookup would make the singleton call silently fail to find anything
   * once a profile had instances.
   */
  destroyActorById(actorId: string): boolean {
    const actor = this.actors.get(actorId);
    if (!actor) return false;
    actor.lifecycleState = 'destroyed';
    this.actors.delete(actorId);
    if (this.host.removeWorldObject(actor.objectId)) {
      this.host.broadcastWorldObjectRemoved(actor.objectId);
    }
    return true;
  }

  /**
   * Destroy every actor of a profile, whatever its instance count.
   *
   * This is what a round teardown needs. `destroyActor(profileId)` only removes
   * the singleton-keyed actor, so calling it for cleanup would leak every
   * instance — the mobs would keep walking and costing ticks after the round
   * ended, with no object left to attribute the cost to.
   */
  destroyProfile(profileId: string): number {
    let destroyed = 0;
    for (const actor of this.listInstances(profileId)) {
      if (this.destroyActorById(actor.id)) destroyed += 1;
    }
    // The singleton path stores the actor under the bare profile id, which
    // `listInstances` also returns (it filters on `profileId`, not the key),
    // so the loop above already covers it.
    return destroyed;
  }

  destroyActor(profileId: string): void {
    const actor = this.actors.get(profileId);
    if (!actor) return;
    actor.lifecycleState = 'destroyed';
    this.actors.delete(profileId);
    if (this.host.removeWorldObject(actor.objectId)) {
      this.host.broadcastWorldObjectRemoved(actor.objectId);
    }
  }

  update(dt: number): void {
    let updatedActors = 0;
    let movedActors = 0;

    for (const actor of this.actors.values()) {
      const profile = this.profiles.get(actor.profileId);
      if (!profile) continue;

      const goal = profile.resolveGoal(actor, dt);
      const dx = goal.position.x - actor.position.x;
      const dz = goal.position.z - actor.position.z;
      const distance = Math.hypot(dx, dz);

      let nextPosition = { ...actor.position };
      let nextVelocity = { x: 0, y: 0, z: 0 };
      if (distance > goal.stopRange + 0.05) {
        const moveDistance = Math.min(actor.motion.moveSpeed * dt, Math.max(0, distance - goal.stopRange));
        const desiredStep = {
          x: (dx / distance) * moveDistance,
          y: 0,
          z: (dz / distance) * moveDistance,
        };
        nextPosition = this.host.resolveMovement(actor, desiredStep, actor.halfExtents, actor.collisionRadius);
        nextVelocity = {
          x: (nextPosition.x - actor.position.x) / Math.max(dt, 0.0001),
          y: 0,
          z: (nextPosition.z - actor.position.z) / Math.max(dt, 0.0001),
        };
      }

      let nextYaw = actor.rotation.y;
      const faceDx = goal.position.x - nextPosition.x;
      const faceDz = goal.position.z - nextPosition.z;
      if (Math.hypot(faceDx, faceDz) > 0.001) {
        nextYaw = Math.atan2(-faceDx, -faceDz);
      }

      const positionChanged = distanceBetween(actor.position, nextPosition) > 0.01;
      const rotationDelta = Math.abs(Math.atan2(Math.sin(nextYaw - actor.rotation.y), Math.cos(nextYaw - actor.rotation.y)));
      if (!positionChanged && rotationDelta <= 0.02) {
        continue;
      }

      actor.position = nextPosition;
      actor.velocity = nextVelocity;
      actor.rotation = { x: 0, y: nextYaw, z: 0 };
      const worldObject = this.toWorldObject(profile, actor);
      this.host.upsertWorldObject(worldObject, actor.halfExtents);
      this.host.broadcastWorldObjectPlacedOrUpdated(worldObject, true);
      updatedActors += 1;
      if (positionChanged) movedActors += 1;
    }

    this.lastUpdatedActors = updatedActors;
    this.lastMovedActors = movedActors;
  }

  getActorCount(): number {
    return this.actors.size;
  }

  getDiagnostics(): Record<string, unknown> {
    return {
      actorCount: this.actors.size,
      lastUpdatedActors: this.lastUpdatedActors,
      lastMovedActors: this.lastMovedActors,
      profileCount: this.profiles.size,
      lastSpawnBudgetRefusals: this.lastSpawnBudgetRefusals,
      // Per-profile populations, so a Phase 3 measurement can tell "the pack
      // is full" from "the pack never spawned" without a debugger attached.
      instancesByProfile: this.listInstanceCounts(),
    };
  }

  /** Live actor count per profile, for budget decisions and diagnostics. */
  listInstanceCounts(): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const actor of this.actors.values()) {
      counts[actor.profileId] = (counts[actor.profileId] ?? 0) + 1;
    }
    return counts;
  }

  private toWorldObject(profile: AuthoritativeActorProfile, actor: RuntimeActorRecord): RuntimeWorldObjectState {
    return {
      id: actor.objectId,
      entityType: actor.entityType,
      position: { ...actor.position },
      rotation: { ...actor.rotation },
      renderData: {
        meshType: profile.renderData.meshType,
        color: profile.renderData.color,
        geometry: { ...profile.renderData.geometry },
      },
    };
  }
}

function distanceBetween(a: Vec3, b: Vec3): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = a.z - b.z;
  return Math.hypot(dx, dy, dz);
}
