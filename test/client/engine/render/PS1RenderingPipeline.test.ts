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

import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import {
  isVisibleThroughAncestors,
  PS1RenderingPipeline,
} from '@engine/render/PS1RenderingPipeline'

const fakeRenderer = () => {
  const renderer = {
    setRenderTarget: vi.fn(),
    clear: vi.fn(),
    clearDepth: vi.fn(),
    render: vi.fn(),
    getRenderTarget: vi.fn(() => null),
    getDrawingBufferSize: vi.fn((target: THREE.Vector2) => target.set(640, 480)),
    autoClear: true,
    // The pipeline measures what a frame cost out of `renderer.info`, and it
    // borrows `info.autoReset` for the length of the frame and restores it
    // afterwards — the flag belongs to every reader of it, and the cinematic
    // benchmark reads it too. A stub without an `info` is a stub that cannot
    // be measured.
    info: {
      autoReset: true,
      render: { calls: 0, triangles: 0, frame: 0, points: 0, lines: 0 },
      reset: vi.fn(),
    },
  }
  return renderer as unknown as THREE.WebGLRenderer
}

describe('PS1RenderingPipeline', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { value: 800, configurable: true })
    Object.defineProperty(window, 'innerHeight', { value: 600, configurable: true })
  })

  it('does not count visible meshes below a hidden scene-graph ancestor', () => {
    const hiddenMobRoot = new THREE.Group()
    hiddenMobRoot.visible = false
    const visibleMesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())
    hiddenMobRoot.add(visibleMesh)

    expect(visibleMesh.visible).toBe(true)
    expect(isVisibleThroughAncestors(visibleMesh)).toBe(false)

    hiddenMobRoot.visible = true
    expect(isVisibleThroughAncestors(visibleMesh)).toBe(true)
  })

  it('ships the ps1 look by default and swaps the composite material without rebuilding', () => {
    const renderer = fakeRenderer()
    const pipeline = new PS1RenderingPipeline(renderer, new THREE.Scene(), new THREE.PerspectiveCamera(75, 800 / 600, 0.1, 1000), {
      enableResolutionScaling: false,
    })

    expect(pipeline.getRenderLook()).toBe('ps1')

    pipeline.setRenderLook('crunchy')
    expect(pipeline.getRenderLook()).toBe('crunchy')
    pipeline.setRenderLook('raw')
    expect(pipeline.getRenderLook()).toBe('raw')
    pipeline.setRenderLook('ps1')
    expect(pipeline.getRenderLook()).toBe('ps1')
  })

  it('applies crunchy settings to the crunchy material only', () => {
    const renderer = fakeRenderer()
    const pipeline = new PS1RenderingPipeline(renderer, new THREE.Scene(), new THREE.PerspectiveCamera(75, 800 / 600, 0.1, 1000), {
      enableResolutionScaling: false,
    })

    pipeline.setCrunchySettings({ pixelSize: 4, colorBits: 4, ditherStrength: 0.2 })
    expect(pipeline.getCrunchySettings()).toMatchObject({ pixelSize: 4, colorBits: 4, ditherStrength: 0.2 })
    // partial merge: the omitted key keeps its previous value
    pipeline.setCrunchySettings({ pixelSize: 2 })
    expect(pipeline.getCrunchySettings().colorBits).toBe(4)

    // The PS1 look's settings are untouched by the crunchy ones, and switching
    // looks does not reset either set.
    pipeline.setColorBits(6)
    pipeline.setRenderLook('ps1')
    expect(pipeline.getConfig().colorBits).toBe(6)
    pipeline.setRenderLook('crunchy')
    expect(pipeline.getCrunchySettings().colorBits).toBe(4)
  })

  it('initializes and updates shader uniform setters', () => {
    const renderer = fakeRenderer()
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(75, 800 / 600, 0.1, 1000)
    const pipeline = new PS1RenderingPipeline(renderer, scene, camera, {
      enableResolutionScaling: false,
      enableColorQuantization: true,
      enableDithering: true,
      enableFilmGrain: true,
      enableVignette: true,
      enableDepthFog: true,
    })

    expect(pipeline.isEnabled()).toBe(true)
    pipeline.setColorBits(4)
    pipeline.setDitheringIntensity(0.2)
    pipeline.setFilmGrainIntensity(0.15)
    pipeline.setVignetteIntensity(0.2)
    pipeline.setFogIntensity(0.4)
    pipeline.update(0.016)
    expect(pipeline.isEnabled()).toBe(true)
  })

  it('renders with pipeline disabled and enabled', () => {
    const renderer = fakeRenderer()
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(75, 800 / 600, 0.1, 1000)
    const pipeline = new PS1RenderingPipeline(renderer, scene, camera, { enableResolutionScaling: false })

    pipeline.setEnabled(false)
    pipeline.render()
    expect(renderer.render).toHaveBeenCalled()

    vi.mocked(renderer.render).mockClear()
    pipeline.setEnabled(true)
    pipeline.render()
    expect(renderer.render).toHaveBeenCalled()
  })
})
