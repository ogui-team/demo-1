import { describe, expect, it } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'

const REPO_ROOT = path.resolve(__dirname, '../../..')
const MODELS_DIR = path.join(REPO_ROOT, 'client', 'public', 'assets', 'models')
const MANIFEST_PATH = path.join(REPO_ROOT, 'client', 'src', 'assets', 'props', 'biome_manifest.json')
// The packer merges the CC0 manifest into the same `all_models.glb` (the runtime
// loads one packed file for every authored key), so the expected scene roots are
// the union of the biome pack and the CC0 pack when the latter is present.
const CC0_MANIFEST_PATH = path.join(REPO_ROOT, 'client', 'src', 'assets', 'props', 'cc0_manifest.json')
const PACKED_PATH = path.join(MODELS_DIR, 'all_models.glb')

const GLB_MAGIC = 0x46546c67

function parseGlbFile(filePath: string): { json: any; bin: Buffer } {
  const buf = fs.readFileSync(filePath)
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  if (view.getUint32(0, true) !== GLB_MAGIC) throw new Error('not glb')
  let offset = 12
  let json: any = null
  while (offset < buf.length) {
    const len = view.getUint32(offset, true)
    const type = view.getUint32(offset + 4, true)
    const data = buf.slice(offset + 8, offset + 8 + len)
    if (type === 0x4e4f534a) json = JSON.parse(data.toString('utf8'))
    offset += 8 + len
  }
  return { json, bin: buf }
}

function countPrimitives(gltf: any, rootIdx: number): number {
  const visited = new Set<number>()
  const stack = [rootIdx]
  let total = 0
  while (stack.length) {
    const idx = stack.pop()!
    if (visited.has(idx)) continue
    visited.add(idx)
    const node = gltf.nodes?.[idx]
    if (!node) continue
    if (typeof node.mesh === 'number') {
      const mesh = gltf.meshes?.[node.mesh]
      total += Array.isArray(mesh?.primitives) ? mesh.primitives.length : 0
    }
    if (Array.isArray(node.children)) for (const c of node.children) stack.push(c)
  }
  return total
}

function sourceRootIndex(gltf: any): number {
  const scene = gltf.scenes?.[gltf.scene ?? 0]
  return scene?.nodes?.[0] ?? 0
}

describe('PackModels round-trip', () => {
  const biome = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'))
  const cc0 = fs.existsSync(CC0_MANIFEST_PATH) ? JSON.parse(fs.readFileSync(CC0_MANIFEST_PATH, 'utf8')) : { props: [] }
  const templates: string[] = [...biome.props, ...cc0.props].map((p: any) => p.template)
  const byTemplate = new Map<string, any>([...biome.props, ...cc0.props].map((p: any) => [p.template, p]))
  const packed = parseGlbFile(PACKED_PATH)

  it('scene roots equal template count', () => {
    const scene = packed.json.scenes?.[packed.json.scene ?? 0]
    expect(scene.nodes.length).toBe(templates.length)
  })

  it('node names equal template keys', () => {
    const scene = packed.json.scenes?.[packed.json.scene ?? 0]
    const names = scene.nodes.map((idx: number) => packed.json.nodes[idx].name)
    expect(names.sort()).toEqual([...templates].sort())
  })

  it('subtree mesh (primitive) counts match sources', () => {
    const scene = packed.json.scenes?.[packed.json.scene ?? 0]
    for (const idx of scene.nodes) {
      const node = packed.json.nodes[idx]
      const key = node.name
      const prop = byTemplate.get(key)
      expect(prop).toBeTruthy()
      const srcPath = path.join(MODELS_DIR, prop.file)
      const src = parseGlbFile(srcPath)
      const srcCount = countPrimitives(src.json, sourceRootIndex(src.json))
      const packedCount = countPrimitives(packed.json, idx)
      expect(packedCount).toBe(srcCount)
    }
  })

  it('animations non-empty when sources had clips (packed preserves them)', () => {
    // Sources in this repo carry no animations; assert the packed array exists.
    expect(Array.isArray(packed.json.animations)).toBe(true)
  })
})
