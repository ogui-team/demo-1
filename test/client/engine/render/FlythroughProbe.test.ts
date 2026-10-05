import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { publishFlythroughProbe } from '../../../../client/src/4-runtime/runtime/flythrough/FlythroughProbe'

/**
 * The probe is the only surface an external reader has on the fly-through, and
 * it is the only reachable path to a per-object triangle breakdown — the engine
 * assigns no scene handle anywhere. So its failure modes have to be explicit:
 * "no census" and "zero triangles" must never look the same reading.
 */

function fakeSystem(scene: THREE.Scene | null) {
  return {
    isActive: () => true,
    getScene: () => scene,
  } as never
}

function fakeHost(scene: THREE.Scene | null) {
  return {
    getGpuTiming: () => ({
      supported: false,
      reason: 'EXT_disjoint_timer_query_webgl2 missing',
      gpuMs: -1,
      impliedFps: -1,
      sampleCount: 0,
      disjointCount: 0,
      lostCount: 0,
      pending: false,
    }),
    getFrameStats: () => ({ fps: 12, frameMs: 33.2 }),
    getGpuCounters: () => ({ drawCalls: 13, triangles: 1_260_000 }),
    getStage: () => 'Aurelia frontier',
    getShot: () => ({ index: 0, count: 4, title: 'Establishing' }),
    getVerdict: () => 'over budget',
    getTerrainNote: () => '190000 tris in 96 streamed sectors',
    getScene: () => scene,
  } as never
}

function geometryWithTriangles(triangles: number): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(triangles * 9), 3))
  const indices = new Uint32Array(triangles * 3)
  indices.forEach((_, i) => { indices[i] = i })
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  return geometry
}

function mesh(triangles: number, name: string): THREE.Mesh {
  const result = new THREE.Mesh(geometryWithTriangles(triangles), new THREE.MeshBasicMaterial())
  result.name = name
  return result
}

describe('FlythroughProbe', () => {
  it('reads totals, gpu availability and the terrain note', () => {
    const probe = publishFlythroughProbe(fakeSystem(new THREE.Scene()), fakeHost(new THREE.Scene()))
    const reading = probe.read()

    expect(reading).toMatchObject({
      active: true,
      stage: 'Aurelia frontier',
      observedFps: 12,
      cpuMs: 33.2,
      drawCalls: 13,
      triangles: 1_260_000,
      gpuSupported: false,
      terrainTriangleNote: '190000 tris in 96 streamed sectors',
    })
    // An unavailable GPU must carry its reason, never a fabricated number.
    expect(reading.gpuMs).toBe(-1)
    expect(reading.gpuReason).toContain('EXT_disjoint_timer_query_webgl2')
  })

  it('attributes triangles per object when a scene exists', () => {
    const scene = new THREE.Scene()
    const terrain = mesh(190_000, 'terrain_sector_12')
    terrain.castShadow = true
    scene.add(terrain)
    const instanced = new THREE.InstancedMesh(geometryWithTriangles(400), new THREE.MeshBasicMaterial(), 300)
    instanced.name = 'mob_body'
    scene.add(instanced)

    const probe = publishFlythroughProbe(fakeSystem(scene), fakeHost(scene))
    const reading = probe.census()

    expect(reading.available).toBe(true)
    expect(reading.census).not.toBeNull()
    expect(reading.census!.visibleTriangles).toBe(190_000 + 400 * 300)
    expect(reading.census!.shadowTriangles).toBe(190_000)
    expect(reading.census!.top.map((entry) => entry.name)).toEqual(['terrain_sector_12', 'mob_body'])
    expect(reading.census!.top[1]).toMatchObject({ name: 'mob_body', instances: 300, triangles: 120_000 })
  })

  it('reports unavailability with a reason instead of a silent null', () => {
    const probe = publishFlythroughProbe(fakeSystem(null), fakeHost(null))
    const reading = probe.census()

    expect(reading.available).toBe(false)
    expect(reading.census).toBeNull()
    expect(reading.reason).toMatch(/no scene/i)
  })

  it('returns a fresh census object per call so two readings can be compared', () => {
    const scene = new THREE.Scene()
    scene.add(mesh(1000, 'a'))
    const probe = publishFlythroughProbe(fakeSystem(scene), fakeHost(scene))

    const first = probe.census()
    const second = probe.census()
    expect(first.census).not.toBe(second.census)
    expect(first.census!.visibleTriangles).toBe(second.census!.visibleTriangles)
  })
})
