export interface VerletParticle {
  x: number
  y: number
  z: number
  px: number
  py: number
  pz: number
  ax: number
  ay: number
  az: number
}

export function verletIntegrate(
  p: VerletParticle,
  _dt: number,
  dtSq: number
): void {
  const nx = 2 * p.x - p.px + p.ax * dtSq
  const ny = 2 * p.y - p.py + p.ay * dtSq
  const nz = 2 * p.z - p.pz + p.az * dtSq
  p.px = p.x
  p.py = p.y
  p.pz = p.z
  p.x = nx
  p.y = ny
  p.z = nz
  p.ax = 0
  p.ay = 0
  p.az = 0
}

export function velocityVerlet(
  pos: { x: number; y: number; z: number },
  vel: { x: number; y: number; z: number },
  acc: { x: number; y: number; z: number },
  dt: number
): void {
  const halfDt = dt * 0.5
  pos.x += vel.x * dt + acc.x * halfDt * dt
  pos.y += vel.y * dt + acc.y * halfDt * dt
  pos.z += vel.z * dt + acc.z * halfDt * dt
  vel.x += acc.x * halfDt
  vel.y += acc.y * halfDt
  vel.z += acc.z * halfDt
}
