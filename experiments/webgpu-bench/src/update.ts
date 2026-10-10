export function updateEntities(
  pos: Float32Array,
  vel: Float32Array,
  dt: number,
  bounds = 1.0
): void {
  const n = Math.floor(pos.length / 4);
  for (let i = 0; i < n; i++) {
    const base = i * 4;
    const px = pos[base + 0];
    const py = pos[base + 1];
    const pz = pos[base + 2];
    const vx = vel[base + 0];
    const vy = vel[base + 1];
    const vz = vel[base + 2];
    if (px !== undefined) pos[base + 0] = px + (vx ?? 0) * dt;
    if (py !== undefined) pos[base + 1] = py + (vy ?? 0) * dt;
    if (pz !== undefined) pos[base + 2] = pz + (vz ?? 0) * dt;
    if (px !== undefined && vx !== undefined) {
      if (px < -bounds || px > bounds) vel[base + 0] = -vx;
    }
    if (py !== undefined && vy !== undefined) {
      if (py < -bounds || py > bounds) vel[base + 1] = -vy;
    }
    if (pz !== undefined && vz !== undefined) {
      if (pz < -bounds || pz > bounds) vel[base + 2] = -vz;
    }
  }
}
