import { type CollisionHistoryFrame, type CollisionAuthoritySystem } from '../collision/CollisionAuthoritySystem';
import { type Vec3 } from '../sessionContracts';
import { type EntityState, type PlayerState } from '../core/GameSession';
import { PHYSICS_CONSTANTS } from '@shared/contracts';
import { classifyHitLocation, type HitLocation } from '../rules/hitLocation';

export interface EntityHistoryFrame {
  tick: number;
  timestamp: number;
  entities: Map<string, EntityState>;
}

interface ValidatePlayerRayTargetOptions {
  playerId: string;
  players: Iterable<[string, PlayerState]>;
  entities: ReadonlyMap<string, EntityState>;
  entityFrame: EntityHistoryFrame | null;
  collisionFrame: CollisionHistoryFrame | null;
  collisionAuthority: Pick<CollisionAuthoritySystem, 'raycast'>;
  origin: Vec3;
  direction: Vec3;
  range: number;
}

export function captureEntityHistoryFrame(
  entities: ReadonlyMap<string, EntityState>,
  tick: number,
  timestamp: number,
): EntityHistoryFrame {
  const snapshot = new Map<string, EntityState>();
  for (const [entityId, entity] of entities) {
    snapshot.set(entityId, {
      ...entity,
      position: { ...entity.position },
      rotation: { ...entity.rotation },
      velocity: entity.velocity ? { ...entity.velocity } : undefined,
    });
  }

  return {
    tick,
    timestamp,
    entities: snapshot,
  };
}

export function findClosestHistoryFrame<TFrame extends { timestamp: number }>(
  frames: readonly TFrame[],
  timestamp: number,
): TFrame | null {
  let best: TFrame | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const frame of frames) {
    const distance = Math.abs(frame.timestamp - timestamp);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = frame;
    }
  }

  return best;
}

export function validatePlayerRayTarget(options: ValidatePlayerRayTargetOptions): string | null {
  let bestTargetId: string | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const [targetId, target] of options.players) {
    if (targetId === options.playerId || target.dead) continue;
    const snapshot = options.entityFrame?.entities.get(targetId) ?? options.entities.get(targetId);
    if (!snapshot?.position) continue;
    const center = { x: snapshot.position.x, y: snapshot.position.y + 1, z: snapshot.position.z };
    const toTarget = {
      x: center.x - options.origin.x,
      y: center.y - options.origin.y,
      z: center.z - options.origin.z,
    };
    const projection = toTarget.x * options.direction.x + toTarget.y * options.direction.y + toTarget.z * options.direction.z;
    if (projection < 0 || projection > options.range) continue;
    const closest = {
      x: options.origin.x + options.direction.x * projection,
      y: options.origin.y + options.direction.y * projection,
      z: options.origin.z + options.direction.z * projection,
    };
    const dx = center.x - closest.x;
    const dy = center.y - closest.y;
    const dz = center.z - closest.z;
    const distanceSq = dx * dx + dy * dy + dz * dz;
    if (distanceSq > 1.4 * 1.4) continue;
    if (projection < bestDistance) {
      bestDistance = projection;
      bestTargetId = targetId;
    }
  }

  const geometryHit = options.collisionAuthority.raycast(
    options.origin,
    options.direction,
    Math.min(bestDistance, options.range),
    options.collisionFrame ?? undefined,
  );
  const geometryHitDistance = geometryHit?.distance ?? null;
  if (geometryHitDistance !== null && geometryHitDistance <= bestDistance) {
    return null;
  }

  return bestTargetId;
}

/**
 * Classify WHERE on the already-validated target the ray landed.
 *
 * The hit TEST (`validatePlayerRayTarget`) answers "did this ray reach a
 * player"; this answers "which third of the body". It re-reads the target's
 * authoritative position rather than trusting the client, and reuses the
 * shared capsule height so a crouch or a future height change cannot desync
 * the zone bands from the movement code.
 *
 * Returns null when the target is gone or dead — a zone on a corpse is a
 * status no hit justified.
 */
export function resolveRayHitLocation(options: {
  origin: Vec3;
  direction: Vec3;
  targetId: string;
  players: Iterable<[string, PlayerState]>;
  entities: ReadonlyMap<string, EntityState>;
  entityFrame: EntityHistoryFrame | null;
}): HitLocation | null {
  let target: PlayerState | undefined;
  for (const [id, candidate] of options.players) {
    if (id === options.targetId) {
      target = candidate;
      break;
    }
  }
  if (!target || target.dead) return null;

  const snapshot = options.entityFrame?.entities.get(options.targetId)
    ?? options.entities.get(options.targetId);
  const position = snapshot?.position ?? target.position;
  if (!position) return null;

  const halfHeight = PHYSICS_CONSTANTS.PLAYER_STANDING_HALF_HEIGHT;
  const dx = position.x - options.origin.x;
  const dz = position.z - options.origin.z;
  const horizontalDirSq = options.direction.x * options.direction.x
    + options.direction.z * options.direction.z;
  // Closest approach to the capsule's vertical axis in the XZ plane. The
  // capsule is a vertical segment, so the axis is the honest target: the Y
  // where the ray crosses the body's column. A near-vertical ray has no
  // meaningful horizontal crossing and falls back to the origin's Y, which
  // the bands then clamp to the torso — the same degrade the client uses for
  // an unmeasurable Y.
  const t = horizontalDirSq > 1e-6
    ? Math.max(0, (dx * options.direction.x + dz * options.direction.z) / horizontalDirSq)
    : 0;
  const hitY = options.origin.y + options.direction.y * t;
  const feetY = position.y - halfHeight;
  const crownY = feetY + halfHeight * 2;
  return classifyHitLocation(hitY, feetY, crownY);
}
