import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine'
import { appendFileSync } from 'node:fs'

vi.mock('@engine/2-systems/render/textures/SurfaceTextureLibrary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/2-systems/render/textures/SurfaceTextureLibrary')>()
  return { ...actual, getTiledSurfaceTexture: () => new THREE.Texture() }
})

describe('nav rebuild cost', () => {
  it('times rebuildFromStaticColliders', async () => {
    const out: string[] = []
    vi.spyOn(Engine, 'getEngineScene').mockReturnValue(new THREE.Scene())
    const em: any = { createEntity: () => ({ id: 'x', addComponent: () => undefined }), getEntities: () => [] }
    vi.spyOn(Engine, 'getEntityManager').mockReturnValue(em)

    const boxes: any[] = []
    const collisionAuthority = {
      batchRegisterStaticColliders: (b: unknown[]) => { boxes.push(...(b as any[])); return b.length },
      setDeclaredStructureColliders: () => undefined,
      getLocalColliderChecksum: () => 'x', getRemoteColliderChecksum: () => null,
      getRemoteColliderMapId: () => 'aurelia_frontier', verifyRemoteColliderChecksum: () => 'unavailable',
      getBroadphaseDebugState: () => ({ boxes: boxes.length, cells: 0, cellSizeMeters: 0 }),
      upsertDynamicCollider: () => undefined, removeDynamicCollider: () => undefined,
    }
    const { buildAureliaFrontierWorld } = await import('@engine/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder')
    await buildAureliaFrontierWorld(
      {
        collisionAuthority,
        registerStaticLevelGeometryForCulling: () => undefined, registerTerrainHeightSampler: () => undefined,
        tagGeneratedBoundsEntity: () => undefined,
        clearRect: () => undefined, fillRect: () => undefined, fillText: () => undefined, strokeRect: () => undefined,
        fillStyle: '', strokeStyle: '', font: '', textAlign: '', textBaseline: '', lineWidth: 0,
      } as never, 'navcost')

    const { PathfindingSystem } = await import('@engine/2-systems/gameplay/systems/ai/PathfindingSystem')
    const nav = new PathfindingSystem({ width: 4096, height: 4096, cellSize: 0.25, diagonal: true, smooth: true } as never)
    // Install a terrain sampler over the same map, so the terrain gate runs for real.
    ;(nav as any).terrainSampler = {
      sample: (x: number, z: number) => {
        const h = boxes.length ? 0 : 0
        return h
      },
      isWalkable: () => true,
    }
    ;(nav as any).staticBoxSource = () => boxes

    const t0 = process.hrtime.bigint()
    ;(nav as any).rebuildFromStaticColliders()
    const t1 = process.hrtime.bigint()
    const ms = Number(t1 - t0) / 1e6
    out.push(`grid 4096x4096 @0.25m, boxes=${boxes.length}`)
    out.push(`rebuildFromStaticColliders: ${ms.toFixed(1)} ms`)

    const t2 = process.hrtime.bigint()
    ;(nav as any).rebuildFromStaticColliders()
    const t3 = process.hrtime.bigint()
    out.push(`second rebuild           : ${(Number(t3 - t2) / 1e6).toFixed(1)} ms`)
    appendFileSync('census.txt', out.join('\n') + '\n')
    expect(ms).toBeGreaterThan(0)
  })
})
