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

import { beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three'
// `@engine/ui/*` resolves to `client/src/4-runtime/ui/`, which has no `2d/`
// directory — SpriteBatch2D is a RENDER concern and lives in
// `client/src/2-systems/render/2d/`. Routed through the existing
// `@engine/render/*` alias rather than a hand-relative path, so it keeps working
// if either layer moves again.
import { SpriteBatch2D } from '@engine/render/2d/SpriteBatch2D'

describe('SpriteBatch2D', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('creates an instanced sprite batch and updates mesh state', () => {
    const texture = new THREE.Texture()
    const batch = new SpriteBatch2D(texture, 2)
    const mesh = batch.getMesh()

    expect(mesh).toBeDefined()
    expect(mesh.renderOrder).toBe(20)
    expect((mesh.geometry as THREE.InstancedBufferGeometry).instanceCount).toBe(0)
    expect((mesh.material as THREE.ShaderMaterial).uniforms.uAtlas.value).toBe(texture)

    batch.updateSprites([
      {
        x: 1,
        y: 2,
        z: 3,
        width: 16,
        height: 32,
        uvRect: { x: 0, y: 0, width: 1, height: 1 },
        tint: 0xff00ff,
        opacity: 0.5,
        rotation: 0.2,
      },
    ])

    expect(mesh.visible).toBe(true)
    expect((mesh.geometry as THREE.InstancedBufferGeometry).instanceCount).toBe(1)
    expect(batch.getMetrics()).toEqual({ drawCalls: 1, batchCount: 1, spriteCount: 1 })

    batch.updateSprites([
      { x: 0, y: 0, width: 8, height: 8, uvRect: { x: 0, y: 0, width: 1, height: 1 } },
      { x: 4, y: 4, width: 8, height: 8, uvRect: { x: 0, y: 0, width: 1, height: 1 } },
      { x: 8, y: 8, width: 8, height: 8, uvRect: { x: 0, y: 0, width: 1, height: 1 } },
    ])

    expect((mesh.geometry as THREE.InstancedBufferGeometry).instanceCount).toBe(2)
    expect(batch.getMetrics()).toEqual({ drawCalls: 1, batchCount: 1, spriteCount: 2 })
    expect((mesh.material as THREE.ShaderMaterial).uniforms.uAtlas.value).toBe(texture)

    expect(() => batch.dispose()).not.toThrow()
  })
})
