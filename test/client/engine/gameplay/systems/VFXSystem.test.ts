import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'
import { VFXSystem, VFXMaker, legacyDefinitionCache, type VFXEmitterDefinition } from '@engine/gameplay/systems'

function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0
  return (): number => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) / 0x100000000
  }
}

describe('VFXSystem', () => {
  it('creates GPU-instanced particle emitters and cleans up finished burst effects', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(75, 1, 0.1, 100)
    camera.position.set(0, 2, 6)

    const system = new VFXSystem(scene, camera)
    const emitterId = system.playPreset('spawnBurst', { x: 0, y: 1, z: 0 })
    const mesh = system.getEmitterMesh(emitterId)

    expect(mesh).toBeInstanceOf(THREE.InstancedMesh)
    expect(system.hasEmitter(emitterId)).toBe(true)
    expect(scene.children.includes(mesh!)).toBe(true)

    system.update(0.016)

    expect(mesh!.count).toBeGreaterThan(0)
    expect(system.getDebugState()).toMatchObject({
      status: 'active',
      active: true,
      metrics: expect.objectContaining({ emitterCount: 1 }),
    })

    for (let index = 0; index < 180; index += 1) {
      system.update(0.016)
    }

    expect(system.hasEmitter(emitterId)).toBe(false)
    expect(scene.children.includes(mesh!)).toBe(false)
  })

  it('maintains identical deterministic trajectories when using seeded RNG across separate VFXMaker instances', () => {
    const sceneA = new THREE.Scene()
    const sceneB = new THREE.Scene()
    const cameraA = new THREE.PerspectiveCamera(75, 1, 0.1, 100)
    const cameraB = new THREE.PerspectiveCamera(75, 1, 0.1, 100)
    cameraA.position.set(0, 0, 6)
    cameraB.position.set(0, 0, 6)

    const systemA = new VFXMaker(sceneA, cameraA)
    const systemB = new VFXMaker(sceneB, cameraB)
    const seed = 0xdeadbeef
    const randomA = createSeededRandom(seed)
    const randomB = createSeededRandom(seed)

    const emitterDefinition: VFXEmitterDefinition = {
      label: 'deterministic-burst',
      capacity: 500,
      origin: { x: 0, y: 0, z: 0 },
      loop: false,
      modules: {
        spawn: [
          { type: 'burst', count: 500 },
          { type: 'volume', box: { x: 0.2, y: 0.2, z: 0.2 } },
          { type: 'lifetime', range: { min: 15, max: 22 } },
          { type: 'velocity', range: { min: { x: -1, y: -1, z: -1 }, max: { x: 1, y: 1, z: 1 } } },
          { type: 'size', start: { min: 0.1, max: 0.1 }, end: { min: 0.1, max: 0.1 } },
          { type: 'color', start: 0xffffff, end: 0xffffff },
        ],
        update: [
          { type: 'gravity', strength: -0.1 },
          { type: 'drag', coefficient: 0.01 },
          { type: 'sizeOverLife' },
          { type: 'colorOverLife' },
        ],
      },
      render: {
        additive: false,
        billboard: true,
        opacity: 0.9,
      },
    }

    const emitterA = systemA.createEmitter('detA', emitterDefinition, randomA)
    const emitterB = systemB.createEmitter('detB', emitterDefinition, randomB)

    const checkpoints = new Set([100, 500, 1200])
    const dt = 1 / 60

    for (let tick = 1; tick <= 1200; tick += 1) {
      systemA.update(dt, randomA)
      systemB.update(dt, randomB)

      if (checkpoints.has(tick)) {
        const stateA = systemA.getEmitterDebugState(emitterA)
        const stateB = systemB.getEmitterDebugState(emitterB)

        expect(stateA).not.toBeNull()
        expect(stateB).not.toBeNull()
        expect(stateA!.count).toBe(stateB!.count)

        const activeA = stateA!.particles.filter((particle) => particle.active)
        const activeB = stateB!.particles.filter((particle) => particle.active)
        expect(activeA.length).toBe(activeB.length)

        for (let index = 0; index < activeA.length; index += 1) {
          const particleA = activeA[index]
          const particleB = activeB[index]
          expect(particleA.position.x).toBe(particleB.position.x)
          expect(particleA.position.y).toBe(particleB.position.y)
          expect(particleA.position.z).toBe(particleB.position.z)
          expect(particleA.velocity.x).toBe(particleB.velocity.x)
          expect(particleA.velocity.y).toBe(particleB.velocity.y)
          expect(particleA.velocity.z).toBe(particleB.velocity.z)
          expect(particleA.age).toBe(particleB.age)
          expect(particleA.lifetime).toBe(particleB.lifetime)
        }
      }
    }
  })

  it('returns to baseline emitter state and bounds legacy definition cache size after many create/destroy cycles', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(75, 1, 0.1, 100)
    camera.position.set(0, 2, 6)

    const system = new VFXSystem(scene, camera)
    const initialEmitterCount = system.getEmitterCount()
    const initialSceneChildren = scene.children.length

    const legacyTemplate = {
      label: 'legacy-test',
      capacity: 8,
      spawnRate: 0,
      loop: false,
      burstCount: 4,
      origin: { x: 0, y: 0, z: 0 },
      lifetime: { min: 0.2, max: 0.4 },
      startSize: { min: 0.05, max: 0.1 },
      endSize: { min: 0.01, max: 0.05 },
      velocity: { min: { x: -0.1, y: -0.1, z: -0.1 }, max: { x: 0.1, y: 0.1, z: 0.1 } },
      colorStart: 0xffffff,
      colorEnd: 0xffffff,
      additive: false,
      billboard: true,
      volume: { x: 0.03, y: 0.03, z: 0.03 },
    }

    const spawnedIds: string[] = []
    for (let index = 0; index < 200; index += 1) {
      const config = {
        ...legacyTemplate,
        label: `legacy-${index}`,
        origin: { x: index * 0.001, y: 0, z: 0 },
      }
      const id = system.createEmitter(config, `legacy-${index}`)
      spawnedIds.push(id)
    }

    for (const id of spawnedIds) {
      const mesh = system.getEmitterMesh(id)
      expect(mesh).toBeInstanceOf(THREE.InstancedMesh)
      const geometryDispose = vi.spyOn(mesh!.geometry, 'dispose')
      const materialDispose = vi.spyOn(mesh!.material as THREE.Material, 'dispose')
      system.removeEmitter(id)
      expect(geometryDispose).toHaveBeenCalledTimes(1)
      expect(materialDispose).toHaveBeenCalledTimes(1)
    }

    expect(system.getEmitterCount()).toBe(initialEmitterCount)
    expect(scene.children.length).toBe(initialSceneChildren)
    expect(legacyDefinitionCache.size).toBeLessThanOrEqual(128)
  })
})