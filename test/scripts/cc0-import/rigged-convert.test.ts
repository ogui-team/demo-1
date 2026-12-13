import { describe, expect, it } from 'vitest'
import { convertModel } from '../../../scripts/cc0-import/convert.mts'


/* ── Minimal rigged GLB builder ────────────────────────────────────────── */
const MAGIC = new TextEncoder().encode('glTF')
const CHUNK_JSON = 0x4e4f534a // "JSON"
const CHUNK_BIN = 0x004e4942 // "BIN"

function u32(view: DataView, offset: number, value: number) {
  view.setUint32(offset, value, true)
}

function buildGlb(gltf: Record<string, unknown>, binaries: ArrayBufferView[]): Uint8Array {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(gltf))
  const jsonPadded = padTo(jsonBytes, 4)
  const binLength = binaries.reduce((sum, b) => sum + b.byteLength, 0)

  let byteOffset = 0
  const binViews: Uint8Array[] = []
  for (const b of binaries) {
    binViews.push(new Uint8Array(b.buffer, b.byteOffset, b.byteLength))
    byteOffset += b.byteLength
  }
  const binBytes = new Uint8Array(byteOffset)
  let cursor = 0
  for (const v of binViews) { binBytes.set(v, cursor); cursor += v.byteLength }

  const jsonChunk = chunk(CHUNK_JSON, jsonPadded)
  const binChunk = chunk(CHUNK_BIN, binBytes)

  const total = 12 + jsonChunk.byteLength + binChunk.byteLength
  const out = new Uint8Array(total)
  const view = new DataView(out.buffer)
  out.set(MAGIC, 0)
  u32(view, 4, 2) // glTF 2.0
  u32(view, 8, total)
  out.set(jsonChunk, 12)
  out.set(binChunk, 12 + jsonChunk.byteLength)
  return out
}

function chunk(type: number, data: Uint8Array): Uint8Array {
  const padded = padTo(data, 4)
  const out = new Uint8Array(8 + padded.byteLength)
  const view = new DataView(out.buffer)
  u32(view, 0, padded.byteLength)
  u32(view, 4, type)
  out.set(padded, 8)
  return out
}

function padTo(data: Uint8Array, multiple: number, fill = 0x20): Uint8Array {
  const pad = (multiple - (data.byteLength % multiple)) % multiple
  const out = new Uint8Array(data.byteLength + pad)
  out.set(data)
  if (pad) out.fill(fill, data.byteLength)
  return out
}

/** One skinned triangle + an `Idle` rotation clip on its joint. */
function buildRiggedGlb(): Uint8Array {
  // Index buffer (1 triangle, uint16)
  const indices = new Uint16Array([0, 1, 2])
  // Positions (3 verts, vec3 float)
  const positions = new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0])
  // JOINTS_0 (3 verts, vec4 uint8 normalized) — all weight on joint 0
  const joints = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])
  // WEIGHTS_0 (3 verts, vec4 float) — full weight on joint 0
  const weights = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0])
  // Inverse bind matrices (1 joint, identity mat4)
  const ibm = new Float32Array([
    1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
  ])
  // Animation input: 2 keyframes (seconds)
  const input = new Float32Array([0, 1])
  // Animation output: 2 quaternion keyframes (identity rotations)
  const output = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1])

  const arrays = [indices, positions, joints, weights, ibm, input, output]
  const bufferViews: Array<{ byteOffset: number; byteLength: number }> = []
  let offset = 0
  for (const a of arrays) {
    bufferViews.push({ byteOffset: offset, byteLength: a.byteLength })
    offset += a.byteLength
  }
  const bin = new Uint8Array(offset)
  let c = 0
  for (const a of arrays) { bin.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), c); c += a.byteLength }

  const gltf = {
    asset: { version: '2.0', generator: 'rigged-convert-test' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [
      { name: 'Hips', children: [1] },
      { name: 'Spine', mesh: 0, skin: 0 },
    ],
    meshes: [{
      primitives: [{
        attributes: { POSITION: 1, JOINTS_0: 2, WEIGHTS_0: 3 },
        indices: 0,
        material: 0,
      }],
    }],
    materials: [{}],
    accessors: [
      { bufferView: 0, componentType: 5123, count: 3, type: 'SCALAR', min: [0], max: [2] },           // indices
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3', min: [-1, -1, 0], max: [1, 1, 0] }, // positions
      { bufferView: 2, componentType: 5121, count: 3, type: 'VEC4', normalized: true },                 // JOINTS_0
      { bufferView: 3, componentType: 5126, count: 3, type: 'VEC4' },                                 // WEIGHTS_0
      { bufferView: 4, componentType: 5126, count: 1, type: 'MAT4' },                                 // inverseBindMatrices
      { bufferView: 5, componentType: 5126, count: 2, type: 'SCALAR' },                               // animation input
      { bufferView: 6, componentType: 5126, count: 2, type: 'VEC4' },                                 // animation output
    ],
    bufferViews: bufferViews.map((bv, i) => ({ buffer: 0, byteOffset: bv.byteOffset, byteLength: bv.byteLength })),
    buffers: [{ byteLength: bin.byteLength }],
    skins: [{ inverseBindMatrices: 4, skeleton: 0, joints: [0, 1] }],
    animations: [{
      name: 'Idle',
      samplers: [{ input: 5, output: 6, interpolation: 'LINEAR' }],
      channels: [{ sampler: 0, target: { node: 1, path: 'rotation' } }],
    }],
  }

  return buildGlb(gltf, [bin])
}

