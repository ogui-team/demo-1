/**
 * Drift Bomb Tether — pull force calculation.
 */

export function calculateTetherPull(
  bombPos: { x: number; y: number; z: number },
  playerPos: { x: number; y: number; z: number },
  playerVel: { x: number; y: number; z: number },
  tetherRestLength: number,
  stiffness: number = 8,
  damping: number = 1.5,
  bombVel?: { x: number; y: number; z: number },
): { x: number; y: number; z: number } {
  const bv = bombVel ?? { x: 0, y: 0, z: 0 };

  const dx = bombPos.x - playerPos.x;
  const dy = bombPos.y - playerPos.y;
  const dz = bombPos.z - playerPos.z;
  const currentDist = Math.sqrt(dx * dx + dy * dy + dz * dz);

  if (currentDist < 1e-4) return { x: 0, y: 0, z: 0 };

  const ndir = { x: dx / currentDist, y: dy / currentDist, z: dz / currentDist };

  const stretch = currentDist - tetherRestLength;

  const relVel = {
    x: playerVel.x - bv.x,
    y: playerVel.y - bv.y,
    z: playerVel.z - bv.z,
  };
  const relSpeed = relVel.x * ndir.x + relVel.y * ndir.y + relVel.z * ndir.z;

  let totalPullScalar = stiffness * stretch - damping * relSpeed;
  if (totalPullScalar < 0) totalPullScalar = 0;

  return {
    x: ndir.x * totalPullScalar,
    y: ndir.y * totalPullScalar,
    z: ndir.z * totalPullScalar,
  };
}
