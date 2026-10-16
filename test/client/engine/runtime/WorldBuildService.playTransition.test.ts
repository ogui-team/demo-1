import { describe, expect, it, vi } from 'vitest'
import { WorldBuildService } from '@engine/4-runtime/runtime/WorldBuildService'

const baseEntity = {
  id: 'base',
  type: 'EditorObject_Cube',
  active: true,
  transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
  components: { editorPlacement: { serialize: true } },
}

function buildService(overrides: Record<string, unknown> = {}) {
  const runtimeEntity = {
    ...baseEntity,
    id: 'runtime',
    transform: { ...baseEntity.transform, position: { x: 5, y: 20, z: 3 } },
  }
  const entity = {
    id: runtimeEntity.id,
    type: runtimeEntity.type,
    active: true,
    getPosition: vi.fn(() => runtimeEntity.transform.position),
    setPosition: vi.fn((position) => { runtimeEntity.transform.position = { ...position } }),
    hasComponent: vi.fn(() => false),
  }
  const physicsSystem = {
    update: vi.fn(() => new Map([[runtimeEntity.id, { x: 5, y: 0.4, z: 3 }]])),
    getBody: vi.fn(() => ({ isStatic: false })),
    setVelocity: vi.fn(),
    raycastFirst: vi.fn(() => ({ entityId: 'floor', point: { x: 5, y: 0.25, z: 3 }, normal: { x: 0, y: 1, z: 0 } })),
  }
  const service = new WorldBuildService({
    sceneSerializationSystem: {
      serializeScene: vi.fn(() => ({ version: 'editor-scene-v1', savedAt: 1, entityCount: 2, entities: [
        { sourceEntityId: 'base', kind: 'entity', entityType: 'EditorObject_Cube', authority: 'local', transform: baseEntity.transform, components: {} },
        { sourceEntityId: 'runtime', kind: 'entity', entityType: 'EditorObject_Cube', authority: 'local', transform: runtimeEntity.transform, components: {} },
      ] })),
    } as never,
    saveLoadManager: {
      serializeWorld: vi.fn(() => ({ version: '2.0', entities: [baseEntity], hierarchy: {}, settings: {}, engineState: {}, systemData: {} })),
    } as never,
    sceneGraph: {
      getAllNodes: vi.fn(() => new Map()),
      unregisterEntity: vi.fn(),
      getWorldTransform: vi.fn((id: string) => entity.id === id ? entity.getPosition() : { position: { x: 0, y: 0, z: 0 } }),
      setWorldPosition: vi.fn((id: string, position) => entity.setPosition(position)),
    } as never,
    entityManager: {
      getEntities: vi.fn(() => [entity]),
      getEntity: vi.fn(() => entity),
    } as never,
    entityRenderer: null,
    physicsSystem: physicsSystem as never,
    snapshotSceneRoot: vi.fn(() => null),
    setSceneRoot: vi.fn(),
    ...overrides,
  })
  return { service, entity, physicsSystem, runtimeEntity }
}

describe('WorldBuildService play-to-editor commit', () => {
  it('runs a final physics tick, writes world positions back, and ground-snaps new objects', async () => {
    const { service, entity, physicsSystem, runtimeEntity } = buildService()
    await service.buildActiveWorldBuffer('play')

    const physics = service.commitRuntimePhysics('onExitPlayMode')
    expect(physics.success).toBe(true)
    expect(physicsSystem.update).toHaveBeenCalledTimes(1)
    expect(entity.setPosition).toHaveBeenCalledWith({ x: 5, y: 0.4, z: 3 })

    ;(service as any).saveLoadManager.serializeWorld = vi.fn(() => ({
      version: '2.0',
      entities: [baseEntity, { ...runtimeEntity, transform: { ...runtimeEntity.transform } }],
      hierarchy: {},
      settings: {},
      engineState: {},
      systemData: {},
    }))
    service.mergeRuntimeWorldIntoActiveBuffer('onExitPlayMode')

    // The ground snap is a MERGE step, not part of the physics commit.
    // `commitRuntimePhysics` writes only what the final tick produced — 0.4 —
    // and `validateRuntimeTransforms` raycasts down to the floor and writes 0.25
    // while the runtime world is merged back. Asserting 0.25 straight after the
    // commit was asserting a later phase from inside an earlier one, and it read
    // as "the snap wrote the wrong height" when the snap had not run yet.
    expect(entity.setPosition).toHaveBeenCalledWith({ x: 5, y: 0.25, z: 3 })
    expect(service.getActiveWorldBuffer()?.runtimeWorld.entities.some((entry: { id: string }) => entry.id === 'runtime')).toBe(true)
  })

  it('rejects malformed runtime transforms from the editor baseline', async () => {
    const { service, runtimeEntity } = buildService()
    await service.buildActiveWorldBuffer('play')
    runtimeEntity.transform.position = { x: Number.POSITIVE_INFINITY, y: 1000, z: 0 }
    const saveLoadManager = {
      serializeWorld: vi.fn(() => ({
        version: '2.0',
        entities: [runtimeEntity],
        hierarchy: {},
        settings: {},
        engineState: {},
        systemData: {},
      })),
    }
    ;(service as any).saveLoadManager = saveLoadManager

    const result = service.mergeRuntimeWorldIntoActiveBuffer('onExitPlayMode')

    expect(result.rejectedEntityIds).toContain('runtime')
    expect(service.getActiveWorldBuffer()?.runtimeWorld.entities.some((entry: { id: string }) => entry.id === 'runtime')).toBe(false)
  })
})
