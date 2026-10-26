/**
 * Drift Bomb Defusal Validation — pure step validation.
 */

export const IN_USE = 1 << 5;
export const IN_ATTACK = 1; // 1 << 0

export interface DefusalContext {
  bombPos: { x: number; y: number; z: number };
  playerPos: { x: number; y: number; z: number };
  playerEyePos: { x: number; y: number; z: number };
  playerForward: { x: number; y: number; z: number };
  inputs: number;
  maxTetherDist: number;
  bombHeight?: number;
}

export interface DefusalCollisionWorld {
  raycast(origin: { x: number; y: number; z: number }, target: { x: number; y: number; z: number }): { entity: string | null } | null;
}

function normalize(v: { x: number; y: number; z: number }): { x: number; y: number; z: number } {
  const len = Math.sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
  if (len < 1e-12) return { x: 0, y: 0, z: 0 };
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}

function normalize2D(v: { x: number; z: number }): { x: number; z: number } {
  const len = Math.sqrt(v.x * v.x + v.z * v.z);
  if (len < 1e-12) return { x: 0, z: 0 };
  return { x: v.x / len, z: v.z / len };
}

export function validateDefusalStep(ctx: DefusalContext, world: DefusalCollisionWorld): boolean {
  // IN_USE bit must be held
  if (!(ctx.inputs & IN_USE)) return false;
  // Abort on left-click fire
  if (ctx.inputs & IN_ATTACK) return false;

  // Tether distance squared
  const dx = ctx.bombPos.x - ctx.playerPos.x;
  const dy = ctx.bombPos.y - ctx.playerPos.y;
  const dz = ctx.bombPos.z - ctx.playerPos.z;
  const distSq = dx * dx + dy * dy + dz * dz;
  if (distSq > ctx.maxTetherDist * ctx.maxTetherDist) return false;

  // Facing dot >= 0.5 (yaw plane only — look up/down freely)
  const toBombXZ = { x: ctx.bombPos.x - ctx.playerPos.x, z: ctx.bombPos.z - ctx.playerPos.z };
  const fwd2D = normalize2D({ x: ctx.playerForward.x, z: ctx.playerForward.z });
  const toB2D = normalize2D(toBombXZ);
  const yawDot = fwd2D.x * toB2D.x + fwd2D.z * toB2D.z;
  if (yawDot < 0.5) return false;

  // LOS raycast
  const target = {
    x: ctx.bombPos.x,
    y: ctx.bombPos.y + (ctx.bombHeight ?? 0.6) * 0.5,
    z: ctx.bombPos.z,
  };
  const hit = world.raycast(ctx.playerEyePos, target);
  if (hit !== null && hit.entity !== null && hit.entity !== 'bomb') return false;

  return true;
}
