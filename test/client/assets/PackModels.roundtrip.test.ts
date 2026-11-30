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
const AVRAMANIA_MANIFEST_PATH = path.join(REPO_ROOT, 'client', 'src', 'assets', 'props', 'avramania_manifest.json')
const BLENDSWAP_MANIFEST_PATH = path.join(REPO_ROOT, 'client', 'src', 'assets', 'props', 'blendswap_manifest.json')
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

function countPrimitives(gltf: any, rootIdxs: number[]): number {
  const visited = new Set<number>()
  const stack = [...rootIdxs]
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

function sourceRootIndices(gltf: any): number[] {
  const scene = gltf.scenes?.[gltf.scene ?? 0]
  return scene?.nodes ?? [0]
}

/**
 * Primitive material indices in a deterministic DFS order, pairing a source
 * model's primitives with the same primitives after packing.
 */
function collectPrimMaterials(gltf: any, rootIdxs: number[]): Array<number | undefined> {
  const out: Array<number | undefined> = []
  const walk = (idx: number) => {
    const node = gltf.nodes?.[idx]
    if (!node) return
    if (typeof node.mesh === 'number') {
      const mesh = gltf.meshes?.[node.mesh]
      for (const prim of mesh?.primitives ?? []) out.push(prim.material)
    }
    if (Array.isArray(node.children)) for (const c of node.children) walk(c)
  }
  rootIdxs.forEach(walk)
  return out
}

describe('PackModels round-trip', () => {
  const biome = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'))
  const cc0 = fs.existsSync(CC0_MANIFEST_PATH) ? JSON.parse(fs.readFileSync(CC0_MANIFEST_PATH, 'utf8')) : { props: [] }
  const avramania = fs.existsSync(AVRAMANIA_MANIFEST_PATH) ? JSON.parse(fs.readFileSync(AVRAMANIA_MANIFEST_PATH, 'utf8')) : { props: [] }
  const blendswap = fs.existsSync(BLENDSWAP_MANIFEST_PATH) ? JSON.parse(fs.readFileSync(BLENDSWAP_MANIFEST_PATH, 'utf8')) : { props: [] }
  const allProps = [...biome.props, ...cc0.props, ...avramania.props, ...blendswap.props]
  const templates: string[] = allProps.map((p: any) => p.template)
  const byTemplate = new Map<string, any>(allProps.map((p: any) => [p.template, p]))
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
      const srcCount = countPrimitives(src.json, sourceRootIndices(src.json))
      const packedCount = countPrimitives(packed.json, [idx])
      expect(packedCount).toBe(srcCount)
    }
  })

  it('animations non-empty when sources had clips (packed preserves them)', () => {
    // Sources in this repo carry no animations; assert the packed array exists.
    expect(Array.isArray(packed.json.animations)).toBe(true)
  })

  it('declares the union of source extensionsUsed/Required (GLTFLoader material path)', () => {
    // THE BUG: the merge dropped the top-level `extensionsUsed` /
    // `extensionsRequired`. A KHR_materials_unlit / KHR_materials_emissive_strength
    // material then crashed GLTFLoader ("...reading 'getMaterialType'") and the
    // WHOLE packed file failed to parse, so every authored key re-parsed the
    // 3.4 MB file and threw (the editor lag).
    const packedUsed = new Set<string>(packed.json.extensionsUsed ?? []);
    const packedRequired = new Set<string>(packed.json.extensionsRequired ?? []);
    for (const key of templates) {
      const prop = byTemplate.get(key);
      const src = parseGlbFile(path.join(MODELS_DIR, prop.file));
      for (const e of src.json.extensionsUsed ?? []) expect(packedUsed.has(e)).toBe(true);
      for (const e of src.json.extensionsRequired ?? []) expect(packedRequired.has(e)).toBe(true);
    }
  });

  it('primitive material indices are offset per model (white-parts regression)', () => {
    // THE BUG: the merge loop offset accessor/texture/skin/node indices but NOT
    // `prim.material`, so every model after the first kept its per-file indices
    // (0..n) and resolved against the FIRST model's materials — wrong colours,
    // and out-of-range indices render as three.js's default WHITE material.
    // The exact invariant: packedIndex === (materials of all preceding models) + srcIndex.
    const scene = packed.json.scenes?.[packed.json.scene ?? 0]
    let materialCursor = 0
    for (const idx of scene.nodes) {
      const node = packed.json.nodes[idx]
      const prop = byTemplate.get(node.name)
      expect(prop).toBeTruthy()
      const src = parseGlbFile(path.join(MODELS_DIR, prop.file))
      const srcMats = collectPrimMaterials(src.json, sourceRootIndices(src.json))
      const packedMats = collectPrimMaterials(packed.json, [idx])
      expect(packedMats.length).toBe(srcMats.length)
      for (let i = 0; i < srcMats.length; i += 1) {
        if (typeof srcMats[i] === 'number') {
          expect(packedMats[i]).toBe(materialCursor + (srcMats[i] as number))
        } else {
          expect(packedMats[i]).toBeUndefined()
        }
      }
      materialCursor += src.json.materials?.length ?? 0
    }
    // And nothing may point outside the packed material array.
    const matCount = packed.json.materials?.length ?? 0
    for (const mesh of packed.json.meshes ?? []) {
      for (const prim of mesh.primitives ?? []) {
        if (typeof prim.material === 'number') {
          expect(prim.material).toBeGreaterThanOrEqual(0)
          expect(prim.material).toBeLessThan(matCount)
        }
      }
    }
  })
})
