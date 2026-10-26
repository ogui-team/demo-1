/**
 * Drift Bomb Tether Beam — pure math for beam sag.
 */

export function computeBeamPoints(
  playerHand: { x: number; y: number; z: number },
  bombPos: { x: number; y: number; z: number },
  restLength: number,
  time: number,
  segments: number,
): { x: number; y: number; z: number }[] {
  const points: { x: number; y: number; z: number }[] = [];
  const dx = bombPos.x - playerHand.x;
  const dy = bombPos.y - playerHand.y;
  const dz = bombPos.z - playerHand.z;
  const currentDist = Math.sqrt(dx * dx + dy * dy + dz * dz);

  const count = Math.max(1, segments);
  for (let i = 0; i <= count; i++) {
    const t = i / count;
    const point = {
      x: playerHand.x + dx * t,
      y: playerHand.y + dy * t,
      z: playerHand.z + dz * t,
    };

    if (currentDist < restLength) {
      // slack: droop subtracts along -Y
      point.y -= Math.sin(t * Math.PI) * (restLength - currentDist) * 0.4;
    } else {
      // taut: micro-jitter subtracted along -Y
      const jitter = Math.sin(t * Math.PI * 4 + time * 30) * Math.min((currentDist - restLength) * 0.05, 0.04);
      point.y -= jitter;
    }
    points.push(point);
  }
  return points;
}