/** One unskinned static box (negative control). */
function buildStaticGlb(): Uint8Array {
  const indices = new Uint16Array([0, 1, 2])
  const positions = new Float32Array([-1, -1, 0, 1, -1, 0, 0, 1, 0])
  const arrays = [indices, positions]
  const bufferViews: Array<{ byteOffset: number; byteLength: number }> = []
  let offset = 0
  for (const a of arrays) { bufferViews.push({ byteOffset: offset, byteLength: a.byteLength }); offset += a.byteLength }
  const bin = new Uint8Array(offset)
  let c = 0
  for (const a of arrays) { bin.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), c); c += a.byteLength }

  const gltf = {
    asset: { version: '2.0', generator: 'rigged-convert-test' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'Box', mesh: 0 }],
    meshes: [{
      primitives: [{ attributes: { POSITION: 1 }, indices: 0, material: 0 }],
    }],
    materials: [{}],
    accessors: [
      { bufferView: 0, componentType: 5123, count: 3, type: 'SCALAR', min: [0], max: [2] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC3', min: [-1, -1, 0], max: [1, 1, 0] },
    ],
    bufferViews: bufferViews.map((bv, i) => ({ buffer: 0, byteOffset: bv.byteOffset, byteLength: bv.byteLength })),
    buffers: [{ byteLength: bin.byteLength }],
  }
  return buildGlb(gltf, [bin])
}

describe('CC0 import — rigged/animated mode (CM-2)', () => {
  const tmp = '/tmp/cc0-rigged-test'

  it('preserves skins and AnimationClips through conversion', async () => {
    const glb = buildRiggedGlb()
    const result = await convertModel({
      inputBuffer: glb as unknown as ArrayBuffer,
      filename: 'skeleton.glb',
      key: 'cc0_q_skeleton',
      defaultHeight: 1.8,
      maxTris: 8000,
      rigged: true,
      outPath: `${tmp}/cc0_q_skeleton.glb`,
    })

    expect(result.skipped).toBe(false)
    expect(result.skins).toBeGreaterThan(0)
    expect(result.animationCount).toBeGreaterThan(0)
    expect(result.animations).toContain('Idle')
    expect(result.rigged).toBe(true)
  })

  it('skips a rigged import that has 0 animations (static mesh wearing an armature)', async () => {
    const glb = buildStaticGlb()
    const result = await convertModel({
      inputBuffer: glb as unknown as ArrayBuffer,
      filename: 'box.glb',
      key: 'cc0_q_box',
      defaultHeight: 1.0,
      maxTris: 8000,
      rigged: true,
      outPath: `${tmp}/cc0_q_box.glb`,
    })

    expect(result.skipped).toBe(true)
    expect(result.reason).toMatch(/0 skins|0 AnimationClips/)
  })

  it('decimates props (non-rigged) unchanged, with no rig fields', async () => {
    // A big static box that must be decimated under budget — non-rigged path
    // is allowed to simplify; rig fields must be absent/false.
    const glb = buildStaticGlb()
    const result = await convertModel({
      inputBuffer: glb as unknown as ArrayBuffer,
      filename: 'box.glb',
      key: 'cc0_q_box',
      defaultHeight: 1.0,
      maxTris: 2000,
      rigged: false,
      outPath: `${tmp}/cc0_q_box.glb`,
    })
    expect(result.skipped).toBe(false)
    expect(result.rigged).toBe(false)
    expect(result.skins).toBe(0)
    expect(result.animationCount).toBe(0)
  })
})



