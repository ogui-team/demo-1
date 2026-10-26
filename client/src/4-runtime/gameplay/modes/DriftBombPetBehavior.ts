/**
 * DRIFT BOMB PET BEHAVIOR — pure, deterministic creature module.
 *
 * Sitting / trotting "dog" that rides the drift bomb. Pure logic: plain
 * {x,y,z} objects, injected `randomFloat`, no engine imports, unit-testable.
 *
 * SITTING → TROTTING after a hold timer; trots a short 2-4 m hop then sits
 * again. Waypoint advance uses ping-pong (reverse at lane ends, never
 * modulo-wrap) so the creature stays on plateaus/enclosures.
 *
 * Direction semantics: `direction` is +1 (forward along the lane) or -1
 * (backward). `nextTargetIndex()` computes where the creature goes next and
 * flips `direction` at lane ends. On arrival the creature's index becomes the
 * target index it just reached — no teleport, no modulo.
 */

export type PetState = 'SITTING' | 'TROTTING';

export interface PetConfig {
  trotSpeedMps: number;
  trotMinDistanceM: number;
  trotMaxDistanceM: number;
  sitHoldSec: number;
  arrivalRadiusM: number;
}

export interface PetContext {
  state: PetState;
  waypointIndex: number;   // index of the waypoint the creature is AT
  direction: 1 | -1;       // +1 forward along lane, -1 backward
  trotTarget: { x: number; y: number; z: number } | null;
  trotTargetIndex: number; // index of the waypoint currently trotted toward
  sitTimerSec: number;
  trotDistanceM: number;
  trotDistanceCoveredM: number;
}

export interface PetBehaviorResult {
  nextCtx: PetContext;
  wishVel: { x: number; y: number; z: number };
}

export const DEFAULT_PET_CONFIG: PetConfig = {
  trotSpeedMps: 4,
  trotMinDistanceM: 2,
  trotMaxDistanceM: 4,
  sitHoldSec: 3,
  arrivalRadiusM: 0.5,
};

export function createPetContext(waypointCount: number): PetContext {
  return {
    state: 'SITTING',
    waypointIndex: 0,
    direction: 1,
    trotTarget: null,
    trotTargetIndex: 0,
    sitTimerSec: 0,
    trotDistanceM: 0,
    trotDistanceCoveredM: 0,
  };
}

/** Where the creature goes next; flips direction at lane ends (ping-pong). */
function nextTargetIndex(ctx: PetContext, length: number): number {
  let next = ctx.waypointIndex + ctx.direction;
  if (next >= length) {
    next = length - 2;
    ctx.direction = -1;
  } else if (next < 0) {
    next = 1;
    ctx.direction = 1;
  }
  return next;
}

function trotTargetFrom(
  currentPos: { x: number; y: number; z: number },
  waypoints: Array<{ x: number; y: number; z: number }>,
  ctx: PetContext,
  trotDistanceM: number,
): { target: { x: number; y: number; z: number }; targetIdx: number } {
  const length = waypoints.length;
  const targetIdx = nextTargetIndex(ctx, length);
  const wp = waypoints[targetIdx];
  const dX = wp.x - currentPos.x;
  const dZ = wp.z - currentPos.z;
  const dLen = Math.sqrt(dX * dX + dZ * dZ);
  let dirX = 0;
  let dirZ = 1;
  if (dLen > 1e-6) {
    dirX = dX / dLen;
    dirZ = dZ / dLen;
  }
  return {
    target: {
      x: currentPos.x + dirX * trotDistanceM,
      y: currentPos.y,
      z: currentPos.z + dirZ * trotDistanceM,
    },
    targetIdx,
  };
}

export function updatePetBehavior(
  ctx: PetContext,
  currentPos: { x: number; y: number; z: number },
  waypoints: Array<{ x: number; y: number; z: number }>,
  dt: number,
  config: PetConfig,
  randomFloat: () => number,
): PetBehaviorResult {
  const nextCtx: PetContext = {
    ...ctx,
    trotTarget: ctx.trotTarget ? { ...ctx.trotTarget } : null,
  };
  const wishVel: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 };

  if (nextCtx.state === 'SITTING') {
    nextCtx.sitTimerSec += dt;
    if (nextCtx.sitTimerSec >= config.sitHoldSec) {
      const trotDistanceM = config.trotMinDistanceM + randomFloat() * (config.trotMaxDistanceM - config.trotMinDistanceM);
      const { target, targetIdx } = trotTargetFrom(currentPos, waypoints, nextCtx, trotDistanceM);
      nextCtx.trotDistanceM = trotDistanceM;
      nextCtx.trotDistanceCoveredM = 0;
      nextCtx.trotTarget = target;
      nextCtx.trotTargetIndex = targetIdx;
      nextCtx.state = 'TROTTING';
      nextCtx.sitTimerSec = 0;
    }
    return { nextCtx, wishVel };
  }

  // TROTTING
  const target = nextCtx.trotTarget ?? currentPos;
  const dx = target.x - currentPos.x;
  const dz = target.z - currentPos.z;
  const dist = Math.sqrt(dx * dx + dz * dz);

  if (dist < config.arrivalRadiusM || nextCtx.trotDistanceCoveredM >= nextCtx.trotDistanceM) {
    nextCtx.state = 'SITTING';
    nextCtx.trotTarget = null;
    nextCtx.trotDistanceCoveredM = 0;
    nextCtx.sitTimerSec = 0;
    nextCtx.waypointIndex = nextCtx.trotTargetIndex;
    return { nextCtx, wishVel: { x: 0, y: 0, z: 0 } };
  }

  const step = Math.min(config.trotSpeedMps * dt, dist);
  const nx = dx / dist;
  const nz = dz / dist;
  wishVel.x = nx * config.trotSpeedMps;
  wishVel.z = nz * config.trotSpeedMps;
  nextCtx.trotDistanceCoveredM += step;

  return { nextCtx, wishVel };
}
