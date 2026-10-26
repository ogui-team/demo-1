/**
 * Drift Bomb Drift Physics — sweep + bounce.
 */

export interface DriftSweepWorld {
  sweepSphere(pos: { x: number; y: number; z: number }, radius: number, movement: { x: number; y: number; z: number }, ignoreEntityId?: string): { hit: boolean; fraction: number; normal: { x: number; y: number; z: number } };
}

export function stepDriftingBomb(
  pos: { x: number; y: number; z: number },
  vel: { x: number; y: number; z: number },
  dt: number,
  world: DriftSweepWorld,
  radius: number = 0.4,
  ignoreEntityId?: string,
): void {
  // Friction
  const friction = Math.pow(0.985, dt * 64);
  vel.x *= friction;
  vel.y *= friction;
  vel.z *= friction;

  // sv_stopspeed deadband
  const speed = Math.sqrt(vel.x * vel.x + vel.y * vel.y + vel.z * vel.z);
  if (speed < 0.05) {
    vel.x = 0;
    vel.y = 0;
    vel.z = 0;
  }

  const movement = { x: vel.x * dt, y: vel.y * dt, z: vel.z * dt };

  const res = world.sweepSphere(pos, radius, movement, ignoreEntityId);
  if (res.hit) {
    const fraction = Math.max(0, Math.min(1, res.fraction));
    pos.x += movement.x * fraction;
    pos.y += movement.y * fraction;
    pos.z += movement.z * fraction;

    const normal = res.normal;
    const vn = vel.x * normal.x + vel.y * normal.y + vel.z * normal.z;
    const restitution = 0.75;
    const scale = (1 + restitution) * vn;
    vel.x -= scale * normal.x;
    vel.y -= scale * normal.y;
    vel.z -= scale * normal.z;
  } else {
    pos.x += movement.x;
    pos.y += movement.y;
    pos.z += movement.z;
  }
}
