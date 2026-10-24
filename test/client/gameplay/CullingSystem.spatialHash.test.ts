// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { CullingSystem } from '../../../client/src/2-systems/gameplay/systems/rendering/CullingSystem'

describe('CullingSystem.spatialHash', () => {
  it('tracks intersection count with 500 props', () => {
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000)
    camera.position.set(0, 5, 0)
    const scene = new THREE.Scene()
    const cs = new CullingSystem(camera, scene)
    for (let i = 0; i < 500; i++) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(1,1,1))
      m.position.set((i % 50) * 2, 0, Math.floor(i / 50) * 2)
      scene.add(m)
      cs.registerForCulling(m, `p${i}`)
    }
    cs.update(0.016)
    const diag = cs.getDiagnostics() as any
    expect(typeof diag.lastCullChecks).toBe('number')
    expect(diag.lastCullChecks).toBeLessThanOrEqual(500)
  })
})
