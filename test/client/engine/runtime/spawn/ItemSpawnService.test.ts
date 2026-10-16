import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three'
import { ItemSpawnService } from '@engine/4-runtime/runtime/spawn/ItemSpawnService'

describe('ItemSpawnService', () => {
  it('uses a floor hit from the gameplay camera instead of the raw view-ray endpoint', () => {
    const camera = new THREE.PerspectiveCamera(75, 1, 0.1, 1000)
    camera.position.set(2, 4, 8)
    camera.quaternion.setFromEuler(new THREE.Euler(-0.4, 0.2, 0))
    camera.updateMatrixWorld(true)
    const placementSystem = {
      canResolvePrefab: vi.fn(() => true),
      pickGroundPointFromScreen: vi.fn(),
      placePrefab: vi.fn((_id: string, options: { position: { x: number; y: number; z: number } }) => ({ id: 'spawned' })),
    }
    const physicsSystem = {
      raycastFirst: vi.fn(() => ({ entityId: 'floor', point: { x: 3, y: 0.25, z: 4 }, normal: { x: 0, y: 1, z: 0 } })),
    }
    const service = new ItemSpawnService({
      camera,
      placementSystem: placementSystem as never,
      physicsSystem,
    })

    service.spawnFromGameplayCamera('crate')

    expect(physicsSystem.raycastFirst).toHaveBeenCalled()
    expect(placementSystem.placePrefab).toHaveBeenCalledWith('crate', {
      position: { x: 3, y: 0.25, z: 4 },
      source: 'ui',
    })
  })

  it('falls back to a player-relative ground position when the camera points at the sky', () => {
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(10, 30, 10)
    camera.quaternion.setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0))
    camera.updateMatrixWorld(true)
    const placementSystem = {
      canResolvePrefab: vi.fn(() => true),
      pickGroundPointFromScreen: vi.fn(),
      placePrefab: vi.fn(() => ({ id: 'spawned' })),
    }
    const physicsSystem = { raycastFirst: vi.fn(() => null) }
    const player = { getPosition: vi.fn(() => ({ x: 10, y: 0, z: 10 })) }
    const service = new ItemSpawnService({
      camera,
      placementSystem: placementSystem as never,
      physicsSystem,
      getLocalPlayerEntity: () => player as never,
    })

    const position = service.resolveGameplayCameraPosition()

    expect(position.y).toBe(0)
    expect(Math.hypot(position.x - 10, position.z - 10)).toBeCloseTo(3)
  })

  it('rejects non-finite world positions at the shared service boundary', () => {
    const camera = new THREE.PerspectiveCamera()
    const placementSystem = {
      canResolvePrefab: vi.fn(() => true),
      pickGroundPointFromScreen: vi.fn(),
      placePrefab: vi.fn(),
    }
    const service = new ItemSpawnService({ camera, placementSystem: placementSystem as never })

    expect(service.spawnAt('crate', { x: Number.NaN, y: 0, z: 0 }, 'ui')).toBeNull()
    expect(placementSystem.placePrefab).not.toHaveBeenCalled()
  })

  it('turns synchronous placement failures into structured spawn errors', () => {
    const camera = new THREE.PerspectiveCamera()
    const placementSystem = {
      canResolvePrefab: vi.fn(() => true),
      pickGroundPointFromScreen: vi.fn(),
      placePrefab: vi.fn(() => { throw new Error('gltf spawn failed'); }),
    }
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const service = new ItemSpawnService({ camera, placementSystem: placementSystem as never })

    expect(service.spawnAt('crate', { x: 1, y: 0, z: 2 }, 'ui')).toBeNull()
    expect(errorSpy).toHaveBeenCalledWith('[ItemSpawnService] Prefab spawn failed; keeping placement error visible', expect.objectContaining({
      prefabId: 'crate',
      error: 'gltf spawn failed',
    }))
    errorSpy.mockRestore()
  })
})
