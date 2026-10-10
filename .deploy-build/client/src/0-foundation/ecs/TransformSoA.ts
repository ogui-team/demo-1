export interface TransformSoA {
  ids: Uint32Array
  px: Float32Array
  py: Float32Array
  pz: Float32Array
  rx: Float32Array
  ry: Float32Array
  rz: Float32Array
  sx: Float32Array
  sy: Float32Array
  sz: Float32Array
  count: number
  capacity: number
}

export function createTransformSoA(capacity: number): TransformSoA {
  return {
    ids: new Uint32Array(capacity),
    px: new Float32Array(capacity),
    py: new Float32Array(capacity),
    pz: new Float32Array(capacity),
    rx: new Float32Array(capacity),
    ry: new Float32Array(capacity),
    rz: new Float32Array(capacity),
    sx: new Float32Array(capacity),
    sy: new Float32Array(capacity),
    sz: new Float32Array(capacity),
    count: 0,
    capacity,
  }
}

export function addTransform(
  soa: TransformSoA,
  id: number,
  px = 0,
  py = 0,
  pz = 0,
  rx = 0,
  ry = 0,
  rz = 0,
  sx = 1,
  sy = 1,
  sz = 1
): number {
  if (soa.count >= soa.capacity) {
    throw new Error('TransformSoA full')
  }
  const i = soa.count++
  soa.ids[i] = id
  soa.px[i] = px
  soa.py[i] = py
  soa.pz[i] = pz
  soa.rx[i] = rx
  soa.ry[i] = ry
  soa.rz[i] = rz
  soa.sx[i] = sx
  soa.sy[i] = sy
  soa.sz[i] = sz
  return i
}

export function getIndexById(soa: TransformSoA, id: number): number {
  for (let i = 0; i < soa.count; i++) {
    if (soa.ids[i] === id) {
      return i
    }
  }
  return -1
}
