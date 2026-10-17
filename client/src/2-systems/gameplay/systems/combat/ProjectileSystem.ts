import { ObjectPool, type IPoolable, gameBus, type Vector3 } from '@engine/1-kernel/core/public-api';
import { PHYSICS_CONSTANTS } from '@engine/PhysicsConstants';
import type {
  ProjectileBlueprint,
  ProjectileTrajectory,
  ProjectileImpact,
  ProjectileImpactEffect,
  ProjectileInFlightTrigger,
} from '@shared/contracts';
import { statusTagSystem, StatusTag } from './StatusTagSystem';

export interface ProjectilePhysicsAdapter {
  getBody(id: string): { position: Vector3; velocity?: Vector3 } | undefined;
  overlapSphere(position: Vector3, radius: number, layers: string[]): string[];
  raycastFirst(
    origin: Vector3,
    direction: Vector3,
    options: { maxDistance: number; layerMask?: string[]; ignore?: string[] },
  ): { entityId: string; point: Vector3; normal?: Vector3 } | null;
  addBody(id: string, config: {
    shape: 'sphere';
    radius: number;
    layer: string;
    isStatic?: boolean;
    isTrigger?: boolean;
    isSensor?: boolean;
  }): void;
  removeBody(id: string): void;
}

export interface ProjectileHealthAdapter {
  applyDamage(targetId: string, opts: { amount: number; type: string; sourceId?: string }): number;
}

interface ActiveProjectile extends IPoolable {
  id: string;
  blueprintId: string;
  ownerId: string;
  /** Who triggered the shot. Defaults to ownerId, but may differ for
   * predicted projectiles where the firing system isn't the physics owner. */
  instigatorId: string;
  /** Grace period (ms) after spawn during which owner/instigator hits are
   * ignored. Prevents self-collision when a projectile spawns inside or
   * touching its shooter. M3: 150ms. */
  selfCollisionGraceMs: number;
  predicted: boolean;
  position: Vector3;
  previousPosition: Vector3;
  direction: Vector3;
  speed: number;
  lifetime: number;
  age: number;
  gravityAcceleration: number;
  verticalVelocity: number;
  radius: number;
  damage: number;
  damageType: string;
  impact: ProjectileImpact;
  collisionLayers: string[];
  hitsLeft: number;
  ricochetRemaining: number;
  ricochetBounciness: number;
  homingTurnRate: number;
  homingAcquireRange: number;
  homingTargetId: string | null;
  sineFrequency: number;
  sineAmplitude: number;
  sinePhase: number;
  stickyTargetId: string | null;
  clusterCount: number;
  clusterSpread: number;
  clusterBlueprints: string[];
  inFlightTrigger: ProjectileInFlightTrigger | null;
  inFlightTimer: number;
  carpetTimer: number;
  onImpact: ProjectileImpactEffect | null;
  reset(): void;
}

function createPooledProjectile(): ActiveProjectile {
  return {
    isActive: false,
    id: '',
    blueprintId: '',
    ownerId: '',
    instigatorId: '',
    selfCollisionGraceMs: 0,
    predicted: false,
    position: { x: 0, y: 0, z: 0 },
    previousPosition: { x: 0, y: 0, z: 0 },
    direction: { x: 0, y: 0, z: -1 },
    speed: 0,
    lifetime: 0,
    age: 0,
    gravityAcceleration: 0,
    verticalVelocity: 0,
    radius: 0,
    damage: 0,
    damageType: 'bullet',
    impact: 'impact',
    collisionLayers: ['enemy', 'player', 'environment'],
    hitsLeft: 0,
    ricochetRemaining: 0,
    ricochetBounciness: 1,
    homingTurnRate: 0,
    homingAcquireRange: 0,
    homingTargetId: null,
    sineFrequency: 0,
    sineAmplitude: 0,
    sinePhase: 0,
    stickyTargetId: null,
    clusterCount: 0,
    clusterSpread: 0,
    clusterBlueprints: [],
    inFlightTrigger: null,
    inFlightTimer: 0,
    carpetTimer: 0,
    onImpact: null,
    reset() {
      this.id = '';
      this.blueprintId = '';
      this.ownerId = '';
      this.instigatorId = '';
      this.selfCollisionGraceMs = 0;
      this.predicted = false;
      this.position.x = 0;
      this.position.y = 0;
      this.position.z = 0;
      this.previousPosition.x = 0;
      this.previousPosition.y = 0;
      this.previousPosition.z = 0;
      this.direction.x = 0;
      this.direction.y = 0;
      this.direction.z = -1;
      this.speed = 0;
      this.lifetime = 0;
      this.age = 0;
      this.gravityAcceleration = 0;
      this.verticalVelocity = 0;
      this.radius = 0;
      this.damage = 0;
      this.damageType = 'bullet';
      this.impact = 'impact';
      this.collisionLayers = ['enemy', 'player', 'environment'];
      this.hitsLeft = 0;
      this.ricochetRemaining = 0;
      this.ricochetBounciness = 1;
      this.homingTurnRate = 0;
      this.homingAcquireRange = 0;
      this.homingTargetId = null;
      this.sineFrequency = 0;
      this.sineAmplitude = 0;
      this.sinePhase = 0;
      this.stickyTargetId = null;
      this.clusterCount = 0;
      this.clusterSpread = 0;
      this.clusterBlueprints = [];
      this.inFlightTrigger = null;
      this.inFlightTimer = 0;
      this.carpetTimer = 0;
      this.onImpact = null;
      this.isActive = false;
    },
  };
}

