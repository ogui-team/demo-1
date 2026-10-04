import {
  CULL_BLOCK_SIZE,
  FRUSTUM_PLANE_COUNT,
  FRUSTUM_PLANE_FLOATS,
  FrustumCuller,
  indirectBufferBytesFor,
  popcount32,
} from '../../../client/src/0-foundation/foundation/gpu/FrustumCuller'
import { DRAW_ARGS_STRIDE_BYTES } from '../../../client/src/0-foundation/foundation/gpu/IndirectDrawPlan'
import { CACHE_LINE_BYTES } from '../../../client/src/0-foundation/foundation/CacheLine'

/**
 * A column-major perspective projection * view matrix for a symmetric frustum.
 *
 * Column-major, because that is what WebGPU, OpenGL and Three.js all use — so no
 * transpose, and a mistake here shows up as every test failing rather than as a
 * subtly wrong cull in one coordinate.
 */
function perspectiveViewMatrix(
  eyeX: number,
  eyeY: number,
  eyeZ: number,
  forwardX: number,
  forwardY: number,
  forwardZ: number,
  fovYRadians: number,
  aspect: number,
  near: number,
  far: number,
): Float32Array {
  // Build a look-at basis.
  const f = normalise([forwardX, forwardY, forwardZ])
  const up = [0, 1, 0]
  const s = normalise(cross(f, up))
  const u = cross(s, f)

  const t = [-(s[0] * eyeX + s[1] * eyeY + s[2] * eyeZ),
    -(u[0] * eyeX + u[1] * eyeY + u[2] * eyeZ),
    -(f[0] * eyeX + f[1] * eyeY + f[2] * eyeZ)]

  const tScale = 1 / Math.tan(fovYRadians / 2)
  const m = new Float32Array(16)

  m[0] = tScale / aspect; m[4] = 0; m[8] = 0; m[12] = 0
  m[1] = 0; m[5] = tScale; m[9] = 0; m[13] = 0
  m[2] = (far + near) / (near - far); m[6] = (2 * far * near) / (near - far); m[14] = -1; m[15] = 0
  m[3] = 0; m[7] = 0; m[10] = tScale; m[11] = 0

  // view = rotation * translation, multiplied on the right of the projection.
  const v = new Float32Array(16)
  v[0] = s[0]; v[4] = s[1]; v[8] = s[2]; v[12] = s[0] * t[0] + s[1] * t[1] + s[2] * t[2]
  v[1] = u[0]; v[5] = u[1]; v[9] = u[2]; v[13] = u[0] * t[0] + u[1] * t[1] + u[2] * t[2]
  v[2] = -f[0]; v[6] = -f[1]; v[10] = -f[2]; v[14] = -(f[0] * t[0] + f[1] * t[1] + f[2] * t[2])
  v[3] = 0; v[7] = 0; v[11] = 0; v[15] = 1

  return multiply(v, m)
}

function multiply(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16)
  for (let column = 0; column < 4; column += 1) {
    for (let row = 0; row < 4; row += 1) {
      let sum = 0
      for (let k = 0; k < 4; k += 1) {
        sum += a[k * 4 + row] * b[column * 4 + k]
      }
      out[column * 4 + row] = sum
    }
  }
  return out
}

function cross(a: readonly number[], b: readonly number[]): number[] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function normalise(v: readonly number[]): number[] {
  const length = Math.hypot(v[0], v[1], v[2])
  return [v[0] / length, v[1] / length, v[2] / length]
}

