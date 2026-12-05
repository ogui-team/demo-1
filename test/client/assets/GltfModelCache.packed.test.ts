import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { clearGltfModelCache, createGltfInstance, getAuthoredAnimationClips, loadGltfModel } from '../../../client/src/2-systems/gameplay/systems/assets/GltfModelCache'
import { registerClipsForKey } from '../../../client/src/2-systems/gameplay/systems/animation/AnimationClipRegistry'

// The packed file embeds textures (e.g. the Avramania palette); three's
// GLTFLoader needs `self` and image decoding, neither of which exists in the
// node test env. The browser has both, so this is a test-env shim only.
if (typeof (globalThis as any).self === 'undefined') (globalThis as any).self = globalThis
if (typeof (globalThis as any).createImageBitmap === 'undefined') {
  ;(globalThis as any).createImageBitmap = async () => ({ width: 1, height: 1, close() {} })
}

const REPO_ROOT = path.resolve(__dirname, '../../..')
const PACKED_PATH = path.join(REPO_ROOT, 'client', 'public', 'assets', 'models', 'all_models.glb')
const MANIFEST_PATH = path.join(REPO_ROOT, 'client', 'src', 'assets', 'props', 'biome_manifest.json')

function countSourcePrimitives(manifest: any, key: string): number {
  // Parse source GLB and count primitives (meshes) in subtree.
  const prop = manifest.props.find((p: any) => p.template === key)
  const buf = fs.readFileSync(path.join(REPO_ROOT, 'client', 'public', 'assets', 'models', prop.file))
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let off = 12
  let json: any = null
  while (off < buf.length) {
    const len = view.getUint32(off, true)
    const type = view.getUint32(off + 4, true)
    if (type === 0x4e4f534a) json = JSON.parse(buf.slice(off + 8, off + 8 + len).toString('utf8'))
    off += 8 + len
  }
  const scene = json.scenes?.[json.scene ?? 0]
  const rootIdx = scene?.nodes?.[0] ?? 0
  const visited = new Set<number>()
  const stack = [rootIdx]
  let total = 0
  while (stack.length) {
    const idx = stack.pop()!
    if (visited.has(idx)) continue
    visited.add(idx)
    const node = json.nodes?.[idx]
    if (!node) continue
    if (typeof node.mesh === 'number') {
      const mesh = json.meshes?.[node.mesh]
      total += Array.isArray(mesh?.primitives) ? mesh.primitives.length : 0
    }
    if (Array.isArray(node.children)) for (const c of node.children) stack.push(c)
  }
  return total
}

describe('GltfModelCache packed extraction', () => {
  const originalFetch = globalThis.fetch
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'))
  const packedBytes = fs.readFileSync(PACKED_PATH)

  beforeEach(() => clearGltfModelCache())
  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.restoreAllMocks()
    clearGltfModelCache()
  })

  const keys = manifest.props.slice(0, 5).map((p: any) => p.template)

  for (const key of keys.slice(0, 3)) {
    it(`extracts ${key} with matching mesh count and name`, async () => {
      globalThis.fetch = vi.fn(async () =>
        new Response(packedBytes, { headers: { 'content-type': 'model/gltf-binary' } }),
      ) as unknown as typeof fetch

      const entry = await loadGltfModel(key)
      expect(entry).not.toBeNull()
      const instance = createGltfInstance(key)
      expect(instance).not.toBeNull()

      // mesh count matches source primitive count
      let meshes = 0
      instance!.traverse((o) => { if (o instanceof THREE.Mesh) meshes += 1 })
      expect(meshes).toBe(countSourcePrimitives(manifest, key))

      // name matches: a node named key exists in the instance
      expect(instance!.getObjectByName(key)).toBeDefined()
    }, 120000)
  }

  it('getAuthoredAnimationClips non-empty for an animated key', async () => {
    const key = keys[0]
    // Register an authored clip for this key (runtime animation suite path).
    registerClipsForKey(key, [{
      name: 'Idle',
      duration: 1,
      tracks: [{ target: 'Root.quaternion', times: [0, 1], values: [0, 0, 0, 1, 0, 0, 0, 1], valueSize: 4 }],
    }] as any)

    globalThis.fetch = vi.fn(async () =>
      new Response(packedBytes, { headers: { 'content-type': 'model/gltf-binary' } }),
    ) as unknown as typeof fetch

    await loadGltfModel(key)
    const instance = createGltfInstance(key)
    expect(instance).not.toBeNull()
    const clips = getAuthoredAnimationClips(instance!)
    expect(clips.length).toBeGreaterThan(0)
    // Same real packed-glTF extraction as the cases above, so it needs the
    // same budget: the default 30 s blew under full-suite load (the file ran
    // 150 s in the 2026-12-05 run).
  }, 120000)
})