function v3len(v: Vector3): number {
  return Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

function v3sub(a: Vector3, b: Vector3): Vector3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function v3add(a: Vector3, b: Vector3): Vector3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function v3scale(v: Vector3, s: number): Vector3 {
  return { x: v.x * s, y: v.y * s, z: v.z * s };
}

function v3dot(a: Vector3, b: Vector3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function v3norm(v: Vector3): Vector3 {
  const length = v3len(v);
  if (length === 0) return { x: 0, y: 0, z: -1 };
  return { x: v.x / length, y: v.y / length, z: v.z / length };
}

function v3reflect(incident: Vector3, normal: Vector3): Vector3 {
  const d = 2 * v3dot(incident, normal);
  return {
    x: incident.x - d * normal.x,
    y: incident.y - d * normal.y,
    z: incident.z - d * normal.z,
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function rightOf(direction: Vector3): Vector3 {
  const right = { x: -direction.z, y: 0, z: direction.x };
  const length = v3len(right);
  if (length === 0) return { x: 1, y: 0, z: 0 };
  return { x: right.x / length, y: right.y / length, z: right.z / length };
}

function slerpDirection(current: Vector3, target: Vector3, maxTurn: number, dt: number): Vector3 {
  const dot = clamp(v3dot(current, target), -1, 1);
  let angle = Math.acos(dot);
  if (angle === 0) return current;
  const step = Math.min(angle, maxTurn * dt);
  const t = step / angle;
  const invSin = 1 / Math.sin(angle);
  const s0 = Math.sin((1 - t) * angle) * invSin;
  const s1 = Math.sin(t * angle) * invSin;
  const out = {
    x: current.x * s0 + target.x * s1,
    y: current.y * s0 + target.y * s1,
    z: current.z * s0 + target.z * s1,
  };
  return v3norm(out);
}

export interface ProjectileSpawnResult {
  projectile: ActiveProjectile;
}

export interface ProjectileHitEvent {
  shooterId: string;
  projectileId: string;
  blueprintId: string;
  targetId: string;
  point: Vector3;
  damage: number;
  damageType: string;
}

export interface ProjectileExpiredEvent {
  projectileId: string;
  blueprintId: string;
  ownerId: string;
}

export interface ProjectileClusterEvent {
  sourceProjectileId: string;
  clusterCount: number;
}

export interface ProjectileDiagnostics {
  active: number;
  available: number;
  total: number;
  spawned: number;
  expired: number;
  hits: number;
}

export class ProjectileSystem {
  private readonly blueprints = new Map<string, ProjectileBlueprint>();
  private readonly projectiles = new Map<string, ActiveProjectile>();
  private readonly projectilePool: ObjectPool<ActiveProjectile>;
  private readonly expiredIds: string[] = [];
  private readonly physics: ProjectilePhysicsAdapter;
  private readonly health: ProjectileHealthAdapter;
  private spawnedCount = 0;
  private expiredCount = 0;
  private hitCount = 0;
  private nextInstanceId = 0;

  constructor(
    physics: ProjectilePhysicsAdapter,
    health: ProjectileHealthAdapter,
    options: { poolSize?: number } = {},
  ) {
    this.physics = physics;
    this.health = health;
    this.projectilePool = new ObjectPool<ActiveProjectile>(() => createPooledProjectile(), {
      initialSize: options.poolSize ?? 200,
    });
  }

  registerBlueprint(blueprint: ProjectileBlueprint): void {
    this.blueprints.set(blueprint.id, blueprint);
  }

  getBlueprint(id: string): ProjectileBlueprint | undefined {
    return this.blueprints.get(id);
  }

  listBlueprints(): string[] {
    return [...this.blueprints.keys()];
  }

  spawn(
    blueprintId: string,
    ownerId: string,
    origin: Vector3,
    direction: Vector3,
    options: {
      homingTargetId?: string;
      predicted?: boolean;
      instigatorId?: string;
    } = {},
  ): ActiveProjectile | null {
    const blueprint = this.blueprints.get(blueprintId);
    if (!blueprint) return null;

    const projectile = this.projectilePool.acquire();
    const instanceId = `proj_${++this.nextInstanceId}`;
    projectile.id = instanceId;
    projectile.blueprintId = blueprintId;
    projectile.ownerId = ownerId;
    projectile.instigatorId = options.instigatorId ?? ownerId;
    projectile.selfCollisionGraceMs = 150;
    projectile.predicted = options.predicted ?? false;
    projectile.position = { ...origin };
    projectile.previousPosition = { ...origin };
    projectile.direction = v3norm(direction);
    projectile.speed = blueprint.speed;
    projectile.lifetime = blueprint.lifetime;
    projectile.age = 0;
    projectile.gravityAcceleration = blueprint.gravityScale * PHYSICS_CONSTANTS.PLAYER_GRAVITY;
    projectile.verticalVelocity = 0;
    projectile.radius = blueprint.radius;
    projectile.damage = blueprint.damage;
    projectile.damageType = blueprint.damageType;
    projectile.impact = blueprint.impact;
    projectile.collisionLayers = blueprint.collisionLayers ?? ['enemy', 'player', 'environment'];
    projectile.hitsLeft = blueprint.hitsLeft ?? 0;
    projectile.ricochetRemaining = blueprint.ricochetMax ?? 0;
    projectile.ricochetBounciness = blueprint.ricochetBounciness ?? 1;
    projectile.homingTurnRate = blueprint.homingTurnRate ?? 0;
    projectile.homingAcquireRange = blueprint.homingAcquireRange ?? 0;
    projectile.homingTargetId = options.homingTargetId ?? null;
    projectile.sineFrequency = blueprint.sineFrequency ?? 0;
    projectile.sineAmplitude = blueprint.sineAmplitude ?? 0;
    projectile.sinePhase = 0;
    projectile.stickyTargetId = null;
    projectile.clusterCount = blueprint.clusterCount ?? 0;
    projectile.clusterSpread = blueprint.clusterSpread ?? 0;
    projectile.clusterBlueprints = blueprint.clusterBlueprints ?? [];
    projectile.inFlightTrigger = blueprint.inFlightTrigger ?? null;
    projectile.inFlightTimer = 0;
    projectile.carpetTimer = 0;
    projectile.onImpact = blueprint.onImpact ?? null;
    projectile.isActive = true;

    this.physics.addBody(instanceId, {
      shape: 'sphere',
      radius: blueprint.radius,
      layer: 'projectile',
      isStatic: false,
      isTrigger: true,
      isSensor: true,
    });

    const body = this.physics.getBody(instanceId);
    if (body) {
      body.position = { ...origin };
      body.velocity = v3scale(projectile.direction, projectile.speed);
    }

    this.projectiles.set(instanceId, projectile);
    this.spawnedCount += 1;
    gameBus.emit('PROJECTILE_SPAWNED', {
      shooterId: ownerId,
      instigatorId: projectile.instigatorId,
      projectileId: instanceId,
      blueprintId,
      origin,
      direction: projectile.direction,
      predicted: projectile.predicted,
    });
    return projectile;
  }

  private destroyProjectile(instanceId: string): void {
    const projectile = this.projectiles.get(instanceId);
    if (!projectile) return;
    this.physics.removeBody(instanceId);
    this.projectilePool.release(projectile);
    this.projectiles.delete(instanceId);
    this.expiredCount += 1;
  }

  clearAll(): void {
    for (const instanceId of this.projectiles.keys()) {
      this.expiredIds.push(instanceId);
    }
    for (const instanceId of this.expiredIds) {
      this.destroyProjectile(instanceId);
    }
    this.expiredIds.length = 0;
  }

  getActiveCount(): number {
    return this.projectiles.size;
  }

  getDiagnostics(): ProjectileDiagnostics {
    const stats = this.projectilePool.getStats();
    return {
      active: stats.active,
      available: stats.available,
      total: stats.total,
      spawned: this.spawnedCount,
      expired: this.expiredCount,
      hits: this.hitCount,
    };
  }

  update(dt: number): void {
    const step = Math.min(dt, 0.1);
    this.expiredIds.length = 0;

    for (const projectile of this.projectiles.values()) {
      projectile.previousPosition = { ...projectile.position };
      projectile.age += step;

      if (projectile.age >= projectile.lifetime) {
        this.expiredIds.push(projectile.id);
        continue;
      }

      this.integrateTrajectory(projectile, step);
      this.handleInFlightTrigger(projectile, step);
      this.handleSticky(projectile);

      const body = this.physics.getBody(projectile.id);
      if (body) {
        body.position = { ...projectile.position };
      }

      const sweepRadius = projectile.radius + projectile.speed * step;
      const damageLayers = projectile.collisionLayers.filter((layer) => layer !== 'environment');
      const damageTargets = this.physics.overlapSphere(projectile.position, sweepRadius, damageLayers);
      let detonated = false;

      // Self-collision grace (M3): for the first selfCollisionGraceMs after
      // spawn, owner/instigator hits are ignored. Prevents a projectile that
      // spawns inside or touching its shooter from immediately detonating on
      // them. After the grace expires, owner hits are valid again.
      const inGrace = projectile.age * 1000 < projectile.selfCollisionGraceMs;
      for (const targetId of damageTargets) {
        if (targetId === projectile.id) continue;
        if (inGrace && (targetId === projectile.ownerId || targetId === projectile.instigatorId)) continue;
        if (this.tryImpact(projectile, targetId)) {
          detonated = true;
          break;
        }
      }

      if (detonated) {
        this.expiredIds.push(projectile.id);
        continue;
      }

      const environmentHits = this.physics.overlapSphere(projectile.position, sweepRadius, ['environment']);
      if (environmentHits.length > 0) {
        if (projectile.impact === 'ricochet') {
          const normal = this.raycastSurfaceNormal(projectile);
          this.handleRicochet(projectile, normal);
          if (projectile.ricochetRemaining <= 0) {
            this.expiredIds.push(projectile.id);
          }
        } else {
          this.expiredIds.push(projectile.id);
        }
      }
    }

    for (const instanceId of this.expiredIds) {
      this.destroyProjectile(instanceId);
    }
    this.expiredIds.length = 0;
  }

  private integrateTrajectory(projectile: ActiveProjectile, dt: number): void {
    const blueprint = this.blueprints.get(projectile.blueprintId);
    const type = (blueprint?.trajectory ?? 'linear') as ProjectileTrajectory;
    switch (type) {
      case 'linear':
        projectile.position = v3add(projectile.position, v3scale(projectile.direction, projectile.speed * dt));
        break;
      case 'ballistic': {
        projectile.verticalVelocity -= projectile.gravityAcceleration * dt;
        const horizontal = v3scale(projectile.direction, projectile.speed * dt);
        const vertical = v3scale({ x: 0, y: projectile.verticalVelocity, z: 0 }, dt);
        projectile.position = v3add(v3add(projectile.position, horizontal), vertical);
        break;
      }
      case 'homing': {
        if (projectile.homingTargetId) {
          const targetBody = this.physics.getBody(projectile.homingTargetId);
          if (targetBody) {
            const toTarget = v3norm(v3sub(targetBody.position, projectile.position));
            projectile.direction = slerpDirection(projectile.direction, toTarget, projectile.homingTurnRate, dt);
          }
        }
        projectile.position = v3add(projectile.position, v3scale(projectile.direction, projectile.speed * dt));
        break;
      }
      case 'sine': {
        projectile.sinePhase += dt;
        const lateral = v3scale(
          rightOf(projectile.direction),
          Math.sin(projectile.sinePhase * projectile.sineFrequency * Math.PI * 2) * projectile.sineAmplitude,
        );
        const forward = v3scale(projectile.direction, projectile.speed * dt);
        projectile.position = v3add(v3add(projectile.position, forward), lateral);
        break;
      }
      default:
        return;
    }
  }

  private handleInFlightTrigger(projectile: ActiveProjectile, step: number): void {
    const trigger = projectile.inFlightTrigger;
    if (!trigger) return;

    if (trigger.type === 'apex') {
      if (projectile.verticalVelocity <= 0 && projectile.previousPosition.y >= projectile.position.y) {
        this.fireInFlightTrigger(projectile);
      }
    } else if (trigger.type === 'booster') {
      if (trigger.delaySeconds !== undefined && projectile.age >= trigger.delaySeconds) {
        this.fireInFlightTrigger(projectile);
      }
    } else if (trigger.type === 'carpet') {
      if (trigger.intervalSeconds !== undefined) {
        projectile.carpetTimer += step;
        while (projectile.carpetTimer >= trigger.intervalSeconds) {
          projectile.carpetTimer -= trigger.intervalSeconds;
          this.fireInFlightTrigger(projectile);
        }
      }
    }
  }

  private fireInFlightTrigger(projectile: ActiveProjectile): void {
    if (projectile.inFlightTrigger?.spawnBlueprint) {
      gameBus.emit('PROJECTILE_CLUSTER', {
        sourceProjectileId: projectile.id,
        clusterCount: 1,
      });
      projectile.inFlightTrigger = null;
    }
  }

  private handleSticky(projectile: ActiveProjectile): void {
    if (projectile.impact !== 'sticky' || !projectile.stickyTargetId) return;
    const targetBody = this.physics.getBody(projectile.stickyTargetId);
    if (targetBody) {
      projectile.position = { ...targetBody.position };
    }
  }

  private tryImpact(projectile: ActiveProjectile, targetId: string): boolean {
    if (projectile.impact === 'sticky') {
      projectile.stickyTargetId = targetId;
      this.applyImpactEffect(projectile, targetId);
      return false;
    }

    this.applyImpactEffect(projectile, targetId);

    if (projectile.impact === 'piercing') {
      projectile.hitsLeft -= 1;
      return projectile.hitsLeft <= 0;
    }

    if (projectile.impact === 'cluster') {
      this.spawnClusters(projectile);
    }

    return true;
  }

  private spawnClusters(projectile: ActiveProjectile): void {
    if (projectile.clusterBlueprints.length === 0) return;
    const count = projectile.clusterCount > 0 ? projectile.clusterCount : projectile.clusterBlueprints.length;
    for (let i = 0; i < count; i += 1) {
      const blueprintId = projectile.clusterBlueprints[i % projectile.clusterBlueprints.length];
      this.spawn(blueprintId, projectile.ownerId, projectile.position, projectile.direction);
    }
    gameBus.emit('PROJECTILE_CLUSTER', {
      sourceProjectileId: projectile.id,
      clusterCount: count,
    });
  }

  private applyImpactEffect(projectile: ActiveProjectile, targetId: string): void {
    this.hitCount += 1;
    const effect = projectile.onImpact;
    const amount = effect ? effect.damage : projectile.damage;
    const type = effect ? effect.damageType ?? projectile.damageType : projectile.damageType;
    this.health.applyDamage(targetId, { amount, type, sourceId: projectile.ownerId });

    // ── Status tag application ──
    // If the impact effect carries a status tag, mark the target. Unknown
    // tags are rejected by StatusTagSystem (closed vocabulary).
    if (effect?.statusTag) {
      const tag = effect.statusTag as StatusTag;
      if (Object.values(StatusTag).includes(tag)) {
        statusTagSystem.addTag(targetId, tag);
      }
    }

    gameBus.emit('PROJECTILE_HIT', {
      shooterId: projectile.ownerId,
      projectileId: projectile.id,
      blueprintId: projectile.blueprintId,
      targetId,
      point: { ...projectile.position },
      damage: amount,
      damageType: type,
    });
    if (effect?.spawnOnHit) {
      gameBus.emit('PROJECTILE_CLUSTER', {
        sourceProjectileId: projectile.id,
        clusterCount: 1,
      });
    }
  }

  private raycastSurfaceNormal(projectile: ActiveProjectile): Vector3 {
    const back = v3scale(projectile.direction, -projectile.radius);
    const origin = v3add(projectile.position, back);
    const hit = this.physics.raycastFirst(origin, projectile.direction, {
      maxDistance: projectile.radius * 2,
      layerMask: ['environment'],
      ignore: [projectile.id],
    });
    if (hit && hit.normal) return v3norm(hit.normal);
    if (hit) return v3norm(v3sub(projectile.position, hit.point));
    return { x: 0, y: 1, z: 0 };
  }

  private handleRicochet(projectile: ActiveProjectile, normal: Vector3): void {
    if (projectile.impact !== 'ricochet') return;
    projectile.direction = v3norm(v3reflect(projectile.direction, normal));
    projectile.ricochetRemaining -= 1;
    projectile.speed *= projectile.ricochetBounciness;
  }
}