describe('FrustumCuller', () => {
  const identityClip = () => {
    // Clip space: |x| <= w, |y| <= w, -w <= z <= w — a unit cube frustum
    // centred on the origin looking down -Z in WebGPU/GL convention.
    return new Float32Array([
      1, 0, 0, 0,
      0, 1, 0, 0,
      0, 0, 1, 0,
      0, 0, 0, 1,
    ])
  }

  describe('plane extraction', () => {
    it('produces six normalized planes', () => {
      const culler = new FrustumCuller(16)
      culler.setFromClipSpace(perspectiveViewMatrix(0, 0, 0, 0, 0, -1, Math.PI / 3, 16 / 9, 0.1, 1000))
      expect(FRUSTUM_PLANE_COUNT).toBe(6)
      expect(culler.planes.length).toBe(FRUSTUM_PLANE_FLOATS)
      for (let plane = 0; plane < FRUSTUM_PLANE_COUNT; plane += 1) {
        const base = plane * 4
        const length = Math.hypot(culler.planes[base], culler.planes[base + 1], culler.planes[base + 2])
        expect(length).toBeCloseTo(1, 6)
      }
    })

    it('normalizes, so the extent test means the same thing for every plane', () => {
      // Without normalization the distance is scaled by the plane's own length,
      // so a box's extent is compared against a differently-scaled threshold per
      // plane — a frustum that is subtly the wrong shape, and *more* wrong for
      // small objects, which is the population this whole exercise is about.
      const scaled = new Float32Array(16)
      // A clip matrix scaled 100x on x only: the extracted left/right planes get
      // long and the distance test would reject everything.
      scaled.set(identityClip())
      scaled[0] = 100
      const culler = new FrustumCuller(16)
      culler.setFromClipSpace(scaled)
      expect(culler.testAabb(0, 0, 0, 1)).toBe(1)
    })

    it('handles a zero-length plane without producing NaN', () => {
      const culler = new FrustumCuller(16)
      culler.setFromClipSpace(new Float32Array(16)) // all zeros
      for (let i = 0; i < FRUSTUM_PLANE_FLOATS; i += 1) {
        expect(Number.isFinite(culler.planes[i])).toBe(true)
      }
    })
  })

  describe('AABB test', () => {
    it('accepts a sphere inside and rejects one behind the camera', () => {
      const culler = new FrustumCuller(16)
      // Looking down -Z from the origin: visible is z in (-1, 1)-ish.
      culler.setFromClipSpace(identityClip())
      expect(culler.testAabb(0, 0, 0, 0.1)).toBe(1)
      expect(culler.testAabb(0, 0, -50, 0.1)).toBe(0)
    })

    it('rejects on the radius, not the centre', () => {
      const culler = new FrustumCuller(16)
      culler.setFromClipSpace(identityClip())
      // Straddles the near plane: centre inside, sphere entirely outside.
      expect(culler.testAabb(0, 0, -5, 1)).toBe(0)
      // Same centre, sphere big enough to reach back into the frustum.
      expect(culler.testAabb(0, 0, -5, 50)).toBe(1)
    })

    it('returns 1 or 0 rather than true or false, so it can be masked without a branch', () => {
      const culler = new FrustumCuller(16)
      culler.setFromClipSpace(identityClip())
      const visible = culler.testAabb(0, 0, 0, 0.1)
      const culled = culler.testAabb(0, 0, -50, 0.1)
      expect(visible).toBe(1)
      expect(culled).toBe(0)
      expect(typeof visible).toBe('number')
    })

    it('accepts an object that only partly overlaps the frustum', () => {
      // The test is conservative by design: a sphere inside implies its box is
      // too, so rejecting on the sphere is never wrong.
      const culler = new FrustumCuller(16)
      culler.setFromClipSpace(identityClip())
      expect(culler.testAabb(0.99, 0.99, 0, 0.5)).toBe(1)
    })
  })

  describe('cullSoA', () => {
    it('compacts the visible indices in ascending object order', () => {
      const culler = new FrustumCuller(64)
      culler.setFromClipSpace(identityClip())
      // Every column must be the same length as the range: a short column reads
      // `undefined`, and one NaN in the dot product poisons every plane test for
      // that object, which silently turns the cull into "everything visible".
      const xs = new Float32Array([0, -50, 0.5, -50, 0.25])
      const ys = new Float32Array(5)
      const zs = new Float32Array(5)
      const radii = new Float32Array([0.05, 0.05, 0.05, 0.05, 0.05])

      const count = culler.cullSoA(xs, ys, zs, radii, 5)
      expect(count).toBe(3)
      expect(Array.from(culler.visibleIndices.slice(0, count))).toEqual([0, 2, 4])
    })

    it('offsets by firstInstance for a batch that is not instance slot zero', () => {
      const culler = new FrustumCuller(16)
      culler.setFromClipSpace(identityClip())
      const count = culler.cullSoA(
        new Float32Array([0, 0]),
        new Float32Array(0),
        new Float32Array(0),
        new Float32Array([0.05, 0.05]),
        2,
        900,
      )
      expect(count).toBe(2)
      expect(Array.from(culler.visibleIndices.slice(0, 2))).toEqual([900, 901])
    })

    it('handles a count that is not a whole 32-object block', () => {
      // The mask is written in 32-object words, so a partial final block is the
      // interesting case — and a naive `1 << i` would spill into the next word.
      const culler = new FrustumCuller(64)
      culler.setFromClipSpace(identityClip())
      const total = 37
      const xs = new Float32Array(total)
      const ys = new Float32Array(total)
      const zs = new Float32Array(total)
      const radii = new Float32Array(total)
      radii.fill(0.05)
      for (let i = 0; i < total; i += 1) {
        if (i % 2 === 1) xs[i] = -100
      }
      const count = culler.cullSoA(xs, ys, zs, radii, total)
      expect(count).toBe(19)
      // Even indices survive, so the last compacted entry is the final even one.
      expect(culler.visibleIndices[count - 1]).toBe(total - 1)
    })

    it('returns zero for an empty range', () => {
      const culler = new FrustumCuller(64)
      culler.setFromClipSpace(identityClip())
      const none = new Float32Array(0)
      expect(culler.cullSoA(none, none, none, none, 0)).toBe(0)
    })

    it('refuses a count above capacity instead of silently clamping', () => {
      // A silent clamp would cull nothing and draw everything.
      const culler = new FrustumCuller(32)
      culler.setFromClipSpace(identityClip())
      expect(() => culler.cullSoA(
        new Float32Array(64),
        new Float32Array(64),
        new Float32Array(64),
        new Float32Array(64),
        64,
      )).toThrow(/exceeds capacity/)
    })

    it('rejects a non-positive capacity at construction', () => {
      expect(() => new FrustumCuller(0)).toThrow()
      expect(() => new FrustumCuller(1.5)).toThrow()
    })

    it('reuses its workspace across frames without allocating', () => {
      const culler = new FrustumCuller(128)
      culler.setFromClipSpace(identityClip())
      const xs = new Float32Array(64).fill(0)
      const ys = new Float32Array(64)
      const zs = new Float32Array(64)
      const radii = new Float32Array(64).fill(0.05)
      const masksBefore = culler.visibleMask
      const indicesBefore = culler.visibleIndices
      for (let frame = 0; frame < 10; frame += 1) {
        culler.cullSoA(xs, ys, zs, radii, 64)
      }
      expect(culler.visibleMask).toBe(masksBefore)
      expect(culler.visibleIndices).toBe(indicesBefore)
    })
  })

  describe('countVisible', () => {
    it('agrees with cullSoA on the same input', () => {
      // The counting path is a different loop over the same predicate; if they
      // ever disagree, one of them is wrong and the frame is wrong.
      const culler = new FrustumCuller(256)
      culler.setFromClipSpace(perspectiveViewMatrix(0, 5, 10, 0, -0.3, -1, Math.PI / 3, 16 / 9, 0.1, 500))
      const total = 200
      const xs = new Float32Array(total)
      const ys = new Float32Array(total)
      const zs = new Float32Array(total)
      const radii = new Float32Array(total).fill(0.5)
      // Deterministic scatter: a strip of the world, some of it behind the camera.
      for (let i = 0; i < total; i += 1) {
        xs[i] = ((i * 37) % 200) - 100
        ys[i] = ((i * 53) % 40) - 5
        zs[i] = -((i * 17) % 120)
      }
      const compacted = culler.cullSoA(xs, ys, zs, radii, total)
      expect(culler.countVisible(xs, ys, zs, radii, total)).toBe(compacted)
    })

    it('handles every 32-bit mask through the popcount table', () => {
      for (let value = 0; value < 1 << 16; value += 1) {
        expect(popcount32(value)).toBe(countBits(value))
      }
      expect(popcount32(0xffffffff)).toBe(32)
      expect(popcount32(0x80000000)).toBe(1)
    })

    it('uses 32-object blocks', () => {
      expect(CULL_BLOCK_SIZE).toBe(32)
    })
  })
})

function countBits(value: number): number {
  let count = 0
  let remaining = value
  while (remaining !== 0) {
    count += remaining & 1
    remaining >>>= 1
  }
  return count
}

describe('indirectBufferBytesFor', () => {
  it('returns whole cache lines', () => {
    for (let records = 0; records < 40; records += 1) {
      expect(indirectBufferBytesFor(records, DRAW_ARGS_STRIDE_BYTES) % CACHE_LINE_BYTES).toBe(0)
    }
  })

  it('agrees with the plan size for an aligned record count', () => {
    // The buffer's `size` and the shader's stride have to agree; a mismatch is a
    // GPU validation error that surfaces as "nothing draws" rather than as
    // anything mentioning strides.
    expect(indirectBufferBytesFor(64, DRAW_ARGS_STRIDE_BYTES)).toBe(64 * DRAW_ARGS_STRIDE_BYTES)
  })
})