import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import {
  assertTriangleBudget,
  censusScene,
  DEFAULT_TRIANGLE_BUDGET,
  formatCensus,
} from '../../client/src/2-systems/render/SceneTriangleCensus'

/**
 * The census is the instrument the perf work depends on. If it under-counts, it
 * points the next optimisation at the wrong object — which is worse than having
 * no instrument, because the number looks authoritative either way. So the
 * counting rules are pinned here, including the two that are easy to get wrong:
 * instanced meshes and non-indexed geometry.
 */

function meshWithTriangles(triangles: number, indexed = true): THREE.BufferGeometry {
  const positions = new Float32Array(triangles * 3 * 3);
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  if (indexed) {
    const indices = new Uint32Array(triangles * 3)
    for (let i = 0; i < indices.length; i += 1) indices[i] = i
    geometry.setIndex(new THREE.BufferAttribute(indices, 1))
  }
  return geometry
}

describe('censusScene', () => {
  it('counts indexed and non-indexed geometry the same way', () => {
    const scene = new THREE.Scene()
    scene.add(new THREE.Mesh(meshWithTriangles(12, true), new THREE.MeshBasicMaterial()))
    scene.add(new THREE.Mesh(meshWithTriangles(12, false), new THREE.MeshBasicMaterial()))

    expect(censusScene(scene).totalTriangles).toBe(24)
  })

  it('multiplies an instanced mesh by its instance count', () => {
    const scene = new THREE.Scene()
    const instanced = new THREE.InstancedMesh(meshWithTriangles(100), new THREE.MeshBasicMaterial(), 64)
    scene.add(instanced)

    const census = censusScene(scene)
    // This is the number that decides whether instancing is doing its job.
    expect(census.totalTriangles).toBe(6400)
    expect(census.top[0]).toMatchObject({ instances: 64, trisPerInstance: 100, triangles: 6400 })
  })

  it('separates visible triangles from loaded ones', () => {
    const scene = new THREE.Scene()
    const visible = new THREE.Mesh(meshWithTriangles(500), new THREE.MeshBasicMaterial())
    const hidden = new THREE.Mesh(meshWithTriangles(900), new THREE.MeshBasicMaterial())
    hidden.visible = false
    scene.add(visible, hidden)

    const census = censusScene(scene)
    expect(census.totalTriangles).toBe(1400)
    expect(census.visibleTriangles).toBe(500)
    expect(census.top).toHaveLength(1)
  })

  it('reports shadow-caster triangles separately, because they are paid twice', () => {
    const scene = new THREE.Scene()
    const caster = new THREE.Mesh(meshWithTriangles(300), new THREE.MeshBasicMaterial())
    caster.castShadow = true
    const receiver = new THREE.Mesh(meshWithTriangles(100), new THREE.MeshBasicMaterial())
    scene.add(caster, receiver)

    const census = censusScene(scene)
    expect(census.visibleTriangles).toBe(400)
    expect(census.shadowTriangles).toBe(300)
  })

  it('counts objects that opted out of frustum culling', () => {
    const scene = new THREE.Scene()
    const always = new THREE.Mesh(meshWithTriangles(10), new THREE.MeshBasicMaterial())
    always.frustumCulled = false
    const normal = new THREE.Mesh(meshWithTriangles(10), new THREE.MeshBasicMaterial())
    scene.add(always, normal)

    expect(censusScene(scene).unculledCount).toBe(1)
  })

  it('groups by type and ranks the heaviest objects first', () => {
    const scene = new THREE.Scene()
    scene.name = 'world'
    for (const triangles of [50, 400, 200]) {
      const mesh = new THREE.Mesh(meshWithTriangles(triangles), new THREE.MeshBasicMaterial())
      mesh.name = `rock_${triangles}`
      scene.add(mesh)
    }

    const census = censusScene(scene)
    expect(census.byType.Mesh).toBe(650)
    expect(census.top.map((entry) => entry.name)).toEqual(['rock_400', 'rock_200', 'rock_50'])
  })

  it('ignores objects without geometry instead of throwing', () => {
    const scene = new THREE.Scene()
    scene.add(new THREE.Group())
    scene.add(new THREE.Mesh(meshWithTriangles(20), new THREE.MeshBasicMaterial()))
    expect(censusScene(scene).objects).toBe(1)
  })

  it('fails a budget assertion with the heaviest objects named', () => {
    const scene = new THREE.Scene()
    const heavy = new THREE.Mesh(meshWithTriangles(6000), new THREE.MeshBasicMaterial())
    heavy.name = 'terrain_chunk_high'
    scene.add(heavy)

    expect(() => assertTriangleBudget(censusScene(scene), 1000)).toThrow(/terrain_chunk_high/)
    expect(() => assertTriangleBudget(censusScene(scene), 10_000)).not.toThrow()
    expect(DEFAULT_TRIANGLE_BUDGET).toBeGreaterThan(1000)
  })

  it('summarises a census into one log line', () => {
    const scene = new THREE.Scene()
    const mesh = new THREE.Mesh(meshWithTriangles(1000), new THREE.MeshBasicMaterial())
    mesh.name = 'terrain'
    scene.add(mesh)

    const line = formatCensus(censusScene(scene))
    expect(line).toContain('1000 visible tris')
    expect(line).toContain('terrain:1000')
  })
})