import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine'
import { appendFileSync } from 'node:fs'

vi.mock('@engine/2-systems/render/textures/SurfaceTextureLibrary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@engine/2-systems/render/textures/SurfaceTextureLibrary')>()
  return { ...actual, getTiledSurfaceTexture: () => new THREE.Texture() }
})

describe('rig budget', () => {
  it('reads maxAlive from the spawner component data', async () => {
    vi.spyOn(Engine, 'getEngineScene').mockReturnValue(new THREE.Scene())
    const out: string[] = []
    const comps: any[] = []
    const em: any = {
      createEntity: (_t: string) => ({ id: 'e', addComponent: (c: any) => { comps.push(c) } }),
      getEntities: () => [],
    }
    vi.spyOn(Engine, 'getEntityManager').mockReturnValue(em)
    let batched = 0
    const collisionAuthority = {
      batchRegisterStaticColliders: (b: unknown[]) => { batched = b.length; return b.length },
      setDeclaredStructureColliders: () => undefined,
      getLocalColliderChecksum: () => 'x', getRemoteColliderChecksum: () => null,
      getRemoteColliderMapId: () => 'aurelia_frontier', verifyRemoteColliderChecksum: () => 'unavailable',
      getBroadphaseDebugState: () => ({ boxes: 0, cells: 0, cellSizeMeters: 0 }),
      upsertDynamicCollider: () => undefined, removeDynamicCollider: () => undefined,
    }
    const mod: any = await import('@engine/4-runtime/runtime/coordinators/AureliaFrontierWorldBuilder')
    await mod.buildAureliaFrontierWorld(
      {
        collisionAuthority,
        registerStaticLevelGeometryForCulling: () => undefined, registerTerrainHeightSampler: () => undefined,
        tagGeneratedBoundsEntity: () => undefined,
        clearRect: () => undefined, fillRect: () => undefined, fillText: () => undefined, strokeRect: () => undefined,
        fillStyle: '', strokeStyle: '', font: '', textAlign: '', textBaseline: '', lineWidth: 0,
      } as never, 'rb')

    const maxAlives = comps.map((c) => c?.data?.maxAlive).filter((v: unknown) => typeof v === 'number')
    const total = maxAlives.reduce((s: number, v: number) => s + v, 0)
    out.push(`AURELIA_MAX_LIVE_ENEMY_RIGS : ${mod.AURELIA_MAX_LIVE_ENEMY_RIGS}`)
    out.push(`spawners                    : ${maxAlives.length}`)
    out.push(`distinct maxAlive           : ${[...new Set(maxAlives)].sort((a: number, b: number) => a - b).join(', ')}`)
    out.push(`worst-case live rigs        : ${total}`)
    out.push(`draw calls (x20 sub-meshes) : ${(total * 20).toLocaleString('en-US')}`)
    appendFileSync('census.txt', out.join('\n') + '\n')
    expect(total).toBeGreaterThan(0)
  })
})
