// @vitest-environment happy-dom
//
// This file touches the DOM, so it needs a browser environment even though
// the suite default is `node`. The default is `node` because 441 of the 638
// test files never touch the DOM, and paying ~1.5 s of happy-dom setup per
// file for a browser nothing uses was the suite's single biggest cost:
// 995 of its 2,486 CPU-seconds were `environment`.
//
// The list of files that carry this marker is EMPIRICAL - it is the set that
// fails under `--environment node` - not a scan for the word "document": a
// file can reach the DOM through a helper (the frontier world builders make
// a canvas), and a scan for the word would get that wrong in both
// directions.

import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import * as Engine from '@engine/4-runtime/runtime/foundation/Engine'

/**
 * The hub is the headless CI surface, so its contract is stricter than a normal
 * module's: reads go through the Engine facade, and no engine object reference
 * may leave. The census is the first method here that touches the scene graph,
 * which makes it the first place those constraints can be violated — so they are
 * asserted rather than assumed.
 */

function geometryWithTriangles(triangles: number): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(triangles * 9), 3))
  const indices = new Uint32Array(triangles * 3)
  indices.forEach((_, i) => { indices[i] = i })
  geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  return geometry
}

function sceneWith(triangles: number, name: string): THREE.Scene {
  const scene = new THREE.Scene()
  const mesh = new THREE.Mesh(geometryWithTriangles(triangles), new THREE.MeshBasicMaterial())
  mesh.name = name
  scene.add(mesh)
  return scene
}

const mountHub = async () => {
  const module = await import('../../../../client/src/4-runtime/diagnostics/hub/hubApi')
  return module.mountDiagnosticsHubApi()
}

afterEach(() => {
  vi.restoreAllMocks()
  delete window.__diagnosticsHub
})

describe('diagnostics hub sceneCensus', () => {
  it('attributes triangles per object for the live scene', async () => {
    vi.spyOn(Engine, 'getEngineScene').mockReturnValue(sceneWith(4000, 'ground_plane'))
    const api = await mountHub()

    const reading = api.sceneCensus()
    expect(reading.available).toBe(true)
    expect(reading.census!.visibleTriangles).toBe(4000)
    expect(reading.census!.top[0]).toMatchObject({ name: 'ground_plane', triangles: 4000 })
  })

  it('reads the scene through the Engine facade, not an internal subsystem', async () => {
    const spy = vi.spyOn(Engine, 'getEngineScene').mockReturnValue(sceneWith(10, 'x'))
    const api = await mountHub()

    api.sceneCensus()
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('reports unavailability with a reason instead of a silent null', async () => {
    vi.spyOn(Engine, 'getEngineScene').mockReturnValue(null)
    const api = await mountHub()

    const reading = api.sceneCensus()
    expect(reading.available).toBe(false)
    expect(reading.census).toBeNull()
    expect(reading.reason).toMatch(/scene does not exist/i)
  })

  it('returns plain data — no engine object reference escapes the hub', async () => {
    vi.spyOn(Engine, 'getEngineScene').mockReturnValue(sceneWith(12, 'mesh'))
    const api = await mountHub()

    const reading = api.sceneCensus()
    // A reference here would let a harness mutate the scene through diagnostics.
    expect(JSON.parse(JSON.stringify(reading.census))).toEqual(reading.census)
    expect((reading.census as unknown as { type?: string }).type).toBeUndefined()
  })

  it('is idempotent and keeps the other hub methods working', async () => {
    vi.spyOn(Engine, 'getEngineScene').mockReturnValue(sceneWith(7, 'a'))
    const first = await mountHub()
    const second = await mountHub()
    expect(second).toBe(first)
    expect(typeof first.getSnapshot).toBe('function')
    expect(typeof first.runChecks).toBe('function')
    expect(first.sceneCensus().census!.visibleTriangles).toBe(7)
  })
})
